// Live instruments. A dial face is drawn once per style; pointers are small meshes turned by the core's own gauge needles
// (rs/cluster.hpp: they lag and overshoot like real ones); rev bars and shift lights are filled in the shader; only the
// digits are redrawn, at most ten times a second and only when a value changed.
import * as THREE from 'three/webgpu';
import { abs, float, floor, fract, mix, smoothstep, step, texture, uniform, uv, vec2, vec3 } from 'three/tsl';
import { OUT } from '../../physics/core';
import { FIN, Kit, loft, plate, rbox, rrect, turned, type V3 } from './kit';
import type { CabinMaterials } from './materials';

type F = THREE.Node<'float'>; const f = (x: unknown) => x as F;
interface Dial { x: number; y: number; r: number; what: 'rpm' | 'speed' | 'fuel' | 'water' | 'boost' | 'oil'; a0: number; a1: number; needle?: boolean; minor?: boolean }
interface Style {
  ink: string; bg: string; dials: Dial[]; font: string; ring?: string; needle: string;
  /** shader bar: a strip [x0, y0, x1, y1] or an arc round a dial [x, y, inner, outer] in panel shares */
  bar?: { kind: 'strip' | 'arc'; box: [number, number, number, number]; cells?: number };
  /** digits: what, where (centre, share of the panel), size (share of the height) */
  digits: { what: 'gear' | 'speed' | 'rpm' | 'water' | 'oil' | 'fuel' | 'boost' | 'lap' | 'tyres'; x: number; y: number; h: number; label?: string }[];
  hood?: boolean;
}
const A0 = 225, A1 = -45, W = 1024, H = 436;
export const GAUGES: Record<string, Style> = {
  'gg-sport':  { ink: '#f2f3f5', bg: '#050608', needle: '#ff3b22', font: 'italic 700', dials: [{ x: 0.5, y: 0.50, r: 0.46, what: 'rpm', a0: A0, a1: A1, needle: true }, { x: 0.15, y: 0.55, r: 0.30, what: 'water', a0: 210, a1: -30, needle: true, minor: true }, { x: 0.85, y: 0.55, r: 0.30, what: 'fuel', a0: 210, a1: -30, needle: true, minor: true }], digits: [{ what: 'gear', x: 0.5, y: 0.52, h: 0.20 }, { what: 'speed', x: 0.5, y: 0.78, h: 0.14, label: 'u' }] },
  'gg-twin':   { ink: '#f4f1e6', bg: '#0a0a0b', needle: '#ff5a1f', font: '600', ring: '#c9ccd2', dials: [{ x: 0.245, y: 0.5, r: 0.45, what: 'speed', a0: A0, a1: A1, needle: true }, { x: 0.755, y: 0.5, r: 0.45, what: 'rpm', a0: A0, a1: A1, needle: true }], digits: [{ what: 'gear', x: 0.5, y: 0.34, h: 0.17 }, { what: 'fuel', x: 0.5, y: 0.66, h: 0.08, label: 'FUEL L' }, { what: 'water', x: 0.5, y: 0.86, h: 0.08, label: 'WATER °C' }] },
  'gg-cream':  { ink: '#1a1712', bg: '#efe6cf', needle: '#b3160f', font: '600', ring: '#dfe3e8', dials: [{ x: 0.245, y: 0.5, r: 0.46, what: 'speed', a0: A0, a1: A1, needle: true }, { x: 0.755, y: 0.5, r: 0.46, what: 'rpm', a0: A0, a1: A1, needle: true }], digits: [{ what: 'gear', x: 0.5, y: 0.5, h: 0.16 }] },
  'gg-retro':  { ink: '#39ff9a', bg: '#02100a', needle: '#39ff9a', font: '700', dials: [], bar: { kind: 'strip', box: [0.04, 0.70, 0.96, 0.94], cells: 40 }, digits: [{ what: 'speed', x: 0.26, y: 0.52, h: 0.42, label: 'u' }, { what: 'gear', x: 0.56, y: 0.52, h: 0.36, label: 'GEAR' }, { what: 'water', x: 0.79, y: 0.42, h: 0.12, label: 'TEMP' }, { what: 'fuel', x: 0.79, y: 0.68, h: 0.12, label: 'FUEL' }] },
  'gg-race':   { ink: '#f5f7fa', bg: '#030406', needle: '#ffffff', font: '700', dials: [], bar: { kind: 'strip', box: [0.03, 0.80, 0.97, 0.96], cells: 60 }, digits: [{ what: 'gear', x: 0.5, y: 0.56, h: 0.58 }, { what: 'speed', x: 0.18, y: 0.42, h: 0.22, label: 'u' }, { what: 'rpm', x: 0.82, y: 0.42, h: 0.18, label: 'RPM' }, { what: 'water', x: 0.10, y: 0.76, h: 0.12, label: 'WATER' }, { what: 'oil', x: 0.27, y: 0.76, h: 0.12, label: 'OIL' }, { what: 'fuel', x: 0.73, y: 0.76, h: 0.12, label: 'FUEL' }, { what: 'boost', x: 0.90, y: 0.76, h: 0.12, label: 'BOOST' }] },
  'gg-modern': { ink: '#eaf4ff', bg: '#04070d', needle: '#38bdf8', font: '300', dials: [{ x: 0.5, y: 0.5, r: 0.47, what: 'rpm', a0: A0, a1: A1 }], bar: { kind: 'arc', box: [0.5, 0.5, 0.40, 0.47] }, digits: [{ what: 'gear', x: 0.5, y: 0.43, h: 0.34 }, { what: 'speed', x: 0.5, y: 0.76, h: 0.17, label: 'u' }, { what: 'tyres', x: 0.14, y: 0.5, h: 0.10, label: 'TYRES °C' }, { what: 'oil', x: 0.86, y: 0.34, h: 0.12, label: 'OIL °C' }, { what: 'fuel', x: 0.86, y: 0.70, h: 0.12, label: 'FUEL L' }] },
};
export const FACTORY_GAUGES: Record<string, string> = {
  valenza_corsa: 'gg-sport', valenza_fiamma: 'gg-sport', valenza_sp3: 'gg-modern', valenza_evo37: 'gg-twin', valenza_integrale: 'gg-twin', kronos_taurus: 'gg-modern', kronos_fulmine: 'gg-modern', falcorn_9r: 'gg-sport', falcorn_9r_rs: 'gg-sport', falcorn_hellhound: 'gg-twin',
  aether_solis: 'gg-modern', aether_borealis: 'gg-modern', kaze_ryujin: 'gg-twin', kaze_kurogane: 'gg-twin', kaze_kurogane_re: 'gg-sport', kaze_senkou_tr: 'gg-modern', kestrel_gt: 'gg-race', harrier_gt: 'gg-race', vela_gt: 'gg-race', hayate: 'gg-twin', basilisk_v12: 'gg-sport', strix_gt7: 'gg-modern', tornado_gt: 'gg-twin', tornado_gt3: 'gg-race',
};
const RANGE: Record<string, [number, number, string]> = { fuel: [0, 1, 'FUEL'], water: [40, 130, '°C'], oil: [40, 150, 'OIL °C'], boost: [-1, 2, 'BAR'] };

const canvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return { c, g: c.getContext('2d')!, t }; };
const D = Math.PI / 180;

function drawDial(g: CanvasRenderingContext2D, s: Style, d: Dial, max: number, red: number, ink: string, unit: string) {
  const cx = d.x * W, cy = d.y * H, R = d.r * H, at = (t: number) => (d.a0 + (d.a1 - d.a0) * t) * D, P = (t: number, r: number): [number, number] => [cx + Math.cos(at(t)) * r * R, cy - Math.sin(at(t)) * r * R];
  if (s.ring) { const q = g.createLinearGradient(cx - R, cy - R, cx + R, cy + R); q.addColorStop(0, '#fff'); q.addColorStop(0.5, '#5a5d63'); q.addColorStop(1, s.ring); g.strokeStyle = q; g.lineWidth = R * 0.05; g.beginPath(); g.arc(cx, cy, R * 1.0, 0, 7); g.stroke(); }
  g.fillStyle = g.strokeStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
  const big = d.what === 'rpm' ? 1000 : d.what === 'speed' ? (max > 260 ? 40 : 20) : 0, line = (t: number, a: number, b: number, w: number, c = ink) => { g.strokeStyle = c; g.lineWidth = w * R; g.beginPath(); g.moveTo(...P(t, a)); g.lineTo(...P(t, b)); g.stroke(); };
  if (big) {
    if (d.what === 'rpm') { g.strokeStyle = '#e0201b'; g.lineWidth = R * 0.055; g.beginPath(); g.arc(cx, cy, R * 0.925, -at(Math.min(1, red / max)), -at(1)); g.stroke(); }
    for (let v = 0; v <= max + 1; v += big / 4) { const major = Math.abs(v / big - Math.round(v / big)) < 1e-6, half = Math.abs((v / big) * 2 - Math.round((v / big) * 2)) < 1e-6; line(v / max, major ? 0.80 : half ? 0.86 : 0.89, 0.945, major ? 0.022 : 0.010, d.what === 'rpm' && v >= red ? '#ff4a3d' : ink);
      if (major) { g.fillStyle = d.what === 'rpm' && v >= red ? '#ff5a4a' : ink; g.font = `${s.font} ${R * (d.what === 'rpm' ? 0.155 : 0.115)}px Rajdhani, Oswald, Arial`; g.fillText(String(d.what === 'rpm' ? v / 1000 : v), ...P(v / max, 0.665)); } }
    g.fillStyle = ink; g.globalAlpha = 0.65; g.font = `600 ${R * 0.075}px Rajdhani, Arial`; g.fillText(d.what === 'rpm' ? 'x1000 r/min' : unit, cx, cy - R * 0.30); g.globalAlpha = 1;
  } else {
    const [lo, hi, name] = RANGE[d.what]; for (let i = 0; i <= 8; i++) line(i / 8, i % 4 ? 0.86 : 0.76, 0.94, i % 4 ? 0.014 : 0.03, d.what === 'fuel' ? (i === 0 ? '#ff4a3d' : ink) : i >= 7 ? '#ff4a3d' : ink);
    g.font = `600 ${R * 0.18}px Rajdhani, Arial`; g.fillText(d.what === 'fuel' ? 'E' : String(lo), ...P(0, 0.52)); g.fillText(d.what === 'fuel' ? 'F' : String(hi), ...P(1, 0.52)); g.globalAlpha = 0.7; g.fillText(name, cx, cy + R * 0.42); g.globalAlpha = 1;
  }
}
/** a pointer: long thin plate with a hub, glowing */
export function pointer(r: number, color: string, bright = 1.6) {
  const s = new THREE.Shape(); s.moveTo(-r * 0.16, -r * 0.022); s.lineTo(r * 0.86, -r * 0.008); s.lineTo(r * 0.86, r * 0.008); s.lineTo(-r * 0.16, r * 0.022); s.closePath();
  const g = new THREE.Group(), n = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshBasicMaterial({ reflectivity: 0, color: new THREE.Color(color).multiplyScalar(bright), side: THREE.DoubleSide, toneMapped: false })), h = new THREE.Mesh(new THREE.CircleGeometry(r * 0.10, 20), new THREE.MeshBasicMaterial({ reflectivity: 0, color: 0x0b0c0e }));
  h.position.z = 0.0006; g.add(n, h); return g;
}

