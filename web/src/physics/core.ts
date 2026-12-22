// Typed wrapper over the WASM bridge (web/wasm/bridge.cpp). Buffer offsets mirror that file.
// Everything here is already in three.js world axes: the bridge does all axis conversion.
import createRsCore from './rs_core.js';
import wasmUrl from './rs_core.wasm?url';

interface RsModule {
  HEAPF64: Float64Array;
  stringToNewUTF8(s: string): number;
  UTF8ToString(p: number): string;
  _free(p: number): void;
  _rs_create(json: number): number;
  _rs_last_error(): number;
  _rs_buffer(id: number): number;
  _rs_info(id: number): void;
  _rs_reset_motion(id: number, speed: number, gear: number): void;
  _rs_set_atmosphere(id: number, airC: number, trackC: number, altitudeM: number, humidity: number): void;
  _rs_set_road_water(id: number, mm: number): void;
  _rs_set_street_surface(id: number, roadClass: number, rainMmPerHr: number, enableMicro: number): void;
  _rs_weather_configure(preset: number, seed: number, localHour: number, latitudeDeg: number, dayOfYear: number,
                        timeScale: number, baseAirC: number, baseWindMps: number, windDirDeg: number): void;
  _rs_weather_configure_region(region: number, dayOfYear: number, localHour: number, seed: number,
                               timeScale: number, customLatDeg: number, customLonDeg: number): void;
  _rs_weather_configure_live(latDeg: number, dayOfYear: number, localHour: number, airC: number, humidity: number,
                             baroKpa: number, windMps: number, windDirDeg: number, cloud01: number,
                             rainMmHr: number, forecast15m: number, forecast30m: number,
                             seed: number, timeScale: number): void;
  _rs_weather_step(dt: number): void;
  _rs_dyno_begin(id: number): void;
  _rs_dyno_end(id: number): void;
  _rs_dyno_reset_meter(id: number): void;
  _rs_dyno_step(id: number, dt: number): void;
  _rs_dyno_curve(id: number): number;
  _rs_cluster_sweep(id: number): void;
  _rs_incandescence(tempC: number, emissivity: number): number;
  _rs_set_turbo_stage(id: number, stage: number): void;
  _rs_set_structural_spec(id: number, material: number, carbonPanels: number, rollCage: number, raceSusp: number): void;
  _rs_aero_traffic_buffer(id: number): number;
  _rs_set_aero_traffic(id: number, count: number, simTimeS: number): void;
  _rs_rays(id: number): void;
  _rs_rays_patch(id: number): void;
  _rs_step(id: number, dt: number): void;
  _rs_step_patch(id: number, dt: number): void;
  _rs_contact(id: number, x: number, y: number, z: number, impulse: number, other: number): void;
  _rs_damage(id: number): void;
  _rs_repair(id: number): void;
  _rs_race_create(json: number, laps: number): number;
  _rs_race_buffer(): number;
  _rs_race_add(x: number, y: number, z: number): number;
  _rs_race_update(car: number, x: number, y: number, z: number, time: number): void;
  _rs_campaign_load(json: number): number;
  _rs_campaign_state_json(): number;
  _rs_campaign_load_save(json: number): number;
  _rs_campaign_select_sponsor(id: number): number;
  _rs_campaign_record_result(chapterId: number, finishPos: number, incidents: number, cleanRace: number): number;
  _rs_upgrade_eval_json(carJson: number, ecu: number, ind: number, wt: number, susp: number, aero: number, brk: number, trn: number, tyr: number): number;
  _rs_apply_upgrade_to_car(id: number, ecu: number, ind: number, wt: number, susp: number, aero: number, brk: number, trn: number, tyr: number): number;
  _rs_apply_setup_preset(id: number, presetKind: number): number;
  _rs_apply_pit_service(id: number, compoundKind: number, targetFuelL: number, changeTyres: number, repairDamage01: number): number;
  _rs_crew_chief_eval(id: number, simTimeS: number, roadWaterMm: number, sectorYellow: number, heatLevel: number, bossClose: number): number;
}

let mod: RsModule | null = null;

// Incandescence of hot metal from the core (rs::incandescence: Planck x emissivity over the CIE curves), cached per
// whole degree C: [luminance, r, g, b] in nits (linear sRGB). Same numbers the Unreal material takes.
const glowCache = new Float64Array(1400 * 4).fill(-1);
export function incandescence(tempC: number): Float64Array {
  const t = Math.max(0, Math.min(1399, Math.round(tempC)));
  if (glowCache[t * 4] < 0) {
    const p = mod!._rs_incandescence(t, 0.8) >> 3;
    for (let k = 0; k < 4; k++) glowCache[t * 4 + k] = mod!.HEAPF64[p + k];
  }
  return glowCache.subarray(t * 4, t * 4 + 4);
}
export interface UpgradeBuildInput {
  ecuStage?: number;
  induction?: number;         // 0=Stock, 1=StreetTurbo, 2=SportTwinScroll, 3=RaceTwinTurbo, 4=Supercharger
  weightStage?: number;
  suspensionStage?: number;
  aeroStage?: number;
  brakes?: number;            // 0=Stock, 1=SportIron, 2=CarbonCeramic, 3=CarbonCarbon
  transmission?: number;      // 0=Stock, 1=DogBox, 2=DCT
  tyres?: number;             // 0=Stock, 1=Street, 2=SemiSlick, 3=RacingSlick
}

