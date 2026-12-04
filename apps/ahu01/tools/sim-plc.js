// AHU-01 PLC simülatörü (sadece test için). Gerçek register haritasıyla aynı adreslerde
// makul değerler üreten sahte bir Modbus TCP sunucusu açar; BMS'i PLC olmadan denemeye yarar.
//
// Kullanım:  node tools/sim-plc.js [--port 5020] [--unit 5] [--alarms]
// Ardından config/settings.json -> plc.host: "127.0.0.1", plc.port: 5020 yapın (testten sonra geri alın).
// --alarms: arada bir donma koruması / genel alarm üretir (alarm ekranını denemek için).
const ModbusRTU = require('modbus-serial');

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const PORT = Number(arg('port', 5020));
const UNIT = Number(arg('unit', 5));
const ALARMS = process.argv.includes('--alarms');
const ALARM_NOW = process.argv.includes('--alarm-now'); // test: hemen 60 sn donma alarmı

const coils = [1, 0];
const di = new Array(15).fill(0);
// CO2 set, SAF min/max, EAF min/max, TmpSet x10, ControlSel (0 üfleme / 1 kaskat), damper modu (0 off / 1 manuel / 2 auto), manuel set x10
const hold = [800, 2000, 5200, 2000, 5200, 215, 0, 2, 300];
const ir = new Array(28).fill(0);

const st = {
  t0: Date.now(), saf: 0, eaf: 0, sa: 18, heat: 0, cool: 0, mix: 35, co2: 750,
  fbMix: 0, fbEx: 0, fbOa: 0,
  safH: 18234, eafH: 18190, alarmUntil: 0, alarmLatched: false, motS: 30, motE: 30,
};
if (ALARM_NOW) { st.alarmLatched = true; st.alarmUntil = Date.now() + 60000; st.fil2 = true; }
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const noise = (a) => (Math.random() - 0.5) * 2 * a;

