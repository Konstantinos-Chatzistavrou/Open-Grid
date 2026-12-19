// Apache-2.0 — Realistic Player-Equal Tactical Police Interceptor Pursuit AI (OpenGrid).
//
// Features:
//   1. Rare roadside GATSO speed cameras (~20 s realistic dispatch delay) + proactive patrol sightings.
//   2. 4-Unit Black & White Interceptor Squad running the EXACT SAME C++20 rs_core Pacejka tyre /
//      4-wheel suspension / drivetrain / aero / rs::DamageModel physics + real dynamic Rapier CarBody
//      as the player car (stepped at 400 Hz inside the physics loop — ZERO kinematic rails, ZERO teleporting!).
//   3. Dynamic Roadblock Cruisers (real 1,690 kg dynamic Rapier rigid bodies with parked handbrake friction
//      and exact-parity CoreDamageSim — slamming a roadblock genuinely blasts/spins/crushes the cruiser!).
//   4. Minimum-Curvature Optimal Racing Line + C2-Continuous Frenet Quintic Trajectory Planner (aiPlanner.ts)
//      feeding closed-loop pure-pursuit pedal/steering control (aiDriver.ts) — if cops overcook a corner
//      or get PIT-maneuvered, they genuinely slide, spin out, slam walls/poles/traffic, dent, smoke, burn,
//      and get disabled on the exact same rules as the player!
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Lane } from './ai';
import {
  computeMinCurvatureLine,
  FrenetPlanner,
  type FrenetObstacle,
  type FrenetPlanResult,
  type OptimalRacingLine,
} from './aiPlanner';
import { CoreCar, type Damage } from './physics/core';
import { CarBody, GROUP_CAR, GROUP_VIEW, type CarShape, type PhysicsWorld } from './physics/world';
import {
  AI_VEHICLE_ASSISTS,
  computeVehicleControls,
  createAiDriverState,
  resetAiDriverState,
  type AiDriverState,
  type DriverControlResult,
  type DriverTarget,
} from './physics/aiDriver';
import {
  buildPoliceInterceptor,
  updatePoliceLights,
  type PoliceLightRig,
} from './scene/policeCar';
import {
  CoreDamageSim,
  SharedDamageVfx,
  VehicleDamageRig,
  type RoadObstacle,
} from './vehicleDamage';

const ESCAPE_GAP = 265;        // m of clear road required before entering EVADING cooldown
const ESCAPE_HOLD_FAR = 3.5;   // s continuously > 265 m before entering EVADING
const EVADE_HOLD = 14.0;       // s in EVADING cooldown to completely shake the squad
const EVADE_REACQUIRE = 165;   // m within which any unit immediately re-engages during EVADING
const BUST_GAP = 9.5;          // m proximity required to pin & bust
const BUST_SLOW = 15;          // km/h under which a pinned car counts toward busted
const BUST_HOLD = 4.2;         // s pinned before busted
const GIVE_UP = 240;           // s max chase if player stays fast and un-busted
const LOS_HOLD = 5.0;          // s out of sight behind buildings/corners to enter EVADING cooldown
const VISUAL_RANGE_M = 215;    // m maximum visual tracking distance (cops don't know where the race goes beyond sight)
const ROADBLOCK_AHEAD_MIN = 230;
const ROADBLOCK_AHEAD_SPAN = 160;
const CAM_SPACING_M = 2400;    // m between rare roadside speed cameras (1..3 per city)
const CAM_OVER_MARGIN = 18;    // km/h grace margin above posted limit before camera flashes
const CAM_COOLDOWN_S = 55;     // s cooldown per camera so it never spams
const DISPATCH_DELAY_S = 20.0; // s realistic police response delay after speed camera alerts dispatch
const SOUND_SPEED = 340;       // m/s for acoustic Doppler calculation
const COP_MASS_KG = 1690;      // heavy-duty V8 police interceptor mass (matches Falcorn Hellhound SC)
const PLAYER_SAFE_LAT = 2.75;  // m minimum lateral clearance alongside the player (strict non-ramming bubble)
const FALLBACK_PLAYER_MAX_MS = 295 / 3.6;
const COP_SHAPE: CarShape = {
  boxSize: [1.96, 1.06, 4.72],
  boxCentre: [0, 0.72, 0],
  endLift: 0.14,
  endLiftStart: 1.55,
};

export interface SpeedCamera {
  id: number;
  name: string;
  s: number;
  limitKmh: number;
  world: THREE.Vector3;
  yaw: number;
  cooldown: number;
  flashTimer: number;
  mesh: THREE.Group | null;
  flashMat: THREE.MeshBasicMaterial | null;
}

export interface NextCameraInfo {
  id: number;
  name: string;
  limitKmh: number;
  distM: number;
}

export interface RoadblockRerouteInfo {
  active: boolean;
  /** 'forming' = assembling ahead; 'punch' = top-3 lead pack too close, must thread gap; 'rerouted' = GPS bypass active */
  phase: 'forming' | 'punch' | 'rerouted';
  blockX: number;
  blockZ: number;
  distM: number;
  bypassSide: -1 | 1;
  /** Game-frame (x, y = -z) bypass polyline curving around the roadblock for GPS drawing. */
  detourPts: { x: number; y: number }[];
}

export interface SirenState {
  proximity: number;
  dopplerRatio: number;
  pan: number;
  aggressive: boolean;
  hornPulse: number;
}

export interface CopHooks {
  /** Player was pinned and busted. */
  bust(): void;
  /** Player broke away from the pursuit squad (or disabled all active units). */
  escaped(): void;
  /** Gentle low-speed contact bump if a cruiser physically catches alongside at low speed (intensity <= 0.14, never wrecks). */
  onPitNudge?(latSign: number, intensity: number): void;
  /** Tactical alert for HUD banner. */
  onAlert?(msg: string): void;
  /** Roadside speed camera caught the player speeding! */
  onCameraFlash?(cam: SpeedCamera, speedKmh: number, overKmh: number): void;
  /** Police dispatch / patrol unit scanner radio transmission. */
  onRadio?(unit: string, text: string, speak?: boolean, clipId?: string): void;
  /** Street radio / GPS reroute announcement on the racers' underground channel (146.52 MHz). */
  onStreetRadio?(callsign: string, text: string, clipId?: string): void;
  /** A pursuing police interceptor suffered heavy crash damage and was disabled/totaled. */
  onUnitDisabled?(callsign: string): void;
}

type UnitRole = 'escort' | 'intercept' | 'box' | 'backup';

export type CopTactic =
  | 'PURSUIT'
  | 'PULL OVER'
  | 'BOX IN'
  | 'ROADBLOCK AHEAD'
  | 'SEARCHING'
  | 'EVADING'
  | 'DISPATCHED';

interface PatrolUnit {
  unitNumber: string;
  callsign: string;
  s: number;
  lat: number;
  latDot: number;
  latDdot: number;
  speed: number;
  side: 1 | -1;
  role: UnitRole;
  world: THREE.Vector3;
  prevWorld: THREE.Vector3;
  quat: THREE.Quaternion;
  prevQuat: THREE.Quaternion;
  velX: number;
  velZ: number;
  yaw: number;
  /** Parent group positioned at CG (matches dynamic CarBody pose 1:1). */
  root: THREE.Group | null;
  /** Built police interceptor model child offset by (0, -cgHeight, 0) inside root. */
  model: THREE.Object3D | null;
  cg: THREE.Vector3;
  lights: PoliceLightRig | null;
  /** Real C++20 rs_core WASM vehicle + dynamic Rapier rigid body (100% equal to player!). */
  core: CoreCar | null;
  carBody: CarBody | null;
  body: RAPIER.RigidBody | null;
  collider: RAPIER.Collider | null;
  driver: AiDriverState;
  aimX: number;
  aimZ: number;
  targetSpeed: number;
  active: boolean;
  lastDamage: Damage | null;
  damageTick: number;
  damageRig: VehicleDamageRig | null;
  wrecked: boolean;
  overtakeSide: -1 | 0 | 1;
  overtakeHoldT: number;
}

interface Roadblock {
  active: boolean;
  s: number;
  world: THREE.Vector3;
  group: THREE.Group;
  bodies: RAPIER.RigidBody[];
  colliders: RAPIER.Collider[];
  /** World-space CG groups for the 2 dynamic roadblock cruisers (move/spin freely when slammed!). */
  carCgRoots: THREE.Group[];
  carRoots: THREE.Object3D[];
  carWorlds: THREE.Vector3[];
  carPrevWorlds: THREE.Vector3[];
  carQuats: THREE.Quaternion[];
  carPrevQuats: THREE.Quaternion[];
  carPrevVel: THREE.Vector3[];
  carHasPrevVel: boolean[];
  carYaws: number[];
  carLats: number[];
  cgHeight: number;
  damageSims: CoreDamageSim[];
  damageRigs: VehicleDamageRig[];
  lights: PoliceLightRig[];
  announced: boolean;
  bypassSide: -1 | 1;
  phase: 'forming' | 'punch' | 'rerouted';
  rerouteTimer: number;
  rerouteAnnounced: boolean;
  distM: number;
  detourPts: { x: number; y: number }[];
  chevrons: THREE.Group;
}

const ROADBLOCK_LAYOUTS = [
  { x: -4.1, z: 0, yaw: Math.PI * 0.42, num: '21' },
  { x: 4.1, z: 0.4, yaw: -Math.PI * 0.42, num: '22' },
] as const;

export class Cops {
  active = false;
  heat = 1;
  /** Closest active unit arc length (backwards-compatible telemetry). */
  s = 0;
  speed = 0;
  /** Closest active unit world position (used for LOS and audio). */
  readonly world = new THREE.Vector3();
  /** Lead unit visual root (kept compatible with existing setup). */
  root: THREE.Object3D | null = null;
  /** Current tactical state label for HUD. */
  tactic: CopTactic = 'PURSUIT';
  /** Roadside speed cameras placed along the active city route. */
  cameras: SpeedCamera[] = [];
  /** Nearest upcoming speed camera within 240 m (for HUD speed limit indicator). */
  nextCamera: NextCameraInfo | null = null;

  private units: PatrolUnit[] = [];
  private roadblock: Roadblock | null = null;
  private camGroup: THREE.Group | null = null;
  private scene: THREE.Scene | null = null;
  private pw: PhysicsWorld | null = null;
  private proto: THREE.Object3D | null = null;
  private vfx: SharedDamageVfx | null = null;

