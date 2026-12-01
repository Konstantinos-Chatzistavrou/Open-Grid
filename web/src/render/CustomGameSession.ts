/**
 * CustomGameSession.ts — Live Open-Grid gameplay host for `WebGPUGameBackend` (`?engine=custom`).
 *
 * ZERO Three.js imports anywhere in this file or its transitive module graph.
 * Drives real `rs_core.wasm` + Rapier 400 Hz physics, real Open-Grid `.glb` hero cars
 * streamed via on-demand `.ogmesh` v2, real circuits/cities, traffic, pedestrians,
 * all 6 camera modes, live car/quality/weather hot-swapping, and the Open-Grid HUD + GPU profiler.
 */
import { CITIES, type CityInfo } from '../cities';
import { Hud } from '../hud';
import { Input } from '../input';
import { Minimap, type Blip } from '../minimap';
import {
  CoreCar,
  CoreRace,
  OUT,
  configureWeather,
  loadCore,
  stepWeather,
  type LapInfo,
  type RawInput,
} from '../physics/core';
import { CarBody, DT, PhysicsWorld, loadRapier, type CarShape, type QuatLike, type Vec3Like } from '../physics/world';
import type {
  AtmospherePresetId,
  CameraModeId,
  QualityPresetId,
  RenderBackendOptions,
  RenderBackendTelemetry,
  SessionVehicleSpec,
  SimFrameSnapshot,
  VehicleFrameState,
} from './RenderBackend';
import { WebGPUGameBackend } from './WebGPUGameBackend';
import { createCityWorldRuntime, type CityWorldRuntimeWithPhysics } from './WorldBuilder';

interface CatalogCarEntry {
  id: string;
  name: string;
  physics: string;
  visual?: string;
  paint?: string;
}

interface CarVisualJson {
  name?: string;
  model?: string;
  cg_in_model_m?: [number, number, number];
  collision_box?: {
    size_m?: [number, number, number];
    centre_in_model_m?: [number, number, number];
    end_lift_m?: number;
    end_lift_start_m?: number;
  };
  default_paint?: [number, number, number];
  headlights?: [number, number, number][];
}

interface RouteSample {
  x: number;
  y: number;
  z: number;
  heading: number;
  width_left?: number;
  width_right?: number;
}

interface RouteFile {
  name?: string;
  closed?: boolean;
  length_m?: number;
  samples: RouteSample[];
}

export interface CustomWorldHooks {
  /** Called once at session boot to populate static world geometry, colliders, traffic, and pedestrians. */
  initWorld?: (ctx: {
    backend: WebGPUGameBackend;
    pw: PhysicsWorld;
    city: CityInfo;
    route: RouteFile;
    asphaltSurface: number;
    wallSurface: number;
    maxTraffic: number;
    maxPedestrians: number;
    spawn: { x: number; y: number; z: number; yaw: number };
  }) => Promise<CustomWorldRuntime | null>;
}

export interface CustomWorldRuntime {
  physicsTick?(dt: number): void;
  rawGraph?: { nodes: number[][]; edges: { a: number; b: number; w: number; hw: string; ms?: number; name?: string; pts?: number[][] }[] } | null;
  step(dt: number, playerX: number, playerY: number, playerZ: number, playerYaw: number, playerSpeedMs: number): void;
  getTrafficBlips(out: Blip[]): void;
  getStats(): {
    tileCount: number;
    buildingCount: number;
    trafficActive: number;
    pedestriansActive: number;
    streetLamps: number;
  };
  dispose(): void;
}

const CAMERA_MODES: readonly CameraModeId[] = ['chase', 'chaseFar', 'hood', 'bumper', 'orbit', 'replay'];

function rotateVecByQuat(vx: number, vy: number, vz: number, q: QuatLike, out: Vec3Like): void {
  const tx = 2 * (q.y * vz - q.z * vy);
  const ty = 2 * (q.z * vx - q.x * vz);
  const tz = 2 * (q.x * vy - q.y * vx);
  out.x = vx + q.w * tx + (q.y * tz - q.z * ty);
  out.y = vy + q.w * ty + (q.z * tx - q.x * tz);
  out.z = vz + q.w * tz + (q.x * ty - q.y * tx);
}

function resolvePublicPath(path: string | undefined, fallback: string): string {
  if (!path) return fallback;
  let clean = path.trim();
  if (clean.startsWith('res://')) clean = '/' + clean.slice('res://'.length);
  if (!clean.startsWith('/')) clean = '/' + clean;
  return clean;
}

function rgbFloatToHex(rgb: [number, number, number] | undefined, fallback = '#e8ecf0'): string {
  if (!rgb || rgb.length < 3) return fallback;
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, Math.min(1, v)), 1 / 2.2) * 255)));
  return (
    '#' +
    toByte(rgb[0]).toString(16).padStart(2, '0') +
    toByte(rgb[1]).toString(16).padStart(2, '0') +
    toByte(rgb[2]).toString(16).padStart(2, '0')
  );
}

function buildCarShape(visual: CarVisualJson): CarShape {
  const cb = visual.collision_box;
  return {
    boxSize: cb?.size_m ?? [1.98, 0.72, 4.62],
    boxCentre: cb?.centre_in_model_m ?? [0, 0.72, 0],
    endLift: cb?.end_lift_m ?? 0.13,
    endLiftStart: cb?.end_lift_start_m ?? 1.72,
  };
}

