// Modbus TCP haberleşme katmanı: bağlantı, blok okuma, yazma, otomatik yeniden bağlanma.
const ModbusRTU = require('modbus-serial');

const READ_FN = {
  coil: 'readCoils',
  discrete: 'readDiscreteInputs',
  holding: 'readHoldingRegisters',
  input: 'readInputRegisters',
};
const isBitType = (t) => t === 'coil' || t === 'discrete';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round2 = (v) => Math.round(v * 100) / 100;

function regLen(def) {
  if (isBitType(def.type)) return 1;
  return def.dataType === 'float32' ? 2 : 1;
}

function validDef(def) {
  return !!def && typeof def === 'object' && READ_FN[def.type] && Number.isInteger(def.address) && def.address >= 0;
}

// Aynı tipteki yakın adresleri tek Modbus isteğinde okumak için bloklara ayırır.
function buildPlan(points, offset) {
  const plan = [];
  for (const type of Object.keys(READ_FN)) {
    const items = [];
    for (const [key, def] of points) {
      if (def.type !== type) continue;
      items.push({ key, def, addr: def.address + offset, len: regLen(def) });
    }
    items.sort((a, b) => a.addr - b.addr);
    const maxLen = isBitType(type) ? 1000 : 100;
    let block = null;
    for (const it of items) {
      const end = it.addr + it.len;
      if (block && it.addr <= block.end + 10 && end - block.start <= maxLen) {
        block.end = Math.max(block.end, end);
        block.items.push(it);
      } else {
        block = { type, start: it.addr, end, items: [it] };
        plan.push(block);
      }
    }
  }
  return plan;
}

// PLC bir bloğu reddederse (ör. aradaki tanımsız bir adres yüzünden) bloğu parçalara ayırır:
// önce sadece bitişik adres grupları, o da reddedilirse tek tek noktalar.
function splitBlock(block) {
  const runs = [];
  let cur = null;
  for (const it of block.items) {
    if (cur && it.addr <= cur.end) {
      cur.end = Math.max(cur.end, it.addr + it.len);
      cur.items.push(it);
    } else {
      cur = { type: block.type, start: it.addr, end: it.addr + it.len, items: [it] };
      runs.push(cur);
    }
  }
  if (runs.length > 1) return runs;
  return block.items.map((it) => ({ type: block.type, start: it.addr, end: it.addr + it.len, items: [it] }));
}

function decode(def, data, idx) {
  if (isBitType(def.type)) {
    const v = !!data[idx];
    return def.invert ? !v : v;
  }
  const raw = data[idx];
  if (def.bit != null) {
    const v = ((raw >> def.bit) & 1) === 1;
    return def.invert ? !v : v;
  }
  let v;
  if (def.dataType === 'float32') {
    const hi = def.wordOrder === 'little' ? data[idx + 1] : raw;
    const lo = def.wordOrder === 'little' ? raw : data[idx + 1];
    const buf = Buffer.alloc(4);
    buf.writeUInt16BE(hi, 0);
    buf.writeUInt16BE(lo, 2);
    v = buf.readFloatBE(0);
  } else if (def.dataType === 'uint16') {
    v = raw;
  } else {
    v = raw > 32767 ? raw - 65536 : raw; // int16 (varsayılan)
  }
  return round2(v * (def.scale ?? 1));
}

class PlcLink {
  constructor({ onValues, onConnection }) {
    this.onValues = onValues;
    this.onConnection = onConnection;
    this.cfg = null;
    this.points = new Map();
    this.plan = [];
    this.client = null;
    this.connected = false;
    this.failures = 0;
    this.lastError = null;
    this.queue = Promise.resolve();
    this.running = false;
  }

