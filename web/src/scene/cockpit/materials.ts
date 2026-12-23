// What cabins are made of. Leather, suede, cloth and carpet are scans (ambientCG, CC0; tools/assets/build_cabin_scans.py); until
// one has loaded, and for carbon, wood and metal, the pattern is drawn in code. Each car has its own few materials, whose colours
// are uniforms and whose patterns are texture swaps: choosing one compiles nothing.
import * as THREE from 'three/webgpu';
import { attribute, dot, float, materialColor, mix, normalMap, normalView, positionViewDirection, smoothstep, texture, uniform, uv, vec3 } from 'three/tsl';
import { loadKTX2 } from '../loaders';
import { pubUrl } from '../../assetBase';
import type { Slot } from './kit';

const rgb = (u: unknown) => u as THREE.Node<'vec3'>;
type Tex = { map: THREE.Texture; normal: THREE.Texture; rough: number; sheen: number; metal?: number; coat?: number; size: number; scan?: boolean };
/** Light that reaches everything inside at night: instruments, screens, the street through the glass (cockpit.ts sets it). */
export const cabinFill = uniform(new THREE.Color(0x000000));
/** what a cabin's shade and lamps do to its surfaces (room.ts) */
export interface CabinLight { light: THREE.Node<'float'>; lamps: THREE.Node<'vec3'> }
export const filled = (base: unknown, room?: CabinLight | null, metal?: THREE.Node<'float'>) => { const f = rgb(base).mul(rgb(cabinFill)).mul(dot(normalView, positionViewDirection).abs().mul(0.7).add(0.3)); return room ? f.mul(room.light.mul(0.75).add(0.25)).add(rgb(base).mul(metal ? room.lamps.mul(metal.mul(-0.88).add(1)) : room.lamps)) : f; };
const N = 256;
let seed = 7;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const wrap = (i: number) => ((i % N) + N) % N;

function noise(cells: number) { const g = new Float32Array(cells * cells).map(rnd); return (x: number, y: number) => { const fx = (x / N) * cells, fy = (y / N) * cells, a = Math.floor(fx), b = Math.floor(fy), s = (t: number) => t * t * (3 - 2 * t), u = s(fx - a), w = s(fy - b), at = (i: number, j: number) => g[(j % cells) * cells + (i % cells)]; return at(a, b) * (1 - u) * (1 - w) + at(a + 1, b) * u * (1 - w) + at(a, b + 1) * (1 - u) * w + at(a + 1, b + 1) * u * w; }; }
/** nearest / second nearest point of a jittered grid: leather cells, forged carbon chips */
function cells(n: number) {
  const px = new Float32Array(n * n * 3); for (let i = 0; i < n * n; i++) { px[i * 3] = rnd(); px[i * 3 + 1] = rnd(); px[i * 3 + 2] = rnd(); }
  return (x: number, y: number): [number, number, number] => { const fx = (x / N) * n, fy = (y / N) * n, a = Math.floor(fx), b = Math.floor(fy); let d1 = 9, d2 = 9, id = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const k = (((b + j + n) % n) * n + ((a + i + n) % n)) * 3, dx = a + i + px[k] - fx, dy = b + j + px[k + 1] - fy, d = dx * dx + dy * dy; if (d < d1) { d2 = d1; d1 = d; id = px[k + 2]; } else if (d < d2) d2 = d; }
    return [Math.sqrt(d1), Math.sqrt(d2), id]; };
}
/** height (and shade) per texel to a colour and a normal map; `size`: metres one tile covers */
function make(h: (x: number, y: number) => number, bump: number, shade: (x: number, y: number, h: number) => [number, number, number] | number, o: { rough: number; sheen?: number; metal?: number; coat?: number; size: number }): Tex {
  const H = new Float32Array(N * N), c = new Uint8ClampedArray(N * N * 4), n = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) H[y * N + x] = h(x, y);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4, s = shade(x, y, H[y * N + x]), [r, g, b] = typeof s === 'number' ? [s, s, s] : s; c[i] = r * 255; c[i + 1] = g * 255; c[i + 2] = b * 255; c[i + 3] = 255;
    const dx = (H[y * N + wrap(x + 1)] - H[y * N + wrap(x - 1)]) * bump, dy = (H[wrap(y + 1) * N + x] - H[wrap(y - 1) * N + x]) * bump, l = Math.hypot(dx, dy, 1); n[i] = (-dx / l * 0.5 + 0.5) * 255; n[i + 1] = (-dy / l * 0.5 + 0.5) * 255; n[i + 2] = (1 / l * 0.5 + 0.5) * 255; n[i + 3] = 255;
  }
  const t = (d: Uint8ClampedArray, srgb: boolean) => { const k = new THREE.DataTexture(new Uint8Array(d.buffer as ArrayBuffer), N, N, THREE.RGBAFormat); k.wrapS = k.wrapT = THREE.RepeatWrapping; k.generateMipmaps = true; k.minFilter = THREE.LinearMipmapLinearFilter; k.magFilter = THREE.LinearFilter; k.anisotropy = 4; if (srgb) k.colorSpace = THREE.SRGBColorSpace; k.needsUpdate = true; return k; };
  return { map: t(c, true), normal: t(n, false), rough: o.rough, sheen: o.sheen ?? 0, metal: o.metal, coat: o.coat, size: o.size };
}
const tri = (t: number) => Math.abs((((t % 1) + 1) % 1) * 2 - 1);
const sm = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

