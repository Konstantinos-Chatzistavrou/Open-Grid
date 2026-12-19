// Photorealistic 3D Photogrammetry Nature System for Open-Grid (Poly Haven CC0 KTX2+Meshopt scans).
// Populates streamed OSM cities, parks, coastal roads (Crete/LA), and avenues with:
//   - 3 real 3D photogrammetry hero trees (`searsia_lucida`, `searsia_burchellii`, `island_tree_02`)
//     rendered in a tight near-field ring around the camera (< 58 m, capped for iGPU triangle budgets)
//   - 3 real 3D photogrammetry understory plants (`grass_medium_01`, `fern_02`, `shrub_sorrel_01`)
//   - 3 real 3D photogrammetry rocks & boulders (`boulder_01`, `rock_moss_set_02`, `namaqualand_boulder_02`)
// Every mesh sits on PROP_DETAIL_LAYER (skipped by planar road reflections) and grounds cleanly via heightAt(x, y).
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../loaders';
import { pubUrl } from '../../assetBase';
import { writeMatrix } from './signage';
import { PROP_DETAIL_LAYER } from '../../fx/roadReflections';
import { extractBakedModel, hash2, MultiInstancePool, type BakedModel } from './hifiProps';
import { instanceSlots } from '../instancing';

const KIT_MODEL = (id: string) => pubUrl(`/assets/kit/models/${id}/model.glb`);

interface NatureTemplates {
  treeSearsiaA?: BakedModel | null;
  treeSearsiaB?: BakedModel | null;
  treeIsland?: BakedModel | null;
  treeNextSpring?: BakedModel | null;
  treePalm?: BakedModel | null;
  treeAnthropos?: BakedModel | null;
  treeOlive?: BakedModel | null;
  fern?: BakedModel | null;
  shrub?: BakedModel | null;
  grass?: BakedModel | null;
  boulder?: BakedModel | null;
  mossRock?: BakedModel | null;
  sunBoulder?: BakedModel | null;
}

let natureP: Promise<NatureTemplates> | null = null;

function loadNatureTemplates(): Promise<NatureTemplates> {
  if (!natureP) {
    const safe = (id: string) => loadGLTF(KIT_MODEL(id)).catch(() => null);
    natureP = Promise.all([
      safe('searsia_lucida'),
      safe('searsia_burchellii'),
      safe('island_tree_02'),
      safe('sketchfab_tree_nextspring'),
      safe('sketchfab_palm_nextspring'),
      safe('sketchfab_park_trees_anthropos'),
      safe('nature_olive_tree'),
      safe('fern_02'),
      safe('shrub_sorrel_01'),
      safe('grass_medium_01'),
      safe('boulder_01'),
      safe('rock_moss_set_02'),
      safe('namaqualand_boulder_02'),
    ]).then(([sa, sb, isl, nsTree, nsPalm, anth, olive, fern, shrub, grass, bld, moss, sun]) => ({
      treeSearsiaA: sa ? extractBakedModel(sa.scene, undefined, { targetHeight: 7.4 }) : null,
      treeSearsiaB: sb ? extractBakedModel(sb.scene, undefined, { targetHeight: 8.2 }) : null,
      treeIsland: isl ? extractBakedModel(isl.scene, undefined, { targetHeight: 9.2 }) : null,
      treeNextSpring: nsTree ? extractBakedModel(nsTree.scene, undefined, { targetHeight: 8.6 }) : null,
      treePalm: nsPalm ? extractBakedModel(nsPalm.scene, undefined, { targetHeight: 10.2 }) : null,
      treeAnthropos: anth ? extractBakedModel(anth.scene, undefined, { targetHeight: 9.5 }) : null,
      treeOlive: olive ? extractBakedModel(olive.scene, undefined, { targetHeight: 6.2 }) : null,
      fern: fern ? extractBakedModel(fern.scene, undefined, { targetHeight: 0.72 }) : null,
      shrub: shrub ? extractBakedModel(shrub.scene, undefined, { targetHeight: 0.92 }) : null,
      grass: grass ? extractBakedModel(grass.scene, undefined, { targetHeight: 0.42 }) : null,
      boulder: bld ? extractBakedModel(bld.scene, undefined, { targetHeight: 1.05 }) : null,
      mossRock: moss ? extractBakedModel(moss.scene, undefined, { targetHeight: 0.85 }) : null,
      sunBoulder: sun ? extractBakedModel(sun.scene, undefined, { targetHeight: 1.15 }) : null,
    }));
  }
  return natureP;
}

