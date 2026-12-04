// Fabrika SCADA tek-giris baslatici.
// Tek bir executable (runtime\node.exe) calisir ve altta 3 SCADA uygulamasini baslatir.
// Arayuz: http://localhost:8080/  (tek ana baslik, oradan her bir SCADA'ya giris)
// Guncelleme: GitHub releases üzerinden otomatik indirilir ve uygulamayla degistirilir.

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const RUNTIME = path.join(ROOT, 'runtime', 'node.exe');
const APPS_DIR = path.join(ROOT, 'apps');
const LAUNCHER_DIR = __dirname;
const PUBLIC_DIR = path.join(LAUNCHER_DIR, 'public');
const VERSION_FILE = path.join(LAUNCHER_DIR, 'VERSION');
const GITHUB_REPO = 'dincer552/fabrikascada';
const LOCAL_VERSION = readLocalVersion();

const APP_PORT = { ahu01: 8081, ahu02: 8082, radyant: 8083 };
const APP_NAME = { ahu01: 'AHU-01 Kafeterya', ahu02: 'AHU-02 Erkek Soyunma Odasi', radyant: 'Radyant Isatici' };

const children = {}; // key -> { proc, port, pid, startTime, restartCount }

function readLocalVersion() {
  try {
    const v = fs.readFileSync(VERSION_FILE, 'utf8').trim();
    return v || '1.0.0';
  } catch { return '1.0.0'; }
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

// ---------- SCADA alt islemlerini baslat ----------
function startApp(key) {
  const appDir = path.join(APPS_DIR, key);
  const server = path.join(appDir, 'server.js');
  if (!fs.existsSync(server)) {
    log(`[baslat] ${key}: server.js bulunamadi, atlaniyor`);
    return;
  }
  const env = { ...process.env, PORT: String(APP_PORT[key]), CONFIG_DIR: path.join(appDir, 'config'), DATA_DIR: path.join(appDir, 'data') };
  const proc = spawn(RUNTIME, [server], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children[key] = { proc, port: APP_PORT[key], pid: proc.pid, startTime: Date.now(), restartCount: 0 };

  proc.stdout.on('data', (d) => log(`[${key}]`, d.toString().replace(/\n$/, '')));
  proc.stderr.on('data', (d) => log(`[${key} hata]`, d.toString().replace(/\n$/, '')));
  proc.on('exit', (code, signal) => {
    log(`[${key}] cikti kod=${code} sinyal=${signal}`);
    if (children[key] && children[key].restartCount < 5) {
      children[key].restartCount += 1;
      setTimeout(() => startApp(key), 2000);
    }
  });
  log(`[baslat] ${key} PID=${proc.pid} PORT=${APP_PORT[key]}`);
}

function startAll() {
  for (const key of Object.keys(APP_PORT)) startApp(key);
}

function stopAll() {
  for (const key of Object.keys(children)) {
    const c = children[key];
    if (c && c.proc && !c.proc.killed) {
      try { c.proc.kill('SIGTERM'); } catch { /* zaten kapaniyor */ }
    }
  }
}

// ---------- yanit yardimcilari ----------
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) { json(res, 404, { error: 'bulunamadi' }); return; }
    res.writeHead(200, { 'Content-Type': contentType + '; charset=utf-8' });
    res.end(data);
  });
}

// ---------- github release / guncelleme ----------
function ghGet(path, cb) {
  const opts = { hostname: 'api.github.com', port: 443, path, method: 'GET',
    headers: { 'User-Agent': 'fabrikascada-updater', 'Accept': 'application/vnd.github+json' } };
  const req = https.request(opts, (res) => {
    let data = '';
    res.on('data', (c) => data += c);
    res.on('end', () => cb(res.statusCode, data));
  });
  req.on('error', (e) => cb(null, JSON.stringify({ error: e.message })));
  req.end();
}

function compareVersions(a, b) {
  const norm = (v) => String(v).replace(/^v/i, '').split('.').map(Number);
  const A = norm(a), B = norm(b);
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    const x = A[i] || 0, y = B[i] || 0;
    if (x < y) return -1; if (x > y) return 1;
  }
  return 0;
}

