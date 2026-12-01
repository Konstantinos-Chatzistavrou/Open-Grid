/**
 * demo.ts — Interactive racing showcase powered by the Three.js-inspired `@open-grid/webgpu-renderer`.
 *
 * Controls:
 *   W/S or Up/Down     Throttle / Brake (brake lights brighten dynamically)
 *   A/D or Left/Right  Steer (front wheels turn visibly)
 *   C                  Cycle camera: chase -> far chase -> hood -> orbit
 *   1..5               Quality presets: low / medium / high / ultra / max
 *   T                  Cycle time-of-day: night -> dusk -> day
 *   H                  Toggle Hi-Z occlusion culling
 *   B                  Toggle HDR Bloom
 *   M                  Toggle Meshlet Cluster Debug view
 *   Drag & drop        Drop any packed `.ogmesh` file onto the canvas to live-swap the car!
 *
 * Query params:
 *   ?preset=low|medium|high|ultra|max  &scale=0.25..1.0  &tod=night|dusk|day
 *   &hiz=0|1  &bloom=0|1  &fxaa=0|1  &debug=meshlets  &mesh=<url.ogmesh>
 */
import {
  Color,
  Euler,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PointLight,
  QUALITY_ORDER,
  Quaternion,
  Scene,
  SpotLight,
  SurfaceKind,
  Vector3,
  WebGPURenderer,
  buildSportsCarOgMesh,
  buildStreetLampOgMesh,
  buildTowerOgMesh,
  buildUnitCubeOgMesh,
  buildWheelOgMesh,
  clamp,
  expLerpAlpha,
  parseOgMesh,
  wrapAngle,
  type QualityPresetName,
  type TimeOfDayPreset,
} from './index';

const canvas = document.getElementById('gpu-canvas') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;

const fmt = (v: number | null, digits = 3): string => (v === null ? 'n/a' : v.toFixed(digits));
const mark = (on: boolean): string => (on ? '✓' : '✗');

// City geometry constants (matched with meshlet_pbr.wgsl)
const BUILDING_COUNT = 1999;
const LOT = 26;
const LOTS_X = 3;
const LOTS_Z = 4;
const STREET = 18;
const PITCH_Z = LOT * LOTS_Z + STREET; // 122
const PITCH_X = LOT * LOTS_X + STREET; // 96
const SIDE_X0 = 19;
const COLS_PER_SIDE = 6;
const CAR_LANE_X = 6;
const CAR_START_Z = 9;
const WHEELBASE = 2.75;
const CRUISE_SPEED = 26;
const MANUAL_TIMEOUT_MS = 1800;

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

function readQuery(): {
  preset: QualityPresetName;
  scale?: number;
  tod: TimeOfDayPreset;
  hiz?: boolean;
  bloom?: boolean;
  fxaa?: boolean;
  debugMeshlets: boolean;
  meshUrl: string | null;
} {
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
    hiz: boolParam('hiz'),
    bloom: boolParam('bloom'),
    fxaa: boolParam('fxaa'),
    debugMeshlets: sp.get('debug') === 'meshlets',
    meshUrl: sp.get('mesh'),
  };
}

