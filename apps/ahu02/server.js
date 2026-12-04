// AHU BMS sunucusu: santral PLC'sini Modbus TCP ile okur, web arayüzünü ağda yayınlar.
// Altyapı radyant BMS ile aynıdır (src/plc.js ortak); ileride tek SCADA altında birleştirilebilir.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { PlcLink, validDef } = require('./src/plc');

const CONFIG_DIR = process.env.CONFIG_DIR || path.join(__dirname, 'config');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const EVENTS_FILE = path.join(DATA_DIR, 'events.json');
const MAX_EVENTS = 200;

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, name), 'utf8'));
  } catch (e) {
    console.error(`[ayar] ${name} okunamadı: ${e.message}`);
    return fallback;
  }
}

let settings = readJson('settings.json', { web: {}, plc: {} });
let ahu = readJson('ahu.json', { points: {}, controls: {}, events: {} });
let registers = {}; // anahtar -> register tanımı
let values = null; // son okunan değerler (bağlantı yoksa null)
let configError = null;

// ---------- olay kaydı ----------
let events = [];
try { events = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf8')); } catch { /* ilk çalıştırma */ }
if (!Array.isArray(events)) events = [];
let saveTimer = null;
function addEvent(level, text) {
  const ev = { ts: Date.now(), level, text };
  events.unshift(ev);
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdir(DATA_DIR, { recursive: true }, () => fs.writeFile(EVENTS_FILE, JSON.stringify(events), () => {}));
  }, 500);
  broadcast({ type: 'event', event: ev });
}

const meta = (key) => (ahu.points && ahu.points[key]) || {};
const labelOf = (key) => meta(key).label || key;

// Durum geçişlerinden olay üret: alarmlar (ahu.json -> points.*.alarm) ve ahu.json -> events.
// alarm + warn noktaları (filtre kirli, manuel mod, fan uyarıları) "warn" seviyesinde (sarı) kaydedilir.
function eventRules() {
  const rules = {};
  for (const [key, m] of Object.entries(ahu.points || {})) {
    if (m.alarm) {
      const name = m.short || m.label;
      const level = m.warn ? 'warn' : 'alarm';
      rules[key] = m.on
        ? { on: [level, `${name}: ${m.on.toLocaleLowerCase('tr')}`], off: ['ok', `${name}: ${(m.off || 'normal').toLocaleLowerCase('tr')}`], alarm: true }
        : { on: [level, `${name} aktif`], off: ['ok', `${name} temizlendi`], alarm: true };
    }
  }
  for (const [key, r] of Object.entries(ahu.events || {})) rules[key] = r;
  return rules;
}

function checkTransitions(prev, next) {
  for (const [key, r] of Object.entries(eventRules())) {
    const now = next[key];
    if (typeof now !== 'boolean') continue;
    const was = prev ? prev[key] : undefined;
    if (typeof was === 'boolean') {
      if (now !== was) {
        const [level, text] = now ? r.on : r.off;
        addEvent(level, text);
      }
    } else if (!prev && r.alarm && now) {
      addEvent(r.on[0], r.on[1]);
    }
  }
}

// ---------- türetilmiş değerler ----------
// ahu.json -> derived: PLC'den okunmayan, başka bir noktadan hesaplanan değerler.
// { "inverseOf": "oaFb" } -> 100 - oaFb (ters bağlı damperler: taze hava %70 ise karışım %30)
const derivedDefs = () => Object.entries(ahu.derived || {}).filter(([k]) => !k.startsWith('_'));
const derivedReady = (d) => d && d.inverseOf && validDef(registers[d.inverseOf]);
function applyDerived(v) {
  for (const [key, d] of derivedDefs()) {
    if (!derivedReady(d)) continue;
    const src = v[d.inverseOf];
    v[key] = src == null ? null : Math.round(Math.min(100, Math.max(0, 100 - src)) * 100) / 100;
  }
  return v;
}
const derivedKeys = () => derivedDefs().filter(([, d]) => derivedReady(d)).map(([k]) => k);

