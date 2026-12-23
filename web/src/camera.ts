// Chase camera and a bumper camera.
//
// The spring acts on the camera's offset RELATIVE to the car, not on its world position: a world
// spring trails further behind the faster the car goes (~9 m at 144 km/h); a relative spring only
// reacts to ACCELERATION (the car pulls away under power, the camera closes in under braking) and
// to heading changes (the camera swings wide in corners and shows the car rotating).
//   r'' = k (r_target - r) - c r' - a_car
// a_car comes from the 400 Hz physics (low-passed there), not from per-frame differences, which
// jump whenever the number of physics ticks per frame changes.
// On top of the spring (ideas from Threejs-Punk Drive, docs/threejspunk_notes.md):
// - offset smoothing `o.lerp(target, 1 - exp(-SPRING_STRENGTH dt))` = the framerate-independent
//   form of `lerp(target, dt * k)`, applied to the car-RELATIVE offset (a world-space lerp would
//   trail with speed again). It mainly eases the camera back out after a wall pull-in, which used
//   to pop; pulling IN stays instant so the camera never clips into a wall.
// - FOV punch: +0..5 deg on throttle (weighted by forward acceleration), ~1 s in, slower out.
// - No camera shake of any kind (user rule, 2026-12-23): no redline shake, no suspension bob. In the first-person views the
//   camera is bolted to the car, as in a simulator: what moves is the car on its suspension, never the head inside it.
import * as THREE from 'three/webgpu';
import { GROUP_VIEW, type PhysicsWorld } from './physics/world';
import type RAPIER from '@dimforge/rapier3d-compat';
import { OUT } from './physics/core';
import { defaultView, type CockpitView } from './cabin-data';

const UP = new THREE.Vector3(0, 1, 0);
const OMEGA = 7.2;          // rad/s: spring natural frequency (tighter response so steering never feels rubbery)
const ZETA = 0.88;          // damping ratio
const MAX_LAG = 1.1;        // m: cap on how far the camera can stray from its rest offset
const DIST = 6.2, HEIGHT = 2.0, LOOK_AHEAD = 2.5, LOOK_HEIGHT = 0.9;
const SPRING_STRENGTH = 20; // 1/s: relative-offset smoothing
const PUNCH_DEG = 4, PUNCH_IN = 3, PUNCH_OUT = 2;   // FOV punch: max, attack/release rates
const FOV_EXTRA_MAX = 11;   // deg: cap on speed FOV + punch together (keeps high-speed frustum expansion reasonable)
const D2R = Math.PI / 180;

export type CamMode = 'chase' | 'far' | 'cinematic' | 'drift' | 'free' | 'hood' | 'cockpit' | 'bumper' | 'orbit';
/** Every view the rig offers, in the order C cycles them: NFS-style chase, a wider chase, a low
 *  cinematic, a drift cam, a persistent Free Cam (stays where you drag it), hood, bumper, and orbit. */
const MODES: CamMode[] = ['chase', 'far', 'cinematic', 'drift', 'free', 'hood', 'cockpit', 'bumper', 'orbit'];
const MODE_CFG: Record<CamMode, { dist: number; height: number; kind: 'chase' | 'bumper' | 'orbit'; drift?: boolean; holdFree?: boolean }> = {
  chase: { dist: DIST, height: HEIGHT, kind: 'chase' },
  far: { dist: DIST * 1.45, height: HEIGHT + 0.35, kind: 'chase' },
  cinematic: { dist: DIST * 1.85, height: HEIGHT * 0.45, kind: 'chase' },
  // drift: the chase spring, but the heading follows the VELOCITY direction, so a sliding car
  // stays broadside in frame instead of the camera snapping round to face where it points
  drift: { dist: DIST * 1.12, height: HEIGHT * 0.78, kind: 'chase', drift: true },
  // free: AAA free-orbit driving camera — drag by mouse/touch to lock any angle & zoom without auto-recenter
  free: { dist: DIST * 1.08, height: HEIGHT * 0.96, kind: 'chase', holdFree: true },
  hood: { dist: 0, height: 0, kind: 'bumper' },
  cockpit: { dist: 0, height: 0, kind: 'bumper' },
  bumper: { dist: 0, height: 0, kind: 'bumper' },
  orbit: { dist: 7.6, height: 2.3, kind: 'orbit' },
};
export { MODES };