  private minDist = 999;
  private far = 0;
  private slow = 0;
  private evadeTimer = 0;
  private evading = false;
  private t = 0;
  private blind = 0;
  private pullOverRadioCd = 3.5;
  private pullOverOrderIdx = 0;
  private roadblockCd = 15.0;
  private dispatchDelay = 0;
  private dispatchHeat = 1;
  private dispatchCamId = 0;
  private lastKnownS = 0;
  private lastKnownLat = 0;
  private visualLocked = false;
  private recklessTimer = 0;
  private lastPlayerSpeedMs = 36;
  private lastCopTopSpeedMs = FALLBACK_PLAYER_MAX_MS * 0.90;
  private lastPullingAwayRadio = 0;
  private hornPulse = 0;
  private hornCd = 0;
  private prevPlayerPos = new THREE.Vector3();
  private hasPrevPlayer = false;
  private smoothDoppler = 1.0;
  private smoothPan = 0;
  private sirenSnapshot: SirenState = {
    proximity: 0,
    dopplerRatio: 1.0,
    pan: 0,
    aggressive: false,
    hornPulse: 0,
  };
  private policeWheelbaseM = 2.65;
  private policeMaxSteerRad = (32 * Math.PI) / 180;
  private tmpQuat = new THREE.Quaternion();
  private tmpInvQ = new THREE.Quaternion();
  private tmpVec = new THREE.Vector3();
  private tmpVec2 = new THREE.Vector3();
  private upAxis = new THREE.Vector3(0, 1, 0);
  private rayOrigin = { x: 0, y: 0, z: 0 };
  private groundRay = new RAPIER.Ray(this.rayOrigin, { x: 0, y: -1, z: 0 });
  private ctrlTargetScratch: DriverTarget = {
    aimX: 0,
    aimZ: 0,
    targetSpeed: 0,
    wheelbaseM: 2.65,
    maxSteerRad: (32 * Math.PI) / 180,
    holdBrake: false,
    wrecked: false,
    maxThrottle: 1,
    wallEscapeSign: 1,
  };
  private ctrlResScratch: DriverControlResult = { needsRecovery: false, forwardSpeed: 0, groundSpeed: 0 };
  private roomScratch = { left: 0, right: 0 };
  private obstaclesBuf: RoadObstacle[] = [];
  private optLine: OptimalRacingLine;
  private frenet = new FrenetPlanner();
  private frenetObsBuf: FrenetObstacle[] = [];
  private frenetOut: FrenetPlanResult = {
    targetLat: 0,
    nextLat: 0,
    nextDot: 0,
    nextDdot: 0,
    horizonT: 1.35,
    chosenSide: 0,
    blockedSpeedCap: Infinity,
  };

  constructor(private lane: Lane, private hooks: CopHooks) {
    this.optLine = computeMinCurvatureLine(this.lane);
    this.units = [
      this.makeUnit('04', 'UNIT-04', 1.2, 1, 'escort'),
      this.makeUnit('07', 'UNIT-07', -1.8, -1, 'intercept'),
      this.makeUnit('11', 'UNIT-11', -2.4, -1, 'box'),
      this.makeUnit('15', 'UNIT-15', 2.4, 1, 'backup'),
    ];
    this.buildCameraData();
  }

  private makeUnit(unitNumber: string, callsign: string, lat: number, side: 1 | -1, role: UnitRole): PatrolUnit {
    return {
      unitNumber,
      callsign,
      s: 0,
      lat,
      latDot: 0,
      latDdot: 0,
      speed: 0,
      side,
      role,
      world: new THREE.Vector3(),
      prevWorld: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
      prevQuat: new THREE.Quaternion(),
      velX: 0,
      velZ: 0,
      yaw: 0,
      root: null,
      model: null,
      cg: new THREE.Vector3(0, 0.47, 0),
      lights: null,
      core: null,
      carBody: null,
      body: null,
      collider: null,
      driver: createAiDriverState(),
      aimX: 0,
      aimZ: 0,
      targetSpeed: 0,
      active: false,
      lastDamage: null,
      damageTick: 0,
      damageRig: null,
      wrecked: false,
      overtakeSide: 0,
      overtakeHoldT: 0,
    };
  }

  private resetUnitState(u: PatrolUnit) {
    u.core?.repair();
    u.lastDamage = null;
    u.damageRig?.clear();
    resetAiDriverState(u.driver);
    u.latDot = 0;
    u.latDdot = 0;
    u.wrecked = false;
    u.overtakeSide = 0;
    u.overtakeHoldT = 0;
  }

  /** Sync live weather road water film (mm) to every Police Interceptor's rs_core tyre/aquaplaning model. */
  setRoadWater(mm: number) {
    for (const u of this.units) u.core?.setRoadWater(mm);
  }

  /** Sync live ISA atmosphere & track temperature to every Police Interceptor's rs_core engine & tyre thermal model. */
  setAtmosphere(airC: number, trackC: number, altitudeM = 15, humidity = 0.5) {
    for (const u of this.units) u.core?.setAtmosphere(airC, trackC, altitudeM, humidity);
  }

  /** Sync live street surface class & rain rate to every Police Interceptor's rs_core street-surface solver. */
  setStreetSurface(roadClass = 1, rainMmPerHr = 0, enableMicro = true) {
    for (const u of this.units) u.core?.setStreetSurface(roadClass, rainMmPerHr, enableMicro);
  }

