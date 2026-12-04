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
  const fmt = (v) => (v == null ? '—' : v.toFixed(2));

  let layout = null;
  let state = null;
  let events = [];
  let wsUp = false;
  let unseenAlarms = 0;
  let dlgId = null;
  let resetBusy = false;
  const ui = { rad: {}, zone: {} };
  const pendingSet = {}; // zoneId -> { value, timer }

  // ---------- kurulum ----------
  function build() {
    const { image, zones, radiants } = layout;
    document.title = layout.title || 'Radyant BMS';
    $('map-img').src = image.src;
    const ov = $('overlay');
    ov.replaceChildren();
    ov.setAttribute('viewBox', `0 0 ${image.width} ${image.height}`);
    const defs = svg('defs');
    const f = svg('filter', { id: 'blur', x: '-20%', y: '-200%', width: '140%', height: '500%' });
    f.append(svg('feGaussianBlur', { stdDeviation: 7 }));
    defs.append(f);
    ov.append(defs);

    const zoneOf = Object.fromEntries(zones.map((z) => [z.id, z]));
    const gTubes = svg('g');
    const gChips = svg('g');
    ov.append(gTubes, gChips);

    for (const r of radiants) {
      const z = zoneOf[r.zone];
      const [x1, y1, x2, y2] = r.tube;
      const tube = svg('g', { class: 'tube' });
      tube.append(svg('line', { class: 'tube-glow', x1, y1, x2, y2 }), svg('line', { class: 'tube-core', x1, y1, x2, y2 }));
      gTubes.append(tube);

      const W = 154, H = 38;
      const chip = svg('g', { class: 'chip', 'data-state': 'na', transform: `translate(${r.label[0] - W / 2},${r.label[1] - H / 2})` });
      const txt = svg('text', { class: 'chip-txt', x: 64, y: 25 }, '—');
      const mode = svg('text', { class: 'chip-mode', x: W - 9, y: 25 });
      chip.append(
        svg('rect', { class: 'chip-bg', width: W, height: H, rx: 10, stroke: z.color }),
        svg('path', { d: `M10 0H40V${H}H10A10 10 0 0 1 0 ${H - 10}V10A10 10 0 0 1 10 0Z`, fill: z.color }),
        svg('text', { class: 'chip-num', x: 20, y: 26 }, r.id),
        svg('circle', { class: 'chip-dot', cx: 52, cy: H / 2, r: 5.5 }),
        txt, mode,
      );
      chip.addEventListener('click', () => openDialog(r.id));
      chip.addEventListener('mouseenter', () => highlight(r.id, true));
      chip.addEventListener('mouseleave', () => highlight(r.id, false));
      gChips.append(chip);
      ui.rad[r.id] = { tube, chip, txt, mode, zone: z };
    }

    for (const z of zones) {
      const W = 172, H = 88;
      const g = svg('g', { transform: `translate(${z.card[0] - W / 2},${z.card[1] - H / 2})` });
      const val = svg('text', { class: 'scard-val', x: W / 2, y: 60 }, '—');
      const set = svg('text', { class: 'scard-set', x: W / 2, y: 79 }, '');
      g.append(
        svg('rect', { class: 'scard-bg', width: W, height: H, rx: 12, stroke: z.color }),
        svg('path', { d: `M12 0H${W - 12}A12 12 0 0 1 ${W} 12V26H0V12A12 12 0 0 1 12 0Z`, fill: z.color }),
        svg('text', { class: 'scard-head', x: 12, y: 19 }, `${z.name.toUpperCase()}`),
        val, set,
      );
      gChips.append(g);
      ui.zone[z.id] = { mapVal: val, mapSet: set };
    }

    // yan panel
    const pane = $('pane-zones');
    pane.replaceChildren();
    for (const z of zones) {
      const card = el('div', 'zone');
      card.style.setProperty('--zc', z.color);
      const head = el('div', 'zone-head');
      const nameBox = el('div');
      nameBox.append(el('div', 'zone-name', z.name), el('div', 'zone-sensor', `Sensör ${z.sensor} · ${z.radiants.length} radyant`));
      const temp = el('div', 'zone-temp');
      head.append(nameBox, temp);

      const setRow = el('div', 'zone-set');
      const minus = el('button', null, '−');
      const plus = el('button', null, '+');
      const setVal = el('span', 'set-val', '—');
      const stepper = el('div', 'stepper');
      stepper.append(minus, setVal, plus);
      setRow.append(el('span', null, 'Set değeri'), stepper);
      minus.addEventListener('click', () => stepSet(z.id, -1));
      plus.addEventListener('click', () => stepSet(z.id, +1));
      card.append(head, setRow);
      Object.assign(ui.zone[z.id], { temp, setVal, minus, plus });

      for (const id of z.radiants) {
        const row = el('div', 'rad');
        const st = el('span', 'pill', '—');
        const md = el('span', 'pill');
        md.hidden = true;
        const sw = el('button', 'switch');
        sw.title = 'Çalıştır / Durdur';
        const right = el('div', 'rad-right');
        right.append(md, st, sw);
        row.append(el('span', 'rad-num', id), el('span', 'rad-name', `Radyant ${id}`), right);
        row.addEventListener('click', () => openDialog(id));
        row.addEventListener('mouseenter', () => highlight(id, true));
        row.addEventListener('mouseleave', () => highlight(id, false));
        sw.addEventListener('click', (e) => {
          e.stopPropagation();
          command(id, !sw.classList.contains('on'));
        });
        card.append(row);
        Object.assign(ui.rad[id], { row, st, md, sw });
      }
      pane.append(card);
    }
  }

  function highlight(id, on) {
    const u = ui.rad[id];
    if (!u) return;
    u.chip.classList.toggle('hl', on);
    u.row.classList.toggle('hl', on);
  }

  // ---------- çizim ----------
  function radState(r) {
    if (!r || (r.running == null && r.fault == null)) return 'na';
    if (r.fault) return 'fault';
    return r.running ? 'on' : 'off';
  }
  const STATE_TXT = { on: 'AÇIK', off: 'KAPALI', fault: 'ARIZA', na: '—' };
  // PLC mod değerleri: 0 = kapalı, 1 = otomatik, 2 = manuel
  const MODE_TXT = { 0: 'KAPALI', 1: 'OTO', 2: 'MANUEL' };
  const MODE_LONG = { 0: 'Kapalı', 1: 'Otomatik', 2: 'Manuel' };

  function render() {
    if (!layout || !state) return;
    let run = 0, fault = 0, known = 0;
    for (const r of layout.radiants) {
      const d = state.radiants[r.id];
      const u = ui.rad[r.id];
      const s = radState(d);
      if (s !== 'na') known++;
      if (d && d.running) run++;
      if (s === 'fault') fault++;
      u.chip.dataset.state = s;
      u.txt.textContent = STATE_TXT[s];
      const m = d ? d.mode : null;
      u.mode.textContent = m === 2 ? 'M' : m === 0 ? 'K' : '';
      u.tube.classList.toggle('on', !!(d && d.running));
      u.st.textContent = STATE_TXT[s];
      u.st.className = 'pill' + (s === 'on' ? ' on' : s === 'fault' ? ' fault' : '');
      u.md.hidden = m == null;
      u.md.textContent = MODE_TXT[m] || String(m);
      u.md.className = 'pill' + (m === 2 ? ' man' : '');
      u.sw.classList.toggle('on', !!(d && d.running));
      u.sw.disabled = !d || !d.canCommand || !state.plc.connected;
    }
    const g = state.general || {};
    $('master').dataset.state = g.enabled == null ? 'na' : g.enabled ? 'on' : 'off';
    $('master-st').textContent = g.enabled == null ? '—' : g.enabled ? 'AÇIK' : 'KAPALI';
    $('master-sw').classList.toggle('on', g.enabled === true);
    $('master-sw').disabled =!g.canCommand || !state.plc.connected || g.enabled == null;
    // Alarm reset: arıza varken kırmızı görünür; register tanımlı değilse / PLC yoksa pasif.
    const rb = $('reset-btn');
    rb.disabled = resetBusy || !g.canAlarmReset || !state.plc.connected;
    rb.classList.toggle('alert', fault > 0);
    rb.textContent = resetBusy ? 'Gönderiliyor…' : 'Alarm Reset';
    rb.title = state.plc.readOnly ? 'Yazılım sadece izleme modunda'
      : !g.canAlarmReset ? 'Alarm reset registerı tanımlı değil (config/registers.json → general.alarmReset)'
      : !state.plc.connected ? 'PLC bağlantısı yok'
      : 'Arızaları resetle';
    const temps = [];
    for (const z of layout.zones) {
      const d = state.zones[z.id];
      const u = ui.zone[z.id];
      if (d.temperature != null) temps.push(d.temperature);
      u.mapVal.textContent = d.temperature == null ? '—' : `${fmt(d.temperature)}°C`;
      u.mapSet.textContent = d.setpoint == null ? '' : `SET ${fmt(d.setpoint)}°C`;
      u.temp.replaceChildren(fmt(d.temperature), el('small', null, '°C'));
      const pend = pendingSet[z.id];
      u.setVal.textContent = `${fmt(pend ? pend.value : d.setpoint)} °C`;
      u.setVal.classList.toggle('pending', !!pend);
      const can = d.canSetpoint && state.plc.connected && (d.setpoint != null || pend);
      u.minus.disabled = u.plus.disabled = !can;
    }
    $('st-run').textContent = known ? `${run} / ${layout.radiants.length}` : '—';
    $('st-fault').textContent = known ? fault : '—';
    $('st-fault').classList.toggle('bad', fault > 0);
    $('st-avg').textContent = temps.length ? `${fmt(temps.reduce((a, b) => a + b, 0) / temps.length)} °C` : '—';

    const conn = $('conn');
    const p = state.plc;
    if (!wsUp) { conn.dataset.state = 'down'; $('conn-txt').textContent = 'Sunucu bağlantısı yok'; }
    else if (p.connected) { conn.dataset.state = 'ok'; $('conn-txt').textContent = `PLC bağlı · ${p.host}`; }
    else { conn.dataset.state = 'down'; $('conn-txt').textContent = `PLC bağlantısı yok · ${p.host}`; }

    const banner = $('banner');
    let msg = '', err = false;
    if (!wsUp) { msg = 'BMS sunucusuna ulaşılamıyor, yeniden bağlanılıyor…'; err = true; }
    else if (p.configError) { msg = p.configError; err = true; }
    else if (!p.connected) { msg = `PLC'ye bağlanılamıyor (${p.host}:${p.port})${p.error ? ' — ' + p.error : ''}. Değerler güncel değil.`; err = true; }
    else if (!p.points) msg = 'PLC bağlı ancak henüz register tanımlı değil. config/registers.json dosyasını doldurduğunuzda değerler otomatik görünecek.';
    banner.hidden = !msg;
    banner.textContent = msg;
    banner.classList.toggle('err', err);

    renderDialog();
  }

  function renderEvents() {
    const pane = $('pane-events');
    pane.replaceChildren();
    if (!events.length) { pane.append(el('div', 'empty', 'Henüz olay yok')); return; }
    for (const ev of events.slice(0, 100)) {
      const row = el('div', `event ${ev.level}`);
      const d = new Date(ev.ts);
      const t = el('time', null, `${d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('tr-TR')}`);
      row.append(t, el('span', null, ev.text));
      pane.append(row);
    }
  }

  function updateBadge() {
    const b = $('ev-badge');
    b.hidden = unseenAlarms === 0;
    b.textContent = unseenAlarms;
  }

  // ---------- radyant penceresi ----------
  function openDialog(id) {
    dlgId = id;
    renderDialog();
    if (!$('dlg').open) $('dlg').showModal();
  }
  function renderDialog() {
    if (dlgId == null || !state) return;
    const d = state.radiants[dlgId];
    const z = ui.rad[dlgId].zone;
    const zs = state.zones[z.id];
    const s = radState(d);
    $('dlg-num').textContent = dlgId;
    $('dlg-num').style.background = z.color;
    $('dlg-title').textContent = `Radyant ${dlgId}`;
    $('dlg-sub').textContent = `${z.name} · Sensör ${z.sensor}`;
    const set = (id, text, cls) => { $(id).textContent = text; $(id).className = 'cell-val ' + (cls || ''); };
    set('d-run', d.running == null ? '—' : d.running ? 'Çalışıyor' : 'Duruyor', d.running == null ? 'na' : d.running ? 'on' : '');
    set('d-fault', d.fault == null ? '—' : d.fault ? 'Arıza var' : 'Yok', d.fault == null ? 'na' : d.fault ? 'fault' : '');
    set('d-mode', d.mode == null ? '—' : (MODE_LONG[d.mode] || `Değer ${d.mode}`), d.mode == null || d.mode === 0 ? 'na' : d.mode === 2 ? 'man' : '');
    set('d-temp', zs.temperature == null ? '—' : `${fmt(zs.temperature)} °C` + (zs.setpoint == null ? '' : `  (set ${fmt(zs.setpoint)})`), zs.temperature == null ? 'na' : '');
    const up = state.plc.connected;
    $('b-on').disabled = $('b-off').disabled = !d.canCommand || !up;
    $('b-on').parentElement.style.display = d.mode === 2 ? '' : 'none';
    $('b-auto').parentElement.style.gridColumn = d.mode === 2 ? '' : '1 / -1';
    $('b-auto').disabled = $('b-man').disabled = $('b-moff').disabled = !d.canMode || !up;
    $('b-on').classList.toggle('active', d.running === true);
    $('b-off').classList.toggle('active', d.running === false);
    $('b-auto').classList.toggle('active', d.mode === 1);
    $('b-man').classList.toggle('active', d.mode === 2);
    $('b-moff').classList.toggle('active', d.mode === 0);
    const notes = [];
    if (state.plc.readOnly) notes.push('Yazılım sadece izleme modunda; komut gönderilmez.');
    else if (!up) notes.push('PLC bağlantısı olmadığı için komut gönderilemez.');
    else {
      if (!d.canCommand) notes.push('Çalıştır/Durdur için komut registerı tanımlı değil.');
      if (!d.canMode) notes.push('Mod değiştirmek için mod registerı tanımlı değil.');
    }
    $('dlg-note').hidden = !notes.length;
    $('dlg-note').textContent = notes.join(' ');
    void s;
  }
  $('dlg-x').addEventListener('click', () => $('dlg').close());
  $('dlg').addEventListener('click', (e) => { if (e.target === $('dlg')) $('dlg').close(); });
  $('dlg').addEventListener('close', () => { dlgId = null; });
  $('b-on').addEventListener('click', () => command(dlgId, true));
  $('b-off').addEventListener('click', () => command(dlgId, false));
  $('b-auto').addEventListener('click', () => post(`/api/radiant/${dlgId}/mode`, { mode: 'auto' }));
  $('b-man').addEventListener('click', () => post(`/api/radiant/${dlgId}/mode`, { mode: 'manual' }));
  $('b-moff').addEventListener('click', () => {
    if (window.confirm(`Radyant ${dlgId} KAPALI moda alınsın mı?`)) post(`/api/radiant/${dlgId}/mode`, { mode: 'off' });
  });

  // ---------- harita yakınlaştırma / kaydırma ----------
  // Fare tekerleği: yakınlaştır, sürükle: kaydır, iki parmak: zoom, çift tık: sıfırla.
  const mapEl = $('map');
  const view = { s: 1, x: 0, y: 0 };
  const MIN_S = 1, MAX_S = 6;
  const clampS = (s) => Math.min(MAX_S, Math.max(MIN_S, s));
  function applyView() {
    const w = mapEl.clientWidth, h = mapEl.clientHeight;
    view.s = clampS(view.s);
    view.x = Math.min(0, Math.max(w - w * view.s, view.x));
    view.y = Math.min(0, Math.max(h - h * view.s, view.y));
    $('zoom').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
    mapEl.classList.toggle('zoomed', view.s > 1.001);
  }
  function zoomAt(factor, cx, cy) {
    const s2 = clampS(view.s * factor);
    const k = s2 / view.s;
    view.x = cx - (cx - view.x) * k;
    view.y = cy - (cy - view.y) * k;
    view.s = s2;
    applyView();
  }
  function resetView() { view.s = 1; view.x = 0; view.y = 0; applyView(); }
  const localPt = (e) => { const r = mapEl.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const isCtl = (t) => t.closest('.master, .zoom-ctl');

  mapEl.addEventListener('wheel', (e) => {
    if (isCtl(e.target)) return;
    e.preventDefault();
    const [x, y] = localPt(e);
    zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, x, y);
  }, { passive: false });

  const ptrs = new Map();
  let gest = null;
  let moved = false;
  function startGesture() {
    const pts = [...ptrs.values()];
    if (pts.length === 1) gest = { pan: true, x: pts[0][0], y: pts[0][1], vx: view.x, vy: view.y };
    else if (pts.length >= 2) {
      const [a, b] = pts;
      gest = { pan: false, dist: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, s: view.s, vx: view.x, vy: view.y };
    } else gest = null;
  }
  mapEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (isCtl(e.target)) return;
    if (ptrs.size === 0) moved = false;
    ptrs.set(e.pointerId, localPt(e));
    startGesture();
  });
  window.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, localPt(e));
    if (!gest) return;
    const pts = [...ptrs.values()];
    if (gest.pan) {
      const dx = pts[0][0] - gest.x, dy = pts[0][1] - gest.y;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      view.x = gest.vx + dx;
      view.y = gest.vy + dy;
      applyView();
    } else if (pts.length >= 2) {
      moved = true;
      const [a, b] = pts;
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
      const s2 = clampS(gest.s * dist / gest.dist);
      const k = s2 / gest.s;
      view.s = s2;
      view.x = cx - (gest.cx - gest.vx) * k;
      view.y = cy - (gest.cy - gest.vy) * k;
      applyView();
    }
  });
  const endPtr = (e) => { if (ptrs.delete(e.pointerId)) startGesture(); };
  window.addEventListener('pointerup', endPtr);
  window.addEventListener('pointercancel', endPtr);
  // Sürükleme bittiğinde radyant penceresi yanlışlıkla açılmasın.
  mapEl.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
  mapEl.addEventListener('dblclick', (e) => { if (!isCtl(e.target) && !e.target.closest('.chip')) resetView(); });
  const center = () => [mapEl.clientWidth / 2, mapEl.clientHeight / 2];
  $('z-in').addEventListener('click', () => zoomAt(1.4, ...center()));
  $('z-out').addEventListener('click', () => zoomAt(1 / 1.4, ...center()));
  $('z-reset').addEventListener('click', resetView);
  window.addEventListener('resize', applyView);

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
  const command = (id, on) => post(`/api/radiant/${id}/command`, { on });

  function stepSet(zoneId, dir) {
    const lim = layout.setpoint || { min: 5, max: 35, step: 0.5 };
    const cur = pendingSet[zoneId] ? pendingSet[zoneId].value : state.zones[zoneId].setpoint;
    if (cur == null) return;
    const value = Math.min(lim.max, Math.max(lim.min, Math.round((cur + dir * lim.step) * 10) / 10));
    if (pendingSet[zoneId]) clearTimeout(pendingSet[zoneId].timer);
    // Art arda tıklamaları tek yazma komutunda topla.
    const entry = { value };
    entry.timer = setTimeout(async () => {
      await post(`/api/zone/${zoneId}/setpoint`, { value });
      if (pendingSet[zoneId] === entry) delete pendingSet[zoneId];
      render();
    }, 700);
    pendingSet[zoneId] = entry;
    render();
  }

  $('master-sw').addEventListener('click', () => {
    const on = !$('master-sw').classList.contains('on');
    const q = on ? 'Genel radyant AÇILSIN mı?' : 'Genel radyant KAPATILSIN mı? Tüm radyantlar devre dışı kalır.';
    if (window.confirm(q)) post('/api/general/command', { on });
  });

  $('reset-btn').addEventListener('click', async () => {
    if (!window.confirm('Alarm reset komutu PLC\'ye gönderilsin mi?')) return;
    resetBusy = true;
    render();
    if (await post('/api/general/alarm-reset', {})) toast('Alarm reset gönderildi');
    resetBusy = false;
    render();
  });

  // ---------- sekmeler ----------
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t === tab);
      $('pane-zones').hidden = tab.dataset.tab !== 'zones';
      $('pane-events').hidden = tab.dataset.tab !== 'events';
      if (tab.dataset.tab === 'events') { unseenAlarms = 0; updateBadge(); }
    });
  }

  // ---------- geçmiş (son 72 saat) ----------
  const hist = { data: null, hours: 72, tab: 'temp', hidden: new Set(), timer: null };
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtTime = (t) => { const d = new Date(t); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${pad2(m % 60)} dk`; };
  const MODE_NAME = { 0: 'Kapalı', 1: 'Otomatik', 2: 'Manuel' };
  const tip = $('hist-tip');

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
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  async function loadHistory() {
    try {
      const res = await fetch(`/api/history?hours=${hist.hours}`);
      if (!res.ok) throw new Error(`Hata ${res.status}`);
      hist.data = await res.json();
    } catch (e) {
      hist.data = null;
      toast(`Geçmiş okunamadı: ${e.message}`, true);
    }
    drawHistory();
  }

  function openHistory() {
    if (!$('hist').open) $('hist').showModal();
    loadHistory();
    clearInterval(hist.timer);
    hist.timer = setInterval(loadHistory, 60000);
  }

  // Zaman ekseni: aralığa göre saat başı işaretler
  function timeTicks(t0, t1) {
    const stepH = hist.hours <= 6 ? 1 : hist.hours <= 24 ? 3 : 12;
    const d = new Date(t0);
    d.setMinutes(0, 0, 0);
    while (d.getTime() < t0 || d.getHours() % stepH) d.setHours(d.getHours() + 1);
    const out = [];
    for (; d.getTime() <= t1; d.setHours(d.getHours() + stepH)) {
      const t = d.getTime();
      const label = d.getHours() === 0 ? `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}` : `${pad2(d.getHours())}:00`;
      out.push({ t, label, day: d.getHours() === 0 });
    }
    return out;
  }

  // En yakın kaydı bul (kayıtlar zamana göre sıralı)
  function nearest(samples, t) {
    let lo = 0, hi = samples.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t < t) lo = mid + 1; else hi = mid;
    }
    if (lo > 0 && Math.abs(samples[lo - 1].t - t) < Math.abs(samples[lo].t - t)) lo--;
    return lo;
  }

  function drawHistory() {
    hideTip();
    const msg = $('hist-msg');
    $('hist-temp').hidden = hist.tab !== 'temp';
    $('hist-rad').hidden = hist.tab !== 'rad';
    $('hist-setbox').hidden = hist.tab !== 'temp';
    const d = hist.data;
    if (!d || !d.samples.length) {
      msg.hidden = false;
      msg.textContent = d ? 'Henüz kayıt yok. Sunucu PLC\'ye bağlıyken her dakika bir kayıt alınır; ilk kayıt birkaç dakika içinde görünür.' : 'Geçmiş yüklenemedi.';
      $('hist-tchart').replaceChildren();
      $('hist-rchart').replaceChildren();
      $('hist-legend').replaceChildren();
      return;
    }
    msg.hidden = true;
    if (hist.tab === 'temp') drawTemp(); else drawRad();
  }

  function drawTemp() {
    const d = hist.data;
    const S = d.samples;
    const box = $('hist-tchart');
    const W = Math.max(300, box.clientWidth), H = Math.max(200, box.clientHeight);
    const m = { l: 46, r: 70, t: 12, b: 28 };
    const t1 = d.now, t0 = t1 - d.hours * 3600e3;
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const sx = (t) => m.l + ((t - t0) / (t1 - t0)) * pw;
    const showSet = $('hist-showset').checked;
    const zones = layout.zones;

    // lejant (tıklayınca bölge gizlenir / gösterilir)
    const lg = $('hist-legend');
    lg.replaceChildren();
    for (const z of zones) {
      const b = el('button', 'lg' + (hist.hidden.has(z.id) ? ' off' : ''));
      const i = el('i');
      i.style.background = z.color;
      b.append(i, `${z.name} (${z.sensor})`);
      b.title = 'Göster / gizle';
      b.addEventListener('click', () => { hist.hidden.has(z.id) ? hist.hidden.delete(z.id) : hist.hidden.add(z.id); drawTemp(); });
      lg.append(b);
    }
    if (showSet) lg.append(el('span', 'lg muted', 'Kesikli çizgi: set değeri'));
    const vis = zones.filter((z) => !hist.hidden.has(z.id));

    // y ekseni aralığı
    let lo = Infinity, hi = -Infinity;
    for (const s of S) for (const z of vis) {
      const v = s.z[z.id];
      if (!v) continue;
      for (const x of showSet ? v : [v[0]]) if (x != null) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    }
    if (!Number.isFinite(lo)) { lo = 10; hi = 30; }
    if (hi - lo < 2) { const c = (hi + lo) / 2; lo = c - 1; hi = c + 1; }
    const span = hi - lo;
    const step = [0.5, 1, 2, 5, 10, 20].find((st) => span / st <= 6) || 50;
    lo = Math.floor(lo / step) * step - step * 0.5;
    hi = Math.ceil(hi / step) * step + step * 0.5;
    const sy = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;

    const root = svg('svg', { width: W, height: H });
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const y = sy(v);
      root.append(svg('line', { class: 'grid', x1: m.l, x2: m.l + pw, y1: y, y2: y }));
      root.append(svg('text', { class: 'axis', x: m.l - 8, y: y + 4, 'text-anchor': 'end' }, `${+v.toFixed(2)}°`));
    }
    for (const tk of timeTicks(t0, t1)) {
      const x = sx(tk.t);
      root.append(svg('line', { class: 'grid', x1: x, x2: x, y1: m.t, y2: m.t + ph, 'stroke-opacity': tk.day ? 1 : 0.5 }));
      root.append(svg('text', { class: 'axis', x, y: H - 8, 'text-anchor': 'middle', 'font-weight': tk.day ? 700 : 400 }, tk.label));
    }

    const gapMs = d.sampleMs * 3;
    const pathOf = (zid, idx) => {
      let p = '', prevT = null;
      for (const s of S) {
        const v = s.z[zid] && s.z[zid][idx];
        if (v == null) { prevT = null; continue; }
        const cmd = prevT == null || s.t - prevT > gapMs ? 'M' : 'L';
        p += `${cmd}${sx(s.t).toFixed(2)} ${sy(v).toFixed(2)}`;
        prevT = s.t;
      }
      return p;
    };
    for (const z of vis) {
      if (showSet) root.append(svg('path', { d: pathOf(z.id, 1), fill: 'none', stroke: z.color, 'stroke-width': 1.5, 'stroke-dasharray': '5 4', 'stroke-opacity': 0.7 }));
      root.append(svg('path', { d: pathOf(z.id, 0), fill: 'none', stroke: z.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    }
    // çizgi sonlarına bölge adı (renk tek başına kimlik taşımasın)
    const ends = [];
    for (const z of vis) {
      for (let i = S.length - 1; i >= 0; i--) {
        const v = S[i].z[z.id] && S[i].z[z.id][0];
        if (v != null) { ends.push({ z, y: sy(v), x: sx(S[i].t) }); break; }
      }
    }
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
    for (const e of ends) root.append(svg('text', { class: 'axis', x: e.x + 6, y: e.y + 4, fill: 'var(--text)', 'font-weight': 700 }, e.z.name));

    // imleç çizgisi + değerler
    const xh = svg('line', { class: 'xhair', y1: m.t, y2: m.t + ph, visibility: 'hidden' });
    const dots = svg('g', { visibility: 'hidden' });
    const hit = svg('rect', { x: m.l, y: m.t, width: pw, height: ph, fill: 'transparent' });
    root.append(xh, dots, hit);
    hit.addEventListener('mousemove', (e) => {
      const r = root.getBoundingClientRect();
      const t = t0 + ((e.clientX - r.left - m.l) / pw) * (t1 - t0);
      const i = nearest(S, t);
      const s = S[i];
      if (!s || Math.abs(s.t - t) > gapMs) { xh.setAttribute('visibility', 'hidden'); dots.setAttribute('visibility', 'hidden'); hideTip(); return; }
      const x = sx(s.t);
      xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
      dots.replaceChildren();
      let rows = '';
      for (const z of vis) {
        const v = s.z[z.id] || [];
        if (v[0] != null) dots.append(svg('circle', { cx: x, cy: sy(v[0]), r: 4.5, fill: z.color, stroke: 'var(--panel)', 'stroke-width': 2 }));
        rows += `<div class="tr"><i style="background:${z.color}"></i>${esc(z.name)}<b>${v[0] == null ? '—' : fmt(v[0]) + ' °C'}${showSet && v[1] != null ? `<small>set ${fmt(v[1])}</small>` : ''}</b></div>`;
      }
      dots.setAttribute('visibility', 'visible');
      showTip(e, `<div class="tt">${fmtTime(s.t)}</div>${rows}`);
    });
    hit.addEventListener('mouseleave', () => { xh.setAttribute('visibility', 'hidden'); dots.setAttribute('visibility', 'hidden'); hideTip(); });
    box.replaceChildren(root);
  }

  function drawRad() {
    const d = hist.data;
    const S = d.samples;
    const box = $('hist-rchart');
    const W = Math.max(400, box.clientWidth - 2);
    const m = { l: 104, r: 96, t: 6, b: 28 };
    const rowH = 26, barH = 13;
    const rows = [];
    for (const z of layout.zones) for (const id of z.radiants) rows.push({ id, z });
    const H = m.t + rows.length * rowH + m.b + 6;
    const t1 = d.now, t0 = t1 - d.hours * 3600e3;
    const pw = W - m.l - m.r;
    const sx = (t) => m.l + ((Math.max(t0, Math.min(t1, t)) - t0) / (t1 - t0)) * pw;
    const gapMs = d.sampleMs * 3;
    const COLOR = { on: 'var(--on)', off: '#3a4558', fault: 'var(--fault)' };
    const MODE_COLOR = { 0: '#8591a6', 2: '#f0b840' };

    const root = svg('svg', { width: W, height: H });
    const ticks = timeTicks(t0, t1);
    const axisY = m.t + rows.length * rowH + 4;
    for (const tk of ticks) {
      const x = sx(tk.t);
      root.append(svg('line', { class: 'grid', x1: x, x2: x, y1: m.t, y2: axisY, 'stroke-opacity': tk.day ? 1 : 0.5 }));
      root.append(svg('text', { class: 'axis', x, y: axisY + 18, 'text-anchor': 'middle', 'font-weight': tk.day ? 700 : 400 }, tk.label));
    }

    // her kaydın geçerli olduğu süre: bir sonraki kayda kadar (en fazla 3 dk)
    const endOf = (i) => (i + 1 < S.length && S[i + 1].t - S[i].t <= gapMs ? S[i + 1].t : S[i].t + d.sampleMs);
    rows.forEach((row, ri) => {
      const y = m.t + ri * rowH;
      if (ri > 0 && rows[ri - 1].z !== row.z) root.append(svg('line', { class: 'grid', x1: 0, x2: W, y1: y, y2: y, stroke: '#2b374b' }));
      root.append(svg('rect', { x: 8, y: y + 5, width: 6, height: 16, rx: 2, fill: row.z.color }));
      root.append(svg('text', { class: 'rowlbl', x: 20, y: y + 17 }, `Radyant ${row.id}`));
      let onMs = 0;
      const segs = [], modes = [];
      for (let i = 0; i < S.length; i++) {
        const v = S[i].r[row.id];
        if (!v) continue;
        const st = v[1] === 1 ? 'fault' : v[0] === 1 ? 'on' : v[0] === 0 ? 'off' : null;
        const a = S[i].t, b = endOf(i);
        if (st === 'on') onMs += b - a;
        const last = segs[segs.length - 1];
        if (st && last && last.st === st && last.b === a) last.b = b; else if (st) segs.push({ st, a, b });
        const md = v[2];
        const lm = modes[modes.length - 1];
        if (md === 0 || md === 2) { if (lm && lm.md === md && lm.b === a) lm.b = b; else modes.push({ md, a, b }); }
      }
      for (const sg of segs) {
        const x = sx(sg.a), w = Math.max(1, sx(sg.b) - x);
        root.append(svg('rect', { x, y: y + 4, width: w, height: barH, fill: COLOR[sg.st] }));
      }
      for (const md of modes) {
        const x = sx(md.a), w = Math.max(1, sx(md.b) - x);
        root.append(svg('rect', { x, y: y + 4 + barH + 2, width: w, height: 3, rx: 1, fill: MODE_COLOR[md.md] }));
      }
      root.append(svg('text', { class: 'rowsum', x: W - 8, y: y + 16 }, `${fmtDur(onMs)}`));
    });
    root.append(svg('text', { class: 'axis', x: W - 8, y: axisY + 18, 'text-anchor': 'end' }, 'çalışma süresi'));

    const xh = svg('line', { class: 'xhair', y1: m.t, y2: axisY, visibility: 'hidden' });
    const hit = svg('rect', { x: m.l, y: m.t, width: pw, height: rows.length * rowH, fill: 'transparent' });
    root.append(xh, hit);
    hit.addEventListener('mousemove', (e) => {
      const r = root.getBoundingClientRect();
      const t = t0 + ((e.clientX - r.left - m.l) / pw) * (t1 - t0);
      const ri = Math.floor((e.clientY - r.top - m.t) / rowH);
      const row = rows[ri];
      const i = nearest(S, t);
      const s = S[i];
      xh.setAttribute('x1', e.clientX - r.left); xh.setAttribute('x2', e.clientX - r.left); xh.setAttribute('visibility', 'visible');
      if (!row) { hideTip(); return; }
      if (!s || Math.abs(s.t - t) > gapMs || !s.r[row.id]) {
        showTip(e, `<div class="tt">${fmtTime(t)}</div><div class="tr">Radyant ${row.id}<b>kayıt yok</b></div>`);
        return;
      }
      const v = s.r[row.id];
      const st = v[1] === 1 ? 'Arıza' : v[0] === 1 ? 'Çalışıyor' : v[0] === 0 ? 'Duruyor' : '—';
      const col = v[1] === 1 ? 'var(--fault)' : v[0] === 1 ? 'var(--on)' : '#3a4558';
      showTip(e, `<div class="tt">${fmtTime(s.t)}</div>`
        + `<div class="tr"><i style="background:${row.z.color}"></i>Radyant ${row.id}<b>${esc(row.z.name)}</b></div>`
        + `<div class="tr"><i style="background:${col}"></i>Durum<b>${st}</b></div>`
        + `<div class="tr"><i style="background:${MODE_COLOR[v[2]] || 'transparent'}"></i>Mod<b>${MODE_NAME[v[2]] || '—'}</b></div>`);
    });
    hit.addEventListener('mouseleave', () => { xh.setAttribute('visibility', 'hidden'); hideTip(); });
    box.replaceChildren(root);
  }

  // CSV (Excel Türkçe: ; ayraç, virgüllü ondalık)
  function downloadCsv() {
    const d = hist.data;
    if (!d || !d.samples.length) { toast('İndirilecek kayıt yok', true); return; }
    const num = (v) => (v == null ? '' : String(v).replace('.', ','));
    const head = ['Zaman'];
    for (const z of layout.zones) head.push(`${z.name} sıcaklık`, `${z.name} set`);
    for (const r of layout.radiants) head.push(`R${r.id} durum`, `R${r.id} mod`);
    const lines = [head.join(';')];
    for (const s of d.samples) {
      const row = [fmtTime(s.t)];
      for (const z of layout.zones) { const v = s.z[z.id] || []; row.push(num(v[0]), num(v[1])); }
      for (const r of layout.radiants) {
        const v = s.r[r.id] || [];
        row.push(v[1] === 1 ? 'Arıza' : v[0] === 1 ? 'Çalışıyor' : v[0] === 0 ? 'Duruyor' : '', MODE_NAME[v[2]] || '');
      }
      lines.push(row.join(';'));
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    const now = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = `radyant-gecmis-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  $('hist-btn').addEventListener('click', openHistory);
  $('hist-x').addEventListener('click', () => $('hist').close());
  $('hist').addEventListener('click', (e) => { if (e.target === $('hist')) $('hist').close(); });
  $('hist').addEventListener('close', () => { clearInterval(hist.timer); hideTip(); });
  $('hist-csv').addEventListener('click', downloadCsv);
  $('hist-showset').addEventListener('change', drawHistory);
  for (const b of document.querySelectorAll('[data-htab]')) {
    b.addEventListener('click', () => {
      hist.tab = b.dataset.htab;
      for (const x of document.querySelectorAll('[data-htab]')) x.classList.toggle('active', x === b);
      drawHistory();
    });
  }
  for (const b of document.querySelectorAll('.hist-range button')) {
    b.addEventListener('click', () => {
      hist.hours = Number(b.dataset.h);
      for (const x of document.querySelectorAll('.hist-range button')) x.classList.toggle('active', x === b);
      loadHistory();
    });
  }
  window.addEventListener('resize', () => { if ($('hist').open) drawHistory(); });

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
        fetch('/api/layout').then((r) => r.json()).then((l) => { layout = l; build(); render(); });
      }
    };
    ws.onclose = () => { wsUp = false; render(); setTimeout(connect, 2000); };
    ws.onerror = () => ws.close();
  }

  setInterval(() => { $('clock').textContent = new Date().toLocaleString('tr-TR'); }, 1000);
  $('clock').textContent = new Date().toLocaleString('tr-TR');

  fetch('/api/layout').then((r) => r.json()).then((l) => { layout = l; build(); connect(); });
})();
