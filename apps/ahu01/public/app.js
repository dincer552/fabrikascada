// AHU-01 ana sayfa: canlı değerler (WebSocket), 3D santral, kontrol ve olaylar.
import { AhuScene } from './scene.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

let cfg = null;
let state = null;
let events = [];
let wsUp = false;
let unseenAlarms = 0;
let scene = null;
let resetBusy = false;
const ui = { rows: {}, groups: {}, labels: {}, ctl: {} };
const pending = {}; // set değerleri: key -> { value, timer }

// ---------- biçimlendirme ----------
const meta = (k) => (cfg.points && cfg.points[k]) || {};
function decOf(k) {
  const d = meta(k).decimals ?? 1;
  const r = cfg.resolution ? cfg.resolution[k] : null;
  return r == null ? d : Math.min(d, r);
}
const val = (k) => (state && state.values ? state.values[k] ?? null : null);
const num = (k, v = val(k)) => (v == null ? '—' : Number(v).toFixed(decOf(k)));
const withUnit = (k, v = val(k)) => (v == null ? '—' : `${num(k, v)} ${meta(k).unit || ''}`.trim());
const ALARM_KEYS = () => Object.keys(cfg.points).filter((k) => meta(k).alarm);
// warn: bakım uyarısı (filtre kirli) — santrali ALARM durumuna almaz
const FAULT_KEYS = () => ALARM_KEYS().filter((k) => !meta(k).warn);
const WARN_KEYS = () => ALARM_KEYS().filter((k) => meta(k).warn);
const optText = (k, v) => { const o = meta(k).options || {}; return v == null ? '—' : o[String(v)] ?? String(v); };
const connected = () => !!(state && state.plc.connected && wsUp);

// ---------- kurulum ----------
function build() {
  document.title = cfg.title || 'AHU';
  $('brand-name').textContent = cfg.title || 'AHU';
  buildValues();
  buildControls();
  buildLabels();
}

const GROUP_COLOR = { temp: 'var(--heat)', flow: 'var(--accent)', saf: 'var(--air-sa)', eaf: 'var(--air-ra)', valve: '#9887ef', iaq: 'var(--s3)', state: 'var(--on)', alarm: 'var(--fault)' };

function buildValues() {
  const pane = $('pane-values');
  pane.replaceChildren();
  ui.rows = {};
  ui.groups = {};
  const defined = new Set(cfg.defined || []);
  for (const g of cfg.groups || []) {
    const keys = Object.keys(cfg.points).filter((k) => meta(k).group === g.id && defined.has(k));
    if (!keys.length) continue;
    const card = el('div', 'grp');
    card.style.setProperty('--gc', GROUP_COLOR[g.id] || 'var(--accent)');
    const head = el('div', 'grp-head');
    const sub = el('span', 'grp-sub');
    head.append(el('span', 'grp-name', g.name), sub);
    card.append(head);
    for (const k of keys) {
      const m = meta(k);
      const row = el('div', 'row');
      const v = el('span', 'row-val');
      row.append(el('span', 'row-lbl', m.label));
      let bar = null;
      if (m.unit === '%') {
        // yüzde çubukları aynı hizada: çubuk sağa yaslı, değer sabit genişlikte
        bar = el('span', 'bar');
        bar.style.marginLeft = 'auto';
        bar.append(el('i'));
        row.append(bar);
        v.style.marginLeft = '10px';
        v.style.minWidth = '64px';
        v.style.textAlign = 'right';
      }
      row.append(v);
      if (m.part) {
        row.addEventListener('mouseenter', () => hover(m.part, true));
        row.addEventListener('mouseleave', () => hover(m.part, false));
      }
      card.append(row);
      ui.rows[k] = { v, bar };
    }
    pane.append(card);
    ui.groups[g.id] = { card, sub };
  }
  // santral bilgisi
  const u = cfg.unit || {};
  const card = el('div', 'grp');
  card.style.setProperty('--gc', 'var(--muted)');
  const head = el('div', 'grp-head');
  head.append(el('span', 'grp-name', 'Santral bilgisi'), el('span', 'grp-sub', u.ref || ''));
  const dl = el('dl', 'info');
  const add = (a, b) => { if (b) dl.append(el('dt', null, a), el('dd', null, b)); };
  add('Model', `${u.make || ''} ${u.model || ''}`.trim());
  add('Tip', u.type);
  add('Nominal debi', u.nominalFlow ? `${u.nominalFlow} m³/h (taze ${u.designFreshFlow} / dönüş ${u.designReturnFlow})` : '');
  add('Ölçüler', u.dimensions);
  add('Üfleme fanı', u.saf ? `${u.saf.model} · ${u.saf.ratedKw} kW · ${u.saf.designRpm}/${u.saf.maxRpm} rpm` : '');
  add('Dönüş fanı', u.eaf ? `${u.eaf.model} · ${u.eaf.ratedKw} kW · ${u.eaf.designRpm}/${u.eaf.maxRpm} rpm` : '');
  add('Isıtıcı', u.heatingCoil);
  add('Soğutucu', u.coolingCoil);
  add('Filtreler', u.filters);
  card.append(head, dl);
  pane.append(card);
  ui.groups.info = { card };
}

