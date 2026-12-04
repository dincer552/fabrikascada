// AHU-02 ana sayfa: canlı değerler (WebSocket), 3D santral, kontrol ve olaylar.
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
// warn: uyarı (filtre kirli, manuel mod, fan uyarıları) — santrali ALARM durumuna almaz
const FAULT_KEYS = () => ALARM_KEYS().filter((k) => !meta(k).warn);
const WARN_KEYS = () => ALARM_KEYS().filter((k) => meta(k).warn);
const nameOf = (k) => meta(k).short || meta(k).label || k;
const activeOf = (keys) => keys.filter((k) => val(k) === true);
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

const GROUP_COLOR = { temp: 'var(--heat)', flow: 'var(--accent)', saf: 'var(--air-sa)', eaf: 'var(--air-ra)', hr: '#e0a030', valve: '#9887ef', iaq: 'var(--s3)', state: 'var(--on)', alarm: 'var(--fault)',
  filter: 'var(--warn)', ctrlAlm: '#9887ef', safAlm: 'var(--air-sa)', eafAlm: 'var(--air-ra)' };

// katlanır gruplar (ahu.json -> groups[].collapsed): kapalıyken sadece aktif alarm satırları görünür
const foldKey = (id) => `ahu-grp:${cfg.slug || 'ahu'}:${id}`;
function isOpen(g) {
  try { const s = localStorage.getItem(foldKey(g.id)); if (s != null) return s === '1'; } catch { /* depolama yok */ }
  return !g.collapsed;
}
function setOpen(id, open) { try { localStorage.setItem(foldKey(id), open ? '1' : '0'); } catch { /* depolama yok */ } }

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
    const foldable = g.collapsed != null;
    if (foldable) {
      head.classList.add('fold');
      head.title = 'Aç / kapat';
      head.prepend(el('span', 'chev', '›'));
      head.addEventListener('click', () => {
        const st = ui.groups[g.id];
        st.open = !st.open;
        setOpen(g.id, st.open);
        render();
      });
    }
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
      ui.rows[k] = { v, bar, row, group: g.id };
    }
    pane.append(card);
    ui.groups[g.id] = { card, sub, keys, foldable, open: foldable ? isOpen(g) : true };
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
  add('Tasarım debisi', u.designSupplyFlow ? `üfleme ${u.designSupplyFlow} / dönüş ${u.designReturnFlow} m³/h` : u.nominalFlow ? `${u.nominalFlow} m³/h` : '');
  add('Ölçüler', u.dimensions);
  add('Üfleme fanı', u.saf ? `${u.saf.model} · ${u.saf.ratedKw} kW · ${u.saf.designRpm}/${u.saf.maxRpm} rpm` : '');
  add('Dönüş fanı', u.eaf ? `${u.eaf.model} · ${u.eaf.ratedKw} kW · ${u.eaf.designRpm}/${u.eaf.maxRpm} rpm` : '');
  add('Isı geri kazanım', u.heatRecovery);
  add('Ön ısıtıcı', u.preheatCoil);
  add('Soğutucu', u.coolingCoil);
  add('Son ısıtıcı', u.reheatCoil);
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
  lbl('pre', 'Ön ısıtıcı', 'var(--heat)');
  lbl('hx', 'Plakalı eşanjör', '#e0a030');
  lbl('eaf', 'Dönüş fanı', 'var(--air-ra)');
  lbl('cool', 'Soğutucu batarya', 'var(--cold)');
  lbl('reheat', 'Son ısıtıcı', 'var(--heat)');
  lbl('saf', 'Üfleme fanı', 'var(--air-sa)');
  lbl('f1', 'Taze hava filtresi G4 + F7', '#c9cdc5', true);
  lbl('f2', 'Dönüş filtresi G4 + F7', '#f1ead2', true);
}

