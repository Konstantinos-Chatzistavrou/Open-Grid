// Apache-2.0 — The pure crash-damage maths shared by the web build's AI racers and Police Interceptors: no three.js, no DOM, so
// it runs in Node and can be tested against the C++ core (web/tools/damage_parity.mjs). The GPU dents and smoke that show this
// state live in vehicleDamage.ts.
//
// Mirrors the crash maths of `core/include/rs/damage.hpp` and `core/src/damage.cpp`: panel crush, structural energy per zone,
// chassis material / carbon panels / roll cage / race suspension, engine, cabin and wheel thresholds, the fuel leak that feeds a
// fire, smoulder and fire. What it does NOT mirror (the AI and cops never show it): paint scratches, coolant / oil leaks, wheel
// detachment flags and the alignment bend, which only the player's car renders from the WASM core.
// web/tools/damage_parity.mjs runs both on the same random crashes and fails when they disagree: keep them in step.

export const ZONE_FRONT = 0;
export const ZONE_REAR = 1;
export const ZONE_LEFT = 2;
export const ZONE_RIGHT = 3;

const G = 9.81;

/** Exact DamageParams defaults from `core/include/rs/damage.hpp`. */
export const CORE_DAMAGE_PARAMS = {
  stiffnessFrontRear: 1.0e6,  // N/m
  stiffnessSide: 0.35e6,      // N/m
  frontMax: 0.65,             // m
  rearMax: 0.70,              // m
  sideMax: 0.40,              // m
  minImpulse: 600.0,          // N*s (~1.5 km/h dv)
  minForceG: 3.0,             // g (gentle bumps/pushes never dent or break structure)
  heavyDvLo: 9.0,             // m/s (~32 km/h)
  heavyDvHi: 18.0,            // m/s (~65 km/h)
  engineStart: 150.0,         // kJ/t
  engineFull: 600.0,          // kJ/t
  engineOtherShare: 0.25,
  cabinTotal: 300.0,          // kJ/t into one side -> totaled
  wheelDvLo: 8.5,             // m/s
  wheelDvHi: 17.5,            // m/s
  wheelEnergy: 165.0,         // kJ/t per wheel
  wheelZoneShare: 0.28,
  wheelRadiusM: 0.7,          // impacts this close (plan view) to a wheel hit it directly
  wheelOff: 0.95,             // wheel damage from which the wheel is detached
  totaledEngine: 0.90,
  limpPower: 0.25,            // matches player's limp-home floor
  severityFull: 1200.0,       // kJ/t
  overheatSeverity: 0.50,
  fireSeverity: 0.90,
  smoulderS: 20.0,
  fireGrowS: 45.0,
  headlightKj: 15.0,
  lightsCrush: 0.12,
  flickerS: 2.0,
} as const;

/** `rs::ChassisMaterial`. */
export const MATERIAL_MILD_STEEL = 0;
export const MATERIAL_HIGH_STRENGTH_STEEL = 1;
export const MATERIAL_ALUMINUM_SPACEFRAME = 2;
export const MATERIAL_CARBON_MONOCOQUE = 3;

/** `rs::StructuralSpec` (the part that changes crash behaviour). */
export interface StructuralSpec {
  material: number;
  carbonBodyPanels: boolean;
  rollCage: boolean;
  raceSuspension: boolean;
}

/** The chassis material the web build gives a car from its torsional stiffness (kN-m/deg thresholds from `web/wasm/bridge.cpp`). */
export function inferChassisMaterial(torsionalStiffnessNmPerDeg: number): number {
  const k = torsionalStiffnessNmPerDeg;
  return k >= 42000 ? MATERIAL_CARBON_MONOCOQUE : k >= 32000 ? MATERIAL_ALUMINUM_SPACEFRAME : k >= 26000 ? MATERIAL_HIGH_STRENGTH_STEEL : MATERIAL_MILD_STEEL;
}

