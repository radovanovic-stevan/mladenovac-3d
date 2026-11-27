import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const $ = (id) => document.getElementById(id);
const data = await (await fetch('city.json')).json();
const T = data.terrain;
const [BX0, BZ0, BX1, BZ1] = data.meta.bounds;
const TW = (T.nx - 1) * T.step, TH = (T.nz - 1) * T.step;

// ------------------------------------------------------------ helpers
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function rand(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function heightAt(x, z) {
  const fx = clamp((x - T.x0) / T.step, 0, T.nx - 1.0001);
  const fz = clamp((z - T.z0) / T.step, 0, T.nz - 1.0001);
  const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, h = T.h, n = T.nx;
  const a = h[j * n + i], b = h[j * n + i + 1], c = h[(j + 1) * n + i], d = h[(j + 1) * n + i + 1];
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}
function pairs(flat) { const o = []; for (let i = 0; i < flat.length; i += 2) o.push([flat[i], flat[i + 1]]); return o; }
const tmpC = new THREE.Color();
function lin(hex, jitter = 0, r = Math.random) {
  tmpC.set(hex);
  if (jitter) { const k = 1 + (r() - 0.5) * jitter; tmpC.r *= k; tmpC.g *= k; tmpC.b *= k; }
  return [tmpC.r, tmpC.g, tmpC.b];
}

// Mesh buckets: flat-shaded, non-indexed triangles with per-vertex colour
class Bucket {
  constructor(uv = false) { this.pos = []; this.col = []; this.uv = uv ? [] : null; }
  tri(a, b, c, col, uva, uvb, uvc, wantUp = null) {
    // optional orientation fix: wantUp = desired normal direction [x,y,z]
    if (wantUp) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx * wantUp[0] + ny * wantUp[1] + nz * wantUp[2] < 0) { [b, c] = [c, b]; [uvb, uvc] = [uvc, uvb]; }
    }
    this.pos.push(...a, ...b, ...c);
    this.col.push(...col, ...col, ...col);
    if (this.uv) this.uv.push(...uva, ...uvb, ...uvc);
  }
  quad(a, b, c, d, col, up, uvs) { // a b c d in order around
    this.tri(a, b, c, col, uvs?.[0], uvs?.[1], uvs?.[2], up);
    this.tri(a, c, d, col, uvs?.[0], uvs?.[2], uvs?.[3], up);
  }
  mesh(material, { cast = true, receive = true } = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.castShadow = cast; m.receiveShadow = receive;
    return m;
  }
}

// ------------------------------------------------------------ renderer / scene
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const HORIZON = new THREE.Color('#e2e8ea');
scene.fog = new THREE.Fog(HORIZON, 140, 820);
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.3, 3200);
camera.rotation.order = 'YXZ';

// sky dome
const SUN_DIR = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(57), THREE.MathUtils.degToRad(215));
{
  const g = new THREE.SphereGeometry(2800, 32, 16);
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { sun: { value: SUN_DIR }, top: { value: new THREE.Color('#7aa3d0') }, hor: { value: HORIZON } },
    vertexShader: 'varying vec3 vd; void main(){ vd = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); gl_Position.z = gl_Position.w; }',
    fragmentShader: `uniform vec3 sun, top, hor; varying vec3 vd;
      void main(){ float h = clamp(vd.y, 0., 1.); vec3 c = mix(hor, top, pow(h, .55));
        float s = max(dot(normalize(vd), normalize(sun)), 0.);
        c += vec3(1., .86, .62) * (pow(s, 600.) * 2.5 + pow(s, 12.) * .22);
        if (vd.y < 0.) c = hor; gl_FragColor = vec4(c, 1.); }`,
  });
  const sky = new THREE.Mesh(g, m); sky.frustumCulled = false; sky.renderOrder = -1;
  scene.add(sky);
  scene.userData.sky = sky;
}

const hemi = new THREE.HemisphereLight('#d4e4ff', '#8c7b58', 1.25);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff0d6', 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const SH = 95;
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 600 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6;
scene.add(sun, sun.target);

// ------------------------------------------------------------ ground texture
const AREA_COL = {
  park: '#7f9a4e', garden: '#7f9a4e', wood: '#5f7d3c', forest: '#5f7d3c', scrub: '#74864a', grassland: '#8ea25a', meadow: '#8ea25a', grass: '#86a052',
  cemetery: '#76864e', pitch: '#5f8f48', playground: '#b39c76', sports_centre: '#8a9a64',
  parking: '#8a877f', marketplace: '#a39d90', plaza: '#b7ad9b', platform: '#a7a39a', bus_station: '#8c8980',
  industrial: '#a09a88', retail: '#a8a294', commercial: '#a8a294', railway: '#8f866f', construction: '#9e8a6b',
  school: '#93a063', kindergarten: '#93a063', residential: null, water: '#5d86a0',
};
const AREA_ORDER = ['residential', 'meadow', 'grassland', 'grass', 'forest', 'wood', 'scrub', 'park', 'garden', 'cemetery', 'school', 'kindergarten',
  'industrial', 'retail', 'commercial', 'railway', 'construction', 'sports_centre', 'pitch', 'playground', 'parking', 'marketplace', 'bus_station', 'plaza', 'platform', 'water'];

function groundTexture() {
  const W = 2048, H = Math.round(2048 * TH / TW);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const sx = W / TW, sz = H / TH;
  const tp = (x, z) => [(x - T.x0) * sx, (z - T.z0) * sz];
  const r = rand(7);
  // fields outside the mapped core
  g.fillStyle = '#93a35c'; g.fillRect(0, 0, W, H);
  const fieldCols = ['#a7ad62', '#8f9f53', '#b8a96a', '#9fae5f', '#7f9449', '#c1b47a', '#8b9a57'];
  for (let i = 0; i < 260; i++) {
    g.save();
    g.translate(r() * W, r() * H); g.rotate((r() - 0.5) * 0.6 + (r() < 0.5 ? 0 : Math.PI / 2));
    g.fillStyle = fieldCols[(r() * fieldCols.length) | 0];
    g.fillRect(-40 - r() * 60, -20 - r() * 40, 80 + r() * 120, 40 + r() * 80);
    g.restore();
  }
  // town core: yards (grass + dirt patches)
  const [cx0, cz0] = tp(BX0 - 30, BZ0 - 30), [cx1, cz1] = tp(BX1 + 30, BZ1 + 30);
  g.fillStyle = '#8c9a5a'; g.fillRect(cx0, cz0, cx1 - cx0, cz1 - cz0);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(120,104,72,0.18)' : 'rgba(90,120,60,0.16)';
    const x = cx0 + r() * (cx1 - cx0), y = cz0 + r() * (cz1 - cz0), s = 1 + r() * 5;
    g.fillRect(x, y, s, s);
  }
  // areas
  const poly = (flat) => { g.beginPath(); for (let i = 0; i < flat.length; i += 2) { const [x, y] = tp(flat[i], flat[i + 1]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); };
  const sorted = [...data.areas].sort((a, b) => AREA_ORDER.indexOf(a.c) - AREA_ORDER.indexOf(b.c));
  for (const a of sorted) {
    const col = AREA_COL[a.c]; if (!col) continue;
    poly(a.p); g.fillStyle = col; g.fill();
    if (a.c === 'pitch') { g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 0.4 * sx; g.stroke(); }
  }
  // dirt verges under roads, water
  g.lineCap = g.lineJoin = 'round';
  for (const rd of data.roads) {
    g.beginPath(); pairs(rd.p).forEach(([x, z], i) => { const [px, py] = tp(x, z); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.strokeStyle = 'rgba(122,110,86,0.55)'; g.lineWidth = (rd.w + 4) * sx; g.stroke();
  }
  for (const w of data.water) {
    g.beginPath(); pairs(w.p).forEach(([x, z], i) => { const [px, py] = tp(x, z); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.strokeStyle = '#6a7f5c'; g.lineWidth = (w.w + 3) * sx; g.stroke();
    g.strokeStyle = '#5b7f93'; g.lineWidth = w.w * sx; g.stroke();
  }
  for (const rl of data.rails) {
    g.beginPath(); pairs(rl.p).forEach(([x, z], i) => { const [px, py] = tp(x, z); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.strokeStyle = '#857b68'; g.lineWidth = 6 * sx; g.stroke();
  }
  // soft contact shadow around every footprint
  g.save(); g.shadowColor = 'rgba(30,30,20,0.55)'; g.shadowBlur = 5;
  g.fillStyle = 'rgba(70,66,56,0.9)';
  for (const b of data.buildings) { poly(b.p); g.fill(); }
  g.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

function buildTerrain() {
  const n = T.nx * T.nz, pos = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  for (let j = 0; j < T.nz; j++) for (let i = 0; i < T.nx; i++) {
    const k = j * T.nx + i;
    pos[k * 3] = T.x0 + i * T.step; pos[k * 3 + 1] = T.h[k]; pos[k * 3 + 2] = T.z0 + j * T.step;
    uv[k * 2] = i / (T.nx - 1); uv[k * 2 + 1] = 1 - j / (T.nz - 1);
  }
  const idx = new Uint32Array((T.nx - 1) * (T.nz - 1) * 6); let q = 0;
  for (let j = 0; j < T.nz - 1; j++) for (let i = 0; i < T.nx - 1; i++) {
    const a = j * T.nx + i, b = a + 1, c = a + T.nx, d = c + 1;
    idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: groundTexture() }));
  m.receiveShadow = true;
  scene.add(m);
}

// ------------------------------------------------------------ roads, rails
const UP = [0, 1, 0];
function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
    const L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / step));
    for (let k = 1; k <= n; k++) out.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]);
  }
  return out;
}
function ribbon(bucket, flat, width, lift, color, jitter = 0.05, caps = true, offset = 0) {
  const r = rand(flat.length * 31 + width * 7);
  const pts = densify(pairs(flat), 3);
  if (pts.length < 2) return;
  const L = [], R = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    let m = 1;
    if (i > 0 && i < pts.length - 1) {
      const d1x = p[0] - a[0], d1z = p[1] - a[1], d1 = Math.hypot(d1x, d1z) || 1;
      const cos = (d1x / d1) * tx + (d1z / d1) * tz; m = 1 / Math.max(0.5, cos);
    }
    const nx = -tz, nz = tx, hw = width / 2 * m;
    const ox = p[0] + nx * offset, oz = p[1] + nz * offset;
    const l = [ox + nx * hw, 0, oz + nz * hw], rr = [ox - nx * hw, 0, oz - nz * hw];
    l[1] = heightAt(l[0], l[2]) + lift; rr[1] = heightAt(rr[0], rr[2]) + lift;
    L.push(l); R.push(rr);
  }
  for (let i = 0; i < pts.length - 1; i++) bucket.quad(L[i], R[i], R[i + 1], L[i + 1], lin(color, jitter, r), UP);
  if (caps) for (const p of [pts[0], pts[pts.length - 1]]) disc(bucket, p[0], p[1], width / 2, lift, lin(color, jitter, r));
}
function disc(bucket, x, z, rad, lift, col, segs = 10) {
  const c = [x, heightAt(x, z) + lift, z];
  for (let k = 0; k < segs; k++) {
    const a0 = k / segs * Math.PI * 2, a1 = (k + 1) / segs * Math.PI * 2;
    const p0 = [x + Math.cos(a0) * rad, 0, z + Math.sin(a0) * rad], p1 = [x + Math.cos(a1) * rad, 0, z + Math.sin(a1) * rad];
    p0[1] = heightAt(p0[0], p0[2]) + lift; p1[1] = heightAt(p1[0], p1[2]) + lift;
    bucket.tri(c, p0, p1, col, null, null, null, UP);
  }
}
function dashes(bucket, flat, lift) {
  const pts = densify(pairs(flat), 1.5);
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], L = Math.hypot(bx - ax, bz - az);
    if (Math.floor(s / 4.5) % 2 === 0 && L > 0.01) {
      const nx = -(bz - az) / L * 0.07, nz = (bx - ax) / L * 0.07;
      const q = [[ax + nx, az + nz], [ax - nx, az - nz], [bx - nx, bz - nz], [bx + nx, bz + nz]].map(([x, z]) => [x, heightAt(x, z) + lift, z]);
      bucket.quad(q[0], q[1], q[2], q[3], lin('#e9e6dc'), UP);
    }
    s += L;
  }
}
const ROAD_COL = { footway: '#b5aa96', pedestrian: '#bdb3a0', path: '#a69a80', steps: '#a39d90', track: '#8f7d5f', service: '#5b5954', platform: '#a8a49b', cycleway: '#8e5a4e' };
const MAJOR = new Set(['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link']);
const STREET = new Set([...MAJOR, 'residential', 'unclassified', 'living_street']);

