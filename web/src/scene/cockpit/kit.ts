// Geometry kit for everything inside the car. Parts are made from a few shapes (sweeps, lofts, rounded boxes, discs) and
// collected per material, so a whole cabin ends up as a handful of meshes. Small plastic and metal parts share ONE
// material: their colour, metalness and roughness are vertex data.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export type V3 = [number, number, number];
export type Slot = 'multi' | 'soft' | 'top' | 'soft2' | 'grip' | 'trim' | 'carpet' | 'glow' | 'lining';
/** colour, metalness, roughness of a 'multi' part */
export type Fin = [number, number, number];
export const FIN = {
  plastic: [0x17181b, 0, 0.62] as Fin, black: [0x0a0b0d, 0, 0.42] as Fin, gloss: [0x08090b, 0.1, 0.12] as Fin, rubber: [0x101113, 0, 0.9] as Fin,
  alu: [0xb4b8be, 1, 0.34] as Fin, chrome: [0xdfe3e8, 1, 0.1] as Fin, steel: [0x7c8086, 1, 0.42] as Fin, dark: [0x33363b, 0.9, 0.38] as Fin,
  red: [0xc0160f, 0, 0.4] as Fin, yellow: [0xe6b800, 0, 0.45] as Fin, blue: [0x1f5fe0, 0, 0.4] as Fin, green: [0x1f9d55, 0, 0.4] as Fin, white: [0xe9e9e4, 0, 0.5] as Fin, orange: [0xff6a00, 0, 0.4] as Fin,
};
const v = (p: V3) => new THREE.Vector3(p[0], p[1], p[2]);

/** Rows of points to a surface. `wrap` closes each row on itself, `loop` joins the last row to the first. uv in metres. */
export function loft(rows: V3[][], wrap = false, loop = false, caps = false): THREE.BufferGeometry {
  const R = rows.length, C = rows[0].length, W = wrap ? C + 1 : C, H = loop ? R + 1 : R, pos: number[] = [], uv: number[] = [], ix: number[] = [];
  let along = 0;
  for (let i = 0; i < H; i++) {
    const row = rows[i % R], prev = rows[(i + R - 1) % R]; if (i) along += Math.hypot(row[0][0] - prev[0][0], row[0][1] - prev[0][1], row[0][2] - prev[0][2]);
    let a = 0;
    for (let j = 0; j < W; j++) { const p = row[j % C], q = row[(j + C - 1) % C]; if (j) a += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); pos.push(...p); uv.push(a, along); }
  }
  for (let i = 0; i < H - 1; i++) for (let j = 0; j < W - 1; j++) { const a = i * W + j, b = a + 1, c = a + W, d = c + 1; ix.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix); g.computeVertexNormals();
  // the seam of a closed surface: both copies of a point get the same normal
  const n = g.attributes.normal, mean = (a: number, b: number) => { const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b), l = Math.hypot(x, y, z) || 1; n.setXYZ(a, x / l, y / l, z / l); n.setXYZ(b, x / l, y / l, z / l); };
  if (wrap) for (let i = 0; i < H; i++) mean(i * W, i * W + C);
  if (loop) for (let j = 0; j < W; j++) mean(j, R * W + j);
  if (!caps) return g;
  const out = [g];
  for (const [row, flip] of [[rows[0], false], [rows[R - 1], true]] as [V3[], boolean][]) {
    const c = row.reduce((s, p) => [s[0] + p[0] / C, s[1] + p[1] / C, s[2] + p[2] / C] as V3, [0, 0, 0] as V3), pp: number[] = [], uu: number[] = [];
    for (let j = 0; j < C; j++) { const a = row[j], b = row[(j + 1) % C]; for (const p of flip ? [c, b, a] : [c, a, b]) { pp.push(...p); uu.push(p[0], p[1] + p[2]); } }
    const k = new THREE.BufferGeometry(); k.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3)); k.setAttribute('uv', new THREE.Float32BufferAttribute(uu, 2)); k.computeVertexNormals(); out.push(k);
  }
  return join(out);
}

