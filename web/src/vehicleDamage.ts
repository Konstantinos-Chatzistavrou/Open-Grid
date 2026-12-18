// Apache-2.0 — GPU dent / smoke visuals for the damage of AI racers and Police Interceptors.
// The damage maths itself (the two-layer energy model of core/src/damage.cpp) is in coreDamageSim.ts, which has no three.js in it
// so Node can test it against the C++ core (web/tools/damage_parity.mjs). Re-exported here so existing imports keep working.
import * as THREE from 'three/webgpu';
import { Dents } from './scene/dents';
import { Particles } from './scene/damage';
import { materialsOf } from './scene/city';
import { CoreDamageSim, CORE_DAMAGE_PARAMS, ZONE_FRONT, ZONE_REAR, ZONE_LEFT, ZONE_RIGHT, type ImpactHitResult } from './coreDamageSim';

export { CoreDamageSim, CORE_DAMAGE_PARAMS, ZONE_FRONT, ZONE_REAR, ZONE_LEFT, ZONE_RIGHT };
export type { ImpactHitResult };

const SKIP_DENT_RE = /wheel_|Wheel|caliper_|interior|seat|dashboard|steering|wheel_well|underbody|hood_inner|glass|lightbar|strobe|antenna/i;
const INWARD = [
  new THREE.Vector3(0, 0, -1), // front -> push backward
  new THREE.Vector3(0, 0, 1),  // rear -> push forward
  new THREE.Vector3(-1, 0, 0), // left (+X in model space) -> push right (-X)
  new THREE.Vector3(1, 0, 0),  // right (-X in model space) -> push left (+X)
];

export interface RoadObstacle {
  x: number;
  z: number;
  v: number;
  lat: number;
  radius?: number;
  isCop?: boolean;
  isBlock?: boolean;
}

/** Shared instanced smoke + spark pool for all AI racers and Police Interceptors (only 2 draw calls total for the entire city!). */
export class SharedDamageVfx {
  readonly smoke: Particles;
  readonly sparks: Particles;
  private tmpPos = new THREE.Vector3();
  private tmpVel = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.smoke = new Particles(140, { additive: false, gravity: 1.4, grow: 1.8, drag: 1.4, style: 'smoke', opacity: 0.65 });
    this.smoke.color.setHex(0x8a929e);
    this.sparks = new Particles(120, { additive: true, gravity: -9.8, grow: -0.4, drag: 1.8, style: 'soft' });
    this.sparks.color.setHex(0xffc966);
    scene.add(this.smoke.sprite, this.sparks.sprite);
  }

  emitSparks(worldPos: THREE.Vector3, count: number, intensity = 1) {
    const n = Math.min(18, Math.max(2, Math.round(count)));
    for (let i = 0; i < n; i++) {
      this.tmpPos.copy(worldPos).addScaledVector(
        this.tmpVel.set(Math.random() - 0.5, Math.random() * 0.4, Math.random() - 0.5),
        0.35,
      );
      this.tmpVel.set(
        (Math.random() - 0.5) * 9 * intensity,
        2.0 + Math.random() * 5.0 * intensity,
        (Math.random() - 0.5) * 9 * intensity,
      );
      this.sparks.emit(this.tmpPos, this.tmpVel, 0.25 + Math.random() * 0.35, 0.14 + Math.random() * 0.14);
    }
  }

  emitHoodSmoke(worldPos: THREE.Vector3, dark = false) {
    this.smoke.color.setHex(dark ? 0x262a32 : 0x9ba3b0);
    this.tmpVel.set((Math.random() - 0.5) * 1.1, 1.3 + Math.random() * 1.2, (Math.random() - 0.5) * 1.1);
    this.smoke.emit(worldPos, this.tmpVel, 1.2 + Math.random() * 0.9, dark ? 0.65 : 0.48);
  }

  update(dt: number) {
    this.smoke.update(dt);
    this.sparks.update(dt);
  }

  clear() {
    this.smoke.clear();
    this.sparks.clear();
  }
}

/**
 * Per-car visual damage rig (GPU vertex-shader Dents + hood smoke origin).
 * Uses `Dents` with per-car cloned body materials so each AI rival and Police Interceptor visibly crumples
 * independently at zero per-hit CPU cost (early-outs on GPU while undamaged).
 */