function layerMat(color, offset) {
  return new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -offset, polygonOffsetUnits: -offset * 2, ...(color ? { color } : {}) });
}
function buildRoads() {
  const walk = new Bucket(), asphalt = new Bucket(), paint = new Bucket(), rail = new Bucket(), steel = new Bucket();
  for (const rd of data.roads) if (STREET.has(rd.c)) ribbon(walk, rd.p, rd.w + (MAJOR.has(rd.c) ? 4.2 : 3), 0.07, '#a6a093', 0.04);
  for (const rd of data.roads) {
    if (STREET.has(rd.c)) ribbon(asphalt, rd.p, rd.w, 0.12, rd.c === 'living_street' ? '#6a6660' : '#4d4d50', 0.06);
    else ribbon(asphalt, rd.p, rd.w, rd.c === 'platform' ? 0.5 : 0.1, ROAD_COL[rd.c] || '#5b5954', 0.05);
    if (MAJOR.has(rd.c) && !rd.c.endsWith('_link')) dashes(paint, rd.p, 0.15);
  }
  for (const rl of data.rails) {
    ribbon(rail, rl.p, 3.4, 0.1, rl.c === 'disused' ? '#7c7464' : '#6e665a', 0.08, false);
    for (const off of [-0.72, 0.72]) ribbon(steel, rl.p, 0.1, 0.28, rl.c === 'disused' ? '#6a5040' : '#8d8f93', 0, false, off);
  }
  scene.add(walk.mesh(layerMat(null, 1), { cast: false }));
  scene.add(asphalt.mesh(layerMat(null, 2), { cast: false }));
  scene.add(paint.mesh(layerMat(null, 3), { cast: false }));
  scene.add(rail.mesh(layerMat(null, 2), { cast: false }));
  scene.add(steel.mesh(layerMat(null, 3), { cast: false }));
}

// ------------------------------------------------------------ buildings
const PALETTE = {
  house: ['#ecdfc6', '#f1e7d3', '#dfc9a2', '#e8d4b1', '#d6c8b0', '#f3efe4', '#e2b991', '#efe0b8', '#d9d4c8'],
  block: ['#d8d3c7', '#cbc5b8', '#e3ded2', '#c1c4c2', '#d9caa9', '#e6e0cf', '#bdb7aa'],
  shop: ['#eae5da', '#e3d9c4', '#dcd8cf'], civic: ['#e7d8b8', '#e2dccc', '#d8cfb9'],
  industrial: ['#b9b5ab', '#a9a69d'], garage: ['#bdb6a8', '#a9a394', '#c9c1b0'], construction: ['#a9a49a'],
  church: ['#f1e8d4'], plain: ['#e0d8c8', '#d5cdbd'],
};
const BRICK = ['#a8573c', '#9d5038', '#b0603f']; // unfinished red-brick facades, a Serbian classic
const ROOF_TILE = ['#a9523a', '#b5613f', '#93483a', '#a85e46', '#7f4636'];

function windowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#ece9e2'; g.fillRect(0, 120, 128, 8);           // floor band
  g.fillStyle = '#d8d4cc'; g.fillRect(30, 30, 68, 72);            // reveal
  const gr = g.createLinearGradient(0, 34, 0, 98);
  gr.addColorStop(0, '#9fb2c2'); gr.addColorStop(0.55, '#62758a'); gr.addColorStop(1, '#46525e');
  g.fillStyle = gr; g.fillRect(34, 34, 60, 64);                   // glass
  g.fillStyle = '#f4f2ec'; g.fillRect(62, 34, 4, 64); g.fillRect(34, 58, 60, 3);  // frame
  g.fillStyle = '#c9c4ba'; g.fillRect(28, 98, 72, 5);             // sill
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

const COLL_CELL = 16, coll = new Map();
function addCollEdge(ax, az, bx, bz, top, id = -1) {
  const x0 = Math.floor(Math.min(ax, bx) / COLL_CELL), x1 = Math.floor(Math.max(ax, bx) / COLL_CELL);
  const z0 = Math.floor(Math.min(az, bz) / COLL_CELL), z1 = Math.floor(Math.max(az, bz) / COLL_CELL);
  const e = [ax, az, bx, bz, top, id];
  for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
    const k = i + ',' + j; let l = coll.get(k); if (!l) coll.set(k, (l = [])); l.push(e);
  }
}
function polyArea(p) { let a = 0; for (let i = 0; i < p.length; i++) { const [x1, z1] = p[i], [x2, z2] = p[(i + 1) % p.length]; a += x1 * z2 - x2 * z1; } return a / 2; }

function buildBuildings() {
  const walls = new Bucket(true), plain = new Bucket(), roofs = new Bucket(), flats = new Bucket();
  const r = rand(11400);
  const tops = [];
  for (const [bid, b] of data.buildings.entries()) {
    let p = pairs(b.p);
    if (polyArea(p) < 0) p = p.reverse();
    const n = p.length;
    let gmin = Infinity, gmax = -Infinity;
    for (const [x, z] of p) { const h = heightAt(x, z); gmin = Math.min(gmin, h); gmax = Math.max(gmax, h); }
    const base = gmin - 0.8, top = gmax + b.h;
    const pal = PALETTE[b.k] || PALETTE.plain;
    let colHex = pal[Math.floor(b.s * pal.length) % pal.length];
    if ((b.k === 'house' && b.s > 0.82) || (b.k === 'block' && b.s > 0.93)) colHex = BRICK[Math.floor(b.s * 97) % 3];
    if (b.col) colHex = b.col;
    const wcol = lin(colHex, b.col ? 0 : 0.05, r);
    const windowed = !(b.k === 'garage' || b.k === 'industrial' || b.k === 'construction');
    const B = windowed ? walls : plain;
    for (let i = 0; i < n; i++) {
      const [ax, az] = p[i], [bx, bz] = p[(i + 1) % n];
      const L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
      const out = [(bz - az) / L, 0, -(bx - ax) / L];
      const bays = Math.max(1, Math.round(L / 3.3));
      const vb = (base - top) / 3;
      const uvs = [[0, vb], [bays, vb], [bays, 0], [0, 0]];
      B.quad([ax, base, az], [bx, base, bz], [bx, top, bz], [ax, top, az], wcol, out, windowed ? uvs : null);
      addCollEdge(ax, az, bx, bz, top, bid);
    }
    tops.push(top);
    // roofs
    const c = centroidOf(p);
    const tileCol = lin(b.roofc || ROOF_TILE[Math.floor(b.s * 131) % ROOF_TILE.length], b.roofc ? 0 : 0.08, r);
    const flatCol = lin(b.k === 'block' ? '#77746e' : '#8b867c', 0.1, r);
    let done = false;
    if (b.r === 'pitched') done = hipRoof(roofs, p, top, tileCol, b.rise) || pyramidRoof(roofs, p, c, top, tileCol, b.rise) || (b.front ? fieldRoof(roofs, p, top, tileCol, b.rise, b.slope) : false);
    if (!done) flatRoof(flats, p, top, flatCol, b.k === 'block' || b.k === 'civic' || b.k === 'shop' || !!b.front);
    if (b.front) decorate(b, p, base, top, gmin, gmax, done, colHex, tileCol);
    if (b.k === 'church') church(p, c, top, gmin);
  }
  scene.add(DECO.solid.mesh(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));
  scene.add(DECO.shop.mesh(new THREE.MeshLambertMaterial({ vertexColors: true, map: shopTexture() }), { cast: false }));
  scene.add(DECO.glass.mesh(new THREE.MeshLambertMaterial({ vertexColors: true, map: windowTexture() }), { cast: false }));
  const wallMat = new THREE.MeshLambertMaterial({ vertexColors: true, map: windowTexture() });
  scene.add(walls.mesh(wallMat));
  scene.add(plain.mesh(new THREE.MeshLambertMaterial({ vertexColors: true })));
  scene.add(roofs.mesh(new THREE.MeshLambertMaterial({ vertexColors: true })));
  scene.add(flats.mesh(new THREE.MeshLambertMaterial({ vertexColors: true })));
}
function centroidOf(p) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < p.length; i++) { const [x1, z1] = p[i], [x2, z2] = p[(i + 1) % p.length]; const f = x1 * z2 - x2 * z1; a += f; cx += (x1 + x2) * f; cz += (z1 + z2) * f; }
  if (Math.abs(a) < 1e-6) return [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
  return [cx / (3 * a), cz / (3 * a)];
}
function simplifyQuad(p) {
  // drop nearly-collinear vertices; returns 4 corners if the footprint is basically a rectangle
  let q = p.slice(), changed = true;
  while (changed && q.length > 4) {
    changed = false;
    for (let i = 0; i < q.length; i++) {
      const a = q[(i - 1 + q.length) % q.length], b = q[i], c = q[(i + 1) % q.length];
      const ux = b[0] - a[0], uz = b[1] - a[1], vx = c[0] - b[0], vz = c[1] - b[1];
      const cross = Math.abs(ux * vz - uz * vx) / ((Math.hypot(ux, uz) * Math.hypot(vx, vz)) || 1);
      if (cross < 0.17 || Math.hypot(ux, uz) < 0.6) { q.splice(i, 1); changed = true; break; }
    }
  }
  return q.length === 4 ? q : null;
}
function hipRoof(B, p, top, col, riseOv) {
  const q = simplifyQuad(p); if (!q) return false;
  const [a, b, c, d] = q;
  const e = (u, v) => Math.hypot(v[0] - u[0], v[1] - u[1]);
  let [A, Bq, C, D] = e(a, b) + e(c, d) >= e(b, c) + e(d, a) ? [a, b, c, d] : [b, c, d, a];
  const longL = (e(A, Bq) + e(C, D)) / 2, shortL = (e(Bq, C) + e(D, A)) / 2;
  // eave overhang: push corners out from centre
  const cc = centroidOf(q), over = 0.45;
  const grow = (v) => { const dx = v[0] - cc[0], dz = v[1] - cc[1], l = Math.hypot(dx, dz) || 1; return [v[0] + dx / l * over, v[1] + dz / l * over]; };
  [A, Bq, C, D] = [A, Bq, C, D].map(grow);
  const mDA = [(D[0] + A[0]) / 2, (D[1] + A[1]) / 2], mBC = [(Bq[0] + C[0]) / 2, (Bq[1] + C[1]) / 2];
  const ux = mBC[0] - mDA[0], uz = mBC[1] - mDA[1], ul = Math.hypot(ux, uz) || 1;
  const inset = Math.min(shortL / 2, longL / 2 - 0.01);
  const r1 = [mDA[0] + ux / ul * inset, mDA[1] + uz / ul * inset], r2 = [mBC[0] - ux / ul * inset, mBC[1] - uz / ul * inset];
  const rise = riseOv ?? clamp(shortL / 2 * 0.62, 1.2, 4.8), y = top - 0.15, ry = top + rise;
  const P = (v, h) => [v[0], h, v[1]];
  B.quad(P(A, y), P(Bq, y), P(r2, ry), P(r1, ry), col, UP);
  B.tri(P(Bq, y), P(C, y), P(r2, ry), col, null, null, null, UP);
  B.quad(P(C, y), P(D, y), P(r1, ry), P(r2, ry), col, UP);
  B.tri(P(D, y), P(A, y), P(r1, ry), col, null, null, null, UP);
  return { rise, half: shortL / 2 + over, y };
}
function pyramidRoof(B, p, c, top, col, riseOv) {
  for (let i = 0; i < p.length; i++) { // star-shaped check from centroid
    const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length];
    if ((ax - c[0]) * (bz - c[1]) - (az - c[1]) * (bx - c[0]) <= 0) return false;
  }
  const rise = riseOv ?? clamp(Math.sqrt(Math.abs(polyArea(p))) * 0.28, 1.4, 4.5), apex = [c[0], top + rise, c[1]];
  for (let i = 0; i < p.length; i++) {
    const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length];
    B.tri([ax, top, az], [bx, top, bz], apex, col, null, null, null, UP);
  }
  let half = Infinity; for (let i = 0; i < p.length; i++) { const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length]; half = Math.min(half, segDist(c[0], c[1], ax, az, bx, bz)[0]); }
  return { rise, half, y: top };
}
function fieldRoof(B, p, top, col, riseOv, slopeOv) {
  const slope = slopeOv ?? 0.75, rise = riseOv ?? 3, y0 = top - 0.1;
  const hAt = (x, z) => { let d = Infinity; for (let i = 0; i < p.length; i++) { const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length]; d = Math.min(d, segDist(x, z, ax, az, bx, bz)[0]); } return y0 + Math.min(d * slope, rise); };
  let tris; try { tris = THREE.ShapeUtils.triangulateShape(p.map(([x, z]) => new THREE.Vector2(x, z)), []); } catch { return false; }
  const V = (x, z) => [x, hAt(x, z), z];
  const emit = (a, b, c, depth) => {
    const l = (u, v) => Math.hypot(u[0] - v[0], u[2] - v[2]);
    if (depth > 6 || Math.max(l(a, b), l(b, c), l(c, a)) < 0.8) { B.tri(a, b, c, col, null, null, null, UP); return; }
    const m = (u, v) => V((u[0] + v[0]) / 2, (u[2] + v[2]) / 2);
    const ab = m(a, b), bc = m(b, c), ca = m(c, a);
    emit(a, ab, ca, depth + 1); emit(ab, b, bc, depth + 1); emit(ca, bc, c, depth + 1); emit(ab, bc, ca, depth + 1);
  };
  for (const [i, j, k] of tris) emit(V(...p[i]), V(...p[j]), V(...p[k]), 0);
  return { rise, half: rise / slope, y: y0 };
}
function flatRoof(B, p, top, col, parapet) {
  const contour = p.map(([x, z]) => new THREE.Vector2(x, z));
  let tris; try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { return; }
  for (const [i, j, k] of tris) B.tri([p[i][0], top, p[i][1]], [p[j][0], top, p[j][1]], [p[k][0], top, p[k][1]], col, null, null, null, UP);
  if (parapet) { // thin lighter coping strip so flat blocks don't read as cardboard
    const cc = lin('#cfc9bd');
    for (let i = 0; i < p.length; i++) {
      const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length], L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
      const nx = -(bz - az) / L * 0.35, nz = (bx - ax) / L * 0.35; // inward (CCW polygon)
      B.quad([ax, top + 0.02, az], [bx, top + 0.02, bz], [bx + nx, top + 0.02, bz + nz], [ax + nx, top + 0.02, az + nz], cc, UP);
    }
  }
}