function downloadZip(url, dest, cb) {
  https.get(url, { headers: { 'User-Agent': 'fabrikascada-updater' } }, (res) => {
    if (res.statusCode !== 200) { res.resume(); cb(new Error(`indirme hatasi HTTP ${res.statusCode}`)); return; }
    const file = fs.createWriteStream(dest);
    res.pipe(file);
    file.on('finish', () => file.close(cb));
    file.on('error', cb);
  }).on('error', cb);
}

function extractZip(zipPath, targetDir, cb) {
  // Sistemde unzip varsa (Git Bash / MSYS2) onu kullan; yoksa hata dondur.
  const { execFile } = require('child_process');
  execFile('unzip', ['-o', zipPath, '-d', targetDir], (err) => {
    if (err) cb(new Error('ZIP cikarilamadi: ' + (err && err.message ? err.message : String(err))));
    else cb(null);
  });
}

function handleUpdate(req, res) {
  const local = LOCAL_VERSION;
  ghGet(`/repos/${GITHUB_REPO}/releases/latest`, (status, body) => {
    if (!status) { json(res, 502, { ok: false, error: 'GitHub ulasilamadi', local }); return; }
    let release;
    try { release = JSON.parse(body); } catch { json(res, 502, { ok: false, error: 'gecersiz github yanıtı', local }); return; }
    if (release.tag_name == null) { json(res, 502, { ok: false, error: 'release yok', local, detail: release.message }); return; }
    const remote = release.tag_name;
    const cmp = compareVersions(remote, local);
    if (cmp <= 0) { json(res, 200, { ok: true, updated: false, local, remote, msg: 'zaten guncel' }); return; }
    const asset = (release.assets || []).find((a) => a.name && a.name.endsWith('.zip'));
    if (!asset) { json(res, 200, { ok: true, updated: false, local, remote, msg: 'yeni versiyon var ancak dosya asseti yok', releaseUrl: release.html_url }); return; }
    // Indir ve uygula (async). Gercekten cikarim/restart islemi buraya gelecek.
    const tmpZip = path.join(os.tmpdir(), `fabrikascada-${remote}.zip`);
    downloadZip(asset.browser_download_url, tmpZip, (err) => {
      if (err) { json(res, 502, { ok: false, error: err.message, local, remote }); return; }
      extractZip(tmpZip, ROOT, (err2) => {
        if (err2) { json(res, 502, { ok: false, error: err2.message, local, remote }); return; }
        json(res, 200, { ok: true, updated: true, local, remote, msg: 'guncelendi, yeniden baslatiliyor' });
        setTimeout(() => { process.exitCode = 100; stopAll(); process.exit(100); }, 1000);
      });
    });
  });
}

// ---------- http sunucu ----------
const app = (req, res) => {
  const url = req.url;
  if (url === '/' || url === '/index.html') {
    sendFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html');
  } else if (url === '/api/apps') {
    const out = {};
    for (const [key, c] of Object.entries(children)) {
      out[key] = { name: APP_NAME[key], port: c.port, pid: c.pid, alive: !!c.proc && !c.proc.killed, restartCount: c.restartCount };
    }
    json(res, 200, { version: LOCAL_VERSION, apps: out });
  } else if (url === '/api/update' && req.method === 'POST') {
    handleUpdate(req, res);
  } else if (url.startsWith('/public/')) {
    sendFile(res, path.join(PUBLIC_DIR, url.slice(8)), 'application/octet-stream');
  } else {
    json(res, 404, { error: 'yol bulunamadi' });
  }
};

const server = http.createServer(app);

process.on('SIGINT', () => { stopAll(); process.exit(0); });
process.on('SIGTERM', () => { stopAll(); process.exit(0); });

const PORT = Number(process.env.PORT) || 8080;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\nFabrika SCADA Merkezi calisiyor`);
  console.log(`  Ana ekran : http://localhost:${PORT}`);
  console.log(`  Surum     : ${LOCAL_VERSION}`);
  console.log(`  Uygulamalar:`);
  for (const [key, port] of Object.entries(APP_PORT)) console.log(`    ${APP_NAME[key]} : http://localhost:${port}`);
  console.log('');
  startAll();
});

module.exports = { startApp, stopAll, LOCAL_VERSION };