function stepperCtl(key) {
  const c = cfg.controls[key];
  const row = el('div', 'ctl-row');
  const lbl = el('span', 'row-lbl', c.label);
  const box = el('div', 'stepper');
  const minus = el('button', null, '−');
  const plus = el('button', null, '+');
  const input = el('input');
  input.type = 'number';
  input.step = c.step;
  input.min = c.min;
  input.max = c.max;
  input.inputMode = 'decimal';
  const unit = el('span', 'u', c.unit || '');
  box.append(minus, input, unit, plus);
  row.append(lbl, box);
  minus.addEventListener('click', () => stepSet(key, -1));
  plus.addEventListener('click', () => stepSet(key, +1));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.dataset.cancel = '1'; input.blur(); } });
  input.addEventListener('blur', () => {
    if (input.dataset.cancel) { delete input.dataset.cancel; render(); return; }
    const v = Number(String(input.value).replace(',', '.'));
    const cur = pending[key] ? pending[key].value : val(key);
    if (!Number.isFinite(v) || v === cur) { render(); return; }
    queueSet(key, v, 0, true);
  });
  ui.ctl[key] = { minus, plus, input };
  return row;
}

function selectCtl(key) {
  const c = cfg.controls[key];
  const row = el('div', 'ctl-row');
  const seg = el('div', 'seg');
  const btns = (c.options || []).map((o) => {
    const b = el('button', null, o.text);
    b.addEventListener('click', () => {
      if (b.classList.contains('active')) return;
      if (window.confirm(`${c.label}: "${o.text}" yapılsın mı?`)) post(`/api/set/${key}`, { value: o.value });
    });
    seg.append(b);
    return { b, value: o.value };
  });
  row.append(el('span', 'row-lbl', c.label), seg);
  ui.ctl[key] = { seg: btns };
  return row;
}

function buildControls() {
  const pane = $('pane-control');
  pane.replaceChildren();
  ui.ctl = {};
  const C = cfg.controls || {};
  const card = (name, color) => {
    const c = el('div', 'grp');
    c.style.setProperty('--gc', color);
    const h = el('div', 'grp-head');
    h.append(el('span', 'grp-name', name));
    c.append(h);
    pane.append(c);
    return c;
  };

  const sys = card('Santral', 'var(--on)');
  const r1 = el('div', 'ctl-row');
  const runPill = el('span', 'pill', '—');
  r1.append(el('span', 'row-lbl', 'Çalışma durumu'), runPill);
  sys.append(r1);
  if (C.start) {
    const r2 = el('div', 'ctl-row');
    const l = el('span', 'row-lbl', 'Start / Stop komutu');
    l.append(el('span', 'hint', 'Santral BMS modundayken uygulanır'));
    const sw = el('button', 'switch big');
    sw.title = 'Santral start / stop';
    sw.addEventListener('click', () => askStart(!sw.classList.contains('on')));
    r2.append(l, sw);
    sys.append(r2);
    ui.ctl.start = { sw };
  }
  ui.ctl.runPill = runPill;

  const has = (k) => C[k] && C[k].type === 'number';
  const hasSel = (k) => C[k] && C[k].type === 'select';
  if (has('tempSet')) {
    const t = card('Sıcaklık', 'var(--heat)');
    if (hasSel('controlSel')) t.append(selectCtl('controlSel'));
    t.append(stepperCtl('tempSet'));
    const info = el('div', 'ctl-row');
    const cur = el('span', 'row-val');
    info.append(el('span', 'row-lbl', 'Üfleme / dönüş'), cur);
    t.append(info);
    ui.ctl.tempInfo = cur;
  }
  if (hasSel('mixMode') || has('mixManSet')) {
    const t = card('Karışım damperi', '#9887ef');
    if (hasSel('mixMode')) t.append(selectCtl('mixMode'));
    if (has('mixManSet')) {
      const r = stepperCtl('mixManSet');
      const hint = el('span', 'hint', 'Manuel modda uygulanır');
      r.querySelector('.row-lbl').append(hint);
      ui.ctl.mixHint = hint;
      t.append(r);
    }
    const info = el('div', 'ctl-row');
    const cur = el('span', 'row-val');
    info.append(el('span', 'row-lbl', 'Damper konumu'), cur);
    t.append(info);
    ui.ctl.mixInfo = cur;
  }
  if (has('co2Set')) {
    const t = card('Hava kalitesi', 'var(--s3)');
    t.append(stepperCtl('co2Set'));
    const info = el('div', 'ctl-row');
    const cur = el('span', 'row-val');
    info.append(el('span', 'row-lbl', 'Dönüş CO₂'), cur);
    t.append(info);
    ui.ctl.co2Info = cur;
  }
  const flows = ['safMinFlow', 'safMaxFlow', 'eafMinFlow', 'eafMaxFlow'].filter(has);
  if (flows.length) {
    const t = card('Hava debisi sınırları', 'var(--accent)');
    for (const k of flows) t.append(stepperCtl(k));
  }
  const note = el('div', 'note');
  pane.append(note);
  ui.ctl.note = note;
}

