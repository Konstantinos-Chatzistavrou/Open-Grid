// Photorealistic 3D Near-Field Architectural Facades, Street Dressing & Urban Structures for all 18 OSM Cities.
// Combines:
//  1. All hi-fi KTX2+Meshopt CC0 Poly Haven props inside `web/public/assets/city/city_props.glb`
//     (hydrant, trash_can, utility_box_a/b, aircon, fire_escape, fire_escape_bottom, downpipe,
//      shutter_door, shutter_bay, wall_lantern, security_light, window_sill)
//  2. Newly acquired KTX2+Meshopt CC0 Poly Haven 3D photogrammetry architectural & urban kits under
//     `web/public/assets/kit/models/`:
//     - modular_urban_apartments_facade (apt_door, apt_window)
//     - modular_factory_facade (factory_garage, factory_window)
//     - modular_street_seating (upgrades procedural box benches in-place!)
//     - concrete_road_barrier (weathered highway/urban Jersey barriers)
//     - covered_car (tarp-covered parked street cars along curbs & alleys)
//     - modular_chainlink_fence (real 3D chain-link lot fencing)
// Everything runs as static-usage InstancedMeshes on PROP_DETAIL_LAYER (zero physics regressions, zero per-frame allocs).
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../loaders';
import { pubUrl } from '../../assetBase';
import { InstanceSet, writeMatrix } from './signage';
import { PROP_DETAIL_LAYER } from '../../fx/roadReflections';
import type { BuildingColliderBox } from './props';

const PROPS_URL = pubUrl('/assets/city/city_props.glb');
const KIT_MODEL = (id: string) => pubUrl(`/assets/kit/models/${id}/model.glb`);

export interface BakedPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

export interface BakedModel {
  parts: BakedPart[];
  size: THREE.Vector3;
}

/**
 * Extract all mesh primitives under `root` (or a named child), bake their transforms into geometry,
 * center X/Z, ground minY to 0, optionally scale to targetHeight, and tune foliage/wire/glass PBR flags.
 */
export function extractBakedModel(
  root: THREE.Object3D,
  nodeName?: string,
  opts?: { targetHeight?: number; targetWidth?: number; rotY?: number; groundY?: boolean },
): BakedModel | null {
  const target = nodeName ? root.getObjectByName(nodeName) : root;
  if (!target) return null;
  root.updateMatrixWorld(true);

  const invParent = new THREE.Matrix4();
  if (target.parent) invParent.copy(target.parent.matrixWorld).invert();

  const meshes: { mesh: THREE.Mesh; mat: THREE.Matrix4 }[] = [];
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const rotYMat = opts?.rotY ? new THREE.Matrix4().makeRotationY(opts.rotY) : null;

  target.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position');
    if (!pos || pos.count === 0) return;
    const m = new THREE.Matrix4().multiplyMatrices(invParent, mesh.matrixWorld);
    if (rotYMat) m.premultiply(rotYMat);
    meshes.push({ mesh, mat: m });
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      box.expandByPoint(v);
    }
  });
  if (!meshes.length || box.isEmpty()) return null;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  let scale = 1;
  if (opts?.targetHeight && size.y > 0.01) scale = opts.targetHeight / size.y;
  else if (opts?.targetWidth && size.x > 0.01) scale = opts.targetWidth / size.x;

  const ground = opts?.groundY !== false;
  const offset = new THREE.Vector3(-center.x, ground ? -box.min.y : -center.y, -center.z);
  const parts: BakedPart[] = [];

  for (const { mesh, mat } of meshes) {
    const g = mesh.geometry.clone();
    const bake = new THREE.Matrix4()
      .makeScale(scale, scale, scale)
      .multiply(new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z))
      .multiply(mat);
    g.applyMatrix4(bake);
    g.computeBoundingSphere();

    const rawMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!rawMat) continue;
    const std = rawMat as THREE.MeshStandardMaterial;
    const mn = (std.name || '').toLowerCase();
    if (/leaf|leaves|fern|grass|shrub|foliage|branch|twig|wire|fence/.test(mn)) {
      std.side = THREE.DoubleSide;
      if (std.alphaMap || std.map) {
        std.alphaTest = 0.35;
        std.transparent = false;
      }
      if (/leaf|leaves|fern|grass|shrub/.test(mn)) {
        std.roughness = Math.max(std.roughness ?? 0.65, 0.58);
      }
    } else if (/glass|window/.test(mn)) {
      std.roughness = Math.min(std.roughness ?? 0.15, 0.12);
      std.metalness = Math.max(std.metalness ?? 0.2, 0.25);
      std.envMapIntensity = 1.65;
    }
    parts.push({ geometry: g, material: rawMat });
  }
  if (!parts.length) return null;
  size.multiplyScalar(scale);
  return { parts, size };
}