export class VehicleDamageRig {
  readonly dents = new Dents();
  readonly hoodLocal = new THREE.Vector3(0, 0.82, 1.45);
  private smokeAcc = 0;
  private tmpWorld = new THREE.Vector3();
  private tmpLocal = new THREE.Vector3();

  constructor(model: THREE.Object3D) {
    model.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(model);
    if (!box.isEmpty()) {
      const localBox = box.clone().applyMatrix4(model.matrixWorld.clone().invert());
      this.dents.setBounds(localBox);
      this.hoodLocal.set(0, localBox.min.y + (localBox.max.y - localBox.min.y) * 0.58, localBox.max.z * 0.68);
    }
    const clonedMats = new Map<THREE.Material, THREE.Material>();
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      // Check full ancestor chain so wheels/glass/lightbars are never dented
      let cur: THREE.Object3D | null = m;
      while (cur && cur !== model) {
        if (SKIP_DENT_RE.test(cur.name)) return;
        cur = cur.parent;
      }
      const mats = materialsOf(m);
      let anyDentable = false;
      const nextMats = mats.map((mat) => {
        if ((mat as { transparent?: boolean }).transparent || (mat as { isMeshBasicMaterial?: boolean }).isMeshBasicMaterial) {
          return mat;
        }
        anyDentable = true;
        let cm = clonedMats.get(mat);
        if (!cm) {
          cm = mat.clone();
          (cm as unknown as { positionNode?: THREE.Node }).positionNode = this.dents.positionNode;
          clonedMats.set(mat, cm);
        }
        return cm;
      });
      if (anyDentable) {
        m.material = Array.isArray(m.material) ? nextMats : nextMats[0];
        this.dents.register(m, model);
      }
    });
  }

  /** Apply an impact hit visually (GPU vertex dent + zone crumple + optional spark burst). */
  applyHit(sim: CoreDamageSim, hit: ImpactHitResult, carRoot: THREE.Object3D, vfx?: SharedDamageVfx | null) {
    const depth = Math.min(0.42, 0.06 + Math.sqrt(Math.max(0, hit.energyKj)) * 0.036);
    const radius = Math.min(1.15, 0.45 + depth * 1.4);
    const lp = this.tmpLocal.set(hit.localPoint.x, hit.localPoint.y, hit.localPoint.z);
    this.dents.add(lp, INWARD[hit.zone] ?? INWARD[0], depth, radius);
    this.dents.setCrush(sim.crush[0], sim.crush[1], sim.crush[2], sim.crush[3]);
    if (vfx && hit.energyKj > 1.5) {
      this.tmpWorld.copy(lp).applyMatrix4(carRoot.matrixWorld);
      vfx.emitSparks(this.tmpWorld, 5 + hit.energyKj * 0.4, Math.min(1.4, 0.6 + hit.energyKj * 0.03));
    }
  }

  /** Update ongoing hood steam/smoke when engine/cooling is damaged. */
  updateSmoke(dt: number, sim: CoreDamageSim, carRoot: THREE.Object3D, vfx?: SharedDamageVfx | null) {
    if (!vfx || sim.severity < CORE_DAMAGE_PARAMS.overheatSeverity * 0.85) return;
    const rate = sim.totaled ? 12 : 4 + sim.severity * 7;
    this.smokeAcc += dt * rate;
    if (this.smokeAcc >= 1) {
      this.smokeAcc -= Math.floor(this.smokeAcc);
      this.tmpWorld.copy(this.hoodLocal).applyMatrix4(carRoot.matrixWorld);
      vfx.emitHoodSmoke(this.tmpWorld, sim.totaled || sim.severity > 0.78);
    }
  }

  /** Headlight multiplier accounting for frontal impact flicker & failure. */
  headlightFactor(sim: CoreDamageSim): number {
    if (!sim.headlightsBroken) return 1;
    if (sim.headlightFlickerT > 0) {
      return Math.sin(sim.headlightFlickerT * 42) > 0.15 ? 0.7 : 0.05;
    }
    return 0;
  }

  clear() {
    this.dents.clear();
    this.smokeAcc = 0;
  }
}