// 3D etiketleri
function lbl(id, title, color, mini) {
  const box = el('div', 'lbl' + (mini ? ' mini' : ''));
  box.style.setProperty('--c', color);
  const t = el('div', 'lbl-t');
  const dot = el('span', 'dot');
  dot.hidden = true;
  const tt = el('span', null, title);
  t.append(dot, tt);
  box.append(t);
  const v = el('div', 'lbl-v');
  const s = el('div', 'lbl-s');
  if (!mini) box.append(v, s);
  ui.labels[id] = { box, v, s, dot, tt, title };
  if (scene) scene.attachLabel(id, box);
  box.addEventListener('mouseenter', () => hover(id, true));
  box.addEventListener('mouseleave', () => hover(id, false));
}
function buildLabels() {
  ui.labels = {};
  lbl('oa', 'Dış hava', 'var(--air-oa)');
  lbl('ex', 'Egzoz havası', 'var(--air-ex)');
  lbl('ra', 'Dönüş havası', 'var(--air-ra)');
  lbl('sa', 'Üfleme havası', 'var(--air-sa)');
  lbl('damper', 'Karışım damperi', '#9887ef');
  lbl('eaf', 'Dönüş fanı', 'var(--air-ra)');
  lbl('heat', 'Isıtıcı batarya', 'var(--heat)');
  lbl('cool', 'Soğutucu batarya', 'var(--cold)');
  lbl('saf', 'Üfleme fanı', 'var(--air-sa)');
  lbl('g4', 'G4 panel filtre', '#c9cdc5', true);
  lbl('f7', 'F7 torba filtre', '#f1ead2', true);
}

// parça vurgusu (yan panel <-> 3D)
const LABEL_OF = { oa: 'oa', oaDamper: 'oa', exDamper: 'ex', ra: 'ra', sa: 'sa', ex: 'ex', saf: 'saf', eaf: 'eaf', heat: 'heat', cool: 'cool', damper: 'damper', g4: 'g4', f7: 'f7' };
function hover(part, on) {
  if (scene) scene.highlight(part, on);
  const l = ui.labels[LABEL_OF[part]];
  if (l) l.box.classList.toggle('hl', on);
}
const GROUP_OF = { oa: 'temp', oaDamper: 'valve', exDamper: 'valve', sa: 'temp', ra: 'temp', ex: 'valve', damper: 'valve', heat: 'valve', cool: 'valve', saf: 'saf', eaf: 'eaf', g4: 'info', f7: 'info' };
function pick(part) {
  const g = ui.groups[GROUP_OF[part]];
  if (!g) return;
  selectTab('values');
  g.card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  g.card.classList.add('flash');
  setTimeout(() => g.card.classList.remove('flash'), 1400);
}

