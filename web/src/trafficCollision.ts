// Apache-2.0 — Real dynamic Rapier rigid-body physics & impact damage for nearby city traffic.
// Keeps a pool of 8 real dynamic Rapier car bodies (1,320..2,150 kg by class) around the player.
// While cruising, each body smoothly tracks TrafficSim with bounded tire authority; the instant ANY
// vehicle (player, AI rival, OR police interceptor!) hits it, Rapier natively resolves true
// Newton's-3rd-law momentum exchange (zero immovable kinematic walls, zero velocity-halving hacks!)
// and the struck civilian car switches to pure dynamic skidding/spinning/rolling with damage & VFX.
import RAPIER from '@dimforge/rapier3d-compat';
import { GROUP_CAR, type PhysicsWorld } from './physics/world';
import type { TrafficAgent, TrafficSim } from './trafficSim';

/** cars that can be physically solid & dynamic at once */
export const COLLISION_POOL = 8;
/** a car is a candidate when it is this close to the player (m) */
export const COLLISION_RANGE = 45;
/** seconds a car that was hit stays where it is before it drives on (a fender-bender) */
export const HIT_HOLD_S = 12;
const BOX_HALF_HEIGHT = 0.44;
const CG_HEIGHT = 0.48;
const PARK = { x: 0, y: -5000, z: 0 };
const MASS_BY_KIND = [1320, 1560, 2150] as const; // hatchback, saloon, van (kg)

export interface TrafficDynamicPose {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  severity: number;
  totaled: boolean;
}

export interface TrafficVfxHooks {
  emitSparks(x: number, y: number, z: number, energyKj: number): void;
  emitSmoke(x: number, y: number, z: number, dark: boolean, fire: number): void;
  update(dt: number): void;
  clear(): void;
}

interface Slot {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  agent: TrafficAgent | null;
  massKg: number;
  simX: number; simY: number; simZ: number; simVx: number; simVz: number; simYaw: number;
  expVx: number; expVz: number; hasExp: boolean;
  crashed: boolean;
  crashTimer: number;
  /** Accumulated specific impact energy (kJ/t), mirroring rs::DamageModel severityFull = 1200 kJ/t. */
  energyKjt: number;
  severity: number;
  totaled: boolean;
  smoulder: number;
  fire: number;
  smokeAcc: number;
  poseOut: TrafficDynamicPose;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export class TrafficCollision {
  private readonly slots: Slot[] = [];
  private readonly agentToSlot = new Map<TrafficAgent, Slot>();
  /** Last civilian car struck hard (for HUD/sound feedback). */
  lastHit: { agent: TrafficAgent; dv: number; at: number } | null = null;

  constructor(
    private readonly pw: PhysicsWorld,
    private readonly sim: TrafficSim,
    private readonly heightAt: (x: number, z: number) => number,
    private readonly vfx?: TrafficVfxHooks | null,
  ) {
    for (let i = 0; i < COLLISION_POOL; i++) {
      const mass = MASS_BY_KIND[1];
      const body = pw.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(PARK.x, PARK.y - i * 8, PARK.z)
          .setAdditionalMassProperties(mass, { x: 0, y: 0, z: 0 }, { x: 520, y: 2200, z: 1950 }, { x: 0, y: 0, z: 0, w: 1 })
          .setLinearDamping(0.25)
          .setAngularDamping(2.4)
          .setCcdEnabled(true),
      );
      body.setEnabled(false);
      // TrafficSim faces +X at h = 0 (length along local X, width along local Z)
      const collider = pw.world.createCollider(
        RAPIER.ColliderDesc.cuboid(2.2, BOX_HALF_HEIGHT, 0.9)
          .setTranslation(0, 0.04, 0)
          .setDensity(0)
          .setFriction(0.05)
          .setRestitution(0.06)
          .setCollisionGroups(GROUP_CAR),
        body,
      );
      this.slots.push({
        body,
        collider,
        agent: null,
        massKg: mass,
        simX: PARK.x, simY: PARK.y, simZ: PARK.z, simVx: 0, simVz: 0, simYaw: 0,
        expVx: 0, expVz: 0, hasExp: false,
        crashed: false,
        crashTimer: 0,
        energyKjt: 0,
        severity: 0,
        totaled: false,
        smoulder: 0,
        fire: 0,
        smokeAcc: 0,
        poseOut: { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, severity: 0, totaled: false },
      });
    }
  }

