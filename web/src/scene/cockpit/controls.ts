// What hands and feet move besides the wheel: gear levers, handbrakes, pedals. And what people hang in their cars.
import * as THREE from 'three/webgpu';
import { FIN, Kit, curve, disc, loft, plate, rbox, ring, rrect, sweep, tube, turned, type Fin, type V3 } from './kit';
import type { CabinMaterials } from './materials';

const up = (p: [number, number][]) => turned(p).rotateX(-Math.PI / 2);          // turned about y: profile [radius, height]
function knob(K: Kit, kind: string, y: number, color: string) {
  const f: Fin = [parseInt(color.slice(1), 16), 0, 0.18], at = { pos: [0, y, 0] as V3 };
  if (kind === 'tall') K.add('multi', up([[0, 0], [0.012, 0], [0.014, 0.012], [0.013, 0.05], [0.019, 0.075], [0.018, 0.088], [0.010, 0.094], [0, 0.095]]), { fin: f, ...at });
  else if (kind === 'drop') K.add('multi', up([[0, 0], [0.008, 0], [0.011, 0.012], [0.020, 0.036], [0.023, 0.050], [0.020, 0.064], [0.010, 0.072], [0, 0.074]]), { fin: f, ...at });
  else if (kind === 'barrel') { K.add('multi', up([[0, 0], [0.015, 0], [0.0165, 0.002], [0.0165, 0.052], [0.015, 0.054], [0, 0.054]]), { fin: FIN.alu, ...at }); for (let k = 0; k < 6; k++) K.add('multi', up([[0.0165, 0], [0.0172, 0.001], [0.0165, 0.002]]), { fin: FIN.black, pos: [0, y + 0.010 + k * 0.006, 0] }); }
  else { K.add('multi', new THREE.SphereGeometry(0.0255, 28, 20), { fin: kind === 'eight' ? FIN.gloss : f, pos: [0, y + 0.022, 0] }); K.add('multi', disc(0.012, 0.001, 24), { fin: FIN.white, pos: [0, y + 0.0474, 0], rot: [-Math.PI / 2, 0, 0] }); if (kind === 'eight') for (const s of [-1, 1]) K.add('multi', turned([[0.0022, 0.0006], [0.0042, 0.0006], [0.0042, 0], [0.0022, 0]], 18), { fin: FIN.black, pos: [0, y + 0.0476, s * 0.0034], rot: [-Math.PI / 2, 0, 0] }); }
  K.add('multi', up([[0.0075, -0.012], [0.0095, -0.010], [0.0095, -0.001], [0.0075, 0]]), { fin: FIN.alu, ...at });
}
export interface Lever { group: THREE.Group; stick: THREE.Object3D; brake: THREE.Object3D | null; sequential: boolean }
/** base at the origin (on the console), driver to the side `sx` */
export function buildShifter(kind: string, knobKind: string, color: string, mats: CabinMaterials, sx: number): Lever | null {
  if (kind === 'none') return null;
  const K = new Kit(), S = new Kit(), g = new THREE.Group(), seq = kind === 'sequential' || kind === 'rally', h = kind === 'short' ? 0.085 : kind === 'rally' ? 0.27 : kind === 'sequential' ? 0.17 : kind === 'gated' ? 0.115 : 0.12;
  if (seq) {
    K.add('multi', rbox(0.055, 0.050, 0.12, 0.004), { fin: FIN.dark, pos: [0, 0.025, 0] }); for (const x of [-1, 1]) { K.add('multi', plate(new THREE.Shape([[-0.045, 0], [0.045, 0], [0.018, 0.075], [-0.018, 0.075]].map(([a, b]) => new THREE.Vector2(a, b))), 0.004, 0.0006), { fin: FIN.alu, pos: [x * 0.026, 0.0, 0], rot: [0, Math.PI / 2, 0] }); K.add('multi', disc(0.009, 0.004, 6), { fin: FIN.steel, pos: [x * 0.030, 0.055, 0], rot: [0, x * Math.PI / 2, 0] }); }
    S.add('multi', tube([[0, 0, 0], [0, h * 0.5, 0.004], [0, h, 0]], 0.0085), { fin: FIN.alu }); S.add('multi', tube([[0.020, 0.0, 0.016], [0.020, h * 0.55, 0.010]], 0.003, 6), { fin: FIN.steel });
  } else if (kind === 'gated') {
    const p = rrect(0.105, 0.115, 0.012), slot = (x: number, a: number, b: number) => p.holes.push(rrect(0.0095, b - a, 0.0045, x, (a + b) / 2, new THREE.Path()) as unknown as THREE.Path);
    for (const x of [-0.028, 0, 0.028]) { slot(x, 0.0056, 0.040); slot(x, -0.040, -0.0056); } p.holes.push(rrect(0.066, 0.0100, 0.0045, 0, 0, new THREE.Path()) as unknown as THREE.Path);
    K.add('multi', plate(p, 0.004, 0.0008, 6), { fin: FIN.alu, pos: [0, 0.010, 0], rot: [-Math.PI / 2, 0, 0] }); K.add('multi', rbox(0.10, 0.004, 0.11, 0.002), { fin: FIN.black, pos: [0, 0.002, 0] }); for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) K.add('multi', disc(0.003, 0.002, 6), { fin: FIN.steel, pos: [x * 0.045, 0.012, z * 0.050], rot: [-Math.PI / 2, 0, 0] });
    S.add('multi', tube([[0, 0, 0], [0, h, 0]], 0.0045), { fin: FIN.chrome });
  } else {
    const boot = loft(Array.from({ length: 9 }, (_, i) => { const t = i / 8, r = 0.046 * Math.pow(1 - t, 0.8) + 0.010, w = 1 + 0.10 * Math.sin(t * Math.PI * 5); return ring(r * w, r * w * 1.15, 20).map(([a, b]) => [a, 0.004 + t * h * 0.62, b] as V3); }), true); S.add('soft2', boot);
    K.add('multi', sweep(ring(0.056, 0.064, 24).map(([a, b]) => [a, 0.003, b] as V3), () => ring(0.006, 0.004, 8), { loop: true, up: [0, 1, 0] }), { fin: FIN.alu }); S.add('multi', tube([[0, h * 0.5, 0], [0, h, 0]], 0.006), { fin: FIN.chrome });
  }
  knob(S, knobKind, h, color); g.add(K.build(mats.slots, 'shift_base')); const stick = S.build(mats.slots, 'shift_stick'); if (seq) stick.position.y = 0.055; g.add(stick);
  // handbrake: a lever beside the tunnel, or an upright hydraulic one for the race shifters
  const B = new Kit(); let brake: THREE.Group;
  if (seq) { B.add('multi', tube([[0, 0, 0], [0, 0.14, -0.01], [0, 0.27, -0.03]], 0.009), { fin: FIN.dark }); B.add('grip', sweep([[0, 0.17, -0.014], [0, 0.22, -0.022], [0, 0.275, -0.032]], () => ring(0.0145, 0.0145, 14))); brake = B.build(mats.slots, 'handbrake'); brake.position.set(sx * 0.062, 0.03, -0.02); }
  else { B.add('multi', tube([[0, 0, 0], [0, 0.030, -0.10]], 0.009), { fin: FIN.plastic }); B.add('grip', sweep([[0, 0.028, -0.09], [0, 0.045, -0.15], [0, 0.057, -0.21]], (t) => ring(0.016 + 0.003 * Math.sin(t * Math.PI), 0.013, 14))); B.add('multi', disc(0.006, 0.010, 12), { fin: FIN.chrome, pos: [0, 0.060, -0.222], rot: [0, Math.PI, 0] }); brake = B.build(mats.slots, 'handbrake'); brake.scale.z = -1; brake.scale.x = 1; brake.position.set(sx * 0.035, 0.0, -0.27); }
  g.add(brake); return { group: g, stick, brake, sequential: seq };
}