// ------------------------------------------------------------ hand-detailed facades (data/overrides.json)
const DECO = { solid: new Bucket(), shop: new Bucket(true), glass: new Bucket(true) };
const SIGN_COLS = ['#c9353f', '#1f5fa8', '#e0a21b', '#2f8a4c', '#e9e4da', '#7a2e6b', '#2b2b2b'];
// a box given a centre, a horizontal "along" unit vector, the outward unit vector and half sizes
function box(B, c, al, out, hx, hy, hz, col) {
  const P = (sx, sy, sz) => [c[0] + al[0] * sx * hx + out[0] * sz * hz, c[1] + sy * hy, c[2] + al[2] * sx * hx + out[2] * sz * hz];
  const f = (a, b, cc, d, n) => B.quad(P(...a), P(...b), P(...cc), P(...d), col, n);
  const o = out, a = al;
  f([-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1], o);
  f([1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1], [-o[0], 0, -o[2]]);
  f([1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1], a);
  f([-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-a[0], 0, -a[2]]);
  f([-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1], UP);
  f([-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1], [0, -1, 0]);
}
function shopTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#d9d6cf'; g.fillRect(0, 0, 128, 128);
  const gr = g.createLinearGradient(0, 10, 0, 128);
  gr.addColorStop(0, '#7f93a3'); gr.addColorStop(0.5, '#3c4955'); gr.addColorStop(1, '#2a323a');
  g.fillStyle = gr; g.fillRect(8, 10, 112, 118);
  g.fillStyle = 'rgba(255,240,215,0.16)'; g.fillRect(14, 60, 100, 40);   // lit interior
  g.fillStyle = '#3b3f44'; g.fillRect(8, 10, 112, 5); g.fillRect(62, 10, 4, 118); g.fillRect(8, 10, 4, 118); g.fillRect(116, 10, 4, 118);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
let KP = null; // Kralja Petra polyline pieces, filled lazily
function frontRoads(name) {
  if (!KP || KP.name !== name) KP = { name, segs: data.roads.filter((r) => r.n === name).flatMap((r) => { const q = pairs(r.p); return q.slice(1).map((v, i) => [q[i][0], q[i][1], v[0], v[1]]); }) };
  return KP.segs;
}
function decorate(b, p, base, top, gmin, gmax, roof, colHex, tileCol) {
  const segs = frontRoads(b.front);
  const r = rand(b.id % 100000);
  const signs = b.sign || SIGN_COLS;
  const shopTop = 3.7;
  const fronts = [];
  for (let i = 0; i < p.length; i++) {
    const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length];
    const L = Math.hypot(bx - ax, bz - az); if (L < 2.2) continue;
    const al = [(bx - ax) / L, 0, (bz - az) / L], out = [(bz - az) / L, 0, -(bx - ax) / L];
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    let bd = Infinity, q = null;
    for (const s of segs) { const [d] = segDist(mx, mz, ...s); if (d < bd) { bd = d; q = s; } }
    if (!q || bd > 20) continue;
    // facing the street?
    const t = clamp(((mx - q[0]) * (q[2] - q[0]) + (mz - q[1]) * (q[3] - q[1])) / ((q[2] - q[0]) ** 2 + (q[3] - q[1]) ** 2), 0, 1);
    const qx = q[0] + (q[2] - q[0]) * t - mx, qz = q[1] + (q[3] - q[1]) * t - mz, ql = Math.hypot(qx, qz) || 1;
    if ((qx * out[0] + qz * out[2]) / ql < 0.55) continue;
    fronts.push({ ax, az, bx, bz, L, al, out });
  }
  const colDark = '#' + new THREE.Color(colHex).multiplyScalar(0.86).getHexString();
  // plinth all round
  if (b.plinth) for (let i = 0; i < p.length; i++) {
    const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length], L = Math.hypot(bx - ax, bz - az); if (L < 0.3) continue;
    const al = [(bx - ax) / L, 0, (bz - az) / L], out = [(bz - az) / L, 0, -(bx - ax) / L];
    const y0 = base, y1 = gmin + 0.75;
    box(DECO.solid, [(ax + bx) / 2 + out[0] * 0.04, (y0 + y1) / 2, (az + bz) / 2 + out[2] * 0.04], al, out, L / 2 + 0.04, (y1 - y0) / 2, 0.05, lin(b.plinth));
  }
  for (const f of fronts) {
    const { ax, az, bx, bz, L, al, out } = f;
    const gA = heightAt(ax, az), gB = heightAt(bx, bz), g = Math.max(gA, gB);
    const bays = Math.max(1, Math.round(L / 3.3)), bw = L / bays;
    const at = (s, o, y) => [ax + al[0] * s + out[0] * o, y, az + al[2] * s + out[2] * o];
    if (b.shop && top - g > 3.5) {
      // glass storefronts with piers between them, a sign band above
      for (let k = 0; k < bays; k++) {
        const s0 = k * bw + 0.35, s1 = (k + 1) * bw - 0.35; if (s1 - s0 < 1) continue;
        const ga = heightAt(...[at(s0, 0, 0)[0], at(s0, 0, 0)[2]]), gb = heightAt(at(s1, 0, 0)[0], at(s1, 0, 0)[2]);
        const y1 = g + shopTop - 0.6;
        DECO.shop.quad(at(s0, 0.05, ga - 0.3), at(s1, 0.05, gb - 0.3), at(s1, 0.05, y1), at(s0, 0.05, y1), [1, 1, 1], out,
          [[0, -0.3 / 3.2], [1, -0.3 / 3.2], [1, (y1 - g) / 3.2 * 0.9], [0, (y1 - g) / 3.2 * 0.9]]);
      }
      // wall band behind signs covers the upper part of the ground floor windows
      box(DECO.solid, at(L / 2, 0.06, g + shopTop - 0.3), al, out, L / 2, 0.32, 0.06, lin(colDark));
      let s = 0.4;
      while (s < L - 1.5) {
        const w = Math.min(L - 0.4 - s, 3 + r() * 4);
        box(DECO.solid, at(s + w / 2, 0.14, g + shopTop - 0.3), al, out, w / 2 - 0.15, 0.26, 0.06, lin(signs[(r() * signs.length) | 0]));
        s += w + 0.3 + r() * 1.5;
      }
      if (b.awn) { // retractable cafe awning with a valance
        const d = b.awnD ?? 1.6, y = g + shopTop - 0.75, drop = d * 0.28;
        DECO.solid.quad(at(0.2, 0.05, y), at(L - 0.2, 0.05, y), at(L - 0.2, d, y - drop), at(0.2, d, y - drop), lin(b.awn), UP);
        box(DECO.solid, at(L / 2, d, y - drop - 0.16), al, out, L / 2 - 0.2, 0.16, 0.02, lin(b.awn));
        for (const ss of [0.4, L / 2, L - 0.4]) box(DECO.solid, at(ss, d - 0.05, (g + y - drop) / 2), al, out, 0.03, (y - drop - g) / 2, 0.03, lin('#3a3a3a'));
      }
    }
    const floors = Math.floor((top - g) / 3);
    if (b.balc && floors >= 3) {
      for (let j = 1; j < floors - (b.shop ? 1 : 0); j++) {
        const y = top - 3 * j - 0.15 - 0.4;
        for (let k = 0; k < bays; k++) {
          if (bays > 2 && (k % 3 === 1)) continue;
          const sc = (k + 0.5) * bw;
          box(DECO.solid, at(sc, 0.42, y), al, out, bw / 2 - 0.25, 0.08, 0.42, lin(colDark));
          box(DECO.solid, at(sc, 0.82, y + 0.5), al, out, bw / 2 - 0.25, 0.45, 0.04, lin(colHex === '#f0efea' ? '#d6d4ce' : colDark));
          for (const e of [-1, 1]) box(DECO.solid, at(sc + e * (bw / 2 - 0.28), 0.42, y + 0.5), al, out, 0.03, 0.45, 0.42, lin(colDark));
        }
      }
    }
    if (b.stripes) for (let k = 1; k < bays; k++) {
      const y0 = g + shopTop, y1 = top;
      box(DECO.solid, at(k * bw, 0.09, (y0 + y1) / 2), al, out, 0.45, (y1 - y0) / 2, 0.1, lin(b.stripes));
    }
    if (b.cornice) {
      box(DECO.solid, at(L / 2, 0.22, top - 0.25), al, out, L / 2 + 0.2, 0.32, 0.24, lin(b.cornice));
      box(DECO.solid, at(L / 2, 0.12, top - 1.0), al, out, L / 2 + 0.05, 0.08, 0.14, lin(b.cornice));
      box(DECO.solid, at(L / 2, 0.05, top + 0.45), al, out, L / 2, 0.45, 0.06, lin(colHex));
      for (let k = 0; k <= bays; k++) box(DECO.solid, at(clamp(k * bw, 0.25, L - 0.25), 0.1, (g + shopTop + top) / 2), al, out, 0.25, (top - g - shopTop) / 2, 0.1, lin(b.cornice));
    }
    if (b.dorm && roof && roof.rise && f === fronts.reduce((a, q) => (q.L > a.L ? q : a), fronts[0])) { // dormers sitting on the street-facing roof slope
      const n = b.dorm;
      for (let k = 0; k < n; k++) {
        const sc = L * (k + 1) / (n + 1), inset = 1.5;
        const yr = roof.y + roof.rise * Math.min(1, (inset + 0.45) / roof.half);
        const c = at(sc, -inset, yr + 0.35);
        box(DECO.solid, c, al, out, 0.75, 0.75, 0.9, lin(colHex));
        DECO.glass.quad(at(sc - 0.45, -inset + 0.92, yr - 0.1), at(sc + 0.45, -inset + 0.92, yr - 0.1), at(sc + 0.45, -inset + 0.92, yr + 0.85), at(sc - 0.45, -inset + 0.92, yr + 0.85), lin('#ffffff'), out,
          [[0.27, 0.23], [0.73, 0.23], [0.73, 0.77], [0.27, 0.77]]);
        // little hipped cap
        const capY = yr + 1.1, tip = at(sc, -inset, capY + 0.6);
        const cs = [at(sc - 0.9, -inset + 1.05, capY), at(sc + 0.9, -inset + 1.05, capY), at(sc + 0.9, -inset - 1.0, capY), at(sc - 0.9, -inset - 1.0, capY)];
        for (let e = 0; e < 4; e++) DECO.solid.tri(cs[e], cs[(e + 1) % 4], tip, tileCol, null, null, null, UP);
      }
    }
  }
  if (b.plinth && b.r === 'pitched') { // chimney
    const c = centroidOf(p), yr = (roof?.y ?? top) + (roof?.rise ?? 2) * 0.7;
    box(DECO.solid, [c[0] + 2, yr + 0.5, c[1] + 1.5], [1, 0, 0], [0, 0, 1], 0.35, 1.2, 0.35, lin('#8c4a36'));
  }
}

