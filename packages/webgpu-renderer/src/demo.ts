/**
 * demo.ts — 6-car AAA WebGPU Racing Showcase powered by `@open-grid/webgpu-renderer`.
 *
 * Uses the zero-allocation data-oriented `RacingWorld` + `RacingRenderer`:
 *   - Static city world (1,999 stepped skyscrapers + 120 streetlamps + avenue deck) uploads ONCE.
 *   - 6 dynamic racing cars (player + 5 rivals with spinning wheels, steering, suspension pitch/roll,
 *     thermal brake glow, headlight cones, underbody contact AO, and GPU tyre spray/rain).
 *
 * Controls:
 *   W/S or Up/Down     Throttle / Brake (ceramic brake rotors glow & taillights brighten!)
 *   A/D or Left/Right  Steer (visible front-wheel steering + body roll + slip spray)
 *   C                  Cycle camera: chase -> far chase -> hood -> orbit
 *   1..5               Quality presets: low / medium / high / ultra / max
 *   T                  Cycle weather/time: night (rain) -> dusk -> day
 *   H                  Toggle Hi-Z occlusion culling
 *   S                  Toggle real-time wet-road SSR reflections
 *   P                  Toggle GPU compute rain & tyre-spray particles
 *   B                  Toggle HDR Bloom
 *   Z                  Toggle Depth Pre-Pass (Early-Z)
 *   R                  Toggle Dynamic Resolution Scaling (DRS)
 *   M                  Toggle Meshlet Cluster Debug view
 *   Drag & drop        Drop any packed `.ogmesh` file onto the canvas to live-swap the player car!
 */
import {
  AssetWorkerClient,
  Matrix4,
  QUALITY_ORDER,
  Quaternion,
  RacingCamera,
  RacingRenderer,
  RacingWorld,
  SurfaceKind,
  Vector3,
  buildSportsCarOgMesh,
  buildStreetLampOgMesh,
  buildTowerOgMesh,
  buildUnitCubeOgMesh,
  buildWheelOgMesh,
  clamp,
  expLerpAlpha,
  wrapAngle,
  type QualityPresetName,
  type TimeOfDayPreset,
  type Vec3Tuple,
} from './index.ts';

const canvas = document.getElementById('gpu-canvas') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;

const fmt = (v: number | null, digits = 3): string => (v === null ? 'n/a' : v.toFixed(digits));
const mark = (on: boolean): string => (on ? '✓' : '✗');

const BUILDING_COUNT = 1999;
const LOT = 26;
const LOTS_X = 3;
const LOTS_Z = 4;
const STREET = 18;
const PITCH_Z = LOT * LOTS_Z + STREET;
const PITCH_X = LOT * LOTS_X + STREET;
const SIDE_X0 = 19;
const COLS_PER_SIDE = 6;
const CAR_LANE_X = 6;
const CAR_START_Z = 9;
const WHEELBASE = 2.75;
const CRUISE_SPEED = 36; // ~130 km/h spirited racing pace
const MANUAL_TIMEOUT_MS = 2000;

type DemoCameraMode = 'chase' | 'chaseFar' | 'hood' | 'orbit';
const CAMERA_MODES: readonly DemoCameraMode[] = ['chase', 'chaseFar', 'hood', 'orbit'];
const TOD_MODES: readonly TimeOfDayPreset[] = ['night', 'dusk', 'day'];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readQuery() {
  const sp = new URLSearchParams(window.location.search);
  const presetRaw = sp.get('preset') as QualityPresetName | null;
  const preset: QualityPresetName = presetRaw && QUALITY_ORDER.includes(presetRaw) ? presetRaw : 'high';
  const scaleRaw = sp.get('scale');
  const scaleParsed = scaleRaw !== null ? parseFloat(scaleRaw) : NaN;
  const todRaw = sp.get('tod') as TimeOfDayPreset | null;
  const tod: TimeOfDayPreset = todRaw && TOD_MODES.includes(todRaw) ? todRaw : 'night';
  const boolParam = (k: string): boolean | undefined => {
    const v = sp.get(k);
    if (v === '0' || v === 'false') return false;
    if (v === '1' || v === 'true') return true;
    return undefined;
  };
  return {
    preset,
    scale: Number.isFinite(scaleParsed) ? clamp(scaleParsed, 0.25, 1.0) : undefined,
    tod,
    drs: boolParam('drs'),
    hiz: boolParam('hiz'),
    ssr: boolParam('ssr'),
    particles: boolParam('particles'),
    bloom: boolParam('bloom'),
    prepass: boolParam('prepass'),
    fxaa: boolParam('fxaa'),
    debugMeshlets: sp.get('debug') === 'meshlets',
    meshUrl: sp.get('mesh'),
  };
}

