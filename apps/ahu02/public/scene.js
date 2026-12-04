// AHU-02 3D modeli: Systemair FL NG 20x30 (AHU_2 Soyunma Odası) seçim çıktısındaki ölçülerle (mm -> m) çizilir.
// Üst kat (taze hava, soldan sağa): OA damperi -> G4 + F7 filtre -> ön ısıtıcı -> plakalı eşanjör (üst yarı)
//                       (dönüş havası, sağdan sola): dönüş girişi -> G4 + F7 filtre -> eşanjör (üst yarı)
// Alt kat: egzoz damperi <- dönüş fanı <- boş <- eşanjör (alt yarı) -> soğutucu -> boş -> son ısıtıcı -> üfleme fanı
// Plakalı eşanjör iki katı birden kaplar (1071 mm). Plaka 600 mm, paket 718 mm; arka tarafta 200 mm bypass kanalı ve damperi.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/RoomEnvironment.js';

// ---------- ölçüler (m) ----------
const L = 4.936, LT = 3.559, W = 1.018, HB = 0.15, HD = 0.682;
const Y0 = HB, Y1 = HB + HD, Y2 = HB + 2 * HD;
const XB = [0, 0.938, 1.397, 2.468, 3.233, 3.692, 3.998, 4.936]; // alt kat bölümleri
const XT = [0, 1.091, 1.397, 2.468, 3.559]; // üst kat bölümleri
const yB = (Y0 + Y1) / 2, yT = (Y1 + Y2) / 2;
const ZF = W / 2; // ön yüz (servis kapıları) +z
const ZI = ZF - 0.05; // iç yarı genişlik (50 mm panel)
const OPEN_W = 0.768, OPEN_H = 0.410; // damper / kanal ağzı
// plakalı eşanjör: kare plakalar 45° döndürülmüş (önden baklava), z yönünde paket + bypass kanalı
const HX0 = 1.397, HX1 = 2.468, HXC = (HX0 + HX1) / 2, HXY = Y1;
const PE = 0.6, PD = PE / Math.SQRT2; // plaka kenarı, yarım köşegen
const ZP0 = -ZI + 0.2; // paket: ZP0..ZI (718 mm), bypass: -ZI..ZP0 (200 mm, arka)
const PACK = ZI - ZP0, BYW = ZP0 + ZI;
const ZPC = (ZP0 + ZI) / 2, ZBC = (-ZI + ZP0) / 2;
// fanlar (Ziehl-Abegg GR31C, çark ~310 mm)
const RF = 0.155, XS = 4.085, XE = 0.851;
// bobinler (32x28-12, 17 boru, 730 mm kanatlı genişlik)
const COIL_H = 0.544, COIL_W = 0.73;
const X_PRE = [1.215, 1.275], X_COOL = [2.62, 2.92], X_RE = [3.815, 3.875];

// hava renkleri (sRGB 0..1)
const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const AIR = { oa: hex('#3fd16b'), ra: hex('#f5c518'), ex: hex('#c46a2b'), sa: hex('#3aa0ff'), warm: hex('#ff6a3a'), cold: hex('#7fe0ff') };
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (cur, target, dt, rate) => cur + (target - cur) * (1 - Math.exp(-dt * rate));
// [[konum, renk], ...] tablosunda doğrusal ara renk
function stopColor(stops, x) {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) return mixc(stops[i - 1][1], stops[i][1], (x - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  }
  return stops[stops.length - 1][1];
}

// ---------- dokular ----------
function stripeTexture(base, line, every, w = 256, h = 64, vertical = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  g.fillStyle = line;
  if (vertical) for (let x = 0; x < w; x += every) g.fillRect(x, 0, 1, h);
  else for (let y = 0; y < h; y += every) g.fillRect(0, y, w, 1);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, '#fff'); gr.addColorStop(0.35, '#ffffffaa'); gr.addColorStop(1, '#ffffff00');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// ---------- hava akış yolu (yay uzunluğuna göre örneklenmiş tablo) ----------
// pts: [{ p:[x,y,z], s:[yayılma1, yayılma2], hole? }]  -> particles bu tabloyu izler
const REF = 0.26 * 0.42; // gövde kesiti (bu kesitte hız katsayısı 1)
function buildPath(pts) {
  const curve = new THREE.CatmullRomCurve3(pts.map((q) => new THREE.Vector3(...q.p)), false, 'centripetal', 0.5);
  const len = curve.getLength();
  const M = Math.max(240, Math.ceil(len * 180));
  const div = pts.length * 60;
  const lengths = curve.getLengths(div);
  const wu = pts.map((_, i) => lengths[Math.round((i / (pts.length - 1)) * div)] / len);
  const pos = new Float32Array(M * 3), side = new Float32Array(M * 3);
  const s1 = new Float32Array(M), s2 = new Float32Array(M), hole = new Float32Array(M), k = new Float32Array(M), xs = new Float32Array(M);
  const Z = new THREE.Vector3(0, 0, 1), v = new THREE.Vector3(), tg = new THREE.Vector3(), sd = new THREE.Vector3();
  let seg = 0;
  for (let j = 0; j < M; j++) {
    const u = j / (M - 1);
    curve.getPointAt(u, v);
    curve.getTangentAt(u, tg);
    sd.crossVectors(tg, Z);
    if (sd.lengthSq() < 1e-6) sd.set(0, 1, 0);
    sd.normalize();
    while (seg < pts.length - 2 && u > wu[seg + 1]) seg++;
    const a = pts[seg], b = pts[seg + 1];
    const t = clamp((u - wu[seg]) / Math.max(1e-6, wu[seg + 1] - wu[seg]), 0, 1);
    s1[j] = a.s[0] + (b.s[0] - a.s[0]) * t;
    s2[j] = a.s[1] + (b.s[1] - a.s[1]) * t;
    hole[j] = (a.hole || 0) + ((b.hole || 0) - (a.hole || 0)) * t;
    k[j] = clamp(REF / (s1[j] * s2[j] * (1 - hole[j] * hole[j] * 0.8)), 0.55, 2.6); // daralmada hızlanır
    pos.set([v.x, v.y, v.z], j * 3);
    side.set([sd.x, sd.y, sd.z], j * 3);
    xs[j] = v.x;
  }
  return { len, M, pos, side, s1, s2, hole, k, xs, col: new Float32Array(M * 3) };
}

class Stream {
  constructor(path, count, size) {
    this.path = path;
    this.n = count;
    this.size = size;
    this.u = new Float32Array(count);
    this.r = new Float32Array(count);
    this.a = new Float32Array(count);
    for (let i = 0; i < count; i++) { this.u[i] = Math.random(); this.reseed(i); }
    this.share = 0; // görünen parçacık oranı (debi payı)
    this.speed = 0; // m/s (görsel)
    this.boost = 0; // vurgulama
    this.setColor(() => [1, 1, 1]);
  }
  reseed(i) { this.r[i] = Math.sqrt(Math.random()); this.a[i] = Math.random() * Math.PI * 2; }
  setColor(fn) {
    const P = this.path;
    for (let j = 0; j < P.M; j++) P.col.set(fn(P.xs[j], j / (P.M - 1)), j * 3);
  }
}

// damper -> vurgulama / seçim anahtarı
const DAMPER_PART = { oa: 'oaDamper', ex: 'exDamper', byp: 'bypass' };