// Orthodox church: bell tower at the west end, drum + dome over the centre
function church(p, c, top, ground) {
  const white = new THREE.MeshLambertMaterial({ color: '#f1e8d4' });
  const copper = new THREE.MeshLambertMaterial({ color: '#4f7f70' });
  const gold = new THREE.MeshLambertMaterial({ color: '#d4a943', emissive: '#3a2a08' });
  const west = p.reduce((m, v) => (v[0] < m[0] ? v : m), p[0]);
  const tx = west[0] + (c[0] - west[0]) * 0.28, tz = west[1] + (c[1] - west[1]) * 0.28;
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; scene.add(m); return m; };
  const tw = 4.6, th = 22;
  add(new THREE.BoxGeometry(tw, th, tw), white, tx, ground + th / 2, tz);
  add(new THREE.BoxGeometry(tw + 0.5, 0.5, tw + 0.5), white, tx, ground + th, tz);
  add(new THREE.ConeGeometry(tw * 0.74, 6, 4, 1), copper, tx, ground + th + 3.25, tz).rotation.y = Math.PI / 4;
  add(new THREE.SphereGeometry(0.45, 12, 8), gold, tx, ground + th + 6.3, tz);
  add(new THREE.BoxGeometry(0.16, 2.2, 0.16), gold, tx, ground + th + 7.6, tz);
  add(new THREE.BoxGeometry(1.2, 0.16, 0.16), gold, tx, ground + th + 7.9, tz);
  // drum and dome
  add(new THREE.CylinderGeometry(3.4, 3.4, 4.5, 16), white, c[0], top + 2.6, c[1]);
  add(new THREE.SphereGeometry(3.6, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), copper, c[0], top + 4.8, c[1]);
  add(new THREE.SphereGeometry(0.35, 12, 8), gold, c[0], top + 8.6, c[1]);
  add(new THREE.BoxGeometry(0.14, 1.9, 0.14), gold, c[0], top + 9.6, c[1]);
  add(new THREE.BoxGeometry(1, 0.14, 0.14), gold, c[0], top + 9.9, c[1]);
  addCollEdge(tx - tw / 2, tz - tw / 2, tx + tw / 2, tz - tw / 2, ground + th);
  addCollEdge(tx + tw / 2, tz - tw / 2, tx + tw / 2, tz + tw / 2, ground + th);
  addCollEdge(tx + tw / 2, tz + tw / 2, tx - tw / 2, tz + tw / 2, ground + th);
  addCollEdge(tx - tw / 2, tz + tw / 2, tx - tw / 2, tz - tw / 2, ground + th);
}

// ------------------------------------------------------------ trees, street furniture
function mergeParts(parts) { // [{geo, color}] -> one non-indexed geometry with colour
  const pos = [], nor = [], col = [];
  for (const { geo, color } of parts) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const c = lin(color);
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
    for (let i = 0; i < g.attributes.position.count; i++) col.push(...c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}
const at = (geo, x, y, z) => geo.translate(x, y, z);

function instanced(geo, list, place, mat = new THREE.MeshLambertMaterial({ vertexColors: true }), cast = true) {
  if (!list.length) return;
  const m = new THREE.InstancedMesh(geo, mat, list.length);
  const o = new THREE.Object3D();
  list.forEach((it, i) => { place(it, o, i); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
  m.castShadow = cast; m.receiveShadow = true;
  m.computeBoundingSphere();
  scene.add(m);
  return m;
}

function buildTrees() {
  const trees = data.points.filter((p) => p.k === 'tree' && !KPS.inside(p.x, p.z, 1));
  const r = rand(44);
  const round = [], cone = [];
  for (const t of trees) (r() < 0.16 ? cone : round).push(t);
  const trunk = mergeParts([{ geo: at(new THREE.CylinderGeometry(0.16, 0.24, 2.6, 6), 0, 1.3, 0), color: '#6b5340' }]);
  const crownRound = new THREE.IcosahedronGeometry(2.4, 1); crownRound.scale(1, 0.92, 1); crownRound.translate(0, 4.3, 0);
  const crownCone = new THREE.ConeGeometry(2.0, 6.5, 8); crownCone.translate(0, 5.2, 0);
  const leafMat = new THREE.MeshLambertMaterial({ flatShading: true });
  for (const t of trees) { const sc = t.s ?? 1; t._tf = [heightAt(t.x, t.z) - 0.1, sc, sc * (0.9 + r() * 0.3), r() * 6.28]; }
  const place = (t, o) => { const [y, sc, sy, ry] = t._tf; o.position.set(t.x, y, t.z); o.scale.set(sc, sy, sc); o.rotation.y = ry; };
  instanced(trunk, trees, place);
  const shades = ['#5f7f37', '#6b8a3d', '#557533', '#738f45', '#4f6d32', '#7a9348'];
  const tint = (m, list, pal) => { if (!m) return; const c = new THREE.Color(); list.forEach((_, i) => { c.set(pal[(r() * pal.length) | 0]); m.setColorAt(i, c); }); m.instanceColor.needsUpdate = true; };
  tint(instanced(crownRound, round, place, leafMat), round, shades);
  tint(instanced(crownCone, cone, place, leafMat.clone()), cone, ['#3f5f34', '#466a3a', '#3b5a30']);
}

function buildFurniture() {
  const lamp = mergeParts([
    { geo: at(new THREE.CylinderGeometry(0.07, 0.1, 7, 6), 0, 3.5, 0), color: '#4c5157' },
    { geo: at(new THREE.BoxGeometry(1.6, 0.08, 0.08), 0.8, 6.9, 0), color: '#4c5157' },
    { geo: at(new THREE.BoxGeometry(0.6, 0.16, 0.3), 1.5, 6.82, 0), color: '#d7d9d2' },
  ]);
  const lamps = [];
  for (const rd of data.roads) {
    if (!STREET.has(rd.c)) continue;
    const pts = densify(pairs(rd.p), 2); let s = 0, side = 1, next = 12;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1], L = Math.hypot(bx - ax, bz - az); s += L;
      if (s > next && L > 0.01) {
        next += MAJOR.has(rd.c) ? 30 : 40; side = -side;
        const nx = -(bz - az) / L, nz = (bx - ax) / L, off = rd.w / 2 + 1.1;
        const lx = ax + nx * off * side, lz = az + nz * off * side;
        if (rd.n === 'Краља Петра првог' && KPS.inside(lx, lz)) continue;
        lamps.push({ x: lx, z: lz, yaw: Math.atan2(side * nz, -side * nx) });
      }
    }
  }
  instanced(lamp, lamps, (l, o) => { o.position.set(l.x, heightAt(l.x, l.z), l.z); o.rotation.y = l.yaw; o.scale.setScalar(1); });

  const shelter = mergeParts([
    { geo: at(new THREE.BoxGeometry(3.4, 0.12, 1.6), 0, 2.5, 0), color: '#3d5a7a' },
    { geo: at(new THREE.BoxGeometry(3.4, 2.3, 0.05), 0, 1.3, -0.75), color: '#9fb3c0' },
    { geo: at(new THREE.BoxGeometry(0.08, 2.5, 0.08), -1.6, 1.25, 0.7), color: '#3f4448' },
    { geo: at(new THREE.BoxGeometry(0.08, 2.5, 0.08), 1.6, 1.25, 0.7), color: '#3f4448' },
    { geo: at(new THREE.BoxGeometry(2.2, 0.08, 0.4), 0, 0.5, -0.5), color: '#7a5a3c' },
  ]);
  const stops = data.points.filter((p) => p.k === 'bus_stop').map((p) => ({ ...p, yaw: roadYaw(p.x, p.z) }));
  instanced(shelter, stops, (p, o) => { o.position.set(p.x, heightAt(p.x, p.z), p.z); o.rotation.y = p.yaw; });

  const monument = mergeParts([
    { geo: at(new THREE.BoxGeometry(2, 0.5, 2), 0, 0.25, 0), color: '#a59f94' },
    { geo: at(new THREE.BoxGeometry(1.1, 2.4, 1.1), 0, 1.7, 0), color: '#c8c1b3' },
    { geo: at(new THREE.CylinderGeometry(0.35, 0.45, 1.2, 10), 0, 3.5, 0), color: '#6f6656' },
  ]);
  instanced(monument, data.points.filter((p) => (p.k === 'monument' || p.k === 'artwork' || p.k === 'fountain') && !(p.n || '').startsWith('Споменик палим борцима у ослободилачким')), (p, o) => { o.position.set(p.x, heightAt(p.x, p.z), p.z); });

  const signal = mergeParts([
    { geo: at(new THREE.CylinderGeometry(0.06, 0.06, 3.2, 6), 0, 1.6, 0), color: '#3a3d40' },
    { geo: at(new THREE.BoxGeometry(0.32, 0.9, 0.25), 0, 3.4, 0), color: '#25282b' },
  ]);
  instanced(signal, data.points.filter((p) => p.k === 'signal'), (p, o) => { o.position.set(p.x + 4, heightAt(p.x + 4, p.z + 4), p.z + 4); });
}


// ------------------------------------------------------------ Kralja Petra Prvog: Vojvode Putnika -> park -> Janka Katica
// Hand-dressed from Street View reference (Aug 2026). Distances are metres along the street from the
// Vojvode Putnika junction; offsets are metres from the centre line, + = right when walking toward the park.
const KPS = (() => {
  const A = [-91.9, -255.4], B = [-19.0, -134.8];
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]), ux = (B[0] - A[0]) / L, uz = (B[1] - A[1]) / L;
  const raw = [];
  for (const r of data.roads) if (r.n === 'Краља Петра првог') for (const [x, z] of pairs(r.p)) {
    const s = (x - A[0]) * ux + (z - A[1]) * uz, o = (x - A[0]) * -uz + (z - A[1]) * ux;
    if (s > -0.5 && s < L + 0.5 && Math.abs(o) < 4 && !raw.some((q) => Math.hypot(q[0] - x, q[1] - z) < 0.3)) raw.push([x, z, s]);
  }
  raw.sort((a, b) => a[2] - b[2]);
  const pts = raw.map(([x, z]) => [x, z]);
  const ext = (p, q, d) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]); return [q[0] + (q[0] - p[0]) / l * d, q[1] + (q[1] - p[1]) / l * d]; };
  pts.unshift(ext(pts[1], pts[0], 20)); pts.push(ext(pts[pts.length - 2], pts[pts.length - 1], 20));
  const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const s0 = 20; // pts[0] is 20 m before the junction
  function frame(s) {
    const S = clamp(s + s0, 0, cum[cum.length - 1] - 1e-3);
    let i = 1; while (cum[i] < S) i++;
    const t = (S - cum[i - 1]) / (cum[i] - cum[i - 1]), a = pts[i - 1], b = pts[i];
    const dx = b[0] - a[0], dz = b[1] - a[1], dl = Math.hypot(dx, dz);
    return { x: a[0] + dx * t, z: a[1] + dz * t, dir: [dx / dl, 0, dz / dl], right: [-dz / dl, 0, dx / dl] };
  }
  const at = (s, o, lift = 0) => { const f = frame(s); const x = f.x + f.right[0] * o, z = f.z + f.right[2] * o; return [x, heightAt(x, z) + lift, z]; };
  const inside = (x, z, pad = 0) => { // is (x,z) within the dressed corridor?
    let best = Infinity, bs = 0;
    for (let s = -12; s <= 155; s += 3) { const f = frame(s); const d = Math.hypot(x - f.x, z - f.z); if (d < best) { best = d; bs = s; } }
    return best < 10.5 + pad && bs > -12 && bs < 152;
  };
  return { frame, at, inside, L };
})();

