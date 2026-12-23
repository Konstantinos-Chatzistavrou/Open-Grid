// Steering wheels: our own designs, built from numbers. Local frame: origin at the hub, +z towards the driver, +y up,
// +x to the driver's right; the game turns the group about z. Sizes in metres. Each is about 5-9k triangles, three meshes.
import * as THREE from 'three/webgpu';
import { FIN, Kit, boxUV, curve, disc, plate, rbox, ring, rrect, sweep, turned, type Fin, type V3 } from './kit';
import type { CabinMaterials } from './materials';

interface Spoke { a: number; w0: number; w1: number; holes?: number; slot?: boolean }
export interface WheelP {
  /** rim outline: round, flat bottom, flat top and bottom, two side grips (GT3), a rectangle (formula, yoke) */
  shape: 'round' | 'd' | 'dd' | 'gt3' | 'formula' | 'yoke';
  r: number;                       // outer radius
  grip: [number, number];          // half width and half depth of the rim's section
  thumbs?: number;                 // thumb rests at quarter to three: how much thicker (m)
  dish: number;                    // the hub sits this much further from the driver than the rim
  spokes: Spoke[]; spokeT: number; spokeFin: Fin | 'trim';
  hub: 'horn' | 'pad' | 'race' | 'cap';
  /** share of the rim (top and bottom) made of the trim material */
  topTrim?: number;
  paddles?: boolean; buttons?: number; leds?: boolean; mark?: boolean; studs?: number; stitch?: boolean;
}
const D = Math.PI / 180;
export const STEERING: Record<string, WheelP> = {
  'sw-gt':      { shape: 'd', r: 0.180, grip: [0.0165, 0.0155], thumbs: 0.0045, dish: 0.022, spokes: [{ a: 4, w0: 0.062, w1: 0.040, slot: true }, { a: 176, w0: 0.062, w1: 0.040, slot: true }, { a: 270, w0: 0.050, w1: 0.036, slot: true }], spokeT: 0.012, spokeFin: FIN.dark, hub: 'pad', paddles: true, buttons: 4, mark: true, stitch: true },
  'sw-super':   { shape: 'dd', r: 0.182, grip: [0.0170, 0.0160], thumbs: 0.006, dish: 0.020, spokes: [{ a: 8, w0: 0.070, w1: 0.052, slot: true }, { a: 172, w0: 0.070, w1: 0.052, slot: true }, { a: 256, w0: 0.026, w1: 0.018 }, { a: 284, w0: 0.026, w1: 0.018 }], spokeT: 0.013, spokeFin: 'trim', hub: 'pad', topTrim: 0.2, paddles: true, buttons: 6, leds: true, mark: true, stitch: true },
  'sw-tourer':  { shape: 'round', r: 0.186, grip: [0.0160, 0.0150], thumbs: 0.003, dish: 0.024, spokes: [{ a: 10, w0: 0.058, w1: 0.030 }, { a: 170, w0: 0.058, w1: 0.030 }, { a: 238, w0: 0.032, w1: 0.022 }, { a: 302, w0: 0.032, w1: 0.022 }], spokeT: 0.014, spokeFin: FIN.plastic, hub: 'pad', paddles: true, buttons: 4, stitch: true },
  'sw-classic': { shape: 'round', r: 0.190, grip: [0.0125, 0.0120], dish: 0.050, spokes: [{ a: 0, w0: 0.034, w1: 0.028, holes: 3 }, { a: 180, w0: 0.034, w1: 0.028, holes: 3 }, { a: 270, w0: 0.034, w1: 0.028, holes: 3 }], spokeT: 0.004, spokeFin: FIN.alu, hub: 'horn', studs: 18 },
  'sw-ring':    { shape: 'round', r: 0.196, grip: [0.0105, 0.0105], dish: 0.034, spokes: [{ a: 20, w0: 0.016, w1: 0.012 }, { a: 160, w0: 0.016, w1: 0.012 }, { a: 200, w0: 0.016, w1: 0.012 }, { a: 340, w0: 0.016, w1: 0.012 }], spokeT: 0.004, spokeFin: FIN.chrome, hub: 'horn' },
  'sw-track':   { shape: 'round', r: 0.170, grip: [0.0165, 0.0155], thumbs: 0.003, dish: 0.040, spokes: [{ a: 0, w0: 0.044, w1: 0.034, slot: true }, { a: 180, w0: 0.044, w1: 0.034, slot: true }, { a: 270, w0: 0.044, w1: 0.034, slot: true }], spokeT: 0.0045, spokeFin: FIN.black, hub: 'horn', mark: true, stitch: true },
  'sw-dish':    { shape: 'round', r: 0.170, grip: [0.0160, 0.0150], dish: 0.088, spokes: [{ a: 0, w0: 0.046, w1: 0.036, holes: 3 }, { a: 180, w0: 0.046, w1: 0.036, holes: 3 }, { a: 270, w0: 0.046, w1: 0.036, holes: 3 }], spokeT: 0.0045, spokeFin: FIN.black, hub: 'horn', mark: true, stitch: true },
  'sw-rally':   { shape: 'round', r: 0.175, grip: [0.0170, 0.0165], dish: 0.066, spokes: [{ a: 0, w0: 0.054, w1: 0.040, slot: true }, { a: 180, w0: 0.054, w1: 0.040, slot: true }, { a: 270, w0: 0.040, w1: 0.032, slot: true }], spokeT: 0.0045, spokeFin: FIN.dark, hub: 'horn', buttons: 4, mark: true, stitch: true },
  'sw-gt3':     { shape: 'gt3', r: 0.150, grip: [0.0185, 0.0175], dish: 0.012, spokes: [], spokeT: 0.006, spokeFin: 'trim', hub: 'race', paddles: true, buttons: 10, leds: true },
  'sw-formula': { shape: 'formula', r: 0.142, grip: [0.0190, 0.0190], dish: 0.010, spokes: [], spokeT: 0.022, spokeFin: 'trim', hub: 'race', paddles: true, buttons: 12, leds: true },
  'sw-yoke':    { shape: 'yoke', r: 0.165, grip: [0.0175, 0.0165], thumbs: 0.004, dish: 0.018, spokes: [{ a: 0, w0: 0.066, w1: 0.052, slot: true }, { a: 180, w0: 0.066, w1: 0.052, slot: true }], spokeT: 0.013, spokeFin: FIN.dark, hub: 'pad', paddles: true, buttons: 4, stitch: true },
};
/** the wheel each car leaves the factory with */
export const FACTORY_WHEEL: Record<string, string> = {
  valenza_corsa: 'sw-gt', valenza_fiamma: 'sw-super', valenza_sp3: 'sw-super', valenza_evo37: 'sw-classic', valenza_integrale: 'sw-track', kronos_taurus: 'sw-super', kronos_fulmine: 'sw-gt', falcorn_9r: 'sw-track', falcorn_9r_rs: 'sw-gt',
  falcorn_hellhound: 'sw-tourer', aether_solis: 'sw-super', aether_borealis: 'sw-gt', kaze_ryujin: 'sw-tourer', kaze_kurogane: 'sw-track', kaze_kurogane_re: 'sw-dish', kaze_senkou_tr: 'sw-gt', kestrel_gt: 'sw-gt3', harrier_gt: 'sw-gt3',
  vela_gt: 'sw-formula', hayate: 'sw-track', basilisk_v12: 'sw-super', strix_gt7: 'sw-yoke', tornado_gt: 'sw-tourer', tornado_gt3: 'sw-gt3',
};