/** patterns by id, built the first time one is used */
const RECIPES: Record<string, () => Tex> = {
  leather: () => { const c = cells(46), n = noise(8); return make((x, y) => { const [a, b] = c(x, y); return sm(0.02, 0.35, b - a) * 0.8 + n(x, y) * 0.25; }, 1.5, (x, y, h) => 0.80 + 0.2 * h, { rough: 0.5, sheen: 0.05, size: 0.09 }); },
  suede: () => { const a = noise(128), b = noise(24); return make((x, y) => a(x, y) * 0.7 + b(x, y) * 0.3, 1.1, (x, y, h) => 0.74 + 0.26 * h, { rough: 0.96, sheen: 0.7, size: 0.06 }); },
  perforated: () => make((x, y) => { const row = Math.floor((y / N) * 8), u = ((x / N) * 8 + (row % 2) / 2) % 1 - 0.5, v = ((y / N) * 8) % 1 - 0.5; return sm(0.16, 0.24, Math.hypot(u, v)); }, 2.4, (x, y, h) => 0.18 + 0.8 * h, { rough: 0.5, size: 0.05 }),
  ribbed: () => make((x) => Math.sqrt(Math.max(0, 1 - Math.pow(tri((x / N) * 4), 4))), 5, (x, y, h) => 0.55 + 0.45 * h, { rough: 0.5, size: 0.14 }),
  quilted: () => make((x, y) => { const a = tri((x + y) / N * 2), b = tri((x - y) / N * 2); return Math.sqrt(Math.max(0, (1 - Math.pow(a, 5)) * (1 - Math.pow(b, 5)))); }, 6, (x, y, h) => { const a = tri((x + y) / N * 2), b = tri((x - y) / N * 2), st = Math.max(a, b) > 0.93 && Math.floor((x - y * 0.3) / 5) % 2 ? 0.25 : 0; return Math.min(1, 0.6 + 0.4 * h + st); }, { rough: 0.48, size: 0.10 }),
  tartan: () => make((x, y) => ((x + y) % 4 < 2 ? 1 : 0.4), 0.6, (x, y) => { const f = (t: number) => { const k = ((t / N) * 2) % 1; return (k < 0.3 ? 0.5 : 0) + (k > 0.62 && k < 0.66 ? 0.5 : 0) + (k > 0.80 && k < 0.84 ? 0.35 : 0); }, w = (x + y) % 4 < 2; return 0.32 + 0.66 * Math.min(1, w ? f(x) * 1.6 : f(y) * 1.6); }, { rough: 0.9, sheen: 0.3, size: 0.16 }),
  carbon: () => make((x, y) => { const c = N / 8, i = Math.floor(x / c), j = Math.floor(y / c), over = ((i + j) % 4) < 2, t = over ? (x % c) / c : (y % c) / c; return Math.sin(t * Math.PI); }, 1.6, (x, y) => { const c = N / 8, i = Math.floor(x / c), j = Math.floor(y / c), over = ((i + j) % 4) < 2, t = over ? (y % c) : (x % c); return (over ? 0.30 : 0.15) + 0.05 * Math.sin(t * 1.9); }, { rough: 0.32, coat: 1, metal: 0.35, size: 0.026 }),
  forged: () => { const c = cells(14), d = cells(30); return make((x, y) => c(x, y)[2] * 0.6 + d(x, y)[2] * 0.4, 0.5, (x, y) => 0.10 + 0.26 * c(x, y)[2] * (0.5 + d(x, y)[2] * 0.8), { rough: 0.3, coat: 1, metal: 0.4, size: 0.07 }); },
  alu: () => { const l = new Float32Array(N).map(rnd), n = noise(4); return make((x, y) => l[y] * 0.6 + n(x, y) * 0.1, 0.35, (x, y) => 0.46 + 0.14 * l[y] + 0.06 * n(x, y), { rough: 0.40, metal: 1, size: 0.05 }); },
  wood: () => { const n = noise(4), f = noise(64), g = noise(9); return make((x, y) => f(x, y) * 0.3, 0.3, (x, y) => { const r = Math.sin((x / N * 9 + n(x, y) * 1.3 + g(x, y) * 0.5) * Math.PI * 2) * 0.5 + 0.5, k = 0.62 + 0.26 * r + 0.2 * f(x, (y * 0.15) | 0); return [0.30 * k, 0.17 * k, 0.095 * k]; }, { rough: 0.26, coat: 1, size: 0.22 }); },
  piano: () => make(() => 1, 0, () => 0.03, { rough: 0.08, coat: 1, size: 0.1 }),
  plain: () => make(() => 1, 0, () => 1, { rough: 0.32, coat: 1, size: 0.1 }),
  carpet: () => { const a = noise(128), b = noise(96); return make((x, y) => a(x, y) * 0.6 + b(x, y) * 0.4, 3, (x, y, h) => 0.45 + 0.55 * h, { rough: 1, sheen: 0.2, size: 0.05 }); },
  web: () => make((x, y) => tri(y / N * 24) * 0.6 + tri(x / N * 40) * 0.4, 1.2, (x, y, h) => 0.7 + 0.3 * h, { rough: 0.8, size: 0.05 }),
};
/** scanned surfaces: kit folder, file suffix, roughness, sheen, metres one tile covers */
export const SCANS: Record<string, [string, string, number, number, number]> = {
  leather: ['leather_037', '', 0.46, 0.05, 0.10], suede: ['leather_026', '', 0.92, 0.7, 0.16], perforated: ['leather_037', '_perforated', 0.48, 0.05, 0.10], ribbed: ['leather_037', '_ribbed', 0.46, 0.05, 0.12],
  quilted: ['leather_034c', '', 0.46, 0.05, 0.24], cloth: ['fabric_030', '', 0.93, 0.35, 0.16], houndstooth: ['fabric_061', '', 0.92, 0.3, 0.14], carpet: ['carpet_016', '', 1, 0.25, 0.16], headliner: ['fabric_030', '', 0.97, 0.3, 0.11],
};
const made = new Map<string, Tex>();
const waiting = new Set<(id: string) => void>();
/** tell me when a scan has replaced its drawn stand-in */
export const onScan = (f: (id: string) => void) => { waiting.add(f); };
export const offScan = (f: (id: string) => void) => { waiting.delete(f); };
export function pattern(id: string): Tex {
  let t = made.get(id); if (t) return t;
  t = (RECIPES[id] ?? (id === 'houndstooth' ? RECIPES.tartan : id === 'cloth' || id === 'headliner' ? RECIPES.suede : RECIPES.leather))(); made.set(id, t);
  const c = SCANS[id]; if (c) { const at = pubUrl(`/assets/kit/materials/${c[0]}/`); Promise.all([loadKTX2(`${at}col${c[1]}.ktx2`, true), loadKTX2(`${at}nor${c[1]}.ktx2`, false)]).then(([map, normal]) => { made.set(id, { map, normal, rough: c[2], sheen: c[3], size: c[4], scan: true }); for (const f of waiting) f(id); }, () => { /* the drawn pattern stays */ }); }
  return t;
}

