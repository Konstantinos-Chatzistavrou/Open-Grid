// A whole cabin, built to the inside of the car it goes in. tools/pipeline/car_cockpit.py measured every body: half width by
// height at 18 stations, floor and roof lines. Dash, console, door cards, floor, bulkhead and headliner are surfaces drawn
// between those measurements, so nothing pokes through the bodywork. Car axes: x left, y up, z forward.
import * as THREE from 'three/webgpu';
import { FIN, Kit, boxUV, curve, disc, loft, outward, plate, rbox, ring, sweep, tube, turned, type V3 } from './kit';

export interface Env { z: number[]; y: number[]; hw: number[][]; top: number[]; floor: number[] }
export interface CockpitCfg {
  cabin: 'stock' | 'built'; wheel: { c: V3; n: V3; r: number }; eye: V3; cluster: { c: V3; n: V3; w: number; h: number }; roof: number;
  seats: string[]; nav: { c: V3; n: V3 } | null; mirror: V3 | null; env: Env;
  /** bodywork that reaches in over the door tops at this height: covered by a padded roll from x out to `out`, no further forward than `front` */
  coaming?: { x: number; y: number; out?: number; front?: number };
  /** painted sheet metal inside the glasshouse, dark trim from outside too: half width, top, rear, front */
  tub?: [number, number, number, number];
  /** half width the dash and doors may reach (m), for bodies wider inside than 0.80 */
  wide?: number;
  /** the dash top runs on to here (z, y), front first: the edge of a bonnet that starts above the dash */
  lip?: [number, number][];
  /** the windscreen's foot: z on the centre line and how fast it curves back (z - k x²); the dash top ends behind it */
  end?: [number, number];
  /** how high the body's own windscreen base stands inside the car, from z in steps of d (0 = nothing there): new dashes run above it */
  cowl?: { z: number; d: number; y: number[] };
  /** door mirror glass, left side: centre and outline (across, up); the right one is its reflection */
  mirrors?: { c: V3; p: [number, number][] };
}
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** smoothed look-ups into the measured cabin */
export class Space {
  readonly z: number[]; private hw: number[][]; private topL: number[]; private open: boolean[]; readonly floor: number; readonly belt: number;
  constructor(readonly c: CockpitCfg) {
    const e = c.env, Z = e.z.length, Y = e.y.length; this.z = e.z;
    // open or empty cells take their neighbour's width: glass and gaps do not end the cabin
    const raw = e.hw.map((r) => { const o = [...r]; let last = 0.60; for (let j = 0; j < Y; j++) { if (o[j] > 2 || (o[j] < 0.25 && e.y[j] < c.eye[1] - 0.1)) o[j] = last; else last = o[j]; } return o; });
    const med = (a: number[]) => a.sort((p, q) => p - q)[Math.floor(a.length / 2)];
    this.hw = raw.map((r, i) => r.map((_, j) => clamp(med([-1, 0, 1].flatMap((a) => [-1, 0, 1].map((b) => raw[clamp(i + a, 0, Z - 1)][clamp(j + b, 0, Y - 1)]))), 0.0, c.wide ?? 0.85)));
    // roof line; where the ray met nothing the car is open or glazed: no headliner there, and the line runs on between its neighbours
    const T = e.top.map((t) => (t < 2 ? t : NaN)); this.open = T.map((t) => Number.isNaN(t)); const fill = T.map((t, i) => { if (!Number.isNaN(t)) return t; let a = i, b = i; while (a >= 0 && Number.isNaN(T[a])) a--; while (b < Z && Number.isNaN(T[b])) b++; return a < 0 && b >= Z ? c.roof : a < 0 ? T[b] : b >= Z ? T[a] : T[a] + (T[b] - T[a]) * ((i - a) / (b - a)); });
    this.topL = fill.map((_, i) => med([-1, 0, 1].map((a) => fill[clamp(i + a, 0, Z - 1)])));
    const near = e.floor.filter((_, i) => Math.abs(e.z[i] - c.wheel.c[2]) < 0.8); this.floor = Math.max(0.10, med([...near])) + 0.012;
    // the beltline at the driver's shoulder: the first height at which the side is glass
    let b = c.eye[1] - 0.20; const i = this.iz(c.eye[2] + 0.15); for (let j = 0; j < Y; j++) if (e.y[j] > c.eye[1] - 0.42 && e.hw[i][j] > 2) { b = e.y[j]; break; } this.belt = clamp(b, c.eye[1] - 0.36, c.eye[1] - 0.12);
  }
  private iz(z: number) { let k = 0; this.z.forEach((v, i) => { if (Math.abs(v - z) < Math.abs(this.z[k] - z)) k = i; }); return k; }
  private at(z: number): [number, number, number] { const Z = this.z; for (let i = 0; i < Z.length - 1; i++) if ((Z[i] - z) * (Z[i + 1] - z) <= 0) return [i, i + 1, (z - Z[i]) / (Z[i + 1] - Z[i] || 1)]; return Math.abs(z - Z[0]) < Math.abs(z - Z[Z.length - 1]) ? [0, 0, 0] : [Z.length - 1, Z.length - 1, 0]; }
  /** inner half width at a height, `m` away from the skin */
  w(z: number, y: number, m = 0.012) { const [a, b, t] = this.at(z), Y = this.c.env.y, f = clamp((y - Y[0]) / (Y[1] - Y[0]), 0, Y.length - 1.001), j = Math.floor(f), u = f - j, g = (r: number[]) => r[j] * (1 - u) + r[j + 1] * u; return Math.max(0.05, g(this.hw[a]) * (1 - t) + g(this.hw[b]) * t - m); }
  /** a solid roof overhead here */
  covered(z: number) { const [a, b] = this.at(z); return !this.open[a] && !this.open[b]; }
  top(z: number) { const [a, b, t] = this.at(z); return this.topL[a] * (1 - t) + this.topL[b] * t; }
}