export class CameraRig {
  mode: CamMode = 'chase';
  private first = true;
  private heading = new THREE.Vector3(0, 0, 1);   // lagged ground-plane heading
  private r = new THREE.Vector3();                // camera offset from the car (world axes)
  private rv = new THREE.Vector3();
  private fov = 60;
  private o = new THREE.Vector3();                // smoothed relative offset (after wall pull-in)
  private fwd = new THREE.Vector3();
  private flat = new THREE.Vector3();
  private rTarget = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private want = new THREE.Vector3();
  private head = new THREE.Vector3();
  private bumperQ = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);
  /** cockpit view: the driver's eyes from the car's centre of mass (each car's own, measured), and the player's settings */
  readonly eye = new THREE.Vector3(0.33, 0.66, 0.02);
  view: CockpitView = defaultView();
  private headAt = new THREE.Vector3(); private headV = new THREE.Vector3(); private yawLook = 0;
  private levelQ = new THREE.Quaternion(); private seatQ = new THREE.Quaternion(); private baseNear = 0;
  private punch = 0;                              // deg
  /** orbit showcase: radians per second the camera walks around the car */
  orbitSpeed = 0.18;
  private orbitAngle = 0;
  // Interactive AAA free-look offsets (mouse/touch drag & wheel zoom while driving)
  private freeYaw = 0;
  private freePitch = 0;
  private freeZoom = 0;
  private freeDragging = false;
  private freeHoldUntil = 0;
  private lookQ = new THREE.Quaternion();
  private lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(readonly camera: THREE.PerspectiveCamera, private pw: PhysicsWorld, private car: RAPIER.RigidBody) {}

  /** A different car (garage swap): follow its body, snap to it. */
  setTarget(car: RAPIER.RigidBody) { this.car = car; this.first = true; }
  snap() { this.first = true; }

  setMode(m: CamMode) { this.mode = m; this.first = true; this.resetFreeLook(); }
  toggle() { this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]); }

  /** Interactive free-look controls (mouse or touch drag on canvas while driving). */
  beginFreeLook() { this.freeDragging = true; this.freeHoldUntil = performance.now() + 2600; }
  dragFreeLook(dx: number, dy: number) {
    const cfg = MODE_CFG[this.mode];
    if (cfg.kind === 'orbit') {
      this.orbitAngle -= dx * 0.007;
      this.freePitch = Math.max(-0.22, Math.min(0.65, this.freePitch + dy * 0.0045));
    } else if (cfg.kind === 'bumper') {
      this.freeYaw = Math.max(-1.85, Math.min(1.85, this.freeYaw - dx * 0.0055));
      this.freePitch = Math.max(-0.22, Math.min(0.42, this.freePitch - dy * 0.004));
    } else {
      this.freeYaw -= dx * 0.007;
      // Keep yaw wrapped in [-PI, PI] for shortest-path auto-recenter
      while (this.freeYaw > Math.PI) this.freeYaw -= Math.PI * 2;
      while (this.freeYaw < -Math.PI) this.freeYaw += Math.PI * 2;
      this.freePitch = Math.max(-0.18, Math.min(0.72, this.freePitch + dy * 0.0045));
    }
    this.freeHoldUntil = performance.now() + 2600;
  }
  endFreeLook() { this.freeDragging = false; this.freeHoldUntil = performance.now() + 2600; }
  zoomFreeLook(deltaY: number) {
    this.freeZoom = Math.max(-2.2, Math.min(4.5, this.freeZoom + deltaY * 0.004));
  }
  resetFreeLook() { this.freeYaw = 0; this.freePitch = 0; this.freeZoom = 0; this.freeDragging = false; this.freeHoldUntil = 0; }

  update(dt: number, carPos: THREE.Vector3, carQuat: THREE.Quaternion, carAcc: THREE.Vector3, out: Float64Array) {
    dt = Math.min(dt, 1 / 20);
    const cam = this.camera;
    const speed = out[OUT.speed];
    const fwd = this.fwd.set(0, 0, 1).applyQuaternion(carQuat);

    // FOV punch: throttle, weighted by forward acceleration so it fades at top speed / on the limiter
    const aFwd = carAcc.dot(fwd);
    const punchTarget = PUNCH_DEG * Math.max(0, out[OUT.throttle]) * (0.35 + 0.65 * Math.min(1, Math.max(0, aFwd / 4)));
    this.punch += (punchTarget - this.punch) * (1 - Math.exp(-dt * (punchTarget > this.punch ? PUNCH_IN : PUNCH_OUT)));
    const cfg = MODE_CFG[this.mode];
    // Auto-recenter free-look gently when driving forward after ~2.6 s idle (never in persistent 'free' mode!)
    if (!this.freeDragging && !cfg.holdFree && performance.now() > this.freeHoldUntil && Math.abs(speed) > 3.5) {
      const k = 1 - Math.exp(-dt * 2.8);
      this.freeYaw *= 1 - k;
      this.freePitch *= 1 - k;
      if (Math.abs(this.freeYaw) < 0.003) this.freeYaw = 0;
      if (Math.abs(this.freePitch) < 0.003) this.freePitch = 0;
    }

    if (cfg.kind === 'bumper') {
      const hood = this.mode === 'hood';
      const cockpit = this.mode === 'cockpit';
      if (cockpit) { this.seat(dt, carPos, carQuat, carAcc, out); }
      else {
        cam.position.copy(carPos).add(this.tmp.set(0, (hood ? 1.05 : 0.62), hood ? 0.95 : 0.25).applyQuaternion(carQuat));
        cam.quaternion.copy(carQuat).multiply(this.bumperQ);
      }
      if (Math.abs(this.freeYaw) > 1e-4 || Math.abs(this.freePitch) > 1e-4) {
        this.lookEuler.set(this.freePitch, this.freeYaw, 0, 'YXZ');
        this.lookQ.setFromEuler(this.lookEuler);
        cam.quaternion.multiply(this.lookQ);
      }
      if (cockpit) { this.setFov(this.view.fov, 0, 0, 0, dt); this.first = true; return; }   // a fixed field of view: distances must read the same at any speed
      this.setFov(hood ? 68 : 72, this.speedFov(speed) * 0.6, this.punch * 0.6, FOV_EXTRA_MAX * 0.6, dt);
      this.first = true;
      return;
    }

    // orbit: walk around the car at a fixed radius/height and look at it. Dragging overrides the angle interactively!
    if (cfg.kind === 'orbit') {
      if (!this.freeDragging) this.orbitAngle += this.orbitSpeed * dt;
      const head = this.head.copy(carPos).addScaledVector(UP, 1.0);
      const dist = Math.max(3.6, cfg.dist + this.freeZoom);
      const h = Math.max(0.7, cfg.height + Math.sin(this.freePitch) * dist * 0.7);
      const want = this.want.copy(carPos).addScaledVector(UP, h)
        .add(this.tmp.set(Math.sin(this.orbitAngle) * dist, 0, Math.cos(this.orbitAngle) * dist));
      const hit = this.pw.raycast(head, want, this.car, true, GROUP_VIEW);
      if (hit) {
        const d = head.distanceTo(want);
        const f = Math.max(0.15, Math.min(1, (hit.toi - 0.4) / d));
        want.lerpVectors(head, want, f);
      }
      cam.position.copy(want);
      cam.lookAt(this.tmp.copy(carPos).addScaledVector(UP, LOOK_HEIGHT));
      this.setFov(55, 0, 0, 0, dt);
      this.first = true;
      return;
    }

    // heading (lagged): a car on its nose/tail has no ground heading; keep the last
    const flat = this.flat.set(fwd.x, 0, fwd.z);
    // drift cam: follow where the car is GOING (velocity), not where it points, so a slide reads
    // as the car rotating in frame. Below walking pace the velocity direction is noise, so fall
    // back to the car's facing.
    if (cfg.drift && Math.abs(speed) >= 3) {
      const lv = this.car.linvel();
      flat.set(lv.x, 0, lv.z);
    }
    if (flat.lengthSq() > 0.04) {
      flat.normalize();
      if (this.first) this.heading.copy(flat);
      else this.heading.lerp(flat, 1 - Math.exp(-dt * 10)).normalize();
    }
    const baseDist = Math.max(3.4, cfg.dist + this.freeZoom);
    const basePitch = Math.atan2(cfg.height, baseDist);
    const effPitch = Math.max(0.05, Math.min(1.08, basePitch + this.freePitch));
    const horizDist = Math.cos(effPitch) * baseDist;
    const vertH = Math.sin(effPitch) * baseDist;
    const baseYaw = Math.atan2(-this.heading.x, -this.heading.z) + this.freeYaw;
    const rTarget = this.rTarget.set(Math.sin(baseYaw) * horizDist, vertH, Math.cos(baseYaw) * horizDist);

    const freeActive = this.freeDragging || Math.abs(this.freeYaw) > 0.01 || Math.abs(this.freePitch) > 0.01 || cfg.holdFree;
    if (this.first || freeActive) {
      // Responsive direct orbit tracking when player drags the free camera (zero sluggish rubber-banding)
      const follow = this.first ? 1 : 1 - Math.exp(-dt * 18);
      this.r.lerp(rTarget, follow);
      this.rv.set(0, 0, 0);
    } else {
      // semi-implicit Euler in sub-steps of <= 1/120 s: stable at any frame rate
      const k = OMEGA * OMEGA, c = 2 * ZETA * OMEGA;
      const n = Math.max(1, Math.ceil(dt * 120)), h = dt / n;
      for (let i = 0; i < n; i++) {
        const f = this.tmp.copy(rTarget).sub(this.r).multiplyScalar(k).addScaledVector(this.rv, -c).sub(carAcc);
        this.rv.addScaledVector(f, h);
        this.r.addScaledVector(this.rv, h);
      }
      const err = this.tmp.copy(this.r).sub(rTarget);
      if (err.length() > MAX_LAG) this.r.copy(rTarget).add(err.setLength(MAX_LAG));
    }
    const want = this.want.copy(carPos).add(this.r);

    // keep the camera out of walls: pull it in along the car->camera line
    const head = this.head.copy(carPos).addScaledVector(UP, 1.0);
    const hit = this.pw.raycast(head, want, this.car, true, GROUP_VIEW);   // poles / trees don't yank the camera in
    let wall = Infinity;                         // max allowed distance from `head`
    if (hit) {
      const dist = head.distanceTo(want);
      const f = Math.max(0.15, Math.min(1, (hit.toi - 0.4) / dist));   // measure BEFORE moving want
      wall = f * dist;
      want.lerpVectors(head, want, f);
    }

    // relative-offset smoothing: o.lerp(target, 1 - exp(-k dt)); in towards a wall is instant
    const rel = want.sub(head);
    if (this.first) this.o.copy(rel);
    else this.o.lerp(rel, 1 - Math.exp(-dt * SPRING_STRENGTH));
    if (this.o.length() > wall) this.o.setLength(wall);

    cam.position.copy(head).add(this.o);
    // When looking sideways/backwards via free-look, center the aim cleanly on the car instead of ahead of the hood
    const lookAheadScale = Math.max(0, Math.cos(this.freeYaw));
    cam.lookAt(this.tmp.copy(carPos).addScaledVector(this.heading, LOOK_AHEAD * lookAheadScale).addScaledVector(UP, LOOK_HEIGHT));
    this.setFov(60, this.speedFov(speed), this.punch, FOV_EXTRA_MAX, dt);
    this.first = false;
  }

  /**
   * The driver's head: at the eye point plus the player's seat setting. It leans against the car's acceleration on a damped
   * spring (a neck, a few centimetres), turns a little into the corner, and keeps part of its own horizon when the car rolls
   * and pitches. Leaning and the horizon are off unless the player turns them on: they move the cabin around the head.
   */
  private seat(dt: number, carPos: THREE.Vector3, carQuat: THREE.Quaternion, carAcc: THREE.Vector3, out: Float64Array) {
    const V = this.view, cam = this.camera, inv = this.lookQ.copy(carQuat).invert(), a = this.tmp.copy(carAcc).applyQuaternion(inv).clampLength(0, 30);
    const n = Math.max(1, Math.ceil(dt * 120)), h = dt / n; for (let i = 0; i < n; i++) { this.headV.addScaledVector(a, -0.22 * h).addScaledVector(this.headAt, -160 * h).multiplyScalar(Math.exp(-15 * h)); this.headAt.addScaledVector(this.headV, h); }
    this.headAt.clampLength(0, 0.05);
    const w = Math.min(1, Math.abs(out[OUT.speed]) / 8); this.yawLook += ((out[OUT.steer] || 0) * 0.55 * V.look * w - this.yawLook) * (1 - Math.exp(-dt * 5));
    cam.position.copy(this.eye).add(this.want.set(V.seatX, V.seatY, V.seatZ)).addScaledVector(this.headAt, V.sway).applyQuaternion(carQuat).add(carPos);
    const f = this.want.set(0, 0, 1).applyQuaternion(carQuat), yaw = Math.atan2(f.x, f.z); this.seatQ.copy(carQuat);
    if (V.level > 0 && f.y * f.y < 0.5) this.seatQ.slerp(this.levelQ.setFromAxisAngle(UP, yaw), V.level);
    cam.quaternion.copy(this.seatQ).multiply(this.bumperQ); this.lookEuler.set(V.tilt * D2R, this.yawLook, 0, 'YXZ'); cam.quaternion.multiply(this.lookQ.setFromEuler(this.lookEuler));
  }
  /** things in the cabin are centimetres away: the near plane moves in while sitting inside */
  near(inside: boolean) { const c = this.camera; if (!this.baseNear) this.baseNear = c.near; const n = inside ? Math.min(0.04, this.baseNear) : this.baseNear; if (c.near !== n) { c.near = n; c.updateProjectionMatrix(); } }

  /** +0..10 degrees from 60 km/h up (sense of speed). */
  private speedFov(speed: number) { return Math.min(10, Math.max(0, Math.abs(speed) * 3.6 - 60) * 0.06); }

  /** base + speed FOV is eased here; `punch` arrives already eased (own attack/release). Speed
   *  FOV + punch together never exceed `cap` degrees above the mode's base. */
  private setFov(base: number, speedExtra: number, punch: number, cap: number, dt: number) {
    this.fov += (base + speedExtra - this.fov) * (1 - Math.exp(-dt * 3));
    const fov = Math.min(this.fov + punch, base + cap);
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }
}