/** a section (in the plane across the path) carried along a path */
export function sweep(path: V3[], section: (t: number, i: number) => [number, number][], o: { loop?: boolean; caps?: boolean; up?: V3 } = {}): THREE.BufferGeometry {
  const N = path.length, up = v(o.up ?? [0, 0, 1]), t = new THREE.Vector3(), x = new THREE.Vector3(), y = new THREE.Vector3(), rows: V3[][] = [];
  for (let i = 0; i < N; i++) {
    const a = v(path[o.loop ? (i + N - 1) % N : Math.max(0, i - 1)]), b = v(path[o.loop ? (i + 1) % N : Math.min(N - 1, i + 1)]); t.subVectors(b, a).normalize();
    x.crossVectors(up, t); if (x.lengthSq() < 1e-5) x.crossVectors(Math.abs(t.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), t); x.normalize(); y.crossVectors(t, x);
    rows.push(section(N > 1 ? i / (N - 1) : 0, i).map(([p, q]) => [path[i][0] + x.x * p + y.x * q, path[i][1] + x.y * p + y.y * q, path[i][2] + x.z * p + y.z * q] as V3));
  }
  return outward(loft(rows, true, !!o.loop, !o.loop && o.caps !== false));
}
export const ring = (rx: number, ry = rx, n = 10): [number, number][] => Array.from({ length: n }, (_, i) => [Math.cos((i / n) * Math.PI * 2) * rx, Math.sin((i / n) * Math.PI * 2) * ry]);
export const tube = (path: V3[], r: number, n = 10) => sweep(path, () => ring(r, r, n));
export function curve(pts: V3[], n: number): V3[] { return new THREE.CatmullRomCurve3(pts.map(v), false, 'centripetal').getPoints(n).map((p) => [p.x, p.y, p.z] as V3); }

/** flips a closed surface whose faces look inward (signed volume) */
export function outward(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = g.attributes.position, ix = g.index, n = ix ? ix.count : p.count, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(); let vol = 0;
  for (let i = 0; i < n; i += 3) { a.fromBufferAttribute(p, ix ? ix.getX(i) : i); b.fromBufferAttribute(p, ix ? ix.getX(i + 1) : i + 1); c.fromBufferAttribute(p, ix ? ix.getX(i + 2) : i + 2); vol += a.dot(b.cross(c)); }
  return vol < 0 ? flip(g) : g;
}
export function flip(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const x = g.index; for (let i = 0; i < x.count; i += 3) { const t = x.getX(i + 1); x.setX(i + 1, x.getX(i + 2)); x.setX(i + 2, t); } }
  else for (const k of Object.keys(g.attributes)) { const t = g.attributes[k]; for (let i = 0; i < t.count; i += 3) for (let c = 0; c < t.itemSize; c++) { const q = t.getComponent(i + 1, c); t.setComponent(i + 1, c, t.getComponent(i + 2, c)); t.setComponent(i + 2, c, q); } }
  const n = g.attributes.normal; if (n) for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  return g;
}
export const join = (list: THREE.BufferGeometry[]) => mergeGeometries(list.map((g) => { const k = g.index ? g.toNonIndexed() : g; for (const a of Object.keys(k.attributes)) if (!['position', 'normal', 'uv'].includes(a)) k.deleteAttribute(a); return k; }))!;

