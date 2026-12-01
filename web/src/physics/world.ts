import { OUT_DOUBLES } from './sabRing';
// Rigid-body world (Rapier): integrates the chassis, answers wheel raycasts against the city's
// collision meshes and resolves crashes. Mirrors godot_ext/src/rs_vehicle.cpp: the core computes
// tyre/suspension/aero forces, this file applies them and moves the body.
// Runtime Three.js-free so both ThreeWebGLBackend and WebGPUGameBackend share the exact same physics!
import RAPIER from '@dimforge/rapier3d-compat';
import type * as THREE from 'three/webgpu';
import { CoreCar, OUT, type AssistToggles, type RawInput } from './core';

export interface Vec3Like { x: number; y: number; z: number }
export interface QuatLike { x: number; y: number; z: number; w: number }

function rotateByQuat(vx: number, vy: number, vz: number, q: QuatLike, out: Vec3Like): void {
  const tx = 2 * (q.y * vz - q.z * vy);
  const ty = 2 * (q.z * vx - q.x * vz);
  const tz = 2 * (q.x * vy - q.y * vx);
  out.x = vx + q.w * tx + (q.y * tz - q.z * ty);
  out.y = vy + q.w * ty + (q.z * tx - q.x * tz);
  out.z = vz + q.w * tz + (q.x * ty - q.y * tx);
}

export const DT = 1 / 400;

// Collision groups ((membership << 16) | filter): cars never collide with their own debris, so a
// bumper that breaks off inside the car's hull doesn't register as a second crash.
export const GROUP_CAR = (0x0001 << 16) | 0xfffd;
export const GROUP_DEBRIS = (0x0002 << 16) | 0xfffe;
/** Street poles and tree trunks (nyc/obstacles.ts): hit by cars and debris, ignored by GROUP_VIEW rays. */
export const GROUP_PROP = (0x0004 << 16) | 0xffff;
/**
 * Rays that should see the city but not poles, trees, rubble or debris (chase camera, AI ground probe). Own membership
 * bit (0x20) so a GROUP_CAMERA_ONLY collider (the hole of a wall breach) can block them and nothing else.
 */
export const GROUP_VIEW = (0x0020 << 16) | (0xffff & ~0x0002 & ~0x0004 & ~0x0008);
/** Seen only by GROUP_VIEW rays: keeps the chase camera inside a breached room while the car is in it. */
export const GROUP_CAMERA_ONLY = (0x0010 << 16) | 0x0020;   // same tick as the Godot build (physics_ticks_per_second = 240)

export async function loadRapier() { await RAPIER.init(); }

/**
 * A car's collision hull in its body frame (origin at the CG): flat underside between +-endLiftStart, rising
 * endLift to each bumper (see car visual json). Also used for other players' cars (net.ts).
 */
export function carHull(shape: CarShape, cgInModel: { x: number; y: number; z: number }) {
  const [sx, sy, sz] = shape.boxSize, [cx, cy, cz] = shape.boxCentre;
  const x = sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z = sz / 2, zs = shape.endLiftStart;
  const pts: number[] = [];
  for (const px of [-x, x]) {
    for (const [pz, py] of [[-z, y0 + shape.endLift], [-zs, y0], [zs, y0], [z, y0 + shape.endLift], [-z, y1], [z, y1]] as const) {
      pts.push(cx + px - cgInModel.x, py - cgInModel.y, cz + pz - cgInModel.z);
    }
  }
  return RAPIER.ColliderDesc.convexHull(new Float32Array(pts))!;
}

export class PhysicsWorld {
  readonly world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  private surfaceOf = new Map<number, number>();   // collider handle -> core surface index
  private rayOrigin = { x: 0, y: 0, z: 0 };
  private rayDirObj = { x: 0, y: -1, z: 0 };
  private ray: RAPIER.Ray | null = null;
  private rayHit = { toi: 0, normal: { x: 0, y: 1, z: 0 }, collider: null as unknown as RAPIER.Collider };

  constructor() { this.world.timestep = DT; }