  /** Dynamic visual override for a struck traffic car so InstancedMesh renders its real 3D skid/spin/roll! */
  poseOf(agent: TrafficAgent): TrafficDynamicPose | null {
    const s = this.agentToSlot.get(agent);
    if (!s || !s.crashed) return null;
    const p = s.body.translation();
    const r = s.body.rotation();
    const out = s.poseOut;
    out.x = p.x;
    out.y = p.y - CG_HEIGHT;
    out.z = p.z;
    out.qx = r.x;
    out.qy = r.y;
    out.qz = r.z;
    out.qw = r.w;
    out.severity = s.severity;
    out.totaled = s.totaled;
    return out;
  }

  /** Once per frame: lend dynamic bodies to the cars nearest the player (keeping crashed cars active while in range). */
  sync(playerX: number, playerZ: number, frameDt = 1 / 60) {
    const near: { a: TrafficAgent; d2: number }[] = [];
    for (const a of this.sim.agents) {
      const s = this.agentToSlot.get(a);
      const ax = s?.crashed ? s.body.translation().x : a.x;
      const az = s?.crashed ? s.body.translation().z : -a.y;
      const dx = ax - playerX, dz = az - playerZ;
      const d2 = dx * dx + dz * dz;
      const maxR = s?.crashed ? COLLISION_RANGE * 1.45 : COLLISION_RANGE;
      if (d2 < maxR * maxR) near.push({ a, d2 });
    }
    near.sort((p, q) => p.d2 - q.d2);
    const want = new Set<TrafficAgent>();
    for (let i = 0; i < Math.min(COLLISION_POOL, near.length); i++) want.add(near[i].a);

    for (const s of this.slots) if (s.agent && !want.has(s.agent)) this.release(s);
    for (const s of this.slots) if (s.agent) want.delete(s.agent);
    for (const a of want) {
      const s = this.slots.find((q) => !q.agent);
      if (!s) break;
      this.assign(s, a);
    }

    const safeDt = Math.max(0.001, Math.min(0.05, frameDt));
    for (const s of this.slots) {
      if (!s.agent) continue;
      if (!s.crashed) {
        this.updateSimTarget(s, s.agent);
      } else {
        const bp = s.body.translation();
        const bv = s.body.linvel();
        s.agent.x = bp.x;
        s.agent.y = -bp.z;
        s.agent.v = Math.hypot(bv.x, bv.z);
        if (s.fire > 0) s.fire = Math.min(1, s.fire + safeDt / 45);
        else if (s.severity >= 0.5) {
          s.smoulder = Math.min(1, s.smoulder + safeDt / 20);
          if (s.smoulder >= 1 && s.severity >= 0.9) s.fire = 1e-3;
        }
        if (this.vfx && (s.severity >= 0.42 || s.fire > 0)) {
          const rate = s.fire > 0 ? 12 : s.totaled ? 10 : 4 + s.severity * 6;
          s.smokeAcc += safeDt * rate;
          if (s.smokeAcc >= 1) {
            s.smokeAcc -= Math.floor(s.smokeAcc);
            const r = s.body.rotation();
            // Rotate hood offset (+L*0.34, 0.32, 0) by quaternion r
            const hx = s.agent.length * 0.34, hy = 0.32;
            const wx = bp.x + hx * (1 - 2 * (r.y * r.y + r.z * r.z)) + hy * 2 * (r.x * r.y - r.w * r.z);
            const wy = bp.y + hx * 2 * (r.x * r.y + r.w * r.z) + hy * (1 - 2 * (r.x * r.x + r.z * r.z));
            const wz = bp.z + hx * 2 * (r.x * r.z - r.w * r.y) + hy * 2 * (r.y * r.z + r.w * r.x);
            this.vfx.emitSmoke(wx, wy, wz, s.totaled || s.severity > 0.72, s.fire);
          }
        }
      }
    }
    this.vfx?.update(safeDt);
  }