function buildCgInModel(visual: CarVisualJson): [number, number, number] {
  const cg = visual.cg_in_model_m;
  if (cg && cg.length === 3) return [cg[0], cg[1], cg[2]];
  return [0, 0.48, 0];
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  return (await res.json()) as T;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  return await res.text();
}

function setLoadingStatus(msg: string, pct: number): void {
  const msgEl = document.getElementById('load-msg');
  const pctEl = document.getElementById('load-pct');
  const fillEl = document.getElementById('load-fill');
  if (msgEl) msgEl.textContent = msg;
  if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
  if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

function applyAtmosphereToCore(core: CoreCar, atmosphere: AtmospherePresetId): void {
  if (atmosphere === 'night') {
    configureWeather(2, 1337, 22.5, 40.75, 172, 4.0, 16.0, 5.2, 245.0);
    core.setAtmosphere(16, 18, 15, 0.78);
    core.setRoadWater(0.45);
    core.setStreetSurface(1, 2.5, true);
  } else if (atmosphere === 'dusk') {
    configureWeather(1, 1337, 19.2, 40.75, 172, 4.0, 21.0, 4.0, 220.0);
    core.setAtmosphere(21, 27, 15, 0.58);
    core.setRoadWater(0.18);
    core.setStreetSurface(1, 0.4, true);
  } else {
    configureWeather(0, 1337, 13.5, 40.75, 172, 4.0, 25.0, 3.2, 195.0);
    core.setAtmosphere(25, 36, 15, 0.44);
    core.setRoadWater(0.0);
    core.setStreetSurface(1, 0.0, true);
  }
}

export interface CustomEngineDebugHandle {
  getTelemetry(): RenderBackendTelemetry | null;
  getPhysicsState(): {
    carId: string;
    cityId: string;
    x: number;
    y: number;
    z: number;
    yaw: number;
    speedMs: number;
    speedKmh: number;
    rpm: number;
    gear: number;
    throttle: number;
    brake: number;
    steer: number;
    brakeHeat: number;
    slipRatio: number;
    cameraMode: CameraModeId;
    physicsTicks: number;
    worldStats: ReturnType<CustomWorldRuntime['getStats']> | null;
  };
  setQuality(q: QualityPresetId): void;
  setAtmosphere(a: AtmospherePresetId): void;
  setCameraMode(mode: CameraModeId): void;
  swapCar(carId: string): Promise<void>;
  resetCar(): void;
  setTestInput(override: Partial<RawInput> | null): void;
}

declare global {
  interface Window {
    __ogCustomEngine?: CustomEngineDebugHandle;
  }
}

export async function bootCustomWebGPUSession(
  canvas: HTMLCanvasElement,
  opts: RenderBackendOptions,
  worldHooks?: CustomWorldHooks,
): Promise<WebGPUGameBackend> {
  // Dismiss fullscreen click gate; show loading progress cleanly during asset boot
  document.getElementById('enter')?.remove();
  const loadingEl = document.getElementById('loading');
  if (loadingEl) loadingEl.hidden = false;
  setLoadingStatus('Initializing WebGPU & rs_core.wasm…', 12);

  const city = CITIES.find((c) => c.id === (opts.cityId ?? 'nyc')) ?? CITIES[0];

  const backend = new WebGPUGameBackend();
  const [, , , catalogData, routeData] = await Promise.all([
    backend.init(canvas, opts),
    loadCore(),
    loadRapier(),
    fetchJson<{ cars: CatalogCarEntry[] }>('/data/cars/catalog.json'),
    fetchJson<RouteFile>(city.route),
  ]);

  setLoadingStatus('Loading hero vehicle physics & meshlets…', 42);

  const catalog = catalogData.cars ?? [];
  const resolveCarEntry = (id?: string): CatalogCarEntry => {
    if (id) {
      const found = catalog.find((c) => c.id === id);
      if (found) return found;
    }
    return (
      catalog.find((c) => c.id === 'tornado_gt') ??
      catalog[0] ?? {
        id: 'tornado_gt',
        name: 'Tornado GT',
        physics: 'cars/tornado_gt.json',
        visual: 'cars/tornado_gt.visual.json',
        paint: '#e8ecf0',
      }
    );
  };

  const loadCarAssets = async (entry: CatalogCarEntry) => {
    const physicsUrl = `/data/${entry.physics}`;
    const visualUrl = `/data/${entry.visual ?? 'cars/vela_gt.visual.json'}`;
    const [physicsJson, visualJson] = await Promise.all([
      fetchText(physicsUrl),
      fetchJson<CarVisualJson>(visualUrl),
    ]);
    const glbPath = resolvePublicPath(visualJson.model, '/assets/cars/v5/tornado_gt_hero.glb');
    const paintHex = entry.paint ?? rgbFloatToHex(visualJson.default_paint, '#e8ecf0');
    const cgInModel = buildCgInModel(visualJson);
    const shape = buildCarShape(visualJson);
    const spec: SessionVehicleSpec = {
      id: entry.id,
      name: entry.name || visualJson.name || entry.id,
      glbPath,
      paintHex,
      cgInModel,
      headlights: visualJson.headlights,
      isPlayer: true,
    };
    return { entry, physicsJson, visualJson, shape, cgInModel, spec };
  };

  let activeCarData = await loadCarAssets(resolveCarEntry(opts.carId));
  let currentQuality: QualityPresetId = opts.quality;
  let currentAtmosphere: AtmospherePresetId = opts.atmosphere;

  const s0 = routeData.samples[0] ?? { x: 0, y: 0, z: 0, heading: 0 };
  const spawnX = s0.x;
  const spawnZ = -s0.y;
  const spawnY = s0.z ?? 0;
  const startYaw = Math.atan2(Math.cos(s0.heading), -Math.sin(s0.heading));

  // Build PhysicsWorld + baseline asphalt floor (Phase 4 adds city building colliders & road meshes)
  const pw = new PhysicsWorld();
  let core = new CoreCar(activeCarData.physicsJson);
  applyAtmosphereToCore(core, currentAtmosphere);

  pw.addStaticBox(
    { x: spawnX, y: spawnY - 1.0, z: spawnZ },
    { x: 6000, y: 1.0, z: 6000 },
    { x: 0, y: 0, z: 0, w: 1 },
    core.info.surfaces.asphalt,
  );

  // Load renderer session & hero car .ogmesh v2
  await backend.loadSession({
    cityId: city.id,
    cityName: city.name,
    tilesBase: city.base,
    routePath: city.route,
    leftHandTraffic: city.drive === 'left',
    spawn: { x: spawnX, y: spawnY, z: spawnZ, yaw: startYaw },
    vehicles: [activeCarData.spec],
    trafficCount: opts.trafficCount ?? 18,
    pedestrianCount: opts.pedestrianCount ?? 24,
  });

  // Phase 4: Stream real 1:1 city tiles, colliders, streetlamps, traffic & pedestrians
  let worldRuntime: CustomWorldRuntime | CityWorldRuntimeWithPhysics | null = null;
  setLoadingStatus(`Streaming ${city.name} 1:1 city, traffic & pedestrians…`, 72);
  try {
    const worldCtx = {
      backend,
      pw,
      city,
      route: routeData,
      asphaltSurface: core.info.surfaces.asphalt,
      wallSurface: core.info.surfaces.wall,
      maxTraffic: opts.trafficCount ?? 18,
      maxPedestrians: opts.pedestrianCount ?? 24,
      spawn: { x: spawnX, y: spawnY, z: spawnZ, yaw: startYaw },
    };
    worldRuntime = worldHooks?.initWorld
      ? await worldHooks.initWorld(worldCtx)
      : await createCityWorldRuntime(worldCtx);
  } catch (err) {
    console.warn('[CustomGameSession] World init failed, keeping flat circuit:', err);
  }

  setLoadingStatus('Starting 400 Hz chassis physics…', 90);

  let car = new CarBody(
    pw,
    core,
    activeCarData.shape,
    { x: activeCarData.cgInModel[0], y: activeCarData.cgInModel[1], z: activeCarData.cgInModel[2] },
  );

  const spawnPlayer = (x = spawnX, y = spawnY, z = spawnZ, yaw = startYaw) => {
    const probeFrom = { x, y: y + 4, z };
    const probeTo = { x, y: y - 20, z };
    const hit = pw.raycast(probeFrom, probeTo, car.body);
    const groundY = hit ? probeFrom.y - hit.toi : y;
    car.place({ x, y: groundY + core.info.cgHeight + 0.02, z }, yaw, 0);
    car.settle();
  };
  spawnPlayer();

  // Core race lap tracker
  const race = new CoreRace(JSON.stringify(routeData), 0);
  const raceCarId = race.addCar(car.body.translation());
  let lapInfo: LapInfo | null = null;

  // Input, HUD & Minimap (all zero Three.js!)
  const input = new Input();
  input.hold = true;
  const hud = new Hud();
  hud.show();
  const hudEl = document.getElementById('hud');
  const minimap = hudEl ? new Minimap(hudEl) : null;
  if (minimap) {
    minimap.setTileBase(city.base);
    minimap.setLandmarks(city.landmarks);
    minimap.setRoute(routeData.samples, routeData.closed !== false);
    if (worldRuntime?.rawGraph) minimap.addGraph(worldRuntime.rawGraph);
    minimap.themeMode = currentAtmosphere === 'day' ? 'day' : 'night';
  }

  // Camera state
  let camModeIdx = 0;
  let camMode: CameraModeId = CAMERA_MODES[camModeIdx];
  let camSmoothedX = spawnX - Math.sin(startYaw) * 6.4;
  let camSmoothedY = spawnY + 2.15;
  let camSmoothedZ = spawnZ - Math.cos(startYaw) * 6.4;
  let camLookX = spawnX + Math.sin(startYaw) * 8;
  let camLookY = spawnY + 1.0;
  let camLookZ = spawnZ + Math.cos(startYaw) * 8;
  let orbitAngle = 0.65;
  let replayAnchorX = spawnX + Math.sin(startYaw) * 28 + Math.cos(startYaw) * 9;
  let replayAnchorY = spawnY + 3.2;
  let replayAnchorZ = spawnZ + Math.cos(startYaw) * 28 - Math.sin(startYaw) * 9;

  // Floating Custom WebGPU Engine Control Bar + GPU Profiler Overlay
  const ui = createCustomEngineOverlay({
    catalog,
    activeCarId: activeCarData.entry.id,
    quality: currentQuality,
    atmosphere: currentAtmosphere,
    cameraMode: camMode,
    showGpuHud: Boolean(opts.showGpuHud),
    onQuality: (q) => {
      currentQuality = q;
      backend.setQuality(q);
    },
    onAtmosphere: (a) => {
      currentAtmosphere = a;
      backend.setAtmosphere(a);
      applyAtmosphereToCore(core, a);
      if (minimap) minimap.themeMode = a === 'day' ? 'day' : 'night';
    },
    onCarChange: (carId) => {
      void swapCarById(carId);
    },
    onCameraCycle: () => {
      cycleCamera();
    },
  });

  const cycleCamera = () => {
    camModeIdx = (camModeIdx + 1) % CAMERA_MODES.length;
    camMode = CAMERA_MODES[camModeIdx];
    ui.setCameraLabel(camMode);
    hud.toast('CAMERA', camMode.toUpperCase());
  };

  const setCameraMode = (mode: CameraModeId) => {
    const idx = CAMERA_MODES.indexOf(mode);
    if (idx >= 0) {
      camModeIdx = idx;
      camMode = mode;
      ui.setCameraLabel(camMode);
    }
  };

  let swappingCar = false;
  const swapCarById = async (carId: string) => {
    if (swappingCar) return;
    const entry = resolveCarEntry(carId);
    if (entry.id === activeCarData.entry.id) return;
    swappingCar = true;
    try {
      const prevT = car.body.translation();
      const prevR = car.body.rotation();
      const prevFwdX = 2 * (prevR.x * prevR.z + prevR.w * prevR.y);
      const prevFwdZ = 1 - 2 * (prevR.x * prevR.x + prevR.y * prevR.y);
      const prevYaw = Math.atan2(prevFwdX, prevFwdZ);

      const nextData = await loadCarAssets(entry);
      // Remove old rigid body from Rapier world cleanly
      pw.world.removeRigidBody(car.body);

      core = new CoreCar(nextData.physicsJson);
      applyAtmosphereToCore(core, currentAtmosphere);
      car = new CarBody(
        pw,
        core,
        nextData.shape,
        { x: nextData.cgInModel[0], y: nextData.cgInModel[1], z: nextData.cgInModel[2] },
      );
      activeCarData = nextData;
      spawnPlayer(prevT.x, Math.max(spawnY, prevT.y - 0.5), prevT.z, prevYaw);
      await backend.swapPlayerCar(nextData.spec);
      ui.setCarId(entry.id);
      hud.toast('CAR SWAPPED', entry.name.toUpperCase());
    } catch (err) {
      console.error('[CustomGameSession] Failed to swap car:', err);
    } finally {
      swappingCar = false;
    }
  };

  const resetCar = () => {
    const t = car.body.translation();
    const r = car.body.rotation();
    const fx = 2 * (r.x * r.z + r.w * r.y);
    const fz = 1 - 2 * (r.x * r.x + r.y * r.y);
    const yaw = Math.atan2(fx, fz);
    core.repair();
    spawnPlayer(t.x, spawnY, t.z, yaw);
    input.hold = false;
    hud.toast('RESET', 'CAR REPAIRED & ALIGNED');
  };

  input.onCamera = cycleCamera;
  input.onReset = resetCar;
  input.onHud = () => ui.toggleGpuHud();
  input.onMap = () => {
    if (minimap) minimap.visible = !minimap.visible;
  };
  input.onFullMap = () => minimap?.toggleExpand();
  input.onGarage = () => ui.focusCarSelect();

  document.getElementById('hud-cam')?.addEventListener('click', cycleCamera);
  document.getElementById('hud-reset')?.addEventListener('click', resetCar);
  document.getElementById('hud-garage')?.addEventListener('click', () => ui.focusCarSelect());

  // Pre-allocated per-frame buffers (ZERO GC allocations inside the RAF loop!)
  const playerState: VehicleFrameState = {
    slotIndex: 0,
    x: spawnX,
    y: spawnY,
    z: spawnZ,
    qx: 0,
    qy: Math.sin(startYaw * 0.5),
    qz: 0,
    qw: Math.cos(startYaw * 0.5),
    yaw: startYaw + Math.PI,
    pitch: 0,
    roll: 0,
    steerAngle: 0,
    wheelSpin: 0,
    speedMs: 0,
    braking: 0,
    brakeHeat: 0,
    throttle: 0,
    slipRatio: 0,
    visible: true,
  };
  const emptyTraffic = new Float32Array(0);
  const emptyPeds = new Float32Array(0);
  const snap: SimFrameSnapshot = {
    timeSec: 0,
    dt: 1 / 60,
    camera: {
      mode: camMode,
      eyeX: camSmoothedX,
      eyeY: camSmoothedY,
      eyeZ: camSmoothedZ,
      targetX: camLookX,
      targetY: camLookY,
      targetZ: camLookZ,
      fovDeg: 62,
    },
    vehicles: [playerState],
    traffic: { count: 0, data: emptyTraffic },
    pedestrians: { count: 0, data: emptyPeds },
    wetness: backend.world.wetness,
    rainIntensity: backend.world.rainIntensity,
  };

  const scratchCgWorld: Vec3Like = { x: 0, y: 0, z: 0 };
  const scratchLocalCam: Vec3Like = { x: 0, y: 0, z: 0 };
  const scratchPos2D = { x: 0, z: 0 };
  const scratchFwd2D = { x: 0, z: 1 };
  const mapBlips: Blip[] = [];
  let testInputOverride: Partial<RawInput> | null = null;
  const mergedRaw: RawInput = {
    steer: 0,
    throttle: 0,
    brake: 0,
    clutch: 0,
    handbrake: 0,
    lineLock: 0,
    shiftUp: false,
    shiftDown: false,
    device: 0,
    directGear: -99,
  };

  // Expose diagnostic & automation handle on window
  let physicsTicks = 0;
  let lastRapierYaw = startYaw;
  window.__ogCustomEngine = {
    getTelemetry: () => backend.getTelemetry(),
    getPhysicsState: () => ({
      carId: activeCarData.entry.id,
      cityId: city.id,
      x: playerState.x,
      y: playerState.y,
      z: playerState.z,
      yaw: lastRapierYaw,
      speedMs: playerState.speedMs,
      speedKmh: Math.abs(playerState.speedMs) * 3.6,
      rpm: car.out[OUT.rpm] ?? 0,
      gear: Math.round(car.out[OUT.gear] ?? 1),
      throttle: playerState.throttle,
      brake: playerState.braking,
      steer: playerState.steerAngle,
      brakeHeat: playerState.brakeHeat,
      slipRatio: playerState.slipRatio,
      cameraMode: camMode,
      physicsTicks,
      worldStats: worldRuntime ? worldRuntime.getStats() : null,
    }),
    setQuality: (q) => {
      currentQuality = q;
      backend.setQuality(q);
      ui.setQuality(q);
    },
    setAtmosphere: (a) => {
      currentAtmosphere = a;
      backend.setAtmosphere(a);
      applyAtmosphereToCore(core, a);
      ui.setAtmosphere(a);
      if (minimap) minimap.themeMode = a === 'day' ? 'day' : 'night';
    },
    setCameraMode,
    swapCar: swapCarById,
    resetCar,
    setTestInput: (override) => {
      testInputOverride = override;
      if (override && (override.throttle ?? 0) > 0.05) input.hold = false;
    },
  };

  // Dismiss loading screen cleanly
  if (loadingEl) loadingEl.hidden = true;

  let accumSec = 0;
  let simTimeSec = 0;
  let lastTs = performance.now();
  let lastGpuUiTs = 0;
  let rafId = 0;

  const onFrame = (now: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) * 0.001));
    lastTs = now;

    // 1. Poll controls (merging optional test input override without allocating)
    const polled = input.poll();
    mergedRaw.steer = testInputOverride?.steer ?? polled.steer;
    mergedRaw.throttle = testInputOverride?.throttle ?? polled.throttle;
    mergedRaw.brake = testInputOverride?.brake ?? polled.brake;
    mergedRaw.clutch = testInputOverride?.clutch ?? polled.clutch;
    mergedRaw.handbrake = testInputOverride?.handbrake ?? polled.handbrake;
    mergedRaw.lineLock = testInputOverride?.lineLock ?? polled.lineLock ?? 0;
    mergedRaw.shiftUp = testInputOverride?.shiftUp ?? polled.shiftUp;
    mergedRaw.shiftDown = testInputOverride?.shiftDown ?? polled.shiftDown;
    mergedRaw.device = testInputOverride?.device ?? polled.device;
    mergedRaw.directGear = testInputOverride?.directGear ?? polled.directGear ?? -99;

    // 2. Step 400 Hz rs_core.wasm + Rapier rigid-body physics
    accumSec = Math.min(accumSec + dt, DT * 8);
    let substeps = 0;
    while (accumSec >= DT && substeps < 8) {
      worldRuntime?.physicsTick?.(DT);
      car.tick(mergedRaw, input.assists);
      pw.world.step();
      stepWeather(DT);
      accumSec -= DT;
      simTimeSec += DT;
      physicsTicks++;
      substeps++;
      // Edge-triggered shifts happen on first substep only
      mergedRaw.shiftUp = false;
      mergedRaw.shiftDown = false;
    }

    // 3. Extract exact chassis pose & telemetry into zero-alloc VehicleFrameState
    const t = car.body.translation();
    const q = car.body.rotation();
    const out = car.out;
    const cg = activeCarData.cgInModel;
    rotateVecByQuat(cg[0], cg[1], cg[2], q, scratchCgWorld);

    const modelX = t.x - scratchCgWorld.x;
    const modelY = t.y - scratchCgWorld.y;
    const modelZ = t.z - scratchCgWorld.z;

    // Forward (+Z) and Up (+Y) in world space from Rapier quaternion
    const fwdX = 2 * (q.x * q.z + q.w * q.y);
    const fwdY = 2 * (q.y * q.z - q.w * q.x);
    const fwdZ = 1 - 2 * (q.x * q.x + q.y * q.y);
    const fwdLen = Math.hypot(fwdX, fwdZ) || 1;
    const horizFwdX = fwdX / fwdLen;
    const horizFwdZ = fwdZ / fwdLen;
    const rapierYaw = Math.atan2(horizFwdX, horizFwdZ);
    lastRapierYaw = rapierYaw;

    // Compute ceramic brake rotor heat (0..1) and tire slip ratio (0..1) from C++ core telemetry
    let maxBrakeTemp = 80;
    let maxSlip = 0;
    for (let w = 0; w < 4; w++) {
      const bt = out[OUT.brakeTemp(w)] || 0;
      if (bt > maxBrakeTemp) maxBrakeTemp = bt;
      const sr = Math.abs(out[OUT.wheel(w) + 7] || 0);
      if (sr > maxSlip) maxSlip = sr;
    }
    const brakeHeat = Math.max(0, Math.min(1, (maxBrakeTemp - 260) / 450));
    const speedMs = out[OUT.speed] || 0;
    const braking = Math.max(out[OUT.brake] || 0, mergedRaw.handbrake);
    // Gate heavy tire smoke/spray above genuine wheelspin/drift slip (> 0.18) so straight-line cruising stays crisp
    const driftSlip = Math.max(0, (maxSlip - 0.18) * 1.65);
    const slipRatio = Math.max(
      0,
      Math.min(1, Math.max(driftSlip, mergedRaw.handbrake * (Math.abs(speedMs) > 6 ? 0.85 : 0))),
    );

    playerState.x = modelX;
    playerState.y = modelY;
    playerState.z = modelZ;
    playerState.qx = q.x;
    playerState.qy = q.y;
    playerState.qz = q.z;
    playerState.qw = q.w;
    // RacingWorld lights/skidmarks/spray assume -Z forward at yaw=0; +PI aligns with Rapier +Z forward
    playerState.yaw = rapierYaw + Math.PI;
    playerState.pitch = Math.asin(Math.max(-1, Math.min(1, -fwdY)));
    playerState.roll = 0;
    playerState.steerAngle = out[OUT.wheel(0) + 3] || 0;
    playerState.wheelSpin = out[OUT.wheel(2) + 4] || 0;
    playerState.speedMs = speedMs;
    playerState.braking = braking;
    playerState.brakeHeat = brakeHeat;
    playerState.throttle = out[OUT.throttle] || 0;
    playerState.slipRatio = slipRatio;
    playerState.visible = camMode !== 'bumper';

    // 4. Step Phase 4 traffic & pedestrian simulation (if active)
    if (worldRuntime) {
      worldRuntime.step(dt, modelX, modelY, modelZ, rapierYaw, speedMs);
    }

    // 5. Compute camera pose for active CameraModeId
    const speedAbs = Math.abs(speedMs);
    const speedFov = Math.min(14, speedAbs * 0.22);
    const shakeAmp = speedAbs > 32 ? Math.min(0.025, (speedAbs - 32) * 0.0005) : 0;
    const shakeX = shakeAmp > 0 ? Math.sin(now * 0.047) * shakeAmp : 0;
    const shakeY = shakeAmp > 0 ? Math.cos(now * 0.061) * shakeAmp * 0.7 : 0;
    const cam = snap.camera;
    cam.mode = camMode;

    if (camMode === 'chase' || camMode === 'chaseFar') {
      const dist = camMode === 'chase' ? 6.2 + Math.min(1.4, speedAbs * 0.024) : 8.4 + Math.min(1.8, speedAbs * 0.03);
      const height = camMode === 'chase' ? 2.05 : 2.85;
      const desiredX = modelX - horizFwdX * dist;
      const desiredY = modelY + height;
      const desiredZ = modelZ - horizFwdZ * dist;
      const alpha = 1 - Math.exp(-dt * 9.5);
      camSmoothedX += (desiredX - camSmoothedX) * alpha;
      camSmoothedY += (desiredY - camSmoothedY) * alpha;
      camSmoothedZ += (desiredZ - camSmoothedZ) * alpha;
      const lookAlpha = 1 - Math.exp(-dt * 14);
      camLookX += (modelX + horizFwdX * 10 - camLookX) * lookAlpha;
      camLookY += (modelY + 1.05 - camLookY) * lookAlpha;
      camLookZ += (modelZ + horizFwdZ * 10 - camLookZ) * lookAlpha;
      cam.eyeX = camSmoothedX + shakeX;
      cam.eyeY = Math.max(modelY + 0.55, camSmoothedY) + shakeY;
      cam.eyeZ = camSmoothedZ;
      cam.targetX = camLookX;
      cam.targetY = camLookY;
      cam.targetZ = camLookZ;
      cam.fovDeg = (camMode === 'chase' ? 62 : 64) + speedFov;
    } else if (camMode === 'hood' || camMode === 'bumper') {
      const localY = camMode === 'hood' ? 1.18 : 0.62;
      const localZ = camMode === 'hood' ? 0.55 : 2.15;
      rotateVecByQuat(0, localY, localZ, q, scratchLocalCam);
      cam.eyeX = modelX + scratchLocalCam.x + shakeX * 0.5;
      cam.eyeY = modelY + scratchLocalCam.y + shakeY * 0.5;
      cam.eyeZ = modelZ + scratchLocalCam.z;
      cam.targetX = cam.eyeX + fwdX * 24;
      cam.targetY = cam.eyeY + fwdY * 24 - 0.35;
      cam.targetZ = cam.eyeZ + fwdZ * 24;
      cam.fovDeg = (camMode === 'hood' ? 68 : 74) + speedFov;
    } else if (camMode === 'orbit') {
      orbitAngle += dt * 0.35;
      const r = 5.9;
      cam.eyeX = modelX + Math.sin(orbitAngle) * r;
      cam.eyeY = modelY + 1.85;
      cam.eyeZ = modelZ + Math.cos(orbitAngle) * r;
      cam.targetX = modelX;
      cam.targetY = modelY + 0.78;
      cam.targetZ = modelZ;
      cam.fovDeg = 50;
    } else {
      // 'replay': dramatic trackside camera that leaps ahead of the car every ~45 m
      const d = Math.hypot(modelX - replayAnchorX, modelZ - replayAnchorZ);
      if (d > 48) {
        const side = Math.sin(simTimeSec * 1.7) >= 0 ? 1 : -1;
        replayAnchorX = modelX + horizFwdX * 32 + horizFwdZ * side * 9.5;
        replayAnchorY = modelY + 2.6;
        replayAnchorZ = modelZ + horizFwdZ * 32 - horizFwdX * side * 9.5;
      }
      cam.eyeX = replayAnchorX;
      cam.eyeY = replayAnchorY;
      cam.eyeZ = replayAnchorZ;
      cam.targetX = modelX;
      cam.targetY = modelY + 0.85;
      cam.targetZ = modelZ;
      cam.fovDeg = 46;
    }

    // 6. Sync snapshot to WebGPUGameBackend and render!
    snap.timeSec = now * 0.001;
    snap.dt = dt;
    snap.wetness = backend.world.wetness;
    snap.rainIntensity = backend.world.rainIntensity;
    backend.syncFrame(snap);
    backend.render(dt);

    // 7. Update Open-Grid HUD, RaceTracker & GPS Minimap
    lapInfo = race.update(raceCarId, t, simTimeSec);
    hud.rendered(now);
    hud.update(now, dt, out, core.info, input.assists, null, lapInfo);
    if (minimap) {
      scratchPos2D.x = modelX;
      scratchPos2D.z = modelZ;
      scratchFwd2D.x = horizFwdX;
      scratchFwd2D.z = horizFwdZ;
      mapBlips.length = 0;
      worldRuntime?.getTrafficBlips(mapBlips);
      minimap.update(now, scratchPos2D, scratchFwd2D, speedMs, lapInfo.distance, mapBlips);
    }

    // 8. Refresh GPU profiler overlay at 4 Hz
    if (now - lastGpuUiTs >= 250) {
      lastGpuUiTs = now;
      ui.updateTelemetry(backend.getTelemetry(), worldRuntime ? worldRuntime.getStats() : null);
    }

    rafId = requestAnimationFrame(onFrame);
  };

  rafId = requestAnimationFrame(onFrame);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    worldRuntime?.dispose();
    ui.dispose();
    backend.dispose();
  });

  return backend;
}