  /**
   * Static trimesh from raw world-space vertex & index typed arrays (zero Three.js dependency).
   */
  addStaticTrimesh(vertices: Float32Array, indices: Uint32Array, surface: number): RAPIER.Collider {
    const col = this.world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices).setFriction(0.4).setRestitution(0.05));
    this.surfaceOf.set(col.handle, surface);
    return col;
  }

  /**
   * Static trimesh from a Three.js mesh already placed in the world (uses its world matrix).
   */
  addStaticMesh(mesh: THREE.Mesh, surface: number) {
    mesh.updateWorldMatrix(true, false);
    const g = mesh.geometry;
    const pos = g.getAttribute('position');
    const v = new Float32Array(pos.count * 3);
    const m = mesh.matrixWorld.elements;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const w = 1 / (m[3] * px + m[7] * py + m[11] * pz + m[15]);
      v[3 * i] = (m[0] * px + m[4] * py + m[8] * pz + m[12]) * w;
      v[3 * i + 1] = (m[1] * px + m[5] * py + m[9] * pz + m[13]) * w;
      v[3 * i + 2] = (m[2] * px + m[6] * py + m[10] * pz + m[14]) * w;
    }
    const idx = g.index ? new Uint32Array(g.index.array) : Uint32Array.from({ length: pos.count }, (_, i) => i);
    this.addStaticTrimesh(v, idx, surface);
  }

  /**
   * Static box (no parent body = fixed, like the trimeshes): the city's sidewalk props (hydrants,
   * bins, utility boxes) so the car can't drive through them.
   */
  addStaticBox(centre: Vec3Like, half: Vec3Like, rot: QuatLike, surface: number) {
    const col = this.world.createCollider(RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
      .setTranslation(centre.x, centre.y, centre.z).setRotation(rot).setFriction(0.4).setRestitution(0.05));
    this.surfaceOf.set(col.handle, surface);
    return col;
  }

  surface(c: RAPIER.Collider): number { return this.surfaceOf.get(c.handle) ?? 0; }

  /**
   * First hit along a segment, ignoring one body (the car itself). Only colliders the CAR collides
   * with count (groups = GROUP_CAR).
   */
  raycast(from: Vec3Like, to: Vec3Like, exclude?: RAPIER.RigidBody, solid = true, groups = GROUP_CAR) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return null;
    const inv = 1 / len;
    this.rayOrigin.x = from.x; this.rayOrigin.y = from.y; this.rayOrigin.z = from.z;
    this.rayDirObj.x = dx * inv; this.rayDirObj.y = dy * inv; this.rayDirObj.z = dz * inv;
    let ray = this.ray;
    if (!ray) ray = this.ray = new RAPIER.Ray(this.rayOrigin, this.rayDirObj);
    const hit = this.world.castRayAndGetNormal(ray, len, solid, undefined, groups, undefined, exclude);
    if (!hit) return null;
    const out = this.rayHit;
    out.toi = hit.timeOfImpact;
    out.normal = hit.normal;
    out.collider = hit.collider;
    return out;
  }
}

export interface CarShape { boxSize: [number, number, number]; boxCentre: [number, number, number]; endLift: number; endLiftStart: number }

const PARK_RAW: RawInput = { steer: 0, throttle: 0, brake: 0.5, clutch: 0, handbrake: 1, shiftUp: false, shiftDown: false, device: 0 };
const PARK_ASSISTS: AssistToggles = { abs: true, tc: true, esc: true, autoGearbox: true };

/** One car: core vehicle + Rapier body. Origin of the body = centre of gravity. */
export class CarBody {
  readonly body: RAPIER.RigidBody;
  out: Float64Array = new Float64Array(OUT_DOUBLES);
  private state = new Float64Array(13);
  private contacts = new Float64Array(32);
  private contactsPatch = new Float64Array(96);
  /** Multi-point 3-ray longitudinal curb contact patch per wheel (12 rays/car -> C++ circular-arc resolver). */
  usePatchRays = true;
  private a: Vec3Like = { x: 0, y: 0, z: 0 };
  private b: Vec3Like = { x: 0, y: 0, z: 0 };
  readonly collider: RAPIER.Collider;
  private prevV: Vec3Like = { x: 0, y: 0, z: 0 };
  /** mass last given to the Rapier body (kg): updated as fuel burns, see tick() */
  private appliedMass: number;
  private prevF: Vec3Like = { x: 0, y: 0, z: 0 };
  private hasPrev = false;
  private forceVec = { x: 0, y: 0, z: 0 };
  private torqueVec = { x: 0, y: 0, z: 0 };
  private zeroVec = { x: 0, y: 0, z: 0 };
  private identQ = { x: 0, y: 0, z: 0, w: 1 };
  private inertiaVec = { x: 0, y: 0, z: 0 };
  private crashQ: QuatLike = { x: 0, y: 0, z: 0, w: 1 };
  private crashBest: Vec3Like = { x: 0, y: 0, z: 0 };
  private crashTmp: Vec3Like = { x: 0, y: 0, z: 0 };
  private shiftRaw: RawInput = { steer: 0, throttle: 0, brake: 0, clutch: 0, handbrake: 0, shiftUp: true, shiftDown: false, device: 0, directGear: -99 };