export interface UpgradePiSummary {
  pi: number;
  car_class: string;
  peak_hp: number;
  peak_torque_nm: number;
  mass_kg: number;
  hp_per_ton: number;
  est_0_100_s: number;
  downforce_250_kg: number;
  cost_cr: number;
}

export interface CrewCalloutEvent {
  kind: number;
  priority: number;
  key: string;
  text: string;
  time_s: number;
}

function withUtf8<T>(s: string, fn: (ptr: number) => T): T {
  const ptr = mod!.stringToNewUTF8(s);
  try { return fn(ptr); } finally { mod!._free(ptr); }
}

/** Load the 5-Act Story Campaign JSON into C++20 WASM CampaignEngine. */
export function loadCampaignWasm(campaignJson: string): boolean {
  if (!mod) return false;
  return withUtf8(campaignJson, (p) => mod!._rs_campaign_load(p) === 0);
}

/** Read current Story Campaign save/progression state directly from WASM. */
export function getCampaignStateWasm(): Record<string, unknown> {
  if (!mod) return {};
  return JSON.parse(mod.UTF8ToString(mod._rs_campaign_state_json()));
}

/** Restore a saved Story Campaign JSON string into WASM. */
export function loadCampaignSaveWasm(saveJson: string): boolean {
  if (!mod) return false;
  return withUtf8(saveJson, (p) => mod!._rs_campaign_load_save(p) === 0);
}

/** Select an active Story Campaign sponsor contract inside WASM. */
export function selectCampaignSponsorWasm(sponsorId: string): boolean {
  if (!mod) return false;
  return withUtf8(sponsorId, (p) => mod!._rs_campaign_select_sponsor(p) === 1);
}

/** Record a chapter race finish in C++20 WASM CampaignEngine and get rewards/unlocks. */
export function recordCampaignResultWasm(chapterId: string, finishPos: number, incidents = 0, cleanRace = true): Record<string, unknown> {
  if (!mod) return {};
  return withUtf8(chapterId, (p) => JSON.parse(mod!.UTF8ToString(mod!._rs_campaign_record_result(p, finishPos, incidents, cleanRace ? 1 : 0))));
}

/** Preview real physics Performance Index & dyno HP/downforce for an UpgradeBuild on any car JSON. */
export function evaluateUpgradeWasm(carJson: string, b: UpgradeBuildInput): UpgradePiSummary {
  return withUtf8(carJson, (p) => JSON.parse(mod!.UTF8ToString(mod!._rs_upgrade_eval_json(
    p, b.ecuStage ?? 0, b.induction ?? 0, b.weightStage ?? 0, b.suspensionStage ?? 0,
    b.aeroStage ?? 0, b.brakes ?? 0, b.transmission ?? 0, b.tyres ?? 0,
  ))));
}

/** Apply real physics upgrades directly to a live WASM car id. */
export function applyUpgradeToCarWasm(carId: number, b: UpgradeBuildInput): UpgradePiSummary {
  return JSON.parse(mod!.UTF8ToString(mod!._rs_apply_upgrade_to_car(
    carId, b.ecuStage ?? 0, b.induction ?? 0, b.weightStage ?? 0, b.suspensionStage ?? 0,
    b.aeroStage ?? 0, b.brakes ?? 0, b.transmission ?? 0, b.tyres ?? 0,
  )));
}

/** Apply a validated engineering setup preset (0=Safe, 1=Aggressive, 2=Wet) to a live WASM car. */
export function applySetupPresetWasm(carId: number, presetKind: 0 | 1 | 2): boolean {
  return !!mod && mod._rs_apply_setup_preset(carId, presetKind) === 0;
}

/** Execute a physical pit stop service (compound 0..4, refuel, fresh tyres, damage repair); returns stop duration (s). */
export function applyPitServiceWasm(carId: number, compoundKind: number, targetFuelL: number, changeTyres = true, repairDamage01 = 0): number {
  if (!mod) return 0;
  return mod._rs_apply_pit_service(carId, compoundKind, targetFuelL, changeTyres ? 1 : 0, repairDamage01);
}