// ---------- PLC ----------
const link = new PlcLink({
  onValues(next) {
    if (next) applyDerived(next);
    if (next) checkTransitions(values, next);
    values = next;
    broadcast({ type: 'state', state: snapshot() });
  },
  onConnection(ok, err) {
    if (ok) addEvent('ok', 'PLC bağlantısı kuruldu');
    else addEvent('alarm', `PLC bağlantısı yok${err ? ` (${err})` : ''}`);
  },
});

function loadRegisters() {
  settings = readJson('settings.json', settings);
  const reg = readJson('registers.json', null);
  if (reg && reg.points && typeof reg.points === 'object') {
    registers = {};
    for (const [key, def] of Object.entries(reg.points)) if (!key.startsWith('_')) registers[key] = def;
    configError = null;
  } else {
    configError = 'registers.json okunamadı (JSON hatası olabilir)';
  }
  const points = new Map();
  for (const [key, def] of Object.entries(registers)) if (validDef(def)) points.set(key, def);
  link.configure(settings.plc || {}, points);
  console.log(`[ayar] ${points.size} okuma noktası tanımlı, PLC ${settings.plc.host}:${settings.plc.port} (unit ${settings.plc.unitId ?? 1})`);
  return points.size;
}

// settings.json -> control: false ise yazılım sadece izler, PLC'ye hiçbir şey yazmaz.
const controlOn = () => settings.control !== false;
const canWrite = (key) => controlOn() && !!(ahu.controls && ahu.controls[key]) && validDef(registers[key])
  && (registers[key].type === 'coil' || registers[key].type === 'holding');

// Register scale'inden gösterilebilecek ondalık sayısı (scale 1 -> 0, 0.1 -> 1)
function resolution(def) {
  if (!validDef(def) || def.type === 'coil' || def.type === 'discrete' || def.bit != null) return null;
  if (def.dataType === 'float32') return 3;
  const s = Math.abs(def.scale ?? 1);
  return s >= 1 ? 0 : Math.min(3, Math.round(-Math.log10(s)));
}

function config() {
  const res = {};
  for (const [key, def] of Object.entries(registers)) res[key] = resolution(def);
  for (const [key, d] of derivedDefs()) if (derivedReady(d)) res[key] = resolution(registers[d.inverseOf]);
  return { ...ahu, resolution: res, defined: [...Object.keys(registers).filter((k) => validDef(registers[k])), ...derivedKeys()] };
}

function snapshot() {
  const v = values || {};
  const out = {};
  for (const key of [...Object.keys(registers), ...derivedKeys()]) out[key] = key in v ? v[key] : null;
  const can = {};
  for (const key of Object.keys(ahu.controls || {})) can[key] = canWrite(key);
  return {
    ts: Date.now(),
    plc: {
      connected: link.connected,
      host: settings.plc.host,
      port: settings.plc.port,
      unitId: settings.plc.unitId ?? 1,
      error: link.lastError,
      points: link.points.size,
      configError,
      readOnly: !controlOn(),
    },
    values: out,
    can,
  };
}

// ---------- geçmiş kaydı (son 72 saat) ----------
// Her dakika tüm okuma noktaları kaydedilir (bitler 0/1). Dosya: { keys, samples: [[t, v1, v2, ...]] }
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const HISTORY_MS = 72 * 3600 * 1000;
const SAMPLE_MS = 60 * 1000;
const NO_HISTORY = new Set(['reset']);
let hist = { keys: [], samples: [] };
try {
  const h = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  if (h && Array.isArray(h.keys) && Array.isArray(h.samples)) hist = h;
} catch { /* ilk çalıştırma */ }