export interface GaugeInfo { redline: number; mph: boolean; lap?: string }
/** The instrument cluster: a panel of `w` x `h` metres in its own frame (+z to the driver). */
export class Cluster {
  readonly group = new THREE.Group();
  private face = canvas(W, H); private live = canvas(W / 2, H / 2); private dark = uniform(1); private fill = uniform(0); private red = uniform(0.85); private ink = uniform(new THREE.Color('#fff'));
  private needles: { d: Dial; o: THREE.Object3D; v: number }[] = []; private key = ''; private last = ''; private at = 0; private style: Style = GAUGES['gg-sport']; private tint = ''; private max = 0; private vmax = 0;
  private barKind = uniform(0); private box = uniform(new THREE.Vector4()); private cellsN = uniform(40);
  constructor(readonly w: number, readonly h: number, mats: CabinMaterials, hood: boolean, frame = true) {
    const m = new THREE.MeshBasicNodeMaterial({ reflectivity: 0, name: 'gauge_face', toneMapped: false }), p = uv(), F0 = texture(this.face.t, p).rgb, L = texture(this.live.t, p), B = this.box, asp = float(w / h);
    // strip: filled from the left; arc: filled clockwise from the lower left. Cells give the segmented look.
    const su = f(p.x.sub(B.x).div(B.z.sub(B.x))), sv = f(p.y.sub(B.y).div(B.w.sub(B.y))), inStrip = f(step(0, su).mul(step(su, 1)).mul(step(0, sv)).mul(step(sv, 1)).mul(smoothstep(0.08, 0.16, abs(fract(su.mul(this.cellsN)).sub(0.5)).oneMinus().sub(0.42))));
    const q = vec2(p.x.sub(B.x).mul(asp), p.y.sub(B.y)), rad = q.length(), ang = f(q.y.atan(q.x)), t = f(float(225 * D).sub(ang).mod(Math.PI * 2).div(270 * D)), inArc = f(smoothstep(B.z.sub(0.004), B.z.add(0.004), rad).mul(smoothstep(B.w.add(0.004), B.w.sub(0.004), rad)).mul(step(t, 1)));
    const pos = f(mix(su, t, this.barKind)), on = f(mix(inStrip, inArc, this.barKind)), lit = f(step(pos, this.fill)), col = mix(vec3(this.ink as unknown as THREE.Node<'vec3'>), vec3(1, 0.07, 0.03), smoothstep(this.red.sub(0.06), this.red, pos));
    m.colorNode = F0.add(L.rgb).add(col.mul(on).mul(lit.mul(1.5).add(0.06))).mul(this.dark);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m); face.name = 'wheel_driver_gauge'; this.group.add(face);
    if (!frame) return; const K = new Kit(), S = rrect(w + 0.016, h + 0.016, 0.012); S.holes.push(rrect(w - 0.002, h - 0.002, 0.007, 0, 0, new THREE.Path()) as unknown as THREE.Path); K.add('multi', plate(S, 0.012, 0.002, 8), { fin: FIN.black, pos: [0, 0, 0.006] }); K.add('multi', rbox(w + 0.012, h + 0.012, 0.010, 0.010), { fin: FIN.plastic, pos: [0, 0, -0.007] });
    if (hood) {   // a cowl over the panel, as deep as a hand
      const pts: V3[][] = []; for (const [z, k] of [[-0.015, 0], [0.070, 0.004], [0.074, 0.010], [-0.015, 0.012]]) { const r: V3[] = []; for (let i = 0; i <= 24; i++) { const a = Math.PI * (i / 24), c = Math.cos(a), s = Math.sin(a), e = 0.42; r.push([Math.sign(c) * Math.pow(Math.abs(c), e) * (w / 2 + 0.014 + k), -h * 0.36 + Math.pow(s, e) * (h * 0.86 + 0.012 + k) - (z > 0.05 ? 0.004 : 0), z]); } pts.push(r); } K.add('soft', loft(pts));
    }
    this.group.add(K.build(mats.slots, 'cluster'));
  }
  set(id: string, tint: string, info: GaugeInfo, out?: Float64Array) {
    const max = (out && out[OUT.tachMax] > 0 ? out[OUT.tachMax] : Math.ceil((info.redline + 1000) / 1000) * 1000), kmh = out && out[OUT.speedoMax] > 0 ? out[OUT.speedoMax] : 360, vmax = info.mph ? Math.ceil(kmh / 1.609 / 20) * 20 : kmh, key = `${id}|${tint}|${max}|${vmax}|${info.redline}`;
    if (key === this.key) return; this.key = key; this.tint = tint; this.max = max; this.vmax = vmax; const s = this.style = GAUGES[id] ?? GAUGES['gg-sport'], g = this.face.g, dark = id !== 'gg-cream', ink = tint && dark ? tint : s.ink;
    g.fillStyle = s.bg; g.fillRect(0, 0, W, H); if (dark) { const q = g.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, W * 0.6); q.addColorStop(0, 'rgba(255,255,255,.055)'); q.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = q; g.fillRect(0, 0, W, H); }
    for (const n of this.needles) this.group.remove(n.o); this.needles = [];
    for (const d of s.dials) { drawDial(g, s, d, d.what === 'rpm' ? max : vmax, info.redline, ink, info.mph ? 'mph' : 'km/h'); if (d.needle) { const o = pointer(d.r * this.h, s.needle, dark ? 1.7 : 0.8); o.position.set((d.x - 0.5) * this.w, (0.5 - d.y) * this.h, 0.003); this.group.add(o); this.needles.push({ d, o, v: 0 }); } }
    g.textAlign = 'center'; g.textBaseline = 'middle'; for (const k of s.digits) if (k.label) { g.fillStyle = ink; g.globalAlpha = 0.6; g.font = `600 ${H * 0.052}px Rajdhani, Arial`; g.fillText(k.label === 'u' ? (info.mph ? 'MPH' : 'KM/H') : k.label, k.x * W, k.y * H + H * (k.h * 0.5 + 0.045)); g.globalAlpha = 1; }
    this.face.t.needsUpdate = true; this.ink.value.set(ink); this.red.value = info.redline / max; this.barKind.value = s.bar?.kind === 'arc' ? 1 : 0; this.box.value.set(...(s.bar ? [s.bar.box[0], s.bar.kind === 'arc' ? 1 - s.bar.box[1] : s.bar.box[1], s.bar.box[2], s.bar.box[3]] : [2, 2, 3, 3]) as [number, number, number, number]); this.cellsN.value = s.bar?.cells ?? 40; this.last = '';
  }
  moving() { return this.needles.map((n) => n.o); }
  /** `on`: ignition; draws nothing new when no camera can see it (`seen`) */
  update(out: Float64Array, info: GaugeInfo, now: number, on: boolean, seen: boolean, fuelMax = 60) {
    this.dark.value = on ? 1 : 0.05; if (!seen) return; const s = this.style, v = (what: string) => what === 'rpm' ? (out[OUT.tachMax] > 0 ? out[OUT.tachNeedle] : out[OUT.rpm]) / this.max : what === 'speed' ? (out[OUT.speedoMax] > 0 ? out[OUT.speedoNeedle] : Math.abs(out[OUT.speed]) * 3.6) / (info.mph ? 1.609344 : 1) / this.vmax : what === 'fuel' ? out[OUT.fuelLiters] / fuelMax : (raw(out, what) - RANGE[what][0]) / (RANGE[what][1] - RANGE[what][0]);
    for (const n of this.needles) { const t = on ? Math.min(1.03, Math.max(0, v(n.d.what) || 0)) : 0; n.v = t; n.o.rotation.z = (n.d.a0 + (n.d.a1 - n.d.a0) * t) * D; }
    this.fill.value = on ? Math.min(1, v('rpm') || 0) : 0;
    if (now - this.at < 100) return; this.at = now;
    const text = s.digits.map((k) => { if (!on) return ''; const x = k.what; if (x === 'gear') { const g = Math.round(out[OUT.gear]); return g < 0 ? 'R' : g === 0 ? 'N' : String(g); } if (x === 'speed') return String(Math.round(Math.abs(out[OUT.speedIndicated] || out[OUT.speed] * 3.6) / (info.mph ? 1.609344 : 1))); if (x === 'rpm') return String(Math.round(out[OUT.rpm] / 50) * 50); if (x === 'fuel') return out[OUT.fuelLiters].toFixed(0); if (x === 'boost') return out[OUT.boostBar].toFixed(1); if (x === 'tyres') return [0, 1, 2, 3].map((i) => Math.round(out[OUT.treadSurface(i)])).join(' '); if (x === 'lap') return info.lap ?? ''; return String(Math.round(raw(out, x))); }), key = text.join('|');
    if (key === this.last) return; this.last = key; const g = this.live.g, w = W / 2, h = H / 2; g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.textAlign = 'center'; g.textBaseline = 'middle';
    s.digits.forEach((k, i) => { g.fillStyle = this.tint && s !== GAUGES['gg-cream'] ? this.tint : s === GAUGES['gg-cream'] ? '#e8b070' : s.ink; const big = k.what === 'gear'; if (k.what === 'tyres') { const T = text[i].split(' '); g.font = `600 ${h * k.h}px Rajdhani, Arial`; T.forEach((q, j) => g.fillText(q, (k.x + (j % 2 ? 0.045 : -0.045)) * w, (k.y + (j > 1 ? 0.09 : -0.09)) * h)); return; } g.font = `${big ? '700' : s.font} ${h * k.h * 1.15}px Rajdhani, Oswald, Arial`; g.fillText(text[i], k.x * w, k.y * h); });
    this.live.t.needsUpdate = true;
  }
}
const raw = (o: Float64Array, w: string) => w === 'water' ? 60 + 60 * (o[OUT.waterNeedle] || 0) : w === 'oil' ? o[OUT.oilTemp] : w === 'boost' ? o[OUT.boostBar] : 0;



