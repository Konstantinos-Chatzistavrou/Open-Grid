/**
 * CustomCameraRig.ts — Exact 1:1 zero-Three.js port of `web/src/camera.ts`.
 *
 * Uses the EXACT same car-RELATIVE spring (`r'' = k (rTarget - r) - c r' - carAcc`),
 * semi-implicit Euler 120 Hz substepping, `GROUP_VIEW` wall pull-in raycast, relative offset
 * smoothing (`SPRING_STRENGTH = 20`), speed FOV (`60 + clamp((kmh - 60) * 0.06, 0, 10)`),
 * throttle FOV punch (`PUNCH_DEG = 4`), interactive mouse/touch free-look, and all 9 modes
 * (`chase`, `far`, `cinematic`, `drift`, `free`, `hood`, `cockpit`, `bumper`, `orbit`)
 * so driving feels 100% identical to the Three.js build — never trailing back with speed!
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import { OUT } from '../physics/core';
import { GROUP_VIEW, type PhysicsWorld, type QuatLike, type Vec3Like } from '../physics/world';
import type { CameraFrameState, CameraModeId } from './RenderBackend';

const OMEGA = 7.2;
const ZETA = 0.88;
const MAX_LAG = 1.1;
const DIST = 6.2;
const HEIGHT = 2.0;
const LOOK_AHEAD = 2.5;
const LOOK_HEIGHT = 0.9;
const SPRING_STRENGTH = 20;
const PUNCH_DEG = 4;
const PUNCH_IN = 3;
const PUNCH_OUT = 2;
const FOV_EXTRA_MAX = 11;

export type ExactCamMode = 'chase' | 'far' | 'cinematic' | 'drift' | 'free' | 'hood' | 'cockpit' | 'bumper' | 'orbit';
export const EXACT_CAM_MODES: readonly ExactCamMode[] = [
  'chase',
  'far',
  'cinematic',
  'drift',
  'free',
  'hood',
  'cockpit',
  'bumper',
  'orbit',
];

const MODE_CFG: Record<
  ExactCamMode,
  { dist: number; height: number; kind: 'chase' | 'bumper' | 'orbit'; drift?: boolean; holdFree?: boolean }
> = {
  chase: { dist: DIST, height: HEIGHT, kind: 'chase' },
  far: { dist: DIST * 1.45, height: HEIGHT + 0.35, kind: 'chase' },
  cinematic: { dist: DIST * 1.85, height: HEIGHT * 0.45, kind: 'chase' },
  drift: { dist: DIST * 1.12, height: HEIGHT * 0.78, kind: 'chase', drift: true },
  free: { dist: DIST * 1.08, height: HEIGHT * 0.96, kind: 'chase', holdFree: true },
  hood: { dist: 0, height: 0, kind: 'bumper' },
  cockpit: { dist: 0, height: 0, kind: 'bumper' },
  bumper: { dist: 0, height: 0, kind: 'bumper' },
  orbit: { dist: 7.6, height: 2.3, kind: 'orbit' },
};

function rotateByQuat(vx: number, vy: number, vz: number, q: QuatLike, out: Vec3Like): void {
  const tx = 2 * (q.y * vz - q.z * vy);
  const ty = 2 * (q.z * vx - q.x * vz);
  const tz = 2 * (q.x * vy - q.y * vx);
  out.x = vx + q.w * tx + (q.y * tz - q.z * ty);
  out.y = vy + q.w * ty + (q.z * tx - q.x * tz);
  out.z = vz + q.w * tz + (q.x * ty - q.y * tx);
}

function toBackendMode(m: ExactCamMode): CameraModeId {
  if (m === 'far') return 'chaseFar';
  if (m === 'hood' || m === 'cockpit') return 'hood';
  if (m === 'bumper') return 'bumper';
  if (m === 'orbit') return 'orbit';
  if (m === 'cinematic') return 'replay';
  return 'chase';
}

export class CustomCameraRig {
  mode: ExactCamMode = 'chase';
  orbitSpeed = 0.18;

  private first = true;
  private hx = 0;
  private hy = 0;
  private hz = 1;
  private rx = 0;
  private ry = HEIGHT;
  private rz = -DIST;
  private rvx = 0;
  private rvy = 0;
  private rvz = 0;
  private ox = 0;
  private oy = HEIGHT - 1.0;
  private oz = -DIST;
  private fov = 60;
  private punch = 0;
  private orbitAngle = 0.65;

  private freeYaw = 0;
  private freePitch = 0;
  private freeZoom = 0;
  private freeDragging = false;
  private freeHoldUntil = 0;

  private readonly tmpFwd: Vec3Like = { x: 0, y: 0, z: 1 };
  private readonly tmpOff: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly tmpHead: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly tmpWant: Vec3Like = { x: 0, y: 0, z: 0 };

  constructor(
    private readonly pw: PhysicsWorld,
    private car: RAPIER.RigidBody,
    private redline = 7000,
  ) {}

  setTarget(car: RAPIER.RigidBody, redline: number): void {
    this.car = car;
    this.redline = redline;
    this.first = true;
  }

  snap(): void {
    this.first = true;
  }

  setMode(m: ExactCamMode): void {
    this.mode = m;
    this.first = true;
    this.resetFreeLook();
  }

  toggle(): ExactCamMode {
    const next = EXACT_CAM_MODES[(EXACT_CAM_MODES.indexOf(this.mode) + 1) % EXACT_CAM_MODES.length];
    this.setMode(next);
    return next;
  }

  beginFreeLook(): void {
    this.freeDragging = true;
    this.freeHoldUntil = performance.now() + 2600;
  }

  dragFreeLook(dx: number, dy: number): void {
    const cfg = MODE_CFG[this.mode];
    if (cfg.kind === 'orbit') {
      this.orbitAngle -= dx * 0.007;
      this.freePitch = Math.max(-0.22, Math.min(0.65, this.freePitch + dy * 0.0045));
    } else if (cfg.kind === 'bumper') {
      this.freeYaw = Math.max(-1.85, Math.min(1.85, this.freeYaw - dx * 0.0055));
      this.freePitch = Math.max(-0.22, Math.min(0.42, this.freePitch - dy * 0.004));
    } else {
      this.freeYaw -= dx * 0.007;
      while (this.freeYaw > Math.PI) this.freeYaw -= Math.PI * 2;
      while (this.freeYaw < -Math.PI) this.freeYaw += Math.PI * 2;
      this.freePitch = Math.max(-0.18, Math.min(0.72, this.freePitch + dy * 0.0045));
    }
    this.freeHoldUntil = performance.now() + 2600;
  }

  endFreeLook(): void {
    this.freeDragging = false;
    this.freeHoldUntil = performance.now() + 2600;
  }

  zoomFreeLook(deltaY: number): void {
    this.freeZoom = Math.max(-2.2, Math.min(4.5, this.freeZoom + deltaY * 0.004));
  }

  resetFreeLook(): void {
    this.freeYaw = 0;
    this.freePitch = 0;
    this.freeZoom = 0;
    this.freeDragging = false;
    this.freeHoldUntil = 0;
  }

  /**
   * Computes exact CameraFrameState matching `web/src/camera.ts` line-for-line.
   * `carPos` is the Rapier CG position (`car.body.translation()`), matching `threeLegacyApp.ts`!
   */
  update(
    dtIn: number,
    carPos: Vec3Like,
    carQuat: QuatLike,
    carAcc: Vec3Like,
    out: Float64Array,
    camOut: CameraFrameState,
  ): void {
    const dt = Math.min(dtIn, 1 / 20);
    const speed = out[OUT.speed] || 0;
    rotateByQuat(0, 0, 1, carQuat, this.tmpFwd);
    const fx = this.tmpFwd.x;
    const fy = this.tmpFwd.y;
    const fz = this.tmpFwd.z;

    // Exact FOV punch on throttle weighted by forward acceleration
    const aFwd = carAcc.x * fx + carAcc.y * fy + carAcc.z * fz;
    const punchTarget =
      PUNCH_DEG * Math.max(0, out[OUT.throttle] || 0) * (0.35 + 0.65 * Math.min(1, Math.max(0, aFwd / 4)));
    this.punch +=
      (punchTarget - this.punch) * (1 - Math.exp(-dt * (punchTarget > this.punch ? PUNCH_IN : PUNCH_OUT)));

    const cfg = MODE_CFG[this.mode];
    if (!this.freeDragging && !cfg.holdFree && performance.now() > this.freeHoldUntil && Math.abs(speed) > 3.5) {
      const k = 1 - Math.exp(-dt * 2.8);
      this.freeYaw *= 1 - k;
      this.freePitch *= 1 - k;
      if (Math.abs(this.freeYaw) < 0.003) this.freeYaw = 0;
      if (Math.abs(this.freePitch) < 0.003) this.freePitch = 0;
    }

    camOut.mode = toBackendMode(this.mode);
    const speedExtra = Math.min(10, Math.max(0, Math.abs(speed) * 3.6 - 60) * 0.06);

    // 1. Hood / Cockpit / Bumper mounted directly to chassis quaternion
    if (cfg.kind === 'bumper') {
      const hood = this.mode === 'hood';
      const cockpit = this.mode === 'cockpit';
      rotateByQuat(
        cockpit ? 0.33 : 0,
        cockpit ? 0.66 : hood ? 1.05 : 0.62,
        cockpit ? 0.02 : hood ? 0.95 : 0.25,
        carQuat,
        this.tmpOff,
      );
      camOut.eyeX = carPos.x + this.tmpOff.x;
      camOut.eyeY = carPos.y + this.tmpOff.y;
      camOut.eyeZ = carPos.z + this.tmpOff.z;
      const aimYaw = this.freeYaw;
      const aimPitch = this.freePitch + (cockpit ? -0.07 : 0);
      const localLookX = Math.sin(aimYaw) * Math.cos(aimPitch) * 28;
      const localLookY = Math.sin(aimPitch) * 28;
      const localLookZ = Math.cos(aimYaw) * Math.cos(aimPitch) * 28;
      rotateByQuat(localLookX, localLookY, localLookZ, carQuat, this.tmpOff);
      camOut.targetX = camOut.eyeX + this.tmpOff.x;
      camOut.targetY = camOut.eyeY + this.tmpOff.y;
      camOut.targetZ = camOut.eyeZ + this.tmpOff.z;
      camOut.fovDeg = this.stepFov(hood ? 68 : 72, speedExtra * 0.6, this.punch * 0.6, FOV_EXTRA_MAX * 0.6, dt);
      this.first = true;
      return;
    }

    // 2. Orbit showcase
    if (cfg.kind === 'orbit') {
      if (!this.freeDragging) this.orbitAngle += this.orbitSpeed * dt;
      const dist = Math.max(3.6, cfg.dist + this.freeZoom);
      const h = Math.max(0.7, cfg.height + Math.sin(this.freePitch) * dist * 0.7);
      this.tmpHead.x = carPos.x;
      this.tmpHead.y = carPos.y + 1.0;
      this.tmpHead.z = carPos.z;
      this.tmpWant.x = carPos.x + Math.sin(this.orbitAngle) * dist;
      this.tmpWant.y = carPos.y + h;
      this.tmpWant.z = carPos.z + Math.cos(this.orbitAngle) * dist;
      const hit = this.pw.raycast(this.tmpHead, this.tmpWant, this.car, true, GROUP_VIEW);
      if (hit) {
        const d = Math.hypot(
          this.tmpWant.x - this.tmpHead.x,
          this.tmpWant.y - this.tmpHead.y,
          this.tmpWant.z - this.tmpHead.z,
        );
        const f = Math.max(0.15, Math.min(1, (hit.toi - 0.4) / Math.max(d, 1e-4)));
        this.tmpWant.x = this.tmpHead.x + (this.tmpWant.x - this.tmpHead.x) * f;
        this.tmpWant.y = this.tmpHead.y + (this.tmpWant.y - this.tmpHead.y) * f;
        this.tmpWant.z = this.tmpHead.z + (this.tmpWant.z - this.tmpHead.z) * f;
      }
      camOut.eyeX = this.tmpWant.x;
      camOut.eyeY = this.tmpWant.y;
      camOut.eyeZ = this.tmpWant.z;
      camOut.targetX = carPos.x;
      camOut.targetY = carPos.y + LOOK_HEIGHT;
      camOut.targetZ = carPos.z;
      camOut.fovDeg = this.stepFov(55, 0, 0, 0, dt);
      this.first = true;
      return;
    }

    // 3. Exact relative-spring chase camera (never trails behind with speed!)
    let flatX = fx;
    let flatZ = fz;
    if (cfg.drift && Math.abs(speed) >= 3) {
      const lv = this.car.linvel();
      flatX = lv.x;
      flatZ = lv.z;
    }
    const flatLen2 = flatX * flatX + flatZ * flatZ;
    if (flatLen2 > 0.04) {
      const inv = 1 / Math.sqrt(flatLen2);
      flatX *= inv;
      flatZ *= inv;
      if (this.first) {
        this.hx = flatX;
        this.hy = 0;
        this.hz = flatZ;
      } else {
        const alpha = 1 - Math.exp(-dt * 10);
        this.hx += (flatX - this.hx) * alpha;
        this.hz += (flatZ - this.hz) * alpha;
        const hl = Math.hypot(this.hx, this.hz) || 1;
        this.hx /= hl;
        this.hz /= hl;
      }
    }

    const baseDist = Math.max(3.4, cfg.dist + this.freeZoom);
    const basePitch = Math.atan2(cfg.height, baseDist);
    const effPitch = Math.max(0.05, Math.min(1.08, basePitch + this.freePitch));
    const horizDist = Math.cos(effPitch) * baseDist;
    const vertH = Math.sin(effPitch) * baseDist;
    const baseYaw = Math.atan2(-this.hx, -this.hz) + this.freeYaw;
    const rtx = Math.sin(baseYaw) * horizDist;
    const rty = vertH;
    const rtz = Math.cos(baseYaw) * horizDist;

    const freeActive =
      this.freeDragging || Math.abs(this.freeYaw) > 0.01 || Math.abs(this.freePitch) > 0.01 || cfg.holdFree;
    if (this.first || freeActive) {
      const follow = this.first ? 1 : 1 - Math.exp(-dt * 18);
      this.rx += (rtx - this.rx) * follow;
      this.ry += (rty - this.ry) * follow;
      this.rz += (rtz - this.rz) * follow;
      this.rvx = 0;
      this.rvy = 0;
      this.rvz = 0;
    } else {
      // Semi-implicit Euler in <= 1/120 s substeps (exact relative spring: r'' = k(rTarget - r) - c r' - carAcc)
      const k = OMEGA * OMEGA;
      const c = 2 * ZETA * OMEGA;
      const n = Math.max(1, Math.ceil(dt * 120));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        const ax = (rtx - this.rx) * k - this.rvx * c - carAcc.x;
        const ay = (rty - this.ry) * k - this.rvy * c - carAcc.y;
        const az = (rtz - this.rz) * k - this.rvz * c - carAcc.z;
        this.rvx += ax * h;
        this.rvy += ay * h;
        this.rvz += az * h;
        this.rx += this.rvx * h;
        this.ry += this.rvy * h;
        this.rz += this.rvz * h;
      }
      const ex = this.rx - rtx;
      const ey = this.ry - rty;
      const ez = this.rz - rtz;
      const errLen = Math.hypot(ex, ey, ez);
      if (errLen > MAX_LAG) {
        const s = MAX_LAG / errLen;
        this.rx = rtx + ex * s;
        this.ry = rty + ey * s;
        this.rz = rtz + ez * s;
      }
    }

    this.tmpWant.x = carPos.x + this.rx;
    this.tmpWant.y = carPos.y + this.ry;
    this.tmpWant.z = carPos.z + this.rz;

    // Wall pull-in raycast along car->camera line
    this.tmpHead.x = carPos.x;
    this.tmpHead.y = carPos.y + 1.0;
    this.tmpHead.z = carPos.z;
    const hit = this.pw.raycast(this.tmpHead, this.tmpWant, this.car, true, GROUP_VIEW);
    let wall = Infinity;
    if (hit) {
      const dist = Math.hypot(
        this.tmpWant.x - this.tmpHead.x,
        this.tmpWant.y - this.tmpHead.y,
        this.tmpWant.z - this.tmpHead.z,
      );
      const f = Math.max(0.15, Math.min(1, (hit.toi - 0.4) / Math.max(dist, 1e-4)));
      wall = f * dist;
      this.tmpWant.x = this.tmpHead.x + (this.tmpWant.x - this.tmpHead.x) * f;
      this.tmpWant.y = this.tmpHead.y + (this.tmpWant.y - this.tmpHead.y) * f;
      this.tmpWant.z = this.tmpHead.z + (this.tmpWant.z - this.tmpHead.z) * f;
    }

    // Relative-offset smoothing (pull-in toward a wall is instant)
    const relX = this.tmpWant.x - this.tmpHead.x;
    const relY = this.tmpWant.y - this.tmpHead.y;
    const relZ = this.tmpWant.z - this.tmpHead.z;
    if (this.first) {
      this.ox = relX;
      this.oy = relY;
      this.oz = relZ;
    } else {
      const a = 1 - Math.exp(-dt * SPRING_STRENGTH);
      this.ox += (relX - this.ox) * a;
      this.oy += (relY - this.oy) * a;
      this.oz += (relZ - this.oz) * a;
    }
    const oLen = Math.hypot(this.ox, this.oy, this.oz);
    if (oLen > wall && oLen > 1e-4) {
      const s = wall / oLen;
      this.ox *= s;
      this.oy *= s;
      this.oz *= s;
    }

    camOut.eyeX = this.tmpHead.x + this.ox;
    camOut.eyeY = this.tmpHead.y + this.oy;
    camOut.eyeZ = this.tmpHead.z + this.oz;
    const lookAheadScale = Math.max(0, Math.cos(this.freeYaw));
    camOut.targetX = carPos.x + this.hx * LOOK_AHEAD * lookAheadScale;
    camOut.targetY = carPos.y + LOOK_HEIGHT;
    camOut.targetZ = carPos.z + this.hz * LOOK_AHEAD * lookAheadScale;
    camOut.fovDeg = this.stepFov(60, speedExtra, this.punch, FOV_EXTRA_MAX, dt);
    this.first = false;
  }

  private stepFov(base: number, speedExtra: number, punch: number, cap: number, dt: number): number {
    this.fov += (base + speedExtra - this.fov) * (1 - Math.exp(-dt * 3));
    return Math.min(this.fov + punch, base + cap);
  }
}