function canvasTex(w, h, draw, repeat = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
function cobbleTexture() { // grey granite kaldrma, 1.6 m square
  return canvasTex(256, 256, (g, W, H) => {
    const r = rand(5); g.fillStyle = '#34332f'; g.fillRect(0, 0, W, H);
    const rows = 14, rh = H / rows;
    for (let j = 0; j < rows; j++) {
      let x = -r() * 20;
      while (x < W) {
        const w = 14 + r() * 10, v = 92 + r() * 42, warm = r() * 10;
        g.fillStyle = `rgb(${v + warm},${v + warm * 0.6},${v - 4})`;
        g.beginPath(); g.roundRect(x + 1.5, j * rh + 1.5, w - 3, rh - 3, 5); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.07)'; g.fillRect(x + 4, j * rh + 3, w - 10, 3);
        x += w;
      }
    }
  });
}
function paverTexture() { // red concrete pavers with a light-grey band every 4 m; 2 m across x 4 m along
  return canvasTex(256, 512, (g, W, H) => {
    const r = rand(9); const pm = W / 2; // px per metre
    g.fillStyle = '#7d5048'; g.fillRect(0, 0, W, H);
    const bh = 0.1 * pm, bw = 0.2 * pm;
    for (let j = 0; j * bh < H; j++) {
      const grey = j * bh > H * 0.8;
      for (let x = (j % 2) * -bw / 2; x < W; x += bw) {
        const v = r() * 16;
        g.fillStyle = grey ? `rgb(${178 + v},${174 + v},${166 + v})` : `rgb(${176 + v},${104 + v * 0.6},${90 + v * 0.5})`;
        g.fillRect(x + 0.8, j * bh + 0.8, bw - 1.6, bh - 1.6);
      }
    }
  });
}