// parça vurgusu (yan panel <-> 3D)
const LABEL_OF = { oa: 'oa', oaDamper: 'oa', exDamper: 'ex', ra: 'ra', sa: 'sa', ex: 'ex', saf: 'saf', eaf: 'eaf', pre: 'pre', cool: 'cool', reheat: 'reheat', hx: 'hx', bypass: 'hx',
  f1: 'f1', f2: 'f2', g4s: 'f1', f7s: 'f1', g4r: 'f2', f7r: 'f2' };
function hover(part, on) {
  if (scene) scene.highlight(part, on);
  const l = ui.labels[LABEL_OF[part]];
  if (l) l.box.classList.toggle('hl', on);
}
const GROUP_OF = { oa: 'temp', oaDamper: 'ctrlAlm', exDamper: 'ctrlAlm', sa: 'temp', ra: 'temp', ex: 'flow', hx: 'hr', bypass: 'hr', pre: 'valve', cool: 'valve', reheat: 'valve', saf: 'saf', eaf: 'eaf',
  f1: 'filter', f2: 'filter', g4s: 'filter', f7s: 'filter', g4r: 'filter', f7r: 'filter' };
function pick(part) {
  const g = ui.groups[GROUP_OF[part]];
  if (!g) return;
  if (g.foldable && !g.open) { g.open = true; render(); }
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
    msg = `Aktif alarm: ${listNames(activeAlarms)}`;
    if (activeWarns.length) msg += ` · Uyarı: ${listNames(activeWarns, true)}`;
    err = true;
  } else if (activeWarns.length) {
    msg = `Uyarı: ${listNames(activeWarns, true)}`;
    if (activeWarns.every((k) => meta(k).maint)) msg += ' — filtreyi değiştirip alarmı resetleyin.';
  }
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

// üst bant listesi: uzun listeleri kısalt ("+N")
function listNames(keys, withState) {
  const txt = keys.map((k) => (withState && meta(k).on ? `${nameOf(k)} ${meta(k).on.toLocaleLowerCase('tr')}` : nameOf(k)));
  return txt.length > 6 ? `${txt.slice(0, 6).join(', ')} +${txt.length - 6}` : txt.join(', ');
}