  constructor(private pw: PhysicsWorld, readonly core: CoreCar, shape: CarShape, cgInModel: Vec3Like) {
    const { mass, inertia } = core.info;
    this.appliedMass = mass;
    this.body = pw.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(mass, { x: 0, y: 0, z: 0 }, { x: inertia[0], y: inertia[1], z: inertia[2] }, { x: 0, y: 0, z: 0, w: 1 })
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    const hull = carHull(shape, cgInModel).setDensity(0).setFriction(0.3).setRestitution(0.1)
      .setCollisionGroups(GROUP_CAR).setActiveEvents(RAPIER.ActiveEvents.NONE);
    this.collider = pw.world.createCollider(hull, this.body);
  }

  private raycastWheels() {
    const t = this.body.translation(), r = this.body.rotation(), v = this.body.linvel(), w = this.body.angvel();
    const s = this.state;
    s[0] = t.x; s[1] = t.y; s[2] = t.z; s[3] = r.x; s[4] = r.y; s[5] = r.z; s[6] = r.w;
    s[7] = v.x; s[8] = v.y; s[9] = v.z; s[10] = w.x; s[11] = w.y; s[12] = w.z;
    if (this.usePatchRays) {
      const rays = this.core.raysPatch(s);
      const c = this.contactsPatch;
      for (let k = 0; k < 12; k++) {
        this.a.x = rays[6 * k]; this.a.y = rays[6 * k + 1]; this.a.z = rays[6 * k + 2];
        this.b.x = rays[6 * k + 3]; this.b.y = rays[6 * k + 4]; this.b.z = rays[6 * k + 5];
        const hit = this.pw.raycast(this.a, this.b, this.body, false);
        const o = 8 * k;
        if (!hit) { c[o] = 0; continue; }
        const dx = this.b.x - this.a.x, dy = this.b.y - this.a.y, dz = this.b.z - this.a.z;
        const inv = 1 / Math.max(Math.hypot(dx, dy, dz), 1e-9);
        const dirX = dx * inv, dirY = dy * inv, dirZ = dz * inv;
        const cosN = -(dirX * hit.normal.x + dirY * hit.normal.y + dirZ * hit.normal.z);
        if (cosN < 0.35 || hit.toi < 0.04) { c[o] = 0; continue; }
        c[o] = 1;
        c[o + 1] = this.a.x + dirX * hit.toi; c[o + 2] = this.a.y + dirY * hit.toi; c[o + 3] = this.a.z + dirZ * hit.toi;
        c[o + 4] = hit.normal.x; c[o + 5] = hit.normal.y; c[o + 6] = hit.normal.z;
        c[o + 7] = this.pw.surface(hit.collider);
      }
      return c;
    }
    const rays = this.core.rays(s);
    const c = this.contacts;
    for (let i = 0; i < 4; i++) {
      this.a.x = rays[6 * i]; this.a.y = rays[6 * i + 1]; this.a.z = rays[6 * i + 2];
      this.b.x = rays[6 * i + 3]; this.b.y = rays[6 * i + 4]; this.b.z = rays[6 * i + 5];
      const hit = this.pw.raycast(this.a, this.b, this.body, false);
      const o = 8 * i;
      if (!hit) { c[o] = 0; continue; }
      const dx = this.b.x - this.a.x, dy = this.b.y - this.a.y, dz = this.b.z - this.a.z;
      const inv = 1 / Math.max(Math.hypot(dx, dy, dz), 1e-9);
      const dirX = dx * inv, dirY = dy * inv, dirZ = dz * inv;
      const cosN = -(dirX * hit.normal.x + dirY * hit.normal.y + dirZ * hit.normal.z);
      if (cosN < 0.35 || hit.toi < 0.04) { c[o] = 0; continue; }
      c[o] = 1;
      c[o + 1] = this.a.x + dirX * hit.toi; c[o + 2] = this.a.y + dirY * hit.toi; c[o + 3] = this.a.z + dirZ * hit.toi;
      c[o + 4] = hit.normal.x; c[o + 5] = hit.normal.y; c[o + 6] = hit.normal.z;
      c[o + 7] = this.pw.surface(hit.collider);
    }
    return c;
  }