/** The spec `rs_create` sets from the car's stiffness alone (no mods): what an unmodified car, and so every AI racer, gets. */
export function inferStructuralSpec(torsionalStiffnessNmPerDeg: number): StructuralSpec {
  const material = inferChassisMaterial(torsionalStiffnessNmPerDeg);
  return { material, carbonBodyPanels: false, rollCage: false, raceSuspension: material === MATERIAL_CARBON_MONOCOQUE };
}

interface MaterialFactors { panelStiffness: number; dentImpulse: number; structural: number; cabin: number; wheelStrength: number; brittleShatter: number }

/** `DamageModel::material_factors()`. */
function materialFactors(spec: StructuralSpec): MaterialFactors {
  const f: MaterialFactors = { panelStiffness: 1, dentImpulse: 1, structural: 1, cabin: 1, wheelStrength: 1, brittleShatter: 0 };
  switch (spec.material) {
    case MATERIAL_HIGH_STRENGTH_STEEL:
      Object.assign(f, { panelStiffness: 1.25, dentImpulse: 1.2, structural: 1.25, cabin: 1.3, wheelStrength: 1.2, brittleShatter: 0.05 });
      break;
    case MATERIAL_ALUMINUM_SPACEFRAME:
      Object.assign(f, { panelStiffness: 1.45, dentImpulse: 1.35, structural: 1.4, cabin: 1.45, wheelStrength: 1.3, brittleShatter: 0.22 });
      break;
    case MATERIAL_CARBON_MONOCOQUE:
      Object.assign(f, { panelStiffness: 2.25, dentImpulse: 2.4, structural: 1.85, cabin: 2.4, wheelStrength: 1.55, brittleShatter: 0.85 });
      break;
  }
  if (spec.carbonBodyPanels) {
    f.panelStiffness *= 1.55;
    f.dentImpulse *= 1.75;
  }
  if (spec.rollCage) {
    f.cabin *= 1.85;
    f.structural *= 1.35;
  }
  if (spec.raceSuspension) f.wheelStrength *= 1.65;
  return f;
}

/** The part of a `data/cars/*.json` the damage model reads. */
export interface CarDamageJson {
  chassis: { mass_kg: number; weight_front: number; wheelbase_m: number; torsional_stiffness_nm_per_deg?: number };
  front_axle: { track_m: number };
  rear_axle: { track_m: number };
}

export interface CoreDamageOptions {
  /** Wheel hubs [left, forward] metres from the CG, order FL FR RL RR. */
  wheels?: ReadonlyArray<readonly [number, number]>;
  spec?: StructuralSpec;
}

/** Mass, hub positions and structural spec for a car, derived exactly as `CarConfig::finalize()` and `rs_create` do. */
export function damageSetupFromCar(car: CarDamageJson): { massKg: number; options: CoreDamageOptions } {
  const L = car.chassis.wheelbase_m, wf = car.chassis.weight_front;
  const xFront = L - wf * L, xRear = -wf * L;           // CG sits wf * L ahead of the rear axle
  const tf = car.front_axle.track_m / 2, tr = car.rear_axle.track_m / 2;
  return {
    massKg: car.chassis.mass_kg,
    options: {
      wheels: [[tf, xFront], [-tf, xFront], [tr, xRear], [-tr, xRear]],
      spec: inferStructuralSpec(car.chassis.torsional_stiffness_nm_per_deg ?? 0),
    },
  };
}

/** A typical two-seat sports car (2.7 m wheelbase, 1.6 m track, CG mid-wheelbase) for callers that do not know the real hub positions. */
const DEFAULT_WHEELS: ReadonlyArray<readonly [number, number]> = [[0.8, 1.35], [-0.8, 1.35], [0.8, -1.35], [-0.8, -1.35]];

/** Exact integral `band_energy(dv, lo, hi)` from `core/src/damage.cpp` (returns J/kg = kJ/t * 1000). */
function bandEnergyJkg(dv: number, lo: number, hi: number): number {
  if (dv <= lo) return 0;
  const part = (u: number) => (u * u * u / 3 - lo * u * u / 2) / (hi - lo);
  if (dv <= hi) return part(dv) - part(lo);
  return part(hi) - part(lo) + 0.5 * (dv * dv - hi * hi);
}

