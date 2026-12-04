// AHU-01 3D modeli: Systemair FL NG 30x30 seçim çıktısındaki ölçülerle (mm -> m) çizilir.
// Alt kat: karışım (taze hava damperi + G4) -> F7 torba filtre -> ısıtıcı -> boş -> soğutucu -> üfleme fanı
// Üst kat: karışım (egzoz damperi + karışım damperi) <- dönüş fanı <- boş <- dönüş havası girişi
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/RoomEnvironment.js';

// ---------- ölçüler (m) ----------
const L = 4.171, W = 1.018, HB = 0.15, HD = 0.988;
const Y0 = HB, Y1 = HB + HD, Y2 = HB + 2 * HD;
const LT = 2.182;
const XB = [0, 0.632, 1.703, 2.009, 2.468, 3.233, 4.171];
const XT = [0, 0.632, 1.550, 2.182];
const yB = (Y0 + Y1) / 2, yT = (Y1 + Y2) / 2;
const ZF = W / 2; // ön yüz (servis kapıları) +z
const OPEN_W = 0.768, OPEN_H = 0.710; // damper / kanal ağzı

// hava renkleri (sRGB 0..1)
const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const AIR = { oa: hex('#3fd16b'), ra: hex('#f5c518'), ex: hex('#c46a2b'), sa: hex('#3aa0ff'), warm: hex('#ff6a3a'), cold: hex('#7fe0ff') };
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (cur, target, dt, rate) => cur + (target - cur) * (1 - Math.exp(-dt * rate));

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
  const REF = 0.40 * 0.42;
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
const DAMPER_PART = { mix: 'damper', oa: 'oaDamper', ex: 'exDamper' };

