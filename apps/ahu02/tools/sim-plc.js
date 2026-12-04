// AHU-02 PLC simülatörü (sadece test için). Gerçek register haritasıyla aynı adreslerde
// makul değerler üreten sahte bir Modbus TCP sunucusu açar; BMS'i PLC olmadan denemeye yarar.
//
// Kullanım:  node tools/sim-plc.js [--port 5020] [--unit 1] [--alarms] [--alarm-now] [--strict]
// Ardından config/settings.json -> plc.host: "127.0.0.1", plc.port: 5020 yapın (testten sonra geri alın).
// --alarms   : arada bir donma alarmı, filtre alarmı ve fan uyarısı üretir (alarm ekranını denemek için).
// --alarm-now: hemen 60 sn donma alarmı + dönüş F7 filtre alarmı + taze hava damper alarmı,
//              üfleme fanı "motor sıcak" uyarısı ve dönüş fanı manuel mod verir (hepsi reset ile temizlenir).
// --strict   : listede olmayan adresleri (holding 0, 7, 8 · input 20) "illegal address" ile reddeder;
//              BMS'in blok okumayı otomatik bölmesini denemek için.
// --oa 18    : dış hava sıcaklığını sabitler (ör. --oa 18 ve set 18 °C ile bypass damperi açılır).
const ModbusRTU = require('modbus-serial');

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const PORT = Number(arg('port', 5020));
const UNIT = Number(arg('unit', 1));
const ALARMS = process.argv.includes('--alarms');
const ALARM_NOW = process.argv.includes('--alarm-now');
const STRICT = process.argv.includes('--strict');
const OA_FIX = arg('oa', null);

// coil 0 = CmdSelBMS_Input1 (start/stop), 1 = RemoteReset, 2 = RemoteForceStart
const coils = [1, 0, 0];
const di = new Array(60).fill(0); // 15..59: ayrıntılı alarmlar (liste 2026-12-03 15:33)
// holding: 1 SAF min, 2 SAF max, 3 EAF min, 4 EAF max, 5 TmpSet x10, 6 ControlSel, 9 COSet
const hold = [0, 1600, 3300, 1200, 2500, 215, 0, 0, 0, 800];
const HOLD_OK = new Set([1, 2, 3, 4, 5, 6, 9]);
const ir = new Array(25).fill(0);
const IR_OK = (a) => a <= 24 && a !== 20;

const NOM_S = 3300, NOM_E = 2500, RPM_S = 3200, RPM_E = 2587, KW_S = 1630, KW_E = 890, K = 95;