export interface NatureTreeAnchor {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  kind: 0 | 1 | 2 | 3 | 4 | 5 | 6;
}

const HERO_TREE_CAP = 42;
const HERO_TREE_RANGE_SQ = 58 * 58;

/** Deterministic check for whether a tree slot is promoted to a real 3D photogrammetry Poly Haven hero tree. */
export function isPhotoTreeSlot(x: number, y: number): boolean {
  return hash2(x, y, 71) < 0.24;
}

export class HiFiNature {
  readonly root = new THREE.Group();
  private groundPools: Record<string, MultiInstancePool> = {};
  private heroTreeMeshes: THREE.InstancedMesh[][] = [[], [], [], [], [], [], []];
  private ready = false;
  private disposed = false;
  private readonly cityId: string;
  private heightAt: ((x: number, y: number) => number) | null = null;
  private tileTrees = new Map<string, { z: number; rows: number[][] }>();
  private heroAnchors = new Map<string, NatureTreeAnchor[]>();
  private lastCamX = 1e9;
  private lastCamY = 1e9;

  constructor(parent: THREE.Object3D, cityId = 'nyc') {
    this.cityId = cityId;
    this.root.name = 'nyc_hifi_nature';
    this.root.matrixAutoUpdate = false;
    parent.add(this.root);

    void loadNatureTemplates().then((tpl) => {
      if (this.disposed) return;
      this.init(tpl);
    });
  }

  get isReady() {
    return this.ready;
  }

  setHeightProvider(fn: ((x: number, y: number) => number) | null) {
    this.heightAt = fn;
  }

  private init(tpl: NatureTemplates) {
    const addGround = (name: string, m: BakedModel | null | undefined, cap: number) => {
      if (!m) return;
      this.groundPools[name] = new MultiInstancePool(this.root, m, cap, `nyc_nature_${name}`);
    };
    addGround('grass', tpl.grass, 3600);
    addGround('fern', tpl.fern, 1600);
    addGround('shrub', tpl.shrub, 1500);
    addGround('boulder', tpl.boulder, 600);
    addGround('mossRock', tpl.mossRock, 650);
    addGround('sunBoulder', tpl.sunBoulder, 600);

    // Near-field distance-culled hero photogrammetry & CC-BY 4.0 tree pools (7 species incl. Mediterranean olive trees)
    const treeModels = [
      tpl.treeSearsiaA,
      tpl.treeSearsiaB,
      tpl.treeIsland,
      tpl.treeNextSpring,
      tpl.treePalm,
      tpl.treeAnthropos,
      tpl.treeOlive,
    ];
    for (let k = 0; k < treeModels.length; k++) {
      const m = treeModels[k];
      if (!m) continue;
      for (let p = 0; p < m.parts.length; p++) {
        const part = m.parts[p];
        const im = new THREE.InstancedMesh(part.geometry, part.material, instanceSlots(HERO_TREE_CAP));
        im.name = `nyc_photo_tree_${k}_${p}`;
        im.layers.set(PROP_DETAIL_LAYER);
        im.frustumCulled = false;
        im.matrixAutoUpdate = false;
        im.castShadow = false;
        im.receiveShadow = true;
        im.instanceMatrix.array.fill(0);
        im.count = 1;
        this.root.add(im);
        this.heroTreeMeshes[k].push(im);
      }
    }

    this.ready = true;
    for (const [key, entry] of this.tileTrees) this.populateTile(key, entry.rows, entry.z);
    for (const p of Object.values(this.groundPools)) p.flush(true);
    this.lastCamX = 1e9; // force near hero tree refresh on next update
  }