// ---------- çizim ----------
function unitStatus() {
  if (!connected()) return 'na';
  const alarm = FAULT_KEYS().some((k) => val(k) === true);
  if (alarm) return 'alarm';
  return val('run') ? 'on' : 'off';
}
const STATUS_TXT = { on: 'ÇALIŞIYOR', off: 'DURUYOR', alarm: 'ALARM', na: '—' };

function render() {
  if (!cfg || !state) return;
  const up = connected();
  const st = unitStatus();
  const p = state.plc;

  // üst bar
  const sEl = $('st-state');
  sEl.textContent = STATUS_TXT[st];
  sEl.className = 'stat-val' + (st === 'on' ? ' good' : st === 'alarm' ? ' bad' : st === 'off' ? ' idle' : '');
  $('st-sa').textContent = up ? withUnit('saTemp') : '—';
  $('st-flow').textContent = up ? withUnit('safFlow') : '—';
  $('st-co2').textContent = up ? withUnit('co2') : '—';

  const conn = $('conn');
  if (!wsUp) { conn.dataset.state = 'down'; $('conn-txt').textContent = 'Sunucu bağlantısı yok'; }
  else if (p.connected) { conn.dataset.state = 'ok'; $('conn-txt').textContent = `PLC bağlı · ${p.host}`; }
  else { conn.dataset.state = 'down'; $('conn-txt').textContent = `PLC bağlantısı yok · ${p.host}`; }

  const activeAlarms = up ? FAULT_KEYS().filter((k) => val(k) === true) : [];
  const activeWarns = up ? WARN_KEYS().filter((k) => val(k) === true) : [];
  const banner = $('banner');
  let msg = '', err = false;
  if (!wsUp) { msg = 'BMS sunucusuna ulaşılamıyor, yeniden bağlanılıyor…'; err = true; }
  else if (p.configError) { msg = p.configError; err = true; }
  else if (!p.connected) { msg = `PLC'ye bağlanılamıyor (${p.host}:${p.port}, unit ${p.unitId})${p.error ? ' — ' + p.error : ''}. Değerler güncel değil.`; err = true; }
  else if (!p.points) msg = 'PLC bağlı ancak henüz register tanımlı değil. config/registers.json dosyasını doldurduğunuzda değerler otomatik görünecek.';
  else if (activeAlarms.length) {
    msg = `Aktif alarm: ${activeAlarms.map((k) => meta(k).label).join(', ')}`;
    if (activeWarns.length) msg += ` · Bakım: ${activeWarns.map((k) => `${meta(k).short || meta(k).label} ${(meta(k).on || '').toLocaleLowerCase('tr')}`).join(', ')}`;
    err = true;
  } else if (activeWarns.length) msg = `Bakım uyarısı: ${activeWarns.map((k) => `${meta(k).short || meta(k).label} ${(meta(k).on || 'aktif').toLocaleLowerCase('tr')}`).join(', ')} — filtreyi değiştirip alarmı resetleyin.`;
  else if (p.error) msg = `PLC bazı adresleri okuyamadı: ${p.error}`;
  banner.hidden = !msg;
  banner.textContent = msg;
  banner.classList.toggle('err', err);

  // alarm reset: alarm varken kırmızı; register tanımlı değilse / PLC yoksa pasif
  const rb = $('reset-btn');
  const anyAlarm = up && ALARM_KEYS().some((k) => val(k) === true);
  rb.disabled = resetBusy || !state.can.reset || !up;
  rb.classList.toggle('alert', anyAlarm);
  rb.textContent = resetBusy ? 'Gönderiliyor…' : 'Alarm Reset';
  rb.title = p.readOnly ? 'Yazılım sadece izleme modunda'
    : !state.can.reset ? 'Alarm reset registerı tanımlı değil (config/registers.json → reset)'
    : !up ? 'PLC bağlantısı yok'
    : 'Santral alarmlarını resetle';

  // sol üst anahtar
  const master = $('master');
  master.dataset.state = st;
  $('master-st').textContent = STATUS_TXT[st];
  const cmd = val('start');
  $('master-desc').textContent = cmd == null ? 'Santral start / stop' : `BMS komutu: ${cmd ? 'START' : 'STOP'}`;
  const msw = $('master-sw');
  msw.classList.toggle('on', cmd === true);
  msw.disabled = !up || !state.can.start || cmd == null;

  renderValues(up);
  renderControls(up);
  renderLabels(up);
  updateScene(up);
}

