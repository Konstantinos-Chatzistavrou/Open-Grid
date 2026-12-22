// Seats: one surface carried from the front of the cushion, through the crease, up to the head. Origin at the driver's hip
// point; x left, y up, z forward (the car's axes). Centre panel, bolsters and shell are separate materials.
import * as THREE from 'three/webgpu';
import { FIN, Kit, loft, outward, rbox, ring, sweep, tube, turned, type Slot, type V3 } from './kit';

/** a station along the seat: place (z, y), half width, bolster height, how far the bolsters reach in, padding thickness */
interface St { z: number; y: number; w: number; b: number; in: number; t: number }
export interface SeatP {
  st: St[]; shell: Slot; headrest?: 'pads' | 'open'; slots?: boolean; rails: boolean; wings?: boolean; thickEdge: number;
}
const base = (o: Partial<Record<'cw' | 'cb' | 'bw' | 'bb' | 'sw' | 'sb' | 'hw' | 'hb' | 'top' | 'in' | 't' | 'lean', number>> = {}): St[] => {
  const k = { cw: 0.245, cb: 0.05, bw: 0.235, bb: 0.09, sw: 0.250, sb: 0.07, hw: 0.135, hb: 0.03, top: 0.80, in: 0.60, t: 0.05, lean: 1, ...o }, L = (y: number) => -0.145 - (y + 0.03) * 0.235 * k.lean;
  const all: St[] = [
    { z: 0.455, y: -0.075, w: k.cw * 0.96, b: 0.008, in: k.in, t: k.t * 0.5 }, { z: 0.435, y: -0.030, w: k.cw, b: k.cb * 0.4, in: k.in, t: k.t }, { z: 0.33, y: -0.022, w: k.cw, b: k.cb, in: k.in, t: k.t }, { z: 0.18, y: -0.052, w: k.cw, b: k.cb * 1.15, in: k.in, t: k.t },
    { z: 0.03, y: -0.082, w: k.cw, b: k.cb * 1.2, in: k.in, t: k.t }, { z: -0.07, y: -0.088, w: k.bw + 0.004, b: k.cb * 1.2, in: k.in, t: k.t }, { z: -0.135, y: -0.055, w: k.bw, b: k.bb * 0.9, in: k.in, t: k.t },
    ...[0.05, 0.16, 0.28, 0.40].map((y, i) => ({ z: L(y), y, w: k.bw + (k.sw - k.bw) * (i / 3), b: k.bb + (k.sb - k.bb) * (i / 3), in: k.in, t: k.t })), { z: L(0.50), y: 0.50, w: k.sw, b: k.sb, in: k.in + 0.04, t: k.t },
  ];
  if (k.top > 0.6) all.push({ z: L(0.575), y: 0.575, w: k.sw * 0.86, b: k.sb * 0.7, in: 0.66, t: k.t }, { z: L(0.635), y: 0.635, w: (k.hw + k.sw * 0.5) * 0.62, b: (k.hb + k.sb) * 0.5, in: 0.64, t: k.t }, { z: L(0.70) + 0.005, y: 0.70, w: k.hw, b: k.hb, in: 0.62, t: k.t * 1.15 }, { z: L(0.77) + 0.008, y: Math.min(k.top, 0.77), w: k.hw * 0.95, b: k.hb * 0.9, in: 0.62, t: k.t * 1.15 }, { z: L(k.top), y: k.top + 0.012, w: k.hw * 0.72, b: 0.004, in: 0.62, t: k.t * 0.6 });
  else all.push({ z: L(k.top), y: k.top, w: k.sw * 0.94, b: k.sb * 0.5, in: k.in + 0.04, t: k.t }, { z: L(k.top + 0.025) - 0.01, y: k.top + 0.022, w: k.sw * 0.82, b: 0.003, in: k.in + 0.04, t: k.t * 0.6 });
  return all;
};
export const SEATS_FIT: Record<string, SeatP> = {
  'seat-sport':   { st: base({ top: 0.545, bb: 0.085, cb: 0.05, t: 0.075 }), shell: 'soft', headrest: 'pads', rails: true, thickEdge: 0.03 },
  'seat-bucket':  { st: base({ cb: 0.075, bb: 0.125, sb: 0.085, hw: 0.150, t: 0.032, in: 0.64 }), shell: 'trim', slots: true, rails: true, thickEdge: 0.012 },
  'seat-fia':     { st: base({ cb: 0.105, bb: 0.150, sb: 0.150, hw: 0.200, hb: 0.150, top: 0.82, t: 0.030, in: 0.70 }), shell: 'trim', slots: true, rails: true, wings: true, thickEdge: 0.012 },
  'seat-comfort': { st: base({ top: 0.565, cw: 0.262, bw: 0.258, sw: 0.262, cb: 0.032, bb: 0.055, sb: 0.045, t: 0.10, in: 0.56 }), shell: 'soft', headrest: 'pads', rails: true, thickEdge: 0.045 },
  'seat-classic': { st: base({ top: 0.42, cb: 0.03, bb: 0.05, sb: 0.05, t: 0.07, in: 0.62, lean: 1.1 }), shell: 'soft', rails: true, thickEdge: 0.035 },
  'seat-drift':   { st: base({ cb: 0.085, bb: 0.135, sb: 0.10, hw: 0.165, hb: 0.05, t: 0.040, in: 0.62 }), shell: 'soft2', slots: true, rails: true, thickEdge: 0.014 },
};