  setTileTrees(key: string, rows: number[][], tileZ = 0) {
    if (!rows.length) {
      this.removeTile(key);
      return;
    }
    this.tileTrees.set(key, { z: tileZ, rows });
    if (this.ready) this.populateTile(key, rows, tileZ);
  }

  private populateTile(key: string, rows: number[][], tileZ: number) {
    const grass: number[][] = [];
    const ferns: number[][] = [];
    const shrubs: number[][] = [];
    const boulders: number[][] = [];
    const mossRocks: number[][] = [];
    const sunBoulders: number[][] = [];
    const anchors: NatureTreeAnchor[] = [];

    const zAt = (x: number, y: number) => (this.heightAt ? this.heightAt(x, y) : tileZ);

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const tx = r[0], ty = r[1], tyaw = r[2] ?? 0, tscale = r[3] ?? 1;
      const tz = zAt(tx, ty);
      const h0 = hash2(tx, ty, 31);
      const h1 = hash2(tx, ty, 32);
      const h2 = hash2(tx, ty, 33);
      const h3 = hash2(tx, ty, 34);

      // Biome-weighted near-field photogrammetry & CC-BY 4.0 hero tree anchors (Mediterranean olive trees in Crete/Med; palms in LA/Miami/SG)
      if (isPhotoTreeSlot(tx, ty)) {
        const isMed = this.cityId === 'crete' || this.cityId === 'barcelona' || this.cityId === 'athens' || this.cityId === 'rome';
        const isPalmCity = this.cityId === 'losangeles' || this.cityId === 'miami' || this.cityId === 'singapore' || this.cityId === 'sanfrancisco';
        let kind: 0 | 1 | 2 | 3 | 4 | 5 | 6;
        if (isMed) kind = (h0 < 0.48 ? 6 : h0 < 0.72 ? 0 : h0 < 0.88 ? 1 : 4) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
        else if (isPalmCity) kind = (h0 < 0.42 ? 4 : h0 < 0.65 ? 2 : h0 < 0.84 ? 3 : 0) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
        else kind = (h0 < 0.28 ? 3 : h0 < 0.48 ? 0 : h0 < 0.66 ? 1 : h0 < 0.82 ? 2 : 5) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
        anchors.push({ x: tx, y: ty, z: tz, yaw: tyaw, scale: Math.max(0.75, Math.min(1.25, tscale)), kind });
      }

      // 3D photogrammetry tufted grass clumps tucked around ~55% of tree bases / verges
      if (h0 < 0.55) {
        const ang = h1 * Math.PI * 2;
        const dist = 0.65 + h2 * 0.85;
        const gx = tx + Math.cos(ang) * dist;
        const gy = ty + Math.sin(ang) * dist;
        grass.push([gx, gy, zAt(gx, gy) - 0.02, h3 * Math.PI * 2, 0.9 + h2 * 0.65]);
      }

      // 3D photogrammetry ferns around ~24% of trees
      if (h1 < 0.24) {
        const ang = h2 * Math.PI * 2;
        const dist = 0.85 + h3 * 0.85;
        const fx = tx + Math.cos(ang) * dist;
        const fy = ty + Math.sin(ang) * dist;
        ferns.push([fx, fy, zAt(fx, fy) - 0.02, h0 * Math.PI * 2, 0.78 + h3 * 0.55]);
      }

      // 3D photogrammetry flowering roadside shrubs around ~22% of trees
      if (h2 < 0.22 && h1 >= 0.24) {
        const ang = h3 * Math.PI * 2;
        const dist = 0.95 + h0 * 0.85;
        const sx = tx + Math.cos(ang) * dist;
        const sy = ty + Math.sin(ang) * dist;
        shrubs.push([sx, sy, zAt(sx, sy) - 0.02, h1 * Math.PI * 2, 0.8 + h0 * 0.55]);
      }

      // 3D photogrammetry rocks & boulders tucked along ~14% of park/roadside tree clusters
      if (h3 < 0.14) {
        const ang = (h0 + 0.5) * Math.PI * 2;
        const dist = 1.25 + h1 * 1.1;
        const bx = tx + Math.cos(ang) * dist;
        const by = ty + Math.sin(ang) * dist;
        const row = [bx, by, zAt(bx, by) - 0.06, h2 * Math.PI * 2, 0.65 + h0 * 0.65];
        if (h1 < 0.34) boulders.push(row);
        else if (h1 < 0.68) mossRocks.push(row);
        else sunBoulders.push(row);
      }
    }