// ---------- 3D sahne ----------
export class AhuScene {
  constructor(container, opts = {}) {
    this.el = container;
    this.opts = opts;
    this.unit = opts.unit || {};
    this.state = { saf: 0, eaf: 0, safRot: 0, eafRot: 0, mix: 0, heat: 0, cool: 0, frost: false, alarm: false, safWarn: 0, eafWarn: 0 };
    this.target = { ...this.state };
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
    Object.assign(key.shadow.camera, { left: -4.5, right: 4.5, top: 4, bottom: -3, near: 1, far: 20 });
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

    this.heatLight = new THREE.PointLight(0xff4a1a, 0, 2.2, 1.6);
    this.heatLight.position.set((XB[2] + XB[3]) / 2, yB, 0);
    this.coolLight = new THREE.PointLight(0x3aa0ff, 0, 2.2, 1.6);
    this.coolLight.position.set(2.77, yB, 0);
    this.root.add(this.heatLight, this.coolLight);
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
    const deck = (x0, x1, y0, y1, rings) => {
      for (const z of [zf, zb]) { bar(x0, y0 + P / 2, z, x1, y0 + P / 2, z); bar(x0, y1 - P / 2, z, x1, y1 - P / 2, z); }
      for (const x of rings) {
        const xx = clamp(x, x0 + P / 2, x1 - P / 2);
        for (const z of [zf, zb]) bar(xx, y0, z, xx, y1, z);
        bar(xx, y0 + P / 2, -ZF, xx, y0 + P / 2, ZF);
        bar(xx, y1 - P / 2, -ZF, xx, y1 - P / 2, ZF);
      }
    };
    deck(0, L, Y0, Y1, XB);
    deck(0, LT, Y1, Y2, XT);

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
    // ön (+z) ve arka (-z)
    const e = 0.003; // profillerle aynı düzlemde titreşmesin diye paneller biraz içeride
    panel(plane(L, HD), this.M.glass, L / 2, yB, ZF - e, 0, 0, 'front');
    panel(plane(LT, HD), this.M.glass, LT / 2, yT, ZF - e, 0, 0, 'front');
    panel(plane(L, HD), this.M.back, L / 2, yB, -ZF + e, 0, 0, 'back');
    panel(plane(LT, HD), this.M.back, LT / 2, yT, -ZF + e, 0, 0, 'back');
    // üst yüzeyler
    panel(plane(LT, W), this.M.glass, LT / 2, Y2 - e, 0, -Math.PI / 2, 0, 'top');
    panel(plane(L - LT, W), this.M.glass, (L + LT) / 2, Y1 - e, 0, -Math.PI / 2, 0, 'top');
    // iç taban
    const fl = this.box(L - 0.01, 0.008, W - 0.01, this.M.floor, L / 2, Y0 + 0.004, 0);
    fl.castShadow = false;
    // katlar arası sac (karışım damperi boşluklu)
    const mid = new THREE.Shape([new THREE.Vector2(0, -ZF), new THREE.Vector2(LT, -ZF), new THREE.Vector2(LT, ZF), new THREE.Vector2(0, ZF)]);
    const dh = new THREE.Path();
    dh.moveTo(0.06, -OPEN_W / 2); dh.lineTo(0.58, -OPEN_W / 2); dh.lineTo(0.58, OPEN_W / 2); dh.lineTo(0.06, OPEN_W / 2); dh.closePath();
    mid.holes.push(dh);
    panel(new THREE.ShapeGeometry(mid), this.M.inner, 0, Y1, 0, Math.PI / 2, 0, 'inner');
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

    // kapı kolları ve gözetleme camları (ön yüz)
    this.frontDetails = [];
    const handle = (x, y) => { const m = this.box(0.025, 0.11, 0.03, this.M.dark, x, y, ZF + 0.016); this.frontDetails.push(m); };
    for (const x1 of [0.632, 1.703, 4.171]) { handle(x1 - 0.07, yB + 0.18); handle(x1 - 0.07, yB - 0.18); }
    for (const x1 of [0.632, 1.55]) { handle(x1 - 0.07, yT + 0.18); handle(x1 - 0.07, yT - 0.18); }
    this.windows = [];
    for (const [x, y] of [[0.32, yB], [1.15, yB], [3.7, yB + 0.25], [1.1, yT + 0.25], [2.75, yB]]) {
      const w = new THREE.Group();
      const glass = new THREE.Mesh(new THREE.CircleGeometry(0.075, 32), this.M.window);
      const rim = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.092, 32), this.M.galv);
      glass.position.z = 0.002; rim.position.z = 0.003;
      w.add(glass, rim);
      w.position.set(x, y, ZF);
      this.root.add(w);
      this.windows.push(w);
    }
    // servis şalterleri (fan bölümleri)
    for (const [x, y] of [[4.02, yB + 0.3], [1.42, yT + 0.3]]) {
      this.box(0.09, 0.12, 0.06, this.M.yellow, x, y, ZF + 0.03);
      const k = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.03, 20), this.M.red);
      k.rotation.x = Math.PI / 2;
      k.position.set(x, y, ZF + 0.075);
      this.root.add(k);
    }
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

  // ---------- damperler ----------
  makeDamper(name, { x, y, z, w, h, n, horizontal }) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    this.root.add(g);
    const fm = this.M.galv;
    const depth = horizontal ? 0.06 : 0.125;
    const fb = (bw, bh, bd, px, py, pz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), fm); m.position.set(px, py, pz); m.castShadow = true; g.add(m); };
    const t = 0.035;
    if (horizontal) {
      fb(h + 2 * t, depth, t, 0, 0, w / 2 + t / 2); fb(h + 2 * t, depth, t, 0, 0, -w / 2 - t / 2);
      fb(t, depth, w, h / 2 + t / 2, 0, 0); fb(t, depth, w, -h / 2 - t / 2, 0, 0);
    } else {
      fb(depth, t, w + 2 * t, 0, h / 2 + t / 2, 0); fb(depth, t, w + 2 * t, 0, -h / 2 - t / 2, 0);
      fb(depth, h, t, 0, 0, w / 2 + t / 2); fb(depth, h, t, 0, 0, -w / 2 - t / 2);
    }
    const mat = new THREE.MeshStandardMaterial({ color: 0x9aa6b6, metalness: 0.7, roughness: 0.35, emissive: 0x000000 });
    const blades = [];
    const bh = h / n;
    for (let i = 0; i < n; i++) {
      const geo = horizontal ? new THREE.BoxGeometry(bh * 1.04, 0.01, w - 0.01) : new THREE.BoxGeometry(0.01, bh * 1.04, w - 0.01);
      const b = new THREE.Mesh(geo, mat);
      const off = -h / 2 + bh * (i + 0.5);
      if (horizontal) b.position.x = off; else b.position.y = off;
      b.userData.part = DAMPER_PART[name];
      b.userData.dir = i % 2 ? 1 : -1; // karşıt kanatlı damper
      b.castShadow = true;
      g.add(b);
      blades.push(b);
    }
    // aktüatör
    const act = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.12), this.M.dark);
    if (horizontal) act.position.set(h / 2 - 0.05, 0.07, w / 2 + 0.03); else act.position.set(-0.02, h / 2 - 0.06, w / 2 + 0.09);
    g.add(act);
    this.dampers[name] = { group: g, blades, mat, horizontal };
  }

  buildDampers() {
    this.dampers = {};
    this.makeDamper('oa', { x: -0.0625, y: yB, z: 0, w: OPEN_W, h: OPEN_H, n: 6 });
    this.makeDamper('ex', { x: -0.0625, y: yT, z: 0, w: OPEN_W, h: OPEN_H, n: 6 });
    this.makeDamper('mix', { x: 0.32, y: Y1, z: 0, w: OPEN_W, h: 0.5, n: 5, horizontal: true });
  }

  // ---------- filtreler ----------
  buildFilters() {
    const pleat = stripeTexture('#eef0ec', '#c9cdc5', 6, 256, 32, true);
    pleat.repeat.set(4, 1);
    const g4Mat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: pleat, roughness: 0.95 });
    this.box(0.048, HD - 0.08, W - 0.08, g4Mat, 0.6, yB, 0, 'g4');
    // G4 çerçevesi
    for (const s of [-1, 1]) {
      this.box(0.06, 0.03, W - 0.06, this.M.galv, 0.6, yB + s * (HD / 2 - 0.035), 0, 'g4');
      this.box(0.06, HD - 0.06, 0.03, this.M.galv, 0.6, yB, s * (W / 2 - 0.035), 'g4');
    }
    // F7 torba filtre: çerçeve + 8 cep (hava yönünde daralan)
    const xf = 1.02;
    const frame = this.box(0.03, HD - 0.06, W - 0.06, this.M.galv, xf, yB, 0, 'f7');
    frame.material = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.6, roughness: 0.4, transparent: true, opacity: 0.55 });
    const bagMat = new THREE.MeshStandardMaterial({ color: 0xe6dcbc, roughness: 1, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false });
    this.filterMats = { g4: g4Mat, f7: bagMat };
    this.filterClean = { g4: g4Mat.color.clone(), f7: bagMat.color.clone() };
    this.filterDirtyCol = new THREE.Color(0x7d6a4a);
    const n = 8, pw = (W - 0.1) / n, depth = 0.6;
    for (let i = 0; i < n; i++) {
      const geo = new THREE.BoxGeometry(depth, HD - 0.12, pw * 0.78, 4, 1, 1);
      const p = geo.attributes.position;
      for (let j = 0; j < p.count; j++) {
        const t = (p.getX(j) + depth / 2) / depth; // 0 çerçeve, 1 uç
        p.setZ(j, p.getZ(j) * (1 - 0.82 * t));
        p.setY(j, p.getY(j) * (1 - 0.06 * t));
      }
      geo.computeVertexNormals();
      this.mesh(geo, bagMat, xf + 0.015 + depth / 2, yB, -W / 2 + 0.05 + pw * (i + 0.5), 'f7');
    }
  }

  // ---------- bataryalar ----------
  buildCoils() {
    const fins = stripeTexture('#c3c9d1', '#7f8893', 3, 256, 16, true);
    fins.repeat.set(6, 1);
    const coil = (part, x0, x1, emissive) => {
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: fins, metalness: 0.55, roughness: 0.42, emissive, emissiveIntensity: 0 });
      const xc = (x0 + x1) / 2, th = x1 - x0;
      this.box(th, HD - 0.1, W - 0.1, mat, xc, yB, 0, part);
      // çerçeve sacları
      this.box(th + 0.04, 0.025, W - 0.06, this.M.galv, xc, Y1 - 0.06, 0, part);
      this.box(th + 0.04, 0.025, W - 0.06, this.M.galv, xc, Y0 + 0.055, 0, part);
      return mat;
    };
    this.heatMat = coil('heat', 1.80, 1.91, 0xff3010);
    this.coolMat = coil('cool', 2.62, 2.92, 0x1e8bff);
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
    pipe(1.83, Y0 + 0.1, Y1 - 0.1, 0.018, this.M.red);
    pipe(1.89, Y0 + 0.1, Y1 - 0.1, 0.018, this.M.red);
    pipe(2.66, Y0 + 0.1, Y1 - 0.1, 0.028, this.M.blue);
    pipe(2.88, Y0 + 0.1, Y1 - 0.1, 0.028, this.M.blue);
    // damla tutucu
    const deMat = new THREE.MeshStandardMaterial({ color: 0x8e98a6, metalness: 0.3, roughness: 0.6 });
    for (let i = 0; i < 14; i++) {
      const b = this.box(0.09, HD - 0.14, 0.006, deMat, 3.06, yB, -W / 2 + 0.07 + i * ((W - 0.14) / 13), 'cool');
      b.rotation.y = i % 2 ? 0.55 : -0.55;
    }
    // paslanmaz eğimli drenaj tavası + tahliye
    const panGeo = new THREE.BoxGeometry(0.74, 0.05, W - 0.04);
    const pp = panGeo.attributes.position;
    for (let j = 0; j < pp.count; j++) if (pp.getY(j) < 0) pp.setY(j, pp.getY(j) - (pp.getX(j) / 0.74 + 0.5) * 0.03);
    panGeo.computeVertexNormals();
    this.mesh(panGeo, new THREE.MeshStandardMaterial({ color: 0xd8dee6, metalness: 0.9, roughness: 0.22 }), 2.85, Y0 + 0.04, 0, 'cool');
    const drain = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.22, 12), this.M.dark);
    drain.rotation.x = Math.PI / 2;
    drain.position.set(3.15, Y0 + 0.02, ZF + 0.05);
    this.root.add(drain);

    // yoğuşma damlaları (soğutma çalışırken)
    const N = 90;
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
    d.x[i] = 2.93 + Math.random() * 0.03;
    d.z[i] = (Math.random() - 0.5) * (W - 0.15);
    d.y[i] = init ? Y0 + 0.1 + Math.random() * (HD - 0.2) : Y1 - 0.12 - Math.random() * 0.3;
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
    const shroud = new THREE.Mesh(new THREE.TorusGeometry(R * 0.98, 0.012, 8, 48), rotorMat);
    rotor.add(shroud);
    const back = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.04, R * 1.04, 0.012, 48), rotorMat);
    back.rotation.x = Math.PI / 2;
    back.position.z = depth;
    rotor.add(back);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.28, R * 0.32, depth * 0.6, 24), this.M.dark);
    hub.rotation.x = Math.PI / 2;
    hub.position.z = depth * 0.7;
    rotor.add(hub);
    const nb = 7, r0 = R * 0.42, r1 = R * 1.0, th = 0.006;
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
      const fin = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.7, R * 0.7, 0.008, 32), motorMat);
      fin.rotation.x = Math.PI / 2;
      fin.position.z = mz0 + 0.03 + i * ((motorLen - 0.06) / 5);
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
        const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.05, 12), this.M.galv);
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
    this.makeFan('saf', { x: 3.32, y: yB, dir: 1, R: 0.178, motorLen: 0.2 });
    this.makeFan('eaf', { x: 1.47, y: yT, dir: -1, R: 0.2, motorLen: 0.2 });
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
    duct(L + 0.085, L + 0.75, yB, L + 0.0425);
    duct(LT + 0.085, LT + 0.75, yT, LT + 0.0425);
    duct(-0.85, -0.125, yB, null);
    duct(-0.85, -0.125, yT, null);
  }

  // ---------- hava akışı ----------
  buildFlow() {
    const xm = 0.30; // karışım hücresi
    const paths = {
      oa: buildPath([
        { p: [-1.05, yB, 0], s: [0.30, 0.33] }, { p: [-0.5, yB, 0], s: [0.31, 0.34] }, { p: [-0.12, yB, 0], s: [0.32, 0.35] },
        { p: [0.08, yB - 0.02, 0], s: [0.36, 0.40] }, { p: [xm, yB - 0.05, 0], s: [0.38, 0.42] },
      ]),
      mix: buildPath([
        { p: [0.46, yT - 0.02, 0], s: [0.30, 0.38] }, { p: [0.36, Y1 + 0.24, 0], s: [0.22, 0.36] }, { p: [0.32, Y1, 0], s: [0.20, 0.35] },
        { p: [0.32, Y1 - 0.22, 0], s: [0.22, 0.38] }, { p: [xm + 0.04, yB - 0.03, 0], s: [0.30, 0.42] },
      ]),
      sa: buildPath([
        { p: [xm, yB - 0.05, 0], s: [0.38, 0.42] }, { p: [0.62, yB, 0], s: [0.42, 0.45] }, { p: [1.1, yB, 0], s: [0.42, 0.45] },
        { p: [1.85, yB, 0], s: [0.42, 0.45] }, { p: [2.5, yB, 0], s: [0.42, 0.45] }, { p: [3.05, yB, 0], s: [0.40, 0.43] },
        { p: [3.30, yB, 0], s: [0.18, 0.18] }, { p: [3.45, yB, 0], s: [0.15, 0.15] },
        { p: [3.62, yB, 0], s: [0.38, 0.40], hole: 0.55 }, { p: [3.95, yB, 0], s: [0.40, 0.42], hole: 0.3 },
        { p: [L, yB, 0], s: [0.32, 0.35] }, { p: [L + 0.95, yB, 0], s: [0.31, 0.34] },
      ]),
      ra: buildPath([
        { p: [LT + 0.95, yT, 0], s: [0.31, 0.34] }, { p: [LT, yT, 0], s: [0.32, 0.35] }, { p: [1.75, yT, 0], s: [0.42, 0.45] },
        { p: [1.49, yT, 0], s: [0.2, 0.2] }, { p: [1.40, yT, 0], s: [0.17, 0.17] }, { p: [1.24, yT, 0], s: [0.40, 0.42], hole: 0.55 },
        { p: [0.9, yT, 0], s: [0.42, 0.45], hole: 0.2 }, { p: [0.46, yT - 0.02, 0], s: [0.40, 0.42] },
      ]),
      ex: buildPath([
        { p: [0.46, yT - 0.02, 0], s: [0.40, 0.42] }, { p: [0.12, yT, 0], s: [0.36, 0.40] }, { p: [-0.12, yT, 0], s: [0.32, 0.35] },
        { p: [-0.5, yT, 0], s: [0.31, 0.34] }, { p: [-1.05, yT, 0], s: [0.30, 0.33] },
      ]),
    };
    const counts = { sa: 950, oa: 420, mix: 260, ra: 560, ex: 360 };
    this.streams = {};
    let total = 0;
    for (const [k, p] of Object.entries(paths)) { this.streams[k] = new Stream(p, counts[k], 0.036); total += counts[k]; }
    this.streams.oa.setColor(() => AIR.oa);
    this.streams.ra.setColor(() => AIR.ra);
    this.streams.mix.setColor(() => AIR.ra);
    this.streams.ex.setColor((x, u) => mixc(AIR.ra, AIR.ex, clamp(u * 1.8, 0, 1)));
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
    this.supplyColorKey = '';
  }

  updateSupplyColors(mix, heat, cool) {
    const key = `${mix.toFixed(2)}|${heat.toFixed(2)}|${cool.toFixed(2)}`;
    if (key === this.supplyColorKey) return;
    this.supplyColorKey = key;
    const mixed = mixc(AIR.oa, AIR.ra, mix * 0.85);
    const afterHeat = mixc(mixed, AIR.warm, heat * 0.9);
    const afterCool = cool > 0.02 ? mixc(mixc(afterHeat, AIR.sa, 0.5), AIR.cold, cool * 0.8) : mixc(afterHeat, AIR.sa, 0.35);
    const stops = [[0.0, mixed], [1.70, mixed], [2.0, afterHeat], [2.6, afterHeat], [3.0, afterCool], [3.35, afterCool], [3.9, AIR.sa]];
    this.streams.sa.setColor((x) => {
      if (x <= stops[0][0]) return stops[0][1];
      for (let i = 1; i < stops.length; i++) {
        if (x <= stops[i][0]) {
          const t = (x - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
          return mixc(stops[i - 1][1], stops[i][1], t);
        }
      }
      return AIR.sa;
    });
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
    const zl = ZF + 0.62;
    this.anchors = {
      oa: { at: [-0.95, yB + 0.02, 0.1] },
      ex: { at: [-0.95, yT + 0.02, 0.1] },
      ra: { at: [LT + 0.62, yT + 0.12, 0.1] },
      sa: { at: [L + 0.62, yB + 0.12, 0.1] },
      damper: { at: [0.25, Y2 + 0.62, 0.25], from: [0.32, Y1 + 0.02, 0.25] },
      eaf: { at: [1.25, Y2 + 0.36, 0.25], from: [1.2, yT + 0.12, 0.1] },
      heat: { at: [1.45, 0.03, ZF + 1.0], from: [1.855, Y0 + 0.35, ZF - 0.05], flip: true },
      cool: { at: [2.75, 0.03, ZF + 0.42], from: [2.77, Y0 + 0.35, ZF - 0.05], flip: true },
      saf: { at: [4.0, 0.03, ZF + 1.0], from: [3.6, yB - 0.15, 0.25], flip: true },
      g4: { at: [0.6, Y1 - 0.12, ZF - 0.02] },
      f7: { at: [1.3, Y1 - 0.12, ZF - 0.02] },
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
    const target = new THREE.Vector3(0, 1.0, 0);
    const dirs = {
      iso: new THREE.Vector3(-0.42, 0.5, 1),
      front: new THREE.Vector3(0, 0.06, 1),
      top: new THREE.Vector3(0, 1, 0.12),
      back: new THREE.Vector3(0.42, 0.5, -1),
    };
    const d = dirs[name] || dirs.iso;
    d.normalize();
    // görüş alanına sığacak uzaklık (kanallar + etiketler dahil ~7 m)
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const span = name === 'top' ? 7.6 : name === 'front' ? 7.4 : 7.5;
    const vspan = name === 'top' ? 3.4 : 3.9;
    const dist = Math.max((span / 2) / Math.tan(hfov / 2), (vspan / 2) / Math.tan(vfov / 2)) * (name === 'iso' || name === 'back' ? 0.94 : 1.02);
    if (name === 'top') target.y = 0.6;
    if (name === 'iso') target.x = -0.5;
    if (name === 'back') target.x = 0.15;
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
  // v: { safFlow, eafFlow, safSpeed (0..1), eafSpeed (0..1), mix (0..1 dönüş payı), heat (0..1), cool (0..1),
  //      frost, alarm, safWarn, eafWarn, run, g4Dirty, f7Dirty, nominal,
  //      dampers: { mix, oa, ex } (0..1 geri bildirim, null = yok) }
  update(v) { this.target = { ...this.target, ...v }; }

  frame() {
    this.timer.update();
    const dt = Math.min(0.05, this.timer.getDelta());
    this.t += dt;
    const T = this.target, S = this.state;
    const nominal = T.nominal || 5200;

    // akış hızları ve paylar
    const qs = T.safFlow != null ? T.safFlow / nominal : (T.safSpeed || 0);
    const qe = T.eafFlow != null ? T.eafFlow / nominal : (T.eafSpeed || 0);
    S.saf = ease(S.saf, clamp(qs, 0, 1.4), dt, 1.2);
    S.eaf = ease(S.eaf, clamp(qe, 0, 1.4), dt, 1.2);
    S.mix = ease(S.mix, clamp(T.mix ?? 0, 0, 1), dt, 1.5);
    // damper konumları: geri bildirim varsa o, yoksa karışım damperi çıkışından türetilir (bağlı damperler)
    S.run = ease(S.run ?? 0, T.run ? 1 : 0, dt, 1.2);
    const fb = T.dampers || {};
    const want = {
      mix: fb.mix != null ? fb.mix : S.mix,
      oa: fb.oa != null ? fb.oa : (1 - S.mix) * S.run,
      ex: fb.ex != null ? fb.ex : (1 - S.mix) * S.run,
    };
    S.dpos = S.dpos || { mix: 0, oa: 0, ex: 0 };
    for (const k of ['mix', 'oa', 'ex']) S.dpos[k] = ease(S.dpos[k], clamp(want[k], 0, 1), dt, 1.5);
    const D = S.dpos;
    // hava paylaşımı damper açıklıklarına göre: dönüşten karışıma giden pay / egzoza atılan pay
    const recirc = D.mix + D.oa > 0.03 ? D.mix / (D.mix + D.oa) : S.mix;
    const exhaust = D.ex + D.mix > 0.03 ? D.ex / (D.ex + D.mix) : 1 - S.mix;
    S.heat = ease(S.heat, clamp(T.heat ?? 0, 0, 1), dt, 1.5);
    S.cool = ease(S.cool, clamp(T.cool ?? 0, 0, 1), dt, 1.5);
    const V0 = 0.95;
    const st = this.streams;
    st.sa.speed = V0 * S.saf; st.sa.share = 1;
    st.oa.speed = V0 * S.saf * 0.9; st.oa.share = clamp(1 - recirc, 0, 1);
    st.mix.speed = V0 * S.saf * 0.7; st.mix.share = clamp(recirc, 0, 1);
    st.ra.speed = V0 * S.eaf; st.ra.share = 1;
    st.ex.speed = V0 * S.eaf * 0.9; st.ex.share = clamp(exhaust, 0, 1);
    this.updateSupplyColors(recirc, S.heat, S.cool);
    const hlStream = { oa: ['oa', 'oaDamper'], ra: ['ra'], sa: ['sa'], ex: ['ex', 'exDamper'], mix: ['damper'] };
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
      const warn = T[`${name}Warn`] ? 1 : 0;
      S[`${name}Warn`] = ease(S[`${name}Warn`], warn, dt, 2);
      f.motorMat.color.setRGB(0.29 + 0.5 * S[`${name}Warn`], 0.32 - 0.05 * S[`${name}Warn`], 0.36 - 0.2 * S[`${name}Warn`]);
      const hl = this.highlights.has(name) ? 0.35 + 0.25 * Math.sin(this.t * 6) : 0;
      f.rotorMat.emissive.setRGB(0.3 * hl, 0.6 * hl, 1.0 * hl);
      f.coneMat.emissive.setRGB(0.3 * hl, 0.6 * hl, 1.0 * hl);
    }

    // damper kanatları
    for (const [name, d] of Object.entries(this.dampers)) {
      const ang = (Math.PI / 2) * 0.92 * clamp(D[name], 0, 1);
      for (const b of d.blades) b.rotation.z = b.userData.dir * ang;
      const hl = this.highlights.has(DAMPER_PART[name]) ? 0.35 + 0.25 * Math.sin(this.t * 6) : 0;
      d.mat.emissive.setRGB(0.3 * hl, 0.6 * hl, 1.0 * hl);
    }

    // bataryalar
    const blink = 0.5 + 0.5 * Math.sin(this.t * 7);
    const hlH = this.highlights.has('heat') ? 0.3 + 0.2 * Math.sin(this.t * 6) : 0;
    const hlC = this.highlights.has('cool') ? 0.3 + 0.2 * Math.sin(this.t * 6) : 0;
    if (T.frost) {
      this.heatMat.emissive.setRGB(0.6 * blink + 0.2, 0.75 * blink + 0.2, 1);
      this.heatMat.emissiveIntensity = 0.9;
    } else {
      this.heatMat.emissive.setRGB(1 * (S.heat > 0.01 ? 1 : 0) + hlH * 0.3, 0.19 + hlH * 0.6, 0.06 + hlH);
      this.heatMat.emissiveIntensity = S.heat * 1.8 + hlH;
    }
    this.coolMat.emissive.setRGB(0.12 + hlC * 0.3, 0.55 + hlC * 0.4, 1);
    this.coolMat.emissiveIntensity = S.cool * 0.9 + hlC;
    this.heatLight.intensity = S.heat * 3.2;
    this.coolLight.intensity = S.cool * 2.6;
    // filtreler: filtre alarmı varsa kirli (kahverengi) görünür ve sarı nabız atar
    for (const [part, mat] of Object.entries(this.filterMats)) {
      const key = `${part}Dirty`;
      S[key] = ease(S[key] ?? 0, T[key] ? 1 : 0, dt, 1.5);
      const dirt = S[key];
      const clean = this.filterClean[part], dirty = this.filterDirtyCol;
      mat.color.setRGB(clean.r + (dirty.r - clean.r) * dirt, clean.g + (dirty.g - clean.g) * dirt, clean.b + (dirty.b - clean.b) * dirt);
      const hl = this.highlights.has(part) ? 0.3 + 0.2 * Math.sin(this.t * 6) : 0;
      const warn = dirt * (0.12 + 0.12 * blink);
      mat.emissive.setRGB(0.3 * hl + warn, 0.6 * hl + warn * 0.62, 1.0 * hl);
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