const COLS = 13;                                     // points across the front of a seat (odd: one in the middle)
export function seatInto(K: Kit, id: string, at: V3, s = 1) {
  const p = SEATS_FIT[id] ?? SEATS_FIT['seat-sport'], st: St[] = [];
  // finer stations, smoothly between the given ones
  const cr = new THREE.CatmullRomCurve3(p.st.map((q) => new THREE.Vector3(0, q.y, q.z)), false, 'centripetal'), M = (p.st.length - 1) * 3;
  for (let i = 0; i <= M; i++) { const f = i / 3, a = p.st[Math.floor(f)], b = p.st[Math.min(p.st.length - 1, Math.floor(f) + 1)], u = f - Math.floor(f), k = u * u * (3 - 2 * u), c = cr.getPoint(f / (p.st.length - 1)), m = (x: number, y: number) => x + (y - x) * k; st.push({ z: c.z, y: c.y, w: m(a.w, b.w), b: m(a.b, b.b), in: m(a.in, b.in), t: m(a.t, b.t) }); }
  const rows: V3[][] = st.map((q, i) => {
    const a = st[Math.max(0, i - 1)], b = st[Math.min(M, i + 1)], dz = b.z - a.z, dy = b.y - a.y, l = Math.hypot(dz, dy) || 1, nz = dy / l, ny = -dz / l, F: V3[] = [], B: V3[] = [];   // n: towards the driver
    for (let j = 0; j < COLS; j++) {
      const u = (j / (COLS - 1)) * 2 - 1, e = Math.abs(u), r = Math.max(0, (e - q.in) / (1 - q.in)), h = q.b * Math.sin(Math.min(1, r * 1.25) * Math.PI / 2) * (r > 0.8 ? 1 - (r - 0.8) * 1.1 : 1) + 0.006 * (1 - e) * (1 - e), x = u * q.w * (1 + 0.03 * r);
      F.push([x, q.y + ny * h, q.z + nz * h]);
    }
    for (let j = 0; j < 7; j++) { const u = 1 - (j / 6) * 2, e = Math.abs(u), k = p.thickEdge + (q.t - p.thickEdge) * (1 - e * e), h = q.b * Math.max(0, e - 0.72) / 0.28 * 0.85 - k; B.push([u * q.w * 1.03, q.y + ny * h, q.z + nz * h]); }
    return [...F, ...B];
  });
  const g = outward(loft(rows, true, false, true)), pos = g.attributes.position, main = M * (COLS + 7) * 2, T = pos.count / 3, by: Record<string, number[]> = { soft: [], soft2: [], [p.shell]: [] };
  for (let t = 0; t < T; t++) {
    let slot: string = 'soft'; const col = Math.floor((t % ((COLS + 7) * 2)) / 2), row = Math.floor(t / ((COLS + 7) * 2)), q = st[Math.min(M, row)];
    if (t < main) { const u = Math.abs(((col + 0.5) / (COLS - 1)) * 2 - 1); slot = col >= COLS - 1 ? p.shell : u < q.in ? 'soft2' : 'soft'; }
    (by[slot] ??= []).push(t);
  }
  for (const [slot, list] of Object.entries(by)) if (list.length) {
    const h = new THREE.BufferGeometry(); for (const [k, n] of [['position', 3], ['normal', 3], ['uv', 2]] as [string, number][]) { const a = g.attributes[k], o = new Float32Array(list.length * 3 * n); list.forEach((t, i) => { for (let v = 0; v < 3; v++) for (let c = 0; c < n; c++) o[(i * 3 + v) * n + c] = a.getComponent(t * 3 + v, c); }); h.setAttribute(k, new THREE.BufferAttribute(o, n)); }
    K.add(slot as Slot, h.scale(s, s, s), { pos: at });
  }
  const P = (x: number, y: number, z: number): V3 => [at[0] + x * s, at[1] + y * s, at[2] + z * s];
  // piping along both bolster crowns
  for (const e of [-1, 1]) { const c = e < 0 ? 1 : COLS - 2; K.add('multi', tube(rows.slice(4, M - 5).filter((_, i) => i % 2 === 0).map((r) => P(r[c][0], r[c][1] + 0.001, r[c][2])), 0.0022, 5), { fin: FIN.black }); }
  if (p.headrest) { const top = p.st[p.st.length - 1]; for (const e of [-1, 1]) K.add('multi', tube([P(e * 0.055, top.y - 0.03, top.z - 0.02), P(e * 0.055, top.y + 0.10, top.z - 0.035)], 0.006 * s, 8), { fin: FIN.chrome });
    const f: V3[] = [-0.125, -0.115, -0.07, 0, 0.07, 0.115, 0.125].map((x) => P(x, top.y + 0.135, top.z - 0.012 - Math.abs(x) * 0.06)); K.add('soft', sweep(f, (t) => { const k = Math.sqrt(Math.max(0.05, 1 - Math.pow(Math.abs(t * 2 - 1), 5))); return ring(0.044 * k * s, 0.075 * k * s, 16); }, { up: [0, 0, 1] })); }
  if (p.slots) for (const e of [-1, 1]) for (const [y, w, x] of [[0.525, 0.048, 0.092], [0.10, 0.05, 0.165]]) K.add('multi', rbox(w * s, 0.022 * s, 0.014 * s, 0.008), { fin: FIN.gloss, pos: P(e * x, y, -0.139 - (y + 0.03) * 0.235 + 0.012), rot: [0.23, Math.PI * 0, 0] });
  if (p.rails) { for (const e of [-1, 1]) K.add('multi', rbox(0.03 * s, 0.022 * s, 0.46 * s, 0.003), { fin: FIN.dark, pos: P(e * 0.19, -0.185, 0.12) }); K.add('multi', rbox(0.40 * s, 0.05 * s, 0.36 * s, 0.01), { fin: FIN.plastic, pos: P(0, -0.152, 0.12) }); }
}