// ---------- 3D sahne ----------
export class AhuScene {
  constructor(container, opts = {}) {
    this.el = container;
    this.opts = opts;
    this.unit = opts.unit || {};
    this.state = { saf: 0, eaf: 0, safRot: 0, eafRot: 0, pre: 0, reheat: 0, cool: 0, safWarn: 0, eafWarn: 0, run: 0, glow: 0 };
    this.target = {};
    this.highlights = new Map();
    this.casing = 'glass';
    this.userMoved = false;
    this.cam = 'iso';

    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    container.prepend(r.domElement);
    this.renderer = r;

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.className = 'css2d';
    container.append(this.labelRenderer.domElement);

    this.scene = new THREE.Scene();
    const pm = new THREE.PMREMGenerator(r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 2.2;
    this.controls.maxDistance = 16;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('start', () => { this.userMoved = true; this.tween = null; });

    this.root = new THREE.Group();
    this.root.position.x = -L / 2 - 0.1;
    this.scene.add(this.root);

    this.buildLights();
    this.buildMaterials();
    this.buildCasing();
    this.buildExchanger();
    this.buildDampers();
    this.buildFilters();
    this.buildCoils();
    this.buildFans();
    this.buildDucts();
    this.buildFlow();
    this.buildLabelAnchors();
    this.setCasing('glass');

    this.raycaster = new THREE.Raycaster();
    this.bindPick();
    this.resize();
    this.setCamera('iso', true);
    new ResizeObserver(() => this.resize()).observe(container);

    this.timer = new THREE.Timer();
    this.t = 0;
    r.setAnimationLoop(() => this.frame());
  }

  // ---------- ışık / zemin ----------
  buildLights() {
    const s = this.scene;
    s.add(new THREE.HemisphereLight(0xc8d8ff, 0x1a1f2a, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(-3, 7, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -5, right: 5, top: 4, bottom: -3, near: 1, far: 20 });
    key.shadow.bias = -0.0005;
    key.shadow.radius = 4;
    s.add(key);
    const fill = new THREE.DirectionalLight(0x8fb4ff, 0.45);
    fill.position.set(4, 3, -5);
    s.add(fill);

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.ShadowMaterial({ opacity: 0.38 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);
    const grid = new THREE.GridHelper(16, 32, 0x24324a, 0x182234);
    grid.position.y = 0.001;
    grid.material.transparent = true;
    grid.material.opacity = 0.7;
    s.add(grid);

    this.preLight = new THREE.PointLight(0xff4a1a, 0, 1.8, 1.6);
    this.preLight.position.set((X_PRE[0] + X_PRE[1]) / 2, yT, 0);
    this.reheatLight = new THREE.PointLight(0xff4a1a, 0, 1.8, 1.6);
    this.reheatLight.position.set((X_RE[0] + X_RE[1]) / 2, yB, 0);
    this.coolLight = new THREE.PointLight(0x3aa0ff, 0, 2.0, 1.6);
    this.coolLight.position.set(2.77, yB, 0);
    this.root.add(this.preLight, this.reheatLight, this.coolLight);
  }

  buildMaterials() {
    this.M = {
      profile: new THREE.MeshStandardMaterial({ color: 0xaab4c2, metalness: 0.75, roughness: 0.32 }),
      base: new THREE.MeshStandardMaterial({ color: 0x2b313b, metalness: 0.4, roughness: 0.6 }),
      glass: new THREE.MeshStandardMaterial({ color: 0xa9c1e0, metalness: 0.1, roughness: 0.15, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }),
      back: new THREE.MeshStandardMaterial({ color: 0x7a8696, metalness: 0.55, roughness: 0.45, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide }),
      inner: new THREE.MeshStandardMaterial({ color: 0x8b96a6, metalness: 0.6, roughness: 0.4, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }),
      floor: new THREE.MeshStandardMaterial({ color: 0x4a5463, metalness: 0.55, roughness: 0.5 }),
      galv: new THREE.MeshStandardMaterial({ color: 0xb7c0cc, metalness: 0.8, roughness: 0.35 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x1b1f26, metalness: 0.3, roughness: 0.55 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x2a2e35, metalness: 0.0, roughness: 0.9 }),
      copper: new THREE.MeshStandardMaterial({ color: 0xc8763c, metalness: 0.85, roughness: 0.32 }),
      steel: new THREE.MeshStandardMaterial({ color: 0xd8dee6, metalness: 0.9, roughness: 0.22 }),
      duct: new THREE.MeshStandardMaterial({ color: 0xc0c9d4, metalness: 0.7, roughness: 0.3, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }),
      ductEdge: new THREE.LineBasicMaterial({ color: 0x55657e, transparent: true, opacity: 0.8 }),
      yellow: new THREE.MeshStandardMaterial({ color: 0xf2c200, metalness: 0.2, roughness: 0.5 }),
      red: new THREE.MeshStandardMaterial({ color: 0xd8262c, metalness: 0.2, roughness: 0.5 }),
      blue: new THREE.MeshStandardMaterial({ color: 0x2667d8, metalness: 0.2, roughness: 0.5 }),
      window: new THREE.MeshStandardMaterial({ color: 0x1c2a3d, metalness: 0.9, roughness: 0.06, emissive: 0x0a1626 }),
    };
    this.solidPanel = new THREE.MeshStandardMaterial({ color: 0xc9ced6, metalness: 0.25, roughness: 0.55, side: THREE.DoubleSide });
  }

  mesh(geo, mat, x, y, z, part) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    if (part) m.userData.part = part;
    this.root.add(m);
    return m;
  }
  box(w, h, d, mat, x, y, z, part) { return this.mesh(new THREE.BoxGeometry(w, h, d), mat, x, y, z, part); }

  // ---------- kabin ----------
  buildCasing() {
    const P = 0.032;
    this.profiles = [];
    const bar = (x0, y0, z0, x1, y1, z1) => {
      const m = this.box(Math.max(P, x1 - x0), Math.max(P, y1 - y0), Math.max(P, z1 - z0), this.M.profile, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      this.profiles.push(m);
      return m;
    };
    const zf = ZF - P / 2, zb = -ZF + P / 2;
    // boyuna profiller (ön ve arka). Eşanjör bölümü iki katı kapladığı için orada ara profil yok.
    const lon = (x0, x1, y, h = P) => { for (const z of [zf, zb]) bar(x0, y - h / 2, z, x1, y + h / 2, z); };
    lon(0, L, Y0 + P / 2);
    lon(0, LT, Y2 - P / 2);
    lon(0, HX0, Y1, 2 * P);
    lon(HX1, LT, Y1, 2 * P);
    lon(LT, L, Y1 - P / 2);
    // bölüm halkaları: dikmeler + enine profiller
    const ring = (x, y0, y1, xmax) => {
      const xx = clamp(x, P / 2, xmax - P / 2);
      for (const z of [zf, zb]) bar(xx, y0, z, xx, y1, z);
      bar(xx, y0 + P / 2, -ZF, xx, y0 + P / 2, ZF);
      bar(xx, y1 - P / 2, -ZF, xx, y1 - P / 2, ZF);
    };
    for (const x of XB) ring(x, Y0, Y1, L);
    for (const x of XT) ring(x, Y1, Y2, LT);

    // taban şasesi + kaldırma delikleri
    this.box(L, HB - 0.01, W, this.M.base, L / 2, (HB - 0.01) / 2, 0);
    const holeMat = new THREE.MeshBasicMaterial({ color: 0x0b0e13 });
    for (const x of XB) {
      for (const dx of [0.05, -0.05]) {
        const xx = clamp(x + dx, 0.05, L - 0.05);
        if ((x === 0 && dx < 0) || (x === L && dx > 0)) continue;
        for (const yy of [0.045, 0.1]) {
          const h = new THREE.Mesh(new THREE.CircleGeometry(0.016, 16), holeMat);
          h.position.set(xx, yy, ZF + 0.002);
          this.root.add(h);
        }
      }
    }

    // paneller
    this.panels = [];
    const panel = (geo, mat, x, y, z, rx, ry, kind) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, 0);
      m.userData.kind = kind;
      m.receiveShadow = true;
      this.root.add(m);
      this.panels.push(m);
      return m;
    };
    const plane = (w, h) => new THREE.PlaneGeometry(w, h);
    const e = 0.003; // profillerle aynı düzlemde titreşmesin diye paneller biraz içeride
    // ön (+z) ve arka (-z)
    panel(plane(L, HD), this.M.glass, L / 2, yB, ZF - e, 0, 0, 'front');
    panel(plane(LT, HD), this.M.glass, LT / 2, yT, ZF - e, 0, 0, 'front');
    panel(plane(L, HD), this.M.back, L / 2, yB, -ZF + e, 0, 0, 'back');
    panel(plane(LT, HD), this.M.back, LT / 2, yT, -ZF + e, 0, 0, 'back');
    // üst yüzeyler (üst kat çatısı + alt katın açıkta kalan çatısı)
    panel(plane(LT, W), this.M.glass, LT / 2, Y2 - e, 0, -Math.PI / 2, 0, 'top');
    panel(plane(L - LT, W), this.M.glass, (L + LT) / 2, Y1 - e, 0, -Math.PI / 2, 0, 'top');
    // iç taban
    const fl = this.box(L - 0.01, 0.008, W - 0.01, this.M.floor, L / 2, Y0 + 0.004, 0);
    fl.castShadow = false;
    // katlar arası sac (eşanjör bölümü hariç)
    panel(plane(HX0, W - 0.01), this.M.inner, HX0 / 2, Y1, 0, Math.PI / 2, 0, 'inner');
    panel(plane(LT - HX1, W - 0.01), this.M.inner, (HX1 + LT) / 2, Y1, 0, Math.PI / 2, 0, 'inner');
    // uç yüzler (damper / kanal ağızlı)
    const endShape = (y0, y1) => {
      const s = new THREE.Shape([new THREE.Vector2(-ZF, y0), new THREE.Vector2(ZF, y0), new THREE.Vector2(ZF, y1), new THREE.Vector2(-ZF, y1)]);
      const yc = (y0 + y1) / 2;
      const h = new THREE.Path();
      h.moveTo(-OPEN_W / 2, yc - OPEN_H / 2); h.lineTo(OPEN_W / 2, yc - OPEN_H / 2); h.lineTo(OPEN_W / 2, yc + OPEN_H / 2); h.lineTo(-OPEN_W / 2, yc + OPEN_H / 2); h.closePath();
      s.holes.push(h);
      return new THREE.ShapeGeometry(s);
    };
    panel(endShape(Y0, Y1), this.M.back, e, 0, 0, 0, Math.PI / 2, 'end');
    panel(endShape(Y1, Y2), this.M.back, e, 0, 0, 0, Math.PI / 2, 'end');
    panel(endShape(Y0, Y1), this.M.back, L - e, 0, 0, 0, Math.PI / 2, 'end');
    panel(endShape(Y1, Y2), this.M.back, LT - e, 0, 0, 0, Math.PI / 2, 'end');
    // eşanjör bölümündeki ayırma sacları (baklavanın köşelerinden duvarlara)
    const sheetV = (x, y0, y1) => panel(plane(2 * ZI, y1 - y0), this.M.inner, x, (y0 + y1) / 2, 0, 0, Math.PI / 2, 'inner');
    const sheetH = (x0, x1, y) => panel(plane(x1 - x0, 2 * ZI), this.M.inner, (x0 + x1) / 2, y, 0, Math.PI / 2, 0, 'inner');
    sheetV(HXC, HXY + PD, Y2 - 0.01);
    sheetV(HXC, Y0 + 0.01, HXY - PD);
    sheetH(HX0, HXC - PD, HXY);
    sheetH(HXC + PD, HX1, HXY);

    // kapı kolları ve gözetleme camları (ön yüz)
    this.frontDetails = [];
    const handle = (x, y) => { const m = this.box(0.025, 0.1, 0.03, this.M.dark, x, y, ZF + 0.016); this.frontDetails.push(m); };
    for (const x1 of [0.938, 1.397, 2.468, 3.233, 3.692, 4.936]) { handle(x1 - 0.07, yB + 0.14); handle(x1 - 0.07, yB - 0.14); }
    for (const x1 of [1.091, 2.468, 3.559]) { handle(x1 - 0.07, yT + 0.14); handle(x1 - 0.07, yT - 0.14); }
    this.windows = [];
    for (const [x, y] of [[0.25, yT + 0.12], [3.32, yT + 0.12], [0.3, yB + 0.12], [4.62, yB + 0.12]]) {
      const w = new THREE.Group();
      const glass = new THREE.Mesh(new THREE.CircleGeometry(0.065, 32), this.M.window);
      const rim = new THREE.Mesh(new THREE.RingGeometry(0.065, 0.08, 32), this.M.galv);
      glass.position.z = 0.002; rim.position.z = 0.003;
      w.add(glass, rim);
      w.position.set(x, y, ZF);
      this.root.add(w);
      this.windows.push(w);
    }
    // servis şalterleri (fan bölümleri) + üfleme bölümünde acil stop butonu
    for (const [x, y] of [[4.76, yB + 0.17], [0.72, yB + 0.17]]) {
      this.box(0.08, 0.11, 0.06, this.M.yellow, x, y, ZF + 0.03);
      const k = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.03, 20), this.M.red);
      k.rotation.x = Math.PI / 2;
      k.position.set(x, y, ZF + 0.075);
      this.root.add(k);
    }
    this.box(0.07, 0.07, 0.04, this.M.yellow, 4.62, yB - 0.12, ZF + 0.02);
    const panic = new THREE.Mesh(new THREE.SphereGeometry(0.026, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), this.M.red);
    panic.rotation.x = Math.PI / 2;
    panic.position.set(4.62, yB - 0.12, ZF + 0.04);
    this.root.add(panic);
  }

  setCasing(mode) {
    this.casing = mode;
    const glassOp = mode === 'glass' ? 0.07 : 0;
    for (const p of this.panels) {
      const kind = p.userData.kind;
      if (mode === 'solid' && (kind === 'front' || kind === 'top' || kind === 'back' || kind === 'end')) {
        p.material = this.solidPanel;
        p.visible = true;
        p.castShadow = true;
      } else {
        p.castShadow = false;
        p.material = kind === 'front' || kind === 'top' ? this.M.glass : kind === 'inner' ? this.M.inner : this.M.back;
        p.visible = mode !== 'none' || kind === 'inner';
      }
    }
    this.M.glass.opacity = glassOp;
    for (const w of this.windows) w.visible = mode === 'solid';
    for (const h of this.frontDetails) h.visible = mode === 'solid';
  }

  // ---------- plakalı eşanjör ----------
  buildExchanger() {
    // yan yüzlerde plaka kenarları (4.5 mm aralık) çizgi olarak görünür; ön/arka kare yüz düz alüminyum
    const tx = stripeTexture('#cfd6df', '#8794a5', 4, 256, 16, true); // u = z ekseni (±x yüzleri)
    tx.repeat.set(PACK / 0.0045 / 64, 1);
    const ty = stripeTexture('#cfd6df', '#8794a5', 4, 16, 256, false); // v = z ekseni (±y yüzleri)
    ty.repeat.set(1, PACK / 0.0045 / 64);
    const side = (map) => new THREE.MeshStandardMaterial({ color: 0xffffff, map, metalness: 0.55, roughness: 0.38, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide, emissive: 0xffb347, emissiveIntensity: 0 });
    const face = new THREE.MeshStandardMaterial({ color: 0xc3ccd8, metalness: 0.7, roughness: 0.3, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide, emissive: 0xffb347, emissiveIntensity: 0 });
    this.plateMats = [side(tx), side(ty), face];
    const mats = [this.plateMats[0], this.plateMats[0], this.plateMats[1], this.plateMats[1], face, face];
    const pack = this.mesh(new THREE.BoxGeometry(PE, PE, PACK), mats, HXC, HXY, ZPC, 'hx');
    pack.rotation.z = Math.PI / 4;
    pack.castShadow = false;
    // paket köşe profilleri (z boyunca)
    for (const [x, y] of [[HXC, HXY + PD], [HXC, HXY - PD], [HXC - PD, HXY], [HXC + PD, HXY]]) {
      const c = this.box(0.03, 0.03, PACK, this.M.galv, x, y, ZPC, 'hx');
      c.rotation.z = Math.PI / 4;
    }
    // bypass kanalı (arka 200 mm): sadece taze hava tarafına açık, dönüş tarafı yüzleri kapalı
    const faceSheet = (cx, cy, ang) => {
      const g = new THREE.PlaneGeometry(PE, BYW);
      g.rotateX(Math.PI / 2);
      const m = new THREE.Mesh(g, this.M.inner);
      m.position.set(cx, cy, ZBC);
      m.rotation.z = ang;
      m.userData.part = 'bypass';
      this.root.add(m);
    };
    faceSheet(HXC + PD / 2, HXY + PD / 2, -Math.PI / 4); // sağ üst (dönüş girişi tarafı)
    faceSheet(HXC - PD / 2, HXY - PD / 2, -Math.PI / 4); // sol alt (egzoz çıkışı tarafı)
    // drenaj tavası (paslanmaz, ortaya eğimli) + tahliye
    const panGeo = new THREE.BoxGeometry(HX1 - HX0 - 0.04, 0.05, W - 0.04);
    const pp = panGeo.attributes.position;
    const half = (HX1 - HX0 - 0.04) / 2;
    for (let j = 0; j < pp.count; j++) if (pp.getY(j) < 0) pp.setY(j, pp.getY(j) - (1 - Math.abs(pp.getX(j)) / half) * 0.03);
    panGeo.computeVertexNormals();
    this.mesh(panGeo, this.M.steel, HXC, Y0 + 0.04, 0, 'hx');
    const drain = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.22, 12), this.M.dark);
    drain.rotation.x = Math.PI / 2;
    drain.position.set(HXC, Y0 + 0.02, ZF + 0.05);
    this.root.add(drain);
  }

  // ---------- damperler ----------
  makeDamper(name, { x, y, z, w, h, n }) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    this.root.add(g);
    const fm = this.M.galv;
    const depth = 0.125;
    const fb = (bw, bh, bd, px, py, pz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), fm); m.position.set(px, py, pz); m.castShadow = true; g.add(m); };
    const t = 0.035;
    fb(depth, t, w + 2 * t, 0, h / 2 + t / 2, 0); fb(depth, t, w + 2 * t, 0, -h / 2 - t / 2, 0);
    fb(depth, h, t, 0, 0, w / 2 + t / 2); fb(depth, h, t, 0, 0, -w / 2 - t / 2);
    const mat = new THREE.MeshStandardMaterial({ color: 0x9aa6b6, metalness: 0.7, roughness: 0.35, emissive: 0x000000 });
    const blades = [];
    const bh = h / n;
    for (let i = 0; i < n; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.01, bh * 1.04, w - 0.01), mat);
      b.position.y = -h / 2 + bh * (i + 0.5);
      b.userData.part = DAMPER_PART[name];
      b.userData.dir = i % 2 ? 1 : -1; // karşıt kanatlı damper
      b.castShadow = true;
      g.add(b);
      blades.push(b);
    }
    // aktüatör
    const act = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.12), this.M.dark);
    act.position.set(-0.02, h / 2 - 0.05, w / 2 + 0.09);
    g.add(act);
    this.dampers[name] = { group: g, blades, mat };
  }

  // bypass damperi: bypass kanalının taze hava giriş yüzünde (eşanjörün sol üst yüzü, 45°)
  makeBypassDamper() {
    const g = new THREE.Group();
    g.position.set(HXC - PD / 2, HXY + PD / 2, ZBC);
    g.rotation.z = Math.PI / 4; // yerel x = yüz doğrultusu, yerel y = yüz normali (dışa)
    this.root.add(g);
    const fm = this.M.galv;
    const t = 0.022, d = 0.05;
    const fb = (bw, bh, bd, px, py, pz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), fm); m.position.set(px, py, pz); m.userData.part = 'bypass'; g.add(m); };
    fb(PE, d, t, 0, 0, BYW / 2 - t / 2); fb(PE, d, t, 0, 0, -BYW / 2 + t / 2);
    fb(t, d, BYW, PE / 2 - t / 2, 0, 0); fb(t, d, BYW, -PE / 2 + t / 2, 0, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x9aa6b6, metalness: 0.7, roughness: 0.35, emissive: 0x000000 });
    const n = 5, bw = (PE - 2 * t) / n;
    const blades = [];
    for (let i = 0; i < n; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(bw * 1.04, 0.008, BYW - 2 * t), mat);
      b.position.x = -PE / 2 + t + bw * (i + 0.5);
      b.userData.part = 'bypass';
      b.userData.dir = i % 2 ? 1 : -1;
      g.add(b);
      blades.push(b);
    }
    const act = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.06, 0.06), this.M.dark);
    act.position.set(-PE / 2 + 0.09, 0.05, BYW / 2 - 0.05);
    act.userData.part = 'bypass';
    g.add(act);
    this.dampers.byp = { group: g, blades, mat };
  }

  buildDampers() {
    this.dampers = {};
    this.makeDamper('oa', { x: -0.0625, y: yT, z: 0, w: OPEN_W, h: OPEN_H, n: 4 });
    this.makeDamper('ex', { x: -0.0625, y: yB, z: 0, w: OPEN_W, h: OPEN_H, n: 4 });
    this.makeBypassDamper();
  }

  // ---------- filtreler ----------
  // section: 'f1' (taze hava) / 'f2' (dönüş), side: 's' / 'r'. Parçalar: g4s, f7s (taze), g4r, f7r (dönüş).
  // G4 panel önde, F7 torbalar hava yönünde uzanır (dir: +1 sağa, -1 sola).
  makeFilterSet(section, side, { xg4, xf7, dir, y }) {
    const pg4 = `g4${side}`, pf7 = `f7${side}`;
    const pleat = stripeTexture('#eef0ec', '#c9cdc5', 6, 256, 32, true);
    pleat.repeat.set(4, 1);
    const g4Mat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: pleat, roughness: 0.95 });
    const fh = HD - 0.08;
    this.box(0.048, fh, W - 0.1, g4Mat, xg4, y, 0, pg4);
    for (const s of [-1, 1]) {
      this.box(0.06, 0.03, W - 0.08, this.M.galv, xg4, y + s * (fh / 2 + 0.005), 0, pg4);
      this.box(0.06, fh, 0.03, this.M.galv, xg4, y, s * (W / 2 - 0.065), pg4);
    }
    const frame = this.box(0.03, fh, W - 0.1, this.M.galv, xf7, y, 0, pf7);
    frame.material = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.6, roughness: 0.4, transparent: true, opacity: 0.55 });
    const bagMat = new THREE.MeshStandardMaterial({ color: 0xe6dcbc, roughness: 1, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false });
    const n = 8, pw = (W - 0.12) / n, depth = 0.56;
    for (let i = 0; i < n; i++) {
      const geo = new THREE.BoxGeometry(depth, fh - 0.04, pw * 0.78, 4, 1, 1);
      const p = geo.attributes.position;
      for (let j = 0; j < p.count; j++) {
        const t = dir > 0 ? (p.getX(j) + depth / 2) / depth : (depth / 2 - p.getX(j)) / depth; // 0 çerçeve, 1 uç
        p.setZ(j, p.getZ(j) * (1 - 0.82 * t));
        p.setY(j, p.getY(j) * (1 - 0.06 * t));
      }
      geo.computeVertexNormals();
      this.mesh(geo, bagMat, xf7 + dir * (0.015 + depth / 2), y, -W / 2 + 0.06 + pw * (i + 0.5), pf7);
    }
    this.filters[pg4] = { mat: g4Mat, clean: g4Mat.color.clone(), section };
    this.filters[pf7] = { mat: bagMat, clean: bagMat.color.clone(), section };
  }

  buildFilters() {
    this.filters = {};
    this.filterDirtyCol = new THREE.Color(0x7d6a4a);
    this.makeFilterSet('f1', 's', { xg4: 0.42, xf7: 0.47, dir: 1, y: yT });
    this.makeFilterSet('f2', 'r', { xg4: 3.12, xf7: 3.07, dir: -1, y: yT });
  }

  // ---------- bataryalar ----------
  buildCoils() {
    const fins = stripeTexture('#c3c9d1', '#7f8893', 3, 256, 16, true);
    fins.repeat.set(5, 1);
    const coil = (part, [x0, x1], y, emissive) => {
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: fins, metalness: 0.55, roughness: 0.42, emissive, emissiveIntensity: 0 });
      const xc = (x0 + x1) / 2, th = x1 - x0;
      this.box(th, COIL_H, COIL_W, mat, xc, y, 0, part);
      // kör saclar (batarya kesiti ile gövde arası)
      const hIn = HD - 0.05;
      const sh = (hIn - COIL_H) / 2;
      for (const s of [-1, 1]) {
        this.box(th + 0.02, sh, 2 * ZI, this.M.galv, xc, y + s * (COIL_H / 2 + sh / 2), 0, part);
        this.box(th + 0.02, COIL_H, ZI - COIL_W / 2, this.M.galv, xc, y, s * (COIL_W / 2 + (ZI - COIL_W / 2) / 2), part);
      }
      return mat;
    };
    this.preMat = coil('pre', X_PRE, yT, 0xff3010);
    this.coolMat = coil('cool', X_COOL, yB, 0x1e8bff);
    this.reheatMat = coil('reheat', X_RE, yB, 0xff3010);
    // kollektörler + bağlantı boruları (ön yüz)
    const pipe = (x, y0, y1, r, band) => {
      const h = new THREE.Mesh(new THREE.CylinderGeometry(r, r, y1 - y0, 16), this.M.copper);
      h.position.set(x, (y0 + y1) / 2, ZF - 0.07);
      h.castShadow = true;
      this.root.add(h);
      for (const yy of [y1 - 0.05, y0 + 0.07]) {
        const s = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.9, r * 0.9, 0.2, 16), this.M.copper);
        s.rotation.x = Math.PI / 2;
        s.position.set(x, yy, ZF + 0.03);
        this.root.add(s);
        const b = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.95, r * 0.95, 0.03, 16), band);
        b.rotation.x = Math.PI / 2;
        b.position.set(x, yy, ZF + 0.1);
        this.root.add(b);
      }
    };
    pipe(X_PRE[0] + 0.012, Y1 + 0.08, Y2 - 0.08, 0.011, this.M.red);
    pipe(X_PRE[1] - 0.012, Y1 + 0.08, Y2 - 0.08, 0.011, this.M.red);
    pipe(X_RE[0] + 0.012, Y0 + 0.08, Y1 - 0.08, 0.011, this.M.red);
    pipe(X_RE[1] - 0.012, Y0 + 0.08, Y1 - 0.08, 0.011, this.M.red);
    pipe(2.66, Y0 + 0.08, Y1 - 0.08, 0.024, this.M.blue);
    pipe(2.88, Y0 + 0.08, Y1 - 0.08, 0.024, this.M.blue);
    // damla tutucu
    const deMat = new THREE.MeshStandardMaterial({ color: 0x8e98a6, metalness: 0.3, roughness: 0.6 });
    for (let i = 0; i < 14; i++) {
      const b = this.box(0.09, HD - 0.12, 0.006, deMat, 3.06, yB, -W / 2 + 0.07 + i * ((W - 0.14) / 13), 'cool');
      b.rotation.y = i % 2 ? 0.55 : -0.55;
    }
    // paslanmaz eğimli drenaj tavası + tahliye
    const panGeo = new THREE.BoxGeometry(0.74, 0.05, W - 0.04);
    const pp = panGeo.attributes.position;
    for (let j = 0; j < pp.count; j++) if (pp.getY(j) < 0) pp.setY(j, pp.getY(j) - (pp.getX(j) / 0.74 + 0.5) * 0.03);
    panGeo.computeVertexNormals();
    this.mesh(panGeo, this.M.steel, 2.85, Y0 + 0.04, 0, 'cool');
    const drain = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.22, 12), this.M.dark);
    drain.rotation.x = Math.PI / 2;
    drain.position.set(3.15, Y0 + 0.02, ZF + 0.05);
    this.root.add(drain);

    // yoğuşma damlaları (soğutma çalışırken)
    const N = 80;
    const g = new THREE.BufferGeometry();
    this.drops = { n: N, y: new Float32Array(N), x: new Float32Array(N), z: new Float32Array(N), v: new Float32Array(N), pos: new Float32Array(N * 3), amount: 0 };
    for (let i = 0; i < N; i++) this.resetDrop(i, true);
    g.setAttribute('position', new THREE.BufferAttribute(this.drops.pos, 3));
    this.dropMat = new THREE.PointsMaterial({ color: 0x9fd8ff, size: 0.022, map: dotTexture(), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    this.dropPts = new THREE.Points(g, this.dropMat);
    this.root.add(this.dropPts);
  }
  resetDrop(i, init) {
    const d = this.drops;
    d.x[i] = X_COOL[1] + 0.01 + Math.random() * 0.03;
    d.z[i] = (Math.random() - 0.5) * (COIL_W - 0.05);
    d.y[i] = init ? Y0 + 0.1 + Math.random() * (HD - 0.2) : yB + COIL_H / 2 - Math.random() * 0.2;
    d.v[i] = 0.1 + Math.random() * 0.25;
  }

  // ---------- plug fanlar ----------
  makeFan(name, { x, y, dir, R, motorLen }) {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    g.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2; // yerel +z = hava yönü
    this.root.add(g);
    const part = name;
    // emiş paneli (dairesel delikli bölme)
    const ws = new THREE.Shape([new THREE.Vector2(-ZF + 0.02, -HD / 2 + 0.02), new THREE.Vector2(ZF - 0.02, -HD / 2 + 0.02), new THREE.Vector2(ZF - 0.02, HD / 2 - 0.02), new THREE.Vector2(-ZF + 0.02, HD / 2 - 0.02)]);
    const hole = new THREE.Path(); hole.absarc(0, 0, R * 1.32, 0, Math.PI * 2, true);
    ws.holes.push(hole);
    const wall = new THREE.Mesh(new THREE.ShapeGeometry(ws, 32), this.M.inner);
    g.add(wall);
    // emiş konisi (bell mouth)
    const prof = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      prof.push(new THREE.Vector2(R * 1.02 + R * 0.3 * Math.pow(1 - t, 2), t * R * 0.55));
    }
    const coneMat = new THREE.MeshStandardMaterial({ color: 0x9aa6b6, metalness: 0.8, roughness: 0.3, side: THREE.DoubleSide });
    const cone = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), coneMat);
    cone.rotation.x = Math.PI / 2;
    cone.userData.part = part;
    g.add(cone);
    // çark (döner)
    const rotor = new THREE.Group();
    rotor.position.z = R * 0.5;
    g.add(rotor);
    const rotorMat = new THREE.MeshStandardMaterial({ color: 0x3e6db5, metalness: 0.55, roughness: 0.35, emissive: 0x000000 });
    const depth = R * 0.75;
    const shroud = new THREE.Mesh(new THREE.TorusGeometry(R * 0.98, 0.011, 8, 48), rotorMat);
    rotor.add(shroud);
    const back = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.04, R * 1.04, 0.011, 48), rotorMat);
    back.rotation.x = Math.PI / 2;
    back.position.z = depth;
    rotor.add(back);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.28, R * 0.32, depth * 0.6, 24), this.M.dark);
    hub.rotation.x = Math.PI / 2;
    hub.position.z = depth * 0.7;
    rotor.add(hub);
    const nb = 7, r0 = R * 0.42, r1 = R * 1.0, th = 0.0055;
    for (let b = 0; b < nb; b++) {
      const pts = [], ret = [];
      for (let i = 0; i <= 10; i++) {
        const f = i / 10, r = r0 + (r1 - r0) * f, a = -0.75 * f; // geriye eğik
        const px = r * Math.cos(a), py = r * Math.sin(a);
        const nx = -Math.sin(a + 0.5), ny = Math.cos(a + 0.5);
        pts.push(new THREE.Vector2(px + nx * th, py + ny * th));
        ret.unshift(new THREE.Vector2(px - nx * th, py - ny * th));
      }
      const shape = new THREE.Shape([...pts, ...ret]);
      const geo = new THREE.ExtrudeGeometry(shape, { depth: depth - 0.01, bevelEnabled: false, curveSegments: 4 });
      const blade = new THREE.Mesh(geo, rotorMat);
      blade.rotation.z = (b / nb) * Math.PI * 2;
      blade.castShadow = true;
      rotor.add(blade);
    }
    rotor.traverse((o) => { if (o.isMesh) o.userData.part = part; });
    // EC motor (dış rotorlu gövde + soğutma kanatları + elektronik kutu)
    const motorMat = new THREE.MeshStandardMaterial({ color: 0x4b525d, metalness: 0.6, roughness: 0.4, emissive: 0x000000 });
    const mz0 = R * 0.5 + depth + 0.02;
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.62, R * 0.62, motorLen, 32), motorMat);
    motor.rotation.x = Math.PI / 2;
    motor.position.z = mz0 + motorLen / 2;
    motor.castShadow = true;
    motor.userData.part = part;
    g.add(motor);
    for (let i = 0; i < 6; i++) {
      const fin = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.7, R * 0.7, 0.007, 32), motorMat);
      fin.rotation.x = Math.PI / 2;
      fin.position.z = mz0 + 0.025 + i * ((motorLen - 0.05) / 5);
      fin.userData.part = part;
      g.add(fin);
    }
    const ebox = new THREE.Mesh(new THREE.BoxGeometry(R * 0.7, R * 0.35, motorLen * 0.7), this.M.dark);
    ebox.position.set(0, R * 0.75, mz0 + motorLen / 2);
    g.add(ebox);
    // taşıyıcı şase + yaylı izolatörler
    const floorY = -HD / 2 + 0.03;
    const legH = -R * 0.55 - floorY;
    for (const sx of [-R * 0.45, R * 0.45]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.03, legH, 0.03), this.M.dark);
      leg.position.set(sx, floorY + legH / 2, mz0 + motorLen / 2);
      g.add(leg);
    }
    const rail = (sx) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, motorLen + depth + R * 0.7), this.M.dark);
      m.position.set(sx, floorY + 0.06, (R * 0.2 + mz0 + motorLen) / 2);
      m.castShadow = true;
      g.add(m);
      for (const zz of [R * 0.3, mz0 + motorLen - 0.05]) {
        const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.05, 12), this.M.galv);
        sp.position.set(sx, floorY + 0.015, zz);
        g.add(sp);
      }
    };
    rail(-ZF + 0.18); rail(ZF - 0.18);
    const cross = new THREE.Mesh(new THREE.BoxGeometry(W - 0.36, 0.04, 0.05), this.M.dark);
    cross.position.set(0, floorY + 0.06, mz0 + motorLen / 2);
    g.add(cross);
    this.fans[name] = { group: g, rotor, rotorMat, motorMat, coneMat, angle: 0 };
  }

  buildFans() {
    this.fans = {};
    this.makeFan('saf', { x: XS, y: yB, dir: 1, R: RF, motorLen: 0.17 });
    this.makeFan('eaf', { x: XE, y: yB, dir: -1, R: RF, motorLen: 0.17 });
  }

  // ---------- kanallar ----------
  buildDucts() {
    const duct = (x0, x1, y, flexAt) => {
      const g = new THREE.BoxGeometry(x1 - x0, OPEN_H, OPEN_W);
      const m = new THREE.Mesh(g, this.M.duct);
      m.position.set((x0 + x1) / 2, y, 0);
      this.root.add(m);
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(g), this.M.ductEdge);
      e.position.copy(m.position);
      this.root.add(e);
      if (flexAt != null) {
        const f = new THREE.Mesh(new THREE.BoxGeometry(0.085, OPEN_H + 0.03, OPEN_W + 0.03), this.M.rubber);
        f.position.set(flexAt, y, 0);
        f.material = new THREE.MeshStandardMaterial({ color: 0x2a2e35, roughness: 0.9, transparent: true, opacity: 0.55, depthWrite: false });
        this.root.add(f);
      }
    };
    duct(L + 0.085, L + 0.75, yB, L + 0.0425); // üfleme
    duct(LT + 0.085, LT + 0.75, yT, LT + 0.0425); // dönüş girişi
    duct(-0.85, -0.125, yB, null); // egzoz
    duct(-0.85, -0.125, yT, null); // taze hava
  }

  // ---------- hava akışı ----------
  buildFlow() {
    const ul = [HXC - PD / 2, HXY + PD / 2], lr = [HXC + PD / 2, HXY - PD / 2]; // taze hava: sol üst -> sağ alt yüz
    const ur = [HXC + PD / 2, HXY + PD / 2], ll = [HXC - PD / 2, HXY - PD / 2]; // dönüş: sağ üst -> sol alt yüz
    const plate = (from, to, z, sz) => [
      { p: [from[0] + (from[0] < HXC ? -0.06 : 0.06), from[1] + 0.03, z * 0.7], s: [0.24, sz + 0.02] },
      { p: [from[0], from[1], z], s: [0.26, sz] },
      { p: [HXC, HXY, z], s: [0.26, sz] },
      { p: [to[0], to[1], z], s: [0.26, sz] },
      { p: [to[0] + (to[0] < HXC ? -0.08 : 0.08), to[1] - 0.06, z * 0.6], s: [0.24, sz + 0.04] },
    ];
    const paths = {
      oa: buildPath([
        { p: [-1.05, yT, 0], s: [0.18, 0.33] }, { p: [-0.5, yT, 0], s: [0.185, 0.34] }, { p: [-0.12, yT, 0], s: [0.19, 0.35] },
        { p: [0.1, yT, 0], s: [0.25, 0.40] }, { p: [0.45, yT, 0], s: [0.26, 0.42] }, { p: [1.0, yT, 0], s: [0.26, 0.42] },
        { p: [1.3, yT, 0], s: [0.26, 0.42] }, { p: [1.52, yT - 0.03, 0], s: [0.22, 0.40] },
      ]),
      hx: buildPath([{ p: [1.52, yT - 0.03, 0], s: [0.22, 0.40] }, ...plate(ul, lr, ZPC, 0.32), { p: [2.40, yB + 0.03, 0], s: [0.24, 0.40] }]),
      byp: buildPath([{ p: [1.52, yT - 0.03, 0], s: [0.22, 0.40] }, ...plate(ul, lr, ZBC, 0.075), { p: [2.40, yB + 0.03, 0], s: [0.24, 0.40] }]),
      sa: buildPath([
        { p: [2.40, yB + 0.03, 0], s: [0.24, 0.40] }, { p: [2.6, yB, 0], s: [0.26, 0.42] }, { p: [3.05, yB, 0], s: [0.26, 0.42] },
        { p: [3.5, yB, 0], s: [0.26, 0.42] }, { p: [3.95, yB, 0], s: [0.25, 0.40] },
        { p: [XS - 0.02, yB, 0], s: [RF, RF] }, { p: [XS + 0.13, yB, 0], s: [RF * 0.84, RF * 0.84] },
        { p: [XS + 0.30, yB, 0], s: [0.25, 0.40], hole: 0.55 }, { p: [XS + 0.62, yB, 0], s: [0.26, 0.42], hole: 0.3 },
        { p: [L, yB, 0], s: [0.19, 0.35] }, { p: [L + 0.95, yB, 0], s: [0.18, 0.33] },
      ]),
      ra: buildPath([
        { p: [LT + 0.95, yT, 0], s: [0.18, 0.33] }, { p: [LT + 0.3, yT, 0], s: [0.185, 0.34] }, { p: [LT, yT, 0], s: [0.19, 0.35] },
        { p: [3.3, yT, 0], s: [0.26, 0.42] }, { p: [2.75, yT, 0], s: [0.26, 0.42] }, { p: [2.40, yT - 0.03, 0], s: [0.22, 0.40] },
        ...plate(ur, ll, ZPC, 0.32),
        { p: [1.45, yB + 0.03, 0], s: [0.24, 0.40] }, { p: [1.15, yB, 0], s: [0.26, 0.42] },
        { p: [XE + 0.02, yB, 0], s: [RF, RF] }, { p: [XE - 0.13, yB, 0], s: [RF * 0.84, RF * 0.84] },
        { p: [XE - 0.30, yB, 0], s: [0.25, 0.40], hole: 0.55 }, { p: [XE - 0.62, yB, 0], s: [0.26, 0.42], hole: 0.3 },
        { p: [-0.12, yB, 0], s: [0.19, 0.35] }, { p: [-0.5, yB, 0], s: [0.185, 0.34] }, { p: [-1.05, yB, 0], s: [0.18, 0.33] },
      ]),
    };
    const counts = { oa: 480, hx: 420, byp: 140, sa: 820, ra: 900 };
    this.streams = {};
    let total = 0;
    for (const [k, p] of Object.entries(paths)) { this.streams[k] = new Stream(p, counts[k], 0.032); total += counts[k]; }
    // dönüş havası eşanjörden geçince egzoz havası olur
    this.streams.ra.setColor((x) => stopColor([[1.65, AIR.ex], [2.25, AIR.ra]], x));
    this.TRAIL = 5;
    const N = total * this.TRAIL;
    const g = new THREE.BufferGeometry();
    this.fp = { pos: new Float32Array(N * 3), col: new Float32Array(N * 3), alpha: new Float32Array(N), size: new Float32Array(N) };
    g.setAttribute('position', new THREE.BufferAttribute(this.fp.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.fp.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.fp.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.fp.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(L / 2, 1, 0), 8);
    this.flowMat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 } },
      vertexShader: `
        attribute vec3 color; attribute float alpha; attribute float size;
        varying vec3 vColor; varying float vAlpha; uniform float uScale;
        void main() {
          vColor = color; vAlpha = alpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = max(1.0, size * uScale / -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          if (d > 0.5 || vAlpha < 0.004) discard;
          float a = smoothstep(0.5, 0.05, d);
          gl_FragColor = vec4(vColor * (0.75 + 0.6 * (1.0 - d * 2.0)), a * vAlpha);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.flowPts = new THREE.Points(g, this.flowMat);
    this.flowPts.frustumCulled = false;
    this.flowPts.renderOrder = 5;
    this.root.add(this.flowPts);
    this.colorKey = '';
  }

  // taze hava rengi: ön ısıtıcıda ısınır, plakalardan geçen kısım dönüş havasının ısısını alır,
  // bypass'tan geçen kısım almaz; birleşen hava soğutucu ve son ısıtıcıdan geçip üfleme rengine döner.
  updateColors(pre, plate, cool, reheat) {
    const key = `${pre.toFixed(2)}|${plate.toFixed(2)}|${cool.toFixed(2)}|${reheat.toFixed(2)}`;
    if (key === this.colorKey) return;
    this.colorKey = key;
    const afterPre = mixc(AIR.oa, AIR.warm, pre * 0.9);
    const afterHx = mixc(afterPre, AIR.ra, 0.5);
    const joined = mixc(afterPre, afterHx, plate);
    const afterCool = cool > 0.02 ? mixc(mixc(joined, AIR.sa, 0.5), AIR.cold, cool * 0.8) : mixc(joined, AIR.sa, 0.3);
    const afterRe = mixc(afterCool, AIR.warm, reheat * 0.8);
    const xp = (X_PRE[0] + X_PRE[1]) / 2;
    this.streams.oa.setColor((x) => stopColor([[xp - 0.05, AIR.oa], [xp + 0.1, afterPre]], x));
    this.streams.hx.setColor((x, u) => stopColor([[0.3, afterPre], [0.72, afterHx]], u));
    this.streams.byp.setColor(() => afterPre);
    this.streams.sa.setColor((x) => stopColor([[2.55, joined], [2.62, joined], [2.95, afterCool], [X_RE[0] - 0.02, afterCool], [X_RE[1] + 0.08, afterRe], [4.3, afterRe], [4.8, AIR.sa]], x));
  }

  stepFlow(dt) {
    const fp = this.fp;
    const TR = this.TRAIL;
    const ghostA = [1, 0.7, 0.46, 0.28, 0.14], ghostS = [1, 0.9, 0.8, 0.7, 0.6];
    let o = 0;
    for (const s of Object.values(this.streams)) {
      const P = s.path;
      const visible = s.share * s.n;
      const fade = 0.07 / P.len;
      const gAlpha = clamp(s.speed / 0.08, 0, 1);
      const du0 = (s.speed * dt) / P.len;
      const gap = (0.01 + s.speed * 0.024) / P.len;
      const sz = s.size * (1 + s.boost * 0.6);
      for (let i = 0; i < s.n; i++) {
        let u = s.u[i];
        const j0 = Math.min(P.M - 1, Math.max(0, Math.round(u * (P.M - 1))));
        u += du0 * P.k[j0];
        if (u >= 1) { u -= 1; s.reseed(i); }
        s.u[i] = u;
        const vis = clamp(visible - i, 0, 1) * gAlpha;
        const rr = s.r[i], aa = s.a[i];
        for (let g = 0; g < TR; g++) {
          const ug = u - g * gap;
          const idx = o * 3;
          if (ug < 0 || vis <= 0) { fp.alpha[o] = 0; o++; continue; }
          const f = ug * (P.M - 1);
          const j = Math.min(P.M - 2, Math.floor(f));
          const t = f - j;
          const j3 = j * 3, k3 = j3 + 3;
          const h = P.hole[j];
          const r2 = h + (1 - h) * rr;
          const a1 = r2 * Math.cos(aa) * P.s1[j], a2 = r2 * Math.sin(aa) * P.s2[j];
          fp.pos[idx] = P.pos[j3] + (P.pos[k3] - P.pos[j3]) * t + P.side[j3] * a1;
          fp.pos[idx + 1] = P.pos[j3 + 1] + (P.pos[k3 + 1] - P.pos[j3 + 1]) * t + P.side[j3 + 1] * a1;
          fp.pos[idx + 2] = P.pos[j3 + 2] + (P.pos[k3 + 2] - P.pos[j3 + 2]) * t + a2;
          fp.col[idx] = P.col[j3]; fp.col[idx + 1] = P.col[j3 + 1]; fp.col[idx + 2] = P.col[j3 + 2];
          const edge = Math.min(1, ug / fade, (1 - ug) / fade);
          fp.alpha[o] = vis * edge * ghostA[g] * (0.85 + s.boost * 0.3);
          fp.size[o] = sz * ghostS[g];
          o++;
        }
      }
    }
    const geo = this.flowPts.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.attributes.alpha.needsUpdate = true;
    geo.attributes.size.needsUpdate = true;
  }

  // ---------- etiket noktaları ----------
  buildLabelAnchors() {
    this.labelGroup = new THREE.Group();
    this.root.add(this.labelGroup);
    this.anchors = {
      oa: { at: [-0.82, yT + 0.02, 0.1] },
      ex: { at: [-0.82, yB + 0.02, 0.1] },
      ra: { at: [LT + 0.62, yT + 0.12, 0.1] },
      sa: { at: [L + 0.62, yB + 0.12, 0.1] },
      pre: { at: [0.9, Y2 + 0.42, 0.25], from: [(X_PRE[0] + X_PRE[1]) / 2, Y2 - 0.1, 0.1] },
      hx: { at: [2.35, Y2 + 0.42, 0.25], from: [HXC + 0.05, HXY + 0.12, ZPC] },
      eaf: { at: [0.42, 0.03, ZF + 1.0], from: [0.62, yB - 0.12, 0.25], flip: true },
      cool: { at: [2.5, 0.03, ZF + 0.42], from: [2.77, Y0 + 0.28, ZF - 0.05], flip: true },
      reheat: { at: [3.6, 0.03, ZF + 1.0], from: [3.845, Y0 + 0.28, ZF - 0.05], flip: true },
      saf: { at: [4.65, 0.03, ZF + 0.42], from: [4.35, yB - 0.12, 0.25], flip: true },
      f1: { at: [0.72, Y2 - 0.1, ZF - 0.02] },
      f2: { at: [2.82, Y2 - 0.1, ZF - 0.02] },
    };
    this.leaderMat = new THREE.LineDashedMaterial({ color: 0x6a7d9c, dashSize: 0.05, gapSize: 0.035, transparent: true, opacity: 0.75 });
  }

  attachLabel(id, el) {
    const a = this.anchors[id];
    if (!a) return;
    const obj = new CSS2DObject(el);
    obj.position.set(...a.at);
    this.labelGroup.add(obj);
    a.obj = obj;
    if (a.from) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a.from), new THREE.Vector3(...a.at)]);
      const line = new THREE.Line(g, this.leaderMat);
      line.computeLineDistances();
      this.labelGroup.add(line);
      a.line = line;
    }
    el.addEventListener('click', (e) => { e.stopPropagation(); if (this.opts.onPick) this.opts.onPick(id); });
  }

  setLabelsVisible(on) { this.labelsOn = on; }

  // Arkadan bakınca ön taraftaki etiketleri arka tarafa al; tepeden bakınca etiketleri gizle (üst üste binmesin).
  placeLabels() {
    const back = this.camera.position.z < 0;
    if (back !== this.labelsBack) {
      this.labelsBack = back;
      for (const a of Object.values(this.anchors)) {
        if (!a.flip || !a.obj) continue;
        const sgn = back ? -1 : 1;
        const at = [a.at[0], a.at[1], sgn * a.at[2]];
        const from = [a.from[0], a.from[1], sgn * a.from[2]];
        a.obj.position.set(...at);
        a.line.geometry.setFromPoints([new THREE.Vector3(...from), new THREE.Vector3(...at)]);
        a.line.computeLineDistances();
      }
    }
    this.labelGroup.visible = this.labelsOn !== false && this.controls.getPolarAngle() > 0.5;
  }

  // ---------- seçim (tıklama) ----------
  bindPick() {
    const dom = this.renderer.domElement;
    let down = null;
    dom.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    dom.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) { down = null; return; }
      down = null;
      const r = dom.getBoundingClientRect();
      const p = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      this.raycaster.setFromCamera(p, this.camera);
      const hits = this.raycaster.intersectObjects(this.root.children, true);
      for (const h of hits) {
        let o = h.object;
        while (o && !o.userData.part) o = o.parent;
        if (o && o.userData.part) { if (this.opts.onPick) this.opts.onPick(o.userData.part); return; }
      }
    });
  }

  highlight(part, on) {
    if (on) this.highlights.set(part, this.t); else this.highlights.delete(part);
  }

  // ---------- kamera ----------
  presetPose(name) {
    const target = new THREE.Vector3(0, 0.85, 0);
    const dirs = {
      iso: new THREE.Vector3(-0.42, 0.5, 1),
      front: new THREE.Vector3(0, 0.06, 1),
      top: new THREE.Vector3(0, 1, 0.12),
      back: new THREE.Vector3(0.42, 0.5, -1),
    };
    const d = dirs[name] || dirs.iso;
    d.normalize();
    // görüş alanına sığacak uzaklık (kanallar + etiketler dahil ~8 m)
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const span = name === 'top' ? 8.0 : name === 'front' ? 8.2 : 8.0;
    const vspan = name === 'top' ? 3.2 : 3.1;
    const dist = Math.max((span / 2) / Math.tan(hfov / 2), (vspan / 2) / Math.tan(vfov / 2)) * (name === 'iso' || name === 'back' ? 0.92 : 1.02);
    if (name === 'top') target.y = 0.6;
    if (name === 'iso' || name === 'back') target.y = 0.5;
    if (name === 'iso') target.x = -0.62;
    if (name === 'back') target.x = 0.2;
    return { pos: target.clone().add(d.multiplyScalar(dist)), target };
  }

  setCamera(name, instant) {
    this.cam = name;
    this.userMoved = false;
    const pose = this.presetPose(name);
    if (instant) {
      this.camera.position.copy(pose.pos);
      this.controls.target.copy(pose.target);
      this.controls.update();
      this.tween = null;
      return;
    }
    this.tween = { t: 0, from: this.camera.position.clone(), fromT: this.controls.target.clone(), to: pose.pos, toT: pose.target };
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.labelRenderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.flowMat.uniforms.uScale.value = (h * this.renderer.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    if (!this.userMoved && !this.tween) this.setCamera(this.cam, true);
  }

  // ---------- canlı değerler ----------
  // v: { safFlow, eafFlow, safSpeed (0..1), eafSpeed (0..1), pre, reheat, cool (0..1 vana),
  //      bypass (0..1 bypass damperi açıklığı, null = bilinmiyor), frost, alarm, run, nominal,
  //      safWarn, eafWarn (uyarı: motor turuncu), safFault, eafFault (arıza: motor kırmızı yanıp söner),
  //      filters: { g4s, f7s, g4r, f7r } (kirli), dampAlarm: { oa, ex } (damper konum alarmı) }
  update(v) { this.target = { ...this.target, ...v }; }

  frame() {
    this.timer.update();
    const dt = Math.min(0.05, this.timer.getDelta());
    this.t += dt;
    const T = this.target, S = this.state;
    const nominal = T.nominal || 3300;

    // akış hızları
    const qs = T.safFlow != null ? T.safFlow / nominal : (T.safSpeed || 0);
    const qe = T.eafFlow != null ? T.eafFlow / nominal : (T.eafSpeed || 0);
    S.saf = ease(S.saf, clamp(qs, 0, 1.4), dt, 1.2);
    S.eaf = ease(S.eaf, clamp(qe, 0, 1.4), dt, 1.2);
    S.run = ease(S.run, T.run ? 1 : 0, dt, 1.2);
    // damperler: OA / egzoz geri bildirimsiz (çalışırken açık), bypass PLC sinyalinden
    S.dpos = S.dpos || { oa: 0, ex: 0, byp: 0 };
    const want = { oa: S.run, ex: S.run, byp: T.bypass == null ? 0 : clamp(T.bypass, 0, 1) };
    for (const k of ['oa', 'ex', 'byp']) S.dpos[k] = ease(S.dpos[k], want[k], dt, 1.5);
    const D = S.dpos;
    // taze havanın bypass'tan geçen payı (bypass tam açıkken ~%75)
    const bypShare = 0.75 * D.byp, plateShare = 1 - bypShare;
    S.pre = ease(S.pre, clamp(T.pre ?? 0, 0, 1), dt, 1.5);
    S.reheat = ease(S.reheat, clamp(T.reheat ?? 0, 0, 1), dt, 1.5);
    S.cool = ease(S.cool, clamp(T.cool ?? 0, 0, 1), dt, 1.5);
    const V0 = 0.95;
    const st = this.streams;
    st.oa.speed = V0 * S.saf; st.oa.share = 1;
    st.hx.speed = V0 * S.saf * 0.75; st.hx.share = plateShare;
    st.byp.speed = V0 * S.saf * 0.55; st.byp.share = bypShare;
    st.sa.speed = V0 * S.saf; st.sa.share = 1;
    st.ra.speed = V0 * S.eaf; st.ra.share = 1;
    this.updateColors(S.pre, plateShare, S.cool, S.reheat);
    const hlStream = { oa: ['oa', 'oaDamper'], hx: ['hx'], byp: ['bypass', 'hx'], sa: ['sa'], ra: ['ra', 'ex', 'exDamper'] };
    for (const [k, s] of Object.entries(st)) {
      const on = hlStream[k].some((p) => this.highlights.has(p));
      s.boost = ease(s.boost, on ? 1 : 0, dt, 6);
    }
    this.stepFlow(dt);

    // fanlar (görsel devir: maks. ~2.6 tur/s, gerçek devirle orantılı)
    for (const [name, f] of Object.entries(this.fans)) {
      const sp = clamp(T[`${name}Speed`] ?? 0, 0, 1.3);
      S[`${name}Rot`] = ease(S[`${name}Rot`], sp, dt, 0.9);
      f.angle += S[`${name}Rot`] * 2.6 * Math.PI * 2 * dt;
      f.rotor.rotation.z = f.angle;
      const warn = T[`${name}Warn`] || T[`${name}Fault`] ? 1 : 0;
      S[`${name}Warn`] = ease(S[`${name}Warn`], warn, dt, 2);
      f.motorMat.color.setRGB(0.29 + 0.5 * S[`${name}Warn`], 0.32 - 0.05 * S[`${name}Warn`], 0.36 - 0.2 * S[`${name}Warn`]);
      const fault = T[`${name}Fault`] ? 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(this.t * 7)) : 0;
      f.motorMat.emissive.setRGB(fault, 0, 0);
      const hl = this.highlights.has(name) ? 0.35 + 0.25 * Math.sin(this.t * 6) : 0;
      f.rotorMat.emissive.setRGB(0.3 * hl + fault, 0.6 * hl, 1.0 * hl);
      f.coneMat.emissive.setRGB(0.3 * hl + fault, 0.6 * hl, 1.0 * hl);
    }

    // damper kanatları
    for (const [name, d] of Object.entries(this.dampers)) {
      const ang = (Math.PI / 2) * 0.92 * clamp(D[name], 0, 1);
      for (const b of d.blades) b.rotation.z = b.userData.dir * ang;
      const hl = this.highlights.has(DAMPER_PART[name]) ? 0.35 + 0.25 * Math.sin(this.t * 6) : 0;
      const da = T.dampAlarm && T.dampAlarm[name] ? 0.3 + 0.4 * (0.5 + 0.5 * Math.sin(this.t * 7)) : 0;
      d.mat.emissive.setRGB(0.3 * hl + da, 0.6 * hl, 1.0 * hl);
    }

    // eşanjör plakaları: iki hava akımı varken ısı transferi hafif sıcak parıltı ile gösterilir
    S.glow = ease(S.glow, plateShare * Math.min(S.saf, S.eaf, 1), dt, 1.5);
    const hlX = this.highlights.has('hx') ? 0.25 + 0.15 * Math.sin(this.t * 6) : 0;
    for (const m of this.plateMats) {
      m.emissive.setRGB(1 * (1 - hlX) + 0.3 * hlX, 0.7 * (1 - hlX) + 0.6 * hlX, 0.28 * (1 - hlX) + hlX);
      m.emissiveIntensity = S.glow * 0.22 + hlX;
    }

    // bataryalar
    const blink = 0.5 + 0.5 * Math.sin(this.t * 7);
    const pulse = (part) => (this.highlights.has(part) ? 0.3 + 0.2 * Math.sin(this.t * 6) : 0);
    const heatCoil = (mat, level, hl, frost) => {
      if (frost) {
        mat.emissive.setRGB(0.6 * blink + 0.2, 0.75 * blink + 0.2, 1);
        mat.emissiveIntensity = 0.9;
      } else {
        mat.emissive.setRGB(1 * (level > 0.01 ? 1 : 0) + hl * 0.3, 0.19 + hl * 0.6, 0.06 + hl);
        mat.emissiveIntensity = level * 1.8 + hl;
      }
    };
    heatCoil(this.preMat, S.pre, pulse('pre'), T.frost);
    heatCoil(this.reheatMat, S.reheat, pulse('reheat'), false);
    const hlC = pulse('cool');
    this.coolMat.emissive.setRGB(0.12 + hlC * 0.3, 0.55 + hlC * 0.4, 1);
    this.coolMat.emissiveIntensity = S.cool * 0.9 + hlC;
    this.preLight.intensity = S.pre * 2.4;
    this.reheatLight.intensity = S.reheat * 2.4;
    this.coolLight.intensity = S.cool * 2.2;
    // filtreler: alarmı olan filtre (G4 panel veya F7 torba) kirli (kahverengi) görünür ve sarı nabız atar
    S.dirt = S.dirt || {};
    for (const [part, f] of Object.entries(this.filters)) {
      S.dirt[part] = ease(S.dirt[part] ?? 0, T.filters && T.filters[part] ? 1 : 0, dt, 1.5);
      const dirt = S.dirt[part];
      const hl = Math.max(pulse(part), pulse(f.section));
      const warn = dirt * (0.12 + 0.12 * blink);
      const clean = f.clean, dirty = this.filterDirtyCol;
      f.mat.color.setRGB(clean.r + (dirty.r - clean.r) * dirt, clean.g + (dirty.g - clean.g) * dirt, clean.b + (dirty.b - clean.b) * dirt);
      f.mat.emissive.setRGB(0.3 * hl + warn, 0.6 * hl + warn * 0.62, 1.0 * hl);
    }

    // yoğuşma damlaları
    const d = this.drops;
    d.amount = ease(d.amount, S.cool > 0.15 && S.saf > 0.05 ? S.cool : 0, dt, 1);
    this.dropMat.opacity = d.amount * 0.9;
    if (d.amount > 0.01) {
      for (let i = 0; i < d.n; i++) {
        d.v[i] += 2.5 * dt;
        d.y[i] -= d.v[i] * dt;
        if (d.y[i] < Y0 + 0.07) this.resetDrop(i, false);
        d.pos[i * 3] = d.x[i]; d.pos[i * 3 + 1] = d.y[i]; d.pos[i * 3 + 2] = d.z[i];
      }
      this.dropPts.geometry.attributes.position.needsUpdate = true;
    }

    // genel alarm: kabin profilleri kırmızı yanıp söner
    const al = T.alarm ? 0.25 + 0.35 * blink : 0;
    this.M.profile.emissive.setRGB(al, 0, 0);

    // kamera geçişi
    if (this.tween) {
      const tw = this.tween;
      tw.t = Math.min(1, tw.t + dt / 0.9);
      const k = tw.t < 0.5 ? 4 * tw.t ** 3 : 1 - (-2 * tw.t + 2) ** 3 / 2;
      this.camera.position.lerpVectors(tw.from, tw.to, k);
      this.controls.target.lerpVectors(tw.fromT, tw.toT, k);
      if (tw.t >= 1) this.tween = null;
    }
    this.controls.update();
    this.placeLabels();
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
  }
}
