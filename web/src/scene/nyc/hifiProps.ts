// Stage 3 Near-Field Hi-Fi Street Dressing & Architectural Clutter for OSM Cities.
// Reuses the already-credited, KTX2+Meshopt CC0 Poly Haven props inside `web/public/assets/city/city_props.glb`
// (hydrant__lod1, trash_can__lod1, utility_box_a__lod1, utility_box_b__lod1, aircon__lod1, fire_escape__lod1,
// downpipe__lod1) as static-usage InstancedMeshes placed strictly on PROP_DETAIL_LAYER around near-field buildings.
// Zero extra external downloads, zero physics collider changes, zero per-frame allocations.
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../loaders';
import { pubUrl } from '../../assetBase';
import { InstanceSet, writeMatrix } from './signage';
import { PROP_DETAIL_LAYER } from '../../fx/roadReflections';
import type { BuildingColliderBox } from './props';

const PROPS_URL = pubUrl('/assets/city/city_props.glb');

interface PropMeshTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

interface HiFiTemplates {
  hydrant?: PropMeshTemplate;
  waste?: PropMeshTemplate;
  utilityA?: PropMeshTemplate;
  utilityB?: PropMeshTemplate;
  aircon?: PropMeshTemplate;
  fireEscape?: PropMeshTemplate;
  downpipe?: PropMeshTemplate;
}

let templatesP: Promise<HiFiTemplates | null> | null = null;

function extractFirstMesh(root: THREE.Object3D, nodeName: string): PropMeshTemplate | undefined {
  const obj = root.getObjectByName(nodeName);
  if (!obj) return undefined;
  let found: THREE.Mesh | null = null;
  obj.traverse((o) => {
    if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh;
  });
  if (!found) return undefined;
  const mesh = found as THREE.Mesh;
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!mesh.geometry || !mat) return undefined;
  return { geometry: mesh.geometry, material: mat };
}

function loadTemplates(): Promise<HiFiTemplates | null> {
  if (!templatesP) {
    templatesP = loadGLTF(PROPS_URL)
      .then((gltf) => {
        const sc = gltf.scene;
        return {
          hydrant: extractFirstMesh(sc, 'hydrant__lod1'),
          waste: extractFirstMesh(sc, 'trash_can__lod1'),
          utilityA: extractFirstMesh(sc, 'utility_box_a__lod1'),
          utilityB: extractFirstMesh(sc, 'utility_box_b__lod1'),
          aircon: extractFirstMesh(sc, 'aircon__lod1'),
          fireEscape: extractFirstMesh(sc, 'fire_escape__lod1'),
          downpipe: extractFirstMesh(sc, 'downpipe__lod1'),
        } satisfies HiFiTemplates;
      })
      .catch(() => null);
  }
  return templatesP;
}