/** Multi-material InstancedMesh group backed by InstanceSet per sub-material. */
export class MultiInstancePool {
  readonly sets: InstanceSet[];
  constructor(
    parent: THREE.Object3D,
    model: BakedModel,
    capacity: number,
    namePrefix: string,
    opts?: { castShadow?: boolean; receiveShadow?: boolean; layer?: number },
  ) {
    this.sets = model.parts.map((part, idx) => {
      const s = new InstanceSet(part.geometry, part.material, capacity, 0, `${namePrefix}_${idx}`);
      s.mesh.layers.set(opts?.layer ?? PROP_DETAIL_LAYER);
      s.mesh.castShadow = opts?.castShadow ?? false;
      s.mesh.receiveShadow = opts?.receiveShadow ?? true;
      parent.add(s.mesh);
      return s;
    });
  }
  add(key: string, rows: number[][], fill: (r: number[], m: Float32Array, mo: number) => void) {
    for (const s of this.sets) s.add(key, rows, fill);
  }
  remove(key: string) {
    for (const s of this.sets) s.remove(key);
  }
  flush(hideEmpty: boolean) {
    for (const s of this.sets) s.flush(hideEmpty);
  }
  dispose() {
    for (const s of this.sets) {
      s.mesh.removeFromParent();
      s.dispose();
    }
  }
}

interface CoreTemplates {
  hydrant?: BakedModel | null;
  waste?: BakedModel | null;
  utilityA?: BakedModel | null;
  utilityB?: BakedModel | null;
  aircon?: BakedModel | null;
  fireEscape?: BakedModel | null;
  fireEscapeBottom?: BakedModel | null;
  downpipe?: BakedModel | null;
  shutterDoor?: BakedModel | null;
  shutterBay?: BakedModel | null;
  wallLantern?: BakedModel | null;
  securityLight?: BakedModel | null;
  windowSill?: BakedModel | null;
}

interface ExtendedTemplates {
  aptDoor?: BakedModel | null;
  aptWindow?: BakedModel | null;
  factoryGarage?: BakedModel | null;
  factoryWindow?: BakedModel | null;
  bench?: BakedModel | null;
  busShelter?: BakedModel | null;
  trafficCone?: BakedModel | null;
  barrier?: BakedModel | null;
  coveredCar?: BakedModel | null;
  fence?: BakedModel | null;
  facadeSkrivanova?: BakedModel | null;
  facadeStankova?: BakedModel | null;
  waterTower?: BakedModel | null;
  ruralHouseA?: BakedModel | null;
  ruralHouseB?: BakedModel | null;
  gasStation?: BakedModel | null;
  tokyoVending?: BakedModel | null;
  londonPhoneBox?: BakedModel | null;
}

let coreP: Promise<CoreTemplates | null> | null = null;
let extP: Promise<ExtendedTemplates | null> | null = null;

function loadCoreTemplates(): Promise<CoreTemplates | null> {
  if (!coreP) {
    coreP = loadGLTF(PROPS_URL)
      .then((gltf) => {
        const sc = gltf.scene;
        return {
          hydrant: extractBakedModel(sc, 'hydrant__lod1'),
          waste: extractBakedModel(sc, 'trash_can__lod1'),
          utilityA: extractBakedModel(sc, 'utility_box_a__lod1'),
          utilityB: extractBakedModel(sc, 'utility_box_b__lod1'),
          aircon: extractBakedModel(sc, 'aircon__lod1', { rotY: Math.PI / 2 }),
          fireEscape: extractBakedModel(sc, 'fire_escape__lod1', { rotY: Math.PI / 2 }),
          fireEscapeBottom: extractBakedModel(sc, 'fire_escape_bottom__lod1', { rotY: Math.PI / 2 }),
          downpipe: extractBakedModel(sc, 'downpipe__lod1', { rotY: Math.PI / 2 }),
          shutterDoor: extractBakedModel(sc, 'shutter_door__lod1', { rotY: Math.PI / 2 }),
          shutterBay: extractBakedModel(sc, 'shutter_bay__lod1', { rotY: Math.PI / 2 }),
          wallLantern: extractBakedModel(sc, 'wall_lantern__lod1', { rotY: Math.PI / 2 }),
          securityLight: extractBakedModel(sc, 'security_light__lod1', { rotY: Math.PI / 2 }),
          windowSill: extractBakedModel(sc, 'window_sill__lod1', { rotY: Math.PI / 2 }),
        } satisfies CoreTemplates;
      })
      .catch(() => null);
  }
  return coreP;
}