// --------------------------------------------------------------------------- Custom WebGPU UI Bar & GPU HUD
interface CustomOverlayOptions {
  catalog: CatalogCarEntry[];
  activeCarId: string;
  quality: QualityPresetId;
  atmosphere: AtmospherePresetId;
  cameraMode: CameraModeId;
  showGpuHud: boolean;
  onQuality: (q: QualityPresetId) => void;
  onAtmosphere: (a: AtmospherePresetId) => void;
  onCarChange: (carId: string) => void;
  onCameraCycle: () => void;
}

function createCustomEngineOverlay(opts: CustomOverlayOptions) {
  const root = document.createElement('div');
  root.id = 'og-custom-bar';
  root.style.cssText =
    'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:40;display:flex;flex-direction:column;align-items:center;gap:8px;' +
    'font:600 12px/1.3 "JetBrains Mono",ui-monospace,monospace;color:#eef3ff;pointer-events:none;';

  const bar = document.createElement('div');
  bar.style.cssText =
    'display:flex;align-items:center;gap:6px;padding:6px 10px;border-radius:10px;pointer-events:auto;' +
    'background:rgba(8,12,20,0.78);backdrop-filter:blur(10px);border:1px solid rgba(110,168,255,0.28);' +
    'box-shadow:0 6px 24px rgba(0,0,0,0.45);';

  const badge = document.createElement('span');
  badge.textContent = 'WebGPU UE5.8';
  badge.style.cssText =
    'padding:2px 6px;border-radius:5px;background:linear-gradient(135deg,#0ea5e9,#6366f1);' +
    'color:#fff;font-size:11px;letter-spacing:0.04em;white-space:nowrap;';
  bar.appendChild(badge);

  const selectStyle =
    'background:rgba(20,28,44,0.92);color:#eef3ff;border:1px solid rgba(148,163,184,0.3);' +
    'border-radius:6px;padding:3px 6px;font:inherit;cursor:pointer;';

  const qualitySel = document.createElement('select');
  qualitySel.title = 'WebGPU Quality Preset';
  qualitySel.style.cssText = selectStyle;
  for (const q of ['low', 'medium', 'high', 'ultra', 'cinematic'] as const) {
    const o = document.createElement('option');
    o.value = q;
    o.textContent = q[0].toUpperCase() + q.slice(1);
    if (q === opts.quality) o.selected = true;
    qualitySel.appendChild(o);
  }
  qualitySel.addEventListener('change', () => opts.onQuality(qualitySel.value as QualityPresetId));
  bar.appendChild(qualitySel);

  const atmoSel = document.createElement('select');
  atmoSel.title = 'Time of Day & Weather';
  atmoSel.style.cssText = selectStyle;
  for (const a of ['night', 'dusk', 'day'] as const) {
    const o = document.createElement('option');
    o.value = a;
    o.textContent = a[0].toUpperCase() + a.slice(1);
    if (a === opts.atmosphere) o.selected = true;
    atmoSel.appendChild(o);
  }
  atmoSel.addEventListener('change', () => opts.onAtmosphere(atmoSel.value as AtmospherePresetId));
  bar.appendChild(atmoSel);

  const carSel = document.createElement('select');
  carSel.title = 'Hot-Swap Car (G)';
  carSel.style.cssText = selectStyle + 'max-width:150px;';
  for (const c of opts.catalog) {
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = c.name;
    if (c.id === opts.activeCarId) o.selected = true;
    carSel.appendChild(o);
  }
  carSel.addEventListener('change', () => opts.onCarChange(carSel.value));
  bar.appendChild(carSel);

  const btnStyle =
    'background:rgba(28,39,60,0.92);color:#dbeafe;border:1px solid rgba(148,163,184,0.3);' +
    'border-radius:6px;padding:3px 8px;font:inherit;cursor:pointer;';

  const camBtn = document.createElement('button');
  camBtn.type = 'button';
  camBtn.textContent = `Cam: ${opts.cameraMode}`;
  camBtn.style.cssText = btnStyle;
  camBtn.addEventListener('click', opts.onCameraCycle);
  bar.appendChild(camBtn);

  const gpuBtn = document.createElement('button');
  gpuBtn.type = 'button';
  gpuBtn.textContent = 'GPU';
  gpuBtn.style.cssText = btnStyle;
  bar.appendChild(gpuBtn);

  const gpuPanel = document.createElement('pre');
  gpuPanel.id = 'og-gpu-hud';
  gpuPanel.hidden = !opts.showGpuHud;
  gpuPanel.style.cssText =
    'position:fixed;top:12px;right:12px;z-index:40;margin:0;padding:10px 12px;border-radius:10px;pointer-events:auto;min-width:270px;' +
    'background:rgba(7,10,18,0.84);backdrop-filter:blur(10px);border:1px solid rgba(99,102,241,0.32);' +
    'color:#dbeafe;font:500 11px/1.45 "JetBrains Mono",ui-monospace,monospace;white-space:pre;';

  // Push #laps below the GPU panel whenever it is visible so nothing overlaps
  const syncLapsOffset = () => {
    const lapsEl = document.getElementById('laps');
    if (lapsEl) lapsEl.style.top = gpuPanel.hidden ? '' : '240px';
  };
  syncLapsOffset();

  const toggleGpuHud = () => {
    gpuPanel.hidden = !gpuPanel.hidden;
    syncLapsOffset();
  };
  gpuBtn.addEventListener('click', toggleGpuHud);

  root.append(bar);
  document.body.append(root, gpuPanel);

  const fmt = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(2)} ms`);

  return {
    toggleGpuHud,
    setQuality: (q: QualityPresetId) => {
      qualitySel.value = q;
    },
    setAtmosphere: (a: AtmospherePresetId) => {
      atmoSel.value = a;
    },
    setCarId: (id: string) => {
      carSel.value = id;
    },
    setCameraLabel: (m: CameraModeId) => {
      camBtn.textContent = `Cam: ${m}`;
    },
    focusCarSelect: () => {
      carSel.focus();
    },
    updateTelemetry: (
      t: RenderBackendTelemetry | null,
      ws: ReturnType<CustomWorldRuntime['getStats']> | null,
    ) => {
      if (gpuPanel.hidden || !t) return;
      const p = t.passMs;
      const lines = [
        `GPU  : ${t.gpuName}`,
        `FPS  : ${t.fps.toFixed(1)}  | Total GPU: ${fmt(t.totalGpuMs)}`,
        `CPU  : ${fmt(t.cpuSubmitMs)} | VRAM: ${t.vramUsedMb.toFixed(1)} MB`,
        `TSR  : ${t.renderWidth}x${t.renderHeight} -> ${t.backingWidth}x${t.backingHeight}`,
        `MESH : ${t.visibleMeshlets ?? '—'} / ${t.totalWorkItems} meshlets (${t.visibleTris ?? '—'} tris)`,
        `LITE : ${t.activeLights} lights | ${t.activeParticles} particles`,
        ws
          ? `CITY : ${ws.tileCount} tiles | ${ws.trafficActive} cars | ${ws.pedestriansActive} peds`
          : `CITY : flat test circuit`,
        `---- 10-PASS GPU BREAKDOWN ----`,
        `Cull   ${fmt(p.cull).padStart(9)}   Shadow ${fmt(p.shadow).padStart(9)}`,
        `Pre    ${fmt(p.prepass).padStart(9)}   PBR    ${fmt(p.pbr).padStart(9)}`,
        `Hi-Z   ${fmt(p.hiz).padStart(9)}   Lumen  ${fmt(p.lumen).padStart(9)}`,
        `Comp   ${fmt(p.comp).padStart(9)}   Bloom  ${fmt(p.bloom).padStart(9)}`,
        `TSR    ${fmt(p.tsr).padStart(9)}   Post   ${fmt(p.post).padStart(9)}`,
      ];
      if (t.lastError) lines.push(`ERR  : ${t.lastError}`);
      gpuPanel.textContent = lines.join('\n');
    },
    dispose: () => {
      root.remove();
      gpuPanel.remove();
    },
  };
}
