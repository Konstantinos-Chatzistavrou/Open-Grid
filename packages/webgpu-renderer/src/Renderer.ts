/**
 * Renderer.ts — GPU-driven frame loop: compute frustum culling -> single drawIndexedIndirect.
 * Conventions match Open-Grid: right-handed, Y-up, metres. Matrices are column-major (as in WGSL).
 */
import cullWgsl from './shaders/cull.wgsl?raw';
import geometryWgsl from './shaders/geometry.wgsl?raw';
import { initWebGPU, type FeatureFlags, type GpuInfo } from './Device';
import { GpuProfiler, type ProfilerStats } from './Profiler';

// ======================================================================== MATH BEGIN
export type Vec3 = readonly [number, number, number];

/** out = a * b (column-major). `out` must not alias `a` or `b`. */
export function mat4Multiply(out: Float32Array, a: Float32Array, b: Float32Array): Float32Array {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/**
 * Right-handed view matrix (camera looks down -Z in view space).
 *
 * `up` is only a hint: when it is (nearly) parallel to the view direction the `forward x up` side
 * vector collapses to zero and the whole matrix degenerates (zero basis -> NaNs downstream once it
 * is inverted or fed to the frustum extractor). In that case we fall back to an alternate up axis
 * that is guaranteed to be far from parallel, so the matrix stays finite and orthonormal.
 */
export function mat4LookAt(out: Float32Array, eye: Vec3, target: Vec3, up: Vec3): Float32Array {
  let fx = target[0] - eye[0];
  let fy = target[1] - eye[1];
  let fz = target[2] - eye[2];
  const fl = Math.hypot(fx, fy, fz);
  if (fl < 1e-9) {
    // eye == target: no view direction exists. Look down -Z rather than emitting a zero vector.
    fx = 0;
    fy = 0;
    fz = -1;
  } else {
    fx /= fl;
    fy /= fl;
    fz /= fl;
  }
  // s = f x up
  let sx = fy * up[2] - fz * up[1];
  let sy = fz * up[0] - fx * up[2];
  let sz = fx * up[1] - fy * up[0];
  let sl = Math.hypot(sx, sy, sz);
  if (sl < 1e-6) {
    // `up` is (nearly) parallel to forward. Pick the world axis least aligned with forward.
    const ax = Math.abs(fx);
    const ay = Math.abs(fy);
    const az = Math.abs(fz);
    const alt: Vec3 = ay <= ax && ay <= az ? [0, 1, 0] : ax <= az ? [1, 0, 0] : [0, 0, 1];
    sx = fy * alt[2] - fz * alt[1];
    sy = fz * alt[0] - fx * alt[2];
    sz = fx * alt[1] - fy * alt[0];
    sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-6) {
      // Unreachable for a unit forward vector; keep the matrix finite no matter what.
      sx = 1;
      sy = 0;
      sz = 0;
      sl = 1;
    }
  }
  sx /= sl;
  sy /= sl;
  sz /= sl;
  // u = s x f
  const ux = sy * fz - sz * fy;
  const uy = sz * fx - sx * fz;
  const uz = sx * fy - sy * fx;
  out[0] = sx;
  out[1] = ux;
  out[2] = -fx;
  out[3] = 0;
  out[4] = sy;
  out[5] = uy;
  out[6] = -fy;
  out[7] = 0;
  out[8] = sz;
  out[9] = uz;
  out[10] = -fz;
  out[11] = 0;
  out[12] = -(sx * eye[0] + sy * eye[1] + sz * eye[2]);
  out[13] = -(ux * eye[0] + uy * eye[1] + uz * eye[2]);
  out[14] = fx * eye[0] + fy * eye[1] + fz * eye[2];
  out[15] = 1;
  return out;
}

/**
 * Reversed-Z, infinite-far perspective for WebGPU [0, 1] clip depth.
 * z_clip = near, w_clip = -z_view  =>  ndc.z = near / -z_view: near plane -> 1.0, infinity -> 0.0.
 */