export interface CabinParts { nav: { c: V3; n: V3 }; cluster: { c: V3; n: V3 }; shifter: V3; toy: V3; pods: V3[]; mirror: V3 }
/** where the driver's and the passenger's hips go */
export function hips(c: CockpitCfg): V3[] { const [x, y, z] = c.wheel.c, h: V3 = [x, y - 0.375, z - 0.385]; return Math.abs(x) < 0.1 ? [h] : [h, [-x, h[1], h[2]]]; }

/** a run of saddle stitches: short threads lying on the leather, a gap between each */
function threads(K: Kit, p: V3[]) { for (let i = 0; i + 1 < p.length; i += 2) K.add('multi', tube([p[i], p[i + 1]], 0.0007, 4), { fin: THREAD }); }
const THREAD: [number, number, number] = [0xb9b2a4, 0, 0.85];
export function buildCabin(K: Kit, doors: [Kit, Kit], S: Space, style: 'street' | 'gt' | 'race', inner: (z: number, y: number) => number): CabinParts {
  const HW = S.c.wide ?? 0.80, c = S.c, [wx, wy, wz] = c.wheel.c, race = style === 'race', gt = style === 'gt', centre = Math.abs(wx) < 0.1, hip = hips(c)[0], F = S.floor;
  const zd = wz + 0.165, yt = Math.min(wy + 0.045, c.eye[1] - 0.20), zBack = hip[2] - 0.36;
  // the dash runs forward to the windscreen: until the roof line comes down to it
  let zf = zd + 0.18; for (let z = zd + 0.18; z < zd + 0.95; z += 0.02) { if (S.top(z) < yt + 0.015 || S.w(z, yt - 0.04) < 0.30) break; zf = z; }
  if (c.end) zf = Math.min(zf, c.end[0] - 0.015);
  const foot = (z: number, x: number) => { const a = zd + 0.09; return c.end && z > a ? a + (z - a) * clamp(1 - (c.end[1] * x * x) / (zf - a), 0.05, 1) : z; };
  const cw = c.cowl, over = (z: number) => { if (!cw) return yt; let m = 0; for (let k = -1; k <= 1; k++) { const i = Math.round((z - cw.z) / cw.d) + k; m = Math.max(m, cw.y[i] ?? 0); } return Math.max(yt, m + 0.007); };
  const across = (n: number) => Array.from({ length: n }, (_, i) => (i / (n - 1)) * 2 - 1);
  // dash: rows across the car; `lift` bends each section over the driver's binnacle and the centre stack
  const sheet = (prof: [number, number][], slot: 'top' | 'soft' | 'soft2' | 'trim' | 'carpet' | 'lining', n = 33, bend = true) => {
    const rows = across(n).map((u) => prof.map(([z, y]) => { const x = u * Math.min(HW, S.w(z, y)), edge = Math.pow(Math.abs(u), 6), hump = bend && !race ? 0.014 * Math.exp(-Math.pow((x - wx) / 0.20, 4)) : 0, arc = bend ? 0.05 * u * u : 0; return [x, y + hump * clamp((y - (yt - 0.10)) / 0.1, 0, 1) - 0.006 * edge, foot(z, x) - (c.end ? 0 : arc) * clamp((zf - z) / 0.3, 0, 1)] as V3; }));
    K.add(slot, loft(rows));
  };
  const face = race ? 0.02 : 0.045;
  const deck: [number, number][] = []; if (cw) { const n = Math.max(4, Math.round((zf - zd - 0.09) / 0.05)); for (let i = 0; i <= n; i++) { const z = zf + (zd + 0.09 - zf) * (i / n); deck.push([z, Math.min(over(z), S.top(z) - 0.012)]); } } else deck.push([zf, yt - 0.03], [zf - 0.04, yt - 0.008], [(zf + zd) / 2 + 0.05, yt + 0.004], [zd + 0.09, yt + 0.004]);
  sheet([...(c.lip ?? []), ...deck, [zd + 0.035, yt], [zd + 0.012, yt - 0.010], [zd + 0.006, yt - 0.024], [zd + 0.014, yt - 0.040]], 'top');
  if (!race) threads(K, across(260).map((u) => { const x = u * Math.min(HW, S.w(zd + 0.05, yt)) * 0.985; return [x, yt + 0.0012 + 0.014 * Math.exp(-Math.pow((x - wx) / 0.20, 4)) - 0.006 * Math.pow(Math.abs(u), 6), zd + 0.030 - 0.05 * u * u * clamp((zf - zd - 0.03) / 0.3, 0, 1)] as V3; }));
  sheet([[zd + 0.014, yt - 0.040], [zd + face * 0.6, yt - 0.055], [zd + face * 0.7, yt - 0.085], [zd + face * 0.5, yt - 0.108]], 'trim');
  sheet([[zd + face * 0.5, yt - 0.108], [zd + 0.004, yt - 0.116], [zd - 0.004, yt - 0.135], [zd + 0.004, yt - 0.18], [zd + 0.05, yt - 0.245], [zd + 0.13, yt - 0.285], [zd + 0.30, yt - 0.30]], race ? 'trim' : 'soft2');
  const dashIn = zd + face * 0.62;
  // air vents: a ring and vanes
  const vent = (x: number, y: number, r: number) => {
    const z = dashIn - 0.05 * Math.pow(x / 0.75, 2) - 0.004; K.add('multi', turned([[r * 0.80, 0.002], [r * 0.86, 0.007], [r, 0.006], [r * 1.02, -0.004]], 28), { fin: FIN.alu, pos: [x, y, z], rot: [0, Math.PI, 0] }); K.add('multi', disc(r * 0.84, 0.002, 24), { fin: FIN.black, pos: [x, y, z + 0.006], rot: [0, Math.PI, 0] });
    for (let k = -2; k <= 2; k++) { const h = Math.sqrt(1 - (k / 3) ** 2) * r * 1.55; K.add('multi', rbox(h, 0.002, 0.010, 0.001), { fin: FIN.plastic, pos: [x, y + k * r * 0.28, z + 0.001] }); }
  };
  if (!race) { const e = S.w(zd, yt - 0.08) - 0.075; for (const s of [-1, 1]) vent(s * e, yt - 0.074, 0.032); if (!centre) for (const s of [-1, 1]) vent(s * 0.055, yt - 0.074, 0.030); }
  // glovebox line and a grab rail for the passenger
  if (!centre) { const px = -wx; K.add('multi', rbox(0.34, 0.0025, 0.004, 0.001), { fin: FIN.black, pos: [px, yt - 0.142, zd - 0.022] }); if (gt) K.add('multi', rbox(0.045, 0.012, 0.006, 0.003), { fin: FIN.chrome, pos: [px, yt - 0.165, zd - 0.022] }); if (race) K.add('multi', tube([[px - 0.11, yt - 0.10, zd + 0.01], [px - 0.10, yt - 0.10, zd - 0.035], [px + 0.10, yt - 0.10, zd - 0.035], [px + 0.11, yt - 0.10, zd + 0.01]], 0.008), { fin: FIN.alu }); }

  // steering column
  const n = new THREE.Vector3(...c.wheel.n), col = (d: number): V3 => [wx - n.x * d, wy - n.y * d, wz - n.z * d];
  K.add('multi', sweep([col(0.075), col(0.10), col(0.17), col(0.24)], (t) => ring(0.046 + 0.012 * t, 0.040 + 0.012 * t, 16)), { fin: FIN.black });
  if (!race) for (const s of [-1, 1]) K.add('multi', tube([[wx, wy - n.y * 0.085, wz - n.z * 0.085], [wx + s * 0.09, wy + 0.006, wz - n.z * 0.080], [wx + s * 0.150, wy + 0.012, wz - n.z * 0.070]], 0.0065, 8), { fin: FIN.black });

  // console between the seats
  const sx = centre ? 1 : Math.sign(wx), half = clamp(Math.abs(wx) - 0.245, 0.045, 0.13), shZ = wz - 0.13; let shY = F + 0.30;
  if (!centre) {
    const top = (z: number) => { const t = clamp((z - zBack) / (zd - zBack), 0, 1); return F + (race ? 0.16 : 0.255) + (yt - 0.16 - F - (race ? 0.16 : 0.255)) * Math.pow(t, race ? 9 : 5); }, Z = Array.from({ length: 22 }, (_, i) => zBack + 0.02 + (zd + 0.05 - zBack) * (i / 21)), hw = race ? Math.min(half, 0.075) : half; shY = top(shZ);
    const rows = (pts: (z: number, y: number) => V3[]) => loft(Z.map((z) => pts(z, top(z)))), side = race ? 'multi' : 'soft';
    for (const s of [-1, 1]) K.add(side, rows((z, y) => [[s * (hw + 0.012), F - 0.01, z], [s * (hw + 0.006), F + 0.10, z], [s * hw, y - 0.025, z], [s * (hw - 0.004), y - 0.008, z], [s * (hw - 0.014), y, z]]), { fin: FIN.dark });
    K.add(race ? 'multi' : 'trim', rows((z, y) => [-1, -0.5, 0, 0.5, 1].map((u) => [u * (hw - 0.014), y + 0.002 * (1 - u * u), z] as V3)), { fin: FIN.black });
    if (!race) {
      const arm = outward(loft([zBack + 0.03, zBack + 0.05, zBack + 0.16, zBack + 0.255, zBack + 0.27].map((z, i) => { const k = i === 0 || i === 4 ? 0.80 : 1, y = top(z); return ring((hw - 0.004) * k, 0.030 * k, 20).map(([a, b]) => [Math.sign(a) * Math.pow(Math.abs(a) / hw, 0.5) * hw, y + 0.018 + b, z] as V3); }), true, false, true)); K.add('soft2', arm);
      K.add('multi', turned([[0.034, 0], [0.040, 0.003], [0.042, 0]], 24), { fin: FIN.alu, pos: [0, top(wz - 0.28) + 0.003, wz - 0.28], rot: [-Math.PI / 2, 0, 0] }); K.add('multi', disc(0.035, 0.002, 24), { fin: FIN.black, pos: [0, top(wz - 0.28) + 0.0035, wz - 0.28], rot: [-Math.PI / 2, 0, 0] });
      for (const [i, x] of [-0.032, 0, 0.032].entries()) K.add('multi', turned([[0, 0.016], [0.010, 0.016], [0.012, 0.013], [0.013, 0]], 20), { fin: i === 1 ? FIN.alu : FIN.dark, pos: [x, yt - 0.165, zd - 0.004], rot: [0, Math.PI, 0] });
    } else {       // switch panel: rows of toggles, fire pull, battery cut-off
      K.add('multi', rbox(0.17, 0.12, 0.012, 0.006), { fin: FIN.black, pos: [0, yt - 0.165, zd - 0.030] });
      for (let i = 0; i < 8; i++) { const x = -0.06 + (i % 4) * 0.04, y = yt - 0.140 - Math.floor(i / 4) * 0.042; K.add('multi', disc(0.008, 0.003, 12), { fin: FIN.alu, pos: [x, y, zd - 0.037], rot: [0, Math.PI, 0] }); K.add('multi', rbox(0.005, 0.018, 0.006, 0.002), { fin: i % 4 === 3 ? FIN.red : FIN.alu, pos: [x, y + 0.006, zd - 0.045], rot: [0.5, 0, 0] }); }
      K.add('multi', turned([[0.010, 0], [0.014, 0.004], [0.014, 0.012], [0.010, 0.014], [0, 0.014]], 16), { fin: FIN.red, pos: [-0.115 * sx, yt - 0.074, dashIn - 0.006], rot: [0, Math.PI, 0] });
    }
  }

  // floor, firewall, rear bulkhead with a shelf
  const zFire = Math.min(zd + 0.46, zf + 0.06), slab = (rows: [number, number][], slot: 'carpet' | 'soft2' | 'lining' | 'multi', m = 11) => K.add(slot, loft(across(m).map((u) => rows.map(([y, z]) => [u * Math.min(HW, S.w(z, y, 0.006)), y, z] as V3))), { fin: FIN.dark });
  slab([[F, zBack - 0.02], [F, hip[2]], [F, wz], [F, zFire - 0.14], [F + 0.03, zFire - 0.07], [F + 0.20, zFire], [yt - 0.10, zFire + 0.03]], race ? 'multi' : 'carpet');
  const yB = Math.min(S.belt + 0.02, S.top(zBack - 0.08) - 0.10); slab([[F, zBack], [F + 0.12, zBack - 0.012], [(F + yB) / 2, zBack - 0.06], [yB - 0.02, zBack - 0.115], [yB, zBack - 0.135], [yB + 0.004, zBack - 0.34]], race ? 'multi' : 'soft2');
  for (const x of centre ? [wx] : [wx, -wx]) if (!race) K.add('carpet', boxUV(rbox(0.40, 0.012, 0.50, 0.01)), { pos: [x, F + 0.010, wz + 0.02], rot: [0, 0, 0] });
  else K.add('multi', rbox(0.36, 0.006, 0.34, 0.004), { fin: FIN.alu, pos: [x, F + 0.03, zFire - 0.26], rot: [-0.25, 0, 0] });

  // headliner and pillars: from the windscreen's top edge back to the rear glass
  const zs: number[] = []; for (let z = wz + 0.45; z > zBack - 0.42; z -= 0.06) if (S.top(z) > c.eye[1] + 0.055) { if (S.covered(z)) zs.push(z); else if (zs.length) break; }
  if (zs.length > 5) {
    const roofRow = (z: number) => { const y = S.top(z) - 0.012, w = Math.min(0.62, S.w(z, y - 0.07, 0.004)); return [-1, -0.92, -0.75, -0.4, 0, 0.4, 0.75, 0.92, 1].map((u) => [u * w, y - 0.05 * Math.pow(Math.abs(u), 5), z] as V3); };
    K.add(race ? 'multi' : 'lining', loft(zs.map(roofRow)), { fin: FIN.white });
    if (!race) { const h = roofRow(zs[0]), y = h[4][1]; for (const x of centre ? [0] : [wx, -wx]) K.add('lining', boxUV(rbox(0.30, 0.012, 0.115, 0.008)), { pos: [x * 0.92, y - 0.020, zs[0] - 0.085], rot: [0.06, 0, 0] }); K.add('multi', rbox(0.11, 0.018, 0.09, 0.008), { fin: FIN.plastic, pos: [0, y - 0.012, zs[0] - 0.12] }); }
  }

  // fixed side panels: beside the feet and behind the doors
  for (const s of [1, -1]) for (const [za, zb] of [[zFire, zd + 0.005], [zBack + 0.075, zBack - 0.34]]) { const Z = Array.from({ length: 7 }, (_, k) => za + (zb - za) * (k / 6)); K.add(race ? 'multi' : za > zd ? 'lining' : 'soft2', loft(Z.map((z) => { const t = Math.min(S.belt + 0.01, S.top(z) - 0.03); return [t, t - 0.02, (t + F) / 2, F + 0.02, F].map((y, k) => [s * Math.min(HW, S.w(z, y, k ? 0.014 : 0.004)), y, z] as V3); })), { fin: FIN.dark }); }

  if (c.coaming) for (const s of [1, -1]) { const { x, y, out = 0.80 } = c.coaming, z0 = Math.min(zf, c.coaming.front ?? 9) + 0.02, Z = Array.from({ length: 20 }, (_, k) => z0 + (zBack - 0.34 - z0) * (k / 19)); K.add('top', loft(Z.map((z) => ([[out, y - 0.004], [x + 0.05, y + 0.004], [x + 0.018, y + 0.001], [x + 0.004, y - 0.010], [x, y - 0.026], [x + 0.001, y - 0.060], [x + 0.02, y - 0.085], [x + 0.12, y - 0.12]] as [number, number][]).map(([a, b]) => [s * a, b, z] as V3)))); }

  // door cards: follow the skin, or the door's own trim where that comes further in, from the dash to the seat back
  const soft = (z: number, y: number) => { let a = 0, n = 0; for (let i = -2; i <= 2; i++) { const v = inner(z + i * 0.05, y); if (v < 2) { a += v; n++; } } return n ? Math.min(a / n, inner(z, y) + 0.01) : 9; };
  for (const [i, s] of [1, -1].entries()) {
    const D = doors[i], z0 = zd + 0.02, z1 = zBack + 0.06, N = 16, Z = Array.from({ length: N }, (_, k) => z0 + (z1 - z0) * (k / (N - 1))), yb = (z: number) => Math.min(S.belt, S.top(z) - 0.03) - 0.004, X = (z: number, y: number, m = 0.016) => s * Math.max(0.42, Math.min(HW, S.w(z, y, m), soft(z, y) - m));
    const band = (ys: (z: number) => [number, number][], slot: 'top' | 'soft' | 'soft2' | 'trim' | 'carpet' | 'multi') => D.add(slot, loft(Z.map((z) => ys(z).map(([y, m]) => [X(z, y, m), y, z] as V3))), { fin: FIN.dark });
    if (race) { band((z) => [[yb(z), 0.002], [yb(z) - 0.004, 0.014], [(yb(z) + F) / 2, 0.018], [F + 0.03, 0.014]], 'trim'); D.add('multi', sweep([[X(hip[2] + 0.12, yb(hip[2]) - 0.10, 0.02), yb(hip[2]) - 0.10, hip[2] + 0.12], [X(hip[2] + 0.20, yb(hip[2]) - 0.13, 0.045), yb(hip[2]) - 0.13, hip[2] + 0.20], [X(hip[2] + 0.30, yb(hip[2]) - 0.10, 0.02), yb(hip[2]) - 0.10, hip[2] + 0.30]], () => [[-0.013, -0.001], [0.013, -0.001], [0.013, 0.001], [-0.013, 0.001]], { up: [1, 0, 0] }), { fin: FIN.red }); continue; }
    const ay = (z: number) => clamp(hip[1] + 0.175, F + 0.22, yb(z) - 0.12);
    band((z) => [[yb(z) + 0.004, -0.004], [yb(z) + 0.006, 0.010], [yb(z) - 0.004, 0.022], [yb(z) - 0.03, 0.026], [yb(z) - 0.045, 0.024]], 'top'); band((z) => [[yb(z) - 0.045, 0.021], [(yb(z) + ay(z) + 0.03) / 2, 0.021], [ay(z) + 0.075, 0.020]], 'soft');
    threads(D, Array.from({ length: 150 }, (_, k) => { const z = z0 + (z1 - z0) * (k / 149); return [X(z, yb(z) - 0.03, 0.0275), yb(z) - 0.034, z] as V3; }));
    band((z) => [[ay(z) + 0.075, 0.018], [ay(z) + 0.070, 0.014], [ay(z) + 0.045, 0.013], [ay(z) + 0.020, 0.014]], 'trim');
    const a = (z: number) => 0.016 + 0.050 * Math.exp(-Math.pow((z - (hip[2] + 0.20)) / 0.27, 4));
    band((z) => [[ay(z) + 0.020, 0.012], [ay(z) + 0.006, a(z)], [ay(z) - 0.012, a(z) + 0.008], [ay(z) - 0.035, a(z)], [ay(z) - 0.055, 0.018], [(ay(z) + F) / 2, 0.018], [F + 0.10, 0.020]], 'soft2');
    band((z) => [[F + 0.10, 0.021], [F + 0.095, 0.034], [F + 0.03, 0.032], [F, 0.018]], 'carpet');
    const zh = hip[2] + 0.36, yh = ay(zh) + 0.047, q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -s * Math.PI / 2);
    D.add('multi', rbox(0.085, 0.020, 0.007, 0.006), { fin: FIN.chrome, pos: [X(zh, yh, 0.020), yh, zh], q }); D.add('multi', rbox(0.095, 0.030, 0.004, 0.008), { fin: FIN.black, pos: [X(zh, yh, 0.016), yh, zh], q });
    for (let k = 0; k < 2; k++) D.add('multi', rbox(0.022, 0.006, 0.030, 0.003), { fin: FIN.dark, pos: [X(hip[2] + 0.30, ay(0), 0.045), ay(hip[2] + 0.3) + 0.010, hip[2] + 0.28 + k * 0.045] });
    D.add('multi', disc(0.062, 0.003, 28), { fin: FIN.black, pos: [X(zh + 0.05, F + 0.20, 0.022), F + 0.20, zh + 0.05], q }); D.add('multi', turned([[0.060, 0.001], [0.064, 0.005], [0.068, 0]], 28), { fin: FIN.alu, pos: [X(zh + 0.05, F + 0.20, 0.021), F + 0.20, zh + 0.05], q });
    // light line under the trim (ambient colour)
    D.add('glow', tube(Z.map((z) => [X(z, ay(z) + 0.077, 0.019), ay(z) + 0.077, z] as V3), 0.0016, 5));
  }
  if (!race) K.add('glow', tube(across(25).map((u) => { const z = zd + 0.013 - 0.05 * u * u; return [u * (S.w(zd, yt - 0.045) - 0.01), yt - 0.0405 - 0.006 * Math.pow(Math.abs(u), 6), z] as V3; }), 0.0016, 5));

  const look = (p: V3): V3 => { const v = new THREE.Vector3(c.eye[0] - p[0], c.eye[1] - p[1], c.eye[2] - p[2]).normalize(); return [v.x, v.y, v.z]; }, up = (z: number, h: number) => Math.min(c.eye[1] - 0.10, Math.max(yt, over(z)) + h), cl: V3 = [wx, up(zd + 0.05, 0.050), zd + 0.040], nv: V3 = [centre ? 0.34 : 0, up(zd + 0.13, 0.078), zd + 0.075];
  return { nav: { c: nv, n: look([0, nv[1], nv[2]]) }, cluster: { c: cl, n: look(cl) }, shifter: [centre ? 0.27 : 0, centre ? F + 0.26 : shY, shZ], toy: [-wx * 0.75 || 0.3, Math.max(yt, over(zd + 0.13)) + 0.004, zd + 0.13], pods: [], mirror: [0, S.top(zs[0] ?? wz + 0.3) - 0.075, (zs[0] ?? wz + 0.3) - 0.04] };
}