function renderValues(up) {
  for (const [k, r] of Object.entries(ui.rows)) {
    const m = meta(k);
    const v = up ? val(k) : null;
    r.v.replaceChildren();
    r.v.className = 'row-val';
    if (m.kind === 'enum') {
      const pill = el('span', 'pill' + (v == null ? '' : ' mode'), optText(k, v));
      r.v.append(pill);
    } else if (m.kind === 'bit') {
      const pill = el('span', 'pill');
      if (v == null) pill.textContent = '—';
      else if (m.alarm) { pill.textContent = v ? m.on || 'AKTİF' : m.off || 'Normal'; pill.className = 'pill ' + (v ? (m.warn ? 'warn' : 'fault') : 'ok'); }
      else {
        pill.textContent = v ? m.on || 'Açık' : m.off || 'Kapalı';
        const cls = v ? (k === 'heatDemand' ? 'heat' : k === 'coolDemand' ? 'cold' : 'on') : '';
        pill.className = 'pill ' + cls;
      }
      r.v.append(pill);
    } else {
      if (v == null) r.v.classList.add('na');
      if ((k === 'safMotorTemp' || k === 'eafMotorTemp') && v != null && v >= (cfg.motorTempWarn ?? 999)) r.v.classList.add('warn');
      r.v.append(num(k, v));
      if (m.unit && v != null) r.v.append(el('small', null, m.unit));
      if (r.bar) r.bar.firstChild.style.width = `${v == null ? 0 : Math.max(0, Math.min(100, v))}%`;
    }
  }
  const g = ui.groups;
  const sub = (id, text) => { if (g[id]) g[id].sub.textContent = up ? text : ''; };
  const n = FAULT_KEYS().filter((k) => val(k) === true).length;
  const nw = WARN_KEYS().filter((k) => val(k) === true).length;
  sub('alarm', n ? `${n} aktif${nw ? ` · ${nw} bakım` : ''}` : nw ? `${nw} bakım uyarısı` : 'Aktif alarm yok');
  if (g.alarm) g.alarm.sub.style.color = up && n ? 'var(--fault)' : up && nw ? 'var(--warn)' : '';
  sub('valve', val('mixMode') == null ? '' : `damper ${optText('mixMode', val('mixMode')).toLocaleLowerCase('tr')}`);
  sub('saf', val('safStart') == null ? '' : val('safStart') ? 'Çalışıyor' : 'Duruyor');
  sub('eaf', val('eafStart') == null ? '' : val('eafStart') ? 'Çalışıyor' : 'Duruyor');
  sub('temp', val('tempCtrlSet') == null ? '' : `set ${withUnit('tempCtrlSet')}`);
  sub('flow', val('safFlow') == null || !cfg.unit.nominalFlow ? '' : `nominalin %${Math.round((val('safFlow') / cfg.unit.nominalFlow) * 100)}`);
}

function renderControls(up) {
  const c = ui.ctl;
  const run = val('run');
  if (c.runPill) {
    c.runPill.textContent = !up || run == null ? '—' : run ? 'Çalışıyor' : 'Duruyor';
    c.runPill.className = 'pill' + (up && run ? ' on' : '');
  }
  if (c.start) {
    c.start.sw.classList.toggle('on', val('start') === true);
    c.start.sw.disabled = !up || !state.can.start || val('start') == null;
  }
  for (const [k, ctl] of Object.entries(c)) {
    if (ctl && ctl.seg) {
      const v = val(k);
      for (const o of ctl.seg) {
        o.b.classList.toggle('active', up && v === o.value);
        o.b.disabled = !up || !state.can[k];
      }
      continue;
    }
    if (!ctl || !ctl.input) continue;
    const pend = pending[k];
    const v = pend ? pend.value : val(k);
    const dec = cfg.controls[k].decimals ?? 0;
    if (document.activeElement !== ctl.input) ctl.input.value = v == null ? '' : Number(v).toFixed(dec);
    ctl.input.placeholder = '—';
    ctl.input.classList.toggle('pending', !!pend);
    const can = up && state.can[k] && v != null;
    ctl.minus.disabled = ctl.plus.disabled = ctl.input.disabled = !can;
  }
  if (c.tempInfo) c.tempInfo.textContent = up ? `${num('saTemp')} / ${num('raTemp')} °C` : '—';
  if (c.co2Info) c.co2Info.textContent = up ? withUnit('co2') : '—';
  if (c.mixInfo) c.mixInfo.textContent = !up ? '—' : val('mixFb') != null ? `${withUnit('mixFb')} · çıkış ${withUnit('mixDamper')}` : withUnit('mixDamper');
  if (c.mixHint) c.mixHint.textContent = up && val('mixMode') != null && val('mixMode') !== 1 ? `Şu an ${optText('mixMode', val('mixMode')).toLocaleLowerCase('tr')}; manuel modda uygulanır` : 'Manuel modda uygulanır';
  const notes = [];
  if (state.plc.readOnly) notes.push('Yazılım sadece izleme modunda (settings.json → control: false); PLC\'ye komut gönderilmez.');
  else if (!up) notes.push('PLC bağlantısı olmadığı için komut gönderilemez.');
  else notes.push('Set değerleri değiştirildikten kısa süre sonra PLC\'ye yazılır. Değeri doğrudan yazıp Enter\'a da basabilirsiniz.');
  c.note.textContent = notes.join(' ');
}