export function mat4PerspectiveReversedZ(out: Float32Array, fovY: number, aspect: number, near: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[11] = -1;
  out[14] = near;
  return out;
}

/**
 * Gribb-Hartmann planes for [0, 1] clip depth, written as 6 x (nx, ny, nz, d) at `out[offset...]`,
 * each normalized by length(n) so `dot(n, p) + d` is a signed metric distance (inside = positive).
 * Order: left, right, bottom, top, row2, row3-row2.
 * With Reversed-Z, row2 is the (infinite) far plane and degenerates to n = 0; it is stored as an
 * always-pass plane (0, 0, 0, 1e30). row3-row2 is the near plane.
 */
export function extractFrustumPlanes(viewProj: Float32Array, out: Float32Array, offset: number): void {
  const spec: ReadonlyArray<readonly [number, number, number]> = [
    [3, 1, 0], // row3 + row0  (left)
    [3, -1, 0], // row3 - row0  (right)
    [3, 1, 1], // row3 + row1  (bottom)
    [3, -1, 1], // row3 - row1  (top)
    [2, 0, -1], // row2         (z_clip >= 0: far with Reversed-Z)
    [3, -1, 2], // row3 - row2  (z_clip <= w: near with Reversed-Z)
  ];
  for (let i = 0; i < 6; i++) {
    const [ra, sign, rb] = spec[i];
    const v = [0, 0, 0, 0];
    for (let j = 0; j < 4; j++) {
      v[j] = viewProj[j * 4 + ra] + (rb >= 0 ? sign * viewProj[j * 4 + rb] : 0);
    }
    const len = Math.hypot(v[0], v[1], v[2]);
    const o = offset + i * 4;
    if (len < 1e-6) {
      out[o] = 0;
      out[o + 1] = 0;
      out[o + 2] = 0;
      out[o + 3] = 1e30;
    } else {
      out[o] = v[0] / len;
      out[o + 1] = v[1] / len;
      out[o + 2] = v[2] / len;
      out[o + 3] = v[3] / len;
    }
  }
}