function buildKraljaPetra() {
  const K = KPS;
  const cob = new Bucket(true), pav = new Bucket(true), solid = new Bucket(), white = new Bucket();
  // strip between two offsets, sampled every 1.5 m along the street
  const strip = (B, s0, s1, o0, o1, lift, col, uu, vv) => {
    const n = Math.max(1, Math.ceil((s1 - s0) / 1.5));
    for (let i = 0; i < n; i++) {
      const sa = s0 + (s1 - s0) * i / n, sb = s0 + (s1 - s0) * (i + 1) / n;
      const p = [K.at(sa, o0, lift), K.at(sa, o1, lift), K.at(sb, o1, lift), K.at(sb, o0, lift)];
      const uv = uu ? [[o0 / uu, sa / vv], [o1 / uu, sa / vv], [o1 / uu, sb / vv], [o0 / uu, sb / vv]] : null;
      B.quad(...p, col, UP, uv);
    }
  };
  const W = 3.6, SW = 0.3; // half roadway width, sidewalk height
  strip(cob, 17, 150, -W, W, 0.17, [1, 1, 1], 1.25, 1.25);
  for (const side of [-1, 1]) {
    const [o0, o1] = side > 0 ? [W + 0.25, 10] : [-10, -W - 0.25];
    strip(pav, 5, 135, o0, o1, SW, [1, 1, 1], 2, 4);
    // granite curb: top strip + face toward the road
    const c0 = side * W, c1 = side * (W + 0.25);
    strip(solid, 5, 135, Math.min(c0, c1), Math.max(c0, c1), SW + 0.02, lin('#a3a09a'), null, null);
    for (let s = 5; s < 135; s += 1.5) {
      const a = K.at(s, c0, 0.15), b = K.at(s + 1.5, c0, 0.15), a2 = K.at(s, c0, SW + 0.02), b2 = K.at(s + 1.5, c0, SW + 0.02);
      const f = K.frame(s); solid.quad(a, b, b2, a2, lin('#8f8c86'), [-f.right[0] * side, 0, -f.right[2] * side]);
    }
    for (const s of [5, 135]) { // curb ends
      const f = K.frame(s), n = s < 50 ? [-f.dir[0], 0, -f.dir[2]] : f.dir;
      const [x0, x1] = side > 0 ? [W, 10] : [-10, -W];
      solid.quad(K.at(s, x0, 0.12), K.at(s, x1, 0.12), K.at(s, x1, SW + 0.02), K.at(s, x0, SW + 0.02), lin('#8f8c86'), n);
    }
  }
  // zebra crossings
  for (const sc of [10, 133]) for (let o = -W + 0.3; o < W - 0.4; o += 1.0) strip(white, sc - 1.6, sc + 1.6, o, o + 0.5, 0.19, lin('#ecebe6'), null, null);

  const flat = (c) => new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8, ...(c || {}) });
  scene.add(cob.mesh(flat({ map: cobbleTexture() }), { cast: false }));
  scene.add(pav.mesh(flat({ map: paverTexture() }), { cast: false }));
  scene.add(white.mesh(flat(), { cast: false }));

  // ---- props (built into one solid bucket; all small boxes)
  const prop = (s, o, lift, hx, hy, hz, col, rot = 0) => {
    const f = K.frame(s), c = K.at(s, o, lift + hy);
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const al = [f.dir[0] * cr + f.right[0] * sr, 0, f.dir[2] * cr + f.right[2] * sr];
    const out = [-al[2], 0, al[0]];
    box(solid, c, al, out, hx, hy, hz, lin(col));
  };
  const ground = SW;
  // street trees: right side, left side up to the park; guards and grates
  const treeSpots = [];
  for (let s = 66; s <= 128; s += 8.7) treeSpots.push([s, 4.75]);
  for (let s = 38; s <= 90; s += 8.6) treeSpots.push([s, -4.75]);
  for (const [s, o] of treeSpots) {
    prop(s, o, ground, 0.6, 0.015, 0.6, '#3a3734');
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) prop(s + a * 0.32, o + b * 0.32, ground, 0.018, 0.75, 0.018, '#2c2e30');
    for (const y of [0.55, 1.4]) { prop(s, o + 0.32, ground + y, 0.33, 0.015, 0.015, '#2c2e30'); prop(s, o - 0.32, ground + y, 0.33, 0.015, 0.015, '#2c2e30'); prop(s + 0.32, o, ground + y, 0.015, 0.015, 0.33, '#2c2e30'); prop(s - 0.32, o, ground + y, 0.015, 0.015, 0.33, '#2c2e30'); }
  }
  // left cafe terrace under the awnings: thuja hedge in planters + tables
  for (let s = 3; s < 32; s += 2.2) prop(s, -4.55, ground, 1.0, 0.22, 0.3, '#6e6a62');
  for (let s = 3; s < 32; s += 2.6) for (const o of [-5.8, -7.2]) {
    prop(s, o, ground + 0.72, 0.38, 0.02, 0.38, '#2d2b29'); prop(s, o, ground, 0.03, 0.36, 0.03, '#2d2b29');
    prop(s - 0.62, o, ground, 0.2, 0.42, 0.2, '#5a4636'); prop(s + 0.62, o, ground, 0.2, 0.42, 0.2, '#5a4636');
  }
  // right cafe: wooden planter boxes with hedges along the curb, square pink umbrellas
  for (let s = 40; s < 63; s += 2.1) { prop(s, 4.45, ground, 0.98, 0.26, 0.3, '#7a5236'); prop(s, 4.45, ground + 0.52, 0.95, 0.24, 0.32, '#4e7a34'); }
  const canopies = new Bucket();
  for (const [i, s] of [42, 46.2, 50.4, 54.6, 58.8].entries()) {
    const col = lin(i % 2 ? '#f2e9ec' : '#e58aa6'), h = 2.55, c = K.at(s, 7.0, ground + h + 0.55);
    const corners = [K.at(s - 1.6, 5.4, ground + h), K.at(s + 1.6, 5.4, ground + h), K.at(s + 1.6, 8.6, ground + h), K.at(s - 1.6, 8.6, ground + h)];
    for (let e = 0; e < 4; e++) canopies.tri(corners[e], corners[(e + 1) % 4], c, col, null, null, null, UP);
    prop(s, 7.0, ground, 0.04, h / 2 + 0.3, 0.04, '#d8d4cc');
    prop(s, 7.0, ground + 0.72, 0.4, 0.02, 0.4, '#e9e6df'); prop(s - 0.65, 7.0, ground, 0.2, 0.42, 0.2, '#3d3a36'); prop(s + 0.65, 7.0, ground, 0.2, 0.42, 0.2, '#3d3a36');
  }
  // park edge: vendor stand with a blue umbrella, notice boards, concrete bins and planter bowls
  prop(96, -6.6, ground, 0.9, 0.45, 0.5, '#3e6fb8');
  { const h = 2.3, c = K.at(96, -6.6, ground + h + 0.5), n = 10, col = lin('#2f64b5');
    for (let k = 0; k < n; k++) { const a0 = k / n * 6.283, a1 = (k + 1) / n * 6.283, f = K.frame(96);
      const pt = (a) => { const x = c[0] + Math.cos(a) * 1.6, z = c[2] + Math.sin(a) * 1.6; return [x, c[1] - 0.5, z]; };
      canopies.tri(pt(a0), pt(a1), c, col, null, null, null, UP); void f; }
    prop(96, -6.6, ground, 0.035, h / 2 + 0.25, 0.035, '#cfcac0'); }
  for (const s of [100.5, 103.1, 105.7]) { prop(s, -9.6, ground + 0.5, 1.2, 0.62, 0.05, '#e9e4da'); prop(s, -9.55, ground + 0.6, 1.08, 0.5, 0.06, '#b78a62'); for (const e of [-1.1, 1.1]) prop(s + e, -9.6, ground, 0.04, 0.55, 0.04, '#5b5f63'); }
  const cyl = (s, o, r, h, col, segs = 12) => { const g = new THREE.CylinderGeometry(r, r * 0.92, h, segs); const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: col })); const p = K.at(s, o, ground + h / 2); mesh.position.set(...p); mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh); return mesh; };
  for (const [s, o] of [[98, -4.35], [127, 4.35], [24, 4.35]]) cyl(s, o, 0.32, 0.82, '#b8b2a6');
  for (const [s, o] of [[112, -4.5], [119, -4.5], [126, -4.5], [131, -4.5]]) {
    cyl(s, o, 0.62, 0.48, '#c4beb2', 16);
    const sh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 1), new THREE.MeshLambertMaterial({ color: '#4f7a36', flatShading: true }));
    sh.position.set(...K.at(s, o, ground + 0.75)); sh.scale.set(1, 0.7, 1); sh.castShadow = true; scene.add(sh);
  }
  scene.add(solid.mesh(new THREE.MeshLambertMaterial({ vertexColors: true })));
  scene.add(canopies.mesh(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));

  // lollipop street trees (round-headed maples), instanced
  const trunk = mergeParts([{ geo: at(new THREE.CylinderGeometry(0.07, 0.1, 2.7, 6), 0, 1.35, 0), color: '#5d4a3a' }]);
  const crown = new THREE.IcosahedronGeometry(1.55, 2); crown.translate(0, 3.55, 0);
  const tr = rand(3), place = ([s, o], obj) => { const p = K.at(s, o, ground); obj.position.set(...p); const k = 0.9 + tr() * 0.25; obj.scale.set(k, k, k); obj.rotation.y = tr() * 6; };
  instanced(trunk, treeSpots, place);
  const tr2 = rand(3), place2 = ([s, o], obj) => { const p = K.at(s, o, ground); obj.position.set(...p); const k = 0.9 + tr2() * 0.25; obj.scale.set(k, k, k); obj.rotation.y = tr2() * 6; };
  const cm = instanced(crown, treeSpots, place2, new THREE.MeshLambertMaterial({ flatShading: true }));
  const c = new THREE.Color(); treeSpots.forEach((_, i) => { c.set(['#4f7a30', '#5b8636', '#47702c'][i % 3]); cm.setColorAt(i, c); }); cm.instanceColor.needsUpdate = true;

  // park: big deciduous trees (lindens, chestnuts) in the lawn, clear of the memorial and the paths' edge
  const park = data.areas.find((a) => a.c === 'park' && pairs(a.p).some(([x, z]) => Math.hypot(x + 24, z + 157) < 80));
  if (park) {
    const pp = pairs(park.p), xs = pp.map((q) => q[0]), zs = pp.map((q) => q[1]);
    const inPoly = (x, z) => { let ins = false; for (let i = 0, j = pp.length - 1; i < pp.length; j = i++) { const [xi, zi] = pp[i], [xj, zj] = pp[j]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins; } return ins; };
    const pr = rand(1912), spots = [];
    for (let tries = 0; tries < 600 && spots.length < 34; tries++) {
      const x = Math.min(...xs) + pr() * (Math.max(...xs) - Math.min(...xs)), z = Math.min(...zs) + pr() * (Math.max(...zs) - Math.min(...zs));
      if (!inPoly(x, z) || KPS.inside(x, z, -0.5)) continue;
      if (data.points.some((q) => (q.k === 'monument' || q.k === 'artwork' || q.k === 'fountain') && Math.hypot(q.x - x, q.z - z) < 5.5)) continue;
      if (spots.some((q) => Math.hypot(q.x - x, q.z - z) < 7.5)) continue;
      spots.push({ x, z, s: 1.25 + pr() * 0.55 });
    }
    const ptrunk = mergeParts([{ geo: at(new THREE.CylinderGeometry(0.22, 0.32, 3.4, 7), 0, 1.7, 0), color: '#5b4838' }]);
    const pcrown = new THREE.IcosahedronGeometry(2.6, 1); pcrown.scale(1, 0.85, 1); pcrown.translate(0, 5.2, 0);
    const pl = (t, o) => { o.position.set(t.x, heightAt(t.x, t.z) - 0.1, t.z); o.scale.setScalar(t.s); o.rotation.y = t.x; };
    instanced(ptrunk, spots, pl);
    const pc = instanced(pcrown, spots, pl, new THREE.MeshLambertMaterial({ flatShading: true }));
    spots.forEach((_, i) => { c.set(['#4d7434', '#587f3a', '#456a2f', '#5f8a42'][i % 4]); pc.setColorAt(i, c); }); pc.instanceColor.needsUpdate = true;
  }

  // parked cars along the kerb (positions from the reference footage)
  const cars = new Bucket();
  const car = (s, o, col, flip = false) => {
    const f = K.frame(s), al = flip ? [-f.dir[0], 0, -f.dir[2]] : f.dir, out = [-al[2], 0, al[0]];
    const g0 = K.at(s, o, 0.17), C = (u, y, v) => [g0[0] + al[0] * u + out[0] * v, g0[1] + y, g0[2] + al[2] * u + out[2] * v];
    box(cars, C(0, 0.62, 0), al, out, 2.2, 0.34, 0.88, lin(col));
    box(cars, C(-0.25, 1.15, 0), al, out, 1.25, 0.24, 0.8, lin('#2a3036'));
    box(cars, C(-0.25, 1.41, 0), al, out, 1.1, 0.03, 0.78, lin(col));
    for (const [u, v] of [[1.4, 0.82], [1.4, -0.82], [-1.4, 0.82], [-1.4, -0.82]]) box(cars, C(u, 0.33, v), al, out, 0.33, 0.33, 0.1, lin('#1c1c1c'));
    box(cars, C(2.21, 0.68, 0.58), al, out, 0.02, 0.07, 0.17, lin('#f4f1e2')); box(cars, C(2.21, 0.68, -0.58), al, out, 0.02, 0.07, 0.17, lin('#f4f1e2'));
    addCollEdge(...[C(2.2, 0, 0.9), C(-2.2, 0, 0.9)].flatMap((q) => [q[0], q[2]]), g0[1] + 1.4);
    addCollEdge(...[C(-2.2, 0, -0.9), C(2.2, 0, -0.9)].flatMap((q) => [q[0], q[2]]), g0[1] + 1.4);
  };
  car(84, 2.55, '#b9bcc0'); car(113.5, 2.55, '#1d1f24'); car(119.8, 2.55, '#e8e8e6'); car(-15, -2.6, '#c8ccd0', true); car(26, 2.5, '#5c6f8a');
  scene.add(cars.mesh(new THREE.MeshLambertMaterial({ vertexColors: true })));

  // the 1912-1918 war memorial in the park: stepped base, tall plinth, standing figure
  const mon = data.points.find((p) => p.n && p.n.startsWith('Споменик палим борцима у ослободилачким'));
  if (mon) {
    const g = heightAt(mon.x, mon.z), stone = new THREE.MeshLambertMaterial({ color: '#d9d4c8' }), dark = new THREE.MeshLambertMaterial({ color: '#bdb6a8' });
    const add = (geo, mat, y) => { const mm = new THREE.Mesh(geo, mat); mm.position.set(mon.x, g + y, mon.z); mm.castShadow = mm.receiveShadow = true; scene.add(mm); return mm; };
    add(new THREE.BoxGeometry(4.2, 0.35, 4.2), dark, 0.17); add(new THREE.BoxGeometry(3.2, 0.35, 3.2), dark, 0.52);
    add(new THREE.BoxGeometry(1.5, 3.4, 1.5), stone, 2.4); add(new THREE.BoxGeometry(1.8, 0.3, 1.8), stone, 4.25);
    add(new THREE.CylinderGeometry(0.32, 0.42, 1.6, 10), stone, 5.2); add(new THREE.SphereGeometry(0.2, 10, 8), stone, 6.2);
    add(new THREE.BoxGeometry(0.14, 0.9, 0.14), stone, 6.1).position.x += 0.35;
    addCollEdge(mon.x - 2.1, mon.z - 2.1, mon.x + 2.1, mon.z - 2.1, g + 7); addCollEdge(mon.x + 2.1, mon.z - 2.1, mon.x + 2.1, mon.z + 2.1, g + 7);
    addCollEdge(mon.x + 2.1, mon.z + 2.1, mon.x - 2.1, mon.z + 2.1, g + 7); addCollEdge(mon.x - 2.1, mon.z + 2.1, mon.x - 2.1, mon.z - 2.1, g + 7);
  }
}

// ------------------------------------------------------------ road index (street names)
const RCELL = 24, rIndex = new Map();
data.roads.forEach((rd, ri) => {
  const pts = densify(pairs(rd.p), 6);
  for (const [x, z] of pts) { const k = Math.floor(x / RCELL) + ',' + Math.floor(z / RCELL); let s = rIndex.get(k); if (!s) rIndex.set(k, (s = new Set())); s.add(ri); }
});
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz;
  const t = L ? clamp(((px - ax) * dx + (pz - az) * dz) / L, 0, 1) : 0;
  return [Math.hypot(px - ax - t * dx, pz - az - t * dz), Math.atan2(dz, dx)];
}
function nearestRoad(x, z, named = true) {
  let best = null, bd = Infinity, ang = 0;
  const gx = Math.floor(x / RCELL), gz = Math.floor(z / RCELL);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const s = rIndex.get((gx + i) + ',' + (gz + j)); if (!s) continue;
    for (const ri of s) {
      const rd = data.roads[ri]; if (named && !rd.n) continue;
      const p = rd.p;
      for (let k = 0; k < p.length - 2; k += 2) {
        const [d, a] = segDist(x, z, p[k], p[k + 1], p[k + 2], p[k + 3]);
        if (d - rd.w / 2 < bd) { bd = d - rd.w / 2; best = rd; ang = a; }
      }
    }
  }
  return { road: best, dist: bd, ang };
}
function roadYaw(x, z) { const r = nearestRoad(x, z, false); return r.road ? -r.ang : 0; }