function setLbl(id, value, sub, opts = {}) {
  const l = ui.labels[id];
  if (!l) return;
  if (l.v) {
    l.v.replaceChildren();
    if (value && typeof value === 'object') { l.v.append(value.v); if (value.u) l.v.append(el('small', null, value.u)); } else l.v.textContent = value ?? '—';
  }
  if (l.s) l.s.innerHTML = sub || '';
  l.dot.hidden = opts.dot == null;
  l.dot.className = 'dot' + (opts.dot ? ' on' : '');
  l.tt.textContent = opts.title || l.title;
  l.box.classList.toggle('alarm', !!opts.alarm);
}
const vu = (k, up) => (up && val(k) != null ? { v: num(k), u: meta(k).unit } : '—');
const b = (k, up) => (up && val(k) != null ? `<b>${num(k)}</b> ${meta(k).unit || ''}` : '—');

function renderLabels(up) {
  const dmp = (k) => (up && val(k) != null ? `Damper <b>${num(k)}</b> %` : '');
  setLbl('oa', vu('oaTemp', up), dmp('oaFb'));
  setLbl('ra', vu('raTemp', up), `CO₂ ${b('co2', up)}<br>Debi ${b('eafFlow', up)}`);
  setLbl('sa', vu('saTemp', up), `Set ${b('tempCtrlSet', up)}<br>Debi ${b('safFlow', up)}`);
  const recirc = (cfg.mixDamper || {}).meaning !== 'fresh';
  const mode = up && val('mixMode') != null ? optText('mixMode', val('mixMode')) : null;
  // ana değer: damper geri bildirimi (gerçek konum); yoksa PLC çıkışı
  const hasFb = up && val('mixFb') != null;
  setLbl('damper', vu(hasFb ? 'mixFb' : 'mixDamper', up),
    `${hasFb ? `taze havanın tersi · çıkış ${b('mixDamper', up)}` : recirc ? 'dönüş havası açıklığı' : 'taze hava açıklığı'}${mode ? `<br>Mod <b>${mode}</b>` : ''}`);
  const fan = (p) => {
    const warn = up && val(`${p}MotorTemp`) != null && val(`${p}MotorTemp`) >= (cfg.motorTempWarn ?? 999);
    setLbl(p, up && val(`${p}Rpm`) != null ? { v: num(`${p}Rpm`), u: 'rpm' } : '—',
      `Hız ${b(`${p}Pct`, up)} · ${b(`${p}Power`, up)}<br>${b(`${p}Pressure`, up)} · Motor ${b(`${p}MotorTemp`, up)}`,
      { dot: up && val(`${p}Start`) != null ? val(`${p}Start`) : null, alarm: warn });
  };
  fan('saf');
  fan('eaf');
  const frost = up && val('frostProt') === true;
  setLbl('heat', vu('heatValve', up), up && val('heatDemand') != null ? `vana · talep ${val('heatDemand') ? '<b>var</b>' : 'yok'}` : 'vana',
    { dot: up && val('heatDemand') != null ? val('heatDemand') : null, alarm: frost, title: frost ? 'Isıtıcı · DONMA ALARMI' : null });
  setLbl('cool', vu('coolValve', up), up && val('coolDemand') != null ? `vana · talep ${val('coolDemand') ? '<b>var</b>' : 'yok'}` : 'vana',
    { dot: up && val('coolDemand') != null ? val('coolDemand') : null });
  setLbl('ex', vu('exFb', up), 'damper konumu');
  for (const [id, k, name] of [['g4', 'fil1Alarm', 'G4 panel filtre'], ['f7', 'fil2Alarm', 'F7 torba filtre']]) {
    const dirty = up && val(k) === true;
    setLbl(id, null, '', { title: dirty ? `${name} · KİRLİ` : name, alarm: false });
    ui.labels[id].box.classList.toggle('warn', dirty);
  }
}