// Register listesi değiştiyse eski kayıtları yeni anahtar sırasına taşı.
function historyKeys() {
  return [...Object.keys(registers).filter((k) => validDef(registers[k]) && !NO_HISTORY.has(k)), ...derivedKeys()];
}
function alignHistory() {
  const keys = historyKeys();
  if (keys.length === hist.keys.length && keys.every((k, i) => k === hist.keys[i])) return;
  const idx = keys.map((k) => hist.keys.indexOf(k));
  hist.samples = hist.samples.map((s) => [s[0], ...idx.map((i) => (i < 0 ? null : s[i + 1] ?? null))]);
  hist.keys = keys;
}

function pruneHistory() {
  const min = Date.now() - HISTORY_MS;
  let i = 0;
  while (i < hist.samples.length && hist.samples[i][0] < min) i++;
  if (i) hist.samples.splice(0, i);
}

function takeSample() {
  if (!values || !link.connected) return; // bağlantı yokken kayıt yok (grafikte boşluk olarak görünür)
  alignHistory();
  const row = [Date.now()];
  for (const k of hist.keys) {
    const v = values[k];
    row.push(v == null ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  }
  hist.samples.push(row);
  pruneHistory();
}

function saveHistory(sync) {
  const data = JSON.stringify(hist);
  if (sync) {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(HISTORY_FILE, data); } catch { /* yoksay */ }
    return;
  }
  fs.mkdir(DATA_DIR, { recursive: true }, () => {
    const tmp = HISTORY_FILE + '.tmp';
    fs.writeFile(tmp, data, (e) => { if (!e) fs.rename(tmp, HISTORY_FILE, () => {}); });
  });
}
setInterval(takeSample, SAMPLE_MS);
setInterval(() => saveHistory(false), 5 * 60 * 1000);
// Pencere kapatılırken / Ctrl+C ile durdurulurken son kayıtları diske yaz.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => { saveHistory(true); process.exit(0); });
}

// ---------- web ----------
const app = express();
app.use(express.json());
// Sayfa/JS/CSS her açılışta sunucuya sorulur (güncelleme hemen görünsün); resimler ve 3D kütüphanesi önbellekte tutulur.
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  setHeaders(res, file) {
    const cached = /\.(jpg|png|webp)$/i.test(file) || /[\\/]vendor[\\/]/.test(file);
    res.setHeader('Cache-Control', cached ? 'public, max-age=86400' : 'no-cache');
  },
}));

app.get('/api/config', (req, res) => res.json(config()));
app.get('/api/state', (req, res) => res.json({ state: snapshot(), events }));
app.get('/api/history', (req, res) => {
  const hours = Math.min(72, Math.max(1, Number(req.query.hours) || 72));
  const min = Date.now() - hours * 3600 * 1000;
  alignHistory();
  res.json({ now: Date.now(), hours, sampleMs: SAMPLE_MS, keys: hist.keys, samples: hist.samples.filter((s) => s[0] >= min) });
});

app.post('/api/*splat', (req, res, next) => {
  if (controlOn()) return next();
  res.status(403).json({ error: 'Yazılım sadece izleme modunda (settings.json: control)' });
});

const fail = (res, e) => res.status(400).json({ error: e.message || String(e) });