export interface ImpactHitResult {
  zone: number;
  energyKj: number;
  justTotaled: boolean;
  crushDepthM: number;
  /** Impact point in the car's model space (X left, Y up, Z forward). */
  localPoint: { x: number; y: number; z: number };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** `perimeter_node_for_point`: the 8-node crush grid index of a body-frame point (x forward, y left). */
function perimeterNode(x: number, y: number): number {
  if (x > 0.8) return y > 0.45 ? 0 : y < -0.45 ? 2 : 1;        // FL corner, FR corner, front centre
  if (x < -0.8) return y > 0.45 ? 5 : y < -0.45 ? 7 : 6;       // RL corner, RR corner, rear centre
  return y >= 0 ? 3 : 4;                                        // left flank, right flank
}

/**
 * TypeScript mirror of `rs::DamageModel` (`core/src/damage.cpp`), so an AI racer or a Police Interceptor takes a crash the way the
 * player's car does. Same input as the core: each tick a contact with its impulse, then `step(dt)`.
 */
export class CoreDamageSim {
  readonly massKg: number;
  readonly zoneEnergy = [0, 0, 0, 0];        // J, per zone
  readonly crush = [0, 0, 0, 0];             // m
  readonly zone = [0, 0, 0, 0];              // 0..1
  readonly wheel = [0, 0, 0, 0];             // 0..1 (FL, FR, RL, RR)
  /** Structural energy per zone (kJ/t), after the material's strength: `zone_heavy_`. */
  readonly zoneHeavy = [0, 0, 0, 0];
  structuralKjt = 0;                         // sum of zoneHeavy
  engine = 0;                                // 0..1
  severity = 0;                              // 0..1
  smoulder = 0;                              // 0..1
  fire = 0;                                  // 0..1
  fuelLeak = 0;                              // 0..1, speeds the fire up
  totaled = false;
  headlightsBroken = false;
  headlightFlickerT = 0;
  totalEnergyKj = 0;

  private readonly nodeEnergy = [0, 0, 0, 0, 0, 0, 0, 0];   // J, 8-node perimeter grid
  private readonly nodeNorm = [0, 0, 0, 0, 0, 0, 0, 0];     // 0..1
  /** Per-source crash-event accumulator: same 0.15 s window as `DamageModel::events_` in damage.cpp, one per source id. */
  private readonly events = new Map<number, { t: number; j: number }>();
  private clock = 0;
  private readonly wheelPos: ReadonlyArray<readonly [number, number]>;
  private readonly mf: MaterialFactors;

  constructor(massKg = 1520, opts: CoreDamageOptions = {}) {
    this.massKg = massKg > 0 ? massKg : 1520;   // the core takes the spec mass as it is
    this.wheelPos = opts.wheels ?? DEFAULT_WHEELS;
    this.mf = materialFactors(opts.spec ?? { material: MATERIAL_MILD_STEEL, carbonBodyPanels: false, rollCage: false, raceSuspension: false });
  }

  reset() {
    for (const a of [this.zoneEnergy, this.crush, this.zone, this.wheel, this.zoneHeavy, this.nodeEnergy, this.nodeNorm]) a.fill(0);
    this.structuralKjt = 0;
    this.engine = 0;
    this.severity = 0;
    this.smoulder = 0;
    this.fire = 0;
    this.fuelLeak = 0;
    this.totaled = false;
    this.headlightsBroken = false;
    this.headlightFlickerT = 0;
    this.totalEnergyKj = 0;
    this.events.clear();
    this.clock = 0;
  }

  /** Engine power multiplier: `DamageModel::engine_power_factor()`, the limp-home floor included. */
  get powerScale(): number {
    return Math.max(CORE_DAMAGE_PARAMS.limpPower, 1 - 0.7 * this.engine);
  }

  /** Cornering grip multiplier (1.0 intact -> 0.55 wrecked). The AI is a point-mass model, so this is the AI's own mapping of the
   *  wheel / severity state, not a copy of the core's per-wheel tyre factor. */
  get gripScale(): number {
    const avgW = (this.wheel[0] + this.wheel[1] + this.wheel[2] + this.wheel[3]) * 0.25;
    return Math.max(0.55, 1 - avgW * 0.42 - this.severity * 0.12);
  }

