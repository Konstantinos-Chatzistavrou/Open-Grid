// Modular parts that a car's own panels, wheels and tailpipes make way for: tyres, exhaust tips, door skins and hinges,
// boot lids, roofs and canards. Every shape is generated here from this car's measured panels (parts/fit.ts), so one
// catalogue fits every car. Panels are the car's OWN doors / boot / roof, refined and pressed into the new shape; they
// are built the first time one is chosen (custom.ts ensure), not at load.
import * as THREE from 'three/webgpu';
import type { BodyFit } from './fit';

const TAU = Math.PI * 2;
const sm = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
/** 1 in the middle of [a, b], fading over `f` at both ends */
const band = (a: number, b: number, f: number, x: number) => sm(a, a + f, x) * (1 - sm(b - f, b, x));

/** Triangle soup with its own normals. */
class Soup {
  pos: number[] = []; nor: number[] = []; uv: number[] = [];
  quad(p: number[][], n?: number[][]) {
    const face = n ?? (() => {
      const [a, b, c] = p, u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const k = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(k[0], k[1], k[2]) || 1;
      const f = [k[0] / l, k[1] / l, k[2] / l]; return [f, f, f, f];
    })();
    for (const i of [0, 1, 2, 0, 2, 3]) { this.pos.push(...p[i]); this.nor.push(...face[i]); this.uv.push(p[i][0], p[i][2]); }
  }
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(), a = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < a.count; i++) { this.pos.push(a.getX(i) + cx, a.getY(i) + cy, a.getZ(i) + cz); this.nor.push(n.getX(i), n.getY(i), n.getZ(i)); this.uv.push(a.getX(i), a.getZ(i)); }
    g.dispose();
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    return g;
  }
}

// ---- tyres ------------------------------------------------------------------------------------------------------------
export interface TyreP {
  /** tread width as a share of the wheel's width; below 0.9 the sidewall is stretched over the rim */
  tread: number;
  /** shoulder radius (share of the section height) */
  shoulder: number;
  /** sidewall bulge beyond the rim (share of the width) */
  bulge: number;
  /** circumferential grooves: how many, how deep (m) */
  grooves: number; deep: number;
  /** tread blocks around the tyre (0: ribs only); rows of them are offset by half a block */
  blocks: number;
  mark?: { kind: 'letters' | 'line'; color: string };
}
export const TYRES_FIT: Record<string, TyreP> = {
  'tyre-street':  { tread: 0.90, shoulder: 0.16, bulge: 0.03, grooves: 4, deep: 0.007, blocks: 0 },
  'tyre-semi':    { tread: 0.95, shoulder: 0.12, bulge: 0.02, grooves: 2, deep: 0.006, blocks: 0, mark: { kind: 'letters', color: '#e9e9e4' } },
  'tyre-slick':   { tread: 0.97, shoulder: 0.18, bulge: 0.02, grooves: 0, deep: 0, blocks: 0, mark: { kind: 'line', color: '#d8231f' } },
  'tyre-slick-y': { tread: 0.97, shoulder: 0.18, bulge: 0.02, grooves: 0, deep: 0, blocks: 0, mark: { kind: 'line', color: '#e6c619' } },
  'tyre-wet':     { tread: 0.94, shoulder: 0.15, bulge: 0.02, grooves: 5, deep: 0.009, blocks: 44, mark: { kind: 'line', color: '#2a7fe0' } },
  'tyre-stretch': { tread: 0.78, shoulder: 0.30, bulge: -0.03, grooves: 4, deep: 0.006, blocks: 0 },
  'tyre-rally':   { tread: 0.92, shoulder: 0.10, bulge: 0.05, grooves: 3, deep: 0.013, blocks: 34 },
  'tyre-gravel':  { tread: 0.90, shoulder: 0.08, bulge: 0.08, grooves: 2, deep: 0.018, blocks: 24, mark: { kind: 'letters', color: '#e9e9e4' } },
  'tyre-white':   { tread: 0.86, shoulder: 0.20, bulge: 0.06, grooves: 4, deep: 0.006, blocks: 0, mark: { kind: 'line', color: '#efece2' } },
};