/** Poll C++20 CrewChiefEngine for live spotter / tyre / rain / fuel / police callouts (returns null when silent). */
export function evaluateCrewChiefWasm(
  carId: number, simTimeS: number, roadWaterMm = 0, sectorYellow = false, heatLevel = 0, bossClose = false,
): CrewCalloutEvent | null {
  if (!mod) return null;
  const raw = mod.UTF8ToString(mod._rs_crew_chief_eval(
    carId, simTimeS, roadWaterMm, sectorYellow ? 1 : 0, heatLevel, bossClose ? 1 : 0,
  ));
  return raw ? (JSON.parse(raw) as CrewCalloutEvent) : null;
}

export async function loadCore(): Promise<void> {
  mod = (await createRsCore({ locateFile: () => wasmUrl })) as RsModule;
}

/** Configure the shared C++17 OpenGrid Dynamic Weather mesoscale weather engine (identical to UE 5.8). */
export function configureWeather(preset: number, seed = 1337, localHour = 22.5, latitudeDeg = 40.75,
                                 dayOfYear = 172, timeScale = 4.0, baseAirC = 19.0, baseWindMps = 4.8,
                                 windDirDeg = 245.0): void {
  mod?._rs_weather_configure(preset, seed, localHour, latitudeDeg, dayOfYear, timeScale, baseAirC, baseWindMps, windDirDeg);
}

/** Configure weather from NOAA/WMO real-world climatology for a city or circuit (0=NYC .. 11=Athens, 12=CustomLatLon). */
export function configureWeatherRegion(region: number, dayOfYear = 172, localHour = 14.0, seed = 1337,
                                       timeScale = 4.0, customLatDeg = 40.75, customLonDeg = -73.99): void {
  mod?._rs_weather_configure_region(region, dayOfYear, localHour, seed, timeScale, customLatDeg, customLonDeg);
}

/** Configure weather directly from a live real-world meteorological observation (Open-Meteo / NOAA / METAR). */
export function configureWeatherLive(obs: {
  latDeg: number; dayOfYear: number; localHour: number; airC: number; humidity: number; baroKpa: number;
  windMps: number; windDirDeg: number; cloud01: number; rainMmHr: number;
  forecast15m?: number; forecast30m?: number; seed?: number; timeScale?: number;
}): void {
  mod?._rs_weather_configure_live(
    obs.latDeg, obs.dayOfYear, obs.localHour, obs.airC, obs.humidity, obs.baroKpa,
    obs.windMps, obs.windDirDeg, obs.cloud01, obs.rainMmHr,
    obs.forecast15m ?? -1, obs.forecast30m ?? -1, obs.seed ?? 1337, obs.timeScale ?? 4.0,
  );
}

/** Advance OpenGrid Dynamic Weather storm advection, solar-thermal asphalt, wind gusts & 2D hydrology by dt (s). */
export function stepWeather(dt: number): void {
  mod?._rs_weather_step(dt);
}

export interface RawInput {
  steer: number; throttle: number; brake: number; clutch: number; handbrake: number; lineLock?: number;
  shiftUp: boolean; shiftDown: boolean; device: 0 | 1 | 2;
  /** H-pattern shifter: gear index the lever is in (0 R, 1 N, 2 1st ...); undefined / -99 = no shifter */
  directGear?: number;
  /** Optional physics corner target speed (m/s) from DrivingLine lookahead (<= 0 = disabled) */
  recommendedSpeedMs?: number;
}
export interface AssistToggles {
  abs: boolean; tc: boolean; esc: boolean; autoGearbox: boolean;
  /** strengths (assists.ts levels): ABS / TC wheel-slip targets, countersteer gain; 0 / absent = core default / off */
  absSlip?: number; tcSlip?: number; countersteer?: number;
  /** physics-up controller steering filter (0=Off, 1=Sim, 2=Assisted; wheels stay 1:1) */
  steeringAssist?: 0 | 1 | 2;
  /** physics-up corner braking assist (0=Off, 1=Low, 2=High) */
  brakingAssist?: 0 | 1 | 2;
  /** auto-clutch assist (default 'perfect'): 'off' = you work a real clutch pedal */
  autoClutch?: 'off' | 'perfect';
}

export interface CarInfo {
  mass: number; inertia: [number, number, number]; cgHeight: number;
  redline: number; idle: number; surfaces: { asphalt: number; pavement: number; wall: number }; driven: { front: boolean; rear: boolean };
}

export class CoreCar {
  readonly id: number;
  readonly info: CarInfo;
  private _buf: Float64Array | null = null;
  private _raysBuf: Float64Array | null = null;
  private _raysPatchBuf: Float64Array | null = null;
  private _aeroTrafficBuf: Float64Array | null = null;
  private _ptr = 0;
  private _aeroTrafficPtr = 0;