function step(dt) {
  const tm = (Date.now() - st.t0) / 1000;
  const oa = 7 + 5 * Math.sin(tm / 600) + noise(0.2); // ~1 saatlik "gün"
  const set = hold[5] / 10;

  // alarm senaryosu
  if (ALARMS && !st.alarmLatched && Math.random() < dt / 300) { st.alarmLatched = true; st.alarmUntil = Date.now() + 25000; }
  const frost = st.alarmLatched && Date.now() < st.alarmUntil;
  if (ALARMS && !st.fil1 && Math.random() < dt / 600) st.fil1 = true;
  if (coils[1]) { st.alarmLatched = false; st.fil1 = false; st.fil2 = false; }

  const run = coils[0] === 1 && !frost;
  // CO2 kontrollü debi
  st.co2 = clamp(st.co2 + noise(6) + (run ? -0.4 * (st.saf / 5200) : 1.2) + 0.9, 420, 1600);
  const k = clamp((st.co2 - (hold[0] - 250)) / 500, 0, 1);
  const safSet = run ? hold[1] + (hold[2] - hold[1]) * k : 0;
  const eafSet = run ? hold[3] + (hold[4] - hold[3]) * k * 0.95 : 0;
  st.saf += (safSet - st.saf) * clamp(dt / 6, 0, 1);
  st.eaf += (eafSet - st.eaf) * clamp(dt / 6, 0, 1);

  // karışım damperi: soğukta daha çok dönüş havası
  // IR20 = MixDmpInv (dönüş/karışım damperi). Manuel set MixDmp (taze hava) çıkışına yazılır -> ters çevrilir.
  const mode = hold[7];
  const mixT = !run ? 0 : mode === 1 ? 100 - hold[8] / 10 : mode === 0 ? 100 : clamp(55 - oa * 3, 15, 70);
  st.mix += (mixT - st.mix) * clamp(dt / 10, 0, 1);

  // sıcaklık kontrolü (basit PI benzeri)
  const ra = 21.5 + noise(0.1);
  const mixed = oa + (ra - oa) * (st.mix / 100);
  const err = set - st.sa;
  if (run) {
    if (err > 0.3 || st.heat > 0) st.heat = clamp(st.heat + err * 4 * dt, 0, 100);
    if (err < -0.8 && st.heat <= 0) st.cool = clamp(st.cool - err * 3 * dt, 0, 100); else st.cool = clamp(st.cool - 5 * dt, 0, 100);
  } else { st.heat = clamp(st.heat - 10 * dt, 0, 100); st.cool = 0; }
  const target = mixed + (run ? st.heat * 0.25 - st.cool * 0.15 : 0);
  st.sa += (target - st.sa) * clamp(dt / 8, 0, 1);

  const rs = st.saf / 5200, re = st.eaf / 5200;
  st.motS += ((32 + 30 * rs ** 2) - st.motS) * clamp(dt / 30, 0, 1);
  st.motE += ((30 + 22 * re ** 2) - st.motE) * clamp(dt / 30, 0, 1);
  if (run) { st.safH += dt / 3600; st.eafH += dt / 3600; }

  di[0] = st.fil1 ? 1 : 0;
  di[1] = frost ? 1 : 0; di[2] = 0; di[3] = 0; di[4] = 0; di[5] = 0;
  di[6] = frost ? 1 : 0;
  di[7] = st.heat > 1 ? 1 : 0;
  di[8] = run ? 1 : 0;
  di[9] = frost || st.alarmLatched || st.fil1 || st.fil2 ? 1 : 0;
  di[10] = run ? 1 : 0; di[11] = run ? 1 : 0;
  di[12] = st.cool > 1 ? 1 : 0;
  di[13] = st.fil2 ? 1 : 0;
  di[14] = coils[0];

  const r = (v) => Math.round(v);
  ir[0] = r(st.co2); ir[1] = r(safSet); ir[2] = r(eafSet); ir[3] = r(st.saf + (run ? noise(15) : 0)); ir[4] = r(st.eaf + (run ? noise(15) : 0));
  ir[5] = r(oa); ir[6] = r(st.sa); ir[7] = r(ra); ir[8] = r(set);
  ir[9] = r(st.cool); ir[10] = r(st.mix); ir[11] = r(st.heat);
  ir[12] = r(st.safH); ir[13] = r(2971 * rs); ir[14] = r(st.motS); ir[15] = r(2310 * rs ** 3);
  ir[16] = r(st.eafH); ir[17] = r(1950 * re); ir[18] = r(st.motE); ir[19] = r(1130 * re ** 3);
  // damper geri bildirimleri: aktüatör konumu çıkışı gecikmeli izler; taze/egzoz durunca kapanır
  st.fbMix += (st.mix - st.fbMix) * clamp(dt / 4, 0, 1);
  st.fbEx += ((run ? 100 - st.mix : 0) - st.fbEx) * clamp(dt / 4, 0, 1);
  st.fbOa += ((run ? 100 - st.mix : 0) - st.fbOa) * clamp(dt / 4, 0, 1);
  ir[23] = r(re * 100); ir[24] = r(rs * 100);
  ir[25] = r(st.fbMix); ir[26] = r(st.fbEx); ir[27] = r(st.fbOa);
  ir[20] = r(st.mix * 10); ir[21] = r(((st.eaf / 154) ** 2) * 10); ir[22] = r(((st.saf / 121) ** 2) * 10);
}

let last = Date.now();
setInterval(() => { const now = Date.now(); step((now - last) / 1000); last = now; }, 250);

const toU16 = (v) => (v < 0 ? v + 65536 : v) & 0xffff;
const vector = {
  getCoil: (a) => !!coils[a],
  getDiscreteInput: (a) => !!di[a],
  getHoldingRegister: (a) => (a < hold.length ? toU16(hold[a]) : 0),
  getInputRegister: (a) => (a < ir.length ? toU16(ir[a]) : 0),
  setCoil: (a, v) => { if (a < coils.length) { coils[a] = v ? 1 : 0; console.log(`[sim] coil ${a} = ${coils[a]}`); } },
  setRegister: (a, v) => { if (a < hold.length) { hold[a] = v > 32767 ? v - 65536 : v; console.log(`[sim] holding ${a} = ${hold[a]}`); } },
};

const server = new ModbusRTU.ServerTCP(vector, { host: '0.0.0.0', port: PORT, unitID: UNIT });
server.on('socketError', (e) => console.error('[sim] soket hatası', e.message));
console.log(`AHU-01 PLC simülatörü: 0.0.0.0:${PORT}, unit ${UNIT}${ALARMS ? ' (alarm senaryosu açık)' : ''}`);