/** Extra round gauges on the pillar or the dash. */
export class Pod {
  readonly group = new THREE.Group(); private n; get needle() { return this.n; } private face = canvas(256, 256); private dark = uniform(1);
  constructor(readonly what: 'boost' | 'oil' | 'water' | 'fuel', r: number, mats: CabinMaterials, tint = '#f2f3f5') {
    const g = this.face.g, d: Dial = { x: 128 / W, y: 128 / H, r: 122 / H, what, a0: A0, a1: A1 }; g.fillStyle = '#060709'; g.fillRect(0, 0, 256, 256); drawDial(g, GAUGES['gg-sport'], d, 1, 1, tint, ''); this.face.t.needsUpdate = true;
    const m = new THREE.MeshBasicNodeMaterial({ reflectivity: 0, name: 'gauge_pod', toneMapped: false }); m.colorNode = texture(this.face.t, uv()).rgb.mul(this.dark); this.group.add(new THREE.Mesh(new THREE.CircleGeometry(r * 0.93, 32), m));
    const K = new Kit(); K.add('multi', turned([[r * 0.92, 0.002], [r * 0.95, 0.007], [r, 0.006], [r, -0.02], [r * 0.7, -0.045], [0, -0.05]], 28), { fin: FIN.black }); this.group.add(K.build(mats.slots, 'pod'));
    this.n = pointer(r * 0.92, '#ff3b22'); this.n.position.z = 0.002; this.group.add(this.n);
  }
  update(out: Float64Array, on: boolean, fuelMax = 60) { this.dark.value = on ? 1 : 0.05; const [lo, hi] = RANGE[this.what], t = on ? Math.min(1, Math.max(0, this.what === 'fuel' ? out[OUT.fuelLiters] / fuelMax : (raw(out, this.what) - lo) / (hi - lo))) : 0; this.n.rotation.z = (A0 + (A1 - A0) * t) * D; }
}