  constructor(json: string) {
    if (!mod) throw new Error('loadCore() first');
    const p = mod.stringToNewUTF8(json);
    this.id = mod._rs_create(p);
    mod._free(p);
    if (this.id < 0) throw new Error('car config: ' + mod.UTF8ToString(mod._rs_last_error()));
    this._ptr = mod._rs_buffer(this.id);
    this._aeroTrafficPtr = mod._rs_aero_traffic_buffer(this.id);
    mod._rs_info(this.id);
    const b = this.buf;
    this.info = {
      mass: b[0], inertia: [b[1], b[2], b[3]], cgHeight: b[4], redline: b[7], idle: b[8],
      surfaces: { asphalt: b[9], pavement: b[10], wall: b[11] },
      driven: { front: b[12] > 0.5, rear: b[13] > 0.5 },
    };
  }

  // Cached view over WASM heap: only re-wrapped if WASM memory grows and detaches the old buffer.
  get buf(): Float64Array {
    const m = mod!;
    if (!this._buf || this._buf.buffer !== m.HEAPF64.buffer) {
      this._buf = new Float64Array(m.HEAPF64.buffer, this._ptr, 496);
      this._raysBuf = this._buf.subarray(16, 40);
      this._raysPatchBuf = this._buf.subarray(280, 352);
    }
    return this._buf;
  }

  resetMotion(speed: number, gear = -1) { mod!._rs_reset_motion(this.id, speed, gear); }

  /** Live ISA climate & asphalt temperature -> C++ air density, NA/turbo power, and road-to-tread conduction. */
  setAtmosphere(airC: number, trackC: number, altitudeM = 15, humidity = 0.5) {
    mod!._rs_set_atmosphere(this.id, airC, trackC, altitudeM, humidity);
  }

  /** Rain water film on the road (mm): wet grip and aquaplaning in the core (0 = dry). */
  setRoadWater(mm: number) { mod!._rs_set_road_water(this.id, mm); }

  /** Live city-street evolution & ISO 8608 urban micro-roughness (0=Highway, 1=CityAvenue, 2=Worn, 3=Cobble). */
  setStreetSurface(roadClass = 1, rainMmPerHr = 0, enableMicro = true) {
    mod!._rs_set_street_surface(this.id, Math.max(0, Math.min(3, Math.round(roadClass))), Math.max(0, rainMmPerHr), enableMicro ? 1 : 0);
  }

  /** Forced-induction turbo stage (0 = NA, 1..3 = Stage 1-3 turbocharger with spool & BOV flutter). */
  setTurboStage(stage: number) {
    mod!._rs_set_turbo_stage(this.id, Math.max(0, Math.min(3, Math.round(stage))));
  }

  /** Structural material & aftermarket reinforcements (0=Steel, 1=HSS, 2=Aluminum, 3=CarbonMonocoque). */
  setStructuralSpec(material: number, carbonPanels = false, rollCage = false, raceSusp = false) {
    mod!._rs_set_structural_spec(
      this.id,
      Math.max(0, Math.min(3, Math.round(material))),
      carbonPanels ? 1 : 0,
      rollCage ? 1 : 0,
      raceSusp ? 1 : 0,
    );
  }

  /**
   * Feed nearby rival/traffic vehicles into the C++20 3D multi-car aerodynamic wake solver
   * (crosswind-advected slipstream, multi-car drafting train, bidirectional tandem push-draft,
   * side-drafting, Bernoulli lateral suction, dirty-air balance shift, vortex buffeting & thermal wake).
   */
  setAeroTraffic(
    cars: ReadonlyArray<{
      px: number; py: number; pz: number;
      vx: number; vy: number; vz: number;
      fx: number; fy: number; fz: number;
      cdA?: number; clA?: number; widthM?: number;
    }>,
    simTimeS: number,
  ) {
    const m = mod!;
    if (!this._aeroTrafficBuf || this._aeroTrafficBuf.buffer !== m.HEAPF64.buffer) {
      this._aeroTrafficBuf = new Float64Array(m.HEAPF64.buffer, this._aeroTrafficPtr, 16 * 12);
    }
    const n = Math.min(16, cars.length);
    const dst = this._aeroTrafficBuf;
    for (let i = 0; i < n; i++) {
      const c = cars[i], o = 12 * i;
      dst[o] = c.px; dst[o + 1] = c.py; dst[o + 2] = c.pz;
      dst[o + 3] = c.vx; dst[o + 4] = c.vy; dst[o + 5] = c.vz;
      dst[o + 6] = c.fx; dst[o + 7] = c.fy; dst[o + 8] = c.fz;
      dst[o + 9] = c.cdA ?? 0.68;
      dst[o + 10] = c.clA ?? 0.35;
      dst[o + 11] = c.widthM ?? 1.90;
    }
    m._rs_set_aero_traffic(this.id, n, simTimeS);
  }

  /** Crash input for the current tick: point in three world, impulse N s, other object id. */
  contact(p: { x: number; y: number; z: number }, impulse: number, other: number) {
    mod!._rs_contact(this.id, p.x, p.y, p.z, impulse, other);
  }

  repair() { mod!._rs_repair(this.id); }