function loadExtendedTemplates(): Promise<ExtendedTemplates | null> {
  if (!extP) {
    const safe = (id: string) => loadGLTF(KIT_MODEL(id)).catch(() => null);
    extP = Promise.all([
      safe('modular_urban_apartments_facade'),
      safe('modular_factory_facade'),
      safe('modular_street_seating'),
      safe('concrete_road_barrier'),
      safe('covered_car'),
      safe('modular_chainlink_fence'),
      safe('sketchfab_bus_shelter'),
      safe('sketchfab_facade_skrivanova'),
      safe('sketchfab_facade_stankova'),
      safe('sketchfab_traffic_cones'),
      safe('sketchfab_water_tower'),
      safe('sketchfab_rural_house_a'),
      safe('sketchfab_rural_house_b'),
      safe('sketchfab_gas_station'),
      safe('prop_tokyo_vending'),
      safe('prop_london_phonebox'),
    ]).then(([apt, fac, seat, bar, car, fence, bus, skri, stan, cone, wt, rhA, rhB, gas, tvend, lphone]) => ({
      aptDoor: apt ? extractBakedModel(apt.scene, 'apt_door', { targetHeight: 3.1, rotY: Math.PI / 2 }) : null,
      aptWindow: apt ? extractBakedModel(apt.scene, 'apt_window', { targetHeight: 2.9, rotY: Math.PI / 2 }) : null,
      factoryGarage: fac ? extractBakedModel(fac.scene, 'factory_garage', { targetHeight: 3.2, rotY: Math.PI / 2 }) : null,
      factoryWindow: fac ? extractBakedModel(fac.scene, 'factory_window', { targetHeight: 1.85, rotY: Math.PI / 2 }) : null,
      bench: seat ? extractBakedModel(seat.scene, undefined, { targetWidth: 1.85 }) : null,
      busShelter: bus ? extractBakedModel(bus.scene, undefined, { targetHeight: 2.75 }) : null,
      trafficCone: cone ? extractBakedModel(cone.scene, 'Traffic_Cone_1_1.001', { targetHeight: 0.72 }) : null,
      barrier: bar ? extractBakedModel(bar.scene, undefined, { targetHeight: 0.92, rotY: Math.PI / 2 }) : null,
      coveredCar: car ? extractBakedModel(car.scene, undefined, { targetHeight: 1.48 }) : null,
      fence: fence ? extractBakedModel(fence.scene, undefined, { targetHeight: 2.35, rotY: Math.PI / 2 }) : null,
      facadeSkrivanova: skri ? extractBakedModel(skri.scene, undefined, { targetHeight: 11.5, rotY: Math.PI / 2 }) : null,
      facadeStankova: stan ? extractBakedModel(stan.scene, undefined, { targetHeight: 11.5, rotY: Math.PI / 2 }) : null,
      waterTower: wt ? extractBakedModel(wt.scene, undefined, { targetHeight: 7.2 }) : null,
      ruralHouseA: rhA ? extractBakedModel(rhA.scene, undefined, { targetHeight: 1.0 }) : null,
      ruralHouseB: rhB ? extractBakedModel(rhB.scene, undefined, { targetHeight: 1.0 }) : null,
      gasStation: gas ? extractBakedModel(gas.scene, undefined, { targetHeight: 5.8 }) : null,
      tokyoVending: tvend ? extractBakedModel(tvend.scene, undefined, { targetHeight: 1.92, rotY: Math.PI / 2 }) : null,
      londonPhoneBox: lphone ? extractBakedModel(lphone.scene, undefined, { targetHeight: 2.52 }) : null,
    }));
  }
  return extP;
}