  private assign(s: Slot, a: TrafficAgent) {
    s.agent = a;
    this.agentToSlot.set(a, s);
    s.crashed = false;
    s.crashTimer = 0;
    s.hasExp = false;
    s.energyKjt = 0;
    s.severity = 0;
    s.totaled = false;
    s.smoulder = 0;
    s.fire = 0;
    s.smokeAcc = 0;
    const mass = MASS_BY_KIND[a.kind % MASS_BY_KIND.length] ?? 1560;
    s.massKg = mass;
    const scaleI = mass / 1560;
    s.body.setAdditionalMassProperties(
      mass,
      { x: 0, y: 0, z: 0 },
      { x: 520 * scaleI, y: 2200 * scaleI, z: 1950 * scaleI },
      { x: 0, y: 0, z: 0, w: 1 },
      true,
    );
    s.body.setLinearDamping(0.25);
    s.body.setAngularDamping(2.4);
    s.collider.setHalfExtents({ x: a.length / 2, y: BOX_HALF_HEIGHT, z: a.width / 2 });
    s.collider.setFriction(0.05);
    this.updateSimTarget(s, a);
    const q = { x: 0, y: Math.sin(s.simYaw / 2), z: 0, w: Math.cos(s.simYaw / 2) };
    s.body.setEnabled(true);
    s.body.setTranslation({ x: s.simX, y: s.simY + CG_HEIGHT, z: s.simZ }, true);
    s.body.setRotation(q, true);
    s.body.setLinvel({ x: s.simVx, y: 0, z: s.simVz }, true);
    s.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    s.expVx = s.simVx;
    s.expVz = s.simVz;
    s.hasExp = true;
  }

  private release(s: Slot) {
    if (s.agent) this.agentToSlot.delete(s.agent);
    s.agent = null;
    s.crashed = false;
    s.hasExp = false;
    s.body.setTranslation(PARK, true);
    s.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    s.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    s.body.setEnabled(false);
  }

  private updateSimTarget(s: Slot, a: TrafficAgent) {
    const x = a.x, z = -a.y, c = Math.cos(a.h), sn = Math.sin(a.h);
    s.simX = x;
    s.simZ = z;
    s.simY = this.heightAt(x, z);
    s.simVx = c * a.v;
    s.simVz = -sn * a.v;
    s.simYaw = a.h;
  }

  /**
   * Every 400 Hz physics step (BEFORE world.step()):
   *  - Detects real Rapier collision impulses from ANY car (player, AI rival, or police interceptor!).
   *  - Untouched traffic tracks TrafficSim smoothly with bounded tire authority; struck cars become pure
   *    dynamic rigid bodies with real skidding/spinning/braking friction and exact-parity impact damage!
   */
  tick(dt: number) {
    const safeDt = Math.max(1e-4, Math.min(0.05, dt));
    for (const s of this.slots) {
      const a = s.agent;
      if (!a || !s.body.isEnabled()) continue;
      const bp = s.body.translation();
      const br = s.body.rotation();
      const bv = s.body.linvel();
      const bw = s.body.angvel();

      if (s.hasExp) {
        const dvx = bv.x - s.expVx;
        const dvz = bv.z - s.expVz;
        const dv = Math.hypot(dvx, dvz);
        if (dv > (s.crashed ? 0.85 : 1.1)) {
          if (!s.crashed) {
            s.crashed = true;
            s.crashTimer = HIT_HOLD_S;
            s.body.setLinearDamping(1.1);
            s.body.setAngularDamping(1.6);
            s.collider.setFriction(0.68);
          }
          // Keep TrafficSim agent synced with the real dynamic shove + hold timer
          const along = bv.x * Math.cos(a.h) + bv.z * -Math.sin(a.h);
          this.sim.hit(a, Math.max(0, along), HIT_HOLD_S);
          a.x = bp.x;
          a.y = -bp.z;

          // Specific crash energy (kJ/t) matching rs::DamageModel (1200 kJ/t full severity, ~600 kJ/t totaled)
          const effDv = Math.max(0, dv - 0.4);
          const dKjt = 0.5 * effDv * effDv * 1.0; // J/kg -> kJ/t (1000 J/kg = 1 kJ/kg = 1000 kJ/t; wait: 0.5*dv^2 J/kg = 0.5*dv^2 kJ/t!)
          // Note: 1 tonne = 1000 kg -> 1 kJ/t = 1 J/kg -> 0.5 * dv^2 J/kg = 0.5 * dv^2 kJ/t!
          s.energyKjt += dKjt;
          s.severity = clamp(s.energyKjt / 1200, 0, 1);
          if (s.energyKjt >= 600) s.totaled = true;
          const dKj = (dKjt * s.massKg) / 1000;
          if (this.vfx && dKj > 1.2) {
            this.vfx.emitSparks(
              bp.x + (-dvx / Math.max(dv, 1e-3)) * 1.1,
              bp.y + 0.15,
              bp.z + (-dvz / Math.max(dv, 1e-3)) * 1.1,
              dKj,
            );
          }
          const now = performance.now(), h = this.lastHit;
          this.lastHit = h && h.agent === a && now - h.at < 500
            ? { agent: a, dv: Math.max(h.dv, dv), at: now }
            : { agent: a, dv, at: now };
        }
      }

      if (!s.crashed) {
        s.simX += s.simVx * safeDt;
        s.simZ += s.simVz * safeDt;

        const desVx = s.simVx + clamp((s.simX - bp.x) * 4.5, -6, 6);
        const desVz = s.simVz + clamp((s.simZ - bp.z) * 4.5, -6, 6);
        const maxDv = 12.0 * safeDt;
        const nextVx = bv.x + clamp(desVx - bv.x, -maxDv, maxDv);
        const nextVz = bv.z + clamp(desVz - bv.z, -maxDv, maxDv);
        s.body.setLinvel({ x: nextVx, y: Math.min(bv.y, 1.5), z: nextVz }, true);

        const curYaw = Math.atan2(2 * (br.w * br.y + br.x * br.z), 1 - 2 * (br.y * br.y + br.x * br.x));
        let yawErr = s.simYaw - curYaw;
        while (yawErr > Math.PI) yawErr -= Math.PI * 2;
        while (yawErr < -Math.PI) yawErr += Math.PI * 2;
        s.body.setAngvel({ x: bw.x * 0.85, y: clamp(yawErr * 6.0, -3.5, 3.5), z: bw.z * 0.85 }, true);

        s.expVx = nextVx;
        s.expVz = nextVz;
        s.hasExp = true;
      } else {
        // Pure dynamic crashed vehicle: real emergency braking & sliding tire friction, ZERO rail snap!
        const spd = Math.hypot(bv.x, bv.z);
        const decel = s.totaled ? 6.5 : 8.5;
        let nextVx = bv.x, nextVz = bv.z;
        if (spd > 0.12 && Math.abs(bv.y) < 1.8) {
          const drop = Math.min(spd, decel * safeDt);
          const scale = (spd - drop) / spd;
          nextVx = bv.x * scale;
          nextVz = bv.z * scale;
          s.body.setLinvel({ x: nextVx, y: bv.y, z: nextVz }, true);
        }
        a.x = bp.x;
        a.y = -bp.z;
        a.v = Math.hypot(nextVx, nextVz);
        s.expVx = nextVx;
        s.expVz = nextVz;
        s.hasExp = true;
        if (!s.totaled && s.crashTimer > 0) {
          s.crashTimer -= safeDt;
        }
      }
    }
  }