/** shift lights: green, yellow, red from both ends, all blue and flashing at the limiter. One material for every strip. */
export class ShiftLights {
  readonly frac = uniform(0); readonly flash = uniform(0); readonly mat = new THREE.MeshBasicNodeMaterial({ reflectivity: 0, name: 'shift_lights', toneMapped: false, transparent: true });
  constructor() {
    const n = 12, x = uv().x.mul(n), i = floor(x), q = vec2(fract(x).sub(0.5), uv().y.sub(0.5).mul(0.9)), dot = f(smoothstep(0.40, 0.30, q.length())), side = f(abs(i.sub((n - 1) / 2)).div((n - 1) / 2)), at = f(float(1).sub(side)), on = f(step(at, this.frac.mul(1.02).sub(0.02)));
    const col = mix(mix(vec3(0.05, 1.6, 0.2), vec3(1.8, 1.1, 0.05), step(0.34, at)), vec3(2.2, 0.06, 0.04), step(0.67, at)); this.mat.colorNode = mix(vec3(0.018), mix(col, vec3(0.25, 0.5, 3.2), this.flash), on); this.mat.opacityNode = dot;
  }
  update(out: Float64Array, redline: number, now: number, on: boolean) { const r = out[OUT.rpm] / redline; this.frac.value = on ? Math.min(1, Math.max(0, (r - 0.70) / 0.26)) : 0; this.flash.value = r > 0.975 && (now % 130) < 75 ? 1 : 0; if (r > 0.975 && (now % 130) >= 75) this.frac.value = 0; }
}
