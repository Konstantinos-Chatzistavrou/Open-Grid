// Street furniture by city: lamps, traffic lights, hydrants, metro entrances and litter bins.
// Models: tools/nyc/street_furniture.py (Blender; the Unreal build uses the same shapes at full detail). Which city has which shape and
// colour: data/cities/street_furniture.json, shared with Unreal. Here every model becomes ONE vertex-coloured mesh (attributes color,
// glow, pbr = roughness + metalness), so a kind still costs one draw call. The luminaire is at x 2.25, y ~9.2 (light pools, cones and real
// lights in props.ts sit there); a signal's lenses carry glow 1 / 2 / 3 = red / amber / green (signalMaterial).
import * as THREE from 'three/webgpu';
import furnitureJson from '../../../../data/cities/street_furniture.json';
import { loadGLTF } from '../loaders';
import { Kit, type RGB } from './propKit';

type Kind = 'lamp' | 'signal' | 'hydrant' | 'metro' | 'bin';
interface Role { rough: number; metal: number; col?: number[]; glow?: number }
export interface Furniture { shapes: Record<Kind, string | null>; colours: Record<string, number[]>; red_right?: boolean }
const DATA = furnitureJson as unknown as { roles: Record<string, Role>; cities: Record<string, Furniture> };
const URL_ = 'assets/cities/street_furniture.glb';
const LENS: Record<string, number> = { lens_r: 1, lens_a: 2, lens_g: 3 }, OPTIONAL = new Set(['board', 'border', 'blade']);

const models = new Map<string, THREE.Mesh[]>();
/** Call (and await) before the first NycProps. */
export async function loadFurniture() {
  if (models.size) return;
  const { scene } = await loadGLTF(URL_);
  scene.updateMatrixWorld(true);
  for (const shape of new Set(Object.values(DATA.cities).flatMap((c) => Object.values(c.shapes)))) {
    if (!shape) continue;
    const found: THREE.Mesh[] = [];
    scene.getObjectByName(shape)?.traverse((o) => { if ((o as THREE.Mesh).isMesh) found.push(o as THREE.Mesh); });
    if (!found.length) throw new Error(`street furniture: ${shape} is not in ${URL_}`);
    models.set(shape, found);
  }
}
export const furnitureFor = (city: string): Furniture => DATA.cities[city] ?? DATA.cities.nyc;

/** One model in this city's colours. mirror: across the arm (the signal faces the other way); swap: red and green change places. */
function build(shape: string, f: Furniture, mirror = false, swap = false): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], glow: number[] = [], pbr: number[] = [], v = new THREE.Vector3(), s = mirror ? -1 : 1;
  for (const mesh of models.get(shape)!) {
    let role = (mesh.material as THREE.Material).name;
    if (OPTIONAL.has(role) && !f.colours[role]) continue;
    if (swap) role = role === 'lens_r' ? 'lens_g' : role === 'lens_g' ? 'lens_r' : role;
    const r = DATA.roles[role];
    if (!r) throw new Error(`street furniture: unknown role ${role}`);
    const c = f.colours[role] ?? r.col ?? [0.2, 0.2, 0.2], g = LENS[role] ?? r.glow ?? 0;
    const P = mesh.geometry.attributes.position, N = mesh.geometry.attributes.normal, ix = mesh.geometry.index, n = ix ? ix.count : P.count;
    for (let i = 0; i < n; i++) {
      const j = mirror ? i - (i % 3) + (2 - (i % 3)) : i, k = ix ? ix.getX(j) : j;   // mirrored: the other winding
      v.fromBufferAttribute(P, k).applyMatrix4(mesh.matrixWorld); pos.push(v.x, v.y, v.z * s);
      v.fromBufferAttribute(N, k).transformDirection(mesh.matrixWorld); nor.push(v.x, v.y, v.z * s);
      col.push(c[0], c[1], c[2]); glow.push(g); pbr.push(r.rough, r.metal);
    }
  }
  const out = new THREE.BufferGeometry();
  for (const [name, a, size] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ['glow', glow, 1], ['pbr', pbr, 2]] as const) out.setAttribute(name, new THREE.BufferAttribute(new Float32Array(a), size));
  return out;
}

export const lampGeo = (f: Furniture) => {
  const g = build(f.shapes.lamp!, f);
  if (!f.colours.blade || f.shapes.lamp !== 'lamp_cobra') return g;
  return withBlade(g, f.colours.blade as RGB);
};
/** the street-name blade on a North American lamp pole */
function withBlade(g: THREE.BufferGeometry, col: RGB) {
  const b = new Kit().box(0.03, 0.22, 0.85, 0, 4.2, 0.5, col).build().toNonIndexed(), n = b.attributes.position.count;
  b.setAttribute('pbr', new THREE.BufferAttribute(new Float32Array(n * 2).map((_, i) => (i % 2 ? 0 : 0.4)), 2));
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const A = a.array as Float32Array, B = b.attributes[name].array as Float32Array, m = new Float32Array(A.length + B.length);
    m.set(A); m.set(B, A.length); out.setAttribute(name, new THREE.BufferAttribute(m, a.itemSize));
  }
  return out;
}
export const signalGeo = (side: 1 | -1, f: Furniture) => build(f.shapes.signal!, f, side === -1, f.shapes.signal === 'signal_across' && (side === 1) === !!f.red_right);
/** a city whose hydrants lie under pavement covers has none standing (props.ts drops them); the pool still needs a mesh */
export const hydrantGeo = (f: Furniture) => (f.shapes.hydrant ? build(f.shapes.hydrant, f) : build('hydrant_barrel', DATA.cities.nyc));
export const subwayGeo = (f: Furniture) => build(f.shapes.metro!, f);
export const wasteGeo = (f: Furniture) => build(f.shapes.bin!, f);