/** Tyre around the x axle: outer radius R, bead radius r, section width W, all in the wheel node's own units; k = units per metre. */
export function tyreGeometry(R: number, r: number, W: number, k: number, p: TyreP): THREE.BufferGeometry {
  const H = R - r, w2 = W / 2, t2 = (W * p.tread) / 2, side = w2 * (1 + p.bulge), sh = Math.min(H * p.shoulder, t2 * 0.5);
  const half: [number, number, boolean][] = [];           // (x, radius, crease after this point), bead -> tread centre
  half.push([w2 * 0.90, r - H * 0.03, false], [w2 * 0.97, r + H * 0.03, false], [side * 0.995, r + H * 0.25, false], [side, r + H * 0.46, false],
    [side + (t2 - side) * 0.35, r + H * 0.72, false]);
  for (let i = 0; i <= 3; i++) { const a = (i / 3) * (Math.PI / 2); half.push([t2 - sh + sh * Math.cos(a), R - sh + sh * Math.sin(a), false]); }
  const pr: [number, number, number][] = half.map(([x, y]) => [x, y, 0]);   // third: 1 = tread rib (blocks cut it)
  const inner = t2 - sh, gw = Math.min(0.009 * k, inner * 0.12), gx: number[] = [];
  for (let g = 0; g < p.grooves; g++) gx.push(inner - ((g + 1) / (p.grooves + 1)) * inner * 2);
  for (const c of gx) pr.push([c + gw, R, 1], [c + gw * 0.8, R - p.deep * k, 0], [c - gw * 0.8, R - p.deep * k, 0], [c - gw, R, 1]);
  if (!gx.length) pr.push([0, R, 1]);
  for (const [x, y] of [...half].reverse()) pr.push([-x, y, 0]);
  const N = p.blocks ? p.blocks * 3 : 60, s = new Soup();
  const isRib = (i: number) => Math.abs(pr[i][1] - R) < 1e-6 && Math.abs(pr[i + 1][1] - R) < 1e-6;
  const nrm = pr.map((_, i) => {                            // profile normals, averaged on the round parts
    const a = pr[Math.max(0, i - 1)], b = pr[Math.min(pr.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l].map((v) => -v);
  });
  let row = 0;
  for (let i = 0; i + 1 < pr.length; i++) {
    const rib = isRib(i), smooth = !rib && i < 8 || !rib && i > pr.length - 10;
    if (rib) row++;
    for (let j = 0; j < N; j++) {
      const at = (q: number, jj: number) => {
        const cut = p.blocks && rib && (jj + (row % 2)) % 3 === 0 ? p.deep * k * 0.9 : 0, a = (jj / N) * TAU;
        return [pr[q][0], (pr[q][1] - cut) * Math.cos(a), (pr[q][1] - cut) * Math.sin(a)];
      };
      const P = [at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)];
      const n = (q: number, jj: number) => { const a = (jj / N) * TAU; return [nrm[q][0], nrm[q][1] * Math.cos(a), nrm[q][1] * Math.sin(a)]; };
      if (smooth) s.quad(P, [n(i, j), n(i, j + 1), n(i + 1, j + 1), n(i + 1, j)]);
      else if (rib && !p.blocks) { const m = (jj: number) => { const a = (jj / N) * TAU; return [0, Math.cos(a), Math.sin(a)]; }; s.quad(P, [m(j), m(j + 1), m(j + 1), m(j)]); }
      else s.quad(P);
    }
  }
  return s.geometry();
}