const st = {
  t0: Date.now(), saf: 0, eaf: 0, sa: 18, pre: 0, cool: 0, rec: 0, co2: 750,
  safH: 4120, eafH: 4098, alarmUntil: 0, alarmLatched: false, motS: 30, motE: 30,
  fil: [false, false, false, false, false], // Fil1 taze G4, Fil2 taze F7, Fil3 dönüş G4, Fil4 dönüş F7
  extra: new Set(), // aktif ayrıntılı alarm adresleri (DI)
};
if (ALARM_NOW) {
  st.alarmLatched = true; st.alarmUntil = Date.now() + 60000; st.fil[4] = true;
  for (const a of [31, 43, 21, 34]) st.extra.add(a); // OA damper alarmı, SAF motor sıcak uyarısı, EAF manuel, ön ısıtıcı manuel
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const noise = (a) => (Math.random() - 0.5) * 2 * a;

function step(dt) {
  const tm = (Date.now() - st.t0) / 1000;
  const oa = (OA_FIX != null ? Number(OA_FIX) : 6 + 9 * Math.sin(tm / 600)) + noise(0.2); // ~1 saatlik "gün": -3 .. 15 °C
  const set = hold[5] / 10;

  // alarm senaryosu
  if (ALARMS && !st.alarmLatched && Math.random() < dt / 300) { st.alarmLatched = true; st.alarmUntil = Date.now() + 25000; }
  const frost = st.alarmLatched && Date.now() < st.alarmUntil;
  if (ALARMS && Math.random() < dt / 600) st.fil[1 + Math.floor(Math.random() * 4)] = true;
  if (ALARMS && Math.random() < dt / 900) st.extra.add([45, 46, 56, 41][Math.floor(Math.random() * 4)]); // fan uyarıları
  if (coils[1]) { st.alarmLatched = false; st.fil.fill(false); st.extra.clear(); }

  const fault = [...st.extra].some((a) => [22, 23, 24, 27, 28, 29, 31, 32, 38, 39, 40, 48, 49, 50, 51, 59].includes(a));
  const run = (coils[0] === 1 || coils[2] === 1) && !frost && !fault;
  // CO2 kontrollü debi
  st.co2 = clamp(st.co2 + noise(6) + (run ? -0.4 * (st.saf / NOM_S) : 1.2) + 0.9, 420, 1600);
  const k = clamp((st.co2 - (hold[9] - 250)) / 500, 0, 1);
  const safSet = run ? hold[1] + (hold[2] - hold[1]) * k : 0;
  const eafSet = run ? hold[3] + (hold[4] - hold[3]) * k : 0;
  st.saf += (safSet - st.saf) * clamp(dt / 6, 0, 1);
  st.eaf += (eafSet - st.eaf) * clamp(dt / 6, 0, 1);

  // sıcaklık: ön ısıtıcı -> plakalı eşanjör (bypass ile) -> soğutucu
  const ra = 22 + noise(0.1);
  const err = set - st.sa;
  if (run) {
    // ısı geri kazanım önce devreye girer, yetmezse ön ısıtıcı, fazlaysa bypass açılır / soğutma
    const recWant = oa < ra ? clamp(st.rec + err * 12 * dt, 0, 100) : clamp(st.rec - err * 12 * dt, 0, 100);
    st.rec = recWant;
    if (st.rec >= 99 && err > 0.3) st.pre = clamp(st.pre + err * 4 * dt, 0, 100); else st.pre = clamp(st.pre - (err < 0 ? 6 : 1) * dt, 0, 100);
    if (err < -0.8 && st.pre <= 0) st.cool = clamp(st.cool - err * 3 * dt, 0, 100); else st.cool = clamp(st.cool - 5 * dt, 0, 100);
  } else { st.pre = clamp(st.pre - 10 * dt, 0, 100); st.cool = 0; st.rec = clamp(st.rec - 20 * dt, 0, 100); }
  const t1 = oa + (run ? st.pre * 0.14 : 0); // ön ısıtıcı (9.6 kW -> ~ +8.7 K)
  const eff = 0.54 * Math.min(1, (st.eaf + 1) / (st.saf + 1));
  const t2 = t1 + (ra - t1) * eff * (st.rec / 100);
  const target = run ? t2 - st.cool * 0.19 : oa + (ra - oa) * 0.5;
  st.sa += (target - st.sa) * clamp(dt / 8, 0, 1);

  const rs = st.saf / NOM_S, re = st.eaf / NOM_E;
  st.motS += ((32 + 30 * rs ** 2) - st.motS) * clamp(dt / 30, 0, 1);
  st.motE += ((30 + 22 * re ** 2) - st.motE) * clamp(dt / 30, 0, 1);
  if (run) { st.safH += dt / 3600; st.eafH += dt / 3600; }

  di[0] = st.fil[1] ? 1 : 0;
  di[1] = frost ? 1 : 0; di[2] = 0; di[3] = 0; di[4] = 0; di[5] = 0;
  di[6] = frost || fault ? 1 : 0;
  di[7] = st.pre > 1 ? 1 : 0;
  di[8] = run ? 1 : 0;
  di[9] = frost || fault || st.alarmLatched || st.fil.some(Boolean) || st.extra.size ? 1 : 0;
  di[10] = run ? 1 : 0; di[11] = run ? 1 : 0;
  di[12] = st.cool > 1 ? 1 : 0;
  di[13] = st.fil[2] ? 1 : 0;
  di[14] = coils[0];
  // 15..17 acil stop / faz / yangın girişleri (normal), 18..20 filtre korumaları, 35 donma (Frost_Alm)
  di[15] = 0; di[16] = 0; di[17] = 0;
  di[18] = st.fil[1] ? 1 : 0; di[19] = st.fil[3] ? 1 : 0; di[20] = st.fil[4] ? 1 : 0;
  for (let a = 21; a < 60; a++) di[a] = st.extra.has(a) ? 1 : 0;
  di[35] = frost ? 1 : 0;

  const r = (v) => Math.round(v);
  ir[0] = r(st.co2); ir[1] = r(safSet); ir[2] = r(eafSet); ir[3] = r(st.saf + (run ? noise(15) : 0)); ir[4] = r(st.eaf + (run ? noise(15) : 0));
  ir[5] = r(oa * 10); ir[6] = r(st.sa * 10); ir[7] = r(ra * 10); ir[8] = r(set * 10); // scale 10
  ir[9] = r(st.cool); ir[10] = r(st.rec); ir[11] = r(st.pre);
  ir[12] = r(st.safH); ir[13] = r(RPM_S * rs); ir[14] = r(st.motS * 10); ir[15] = r(KW_S * rs ** 3);
  ir[16] = r(st.eafH); ir[17] = r(RPM_E * re); ir[18] = r(st.motE * 10); ir[19] = r(KW_E * re ** 3);
  ir[21] = r(((st.eaf / K) ** 2) * 10); ir[22] = r(((st.saf / K) ** 2) * 10);
  ir[23] = r(re * (RPM_E / 3550) * 1000); ir[24] = r(rs * (RPM_S / 3550) * 1000); // % x10
}

let last = Date.now();
setInterval(() => { const now = Date.now(); step((now - last) / 1000); last = now; }, 250);

const toU16 = (v) => (v < 0 ? v + 65536 : v) & 0xffff;
const illegal = () => { const e = new Error('Illegal data address'); e.modbusErrorCode = 2; throw e; };
const vector = {
  getCoil: (a) => (a < coils.length ? !!coils[a] : (STRICT ? illegal() : false)),
  getDiscreteInput: (a) => (a < di.length ? !!di[a] : (STRICT ? illegal() : false)),
  getHoldingRegister: (a) => (HOLD_OK.has(a) ? toU16(hold[a]) : (STRICT ? illegal() : 0)),
  getInputRegister: (a) => (IR_OK(a) ? toU16(ir[a]) : (STRICT ? illegal() : 0)),
  setCoil: (a, v) => { if (a < coils.length) { coils[a] = v ? 1 : 0; console.log(`[sim] coil ${a} = ${coils[a]}`); } },
  setRegister: (a, v) => { if (HOLD_OK.has(a)) { hold[a] = v > 32767 ? v - 65536 : v; console.log(`[sim] holding ${a} = ${hold[a]}`); } },
};

const server = new ModbusRTU.ServerTCP(vector, { host: '0.0.0.0', port: PORT, unitID: UNIT });
server.on('socketError', (e) => console.error('[sim] soket hatası', e.message));
console.log(`AHU-02 PLC simülatörü: 0.0.0.0:${PORT}, unit ${UNIT}${ALARMS ? ' (alarm senaryosu açık)' : ''}${STRICT ? ' (tanımsız adresler reddedilir)' : ''}`);