const pct01 = (x) => (x == null ? null : Math.max(0, Math.min(1, x / 100)));

function updateScene(up) {
  if (!scene) return;
  const u = cfg.unit || {};
  const v = (k) => (up ? val(k) : null);
  const ratio = (x, d) => (x == null || !d ? null : x / d);
  const fanSpeed = (p) => {
    const rpm = v(`${p}Rpm`);
    if (rpm != null) return rpm / ((u[p] && u[p].maxRpm) || 3000);
    const pct = v(`${p}Pct`);
    if (pct != null) return pct / 100;
    return v(`${p}Start`) ? 0.85 : 0;
  };
  const flow = (p, k) => {
    const q = v(k);
    if (q != null) return q;
    const rpm = v(`${p}Rpm`);
    if (rpm != null && u[p]) return (u.nominalFlow || 5200) * ratio(rpm, u[p].designRpm);
    const pct = v(`${p}Pct`);
    if (pct != null) return (u.nominalFlow || 5200) * pct / 100;
    return null;
  };
  const md = v((cfg.mixDamper || {}).point || 'mixDamper');
  const recirc = md == null ? 0 : (cfg.mixDamper || {}).meaning === 'fresh' ? 1 - md / 100 : md / 100;
  const frost = v('frostProt') === true;
  const g4Dirty = v('fil1Alarm') === true, f7Dirty = v('fil2Alarm') === true;
  // genel alarm sadece donma / filtre kaynaklıysa kabini kırmızı yakma (o parçalar kendisi gösteriyor)
  const unitAlarm = ['fireAlarm', 'emrAlarm', 'phaseAlarm', 'extSwAlarm', 'aSumAlarm'].some((k) => v(k) === true)
    || (v('sumAlarm') === true && !frost && !g4Dirty && !f7Dirty);
  const warn = (p) => v(`${p}MotorTemp`) != null && v(`${p}MotorTemp`) >= (cfg.motorTempWarn ?? 999);
  scene.update({
    nominal: u.nominalFlow || 5200,
    safFlow: up ? flow('saf', 'safFlow') : 0,
    eafFlow: up ? flow('eaf', 'eafFlow') : 0,
    safSpeed: fanSpeed('saf'),
    eafSpeed: fanSpeed('eaf'),
    mix: recirc,
    heat: v('heatValve') == null ? 0 : v('heatValve') / 100,
    cool: v('coolValve') == null ? 0 : v('coolValve') / 100,
    frost,
    alarm: unitAlarm,
    g4Dirty,
    f7Dirty,
    safWarn: warn('saf'),
    eafWarn: warn('eaf'),
    run: v('run') === true || (v('safFlow') ?? 0) > (u.nominalFlow || 5200) * 0.05,
    dampers: { mix: pct01(v('mixFb')), oa: pct01(v('oaFb')), ex: pct01(v('exFb')) },
  });
}

function renderEvents() {
  const pane = $('pane-events');
  pane.replaceChildren();
  if (!events.length) { pane.append(el('div', 'empty', 'Henüz olay yok')); return; }
  for (const ev of events.slice(0, 120)) {
    const row = el('div', `event ${ev.level}`);
    const d = new Date(ev.ts);
    const t = el('time', null, `${d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('tr-TR')}`);
    row.append(t, el('span', null, ev.text));
    pane.append(row);
  }
}
function updateBadge() {
  const b2 = $('ev-badge');
  b2.hidden = unseenAlarms === 0;
  b2.textContent = unseenAlarms;
}