export interface Pedals { group: THREE.Group; throttle: THREE.Object3D; brake: THREE.Object3D; clutch: THREE.Object3D | null }
/** origin: on the floor under the brake; the driver looks towards +z */
export function buildPedals(kind: string, mats: CabinMaterials, clutch: boolean): Pedals {
  const g = new THREE.Group(), one = (w: number, h: number, x: number, y: number, hang: boolean) => {
    const K = new Kit(), s = rrect(w, h, 0.008), fin = kind === 'rubber' ? FIN.rubber : kind === 'race' ? FIN.black : FIN.alu;
    if (kind !== 'rubber') { const n = Math.round(w / 0.020), m = Math.round(h / 0.020); for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) s.holes.push(new THREE.Path().absarc((i - (n - 1) / 2) * (w / n), (j - (m - 1) / 2) * (h / m), 0.0042, 0, Math.PI * 2, true) as THREE.Path); }
    K.add('multi', plate(s, 0.006, 0.001, 8), { fin, pos: [0, 0, 0], rot: [0.35, Math.PI, 0] }); K.add('multi', tube(hang ? [[0, 0.01, 0.006], [0, 0.10, 0.045], [0, 0.22, 0.05]] : [[0, 0, 0.006], [0, -h / 2, 0.02]], 0.007, 8), { fin: FIN.dark });
    if (kind === 'rubber') for (let k = -2; k <= 2; k++) K.add('multi', rbox(w * 0.8, 0.003, 0.004, 0.001), { fin: FIN.black, pos: [0, k * h * 0.16, -0.002 - k * h * 0.055] });
    const o = K.build(mats.slots, 'pedal'), p = new THREE.Group(); o.position.y = hang ? -0.22 : h / 2; p.add(o); p.position.set(x, y + (hang ? 0.22 : -h / 2), 0); g.add(p); return p;
  };
  // x is left-positive in the car: the clutch is on the driver's left
  return { group: g, throttle: one(0.050, 0.130, -0.115, 0.12, false), brake: one(clutch ? 0.066 : 0.095, 0.060, 0, 0.15, true), clutch: clutch ? one(0.064, 0.060, 0.125, 0.15, true) : null };
}