  damage(): Damage {
    mod!._rs_damage(this.id);
    const b = this.buf;
    const a = (o: number) => [b[o], b[o + 1], b[o + 2], b[o + 3]];
    return {
      crush: a(200), zone: a(204), wheel: a(208), engine: b[212], lastKj: b[213],
      lastPoint: [b[214], b[215], b[216]], lastZone: b[217], impacts: b[218], totaled: b[219] > 0.5, totalKj: b[220],
      smoulder: b[221], fire: b[222], brakes: b[223], brakesFailed: b[224] > 0.5, severity: b[225],
      paintScratch: [b[446], b[447], b[448], b[449], b[450], b[451], b[452], b[453]],
      shatter: [b[454], b[455], b[456], b[457]],
      wheelDetached: [b[458] > 0.5, b[459] > 0.5, b[460] > 0.5, b[461] > 0.5],
      coolantLeak: b[462], coolantDripLps: b[463],
      oilLeak: b[464], oilDripLps: b[465],
      fuelLeak: b[466], fuelDripLps: b[467],
      coolantLevel: b[468], oilLevel: b[469],
      scratchEvents: b[470], chassisMaterial: b[471],
    };
  }

  /** state: pos(3) quat xyzw(4) vel(3) angvel(3). Returns ray from/to per wheel (FL, FR, RL, RR). */
  rays(state: ArrayLike<number>): Float64Array {
    const b = this.buf;
    for (let i = 0; i < 13; i++) b[i] = state[i];
    mod!._rs_rays(this.id);
    return this._raysBuf!;
  }

  /** Multi-point 3-ray longitudinal curb contact patch per wheel (12 rays = 72 doubles: 4 wheels x 3 rays x [from,to]). */
  raysPatch(state: ArrayLike<number>): Float64Array {
    const b = this.buf;
    for (let i = 0; i < 13; i++) b[i] = state[i];
    mod!._rs_rays_patch(this.id);
    return this._raysPatchBuf!;
  }

  /** contacts: 4 x [hit, px, py, pz, nx, ny, nz, surface]. Returns the output view (see bridge). */
  step(contacts: ArrayLike<number>, raw: RawInput, assists: AssistToggles, dt: number): Float64Array {
    const b = this.buf;
    for (let i = 0; i < 32; i++) b[48 + i] = contacts[i];
    b[80] = raw.steer; b[81] = raw.throttle; b[82] = raw.brake; b[83] = raw.clutch; b[84] = raw.handbrake;
    b[85] = raw.shiftUp ? 1 : 0; b[86] = raw.shiftDown ? 1 : 0; b[87] = raw.device;
    b[88] = +assists.abs; b[89] = +assists.tc; b[90] = +assists.esc; b[91] = +assists.autoGearbox;
    b[93] = assists.absSlip ?? 0; b[94] = assists.tcSlip ?? 0; b[95] = assists.countersteer ?? 0;
    b[92] = raw.directGear ?? -99;
    b[41] = raw.lineLock ?? 0;
    b[40] = assists.autoClutch === 'off' ? -1 : 0;
    b[42] = assists.steeringAssist ?? 0;
    b[43] = assists.brakingAssist ?? 0;
    b[44] = raw.recommendedSpeedMs ?? -1;
    mod!._rs_step(this.id, dt);
    return b;
  }

  // ---- Garage dyno (core rs/dyno.hpp): the same car on a flat virtual road under straps; see the bridge for slots.
  /** Dashboard needles (core rs/cluster.hpp): tach / speedo pointer positions, limiter cut, dial ranges. */
  cluster() {
    const b = this.buf;
    return { tachRpm: b[420], speedoKmh: b[421], limiterCut: b[422] > 0.5, tachMaxRpm: b[423], speedoMaxKmh: b[424] };
  }
  /** Key on: needle sweep to full scale and back (cluster self-test). */
  clusterSweep() { mod!._rs_cluster_sweep(this.id); }

  dynoBegin() { mod!._rs_dyno_begin(this.id); }
  dynoEnd() { mod!._rs_dyno_end(this.id); }
  dynoResetMeter() { mod!._rs_dyno_reset_meter(this.id); }
  dynoStep(raw: RawInput, assists: AssistToggles, dt: number): Float64Array {
    this.writeInputs(raw, assists);
    mod!._rs_dyno_step(this.id, dt);
    return this.buf;
  }
  /** Live and peak readings (SI units: W, Nm, m/s, s). */
  dynoReadout() {
    const b = this.buf;
    return { rpm: b[407], speed: b[408], wheelPower: b[409], crankTorque: b[410], peakPower: b[411], peakPowerRpm: b[412],
      peakTorque: b[413], peakTorqueRpm: b[414], topSpeed: b[415], zeroTo100: b[416], distance: b[417], wheelForce: b[418] };
  }
  /** Body pose of the virtual road car (three world): position xyz, quaternion xyzw. */
  dynoPose(): Float64Array { return this.buf.subarray(400, 407); }
  /** Power / torque curve: [rpm, wheel power W, crank torque Nm] per 100 rpm with a full-throttle reading. */
  dynoCurve(): [number, number, number][] {
    const p = mod!._rs_dyno_curve(this.id) >> 3, h = mod!.HEAPF64, n = h[p], out: [number, number, number][] = [];
    for (let i = 0; i < n; i++) out.push([h[p + 1 + 3 * i], h[p + 2 + 3 * i], h[p + 3 + 3 * i]]);
    return out;
  }