// ---------- komutlar ----------
function toast(text, err) {
  const t = el('div', 'toast' + (err ? ' err' : ''), text);
  $('toasts').append(t);
  setTimeout(() => t.remove(), 4000);
}
async function post(url, body) {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Hata ${res.status}`);
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}
function askStart(on) {
  const q = on ? 'Santrale START komutu gönderilsin mi?' : 'Santrale STOP komutu gönderilsin mi? Fanlar duracak.';
  if (window.confirm(q)) post('/api/start', { on });
}
$('master-sw').addEventListener('click', () => askStart(!$('master-sw').classList.contains('on')));
$('reset-btn').addEventListener('click', async () => {
  if (!window.confirm('Alarm reset komutu PLC\'ye gönderilsin mi?')) return;
  resetBusy = true;
  render();
  if (await post('/api/reset', {})) toast('Alarm reset gönderildi');
  resetBusy = false;
  render();
});

function queueSet(key, raw, delay, typed) {
  const c = cfg.controls[key];
  const q = typed ? 10 ** -(c.decimals ?? 0) : c.step; // +/- adım adım, elle yazılan değer olduğu gibi
  const value = Math.min(c.max, Math.max(c.min, Math.round(raw / q) * q));
  const fixed = Number(value.toFixed(c.decimals ?? 0));
  if (pending[key]) clearTimeout(pending[key].timer);
  // art arda tıklamaları tek yazma komutunda topla
  const entry = { value: fixed };
  entry.timer = setTimeout(async () => {
    await post(`/api/set/${key}`, { value: fixed });
    if (pending[key] === entry) delete pending[key];
    render();
  }, delay);
  pending[key] = entry;
  render();
}
function stepSet(key, dir) {
  const c = cfg.controls[key];
  const cur = pending[key] ? pending[key].value : val(key);
  if (cur == null) return;
  queueSet(key, cur + dir * c.step, 700);
}

// ---------- sekmeler ----------
function selectTab(name) {
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === name);
  for (const p of ['values', 'control', 'events']) $(`pane-${p}`).hidden = p !== name;
  if (name === 'events') { unseenAlarms = 0; updateBadge(); }
}
for (const tab of document.querySelectorAll('.tab')) tab.addEventListener('click', () => selectTab(tab.dataset.tab));

// ---------- 3D görünüm kontrolleri ----------
for (const btn of document.querySelectorAll('#cam-seg button')) {
  btn.addEventListener('click', () => {
    for (const x of document.querySelectorAll('#cam-seg button')) x.classList.toggle('active', x === btn);
    if (scene) scene.setCamera(btn.dataset.cam);
  });
}
$('tg-labels').addEventListener('click', () => {
  const on = !$('tg-labels').classList.contains('active');
  $('tg-labels').classList.toggle('active', on);
  if (scene) scene.setLabelsVisible(on);
});
const CASING = [['glass', 'şeffaf'], ['solid', 'kapalı'], ['none', 'gizli']];
let casingIdx = 0;
$('tg-casing').addEventListener('click', () => {
  casingIdx = (casingIdx + 1) % CASING.length;
  $('tg-casing').textContent = `Kabin: ${CASING[casingIdx][1]}`;
  if (scene) scene.setCasing(CASING[casingIdx][0]);
});

// ---------- canlı bağlantı ----------
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { wsUp = true; };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.type === 'init') { state = msg.state; events = msg.events; renderEvents(); render(); }
    else if (msg.type === 'state') { state = msg.state; render(); }
    else if (msg.type === 'event') {
      events.unshift(msg.event);
      if (msg.event.level === 'alarm' && $('pane-events').hidden) { unseenAlarms++; updateBadge(); }
      renderEvents();
    } else if (msg.type === 'reload') {
      fetch('/api/config').then((r) => r.json()).then((c) => { cfg = c; buildValues(); buildControls(); render(); });
    }
  };
  ws.onclose = () => { wsUp = false; render(); setTimeout(connect, 2000); };
  ws.onerror = () => ws.close();
}

setInterval(() => { $('clock').textContent = new Date().toLocaleString('tr-TR'); }, 1000);
$('clock').textContent = new Date().toLocaleString('tr-TR');

fetch('/api/config').then((r) => r.json()).then((c) => {
  cfg = c;
  try {
    scene = new AhuScene($('view'), { unit: cfg.unit, onPick: pick });
  } catch (e) {
    console.error(e);
    $('view-msg').hidden = false;
    $('view-msg').textContent = '3D görünüm açılamadı (tarayıcı WebGL desteklemiyor olabilir). Değerler sağ panelde güncellenmeye devam eder.';
    $('legend3d').hidden = true;
  }
  build();
  connect();
});
