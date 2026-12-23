// AI rivals: cars that race the player round the city route using the EXACT SAME C++20 rs_core
// Pacejka tyre / 4-wheel suspension / drivetrain / aero / rs::DamageModel physics + real dynamic
// Rapier CarBody as the player car! Driven by Apache-2.0 Minimum-Curvature Optimal Racing Line,
// C2-Continuous Frenet Quintic Polynomial Trajectory Planner, Open Grid Neural Driver policy,
// and closed-loop pure-pursuit pedal/steering control (aiDriver.ts) — zero kinematic rails,
// zero teleporting, 1:1 Newton's-3rd-law collisions and 1:1 crash damage parity.
//
// Modes: 'off' (parked out of sight: free roam and online are just you), 'race' (on the grid,
// held until go(), then racing), 'cruise' (Free Roam street traffic + spontaneous drag rivals).
// ?ai=0..5 sets the number of rivals (default 5: a grid of six); ?blackcar=1 makes them matte
// black with lights off (night lighting test).
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import { CoreCar, OUT, type Damage } from './physics/core';
import { CarBody, GROUP_VIEW, type PhysicsWorld } from './physics/world';
import {
  AI_VEHICLE_ASSISTS,
  carShapeFromVisualBox,
  computeVehicleControls,
  createAiDriverState,
  resetAiDriverState,
  type AiDriverState,
  type DriverControlResult,
  type DriverTarget,
} from './physics/aiDriver';
import { materialsOf } from './scene/city';
import { mergeStaticMeshes } from './scene/merge';
import { applyPlate } from './scene/plate';
import { botName } from './username';
import { createContactShadow, setupCarMaterials, type CarVisualConfig } from './scene/car';
import { assetUrl, loadGLTF } from './scene/loaders';
import { drawEarly } from './scene/nyc/breach';
import { SharedDamageVfx, VehicleDamageRig, type RoadObstacle } from './vehicleDamage';
import {
  AdaptiveDifficulty,
  computeMinCurvatureLine,
  difficultyProfile,
  FrenetPlanner,
  type DifficultyProfile,
  type FrenetObstacle,
  type FrenetPlanInput,
  type FrenetPlanResult,
  type OptimalRacingLine,
} from './aiPlanner';
import { getNeuralDriver, NEURAL_OBS_DIM, type NeuralActionOut, type NeuralDriverPolicy } from './neuralDriver';

/** strength of a rival's clustered headlight beam (SpotLight on WebGPU Clustered Forward+) */
const AI_BEAM = 340;
/** the beam target distance ahead of the nose */
const BEAM_AHEAD = 14.0, BEAM_Y = 0.65;

interface RouteSample { x: number; y: number; z: number; width_left: number; width_right: number }

const G = 9.81, WHEEL_R = 0.34;
export const STEP = 2;     // lane resolution, m
const PAINTS = [0x15181d, 0x0c1a33, 0xb8bcc2, 0x6b0f12, 0x1f3d2b];   // gunmetal, deep blue, silver, oxblood, racing green

/**
 * The computer drivers, strongest first: #Bot1 .. #Bot5 (username.ts: '#' marks a bot, no player name can have one).
 * Each driver has distinct pace, aggression, late-braking skill, overtaking boldness, and apex commitment.
 */
export const RIVALS = [
  { skill: 0.95, line: -1.8, push: 1.0, aggression: 0.92, brakingSkill: 0.96, overtakeBoldness: 0.94, apexBias: 0.98 },
  { skill: 0.92, line:  1.6, push: 0.7, aggression: 0.78, brakingSkill: 0.92, overtakeBoldness: 0.85, apexBias: 0.92 },
  { skill: 0.89, line: -0.6, push: 0.4, aggression: 0.62, brakingSkill: 0.88, overtakeBoldness: 0.74, apexBias: 0.86 },
  { skill: 0.85, line:  0.8, push: 0.2, aggression: 0.45, brakingSkill: 0.82, overtakeBoldness: 0.60, apexBias: 0.80 },
  { skill: 0.81, line:  2.2, push: 0.1, aggression: 0.30, brakingSkill: 0.76, overtakeBoldness: 0.48, apexBias: 0.74 },
].map((r, i) => ({ ...r, name: botName(i) }));

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), UP = new THREE.Vector3(0, 1, 0), ONE = new THREE.Vector3(1, 1, 1);

/** What the default car can do (from its physics JSON): limits for the speed profiles. */
export interface CarLimits { mu: number; muX: number; power: number; mass: number; dragArea: number }
export function limitsOf(phys: any): CarLimits {
  const p = Math.max(...phys.engine.torque_curve.map(([rpm, t]: [number, number]) => (t * rpm * 2 * Math.PI) / 60));
  return {
    mu: Math.min(phys.tire_front.lateral.mu, phys.tire_rear?.lateral.mu ?? phys.tire_front.lateral.mu),
    muX: phys.tire_front.longitudinal.mu,
    power: p * (phys.drivetrain?.efficiency ?? 0.9),
    mass: phys.chassis.mass_kg,
    dragArea: phys.aero?.drag_area_m2 ?? 0.7,
  };
}

/** The route as a closed (or point-to-point when closed=false), smoothed driving line every 2 m: centre (ground height), right vector, room either side, curvature. */
export class Lane {
  readonly pts: THREE.Vector3[];
  readonly right: THREE.Vector3[] = [];
  readonly wl: number[] = [];
  readonly wr: number[] = [];
  readonly curv: number[] = [];
  readonly length: number;
  readonly n: number;
  readonly closed: boolean;

  constructor(samples: RouteSample[], closed = true) {
    this.closed = closed;
    const src = samples.map((p) => new THREE.Vector3(p.x, p.z, -p.y));   // core Z-up -> three (x, z, -y)
    // resample to STEP m
    const m = src.length, raw: THREE.Vector3[] = [], wl: number[] = [], wr: number[] = [];
    const lastEdge = closed ? m : m - 1;
    for (let i = 0; i < lastEdge; i++) {
      const a = src[i], b = src[(i + 1) % m], d = a.distanceTo(b), k = Math.max(1, Math.round(d / STEP));
      for (let j = 0; j < k; j++) {
        raw.push(a.clone().lerp(b, j / k));
        wl.push(samples[i].width_left); wr.push(samples[i].width_right);
      }
    }
    if (!closed && m > 0) {
      raw.push(src[m - 1].clone());
      wl.push(samples[m - 1].width_left); wr.push(samples[m - 1].width_right);
    }
    const n = raw.length;
    const clampIdx = (k: number) => (closed ? ((k % n) + n) % n : Math.max(0, Math.min(n - 1, k)));
    // round the corners: the route turns 90 degrees within one 7 m sample; a car takes them wide
    let cur = raw.map((p) => p.clone());
    const W = 5;
    for (let pass = 0; pass < 4; pass++) {
      const next = cur.map((p) => p.clone());
      for (let i = 0; i < n; i++) {
        let x = 0, z = 0;
        for (let k = -W; k <= W; k++) { const q = cur[clampIdx(i + k)]; x += q.x; z += q.z; }
        next[i].x = x / (2 * W + 1); next[i].z = z / (2 * W + 1);
      }
      cur = next;
    }
    let acc = 0;
    const s: number[] = [];
    for (let i = 0; i < n; i++) { if (i) acc += cur[i].distanceTo(cur[i - 1]); s.push(acc); }
    const total = closed ? acc + cur[n - 1].distanceTo(cur[0]) : acc;
    // equal spacing again (smoothing bunches points in corners), then tangents and curvature
    const pts: THREE.Vector3[] = [], segs = Math.max(4, Math.round(total / STEP));
    for (let j = 0, i = 0; j < segs; j++) {
      const target = closed ? (j * total) / segs : (j * total) / Math.max(1, segs - 1);
      while (i < n - 1 && s[i + 1] <= target) i++;
      const nxtI = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
      const s1 = i + 1 < n ? s[i + 1] : total;
      pts.push(cur[i].clone().lerp(cur[nxtI], (target - s[i]) / Math.max(1e-6, s1 - s[i])));
      this.wl.push(wl[i]); this.wr.push(wr[i]);
    }
    this.n = segs;
    const idxAt = (k: number) => (closed ? ((k % segs) + segs) % segs : Math.max(0, Math.min(segs - 1, k)));
    const head: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = pts[idxAt(i - 1)], b = pts[idxAt(i + 1)];
      head.push(Math.atan2(b.x - a.x, b.z - a.z));
      this.right.push(new THREE.Vector3(-(b.z - a.z), 0, b.x - a.x).normalize());   // forward x up
    }
    for (let i = 0; i < segs; i++) {
      // heading change over +-3 points (12 m) / 12 m
      let d = head[idxAt(i + 3)] - head[idxAt(i - 3)];
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      this.curv.push(Math.abs(d) / (6 * STEP));
    }
    this.pts = pts;
    this.length = closed ? segs * STEP : (segs - 1) * STEP;   // points are total/segs apart: within 0.1 % of STEP
  }

  wrap(s: number) { return this.closed ? ((s % this.length) + this.length) % this.length : Math.max(0, Math.min(this.length, s)); }
  idx(s: number) { return Math.min(this.n - 1, Math.floor(this.wrap(s) / STEP)); }

  /** Signed curvature between arc lengths (s + a) and (s + b): > 0 = right turn, < 0 = left turn (rad/m). */
  signedCurv(s: number, a: number, b: number): number {
    const rA = this.right[this.idx(s + a)];
    const rB = this.right[this.idx(s + b)];
    // fwd = (right.z, 0, -right.x); dot(fwdB, rightA) = rB.z * rA.x - rB.x * rA.z = +sin(dTheta) for right turns
    const sinTurn = Math.max(-1, Math.min(1, rB.z * rA.x - rB.x * rA.z));
    return Math.asin(sinTurn) / Math.max(1, Math.abs(b - a));
  }

  /** Point at arc length s, lat metres right of the line (ground height of the line; the car keeps its own). */
  at(s: number, lat: number, out: THREE.Vector3) {
    s = this.wrap(s);
    const i = Math.min(this.n - 1, Math.floor(s / STEP));
    const j = this.closed ? (i + 1) % this.n : Math.min(this.n - 1, i + 1);
    const f = i === j ? 0 : s / STEP - Math.floor(s / STEP);
    out.lerpVectors(this.pts[i], this.pts[j], f);
    out.x += (this.right[i].x * (1 - f) + this.right[j].x * f) * lat;
    out.z += (this.right[i].z * (1 - f) + this.right[j].z * f) * lat;
    return out;
  }

  private _room = { left: 0, right: 0 };

  /** Room either side of the line at s (route half-widths, less a car's half width and a margin). */
  roomInto(s: number, out: { left: number; right: number }) {
    const i = this.idx(s);
    out.left = Math.max(0.6, this.wl[i] - 1.9);
    out.right = Math.max(0.6, this.wr[i] - 1.9);
    return out;
  }

  /** Room either side of the line at s (returns a reused scratch object — do not retain across calls). */
  room(s: number) { return this.roomInto(s, this._room); }

  /** Arc length of the lane point nearest p (whole lane; fine for a one-off at the start). */
  project(p: { x: number; z: number }) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < this.n; i++) { const d = (this.pts[i].x - p.x) ** 2 + (this.pts[i].z - p.z) ** 2; if (d < bd) { bd = d; best = i; } }
    return best * STEP;
  }

  /** Speed profile from an explicit curvature array: corner limits, then braking zones (backward passes). */
  profileFromCurv(curvArr: ArrayLike<number>, aLat: number, aBrake: number, vmax: number): number[] {
    const v = new Array<number>(this.n);
    for (let i = 0; i < this.n; i++) {
      v[i] = Math.min(vmax, Math.sqrt(aLat / Math.max(1e-5, curvArr[i])));
    }
    if (!this.closed && v.length) v[v.length - 1] = 0;
    const passes = this.closed ? 2 : 1;
    const start = this.closed ? this.n - 1 : this.n - 2;
    for (let pass = 0; pass < passes; pass++)
      for (let i = start; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[(i + 1) % this.n] ** 2 + 2 * aBrake * STEP));
    return v;
  }

  /** Speed profile for one driver: corner limits, then braking zones (two backward passes round the loop). */
  profile(aLat: number, aBrake: number, vmax: number) {
    return this.profileFromCurv(this.curv, aLat, aBrake, vmax);
  }
}