function renderValues(up) {
  for (const [k, r] of Object.entries(ui.rows)) {
    const gs = ui.groups[r.group];
    // kapalı grupta sadece aktif alarmlar görünür
    r.row.hidden = !!(gs && !gs.open && !(up && meta(k).alarm && val(k) === true));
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
  // alarm içeren her grubun başlığında kendi sayacı
  for (const [id, gs] of Object.entries(g)) {
    if (!gs.keys) continue;
    const ak = gs.keys.filter((k) => meta(k).alarm);
    if (gs.foldable) gs.card.classList.toggle('open', gs.open);
    if (!ak.length) continue;
    const n = up ? activeOf(ak.filter((k) => !meta(k).warn)).length : 0;
    const nw = up ? activeOf(ak.filter((k) => meta(k).warn)).length : 0;
    const allMaint = ak.every((k) => meta(k).maint);
    sub(id, n ? `${n} aktif${nw ? ` · ${nw} uyarı` : ''}` : nw ? `${nw} ${allMaint ? 'kirli' : 'uyarı'}` : allMaint ? 'Temiz' : 'Aktif alarm yok');
    gs.sub.style.color = up && n ? 'var(--fault)' : up && nw ? 'var(--warn)' : '';
  }
  sub('hr', val('exchanger') == null ? '' : `bypass %${Math.round(bypassPct() ?? 0)}`);
  sub('valve', val('heatDemand') == null ? '' : val('heatDemand') ? 'ısıtma talebi var' : val('coolDemand') ? 'soğutma talebi var' : 'talep yok');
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
  l.box.classList.toggle('warn', !!opts.warn && !opts.alarm);
}

// 3D etiketine bağlı parçalardaki aktif alarm / uyarılar (ahu.json -> points.*.part, tag)
function partAlarms(id, up) {
  if (!up) return { fault: [], warn: [] };
  const keys = ALARM_KEYS().filter((k) => meta(k).part && LABEL_OF[meta(k).part] === id && val(k) === true);
  return { fault: keys.filter((k) => !meta(k).warn), warn: keys.filter((k) => meta(k).warn) };
}
// etiket başlığı: "Üfleme fanı · MOTOR KORUMA", ariza kırmızı, uyarı sarı
function labelStatus(id, base, up) {
  const { fault, warn } = partAlarms(id, up);
  const tags = [...new Set([...fault, ...warn].map((k) => meta(k).tag || (meta(k).warn ? 'UYARI' : 'ALARM')))];
  const title = tags.length ? `${base} · ${tags.slice(0, 2).join(' · ')}${tags.length > 2 ? ` +${tags.length - 2}` : ''}` : null;
  return { title, alarm: fault.length > 0, warn: warn.length > 0 };
}
const vu = (k, up) => (up && val(k) != null ? { v: num(k), u: meta(k).unit } : '—');
const b = (k, up) => (up && val(k) != null ? `<b>${num(k)}</b> ${meta(k).unit || ''}` : '—');

// bypass damperi açıklığı (%): exchanger.meaning = "recovery" ise 100 - IR10, "bypass" ise IR10
function bypassPct() {
  const x = cfg.exchanger || {};
  const raw = val(x.point || 'exchanger');
  if (raw == null) return null;
  return Math.max(0, Math.min(100, x.meaning === 'bypass' ? raw : 100 - raw));
}
const recoveryPct = () => { const bp = bypassPct(); return bp == null ? null : 100 - bp; };

function renderLabels(up) {
  setLbl('oa', vu('oaTemp', up), '', labelStatus('oa', 'Dış hava', up));
  setLbl('ra', vu('raTemp', up), `CO₂ ${b('co2', up)}`);
  setLbl('sa', vu('saTemp', up), `Set ${b('tempCtrlSet', up)}<br>Debi ${b('safFlow', up)}`);
  setLbl('ex', vu('eafFlow', up), 'egzoz edilen debi', labelStatus('ex', 'Egzoz havası', up));
  // plakalı eşanjör: ana değer ısı geri kazanım oranı, alt satırda bypass damperi
  const rec = up ? recoveryPct() : null;
  setLbl('hx', rec == null ? '—' : { v: Math.round(rec), u: '%' },
    rec == null ? 'ısı geri kazanım' : `ısı geri kazanım<br>Bypass <b>${Math.round(100 - rec)}</b> %`, labelStatus('hx', 'Plakalı eşanjör', up));
  const fan = (p, name) => {
    const hot = up && val(`${p}MotorTemp`) != null && val(`${p}MotorTemp`) >= (cfg.motorTempWarn ?? 999);
    const st = labelStatus(p, name, up);
    setLbl(p, up && val(`${p}Rpm`) != null ? { v: num(`${p}Rpm`), u: 'rpm' } : '—',
      `Hız ${b(`${p}Pct`, up)} · ${b(`${p}Power`, up)}<br>${b(`${p}Pressure`, up)} · Motor ${b(`${p}MotorTemp`, up)}`,
      { dot: up && val(`${p}Start`) != null ? val(`${p}Start`) : null, title: st.title, alarm: st.alarm || hot, warn: st.warn });
  };
  fan('saf', 'Üfleme fanı');
  fan('eaf', 'Dönüş fanı');
  const demand = (k) => (up && val(k) != null ? `vana · talep ${val(k) ? '<b>var</b>' : 'yok'}` : 'vana');
  setLbl('pre', vu('heatValve', up), demand('heatDemand'),
    { dot: up && val('heatDemand') != null ? val('heatDemand') : null, ...labelStatus('pre', 'Ön ısıtıcı', up) });
  setLbl('cool', vu('coolValve', up), demand('coolDemand'),
    { dot: up && val('coolDemand') != null ? val('coolDemand') : null, ...labelStatus('cool', 'Soğutucu batarya', up) });
  const reDefined = (cfg.defined || []).includes('reheatValve');
  setLbl('reheat', vu('reheatValve', up), reDefined ? 'vana' : 'BMS sinyali yok', labelStatus('reheat', 'Son ısıtıcı', up));
  // filtre etiketleri: hangi kademe kirliyse başlıkta yazar (G4 / F7)
  setLbl('f1', null, '', labelStatus('f1', 'Taze hava filtresi', up));
  setLbl('f2', null, '', labelStatus('f2', 'Dönüş filtresi', up));
}

function updateScene(up) {
  if (!scene) return;
  const u = cfg.unit || {};
  const v = (k) => (up ? val(k) : null);
  const nominal = u.nominalFlow || 3300;
  const design = (p) => (p === 'eaf' ? u.designReturnFlow : u.designSupplyFlow) || nominal;
  const fanSpeed = (p) => {
    const rpm = v(`${p}Rpm`);
    if (rpm != null) return rpm / ((u[p] && u[p].maxRpm) || 3550);
    const pct = v(`${p}Pct`);
    if (pct != null) return pct / 100;
    return v(`${p}Start`) ? 0.85 : 0;
  };
  const flow = (p, k) => {
    const q = v(k);
    if (q != null) return q;
    const rpm = v(`${p}Rpm`);
    if (rpm != null && u[p] && u[p].designRpm) return design(p) * rpm / u[p].designRpm;
    const pct = v(`${p}Pct`);
    if (pct != null) return design(p) * pct / 100;
    return null;
  };
  // parçaya bağlı alarmlar (ahu.json -> part) 3D'de o parçada gösterilir
  const partOn = (pred) => ALARM_KEYS().some((k) => v(k) === true && pred(meta(k)));
  const frost = partOn((m) => m.part === 'pre' && !m.warn);
  const fanFault = (p) => partOn((m) => m.part === p && !m.warn);
  const fanWarn = (p) => partOn((m) => m.part === p && m.warn);
  const filters = {};
  for (const f of ['g4s', 'f7s', 'g4r', 'f7r']) filters[f] = partOn((m) => m.part === f);
  // kabin kırmızı: parçaya bağlı olmayan arızalar (yangın, acil stop, faz, A sınıfı...);
  // genel alarm sadece parça alarmlarından kaynaklanıyorsa kabini yakma (o parçalar kendisi gösteriyor)
  const unitAlarm = FAULT_KEYS().some((k) => k !== 'sumAlarm' && !meta(k).part && v(k) === true)
    || (v('sumAlarm') === true && !partOn((m) => !!m.part));
  const warn = (p) => v(`${p}MotorTemp`) != null && v(`${p}MotorTemp`) >= (cfg.motorTempWarn ?? 999);
  const bp = up ? bypassPct() : null;
  const pct = (k) => (v(k) == null ? 0 : v(k) / 100);
  scene.update({
    nominal,
    safFlow: up ? flow('saf', 'safFlow') : 0,
    eafFlow: up ? flow('eaf', 'eafFlow') : 0,
    safSpeed: fanSpeed('saf'),
    eafSpeed: fanSpeed('eaf'),
    pre: pct('heatValve'),
    reheat: pct('reheatValve'),
    cool: pct('coolValve'),
    bypass: bp == null ? null : bp / 100,
    frost,
    alarm: unitAlarm,
    filters,
    dampAlarm: { oa: partOn((m) => m.part === 'oaDamper' && !m.warn), ex: partOn((m) => m.part === 'exDamper' && !m.warn) },
    safWarn: warn('saf') || fanWarn('saf'),
    eafWarn: warn('eaf') || fanWarn('eaf'),
    safFault: fanFault('saf'),
    eafFault: fanFault('eaf'),
    run: v('run') === true || (v('safFlow') ?? 0) > nominal * 0.05,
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
      if ((msg.event.level === 'alarm' || msg.event.level === 'warn') && $('pane-events').hidden) { unseenAlarms++; updateBadge(); }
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
