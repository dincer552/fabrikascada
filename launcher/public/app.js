(function () {
  const cardsEl = document.getElementById('cards');
  const verBadge = document.getElementById('ver-badge');
  const btn = document.getElementById('btn-guncelle');
  const msg = document.getElementById('update-msg');
  const status = document.getElementById('status');

  const NAME = { ahu01: 'AHU-01 Kafeterya', ahu02: 'AHU-02 Erkek Soyunma Odasi', radyant: 'Radyant Isatici' };

  function setStatus(txt, cls) {
    if (!status) return;
    status.textContent = txt;
    status.className = cls || '';
  }

  function render(apps) {
    cardsEl.innerHTML = '';
    for (const [key, info] of Object.entries(apps)) {
      const card = document.createElement('a');
      card.href = `http://localhost:${info.port}/`;
      card.target = '_blank';
      card.className = 'card';
      const aliveCls = info.alive ? 'ok' : 'down';
      const aliveTxt = info.alive ? 'calisiyor' : 'kapali';
      card.innerHTML = `
        <div class="name">${NAME[key] || key}</div>
        <div class="port">http://localhost:${info.port}/  (PID ${info.pid || '-'})</div>
        <div class="alive ${aliveCls}">${aliveTxt}${info.restartCount ? ' (yeniden baslat: ' + info.restartCount + ')' : ''}</div>
      `;
      cardsEl.appendChild(card);
    }
  }

  async function load() {
    try {
      const r = await fetch('/api/apps');
      const d = await r.json();
      verBadge.textContent = 'v' + d.version;
      render(d.apps || {});
      setStatus((d.apps && d.apps.ahu01 && d.apps.ahu01.alive) ? 'Bagli' : 'Hazir', d.apps && d.apps.ahu01 && d.apps.ahu01.alive ? 'ok' : 'down');
    } catch (e) {
      setStatus('Sunucu ulasilamadi', 'down');
      cardsEl.innerHTML = '<div style="color:#b91c1c">SCADA merkezi ulasilamadi.</div>';
    }
  }

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Guncelleniyor...';
    msg.textContent = '';
    try {
      const r = await fetch('/api/update', { method: 'POST' });
      const d = await r.json();
      if (d.updated) {
        msg.textContent = d.msg + ' Uygulama kapanip yeniden acilacak.';
        setTimeout(() => { window.location.reload(); }, 1500);
      } else {
        msg.textContent = d.msg || 'Guncel.';
        setTimeout(load, 800);
      }
    } catch (e) {
      msg.textContent = 'Guncelleme hatasi: ' + e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'GUNCELLE';
    }
  });

  load();
  setInterval(load, 10000);
})();