/** Deterministic [0, 1) hash from building coordinates so dressing placement never flickers across sessions. */
function hash2(x: number, y: number, salt: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + salt * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Instanced near-field Poly Haven CC0 architectural wall & sidewalk clutter attached to streamed OSM tiles.
 * Populates aircon units, fire escapes, downpipes, and utility boxes on street-facing building walls,
 * and upgrades procedural hydrant/waste meshes in-place once `city_props.glb` finishes async decode.
 */
export class HiFiStreetDressing {
  readonly root = new THREE.Group();
  private sets: Record<string, InstanceSet> = {};
  private ready = false;
  private disposed = false;
  private pendingTiles = new Map<string, { z: number; boxes: BuildingColliderBox[] }>();
  private upgradeTargets: { hydrant?: THREE.InstancedMesh; waste?: THREE.InstancedMesh } = {};
  private heightAt: ((x: number, y: number) => number) | null = null;

  constructor(
    parent: THREE.Object3D,
    targets: { hydrant?: THREE.InstancedMesh; waste?: THREE.InstancedMesh },
  ) {
    this.root.name = 'nyc_hifi_dressing';
    this.root.matrixAutoUpdate = false;
    this.upgradeTargets = targets;
    parent.add(this.root);

    // Non-blocking async load: OSM streets render immediately, then hi-fi CC0 props snap in cleanly.
    void loadTemplates().then((tpl) => {
      if (this.disposed || !tpl) return;
      this.initWithTemplates(tpl);
    });
  }

  setHeightProvider(fn: ((x: number, y: number) => number) | null) {
    this.heightAt = fn;
  }

  private initWithTemplates(tpl: HiFiTemplates) {
    // 1. Upgrade procedural sidewalk hydrants and waste bins in-place (preserves breakable-pole slots & transforms)
    if (tpl.hydrant && this.upgradeTargets.hydrant) {
      this.upgradeTargets.hydrant.geometry = tpl.hydrant.geometry;
      this.upgradeTargets.hydrant.material = tpl.hydrant.material;
    }
    if (tpl.waste && this.upgradeTargets.waste) {
      this.upgradeTargets.waste.geometry = tpl.waste.geometry;
      this.upgradeTargets.waste.material = tpl.waste.material;
    }

    // 2. Allocate static-usage instanced pools for road-adjacent building architectural dressing (PROP_DETAIL_LAYER)
    const addPool = (name: string, t: PropMeshTemplate | undefined, cap: number) => {
      if (!t) return;
      const set = new InstanceSet(t.geometry, t.material, cap, 0, `nyc_hifi_${name}`);
      set.mesh.layers.set(PROP_DETAIL_LAYER);
      set.mesh.castShadow = false;
      set.mesh.receiveShadow = true;
      this.sets[name] = set;
      this.root.add(set.mesh);
    };
    addPool('aircon', tpl.aircon, 2200);
    addPool('fireEscape', tpl.fireEscape, 1200);
    addPool('downpipe', tpl.downpipe, 1800);
    addPool('utilityA', tpl.utilityA, 1200);
    addPool('utilityB', tpl.utilityB, 1200);

    this.ready = true;
    for (const [key, entry] of this.pendingTiles) {
      this.populateTile(key, entry.boxes, entry.z);
    }
    this.flush(true);
  }

  setTileBuildings(key: string, boxes: BuildingColliderBox[] | undefined, z = 0) {
    if (!boxes || !boxes.length) {
      this.removeTile(key);
      return;
    }
    this.pendingTiles.set(key, { z, boxes });
    if (this.ready) this.populateTile(key, boxes, z);
  }

  private populateTile(key: string, boxes: BuildingColliderBox[], tileZ: number) {
    const aircons: number[][] = [];
    const escapes: number[][] = [];
    const pipes: number[][] = [];
    const utilA: number[][] = [];
    const utilB: number[][] = [];

    const zAt = (x: number, y: number) => (this.heightAt ? this.heightAt(x, y) : tileZ);

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const height = b.z1 - b.z0;
      if (height < 6.5 || b.hx < 2.2 || b.hy < 2.2) continue;

      const h0 = hash2(b.cx, b.cy, 1);
      const h1 = hash2(b.cx, b.cy, 2);
      const h2 = hash2(b.cx, b.cy, 3);
      const cos = Math.cos(b.yaw);
      const sin = Math.sin(b.yaw);
      const baseZ = zAt(b.cx, b.cy);

      // Pick 1-2 street-facing walls per eligible building to stay well within iGPU triangle budgets
      const faceSign = h0 < 0.5 ? 1 : -1;
      const alongY = h1 < 0.5;
      const nx = alongY ? -sin * faceSign : cos * faceSign;
      const ny = alongY ? cos * faceSign : sin * faceSign;
      const tx = -ny;
      const ty = nx;
      const halfOut = alongY ? b.hy : b.hx;
      const halfSpan = alongY ? b.hx : b.hy;
      const wallYaw = Math.atan2(ny, nx);
      const wx = b.cx + nx * (halfOut + 0.08);
      const wy = b.cy + ny * (halfOut + 0.08);

      // Fire escape on ~22% of mid-rise buildings (11..36 m)
      if (height >= 11 && height <= 38 && h0 < 0.22 && halfSpan >= 3.2) {
        const shift = (h2 - 0.5) * Math.max(0, halfSpan - 2.2);
        const fx = wx + tx * shift;
        const fy = wy + ty * shift;
        escapes.push([fx, fy, baseZ + 4.4, wallYaw]);
      }

      // Exterior wall-mounted AC units on ~38% of buildings (1-2 units on 2nd/3rd floor)
      if (h1 < 0.38 && halfSpan >= 2.5) {
        const shift = (h0 - 0.5) * Math.max(0, halfSpan - 1.4);
        aircons.push([wx + tx * shift, wy + ty * shift, baseZ + 4.6 + (h2 > 0.5 ? 3.5 : 0), wallYaw]);
      }

      // Corner rainwater downpipe on ~30% of buildings
      if (h2 < 0.30) {
        const cx = wx + tx * (halfSpan - 0.35);
        const cy = wy + ty * (halfSpan - 0.35);
        pipes.push([cx, cy, baseZ, wallYaw]);
      }

      // Ground-level sidewalk utility box on ~18% of buildings
      if (h0 > 0.72 && h1 > 0.35) {
        const shift = (h2 - 0.5) * Math.max(0, halfSpan - 1.5);
        const ux = b.cx + nx * (halfOut + 0.42) + tx * shift;
        const uy = b.cy + ny * (halfOut + 0.42) + ty * shift;
        const uz = zAt(ux, uy);
        if (h2 < 0.5) utilA.push([ux, uy, uz, wallYaw]);
        else utilB.push([ux, uy, uz, wallYaw]);
      }
    }

    this.sets.aircon?.add(key, aircons, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], 1, 1, 1));
    this.sets.fireEscape?.add(key, escapes, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], 1, 1, 1));
    this.sets.downpipe?.add(key, pipes, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], 1, 1, 1));
    this.sets.utilityA?.add(key, utilA, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], 1, 1, 1));
    this.sets.utilityB?.add(key, utilB, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], 1, 1, 1));
  }

  removeTile(key: string) {
    this.pendingTiles.delete(key);
    for (const s of Object.values(this.sets)) s.remove(key);
  }

  flush(hideEmpty: boolean) {
    if (!this.ready) return;
    for (const s of Object.values(this.sets)) s.flush(hideEmpty);
  }

  dispose() {
    this.disposed = true;
    this.pendingTiles.clear();
    for (const s of Object.values(this.sets)) {
      s.mesh.removeFromParent();
      s.dispose();
    }
    this.root.removeFromParent();
  }
}
