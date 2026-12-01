/**
 * RenderBackend.ts — Zero-Three.js rendering backend contract for Open-Grid.
 *
 * Isolates gameplay, physics (`rs_core.wasm` + Rapier), traffic, pedestrians, and HUD
 * from the active graphics engine so:
 *   - `?engine=custom` boots `@open-grid/webgpu-renderer` (`RacingRenderer` + `RacingWorld`)
 *     with 0 KB of Three.js downloaded.
 *   - Default URL / `?webgl=1` / `?engine=three` / non-WebGPU browsers lazily load
 *     `ThreeWebGLBackend` via dynamic `import()`.
 */

export type QualityPresetId = 'low' | 'medium' | 'high' | 'ultra' | 'cinematic';
export type AtmospherePresetId = 'night' | 'dusk' | 'day';
export type CameraModeId = 'chase' | 'chaseFar' | 'hood' | 'bumper' | 'orbit' | 'replay';

export interface RenderBackendOptions {
  quality: QualityPresetId;
  atmosphere: AtmospherePresetId;
  showGpuHud?: boolean;
  scale?: number;
  cityId?: string;
  carId?: string;
  mode?: 'free' | 'race';
  rivals?: number;
  trafficCount?: number;
  pedestrianCount?: number;
}

export interface SessionVehicleSpec {
  id: string;
  name: string;
  glbPath: string;
  paintHex: string;
  cgInModel: readonly [number, number, number];
  headlights?: readonly (readonly [number, number, number])[];
  bodyYawOffset?: number;
  isPlayer: boolean;
}

export interface SessionWorldSpec {
  cityId: string;
  cityName: string;
  tilesBase: string;
  routePath: string;
  leftHandTraffic: boolean;
  spawn: { x: number; y: number; z: number; yaw: number };
  vehicles: SessionVehicleSpec[];
  trafficCount: number;
  pedestrianCount: number;
}

export interface VehicleFrameState {
  slotIndex: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  yaw: number;
  pitch: number;
  roll: number;
  steerAngle: number;
  wheelSpin: number;
  speedMs: number;
  braking: number;
  brakeHeat: number;
  throttle: number;
  slipRatio: number;
  visible: boolean;
}

export interface TrafficFrameState {
  count: number;
  /** Packed stride 8 floats per car: [x, y, z, headingRad, length, width, colorIndex, braking] */
  data: Float32Array;
}

export interface PedestrianFrameState {
  count: number;
  /** Packed stride 6 floats per walker: [x, y, z, headingRad, phaseRad, colorIndex] */
  data: Float32Array;
}

export interface CameraFrameState {
  mode: CameraModeId;
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fovDeg: number;
}

export interface SimFrameSnapshot {
  timeSec: number;
  dt: number;
  camera: CameraFrameState;
  vehicles: readonly VehicleFrameState[];
  traffic: TrafficFrameState;
  pedestrians: PedestrianFrameState;
  wetness: number;
  rainIntensity: number;
}

export interface RenderBackendTelemetry {
  backend: 'webgpu-custom' | 'three-legacy';
  gpuName: string;
  preset: QualityPresetId;
  atmosphere: AtmospherePresetId;
  fps: number;
  totalGpuMs: number | null;
  cpuSubmitMs: number | null;
  renderWidth: number;
  renderHeight: number;
  backingWidth: number;
  backingHeight: number;
  visibleMeshlets: number | null;
  totalWorkItems: number;
  visibleTris: number | null;
  activeLights: number;
  activeParticles: number;
  vramUsedMb: number;
  passMs: {
    cull: number | null;
    shadow: number | null;
    prepass: number | null;
    pbr: number | null;
    hiz: number | null;
    lumen: number | null;
    comp: number | null;
    bloom: number | null;
    tsr: number | null;
    post: number | null;
  };
  lastError: string | null;
}

export interface RenderBackend {
  readonly kind: 'webgpu-custom' | 'three-legacy';
  init(canvas: HTMLCanvasElement, opts: RenderBackendOptions): Promise<void>;
  loadSession(worldSpec: SessionWorldSpec): Promise<void>;
  syncFrame(simSnapshot: SimFrameSnapshot): void;
  render(dt: number): void;
  setQuality(preset: QualityPresetId): void;
  setAtmosphere(preset: AtmospherePresetId): void;
  resize(w: number, h: number): void;
  dispose(): void;
  getTelemetry?(): RenderBackendTelemetry | null;
}
