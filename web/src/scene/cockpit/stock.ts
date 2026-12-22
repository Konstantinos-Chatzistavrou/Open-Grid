// The cabins that come with the car models: many arrive as flat colours, or with leather and carpet marked as bare metal.
// Each of their materials is told what it is made of, and gets that surface from the scans (laid on in centimetres along the
// part's main direction, so it needs no texture coordinates). Colours and the model's own pictures stay.
import * as THREE from 'three/webgpu';
import { abs, faceDirection, float, max, modelWorldMatrix, normalLocal, positionLocal, select, texture, transformNormalToView, uniform, vec3, vec4 } from 'three/tsl';
import { offScan, onScan, pattern } from './materials';

export type Stuff = 'leather' | 'suede' | 'cloth' | 'carpet' | 'plastic' | 'carbon' | 'gloss' | 'as is';
/** `plain`: drop the model's picture (it is the wrong one); `all`: also where the material is used on body and doors */
export interface Look { is: Stuff; color?: string; plain?: boolean; all?: boolean }
/** by car: material name to what it is; the rest is told from the name */
const wrong = (is: Stuff, color: string, all = false): Look => ({ is, color, plain: true, all });
const devo = (n: string) => `Meshesght678devo${n}Mtl`;
const CARS: Record<string, Record<string, Stuff | Look>> = {
  valenza_corsa: { trim_mat_014: 'leather', trim_mat_009: 'suede', trim_mat_005: 'plastic', trim_mat_004: 'carpet', trim_mat_006: 'plastic', trim_mat_010: 'suede', trim_mat_013: 'suede', trim_mat_008: 'suede' },
  kaze_senkou_tr: { trim_mat_016: 'leather', trim_mat_004: 'carpet', trim_mat_006: 'gloss', trim_mat_005: 'carbon', trim_mat_017: 'suede' },
  valenza_sp3: { trim_mat_005: 'carbon', trim_mat_014: 'leather', trim_mat_004: 'carpet', trim_mat_006: 'gloss', trim_mat_009: 'leather' },
  valenza_evo37: { Meshpart46Mtl: 'plastic', Radio1Mtl: 'plastic', Meshpart55Mtl: 'plastic', Seat1Mtl: 'leather', BackCover1Mtl: 'leather', Belt1Mtl: 'cloth', Meshpart106Mtl: 'plastic' },
  valenza_integrale: { [devo('0051')]: 'plastic', [devo('0451')]: 'carpet', [devo('0111')]: 'cloth', [devo('0071')]: 'carpet', [devo('0191')]: 'cloth', [devo('0021')]: 'plastic', [devo('0091')]: 'cloth' },
  kaze_ryujin: { koja33: 'leather', etkc: 'plastic', cream33: 'plastic', gray: 'plastic' },
  kronos_taurus: { 'Material.012': 'suede', material_19: 'plastic', 'Material.013': 'leather', 'Material.016': 'plastic', 'Material.014': 'plastic', PLAS: 'plastic' },
  kronos_fulmine: { mat_alcantara: wrong('suede', '#1d1d20', true), mat_carbonio: { is: 'carbon', all: true }, panels: { is: 'gloss', color: '#141517' }, mat_black_interior: { is: 'plastic', all: true } },
  aether_borealis: { material: wrong('leather', '#2a2b2f', true), phong8: wrong('plastic', '#2b2c30', true), Tela_Int: 'suede', CARBON: { is: 'carbon', all: true } },
  basilisk_v12: { car_body: 'leather' },
  kestrel_gt: { carbon: wrong('carbon', '#b4b4b8', true), interior_dark: { is: 'plastic', all: true } }, harrier_gt: { 'Mirror.005': wrong('gloss', '#0b0c0e', true), carbon: wrong('carbon', '#b4b4b8', true), interior_dark: { is: 'plastic', all: true } },
  vela_gt: { interior_accent: { is: 'suede', color: '#3d2a1e', all: true } },
  strix_gt7: { InteriorFabric: { is: 'suede', all: true }, InteriorFabricAccent: { is: 'suede', color: '#3a4745', all: true }, AluminumInterior: wrong('plastic', '#1b1c1f', true), CarbonFibreChassis: { is: 'carbon', all: true } },
  falcorn_9r: { 'INT_Carpet_fine.001': { is: 'carpet', color: '#3b3b3e' }, 'INT_Carpet_Base.001': { is: 'carpet', color: '#2f2f32' }, 'INT_Carpaint.004': { is: 'plastic', color: '#3c3d41', all: true }, 'INT_Carbon.001': { is: 'carbon', all: true }, 'INT_Metal_Rollbar.001': 'gloss', 'INT_Skin_White.001': { is: 'leather', color: '#b04a14', all: true }, 'INT_Plastic_Speaker_base.001': { is: 'plastic', color: '#2b2c30', all: true }, 'INT_Plastic_Speaker_Octagon.001': { is: 'plastic', color: '#303136', all: true }, 'INT_Plastic_Flat.001': { is: 'plastic', color: '#303135', all: true } },
  falcorn_9r_rs: { 'TwiXeR_992_ID05_leather_coarse_mglshifterassy_a_2.002': { is: 'leather', color: '#2c2d31', all: true }, 'TwiXeR_992.001': 'plastic', 'TwiXeR_992_headlight_1.001': { is: 'carbon', color: '#8f8f92' }, 'TwiXeR_992_headlight_1.001_1': wrong('carbon', '#ffffff'), 'TwiXeR_992_headlight_1.001_2': wrong('suede', '#2a2a2e', true) },
};
/** lamps inside that would drown the cabin: material to strength */
export const DIM: Record<string, Record<string, number>> = { kronos_fulmine: { stars: 0.9, emiss: 2 } };
const NAMES: [RegExp, Stuff][] = [
  [/carb|chrom|alu|metal|glass|screen|symbol|headlight|paint|ty?re|rim|caliper|disc|mechan|led|light|logo|display|gauge|mirror|forged|star/i, 'as is'],
  [/alcant|velvet|suede/i, 'suede'], [/tela|fabric|belt|cloth/i, 'cloth'], [/carpet|interior_mat|moquet/i, 'carpet'], [/skin|leath|cuir|cuero|kreslo|seat|interior_accent/i, 'leather'], [/plast|rubber|dark|panel|smooth|black|dash/i, 'plastic'],
];
export const lookOf = (car: string, name: string): Look => { const c = CARS[car]?.[name]; return typeof c === 'object' ? c : { is: c ?? NAMES.find(([r]) => r.test(name))?.[1] ?? 'as is' }; };
/** a material this car's list names as cabin trim wherever it is used */
export const listed = (car: string, name: string) => { const c = CARS[car]?.[name]; return typeof c === 'object' && !!c.all; };
/** belongs to the cabin although it hangs on a door or the body */
export const insideName = (car: string, name: string) => { const c = CARS[car]?.[name]; return (typeof c === 'object' && !!c.all) || /^int_|interior|_leather|alcant/i.test(name); };