/** rivals' small parts (AiCar.detail) are drawn within this distance of the camera */
const DETAIL_M = 30;

/** Frenet quintic trajectory replanning period (25 Hz -> < 0.05 ms total CPU for 5 rivals). */
const FRENET_REPLAN_DT = 0.04;

export type AiRacecraftState = 'race' | 'draft' | 'overtake' | 'defend' | 'avoid';

interface AiCar {
  name: string;
  root: THREE.Group;
  model: THREE.Object3D;
  shadow: THREE.Object3D | null;
  /** Exact same C++20 rs_core WASM vehicle + dynamic Rapier rigid body as the player car! */
  core: CoreCar;
  carBody: CarBody;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  cg: THREE.Vector3;
  wheelbaseM: number;
  maxSteerRad: number;
  driver: AiDriverState;
  wheels: { node: THREE.Object3D; rest: THREE.Quaternion; restPos: THREE.Vector3; spin: number; off: boolean }[];
  light: THREE.SpotLight | null;
  /** small parts drawn only near the camera (interior, brake discs, calipers, exhaust, plate, underbody) and whether they are shown */
  detail: THREE.Object3D[]; detailOn: boolean;
  /** arc length, speed, lateral offset (+ = right of the line), lateral target, preferred line */
  s: number; v: number; lat: number; latTarget: number; line: number;
  /** smooth C2 Frenet lateral kinematics & 25 Hz quintic plan buffer */
  latDot: number;
  latDdot: number;
  frenetTimer: number;
  frenetStartDot: number;
  frenetStartDdot: number;
  frenetOut: FrenetPlanResult;
  vprof: number[]; aGrip: number;
  y: number;
  parked: boolean;
  /** real dynamic slip / yaw / damage telemetry mirrored directly from rs_core */
  latV: number; yawOff: number; yawRate: number; dmg: number; wrecked: boolean;
  lastDamage: Damage | null;
  damageTick: number;
  damageRig: VehicleDamageRig;
  /** driver personality */
  push: number;
  aggression: number;
  brakingSkill: number;
  overtakeBoldness: number;
  apexBias: number;
  /** live racecraft & human pressure mistake state */
  state: AiRacecraftState;
  overtakeSide: -1 | 0 | 1;
  overtakeHoldT: number;
  defendHoldT: number;
  defendCdT: number;
  defendLat: number;
  mistakeTimer: number;
  mistakeSign: -1 | 0 | 1;
  mistakeCd: number;
  lineDriftPhase: number;
  prevPos: THREE.Vector3; prevQuat: THREE.Quaternion;
  pos: THREE.Vector3; quat: THREE.Quaternion;
}

export type AiMode = 'off' | 'race' | 'cruise';

export class AiTraffic {
  readonly cars: AiCar[] = [];
  mode: AiMode = 'off';
  /** race: cars wait on the grid until go() */
  held = true;
  /** Free Roam spontaneous 1v1 drag wager: index of the AI rival currently racing the player (-1 = none). */
  dragCarIdx = -1;
  /** Held during the 3-2-1 drag countdown right beside the player. */
  dragHeld = false;
  /** Physics-based AI difficulty (60% Rookie .. 110% Alien) + Adaptive mode (zero rubber-banding). */
  difficultyPct = 88;
  adaptiveDifficulty = false;
  lane: Lane;
  optLine: OptimalRacingLine;
  private diffProfile: DifficultyProfile = difficultyProfile(88);
  private adaptive = new AdaptiveDifficulty(88);
  private neural: NeuralDriverPolicy = getNeuralDriver(assetUrl('ai/neural_driver.json'));
  private neuralObs = new Float64Array(NEURAL_OBS_DIM);
  private neuralAct: NeuralActionOut = { steer: 0, throttle: 0, brake: 0 };
  private neuralBoost = { speedMul: 1, accelMul: 1, latNudge: 0 };
  private frenet = new FrenetPlanner();
  private frenetObs: FrenetObstacle[] = [];
  private frenetInput: FrenetPlanInput = {
    d0: 0,
    dDot0: 0,
    dDdot0: 0,
    egoV: 0,
    desiredLat: 0,
    minLat: -2,
    maxLat: 2,
    prevSide: 0,
    boldness: 0.5,
    nonRammingPlayer: false,
    obstacles: this.frenetObs,
    obstacleCount: 0,
  };
  private leadScratch: number[] = [];
  private damageVfx: SharedDamageVfx | null = null;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private of = new THREE.Vector3();
  private rayOrigin = { x: 0, y: 0, z: 0 };
  private ray = new RAPIER.Ray(this.rayOrigin, { x: 0, y: -1, z: 0 });
  private player = new THREE.Vector3();
  private playerV = 0;
  private playerS = 0;
  private grid: { s: number; lat: number }[] = [];
  private roomScratch = { left: 0, right: 0 };
  private aimScratch = new THREE.Vector3();
  private ctrlTargetScratch: DriverTarget = {
    aimX: 0,
    aimZ: 0,
    targetSpeed: 0,
    wheelbaseM: 2.65,
    maxSteerRad: 32 * Math.PI / 180,
    holdBrake: false,
    wrecked: false,
    maxThrottle: 1,
    wallEscapeSign: 1,
  };
  private ctrlResScratch: DriverControlResult = { needsRecovery: false, forwardSpeed: 0, groundSpeed: 0 };
  private wheelInv = new THREE.Matrix4();
  private wheelCentre = new THREE.Vector3();
  private qa = new THREE.Quaternion();
  private qb = new THREE.Quaternion();
  private obstaclesScratch: RoadObstacle[] = [];
  private simTime = 0;
  private lastUpdateMs = 0;