    this.heroAnchors.set(key, anchors);
    const put = (name: string, list: number[][]) =>
      this.groundPools[name]?.add(key, list, (r, m, mo) => writeMatrix(m, mo, r[0], r[1], r[2], r[3], r[4], r[4], r[4]));
    put('grass', grass);
    put('fern', ferns);
    put('shrub', shrubs);
    put('boulder', boulders);
    put('mossRock', mossRocks);
    put('sunBoulder', sunBoulders);
    this.lastCamX = 1e9; // refresh near hero tree ring
  }

  /** Update the near-field photogrammetry hero tree ring whenever the camera moves > 6 m. */
  updateCamera(camX: number, camY: number, maxRange = 58) {
    if (!this.ready) return;
    const dxC = camX - this.lastCamX, dyC = camY - this.lastCamY;
    if (dxC * dxC + dyC * dyC < 36) return;
    this.lastCamX = camX;
    this.lastCamY = camY;

    const r2Max = Math.min(HERO_TREE_RANGE_SQ, maxRange * maxRange);
    const buckets: { d2: number; a: NatureTreeAnchor }[][] = [[], [], [], [], [], [], []];
    for (const list of this.heroAnchors.values()) {
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const dx = a.x - camX, dy = a.y - camY;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r2Max) buckets[a.kind].push({ d2, a });
      }
    }

    for (let k = 0; k < 7; k++) {
      const meshes = this.heroTreeMeshes[k];
      if (!meshes.length) continue;
      const list = buckets[k];
      if (list.length > HERO_TREE_CAP) list.sort((u, v) => u.d2 - v.d2);
      const count = Math.min(list.length, HERO_TREE_CAP);
      for (let p = 0; p < meshes.length; p++) {
        const im = meshes[p];
        const arr = im.instanceMatrix.array as Float32Array;
        for (let i = 0; i < count; i++) {
          const a = list[i].a;
          writeMatrix(arr, i * 16, a.x, a.y, a.z, a.yaw, a.scale, a.scale, a.scale);
        }
        im.count = count;
        im.visible = count > 0;
        if (count > 0) {
          im.instanceMatrix.clearUpdateRanges();
          im.instanceMatrix.addUpdateRange(0, count * 16);
          im.instanceMatrix.needsUpdate = true;
        }
      }
    }
  }

  removeTile(key: string) {
    this.tileTrees.delete(key);
    this.heroAnchors.delete(key);
    for (const p of Object.values(this.groundPools)) p.remove(key);
    this.lastCamX = 1e9;
  }

  flush(hideEmpty: boolean) {
    if (!this.ready) return;
    for (const p of Object.values(this.groundPools)) p.flush(hideEmpty);
  }

  dispose() {
    this.disposed = true;
    this.tileTrees.clear();
    this.heroAnchors.clear();
    for (const p of Object.values(this.groundPools)) p.dispose();
    for (const grp of this.heroTreeMeshes) {
      for (const im of grp) {
        im.removeFromParent();
        im.dispose();
      }
    }
    this.root.removeFromParent();
  }
}