async function main(): Promise<void> {
  const q = readQuery();
  let renderer: RacingRenderer;
  try {
    renderer = await RacingRenderer.create(canvas, {
      preset: q.preset,
      scale: q.scale,
      enableDrs: q.drs,
      enableDepthPrepass: q.prepass,
      enableHiZ: q.hiz,
      enableSsr: q.ssr,
      enableParticles: q.particles,
      enableBloom: q.bloom,
      enableFxaa: q.fxaa,
      debugMeshlets: q.debugMeshlets,
    });
  } catch (e) {
    hud.textContent = `⚠ ${e instanceof Error ? e.message : String(e)}`;
    console.error(e);
    return;
  }

  // ---- Register `.ogmesh` assets into the unified GPU Mega-Buffer
  const cubeHandle = renderer.registerMeshletAsset(buildUnitCubeOgMesh(), 'road-deck');
  const towerHandle = renderer.registerMeshletAsset(buildTowerOgMesh(), 'city-tower');
  const lampHandle = renderer.registerMeshletAsset(buildStreetLampOgMesh(), 'street-lamp');
  const defaultCarHandle = renderer.registerMeshletAsset(buildSportsCarOgMesh(), 'sports-car');
  const wheelHandle = renderer.registerMeshletAsset(buildWheelOgMesh(), 'racing-wheel');

  let playerCarHandle = defaultCarHandle;
  let externalCarLoaded = false;
  let activeCarLabel = 'built-in GT (.ogmesh)';
  const assetWorker = new AssetWorkerClient();

  if (q.meshUrl) {
    try {
      const parsed = await assetWorker.fetchOgMesh(q.meshUrl);
      playerCarHandle = renderer.registerMeshletAsset(parsed, q.meshUrl);
      activeCarLabel = `${q.meshUrl} (v${parsed.header.version}, ${parsed.header.meshletCount} meshlets)`;
      externalCarLoaded = true;
    } catch (err) {
      console.warn('Failed to fetch ?mesh:', err);
    }
  }

  // ---- Build Static Racing World (uploaded ONCE to GPU — 0 bytes/frame thereafter!)
  const world = new RacingWorld();
  let todIdx = TOD_MODES.indexOf(q.tod);
  world.setTimeOfDay(TOD_MODES[todIdx]);

  const camera = new RacingCamera();
  const rows = Math.ceil(BUILDING_COUNT / (COLS_PER_SIDE * 2));
  const cityLength = Math.ceil(rows / LOTS_Z) * PITCH_Z;
  const zMax = 260;
  const zMin = -(cityLength + 260);

  const m4 = new Matrix4();
  const pos = new Vector3();
  const quat = new Quaternion();
  const scl = new Vector3();

  // [0] Road & city ground deck
  pos.set(0, -0.5, (zMax + zMin) * 0.5);
  scl.set(240, 0.5, (zMax - zMin) * 0.5);
  m4.compose(pos, quat, scl);
  world.addStaticInstance(cubeHandle, m4, [1, 1, 1], SurfaceKind.RoadDeck, false, 0);

  // [1..1999] Stepped skyline skyscrapers
  {
    const rand = mulberry32(0x0a11d001);
    const tints: ReadonlyArray<Vec3Tuple> = [
      [0.88, 0.94, 1.12],
      [1.10, 0.98, 0.88],
      [0.72, 0.86, 1.12],
      [1.0, 1.0, 1.0],
    ];
    let n = 0;
    for (let row = 0; n < BUILDING_COUNT; row++) {
      const s = Math.floor(row / LOTS_Z) * PITCH_Z + (row % LOTS_Z) * LOT + LOT / 2;
      for (let side = 0; side < 2; side++) {
        for (let col = 0; col < COLS_PER_SIDE; col++) {
          if (n >= BUILDING_COUNT) break;
          const u = Math.floor(col / LOTS_X) * PITCH_X + (col % LOTS_X) * LOT + LOT / 2;
          const cx = (SIDE_X0 + u) * (side === 0 ? -1 : 1) + (rand() - 0.5) * 3;
          const cz = -s + (rand() - 0.5) * 3;
          const hx = 5.5 + rand() * 4.5;
          const hz = 5.5 + rand() * 4.5;
          const height = 14 + 132 * Math.pow(rand(), 2.15);
          const hy = height * 0.5;
          const lum = 0.065 + rand() * 0.13;
          const tint = tints[Math.floor(rand() * tints.length)];
          pos.set(cx, hy, cz);
          scl.set(hx, hy, hz);
          m4.compose(pos, quat, scl);
          world.addStaticInstance(
            towerHandle,
            m4,
            [lum * tint[0], lum * tint[1], lum * tint[2]],
            SurfaceKind.CityBuilding,
            true,
            n + 1,
          );
          n++;
        }
      }
    }
  }

  // Avenue streetlamps (every 36 m on both kerbs)
  const lampSpacing = 36;
  const lampPairs = Math.floor(cityLength / lampSpacing);
  {
    const qL = new Quaternion().setFromEuler({ x: 0, y: 0, z: 0, order: 'YXZ' } as never);
    const qR = new Quaternion().setFromEuler({ x: 0, y: Math.PI, z: 0, order: 'YXZ' } as never);
    scl.set(1, 1, 1);
    for (let i = 0; i < lampPairs; i++) {
      const z = -(i * lampSpacing + 18);
      pos.set(-16.4, 0, z);
      m4.compose(pos, qL, scl);
      world.addStaticInstance(lampHandle, m4, [1, 1, 1], SurfaceKind.EmissiveLamp, false, 5000 + i * 2);

      pos.set(16.4, 0, z);
      m4.compose(pos, qR, scl);
      world.addStaticInstance(lampHandle, m4, [1, 1, 1], SurfaceKind.EmissiveLamp, false, 5001 + i * 2);
    }
  }

  // ---- Register 6 Racing Vehicles (Player + 5 AI Rivals in a tight street-racing pack!)
  const playerId = world.addVehicle({
    bodyAsset: playerCarHandle,
    wheelAsset: externalCarLoaded ? null : wheelHandle,
    bodyYawOffset: externalCarLoaded ? Math.PI : 0,
    paintTint: [1.0, 1.0, 1.0],
    emitHeadlights: true,
    emitTaillight: true,
  });
  world.playerVehicleId = playerId;

  interface RivalState {
    id: number;
    laneX: number;
    targetLaneX: number;
    zOffset: number;
    speed: number;
    phase: number;
    wheelSpin: number;
  }

  const rivalSpecs: ReadonlyArray<{ lane: number; zOff: number; speed: number; tint: Vec3Tuple; hl: boolean }> = [
    { lane: 2.2, zOff: -14, speed: 36.8, tint: [0.15, 0.55, 1.45], hl: true }, // electric sapphire
    { lane: 10.0, zOff: -24, speed: 37.5, tint: [1.35, 0.88, 0.12], hl: false }, // solar gold
    { lane: 6.0, zOff: -38, speed: 36.2, tint: [0.92, 0.95, 1.02], hl: false }, // pearl white
    { lane: -2.5, zOff: -20, speed: 34.5, tint: [0.12, 1.15, 0.62], hl: false }, // emerald GT
    { lane: -10.0, zOff: -46, speed: 38.0, tint: [1.15, 0.25, 1.10], hl: false }, // midnight magenta
  ];

  const rivals: RivalState[] = rivalSpecs.map((r, idx) => ({
    id: world.addVehicle({
      bodyAsset: defaultCarHandle,
      wheelAsset: wheelHandle,
      paintTint: r.tint,
      emitHeadlights: r.hl,
      emitTaillight: true,
    }),
    laneX: r.lane,
    targetLaneX: r.lane,
    zOffset: r.zOff,
    speed: r.speed,
    phase: idx * 1.37,
    wheelSpin: 0,
  }));

  // ---- Input & Drag-and-Drop `.ogmesh` live swap
  const controls = { throttle: 0, steer: 0 };
  let camIdx = 0;
  const down = new Set<string>();
  const syncInput = (): void => {
    const axis = (posKeys: string[], negKeys: string[]): number =>
      (posKeys.some((k) => down.has(k)) ? 1 : 0) - (negKeys.some((k) => down.has(k)) ? 1 : 0);
    controls.throttle = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);
    controls.steer = axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
  };

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'KeyC') {
      camIdx = (camIdx + 1) % CAMERA_MODES.length;
      renderer.invalidateHiZ();
      return;
    }
    if (e.code === 'KeyT') {
      todIdx = (todIdx + 1) % TOD_MODES.length;
      world.setTimeOfDay(TOD_MODES[todIdx]);
      return;
    }
    if (e.code === 'KeyH') {
      renderer.enableHiZ = !renderer.enableHiZ;
      renderer.invalidateHiZ();
      return;
    }
    if (e.code === 'KeyS' && !down.has('KeyS') && e.shiftKey) {
      renderer.enableSsr = !renderer.enableSsr;
      return;
    }
    if (e.code === 'KeyV') {
      renderer.enableSsr = !renderer.enableSsr;
      return;
    }
    if (e.code === 'KeyP') {
      renderer.enableParticles = !renderer.enableParticles;
      return;
    }
    if (e.code === 'KeyB') {
      renderer.enableBloom = !renderer.enableBloom;
      return;
    }
    if (e.code === 'KeyZ') {
      renderer.enableDepthPrepass = !renderer.enableDepthPrepass;
      return;
    }
    if (e.code === 'KeyR') {
      renderer.drs.enabled = !renderer.drs.enabled;
      return;
    }
    if (e.code === 'KeyU') {
      renderer.enableTsr = !renderer.enableTsr;
      renderer.invalidateHiZ();
      return;
    }
    if (e.code === 'KeyI') {
      renderer.enableSsgi = !renderer.enableSsgi;
      return;
    }
    if (e.code === 'KeyE') {
      renderer.enableEnvCube = !renderer.enableEnvCube;
      return;
    }
    if (e.code === 'KeyL') {
      renderer.enableMegaLights = !renderer.enableMegaLights;
      return;
    }
    if (e.code === 'KeyF') {
      renderer.enableVolumetricFog = !renderer.enableVolumetricFog;
      return;
    }
    if (e.code === 'KeyK') {
      renderer.enableAnamorphic = !renderer.enableAnamorphic;
      return;
    }
    if (e.code === 'KeyO') {
      camIdx = CAMERA_MODES.indexOf('orbit');
      renderer.enableDof = !renderer.enableDof;
      renderer.invalidateHiZ();
      return;
    }
    if (e.code === 'KeyM') {
      renderer.debugViewMode = (renderer.debugViewMode + 1) % 7;
      renderer.debugMeshlets = renderer.debugViewMode === 1;
      return;
    }
    const presetKey: Record<string, QualityPresetName> = {
      Digit1: 'low',
      Digit2: 'medium',
      Digit3: 'high',
      Digit4: 'ultra',
      Digit5: 'cinematic',
    };
    if (e.code in presetKey) {
      renderer.setPreset(presetKey[e.code]);
      return;
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      e.preventDefault();
      down.add(e.code);
      syncInput();
    }
  });
  window.addEventListener('keyup', (e) => {
    down.delete(e.code);
    syncInput();
  });
  window.addEventListener('blur', () => {
    down.clear();
    syncInput();
  });

  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    try {
      const parsed = await assetWorker.parseOgMeshAsync(await file.arrayBuffer());
      playerCarHandle = renderer.registerMeshletAsset(parsed, file.name);
      world.swapVehicleBody(playerId, playerCarHandle, true, Math.PI);
      activeCarLabel = `${file.name} (v${parsed.header.version}, ${parsed.header.meshletCount} meshlets)`;
      renderer.invalidateHiZ();
    } catch (err) {
      console.error('Failed to load dropped .ogmesh:', err);
    }
  });

  // ---- Racing Simulation State
  const car = {
    x: CAR_LANE_X,
    z: CAR_START_Z,
    yaw: 0,
    speed: CRUISE_SPEED,
    wheelSpin: 0,
    steerVis: 0,
    pitch: 0,
    roll: 0,
    brakeHeat: 0,
  };
  let camYaw = 0;
  let camFov = 62;
  let orbitAngle = 0;
  let snapCamera = true;
  let lastManualMs = -Infinity;
  let manual = false;
  let lastNow = 0;

  let fps = 0;
  let frames = 0;
  let winStart = performance.now();
  let lastHud = 0;

  const diag = {
    getStats: () => renderer.getStats(),
    getPreset: () => renderer.currentPreset.name,
    getLastError: () => renderer.getLastError(),
    setPreset: (p: QualityPresetName) => renderer.setPreset(p),
    setTimeOfDay: (t: TimeOfDayPreset) => world.setTimeOfDay(t),
    setDebugMeshlets: (on: boolean) => {
      renderer.debugMeshlets = on;
      renderer.debugViewMode = on ? 1 : 0;
    },
    setDebugView: (mode: number) => {
      renderer.debugViewMode = mode;
      renderer.debugMeshlets = mode === 1;
    },
    setTsr: (on: boolean) => {
      renderer.enableTsr = on;
      renderer.invalidateHiZ();
    },
    setHiZ: (on: boolean) => {
      renderer.enableHiZ = on;
      renderer.invalidateHiZ();
    },
    setSsr: (on: boolean) => {
      renderer.enableSsr = on;
    },
    setDepthPrepass: (on: boolean) => {
      renderer.enableDepthPrepass = on;
    },
    setCameraMode: (mode: DemoCameraMode) => {
      const idx = CAMERA_MODES.indexOf(mode);
      if (idx >= 0) {
        camIdx = idx;
        renderer.invalidateHiZ();
      }
    },
  };
  (window as unknown as { __ogRenderer?: typeof diag }).__ogRenderer = diag;

  const formatHud = (): string => {
    const s = renderer.getStats();
    const p = s.profiler;
    const { gpuInfo, features } = renderer;
    const name = gpuInfo.description || [gpuInfo.vendor, gpuInfo.architecture, gpuInfo.device].filter(Boolean).join(' ');
    const lines: string[] = [];
    lines.push(
      `OPEN-GRID · AAA WebGPU Racing Engine · [${renderer.currentPreset.name.toUpperCase()} / ${world.atmosphere.name.toUpperCase()}]`,
    );
    const hdrTag = features.rg11b10ufloatRenderable ? 'rg11b10' : 'rgba16f';
    lines.push(
      `GPU      ${name} [${gpuInfo.vendor} · ${hdrTag}${features.subgroups ? ' · sg' : ''}${features.shaderF16 ? ' · f16' : ''}]${gpuInfo.isFallbackAdapter ? ' ⚠ FALLBACK' : ''}`,
    );
    lines.push(
      `Pipeline EarlyZ ${mark(renderer.enableDepthPrepass)}  2P-HiZ ${mark(renderer.enableHiZ)}  TSR ${mark(s.tsrEnabled)}  SSGI ${mark(s.ssgiEnabled)}  Cube ${mark(s.envCubeEnabled)}  MegaL ${mark(s.megaLightsEnabled)}  VolFog ${mark(s.volFogEnabled)}  SSR ${mark(renderer.enableSsr)}`,
    );
    lines.push(
      `Res      Render ${s.renderWidth}×${s.renderHeight} -> Display ${s.backingWidth}×${s.backingHeight} (scale ${s.effectiveScale.toFixed(2)})   ${fps.toFixed(1)} FPS   CPU ${fmt(s.cpuSubmitMs, 2)} ms`,
    );
    if (features.timestampQuery) {
      lines.push(
        `GPU ms   Total ${fmt(p.totalGpuMs)}  |  Cull ${fmt(p.cullMs, 2)}  CSM4 ${fmt(p.shadowMs, 2)}  PreZ ${fmt(p.prepassMs, 2)}  PBR ${fmt(p.mainMs, 2)}  HiZ ${fmt(p.hizMs, 2)}  Lumen+Fog ${fmt(p.lumenMs, 2)}  Comp ${fmt(p.ssrCompMs, 2)}  Bloom ${fmt(p.bloomMs, 2)}  TSR ${fmt(p.tsrMs, 2)}  Post ${fmt(p.postMs, 2)}`,
      );
    } else {
      lines.push(`GPU ms   n/a (timestamp-query unsupported, skip ${s.profilerSkipped})`);
    }
    if (p.visibleMeshlets !== null && s.totalWorkItems > 0) {
      const culledPct = (1 - p.visibleMeshlets / s.totalWorkItems) * 100;
      lines.push(
        `Meshlets ${p.visibleMeshlets}/${s.totalWorkItems} visible (${culledPct.toFixed(1)}% culled: F ${p.frustumCulled ?? 0} · Cone ${p.coneCulled ?? 0} · Hi-Z ${p.hizCulled ?? 0})  Tris ${(p.visibleTris ?? 0).toLocaleString()}`,
      );
      lines.push(
        `Scene    Lights ${s.activeLights}  Ptcl ${s.activeParticles}  Skids ${s.activeSkidmarks}  VRAM ${s.vramUsedMb.toFixed(1)} MB  Anam ${mark(renderer.enableAnamorphic)}  DoF ${mark(renderer.enableDof)}`,
      );
    } else {
      lines.push(`Meshlets … / ${s.totalWorkItems}   Draws 1 indirect`);
    }
    const dbgLabels = ['Final', 'Meshlet LODs', 'Motion Vec', 'SSGI Bounce', 'Froxel Heat', 'CSM Cascades', 'Hi-Z Depth'];
    lines.push(
      `Pack     6 cars · ${(car.speed * 3.6).toFixed(0)} km/h · cam ${CAMERA_MODES[camIdx]} · view ${dbgLabels[renderer.debugViewMode] ?? 'Final'} · ${activeCarLabel}`,
    );
    lines.push('Keys     WASD drive · C cam · 1-5 quality · T tod · U TSR · I SSGI · L MegaL · F VolFog · E Cube · K Anam · O DoF · M debug');
    const err = renderer.getLastError();
    lines.push(err ? `⚠ WebGPU error: ${err}` : 'Errors   none');
    return lines.join('\n');
  };

  const loop = (now: number): void => {
    const dt = lastNow === 0 ? 1 / 60 : Math.min((now - lastNow) / 1000, 0.1);
    lastNow = now;
    const tSec = now * 0.001;

    // Player car physics
    if (controls.throttle !== 0 || controls.steer !== 0) lastManualMs = now;
    manual = now - lastManualMs < MANUAL_TIMEOUT_MS;
    const throttle = manual ? controls.throttle : clamp((CRUISE_SPEED - car.speed) * 0.4, -1, 1);
    const steer = manual
      ? controls.steer
      : clamp((-clamp((CAR_LANE_X - car.x) * 0.05, -0.35, 0.35) - wrapAngle(car.yaw)) * 1.6, -1, 1);

    let accel = 0;
    if (throttle > 0) accel = throttle * 13 * (1 - clamp(car.speed / 82, 0, 1));
    else if (throttle < 0) accel = car.speed > 0.5 ? throttle * 22 : throttle * 5 * (1 - Math.min(-car.speed / 9, 1));
    accel -= car.speed * 0.010 + Math.sign(car.speed) * 0.30;
    car.speed += accel * dt;
    if (Math.abs(car.speed) < 0.05 && throttle === 0) car.speed = 0;

    const maxSteer = 0.52 / (1 + (car.speed / 24) ** 2);
    const steerAngle = steer * maxSteer;
    car.yaw = wrapAngle(car.yaw + (car.speed / WHEELBASE) * Math.tan(steerAngle) * dt);
    car.x = clamp(car.x - Math.sin(car.yaw) * car.speed * dt, -220, 220);
    car.z = clamp(car.z - Math.cos(car.yaw) * car.speed * dt, -(cityLength + 180), 240);
    car.wheelSpin += (car.speed / 0.34) * dt;
    car.steerVis += (steerAngle - car.steerVis) * expLerpAlpha(14, dt);

    const braking = throttle < -0.1 && car.speed > 1.0 ? clamp(-throttle, 0, 1) : 0;
    car.brakeHeat = clamp(car.brakeHeat + (braking * 1.8 - 0.55) * dt, 0, 1);
    const targetPitch = clamp(-accel * 0.0022, -0.04, 0.04);
    const targetRoll = clamp(-steer * clamp(car.speed / 35, 0, 1) * 0.045, -0.05, 0.05);
    car.pitch += (targetPitch - car.pitch) * expLerpAlpha(10, dt);
    car.roll += (targetRoll - car.roll) * expLerpAlpha(10, dt);

    if (-car.z > cityLength - 80) {
      car.z = CAR_START_Z;
      car.x = CAR_LANE_X;
      car.yaw = 0;
      snapCamera = true;
      renderer.invalidateHiZ();
    }

    world.setVehiclePose(playerId, {
      x: car.x,
      y: 0,
      z: car.z,
      yaw: car.yaw,
      pitch: car.pitch,
      roll: car.roll,
      steerAngle: car.steerVis,
      wheelSpin: car.wheelSpin,
      speedMs: car.speed,
      braking,
      brakeHeat: car.brakeHeat,
      throttle: Math.max(0, throttle),
      slipRatio: clamp(Math.abs(steer) * (car.speed / 30), 0, 1),
    });

    // Update 5 rival cars weaving cleanly ahead in the pack
    for (let i = 0; i < rivals.length; i++) {
      const r = rivals[i];
      const weave = Math.sin(tSec * 0.55 + r.phase) * 1.4;
      const targetX = r.targetLaneX + weave;
      const dx = targetX - r.laneX;
      r.laneX += dx * expLerpAlpha(2.5, dt);
      const yaw = clamp(-dx * 0.08, -0.18, 0.18);
      r.zOffset += (car.speed - r.speed) * dt * 0.25;
      // Keep rivals visually packed 12..58 m ahead of the player
      const targetZOff = -14 - i * 8.5 + Math.sin(tSec * 0.4 + r.phase) * 4.5;
      r.zOffset += (targetZOff - r.zOffset) * expLerpAlpha(1.2, dt);
      r.wheelSpin += (r.speed / 0.34) * dt;
      const rivalBrake = Math.sin(tSec * 0.7 + r.phase * 2.0) > 0.78 ? 0.8 : 0.0;

      world.setVehiclePose(r.id, {
        x: r.laneX,
        y: 0,
        z: car.z + r.zOffset,
        yaw,
        roll: -yaw * 0.25,
        steerAngle: yaw * 0.7,
        wheelSpin: r.wheelSpin,
        speedMs: r.speed,
        braking: rivalBrake,
        brakeHeat: rivalBrake * 0.75,
      });
    }

    // Populate 130+ live Clustered Forward+ dynamic lights:
    //   - 40 pairs (80) avenue streetlamps ahead & behind
    //   - 32 colorful neon storefront light pools along both building facades
    //   - 4 pulsing red/blue emergency strobes ahead on the avenue
    const night = world.atmosphere.nightFactor;
    const basePair = Math.max(0, Math.floor((-car.z - 18) / lampSpacing) - 2);
    let slot = 0;
    for (let i = 0; i < 40; i++) {
      const z = -((basePair + i) * lampSpacing + 18);
      const inten = 34 * night;
      world.setAmbientPointLight(slot++, -14.0, 7.6, z, 1.0, 0.68, 0.32, inten, 38);
      world.setAmbientPointLight(slot++, 14.0, 7.6, z, 1.0, 0.68, 0.32, inten, 38);
    }
    const neonPalette: ReadonlyArray<readonly [number, number, number]> = [
      [0.08, 0.85, 1.4], // electric cyan
      [1.4, 0.14, 0.65], // underground magenta
      [1.25, 0.52, 0.08], // amber neon
      [0.25, 1.15, 0.45], // emerald accent
    ];
    for (let i = 0; i < 16; i++) {
      const z = -((basePair + i) * 24 + 12);
      const cL = neonPalette[i % neonPalette.length];
      const cR = neonPalette[(i + 2) % neonPalette.length];
      const inten = 22 * night;
      world.setAmbientPointLight(slot++, -17.2, 3.0, z, cL[0], cL[1], cL[2], inten, 24);
      world.setAmbientPointLight(slot++, 17.2, 3.0, z, cR[0], cR[1], cR[2], inten, 24);
    }
    const strobeFlash = Math.sin(tSec * 14.0) > 0 ? 1 : 0;
    for (let i = 0; i < 2; i++) {
      const z = car.z - 68 - i * 95;
      world.setAmbientPointLight(slot++, -11.5, 2.2, z, 1.4, 0.08, 0.12, (12 + 46 * strobeFlash) * night, 34);
      world.setAmbientPointLight(slot++, -9.8, 2.2, z, 0.10, 0.38, 1.6, (12 + 46 * (1 - strobeFlash)) * night, 34);
    }

    world.shadowFocus.set(car.x, 0, car.z - 14);

    // Racing Chase / Hood / Orbit Camera
    if (snapCamera) {
      camYaw = car.yaw;
      snapCamera = false;
    }
    const mode = CAMERA_MODES[camIdx];
    const speedQ = clamp(Math.abs(car.speed) / 65, 0, 1);
    const targetFov = mode === 'hood' ? 68 + 14 * speedQ * speedQ : 60 + 12 * speedQ * speedQ;
    camFov += (targetFov - camFov) * expLerpAlpha(3.2, dt);

    if (mode === 'orbit') {
      orbitAngle += dt * 0.42;
      renderer.enableDof = renderer.currentPreset.dofInOrbit;
      renderer.dofFocusDistance = 11.5;
      camera.setLookAt(
        car.x + Math.sin(orbitAngle) * 11.5,
        3.2 + 1.1 * Math.sin(orbitAngle * 0.7),
        car.z + Math.cos(orbitAngle) * 11.5,
        car.x,
        0.85,
        car.z,
        camFov,
      );
    } else if (mode === 'hood') {
      renderer.enableDof = false;
      const fx = -Math.sin(car.yaw);
      const fz = -Math.cos(car.yaw);
      camera.setLookAt(car.x + fx * 0.35, 1.32, car.z + fz * 0.35, car.x + fx * 28, 1.05, car.z + fz * 28, camFov);
    } else {
      renderer.enableDof = false;
      camYaw += wrapAngle(car.yaw - camYaw) * expLerpAlpha(4.8, dt);
      const fx = -Math.sin(camYaw);
      const fz = -Math.cos(camYaw);
      const distBack = (mode === 'chaseFar' ? 9.4 : 6.0) + speedQ * 1.1;
      const height = (mode === 'chaseFar' ? 2.85 : 1.92) + speedQ * 0.18;
      camera.setLookAt(
        car.x - fx * distBack,
        height,
        car.z - fz * distBack,
        car.x + fx * 14,
        1.0,
        car.z + fz * 14,
        camFov,
      );
    }

    try {
      renderer.render(world, camera, tSec);
    } catch (e) {
      hud.textContent = `⚠ frame failed: ${e instanceof Error ? e.message : String(e)}`;
      console.error(e);
      return;
    }

    frames++;
    const t = performance.now();
    if (t - winStart >= 500) {
      fps = (frames * 1000) / (t - winStart);
      frames = 0;
      winStart = t;
    }
    if (t - lastHud >= 250) {
      lastHud = t;
      hud.textContent = formatHud();
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

void main();