  /**
   * After world.step(): Rapier ALREADY solved true Newton's-3rd-law momentum exchange between dynamic bodies!
   * Simply reports whether the player touched a traffic vehicle this step (and syncs crash hold if needed).
   */
  afterStep(
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    preV: { x: number; y: number; z: number },
    _preW: { x: number; y: number; z: number },
  ): boolean {
    const p = playerBody.translation();
    for (const s of this.slots) {
      const a = s.agent;
      if (!a || !s.body.isEnabled()) continue;
      const bp = s.body.translation();
      const dx = p.x - bp.x, dz = p.z - bp.z;
      if (dx * dx + dz * dz > 64) continue;
      let touching = false;
      this.pw.world.contactPair(playerCollider, s.collider, (m) => { if (m.numContacts() > 0) touching = true; });
      if (!touching) continue;
      const lv = playerBody.linvel();
      const dv = Math.hypot(lv.x - preV.x, lv.z - preV.z);
      if (!s.crashed && dv > 0.25) {
        s.crashed = true;
        s.crashTimer = HIT_HOLD_S;
        s.body.setLinearDamping(1.1);
        s.body.setAngularDamping(1.6);
        s.collider.setFriction(0.68);
        const bv = s.body.linvel();
        const along = bv.x * Math.cos(a.h) + bv.z * -Math.sin(a.h);
        this.sim.hit(a, Math.max(0, along), HIT_HOLD_S);
        a.x = bp.x;
        a.y = -bp.z;
        a.v = Math.hypot(bv.x, bv.z);
      }
      if (dv > 0.25) {
        const now = performance.now(), h = this.lastHit;
        this.lastHit = h && h.agent === a && now - h.at < 500
          ? { agent: a, dv: Math.max(h.dv, dv), at: now }
          : { agent: a, dv, at: now };
      }
      return true;
    }
    return false;
  }

  /** Traffic is switched off: no body may stay in the world. */
  releaseAll() {
    for (const s of this.slots) if (s.agent) this.release(s);
    this.vfx?.clear();
  }

  dispose() {
    for (const s of this.slots) this.pw.world.removeRigidBody(s.body);
    this.slots.length = 0;
    this.agentToSlot.clear();
    this.vfx?.clear();
  }
}