  configure(cfg, points) {
    const changed = !this.cfg || this.cfg.host !== cfg.host || this.cfg.port !== cfg.port;
    this.cfg = cfg;
    this.points = points;
    this.plan = buildPlan(points, cfg.addressOffset || 0);
    if (changed) this._drop();
    else if (this.client) {
      this.client.setID(cfg.unitId ?? 1);
      this.client.setTimeout(cfg.timeoutMs || 2000);
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._loop();
  }

  _lock(fn) {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  _drop() {
    const c = this.client;
    this.client = null;
    if (c) {
      try { c.close(() => {}); } catch { /* yoksay */ }
    }
  }

  async _connect() {
    const { host, port, unitId, timeoutMs } = this.cfg;
    const client = new ModbusRTU();
    let timer;
    try {
      await Promise.race([
        client.connectTCP(host, { port: port || 502 }),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Bağlantı zaman aşımı')), 4000); }),
      ]);
    } catch (e) {
      try { client.close(() => {}); } catch { /* yoksay */ }
      throw e;
    } finally {
      clearTimeout(timer);
    }
    client.setID(unitId ?? 1);
    client.setTimeout(timeoutMs || 2000);
    this.client = client;
  }

  _setConnected(ok, err) {
    this.lastError = ok ? null : (err && err.message) || String(err || '');
    if (ok === this.connected) return;
    this.connected = ok;
    this.onConnection(ok, this.lastError);
  }

  async _pollOnce() {
    if (!this.client || !this.client.isOpen) await this._connect();
    const values = {};
    const errors = [];
    for (let i = 0; i < this.plan.length; i++) {
      const block = this.plan[i];
      try {
        const res = await this.client[READ_FN[block.type]](block.start, block.end - block.start);
        for (const it of block.items) values[it.key] = decode(it.def, res.data, it.addr - block.start);
      } catch (e) {
        if (e && e.modbusCode != null) {
          if (block.items.length > 1) {
            // Blok reddedildi: parçalara ayır ve aynı çevrimde parçaları oku (plan kalıcı olarak güncellenir).
            this.plan.splice(i, 1, ...splitBlock(block));
            i--;
            continue;
          }
          // PLC yanıt verdi ama adresi reddetti: bağlantı sağlam, sadece bu nokta okunamadı.
          for (const it of block.items) values[it.key] = null;
          errors.push(`Modbus hata kodu ${e.modbusCode} (${block.type} ${block.start}${block.items.length ? ` · ${block.items[0].key}` : ''})`);
        } else {
          throw e;
        }
      }
    }
    this.pollErrors = errors;
    return values;
  }

  async _loop() {
    while (this.running) {
      let wait = this.cfg.pollIntervalMs || 1000;
      try {
        const values = await this._lock(() => this._pollOnce());
        this.failures = 0;
        this._setConnected(true);
        // okunamayan adresler (bağlantı sağlam) arayüzde uyarı olarak gösterilir
        this.lastError = this.pollErrors && this.pollErrors.length ? this.pollErrors.join(', ') : null;
        this.onValues(values);
      } catch (e) {
        this._drop();
        this.failures += 1;
        // Tek seferlik zaman aşımında ekranı titretme; ikinci hatada bağlantı yok say.
        if (this.failures >= 2 || !this.connected) {
          this._setConnected(false, e);
          this.onValues(null);
          wait = Math.max(wait, 3000);
        }
      }
      await sleep(wait);
    }
  }

  // def: yazılacak nokta tanımı, value: boolean veya sayı
  write(def, value) {
    if (!validDef(def)) return Promise.reject(new Error('Bu komut için register tanımlı değil'));
    return this._lock(async () => {
      if (!this.client || !this.client.isOpen) throw new Error('PLC bağlantısı yok');
      const addr = def.address + (this.cfg.addressOffset || 0);
      if (def.type === 'coil') {
        await this.client.writeCoil(addr, def.invert ? !value : !!value);
      } else if (def.type === 'holding') {
        if (def.bit != null) {
          const cur = (await this.client.readHoldingRegisters(addr, 1)).data[0];
          const on = def.invert ? !value : !!value;
          const next = on ? cur | (1 << def.bit) : cur & ~(1 << def.bit);
          await this.client.writeRegister(addr, next & 0xffff);
        } else if (def.dataType === 'float32') {
          const buf = Buffer.alloc(4);
          buf.writeFloatBE(Number(value) / (def.scale ?? 1), 0);
          const hi = buf.readUInt16BE(0);
          const lo = buf.readUInt16BE(2);
          await this.client.writeRegisters(addr, def.wordOrder === 'little' ? [lo, hi] : [hi, lo]);
        } else {
          let raw = Math.round(Number(value) / (def.scale ?? 1));
          if (raw < 0) raw += 65536;
          await this.client.writeRegister(addr, raw & 0xffff);
        }
      } else {
        throw new Error(`"${def.type}" tipindeki adrese yazılamaz (coil veya holding olmalı)`);
      }
      // Yazmanın sonucunu beklemeden hemen ekrana yansıt.
      try { this.onValues(await this._pollOnce()); } catch { /* sonraki çevrimde okunur */ }
    });
  }
}

module.exports = { PlcLink, validDef };
