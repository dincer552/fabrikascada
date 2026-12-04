// AHU-02 geçmiş kayıtları: son 6 / 24 / 72 saat, eş zamanlı imleçli grafikler ve durum çizelgesi.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const svg = (tag, attrs, text) => {
    const e = document.createElementNS(SVG, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    return e;
  };
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtTime = (t) => { const d = new Date(t); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${pad2(m % 60)} dk`; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Seri renkleri: sabit sıra (--s1..--s4), set/hedef değerleri kesikli çizgi.
  const CHARTS = [
    { id: 'temp', title: 'Sıcaklıklar', unit: '°C', series: [
      { k: 'saTemp', name: 'Üfleme', c: 's1' }, { k: 'oaTemp', name: 'Dış hava', c: 's2' }, { k: 'raTemp', name: 'Dönüş', c: 's3' },
      { k: 'tempCtrlSet', name: 'Set', c: 's-ref', dash: true }] },
    { id: 'flow', title: 'Hava debisi', unit: 'm³/h', zero: true, series: [
      { k: 'safFlow', name: 'Üfleme', c: 's1' }, { k: 'eafFlow', name: 'Dönüş', c: 's2' },
      { k: 'safFlowSet', name: 'Üfleme hedef', c: 's1', dash: true }, { k: 'eafFlowSet', name: 'Dönüş hedef', c: 's2', dash: true }] },
    { id: 'valve', title: 'Vanalar', unit: '%', fixed: [0, 100], series: [
      { k: 'coolValve', name: 'Soğutma', c: 's1' }, { k: 'heatValve', name: 'Ön ısıtıcı', c: 's2' },
      { k: 'reheatValve', name: 'Son ısıtıcı', c: 's4' }] },
    { id: 'hr', title: 'Isı geri kazanım (plakalı eşanjör)', unit: '%', fixed: [0, 100], series: [
      { k: 'exchanger', name: 'Geri kazanım', c: 's3' }, { k: 'bypassPos', name: 'Bypass damperi', c: 's2', dash: true }] },
    { id: 'co2', title: 'Dönüş havası CO₂', unit: 'ppm', series: [
      { k: 'co2', name: 'CO₂', c: 's1' }, { k: 'co2Set', name: 'Set', c: 's-ref', dash: true }] },
    { id: 'rpm', title: 'Fan devri', unit: 'rpm', zero: true, series: [
      { k: 'safRpm', name: 'Üfleme fanı', c: 's1' }, { k: 'eafRpm', name: 'Dönüş fanı', c: 's2' }] },
    { id: 'pct', title: 'Fan hızı', unit: '%', fixed: [0, 100], series: [
      { k: 'safPct', name: 'Üfleme fanı', c: 's1' }, { k: 'eafPct', name: 'Dönüş fanı', c: 's2' }] },
    { id: 'power', title: 'Fan gücü', unit: 'W', zero: true, series: [
      { k: 'safPower', name: 'Üfleme fanı', c: 's1' }, { k: 'eafPower', name: 'Dönüş fanı', c: 's2' }] },
    { id: 'press', title: 'Fan basıncı', unit: 'Pa', zero: true, series: [
      { k: 'safPressure', name: 'Üfleme fanı', c: 's1' }, { k: 'eafPressure', name: 'Dönüş fanı', c: 's2' }] },
    { id: 'motor', title: 'Fan motor sıcaklığı', unit: '°C', series: [
      { k: 'safMotorTemp', name: 'Üfleme fanı', c: 's1' }, { k: 'eafMotorTemp', name: 'Dönüş fanı', c: 's2' }] },
  ];
  const STATES = [
    { k: 'run', name: 'Santral çalışıyor' }, { k: 'safStart', name: 'Üfleme fanı' }, { k: 'eafStart', name: 'Dönüş fanı' },
    { k: 'heatDemand', name: 'Isıtma talebi', on: 'var(--heat)' }, { k: 'coolDemand', name: 'Soğutma talebi', on: 'var(--cold)' },
    { k: 'start', name: 'BMS start komutu', on: 'var(--accent)' },
    { k: 'forceStart', name: 'Uzaktan zorla start', on: 'var(--accent)' },
    { k: 'timeChannel', name: 'Zaman kanalı', on: 'var(--accent)' },
    { k: 'controlSel', name: 'Kaskat kontrol', eq: 1, on: '#9887ef' },
    { k: 'sumAlarm', name: 'Genel alarm', alarm: true }, { k: 'aSumAlarm', name: 'A sınıfı alarm', alarm: true },
    { k: 'frostProt', name: 'Donma alarmı', alarm: true }, { k: 'emrAlarm', name: 'Acil durum', alarm: true },
    { k: 'phaseAlarm', name: 'Faz alarmı', alarm: true }, { k: 'fireAlarm', name: 'Yangın alarmı', alarm: true },
    { k: 'extSwAlarm', name: 'Harici alarm', alarm: true },
    { k: 'fil1Alarm', name: 'Taze G4 filtre kirli', alarm: true, warn: true }, { k: 'fil2Alarm', name: 'Taze F7 filtre kirli', alarm: true, warn: true },
    { k: 'fil3Alarm', name: 'Dönüş G4 filtre kirli', alarm: true, warn: true }, { k: 'fil4Alarm', name: 'Dönüş F7 filtre kirli', alarm: true, warn: true },
  ];
  // Diğer alarm noktaları (fan, damper, manuel mod, çift sinyaller) sadece seçili aralıkta en az bir kez aktif olduysa satır olarak eklenir.
  function extraAlarmRows() {
    const known = new Set(STATES.map((r) => r.k));
    const out = [];
    for (const [k, m] of Object.entries((cfg && cfg.points) || {})) {
      if (!m.alarm || known.has(k)) continue;
      const ci = col(k) + 1;
      if (ci < 1 || !data.samples.some((row) => row[ci] === 1)) continue;
      out.push({ k, name: m.short || m.label, alarm: true, warn: !!m.warn });
    }
    return out;
  }
  // satır durumu: eq tanımlıysa değer o seçeneğe eşitken "açık" sayılır (ör. damper modu = manuel)
  const isOn = (r, v) => (r.eq != null ? v === r.eq : !!v);

  let cfg = null;
  let data = null; // { now, hours, sampleMs, keys, samples }
  let hours = 24;
  const hidden = new Set();
  let charts = []; // { setCursor(t) }
  let timer = null;
  const tip = $('hist-tip');

  const meta = (k) => (cfg && cfg.points && cfg.points[k]) || {};
  function decOf(k) {
    const d = meta(k).decimals ?? 1;
    const r = cfg && cfg.resolution ? cfg.resolution[k] : null;
    return r == null ? d : Math.min(d, r);
  }
  const fmt = (k, v) => (v == null ? '—' : Number(v).toFixed(decOf(k)));
  const colorOf = (c) => `var(--${c})`;

  function toast(text, err) {
    const t = el('div', 'toast' + (err ? ' err' : ''), text);
    $('toasts').append(t);
    setTimeout(() => t.remove(), 4000);
  }
  function showTip(e, html) {
    tip.innerHTML = html;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = e.clientX + 16, y = e.clientY + 16;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 16;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 16;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  const hideTip = () => { tip.hidden = true; };

  // ---------- veri ----------
  async function load() {
    try {
      const res = await fetch(`/api/history?hours=${hours}`);
      if (!res.ok) throw new Error(`Hata ${res.status}`);
      data = await res.json();
    } catch (e) {
      data = null;
      toast(`Geçmiş okunamadı: ${e.message}`, true);
    }
    draw();
  }
  const col = (k) => (data ? data.keys.indexOf(k) : -1);

  // zaman ekseni: aralığa göre saat başı işaretler
  function timeTicks(t0, t1) {
    const stepH = hours <= 6 ? 1 : hours <= 24 ? 3 : 12;
    const d = new Date(t0);
    d.setMinutes(0, 0, 0);
    while (d.getTime() < t0 || d.getHours() % stepH) d.setHours(d.getHours() + 1);
    const out = [];
    for (; d.getTime() <= t1; d.setHours(d.getHours() + stepH)) {
      out.push({ t: d.getTime(), label: d.getHours() === 0 ? `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}` : `${pad2(d.getHours())}:00`, day: d.getHours() === 0 });
    }
    return out;
  }
  function nearest(S, t) {
    let lo = 0, hi = S.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (S[mid][0] < t) lo = mid + 1; else hi = mid;
    }
    if (lo > 0 && Math.abs(S[lo - 1][0] - t) < Math.abs(S[lo][0] - t)) lo--;
    return lo;
  }
  function niceStep(span, maxTicks) {
    const raw = span / maxTicks;
    const p = 10 ** Math.floor(Math.log10(raw));
    for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * p) return m * p;
    return 10 * p;
  }

  // ---------- çizim ----------
  function draw() {
    hideTip();
    const grid = $('hist-grid');
    grid.replaceChildren();
    charts = [];
    const msg = $('hist-msg');
    if (!data || !data.samples.length) {
      msg.hidden = false;
      msg.textContent = data ? 'Henüz kayıt yok. Sunucu PLC\'ye bağlıyken her dakika bir kayıt alınır; ilk kayıt birkaç dakika içinde görünür.' : 'Geçmiş yüklenemedi.';
      $('hist-info').textContent = '';
      return;
    }
    msg.hidden = true;
    const last = data.samples[data.samples.length - 1][0];
    $('hist-info').textContent = `${data.samples.length} kayıt · son ${fmtTime(last)}`;
    for (const c of CHARTS) {
      const series = c.series.filter((s) => col(s.k) >= 0);
      if (series.length) lineChart(grid, c, series);
    }
    const rows = [...STATES.filter((s) => col(s.k) >= 0), ...extraAlarmRows()];
    if (rows.length) stateChart(grid, rows);
  }

  function card(grid, title, unit, wide) {
    const c = el('section', 'card' + (wide ? ' wide' : ''));
    const head = el('div', 'card-head');
    head.append(el('span', 'card-title', title));
    if (unit) head.append(el('span', 'card-unit', unit));
    const legend = el('div', 'card-legend');
    head.append(legend);
    const box = el('div', 'chart' + (wide ? ' tall' : ''));
    c.append(head, box);
    grid.append(c);
    return { legend, box };
  }

  function lineChart(grid, c, series) {
    const { legend, box } = card(grid, c.title, c.unit);
    const S = data.samples;
    const t1 = data.now, t0 = t1 - data.hours * 3600e3;
    const gapMs = data.sampleMs * 3;
    const W = Math.max(320, box.clientWidth), H = box.clientHeight || 210;
    const m = { l: 48, r: 92, t: 10, b: 24 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const sx = (t) => m.l + ((t - t0) / (t1 - t0)) * pw;
    const hid = (s) => hidden.has(`${c.id}:${s.k}`);

    for (const s of series) {
      const b = el('button', 'lg' + (hid(s) ? ' off' : ''));
      const i = el('i', s.dash ? 'dash' : 'line');
      i.style.color = colorOf(s.c);
      i.style.background = colorOf(s.c);
      b.append(i, s.name);
      b.title = 'Göster / gizle';
      b.addEventListener('click', () => { const key = `${c.id}:${s.k}`; hidden.has(key) ? hidden.delete(key) : hidden.add(key); draw(); });
      legend.append(b);
    }
    const vis = series.filter((s) => !hid(s));

    // y aralığı
    let lo = Infinity, hi = -Infinity;
    for (const s of vis) {
      const ci = col(s.k) + 1;
      for (const row of S) { const v = row[ci]; if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    }
    if (c.fixed) { lo = c.fixed[0]; hi = Math.max(c.fixed[1], Number.isFinite(hi) ? hi : 0); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (c.zero) lo = Math.min(0, lo);
    if (hi - lo < 1e-9) { hi = lo + 1; if (!c.zero) lo -= 1; }
    const step = niceStep(hi - lo, 4);
    if (!c.fixed) {
      lo = Math.floor(lo / step) * step;
      hi = Math.ceil(hi / step) * step;
      if (hi === lo) hi = lo + step;
    }
    const sy = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;

    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
    const dec = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
    for (let v = lo; v <= hi + step * 1e-6; v += step) {
      const y = sy(v);
      root.append(svg('line', { class: v === lo ? 'base' : 'grid', x1: m.l, x2: m.l + pw, y1: y, y2: y }));
      root.append(svg('text', { class: 'axis', x: m.l - 8, y: y + 4, 'text-anchor': 'end' }, v.toFixed(dec)));
    }
    for (const tk of timeTicks(t0, t1)) {
      const x = sx(tk.t);
      root.append(svg('line', { class: 'grid', x1: x, x2: x, y1: m.t, y2: m.t + ph, 'stroke-opacity': tk.day ? 1 : 0.5 }));
      root.append(svg('text', { class: 'axis', x, y: H - 6, 'text-anchor': 'middle', 'font-weight': tk.day ? 700 : 400 }, tk.label));
    }

    const pathOf = (ci) => {
      let p = '', prevT = null;
      for (const row of S) {
        const v = row[ci];
        if (v == null) { prevT = null; continue; }
        const cmd = prevT == null || row[0] - prevT > gapMs ? 'M' : 'L';
        p += `${cmd}${sx(row[0]).toFixed(1)} ${sy(v).toFixed(1)}`;
        prevT = row[0];
      }
      return p;
    };
    for (const s of vis) {
      const attrs = { d: pathOf(col(s.k) + 1), fill: 'none', stroke: colorOf(s.c), 'stroke-width': s.dash ? 1.5 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
      if (s.dash) Object.assign(attrs, { 'stroke-dasharray': '5 4', 'stroke-opacity': 0.85 });
      root.append(svg('path', attrs));
    }
    // çizgi sonlarına seri adı (renk tek başına kimlik taşımasın)
    const ends = [];
    for (const s of vis) {
      const ci = col(s.k) + 1;
      for (let i = S.length - 1; i >= 0; i--) {
        if (S[i][ci] != null) { ends.push({ s, y: sy(S[i][ci]), x: sx(S[i][0]) }); break; }
      }
    }
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
    for (const e of ends) root.append(svg('text', { class: 'endlbl', x: Math.min(e.x + 6, m.l + pw + 6), y: e.y + 4 }, e.s.name));

    // imleç (tüm grafiklerde eş zamanlı)
    const xh = svg('line', { class: 'xhair', y1: m.t, y2: m.t + ph, visibility: 'hidden' });
    const dots = svg('g', { visibility: 'hidden' });
    const hit = svg('rect', { x: m.l, y: m.t, width: pw, height: ph, fill: 'transparent' });
    root.append(xh, dots, hit);
    function setCursor(t) {
      const i = t == null ? -1 : nearest(S, t);
      const row = S[i];
      if (!row || Math.abs(row[0] - t) > gapMs) { xh.setAttribute('visibility', 'hidden'); dots.setAttribute('visibility', 'hidden'); return null; }
      const x = sx(row[0]);
      xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
      dots.replaceChildren();
      for (const s of vis) {
        const v = row[col(s.k) + 1];
        if (v != null) dots.append(svg('circle', { cx: x, cy: sy(v), r: 4, fill: colorOf(s.c), stroke: 'var(--panel)', 'stroke-width': 2 }));
      }
      dots.setAttribute('visibility', 'visible');
      return row;
    }
    hit.addEventListener('mousemove', (e) => {
      const r = root.getBoundingClientRect();
      const t = t0 + ((e.clientX - r.left - m.l) / pw) * (t1 - t0);
      for (const ch of charts) ch.setCursor(t);
      const row = setCursor(t);
      if (!row) { hideTip(); return; }
      let rows = '';
      for (const s of vis) {
        const v = row[col(s.k) + 1];
        rows += `<div class="tr"><i class="${s.dash ? 'dash' : ''}" style="${s.dash ? 'border-color' : 'background'}:${colorOf(s.c)}"></i>${esc(s.name)}<b>${v == null ? '—' : `${fmt(s.k, v)} ${esc(c.unit)}`}</b></div>`;
      }
      showTip(e, `<div class="tt">${fmtTime(row[0])}</div>${rows}`);
    });
    hit.addEventListener('mouseleave', () => { for (const ch of charts) ch.setCursor(null); hideTip(); });
    charts.push({ setCursor });
    box.replaceChildren(root);
  }

  function stateChart(grid, rows) {
    const { legend, box } = card(grid, 'Durum ve alarmlar', null, true);
    legend.append(
      Object.assign(el('span', 'lg muted'), { innerHTML: '<i style="background:var(--on)"></i>Çalışıyor / açık' }),
      Object.assign(el('span', 'lg muted'), { innerHTML: '<i style="background:var(--fault)"></i>Alarm aktif' }),
      Object.assign(el('span', 'lg muted'), { innerHTML: '<i style="background:var(--warn)"></i>Uyarı (filtre, manuel, fan)' }),
      Object.assign(el('span', 'lg muted'), { innerHTML: '<i style="background:#2a3446"></i>Kapalı / normal' }),
      el('span', 'lg muted', 'Boş alan: kayıt yok'),
    );
    const S = data.samples;
    const t1 = data.now, t0 = t1 - data.hours * 3600e3;
    const gapMs = data.sampleMs * 3;
    const W = Math.max(400, box.clientWidth);
    const m = { l: 214, r: 92, t: 6, b: 26 };
    const rowH = 24, barH = 14;
    const H = m.t + rows.length * rowH + m.b + 4;
    const pw = W - m.l - m.r;
    const sx = (t) => m.l + ((Math.max(t0, Math.min(t1, t)) - t0) / (t1 - t0)) * pw;
    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
    const axisY = m.t + rows.length * rowH + 2;
    for (const tk of timeTicks(t0, t1)) {
      const x = sx(tk.t);
      root.append(svg('line', { class: 'grid', x1: x, x2: x, y1: m.t, y2: axisY, 'stroke-opacity': tk.day ? 1 : 0.5 }));
      root.append(svg('text', { class: 'axis', x, y: axisY + 17, 'text-anchor': 'middle', 'font-weight': tk.day ? 700 : 400 }, tk.label));
    }
    const endOf = (i) => (i + 1 < S.length && S[i + 1][0] - S[i][0] <= gapMs ? S[i + 1][0] : S[i][0] + data.sampleMs);
    rows.forEach((r, ri) => {
      const y = m.t + ri * rowH;
      const ci = col(r.k) + 1;
      if (ri > 0 && r.alarm && !rows[ri - 1].alarm) root.append(svg('line', { class: 'base', x1: 0, x2: W, y1: y, y2: y }));
      const lblText = svg('text', { class: 'rowlbl', x: 8, y: y + 16 }, r.name.length > 30 ? `${r.name.slice(0, 29)}…` : r.name);
      lblText.append(svg('title', {}, r.name));
      root.append(lblText);
      let onMs = 0, count = 0, prev = 0;
      const segs = [];
      for (let i = 0; i < S.length; i++) {
        const v = S[i][ci];
        if (v == null) { prev = 0; continue; }
        const a = S[i][0], b = endOf(i);
        const st = isOn(r, v) ? 1 : 0;
        if (st) { onMs += b - a; if (!prev) count++; }
        prev = st;
        const lastSeg = segs[segs.length - 1];
        if (lastSeg && lastSeg.st === st && lastSeg.b === a) lastSeg.b = b; else segs.push({ st, a, b });
      }
      const onColor = r.warn ? 'var(--warn)' : r.alarm ? 'var(--fault)' : r.on || 'var(--on)';
      for (const sg of segs) {
        const x = sx(sg.a), w = Math.max(1, sx(sg.b) - x);
        root.append(svg('rect', { x, y: y + (rowH - barH) / 2, width: w, height: barH, rx: 2, fill: sg.st ? onColor : '#2a3446' }));
      }
      root.append(svg('text', { class: 'rowsum', x: W - 8, y: y + 16 }, r.alarm ? (count ? `${count} kez` : '—') : fmtDur(onMs)));
    });
    root.append(svg('text', { class: 'axis', x: W - 8, y: axisY + 17, 'text-anchor': 'end' }, 'süre / adet'));

    const xh = svg('line', { class: 'xhair', y1: m.t, y2: axisY, visibility: 'hidden' });
    const hit = svg('rect', { x: m.l, y: m.t, width: pw, height: rows.length * rowH, fill: 'transparent' });
    root.append(xh, hit);
    function setCursor(t) {
      if (t == null || t < t0 || t > t1) { xh.setAttribute('visibility', 'hidden'); return; }
      const x = sx(t);
      xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
    }
    hit.addEventListener('mousemove', (e) => {
      const r = root.getBoundingClientRect();
      const t = t0 + ((e.clientX - r.left - m.l) / pw) * (t1 - t0);
      for (const ch of charts) ch.setCursor(t);
      const i = nearest(S, t);
      const row = S[i];
      if (!row || Math.abs(row[0] - t) > gapMs) { showTip(e, `<div class="tt">${fmtTime(t)}</div><div class="tr">kayıt yok</div>`); return; }
      let html = `<div class="tt">${fmtTime(row[0])}</div>`;
      for (const rr of rows) {
        const v = row[col(rr.k) + 1];
        const m2 = meta(rr.k);
        const on = v != null && isOn(rr, v);
        const txt = v == null ? '—' : m2.kind === 'enum' ? ((m2.options || {})[String(v)] ?? v) : rr.alarm ? (v ? (m2.on || 'AKTİF') : 'normal') : v ? (m2.on || 'Açık') : (m2.off || 'Kapalı');
        const c = on ? (rr.warn ? 'var(--warn)' : rr.alarm ? 'var(--fault)' : rr.on || 'var(--on)') : '#2a3446';
        if (rr.alarm && !v) continue; // normal alarmları listeleme
        html += `<div class="tr"><i style="background:${c}"></i>${esc(rr.name)}<b>${txt}</b></div>`;
      }
      showTip(e, html);
    });
    hit.addEventListener('mouseleave', () => { for (const ch of charts) ch.setCursor(null); hideTip(); });
    charts.push({ setCursor });
    box.replaceChildren(root);
  }

  // ---------- CSV (Excel Türkçe: ; ayraç, virgüllü ondalık) ----------
  function downloadCsv() {
    if (!data || !data.samples.length) { toast('İndirilecek kayıt yok', true); return; }
    const keys = data.keys;
    const head = ['Zaman', ...keys.map((k) => { const m = meta(k); return m.unit ? `${m.label || k} (${m.unit})` : m.label || k; })];
    const lines = [head.join(';')];
    for (const row of data.samples) {
      const out = [fmtTime(row[0])];
      keys.forEach((k, i) => {
        const v = row[i + 1];
        const m = meta(k);
        if (v == null) out.push('');
        else if (m.kind === 'enum') out.push((m.options || {})[String(v)] ?? String(v));
        else if (m.kind === 'bit') out.push(m.alarm ? (v ? (m.on || 'AKTİF') : '') : v ? (m.on || '1') : (m.off || '0'));
        else out.push(fmt(k, v).replace('.', ','));
      });
      lines.push(out.join(';'));
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    const now = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = `${(cfg && cfg.slug) || 'ahu'}-gecmis-${hours}sa-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- olaylar ----------
  for (const b of document.querySelectorAll('.hist-range button')) {
    b.addEventListener('click', () => {
      hours = Number(b.dataset.h);
      for (const x of document.querySelectorAll('.hist-range button')) x.classList.toggle('active', x === b);
      load();
    });
  }
  $('hist-csv').addEventListener('click', downloadCsv);
  let rz = null;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(draw, 150); });
  setInterval(() => { $('clock').textContent = new Date().toLocaleString('tr-TR'); }, 1000);
  $('clock').textContent = new Date().toLocaleString('tr-TR');

  fetch('/api/config').then((r) => r.json()).then((c) => {
    cfg = c;
    document.title = `${cfg.title || 'AHU'} · Geçmiş`;
    $('brand-name').textContent = cfg.title || 'AHU';
    load();
    clearInterval(timer);
    timer = setInterval(load, 60000);
  });
})();