app.post('/api/start', async (req, res) => {
  const on = !!req.body.on;
  try {
    if (!canWrite('start')) throw new Error('Start/Stop için register tanımlı değil');
    await link.write(registers.start, on);
    addEvent(on ? 'info' : 'alarm', `Santral ${on ? 'START' : 'STOP'} komutu gönderildi`);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

// Alarm reset (radyant BMS ile aynı): registera 1 yazılır, pulseMs (varsayılan 1000 ms) sonra tekrar 0 yazılır.
// PLC biti kendisi sıfırlıyorsa registers.json -> reset içine "pulseMs": 0 yazın.
let resetBusy = false;
app.post('/api/reset', async (req, res) => {
  if (!canWrite('reset')) return res.status(400).json({ error: 'Alarm reset için register tanımlı değil' });
  if (resetBusy) return res.status(409).json({ error: 'Alarm reset komutu zaten gönderiliyor' });
  const def = registers.reset;
  resetBusy = true;
  try {
    await link.write(def, true);
    const pulse = Number.isFinite(def.pulseMs) ? def.pulseMs : 1000;
    if (pulse > 0) {
      await new Promise((r) => setTimeout(r, pulse));
      await link.write(def, false);
    }
    addEvent('info', 'Alarm reset komutu gönderildi');
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  } finally {
    resetBusy = false;
  }
});

app.post('/api/set/:key', async (req, res) => {
  const key = req.params.key;
  const c = (ahu.controls || {})[key];
  const value = Number(req.body.value);
  try {
    if (!c || (c.type !== 'number' && c.type !== 'select') || !canWrite(key)) throw new Error('Bu değer için yazma tanımlı değil');
    if (c.type === 'select') {
      // seçim: sadece tanımlı seçenek değerleri yazılabilir
      const opt = (c.options || []).find((o) => o.value === value);
      if (!opt) throw new Error(`${c.label} için geçersiz seçim`);
      await link.write(registers[key], value);
      addEvent('info', `${c.label}: ${opt.text} yapıldı`);
      return res.json({ ok: true });
    }
    if (!Number.isFinite(value) || value < c.min || value > c.max) {
      throw new Error(`${c.label} ${c.min}–${c.max} ${c.unit || ''} aralığında olmalı`.trim());
    }
    const v = values || {};
    if (c.maxOf && v[c.maxOf] != null && value > v[c.maxOf]) throw new Error(`${c.label}, ${labelOf(c.maxOf).toLowerCase()} değerinden (${v[c.maxOf]}) büyük olamaz`);
    if (c.minOf && v[c.minOf] != null && value < v[c.minOf]) throw new Error(`${c.label}, ${labelOf(c.minOf).toLowerCase()} değerinden (${v[c.minOf]}) küçük olamaz`);
    await link.write(registers[key], value);
    addEvent('info', `${c.label} ${value.toFixed(c.decimals ?? 0)} ${c.unit || ''} yapıldı`.trim());
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('error', () => { /* port hatası aşağıda server 'error' ile raporlanır */ });
function broadcast(msg) {
  if (!wss) return;
  const data = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(data);
}
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'init', state: snapshot(), events }));
});

// Ayar dosyaları kaydedilince yeniden başlatmadan yükle.
let reloadTimer = null;
fs.watch(CONFIG_DIR, () => {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    ahu = readJson('ahu.json', ahu);
    const n = loadRegisters();
    addEvent('info', `Ayarlar yeniden yüklendi (${n} okuma noktası)`);
    broadcast({ type: 'reload' });
    broadcast({ type: 'state', state: snapshot() });
  }, 400);
});

loadRegisters();
alignHistory();
pruneHistory();
link.start();

const port = Number(process.env.PORT) || (settings.web && settings.web.port) || 8082;
const host = (settings.web && settings.web.host) || '0.0.0.0';
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n[hata] ${port} portu kullanımda. Başka bir BMS (ör. AHU-01) aynı portu kullanıyor olabilir.`);
    console.error('       config/settings.json -> web.port değerini değiştirip yeniden başlatın.\n');
  } else {
    console.error(`\n[hata] Web sunucusu açılamadı: ${e.message}\n`);
  }
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`\n${ahu.title || 'AHU'} BMS çalışıyor`);
  console.log(`  Bu bilgisayar : http://localhost:${port}`);
  console.log(`  PLC           : ${settings.plc.host}:${settings.plc.port} · unit ${settings.plc.unitId ?? 1}`);
  console.log(controlOn() ? '  Mod           : izleme + kontrol' : '  Mod           : sadece izleme');
  for (const list of host === '0.0.0.0' ? Object.values(os.networkInterfaces()) : []) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) console.log(`  Ağdan erişim  : http://${ni.address}:${port}`);
    }
  }
  console.log('');
});