  /** Trace the 12 wheel contact-patch rays once against Rapier and return 12 x [hit, px, py, pz, nx, ny, nz, surface]. */
  sampleGroundPlanes(): Float64Array {
    const prev = this.usePatchRays;
    this.usePatchRays = true;
    const c = this.raycastWheels();
    this.usePatchRays = prev;
    return c;
  }

  private stepCore(c: Float64Array, raw: RawInput, assists: AssistToggles, dt: number): Float64Array {
    return this.usePatchRays ? this.core.stepPatch(c, raw, assists, dt) : this.core.step(c, raw, assists, dt);
  }

  /** Populate `this.out` at the body's exact current pose without integrating forces or crash deltas. */
  syncOut(speed = 0) {
    const raw = speed > 0 ? { ...PARK_RAW, brake: 0, handbrake: 0 } : PARK_RAW;
    this.out = this.stepCore(this.raycastWheels(), raw, PARK_ASSISTS, 1e-5);
    this.prevF.x = 0; this.prevF.y = 0; this.prevF.z = 0;
    this.hasPrev = false;
  }

  /** Settle a stationary car onto static suspension equilibrium so wheels rest cleanly on the road from Frame 0. */
  settle(steps = 96) {
    const m = this.core.info.mass;
    const t = this.body.translation();
    let y = t.y, vy = 0;
    for (let i = 0; i < steps; i++) {
      this.body.setTranslation({ x: t.x, y, z: t.z }, true);
      this.body.setLinvel({ x: 0, y: vy, z: 0 }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      const out = this.stepCore(this.raycastWheels(), PARK_RAW, PARK_ASSISTS, DT);
      const ay = out[OUT.force + 1] / m - 9.81;
      vy = (vy + ay * DT) * 0.9;
      y += vy * DT;
    }
    this.body.setTranslation({ x: t.x, y, z: t.z }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.body.resetForces(false);
    this.body.resetTorques(false);
    this.core.resetMotion(0, 2);
    this.syncOut(0);
  }

  place(pos: Vec3Like, yaw: number, speed = 0) {
    const half = yaw * 0.5;
    const q = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
    this.body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
    this.body.setRotation(q, true);
    // Forward vector (+Z rotated around +Y by yaw) = (sin(yaw), 0, cos(yaw))
    this.body.setLinvel({ x: Math.sin(yaw) * speed, y: 0, z: Math.cos(yaw) * speed }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    // gear: 2nd when launched rolling, else 1st (also clears a pedal-engaged reverse on respawn)
    this.core.resetMotion(speed, speed > 0 ? 3 : 2);
    this.syncOut(speed);
  }

  /** Optional longitudinal Nitrous Oxide thrust (N) applied along the car's forward axis on this tick. */
  nosThrustN = 0;

  /** One physics tick: rays -> contacts -> core forces -> applied to the body (world steps after). */
  tick(raw: RawInput, assists: AssistToggles) {
    const v = this.body.linvel();
    const c = this.raycastWheels();
    this.feedCrash(v);
    // Bug fix: ensure auto-gearbox immediately engages 1st from Neutral when stopped and throttle is pressed
    // (guarded by speed < 1 m/s so active synchromesh transitions through Neutral while rolling never spam shiftUp).
    let inRaw = raw;
    if (assists.autoGearbox && Math.round(this.out[OUT.gear] ?? 1) === 1 && Math.abs(this.out[OUT.speed] ?? 0) < 1.0 && !(this.out[OUT.gearGrind] > 0.5) && raw.throttle > 0.05 && raw.brake < 0.1 && !raw.shiftUp) {
      const sr = this.shiftRaw;
      sr.steer = raw.steer; sr.throttle = raw.throttle; sr.brake = raw.brake;
      sr.clutch = raw.clutch; sr.handbrake = raw.handbrake;
      sr.shiftUp = true; sr.shiftDown = raw.shiftDown; sr.device = raw.device;
      sr.directGear = raw.directGear;
      inRaw = sr;
    }
    const out = this.stepCore(c, inRaw, assists, DT);
    this.body.resetForces(false);
    this.body.resetTorques(false);
    let fx = out[OUT.force], fy = out[OUT.force + 1], fz = out[OUT.force + 2];
    if (this.nosThrustN > 0) {
      const r = this.body.rotation();
      // World forward vector (+Z rotated by quaternion)
      const fwdX = 2 * (r.x * r.z + r.w * r.y);
      const fwdZ = 1 - 2 * (r.x * r.x + r.y * r.y);
      fx += fwdX * this.nosThrustN;
      fz += fwdZ * this.nosThrustN;
    }
    this.forceVec.x = fx; this.forceVec.y = fy; this.forceVec.z = fz;
    this.body.addForce(this.forceVec, true);
    this.torqueVec.x = out[OUT.torque]; this.torqueVec.y = out[OUT.torque + 1]; this.torqueVec.z = out[OUT.torque + 2];
    this.body.addTorque(this.torqueVec, true);
    // Burnt fuel makes the car lighter (the core's spec mass is with a full tank). Refresh the body every 0.25 kg so
    // Rapier is not touched every tick; inertia stays the spec's (the tank sits near the CG).
    const mass = out[OUT.massKg];
    if (mass > 0 && Math.abs(mass - this.appliedMass) > 0.25) {
      const I = this.core.info.inertia;
      this.inertiaVec.x = I[0]; this.inertiaVec.y = I[1]; this.inertiaVec.z = I[2];
      this.body.setAdditionalMassProperties(mass, this.zeroVec, this.inertiaVec, this.identQ, true);
      this.appliedMass = mass;
    }
    this.out = out;
    this.prevF.x = fx; this.prevF.y = fy; this.prevF.z = fz;
  }

  /**
   * Crash impulse from the car's own motion (same method as the Godot build): the velocity change
   * since last tick that the known forces (core output + gravity) do NOT explain was caused by
   * collisions:  J = m |v_now - (v_prev + (F_prev / m + g) dt)|.
   */
  private feedCrash(v: { x: number; y: number; z: number }) {
    const m = this.appliedMass;
    const ex = this.prevV.x + (this.prevF.x / m) * DT;
    const ey = this.prevV.y + (this.prevF.y / m - 9.81) * DT;
    const ez = this.prevV.z + (this.prevF.z / m) * DT;
    const j = m * Math.hypot(v.x - ex, v.y - ey, v.z - ez);
    const first = !this.hasPrev;
    this.prevV.x = v.x; this.prevV.y = v.y; this.prevV.z = v.z;
    this.hasPrev = true;
    if (first || j < 150) return;   // the core ignores < 600 N s per event anyway; skip the query
    let hasBest = false, bestI = -1, other = 0;
    const w = this.pw.world;
    const t = this.body.translation(), r = this.body.rotation();
    this.crashQ.x = r.x; this.crashQ.y = r.y; this.crashQ.z = r.z; this.crashQ.w = r.w;
    w.contactPairsWith(this.collider, (o) => {
      w.contactPair(this.collider, o, (man, flipped) => {
        for (let i = 0; i < man.numContacts(); i++) {
          if (man.contactDist(i) > 0.05) continue;   // predicted contact, not touching
          const imp = man.contactImpulse(i);
          if (imp < bestI) continue;
          const lp = flipped ? man.localContactPoint2(i) : man.localContactPoint1(i);
          if (!lp) continue;
          rotateByQuat(lp.x, lp.y, lp.z, this.crashQ, this.crashTmp);
          this.crashBest.x = this.crashTmp.x + t.x;
          this.crashBest.y = this.crashTmp.y + t.y;
          this.crashBest.z = this.crashTmp.z + t.z;
          hasBest = true;
          bestI = imp;
          other = o.handle + 1;
        }
      });
    });
    if (hasBest) this.core.contact(this.crashBest, j, other);
  }
}