/** Deterministic [0, 1) hash from building coordinates so dressing placement never flickers across sessions. */
export function hash2(x: number, y: number, salt: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + salt * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Instanced near-field 3D photogrammetry architectural facades & urban clutter attached to streamed OSM tiles.
 */
/** Where a street detail really belongs; a kind not listed here is everywhere. */
const AMERICAN = ['nyc', 'chicago', 'sanfrancisco', 'losangeles', 'miami', 'toronto'], EUROPE = ['paris', 'berlin', 'madrid', 'barcelona', 'lisbon'];
const ONLY_IN: Record<string, string[]> = {
  fireEscape: ['nyc', 'chicago', 'sanfrancisco'], fireEscapeBottom: ['nyc', 'chicago', 'sanfrancisco'], waterTower: ['nyc', 'chicago'],
  aircon: [...AMERICAN, 'tokyo', 'seoul', 'singapore', 'madrid', 'barcelona', 'lisbon', 'crete'], barrier: AMERICAN, fence: AMERICAN, coveredCar: AMERICAN, gasStation: [...AMERICAN, 'crete'],
  factoryGarage: ['nyc', 'chicago', 'toronto', 'london', 'melbourne', 'berlin'], factoryWindow: ['nyc', 'chicago', 'toronto', 'london', 'melbourne', 'berlin'],
  facadeSkrivanova: EUROPE, facadeStankova: EUROPE, tokyoVending: ['tokyo', 'seoul'], londonPhoneBox: ['london'],
};

export class HiFiStreetDressing {
  readonly root = new THREE.Group();
  private corePools: Record<string, MultiInstancePool> = {};
  private extPools: Record<string, MultiInstancePool> = {};
  private coreReady = false;
  private extReady = false;
  private disposed = false;
  private pendingTiles = new Map<string, { z: number; boxes: BuildingColliderBox[] }>();
  private upgradeTargets: {
    hydrant?: THREE.InstancedMesh;
    waste?: THREE.InstancedMesh;
    bench?: THREE.InstancedMesh;
    bus?: THREE.InstancedMesh;
    cone?: THREE.InstancedMesh;
  } = {};
  private heightAt: ((x: number, y: number) => number) | null = null;
  private readonly cityId: string;

  constructor(
    parent: THREE.Object3D,
    targets: {
      hydrant?: THREE.InstancedMesh;
      waste?: THREE.InstancedMesh;
      bench?: THREE.InstancedMesh;
      bus?: THREE.InstancedMesh;
      cone?: THREE.InstancedMesh;
    },
    cityId = 'nyc',
  ) {
    this.cityId = cityId;
    this.root.name = 'nyc_hifi_dressing';
    this.root.matrixAutoUpdate = false;
    this.upgradeTargets = targets;
    parent.add(this.root);

    // Non-blocking async load of core city_props.glb + extended Poly Haven 3D facade/urban kits
    void loadCoreTemplates().then((tpl) => {
      if (this.disposed || !tpl) return;
      this.initCore(tpl);
    });
    void loadExtendedTemplates().then((tpl) => {
      if (this.disposed || !tpl) return;
      this.initExtended(tpl);
    });
  }

  setHeightProvider(fn: ((x: number, y: number) => number) | null) {
    this.heightAt = fn;
  }

  private initCore(tpl: CoreTemplates) {
    if (this.cityId === 'nyc' && tpl.hydrant?.parts[0] && this.upgradeTargets.hydrant) {
      this.upgradeTargets.hydrant.geometry = tpl.hydrant.parts[0].geometry;
      this.upgradeTargets.hydrant.material = tpl.hydrant.parts[0].material;
    }
    if (this.cityId === 'nyc' && tpl.waste?.parts[0] && this.upgradeTargets.waste) {
      this.upgradeTargets.waste.geometry = tpl.waste.parts[0].geometry;
      this.upgradeTargets.waste.material = tpl.waste.parts[0].material;
    }

    const add = (name: string, m: BakedModel | null | undefined, cap: number) => {
      if (!m || (ONLY_IN[name] && !ONLY_IN[name].includes(this.cityId))) return;
      this.corePools[name] = new MultiInstancePool(this.root, m, cap, `nyc_hifi_${name}`);
    };
    add('aircon', tpl.aircon, 2200);
    add('fireEscape', tpl.fireEscape, 1200);
    add('fireEscapeBottom', tpl.fireEscapeBottom, 1200);
    add('downpipe', tpl.downpipe, 1800);
    add('utilityA', tpl.utilityA, 1200);
    add('utilityB', tpl.utilityB, 1200);
    add('shutterDoor', tpl.shutterDoor, 1600);
    add('shutterBay', tpl.shutterBay, 1400);
    add('wallLantern', tpl.wallLantern, 1800);
    add('securityLight', tpl.securityLight, 1400);
    add('windowSill', tpl.windowSill, 2400);

    this.coreReady = true;
    for (const [key, entry] of this.pendingTiles) this.populateCore(key, entry.boxes, entry.z);
    for (const p of Object.values(this.corePools)) p.flush(true);
  }

  private initExtended(tpl: ExtendedTemplates) {
    // Upgrade procedural box sidewalk benches and bus stops to real 3D photogrammetry / CC-BY 4.0 models
    if (tpl.bench?.parts[0] && this.upgradeTargets.bench) {
      this.upgradeTargets.bench.geometry = tpl.bench.parts[0].geometry;
      this.upgradeTargets.bench.material = tpl.bench.parts[0].material;
    }
    if (tpl.busShelter?.parts[0] && this.upgradeTargets.bus) {
      this.upgradeTargets.bus.geometry = tpl.busShelter.parts[0].geometry;
      this.upgradeTargets.bus.material = tpl.busShelter.parts[0].material;
    }
    if (tpl.trafficCone?.parts[0] && this.upgradeTargets.cone) {
      this.upgradeTargets.cone.geometry = tpl.trafficCone.parts[0].geometry;
      this.upgradeTargets.cone.material = tpl.trafficCone.parts[0].material;
    }

    const add = (name: string, m: BakedModel | null | undefined, cap: number) => {
      if (!m || (ONLY_IN[name] && !ONLY_IN[name].includes(this.cityId))) return;
      this.extPools[name] = new MultiInstancePool(this.root, m, cap, `nyc_arch_${name}`);
    };
    add('aptDoor', tpl.aptDoor, 1400);
    add('aptWindow', tpl.aptWindow, 2200);
    add('factoryGarage', tpl.factoryGarage, 900);
    add('factoryWindow', tpl.factoryWindow, 1800);
    add('barrier', tpl.barrier, 900);
    add('coveredCar', tpl.coveredCar, 500);
    add('fence', tpl.fence, 800);
    add('facadeSkrivanova', tpl.facadeSkrivanova, 260);
    add('facadeStankova', tpl.facadeStankova, 260);
    add('waterTower', tpl.waterTower, 450);
    add('ruralHouseA', tpl.ruralHouseA, 600);
    add('ruralHouseB', tpl.ruralHouseB, 600);
    add('gasStation', tpl.gasStation, 48);
    add('tokyoVending', tpl.tokyoVending, 700);
    add('londonPhoneBox', tpl.londonPhoneBox, 450);

    this.extReady = true;
    for (const [key, entry] of this.pendingTiles) this.populateExtended(key, entry.boxes, entry.z);
    for (const p of Object.values(this.extPools)) p.flush(true);
  }

  setTileBuildings(key: string, boxes: BuildingColliderBox[] | undefined, z = 0) {
    if (!boxes || !boxes.length) {
      this.removeTile(key);
      return;
    }
    this.pendingTiles.set(key, { z, boxes });
    if (this.coreReady) this.populateCore(key, boxes, z);
    if (this.extReady) this.populateExtended(key, boxes, z);
  }

  private populateCore(key: string, boxes: BuildingColliderBox[], tileZ: number) {
    const aircons: number[][] = [];
    const escapes: number[][] = [];
    const escapeBottoms: number[][] = [];
    const pipes: number[][] = [];
    const utilA: number[][] = [];
    const utilB: number[][] = [];
    const shutterDoors: number[][] = [];
    const shutterBays: number[][] = [];
    const lanterns: number[][] = [];
    const secLights: number[][] = [];
    const sills: number[][] = [];

    const zAt = (x: number, y: number) => (this.heightAt ? this.heightAt(x, y) : tileZ);

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const height = b.z1 - b.z0;
      if (height < 6.0 || b.hx < 2.2 || b.hy < 2.2) continue;

      const h0 = hash2(b.cx, b.cy, 1);
      const h1 = hash2(b.cx, b.cy, 2);
      const h2 = hash2(b.cx, b.cy, 3);
      const h3 = hash2(b.cx, b.cy, 4);
      const cos = Math.cos(b.yaw);
      const sin = Math.sin(b.yaw);
      const baseZ = zAt(b.cx, b.cy);

      // Dress BOTH opposite street-facing walls with tuned iGPU probabilities so every avenue has crisp 3D fixtures at 45+ fps
      const alongY = b.hx >= b.hy;
      for (const faceSign of [-1, 1] as const) {
        const fh0 = hash2(b.cx + faceSign * 3.1, b.cy - faceSign * 1.7, 1);
        const fh1 = hash2(b.cx - faceSign * 2.3, b.cy + faceSign * 4.1, 2);
        const fh2 = hash2(b.cx + faceSign * 5.7, b.cy + faceSign * 2.9, 3);
        const nx = alongY ? -sin * faceSign : cos * faceSign;
        const ny = alongY ? cos * faceSign : sin * faceSign;
        const tx = -ny;
        const ty = nx;
        const halfOut = alongY ? b.hy : b.hx;
        const halfSpan = alongY ? b.hx : b.hy;
        const wallYaw = Math.atan2(ny, nx);
        const wx = b.cx + nx * (halfOut + 0.08);
        const wy = b.cy + ny * (halfOut + 0.08);

        // Fire escape + lower ladder on ~12% of mid-rise walls (American cities)
        if (['nyc', 'chicago', 'sanfrancisco'].includes(this.cityId) && height >= 11 && height <= 38 && fh0 < 0.12 && halfSpan >= 3.2) {
          const shift = (fh2 - 0.5) * Math.max(0, halfSpan - 2.2);
          const fx = wx + tx * shift;
          const fy = wy + ty * shift;
          escapes.push([fx, fy, baseZ + 4.4, wallYaw]);
          escapeBottoms.push([fx, fy, baseZ + 1.2, wallYaw]);
        }

        // Ground-floor urban storefront roller shutters on ~18% of walls
        const wallKit = this.cityId !== 'nyc';   // the other cities' fronts have their own 3D shops, sills and units (facadeKit.ts)
        if (!wallKit && halfSpan >= 3.4 && fh1 < 0.18) {
          const shift = (fh0 - 0.5) * Math.max(0, halfSpan - 2.6);
          const sx = wx + tx * shift;
          const sy = wy + ty * shift;
          if (fh2 < 0.52) shutterDoors.push([sx, sy, baseZ, wallYaw]);
          else shutterBays.push([sx, sy, baseZ, wallYaw]);
        }

        // Architectural wall lantern / security light flanking ground-floor wall (~26%)
        if (!wallKit && halfSpan >= 2.6 && fh0 < 0.26) {
          const lShift = (fh2 - 0.5) * Math.max(0, halfSpan - 1.2);
          const lx = wx + tx * lShift;
          const ly = wy + ty * lShift;
          if (fh1 < 0.6) lanterns.push([lx, ly, baseZ + 3.15, wallYaw]);
          else secLights.push([lx, ly, baseZ + 3.65, wallYaw]);
        }

        // Projecting 3D window sills on 2nd floor (~18% of walls)
        if (!wallKit && height >= 9.0 && halfSpan >= 3.0 && fh1 > 0.82) {
          for (const sgn of [-1, 1]) {
            const sx = wx + tx * (sgn * Math.min(halfSpan * 0.48, 2.8));
            const sy = wy + ty * (sgn * Math.min(halfSpan * 0.48, 2.8));
            sills.push([sx, sy, baseZ + 4.2, wallYaw]);
          }
        }

        // Exterior wall-mounted AC units on ~22% of walls
        if (!wallKit && fh1 < 0.22 && halfSpan >= 2.5) {
          const shift = (fh0 - 0.5) * Math.max(0, halfSpan - 1.4);
          aircons.push([wx + tx * shift, wy + ty * shift, baseZ + 4.6 + (fh2 > 0.5 ? 3.5 : 0), wallYaw]);
        }

        // Corner rainwater downpipe on ~18% of walls
        if (fh2 < 0.18) {
          const cx = wx + tx * (halfSpan - 0.35);
          const cy = wy + ty * (halfSpan - 0.35);
          pipes.push([cx, cy, baseZ, wallYaw]);
        }

        // Ground-level sidewalk utility box on ~10% of walls
        if (fh0 > 0.86 && fh1 > 0.35) {
          const shift = (fh2 - 0.5) * Math.max(0, halfSpan - 1.5);
          const ux = b.cx + nx * (halfOut + 0.42) + tx * shift;
          const uy = b.cy + ny * (halfOut + 0.42) + ty * shift;
          const uz = zAt(ux, uy);
          if (fh2 < 0.5) utilA.push([ux, uy, uz, wallYaw]);
          else utilB.push([ux, uy, uz, wallYaw]);
        }
      }
    }

    const put = (name: string, rows: number[][]) =>
      this.corePools[name]?.add(key, rows, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], 1, 1, 1));
    put('aircon', aircons);
    put('fireEscape', escapes);
    put('fireEscapeBottom', escapeBottoms);
    put('downpipe', pipes);
    put('utilityA', utilA);
    put('utilityB', utilB);
    put('shutterDoor', shutterDoors);
    put('shutterBay', shutterBays);
    put('wallLantern', lanterns);
    put('securityLight', secLights);
    put('windowSill', sills);
  }

  private populateExtended(key: string, boxes: BuildingColliderBox[], tileZ: number) {
    const aptDoors: number[][] = [];
    const aptWindows: number[][] = [];
    const factoryGarages: number[][] = [];
    const factoryWindows: number[][] = [];
    const barriers: number[][] = [];
    const coveredCars: number[][] = [];
    const fences: number[][] = [];
    const skriFacades: number[][] = [];
    const stanFacades: number[][] = [];
    const waterTowers: number[][] = [];
    const ruralA: number[][] = [];
    const ruralB: number[][] = [];
    const gasStations: number[][] = [];
    const tokyoVendings: number[][] = [];
    const londonPhones: number[][] = [];

    const zAt = (x: number, y: number) => (this.heightAt ? this.heightAt(x, y) : tileZ);

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const height = b.z1 - b.z0;
      if (height < 3.2 || b.hx < 2.2 || b.hy < 2.2) continue;

      const h0 = hash2(b.cx, b.cy, 11);
      const h1 = hash2(b.cx, b.cy, 12);
      const cos = Math.cos(b.yaw);
      const sin = Math.sin(b.yaw);
      const baseZ = zAt(b.cx, b.cy);

      // Wrap small rural/village low-rise boxes (e.g. Crete hillside houses/villas)
      // with real textured 3D CC-BY 4.0 stone/pitched-roof village houses so plain boxes disappear cleanly!
      if (height <= 14.5 && b.hx <= 16.0 && b.hy <= 16.0 && boxes.length <= 80) {
        const s = Math.max(height * 1.24, Math.max(b.hx, b.hy) * 1.55);
        if (h0 < 0.52) ruralA.push([b.cx, b.cy, baseZ - 0.15, b.yaw, s]);
        else ruralB.push([b.cx, b.cy, baseZ - 0.15, b.yaw, s]);
        continue;
      }

      // Iconic NYC/urban rooftop wooden water tower on ~18% of mid-rise city roofs (14..48 m)
      if (height >= 14 && height <= 48 && b.hx >= 5.5 && b.hy >= 5.5 && h0 < 0.18) {
        const rx = b.cx + (h1 - 0.5) * b.hx * 0.6;
        const ry = b.cy + (h0 - 0.5) * b.hy * 0.6;
        waterTowers.push([rx, ry, baseZ + height, b.yaw, 1]);
      }

      // Occasional roadside CC-BY 4.0 gas station tucked beside wide low-rise corner lots
      if (height >= 4.0 && height <= 9.5 && b.hx >= 7.0 && b.hy >= 7.0 && h1 > 0.96 && gasStations.length < 1) {
        const gx = b.cx + cos * (b.hx + 5.5);
        const gy = b.cy + sin * (b.hx + 5.5);
        gasStations.push([gx, gy, zAt(gx, gy), b.yaw, 1]);
      }

      if (height < 5.5 || b.hx < 2.6 || b.hy < 2.6) continue;

      // Dress BOTH opposite street-facing walls with balanced 3D architectural relief (keeps iGPU tris ~1.3M @ 45+ fps)
      const alongY = b.hx >= b.hy;
      for (const faceSign of [-1, 1] as const) {
        const fh0 = hash2(b.cx + faceSign * 4.3, b.cy - faceSign * 2.1, 11);
        const fh1 = hash2(b.cx - faceSign * 3.7, b.cy + faceSign * 5.9, 12);
        const fh2 = hash2(b.cx + faceSign * 7.1, b.cy + faceSign * 3.3, 13);
        const fh3 = hash2(b.cx - faceSign * 6.2, b.cy - faceSign * 4.7, 14);
        const nx = alongY ? -sin * faceSign : cos * faceSign;
        const ny = alongY ? cos * faceSign : sin * faceSign;
        const tx = -ny;
        const ty = nx;
        const halfOut = alongY ? b.hy : b.hx;
        const halfSpan = alongY ? b.hx : b.hy;
        const wallYaw = Math.atan2(ny, nx);
        const wx = b.cx + nx * (halfOut + 0.14);
        const wy = b.cy + ny * (halfOut + 0.14);

        const isIndustrial = height <= 16.5 && fh1 > 0.72;

        if (!isIndustrial && halfSpan >= 3.2) {
          // Real 3D recessed apartment doorway at ground level (~24% of street walls)
          if (fh0 < 0.24) {
            const shift = (fh2 - 0.5) * Math.max(0, halfSpan - 2.2);
            aptDoors.push([wx + tx * shift, wy + ty * shift, baseZ, wallYaw]);
          }
          // Real 3D recessed apartment window/balcony bay on 2nd floor (~22% of walls)
          if (height >= 8.5 && fh1 < 0.22) {
            const offset = (fh3 - 0.5) * Math.max(0, halfSpan - 2.2);
            aptWindows.push([wx + tx * offset, wy + ty * offset, baseZ + 3.65, wallYaw]);
          }
        } else if (isIndustrial && halfSpan >= 3.8) {
          // Real 3D industrial brick & steel garage bay + upper factory window
          factoryGarages.push([wx, wy, baseZ, wallYaw]);
          if (height >= 7.5) {
            factoryWindows.push([wx, wy, baseZ + 3.9, wallYaw]);
          }
        }

        // Authentic city-specific sidewalk culture (zero extra draw cost in other cities)
        if ((this.cityId === 'tokyo' || this.cityId === 'seoul') && fh1 < 0.24 && halfSpan >= 3.2) {
          const vx = b.cx + nx * (halfOut + 0.52) + tx * ((fh2 - 0.5) * Math.max(0, halfSpan - 1.8));
          const vy = b.cy + ny * (halfOut + 0.52) + ty * ((fh2 - 0.5) * Math.max(0, halfSpan - 1.8));
          tokyoVendings.push([vx, vy, zAt(vx, vy), wallYaw]);
        } else if (this.cityId === 'london' && fh1 < 0.16 && halfSpan >= 3.4) {
          const px = b.cx + nx * (halfOut + 0.72) + tx * ((fh2 - 0.5) * Math.max(0, halfSpan - 2.0));
          const py = b.cy + ny * (halfOut + 0.72) + ty * ((fh2 - 0.5) * Math.max(0, halfSpan - 2.0));
          londonPhones.push([px, py, zAt(px, py), wallYaw]);
        }

        // Real 3D weathered concrete Jersey barrier along ~6% of building fronts
        if (fh2 < 0.06 && halfSpan >= 3.5) {
          const bx = b.cx + nx * (halfOut + 0.95);
          const by = b.cy + ny * (halfOut + 0.95);
          barriers.push([bx, by, zAt(bx, by), wallYaw]);
        }

        // Real 3D chain-link lot fence along ~5% of walls
        if (fh3 < 0.05 && halfSpan >= 3.2) {
          const fx = b.cx + nx * (halfOut + 0.55) + tx * (halfSpan - 1.1);
          const fy = b.cy + ny * (halfOut + 0.55) + ty * (halfSpan - 1.1);
          fences.push([fx, fy, zAt(fx, fy), wallYaw]);
        }

        // Real 3D tarp-covered parked street car tucked parallel beside ~5% of wide building curbs
        if (fh0 > 0.91 && fh2 > 0.45 && halfSpan >= 5.2) {
          const cx = b.cx + nx * (halfOut + 1.45) + tx * ((fh3 - 0.5) * 2.0);
          const cy = b.cy + ny * (halfOut + 1.45) + ty * ((fh3 - 0.5) * 2.0);
          coveredCars.push([cx, cy, zAt(cx, cy), wallYaw + Math.PI / 2]);
        }

        // Real CC-BY 4.0 photogrammetry European street facades (3dhdscan) on ~8% of wide mid-rise buildings
        if (height >= 11 && height <= 32 && halfSpan >= 7.5 && fh1 > 0.92) {
          if (fh2 < 0.5) skriFacades.push([wx, wy, baseZ, wallYaw]);
          else stanFacades.push([wx, wy, baseZ, wallYaw]);
        }
      }
    }

    const put = (name: string, rows: number[][]) =>
      this.extPools[name]?.add(key, rows, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], 1, 1, 1));
    put('aptDoor', aptDoors);
    put('aptWindow', aptWindows);
    put('factoryGarage', factoryGarages);
    put('factoryWindow', factoryWindows);
    put('barrier', barriers);
    put('coveredCar', coveredCars);
    put('fence', fences);
    put('facadeSkrivanova', skriFacades);
    put('facadeStankova', stanFacades);
    put('tokyoVending', tokyoVendings);
    put('londonPhoneBox', londonPhones);
    const putS = (name: string, rows: number[][]) =>
      this.extPools[name]?.add(key, rows, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], r[4], r[4], r[4]));
    putS('waterTower', waterTowers);
    putS('ruralHouseA', ruralA);
    putS('ruralHouseB', ruralB);
    putS('gasStation', gasStations);
  }

  removeTile(key: string) {
    this.pendingTiles.delete(key);
    for (const p of Object.values(this.corePools)) p.remove(key);
    for (const p of Object.values(this.extPools)) p.remove(key);
  }

  flush(hideEmpty: boolean) {
    if (this.coreReady) for (const p of Object.values(this.corePools)) p.flush(hideEmpty);
    if (this.extReady) for (const p of Object.values(this.extPools)) p.flush(hideEmpty);
  }

  dispose() {
    this.disposed = true;
    this.pendingTiles.clear();
    for (const p of Object.values(this.corePools)) p.dispose();
    for (const p of Object.values(this.extPools)) p.dispose();
    this.root.removeFromParent();
  }
}
