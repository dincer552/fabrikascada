// Radyant BMS sunucusu: PLC'yi Modbus TCP ile okur, web arayüzünü ağda yayınlar.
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
let layout = readJson('layout.json', { zones: [], radiants: [] });
let registers = { radiants: {}, zones: {}, general: {} };
let values = null; // son okunan değerler (bağlantı yoksa null)
let configError = null;

// ---------- olay kaydı ----------
let events = [];
try { events = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf8')); } catch { /* ilk çalıştırma */ }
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

// ---------- PLC ----------
const link = new PlcLink({
  onValues(next) {
    if (next && values) {
      for (const r of layout.radiants) {
        const was = values[`r:${r.id}:fault`];
        const now = next[`r:${r.id}:fault`];
        if (now === true && was === false) addEvent('alarm', `Radyant ${r.id} arızaya geçti`);
        if (now === false && was === true) addEvent('ok', `Radyant ${r.id} arızası giderildi`);
      }
    } else if (next) {
      for (const r of layout.radiants) {
        if (next[`r:${r.id}:fault`] === true) addEvent('alarm', `Radyant ${r.id} arızada`);
      }
    }
    if (next && values && next['g:enable'] != null && values['g:enable'] != null && next['g:enable'] !== values['g:enable']) {
      addEvent(next['g:enable'] ? 'ok' : 'alarm', 'Genel radyant ' + (next['g:enable'] ? 'açıldı' : 'kapatıldı'));
    }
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
  if (reg) {
    registers = { radiants: reg.radiants || {}, zones: reg.zones || {}, general: reg.general || {} };
    configError = null;
  } else {
    configError = 'registers.json okunamadı (JSON hatası olabilir)';
  }
  const points = new Map();
  for (const [id, r] of Object.entries(registers.radiants)) {
    for (const f of ['running', 'fault', 'auto']) if (validDef(r[f])) points.set(`r:${id}:${f}`, r[f]);
  }
  for (const [id, z] of Object.entries(registers.zones)) {
    for (const f of ['temperature', 'setpoint']) if (validDef(z[f])) points.set(`z:${id}:${f}`, z[f]);
  }
  if (validDef(registers.general.enable)) points.set('g:enable', registers.general.enable);
  link.configure(settings.plc || {}, points);
  console.log(`[ayar] ${points.size} okuma noktası tanımlı, PLC ${settings.plc.host}:${settings.plc.port}`);
  return points.size;
}

// settings.json -> control: false ise yazılım sadece izler, PLC'ye hiçbir şey yazmaz.
const controlOn = () => settings.control !== false;

function snapshot() {
  const v = values || {};
  const get = (k) => (k in v ? v[k] : null);
  const radiants = {};
  for (const r of layout.radiants) {
    const reg = registers.radiants[r.id] || {};
    radiants[r.id] = {
      running: get(`r:${r.id}:running`),
      fault: get(`r:${r.id}:fault`),
      mode: get(`r:${r.id}:auto`),
      auto: get(`r:${r.id}:auto`) == null ? null : get(`r:${r.id}:auto`) === 1,
      canCommand: controlOn() && validDef(reg.command),
      canMode: controlOn() && validDef(reg.modeCommand),
    };
  }
  const zones = {};
  for (const z of layout.zones) {
    const reg = registers.zones[z.id] || {};
    zones[z.id] = {
      temperature: get(`z:${z.id}:temperature`),
      setpoint: get(`z:${z.id}:setpoint`),
      canSetpoint: controlOn() && validDef(reg.setpointWrite || reg.setpoint),
    };
  }
  return {
    ts: Date.now(),
    plc: {
      connected: link.connected,
      host: settings.plc.host,
      port: settings.plc.port,
      error: link.lastError,
      points: link.points.size,
      configError,
      readOnly: !controlOn(),
    },
    general: {
      enabled: get('g:enable'),
      canCommand: controlOn() && validDef(registers.general.enableCommand || registers.general.enable),
      canAlarmReset: controlOn() && validDef(registers.general.alarmReset),
    },
    radiants,
    zones,
  };
}

// ---------- geçmiş kaydı (son 72 saat) ----------
// Her dakika bölge sıcaklık/set değerleri ve radyant durum/mod bilgisi kaydedilir.
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const HISTORY_MS = 72 * 3600 * 1000;
const SAMPLE_MS = 60 * 1000;
let history = [];
try { history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { /* ilk çalıştırma */ }
if (!Array.isArray(history)) history = [];

function pruneHistory() {
  const min = Date.now() - HISTORY_MS;
  let i = 0;
  while (i < history.length && history[i].t < min) i++;
  if (i) history.splice(0, i);
}
pruneHistory();

const bit = (v) => (v == null ? null : v ? 1 : 0);
function takeSample() {
  if (!values || !link.connected) return; // bağlantı yokken kayıt yok (grafikte boşluk olarak görünür)
  const v = values;
  const z = {};
  const r = {};
  for (const zone of layout.zones) {
    z[zone.id] = [v[`z:${zone.id}:temperature`] ?? null, v[`z:${zone.id}:setpoint`] ?? null];
  }
  for (const rad of layout.radiants) {
    r[rad.id] = [bit(v[`r:${rad.id}:running`]), bit(v[`r:${rad.id}:fault`]), v[`r:${rad.id}:auto`] ?? null];
  }
  history.push({ t: Date.now(), z, r });
  pruneHistory();
}

function saveHistory(sync) {
  const data = JSON.stringify(history);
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
// Sayfa/JS/CSS her açılışta sunucuya sorulur (güncelleme hemen görünsün); sadece resimler önbellekte tutulur.
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  setHeaders(res, file) {
    res.setHeader('Cache-Control', /\.(jpg|png|webp)$/i.test(file) ? 'public, max-age=86400' : 'no-cache');
  },
}));

app.get('/api/layout', (req, res) => res.json(layout));
app.get('/api/state', (req, res) => res.json({ state: snapshot(), events }));
app.get('/api/history', (req, res) => {
  const hours = Math.min(72, Math.max(1, Number(req.query.hours) || 72));
  const min = Date.now() - hours * 3600 * 1000;
  res.json({ now: Date.now(), hours, sampleMs: SAMPLE_MS, samples: history.filter((x) => x.t >= min) });
});

app.post('/api/*splat', (req, res, next) => {
  if (controlOn()) return next();
  res.status(403).json({ error: 'Yazılım sadece izleme modunda (settings.json: control)' });
});

const fail = (res, e) => res.status(400).json({ error: e.message || String(e) });

app.post('/api/general/command', async (req, res) => {
  const on = !!req.body.on;
  try {
    await link.write(registers.general.enableCommand || registers.general.enable, on);
    addEvent(on ? 'info' : 'alarm', 'Genel radyant ' + (on ? 'açma' : 'kapatma') + ' komutu gönderildi');
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

// Alarm reset: registera 1 yazılır, pulseMs (varsayılan 1000 ms) sonra tekrar 0 yazılır.
// PLC biti kendisi sıfırlıyorsa registers.json -> general.alarmReset içine "pulseMs": 0 yazın.
let resetBusy = false;
app.post('/api/general/alarm-reset', async (req, res) => {
  const def = registers.general.alarmReset;
  if (resetBusy) return res.status(409).json({ error: 'Alarm reset komutu zaten gönderiliyor' });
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

app.post('/api/radiant/:id/command', async (req, res) => {
  const id = req.params.id;
  const on = !!req.body.on;
  try {
    await link.write((registers.radiants[id] || {}).command, on);
    addEvent('info', `Radyant ${id}: ${on ? 'çalıştır' : 'durdur'} komutu gönderildi`);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

app.post('/api/radiant/:id/mode', async (req, res) => {
  const id = req.params.id;
  const MODES = { off: 0, auto: 1, manual: 2 };
  const NAMES = { off: 'kapalı', auto: 'otomatik', manual: 'manuel' };
  const mode = req.body.mode || (req.body.auto ? 'auto' : 'manual');
  try {
    if (!Object.hasOwn(MODES, mode)) throw new Error('Geçersiz mod');
    await link.write((registers.radiants[id] || {}).modeCommand, MODES[mode]);
    addEvent('info', `Radyant ${id}: ${NAMES[mode]} moda alındı`);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

app.post('/api/zone/:id/setpoint', async (req, res) => {
  const id = req.params.id;
  const value = Number(req.body.value);
  const lim = layout.setpoint || { min: 5, max: 35 };
  try {
    if (!Number.isFinite(value) || value < lim.min || value > lim.max) {
      throw new Error(`Set değeri ${lim.min}–${lim.max} °C aralığında olmalı`);
    }
    const reg = registers.zones[id] || {};
    await link.write(reg.setpointWrite || reg.setpoint, value);
    addEvent('info', `Bölge ${id}: set değeri ${value.toFixed(1)} °C yapıldı`);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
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
    layout = readJson('layout.json', layout);
    const n = loadRegisters();
    addEvent('info', `Ayarlar yeniden yüklendi (${n} okuma noktası)`);
    broadcast({ type: 'reload' });
    broadcast({ type: 'state', state: snapshot() });
  }, 400);
});

loadRegisters();
link.start();

const port = Number(process.env.PORT) || (settings.web && settings.web.port) || 8080;
const host = (settings.web && settings.web.host) || '0.0.0.0';
server.listen(port, host, () => {
  console.log('\nRadyant BMS çalışıyor');
  console.log(`  Bu bilgisayar : http://localhost:${port}`);
  console.log(controlOn() ? '  Mod           : izleme + kontrol' : '  Mod           : sadece izleme');
  for (const list of host === '0.0.0.0' ? Object.values(os.networkInterfaces()) : []) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) console.log(`  Ağdan erişim  : http://${ni.address}:${port}`);
    }
  }
  console.log('');
});