/** a thing on a string at the mirror; swings with the car */
export function buildHanger(kind: string, mats: CabinMaterials): THREE.Group | null {
  if (kind === 'none') return null; const K = new Kit(), cord = (y: number, x = 0) => K.add('multi', tube([[0, 0, 0], [x, y, 0]], 0.0008, 5), { fin: FIN.white });
  if (kind === 'dice') for (const s of [-1, 1]) { const y = -0.085 - (s > 0 ? 0.018 : 0), x = s * 0.021; cord(y, x); K.add('multi', rbox(0.034, 0.034, 0.034, 0.006), { fin: FIN.white, pos: [x, y - 0.017, 0], rot: [0, s * 0.35, 0] }); const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, s * 0.35, 0)); for (const [f, pips] of [[0, [[0, 0], [-1, -1], [1, 1], [-1, 1], [1, -1]]], [1, [[-1, -1], [0, 0], [1, 1]]], [2, [[-1, 0], [1, 0], [-1, 1], [1, 1], [-1, -1], [1, -1]]], [3, [[0, 0]]]] as [number, number[][]][]) { const r = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f * Math.PI / 2), full = q.clone().multiply(r); for (const [a, b] of pips) { const p = new THREE.Vector3(a * 0.0095, b * 0.0095, 0.0176).applyQuaternion(full); K.add('multi', disc(0.0032, 0.0006, 10), { fin: FIN.black, pos: [p.x + x, p.y + y - 0.017, p.z], q: full }); } } }
  else if (kind === 'tree') { cord(-0.06); const S = new THREE.Shape(); S.moveTo(0, 0.045); for (const [x, y] of [[0.018, 0.018], [0.010, 0.018], [0.026, -0.006], [0.013, -0.006], [0.033, -0.034], [0.006, -0.034], [0.006, -0.046], [-0.006, -0.046], [-0.006, -0.034], [-0.033, -0.034], [-0.013, -0.006], [-0.026, -0.006], [-0.010, 0.018], [-0.018, 0.018]]) S.lineTo(x, y); S.closePath(); K.add('multi', plate(S, 0.0016, 0.0003), { fin: [0x1a8a4a, 0, 0.8], pos: [0, -0.104, 0], rot: [0, 0.4, 0] }); }
  else if (kind === 'charm') { cord(-0.05); K.add('multi', rbox(0.036, 0.058, 0.006, 0.003), { fin: [0xb3160f, 0, 0.8], pos: [0, -0.082, 0] }); K.add('multi', rbox(0.018, 0.034, 0.0075, 0.001), { fin: [0xc8a24a, 0.6, 0.4], pos: [0, -0.082, 0] }); K.add('multi', new THREE.SphereGeometry(0.006, 12, 8), { fin: [0xc8a24a, 1, 0.3], pos: [0, -0.050, 0] }); K.add('multi', up([[0, -0.034], [0.006, -0.034], [0.003, 0], [0, 0]]), { fin: [0xc8a24a, 0, 0.8], pos: [0, -0.112, 0] }); }
  else { for (const s of [-1, 1]) K.add('multi', loft([0, 0.3, 0.6, 1].map((t) => [-0.006, 0.006].map((w) => [s * 0.018 * Math.sin(t * Math.PI) + w, -0.15 * t, s * 0.002] as V3))), { fin: [0x1d4ed8, 0, 0.8] }); K.add('multi', rbox(0.050, 0.075, 0.002, 0.002), { fin: FIN.white, pos: [0, -0.192, 0] }); K.add('multi', rbox(0.050, 0.018, 0.003, 0.001), { fin: FIN.blue, pos: [0, -0.166, 0] }); }
  return K.build(mats.slots, 'hanger');
}
/** things on the dash; `bob` nods with bumps */
export function buildToy(kind: string, mats: CabinMaterials): { group: THREE.Group; bob: THREE.Object3D | null } | null {
  if (kind === 'none') return null; const K = new Kit(), B = new Kit(), g = new THREE.Group(), ball = (k: Kit, r: number, p: V3, f: Fin, s: V3 = [1, 1, 1]) => k.add('multi', new THREE.SphereGeometry(r, 20, 14).scale(...s), { fin: f, pos: p }); let bob = false; g.rotation.y = Math.PI;     // faces the cabin
  if (kind === 'duck') { const y: Fin = [0xf2c200, 0, 0.3]; ball(K, 0.024, [0, 0.019, 0], y, [1, 0.8, 1.25]); ball(K, 0.0165, [0, 0.048, 0.012], y); K.add('multi', turned([[0, 0.016], [0.004, 0.013], [0.007, 0]], 12).scale(1.2, 0.5, 1), { fin: FIN.orange, pos: [0, 0.046, 0.025] }); for (const s of [-1, 1]) ball(K, 0.0024, [s * 0.007, 0.054, 0.0262], FIN.black); }
  else if (kind === 'cat') { bob = true; const w: Fin = [0xeeeae0, 0, 0.35]; ball(K, 0.020, [0, 0.020, 0], w, [1, 1.05, 0.9]); K.add('multi', turned([[0.0125, 0.002], [0.0145, 0], [0.0125, -0.002]], 20), { fin: FIN.red, pos: [0, 0.038, 0], rot: [Math.PI / 2, 0, 0] }); ball(B, 0.021, [0, 0.018, 0], w, [1.08, 0.92, 0.95]); for (const s of [-1, 1]) { B.add('multi', up([[0, 0.014], [0.007, 0]]), { fin: w, pos: [s * 0.013, 0.031, 0] }); ball(B, 0.0026, [s * 0.008, 0.021, 0.0192], FIN.black); } ball(B, 0.0018, [0, 0.0155, 0.0205], [0xe08a90, 0, 0.5]); }
  else if (kind === 'cones') for (const [x, z] of [[-0.034, 0], [0, 0.012], [0.034, 0]]) { K.add('multi', rbox(0.026, 0.003, 0.026, 0.001), { fin: FIN.orange, pos: [x, 0.0015, z] }); K.add('multi', up([[0.0095, 0.003], [0.0065, 0.016]]), { fin: FIN.orange, pos: [x, 0, z] }); K.add('multi', up([[0.0066, 0.016], [0.0045, 0.025]]), { fin: FIN.white, pos: [x, 0, z] }); K.add('multi', up([[0.0046, 0.025], [0.002, 0.036], [0, 0.036]]), { fin: FIN.orange, pos: [x, 0, z] }); }
  else { K.add('multi', up([[0, 0.012], [0.018, 0.010], [0.026, 0.002], [0.026, 0]]), { fin: FIN.black }); K.add('multi', tube(curve([[0, 0.01, 0], [0, 0.045, -0.006], [0, 0.070, 0.004]], 8), 0.005, 8), { fin: FIN.dark }); K.add('multi', rbox(0.150, 0.074, 0.008, 0.009), { fin: FIN.gloss, pos: [0, 0.095, 0.010], rot: [-0.2, 0, 0] }); for (const s of [-1, 1]) K.add('multi', rbox(0.008, 0.045, 0.014, 0.003), { fin: FIN.plastic, pos: [s * 0.077, 0.092, 0.009], rot: [-0.2, 0, 0] }); }
  g.add(K.build(mats.slots, 'toy')); let b: THREE.Group | null = null; if (bob) { b = B.build(mats.slots, 'toy_head'); b.position.y = 0.038; g.add(b); } return { group: g, bob: b };
}
/** inner mirror: housing, glass (the live rear picture is put on it) and stalk. Origin at the glass centre, +z to the driver. */
export function buildMirror(kind: string, mats: CabinMaterials, glass: THREE.Material): THREE.Group {
  const w = kind === 'wide' ? 0.30 : 0.225, h = kind === 'wide' ? 0.066 : 0.062, K = new Kit(), s = new THREE.Shape(); rrect(w + 0.012, h + 0.012, 0.022, 0, 0, s); K.add('multi', plate(s, 0.022, 0.006, 10), { fin: FIN.black, pos: [0, 0, 0.002] }); K.add('multi', tube([[0, 0.01, -0.02], [0, 0.045, -0.045], [0, 0.075, -0.05]], 0.007, 8), { fin: FIN.plastic });
  const g = K.build(mats.slots, 'mirror'), q = new THREE.ShapeGeometry(rrect(w, h, 0.018), 8), p = q.attributes.position, uv = q.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
  const m = new THREE.Mesh(q, glass); m.position.z = 0.0028; m.name = 'wheel_driver_mirror_view'; g.add(m); return g;
}