/** bent steel tube hoops inside the shell, with feet and gussets */
export function buildCage(K: Kit, S: Space, full: boolean, color: number) {
  const c = S.c, bare = S.top(c.eye[2] - 0.1) < c.eye[1] + 0.06, top = (z: number) => bare && z < c.eye[2] + 0.42 ? Math.max(S.top(z), c.eye[1] + 0.25) : S.top(z),   // an open car: the hoops stand above the driver's head by themselves
    fin: [number, number, number] = [color, 0.1, 0.35], r = 0.019, hip = hips(c)[0], zb = hip[2] - 0.40, F = S.floor, bar = (p: V3[], rr = r, n = 10) => K.add('multi', tube(p, rr, n), { fin }), foot = (p: V3) => K.add('multi', rbox(0.09, 0.006, 0.09, 0.004), { fin, pos: p });
  const hoop = (z: number, zt: number) => { const T = top(zt) - 0.040, w0 = S.w(z, F + 0.15, 0.05), w1 = S.w(z, S.belt, 0.055), w2 = Math.min(w1, S.w(zt, T - 0.05, 0.055)); return curve([[w0, F, z], [w1, S.belt - 0.05, z + (zt - z) * 0.5], [w2 * 0.98, T - 0.09, zt], [w2 * 0.72, T, zt], [0, T + 0.004, zt], [-w2 * 0.72, T, zt], [-w2 * 0.98, T - 0.09, zt], [-w1, S.belt - 0.05, z + (zt - z) * 0.5], [-w0, F, z]], 48); };
  const main = hoop(zb, zb), T = top(zb) - 0.05, W = S.w(zb, S.belt, 0.055); bar(main); foot([main[0][0], F, zb]); foot([-main[0][0], F, zb]);
  bar([[W, F + 0.42, zb], [-W, F + 0.42, zb]]); bar([[W * 0.96, F + 0.05, zb - 0.01], [-W * 0.6, T - 0.02, zb - 0.01]]);
  for (const s of [-1, 1]) { const ze = zb - 0.48; bar([[s * W * 0.72, T - 0.02, zb], [s * Math.min(W * 0.72, S.w(ze, S.belt - 0.1, 0.05)), Math.min(S.belt - 0.12, top(ze) - 0.08), ze]]); }
  if (!full) return;
  const za = c.wheel.c[2] + 0.42; let zh = za - 0.10, roof = 0; for (let z = zb + 0.3; z < za; z += 0.03) roof = Math.max(roof, top(z)); while (zh > zb + 0.4 && top(zh) < Math.min(c.eye[1] + 0.19, roof - 0.012)) zh -= 0.03;   // the bar over the windscreen stays above the driver's sight line
  for (const s of [-1, 1]) {
    const w = (z: number, y: number, m = 0.05) => s * Math.min(S.w(z, y, m), 0.74), Tz = (z: number) => top(z) - 0.055;
    bar(curve([[w(zb, T) * 0.95, T - 0.06, zb], [w((zb + zh) / 2, Tz((zb + zh) / 2), 0.05), Tz((zb + zh) / 2) - 0.03, (zb + zh) / 2], [w(zh, Tz(zh), 0.05), Tz(zh) - 0.02, zh], [w(za, S.belt, 0.045), Math.min(S.belt, top(za) - 0.05), za], [w(za + 0.03, F + 0.2, 0.05), F, za + 0.03]], 40)); foot([w(za + 0.03, F + 0.2, 0.05), F, za + 0.03]);
    const yd = F + 0.16, yu = F + 0.40; bar(curve([[w(zb, yu), yu, zb], [w((zb + za) / 2, yu, 0.035), yu - 0.03, (zb + za) / 2], [w(za, yd), yd, za]], 14)); bar(curve([[w(zb, yd), yd, zb], [w((zb + za) / 2, yu, 0.035), yu - 0.09, (zb + za) / 2], [w(za, yu), yu - 0.02, za]], 14));
    const g = new THREE.Shape(); g.moveTo(0, 0); g.lineTo(0.09, 0); g.lineTo(0, 0.09); g.closePath(); g.holes.push(new THREE.Path().absarc(0.027, 0.027, 0.013, 0, Math.PI * 2, true) as THREE.Path); K.add('multi', plate(g, 0.003, 0.0005, 8), { fin, pos: [w(zb, T) * 0.95, T - 0.065, zb + 0.02], rot: [0, -Math.PI / 2, 0] });
  }
  bar([[S.w(zh, top(zh) - 0.055, 0.05), top(zh) - 0.075, zh], [0, top(zh) - 0.052, zh], [-S.w(zh, top(zh) - 0.055, 0.05), top(zh) - 0.075, zh]]); bar([[Math.sign(c.wheel.c[0] || 1) * W * 0.7, T - 0.01, zb], [-Math.sign(c.wheel.c[0] || 1) * 0.35, top(zh) - 0.065, zh]]);
}