  private constructor(private pw: PhysicsWorld, samples: RouteSample[], closed = true) {
    this.lane = new Lane(samples, closed);
    this.optLine = computeMinCurvatureLine(this.lane);
  }

  /** Set physics-based AI difficulty (60..110%) and optional Adaptive mode; rebuilds speed profiles immediately. */
  setDifficulty(pct: number, adaptive = false) {
    const clamped = Math.max(60, Math.min(110, Math.round(pct || 88)));
    this.difficultyPct = clamped;
    this.adaptiveDifficulty = adaptive;
    this.adaptive.reset(clamped);
    this.diffProfile = difficultyProfile(clamped);
    this.rebuildSpeedProfiles();
  }

  /** Live effective difficulty percentage (tracks adaptive skill when Adaptive mode is enabled). */
  get effectiveDifficultyPct(): number {
    return this.adaptiveDifficulty ? this.adaptive.effectivePct : this.difficultyPct;
  }

  /**
   * Recompute every rival's cornering + braking speed profile by blending centerline curvature with
   * the minimum-curvature optimal racing line weighted by `diff.apexAccuracy`, scaled by real tyre
   * grip utilization (`diff.gripUtil`) and braking limit (`diff.brakeUtil`).
   */
  private rebuildSpeedProfiles() {
    const n = this.lane.n;
    const diff = this.diffProfile;
    const wOpt = Math.max(0, Math.min(1, diff.apexAccuracy));
    const wCen = 1 - wOpt;
    const blendedCurv = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      blendedCurv[i] = this.lane.curv[i] * wCen + this.optLine.optCurv[i] * wOpt;
    }
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i] as AiCar & { lim?: CarLimits };
      const rival = RIVALS[i % RIVALS.length];
      const lim = c.lim ?? { mu: 1.1, muX: 1.1, power: 250000, mass: 1400, dragArea: 0.7 };
      const aLat = rival.skill * diff.gripUtil * lim.mu * G;
      const aBrake = rival.brakingSkill * diff.brakeUtil * lim.muX * G;
      c.vprof = this.lane.profileFromCurv(blendedCurv, aLat, aBrake, 75);
    }
  }

  /** Must run after the city's colliders are queryable (after the first world.step()). */
  static async create(scene: THREE.Scene, pw: PhysicsWorld, cfg: CarVisualConfig, samples: RouteSample[], count: number, black: boolean, phys: any, closed = true) {
    const ai = new AiTraffic(pw, samples, closed);
    if (!count) return ai;
    ai.damageVfx = new SharedDamageVfx(scene);
    const lim = limitsOf(phys);
    const physJson = JSON.stringify(phys);
    const wheelbaseM = Math.max(2.0, Number(phys?.chassis?.wheelbase_m) || 2.65);
    const maxSteerRad = (Math.max(18, Number(phys?.front_axle?.max_steer_deg) || 32) * Math.PI) / 180;
    const cg = new THREE.Vector3(...cfg.cg_in_model_m);
    const shape = carShapeFromVisualBox(cfg.collision_box);
    // Prefer dedicated per-car LOD1 (Stage 2, <=25k-60k tris, Meshopt+KTX2), falling back to lod_model / model.
    const gltf = await loadGLTF(assetUrl(cfg.lod1_model ?? cfg.lod_model ?? cfg.model));
    const blackMat = new THREE.MeshStandardMaterial({ name: 'ai_black', color: 0x000000, roughness: 0.6, metalness: 0 });
    // Black paint: reduced base specular + a thin, sharp clear coat (measured in the night test).
    const blackPaint = new THREE.MeshPhysicalMaterial({
      name: 'ai_black_paint', color: 0x000000, roughness: 0.6, metalness: 0, specularIntensity: 0.2, clearcoat: 0.15, clearcoatRoughness: 0.05,
    });
    const cb = cfg.collision_box;
    const wn = cfg.wheel_nodes;
    const wheelOrder = [wn.fl, wn.fr, wn.rl, wn.rr];
    for (let i = 0; i < count; i++) {
      const rival = RIVALS[i % RIVALS.length];
      const model = gltf.scene.clone(true);
      const wheels: AiCar['wheels'] = [];
      for (const name of wheelOrder) {
        const node = model.getObjectByName(name);
        if (node) {
          wheels.push({ node, rest: node.quaternion.clone(), restPos: node.position.clone(), spin: 0, off: false });
        }
      }
      // Match CarVisual CG origin exactly: root = dynamic Rapier CG, model offset by -cg so wheels touch road 1:1 with player!
      model.position.copy(cg).negate();
      if (!black) setupCarMaterials(model, cfg, PAINTS[i % PAINTS.length], false);
      else {
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.castShadow = true;
          m.receiveShadow = false;
          const mat = materialsOf(m)[0];
          if (mat.name === 'light_beam') { m.visible = false; return; }
          m.material = mat.name === cfg.paint_material ? blackPaint : blackMat;
        });
      }
      if (new URLSearchParams(location.search).get('merge') !== '0') mergeStaticMeshes(model, wheels.map((w) => w.node));
      applyPlate(model, rival.name);   // #BOT1 on the plate
      // Construct VehicleDamageRig (skips wheel_* nodes via SKIP_DENT_RE)
      const damageRig = new VehicleDamageRig(model);
      const detail: THREE.Object3D[] = [];
      const casters: THREE.Mesh[] = [];
      model.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        if (/^merged_(paint|trim|carbon|rubber)$|_tyre_\d$|^wheels_tyre/.test(m.name)) casters.push(m);
        if (/^interior|_disc$|^exhaust_tips|^plate$|mirror_glass|^underbody_merged|^wheels_disc$/.test(m.name)) detail.push(m);
      });
      if (casters.length >= 4 && !black) model.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = casters.includes(o as THREE.Mesh); });
      const root = new THREE.Group();
      root.name = `ai_${i}`;
      root.add(model);
      drawEarly(model);
      let shadow: THREE.Object3D | null = null;
      if (!black) {
        shadow = createContactShadow(cb.size_m[0] * 1.22, cb.size_m[2] * 1.16, cb.centre_in_model_m[2]);
        shadow.position.y = 0.016;
        model.add(shadow);
      }
      scene.add(root);
      // Clustered Forward+ unshadowed SpotLight headlight beam per rival
      let light: THREE.SpotLight | null = null;
      if (!black) {
        light = new THREE.SpotLight(0xfff3e0, AI_BEAM, 42, 0.42, 0.5, 2);
        light.position.set(0, BEAM_Y - cg.y, cb.size_m[2] / 2 + 0.15 - cg.z);
        light.target.position.set(0, -0.8 - cg.y, cb.size_m[2] / 2 + BEAM_AHEAD - cg.z);
        root.add(light, light.target);
      }
      // REAL C++20 rs_core WASM physics + dynamic Rapier rigid body (100% equal to the player!)
      const core = new CoreCar(physJson);
      const carBody = new CarBody(pw, core, shape, cg);
      carBody.usePatchRays = false; // 4 wheel rays/car (exact same Pacejka/suspension/damage math, 3x cheaper raycasts)
      const car: AiCar = {
        name: rival.name, root, model, shadow,
        core, carBody, body: carBody.body, collider: carBody.collider,
        cg: cg.clone(), wheelbaseM, maxSteerRad, driver: createAiDriverState(),
        wheels, light, detail, detailOn: true,
        s: 0, v: 0, lat: rival.line, latTarget: rival.line, line: rival.line,
        latDot: 0, latDdot: 0, frenetTimer: FRENET_REPLAN_DT, frenetStartDot: 0, frenetStartDdot: 0,
        frenetOut: {
          targetLat: rival.line,
          nextLat: rival.line,
          nextDot: 0,
          nextDdot: 0,
          horizonT: 1.35,
          chosenSide: 0,
          blockedSpeedCap: Infinity,
        },
        vprof: [], aGrip: rival.skill * 0.6 * lim.muX * G,
        y: 0, parked: false,
        latV: 0, yawOff: 0, yawRate: 0, dmg: 0, wrecked: false,
        lastDamage: null, damageTick: i, damageRig,
        push: rival.push,
        aggression: rival.aggression,
        brakingSkill: rival.brakingSkill,
        overtakeBoldness: rival.overtakeBoldness,
        apexBias: rival.apexBias,
        state: 'race',
        overtakeSide: 0,
        overtakeHoldT: 0,
        defendHoldT: 0,
        defendCdT: 0,
        defendLat: 0,
        mistakeTimer: 0,
        mistakeSign: 0,
        mistakeCd: 0,
        lineDriftPhase: i * 1.37 + 0.4,
        prevPos: new THREE.Vector3(), prevQuat: new THREE.Quaternion(), pos: new THREE.Vector3(), quat: new THREE.Quaternion(),
      };
      (car as AiCar & { lim: CarLimits }).lim = lim;
      ai.cars.push(car);
    }
    ai.rebuildSpeedProfiles();
    ai.setMode('off');
    return ai;
  }

  /** Sync live weather road water film (mm) to every AI car's rs_core tyre/aquaplaning model (1:1 with player!). */
  setRoadWater(mm: number) {
    for (const c of this.cars) c.core.setRoadWater(mm);
  }

  /** Sync live ISA atmosphere & track temperature to every AI car's rs_core engine & tyre thermal model. */
  setAtmosphere(airC: number, trackC: number, altitudeM = 15, humidity = 0.5) {
    for (const c of this.cars) c.core.setAtmosphere(airC, trackC, altitudeM, humidity);
  }

  /** Sync live street surface class & rain rate to every AI car's rs_core street-surface solver. */
  setStreetSurface(roadClass = 1, rainMmPerHr = 0, enableMicro = true) {
    for (const c of this.cars) c.core.setStreetSurface(roadClass, rainMmPerHr, enableMicro);
  }

  /** Feed nearby vehicles (player, other AI rivals, police cruisers) into every AI car's C++20 3D aero wake solver. */
  setAeroTraffic(
    allCars: ReadonlyArray<{ px: number; py: number; pz: number; vx: number; vy: number; vz: number; fx: number; fy: number; fz: number }>,
    simTimeS: number,
  ) {
    if (this.mode === 'off') return;
    for (const c of this.cars) {
      if (!c.body.isEnabled()) continue;
      const nearby: typeof allCars[number][] = [];
      for (let k = 0; k < allCars.length && nearby.length < 16; k++) {
        const o = allCars[k];
        const dx = o.px - c.pos.x, dz = o.pz - c.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 2.25 && d2 < 3600) nearby.push(o);
      }
      c.core.setAeroTraffic(nearby, simTimeS);
    }
  }

  /** Rebind traffic & rivals to a new city's route during seamless city switching. */
  setRoute(samples: RouteSample[], closed = true) {
    this.lane = new Lane(samples, closed);
    this.optLine = computeMinCurvatureLine(this.lane);
    this.grid = [];
    this.playerS = 0;
    this.dragCarIdx = -1;
    this.dragHeld = false;
    this.damageVfx?.clear();
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      c.s = 0;
      c.v = 0;
      c.y = 0;
      c.latDot = 0;
      c.latDdot = 0;
      c.frenetTimer = FRENET_REPLAN_DT;
      c.frenetStartDot = 0;
      c.frenetStartDdot = 0;
      c.frenetOut.chosenSide = 0;
      c.frenetOut.blockedSpeedCap = Infinity;
      c.dmg = 0;
      c.wrecked = false;
      c.lastDamage = null;
      c.core.repair();
      c.damageRig.clear();
      resetAiDriverState(c.driver);
      for (const w of c.wheels) { w.off = false; w.node.visible = true; }
      c.state = 'race';
      c.overtakeSide = 0;
      c.overtakeHoldT = 0;
      c.defendHoldT = 0;
      c.defendCdT = 0;
      c.mistakeTimer = 0;
      c.mistakeSign = 0;
      c.mistakeCd = 0;
    }
    this.rebuildSpeedProfiles();
    this.setMode('off');
  }

  /**
   * Grid for a race: the player's start pose fixes slot 0's row. Two columns, rows 8 m apart;
   * the player starts in the middle of the field (P4 of 6), rivals ahead and behind.
   * Returns the player's lateral offset from the lane (their column, + = right).
   */
  setGrid(playerStart: { x: number; y: number; z: number }) {
    const s0 = this.lane.project(playerStart);
    const col = 2.2;
    const slots: { s: number; lat: number }[] = [];
    const total = this.cars.length + 1, playerSlot = Math.min(3, this.cars.length);
    for (let k = 0; k < total; k++) slots.push({ s: s0 + (playerSlot - k) * 8, lat: k % 2 ? col : -col });
    const mine = slots.splice(playerSlot, 1)[0];
    this.grid = slots;
    this.playerS = s0;
    return mine.lat;
  }

  /** Scale active cruising traffic cars by time-of-day density (22:00-01:00 dense, 01:00-03:00 sparse, 04:00-05:30 near-zero). */
  setCruiseDensity(density: number) {
    if (this.mode !== 'cruise') return;
    const keep = Math.max(1, Math.min(this.cars.length, Math.round(this.cars.length * density)));
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      const active = i < keep || i === this.dragCarIdx;
      c.model.visible = active;
      if (c.shadow) c.shadow.visible = active;
      if (c.light) c.light.intensity = active ? AI_BEAM * c.damageRig.coreHeadlightFactor() : 0;
      c.body.setEnabled(active);
      if (!active) {
        c.body.setTranslation({ x: 0, y: -500 - 10 * i, z: 0 }, true);
        c.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
  }

  /** Race: on the grid, held (go() releases them). Cruise: Free Roam AI traffic cruising the streets. Off: parked out of sight. */
  setMode(mode: AiMode) {
    this.mode = mode;
    this.held = mode === 'race';
    this.dragCarIdx = -1;
    this.dragHeld = false;
    const on = mode !== 'off';
    for (const c of this.cars) {
      c.body.setEnabled(on);
    }
    this.reset();
    for (const c of this.cars) {
      c.model.visible = on;
      if (c.shadow) c.shadow.visible = on;
      if (c.light) c.light.intensity = on ? AI_BEAM * c.damageRig.coreHeadlightFactor() : 0;
      c.body.setEnabled(on);
    }
  }

  go() { this.held = false; }

  /** Engage AI rival `idx` in a Free Roam 1v1 spontaneous drag wager. */
  startDrag(idx: number, held: boolean) {
    this.dragCarIdx = idx;
    this.dragHeld = held;
    const c = this.cars[idx];
    if (c && held) {
      c.v = 0;
      c.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      c.core.resetMotion(0, 2);
    }
  }
  releaseDrag() { this.dragHeld = false; }
  endDrag() { this.dragCarIdx = -1; this.dragHeld = false; }

  /** Compute road yaw (rad, +Z forward) at arc length s. */
  private roadYawAt(s: number, lat: number): number {
    const s0 = this.lane.closed ? s : Math.max(2.5, Math.min(this.lane.length - 2.5, s));
    const f = this.lane.at(s0 + 2.5, lat, this.of).sub(this.lane.at(s0 - 2.5, lat, this.b)).setY(0).normalize();
    return Math.atan2(f.x, f.z);
  }

  /** Place a dynamic CarBody cleanly onto static ground at `(s, lat)` with exact CG height + suspension settle. */
  private placeDynamicCar(c: AiCar, groundPos: THREE.Vector3, yaw: number, speed = 0, settle = true) {
    const cgY = groundPos.y + c.core.info.cgHeight + 0.04;
    c.pos.set(groundPos.x, cgY, groundPos.z);
    c.quat.setFromAxisAngle(UP, yaw);
    c.y = groundPos.y;
    c.carBody.place(c.pos, yaw, speed);
    if (settle && speed < 0.2) {
      c.carBody.settle(48);
    }
    const t = c.body.translation(), r = c.body.rotation();
    c.pos.set(t.x, t.y, t.z);
    c.quat.set(r.x, r.y, r.z, r.w);
    c.prevPos.copy(c.pos);
    c.prevQuat.copy(c.quat);
    c.root.position.copy(c.pos);
    c.root.quaternion.copy(c.quat);
  }

  /** Back to the grid (race), cruising offsets (cruise), or out of sight (off). */
  reset() {
    this.held = this.mode === 'race';
    this.dragCarIdx = -1;
    this.dragHeld = false;
    this.player.set(0, 0, 0); this.playerV = 0;
    this.damageVfx?.clear();
    if (this.adaptiveDifficulty) {
      const prevPct = this.adaptive.effectivePct;
      this.adaptive.reset(this.difficultyPct);
      if (prevPct !== this.adaptive.effectivePct) {
        this.diffProfile = difficultyProfile(this.adaptive.effectivePct);
        this.rebuildSpeedProfiles();
      }
    }
    const cruiseOffsets = [20, 95, 220, 380, -70];
    const tmpGround = new THREE.Vector3();
    for (const [i, c] of this.cars.entries()) {
      c.v = 0; c.parked = false;
      c.latV = c.yawOff = c.yawRate = c.dmg = 0; c.wrecked = false;
      c.latDot = c.latDdot = 0;
      c.frenetStartDot = c.frenetStartDdot = 0;
      c.frenetTimer = FRENET_REPLAN_DT;
      c.frenetOut.chosenSide = 0;
      c.frenetOut.blockedSpeedCap = Infinity;
      c.lastDamage = null;
      c.core.repair();
      c.damageRig.clear();
      resetAiDriverState(c.driver);
      for (const w of c.wheels) { w.off = false; w.spin = 0; w.node.visible = true; w.node.position.copy(w.restPos); w.node.quaternion.copy(w.rest); }
      c.state = 'race';
      c.overtakeSide = 0;
      c.overtakeHoldT = 0;
      c.defendHoldT = 0;
      c.defendCdT = 0;
      c.defendLat = 0;
      c.mistakeTimer = 0;
      c.mistakeSign = 0;
      c.mistakeCd = 0;
      if (this.mode === 'race') {
        const g = this.grid[i] ?? { s: 40 + 10 * i, lat: c.line };
        c.s = this.lane.wrap(g.s); c.lat = c.latTarget = g.lat;
        c.frenetOut.targetLat = c.frenetOut.nextLat = g.lat;
        this.lane.at(c.s, c.lat, tmpGround);
        tmpGround.y = this.ground(tmpGround.x, tmpGround.z, tmpGround.y + 30) ?? tmpGround.y;
        const yaw = this.roadYawAt(c.s, c.lat);
        this.placeDynamicCar(c, tmpGround, yaw, 0, true);
      } else if (this.mode === 'cruise') {
        const sOff = cruiseOffsets[i % cruiseOffsets.length] ?? 40 * (i + 1);
        c.s = this.lane.wrap(this.playerS + sOff);
        c.lat = c.latTarget = i % 2 === 0 ? 1.8 : -1.8;
        c.frenetOut.targetLat = c.frenetOut.nextLat = c.lat;
        c.v = i === 0 ? 0 : 12 + (i % 3) * 2.5; // car #0 waits near the first light for instant drag challenge
        this.lane.at(c.s, c.lat, tmpGround);
        tmpGround.y = this.ground(tmpGround.x, tmpGround.z, tmpGround.y + 30) ?? tmpGround.y;
        const yaw = this.roadYawAt(c.s, c.lat);
        this.placeDynamicCar(c, tmpGround, yaw, c.v, c.v < 0.2);
      } else {
        c.pos.set(0, -500 - 10 * i, 0); c.quat.identity();
        c.prevPos.copy(c.pos); c.prevQuat.copy(c.quat);
        c.body.setTranslation(c.pos, true);
        c.body.setRotation(c.quat, true);
        c.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        c.root.position.copy(c.pos); c.root.quaternion.copy(c.quat);
      }
    }
  }

  /** Debug/tests: stop car i at arc length s (or at a free pose); it stays until reset(). */
  park(i: number, s: number, pose?: { pos: THREE.Vector3; yaw: number }) {
    const c = this.cars[i];
    if (!c) return;
    c.parked = true; c.v = 0; c.s = this.lane.wrap(s);
    c.latDot = c.latDdot = c.frenetStartDot = c.frenetStartDdot = 0;
    c.frenetTimer = FRENET_REPLAN_DT;
    c.frenetOut.blockedSpeedCap = Infinity;
    resetAiDriverState(c.driver);
    const groundPos = new THREE.Vector3();
    let yaw: number;
    if (pose) {
      groundPos.copy(pose.pos);
      groundPos.y = this.ground(groundPos.x, groundPos.z, groundPos.y + 3) ?? groundPos.y;
      yaw = pose.yaw;
    } else {
      this.lane.at(c.s, c.lat, groundPos);
      groundPos.y = this.ground(groundPos.x, groundPos.z, groundPos.y + 30) ?? groundPos.y;
      yaw = this.roadYawAt(c.s, c.lat);
    }
    this.placeDynamicCar(c, groundPos, yaw, 0, true);
  }

  /**
   * Shader warm-up (loading screen): park every car in the player's headlight beam so the first
   * render builds all their pipelines, shadow pass included. Call setMode() afterwards.
   */
  stage(ground: THREE.Vector3, yaw: number) {
    for (const c of this.cars) { c.model.visible = true; if (c.shadow) c.shadow.visible = true; if (c.light) c.light.intensity = AI_BEAM; c.body.setEnabled(true); }
    for (let i = 0; i < this.cars.length; i++) {
      const d = 9 + 6 * i;
      this.park(i, 0, { pos: new THREE.Vector3(ground.x + Math.sin(yaw) * d, ground.y, ground.z + Math.cos(yaw) * d), yaw });
    }
  }

  /** Static ground under (x, z) from height top down len m, ignoring every car and piece of debris (dynamic + kinematic bodies). */
  groundAt(x: number, z: number, top: number, len = 60) { return this.ground(x, z, top, len); }
  private ground(x: number, z: number, top: number, len = 60): number | null {
    this.rayOrigin.x = x; this.rayOrigin.y = top; this.rayOrigin.z = z;
    const hit = this.pw.world.castRay(this.ray, len, true,
      RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC, GROUP_VIEW);
    return hit ? top - hit.timeOfImpact : null;
  }

  /** Arc length of a point near the lane: projection on the 2 m segment around a hint. */
  private sOf(p: { x: number; z: number }, hint: number) {
    let best = hint, bd = Infinity;
    for (let d = -30; d <= 30; d += STEP) {
      const s = hint + d, q = this.lane.at(s, 0, this.a), dd = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
      if (dd < bd) { bd = dd; best = s; }
    }
    return bd > 60 * 60 ? this.lane.project(p) : this.lane.wrap(best);
  }

  /** Signed arc-length delta (target - origin) wrapped to [-L/2, L/2] on closed routes. */
  private arcDelta(originS: number, targetS: number): number {
    let d = targetS - originS;
    if (this.lane.closed) {
      const L = this.lane.length;
      if (d > L * 0.5) d -= L;
      else if (d < -L * 0.5) d += L;
    }
    return d;
  }

  /**
   * Expose all active AI cars as `RoadObstacle[]` (reused scratch array, zero per-tick allocations)
   * so Police Interceptors and other systems can intelligently overtake & avoid AI racers and wrecks.
   */
  obstacleList(): RoadObstacle[] {
    if (this.mode === 'off') {
      this.obstaclesScratch.length = 0;
      return this.obstaclesScratch;
    }
    let count = 0;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (!c.body.isEnabled() || c.pos.y < -100) continue;
      let slot = this.obstaclesScratch[count];
      if (!slot) {
        slot = { x: 0, z: 0, v: 0, lat: 0, radius: 2.1, isCop: false, isBlock: false };
        this.obstaclesScratch[count] = slot;
      }
      slot.x = c.pos.x;
      slot.z = c.pos.z;
      slot.v = c.v;
      slot.lat = c.lat;
      slot.radius = 2.1;
      slot.isCop = false;
      slot.isBlock = c.wrecked;
      count++;
    }
    this.obstaclesScratch.length = count;
    return this.obstaclesScratch;
  }

  /**
   * Evaluate the trained Open Grid Neural Driver policy (when loaded, on Pro/Alien difficulties)
   * to provide learned apex sharpening, corner-exit acceleration, and racecraft speed modulation.
   * Zero per-tick allocations; silently returns identity if offline or below Pro difficulty.
   */
  private evalNeuralBoost(
    c: AiCar,
    target: number,
    room: { left: number; right: number },
    obsDs: number,
    obsRelLatRight: number,
    hasObs: boolean,
  ) {
    const out = this.neuralBoost;
    out.speedMul = 1;
    out.accelMul = 1;
    out.latNudge = 0;
    const effPct = this.effectiveDifficultyPct;
    if (effPct < 92 || !this.neural.ready) return out;

    const blend = Math.max(0, Math.min(1, (effPct - 90) / 18));
    const optLatRight = this.optLine.latAt(c.s);
    const latErrLeft = -(c.lat - optLatRight); // core convention: + = left
    const headingErr = c.v > 1.0 ? Math.atan2(-c.latDot, c.v) - c.yawOff : -c.yawOff;
    const slipAngle = c.v > 1.0 ? Math.atan2(-c.latV, c.v) : 0;

    const obs = this.neuralObs;
    obs[0] = Math.max(-1, Math.min(1, c.v / 80));
    obs[1] = Math.max(-2, Math.min(2, latErrLeft / 5));
    obs[2] = Math.sin(headingErr);
    obs[3] = Math.max(-2, Math.min(2, -c.yawRate / 2));
    obs[4] = Math.max(-2, Math.min(2, slipAngle / 0.5));
    // Core convention: + curvature = left turn (lane.signedCurv is + right turn, so negate)
    obs[5] = Math.max(-1, Math.min(1, -this.lane.signedCurv(c.s, 9, 21) * 40));
    obs[6] = Math.max(-1, Math.min(1, -this.lane.signedCurv(c.s, 27, 43) * 40));
    obs[7] = Math.max(-1, Math.min(1, -this.lane.signedCurv(c.s, 55, 75) * 40));
    obs[8] = Math.max(-1, Math.min(1, -this.lane.signedCurv(c.s, 98, 122) * 40));
    obs[9] = Math.max(0, Math.min(1, Math.max(0, room.left + c.lat) / 8));
    obs[10] = Math.max(0, Math.min(1, Math.max(0, room.right - c.lat) / 8));
    obs[11] = Math.max(-1, Math.min(1, (c.v - target) / 25));
    obs[12] = hasObs ? Math.max(0, Math.min(1, obsDs / 60)) : 1.0;
    obs[13] = hasObs ? Math.max(-1, Math.min(1, -obsRelLatRight / 5)) : 0.0;

    const act = this.neural.infer(obs, this.neuralAct);
    const netDrive = act.throttle - act.brake;
    out.speedMul = 1 + blend * Math.max(-0.04, Math.min(0.06, netDrive * 0.06));
    out.accelMul = 1 + blend * Math.max(0, (act.throttle - 0.5) * 0.10);
    // Core steer > 0 turns left -> negative right-offset nudge in web/src/ai.ts coordinates
    out.latNudge = -act.steer * 0.55 * blend;
    return out;
  }

  /**
   * Populate the zero-allocation Frenet obstacle scratch list, evaluate tactical racecraft
   * (minimum-curvature optimal racing line, slipstream drafting tow, clean single-move P1/P2
   * inside corner defense, human pressure bobble), and run the C2-continuous quintic
   * FrenetPlanner at ~25 Hz (`FRENET_REPLAN_DT`) while smoothly interpolating lateral kinematics
   * every physics tick.
   * Returns `true` when the car is tucked in a straight-line slipstream draft (+3.5% accel).
   */
  private planFrenetLane(
    c: AiCar,
    carIdx: number,
    laneIdx: number,
    dt: number,
    target: number,
    room: { left: number; right: number },
    isCruise: boolean,
    playerLat: number,
    extraObstacles?: readonly RoadObstacle[],
  ): boolean {
    const diff = this.diffProfile;
    if (c.overtakeHoldT > 0) c.overtakeHoldT = Math.max(0, c.overtakeHoldT - dt);
    if (c.defendHoldT > 0) c.defendHoldT = Math.max(0, c.defendHoldT - dt);
    if (c.defendCdT > 0) c.defendCdT = Math.max(0, c.defendCdT - dt);

    // --- 1. Optimal minimum-curvature racing line + subtle straight-line organic drift ---
    const localCurv = this.lane.curv[laneIdx];
    const lookAhead = Math.max(8, Math.min(26, c.v * 0.45));
    const aheadCurv = this.optLine.curvAt(c.s + lookAhead);
    const straightFactor = Math.max(0, 1 - Math.min(1, (localCurv + aheadCurv) / 0.012));

    let desiredLat: number;
    if (isCruise) {
      const cruiseLane = carIdx % 2 === 0 ? Math.min(room.right * 0.6, 2.0) : -Math.min(room.left * 0.6, 2.0);
      desiredLat = cruiseLane + Math.sin(this.simTime * 0.12 + c.lineDriftPhase) * 0.45;
    } else {
      const optLat = this.optLine.latAt(c.s + lookAhead);
      const organicDrift = (
        c.line * 0.35
        + Math.sin(this.simTime * 0.17 + c.lineDriftPhase) * 1.15
        + Math.cos(this.simTime * 0.09 + c.lineDriftPhase * 1.7) * 0.5
      ) * (0.25 + 0.75 * straightFactor) * (1 - 0.55 * diff.apexAccuracy);
      desiredLat = optLat * diff.apexAccuracy + organicDrift;
      // Brief wide-apex human bobble when under close corner pressure on lower difficulties
      if (c.mistakeTimer > 0) {
        desiredLat += c.mistakeSign * 0.6;
      }
    }

    // --- 2. Gather nearby obstacles (player, other AI cars, police cruisers, wrecks, roadblocks) ---
    const obs = this.frenetObs;
    let obsCount = 0;
    const maxLatMargin = Math.max(room.left, room.right) + 8;
    const pushObs = (ds: number, lat: number, v: number, clearLat: number, isBlock: boolean, isPlayer: boolean) => {
      if (ds < -22 || ds > 120) return;
      if (Math.abs(lat) > maxLatMargin) return;
      let slot = obs[obsCount];
      if (!slot) {
        slot = { ds: 0, lat: 0, v: 0, clearLat: 2.45, isBlock: false, isPlayer: false };
        obs[obsCount] = slot;
      }
      slot.ds = ds;
      slot.lat = lat;
      slot.v = v;
      slot.clearLat = clearLat;
      slot.isBlock = isBlock;
      slot.isPlayer = isPlayer;
      obsCount++;
    };

    let carsAhead = 0;
    if (this.player.lengthSq() > 0.01) {
      const pf = this.arcDelta(c.s, this.playerS);
      if (pf > 0) carsAhead++;
      pushObs(pf, playerLat, this.playerV, 2.5, false, true);
    }

    for (let k = 0; k < this.cars.length; k++) {
      if (k === carIdx) continue;
      const oc = this.cars[k];
      if (!oc.body.isEnabled() || oc.pos.y < -100) continue;
      const of = this.arcDelta(c.s, oc.s);
      if (!oc.wrecked && !oc.parked && of > 0) carsAhead++;
      pushObs(of, oc.lat, oc.v, 2.45, oc.wrecked || oc.parked, false);
    }

    if (extraObstacles && extraObstacles.length > 0) {
      const rVec = this.lane.right[laneIdx];
      const fx = rVec.z, fz = -rVec.x;
      for (let k = 0; k < extraObstacles.length; k++) {
        const eo = extraObstacles[k];
        const dx = eo.x - c.pos.x, dz = eo.z - c.pos.z;
        const dist2 = dx * dx + dz * dz;
        if (dist2 > 125 * 125) continue;
        const projF = dx * fx + dz * fz;
        const dist = Math.sqrt(dist2);
        const ds = Math.abs(projF) < 22 ? projF : (projF >= 0 ? dist : -dist);
        const obsLat = Number.isFinite(eo.lat) ? eo.lat : c.lat + (dx * rVec.x + dz * rVec.z);
        const clearLat = (eo.radius ?? 2.1) + (eo.isBlock ? 0.95 : eo.isCop ? 0.65 : 0.45);
        pushObs(ds, obsLat, eo.v, clearLat, !!eo.isBlock, false);
      }
    }

    // --- 3. Tactical awareness: drafting tow, P1/P2 single-move corner defense, hazards ---
    let hardHazardAhead = false;
    let leadBlocker: FrenetObstacle | null = null;
    let leadBlockerDs = Infinity;
    let draftTarget: FrenetObstacle | null = null;
    let draftDs = Infinity;
    let rearThreat: FrenetObstacle | null = null;
    let anyAlongside = false;

    for (let k = 0; k < obsCount; k++) {
      const ob = obs[k];
      const latGap = Math.abs(ob.lat - c.lat);

      if (ob.ds >= -6.5 && ob.ds <= 6.5 && latGap < 3.4) {
        anyAlongside = true;
      }

      if (ob.isBlock && ob.ds > 0 && ob.ds < 115 && latGap < ob.clearLat + 1.4) {
        hardHazardAhead = true;
      }

      if (ob.ds > 0 && ob.ds < 50 && latGap < ob.clearLat + 0.35) {
        if ((ob.v < target - 0.8 || ob.isBlock) && ob.ds < leadBlockerDs) {
          leadBlocker = ob;
          leadBlockerDs = ob.ds;
        }
      }

      // Straight-line slipstream / drafting opportunity (6..30 m ahead)
      if (!isCruise && !ob.isBlock && localCurv < 0.004 && ob.ds >= 6 && ob.ds <= 30 && ob.v > 12 && latGap < 2.8) {
        if (ob.ds < draftDs) {
          draftTarget = ob;
          draftDs = ob.ds;
        }
      }

      // Faster challenger closing from behind (-18..-5 m) for clean inside defense
      if (!isCruise && !ob.isBlock && ob.ds >= -18 && ob.ds <= -5 && ob.v > c.v + 1.5 && latGap < 3.6) {
        if (!rearThreat || ob.ds > rearThreat.ds) rearThreat = ob;
      }
    }

    const isTop2 = carsAhead <= 1; // P1 (0 ahead) or P2 (1 ahead)
    if (!isCruise && !hardHazardAhead && !anyAlongside) {
      if (
        isTop2
        && rearThreat
        && c.defendHoldT <= 0
        && c.defendCdT <= 0
        && (c.aggression >= 0.45 || diff.overtakeBoldness >= 0.6)
      ) {
        const kApproach = this.lane.signedCurv(c.s, 20, 65);
        const kApex = this.lane.signedCurv(c.s, -4, 22);
        if (Math.abs(kApproach) > 0.0045 || Math.abs(kApex) > 0.0045) {
          // ONE clean defensive move toward the inside of the upcoming corner, leaving >= 2.7 m on the outside
          const turnSign = Math.sign(Math.abs(kApex) > Math.abs(kApproach) ? kApex : kApproach);
          if (turnSign > 0) {
            c.defendLat = Math.max(-room.left + 2.7, Math.min(room.right - 0.35, room.right * 0.65));
          } else {
            c.defendLat = Math.min(room.right - 2.7, Math.max(-room.left + 0.35, -room.left * 0.65));
          }
          c.defendHoldT = 2.1;
          c.defendCdT = 7.0;
        }
      }

      if (c.defendHoldT > 0) {
        desiredLat = c.defendLat;
      } else if (leadBlocker && leadBlockerDs > 3 && leadBlockerDs < 22 && Math.abs(this.lane.signedCurv(c.s, 14, 52)) > 0.0055) {
        // PR-P27 Over-Under Switchback: if defender blocks the inside approaching a corner, swing wide for stronger apex exit
        const kTurn = this.lane.signedCurv(c.s, 14, 52);
        const insideSign = Math.sign(kTurn);
        if (leadBlocker.lat * insideSign > 0.55) {
          desiredLat = -insideSign * Math.min(2.5, (insideSign > 0 ? room.left : room.right) - 0.8);
        }
      } else if (draftTarget && draftDs > 12 && !leadBlocker) {
        // Tuck cleanly into the slipstream on a straight before pulling out to pass
        desiredLat = draftTarget.lat;
      } else {
        // Open Grid Neural Driver apex & racecraft refinement on Pro/Alien difficulties
        const nb = this.evalNeuralBoost(
          c,
          target,
          room,
          leadBlocker ? leadBlockerDs : 60,
          leadBlocker ? leadBlocker.lat - c.lat : 0,
          !!leadBlocker,
        );
        desiredLat += nb.latNudge;
      }
    } else {
      this.neuralBoost.speedMul = 1;
      this.neuralBoost.accelMul = 1;
      this.neuralBoost.latNudge = 0;
    }

    desiredLat = Math.max(-room.left, Math.min(room.right, desiredLat));

    // --- 4. Run C2-Continuous Quintic Frenet Planner at 25 Hz & smoothly interpolate lateral kinematics ---
    if (c.frenetTimer >= FRENET_REPLAN_DT) {
      c.frenetStartDot = c.latDot;
      c.frenetStartDdot = c.latDdot;
      const fi = this.frenetInput;
      fi.d0 = c.lat;
      fi.dDot0 = c.latDot;
      fi.dDdot0 = c.latDdot;
      fi.egoV = c.v;
      fi.desiredLat = desiredLat;
      fi.minLat = -room.left;
      fi.maxLat = room.right;
      fi.prevSide = c.overtakeSide;
      fi.boldness = isCruise ? 0.3 : Math.max(0, Math.min(1, 0.4 * c.overtakeBoldness + 0.6 * diff.overtakeBoldness));
      fi.nonRammingPlayer = false;
      fi.obstacles = obs;
      fi.obstacleCount = obsCount;
      this.frenet.plan(fi, FRENET_REPLAN_DT, c.frenetOut);
      c.latTarget = c.frenetOut.targetLat;
      c.frenetTimer = 0;

      if (c.frenetOut.chosenSide !== 0) {
        c.overtakeSide = c.frenetOut.chosenSide;
        c.overtakeHoldT = 1.6;
      } else if (c.overtakeHoldT <= 0) {
        c.overtakeSide = 0;
      }
    }

    c.frenetTimer += dt;
    const u = Math.min(1, c.frenetTimer / FRENET_REPLAN_DT);
    c.latDot = c.frenetStartDot + (c.frenetOut.nextDot - c.frenetStartDot) * u;
    c.latDdot = c.frenetStartDdot + (c.frenetOut.nextDdot - c.frenetStartDdot) * u;

    // Live racecraft state label (for telemetry / debugging)
    if (hardHazardAhead) {
      c.state = 'avoid';
    } else if (c.overtakeSide !== 0 && leadBlocker) {
      c.state = 'overtake';
    } else if (!isCruise && c.defendHoldT > 0 && !anyAlongside) {
      c.state = 'defend';
    } else if (!isCruise && draftTarget && draftDs > 12 && !anyAlongside) {
      c.state = 'draft';
    } else {
      c.state = 'race';
    }

    // Active slipstream tow bonus (+3.5% acceleration) when tucked 6..30 m behind a car on a straight
    return !!(draftTarget && Math.abs(c.lat - draftTarget.lat) < 1.85 && localCurv < 0.004);
  }

  /** One physics tick (before world.step()). player = the player's chassis position. */
  tick(dt: number, player: { x: number; y: number; z: number }, extraObstacles?: readonly RoadObstacle[]) {
    if (this.mode === 'off') return;
    const safeDt = Math.max(1e-4, Math.min(0.05, dt));
    this.simTime += safeDt;
    this.playerV = this.player.lengthSq() === 0 ? 0 : Math.hypot(player.x - this.player.x, player.z - this.player.z) / safeDt;
    this.player.set(player.x, player.y, player.z);
    this.playerS = this.sOf(player, this.playerS);
    const playerLat = this.latOf(this.player, this.playerS);
    const nCars = this.cars.length;

    // Adaptive difficulty: sample median signed player lead vs active non-wrecked rivals (zero fake rubber-banding)
    if (this.mode === 'race' && !this.held && this.adaptiveDifficulty && this.player.lengthSq() > 0.01) {
      const leads = this.leadScratch;
      let lc = 0;
      for (let k = 0; k < nCars; k++) {
        const rc = this.cars[k];
        if (!rc.body.isEnabled() || rc.parked || rc.wrecked || rc.pos.y < -100) continue;
        leads[lc++] = this.arcDelta(rc.s, this.playerS);
      }
      if (lc > 0) {
        for (let a = 1; a < lc; a++) {
          const v = leads[a];
          let b = a - 1;
          while (b >= 0 && leads[b] > v) {
            leads[b + 1] = leads[b];
            b--;
          }
          leads[b + 1] = v;
        }
        const mid = lc >> 1;
        const playerLeadM = lc % 2 === 1 ? leads[mid] : 0.5 * (leads[mid - 1] + leads[mid]);
        if (this.adaptive.sample(safeDt, playerLeadM)) {
          this.diffProfile = difficultyProfile(this.adaptive.effectivePct);
          this.rebuildSpeedProfiles();
        }
      }
    }

    for (let carIdx = 0; carIdx < nCars; carIdx++) {
      const c = this.cars[carIdx];
      if (!c.body.isEnabled()) continue;

      // Read REAL dynamic Rapier rigid body state from the previous world.step()!
      const bp = c.body.translation();
      const br = c.body.rotation();
      const bv = c.body.linvel();
      const bw = c.body.angvel();
      c.prevPos.copy(c.pos);
      c.prevQuat.copy(c.quat);
      c.pos.set(bp.x, bp.y, bp.z);
      c.quat.set(br.x, br.y, br.z, br.w);
      c.y = bp.y - c.core.info.cgHeight;

      // Project real dynamic position onto route lane (sensor/planner only — NEVER teleports the car!)
      c.s = this.sOf(c.pos, c.s);
      c.lat = this.latOf(c.pos, c.s);
      const laneIdx = this.lane.idx(c.s);
      const laneRight = this.lane.right[laneIdx];
      c.v = Math.hypot(bv.x, bv.z);
      c.latV = bv.x * laneRight.x + bv.z * laneRight.z;
      c.yawRate = bw.y;
      const roadYaw = Math.atan2(laneRight.z, -laneRight.x);
      const carYaw = Math.atan2(2 * (br.w * br.y + br.x * br.z), 1 - 2 * (br.y * br.y + br.x * br.x));
      let dyaw = roadYaw - carYaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      c.yawOff = dyaw;

      // Poll real C++20 rs_core Damage at ~50 Hz (zero discrepancy with player!)
      if (++c.damageTick % 8 === 0) {
        const d = c.core.damage();
        c.lastDamage = d;
        c.dmg = d.severity;
        const wasWrecked = c.wrecked;
        c.wrecked = d.totaled;
        if (d.totaled && !wasWrecked) this.onWreck(c.name);
      }

      // Headlight beam intensity: fades near player & past 90 m, AND multiplies by exact-parity coreHeadlightFactor
      if (c.light) {
        const dp2 = (c.pos.x - player.x) ** 2 + (c.pos.z - player.z) ** 2;
        const hlFactor = c.damageRig.coreHeadlightFactor();
        if (dp2 > 90 * 90 || hlFactor <= 0) {
          c.light.intensity = 0;
        } else {
          const fw = this.a.set(0, 0, 1).applyQuaternion(c.quat);
          const lx = c.pos.x + fw.x * 6.5 - player.x, lz = c.pos.z + fw.z * 6.5 - player.z;
          const k = Math.min(1, Math.max(0, (Math.hypot(lx, lz) - 2.5) / 4.5));
          const farFade = dp2 > 70 * 70 ? Math.max(0, (90 - Math.sqrt(dp2)) / 20) : 1;
          c.light.intensity = AI_BEAM * k * k * (3 - 2 * k) * farFade * hlFactor;
        }
      }

      const isDragOpponent = this.mode === 'cruise' && carIdx === this.dragCarIdx;
      const holdBrake = this.held || (isDragOpponent && this.dragHeld) || c.parked;
      const driven = !holdBrake && !c.wrecked;

      let targetSpeed = driven ? c.vprof[(laneIdx + 1) % this.lane.n] : 0;
      const isCruise = this.mode === 'cruise' && !isDragOpponent;
      if (isCruise) {
        const cruiseV = 13.5 + (carIdx % 3) * 2.4;
        const distPlayer = Math.hypot(c.pos.x - player.x, c.pos.z - player.z);
        const sideBySide = distPlayer < 14 && this.playerV < 6.5;
        targetSpeed = driven ? (sideBySide ? 0 : Math.min(targetSpeed, cruiseV)) : 0;
      } else if (this.mode === 'race' && driven) {
        if (c.mistakeTimer > 0) c.mistakeTimer = Math.max(0, c.mistakeTimer - safeDt);
        if (c.mistakeCd > 0) c.mistakeCd = Math.max(0, c.mistakeCd - safeDt);
        if (
          this.diffProfile.mistakeRate > 0
          && c.mistakeTimer <= 0
          && c.mistakeCd <= 0
          && this.player.lengthSq() > 0.01
        ) {
          const pGap = Math.abs(this.arcDelta(c.s, this.playerS));
          if (pGap < 14 && this.lane.curv[laneIdx] > 0.008 && Math.random() < this.diffProfile.mistakeRate * safeDt) {
            c.mistakeTimer = 0.7;
            c.mistakeCd = 6.0;
            const sCurv = this.lane.signedCurv(c.s, -4, 22);
            c.mistakeSign = sCurv >= 0 ? -1 : 1;
          }
        }
        if (c.mistakeTimer > 0) {
          targetSpeed *= 0.94;
        }
        // PR-P27 Lap-1 Turn-1 Funnel Caution: smooth braking margin in dense packs during opening 12 s to eliminate T1 pileups
        if (this.simTime < 12.0 && this.lane.curv[laneIdx] > 0.006 && c.v > 14) {
          let closePack = 0;
          for (let k = 0; k < this.cars.length; k++) {
            if (k === carIdx) continue;
            const oc = this.cars[k];
            if (!oc.wrecked && Math.abs(this.arcDelta(c.s, oc.s)) < 18) closePack++;
          }
          if (closePack >= 2) targetSpeed *= 0.91;
        }
      }

      const room = this.lane.roomInto(c.s, this.roomScratch);
      this.neuralBoost.speedMul = 1;
      this.neuralBoost.accelMul = 1;
      this.neuralBoost.latNudge = 0;
      if (driven) {
        this.planFrenetLane(c, carIdx, laneIdx, safeDt, targetSpeed, room, isCruise, playerLat, extraObstacles);
        if (!isCruise) targetSpeed *= this.neuralBoost.speedMul;
        if (c.frenetOut.blockedSpeedCap < Infinity) {
          targetSpeed = Math.min(targetSpeed, c.frenetOut.blockedSpeedCap);
        }
      } else {
        c.latTarget = Math.max(-room.left, Math.min(room.right, c.lat));
        c.latDot = c.latDdot = c.frenetStartDot = c.frenetStartDdot = 0;
        c.frenetTimer = FRENET_REPLAN_DT;
        c.frenetOut.blockedSpeedCap = Infinity;
      }

      // Pure-pursuit world aim point along the Frenet-planned lane at speed-adaptive lookahead
      const lookAhead = Math.max(6.5, Math.min(26, 6.0 + c.v * 0.42));
      const aimLat = Math.max(-room.left + 0.4, Math.min(room.right - 0.4, c.latTarget));
      this.lane.at(this.lane.wrap(c.s + lookAhead), aimLat, this.aimScratch);

      const ct = this.ctrlTargetScratch;
      ct.aimX = this.aimScratch.x;
      ct.aimZ = this.aimScratch.z;
      ct.targetSpeed = targetSpeed;
      ct.wheelbaseM = c.wheelbaseM;
      ct.maxSteerRad = c.maxSteerRad;
      ct.holdBrake = holdBrake;
      ct.wrecked = c.wrecked;
      ct.maxThrottle = isCruise ? 0.65 : Math.max(0.55, Math.min(1.0, this.diffProfile.accelUtil));
      ct.wallEscapeSign = c.lat > 0 ? 1 : -1; // steer away from whichever road edge is closer

      const res = computeVehicleControls(c.carBody, c.driver, ct, safeDt, this.ctrlResScratch);
      c.carBody.tick(c.driver.raw, AI_VEHICLE_ASSISTS);

      // Only if rolled upside-down or completely wedged for > 4.5s (and NOT totaled), gently right onto road keeping all damage!
      if (res.needsRecovery && !c.wrecked) {
        const recoverPos = this.a;
        this.lane.at(c.s, Math.max(-room.left + 1.0, Math.min(room.right - 1.0, c.lat * 0.5)), recoverPos);
        recoverPos.y = this.ground(recoverPos.x, recoverPos.z, recoverPos.y + 15) ?? recoverPos.y;
        const rYaw = this.roadYawAt(c.s, 0);
        this.placeDynamicCar(c, recoverPos, rYaw, 0, true);
        resetAiDriverState(c.driver);
      }
    }
  }

  /** a rival has just been wrecked (HUD / audio hook) */
  onWreck: (name: string) => void = () => {};

  /**
   * No-op retained for call-site compatibility: AI rivals are now REAL dynamic Rapier CarBody rigid bodies,
   * so Rapier natively solves 1:1 Newton's-3rd-law collisions with the player, walls, cops, traffic, and each other!
   */
  afterStep(_playerCollider: RAPIER.Collider, _playerBody: RAPIER.RigidBody, _preV: THREE.Vector3, _preW: THREE.Vector3): boolean {
    return false;
  }

  private latOf(p: { x: number; z: number }, s: number) {
    const c = this.lane.at(s, 0, this.b), i = this.lane.idx(s);
    return (p.x - c.x) * this.lane.right[i].x + (p.z - c.z) * this.lane.right[i].z;
  }

  /** Draw between the last two ticks (alpha as for the player's car), animate real 4-wheel suspension/steering, and sync C++ damage VFX. */
  update(alpha: number, camera: THREE.Camera, frameDt?: number) {
    if (this.mode === 'off') return;
    let fdt: number;
    if (frameDt !== undefined && Number.isFinite(frameDt)) {
      fdt = Math.min(0.05, Math.max(0, frameDt));
    } else {
      const now = performance.now();
      fdt = this.lastUpdateMs > 0 ? Math.min(0.05, Math.max(0.001, (now - this.lastUpdateMs) * 0.001)) : 1 / 60;
      this.lastUpdateMs = now;
    }

    for (const c of this.cars) {
      if (!c.body.isEnabled()) continue;
      c.root.position.lerpVectors(c.prevPos, c.pos, alpha);
      c.root.quaternion.slerpQuaternions(c.prevQuat, c.quat, alpha);
      // hide the model in the fog (lights stay: changing the light set recompiles materials)
      const d2 = c.root.position.distanceToSquared(camera.position);
      const vis = d2 < 210 * 210;
      c.model.visible = vis;
      if (!vis) continue;

      // Sync exact C++20 rs_core damage -> GPU vertex dents, sparks, hood smoke, engine fire, and detached wheels!
      const d = c.lastDamage;
      if (d) {
        c.root.updateMatrixWorld();
        c.damageRig.syncCoreDamage(d, fdt, c.cg, c.model, c.root, this.damageVfx);
        for (let wi = 0; wi < c.wheels.length && wi < 4; wi++) {
          if (d.wheelDetached[wi] && !c.wheels[wi].off) {
            c.wheels[wi].off = true;
            c.wheels[wi].node.visible = false;
          }
        }
      }

      // Only cars inside headlight shadow range (< 44 m) cast shadows
      const castSh = d2 < 44 * 44;
      if (c.shadow) c.shadow.visible = d2 < 95 * 95;
      if ((c as AiCar & { shOn?: boolean }).shOn !== castSh) {
        (c as AiCar & { shOn?: boolean }).shOn = castSh;
        c.model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          if (castSh) { if (m.userData.wasCaster) m.castShadow = true; }
          else if (m.castShadow) { m.userData.wasCaster = true; m.castShadow = false; }
        });
      }
      const near = d2 < (c.detailOn ? DETAIL_M + 4 : DETAIL_M) ** 2;   // hysteresis: no flicker at the edge
      if (near !== c.detailOn) { c.detailOn = near; for (const o of c.detail) o.visible = near; }

      // Real 4-wheel steering, spin, and suspension heave directly from rs_core output (exact same math as CarVisual!)
      const out = c.carBody.out;
      const outValid = out[OUT.wheel(0)] !== 0 || out[OUT.wheel(0) + 1] !== 0 || out[OUT.wheel(0) + 2] !== 0;
      if (outValid && c.wheels.length) {
        this.wheelInv.compose(c.pos, c.quat, ONE).invert();
        for (let wi = 0; wi < c.wheels.length && wi < 4; wi++) {
          const w = c.wheels[wi];
          if (w.off) continue;
          const o = OUT.wheel(wi);
          this.wheelCentre.set(out[o], out[o + 1], out[o + 2]).applyMatrix4(this.wheelInv).add(c.cg);
          w.node.position.set(
            w.restPos.x,
            THREE.MathUtils.clamp(this.wheelCentre.y, w.restPos.y - 0.075, w.restPos.y + 0.062),
            w.restPos.z,
          );
          const steer = THREE.MathUtils.clamp(out[o + 3], -0.62, 0.62);
          const omega = out[o + 10];
          w.spin = (w.spin + omega * fdt) % (Math.PI * 2);
          this.qa.setFromAxisAngle(Y, steer);
          this.qb.setFromAxisAngle(X, w.spin);
          w.node.quaternion.copy(this.qa).multiply(this.qb).multiply(w.rest);
        }
      }
    }
    this.damageVfx?.update(fdt);
  }
}