  /** Feed nearby vehicles into every active Police Interceptor's C++20 3D aero wake solver (slipstream & dirty air parity). */
  setAeroTraffic(
    allCars: ReadonlyArray<{ px: number; py: number; pz: number; vx: number; vy: number; vz: number; fx: number; fy: number; fz: number }>,
    simTimeS: number,
  ) {
    if (!this.active) return;
    for (const u of this.units) {
      if (!u.active || !u.core || !u.body?.isEnabled()) continue;
      const nearby: typeof allCars[number][] = [];
      for (let k = 0; k < allCars.length && nearby.length < 16; k++) {
        const o = allCars[k];
        const dx = o.px - u.world.x, dz = o.pz - u.world.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 2.25 && d2 < 3600) nearby.push(o);
      }
      u.core.setAeroTraffic(nearby, simTimeS);
    }
  }

  /** Append active Police Interceptors to a shared 3D aero-wake list so player & AI cars can draft behind cruisers too! */
  appendAeroSources(
    out: { px: number; py: number; pz: number; vx: number; vy: number; vz: number; fx: number; fy: number; fz: number }[],
  ) {
    if (!this.active) return;
    for (const u of this.units) {
      if (!u.active || !u.body?.isEnabled()) continue;
      const fx = Math.sin(u.yaw), fz = Math.cos(u.yaw);
      out.push({
        px: u.world.x, py: u.world.y, pz: u.world.z,
        vx: u.velX, vy: 0, vz: u.velZ,
        fx, fy: 0, fz,
      });
    }
  }

  /** Static ground height query ignoring all dynamic/kinematic vehicle bodies. */
  private groundAt(x: number, z: number, top: number, len = 60): number | null {
    if (!this.pw) return null;
    this.rayOrigin.x = x;
    this.rayOrigin.y = top;
    this.rayOrigin.z = z;
    const hit = this.pw.world.castRay(
      this.groundRay,
      len,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC,
      GROUP_VIEW,
    );
    return hit ? top - hit.timeOfImpact : null;
  }

  /** Current police interceptor maximum top speed cap in km/h (strictly 90% of player car's top speed). */
  get currentMaxSpeedKmh(): number {
    return this.lastCopTopSpeedMs * 3.6;
  }

  /** Whether dispatch has been alerted by a speed camera and cruisers are inbound. */
  get dispatched() { return this.dispatchDelay > 0; }
  /** Remaining seconds until dispatched units arrive from behind. */
  get dispatchEta() { return Math.max(0, this.dispatchDelay); }
  /** 0..1 progress toward getting busted (only rises when pinned < 15 km/h within 9.5 m). */
  get bustProgress() { return this.active ? Math.min(1, this.slow / BUST_HOLD) : 0; }
  /** 0..1 progress toward shaking off the pursuit during EVADING cooldown. */
  get evadeProgress() { return this.active && this.evading ? Math.min(1, this.evadeTimer / EVADE_HOLD) : 0; }

  /** Deterministically build rare roadside GATSO speed cameras (1..3 per city) with curvature-based speed limits. */
  private buildCameraData() {
    this.cameras = [];
    const L = this.lane.length;
    if (L < 320) return;
    // Rare occurrence: 1 camera on short circuits, 2 on medium cities, at most 3 on long passes (> 7.2 km)
    const count = Math.max(1, Math.min(3, Math.floor(L / CAM_SPACING_M) + (L >= 1800 ? 1 : 0)));
    const step = L / count;
    const nPts = this.lane.n;
    for (let k = 0; k < count; k++) {
      const s = this.lane.wrap(Math.min(L * 0.35, 620) + k * step);
      const ci = this.lane.idx(s);
      const rA = this.lane.right[(ci - 3 + nPts) % nPts];
      const rB = this.lane.right[(ci + 3) % nPts];
      const dAng = Math.acos(Math.max(-1, Math.min(1, rA.x * rB.x + rA.z * rB.z)));
      const curv = dAng / 24;
      const limitKmh = curv > 0.012 ? 60 : curv > 0.0045 ? 80 : 100;
      const room = this.lane.room(s);
      const lat = Math.min(room.right + 1.05, 8.5);
      const world = new THREE.Vector3();
      this.lane.at(s, lat, world);
      const r = this.lane.right[ci];
      const yaw = Math.atan2(r.z, -r.x);
      this.cameras.push({
        id: k + 1,
        name: `CAM #${k + 1}`,
        s,
        limitKmh,
        world,
        yaw,
        cooldown: 0,
        flashTimer: 0,
        mesh: null,
        flashMat: null,
      });
    }
  }

  private buildCameraMeshes() {
    if (!this.scene) return;
    if (this.camGroup) {
      this.camGroup.removeFromParent();
      this.camGroup = null;
    }
    const g = new THREE.Group();
    g.name = 'police_speed_cameras';
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.1, 3.6, 8);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2c3240, metalness: 0.7, roughness: 0.35 });
    const boxGeo = new THREE.BoxGeometry(0.46, 0.56, 0.42);
    const boxMat = new THREE.MeshStandardMaterial({ color: 0x3b4252, metalness: 0.5, roughness: 0.4 });
    const stripeGeo = new THREE.BoxGeometry(0.48, 0.11, 0.44);
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xffb02e });
    const lensGeo = new THREE.SphereGeometry(0.11, 8, 8);

    for (const cam of this.cameras) {
      const unit = new THREE.Group();
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.y = 1.8;
      const box = new THREE.Mesh(boxGeo, boxMat);
      box.position.set(0, 3.45, 0);
      const stripe = new THREE.Mesh(stripeGeo, stripeMat);
      stripe.position.set(0, 3.65, 0);
      const flashMat = new THREE.MeshBasicMaterial({ color: 0xff3b30 });
      const lens = new THREE.Mesh(lensGeo, flashMat);
      lens.position.set(0, 3.42, -0.22);
      unit.add(pole, box, stripe, lens);
      unit.position.copy(cam.world);
      unit.rotation.y = cam.yaw;
      g.add(unit);
      cam.mesh = unit;
      cam.flashMat = flashMat;
    }
    this.scene.add(g);
    this.camGroup = g;
  }

  setCamerasVisible(on: boolean) {
    if (this.camGroup) this.camGroup.visible = on;
  }

  /** Rebind police pursuit path and rebuild roadside speed cameras for a new city. */
  setLane(lane: Lane) {
    this.breakOff();
    this.lane = lane;
    this.optLine = computeMinCurvatureLine(this.lane);
    this.s = 0;
    this.buildCameraData();
    this.buildCameraMeshes();
  }

  /**
   * Build 4 Black & White Police Interceptors (each powered by a real C++20 rs_core WASM CoreCar + dynamic Rapier CarBody!)
   * + 2 dynamic Roadblock Interceptors (real 1,690 kg dynamic Rapier rigid bodies with parked handbrake friction & exact CoreDamageSim).
   */
  setupVisuals(proto: THREE.Object3D, scene: THREE.Scene, pw: PhysicsWorld, policePhys?: any) {
    this.proto = proto;
    this.scene = scene;
    this.pw = pw;
    this.buildCameraMeshes();

    if (this.vfx) {
      this.vfx.smoke.sprite.removeFromParent();
      this.vfx.fire.sprite.removeFromParent();
      this.vfx.sparks.sprite.removeFromParent();
    }
    this.vfx = new SharedDamageVfx(scene);

    const physJson = policePhys ? JSON.stringify(policePhys) : '';
    if (policePhys) {
      this.policeWheelbaseM = Math.max(2.0, Number(policePhys?.chassis?.wheelbase_m) || 2.65);
      this.policeMaxSteerRad = (Math.max(18, Number(policePhys?.front_axle?.max_steer_deg) || 32) * Math.PI) / 180;
    }

    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (u.root) u.root.removeFromParent();
      const built = buildPoliceInterceptor(proto, u.unitNumber, true);
      built.root.name = `cop_model_${i}_${u.unitNumber}`;
      updatePoliceLights(built.lights, 0, false);

      // Mount model under a CG-origin parent group so dynamic CarBody pose maps 1:1 with flush tires
      const cgRoot = new THREE.Group();
      cgRoot.name = `cop_unit_${i}_${u.unitNumber}`;
      cgRoot.visible = false;

      if (!u.carBody && physJson) {
        const core = new CoreCar(physJson);
        const cg = new THREE.Vector3(0, core.info.cgHeight, 0);
        const carBody = new CarBody(pw, core, COP_SHAPE, cg);
        carBody.usePatchRays = false; // 4 wheel rays/unit (exact C++20 Pacejka/suspension/damage, low CPU)
        carBody.body.setTranslation({ x: 0, y: -600 - 10 * i, z: 0 }, true);
        carBody.body.setEnabled(false);
        u.core = core;
        u.carBody = carBody;
        u.body = carBody.body;
        u.collider = carBody.collider;
        u.cg.copy(cg);
      } else if (!u.body) {
        // Fallback dynamic rigid body if policePhys JSON was unavailable
        const cg = new THREE.Vector3(0, 0.47, 0);
        const body = pw.world.createRigidBody(
          RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(0, -600 - 10 * i, 0)
            .setAdditionalMassProperties(COP_MASS_KG, { x: 0, y: 0, z: 0 }, { x: 2100, y: 2350, z: 550 }, { x: 0, y: 0, z: 0, w: 1 })
            .setCcdEnabled(true)
            .setCanSleep(false),
        );
        const collider = pw.world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.98, 0.48, 2.32)
            .setTranslation(0, 0.15, 0)
            .setDensity(0)
            .setFriction(0.35)
            .setRestitution(0.08)
            .setCollisionGroups(GROUP_CAR),
          body,
        );
        body.setEnabled(false);
        u.body = body;
        u.collider = collider;
        u.cg.copy(cg);
      }

      built.root.position.set(0, -u.cg.y, 0);
      cgRoot.add(built.root);
      scene.add(cgRoot);
      u.root = cgRoot;
      u.model = built.root;
      u.lights = built.lights;
      u.damageRig = new VehicleDamageRig(built.root);
      u.damageTick = i;
      this.resetUnitState(u);
      if (i === 0) this.root = cgRoot;
    }

    // Build reusable tactical roadblock (2 REAL dynamic 1,690 kg Police Interceptors + cones + bypass chevrons)
    if (this.roadblock) {
      this.roadblock.group.removeFromParent();
      for (const cgR of this.roadblock.carCgRoots) cgR.removeFromParent();
      for (const b of this.roadblock.bodies) pw.world.removeRigidBody(b);
    }
    const rbGroup = new THREE.Group();
    rbGroup.name = 'cop_roadblock';
    rbGroup.visible = false;
    const rbLights: PoliceLightRig[] = [];
    const rbBodies: RAPIER.RigidBody[] = [];
    const rbColliders: RAPIER.Collider[] = [];
    const rbCarCgRoots: THREE.Group[] = [];
    const rbCarRoots: THREE.Object3D[] = [];
    const rbCarWorlds: THREE.Vector3[] = [];
    const rbCarPrevWorlds: THREE.Vector3[] = [];
    const rbCarQuats: THREE.Quaternion[] = [];
    const rbCarPrevQuats: THREE.Quaternion[] = [];
    const rbCarPrevVel: THREE.Vector3[] = [];
    const rbCarHasPrevVel: boolean[] = [];
    const rbCarYaws: number[] = [];
    const rbCarLats: number[] = [];
    const rbDamageSims: CoreDamageSim[] = [];
    const rbDamageRigs: VehicleDamageRig[] = [];
    const rbCgHeight = 0.47;

    const coneGeo = new THREE.ConeGeometry(0.24, 0.72, 6);
    const coneMat = new THREE.MeshBasicMaterial({ color: 0xff5a1f });

    // Wide 4.6 m skill gap so attentive drivers can thread through cleanly — OR smash right through real dynamic cruisers!
    for (let k = 0; k < ROADBLOCK_LAYOUTS.length; k++) {
      const lay = ROADBLOCK_LAYOUTS[k];
      const built = buildPoliceInterceptor(proto, lay.num, true);
      updatePoliceLights(built.lights, 0, false);

      const cgRoot = new THREE.Group();
      cgRoot.name = `cop_roadblock_car_${lay.num}`;
      cgRoot.visible = false;
      built.root.position.set(0, -rbCgHeight, 0);
      cgRoot.add(built.root);
      scene.add(cgRoot);

      rbLights.push(built.lights);
      rbCarCgRoots.push(cgRoot);
      rbCarRoots.push(built.root);
      rbCarWorlds.push(new THREE.Vector3());
      rbCarPrevWorlds.push(new THREE.Vector3());
      rbCarQuats.push(new THREE.Quaternion());
      rbCarPrevQuats.push(new THREE.Quaternion());
      rbCarPrevVel.push(new THREE.Vector3());
      rbCarHasPrevVel.push(false);
      rbCarYaws.push(lay.yaw);
      rbCarLats.push(lay.x);
      rbDamageSims.push(new CoreDamageSim(COP_MASS_KG));
      rbDamageRigs.push(new VehicleDamageRig(built.root));

      const body = pw.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(0, -640 - k * 10, 0)
          .setAdditionalMassProperties(COP_MASS_KG, { x: 0, y: 0, z: 0 }, { x: 2100, y: 2350, z: 550 }, { x: 0, y: 0, z: 0, w: 1 })
          .setLinearDamping(1.35)
          .setAngularDamping(2.1)
          .setCcdEnabled(true),
      );
      const collider = pw.world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.98, 0.45, 2.3)
          .setTranslation(0, 0.02, 0)
          .setDensity(0)
          .setFriction(0.72) // parked handbrake tire friction on asphalt
          .setRestitution(0.08)
          .setCollisionGroups(GROUP_CAR),
        body,
      );
      body.setEnabled(false);
      rbBodies.push(body);
      rbColliders.push(collider);
    }
    for (const cx of [-6.2, -2.3, 2.3, 6.2]) {
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(cx, 0.36, -1.3);
      rbGroup.add(cone);
    }

    // 3D glowing neon-amber bypass chevron markers showing the GPS reroute side around the roadblock
    const chevrons = new THREE.Group();
    const chevGeo = new THREE.BoxGeometry(0.95, 0.22, 0.22);
    const chevMat = new THREE.MeshBasicMaterial({ color: 0xffb02e });
    for (let k = 0; k < 3; k++) {
      const m = new THREE.Mesh(chevGeo, chevMat);
      m.position.set(0, 1.35, -24 - k * 14);
      m.rotation.y = 0.55;
      chevrons.add(m);
    }
    chevrons.visible = false;
    rbGroup.add(chevrons);

    scene.add(rbGroup);
    this.roadblock = {
      active: false,
      s: 0,
      world: new THREE.Vector3(),
      group: rbGroup,
      bodies: rbBodies,
      colliders: rbColliders,
      carCgRoots: rbCarCgRoots,
      carRoots: rbCarRoots,
      carWorlds: rbCarWorlds,
      carPrevWorlds: rbCarPrevWorlds,
      carQuats: rbCarQuats,
      carPrevQuats: rbCarPrevQuats,
      carPrevVel: rbCarPrevVel,
      carHasPrevVel: rbCarHasPrevVel,
      carYaws: rbCarYaws,
      carLats: rbCarLats,
      cgHeight: rbCgHeight,
      damageSims: rbDamageSims,
      damageRigs: rbDamageRigs,
      lights: rbLights,
      announced: false,
      bypassSide: 1,
      phase: 'forming',
      rerouteTimer: 0,
      rerouteAnnounced: false,
      distM: 0,
      detourPts: [],
      chevrons,
    };
  }

  /** Nearest arc length to a world point around a hint. */
  nearest(pos: THREE.Vector3, hint: number) {
    let best = hint, bestD = Infinity;
    const n = this.lane.n;
    const h = this.lane.idx(hint);
    for (let k = -60; k <= 60; k++) {
      const i = (h + k + n) % n;
      const p = this.lane.pts[i];
      const d = (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2;
      if (d < bestD) { bestD = d; best = i * (this.lane.length / n); }
    }
    return best;
  }

  /** Monitor roadside speed cameras AND proactive patrol sightings; triggers immediate pursuits! */
  updateCameras(dt: number, playerS: number, playerPos: THREE.Vector3, kmh: number, enabled: boolean, heatLevel = 1) {
    this.setCamerasVisible(enabled);
    this.nextCamera = null;
    this.lastPlayerSpeedMs = Math.max(0, kmh / 3.6);

    if (!enabled) {
      this.dispatchDelay = 0;
      this.recklessTimer = 0;
      return;
    }

    // Escalate active pursuit squad if heat rises mid-chase
    if (this.active && heatLevel > this.heat) {
      this.heat = Math.min(5, Math.floor(heatLevel));
      this.activateHeatReinforcements(playerS);
    }

    // Pending realistic ~20s dispatch countdown: cruisers race to the speed-trap sector and arrive from behind
    if (this.dispatchDelay > 0 && !this.active) {
      this.dispatchDelay -= dt;
      if (this.dispatchDelay <= 0) {
        this.dispatchDelay = 0;
        this.spawn(playerS, playerPos, this.dispatchHeat, 'camera');
      }
    }

    // No unfair instant cop pop-ins! Only at high Heat (3+) after 42 s of sustained >195 km/h can a roving unit call dispatch.
    if (!this.active && this.dispatchDelay <= 0) {
      if (heatLevel >= 3 && kmh > 195) {
        this.recklessTimer += dt;
        if (this.recklessTimer >= 42.0) {
          this.recklessTimer = 0;
          this.dispatchDelay = DISPATCH_DELAY_S;
          this.dispatchHeat = Math.max(1, Math.min(5, heatLevel));
          this.dispatchCamId = 0;
          this.lastKnownS = playerS;
          this.tactic = 'DISPATCHED';
          this.hooks.onAlert?.('📻 ROVING PATROL REPORTED HIGH-SPEED SUSPECT · UNITS EN ROUTE (~20s)');
          this.hooks.onRadio?.(
            'DISPATCH',
            'All units, civilian and patrol reports of a high-speed street racer. Responding units converge on last known sector.',
            true,
            'patrol_spotted',
          );
        }
      } else {
        this.recklessTimer = Math.max(0, this.recklessTimer - dt * 0.75);
      }
    } else {
      this.recklessTimer = 0;
    }

    if (!this.cameras.length) return;

    const L = this.lane.length;
    const half = L * 0.5;
    const signedDelta = (a: number, b: number) => {
      const raw = ((a - b) % L + L) % L;
      return raw > half ? raw - L : raw;
    };

    let closestAheadDist = 240;
    for (const cam of this.cameras) {
      if (cam.cooldown > 0) cam.cooldown = Math.max(0, cam.cooldown - dt);
      if (cam.flashTimer > 0) {
        cam.flashTimer = Math.max(0, cam.flashTimer - dt);
        if (cam.flashMat) {
          const bright = cam.flashTimer > 0.35 || (cam.flashTimer > 0.12 && cam.flashTimer < 0.24);
          cam.flashMat.color.setHex(bright ? 0xffffff : 0xff3b30);
        }
      } else if (cam.flashMat) {
        cam.flashMat.color.setHex(0xff3b30);
      }

      const ahead = signedDelta(cam.s, playerS);
      if (ahead > 0 && ahead < closestAheadDist) {
        closestAheadDist = ahead;
        this.nextCamera = { id: cam.id, name: cam.name, limitKmh: cam.limitKmh, distM: Math.round(ahead) };
      }

      // Trigger speed camera when passing within 14 m over limit + grace margin
      if (cam.cooldown <= 0 && Math.abs(ahead) < 14) {
        const dWorld = Math.hypot(cam.world.x - playerPos.x, cam.world.z - playerPos.z);
        if (dWorld < 20 && kmh > cam.limitKmh + CAM_OVER_MARGIN) {
          cam.cooldown = CAM_COOLDOWN_S;
          cam.flashTimer = 0.55;
          const spd = Math.round(kmh);
          const over = spd - cam.limitKmh;
          this.hooks.onCameraFlash?.(cam, spd, over);

          if (!this.active && this.dispatchDelay <= 0) {
            this.dispatchDelay = DISPATCH_DELAY_S;
            this.dispatchHeat = Math.max(1, Math.min(5, heatLevel + (over >= 75 ? 1 : 0)));
            this.dispatchCamId = cam.id;
            this.lastKnownS = cam.s;
            this.tactic = 'DISPATCHED';
            this.hooks.onAlert?.(`📸 ${cam.name} FLASHED (${spd} km/h) · UNITS DISPATCHED TO SECTOR (~${Math.round(DISPATCH_DELAY_S)}s)`);
            this.hooks.onRadio?.(
              'DISPATCH',
              `All units, speed camera ${cam.id} tripped — suspect clocked at ${spd} in a ${cam.limitKmh} zone. Nearest interceptors responding to the camera sector, ETA twenty seconds.`,
              true,
              'cam_dispatch',
            );
          } else if (this.active) {
            this.lastKnownS = cam.s;
            this.visualLocked = true;
            if (this.evading) {
              this.evading = false;
              this.evadeTimer = 0;
              this.far = 0;
              this.blind = 0;
              this.tactic = 'PURSUIT';
              this.hooks.onRadio?.(
                'DISPATCH',
                `Camera ${cam.id} just caught the suspect again at ${spd} kilometers per hour! Updating last known location.`,
                true,
                'cam_respot',
              );
            } else {
              this.hooks.onRadio?.(
                'DISPATCH',
                `Update: suspect blew past camera ${cam.id} at ${spd} in a ${cam.limitKmh} zone.`,
                false,
                'cam_respot',
              );
            }
          }
        }
      }
    }
  }

  /** Bring Heat 2+ and Heat 3+ units online mid-chase — always approaching from FAR BEHIND, never popping ahead! */
  private activateHeatReinforcements(playerS: number) {
    const cap = this.lastCopTopSpeedMs;
    const pSpd = Math.min(cap, Math.max(32, this.lastPlayerSpeedMs));
    const u2 = this.units[2];
    if (this.heat >= 2 && !u2.active) {
      this.resetUnitState(u2);
      u2.active = true;
      u2.s = this.lane.wrap(playerS - 170);
      u2.lat = -2.4;
      u2.speed = Math.min(cap, Math.max(32, pSpd * 0.96));
      this.placeUnit(u2, true);
    }
    const u3 = this.units[3];
    if (this.heat >= 3 && !u3.active) {
      this.resetUnitState(u3);
      u3.active = true;
      u3.s = this.lane.wrap(playerS - 220);
      u3.lat = 2.2;
      u3.speed = Math.min(cap, Math.max(34, pSpd * 0.98));
      this.placeUnit(u3, true);
    }
  }

  spawn(
    playerS: number,
    playerPos: THREE.Vector3,
    heatLevel = 1,
    trigger: 'camera' | 'patrol' | 'manual' = 'manual',
    triggerKmh = 160,
  ) {
    this.active = true;
    this.dispatchDelay = 0;
    this.recklessTimer = 0;
    this.heat = Math.max(1, Math.min(5, Math.floor(heatLevel || 1)));
    this.t = 0;
    this.far = 0;
    this.slow = 0;
    this.evadeTimer = 0;
    this.evading = false;
    this.blind = 0;
    this.pullOverRadioCd = 3.5;
    this.pullOverOrderIdx = 0;
    this.roadblockCd = this.heat >= 2 ? 22.0 : 28.0;
    this.lastPullingAwayRadio = 0;
    this.hornPulse = 0.65;
    this.hornCd = 4.0;
    this.hasPrevPlayer = false;
    this.lastKnownS = playerS;
    this.lastKnownLat = 0;
    this.visualLocked = true;
    this.tactic = 'PURSUIT';

    this.vfx?.clear();
    const cap = this.lastCopTopSpeedMs;
    const pSpd = Math.min(cap, Math.max(30, this.lastPlayerSpeedMs));

    // ALL responding units arrive realistically from BEHIND you down the road (never spawning ahead out of nowhere!)
    const u0 = this.units[0];
    this.resetUnitState(u0);
    u0.active = true;
    u0.s = this.lane.wrap(playerS - 135);
    u0.lat = 1.4;
    u0.speed = Math.min(cap, Math.max(34, pSpd * 0.98));

    const u1 = this.units[1];
    this.resetUnitState(u1);
    u1.active = true;
    u1.s = this.lane.wrap(playerS - 175);
    u1.lat = -1.8;
    u1.speed = Math.min(cap, Math.max(34, pSpd * 0.96));

    const u2 = this.units[2];
    this.resetUnitState(u2);
    u2.active = this.heat >= 2;
    u2.s = this.lane.wrap(playerS - 210);
    u2.lat = -2.4;
    u2.speed = Math.min(cap, Math.max(32, pSpd * 0.95));

    const u3 = this.units[3];
    this.resetUnitState(u3);
    u3.active = this.heat >= 3;
    u3.s = this.lane.wrap(playerS - 245);
    u3.lat = 2.4;
    u3.speed = Math.min(cap, Math.max(34, pSpd * 0.96));

    this.hideRoadblock();
    this.placeUnits(playerPos, true);
    this.s = u0.s;
    this.speed = u0.speed;
    this.world.copy(u0.world);
    this.minDist = Math.hypot(u0.world.x - playerPos.x, u0.world.z - playerPos.z);

    if (trigger === 'patrol') {
      this.hooks.onAlert?.(`🚨 PATROL CATCHING UP FROM BEHIND · HEAT ${this.heat}`);
      this.hooks.onRadio?.(
        'UNIT-04',
        `Dispatch, Unit 4 closing in from behind — suspect spotted at ${Math.round(triggerKmh)}! Lights and sirens, engaging pursuit!`,
        true,
        'patrol_spotted',
      );
    } else {
      const count = this.units.filter((u) => u.active).length;
      const camTag = this.dispatchCamId > 0 ? `FROM CAM #${this.dispatchCamId}` : 'FROM BEHIND';
      this.hooks.onAlert?.(
        count >= 3
          ? `🚨 ${count} UNITS RESPONDING ${camTag} · HEAT ${this.heat}`
          : `🚨 INTERCEPTORS ARRIVING BEHIND YOU ${camTag}`,
      );
      this.hooks.onRadio?.(
        'UNIT-04',
        '10-4 Dispatch, Unit 4 arrived at the speed trap sector and spotted taillights ahead — pursuing from behind, route unknown!',
        true,
        'unit_visual',
      );
    }
  }

  breakOff() {
    this.active = false;
    this.dispatchDelay = 0;
    this.recklessTimer = 0;
    this.evading = false;
    this.evadeTimer = 0;
    this.slow = 0;
    this.far = 0;
    this.blind = 0;
    this.hornPulse = 0;
    this.minDist = 999;
    this.tactic = 'PURSUIT';
    this.sirenSnapshot = { proximity: 0, dopplerRatio: 1.0, pan: 0, aggressive: false, hornPulse: 0 };
    this.vfx?.clear();
    for (const u of this.units) {
      u.active = false;
      this.resetUnitState(u);
      if (u.lights) updatePoliceLights(u.lights, 0, false);
      if (u.root) u.root.visible = false;
      if (u.body) {
        u.body.setTranslation({ x: 0, y: -600, z: 0 }, true);
        u.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        u.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        u.body.setEnabled(false);
      }
    }
    this.hideRoadblock();
  }

  private hideRoadblock() {
    if (!this.roadblock) return;
    this.roadblock.active = false;
    this.roadblock.announced = false;
    this.roadblock.rerouteAnnounced = false;
    this.roadblock.rerouteTimer = 0;
    this.roadblock.detourPts = [];
    this.roadblock.chevrons.visible = false;
    this.roadblock.group.visible = false;
    for (const cgR of this.roadblock.carCgRoots) cgR.visible = false;
    for (const sim of this.roadblock.damageSims) sim.reset();
    for (const rig of this.roadblock.damageRigs) rig.clear();
    for (const l of this.roadblock.lights) updatePoliceLights(l, 0, false);
    for (let k = 0; k < this.roadblock.bodies.length; k++) {
      const b = this.roadblock.bodies[k];
      b.setTranslation({ x: 0, y: -640 - k * 10, z: 0 }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
      b.setEnabled(false);
      this.roadblock.carHasPrevVel[k] = false;
    }
  }

  /**
   * Deploy a GUESSED police roadblock ahead of the suspect's last known direction.
   * Because dispatch doesn't know the race route, roadblocks are randomly guessed:
   * ~45% off the racing line / side curb, ~35% partial diagonal, ~20% full avenue guess.
   */
  deployRoadblock(playerS: number, playerRank = 1, isRace = true) {
    const rb = this.roadblock;
    if (!rb) return;
    const guessAhead = ROADBLOCK_AHEAD_MIN + Math.random() * ROADBLOCK_AHEAD_SPAN;
    rb.s = this.lane.wrap(this.lastKnownS + guessAhead);
    const i = this.lane.idx(rb.s);
    const r = this.lane.right[i];
    const room = this.lane.room(rb.s);
    const roadYaw = Math.atan2(r.z, -r.x);

    // Dispatch guesses where the suspect might cut — frequently off the actual racing line!
    const roll = Math.random();
    const sideSign: -1 | 1 = Math.random() < 0.5 ? 1 : -1;
    let guessLat = 0;
    let guessYawOff = 0;
    if (roll < 0.45) {
      // Off-line / side-street guess: shifted heavily toward one curb so racing line stays passable
      const sideRoom = sideSign > 0 ? room.right : room.left;
      guessLat = sideSign * Math.min(sideRoom + 1.8, Math.max(3.4, sideRoom * 0.72));
      guessYawOff = sideSign * (0.28 + Math.random() * 0.25);
    } else if (roll < 0.80) {
      // Partial diagonal guess across one side of the avenue
      guessLat = sideSign * (1.8 + Math.random() * 1.4);
      guessYawOff = sideSign * (0.14 + Math.random() * 0.16);
    }
    this.lane.at(rb.s, guessLat, rb.world);

    const bypassSide: -1 | 1 = guessLat !== 0 ? (guessLat > 0 ? -1 : 1) : (room.right >= room.left ? 1 : -1);
    const sideWord = bypassSide > 0 ? 'RIGHT' : 'LEFT';
    const blockYaw = roadYaw + guessYawOff;

    rb.bypassSide = bypassSide;
    rb.group.position.set(rb.world.x, rb.world.y, rb.world.z);
    rb.group.rotation.y = blockYaw;
    rb.group.visible = true;
    rb.active = true;
    rb.announced = true;
    rb.rerouteAnnounced = false;
    rb.distM = Math.round(guessAhead);

    // Position the 3 glowing bypass chevrons toward the clear bypass side
    rb.chevrons.position.set(bypassSide * 4.8, 0, 0);
    rb.chevrons.rotation.y = bypassSide > 0 ? -0.35 : 0.35;

    // Build smooth 11-point GPS bypass detour polyline in game frame (x, y = -z) curving around the roadblock
    const detourPts: { x: number; y: number }[] = [];
    const tmp = new THREE.Vector3();
    for (let k = 0; k <= 10; k++) {
      const f = k / 10;
      const ds = -115 + f * 195;
      const bell = Math.sin(Math.PI * f);
      const latOff = bypassSide * bell * Math.max(6.5, Math.min(14.0, (bypassSide > 0 ? room.right : room.left) + 3.5));
      this.lane.at(this.lane.wrap(rb.s + ds), latOff, tmp);
      detourPts.push({ x: tmp.x, y: -tmp.z });
    }
    rb.detourPts = detourPts;

    const cosY = Math.cos(blockYaw), sinY = Math.sin(blockYaw);
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const roadCenter = new THREE.Vector3();
    this.lane.at(rb.s, 0, roadCenter);
    for (let k = 0; k < ROADBLOCK_LAYOUTS.length; k++) {
      const l = ROADBLOCK_LAYOUTS[k];
      const wx = rb.world.x + l.x * cosY + l.z * sinY;
      const wz = rb.world.z - l.x * sinY + l.z * cosY;
      const gy = this.groundAt(wx, wz, rb.world.y + 18, 40) ?? rb.world.y;
      const cgY = gy + rb.cgHeight;
      const wyaw = blockYaw + l.yaw;
      q.setFromAxisAngle(up, wyaw);
      rb.carWorlds[k].set(wx, cgY, wz);
      rb.carPrevWorlds[k].set(wx, cgY, wz);
      rb.carQuats[k].copy(q);
      rb.carPrevQuats[k].copy(q);
      rb.carPrevVel[k].set(0, 0, 0);
      rb.carHasPrevVel[k] = false;
      rb.carYaws[k] = wyaw;
      rb.carLats[k] = (wx - roadCenter.x) * r.x + (wz - roadCenter.z) * r.z;
      rb.damageSims[k].reset();
      rb.damageRigs[k].clear();
      rb.carCgRoots[k].position.set(wx, cgY, wz);
      rb.carCgRoots[k].quaternion.copy(q);
      rb.carCgRoots[k].visible = true;
      rb.bodies[k].setEnabled(true);
      rb.bodies[k].setTranslation({ x: wx, y: cgY, z: wz }, true);
      rb.bodies[k].setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      rb.bodies[k].setLinvel({ x: 0, y: 0, z: 0 }, true);
      rb.bodies[k].setAngvel({ x: 0, y: 0, z: 0 }, true);
    }

    const topThreeMustPunch = isRace && playerRank >= 1 && playerRank <= 3 && Math.abs(guessLat) < 1.5;
    rb.phase = topThreeMustPunch ? 'punch' : 'forming';
    rb.rerouteTimer = topThreeMustPunch ? 1.35 : 0.95;
    rb.chevrons.visible = !topThreeMustPunch;

    this.tactic = 'ROADBLOCK AHEAD';
    this.triggerHorn();
    this.hooks.onRadio?.(
      'DISPATCH',
      'Dispatch estimating suspect heading — setting up a roadblock on the next intersection!',
      true,
      'roadblock_deploy',
    );
    if (topThreeMustPunch) {
      this.hooks.onAlert?.('🚧 POLICE GUESSED YOUR ROUTE · ROADBLOCK AHEAD!');
      this.hooks.onStreetRadio?.(
        'GPS',
        `🚧 ROADBLOCK FORMING AHEAD! Top 3 (P1–P3) are too close — PUNCH THROUGH THE GAP! Rerouting P4+ ${sideWord}!`,
        'street_rb_punch',
      );
    } else {
      this.hooks.onAlert?.(`🚧 POLICE ROADBLOCK SPOTTED · CLEAR ${sideWord}`);
      this.hooks.onStreetRadio?.(
        'GPS',
        `🚧 Cops guessed a roadblock ahead — stay ${sideWord} to slip past cleanly!`,
        'street_rb_forming',
      );
    }
    void playerS;
  }

  /** Active roadblock reroute state for in-car GPS display, or null. */
  get roadblockReroute(): RoadblockRerouteInfo | null {
    const rb = this.roadblock;
    if (!rb?.active) return null;
    return {
      active: true,
      phase: rb.phase,
      blockX: rb.world.x,
      blockZ: rb.world.z,
      distM: rb.distM,
      bypassSide: rb.bypassSide,
      detourPts: rb.detourPts,
    };
  }

  /** World position of active roadblock (for minimap warning icon), or null. */
  get roadblockWorld(): THREE.Vector3 | null {
    return this.roadblock?.active ? this.roadblock.world : null;
  }

  /** All active non-wrecked patrol unit positions (for minimap pursuit blips). */
  unitPositions(): THREE.Vector3[] {
    return this.units.filter((u) => u.active && !u.wrecked).map((u) => u.world);
  }

  /** All speed camera world positions (for minimap radar blips). */
  cameraPositions(): { x: number; z: number; limitKmh: number }[] {
    return this.cameras.map((c) => ({ x: c.world.x, z: c.world.z, limitKmh: c.limitKmh }));
  }

  /**
   * Reused array of active police cruiser & roadblock obstacles so AI racers can see and intelligently
   * dodge moving interceptors, wrecked cruisers, and roadblock vehicles.
   */
  obstacleList(): RoadObstacle[] {
    const out = this.obstaclesBuf;
    let n = 0;
    const pushObs = (x: number, z: number, v: number, lat: number, radius: number, isBlock: boolean) => {
      if (n < out.length) {
        const slot = out[n++];
        slot.x = x;
        slot.z = z;
        slot.v = v;
        slot.lat = lat;
        slot.radius = radius;
        slot.isCop = true;
        slot.isBlock = isBlock;
      } else {
        out.push({ x, z, v, lat, radius, isCop: true, isBlock });
        n++;
      }
    };

    if (this.active) {
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (!u.active) continue;
        pushObs(u.world.x, u.world.z, u.speed, u.lat, 1.35, u.wrecked);
      }
      const rb = this.roadblock;
      if (rb?.active) {
        for (let k = 0; k < rb.carWorlds.length; k++) {
          const w = rb.carWorlds[k];
          pushObs(w.x, w.z, 0, rb.carLats[k], 2.1, true);
        }
      }
    }
    out.length = n;
    return out;
  }

  private triggerHorn() {
    if (this.hornCd > 0) return;
    this.hornPulse = 1.0;
    this.hornCd = 5.5;
  }

  /** Mark a police unit disabled/totaled after lethal crash energy, broadcast radio, and end pursuit if none left. */
  private markUnitDisabled(u: PatrolUnit) {
    if (u.wrecked) return;
    u.wrecked = true;
    this.hooks.onUnitDisabled?.(u.callsign);
    this.hooks.onAlert?.(`💥 ${u.callsign} DISABLED · OUT OF PURSUIT!`);
    this.hooks.onRadio?.(
      u.callsign,
      'Unit disabled! Heavy vehicle damage, out of the pursuit!',
      true,
      'unit_disabled',
    );
    // If ALL active pursuit units are disabled/wrecked, pursuit immediately ends!
    const anyOperational = this.units.some((x) => x.active && !x.wrecked);
    if (!anyOperational && this.active) {
      this.breakOff();
      this.hooks.escaped();
    }
  }

  /**
   * 400 Hz physics tick (called BEFORE `pw.world.step()` inside the physics loop):
   *  - Steps every active Police Interceptor through its REAL C++20 rs_core CoreCar + dynamic Rapier CarBody!
   *  - Reads real dynamic rigid-body pose & velocity of roadblock cruisers and feeds real delta-v impulses into CoreDamageSim!
   *  - Eliminates all 30/60 Hz kinematic teleporting glitches and gives 100% Newton's-3rd-law & damage parity with the player!
   */
  physicsTick(dt: number) {
    if (!this.active && !this.roadblock?.active) return;
    const safeDt = Math.max(1e-4, Math.min(0.05, dt));

    // 1. Step active Police Interceptors via real C++20 rs_core + dynamic Rapier CarBody
    if (this.active) {
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (!u.active || !u.carBody || !u.body || !u.body.isEnabled()) continue;

        const bp = u.body.translation();
        const br = u.body.rotation();
        const bv = u.body.linvel();
        u.prevWorld.copy(u.world);
        u.prevQuat.copy(u.quat);
        u.world.set(bp.x, bp.y, bp.z);
        u.quat.set(br.x, br.y, br.z, br.w);
        u.velX = bv.x;
        u.velZ = bv.z;
        u.speed = Math.hypot(bv.x, bv.z);
        u.yaw = Math.atan2(2 * (br.w * br.y + br.x * br.z), 1 - 2 * (br.y * br.y + br.x * br.x));

        // Project real dynamic world pose onto route lane (planner sensor ONLY — never teleports!)
        u.s = this.nearest(u.world, u.s);
        const ci = this.lane.idx(u.s);
        const center = this.lane.pts[ci];
        const right = this.lane.right[ci];
        u.lat = (u.world.x - center.x) * right.x + (u.world.z - center.z) * right.z;

        // Poll real C++20 rs_core Damage at ~50 Hz
        if (u.core && ++u.damageTick % 8 === 0) {
          const d = u.core.damage();
          u.lastDamage = d;
          if (d.totaled && !u.wrecked) {
            this.markUnitDisabled(u);
            if (!this.active) return;
          }
        }

        const ct = this.ctrlTargetScratch;
        ct.aimX = u.aimX;
        ct.aimZ = u.aimZ;
        ct.targetSpeed = u.wrecked ? 0 : u.targetSpeed;
        ct.wheelbaseM = this.policeWheelbaseM;
        ct.maxSteerRad = this.policeMaxSteerRad;
        ct.holdBrake = false;
        ct.wrecked = u.wrecked;
        ct.maxThrottle = 1.0;
        ct.wallEscapeSign = u.lat > 0 ? 1 : -1;

        const res = computeVehicleControls(u.carBody, u.driver, ct, safeDt, this.ctrlResScratch);
        u.carBody.tick(u.driver.raw, AI_VEHICLE_ASSISTS);

        // Only if rolled upside-down or completely wedged for > 4.5 s (and NOT totaled), gently upright keeping all damage!
        if (res.needsRecovery && !u.wrecked) {
          const room = this.lane.roomInto(u.s, this.roomScratch);
          u.lat = Math.max(-room.left + 1.0, Math.min(room.right - 1.0, u.lat * 0.5));
          u.speed = 0;
          this.placeUnit(u, true);
          resetAiDriverState(u.driver);
        }
      }
    }

    // 2. Track dynamic Roadblock Cruisers: read real Rapier body poses & feed real impact delta-v into CoreDamageSim!
    const rb = this.roadblock;
    if (rb?.active) {
      for (let k = 0; k < rb.bodies.length; k++) {
        const body = rb.bodies[k];
        if (!body.isEnabled()) continue;
        const bp = body.translation();
        const br = body.rotation();
        const bv = body.linvel();
        rb.carPrevWorlds[k].copy(rb.carWorlds[k]);
        rb.carPrevQuats[k].copy(rb.carQuats[k]);
        rb.carWorlds[k].set(bp.x, bp.y, bp.z);
        rb.carQuats[k].set(br.x, br.y, br.z, br.w);
        rb.carYaws[k] = Math.atan2(2 * (br.w * br.y + br.x * br.z), 1 - 2 * (br.y * br.y + br.x * br.x));

        if (rb.carHasPrevVel[k]) {
          const pv = rb.carPrevVel[k];
          const dvx = bv.x - pv.x;
          const dvz = bv.z - pv.z;
          const dv = Math.hypot(dvx, dvz);
          if (dv > 0.65) {
            // Convert impulse direction into local model frame (+Z front, +X left) to dent the struck panel accurately
            this.tmpInvQ.set(br.x, br.y, br.z, br.w).invert();
            this.tmpVec.set(-dvx, 0, -dvz).normalize().applyQuaternion(this.tmpInvQ);
            const lx = THREE.MathUtils.clamp(this.tmpVec.x * 0.98, -0.98, 0.98);
            const lz = THREE.MathUtils.clamp(this.tmpVec.z * 2.3, -2.3, 2.3);
            const hitRes = rb.damageSims[k].addImpact(dv, lx, 0.55, lz, safeDt, 1);
            if (hitRes && rb.carRoots[k] && rb.damageRigs[k]) {
              rb.carCgRoots[k].position.copy(rb.carWorlds[k]);
              rb.carCgRoots[k].quaternion.copy(rb.carQuats[k]);
              rb.carCgRoots[k].updateMatrixWorld(true);
              rb.damageRigs[k].applyHit(rb.damageSims[k], hitRes, rb.carRoots[k], this.vfx);
            }
          }
        }
        rb.carPrevVel[k].set(bv.x, bv.y, bv.z);
        rb.carHasPrevVel[k] = true;
      }
    }
  }

  /**
   * Smoothly interpolate Police Interceptors & dynamic Roadblock Cruisers at render frame rate (`alpha` in 0..1).
   */
  renderSync(alpha: number) {
    if (this.active) {
      for (const u of this.units) {
        if (!u.active || !u.root) continue;
        u.root.position.lerpVectors(u.prevWorld, u.world, alpha);
        u.root.quaternion.slerpQuaternions(u.prevQuat, u.quat, alpha);
        u.root.visible = true;
      }
    }
    const rb = this.roadblock;
    if (rb?.active) {
      for (let k = 0; k < rb.carCgRoots.length; k++) {
        rb.carCgRoots[k].position.lerpVectors(rb.carPrevWorlds[k], rb.carWorlds[k], alpha);
        rb.carCgRoots[k].quaternion.slerpQuaternions(rb.carPrevQuats[k], rb.carQuats[k], alpha);
        rb.carCgRoots[k].visible = true;
      }
    }
  }

  /**
   * No-op retained for call-site compatibility: Police Interceptors and Roadblock Cruisers are now REAL dynamic
   * Rapier rigid bodies, so Rapier solves 100% real Newton's-3rd-law collisions with the player, AI, traffic & walls!
   */
  afterStep(
    _playerCollider: RAPIER.Collider,
    _playerBody: RAPIER.RigidBody,
    _preV: THREE.Vector3,
    _preW: THREE.Vector3,
  ): boolean {
    return false;
  }

  /** Update wrecked cruiser's dim hazard/flickering lightbar so disabled units look unmistakably knocked out. */
  private applyWreckedLights(rig: PoliceLightRig, tSec: number) {
    updatePoliceLights(rig, tSec, false);
    rig.wasActive = true;
    const haz = Math.sin(tSec * 5.2 + rig.phaseOffset * 6.0) > 0.15;
    const glitch = Math.sin(tSec * 29.0 + rig.phaseOffset * 13.0) > 0.55;
    if (haz) {
      rig.barPods[0].color.setRGB(1.35, 0.08, 0.14);
      rig.barPods[2].color.setRGB(1.45, 0.72, 0.08);
      rig.barPods[3].color.setRGB(1.45, 0.72, 0.08);
      if (glitch) rig.barPods[5].color.setRGB(0.08, 0.55, 1.55);
      rig.rearR.color.setRGB(1.2, 0.06, 0.10);
      rig.groundWashMat.color.setHex(0xff4c1e);
      rig.groundWashMat.opacity = 0.16;
      if (rig.pointLight) {
        rig.pointLight.color.setHex(0xff421a);
        rig.pointLight.intensity = 12;
      }
    } else {
      rig.groundWashMat.opacity = 0.02;
      if (rig.pointLight) rig.pointLight.intensity = 0;
    }
    rig.wigWagL.color.setHex(0x14161c);
    rig.wigWagR.color.setHex(0x14161c);
  }

  /**
   * Main pursuit update:
   *  - Strict 90% top speed cap relative to player car's top speed (`playerMaxSpeedMs * 0.90`)
   *  - Minimum-Curvature Optimal Racing Line + C2-continuous Frenet quintic polynomial trajectory planner
   *  - Disciplined real-life police tactics (PULL OVER / BOX IN / ROADBLOCK AHEAD; NEVER ramming/PIT-wrecking!)
   *  - Exact-parity damage/smoke/disabled-unit progression
   */
  update(
    dt: number,
    playerS: number,
    playerPos: THREE.Vector3,
    kmh: number,
    playerRank = 1,
    isRace = true,
    playerHeadingRad?: number,
    playerMaxSpeedMs?: number,
    trafficObstacles?: readonly RoadObstacle[],
  ) {
    const safeDt = Math.max(1e-4, Math.min(0.1, dt));

    // Always keep currentMaxSpeedKmh accurately synchronized with 90% of player's top speed
    const basePlayerMaxMs = Math.max(45, playerMaxSpeedMs ?? FALLBACK_PLAYER_MAX_MS);
    const copTopSpeed = basePlayerMaxMs * 0.90;
    this.lastCopTopSpeedMs = copTopSpeed;

    if (!this.active) {
      this.sirenSnapshot.proximity = this.dispatchDelay > 0 ? 0.2 : 0;
      this.sirenSnapshot.dopplerRatio = 1.0;
      this.sirenSnapshot.pan = 0;
      this.sirenSnapshot.aggressive = false;
      this.sirenSnapshot.hornPulse = 0;
      this.vfx?.update(safeDt);
      return;
    }

    this.t += safeDt;
    this.pullOverRadioCd = Math.max(0, this.pullOverRadioCd - safeDt);
    this.roadblockCd -= safeDt;
    this.hornCd = Math.max(0, this.hornCd - safeDt);
    this.hornPulse = Math.max(0, this.hornPulse - safeDt * 1.45);
    this.lastPlayerSpeedMs = Math.max(0, kmh / 3.6);

    // Player velocity estimate for Doppler calculation
    let pVelX = 0;
    let pVelZ = 0;
    if (this.hasPrevPlayer) {
      pVelX = (playerPos.x - this.prevPlayerPos.x) / safeDt;
      pVelZ = (playerPos.z - this.prevPlayerPos.z) / safeDt;
    }
    this.prevPlayerPos.copy(playerPos);
    this.hasPrevPlayer = true;

    const L = this.lane.length;
    const half = L * 0.5;
    const signedDelta = (a: number, b: number) => {
      const raw = ((a - b) % L + L) % L;
      return raw > half ? raw - L : raw;
    };

    const pIdx = this.lane.idx(playerS);
    const pCenter = this.lane.pts[pIdx];
    const pRight = this.lane.right[pIdx];
    const playerLat = (playerPos.x - pCenter.x) * pRight.x + (playerPos.z - pCenter.z) * pRight.z;
    const playerSpeedMs = kmh / 3.6;

    let minDist = Infinity;
    let closestUnit: PatrolUnit | null = null;
    let closeUnitCount = 0;
    let operationalCount = 0;

    for (let uIdx = 0; uIdx < this.units.length; uIdx++) {
      const u = this.units[uIdx];
      if (!u.active) continue;

      // Sync exact C++20 rs_core damage -> GPU vertex dents, sparks, hood smoke, engine fire, headlight failure
      if (u.lastDamage && u.root && u.model && u.damageRig) {
        u.root.updateMatrixWorld(true);
        u.damageRig.syncCoreDamage(u.lastDamage, safeDt, u.cg, u.model, u.root, this.vfx);
        if (u.lastDamage.totaled && !u.wrecked) {
          this.markUnitDisabled(u);
          if (!this.active) return;
        }
      }

      if (u.wrecked) {
        u.targetSpeed = 0;
        continue;
      }

      operationalCount++;
      // Realistic visual tracking: cops only update your position while they have visual contact (< 215 m and LOS)
      const unitDistNow = Math.hypot(u.world.x - playerPos.x, u.world.z - playerPos.z);
      if (!this.evading && unitDistNow < VISUAL_RANGE_M && this.blind < 1.2) {
        this.visualLocked = true;
        this.lastKnownS = playerS;
        this.lastKnownLat = playerLat;
      }
      // Target is live playerS while visually locked, otherwise last known position (no omniscient tracking & NO teleporting!)
      const chaseS = this.visualLocked && !this.evading ? playerS : this.lastKnownS;
      const chaseLat = this.visualLocked && !this.evading ? playerLat : this.lastKnownLat;
      const gapAhead = signedDelta(chaseS, u.s); // > 0 target ahead; < 0 cop ahead

      const curRoom = this.lane.roomInto(u.s, this.roomScratch);
      const roomLeft = Math.max(1.2, curRoom.left);
      const roomRight = Math.max(1.2, curRoom.right);

      // Multi-point upcoming corner speed lookahead (real Pacejka tyres in rs_core enforce the actual grip limit!)
      const unitTopSpeed = copTopSpeed;
      const maxBrake = 11.2;
      const cornerMu = 1.06;
      let cornerLimit = unitTopSpeed;
      const lookDists = [0, 14, 30, 50, 70];
      for (let lk = 0; lk < lookDists.length; lk++) {
        const dLook = lookDists[lk];
        const absK = this.optLine.curvAt(u.s + dLook);
        if (absK > 0.005) {
          const vTurn = Math.sqrt((cornerMu * 9.81) / absK);
          const vAllow = dLook > 0 ? Math.sqrt(vTurn * vTurn + 2 * maxBrake * dLook) : vTurn;
          if (vAllow < cornerLimit) cornerLimit = vAllow;
        }
      }

      // Role-based tactical longitudinal offset
      const wantOffsetS =
        u.role === 'escort'
          ? -6.0
          : u.role === 'intercept'
          ? 5.0
          : u.role === 'box'
          ? 1.8
          : -9.5;
      const d = signedDelta(chaseS + wantOffsetS, u.s);

      let targetSpeed: number;
      if (this.evading || !this.visualLocked) {
        const distToLkp = Math.abs(signedDelta(this.lastKnownS, u.s));
        targetSpeed = distToLkp < 35
          ? Math.min(unitTopSpeed * 0.42, cornerLimit)
          : Math.min(unitTopSpeed * 0.86, cornerLimit);
      } else if (gapAhead < -22) {
        const aheadDist = -gapAhead;
        const holdFactor = aheadDist > 85 ? 0.44 : 0.70;
        targetSpeed = Math.min(unitTopSpeed * 0.75, Math.max(15, playerSpeedMs * holdFactor));
      } else if (d > 8) {
        targetSpeed = unitTopSpeed;
      } else if (d > -6) {
        targetSpeed = Math.min(unitTopSpeed, Math.max(0, playerSpeedMs + d * 0.75));
      } else {
        targetSpeed = Math.max(0, playerSpeedMs - 2.6);
      }

      // ---- Minimum-Curvature Optimal Racing Line + C2-Continuous Frenet Quintic Trajectory Planner ----
      const ci = this.lane.idx(u.s);
      const rNow = this.lane.right[ci];
      const fwdX = rNow.z;
      const fwdZ = -rNow.x;

      const lineLookAhead = Math.min(34, 12 + u.speed * 0.45);
      const optLineLat = this.optLine.latAt(u.s + lineLookAhead);

      let tacticalLat = optLineLat;
      const nearPlayerLong = this.visualLocked && gapAhead > -28 && gapAhead < 48;
      if (!this.evading && nearPlayerLong) {
        const rightTarget = chaseLat + PLAYER_SAFE_LAT + 0.25;
        const leftTarget = chaseLat - PLAYER_SAFE_LAT - 0.25;
        const canRight = rightTarget <= roomRight;
        const canLeft = leftTarget >= -roomLeft;
        let escortLat: number;
        if (u.role === 'escort' || u.role === 'backup') {
          escortLat = (u.side > 0 ? canRight : !canLeft) ? rightTarget : leftTarget;
        } else {
          escortLat = (u.side < 0 ? canLeft : !canRight) ? leftTarget : rightTarget;
        }
        const proxBlend = Math.max(0, Math.min(1, 1 - Math.abs(gapAhead) / 45));
        tacticalLat = optLineLat * (1 - proxBlend * 0.75) + escortLat * (proxBlend * 0.75);
      }
      const desiredLat = Math.max(-roomLeft, Math.min(roomRight, tacticalLat));

      const fObs = this.frenetObsBuf;
      let obsCount = 0;
      const pushFrenetObs = (
        ds: number,
        lat: number,
        v: number,
        clearLat: number,
        isBlock: boolean,
        isPlayer: boolean,
      ) => {
        if (obsCount < fObs.length) {
          const o = fObs[obsCount++];
          o.ds = ds;
          o.lat = lat;
          o.v = v;
          o.clearLat = clearLat;
          o.isBlock = isBlock;
          o.isPlayer = isPlayer;
        } else {
          fObs.push({ ds, lat, v, clearLat, isBlock, isPlayer });
          obsCount++;
        }
      };

      const obsLookAhead = Math.max(42, 22 + u.speed * 1.9);

      if (gapAhead > -12 && gapAhead < obsLookAhead) {
        pushFrenetObs(gapAhead, playerLat, playerSpeedMs, PLAYER_SAFE_LAT, false, true);
      }

      for (let j = 0; j < this.units.length; j++) {
        if (j === uIdx) continue;
        const ou = this.units[j];
        if (!ou.active) continue;
        const ds = signedDelta(ou.s, u.s);
        if (ds > -12 && ds < obsLookAhead) {
          pushFrenetObs(ds, ou.lat, ou.speed, ou.wrecked ? 2.95 : 2.5, ou.wrecked, false);
        }
      }

      if (this.roadblock?.active) {
        const rbDs = signedDelta(this.roadblock.s, u.s);
        if (rbDs > -14 && rbDs < obsLookAhead + 18) {
          for (let k = 0; k < this.roadblock.carLats.length; k++) {
            pushFrenetObs(rbDs + ROADBLOCK_LAYOUTS[k].z, this.roadblock.carLats[k], 0, 3.25, true, false);
          }
        }
      }

      if (trafficObstacles) {
        for (let k = 0; k < trafficObstacles.length; k++) {
          const to = trafficObstacles[k];
          const dx = to.x - u.world.x;
          const dz = to.z - u.world.z;
          const ds = dx * fwdX + dz * fwdZ;
          if (ds > -12 && ds < obsLookAhead) {
            const obsLat = Number.isFinite(to.lat) ? to.lat : u.lat + (dx * rNow.x + dz * rNow.z);
            const clearLat = to.isBlock ? 3.1 : Math.max(2.45, (to.radius ?? 1.3) + 1.25);
            pushFrenetObs(ds, obsLat, to.v, clearLat, !!to.isBlock, false);
          }
        }
      }

      if (u.overtakeHoldT > 0) {
        u.overtakeHoldT = Math.max(0, u.overtakeHoldT - safeDt);
        if (u.overtakeHoldT <= 0) u.overtakeSide = 0;
      }

      const plan = this.frenet.plan(
        {
          d0: u.lat,
          dDot0: u.latDot,
          dDdot0: u.latDdot,
          egoV: u.speed,
          desiredLat,
          minLat: -roomLeft,
          maxLat: roomRight,
          prevSide: u.overtakeHoldT > 0 ? u.overtakeSide : 0,
          boldness: Math.min(0.88, 0.52 + (this.heat - 1) * 0.08),
          nonRammingPlayer: true,
          obstacles: fObs,
          obstacleCount: obsCount,
        },
        safeDt,
        this.frenetOut,
      );

      if (plan.chosenSide !== 0) {
        if (u.overtakeSide === 0 || u.overtakeHoldT <= 0.1) {
          u.overtakeSide = plan.chosenSide;
        }
        u.overtakeHoldT = 1.4;
      }
      u.latDot = plan.nextDot;
      u.latDdot = plan.nextDdot;

      if (Number.isFinite(plan.blockedSpeedCap)) {
        targetSpeed = Math.min(targetSpeed, plan.blockedSpeedCap);
      }

      if (gapAhead > 0 && gapAhead < 22 && Math.abs(u.lat - playerLat) < 2.65) {
        const followSafe = Math.max(0, playerSpeedMs + (gapAhead - 6.8) * 0.95);
        targetSpeed = Math.min(targetSpeed, followSafe);
      }

      targetSpeed = Math.min(targetSpeed, cornerLimit, unitTopSpeed);
      u.targetSpeed = targetSpeed;

      // Pure-pursuit world aim point fed into the 400 Hz rs_core CarBody driver controller!
      const steerLook = Math.max(7.0, Math.min(28, 6.5 + u.speed * 0.44));
      const aimLat = Math.max(-roomLeft + 0.4, Math.min(roomRight - 0.4, plan.targetLat));
      this.lane.at(this.lane.wrap(u.s + steerLook), aimLat, this.tmpVec2);
      u.aimX = this.tmpVec2.x;
      u.aimZ = this.tmpVec2.z;

      const dist3 = Math.hypot(u.world.x - playerPos.x, u.world.z - playerPos.z);
      if (dist3 < minDist) {
        minDist = dist3;
        closestUnit = u;
      }
      if (dist3 < 45) closeUnitCount++;

      // Close-range airhorn / PA attention pulse when closing within 24 m
      if (!this.evading && dist3 < 24 && u.speed > playerSpeedMs + 2.5) {
        this.triggerHorn();
      }
    }

    // If all active units were disabled/wrecked, immediately end pursuit cleanly
    if (operationalCount === 0 || !closestUnit) {
      this.breakOff();
      this.hooks.escaped();
      return;
    }

    // Update roadblock smoke/damage timers & shared particle VFX
    if (this.roadblock?.active) {
      for (let k = 0; k < this.roadblock.damageSims.length; k++) {
        this.roadblock.damageSims[k].step(safeDt);
        this.roadblock.damageRigs[k].updateSmoke(
          safeDt,
          this.roadblock.damageSims[k],
          this.roadblock.carRoots[k],
          this.vfx,
        );
      }
    }
    this.vfx?.update(safeDt);

    // Update realistic multi-flash LED strobes + broken/flickering headlights + dim wrecked hazard lights
    for (const u of this.units) {
      if (!u.lights) continue;
      if (!u.active) {
        updatePoliceLights(u.lights, this.t, false);
      } else if (u.wrecked) {
        this.applyWreckedLights(u.lights, this.t);
      } else {
        updatePoliceLights(u.lights, this.t, true);
        if (u.damageRig) {
          const hf = u.damageRig.coreHeadlightFactor();
          if (hf < 1) {
            u.lights.wigWagL.color.multiplyScalar(hf);
            u.lights.wigWagR.color.multiplyScalar(hf);
          }
        }
      }
    }
    if (this.roadblock) {
      for (let k = 0; k < this.roadblock.lights.length; k++) {
        const l = this.roadblock.lights[k];
        if (!this.roadblock.active) {
          updatePoliceLights(l, this.t, false);
        } else if (this.roadblock.damageSims[k].totaled) {
          this.applyWreckedLights(l, this.t);
        } else {
          updatePoliceLights(l, this.t, true);
        }
      }
    }

    // Disciplined Police Tactics & Realistic PA / Radio Pull-Over Orders (when within 35 m, every 14-18 s)
    if (!this.evading) {
      if (this.roadblock?.active) {
        this.tactic = 'ROADBLOCK AHEAD';
      } else if (minDist < 35) {
        this.tactic = closeUnitCount >= 2 ? 'BOX IN' : 'PULL OVER';
        if (this.pullOverRadioCd <= 0) {
          this.pullOverRadioCd = 14 + Math.random() * 4;
          const idx = this.pullOverOrderIdx++;
          if (closeUnitCount >= 2 && idx % 3 === 2) {
            this.hooks.onRadio?.(
              closestUnit.callsign,
              'Unit Four moving alongside to box the suspect in. Do not ram — keep it clean.',
              true,
              'boxing_in',
            );
          } else if (idx % 2 === 0) {
            this.hooks.onRadio?.(
              closestUnit.callsign,
              'Police! Pull your vehicle over to the side of the road and stop immediately!',
              true,
              'pull_over_1',
            );
          } else {
            this.hooks.onRadio?.(
              closestUnit.callsign,
              'Driver, this is the police! Slow down and pull over now!',
              true,
              'pull_over_2',
            );
          }
        }
      } else {
        this.tactic = 'PURSUIT';
      }
    }

    // Police radio reaction when player genuinely pulls away at very high speed on a straight
    if (!this.evading && minDist > 165 && kmh > 240 && this.t - this.lastPullingAwayRadio > 18) {
      this.lastPullingAwayRadio = this.t;
      this.hooks.onRadio?.(
        closestUnit.callsign,
        `Suspect is pulling away at over ${Math.round(kmh)}! Calling intercept units ahead!`,
        true,
        'high_speed',
      );
    }

    // Deploy a guessed roadblock only while units have visual contact & sustained chase (dispatch guesses where you're going!)
    if (this.visualLocked && !this.evading && this.roadblock && !this.roadblock.active && this.roadblockCd <= 0 && kmh > 70 && (this.heat >= 2 || this.t > 16)) {
      this.deployRoadblock(playerS, playerRank, isRace);
    } else if (this.roadblock?.active) {
      const rb = this.roadblock;
      const rbGap = signedDelta(rb.s, playerS);
      rb.distM = Math.round(rbGap);
      if (!rb.rerouteAnnounced) {
        rb.rerouteTimer -= safeDt;
        if (rb.rerouteTimer <= 0) {
          rb.rerouteAnnounced = true;
          const sideWord = rb.bypassSide > 0 ? 'RIGHT' : 'LEFT';
          if (rb.phase === 'forming') {
            rb.phase = 'rerouted';
            rb.chevrons.visible = true;
            this.hooks.onStreetRadio?.(
              'GPS',
              `↪ REROUTE ACTIVE! Swing ${sideWord} onto the bypass around the police block!`,
              'street_rb_reroute',
            );
          } else {
            rb.chevrons.visible = true;
            this.hooks.onStreetRadio?.(
              'GPS',
              `↪ REROUTE LOCKED for P4+ (${sideWord} bypass) — P1–P3 thread the cruisers!`,
              'street_rb_reroute',
            );
          }
        }
      }
      if (rbGap < -35) {
        const wasPunch = rb.phase === 'punch';
        this.hideRoadblock();
        this.roadblockCd = 32.0;
        this.tactic = this.evading ? 'EVADING' : 'PURSUIT';
        this.hooks.onAlert?.(wasPunch ? '✓ PUNCHED THROUGH ROADBLOCK!' : '✓ ROADBLOCK BYPASSED');
        this.hooks.onRadio?.(closestUnit.callsign, 'Suspect cleared the roadblock, continuing pursuit!', false, 'roadblock_cleared');
        this.hooks.onStreetRadio?.(
          'GPS',
          wasPunch ? '🔥 Front pack punched through the block! Back on main route.' : '✓ Bypass complete — back on main race route!',
          'street_rb_cleared',
        );
      }
    }

    // Track closest operational unit for LOS raycast, HUD distance, and acoustic Doppler stereo siren
    this.s = closestUnit.s;
    this.speed = closestUnit.speed;
    this.world.copy(closestUnit.world);
    this.minDist = Number.isFinite(minDist) ? minDist : 999;

    // Compute acoustic Doppler ratio & stereo pan for closest operational unit
    const dx = closestUnit.world.x - playerPos.x;
    const dz = closestUnit.world.z - playerPos.z;
    const distSafe = Math.max(0.5, Math.hypot(dx, dz));
    const dirX = dx / distSafe;
    const dirZ = dz / distSafe;
    const vRel = (closestUnit.velX - pVelX) * dirX + (closestUnit.velZ - pVelZ) * dirZ;
    const rawDoppler = THREE.MathUtils.clamp(SOUND_SPEED / Math.max(120, SOUND_SPEED + vRel), 0.86, 1.16);
    this.smoothDoppler += (rawDoppler - this.smoothDoppler) * Math.min(1, safeDt * 8);

    let rightX: number;
    let rightZ: number;
    if (playerHeadingRad !== undefined && Number.isFinite(playerHeadingRad)) {
      const fwdX = Math.sin(playerHeadingRad);
      const fwdZ = Math.cos(playerHeadingRad);
      rightX = -fwdZ;
      rightZ = fwdX;
    } else {
      rightX = pRight.x;
      rightZ = pRight.z;
    }
    const rawPan = THREE.MathUtils.clamp(dirX * rightX + dirZ * rightZ, -1, 1);
    this.smoothPan += (rawPan - this.smoothPan) * Math.min(1, safeDt * 10);

    const prox = Math.max(0, Math.min(1, 1 - this.minDist / 260));
    this.sirenSnapshot.proximity = prox;
    this.sirenSnapshot.dopplerRatio = this.smoothDoppler;
    this.sirenSnapshot.pan = this.smoothPan;
    this.sirenSnapshot.aggressive =
      this.minDist < 38 ||
      this.tactic === 'PULL OVER' ||
      this.tactic === 'BOX IN' ||
      !!this.roadblock?.active;
    this.sirenSnapshot.hornPulse = this.hornPulse;

    // Bust meter: busted when pulled over / stopped (< 15 km/h within 9.5 m for 4.2 s)
    if (this.minDist < BUST_GAP && kmh < BUST_SLOW) {
      this.slow += safeDt;
    } else {
      this.slow = Math.max(0, this.slow - safeDt * 1.4);
    }
    if (this.slow >= BUST_HOLD) {
      this.hooks.onRadio?.(closestUnit.callsign, 'Suspect vehicle boxed in and stopped. Driver in custody, 10-15.', true, 'busted');
      this.breakOff();
      this.hooks.bust();
      return;
    }

    // Update visual lock from closest unit distance & building LOS
    if (this.minDist > VISUAL_RANGE_M || this.blind >= 1.5) {
      this.visualLocked = false;
      if (!this.evading && !this.roadblock?.active) this.tactic = 'SEARCHING';
    }

    // Escape: hold > 265 m clear continuously for 3.5 s to enter EVADING
    if (this.minDist > ESCAPE_GAP) {
      this.far += safeDt;
      if (!this.evading && this.far >= ESCAPE_HOLD_FAR) {
        this.enterEvading('Suspect pulled out of visual range, switching to search around last known location.', 'evading_gap');
      }
    } else {
      this.far = 0;
      if (this.evading && this.minDist < EVADE_REACQUIRE && this.blind < 0.8) {
        this.evading = false;
        this.evadeTimer = 0;
        this.blind = 0;
        this.visualLocked = true;
        this.lastKnownS = playerS;
        this.tactic = 'PURSUIT';
        this.triggerHorn();
        this.hooks.onAlert?.('🚨 VISUAL RE-ACQUIRED · BACK IN PURSUIT!');
        this.hooks.onRadio?.(closestUnit.callsign, 'Visual re-acquired! Closing in, back in pursuit!', true, 'reacquired');
      }
    }

    if (this.evading) {
      this.evadeTimer += safeDt;
      if (this.evadeTimer >= EVADE_HOLD) {
        this.hooks.onRadio?.('DISPATCH', '10-22, cancel pursuit. Suspect evaded — all units return to patrol.', true, 'escaped');
        this.breakOff();
        this.hooks.escaped();
        return;
      }
    } else if (this.t > GIVE_UP && this.minDist > 130) {
      this.hooks.onRadio?.('DISPATCH', 'Pursuit terminated for public safety. All units stand down.', true, 'escaped');
      this.breakOff();
      this.hooks.escaped();
    }
  }

  private enterEvading(radioLine: string, clipId: string) {
    if (this.evading) return;
    this.evading = true;
    this.evadeTimer = 0;
    this.tactic = 'EVADING';
    this.hooks.onAlert?.('💨 EVADING PURSUIT · STAY CLEAR FOR 14s');
    this.hooks.onRadio?.('UNIT-04', radioLine, true, clipId);
  }

  /** Line-of-sight escape: losing sight behind city buildings for 6.5 s triggers EVADING cooldown. */
  see(blocked: boolean, dt: number) {
    if (!this.active) return;
    this.blind = blocked ? this.blind + dt : 0;
    if (this.blind >= LOS_HOLD && !this.evading) {
      this.enterEvading('Lost visual behind downtown blocks, widening search grid.', 'evading_los');
    }
  }

  /** Rich siren telemetry for spatial Doppler siren & airhorn audio. */
  get sirenState(): SirenState {
    return this.sirenSnapshot;
  }

  /** Backwards-compatible siren proximity (0..1 within 260 m). */
  get proximity() { return this.active ? Math.max(0, 1 - this.minDist / 260) : 0; }
  /** Backwards-compatible distance (m) to closest pursuing unit. */
  get distance() { return this.minDist; }

  private placeUnit(u: PatrolUnit, teleport = false) {
    if (!u.active) {
      if (u.root) u.root.visible = false;
      if (u.body) {
        u.body.setTranslation({ x: 0, y: -600, z: 0 }, true);
        u.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        u.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        u.body.setEnabled(false);
      }
      return;
    }
    if (!teleport) return;
    this.lane.at(u.s, u.lat, this.tmpVec);
    const gy = this.groundAt(this.tmpVec.x, this.tmpVec.z, this.tmpVec.y + 20, 45) ?? this.tmpVec.y;
    const cgY = gy + u.cg.y + 0.04;
    const i = this.lane.idx(u.s);
    const r = this.lane.right[i];
    const yaw = Math.atan2(r.z, -r.x);
    u.yaw = yaw;
    this.tmpQuat.setFromAxisAngle(this.upAxis, yaw);

    // Initialize lookahead aim point so frame 0 steering points cleanly down the street
    this.lane.at(this.lane.wrap(u.s + 14), u.lat, this.tmpVec2);
    u.aimX = this.tmpVec2.x;
    u.aimZ = this.tmpVec2.z;
    u.targetSpeed = u.speed;

    if (u.carBody) {
      u.body!.setEnabled(true);
      this.tmpVec.y = cgY;
      u.carBody.place(this.tmpVec, yaw, u.speed);
      if (u.speed < 0.2) u.carBody.settle(32);
      const bp = u.body!.translation();
      const br = u.body!.rotation();
      u.world.set(bp.x, bp.y, bp.z);
      u.quat.set(br.x, br.y, br.z, br.w);
    } else {
      u.world.set(this.tmpVec.x, cgY, this.tmpVec.z);
      u.quat.copy(this.tmpQuat);
      if (u.body) {
        u.body.setEnabled(true);
        u.body.setTranslation({ x: u.world.x, y: u.world.y, z: u.world.z }, true);
        u.body.setRotation({ x: u.quat.x, y: u.quat.y, z: u.quat.z, w: u.quat.w }, true);
        u.body.setLinvel({ x: Math.sin(yaw) * u.speed, y: 0, z: Math.cos(yaw) * u.speed }, true);
        u.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
    u.prevWorld.copy(u.world);
    u.prevQuat.copy(u.quat);
    u.velX = Math.sin(yaw) * u.speed;
    u.velZ = Math.cos(yaw) * u.speed;
    if (u.root) {
      u.root.position.copy(u.world);
      u.root.quaternion.copy(u.quat);
      u.root.visible = true;
    }
  }

  private placeUnits(_playerPos: THREE.Vector3, teleport = false) {
    for (const u of this.units) {
      this.placeUnit(u, teleport);
    }
  }
}