async function main(): Promise<void> {
  const q = readQuery();
  let renderer: WebGPURenderer;
  try {
    renderer = await WebGPURenderer.create(canvas, {
      preset: q.preset,
      scale: q.scale,
      enableHiZ: q.hiz,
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
  const cubeHandle = renderer.registerMeshletAsset(buildUnitCubeOgMesh(), 'ground-deck');
  const towerHandle = renderer.registerMeshletAsset(buildTowerOgMesh(), 'city-tower');
  const lampHandle = renderer.registerMeshletAsset(buildStreetLampOgMesh(), 'street-lamp');
  let carHandle = renderer.registerMeshletAsset(buildSportsCarOgMesh(), 'sports-car');
  const wheelHandle = renderer.registerMeshletAsset(buildWheelOgMesh(), 'racing-wheel');

  let activeCarLabel = 'procedural GT (built-in .ogmesh)';
  let externalCarLoaded = false;

  // Optional ?mesh=<url.ogmesh> autoload
  if (q.meshUrl) {
    try {
      const resp = await fetch(q.meshUrl);
      if (resp.ok) {
        const parsed = parseOgMesh(await resp.arrayBuffer());
        carHandle = renderer.replaceMeshletAsset(carHandle, parsed, q.meshUrl);
        activeCarLabel = `${q.meshUrl} (${parsed.header.meshletCount} meshlets)`;
        externalCarLoaded = true;
      }
    } catch (err) {
      console.warn('Failed to fetch ?mesh:', err);
    }
  }

  // ---- Build Three.js-inspired Scene Graph
  const scene = new Scene();
  let todIdx = TOD_MODES.indexOf(q.tod);
  scene.setTimeOfDay(TOD_MODES[todIdx]);

  const camera = new PerspectiveCamera(62, 16 / 9, 0.1);

  // Road & City Ground Deck
  const rows = Math.ceil(BUILDING_COUNT / (COLS_PER_SIDE * 2));
  const cityLength = Math.ceil(rows / LOTS_Z) * PITCH_Z;
  const zMax = 260;
  const zMin = -(cityLength + 260);
  const roadMat = new MeshStandardMaterial({ surfaceKind: SurfaceKind.RoadDeck });
  const deckMesh = new Mesh(cubeHandle, roadMat);
  deckMesh.name = 'avenue-deck';
  deckMesh.castShadow = false;
  deckMesh.position.set(0, -0.5, (zMax + zMin) * 0.5);
  deckMesh.scale.set(240, 0.5, (zMax - zMin) * 0.5);
  scene.add(deckMesh);

  // 1,999 Stepped Skyline Buildings (InstancedMesh -> GPU meshlet culling + Hi-Z)
  const buildingMat = new MeshStandardMaterial({ surfaceKind: SurfaceKind.CityBuilding });
  const buildings = new InstancedMesh(towerHandle, BUILDING_COUNT, buildingMat);
  buildings.name = 'city-skyline';
  buildings.count = BUILDING_COUNT;
  {
    const rand = mulberry32(0x0a11d001);
    const tints: ReadonlyArray<readonly [number, number, number]> = [
      [0.88, 0.94, 1.12],
      [1.10, 0.98, 0.88],
      [0.72, 0.86, 1.12],
      [1.0, 1.0, 1.0],
    ];
    const m4 = new Matrix4();
    const pos = new Vector3();
    const quat = new Quaternion();
    const scl = new Vector3();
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
          buildings.setMatrixAt(n, m4);
          buildings.setColorAt(n, [lum * tint[0], lum * tint[1], lum * tint[2]]);
          buildings.setSurfaceKindAt(n, SurfaceKind.CityBuilding);
          n++;
        }
      }
    }
  }
  scene.add(buildings);

  // Avenue Streetlamps (InstancedMesh, every 36 m on both kerbs)
  const lampSpacing = 36;
  const lampPairs = Math.floor(cityLength / lampSpacing);
  const lampTotal = lampPairs * 2;
  const lampMat = new MeshStandardMaterial({ surfaceKind: SurfaceKind.EmissiveLamp });
  const lamps = new InstancedMesh(lampHandle, lampTotal, lampMat);
  lamps.name = 'avenue-streetlamps';
  lamps.count = lampTotal;
  lamps.castShadow = false;
  {
    const m4 = new Matrix4();
    const pos = new Vector3();
    const quatL = new Quaternion().setFromEuler(new Euler(0, 0, 0));
    const quatR = new Quaternion().setFromEuler(new Euler(0, Math.PI, 0));
    const scl = new Vector3(1, 1, 1);
    let idx = 0;
    for (let i = 0; i < lampPairs; i++) {
      const z = -(i * lampSpacing + 18);
      pos.set(-16.4, 0, z);
      m4.compose(pos, quatL, scl);
      lamps.setMatrixAt(idx, m4);
      lamps.setColorAt(idx, [1, 1, 1]);
      lamps.setSurfaceKindAt(idx, SurfaceKind.EmissiveLamp);
      idx++;

      pos.set(16.4, 0, z);
      m4.compose(pos, quatR, scl);
      lamps.setMatrixAt(idx, m4);
      lamps.setColorAt(idx, [1, 1, 1]);
      lamps.setSurfaceKindAt(idx, SurfaceKind.EmissiveLamp);
      idx++;
    }
  }
  scene.add(lamps);

  // ---- Player Car Hierarchy (Group -> Body Mesh + 4 Spinning/Steering Wheel Meshes + Headlights + Brake Glow)
  const carGroup = new Group();
  carGroup.name = 'player-car';
  const carMat = new MeshPhysicalMaterial({ clearcoat: 1.0, clearcoatRoughness: 0.06 });
  const carBodyMesh = new Mesh(carHandle, carMat);
  carBodyMesh.name = 'car-body';
  if (externalCarLoaded) carBodyMesh.rotation.y = Math.PI;
  carGroup.add(carBodyMesh);

  const wheelDefs: ReadonlyArray<{ name: string; x: number; z: number; front: boolean }> = [
    { name: 'wheel-fl', x: -0.92, z: -1.36, front: true },
    { name: 'wheel-fr', x: 0.92, z: -1.36, front: true },
    { name: 'wheel-rl', x: -0.94, z: 1.38, front: false },
    { name: 'wheel-rr', x: 0.94, z: 1.38, front: false },
  ];
  const wheels = wheelDefs.map((w) => {
    const pivot = new Group();
    pivot.name = `${w.name}-pivot`;
    pivot.position.set(w.x, 0.34, w.z);
    pivot.visible = !externalCarLoaded;
    const mesh = new Mesh(wheelHandle);
    mesh.name = w.name;
    pivot.add(mesh);
    carGroup.add(pivot);
    return { pivot, mesh, front: w.front };
  });

  // Dual LED Headlight SpotLights + Rear Brake PointLight attached to the car hierarchy
  const headLeft = new SpotLight(new Color(1.0, 0.94, 0.84), 68, 78, 0.56, 0.52);
  headLeft.position.set(-0.66, 0.56, -2.18);
  headLeft.target.position.set(-1.1, 0.05, -24.0);
  carGroup.add(headLeft, headLeft.target);

  const headRight = new SpotLight(new Color(1.0, 0.94, 0.84), 68, 78, 0.56, 0.52);
  headRight.position.set(0.66, 0.56, -2.18);
  headRight.target.position.set(1.1, 0.05, -24.0);
  carGroup.add(headRight, headRight.target);

  const tailGlow = new PointLight(new Color(1.0, 0.06, 0.03), 10, 12);
  tailGlow.position.set(0, 0.68, 2.55);
  carGroup.add(tailGlow);

  // Rolling pool of 8 nearest dynamic streetlamp point lights ahead/around the player car
  const streetPoolLights: PointLight[] = [];
  for (let i = 0; i < 8; i++) {
    const pl = new PointLight(new Color(1.0, 0.68, 0.32), 28, 36);
    scene.add(pl);
    streetPoolLights.push(pl);
  }
  scene.add(carGroup);

  // ---- Input & Drag-and-Drop `.ogmesh` live loader
  const controls = { throttle: 0, steer: 0 };
  let camIdx = 0;
  const down = new Set<string>();
  const syncInput = (): void => {
    const axis = (pos: string[], neg: string[]): number =>
      (pos.some((k) => down.has(k)) ? 1 : 0) - (neg.some((k) => down.has(k)) ? 1 : 0);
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
      scene.setTimeOfDay(TOD_MODES[todIdx]);
      return;
    }
    if (e.code === 'KeyH') {
      renderer.enableHiZ = !renderer.enableHiZ;
      renderer.invalidateHiZ();
      return;
    }
    if (e.code === 'KeyB') {
      renderer.enableBloom = !renderer.enableBloom;
      return;
    }
    if (e.code === 'KeyM') {
      renderer.debugMeshlets = !renderer.debugMeshlets;
      return;
    }
    const presetKey: Record<string, QualityPresetName> = {
      Digit1: 'low',
      Digit2: 'medium',
      Digit3: 'high',
      Digit4: 'ultra',
      Digit5: 'max',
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

  // Drag & drop any packed `.ogmesh` file to swap the player car mesh live!
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    try {
      const parsed = parseOgMesh(await file.arrayBuffer());
      carHandle = renderer.replaceMeshletAsset(carHandle, parsed, file.name);
      carBodyMesh.asset = carHandle;
      carBodyMesh.rotation.y = Math.PI;
      // Hide procedural wheel children when a full hero GLB (which already includes wheels) is dropped
      for (const w of wheels) w.pivot.visible = false;
      activeCarLabel = `${file.name} (${parsed.header.meshletCount} meshlets)`;
      renderer.invalidateHiZ();
    } catch (err) {
      console.error('Failed to load dropped .ogmesh:', err);
    }
  });

  // ---- Driving & Camera Simulation
  const car = { x: CAR_LANE_X, z: CAR_START_Z, yaw: 0, speed: CRUISE_SPEED, wheelSpin: 0, steerVis: 0 };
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

  // Expose live diagnostics hook for automated headless WebGPU verification
  const diag = {
    getStats: () => renderer.getStats(),
    getPreset: () => renderer.currentPreset.name,
    getLastError: () => renderer.getLastError(),
    setPreset: (p: QualityPresetName) => renderer.setPreset(p),
    setTimeOfDay: (t: TimeOfDayPreset) => scene.setTimeOfDay(t),
    setDebugMeshlets: (on: boolean) => {
      renderer.debugMeshlets = on;
    },
    setHiZ: (on: boolean) => {
      renderer.enableHiZ = on;
      renderer.invalidateHiZ();
    },
  };
  (window as unknown as { __ogRenderer?: typeof diag }).__ogRenderer = diag;

  const formatHud = (): string => {
    const s = renderer.getStats();
    const p = s.profiler;
    const { gpuInfo, features } = renderer;
    const name = gpuInfo.description || [gpuInfo.vendor, gpuInfo.architecture, gpuInfo.device].filter(Boolean).join(' ');
    const lines: string[] = [];
    lines.push(`OPEN-GRID · Custom WebGPU Meshlet Renderer · [${renderer.currentPreset.name.toUpperCase()} / ${scene.atmosphere.name.toUpperCase()}]`);
    lines.push(`GPU      ${name} [${gpuInfo.vendor}]${gpuInfo.isFallbackAdapter ? ' ⚠ FALLBACK' : ''}`);
    lines.push(
      `Features f16 ${mark(features.shaderF16)}  subgroups ${mark(features.subgroups)}  ts ${mark(features.timestampQuery)}  Hi-Z ${mark(renderer.enableHiZ)}  Bloom ${mark(renderer.enableBloom)}  FXAA ${mark(renderer.enableFxaa)}`,
    );
    lines.push(
      `Backing  ${s.backingWidth}×${s.backingHeight} (dpr ${s.dprUsed.toFixed(2)})   ${fps.toFixed(1)} FPS   CPU ${fmt(s.cpuSubmitMs, 2)} ms`,
    );
    if (features.timestampQuery) {
      lines.push(
        `GPU ms   Total ${fmt(p.totalGpuMs)}  |  Cull ${fmt(p.cullMs)}  CSM ${fmt(p.shadowMs)}  PBR ${fmt(p.mainMs)}  Hi-Z ${fmt(p.hizMs)}  Post ${fmt(p.postMs)}  (skip ${s.profilerSkipped})`,
      );
    } else {
      lines.push(`GPU ms   n/a (timestamp-query unsupported, skip ${s.profilerSkipped})`);
    }
    if (p.visibleMeshlets !== null && s.totalWorkItems > 0) {
      const culledPct = (1 - p.visibleMeshlets / s.totalWorkItems) * 100;
      lines.push(
        `Meshlets ${p.visibleMeshlets}/${s.totalWorkItems} visible (${culledPct.toFixed(1)}% culled: F ${p.frustumCulled ?? 0} · Cone ${p.coneCulled ?? 0} · Hi-Z ${p.hizCulled ?? 0})`,
      );
      lines.push(
        `Draws    ${s.drawCallsMain} indirect main + ${renderer.currentPreset.shadowCascades} CSM   Tris ${(p.visibleTris ?? 0).toLocaleString()}   Lights ${s.activeLights}`,
      );
    } else {
      lines.push(`Meshlets … / ${s.totalWorkItems}   Draws ${s.drawCallsMain} indirect`);
    }
    lines.push(
      `Car      ${(car.speed * 3.6).toFixed(0)} km/h · ${manual ? 'manual' : 'auto'} · cam ${CAMERA_MODES[camIdx]} · ${activeCarLabel}`,
    );
    lines.push('Keys     WASD drive · C cam · 1-5 quality · T time · H Hi-Z · B bloom · M meshlets · Drop .ogmesh');
    const err = renderer.getLastError();
    lines.push(err ? `⚠ WebGPU error: ${err}` : 'Errors   none');
    return lines.join('\n');
  };

  const loop = (now: number): void => {
    const dt = lastNow === 0 ? 1 / 60 : Math.min((now - lastNow) / 1000, 0.1);
    lastNow = now;

    // Update vehicle
    if (controls.throttle !== 0 || controls.steer !== 0) lastManualMs = now;
    manual = now - lastManualMs < MANUAL_TIMEOUT_MS;
    const throttle = manual ? controls.throttle : clamp((CRUISE_SPEED - car.speed) * 0.4, -1, 1);
    const steer = manual
      ? controls.steer
      : clamp((-clamp((CAR_LANE_X - car.x) * 0.05, -0.35, 0.35) - wrapAngle(car.yaw)) * 1.6, -1, 1);

    let accel = 0;
    if (throttle > 0) accel = throttle * 11 * (1 - clamp(car.speed / 72, 0, 1));
    else if (throttle < 0) accel = car.speed > 0.5 ? throttle * 20 : throttle * 5 * (1 - Math.min(-car.speed / 9, 1));
    accel -= car.speed * 0.011 + Math.sign(car.speed) * 0.32;
    car.speed += accel * dt;
    if (Math.abs(car.speed) < 0.05 && throttle === 0) car.speed = 0;

    const maxSteer = 0.52 / (1 + (car.speed / 22) ** 2);
    const steerAngle = steer * maxSteer;
    car.yaw = wrapAngle(car.yaw + (car.speed / WHEELBASE) * Math.tan(steerAngle) * dt);
    car.x = clamp(car.x - Math.sin(car.yaw) * car.speed * dt, -220, 220);
    car.z = clamp(car.z - Math.cos(car.yaw) * car.speed * dt, -(cityLength + 180), 240);
    car.wheelSpin += (car.speed / 0.34) * dt;
    car.steerVis += (steerAngle - car.steerVis) * expLerpAlpha(14, dt);

    if (-car.z > cityLength - 70) {
      car.z = CAR_START_Z;
      car.x = CAR_LANE_X;
      car.yaw = 0;
      snapCamera = true;
      renderer.invalidateHiZ();
    }

    // Apply transforms to Three.js-style scene graph
    carGroup.position.set(car.x, 0, car.z);
    carGroup.rotation.set(0, car.yaw, -steer * clamp(car.speed / 35, 0, 1) * 0.035, 'YXZ');
    const braking = throttle < -0.1 && car.speed > 1.0;
    carBodyMesh.emissiveBoost = braking ? 2.1 : 1.0;
    const night = scene.atmosphere.nightFactor;
    headLeft.intensity = 68 * Math.max(night, 0.08);
    headRight.intensity = 68 * Math.max(night, 0.08);
    tailGlow.intensity = (braking ? 26 : 10) * Math.max(night, 0.2);

    for (const w of wheels) {
      w.pivot.rotation.y = w.front ? car.steerVis : 0;
      w.mesh.rotation.x = -car.wheelSpin;
    }

    // Position the 8 pooled dynamic streetlamp point lights on the nearest 4 pairs around the car
    const basePair = Math.max(0, Math.floor((-car.z - 18) / lampSpacing) - 1);
    for (let i = 0; i < 4; i++) {
      const z = -((basePair + i) * lampSpacing + 18);
      const inten = 32 * night;
      streetPoolLights[i * 2].position.set(-14.0, 7.6, z);
      streetPoolLights[i * 2].intensity = inten;
      streetPoolLights[i * 2 + 1].position.set(14.0, 7.6, z);
      streetPoolLights[i * 2 + 1].intensity = inten;
    }

    scene.shadowFocus.set(car.x, 0, car.z - 10);
    scene.speedMetersPerSec = Math.abs(car.speed);

    // Update Chase / Hood / Orbit Camera (Threejs-Punk exponential smoothing + quadratic speed FOV)
    if (snapCamera) {
      camYaw = car.yaw;
      snapCamera = false;
    }
    const mode = CAMERA_MODES[camIdx];
    const speedQ = clamp(Math.abs(car.speed) / 60, 0, 1);
    const targetFov = mode === 'hood' ? 68 + 14 * speedQ * speedQ : 60 + 10 * speedQ * speedQ;
    camFov += (targetFov - camFov) * expLerpAlpha(3.2, dt);
    camera.fov = camFov;

    if (mode === 'orbit') {
      orbitAngle += dt * 0.42;
      camera.position.set(
        car.x + Math.sin(orbitAngle) * 11.5,
        3.4 + 1.2 * Math.sin(orbitAngle * 0.7),
        car.z + Math.cos(orbitAngle) * 11.5,
      );
      camera.lookAt(car.x, 0.85, car.z);
    } else if (mode === 'hood') {
      const fx = -Math.sin(car.yaw);
      const fz = -Math.cos(car.yaw);
      camera.position.set(car.x + fx * 0.35, 1.32, car.z + fz * 0.35);
      camera.lookAt(car.x + fx * 28, 1.05, car.z + fz * 28);
    } else {
      camYaw += wrapAngle(car.yaw - camYaw) * expLerpAlpha(4.8, dt);
      const fx = -Math.sin(camYaw);
      const fz = -Math.cos(camYaw);
      const distBack = (mode === 'chaseFar' ? 9.4 : 6.1) + speedQ * 1.1;
      const height = (mode === 'chaseFar' ? 2.85 : 1.95) + speedQ * 0.18;
      camera.position.set(car.x - fx * distBack, height, car.z - fz * distBack);
      camera.lookAt(car.x + fx * 12, 1.0, car.z + fz * 12);
    }

    try {
      renderer.render(scene, camera, now * 0.001);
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