/** the rim's centre line, starting at the driver's right and going up; open for wheels whose rim is not a ring */
function rimPath(p: WheelP, R: number): { pts: V3[]; loop: boolean } {
  const out: V3[] = [];
  if (p.shape === 'round' || p.shape === 'd' || p.shape === 'dd') {
    const smin = (a: number, b: number, k: number) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; }, lo = p.shape === 'round' ? 9 : 0.78 * R, hi = p.shape === 'dd' ? 0.90 * R : 9;
    for (let i = 0; i < 72; i++) { const a = (i / 72) * Math.PI * 2; let y = Math.sin(a) * R; y = y < 0 ? -smin(-y, lo, 0.05) : smin(y, hi, 0.03); out.push([Math.cos(a) * R, y, 0]); }
    return { pts: out, loop: true };
  }
  if (p.shape === 'yoke') return { pts: curve([[-0.10, 0.092, 0], [-0.13, 0.098, 0], [-R * 0.97, 0.075, 0], [-R, 0.02, 0], [-R * 0.99, -0.05, 0], [-0.135, -0.108, 0], [-0.08, -0.122, 0], [0, -0.124, 0], [0.08, -0.122, 0], [0.135, -0.108, 0], [R * 0.99, -0.05, 0], [R, 0.02, 0], [R * 0.97, 0.075, 0], [0.13, 0.098, 0], [0.10, 0.092, 0]], 90), loop: false };
  return { pts: [], loop: false };
}