/** belts: shoulder straps, lap belt and buckle over an empty seat (or the driver) */
export function harnessInto(K: Kit, at: V3, color: number, points: 3 | 6, s = 1) {
  const P = (x: number, y: number, z: number): V3 => [at[0] + x * s, at[1] + y * s, at[2] + z * s], fin: [number, number, number] = [color, 0, 0.75];
  const strap = (pts: V3[], w = 0.024) => K.add('multi', sweep(pts, () => [[-w * s, -0.0012], [w * s, -0.0012], [w * s, 0.0012], [-w * s, 0.0012]], { up: [1, 0, 0] }), { fin });
  const flat = (pts: V3[], w = 0.024) => K.add('multi', loft(pts.map((q) => [[q[0] - w * s, q[1], q[2]], [q[0] + w * s, q[1], q[2]]] as V3[])), { fin });
  if (points === 6) {
    for (const e of [-1, 1]) flat([P(e * 0.09, 0.50, -0.42), P(e * 0.09, 0.545, -0.27), P(e * 0.088, 0.53, -0.20), P(e * 0.075, 0.40, -0.13), P(e * 0.055, 0.22, -0.075), P(e * 0.03, 0.06, -0.02)]);
    for (const e of [-1, 1]) K.add('multi', rbox(0.056 * s, 0.026 * s, 0.006, 0.004), { fin: FIN.dark, pos: P(e * 0.062, 0.28, -0.088), rot: [0.28, 0, 0] });
    for (const e of [-1, 1]) strap([P(e * 0.21, -0.06, -0.10), P(e * 0.17, 0.01, -0.03), P(e * 0.09, 0.04, 0.0), P(e * 0.03, 0.045, 0.005)]);
    flat([P(0, 0.03, 0.0), P(0, -0.02, 0.06), P(0, -0.06, 0.10)]);
    K.add('multi', turned([[0, 0.016], [0.026, 0.015], [0.031, 0.010], [0.031, 0]], 20), { fin: FIN.red, pos: P(0, 0.05, -0.002), rot: [-0.5, 0, 0] }); K.add('multi', rbox(0.05 * s, 0.012, 0.006, 0.004), { fin: FIN.alu, pos: P(0, 0.057, 0.013), rot: [-0.5, 0, 0] });
  } else {
    const e = at[0] >= 0 ? 1 : -1; flat([P(e * 0.24, 0.56, -0.33), P(e * 0.16, 0.50, -0.20), P(e * 0.03, 0.27, -0.09), P(-e * 0.12, 0.08, -0.02), P(-e * 0.19, -0.02, -0.04)]);
    strap([P(e * 0.21, -0.06, -0.08), P(e * 0.13, 0.02, -0.01), P(-e * 0.05, 0.035, 0.0), P(-e * 0.19, -0.02, -0.04)]);
  }
}