const marks = new Map<string, THREE.MeshStandardMaterial>();
/** the sidewall print: raised letters or a compound line, on a ring facing +z */
function markMaterial(kind: 'letters' | 'line', color: string): THREE.MeshStandardMaterial {
  const key = kind + color;
  let m = marks.get(key);
  if (m) return m;
  const cv = document.createElement('canvas'); cv.width = cv.height = kind === 'letters' ? 1024 : 256;
  const c = cv.getContext('2d')!, R = cv.width / 2;
  c.fillStyle = c.strokeStyle = color;
  if (kind === 'line') { c.lineWidth = R * 0.035; c.beginPath(); c.arc(R, R, R * 0.86, 0, TAU); c.stroke(); }
  else {
    c.font = `900 italic ${R * 0.15}px Arial, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const [text, at] of [['OPEN GRID', -Math.PI / 2], ['APEX R', Math.PI / 2]] as [string, number][]) {
      const step = 0.135;
      [...text].forEach((ch, i) => { const a = at + (i - (text.length - 1) / 2) * step; c.save(); c.translate(R + Math.cos(a) * R * 0.84, R + Math.sin(a) * R * 0.84); c.rotate(a + Math.PI / 2); c.fillText(ch, 0, 0); c.restore(); });
    }
  }
  const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  m = new THREE.MeshStandardMaterial({ name: 'tyre_mark', map, transparent: true, alphaTest: 0.35, roughness: 0.75, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  marks.set(key, m);
  return m;
}

export function buildTyre(R: number, r: number, W: number, k: number, side: 1 | -1, p: TyreP, rubber: THREE.Material): THREE.Group {
  const g = new THREE.Group(), body = new THREE.Mesh(tyreGeometry(R, r, W, k, p), rubber);
  body.name = 'wheel_tyre_custom';
  g.add(body);
  if (p.mark) {
    // a shallow cone over the sidewall, so the print follows its slope from the bulge to the shoulder
    const H = R - r, w = (W / 2) * (1 + p.bulge), xt = w + ((W * p.tread) / 2 - w) * 0.35, r0 = r + H * 0.46, r1 = r + H * 0.72, s = new Soup(), N = 48, e = 0.0012 * k;
    for (let j = 0; j < N; j++) {
      const f = (rad: number, x: number, jj: number) => { const a = (jj / N) * TAU; return [side * (x + e), rad * Math.cos(a), rad * Math.sin(a)]; };
      const P = [f(r0, w, j), f(r1, xt, j), f(r1, xt, j + 1), f(r0, w, j + 1)];
      s.quad(side > 0 ? P : [P[3], P[2], P[1], P[0]]);
    }
    const geo = s.geometry(), pos = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i), z = pos.getZ(i), rad = Math.hypot(y, z), q = 0.5 * (rad > (r0 + r1) / 2 ? 0.97 : 0.71);
      uv.setXY(i, 0.5 - side * (z / rad) * q, 0.5 + (y / rad) * q);
    }
    const mk = new THREE.Mesh(geo, markMaterial(p.mark.kind, p.mark.color));
    mk.name = 'wheel_tyre_mark';
    g.add(mk);
  }
  return g;
}

// ---- exhaust tips -----------------------------------------------------------------------------------------------------
export interface Nozzle { x: number; y: number; z: number; r: number }
export interface TipP { layout: 'stock' | 'centre' | 'quad' | 'trident' | 'single' | 'side' | 'sky'; shape: 'round' | 'oval' | 'square' | 'hex'; r: number; twin?: boolean; slash?: number }
export const TIPS_FIT: Record<string, TipP> = {
  'tip-round':   { layout: 'stock', shape: 'round', r: 0.050 },
  'tip-twin':    { layout: 'stock', shape: 'round', r: 0.042, twin: true },
  'tip-slash':   { layout: 'stock', shape: 'round', r: 0.054, slash: 0.5 },
  'tip-oval':    { layout: 'stock', shape: 'oval', r: 0.044 },
  'tip-square':  { layout: 'stock', shape: 'square', r: 0.050 },
  'tip-hex':     { layout: 'stock', shape: 'hex', r: 0.052 },
  'tip-cannon':  { layout: 'single', shape: 'round', r: 0.074 },
  'tip-centre':  { layout: 'centre', shape: 'round', r: 0.056 },
  'tip-trident': { layout: 'trident', shape: 'round', r: 0.046 },
  'tip-quad':    { layout: 'quad', shape: 'round', r: 0.046, slash: 0.2 },
  'tip-side':    { layout: 'side', shape: 'oval', r: 0.040, slash: 0.4 },
  'tip-sky':     { layout: 'sky', shape: 'round', r: 0.036, slash: 0.6 },
};

/** Where a design's pipes end on this car. `stock` = the car's own tailpipes; rearZ(x, y) = the tail's surface there. */
export function tipNozzles(p: TipP, stock: Nozzle[], fit: BodyFit, rearZ: (x: number, y: number) => number): Nozzle[] {
  const y0 = stock.length ? stock.reduce((a, n) => a + n.y, 0) / stock.length : fit.ground + 0.3;
  const at = (x: number, y = y0): Nozzle => ({ x, y, z: rearZ(x, y) - 0.02, r: p.r });
  const wide = Math.min(0.62, Math.max(...stock.map((n) => Math.abs(n.x)), 0.42));
  switch (p.layout) {
    case 'centre': return [at(-p.r * 1.25), at(p.r * 1.25)];
    case 'trident': return [at(-p.r * 2.3), at(0, y0 + 0.012), at(p.r * 2.3)];
    case 'quad': return [-1, 1].flatMap((s) => [at(s * (wide + p.r * 1.2)), at(s * (wide - p.r * 1.2))]);
    case 'single': return [at(-wide)];
    case 'side': {
      const zr = Math.min(...fit.wheels.map((w) => w.z)), z = zr + (fit.wheels[0]?.r ?? 0.33) + 0.16, y = fit.ground + 0.17;
      return ([-1, 1] as const).map((s) => ({ x: s * (fit.bodySideAt(y + 0.08, z, s) + 0.012), y, z, r: p.r }));
    }
    case 'sky': return [-1, 1].flatMap((s) => [0, 1].map((i) => { const x = s * (wide - i * p.r * 2.6), n = at(x); return { ...n, y: n.y + 0.95 + i * 0.12, z: n.z - 0.42 - i * 0.05 }; }));
    default: {
      const uniq = stock.length ? stock : [at(-0.5), at(0.5)];
      return uniq.flatMap((n) => { const r = Math.max(p.r, n.r * 1.08), q = { ...n, z: n.z - 0.03, r }; return p.twin ? [{ ...q, x: n.x - r * 1.12 }, { ...q, x: n.x + r * 1.12 }] : [q]; });
    }
  }
}

export function buildTips(p: TipP, noz: Nozzle[], stock: Nozzle[], metal: THREE.Material, bore: THREE.Material): THREE.Group {
  const g = new THREE.Group(), s = new Soup(), d = new Soup(), n = p.shape === 'hex' ? 6 : 28;
  const ring = (r: number, z: number, cut: number) => Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * TAU + (p.shape === 'hex' ? Math.PI / 6 : 0), c = Math.cos(a), q = Math.sin(a);
    const e = p.shape === 'square' ? 0.55 : 1, f = (v: number) => Math.sign(v) * Math.abs(v) ** e;
    const x = r * f(c) * (p.shape === 'oval' ? 1.45 : 1), y = r * f(q) * (p.shape === 'square' ? 0.82 : 1);
    return [x, y, z + cut * (p.slash ?? 0) * y];              // slash cut: the lower lip ends further back
  });
  const skin = (to: Soup, A: number[][], B: number[][], o: Nozzle, flat: boolean, M?: THREE.Matrix4) => {
    const v = new THREE.Vector3(), put = (q: number[]) => { v.set(q[0], q[1], q[2]); if (M) v.applyMatrix4(M); return [v.x + o.x, v.y + o.y, v.z + o.z]; };
    for (let i = 0; i < n; i++) {
      const P = [A[i], A[i + 1], B[i + 1], B[i]].map(put);
      if (flat) { to.quad(P); continue; }
      const nn = (k: number, sgn: number) => { const c = put([0, 0, A[k][2]]), t = put(A[k]), l = Math.hypot(t[0] - c[0], t[1] - c[1], t[2] - c[2]) || 1; return [(sgn * (t[0] - c[0])) / l, (sgn * (t[1] - c[1])) / l, (sgn * (t[2] - c[2])) / l]; };
      const sgn = Math.hypot(A[0][0], A[0][1]) >= Math.hypot(B[0][0], B[0][1]) - 1e-6 && A[0][2] > B[0][2] ? 1 : -1;
      to.quad(P, [nn(i, sgn), nn(i + 1, sgn), nn(i + 1, sgn), nn(i, sgn)]);
    }
  };
  for (const o of noz) {
    const len = p.layout === 'side' ? 0.34 : 0.15, r = o.r;
    const M = p.layout === 'sky' ? new THREE.Matrix4().makeRotationX(0.95) : p.layout === 'side' ? new THREE.Matrix4().makeRotationY(o.x > 0 ? -0.16 : 0.16) : undefined;
    const L = p.layout === 'sky' ? 1.12 : len;
    skin(s, ring(r * 0.97, L, 0), ring(r, 0.008, 1), o, n === 6, M);                 // outside
    skin(s, ring(r, 0.008, 1), ring(r * 0.95, 0, 1), o, true, M);                      // rolled lip
    skin(s, ring(r * 0.95, 0, 1), ring(r * 0.86, 0.006, 1), o, true, M);
    skin(d, ring(r * 0.86, 0.006, 1), ring(r * 0.80, 0.11, 0), o, true, M);           // bore
    skin(d, ring(r * 0.80, 0.11, 0), ring(1e-4, 0.11, 0), o, true, M);
  }
  if (p.layout !== 'stock') for (const o of stock) {                                   // the openings the stock pipes leave get a blanking plate
    const z = o.z - 0.014, R = o.r * 1.25, N = 20;
    for (let i = 0; i < N; i++) { const a = (i / N) * TAU, b = ((i + 1) / N) * TAU; d.quad([[o.x, o.y, z], [o.x + R * Math.cos(b), o.y + R * Math.sin(b), z], [o.x + R * Math.cos(a), o.y + R * Math.sin(a), z], [o.x, o.y, z]]); }
  }
  const m = new THREE.Mesh(s.geometry(), metal), b = new THREE.Mesh(d.geometry(), bore);
  m.name = 'exhaust_tips_custom'; b.name = 'exhaust_bore_custom';
  g.add(m, b);
  return g;
}

// ---- pressed panels ---------------------------------------------------------------------------------------------------
/**
 * The car's own panel (`stock`), refined to edges of at most `edge` m and moved by `move` (model space). Normals follow
 * the deformation (its Jacobian on the panel's own normals), so a smooth panel stays smooth whether or not its triangles
 * share vertices. Neighbouring triangles split alike (the rule looks at one edge), so no cracks open.
 */
export function pressed(model: THREE.Object3D, stock: THREE.Object3D, mat: THREE.Material | null, move: (p: THREE.Vector3) => void, edge = 0.055): THREE.Group {
  model.updateMatrixWorld(true);
  const out = new THREE.Group(), inv = new THREE.Matrix4().copy(model.matrixWorld).invert(), m4 = new THREE.Matrix4(), n3 = new THREE.Matrix3();
  stock.traverse((o) => {
    const m = o as THREE.Mesh, src = m.isMesh ? m.geometry : null;
    if (!src?.attributes.position || /liner|card|shell|safety/.test(m.name)) return;
    m4.multiplyMatrices(inv, m.matrixWorld); n3.getNormalMatrix(m4);
    const pa = src.attributes.position, na = src.attributes.normal, ua = src.attributes.uv, idx = src.index, flip = m4.determinant() < 0;
    const v = new THREE.Vector3(), V: number[][] = [];
    for (let i = 0; i < pa.count; i++) {
      v.fromBufferAttribute(pa, i).applyMatrix4(m4); const q = [v.x, v.y, v.z];
      if (na) v.fromBufferAttribute(na, i).applyMatrix3(n3).normalize(); else v.set(0, 1, 0);
      q.push(v.x, v.y, v.z, ua ? ua.getX(i) : 0, ua ? ua.getY(i) : 0); V.push(q);
    }
    let T: number[][] = [];
    const cnt = idx ? idx.count : pa.count, ix = (i: number) => (idx ? idx.getX(i) : i);
    for (let t = 0; t + 2 < cnt; t += 3) T.push(flip ? [ix(t), ix(t + 2), ix(t + 1)] : [ix(t), ix(t + 1), ix(t + 2)]);
    const e2 = edge * edge, long = (a: number, b: number) => (V[a][0] - V[b][0]) ** 2 + (V[a][1] - V[b][1]) ** 2 + (V[a][2] - V[b][2]) ** 2 > e2;
    const half = (a: number, b: number) => { const q = V[a].map((x, i) => (x + V[b][i]) / 2), l = Math.hypot(q[3], q[4], q[5]) || 1; q[3] /= l; q[4] /= l; q[5] /= l; V.push(q); return V.length - 1; };
    for (let pass = 0; pass < 5; pass++) {
      const nx: number[][] = []; let split = false;
      for (const [a, b, c] of T) {
        const L = [long(a, b), long(b, c), long(c, a)], k = +L[0] + +L[1] + +L[2];
        if (!k) { nx.push([a, b, c]); continue; }
        split = true;
        if (k === 3) { const d = half(a, b), e = half(b, c), f = half(c, a); nx.push([a, d, f], [d, b, e], [f, e, c], [d, e, f]); continue; }
        const r = k === 1 ? L.indexOf(true) : (L.indexOf(false) + 1) % 3, [p, q, s] = [[a, b, c], [b, c, a], [c, a, b]][r];
        const d = half(p, q);
        if (k === 1) nx.push([p, d, s], [d, q, s]);
        else { const e = half(q, s); nx.push([d, q, e], [p, d, e], [p, e, s]); }
      }
      T = nx;
      if (!split || T.length > 60000) break;
    }
    const n = T.length * 3, P = new Float32Array(n * 3), N = new Float32Array(n * 3), U = new Float32Array(n * 2);
    const memo = new Array<number[] | undefined>(V.length), h = 0.002, a = new THREE.Vector3(), t1 = new THREE.Vector3(), t2 = new THREE.Vector3(), nn = new THREE.Vector3(), q0 = new THREE.Vector3();
    const calc = (i: number) => {
      const q = V[i]; nn.set(q[3], q[4], q[5]);
      t1.set(Math.abs(nn.y) < 0.9 ? 0 : 1, Math.abs(nn.y) < 0.9 ? 1 : 0, 0).cross(nn).normalize(); t2.crossVectors(nn, t1);
      q0.set(q[0], q[1], q[2]); move(q0);
      const d1 = a.set(q[0], q[1], q[2]).addScaledVector(t1, h); move(d1); t1.copy(d1).sub(q0);
      const d2 = a.set(q[0], q[1], q[2]).addScaledVector(t2, h); move(d2); t2.copy(d2).sub(q0);
      t1.cross(t2).normalize();
      return (memo[i] = [q0.x, q0.y, q0.z, t1.x, t1.y, t1.z]);
    };
    T.forEach((tri, k) => tri.forEach((i, j) => {
      const r = memo[i] ?? calc(i), w = k * 3 + j;
      P.set(r.slice(0, 3), w * 3); N.set(r.slice(3, 6), w * 3); U[w * 2] = V[i][6]; U[w * 2 + 1] = V[i][7];
    }));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(N, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(U, 2));
    // the paint becomes the new material; trim, handles and glass on the panel keep theirs
    const own = m.material as THREE.Material, c = new THREE.Mesh(geo, mat && /^paint|^body|carpaint/i.test(own.name) ? mat : own);
    c.name = m.name + '_fit';
    out.add(c);
  });
  return out;
}

export interface PanelP { skin: 'body' | 'carbon' | 'black'; wide?: number; scoop?: number; blade?: number; duck?: number; vents?: number; bubble?: number; add?: 'race' | 'scoop' | 'fins' | 'none' }
export const DOORS_FIT: Record<string, PanelP> = {
  'door-carbon': { skin: 'carbon' }, 'door-scoop': { skin: 'body', scoop: 0.040 }, 'door-blade': { skin: 'body', blade: 0.030 },
  'door-wide': { skin: 'body', wide: 0.050 }, 'door-gt': { skin: 'carbon', wide: 0.038, scoop: 0.045 }, 'door-race': { skin: 'carbon', blade: 0.012, add: 'race' }, 'door-black': { skin: 'black' },
};
export const TRUNKS_FIT: Record<string, PanelP> = {
  'boot-carbon': { skin: 'carbon' }, 'boot-lip': { skin: 'body', duck: 0.022 }, 'boot-duck': { skin: 'body', duck: 0.052 }, 'boot-duck-carbon': { skin: 'carbon', duck: 0.060 },
  'boot-louvre': { skin: 'body', vents: 0.012 }, 'boot-black': { skin: 'black' },
};
export const ROOFS_FIT: Record<string, PanelP> = {
  'roof-carbon': { skin: 'carbon' }, 'roof-black': { skin: 'black' }, 'roof-bubble': { skin: 'body', bubble: 0.026 }, 'roof-scoop': { skin: 'body', add: 'scoop' }, 'roof-fins': { skin: 'body', add: 'fins' }, 'roof-rally': { skin: 'carbon', add: 'scoop' },
};

/** Displacement of a door (side +1 left): box = the door's own extent, pin = 0 on its shut lines. */
export function doorMove(p: PanelP, b: THREE.Box3, side: 1 | -1, belt: number, pin: (v: THREE.Vector3) => number) {
  const L = b.max.z - b.min.z, H = Math.max(0.2, belt - b.min.y);
  return (v: THREE.Vector3) => {
    const u = (v.z - b.min.z) / L, w = (v.y - b.min.y) / H, k = pin(v);          // u: 0 rear .. 1 front, w: 0 sill .. 1 belt line
    let d = 0;
    if (p.wide) d += p.wide * (1 - sm(0.25, 0.85, w));
    if (p.scoop) d -= p.scoop * band(0.42, 0.80, 0.13, w) * (1 - sm(0.12, 0.72, u));   // deepens towards the rear arch, like an intake
    if (p.blade) d += p.blade * band(0.16, 0.42, 0.12, w - 0.10 * (1 - u));
    v.x += side * (d * k + 0.0015 * k);
  };
}
export function trunkMove(p: PanelP, b: THREE.Box3, pin: (v: THREE.Vector3) => number) {
  const L = b.max.z - b.min.z;
  return (v: THREE.Vector3) => {
    const u = (b.max.z - v.z) / L, k = pin(v), hw = Math.max(0.2, b.max.x);       // u: 0 at the hinge .. 1 at the tail
    if (p.duck) { const e = sm(0.42, 0.86, u) * (1 - 0.35 * sm(0.55, 1, Math.abs(v.x) / hw)) * Math.min(1, k * 1.8); v.y += p.duck * e; v.z -= p.duck * 0.45 * e; }
    if (p.vents) v.y += p.vents * k * band(-0.7, 0.7, 0.12, v.x / hw) * band(0.12, 0.88, 0.1, u) * Math.sin(u * L * 90) ** 2;
    v.y += 0.0015 * k;
  };
}
export function roofMove(p: PanelP, b: THREE.Box3, pin: (v: THREE.Vector3) => number) {
  const L = b.max.z - b.min.z, hw = Math.max(0.2, b.max.x);
  return (v: THREE.Vector3) => {
    const k = pin(v), u = (v.z - b.min.z) / L, x = Math.abs(v.x) / hw;
    if (p.bubble) v.y += p.bubble * k * Math.exp(-(((x - 0.52) / 0.3) ** 2)) * band(0, 1, 0.35, u);
    v.y += 0.0015 * k;
  };
}

/** Bolt-on hardware of a panel: race pins and pull strap, a rally roof scoop, a row of vortex fins. */
export function panelAdd(kind: PanelP['add'], b: THREE.Box3, side: 0 | 1 | -1, belt: number, surf: (a: number, z: number) => number, mat: THREE.Material, red: THREE.Material): THREE.Object3D[] {
  const s = new Soup(), r = new Soup(), L = b.max.z - b.min.z;
  if (kind === 'race' && side) {
    const H = belt - b.min.y;
    for (const [u, w] of [[0.08, 0.2], [0.08, 0.82], [0.92, 0.2], [0.92, 0.82]]) { const y = b.min.y + w * H, z = b.min.z + u * L, x = side * surf(y, z); s.box(x + side * 0.004, y, z, 0.010, 0.030, 0.030); r.box(x + side * 0.011, y, z, 0.006, 0.010, 0.026); }
    const y = b.min.y + 0.72 * H, z = b.min.z + 0.16 * L; r.box(side * (surf(y, z) + 0.012), y, z, 0.006, 0.022, 0.13);
  } else if (kind === 'scoop') {
    const w = 0.17, z1 = b.max.z - 0.14 * L, z0 = z1 - Math.min(0.42, L * 0.5), y1 = surf(0, z1), y0 = surf(0, z0), h = 0.085, N = 8;
    const P = (x: number, t: number, top: boolean) => { const z = z1 + (z0 - z1) * t, y = surf(0, z); return [x, top ? y + h * (1 - t ** 2.2) + 0.002 : y - 0.012, z]; };
    for (let i = 0; i < N; i++) {
      const a = i / N, c = (i + 1) / N, wa = w * (1 - 0.25 * a), wc = w * (1 - 0.25 * c);
      s.quad([P(-wa, a, true), P(wa, a, true), P(wc, c, true), P(-wc, c, true)]);
      s.quad([P(wa, a, false), P(wc, c, false), P(wc, c, true), P(wa, a, true)]); s.quad([P(-wa, a, true), P(-wc, c, true), P(-wc, c, false), P(-wa, a, false)]);
    }
    r.quad([[-w * 0.93, y1 - 0.01, z1 - 0.012], [w * 0.93, y1 - 0.01, z1 - 0.012], [w * 0.93, y1 + h * 0.86, z1 - 0.012], [-w * 0.93, y1 + h * 0.86, z1 - 0.012]]);
    s.box(0, y1 + h * 0.45, z1 - 0.02, 0.012, h * 0.9, 0.05); void y0;
  } else if (kind === 'fins') {
    const z = b.min.z + 0.07 * L, n = 9, hw = b.max.x * 0.78;
    for (let i = 0; i < n; i++) {
      const x = -hw + (2 * hw * i) / (n - 1), y = surf(x, z), t = 0.0025, l = 0.075, h = 0.026;
      s.quad([[x + t, y - 0.004, z + l], [x + t, y - 0.004, z - 0.01], [x + t, y + h, z - 0.01], [x + t, y - 0.002, z + l]]); s.quad([[x - t, y - 0.002, z + l], [x - t, y + h, z - 0.01], [x - t, y - 0.004, z - 0.01], [x - t, y - 0.004, z + l]]);
      s.quad([[x - t, y - 0.004, z - 0.01], [x - t, y + h, z - 0.01], [x + t, y + h, z - 0.01], [x + t, y - 0.004, z - 0.01]]); s.quad([[x - t, y - 0.002, z + l], [x + t, y - 0.002, z + l], [x + t, y + h, z - 0.01], [x - t, y + h, z - 0.01]]);
    }
  }
  const out: THREE.Object3D[] = [];
  if (s.pos.length) { const m = new THREE.Mesh(s.geometry(), mat); m.name = `panel_${kind}`; out.push(m); }
  if (r.pos.length) { const m = new THREE.Mesh(r.geometry(), red); m.name = `panel_${kind}_detail`; out.push(m); }
  return out;
}

// ---- canards ----------------------------------------------------------------------------------------------------------
export const CANARDS_FIT: Record<string, { rows: number; chord: number; rise: number; plate?: boolean }> = {
  'canard-single': { rows: 1, chord: 0.075, rise: 0.07 }, 'canard-double': { rows: 2, chord: 0.085, rise: 0.08 }, 'canard-gt': { rows: 2, chord: 0.12, rise: 0.12, plate: true }, 'canard-triple': { rows: 3, chord: 0.07, rise: 0.09, plate: true },
};
/** Dive planes along the front bumper's corners, from the arch forward, rising towards the wheel. */
export function buildCanards(fit: BodyFit, p: { rows: number; chord: number; rise: number; plate?: boolean }, mat: THREE.Material): THREE.Mesh {
  const s = new Soup(), zf = Math.max(...fit.wheels.map((w) => w.z)), r = fit.wheels[0]?.r ?? 0.33, z0 = zf + r * 1.22, z1 = Math.min(z0 + 0.36, fit.box.max.z - 0.16), N = 8, t = 0.0035;
  for (const side of [1, -1] as const) for (let k = 0; k < p.rows; k++) {
    const y0 = fit.ground + 0.24 + k * 0.12, len = 1 - k * 0.14, R: number[][][] = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N, z = z0 + (z1 - z0) * u * len, y = y0 + p.rise * (1 - u) ** 1.6, x = fit.bodySideAt(y, z, side), c = p.chord * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, 0.12 + (1 - u) * 0.75)));
      R.push([[side * (x - 0.02), y, z], [side * (x + c), y + 0.006, z - 0.02]]);
    }
    const up = (q: number[], d: number) => [q[0], q[1] + d, q[2]];
    for (let i = 0; i < N; i++) {
      const [a, b] = R[i], [d, c] = R[i + 1], T = [up(a, t), up(b, t), up(c, t), up(d, t)], B = [d, c, b, a].map((q) => up(q, -t)), E = [up(b, -t), up(c, -t), up(c, t), up(b, t)];
      const f = (Q: number[][]) => s.quad(side > 0 ? [Q[3], Q[2], Q[1], Q[0]] : Q);
      f([T[3], T[2], T[1], T[0]]); f([B[3], B[2], B[1], B[0]]); f([E[3], E[2], E[1], E[0]]);
    }
    const [a, b] = R[0]; { const Q = [up(a, -t), up(b, -t), up(b, t), up(a, t)]; s.quad(Q); s.quad([...Q].reverse()); }
    if (p.plate) { const [, q] = R[1]; s.box(q[0], q[1] + 0.012, q[2] + 0.02, 0.005, 0.055, 0.13); }
  }
  const m = new THREE.Mesh(s.geometry(), mat); m.name = 'canard_set';
  return m;
}

// ---- door hinges ------------------------------------------------------------------------------------------------------
export type HingeStyle = 'stock' | 'normal' | 'scissor' | 'butterfly' | 'gullwing' | 'suicide' | 'slide';
const q1 = new THREE.Quaternion(), e1 = new THREE.Euler(), off = new THREE.Vector3();
/**
 * Pose a door pivot (it sits at the front shut line, `rest`) for an opening fraction. side +1 = left (+x). Gullwing,
 * suicide and sliding doors turn about another edge: the pivot moves so that edge stays put.
 */
export function poseDoor(pivot: THREE.Object3D, rest: THREE.Vector3, box: THREE.Box3, side: 1 | -1, style: HingeStyle, f: number) {
  let hx = rest.x, hy = rest.y, hz = rest.z, slide = 0;
  if (style === 'scissor') { e1.set(f * 1.25, -side * f * 0.10, 0, 'YXZ'); hy = box.min.y + (box.max.y - box.min.y) * 0.45; }
  else if (style === 'butterfly') e1.set(f * 0.82, -side * f * 0.28, -side * f * 0.20, 'YXZ');
  else if (style === 'gullwing') { e1.set(0, 0, side * f * 1.30, 'XYZ'); hy = box.max.y; hx = side * Math.min(Math.abs(box.min.x), Math.abs(box.max.x)); hz = (box.min.z + box.max.z) / 2; }
  else if (style === 'suicide') { e1.set(0, side * f * 1.06, 0, 'XYZ'); hz = box.min.z + 0.032; }
  else if (style === 'slide') { e1.set(0, 0, 0, 'XYZ'); slide = f; }
  else e1.set(0, -side * f * 1.06, 0, 'XYZ');
  q1.setFromEuler(e1);
  off.set(rest.x - hx, rest.y - hy, rest.z - hz).applyQuaternion(q1);
  pivot.quaternion.copy(q1);
  pivot.position.set(hx + off.x + side * 0.11 * sm(0, 0.25, slide), hy + off.y, hz + off.z - slide * (box.max.z - box.min.z) * 0.82);
  pivot.updateMatrix();
}