/** 24-vertex / 36-index unit cube [-1, 1], outward-facing CCW, flat normals, interleaved pos+normal. */
export function buildCube(): { vertices: Float32Array; indices: Uint16Array } {
  const faces: ReadonlyArray<{ n: Vec3; v: readonly [Vec3, Vec3, Vec3, Vec3] }> = [
    { n: [1, 0, 0], v: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
    { n: [-1, 0, 0], v: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
    { n: [0, 1, 0], v: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { n: [0, -1, 0], v: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
    { n: [0, 0, 1], v: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
    { n: [0, 0, -1], v: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
  ];
  const vertices = new Float32Array(24 * 6);
  const indices = new Uint16Array(36);
  faces.forEach((face, f) => {
    face.v.forEach((p, k) => {
      vertices.set([p[0], p[1], p[2], face.n[0], face.n[1], face.n[2]], (f * 4 + k) * 6);
    });
    const b = f * 4;
    indices.set([b, b + 1, b + 2, b, b + 2, b + 3], f * 6);
  });
  return { vertices, indices };
}
// ======================================================================== MATH END

// ----------------------------------------------------------------------- layout constants
export const INSTANCE_COUNT = 2001; // 1 car + 1 ground deck + 1,999 buildings
const BUILDING_COUNT = 1999;
const INSTANCE_FLOATS = 12; // 3 x vec4 = 48 bytes
const FRAME_UNIFORM_BYTES = 192;
const CUBE_INDEX_COUNT = 36;
const WORKGROUP_SIZE = 64;

// City layout (metres). Keep in sync with the constants at the top of geometry.wgsl.
const LOT = 26;
const LOTS_X = 3;
const LOTS_Z = 4;
const STREET = 18;
const PITCH_Z = LOT * LOTS_Z + STREET; // 122
const PITCH_X = LOT * LOTS_X + STREET; // 96
const AVENUE_HALF = 16;
const SIDE_X0 = 19;
const COLS_PER_SIDE = 6;

// Car proxy: 2.0 m wide x 1.3 m tall x 4.6 m long, forward = local -Z.
const CAR_HALF: Vec3 = [1.0, 0.65, 2.3];
const CAR_RADIUS = Math.hypot(CAR_HALF[0], CAR_HALF[1], CAR_HALF[2]);
const CAR_COLOR: Vec3 = [0.55, 0.015, 0.02];
const CAR_LANE_X = 6;
const CAR_START_Z = 9;
const WHEELBASE = 2.9;
const CRUISE_SPEED = 24;
const MANUAL_TIMEOUT_MS = 1500;

const FOV_Y = (60 * Math.PI) / 180;
const NEAR = 0.1;
// Fog colour pushed through ACES + sRGB (see geometry.wgsl) so the sky clear matches the horizon.
const CLEAR_COLOR: GPUColor = { r: 0.017, g: 0.036, b: 0.107, a: 1 };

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

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

function setInstance(
  data: Float32Array,
  index: number,
  center: Vec3,
  radius: number,
  half: Vec3,
  yaw: number,
  color: Vec3,
  kind: number,
): void {
  data.set([center[0], center[1], center[2], radius, half[0], half[1], half[2], yaw, color[0], color[1], color[2], kind], index * INSTANCE_FLOATS);
}

/** Deterministic 2,001-instance scene: [0] car, [1] ground deck, [2..2000] skyline blocks. */
function buildScene(): { data: Float32Array; cityLength: number } {
  const data = new Float32Array(INSTANCE_COUNT * INSTANCE_FLOATS);
  const rand = mulberry32(0x0a11d001);

  const rows = Math.ceil(BUILDING_COUNT / (COLS_PER_SIDE * 2));
  const cityLength = Math.ceil(rows / LOTS_Z) * PITCH_Z;

  // [0] player car proxy (updated every frame)
  setInstance(data, 0, [CAR_LANE_X, CAR_HALF[1], CAR_START_Z], CAR_RADIUS, CAR_HALF, 0, CAR_COLOR, 2);

  // [1] avenue + city ground deck (top face at y = 0)
  const zMax = 260;
  const zMin = -(cityLength + 260);
  const deckHalf: Vec3 = [240, 0.5, (zMax - zMin) / 2];
  setInstance(data, 1, [0, -0.5, (zMax + zMin) / 2], Math.hypot(deckHalf[0], deckHalf[1], deckHalf[2]), deckHalf, 0, [1, 1, 1], 0);

  // [2..2000] skyline blocks flanking the avenue and cross streets
  const tints: ReadonlyArray<Vec3> = [
    [0.9, 0.95, 1.1],
    [1.1, 1.0, 0.9],
    [0.7, 0.85, 1.1],
    [1.0, 1.0, 1.0],
  ];
  let n = 0;
  for (let row = 0; n < BUILDING_COUNT; row++) {
    const s = Math.floor(row / LOTS_Z) * PITCH_Z + (row % LOTS_Z) * LOT + LOT / 2; // distance down the avenue
    for (let side = 0; side < 2; side++) {
      for (let col = 0; col < COLS_PER_SIDE; col++) {
        if (n >= BUILDING_COUNT) break;
        const u = Math.floor(col / LOTS_X) * PITCH_X + (col % LOTS_X) * LOT + LOT / 2;
        const cx = (SIDE_X0 + u) * (side === 0 ? -1 : 1) + (rand() - 0.5) * 3;
        const cz = -s + (rand() - 0.5) * 3;
        const hx = 5.5 + rand() * 4.5;
        const hz = 5.5 + rand() * 4.5;
        const height = 12 + 128 * Math.pow(rand(), 2.2); // 12 m .. 140 m
        const hy = height / 2;
        const lum = 0.06 + rand() * 0.12;
        const tint = tints[Math.floor(rand() * tints.length)];
        const half: Vec3 = [hx, hy, hz];
        setInstance(
          data,
          2 + n,
          [cx, hy, cz],
          Math.hypot(hx, hy, hz),
          half,
          0,
          [lum * tint[0], lum * tint[1], lum * tint[2]],
          1,
        );
        n++;
      }
    }
  }
  return { data, cityLength };
}

async function compileShader(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  if (errors.length > 0) {
    throw new Error(`${label} failed to compile:\n` + errors.map((m) => `  ${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
  }
  return module;
}

function readScaleParam(): number {
  const raw = new URLSearchParams(window.location.search).get('scale');
  const v = raw === null ? 1 : parseFloat(raw);
  return clamp(Number.isFinite(v) ? v : 1, 0.25, 1.0);
}

interface Pipelines {
  cullPipeline: GPUComputePipeline;
  renderPipeline: GPURenderPipeline;
  cullLayout: GPUBindGroupLayout;
  geometryLayout: GPUBindGroupLayout;
}

export type CameraMode = 'chase' | 'orbit';

export class Renderer {
  readonly gpuInfo: GpuInfo;
  readonly features: FeatureFlags;
  readonly getLastError: () => string | null;
  readonly profiler: GpuProfiler;
  readonly scale: number;
  /** Driving input, written by demo.ts: throttle/steer in [-1, 1] (steer > 0 = left). */
  readonly controls = { throttle: 0, steer: 0 };
  cameraMode: CameraMode = 'chase';

  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly cullPipeline: GPUComputePipeline;
  private readonly renderPipeline: GPURenderPipeline;
  private readonly cullBindGroup: GPUBindGroup;
  private readonly geometryBindGroup: GPUBindGroup;

  private readonly frameUniformBuffer: GPUBuffer;
  private readonly instanceBuffer: GPUBuffer;
  private readonly visibleIndexBuffer: GPUBuffer;
  private readonly indirectBuffer: GPUBuffer;
  private readonly vertexBuffer: GPUBuffer;
  private readonly indexBuffer: GPUBuffer;
  private depthTexture!: GPUTexture;
  private depthView!: GPUTextureView;

  private readonly frameBytes = new ArrayBuffer(FRAME_UNIFORM_BYTES);
  private readonly frameF32 = new Float32Array(this.frameBytes);
  private readonly frameU32 = new Uint32Array(this.frameBytes);
  private readonly carData = new Float32Array(INSTANCE_FLOATS);
  private readonly zeroU32 = new Uint32Array([0]);
  private readonly view = new Float32Array(16);
  private readonly proj = new Float32Array(16);
  private readonly viewProj = new Float32Array(16);

  private readonly cityLength: number;
  private readonly car = { x: CAR_LANE_X, z: CAR_START_Z, yaw: 0, speed: CRUISE_SPEED };
  private camYaw = 0;
  private orbitAngle = 0;
  private snapCamera = true;
  private lastManualInputMs = -Infinity;
  private lastTimeMs = 0;
  private frameIndex = 0;
  private dpr = 1;
  private cpuEma: number | null = null;
  private manual = false;

  static async create(canvas: HTMLCanvasElement): Promise<Renderer> {
    const gpu = await initWebGPU(canvas);
    const { device } = gpu;

    const [cullModule, geometryModule] = await Promise.all([
      compileShader(device, 'cull.wgsl', cullWgsl),
      compileShader(device, 'geometry.wgsl', geometryWgsl),
    ]);

    const cullLayout = device.createBindGroupLayout({
      label: 'cull-bind-group-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const geometryLayout = device.createBindGroupLayout({
      label: 'geometry-bind-group-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    const [cullPipeline, renderPipeline] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'cull-compute-pipeline',
        layout: device.createPipelineLayout({ label: 'cull-pipeline-layout', bindGroupLayouts: [cullLayout] }),
        compute: { module: cullModule, entryPoint: 'main' },
      }),
      device.createRenderPipelineAsync({
        label: 'geometry-render-pipeline',
        layout: device.createPipelineLayout({ label: 'geometry-pipeline-layout', bindGroupLayouts: [geometryLayout] }),
        vertex: {
          module: geometryModule,
          entryPoint: 'vs_main',
          buffers: [
            {
              arrayStride: 24,
              stepMode: 'vertex',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x3' },
              ],
            },
          ],
        },
        fragment: { module: geometryModule, entryPoint: 'fs_main', targets: [{ format: gpu.format }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      }),
    ]);

    return new Renderer(canvas, gpu, { cullPipeline, renderPipeline, cullLayout, geometryLayout });
  }

  private constructor(
    canvas: HTMLCanvasElement,
    gpu: Awaited<ReturnType<typeof initWebGPU>>,
    pipelines: Pipelines,
  ) {
    const { device } = gpu;
    this.canvas = canvas;
    this.device = device;
    this.context = gpu.context;
    this.gpuInfo = gpu.gpuInfo;
    this.features = gpu.features;
    this.getLastError = gpu.getLastError;
    this.cullPipeline = pipelines.cullPipeline;
    this.renderPipeline = pipelines.renderPipeline;
    this.scale = readScaleParam();

    // ---- geometry
    const cube = buildCube();
    this.vertexBuffer = device.createBuffer({
      label: 'unit-cube-vertex-buffer',
      size: cube.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.vertexBuffer, 0, cube.vertices);
    this.indexBuffer = device.createBuffer({
      label: 'unit-cube-index-buffer',
      size: cube.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.indexBuffer, 0, cube.indices);

    // ---- scene
    const scene = buildScene();
    this.cityLength = scene.cityLength;
    this.frameUniformBuffer = device.createBuffer({
      label: 'frame-uniform-buffer',
      size: FRAME_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.instanceBuffer = device.createBuffer({
      label: 'instance-buffer',
      size: scene.data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.instanceBuffer, 0, scene.data);
    this.visibleIndexBuffer = device.createBuffer({
      label: 'visible-index-buffer',
      size: INSTANCE_COUNT * 4,
      usage: GPUBufferUsage.STORAGE,
    });
    this.indirectBuffer = device.createBuffer({
      label: 'indirect-draw-args-buffer',
      size: 20,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    // indexCount, instanceCount, firstIndex, baseVertex, firstInstance
    device.queue.writeBuffer(this.indirectBuffer, 0, new Uint32Array([CUBE_INDEX_COUNT, 0, 0, 0, 0]));

    this.cullBindGroup = device.createBindGroup({
      label: 'cull-bind-group',
      layout: pipelines.cullLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.visibleIndexBuffer } },
        { binding: 3, resource: { buffer: this.indirectBuffer } },
      ],
    });
    this.geometryBindGroup = device.createBindGroup({
      label: 'geometry-bind-group',
      layout: pipelines.geometryLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.visibleIndexBuffer } },
      ],
    });

    this.profiler = new GpuProfiler(device, this.indirectBuffer, gpu.features.timestampQuery);
    this.resize();
  }

  // ------------------------------------------------------------------ public read-outs
  get backingWidth(): number {
    return this.canvas.width;
  }
  get backingHeight(): number {
    return this.canvas.height;
  }
  get devicePixelRatioUsed(): number {
    return this.dpr;
  }
  get cpuSubmitMs(): number | null {
    return this.cpuEma;
  }
  get driveMode(): 'auto' | 'manual' {
    return this.manual ? 'manual' : 'auto';
  }
  get speedKmh(): number {
    return this.car.speed * 3.6;
  }
  get profilerStats(): ProfilerStats {
    return this.profiler.stats;
  }
  /** Frames whose GPU readback was dropped because all profiler ring slots were still in flight. */
  get profilerSkipped(): number {
    return this.profiler.skipped;
  }

  toggleCamera(): void {
    this.cameraMode = this.cameraMode === 'chase' ? 'orbit' : 'chase';
  }

  // ------------------------------------------------------------------ resize
  private resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const k = this.scale * this.dpr;
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * k));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * k));
    if (this.depthTexture && w === this.canvas.width && h === this.canvas.height) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.depthTexture?.destroy();
    this.depthTexture = this.device.createTexture({
      label: 'depth32float-reversed-z',
      size: [w, h],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTexture.createView({ label: 'depth32float-reversed-z-view' });
  }

  // ------------------------------------------------------------------ simulation
  private updateCar(dt: number, nowMs: number): void {
    const car = this.car;
    const input = this.controls;
    if (input.throttle !== 0 || input.steer !== 0) this.lastManualInputMs = nowMs;
    this.manual = nowMs - this.lastManualInputMs < MANUAL_TIMEOUT_MS;

    let throttle: number;
    let steer: number;
    if (this.manual) {
      throttle = input.throttle;
      steer = input.steer;
    } else {
      // Auto-cruise: hold CRUISE_SPEED and keep the lane (positive yaw turns left, toward -X).
      throttle = clamp((CRUISE_SPEED - car.speed) * 0.4, -1, 1);
      const headingTarget = -clamp((CAR_LANE_X - car.x) * 0.05, -0.35, 0.35);
      steer = clamp((headingTarget - wrapAngle(car.yaw)) * 1.6, -1, 1);
    }

    let accel = 0;
    if (throttle > 0) {
      accel = throttle * 9 * (1 - clamp(car.speed / 62, 0, 1));
    } else if (throttle < 0) {
      accel = car.speed > 0.5 ? throttle * 18 : throttle * 5 * (1 - Math.min(-car.speed / 9, 1));
    }
    accel -= car.speed * 0.012 + Math.sign(car.speed) * 0.35;
    car.speed += accel * dt;
    if (Math.abs(car.speed) < 0.05 && throttle === 0) car.speed = 0;

    const maxSteer = 0.5 / (1 + (car.speed / 20) ** 2);
    car.yaw = wrapAngle(car.yaw + (car.speed / WHEELBASE) * Math.tan(steer * maxSteer) * dt);
    car.x += -Math.sin(car.yaw) * car.speed * dt;
    car.z += -Math.cos(car.yaw) * car.speed * dt;
    car.x = clamp(car.x, -225, 225);
    car.z = clamp(car.z, -(this.cityLength + 200), 250);

    if (-car.z > this.cityLength - 60) {
      // End of the city: loop back to the start of the avenue.
      car.z = CAR_START_Z;
      car.x = CAR_LANE_X;
      car.yaw = 0;
      this.snapCamera = true;
    }

    const d = this.carData;
    d[0] = car.x;
    d[1] = CAR_HALF[1];
    d[2] = car.z;
    d[3] = CAR_RADIUS;
    d[4] = CAR_HALF[0];
    d[5] = CAR_HALF[1];
    d[6] = CAR_HALF[2];
    d[7] = car.yaw;
    d[8] = CAR_COLOR[0];
    d[9] = CAR_COLOR[1];
    d[10] = CAR_COLOR[2];
    d[11] = 2;
  }

  private updateCamera(dt: number): { eye: Vec3; target: Vec3 } {
    const car = this.car;
    if (this.snapCamera) {
      this.camYaw = car.yaw;
      this.snapCamera = false;
    }
    if (this.cameraMode === 'orbit') {
      this.orbitAngle += dt * 0.35;
      const a = this.orbitAngle;
      return {
        eye: [car.x + Math.sin(a) * 30, 12 + 4 * Math.sin(a * 0.5), car.z + Math.cos(a) * 30],
        target: [car.x, 1.5, car.z],
      };
    }
    this.camYaw += wrapAngle(car.yaw - this.camYaw) * (1 - Math.exp(-3.5 * dt));
    const fx = -Math.sin(this.camYaw);
    const fz = -Math.cos(this.camYaw);
    const back = 9 + Math.abs(car.speed) * 0.12;
    return {
      eye: [car.x - fx * back, 3.6, car.z - fz * back],
      target: [car.x + fx * 14, 1.2, car.z + fz * 14],
    };
  }

  // ------------------------------------------------------------------ frame
  frame(nowMs: number): void {
    const t0 = performance.now();
    const dt = this.lastTimeMs === 0 ? 1 / 60 : Math.min((nowMs - this.lastTimeMs) / 1000, 0.1);
    this.lastTimeMs = nowMs;

    this.resize();
    this.updateCar(dt, nowMs);
    const { eye, target } = this.updateCamera(dt);

    const aspect = this.canvas.width / this.canvas.height;
    mat4LookAt(this.view, eye, target, [0, 1, 0]);
    mat4PerspectiveReversedZ(this.proj, FOV_Y, aspect, NEAR);
    mat4Multiply(this.viewProj, this.proj, this.view);

    // FrameUniforms (192 bytes): viewProj | 6 planes | cameraPos | params
    this.frameF32.set(this.viewProj, 0);
    extractFrustumPlanes(this.viewProj, this.frameF32, 16);
    this.frameF32[40] = eye[0];
    this.frameF32[41] = eye[1];
    this.frameF32[42] = eye[2];
    this.frameF32[43] = 1;
    this.frameU32[44] = INSTANCE_COUNT;
    this.frameU32[45] = this.frameIndex >>> 0;
    this.frameU32[46] = 0;
    this.frameU32[47] = 0;

    const queue = this.device.queue;
    queue.writeBuffer(this.frameUniformBuffer, 0, this.frameBytes);
    queue.writeBuffer(this.instanceBuffer, 0, this.carData); // car = instance 0
    queue.writeBuffer(this.indirectBuffer, 4, this.zeroU32); // drawArgs.instanceCount = 0

    const encoder = this.device.createCommandEncoder({ label: `frame-${this.frameIndex}-encoder` });

    const computePass = encoder.beginComputePass({
      label: 'compute-cull-pass',
      timestampWrites: this.profiler.computeTimestampWrites,
    });
    computePass.setPipeline(this.cullPipeline);
    computePass.setBindGroup(0, this.cullBindGroup);
    computePass.dispatchWorkgroups(Math.ceil(INSTANCE_COUNT / WORKGROUP_SIZE));
    computePass.end();

    const renderPass = encoder.beginRenderPass({
      label: 'indirect-render-pass',
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView({ label: 'swapchain-view' }),
          clearValue: CLEAR_COLOR,
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 0.0, // Reversed-Z: far = 0
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
      timestampWrites: this.profiler.renderTimestampWrites,
    });
    renderPass.setPipeline(this.renderPipeline);
    renderPass.setBindGroup(0, this.geometryBindGroup);
    renderPass.setVertexBuffer(0, this.vertexBuffer);
    renderPass.setIndexBuffer(this.indexBuffer, 'uint16');
    renderPass.drawIndexedIndirect(this.indirectBuffer, 0); // the frame's single draw call
    renderPass.end();

    const slot = this.profiler.encodeResolve(encoder);

    // If recording finished but the command buffer is never submitted, the copy the profiler just
    // recorded never runs. Release the claimed ring slot immediately, otherwise it stays `encoded`
    // forever, the ring silently shrinks, and every frame ends up skipped.
    let commands: GPUCommandBuffer;
    try {
      commands = encoder.finish({ label: `frame-${this.frameIndex}-commands` });
    } catch (error) {
      this.profiler.releaseSlot(slot);
      throw error;
    }
    try {
      queue.submit([commands]);
    } catch (error) {
      this.profiler.releaseSlot(slot);
      throw error;
    }
    this.profiler.scheduleReadback(slot);

    this.frameIndex++;
    const cpuMs = performance.now() - t0;
    this.cpuEma = this.cpuEma === null ? cpuMs : this.cpuEma + (cpuMs - this.cpuEma) * 0.1;
  }

  destroy(): void {
    this.profiler.destroy();
    this.depthTexture.destroy();
    for (const b of [
      this.frameUniformBuffer,
      this.instanceBuffer,
      this.visibleIndexBuffer,
      this.indirectBuffer,
      this.vertexBuffer,
      this.indexBuffer,
    ]) {
      b.destroy();
    }
  }
}