  private writeInputs(raw: RawInput, assists: AssistToggles) {
    const b = this.buf;
    b[80] = raw.steer; b[81] = raw.throttle; b[82] = raw.brake; b[83] = raw.clutch; b[84] = raw.handbrake;
    b[85] = raw.shiftUp ? 1 : 0; b[86] = raw.shiftDown ? 1 : 0; b[87] = raw.device;
    b[88] = +assists.abs; b[89] = +assists.tc; b[90] = +assists.esc; b[91] = +assists.autoGearbox;
    b[93] = assists.absSlip ?? 0; b[94] = assists.tcSlip ?? 0; b[95] = assists.countersteer ?? 0;
    b[92] = raw.directGear ?? -99;
    b[41] = raw.lineLock ?? 0;
    b[40] = assists.autoClutch === 'off' ? -1 : 0;
    b[42] = assists.steeringAssist ?? 0;
    b[43] = assists.brakingAssist ?? 0;
    b[44] = raw.recommendedSpeedMs ?? -1;
  }

  /** Multi-point curb patch step: contacts12 = 12 x [hit, px, py, pz, nx, ny, nz, surface] (96 doubles). */
  stepPatch(contacts12: ArrayLike<number>, raw: RawInput, assists: AssistToggles, dt: number): Float64Array {
    const b = this.buf;
    for (let i = 0; i < 96; i++) b[280 + i] = contacts12[i];
    b[80] = raw.steer; b[81] = raw.throttle; b[82] = raw.brake; b[83] = raw.clutch; b[84] = raw.handbrake;
    b[85] = raw.shiftUp ? 1 : 0; b[86] = raw.shiftDown ? 1 : 0; b[87] = raw.device;
    b[88] = +assists.abs; b[89] = +assists.tc; b[90] = +assists.esc; b[91] = +assists.autoGearbox;
    b[93] = assists.absSlip ?? 0; b[94] = assists.tcSlip ?? 0; b[95] = assists.countersteer ?? 0;
    b[92] = raw.directGear ?? -99;
    b[41] = raw.lineLock ?? 0;
    b[40] = assists.autoClutch === 'off' ? -1 : 0;
    b[42] = assists.steeringAssist ?? 0;
    b[43] = assists.brakingAssist ?? 0;
    b[44] = raw.recommendedSpeedMs ?? -1;
    mod!._rs_step_patch(this.id, dt);
    return b;
  }
}

export interface Damage {
  crush: number[]; zone: number[]; wheel: number[]; engine: number; lastKj: number;
  lastPoint: [number, number, number]; lastZone: number; impacts: number; totaled: boolean; totalKj: number;
  /** engine bay: smoke phase 0..1, then fire 0..1 (grows); brakes: effectiveness 1..0, failed = none at all */
  smoulder: number; fire: number; brakes: number; brakesFailed: boolean; severity: number;
  /** 8-node localized clearcoat/paint scratches (FL, FC, FR, L, R, RL, RC, RR), brittle composite shatter, fluid leaks */
  paintScratch: number[]; shatter: number[]; wheelDetached: boolean[];
  coolantLeak: number; coolantDripLps: number;
  oilLeak: number; oilDripLps: number;
  fuelLeak: number; fuelDripLps: number;
  coolantLevel: number; oilLevel: number;
  scratchEvents: number; chassisMaterial: number;
}