/** pattern, metres per tile, relief, roughness, how far the scan's own shading shows */
const KIND: Record<Exclude<Stuff, 'as is' | 'gloss' | 'carbon'>, [string, number, number, number, number]> = {
  leather: ['leather', 0.12, 1.5, 0.50, 1.4], suede: ['suede', 0.18, 1.3, 0.92, 0.9], cloth: ['cloth', 0.14, 1, 0.93, 1], carpet: ['carpet', 0.16, 1.2, 1, 1], plastic: ['leather', 0.045, 0.42, 0.62, 0.25],
};
const CARBON: [string, number, number, number, number] = ['carbon', 0.030, 0.35, 0.36, 1];
/** `base`: the material's colour so far; returns it with the surface on it, and sets normal and roughness */
export function dressStock(m: THREE.MeshStandardMaterial, stuff: Stuff, base: THREE.Node<'vec3'>): THREE.Node<'vec3'> {
  const N = m as unknown as THREE.MeshStandardNodeMaterial, lit = max(base, vec3(0.03)) as unknown as THREE.Node<'vec3'>;      // black leather and moulded plastic measure about 3 %
  if (stuff === 'as is') { if (m.metalness > 0.5 && !m.metalnessMap) m.roughness = Math.max(0.22, m.roughness); return base; }
  m.metalness = 0; m.metalnessMap = null; m.envMapIntensity = 1.15;
  { const k = m as THREE.MeshPhysicalMaterial; if (k.isMeshPhysicalMaterial && stuff !== 'carbon' && stuff !== 'gloss') k.clearcoat = 0; else if (k.isMeshPhysicalMaterial && stuff === 'carbon') k.clearcoat = Math.min(k.clearcoat, 0.35); }
  if (stuff === 'carbon' && m.map) { m.roughness = 0.42; m.roughnessMap = null; return lit; }
  if (stuff === 'gloss') { m.roughness = Math.min(0.2, Math.max(0.08, m.roughness)); return lit; }
  const [id, size, relief, rough, show] = stuff === 'carbon' ? CARBON : KIND[stuff], p0 = pattern(id), P = positionLocal.mul(modelWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz.length()) as unknown as THREE.Node<'vec3'>, a = abs(normalLocal), isX = a.x.greaterThan(a.y).and(a.x.greaterThan(a.z)), isY = a.y.greaterThanEqual(a.x).and(a.y.greaterThan(a.z));
  const at = (select(isX, P.zy, select(isY, P.xz, P.xy)) as unknown as THREE.Node<'vec2'>).div(size), big = at.div(6.7).add(0.37), col = texture(p0.map, at), nor = texture(p0.normal, at), colB = texture(p0.map, big), norB = texture(p0.normal, big), scan = uniform(p0.scan ? 1 : 0), w = stuff === 'leather' ? 0.5 : 0.12;   // w: share of the crease-size layer; on suede and plastic it reads as stains
  const swap = (k: string) => { if (k !== id) return; const q = pattern(id); col.value = colB.value = q.map; nor.value = norB.value = q.normal; scan.value = q.scan ? 1 : 0; }; onScan(swap); m.addEventListener('dispose', () => offScan(swap));
  if (!m.normalMap) {
    const t = (nor as unknown as THREE.Node<'vec4'>).xy.mul(2).sub(1).mul(relief).add((norB as unknown as THREE.Node<'vec4'>).xy.mul(2).sub(1).mul(relief * 0.55)) as unknown as THREE.Node<'vec2'>, off = select(isX, vec3(0, t.y, t.x), select(isY, vec3(t.x, 0, t.y), vec3(t.x, t.y, 0))) as unknown as THREE.Node<'vec3'>;
    N.normalNode = transformNormalToView(normalLocal.normalize().add(off).normalize()).normalize().mul(m.side === THREE.DoubleSide ? faceDirection : float(1)) as unknown as THREE.Node<'vec3'>;
  }
  m.roughness = rough; m.roughnessMap = null; const A = (col as unknown as THREE.Node<'vec4'>).a.mul(2 - 2 * w).add((colB as unknown as THREE.Node<'vec4'>).a.mul(2 * w));   // the scan again at crease size: what shows from the driver's seat
  N.roughnessNode = float(rough).mul(float(1).add(A.sub(1).mul(scan))).clamp(0.12, 1) as unknown as THREE.Node<'float'>;
  return stuff === 'carbon' ? lit.mul((col as unknown as THREE.Node<'vec4'>).rgb.mul(0.45)) as unknown as THREE.Node<'vec3'> : lit.mul(float(1).add((col as unknown as THREE.Node<'vec4'>).g.mul(1 - w).add((colB as unknown as THREE.Node<'vec4'>).g.mul(w)).mul(1.25).sub(1).mul(show))) as unknown as THREE.Node<'vec3'>;
}