// ------------------------------------------------------------ labels
async function buildLabels() {
  try { await document.fonts.load('600 40px "IBM Plex Sans"'); } catch { /* fallback font */ }
  const seen = new Set(), out = [];
  const add = (x, z, name, big, y) => { if (seen.has(name)) return; seen.add(name); out.push({ x, z, name, big, y }); };
  for (const b of data.buildings) if (b.n) {
    const p = pairs(b.p), c = centroidOf(p);
    let g = -Infinity; for (const [x, z] of p) g = Math.max(g, heightAt(x, z));
    add(c[0], c[1], b.n, true, g + b.h + (b.k === 'church' ? 16 : 5));
  }
  for (const l of data.labels) add(l.x, l.z, l.n, !l.poi, heightAt(l.x, l.z) + (l.poi ? 4.2 : 9));
  const sprites = [];
  for (const l of out) {
    const c = document.createElement('canvas'), g = c.getContext('2d');
    const fs = l.big ? 44 : 34; g.font = `600 ${fs}px "IBM Plex Sans", system-ui, sans-serif`;
    const w = Math.ceil(g.measureText(l.name).width) + 40, h = fs + 26;
    c.width = w; c.height = h;
    g.font = `600 ${fs}px "IBM Plex Sans", system-ui, sans-serif`;
    g.fillStyle = l.big ? 'rgba(29,60,120,0.92)' : 'rgba(20,24,32,0.78)';
    g.beginPath(); g.roundRect(0, 0, w, h, 10); g.fill();
    if (l.big) { g.strokeStyle = '#f4f1e8'; g.lineWidth = 4; g.beginPath(); g.roundRect(4, 4, w - 8, h - 8, 7); g.stroke(); }
    g.fillStyle = '#f6f3ea'; g.textBaseline = 'middle'; g.fillText(l.name, 20, h / 2 + 2);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, fog: false, depthWrite: false, transparent: true, toneMapped: false }));
    s.position.set(l.x, l.y, l.z);
    s.userData = { big: l.big, aspect: w / h };
    scene.add(s); sprites.push(s);
  }
  return { sprites, list: out };
}

// ------------------------------------------------------------ maps (2D)
const MAP_PAD = 60, MAPS = 1.0; // 1 px per metre
const mapCanvas = document.createElement('canvas');
function drawMap() {
  const W = Math.round((BX1 - BX0 + 2 * MAP_PAD) * MAPS), H = Math.round((BZ1 - BZ0 + 2 * MAP_PAD) * MAPS);
  mapCanvas.width = W; mapCanvas.height = H;
  const g = mapCanvas.getContext('2d');
  const tp = (x, z) => [(x - BX0 + MAP_PAD) * MAPS, (z - BZ0 + MAP_PAD) * MAPS];
  g.fillStyle = '#d9d3c1'; g.fillRect(0, 0, W, H);
  const path = (flat, close) => { g.beginPath(); for (let i = 0; i < flat.length; i += 2) { const [x, y] = tp(flat[i], flat[i + 1]); i ? g.lineTo(x, y) : g.moveTo(x, y); } if (close) g.closePath(); };
  for (const a of data.areas) { const col = AREA_COL[a.c]; if (!col) continue; path(a.p, true); g.fillStyle = col + '99'; g.fill(); }
  g.lineCap = g.lineJoin = 'round';
  for (const w of data.water) { path(w.p); g.strokeStyle = '#6f9bb5'; g.lineWidth = w.w; g.stroke(); }
  for (const rl of data.rails) { path(rl.p); g.strokeStyle = '#6d655a'; g.lineWidth = 3; g.setLineDash([6, 5]); g.stroke(); g.setLineDash([]); }
  for (const pass of [0, 1]) for (const rd of data.roads) {
    path(rd.p);
    g.strokeStyle = pass ? (MAJOR.has(rd.c) ? '#f6d48a' : STREET.has(rd.c) ? '#ffffff' : '#f2eee5') : '#a59d8a';
    g.lineWidth = Math.max(1.5, rd.w * MAPS) + (pass ? 0 : 2); g.stroke();
  }
  for (const b of data.buildings) { path(b.p, true); g.fillStyle = b.k === 'church' ? '#c4623f' : b.n ? '#8f7c63' : '#b3a890'; g.fill(); g.strokeStyle = '#8d8270'; g.lineWidth = 0.7; g.stroke(); }
}
function worldToMap(x, z) { return [(x - BX0 + MAP_PAD) * MAPS, (z - BZ0 + MAP_PAD) * MAPS]; }

const mini = $('mini'), mg = mini.getContext('2d');
function drawMini(x, z, yaw) {
  const S = mini.width, span = 260; // metres across
  mg.save();
  mg.fillStyle = '#cfc9b8'; mg.fillRect(0, 0, S, S);
  mg.beginPath(); mg.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2); mg.clip();
  const [mx, my] = worldToMap(x, z), k = S / (span * MAPS);
  mg.translate(S / 2, S / 2); mg.scale(k, k); mg.translate(-mx, -my);
  mg.drawImage(mapCanvas, 0, 0);
  mg.restore();
  // player arrow (north-up map)
  mg.save(); mg.translate(S / 2, S / 2); mg.rotate(-yaw);
  mg.fillStyle = '#c4623f'; mg.strokeStyle = '#fff'; mg.lineWidth = 3;
  mg.beginPath(); mg.moveTo(0, -16); mg.lineTo(11, 12); mg.lineTo(0, 6); mg.lineTo(-11, 12); mg.closePath(); mg.fill(); mg.stroke();
  mg.restore();
  mg.fillStyle = '#1d3c78'; mg.font = '600 20px "IBM Plex Sans", sans-serif'; mg.textAlign = 'center'; mg.fillText('С', S / 2, 26);
}

// ------------------------------------------------------------ build world
buildTerrain();
buildRoads();
buildBuildings();
buildTrees();
buildFurniture();
buildKraljaPetra();
drawMap();
const labels = await buildLabels();

// ------------------------------------------------------------ player
const player = { x: 0, z: 0, y: 0, vy: 0, yaw: 0, pitch: -0.04, fly: false, onGround: true };
const EYE = 1.68, RAD = 0.38;
function spawnAt(x, z, faceX, faceZ) {
  player.x = x; player.z = z; player.fly = false; $('b-fly').setAttribute('aria-pressed', 'false');
  player.y = heightAt(x, z); player.vy = 0;
  if (faceX !== undefined) player.yaw = Math.atan2(-(faceX - x), -(faceZ - z));
}
const churchB = data.buildings.find((b) => b.k === 'church');
{
  const c = churchB ? centroidOf(pairs(churchB.p)) : [0, 0];
  // stand on a named street 45-130 m away with a clear view of the church
  const churchId = data.buildings.indexOf(churchB);
  const blocked = (x, z) => {
    for (let t = 0.04; t < 0.8; t += 0.02) {
      const px = x + (c[0] - x) * t, pz = z + (c[1] - z) * t;
      const l = coll.get(Math.floor(px / COLL_CELL) + ',' + Math.floor(pz / COLL_CELL)) || [];
      for (const e of l) if (e[5] !== churchId && e[5] >= 0 && segDist(px, pz, e[0], e[1], e[2], e[3])[0] < 1.2) return true;
    }
    return false;
  };
  let best = null, bd = -Infinity;
  for (const rd of data.roads) if (rd.n && STREET.has(rd.c)) for (const [x, z] of densify(pairs(rd.p), 4)) {
    const d = Math.hypot(x - c[0], z - c[1]); if (d < 45 || d > 130) continue;
    const score = -Math.abs(d - 75); if (score > bd && !blocked(x, z)) { bd = score; best = [x, z]; }
  }
  spawnAt(...(best || [c[0] + 40, c[1]]), c[0], c[1]);
}
const KP_START = () => { const a = KPS.at(-9, 1.2), b = KPS.at(60, 0); spawnAt(a[0], a[2], b[0], b[2]); };
KP_START();

const keys = new Set();
let runToggle = false, mapOpen = false, started = false;
addEventListener('keydown', (e) => {
  if (e.target.closest?.('input,textarea')) return;
  keys.add(e.code);
  if (e.code === 'KeyF') toggleFly();
  if (e.code === 'KeyM') toggleMap();
  if (e.code === 'Space' && !player.fly && player.onGround && started && !mapOpen) { player.vy = 4.6; player.onGround = false; }
  if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function toggleFly() {
  player.fly = !player.fly;
  if (player.fly) player.y = Math.max(player.y, heightAt(player.x, player.z) + 25);
  $('b-fly').setAttribute('aria-pressed', String(player.fly));
}
$('b-fly').addEventListener('click', toggleFly);
$('b-run').addEventListener('click', () => { runToggle = !runToggle; $('b-run').setAttribute('aria-pressed', String(runToggle)); });

// mouse look: pointer lock when available, drag-to-look otherwise
let dragging = false, lastX = 0, lastY = 0;
const look = (dx, dy, k = 0.0022) => { player.yaw -= dx * k; player.pitch = clamp(player.pitch - dy * k, -1.45, 1.45); };
canvas.addEventListener('mousedown', (e) => {
  if (!started) return;
  if (document.pointerLockElement !== canvas) {
    try { const p = canvas.requestPointerLock?.(); p?.catch?.(() => {}); } catch { /* drag fallback */ }
    dragging = true; lastX = e.clientX; lastY = e.clientY;
  }
});
addEventListener('mouseup', () => (dragging = false));
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === canvas) look(e.movementX, e.movementY);
  else if (dragging) { look(e.clientX - lastX, e.clientY - lastY, 0.004); lastX = e.clientX; lastY = e.clientY; }
});
document.addEventListener('pointerlockchange', () => { $('crosshair').hidden = document.pointerLockElement !== canvas; });

// touch: left stick + drag-look anywhere else
const isTouch = matchMedia('(pointer: coarse)').matches;
const stick = { x: 0, y: 0, id: null };
if (isTouch) {
  $('stick').hidden = false; $('touchbtns').hidden = false; $('b-run').hidden = false;
  const el = $('stick'), knob = el.querySelector('i');
  const upd = (t) => {
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let dx = (t.clientX - cx) / (r.width / 2), dy = (t.clientY - cy) / (r.height / 2); const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
    stick.x = dx; stick.y = dy; knob.style.transform = `translate(${dx * 36}px, ${dy * 36}px)`;
  };
  el.addEventListener('touchstart', (e) => { const t = e.changedTouches[0]; stick.id = t.identifier; upd(t); e.preventDefault(); }, { passive: false });
  el.addEventListener('touchmove', (e) => { for (const t of e.changedTouches) if (t.identifier === stick.id) upd(t); e.preventDefault(); }, { passive: false });
  const end = (e) => { for (const t of e.changedTouches) if (t.identifier === stick.id) { stick.id = null; stick.x = stick.y = 0; knob.style.transform = ''; } };
  el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
  const lookT = new Map();
  canvas.addEventListener('touchstart', (e) => { for (const t of e.changedTouches) lookT.set(t.identifier, [t.clientX, t.clientY]); }, { passive: true });
  canvas.addEventListener('touchmove', (e) => { for (const t of e.changedTouches) { const p = lookT.get(t.identifier); if (p) { look(t.clientX - p[0], t.clientY - p[1], 0.005); lookT.set(t.identifier, [t.clientX, t.clientY]); } } e.preventDefault(); }, { passive: false });
  canvas.addEventListener('touchend', (e) => { for (const t of e.changedTouches) lookT.delete(t.identifier); });
  const hold = (id, code) => { const b = $(id); b.addEventListener('touchstart', (e) => { keys.add(code); e.preventDefault(); }, { passive: false }); b.addEventListener('touchend', () => keys.delete(code)); };
  hold('t-up', 'Space'); hold('t-down', 'KeyC');
  $('t-up').addEventListener('click', () => { if (!player.fly && player.onGround) { player.vy = 4.6; player.onGround = false; } });
}