// Output offsets (bridge.cpp, rs_step)
export const OUT = {
  /** dashboard (rs/cluster.hpp): tach / speedo pointer, limiter cut 0/1, dial ends */
  tachNeedle: 420, speedoNeedle: 421, limiterCut: 422, tachMax: 423, speedoMax: 424,
  waterNeedle: 425, oilNeedle: 426, boostNeedle: 427, lamps: 428, turbo: 429, speedIndicated: 430,
  force: 96, torque: 99, speed: 102, rpm: 103, gear: 104, sideslip: 105, stalled: 106,
  throttle: 107, brake: 108, steer: 109, abs: 113, tc: 114, esc: 115, steerTorque: 116,
  wheel: (i: number) => 120 + 12 * i,   // centre xyz, steer, spin, contact, load, slipRatio, slipAngle, compression, angVel, surface
  wheelExt: (i: number) => 168 + 4 * i, // mz (N m), camber (rad), core temperature (C), wear (0..1)
  brakeTemp: (i: number) => 184 + i,    // brake disc temperature, C
  treadSurface: (i: number) => 188 + i, // tread surface temperature, C
  pressure: (i: number) => 192 + i,     // tyre pressure, kPa gauge
  padMu: (i: number) => 196 + i,        // brake pad friction vs. its working range (< 1: cold or fading)
  // Extended Simcenter Tire 2606 & AAA telemetry [226..273]
  tireInner: (i: number) => 226 + i,    // inner rib tread temperature, C
  tireMiddle: (i: number) => 230 + i,   // middle rib tread temperature, C
  tireOuter: (i: number) => 234 + i,    // outer rib tread temperature, C
  tireFlash: (i: number) => 238 + i,    // WLF micro-asperity flash temperature, C
  flatSpot: (i: number) => 242 + i,     // brake-lockup flat-spot depth, mm
  cavityGain: (i: number) => 246 + i,   // Simcenter 2606 ~225 Hz toroidal cavity boom gain 0..1
  cavityLowHz: 250,                     // Doppler-split lower cavity frequency, Hz
  cavityHighHz: 251,                    // Doppler-split upper cavity frequency, Hz
  boostBar: 252,                        // turbo boost pressure, bar
  bovVenting: 253,                      // turbo blow-off valve flutter trigger (0/1)
  shiftCut: 254,                        // dog-box / DCT ignition-cut backfire trigger (0/1)
  drsActive: 255,                       // active aero DRS low-drag active (0/1)
  airbrakeActive: 256,                  // active aero high-downforce airbrake active (0/1)
  splitterStalled: 257,                 // ground-effect front splitter stall (0/1)
  oilTemp: 258,                         // engine oil temperature, C
  intakeAirTemp: 259,                   // intercooler intake air temperature, C
  fuelLiters: 260,                      // remaining fuel tank volume, L
  chassisTwist: 261,                    // frame torsional twist angle, deg
  brakeVaporSponge: 262,                // DOT 4 brake fluid boiling vapor-lock sponge 0..0.55
  airDensity: 263,                      // live ISA atmospheric air density, kg/m^3
  aycMoment: 264,                       // active torque-vectoring E-Diff yaw moment, N m
  blistering: (i: number) => 265 + i,   // internal rubber blistering 0..1
  graining: (i: number) => 269 + i,     // cold-tire surface graining 0..1
  treadPitchHz: 273,                    // tread block impact pitch frequency, Hz
  massKg: 274,                          // current total mass: spec (full tank) minus burnt fuel, kg
  clutchTemp: 275,                      // physical clutch friction disc temperature, C
  clutchHealth: 276,                    // clutch lining health, 0..1
  gearboxHealth: 277,                   // gearbox synchro & tooth health, 0..1
  missedShifts: 278,                    // cumulative missed shifts / tooth pop-outs counter
  gearGrind: 279,                       // active synchro / dog-tooth grind flag (0/1)
  // Dynamic kinematic suspension & 3-node tire telemetry [376..385] (camber is at wheelExt(i) + 1)
  wheelToe: (i: number) => 376 + i,     // dynamic alignment toe-in (+ = toe-in), rad
  rollCentreFront: 380,                 // dynamic front axle kinematic roll-centre height, m
  rollCentreRear: 381,                  // dynamic rear axle kinematic roll-centre height, m
  tireInnerAir: (i: number) => 382 + i, // cavity inner-air temperature (Node 3), C
  // Live 2D aero ride-height / pitch balance + dynamic street surface telemetry [386..391]
  frontRideHeight: 386,                 // live front splitter ride height, m
  rearRideHeight: 387,                  // live rear diffuser ride height, m
  aeroBalanceFront: 388,                // live front aerodynamic downforce balance share, 0..1
  diffuserStalled: 389,                 // rear underbody diffuser rake-stall flag (0/1)
  streetRubber: 390,                    // dynamic street rubber laydown under tyres, 0..1
  streetMarbles: 391,                   // off-line rubber marbles & street grit under tyres, 0..1
  // Physical steering column + speed-sensitive power steering & hydraulic torque converter [392..397]
  steeringColumnTorque: 392,            // driver steering-wheel rim torque, N m
  steeringAssistTorque: 393,            // hydraulic/EPS assist torque at rack, N m
  powerSteeringGain: 394,               // active speed-sensitive boost share, 0..1
  tcSlipRatio: 395,                     // torque converter turbine/pump speed ratio SR
  tcTorqueRatio: 396,                   // torque converter torque multiplication TR(SR)
  tcLockupEngaged: 397,                 // torque converter TCC mechanical lock-up clutch (0/1)
  drivelineClunk: 398,                  // mechanical backlash / dog-box / AMT shift engagement clunk, N m
  gearWhineHz: 399,                     // transmission tooth-mesh frequency, Hz
  transmissionType: 431,                // 0=HPattern, 1=DogBox, 2=DCT, 3=AutoTC, 4=AMT
  autoBlip: 432,                        // closed-loop electronic downshift auto-blip active (0/1)
  // OpenGrid Dynamic Weather mesoscale weather telemetry at car position [433..445]
  weatherRainMmHr: 433,                 // local advecting rainfall intensity, mm/hr
  weatherCloudCover: 434,               // local cloud coverage 0..1
  weatherTrackTempC: 435,               // asphalt slab temperature from solar/cloud/rain energy balance, C
  weatherAirTempC: 436,                 // local ambient air temperature, C
  weatherHumidity: 437,                 // local relative humidity 0..1
  weatherBaroKpa: 438,                  // local barometric pressure, kPa
  weatherWindMps: 439,                  // live gusting wind speed, m/s
  weatherPuddleMm: 440,                 // local standing puddle depth, mm
  weatherVisibilityM: 441,              // meteorological visibility, m
  weatherSolarWm2: 442,                 // surface solar irradiance, W/m^2
  weatherLightning: 443,                // convective lightning flash intensity 0..1
  weatherWetness: 444,                  // shader/MPC asphalt wetness 0..1
  weatherDryingLine: 445,               // tyre-wake drying groove factor 0..1
  // Live 3D multi-car slipstream, tandem push-draft, side-draft, dirty air & thermal wake telemetry [472..479]
  slipstreamDragScale: 472,             // live drag multiplier (< 1.0 in tow/train/push, > 1.0 when side-drafted)
  dirtyAirFrontScale: 473,              // front downforce multiplier in dirty air (0.56..1.0)
  dirtyAirRearScale: 474,               // rear downforce multiplier in dirty air (0.74..1.0)
  sideDraftDragDelta: 475,              // +0.06..+0.11 being side-drafted, -0.045 side-drafting rival
  tandemPushDragDelta: 476,             // -0.06..-0.13 trailing car relieving our rear base drag
  wakeTurbulence: 477,                  // 0..1 unsteady Strouhal vortex-shedding buffeting intensity
  wakeHotAirC: 478,                     // +0..+14 C hot exhaust/radiator wake air raising IAT
  wakeCoolingScale: 479,                // 1.0..0.65 radiator/oil/brake-duct airflow scale in close draft
  // LMU pro-driver telemetry [480..485]
  frontAdhesionRatio: 480,              // min(FL, FR) contact-patch brush adhesion (1 = stuck .. 0 = slide; pre-squeal scrub)
  effectiveBrakeBiasFront: 481,         // live front brake bias after cockpit offset & dynamic BMIG
  hybridSoc: 482,                       // 0..1 HV hybrid battery state of charge
  hybridDeployKw: 483,                  // live MGU-K electric deployment power, kW
  hybridRegenKw: 484,                   // live MGU-K regenerative braking harvest power, kW
  wakeAsymmetry: 485,                   // -1..+1 off-center dirty-air wake gradient on overtake peek
  // Physics-up assist intervention telemetry [486..488]
  steeringFilter: 486,                  // 1 when Controller Steering Filter actively clamps peak slip
  countersteerActive: 487,              // 1 when Countersteer Assist actively catches a slide
  brakingAssist: 488,                   // 0..1 brake pressure added by Braking Assist
} as const;