  /** Asymmetric front wheel damage causes subtle steering pull (-left / +right). The AI's own mapping, as `gripScale`. */
  get steerPull(): number {
    return (this.wheel[1] - this.wheel[0]) * 0.45;
  }

  /** Aero/body crush drag multiplier (crushed panels increase drag slightly). The AI's own mapping, as `gripScale`. */
  get dragScale(): number {
    return 1 + (this.zone[0] * 0.35 + this.zone[1] * 0.18 + (this.zone[2] + this.zone[3]) * 0.12);
  }

  /** `DamageModel::update(dt)`: steam first; only a wreck goes on to burn, faster with a leaking tank. Plus the headlight flicker. */
  step(dt: number) {
    this.clock += dt;
    if (this.headlightFlickerT > 0) this.headlightFlickerT = Math.max(0, this.headlightFlickerT - dt);
    const p = CORE_DAMAGE_PARAMS;
    if (this.fire > 0) {
      this.fire = Math.min(1, this.fire + (dt * (1 + 1.5 * this.fuelLeak)) / p.fireGrowS);
    } else if (this.severity >= p.overheatSeverity) {
      this.smoulder = Math.min(1, this.smoulder + dt / p.smoulderS);
      if (this.smoulder >= 1 && this.severity >= p.fireSeverity) this.fire = 1e-3;
    }
  }