/** one textured cabin material: tint colour, pattern, tile size are all live */
class Surface {
  readonly mat = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide });
  readonly tint = uniform(new THREE.Color(0x1a1a1c));
  private map; private nor; private k = uniform(10); private sheenAmt = uniform(0); private scanned = uniform(0); private rough = uniform(0.5); private id = '';
  private swap = (id: string) => { if (id === this.id) this.set(id); };
  constructor(name: string, id: string, color: string, room: CabinLight) {
    const p = pattern(id), at = uv().mul(this.k); this.mat.name = name;
    this.map = texture(p.map, at); this.nor = texture(p.normal, at);
    // sheen as a cheap rim term: suede and carpet glow at grazing angles
    this.mat.colorNode = this.map.rgb.mul(rgb(this.tint)).mul(float(1).add(this.sheenAmt.mul(0.35)));
    this.mat.emissiveNode = filled(this.mat.colorNode, room); this.mat.aoNode = room.light; this.mat.specularIntensityNode = room.light as never;   // a lamp outside cannot glint on what the roof covers
    this.mat.normalNode = normalMap(this.nor as unknown as THREE.Node<'vec3'>) as unknown as THREE.Node<'vec3'>;
    this.mat.roughnessNode = this.rough.mul(mix(float(1), (this.map as unknown as THREE.Node<'vec4'>).a.mul(2), this.scanned)).clamp(0.05, 1); onScan(this.swap); this.mat.addEventListener('dispose', () => offScan(this.swap));   // a scan carries its own gloss variation
    this.mat.clearcoat = 0.001; this.mat.clearcoatRoughness = 0.06; this.mat.envMapIntensity = 1.15;
    this.set(id, color);
  }
  set(id: string, color?: string) {
    const p = pattern(id); this.id = id; this.scanned.value = p.scan ? 1 : 0; this.rough.value = p.rough; this.map.value = p.map; this.nor.value = p.normal; this.k.value = 1 / p.size; this.sheenAmt.value = p.sheen;
    this.mat.roughness = p.rough; this.mat.metalness = p.metal ?? 0; this.mat.clearcoat = Math.max(0.001, p.coat ?? 0); if (color) this.tint.value.set(color);
  }
}
export class CabinMaterials {
  /** `top`: the dash and door rolls: the seats' leather, but smooth whatever pattern the seats wear */
  readonly soft: Surface; readonly top: Surface; readonly soft2: Surface; readonly grip: Surface; readonly trim: Surface; readonly carpet: Surface; readonly lining: Surface;
  readonly shell = new THREE.MeshStandardNodeMaterial({ name: 'cabin_shell', color: 0x16171a, roughness: 0.95, side: THREE.BackSide });
  readonly multi: THREE.MeshPhysicalNodeMaterial;
  readonly glow: THREE.MeshBasicNodeMaterial;
  readonly glowColor = uniform(new THREE.Color(0x000000));
  readonly glowAmt = uniform(0);
  constructor(room: CabinLight) {
    const light = room.light;
    this.soft = new Surface('cabin_soft', 'leather', '#1b1b1e', room);
    this.top = new Surface('cabin_top', 'leather', '#1b1b1e', room);
    this.soft2 = new Surface('cabin_soft2', 'suede', '#26262a', room);
    this.grip = new Surface('cabin_grip', 'leather', '#141416', room);
    this.trim = new Surface('cabin_trim', 'carbon', '#ffffff', room);
    this.carpet = new Surface('cabin_carpet', 'carpet', '#141416', room);
    this.lining = new Surface('cabin_lining', 'headliner', '#1c1c20', room);
    this.shell.aoNode = light; this.shell.emissiveNode = filled(vec3(0.011), room);
    const m = new THREE.MeshPhysicalNodeMaterial({ name: 'cabin_multi', side: THREE.DoubleSide }), mr = attribute('mr', 'vec2') as unknown as THREE.Node<'vec2'>;
    m.colorNode = attribute('tone', 'vec3') as unknown as THREE.Node<'vec3'>; m.metalnessNode = mr.x; m.roughnessNode = mr.y; m.envMapIntensity = 1.15; m.emissiveNode = filled(m.colorNode, room, mr.x as unknown as THREE.Node<'float'>); m.aoNode = light; this.multi = m;   // metal mirrors the lamp, it does not glow in it
    // moulded plastic has a fine grain; metal and gloss stay smooth
    const g = pattern('leather'), gn = texture(g.normal, uv().mul(22)), grain = smoothstep(0.42, 0.6, mr.y).mul(float(1).sub(smoothstep(0.2, 0.5, mr.x))).mul(0.45); m.normalNode = normalMap(gn as unknown as THREE.Node<'vec3'>, grain as never) as unknown as THREE.Node<'vec3'>;
    const swap = (id: string) => { if (id === 'leather') gn.value = pattern(id).normal; }; onScan(swap); m.addEventListener('dispose', () => offScan(swap));
    this.glow = new THREE.MeshBasicNodeMaterial({ reflectivity: 0, name: 'cabin_glow', toneMapped: false }); this.glow.colorNode = rgb(this.glowColor).mul(this.glowAmt);
  }
  get slots(): Record<Slot, THREE.Material> { return { multi: this.multi, soft: this.soft.mat, top: this.top.mat, soft2: this.soft2.mat, grip: this.grip.mat, trim: this.trim.mat, carpet: this.carpet.mat, glow: this.glow, lining: this.lining.mat }; }
}