export interface LapInfo { laps: number; current: number; last: number; best: number; distance: number; position: number; finished: boolean; routeLength: number }

/** Core RaceTracker: progress along the route, laps and lap times (game logic stays in the core). */
export class CoreRace {
  private _buf: Float64Array | null = null;
  private _ptr = 0;
  private _infos: LapInfo[] = [];

  constructor(routeJson: string, laps = 0) {
    const p = mod!.stringToNewUTF8(routeJson);
    const r = mod!._rs_race_create(p, laps);
    mod!._free(p);
    if (r < 0) throw new Error('route: ' + mod!.UTF8ToString(mod!._rs_last_error()));
    this._ptr = mod!._rs_race_buffer();
  }
  addCar(p: { x: number; y: number; z: number }): number { return mod!._rs_race_add(p.x, p.y, p.z); }
  update(car: number, p: { x: number; y: number; z: number }, time: number): LapInfo {
    const m = mod!;
    m._rs_race_update(car, p.x, p.y, p.z, time);
    if (!this._buf || this._buf.buffer !== m.HEAPF64.buffer) {
      this._buf = new Float64Array(m.HEAPF64.buffer, this._ptr, 16);
    }
    const b = this._buf;
    let info = this._infos[car];
    if (!info) {
      info = { laps: 0, current: 0, last: 0, best: 0, distance: 0, position: 0, finished: false, routeLength: 0 };
      this._infos[car] = info;
    }
    info.laps = b[0];
    info.current = b[1];
    info.last = b[2];
    info.best = b[3];
    info.distance = b[4];
    info.position = b[5];
    info.finished = b[6] > 0.5;
    info.routeLength = b[7];
    return info;
  }
}