/** knob, dial and button colours of a race wheel */
const BTN: Fin[] = [FIN.red, FIN.green, FIN.blue, FIN.yellow, FIN.white, FIN.orange];
export interface BuiltWheel { group: THREE.Group; r: number; dish: number; leds?: THREE.Mesh; grips: V3[] }

export function buildWheel(id: string, mats: CabinMaterials, scale = 1, mark = '', stitch = '', ledMat?: THREE.Material): BuiltWheel {
  const p = STEERING[id] ?? STEERING['sw-gt'], K = new Kit(), R = p.r - p.grip[0], [gw, gd] = p.grip, spoke = (s: THREE.BufferGeometry) => (p.spokeFin === 'trim' ? K.add('trim', boxUV(s)) : K.add('multi', s, { fin: p.spokeFin as Fin }));
  const { pts, loop } = rimPath(p, R), hubZ = -p.dish; let grips: V3[] = [[-R, 0.01, 0], [R, 0.01, 0]];
  if (pts.length) {
    const N = pts.length, ang = pts.map((q) => Math.atan2(q[1], q[0]) / D), thick = (i: number) => { const a = Math.abs(((ang[i] + 450) % 180) - 90 - 0), t = Math.max(0, 1 - Math.abs(90 - a) / 26); return (p.thumbs ?? 0) * t * t * (3 - 2 * t); };
    const sec = (i: number, extra = 0) => ring(gw + thick(i) * 0.9 + extra, gd + thick(i) * 0.4 + extra, 14), isTrim = (i: number) => !!p.topTrim && Math.abs(Math.sin(ang[i] * D)) > 1 - p.topTrim * 0.55;
    if (!p.topTrim) K.add('grip', sweep(pts, (_, i) => sec(i), { loop }));
    else for (const want of [true, false]) {       // the rim in stretches: grips in leather, crown and foot in the trim material
      let run: number[] = []; const flush = () => { if (run.length > 1) K.add(want ? 'trim' : 'grip', sweep(run.map((k) => pts[k % N]), (_, i) => sec(run[i] % N, want ? -0.0006 : 0))); run = []; };
      const s0 = pts.findIndex((_, i) => isTrim(i) !== isTrim((i + N - 1) % N)); for (let k = 0; k <= N; k++) { const i = s0 + k; if (isTrim(i % N) === want) run.push(i); else { if (run.length) run.push(i); flush(); } } flush();
    }
    if (p.stitch !== false && p.stitch) {           // seam on the inside of the rim: small bars across it
      const n = 120, at = (t: number) => { const f = (loop ? t * N : t * (N - 1)), i = Math.floor(f), a = pts[i % N], b = pts[(i + 1) % N], u = f - i; return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, i % N] as V3; };
      const c: Fin = [stitch ? parseInt(stitch.slice(1), 16) : 0x8a8d92, 0, 0.7];
      for (let k = 0; k < n; k++) { const [x, y, i] = at((k + 0.5) / n); if (p.topTrim && isTrim(i)) continue; const l = Math.hypot(x, y) || 1, d = gw + thick(i) * 0.9 - 0.0002; K.add('multi', new THREE.BoxGeometry(0.0012, 0.0011, 0.007), { fin: c, pos: [x - (x / l) * d, y - (y / l) * d, 0.001], rot: [0, 0, Math.atan2(y, x)] }); }
    }
    if (mark && p.mark !== undefined && loop) {     // the centre mark: a band round the rim's crown
      const i = Math.round(N / 4), a = [-2, -1, 0, 1, 2].map((k) => { const q = pts[(i + k + N) % N], c = pts[i]; return [c[0] + (q[0] - c[0]) * 0.42, c[1] + (q[1] - c[1]) * 0.42, 0] as V3; });
      K.add('multi', sweep(a, () => sec(i, 0.0006), { caps: true }), { fin: [parseInt(mark.slice(1), 16), 0, 0.7] });
    }
    if (p.studs) for (let k = 0; k < p.studs; k++) { const q = pts[Math.round(((k + 0.5) / p.studs) * N) % N]; K.add('multi', disc(0.0022, 0.001, 8), { fin: FIN.chrome, pos: [q[0], q[1], gd + 0.0004] }); }
    grips = [pts.reduce((a, b) => (b[0] < a[0] ? b : a)), pts.reduce((a, b) => (b[0] > a[0] ? b : a))];
  }
  // spokes: flat plates from the hub, rising to the rim
  for (const s of p.spokes) {
    const a = s.a * D, c = Math.cos(a), n = Math.sin(a), r0 = p.hub === 'pad' ? 0.030 : 0.036, hit = pts.reduce((b, q) => { const d = Math.abs(q[0] * n - q[1] * c) + (q[0] * c + q[1] * n < 0 ? 9 : 0); return d < b[0] ? [d, Math.hypot(q[0], q[1])] : b; }, [9, R])[1], L = hit - r0, S = new THREE.Shape();
    S.moveTo(0, -s.w0 / 2); S.bezierCurveTo(L * 0.4, -s.w0 / 2, L * 0.6, -s.w1 / 2, L, -s.w1 / 2); S.lineTo(L, s.w1 / 2); S.bezierCurveTo(L * 0.6, s.w1 / 2, L * 0.4, s.w0 / 2, 0, s.w0 / 2); S.closePath();
    if (s.holes) for (let k = 0; k < s.holes; k++) { const h = new THREE.Path(); h.absarc(L * (0.30 + 0.24 * k), 0, s.w1 * (0.30 - 0.035 * k), 0, Math.PI * 2, true); S.holes.push(h); }
    if (s.slot) S.holes.push(rrect(L * 0.44, s.w1 * 0.42, 0.006, L * 0.60, 0, new THREE.Path()) as unknown as THREE.Path);
    const g = plate(S, p.spokeT), q = g.attributes.position;
    for (let i = 0; i < q.count; i++) { const x = q.getX(i), t = Math.min(1, Math.max(0, x / L)), k = t * t * (3 - 2 * t), z = q.getZ(i) + p.spokeT / 2 + hubZ * (1 - k); const u = x + r0, w = q.getY(i); q.setXYZ(i, u * c - w * n, u * n + w * c, z); }
    g.computeVertexNormals(); spoke(g);
  }
  const btn = (x: number, y: number, z: number, i: number, r = 0.0058) => { K.add('multi', disc(r + 0.0022, 0.002, 16), { fin: FIN.black, pos: [x, y, z + 0.002] }); K.add('multi', disc(r, 0.004, 14), { fin: BTN[i % BTN.length], pos: [x, y, z + 0.005] }); };
  const dial = (x: number, y: number, z: number, i: number) => { K.add('multi', disc(0.0125, 0.002, 20), { fin: BTN[(i + 3) % 6], pos: [x, y, z + 0.002] }); K.add('multi', turned([[0, 0.013], [0.0075, 0.013], [0.0085, 0.011], [0.0100, 0.002], [0.0100, 0]], 12), { fin: FIN.black, pos: [x, y, z] }); K.add('multi', new THREE.BoxGeometry(0.0014, 0.007, 0.001), { fin: FIN.white, pos: [x, y + 0.0035, z + 0.0132] }); };
  let led: { w: number; h: number; pos: V3 } | null = null;
  if (p.hub === 'horn') {
    K.add('multi', turned([[0, hubZ - 0.050], [0.030, hubZ - 0.050], [0.034, hubZ - 0.030], [0.040, hubZ - 0.006], [0.040, hubZ + 0.004], [0.030, hubZ + 0.006], [0, hubZ + 0.006]]), { fin: FIN.black });
    for (let k = 0; k < 6; k++) { const a = k * 60 * D + 0.5; K.add('multi', disc(0.0036, 0.003, 6), { fin: FIN.alu, pos: [Math.cos(a) * 0.035, Math.sin(a) * 0.035, hubZ + 0.0075] }); }
    K.add('multi', turned([[0, hubZ + 0.017], [0.016, hubZ + 0.0165], [0.023, hubZ + 0.013], [0.0255, hubZ + 0.007], [0.0255, hubZ + 0.004]]), { fin: FIN.gloss }); K.add('multi', turned([[0.0258, hubZ + 0.009], [0.0275, hubZ + 0.008], [0.0275, hubZ + 0.004]]), { fin: FIN.chrome });
    crest(K, 0.011, hubZ + 0.0171);
    if (p.buttons) for (let k = 0; k < p.buttons; k++) btn((k % 2 ? 1 : -1) * (0.062 + 0.016 * Math.floor(k / 2)), 0.012, hubZ * 0.62 + 0.003, k, 0.005);
  } else if (p.hub === 'pad') {
    const S = new THREE.Shape(); S.moveTo(-0.054, 0.030); S.bezierCurveTo(-0.030, 0.050, 0.030, 0.050, 0.054, 0.030); S.bezierCurveTo(0.062, 0.010, 0.050, -0.034, 0.030, -0.050); S.bezierCurveTo(0.016, -0.057, -0.016, -0.057, -0.030, -0.050); S.bezierCurveTo(-0.050, -0.034, -0.062, 0.010, -0.054, 0.030); S.closePath();
    const g = plate(S, 0.040, 0.007, 14), q = g.attributes.position; for (let i = 0; i < q.count; i++) { const f = Math.max(0, 1 - (q.getX(i) ** 2 + q.getY(i) ** 2) / 0.0042); if (q.getZ(i) > -0.012) q.setZ(i, q.getZ(i) + 0.006 * f); } g.computeVertexNormals(); g.translate(0, 0, hubZ + 0.016); K.add('grip', boxUV(g));
    K.add('multi', turned([[0, hubZ + 0.0236], [0.0135, hubZ + 0.0232], [0.0150, hubZ + 0.0215], [0.0150, hubZ + 0.018]]), { fin: FIN.chrome }); crest(K, 0.0105, hubZ + 0.0238);
    K.add('multi', turned([[0.034, hubZ - 0.020], [0.040, hubZ - 0.030], [0.040, hubZ - 0.060], [0, hubZ - 0.060]]), { fin: FIN.plastic });
    for (const s of [-1, 1]) {                      // switch pods on the side spokes
      const n = (p.buttons ?? 0) / 2; if (!n) continue; K.add('multi', rbox(0.034, 0.012 * n + 0.012, 0.012, 0.006), { fin: FIN.gloss, pos: [s * 0.082, 0.006, hubZ * 0.5 + 0.002], rot: [0, 0, s * 0.05] });
      for (let k = 0; k < n; k++) K.add('multi', rbox(0.024, 0.0085, 0.004, 0.003), { fin: k ? FIN.dark : FIN.steel, pos: [s * 0.082, 0.006 + (k - (n - 1) / 2) * 0.012, hubZ * 0.5 + 0.0095] });
    }
    if (p.leds) led = { w: 0.10, h: 0.010, pos: [0, R * 0.90 - 0.022 + (p.shape === 'dd' ? 0 : 0.01), 0.004] };
  } else if (p.shape === 'gt3') {
    const S = new THREE.Shape(); S.moveTo(-0.098, 0.052); S.bezierCurveTo(-0.060, 0.078, 0.060, 0.078, 0.098, 0.052); S.lineTo(0.122, 0.046); S.lineTo(0.124, 0.018); S.bezierCurveTo(0.100, 0.008, 0.100, -0.028, 0.120, -0.040); S.lineTo(0.112, -0.074); S.bezierCurveTo(0.060, -0.098, -0.060, -0.098, -0.112, -0.074); S.lineTo(-0.120, -0.040); S.bezierCurveTo(-0.100, -0.028, -0.100, 0.008, -0.124, 0.018); S.lineTo(-0.122, 0.046); S.closePath();
    K.add('trim', boxUV(plate(S, p.spokeT, 0.001, 12)), { pos: [0, 0, 0.004] }); K.add('multi', rbox(0.170, 0.105, 0.026, 0.02), { fin: FIN.black, pos: [0, -0.008, -0.016] });
    for (const s of [-1, 1]) {
      const g: V3[] = curve([[s * 0.098, 0.066, 0.002], [s * 0.126, 0.058, 0.003], [s * 0.139, 0.030, 0], [s * 0.139, -0.010, -0.004], [s * 0.133, -0.050, -0.004], [s * 0.116, -0.082, 0.002]], 26);
      K.add('grip', sweep(g, (t) => { const k = 0.80 + 0.28 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 0.05 * Math.sin(t * Math.PI * 7); return ring(gw * k, gd * k, 14); }));
    }
    raceFace(K, btn, dial, 0.004, p.buttons ?? 8); led = { w: 0.12, h: 0.011, pos: [0, 0.058, 0.0052] }; grips = [[-0.139, 0.0, 0], [0.139, 0.0, 0]];
  } else {
    const S = rrect(0.200, 0.128, 0.026); S.holes.push(); K.add('trim', boxUV(plate(S, p.spokeT, 0.004, 8)), { pos: [0, -0.004, 0.006] });
    for (const s of [-1, 1]) {
      const g: V3[] = curve([[s * 0.094, 0.056, -0.006], [s * 0.116, 0.054, -0.004], [s * 0.128, 0.032, -0.002], [s * 0.129, -0.010, -0.004], [s * 0.122, -0.052, -0.006], [s * 0.100, -0.070, -0.008]], 26);
      K.add('grip', sweep(g, (t) => { const k = 0.82 + 0.24 * Math.sin(Math.PI * t) + 0.06 * Math.sin(t * Math.PI * 9); return ring(gw * k, gd * k, 14); }));
    }
    raceFace(K, btn, dial, 0.006, p.buttons ?? 10); led = { w: 0.13, h: 0.011, pos: [0, 0.0475, 0.0072] }; grips = [[-0.129, 0.0, 0], [0.129, 0.0, 0]];
  }
  if (p.hub === 'race') { K.add('multi', turned([[0, -0.028], [0.034, -0.028], [0.036, -0.034], [0.032, -0.060], [0.040, -0.064], [0.040, -0.074], [0, -0.074]]), { fin: FIN.alu }); }
  if (p.paddles) for (const s of [-1, 1]) {
    const x0 = p.shape === 'gt3' || p.shape === 'formula' ? 0.070 : 0.074, S = new THREE.Shape(); S.moveTo(0, -0.016); S.lineTo(0.022, -0.020); S.bezierCurveTo(0.046, -0.030, 0.052, -0.030, 0.056, -0.018); S.bezierCurveTo(0.062, 0.006, 0.058, 0.040, 0.046, 0.066); S.bezierCurveTo(0.040, 0.072, 0.032, 0.068, 0.030, 0.056); S.bezierCurveTo(0.028, 0.030, 0.018, 0.018, 0, 0.016); S.closePath();
    const g = plate(S, 0.0035, 0.001, 8); if (s < 0) { g.scale(-1, 1, 1); for (let i = 0, q = g.attributes; i < q.position.count; i += 3) for (const k of ['position', 'normal', 'uv']) { const t = q[k]; for (let c = 0; c < t.itemSize; c++) { const w = t.getComponent(i + 1, c); t.setComponent(i + 1, c, t.getComponent(i + 2, c)); t.setComponent(i + 2, c, w); } } }
    K.add('trim', boxUV(g), { pos: [s * x0, 0, -gd - 0.022] }); K.add('multi', rbox(0.05, 0.022, 0.012, 0.004), { fin: FIN.dark, pos: [s * (x0 - 0.016), 0, -gd - 0.030] });
  }
  const group = K.build(mats.slots, 'steer'); group.scale.setScalar(scale); let leds: THREE.Mesh | undefined;
  if (led && ledMat) { leds = new THREE.Mesh(new THREE.PlaneGeometry(led.w, led.h), ledMat); leds.position.set(...led.pos); leds.name = 'wheel_driver_steer_leds'; group.add(leds); }
  return { group, r: p.r * scale, dish: p.dish * scale, leds, grips: grips.map((g) => g.map((c) => c * scale) as V3) };
}
/** the ISO horn sign on the horn button: no maker's mark, and not close to one */
function crest(K: Kit, r: number, z: number) {
  const put = (S: THREE.Shape) => K.add('multi', plate(S, 0.0008, 0.0002, 6), { fin: FIN.chrome, pos: [0, 0, z + 0.0006] });
  const bell = new THREE.Shape(); bell.moveTo(-0.66 * r, 0.34 * r); bell.lineTo(-0.66 * r, -0.34 * r); bell.quadraticCurveTo(-0.44 * r, -0.10 * r, -0.10 * r, -0.075 * r); bell.lineTo(0.62 * r, -0.075 * r); bell.lineTo(0.62 * r, 0.075 * r); bell.lineTo(-0.10 * r, 0.075 * r); bell.quadraticCurveTo(-0.44 * r, 0.10 * r, -0.66 * r, 0.34 * r); put(bell);
  const coil = new THREE.Shape(); coil.absellipse(0.20 * r, 0, 0.30 * r, 0.27 * r, 0, Math.PI * 2, false, 0); const hole = new THREE.Path(); hole.absellipse(0.20 * r, 0, 0.20 * r, 0.17 * r, 0, Math.PI * 2, true, 0); coil.holes.push(hole); put(coil);
}
function raceFace(K: Kit, btn: (x: number, y: number, z: number, i: number, r?: number) => void, dial: (x: number, y: number, z: number, i: number) => void, z: number, n: number) {
  K.add('multi', rbox(0.100, 0.054, 0.004, 0.005), { fin: FIN.gloss, pos: [0, 0.014, z + 0.001] });                 // the screen's frame (gauges.ts lights it)
  for (let k = 0; k < n; k++) { const s = k % 2 ? 1 : -1, row = Math.floor(k / 2); btn(s * (row < 2 ? 0.074 : 0.030 + 0.022 * (row - 2)), row === 0 ? 0.036 : row === 1 ? 0.014 : -0.026, z, k); }
  dial(-0.046, -0.050, z, 0); dial(0, -0.056, z, 1); dial(0.046, -0.050, z, 2);
}