/** The car's own cabin materials: recoloured without losing their texture. `amt` 0 = as built. */
export interface Tint { color: THREE.UniformNode<'color', THREE.Color>; amt: THREE.UniformNode<'float', number> }
export function installTint(m: THREE.MeshStandardMaterial, room: CabinLight, dress: (base: THREE.Node<'vec3'>) => THREE.Node<'vec3'>): Tint {
  const t: Tint = { color: uniform(new THREE.Color(0xffffff)), amt: uniform(0) }, own = m.map ? texture(m.map, uv(m.map.channel)).rgb.mul(materialColor) : materialColor, N = m as unknown as THREE.MeshStandardNodeMaterial;
  const lum = rgb(own).dot(vec3(0.3, 0.59, 0.11));
  N.colorNode = dress(mix(rgb(own), rgb(t.color).mul(mix(float(0.42), float(1.1), smoothstep(0.0, 0.35, lum))), t.amt) as unknown as THREE.Node<'vec3'>); N.aoNode = room.light;
  // three tells converted materials apart by their settings, not their nodes: without a key of its own this one would be drawn with another's textures
  const key = `cabin ${m.uuid}`; m.customProgramCacheKey = () => key;
  if (!m.emissiveMap && m.emissive.getHex() === 0) N.emissiveNode = filled(N.colorNode, room);
  return t;
}