/** a plate: a 2D outline (with holes) of some thickness, softly bevelled. Lies in xy, front face at z = 0, body behind. */
export function plate(outline: THREE.Shape, thick: number, bevel = Math.min(0.0015, thick * 0.3), segs = 10) {
  const g = new THREE.ExtrudeGeometry(outline, { depth: Math.max(1e-4, thick - 2 * bevel), bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: segs });
  g.translate(0, 0, -thick + bevel); return g;
}
export function rrect(w: number, h: number, r: number, cx = 0, cy = 0, s: THREE.Shape | THREE.Path = new THREE.Shape()) {
  const x = cx - w / 2, y = cy - h / 2; r = Math.min(r, w / 2, h / 2);
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false); s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false); s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s as THREE.Shape;
}
export const rbox = (w: number, h: number, d: number, r = 0.004) => plate(rrect(w, h, r), d, Math.min(r * 0.7, d * 0.3), 4).translate(0, 0, d / 2);
/** a turned part: profile [radius, z] around the z axis */
export function turned(profile: [number, number][], n = 28) { return outward(new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(Math.max(r, 1e-5), z)), n).rotateX(Math.PI / 2)); }
export const disc = (r: number, h: number, n = 28, b = Math.min(0.0012, h * 0.3)) => turned([[0, 0], [r - b, 0], [r, -b], [r, -h + b], [r - b, -h], [0, -h]], n);

/** uv in metres from the side a face looks to, for textured parts that were not swept or lofted */
export function boxUV(g: THREE.BufferGeometry) {
  const k = g.index ? g.toNonIndexed() : g, p = k.attributes.position, n = k.attributes.normal, u = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i += 3) {
    let x = 0, y = 0, z = 0; for (let j = 0; j < 3; j++) { x += Math.abs(n.getX(i + j)); y += Math.abs(n.getY(i + j)); z += Math.abs(n.getZ(i + j)); }
    for (let j = i; j < i + 3; j++) { const a = p.getX(j), b = p.getY(j), c = p.getZ(j); u[j * 2] = x > y && x > z ? c : a; u[j * 2 + 1] = y >= x && y >= z ? c : b; }
  }
  k.setAttribute('uv', new THREE.BufferAttribute(u, 2)); return k;
}

/** Collects parts per material; build() gives one mesh per material. */
export class Kit {
  private at: Partial<Record<Slot, THREE.BufferGeometry[]>> = {};
  private m = new THREE.Matrix4();
  add(slot: Slot, g: THREE.BufferGeometry, o: { fin?: Fin; pos?: V3; rot?: V3; q?: THREE.Quaternion; mat?: THREE.Matrix4 } = {}) {
    const k = g.index ? g.toNonIndexed() : g;
    if (o.pos || o.rot || o.q) k.applyMatrix4(this.m.compose(v(o.pos ?? [0, 0, 0]), o.q ?? new THREE.Quaternion().setFromEuler(new THREE.Euler(...(o.rot ?? [0, 0, 0]))), new THREE.Vector3(1, 1, 1)));
    if (o.mat) k.applyMatrix4(o.mat);
    for (const a of Object.keys(k.attributes)) if (!['position', 'normal', 'uv'].includes(a)) k.deleteAttribute(a);
    if (slot === 'multi') {
      const [hex, met, rough] = o.fin ?? FIN.plastic, c = new THREE.Color(hex), n = k.attributes.position.count, col = new Float32Array(n * 3), mr = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; mr[i * 2] = met; mr[i * 2 + 1] = rough; }
      k.setAttribute('tone', new THREE.BufferAttribute(col, 3)); k.setAttribute('mr', new THREE.BufferAttribute(mr, 2));
    }
    (this.at[slot] ??= []).push(k); return this;
  }
  build(mats: Record<Slot, THREE.Material>, name: string): THREE.Group {
    const G = new THREE.Group(); G.name = name;
    for (const [s, list] of Object.entries(this.at) as [Slot, THREE.BufferGeometry[]][]) {
      const m = new THREE.Mesh(mergeGeometries(list)!, mats[s]); m.name = `wheel_driver_${name}_${s}`;      // 'wheel_driver': never dented
      m.castShadow = false; m.receiveShadow = true; G.add(m);
    }
    this.at = {}; return G;
  }
}