  /**
   * Apply a crash impulse given speed change `dv` (m/s), model-space impact point `(lx, ly, lz)`
   * (where +Z = front, -Z = rear, +X = left, -X = right), tick `dt`, and contact source id.
   * Mirrors `DamageModel::add_contact` (without the paint-scratch layer).
   */
  addImpact(dv: number, lx: number, ly: number, lz: number, dt: number, sourceId = 1): ImpactHitResult | null {
    if (dv <= 0) return null;
    const p = CORE_DAMAGE_PARAMS, mf = this.mf, m = this.massKg;
    const impulse = dv * m;
    const forceG = impulse / (Math.max(dt, 1e-6) * m * G);
    if (forceG < p.minForceG) return null;        // below it a contact only scuffs paint, which this mirror does not draw

    // Zone: model space +Z front, +X left (the core's body frame is x forward, y left)
    const zone = Math.abs(lz) > 1.2 * Math.abs(lx) ? (lz >= 0 ? ZONE_FRONT : ZONE_REAR) : (lx >= 0 ? ZONE_LEFT : ZONE_RIGHT);

    let ev = this.events.get(sourceId);
    if (!ev) { ev = { t: -1, j: 0 }; this.events.set(sourceId, ev); }
    if (ev.t < 0 || this.clock - ev.t > 0.15) ev.j = 0;   // a new crash event
    ev.t = this.clock;
    const j0 = ev.j;
    const j1 = j0 + impulse;
    ev.j = j1;

    const effMinImpulse = p.minImpulse * mf.dentImpulse;
    const energy = (j: number) => {
      const jj = Math.max(0, j - effMinImpulse);
      return (jj * jj) / (2 * m);
    };
    const de = energy(j1) - energy(j0); // Joules
    if (de <= 0) return null;

    const deKj = de / 1000;
    this.totalEnergyKj += deKj;

    // ---- Layer 1: panel crush, scaled by the material's panel stiffness ----
    this.zoneEnergy[zone] += de;
    const kZone = (zone <= ZONE_REAR ? p.stiffnessFrontRear : p.stiffnessSide) * mf.panelStiffness;
    this.crush[zone] = Math.sqrt((2 * this.zoneEnergy[zone]) / kZone);
    const full = zone === ZONE_FRONT ? p.frontMax : zone === ZONE_REAR ? p.rearMax : p.sideMax;
    this.zone[zone] = Math.min(1, this.crush[zone] / full);

    if (zone === ZONE_FRONT && !this.headlightsBroken && (energy(j1) / 1000 >= p.headlightKj || this.crush[ZONE_FRONT] >= p.lightsCrush)) {
      this.headlightsBroken = true;
      this.headlightFlickerT = p.flickerS;
    }

    // ---- 8-node perimeter grid: only the rear nodes matter here (a punctured tank feeds a fire) ----
    const node = perimeterNode(lz, lx);
    this.nodeEnergy[node] += de;
    const kNode = (node === 3 || node === 4 ? p.stiffnessSide : p.stiffnessFrontRear) * mf.panelStiffness;
    const fullNode = node <= 2 ? p.frontMax : node >= 5 ? p.rearMax : p.sideMax;
    this.nodeNorm[node] = Math.min(1, Math.sqrt((2 * this.nodeEnergy[node]) / kNode) / fullNode);
    const rearTank = Math.max(this.nodeNorm[6], this.nodeNorm[5], this.nodeNorm[7]);
    this.fuelLeak = Math.max(this.fuelLeak, clamp((rearTank - 0.38) / 0.62, 0, 1));

    // ---- Layer 2: structure. Only the part of the event above the bands (J/kg === kJ/t), scaled by the material ----
    const dv0 = Math.max(0, j0 - p.minImpulse) / m;
    const dv1 = Math.max(0, j1 - p.minImpulse) / m;
    const heavy = (bandEnergyJkg(dv1, p.heavyDvLo, p.heavyDvHi) - bandEnergyJkg(dv0, p.heavyDvLo, p.heavyDvHi)) / mf.structural;
    const wheelBand = bandEnergyJkg(dv1, p.wheelDvLo, p.wheelDvHi) - bandEnergyJkg(dv0, p.wheelDvLo, p.wheelDvHi);
    this.zoneHeavy[zone] += heavy;
    const total = this.zoneHeavy[0] + this.zoneHeavy[1] + this.zoneHeavy[2] + this.zoneHeavy[3];
    this.structuralKjt = total;

    // Engine: front hits in full, a share of the rest
    const bay = this.zoneHeavy[ZONE_FRONT] + p.engineOtherShare * (total - this.zoneHeavy[ZONE_FRONT]);
    this.engine = clamp((bay - p.engineStart) / (p.engineFull - p.engineStart), 0, 1);

    // Wheels: a direct hit within wheelRadiusM (plan view) of a hub, falling off linearly with distance, plus the share of the
    // zone's structural load that its wheels carry; scaled by the material and race suspension
    const effWheelEnergy = p.wheelEnergy * mf.wheelStrength;
    for (let w = 0; w < 4; w++) {
      const [wl, wf] = this.wheelPos[w];
      const dist = Math.hypot(lz - wf, lx - wl);
      let ew = dist < p.wheelRadiusM ? (1 - dist / p.wheelRadiusM) * wheelBand : 0;
      const inZone = zone === ZONE_FRONT ? w < 2 : zone === ZONE_REAR ? w >= 2 : zone === ZONE_LEFT ? w % 2 === 0 : w % 2 === 1;
      if (inZone) ew += p.wheelZoneShare * heavy;
      this.wheel[w] = Math.min(1, this.wheel[w] + ew / effWheelEnergy);
    }

    this.severity = clamp(Math.max(this.engine, total / p.severityFull), 0, 1);

    // Totaled: engine wrecked, cabin crushed (protected by a roll cage / carbon tub), three wheels gone, or the shell wrecked
    const wasTotaled = this.totaled;
    if (!this.totaled) {
      const deadWheels = this.wheel.filter((v) => v >= p.wheelOff).length;
      if (
        this.engine >= p.totaledEngine ||
        Math.max(this.zoneHeavy[ZONE_LEFT], this.zoneHeavy[ZONE_RIGHT]) >= p.cabinTotal * mf.cabin ||
        deadWheels >= 3 ||
        total >= p.severityFull
      ) {
        this.totaled = true;
      }
    }

    return {
      zone,
      energyKj: deKj,
      justTotaled: !wasTotaled && this.totaled,
      crushDepthM: this.crush[zone],
      localPoint: { x: lx, y: ly, z: lz },
    };
  }
}