function collide(px, pz, feetY) {
  let x = px, z = pz;
  for (let iter = 0; iter < 3; iter++) {
    const gx = Math.floor(x / COLL_CELL), gz = Math.floor(z / COLL_CELL);
    let pushed = false;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const l = coll.get((gx + i) + ',' + (gz + j)); if (!l) continue;
      for (const [ax, az, bx, bz, top] of l) {
        if (feetY > top - 0.2) continue;
        const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz;
        const t = L ? clamp(((x - ax) * dx + (z - az) * dz) / L, 0, 1) : 0;
        const cx = ax + t * dx, cz = az + t * dz, ox = x - cx, oz = z - cz, d = Math.hypot(ox, oz);
        if (d < RAD) {
          // outward normal for CCW footprints; also used when we sit exactly on the edge
          let nx = dz, nz = -dx; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
          if (d > 1e-4 && ox * nx + oz * nz > 0) { nx = ox / d; nz = oz / d; }
          x = cx + nx * RAD; z = cz + nz * RAD; pushed = true;
        }
      }
    }
    if (!pushed) break;
  }
  return [x, z];
}

// ------------------------------------------------------------ HUD state
const plate = $('plate'), streetEl = $('street'), readout = $('readout');
let hudT = 0, lastStreet = '';
function toLatLon(x, z) { const MX = 111320 * Math.cos(data.meta.lat0 * Math.PI / 180); return [data.meta.lat0 - z / 110574, data.meta.lon0 + x / MX]; }
function updateHud() {
  const r = nearestRoad(player.x, player.z, true);
  const name = r.road && r.dist < 14 ? r.road.n : '';
  if (name !== lastStreet) { lastStreet = name; if (name) streetEl.textContent = name; plate.classList.toggle('off', !name); }
  const [lat, lon] = toLatLon(player.x, player.z);
  const alt = Math.round(T.base + heightAt(player.x, player.z));
  readout.textContent = `${lat.toFixed(5)}° N  ${lon.toFixed(5)}° E  ·  н.в. ${alt} m`;
}

// ------------------------------------------------------------ map sheet
const big = $('bigmap'), bg = big.getContext('2d');
function drawBig() {
  big.width = mapCanvas.width; big.height = mapCanvas.height;
  bg.drawImage(mapCanvas, 0, 0);
  bg.font = '600 15px "IBM Plex Sans", sans-serif'; bg.textAlign = 'center';
  for (const l of labels.list) if (l.big) {
    const [x, y] = worldToMap(l.x, l.z);
    bg.lineWidth = 4; bg.strokeStyle = 'rgba(255,255,255,.85)'; bg.strokeText(l.name, x, y);
    bg.fillStyle = '#1d3c78'; bg.fillText(l.name, x, y);
  }
  const [px, py] = worldToMap(player.x, player.z);
  bg.save(); bg.translate(px, py); bg.rotate(-player.yaw); bg.scale(1.6, 1.6);
  bg.fillStyle = '#c4623f'; bg.strokeStyle = '#fff'; bg.lineWidth = 2.5;
  bg.beginPath(); bg.moveTo(0, -14); bg.lineTo(10, 10); bg.lineTo(0, 5); bg.lineTo(-10, 10); bg.closePath(); bg.fill(); bg.stroke();
  bg.restore();
}
function toggleMap(force) {
  mapOpen = force ?? !mapOpen;
  $('map').hidden = !mapOpen;
  if (mapOpen) { document.exitPointerLock?.(); drawBig(); }
}
$('b-map').addEventListener('click', () => toggleMap(true));
mini.addEventListener('click', () => toggleMap(true));
$('b-close').addEventListener('click', () => toggleMap(false));
big.addEventListener('click', (e) => {
  const r = big.getBoundingClientRect();
  const mx = (e.clientX - r.left) / r.width * big.width, my = (e.clientY - r.top) / r.height * big.height;
  const x = mx / MAPS + BX0 - MAP_PAD, z = my / MAPS + BZ0 - MAP_PAD;
  const [sx, sz] = collide(x, z, heightAt(x, z));
  spawnAt(sx, sz); toggleMap(false);
});
{
  const ul = $('places');
  const priority = ['Храм', 'Железничка', 'Аутобуска', 'Градска', 'Пијаца', 'Дом здравља', 'Техничка', 'ОШ', 'Основна', 'Основни суд'];
  const items = labels.list.filter((l) => l.big).sort((a, b) => {
    const pa = priority.findIndex((p) => a.name.startsWith(p)), pb = priority.findIndex((p) => b.name.startsWith(p));
    return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb) || a.name.localeCompare(b.name, 'sr');
  });
  { const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button'; b.textContent = 'Краља Петра: од Старе механе до парка';
    b.addEventListener('click', () => { KP_START(); toggleMap(false); });
    li.append(b); ul.append(li); }
  for (const l of items) {
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button'; b.textContent = l.name;
    b.addEventListener('click', () => {
      const rr = nearestRoad(l.x, l.z, false);
      let tx = l.x, tz = l.z;
      if (rr.road) { // stand on the closest road point, facing the place
        let bd = Infinity; for (const [x, z] of densify(pairs(rr.road.p), 2)) { const d = Math.hypot(x - l.x, z - l.z); if (d < bd) { bd = d; tx = x; tz = z; } }
      }
      const [sx, sz] = collide(tx, tz, heightAt(tx, tz));
      spawnAt(sx, sz, l.x, l.z); toggleMap(false);
    });
    li.append(b); ul.append(li);
  }
}

// ------------------------------------------------------------ loop
const clock = new THREE.Clock();
const fwd = new THREE.Vector3();
function step(dt) {
  if (mapOpen || !started) return;
  let mx = 0, mz = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) mz -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) mz += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
  mx += stick.x; mz += stick.y;
  const ml = Math.hypot(mx, mz); if (ml > 1) { mx /= ml; mz /= ml; }
  const run = keys.has('ShiftLeft') || keys.has('ShiftRight') || runToggle;
  const speed = player.fly ? (run ? 70 : 28) : (run ? 10 : 4.2);
  const s = Math.sin(player.yaw), c = Math.cos(player.yaw);
  let dx = (mx * c + mz * s) * speed * dt, dz = (-mx * s + mz * c) * speed * dt;
  if (player.fly) {
    // fly along the look direction
    const cp = Math.cos(player.pitch);
    dx = (mx * c + mz * s * cp) * speed * dt; dz = (-mx * s + mz * c * cp) * speed * dt;
    player.y += (-mz * Math.sin(player.pitch)) * speed * dt;
    if (keys.has('Space')) player.y += speed * 0.6 * dt;
    if (keys.has('KeyC')) player.y -= speed * 0.6 * dt;
    player.x += dx; player.z += dz;
    player.y = Math.max(player.y, heightAt(player.x, player.z) + 0.5);
  } else {
    const [nx, nz] = collide(player.x + dx, player.z + dz, player.y);
    player.x = nx; player.z = nz;
    const g = heightAt(player.x, player.z);
    player.vy -= 13 * dt; player.y += player.vy * dt;
    if (player.y <= g) { player.y = g; player.vy = 0; player.onGround = true; }
  }
  const lim = 300;
  player.x = clamp(player.x, BX0 - lim, BX1 + lim); player.z = clamp(player.z, BZ0 - lim, BZ1 + lim);
}
let bob = 0;
function frame() {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  step(dt);
  const moving = started && !player.fly && player.onGround && (keys.size || stick.x || stick.y);
  bob = moving ? bob + dt * 9 : bob * 0.9;
  camera.position.set(player.x, player.y + EYE + (moving ? Math.sin(bob) * 0.04 : 0), player.z);
  camera.rotation.set(player.pitch, player.yaw, 0);
  // shadow frustum follows the player, snapped to texels so edges don't shimmer
  const texel = (2 * SH) / sun.shadow.mapSize.x;
  const fx = Math.round(player.x / texel) * texel, fz = Math.round(player.z / texel) * texel;
  camera.getWorldDirection(fwd);
  const cx = fx + fwd.x * 40, cz = fz + fwd.z * 40, cy = heightAt(cx, cz);
  sun.target.position.set(Math.round(cx / texel) * texel, cy, Math.round(cz / texel) * texel);
  sun.position.copy(sun.target.position).addScaledVector(SUN_DIR, 300);
  scene.userData.sky.position.copy(camera.position);
  const alt = Math.max(0, player.y - heightAt(player.x, player.z));
  scene.fog.near = 140 + alt * 2; scene.fog.far = 820 + alt * 6;
  for (const s of labels.sprites) {
    const d = s.position.distanceTo(camera.position);
    const max = s.userData.big ? (player.fly ? 1400 : 340) : 70;
    s.visible = d < max;
    if (s.visible) { const H = clamp(d * 0.03, 0.45, s.userData.big ? 40 : 1.4); s.scale.set(H * s.userData.aspect, H, 1); }
  }
  renderer.render(scene, camera);
  hudT -= dt;
  if (hudT <= 0) { hudT = 0.2; updateHud(); drawMini(player.x, player.z, player.yaw); }
  requestAnimationFrame(frame);
}
addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

// hot-reload in the artifact viewer: keep the player where they were
try { window.claude?.hot?.snapshot?.(() => ({ x: player.x, z: player.z, y: player.y, yaw: player.yaw, pitch: player.pitch, fly: player.fly })); } catch { /* not in the artifact viewer */ }
const restore = (d) => { if (d && typeof d.x === 'number') { Object.assign(player, d); } };
if (window.claude?.hot?.ready) window.claude.hot.ready(restore); else restore(window.claude?.hot?.data);

// test hook: ?shot=x,z,yaw,pitch,fly skips the intro (used for screenshots)
const shot = new URLSearchParams(location.search).get('shot');
if (shot !== null) {
  const [x, z, yaw, pitch, fly] = shot.split(',').map(Number);
  if (shot && !isNaN(x)) { player.x = x; player.z = z; player.y = heightAt(x, z) + (fly || 0); player.fly = !!fly; }
  if (shot && !isNaN(yaw)) player.yaw = yaw; if (shot && !isNaN(pitch)) player.pitch = pitch;
  started = true; $('intro').hidden = true;
}

$('intro-text').textContent = `${data.buildings.length.toLocaleString('sr')} buildings and every street of the town centre, built from OpenStreetMap on real terrain. You start on Kralja Petra at Stara mehana; walk down to the park.`;
const go = $('go');
go.disabled = false; go.textContent = 'Walk into town';
go.addEventListener('click', () => {
  started = true; $('intro').hidden = true;
  if (!isTouch) { try { const p = canvas.requestPointerLock?.(); p?.catch?.(() => {}); } catch { /* drag-to-look */ } }
});
updateHud();
frame();
