/**
 * WebGPURenderer.ts — Complete, zero-dependency, Three.js-inspired GPU-driven WebGPU renderer
 * built for Open-Grid racing performance and visuals.
 *
 * Pipeline per frame:
 *   1. Scene traversal (Object3D / Mesh / InstancedMesh / Lights) -> packed instance + light buffers
 *   2. Compute meshlet culling (Frustum + Normal Cone + Prev-Frame Hi-Z) -> compacted visible list
 *   3. 2-cascade texel-snapped CSM shadows (depth-only indirect meshlet draws)
 *   4. HDR main geometry pass (`rgba16float` + Reversed-Z `depth32float`) -> ONE `drawIndirect` for the entire world
 *   5. Fullscreen procedural sky dome at depth == 0.0 (`depthCompare: 'equal'`, zero overdraw)
 *   6. Compute Hi-Z min-depth pyramid for next frame's occlusion culling
 *   7. Half-res HDR Karis-weighted Bloom (extract + H blur + V blur)
 *   8. Composite + FXAA 3.11 + Speed Vignette + ACES Filmic Tone Mapping + IGN Dither -> swapchain
 */
import hizWgsl from './shaders/hiz.wgsl?raw';
import meshletCullWgsl from './shaders/meshlet_cull.wgsl?raw';
import shadowCullWgsl from './shaders/shadow_cull.wgsl?raw';
import shadowWgsl from './shaders/shadow.wgsl?raw';
import meshletPbrWgsl from './shaders/meshlet_pbr.wgsl?raw';
import skyWgsl from './shaders/sky.wgsl?raw';
import bloomWgsl from './shaders/bloom.wgsl?raw';
import postWgsl from './shaders/post.wgsl?raw';

import { initWebGPU, type FeatureFlags, type GpuInfo, type WebGPUContext } from './Device';
import { clamp, Matrix4, Vector3 } from './Math';
import {
  MATERIAL_STRIDE,
  MESHLET_DESC_STRIDE,
  MESH_VERTEX_STRIDE,
  type ParsedOgMesh,
} from './MeshletAsset';
import { MeshletProfiler, type MeshletProfilerStats } from './MeshletProfiler';
import { QUALITY_PRESETS, resolvePreset, type QualityPreset, type QualityPresetName } from './Quality';
import {
  InstancedMesh,
  Mesh,
  PointLight,
  SpotLight,
  SurfaceKind,
  type MeshAssetHandle,
  type PerspectiveCamera,
  type Scene,
} from './SceneGraph';

const FRAME_UNIFORM_BYTES = 576;
const INSTANCE_STRIDE_FLOATS = 24; // 6 x vec4 = 96 B
const INSTANCE_STRIDE_BYTES = INSTANCE_STRIDE_FLOATS * 4;
const LIGHT_STRIDE_FLOATS = 16; // 4 x vec4 = 64 B
const MAX_DYNAMIC_LIGHTS = 16;
const SHADOW_UNIFORM_BYTES = 80; // mat4 (64) + 4 x u32 (16)
const SHADOW_CULL_UNIFORM_BYTES = 112; // 6 x vec4 (96) + vec4<u32> (16)
const POST_UNIFORM_BYTES = 32;
const BLUR_UNIFORM_BYTES = 16;
const HIZ_PARAM_BYTES = 16;
const WORKGROUP_SIZE = 64;
const MAX_TRIS_PER_MESHLET = 124;
const MESHLET_DRAW_VERTICES = MAX_TRIS_PER_MESHLET * 3; // 372

const FLAG_CONE_CULL = 1;
const FLAG_HIZ_CULL = 2;
const FLAG_DEBUG_MESHLETS = 4;
const FLAG_WET_REFLECTIONS = 8;

interface RegisteredAsset {
  readonly handle: MeshAssetHandle;
  meshletBase: number;
  materialBase: number;
  meshletCount: number;
}

export interface WebGPURendererOptions {
  preset?: QualityPresetName;
  scale?: number;
  enableConeCulling?: boolean;
  enableHiZ?: boolean;
  enableBloom?: boolean;
  enableFxaa?: boolean;
  debugMeshlets?: boolean;
}

export interface RendererFrameStats {
  readonly profiler: MeshletProfilerStats;
  readonly profilerSkipped: number;
  readonly cpuSubmitMs: number | null;
  readonly totalWorkItems: number;
  readonly totalInstances: number;
  readonly activeLights: number;
  readonly drawCallsMain: number;
  readonly backingWidth: number;
  readonly backingHeight: number;
  readonly dprUsed: number;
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

function align4(v: number): number {
  return (v + 3) & ~3;
}

function nextPow2(v: number): number {
  let n = 1;
  while (n < v) n <<= 1;
  return n;
}

export class WebGPURenderer {
  readonly gpuInfo: GpuInfo;
  readonly features: FeatureFlags;
  readonly getLastError: () => string | null;

  enableConeCulling: boolean;
  enableHiZ: boolean;
  enableBloom: boolean;
  enableFxaa: boolean;
  debugMeshlets: boolean;

  private preset: QualityPreset;
  private scaleOverride: number | null;
  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly swapFormat: GPUTextureFormat;

  // Pipelines & layouts
  private readonly cullPipeline: GPUComputePipeline;
  private readonly cullLayout: GPUBindGroupLayout;
  private readonly shadowCullPipeline: GPUComputePipeline;
  private readonly shadowCullLayout: GPUBindGroupLayout;
  private readonly shadowPipeline: GPURenderPipeline;
  private readonly shadowLayout: GPUBindGroupLayout;
  private readonly mainPipeline: GPURenderPipeline;
  private readonly mainLayout: GPUBindGroupLayout;
  private readonly skyPipeline: GPURenderPipeline;
  private readonly skyLayout: GPUBindGroupLayout;
  private readonly hizInitPipeline: GPUComputePipeline;
  private readonly hizInitLayout: GPUBindGroupLayout;
  private readonly hizDownPipeline: GPUComputePipeline;
  private readonly hizDownLayout: GPUBindGroupLayout;
  private readonly bloomBrightPipeline: GPURenderPipeline;
  private readonly bloomBlurPipeline: GPURenderPipeline;
  private readonly bloomLayout: GPUBindGroupLayout;
  private readonly postPipeline: GPURenderPipeline;
  private readonly postLayout: GPUBindGroupLayout;

  // Samplers
  private readonly linearSampler: GPUSampler;
  private readonly shadowSampler: GPUSampler;

  // Persistent uniform & indirect buffers
  private readonly frameUniformBuffer: GPUBuffer;
  private readonly lightBuffer: GPUBuffer;
  private readonly drawArgsBuffer: GPUBuffer;
  private readonly cullStatsBuffer: GPUBuffer;
  private readonly shadowUniformBuffers: [GPUBuffer, GPUBuffer];
  private readonly shadowCullUniformBuffers: [GPUBuffer, GPUBuffer];
  private readonly shadowDrawArgsBuffers: [GPUBuffer, GPUBuffer];
  private readonly blurBrightUniformBuffer: GPUBuffer;
  private readonly blurHUniformBuffer: GPUBuffer;
  private readonly blurVUniformBuffer: GPUBuffer;
  private readonly postUniformBuffer: GPUBuffer;

  // Mega-buffer geometry storage (rebuilt when assets are registered/swapped)
  private nextAssetId = 1;
  private readonly assets = new Map<number, RegisteredAsset>();
  private megaDirty = true;
  private megaVertexBuffer: GPUBuffer;
  private megaDescBuffer: GPUBuffer;
  private megaMeshletVertBuffer: GPUBuffer;
  private megaMeshletTriBuffer: GPUBuffer;
  private megaMaterialBuffer: GPUBuffer;

  // Dynamic instance & work-item buffers (growable)
  private instanceCapacity = 256;
  private workCapacity = 1024;
  private instanceBuffer: GPUBuffer;
  private workItemBuffer: GPUBuffer;
  private visibleMeshletBuffer: GPUBuffer;
  private shadowVisibleBuffers: [GPUBuffer, GPUBuffer];
  private instanceStaging = new Float32Array(256 * INSTANCE_STRIDE_FLOATS);
  private workStaging = new Uint32Array(1024 * 2);
  private lastTopologyKey = '';
  private cachedWorkCount = 0;

  // Render target textures
  private depthTexture!: GPUTexture;
  private depthView!: GPUTextureView;
  private hdrTexture!: GPUTexture;
  private hdrView!: GPUTextureView;
  private bloomTexA!: GPUTexture;
  private bloomViewA!: GPUTextureView;
  private bloomTexB!: GPUTexture;
  private bloomViewB!: GPUTextureView;
  private hizTexture!: GPUTexture;
  private hizFullView!: GPUTextureView;
  private hizMipViews: GPUTextureView[] = [];
  private hizParamBuffers: GPUBuffer[] = [];
  private hizInitBindGroup!: GPUBindGroup;
  private hizDownBindGroups: GPUBindGroup[] = [];
  private hizWidth = 1;
  private hizHeight = 1;
  private hizMipCount = 1;
  private hizReady = false;

  // Shadow map textures
  private shadowTexture!: GPUTexture;
  private shadowArrayView!: GPUTextureView;
  private shadowLayerViews!: [GPUTextureView, GPUTextureView];
  private shadowCurrentSize = -1;

  // Bind groups (rebuilt when mega-buffers, growable buffers, or textures change)
  private bindGroupsDirty = true;
  private cullBindGroup!: GPUBindGroup;
  private shadowCullBindGroups!: [GPUBindGroup, GPUBindGroup];
  private shadowBindGroups!: [GPUBindGroup, GPUBindGroup];
  private mainBindGroup!: GPUBindGroup;
  private skyBindGroup!: GPUBindGroup;
  private bloomBrightBindGroup!: GPUBindGroup;
  private bloomHBindGroup!: GPUBindGroup;
  private bloomVBindGroup!: GPUBindGroup;
  private postBindGroup!: GPUBindGroup;

  // Profiler & per-frame scratch
  private readonly profiler: MeshletProfiler;
  private readonly frameBytes = new ArrayBuffer(FRAME_UNIFORM_BYTES);
  private readonly frameF32 = new Float32Array(this.frameBytes);
  private readonly frameU32 = new Uint32Array(this.frameBytes);
  private readonly lightStaging = new Float32Array(MAX_DYNAMIC_LIGHTS * LIGHT_STRIDE_FLOATS);
  private readonly postBytes = new ArrayBuffer(POST_UNIFORM_BYTES);
  private readonly postF32 = new Float32Array(this.postBytes);
  private readonly postU32 = new Uint32Array(this.postBytes);
  private readonly shadowUniformF32 = new Float32Array(SHADOW_UNIFORM_BYTES / 4);
  private readonly shadowUniformU32 = new Uint32Array(this.shadowUniformF32.buffer);
  private readonly shadowCullF32 = new Float32Array(SHADOW_CULL_UNIFORM_BYTES / 4);
  private readonly shadowCullU32 = new Uint32Array(this.shadowCullF32.buffer);
  private readonly zeroFourU32 = new Uint32Array([0, 0, 0, 0]);
  private readonly zeroOneU32 = new Uint32Array([0]);

  private readonly prevViewProj = new Float32Array(16);
  private readonly prevCamPos: [number, number, number] = [0, 0, 0];
  private readonly shadowView = new Matrix4();
  private readonly shadowProj = new Matrix4();
  private readonly shadowVP0 = new Matrix4();
  private readonly shadowVP1 = new Matrix4();
  private readonly tmpVec = new Vector3();

  private frameIndex = 0;
  private dprUsed = 1;
  private cpuEma: number | null = null;
  private lastTotalInstances = 0;
  private lastActiveLights = 0;
  private destroyed = false;

  static async create(canvas: HTMLCanvasElement, options: WebGPURendererOptions = {}): Promise<WebGPURenderer> {
    const gpu = await initWebGPU(canvas);
    const { device } = gpu;

    const [
      hizMod,
      cullMod,
      shadowCullMod,
      shadowMod,
      mainMod,
      skyMod,
      bloomMod,
      postMod,
    ] = await Promise.all([
      compileShader(device, 'hiz.wgsl', hizWgsl),
      compileShader(device, 'meshlet_cull.wgsl', meshletCullWgsl),
      compileShader(device, 'shadow_cull.wgsl', shadowCullWgsl),
      compileShader(device, 'shadow.wgsl', shadowWgsl),
      compileShader(device, 'meshlet_pbr.wgsl', meshletPbrWgsl),
      compileShader(device, 'sky.wgsl', skyWgsl),
      compileShader(device, 'bloom.wgsl', bloomWgsl),
      compileShader(device, 'post.wgsl', postWgsl),
    ]);

    const cullLayout = device.createBindGroupLayout({
      label: 'meshlet-cull-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
      ],
    });

    const shadowCullLayout = device.createBindGroupLayout({
      label: 'shadow-cull-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });

    const shadowLayout = device.createBindGroupLayout({
      label: 'shadow-render-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    const mainLayout = device.createBindGroupLayout({
      label: 'meshlet-pbr-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });

    const skyLayout = device.createBindGroupLayout({
      label: 'sky-bgl',
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });

    const hizInitLayout = device.createBindGroupLayout({
      label: 'hiz-init-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
      ],
    });

    const hizDownLayout = device.createBindGroupLayout({
      label: 'hiz-down-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
      ],
    });

    const bloomLayout = device.createBindGroupLayout({
      label: 'bloom-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const postLayout = device.createBindGroupLayout({
      label: 'post-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const [
      cullPipeline,
      shadowCullPipeline,
      shadowPipeline,
      mainPipeline,
      skyPipeline,
      hizInitPipeline,
      hizDownPipeline,
      bloomBrightPipeline,
      bloomBlurPipeline,
      postPipeline,
    ] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'meshlet-cull-pipeline',
        layout: device.createPipelineLayout({ label: 'meshlet-cull-pl', bindGroupLayouts: [cullLayout] }),
        compute: { module: cullMod, entryPoint: 'cull_main' },
      }),
      device.createComputePipelineAsync({
        label: 'shadow-cull-pipeline',
        layout: device.createPipelineLayout({ label: 'shadow-cull-pl', bindGroupLayouts: [shadowCullLayout] }),
        compute: { module: shadowCullMod, entryPoint: 'cull_shadow' },
      }),
      device.createRenderPipelineAsync({
        label: 'shadow-render-pipeline',
        layout: device.createPipelineLayout({ label: 'shadow-render-pl', bindGroupLayouts: [shadowLayout] }),
        vertex: { module: shadowMod, entryPoint: 'vs_shadow' },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'less',
          depthBias: 1,
          depthBiasSlopeScale: 1.5,
        },
      }),
      device.createRenderPipelineAsync({
        label: 'meshlet-pbr-pipeline',
        layout: device.createPipelineLayout({ label: 'meshlet-pbr-pl', bindGroupLayouts: [mainLayout] }),
        vertex: { module: mainMod, entryPoint: 'vs_main' },
        fragment: { module: mainMod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      }),
      device.createRenderPipelineAsync({
        label: 'sky-pipeline',
        layout: device.createPipelineLayout({ label: 'sky-pl', bindGroupLayouts: [skyLayout] }),
        vertex: { module: skyMod, entryPoint: 'vs_sky' },
        fragment: { module: skyMod, entryPoint: 'fs_sky', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
      }),
      device.createComputePipelineAsync({
        label: 'hiz-init-pipeline',
        layout: device.createPipelineLayout({ label: 'hiz-init-pl', bindGroupLayouts: [hizInitLayout] }),
        compute: { module: hizMod, entryPoint: 'init_from_depth' },
      }),
      device.createComputePipelineAsync({
        label: 'hiz-down-pipeline',
        layout: device.createPipelineLayout({ label: 'hiz-down-pl', bindGroupLayouts: [hizDownLayout] }),
        compute: { module: hizMod, entryPoint: 'downsample_hiz' },
      }),
      device.createRenderPipelineAsync({
        label: 'bloom-bright-pipeline',
        layout: device.createPipelineLayout({ label: 'bloom-bright-pl', bindGroupLayouts: [bloomLayout] }),
        vertex: { module: bloomMod, entryPoint: 'vs_fullscreen' },
        fragment: { module: bloomMod, entryPoint: 'fs_bright', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'bloom-blur-pipeline',
        layout: device.createPipelineLayout({ label: 'bloom-blur-pl', bindGroupLayouts: [bloomLayout] }),
        vertex: { module: bloomMod, entryPoint: 'vs_fullscreen' },
        fragment: { module: bloomMod, entryPoint: 'fs_blur', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'post-pipeline',
        layout: device.createPipelineLayout({ label: 'post-pl', bindGroupLayouts: [postLayout] }),
        vertex: { module: postMod, entryPoint: 'vs_post' },
        fragment: { module: postMod, entryPoint: 'fs_post', targets: [{ format: gpu.format }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
    ]);

    return new WebGPURenderer(canvas, gpu, options, {
      cullPipeline,
      cullLayout,
      shadowCullPipeline,
      shadowCullLayout,
      shadowPipeline,
      shadowLayout,
      mainPipeline,
      mainLayout,
      skyPipeline,
      skyLayout,
      hizInitPipeline,
      hizInitLayout,
      hizDownPipeline,
      hizDownLayout,
      bloomBrightPipeline,
      bloomBlurPipeline,
      bloomLayout,
      postPipeline,
      postLayout,
    });
  }

  private constructor(
    canvas: HTMLCanvasElement,
    gpu: WebGPUContext,
    options: WebGPURendererOptions,
    pipes: {
      cullPipeline: GPUComputePipeline;
      cullLayout: GPUBindGroupLayout;
      shadowCullPipeline: GPUComputePipeline;
      shadowCullLayout: GPUBindGroupLayout;
      shadowPipeline: GPURenderPipeline;
      shadowLayout: GPUBindGroupLayout;
      mainPipeline: GPURenderPipeline;
      mainLayout: GPUBindGroupLayout;
      skyPipeline: GPURenderPipeline;
      skyLayout: GPUBindGroupLayout;
      hizInitPipeline: GPUComputePipeline;
      hizInitLayout: GPUBindGroupLayout;
      hizDownPipeline: GPUComputePipeline;
      hizDownLayout: GPUBindGroupLayout;
      bloomBrightPipeline: GPURenderPipeline;
      bloomBlurPipeline: GPURenderPipeline;
      bloomLayout: GPUBindGroupLayout;
      postPipeline: GPURenderPipeline;
      postLayout: GPUBindGroupLayout;
    },
  ) {
    this.canvas = canvas;
    this.device = gpu.device;
    this.context = gpu.context;
    this.swapFormat = gpu.format;
    this.gpuInfo = gpu.gpuInfo;
    this.features = gpu.features;
    this.getLastError = gpu.getLastError;

    this.preset = resolvePreset(options.preset, 'high');
    this.scaleOverride = options.scale !== undefined ? clamp(options.scale, 0.25, 1.0) : null;
    this.enableConeCulling = options.enableConeCulling ?? true;
    this.enableHiZ = options.enableHiZ ?? this.preset.hizOcclusion;
    this.enableBloom = options.enableBloom ?? this.preset.bloom;
    this.enableFxaa = options.enableFxaa ?? this.preset.fxaa;
    this.debugMeshlets = options.debugMeshlets ?? false;

    this.cullPipeline = pipes.cullPipeline;
    this.cullLayout = pipes.cullLayout;
    this.shadowCullPipeline = pipes.shadowCullPipeline;
    this.shadowCullLayout = pipes.shadowCullLayout;
    this.shadowPipeline = pipes.shadowPipeline;
    this.shadowLayout = pipes.shadowLayout;
    this.mainPipeline = pipes.mainPipeline;
    this.mainLayout = pipes.mainLayout;
    this.skyPipeline = pipes.skyPipeline;
    this.skyLayout = pipes.skyLayout;
    this.hizInitPipeline = pipes.hizInitPipeline;
    this.hizInitLayout = pipes.hizInitLayout;
    this.hizDownPipeline = pipes.hizDownPipeline;
    this.hizDownLayout = pipes.hizDownLayout;
    this.bloomBrightPipeline = pipes.bloomBrightPipeline;
    this.bloomBlurPipeline = pipes.bloomBlurPipeline;
    this.bloomLayout = pipes.bloomLayout;
    this.postPipeline = pipes.postPipeline;
    this.postLayout = pipes.postLayout;

    const d = this.device;
    this.linearSampler = d.createSampler({
      label: 'linear-clamp-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.shadowSampler = d.createSampler({
      label: 'shadow-pcf-sampler',
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    this.frameUniformBuffer = d.createBuffer({
      label: 'frame-uniform-buffer',
      size: FRAME_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.lightBuffer = d.createBuffer({
      label: 'dynamic-light-buffer',
      size: MAX_DYNAMIC_LIGHTS * LIGHT_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.drawArgsBuffer = d.createBuffer({
      label: 'meshlet-draw-indirect-args',
      size: 16,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    d.queue.writeBuffer(this.drawArgsBuffer, 0, new Uint32Array([MESHLET_DRAW_VERTICES, 0, 0, 0]));

    this.cullStatsBuffer = d.createBuffer({
      label: 'meshlet-cull-stats',
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    const mkShadowU = (i: number) =>
      d.createBuffer({
        label: `shadow-uniform-c${i}`,
        size: SHADOW_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    const mkShadowCullU = (i: number) =>
      d.createBuffer({
        label: `shadow-cull-uniform-c${i}`,
        size: SHADOW_CULL_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    const mkShadowArgs = (i: number) => {
      const b = d.createBuffer({
        label: `shadow-draw-args-c${i}`,
        size: 16,
        usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      d.queue.writeBuffer(b, 0, new Uint32Array([MESHLET_DRAW_VERTICES, 0, 0, 0]));
      return b;
    };
    this.shadowUniformBuffers = [mkShadowU(0), mkShadowU(1)];
    this.shadowCullUniformBuffers = [mkShadowCullU(0), mkShadowCullU(1)];
    this.shadowDrawArgsBuffers = [mkShadowArgs(0), mkShadowArgs(1)];

    this.blurBrightUniformBuffer = d.createBuffer({
      label: 'bloom-bright-uniform',
      size: BLUR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.blurHUniformBuffer = d.createBuffer({
      label: 'bloom-blur-h-uniform',
      size: BLUR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.blurVUniformBuffer = d.createBuffer({
      label: 'bloom-blur-v-uniform',
      size: BLUR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.postUniformBuffer = d.createBuffer({
      label: 'post-uniform',
      size: POST_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Minimal placeholder mega-buffers until assets are registered
    const minStorage = (label: string, size: number) =>
      d.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.megaVertexBuffer = minStorage('mega-vertices-empty', MESH_VERTEX_STRIDE);
    this.megaDescBuffer = minStorage('mega-descs-empty', MESHLET_DESC_STRIDE);
    this.megaMeshletVertBuffer = minStorage('mega-mverts-empty', 4);
    this.megaMeshletTriBuffer = minStorage('mega-mtris-empty', 4);
    this.megaMaterialBuffer = minStorage('mega-mats-empty', MATERIAL_STRIDE);

    this.instanceBuffer = minStorage('instances-buffer', this.instanceCapacity * INSTANCE_STRIDE_BYTES);
    this.workItemBuffer = minStorage('work-items-buffer', this.workCapacity * 8);
    this.visibleMeshletBuffer = d.createBuffer({
      label: 'visible-meshlets-buffer',
      size: this.workCapacity * 8,
      usage: GPUBufferUsage.STORAGE,
    });
    this.shadowVisibleBuffers = [
      d.createBuffer({ label: 'shadow-visible-c0', size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
      d.createBuffer({ label: 'shadow-visible-c1', size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
    ];

    this.skyBindGroup = d.createBindGroup({
      label: 'sky-bg',
      layout: this.skyLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });

    this.profiler = new MeshletProfiler(d, this.drawArgsBuffer, this.cullStatsBuffer, gpu.features.timestampQuery);
    this.ensureShadowMap();
    this.resizeIfNeeded();
  }

  // ------------------------------------------------------------------------- Quality & Settings
  get currentPreset(): QualityPreset {
    return this.preset;
  }

  setPreset(name: QualityPresetName): void {
    const next = QUALITY_PRESETS[name];
    if (!next) return;
    this.preset = next;
    this.enableHiZ = next.hizOcclusion;
    this.enableBloom = next.bloom;
    this.enableFxaa = next.fxaa;
    this.ensureShadowMap();
    this.resizeIfNeeded();
  }

  /** Invalidates previous-frame Hi-Z for one frame (call after camera teleport / snap). */
  invalidateHiZ(): void {
    this.hizReady = false;
  }

  // ------------------------------------------------------------------------- Asset Mega-Buffer Registry
  registerMeshletAsset(parsed: ParsedOgMesh, label = 'ogmesh'): MeshAssetHandle {
    const id = this.nextAssetId++;
    const handle: MeshAssetHandle = { id, parsed, label };
    this.assets.set(id, {
      handle,
      meshletBase: 0,
      materialBase: 0,
      meshletCount: parsed.header.meshletCount,
    });
    this.megaDirty = true;
    this.lastTopologyKey = '';
    return handle;
  }

  /** Replaces an existing handle's `.ogmesh` data in place (e.g. live drag-and-drop car swap). */
  replaceMeshletAsset(handle: MeshAssetHandle, parsed: ParsedOgMesh, label = handle.label): MeshAssetHandle {
    const updated: MeshAssetHandle = { id: handle.id, parsed, label };
    this.assets.set(handle.id, {
      handle: updated,
      meshletBase: 0,
      materialBase: 0,
      meshletCount: parsed.header.meshletCount,
    });
    this.megaDirty = true;
    this.lastTopologyKey = '';
    return updated;
  }

  private rebuildMegaBuffers(): void {
    if (!this.megaDirty) return;
    this.megaDirty = false;

    let totalVerts = 0;
    let totalMeshlets = 0;
    let totalMVerts = 0;
    let totalMTriBytes = 0;
    let totalMats = 0;

    for (const entry of this.assets.values()) {
      const h = entry.handle.parsed.header;
      totalVerts += h.vertexCount;
      totalMeshlets += h.meshletCount;
      totalMVerts += h.meshletVerticesCount;
      totalMTriBytes += align4(h.meshletTrianglesBytes);
      totalMats += Math.max(1, h.materialCount);
    }

    const vertsF32 = new Float32Array(Math.max(1, totalVerts) * 8);
    const descsU32 = new Uint32Array(Math.max(1, totalMeshlets) * 12);
    const mVertsU32 = new Uint32Array(Math.max(1, totalMVerts));
    const mTrisU8 = new Uint8Array(Math.max(4, totalMTriBytes));
    const matsF32 = new Float32Array(Math.max(1, totalMats) * 8);

    let vCursor = 0;
    let dCursor = 0;
    let mvCursor = 0;
    let mtByteCursor = 0;
    let matCursor = 0;

    for (const entry of this.assets.values()) {
      const p = entry.handle.parsed;
      const h = p.header;
      entry.meshletBase = dCursor;
      entry.materialBase = matCursor;
      entry.meshletCount = h.meshletCount;

      if (h.vertexCount > 0) {
        vertsF32.set(p.vertices, vCursor * 8);
      }

      // Copy & rebase meshlet descriptors
      for (let i = 0; i < h.meshletCount; i++) {
        const src = i * 12;
        const dst = (dCursor + i) * 12;
        for (let k = 0; k < 12; k++) {
          descsU32[dst + k] = p.meshletDescs[src + k];
        }
        descsU32[dst + 8] = p.meshletDescs[src + 8] + mvCursor;
        descsU32[dst + 9] = p.meshletDescs[src + 9] + mtByteCursor;
      }

      // Copy & rebase meshlet vertex indirection indices
      for (let i = 0; i < h.meshletVerticesCount; i++) {
        mVertsU32[mvCursor + i] = p.meshletVertices[i] + vCursor;
      }

      if (h.meshletTrianglesBytes > 0) {
        mTrisU8.set(p.meshletTriangles, mtByteCursor);
      }

      if (h.materialCount > 0) {
        matsF32.set(p.materials, matCursor * 8);
      } else {
        const o = matCursor * 8;
        matsF32[o] = 0.8;
        matsF32[o + 1] = 0.8;
        matsF32[o + 2] = 0.8;
        matsF32[o + 3] = 1.0;
        matsF32[o + 4] = 0.0;
        matsF32[o + 5] = 0.5;
      }

      vCursor += h.vertexCount;
      dCursor += h.meshletCount;
      mvCursor += h.meshletVerticesCount;
      mtByteCursor += align4(h.meshletTrianglesBytes);
      matCursor += Math.max(1, h.materialCount);
    }

    this.megaVertexBuffer.destroy();
    this.megaDescBuffer.destroy();
    this.megaMeshletVertBuffer.destroy();
    this.megaMeshletTriBuffer.destroy();
    this.megaMaterialBuffer.destroy();

    const d = this.device;
    const upload = (label: string, data: ArrayBufferView): GPUBuffer => {
      const buf = d.createBuffer({
        label,
        size: Math.max(4, align4(data.byteLength)),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      d.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
      return buf;
    };

    this.megaVertexBuffer = upload('mega-vertices', vertsF32);
    this.megaDescBuffer = upload('mega-meshlet-descs', descsU32);
    this.megaMeshletVertBuffer = upload('mega-meshlet-vertices', mVertsU32);
    this.megaMeshletTriBuffer = upload('mega-meshlet-triangles', mTrisU8);
    this.megaMaterialBuffer = upload('mega-materials', matsF32);
    this.bindGroupsDirty = true;
  }

  // ------------------------------------------------------------------------- Render Targets & Shadow Maps
  private ensureShadowMap(): void {
    const wanted = this.preset.shadowCascades > 0 ? Math.max(256, this.preset.shadowMapSize) : 1;
    if (wanted === this.shadowCurrentSize && this.shadowTexture) return;
    this.shadowCurrentSize = wanted;
    this.shadowTexture?.destroy();
    this.shadowTexture = this.device.createTexture({
      label: `csm-shadow-map-${wanted}`,
      size: [wanted, wanted, 2],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowArrayView = this.shadowTexture.createView({
      label: 'csm-shadow-array-view',
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: 2,
    });
    this.shadowLayerViews = [
      this.shadowTexture.createView({ label: 'csm-layer-0', dimension: '2d', baseArrayLayer: 0, arrayLayerCount: 1 }),
      this.shadowTexture.createView({ label: 'csm-layer-1', dimension: '2d', baseArrayLayer: 1, arrayLayerCount: 1 }),
    ];
    this.bindGroupsDirty = true;
  }

  private resizeIfNeeded(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, this.preset.maxDpr);
    const scale = this.scaleOverride ?? this.preset.renderScale;
    this.dprUsed = dpr;
    const k = scale * dpr;
    const w = Math.max(2, Math.floor(this.canvas.clientWidth * k));
    const h = Math.max(2, Math.floor(this.canvas.clientHeight * k));
    if (this.depthTexture && w === this.canvas.width && h === this.canvas.height) return;

    this.canvas.width = w;
    this.canvas.height = h;
    const d = this.device;

    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();
    this.hizTexture?.destroy();
    for (const b of this.hizParamBuffers) b.destroy();
    this.hizParamBuffers = [];

    this.depthTexture = d.createTexture({
      label: 'depth32float-reversed-z',
      size: [w, h],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.depthView = this.depthTexture.createView({ label: 'depth32float-view' });

    this.hdrTexture = d.createTexture({
      label: 'hdr-color-rgba16f',
      size: [w, h],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.hdrView = this.hdrTexture.createView({ label: 'hdr-color-view' });

    const bw = Math.max(1, w >> 1);
    const bh = Math.max(1, h >> 1);
    this.bloomTexA = d.createTexture({
      label: 'bloom-half-a',
      size: [bw, bh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bloomViewA = this.bloomTexA.createView({ label: 'bloom-half-a-view' });
    this.bloomTexB = d.createTexture({
      label: 'bloom-half-b',
      size: [bw, bh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bloomViewB = this.bloomTexB.createView({ label: 'bloom-half-b-view' });

    // Update bloom uniform buffers for new half-res dimensions
    d.queue.writeBuffer(this.blurBrightUniformBuffer, 0, new Float32Array([1 / w, 1 / h, 1.05, 0.45]));
    d.queue.writeBuffer(this.blurHUniformBuffer, 0, new Float32Array([1 / bw, 0, 0, 0]));
    d.queue.writeBuffer(this.blurVUniformBuffer, 0, new Float32Array([0, 1 / bh, 0, 0]));

    // Build half-res Hi-Z min-depth pyramid
    this.hizWidth = bw;
    this.hizHeight = bh;
    this.hizMipCount = Math.max(1, Math.floor(Math.log2(Math.max(bw, bh))) + 1);
    this.hizTexture = d.createTexture({
      label: 'hiz-min-depth-pyramid',
      size: [bw, bh],
      mipLevelCount: this.hizMipCount,
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });
    this.hizFullView = this.hizTexture.createView({
      label: 'hiz-full-view',
      baseMipLevel: 0,
      mipLevelCount: this.hizMipCount,
    });
    this.hizMipViews = [];
    for (let m = 0; m < this.hizMipCount; m++) {
      this.hizMipViews.push(
        this.hizTexture.createView({
          label: `hiz-mip-${m}`,
          baseMipLevel: m,
          mipLevelCount: 1,
        }),
      );
    }

    // Create per-mip uniform buffers and bind groups for Hi-Z reduction
    const initBuf = d.createBuffer({
      label: 'hiz-params-mip-0',
      size: HIZ_PARAM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    d.queue.writeBuffer(initBuf, 0, new Uint32Array([w, h, bw, bh]));
    this.hizParamBuffers.push(initBuf);
    this.hizInitBindGroup = d.createBindGroup({
      label: 'hiz-init-bg',
      layout: this.hizInitLayout,
      entries: [
        { binding: 0, resource: { buffer: initBuf } },
        { binding: 1, resource: this.depthView },
        { binding: 2, resource: this.hizMipViews[0] },
      ],
    });

    this.hizDownBindGroups = [];
    let sw = bw;
    let sh = bh;
    for (let m = 1; m < this.hizMipCount; m++) {
      const dw = Math.max(1, sw >> 1);
      const dh = Math.max(1, sh >> 1);
      const pBuf = d.createBuffer({
        label: `hiz-params-mip-${m}`,
        size: HIZ_PARAM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      d.queue.writeBuffer(pBuf, 0, new Uint32Array([sw, sh, dw, dh]));
      this.hizParamBuffers.push(pBuf);
      this.hizDownBindGroups.push(
        d.createBindGroup({
          label: `hiz-down-bg-${m}`,
          layout: this.hizDownLayout,
          entries: [
            { binding: 0, resource: { buffer: pBuf } },
            { binding: 1, resource: this.hizMipViews[m - 1] },
            { binding: 2, resource: this.hizMipViews[m] },
          ],
        }),
      );
      sw = dw;
      sh = dh;
    }

    this.bloomBrightBindGroup = d.createBindGroup({
      label: 'bloom-bright-bg',
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurBrightUniformBuffer } },
        { binding: 1, resource: this.hdrView },
        { binding: 2, resource: this.linearSampler },
      ],
    });
    this.bloomHBindGroup = d.createBindGroup({
      label: 'bloom-h-bg',
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurHUniformBuffer } },
        { binding: 1, resource: this.bloomViewA },
        { binding: 2, resource: this.linearSampler },
      ],
    });
    this.bloomVBindGroup = d.createBindGroup({
      label: 'bloom-v-bg',
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurVUniformBuffer } },
        { binding: 1, resource: this.bloomViewB },
        { binding: 2, resource: this.linearSampler },
      ],
    });
    this.postBindGroup = d.createBindGroup({
      label: 'post-bg',
      layout: this.postLayout,
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.hdrView },
        { binding: 2, resource: this.bloomViewA },
        { binding: 3, resource: this.linearSampler },
      ],
    });

    this.hizReady = false;
    this.bindGroupsDirty = true;
  }

  private ensureDynamicCapacity(instCount: number, workCount: number): void {
    const d = this.device;
    if (instCount > this.instanceCapacity) {
      this.instanceCapacity = nextPow2(instCount);
      this.instanceStaging = new Float32Array(this.instanceCapacity * INSTANCE_STRIDE_FLOATS);
      this.instanceBuffer.destroy();
      this.instanceBuffer = d.createBuffer({
        label: `instances-buffer-${this.instanceCapacity}`,
        size: this.instanceCapacity * INSTANCE_STRIDE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.bindGroupsDirty = true;
    }
    if (workCount > this.workCapacity) {
      this.workCapacity = nextPow2(workCount);
      this.workStaging = new Uint32Array(this.workCapacity * 2);
      this.workItemBuffer.destroy();
      this.visibleMeshletBuffer.destroy();
      this.shadowVisibleBuffers[0].destroy();
      this.shadowVisibleBuffers[1].destroy();
      this.workItemBuffer = d.createBuffer({
        label: `work-items-${this.workCapacity}`,
        size: this.workCapacity * 8,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.visibleMeshletBuffer = d.createBuffer({
        label: `visible-meshlets-${this.workCapacity}`,
        size: this.workCapacity * 8,
        usage: GPUBufferUsage.STORAGE,
      });
      this.shadowVisibleBuffers = [
        d.createBuffer({ label: `shadow-visible-c0-${this.workCapacity}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
        d.createBuffer({ label: `shadow-visible-c1-${this.workCapacity}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
      ];
      this.bindGroupsDirty = true;
    }
  }

  private rebuildBindGroupsIfNeeded(): void {
    if (!this.bindGroupsDirty) return;
    this.bindGroupsDirty = false;
    const d = this.device;

    this.cullBindGroup = d.createBindGroup({
      label: 'meshlet-cull-bg',
      layout: this.cullLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.megaDescBuffer } },
        { binding: 3, resource: { buffer: this.workItemBuffer } },
        { binding: 4, resource: { buffer: this.visibleMeshletBuffer } },
        { binding: 5, resource: { buffer: this.drawArgsBuffer } },
        { binding: 6, resource: { buffer: this.cullStatsBuffer } },
        { binding: 7, resource: this.hizFullView },
      ],
    });

    const mkShadowCullBg = (i: 0 | 1) =>
      d.createBindGroup({
        label: `shadow-cull-bg-c${i}`,
        layout: this.shadowCullLayout,
        entries: [
          { binding: 0, resource: { buffer: this.shadowCullUniformBuffers[i] } },
          { binding: 1, resource: { buffer: this.instanceBuffer } },
          { binding: 2, resource: { buffer: this.megaDescBuffer } },
          { binding: 3, resource: { buffer: this.workItemBuffer } },
          { binding: 4, resource: { buffer: this.shadowVisibleBuffers[i] } },
          { binding: 5, resource: { buffer: this.shadowDrawArgsBuffers[i] } },
        ],
      });
    this.shadowCullBindGroups = [mkShadowCullBg(0), mkShadowCullBg(1)];

    const mkShadowBg = (i: 0 | 1) =>
      d.createBindGroup({
        label: `shadow-render-bg-c${i}`,
        layout: this.shadowLayout,
        entries: [
          { binding: 0, resource: { buffer: this.shadowUniformBuffers[i] } },
          { binding: 1, resource: { buffer: this.instanceBuffer } },
          { binding: 2, resource: { buffer: this.megaVertexBuffer } },
          { binding: 3, resource: { buffer: this.megaDescBuffer } },
          { binding: 4, resource: { buffer: this.megaMeshletVertBuffer } },
          { binding: 5, resource: { buffer: this.megaMeshletTriBuffer } },
          { binding: 6, resource: { buffer: this.shadowVisibleBuffers[i] } },
        ],
      });
    this.shadowBindGroups = [mkShadowBg(0), mkShadowBg(1)];

    this.mainBindGroup = d.createBindGroup({
      label: 'meshlet-pbr-bg',
      layout: this.mainLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.megaVertexBuffer } },
        { binding: 3, resource: { buffer: this.megaDescBuffer } },
        { binding: 4, resource: { buffer: this.megaMeshletVertBuffer } },
        { binding: 5, resource: { buffer: this.megaMeshletTriBuffer } },
        { binding: 6, resource: { buffer: this.megaMaterialBuffer } },
        { binding: 7, resource: { buffer: this.visibleMeshletBuffer } },
        { binding: 8, resource: { buffer: this.lightBuffer } },
        { binding: 9, resource: this.shadowArrayView },
        { binding: 10, resource: this.shadowSampler },
      ],
    });
  }

  // ------------------------------------------------------------------------- Texel-Snapped CSM
  private buildCascadeMatrix(
    out: Matrix4,
    focus: Vector3,
    sunDir: readonly [number, number, number],
    radius: number,
    mapSize: number,
  ): void {
    const sl = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
    const lx = sunDir[0] / sl;
    const ly = sunDir[1] / sl;
    const lz = sunDir[2] / sl;

    const eye: [number, number, number] = [focus.x + lx * 180, focus.y + ly * 180, focus.z + lz * 180];
    const target: [number, number, number] = [focus.x, focus.y, focus.z];
    this.shadowView.makeLookAtView(eye, target, [0, 1, 0]);

    // Texel-snap the light-space origin to eliminate shadow edge shimmer when driving.
    const ve = this.shadowView.elements;
    const texelWorld = (radius * 2) / Math.max(mapSize, 1);
    const originX = ve[12];
    const originY = ve[13];
    const snappedX = Math.round(originX / texelWorld) * texelWorld;
    const snappedY = Math.round(originY / texelWorld) * texelWorld;
    ve[12] = snappedX;
    ve[13] = snappedY;

    this.shadowProj.makeOrthographic(-radius, radius, -radius, radius, 1.0, 420.0);
    out.multiplyMatrices(this.shadowProj, this.shadowView);
  }

  // ------------------------------------------------------------------------- Frame Render
  render(scene: Scene, camera: PerspectiveCamera, timeSec = performance.now() * 0.001): void {
    if (this.destroyed) return;
    const cpuT0 = performance.now();

    this.resizeIfNeeded();
    this.rebuildMegaBuffers();

    camera.aspect = this.canvas.width / this.canvas.height;
    scene.updateMatrixWorld();
    camera.updateCameraMatrices();

    // 1. Collect visible meshes, instanced meshes, and dynamic lights
    const meshes: Mesh[] = [];
    const instanced: InstancedMesh[] = [];
    const pointLights: PointLight[] = [];
    const spotLights: SpotLight[] = [];

    scene.traverseVisible((node) => {
      if (node instanceof Mesh) meshes.push(node);
      else if (node instanceof InstancedMesh && node.count > 0) instanced.push(node);
      else if (node instanceof SpotLight && node.intensity > 0.001) spotLights.push(node);
      else if (node instanceof PointLight && node.intensity > 0.001) pointLights.push(node);
    });

    // Count required instances & meshlet work items
    let totalInstances = 0;
    let totalWork = 0;
    let topoKey = '';
    for (let i = 0; i < meshes.length; i++) {
      const reg = this.assets.get(meshes[i].asset.id);
      if (!reg || reg.meshletCount === 0) continue;
      totalInstances++;
      totalWork += reg.meshletCount;
      topoKey += `m${meshes[i].id}:${reg.handle.id}:${reg.meshletCount}|`;
    }
    for (let i = 0; i < instanced.length; i++) {
      const im = instanced[i];
      const reg = this.assets.get(im.asset.id);
      if (!reg || reg.meshletCount === 0) continue;
      totalInstances += im.count;
      totalWork += im.count * reg.meshletCount;
      topoKey += `i${im.id}:${reg.handle.id}:${im.count}|`;
    }

    this.ensureDynamicCapacity(Math.max(1, totalInstances), Math.max(1, totalWork));
    this.rebuildBindGroupsIfNeeded();

    const rebuildWork = topoKey !== this.lastTopologyKey;
    const instF32 = this.instanceStaging;
    const workU32 = this.workStaging;
    let instCursor = 0;
    let workCursor = 0;

    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      const reg = this.assets.get(m.asset.id);
      if (!reg || reg.meshletCount === 0) continue;
      const e = m.matrixWorld.elements;
      const maxS = m.matrixWorld.getMaxScaleOnAxis();
      const o = instCursor * INSTANCE_STRIDE_FLOATS;
      instF32[o] = e[0];
      instF32[o + 1] = e[1];
      instF32[o + 2] = e[2];
      instF32[o + 3] = 0;
      instF32[o + 4] = e[4];
      instF32[o + 5] = e[5];
      instF32[o + 6] = e[6];
      instF32[o + 7] = 0;
      instF32[o + 8] = e[8];
      instF32[o + 9] = e[9];
      instF32[o + 10] = e[10];
      instF32[o + 11] = 0;
      instF32[o + 12] = e[12];
      instF32[o + 13] = e[13];
      instF32[o + 14] = e[14];
      instF32[o + 15] = maxS;
      instF32[o + 16] = m.tint.r;
      instF32[o + 17] = m.tint.g;
      instF32[o + 18] = m.tint.b;
      instF32[o + 19] = m.surfaceKindOverride >= 0 ? m.surfaceKindOverride : SurfaceKind.StandardPBR;
      instF32[o + 20] = m.emissiveBoost;
      instF32[o + 21] = m.castShadow ? 1 : 0;
      instF32[o + 22] = m.id;
      instF32[o + 23] = reg.materialBase;

      if (rebuildWork) {
        for (let k = 0; k < reg.meshletCount; k++) {
          workU32[workCursor * 2] = instCursor;
          workU32[workCursor * 2 + 1] = reg.meshletBase + k;
          workCursor++;
        }
      }
      instCursor++;
    }

    for (let i = 0; i < instanced.length; i++) {
      const im = instanced[i];
      const reg = this.assets.get(im.asset.id);
      if (!reg || reg.meshletCount === 0) continue;
      const mats = im.instanceMatrices;
      const cols = im.instanceColorKinds;
      const castFlag = im.castShadow ? 1 : 0;

      for (let j = 0; j < im.count; j++) {
        const mOff = j * 16;
        const cOff = j * 4;
        const o = instCursor * INSTANCE_STRIDE_FLOATS;
        const sx = mats[mOff] * mats[mOff] + mats[mOff + 1] * mats[mOff + 1] + mats[mOff + 2] * mats[mOff + 2];
        const sy = mats[mOff + 4] * mats[mOff + 4] + mats[mOff + 5] * mats[mOff + 5] + mats[mOff + 6] * mats[mOff + 6];
        const sz = mats[mOff + 8] * mats[mOff + 8] + mats[mOff + 9] * mats[mOff + 9] + mats[mOff + 10] * mats[mOff + 10];
        const maxS = Math.sqrt(Math.max(sx, sy, sz));

        instF32[o] = mats[mOff];
        instF32[o + 1] = mats[mOff + 1];
        instF32[o + 2] = mats[mOff + 2];
        instF32[o + 3] = 0;
        instF32[o + 4] = mats[mOff + 4];
        instF32[o + 5] = mats[mOff + 5];
        instF32[o + 6] = mats[mOff + 6];
        instF32[o + 7] = 0;
        instF32[o + 8] = mats[mOff + 8];
        instF32[o + 9] = mats[mOff + 9];
        instF32[o + 10] = mats[mOff + 10];
        instF32[o + 11] = 0;
        instF32[o + 12] = mats[mOff + 12];
        instF32[o + 13] = mats[mOff + 13];
        instF32[o + 14] = mats[mOff + 14];
        instF32[o + 15] = maxS;
        instF32[o + 16] = cols[cOff];
        instF32[o + 17] = cols[cOff + 1];
        instF32[o + 18] = cols[cOff + 2];
        instF32[o + 19] = cols[cOff + 3];
        instF32[o + 20] = 1.0;
        instF32[o + 21] = castFlag;
        instF32[o + 22] = j + 1;
        instF32[o + 23] = reg.materialBase;

        if (rebuildWork) {
          for (let k = 0; k < reg.meshletCount; k++) {
            workU32[workCursor * 2] = instCursor;
            workU32[workCursor * 2 + 1] = reg.meshletBase + k;
            workCursor++;
          }
        }
        instCursor++;
      }
    }

    const queue = this.device.queue;
    if (instCursor > 0) {
      queue.writeBuffer(this.instanceBuffer, 0, instF32.buffer, 0, instCursor * INSTANCE_STRIDE_BYTES);
    }
    if (rebuildWork) {
      this.lastTopologyKey = topoKey;
      this.cachedWorkCount = workCursor;
      if (workCursor > 0) {
        queue.writeBuffer(this.workItemBuffer, 0, workU32.buffer, 0, workCursor * 8);
      }
    }
    this.lastTotalInstances = instCursor;

    // 2. Pack dynamic lights (spotlights first = car headlights, then nearest point lights)
    const maxLights = Math.min(MAX_DYNAMIC_LIGHTS, this.preset.maxDynamicLights);
    let lightCount = 0;
    const lF32 = this.lightStaging;
    lF32.fill(0);

    for (let i = 0; i < spotLights.length && lightCount < maxLights; i++) {
      const s = spotLights[i];
      const o = lightCount * LIGHT_STRIDE_FLOATS;
      const se = s.matrixWorld.elements;
      const te = s.target.matrixWorld.elements;
      this.tmpVec.set(te[12] - se[12], te[13] - se[13], te[14] - se[14]).normalize();
      lF32[o] = se[12];
      lF32[o + 1] = se[13];
      lF32[o + 2] = se[14];
      lF32[o + 3] = s.distance;
      lF32[o + 4] = s.color.r;
      lF32[o + 5] = s.color.g;
      lF32[o + 6] = s.color.b;
      lF32[o + 7] = s.intensity;
      lF32[o + 8] = this.tmpVec.x;
      lF32[o + 9] = this.tmpVec.y;
      lF32[o + 10] = this.tmpVec.z;
      lF32[o + 11] = Math.cos(s.angle);
      lF32[o + 12] = Math.cos(s.angle * (1 - clamp(s.penumbra, 0, 0.95)));
      lF32[o + 13] = s.decay;
      lightCount++;
    }

    for (let i = 0; i < pointLights.length && lightCount < maxLights; i++) {
      const p = pointLights[i];
      const o = lightCount * LIGHT_STRIDE_FLOATS;
      const pe = p.matrixWorld.elements;
      lF32[o] = pe[12];
      lF32[o + 1] = pe[13];
      lF32[o + 2] = pe[14];
      lF32[o + 3] = p.distance;
      lF32[o + 4] = p.color.r;
      lF32[o + 5] = p.color.g;
      lF32[o + 6] = p.color.b;
      lF32[o + 7] = p.intensity;
      lF32[o + 8] = 0;
      lF32[o + 9] = -1;
      lF32[o + 10] = 0;
      lF32[o + 11] = -2.0; // point light sentinel
      lF32[o + 12] = -2.0;
      lF32[o + 13] = p.decay;
      lightCount++;
    }
    this.lastActiveLights = lightCount;
    if (lightCount > 0) {
      queue.writeBuffer(this.lightBuffer, 0, lF32.buffer, 0, lightCount * LIGHT_STRIDE_FLOATS * 4);
    }

    // 3. Build CSM shadow matrices
    const atmo = scene.atmosphere;
    const cascades = this.preset.shadowCascades;
    const shadowSize = this.preset.shadowMapSize;
    const split0 = 36;
    const split1 = 155;
    if (cascades >= 1) {
      this.buildCascadeMatrix(this.shadowVP0, scene.shadowFocus, atmo.sunDirection, 28, shadowSize);
      this.shadowUniformF32.set(this.shadowVP0.elements, 0);
      this.shadowUniformU32[16] = 0;
      queue.writeBuffer(this.shadowUniformBuffers[0], 0, this.shadowUniformF32);
      this.shadowVP0.extractFrustumPlanes(this.shadowCullF32, 0);
      this.shadowCullU32[24] = this.cachedWorkCount;
      queue.writeBuffer(this.shadowCullUniformBuffers[0], 0, this.shadowCullF32);
      queue.writeBuffer(this.shadowDrawArgsBuffers[0], 4, this.zeroOneU32);
    }
    if (cascades >= 2) {
      this.buildCascadeMatrix(this.shadowVP1, scene.shadowFocus, atmo.sunDirection, 118, shadowSize);
      this.shadowUniformF32.set(this.shadowVP1.elements, 0);
      this.shadowUniformU32[16] = 1;
      queue.writeBuffer(this.shadowUniformBuffers[1], 0, this.shadowUniformF32);
      this.shadowVP1.extractFrustumPlanes(this.shadowCullF32, 0);
      this.shadowCullU32[24] = this.cachedWorkCount;
      queue.writeBuffer(this.shadowCullUniformBuffers[1], 0, this.shadowCullF32);
      queue.writeBuffer(this.shadowDrawArgsBuffers[1], 4, this.zeroOneU32);
    }

    // 4. Write FrameUniforms (576 bytes)
    const f = this.frameF32;
    const u = this.frameU32;
    const useHiZNow = this.enableHiZ && this.hizReady && this.frameIndex > 0;
    const flags =
      (this.enableConeCulling ? FLAG_CONE_CULL : 0) |
      (useHiZNow ? FLAG_HIZ_CULL : 0) |
      (this.debugMeshlets ? FLAG_DEBUG_MESHLETS : 0) |
      (this.preset.wetReflections ? FLAG_WET_REFLECTIONS : 0);

    f.set(camera.viewProjectionMatrix.elements, 0);
    f.set(this.frameIndex === 0 ? camera.viewProjectionMatrix.elements : this.prevViewProj, 16);
    f.set(this.shadowVP0.elements, 32);
    f.set(this.shadowVP1.elements, 48);
    f.set(camera.frustumPlanes, 64);

    // cameraPos (offset 88 floats = 352 B), prevCameraPos (offset 92 = 368 B)
    f[88] = camera.position.x;
    f[89] = camera.position.y;
    f[90] = camera.position.z;
    f[91] = camera.near;

    f[92] = this.frameIndex === 0 ? camera.position.x : this.prevCamPos[0];
    f[93] = this.frameIndex === 0 ? camera.position.y : this.prevCamPos[1];
    f[94] = this.frameIndex === 0 ? camera.position.z : this.prevCamPos[2];
    f[95] = 0;

    // Camera basis vectors extracted from rows of view matrix for exact sky-ray reconstruction
    const vm = camera.matrixWorldInverse.elements;
    const tanHalfFov = Math.tan(((camera.fov * Math.PI) / 180) * 0.5);
    f[96] = vm[0];
    f[97] = vm[4];
    f[98] = vm[8];
    f[99] = tanHalfFov * camera.aspect;

    f[100] = vm[1];
    f[101] = vm[5];
    f[102] = vm[9];
    f[103] = tanHalfFov;

    f[104] = -vm[2];
    f[105] = -vm[6];
    f[106] = -vm[10];
    f[107] = timeSec;

    // Atmosphere & lighting
    f[108] = atmo.sunDirection[0];
    f[109] = atmo.sunDirection[1];
    f[110] = atmo.sunDirection[2];
    f[111] = atmo.sunIntensity;

    f[112] = atmo.sunColor[0];
    f[113] = atmo.sunColor[1];
    f[114] = atmo.sunColor[2];
    f[115] = atmo.wetness;

    f[116] = atmo.skyHorizon[0];
    f[117] = atmo.skyHorizon[1];
    f[118] = atmo.skyHorizon[2];
    f[119] = atmo.nightFactor;

    f[120] = atmo.skyZenith[0];
    f[121] = atmo.skyZenith[1];
    f[122] = atmo.skyZenith[2];
    f[123] = atmo.exposure;

    f[124] = atmo.groundBounce[0];
    f[125] = atmo.groundBounce[1];
    f[126] = atmo.groundBounce[2];
    f[127] = scene.fog ? scene.fog.density : atmo.fogDensity;

    const fogC = scene.fog ? scene.fog.color : null;
    f[128] = fogC ? fogC.r : atmo.fogColor[0];
    f[129] = fogC ? fogC.g : atmo.fogColor[1];
    f[130] = fogC ? fogC.b : atmo.fogColor[2];
    f[131] = scene.speedMetersPerSec;

    f[132] = this.canvas.width;
    f[133] = this.canvas.height;
    f[134] = this.hizWidth;
    f[135] = this.hizHeight;

    f[136] = split0;
    f[137] = split1;
    f[138] = shadowSize;
    f[139] = cascades;

    u[140] = this.cachedWorkCount;
    u[141] = lightCount;
    u[142] = flags;
    u[143] = this.hizMipCount;

    queue.writeBuffer(this.frameUniformBuffer, 0, this.frameBytes);
    queue.writeBuffer(this.drawArgsBuffer, 4, this.zeroOneU32);
    queue.writeBuffer(this.cullStatsBuffer, 0, this.zeroFourU32);

    // Post uniforms
    this.postF32[0] = 1 / this.canvas.width;
    this.postF32[1] = 1 / this.canvas.height;
    this.postF32[2] = atmo.exposure;
    this.postF32[3] = this.enableBloom ? this.preset.bloomIntensity : 0;
    this.postF32[4] = clamp((scene.speedMetersPerSec - 28) / 48, 0, 1);
    this.postU32[5] = (this.enableFxaa ? 1 : 0) | (this.enableBloom ? 2 : 0);
    queue.writeBuffer(this.postUniformBuffer, 0, this.postBytes);

    // 5. Record GPU passes
    const encoder = this.device.createCommandEncoder({ label: `og-frame-${this.frameIndex}` });
    const workgroups = Math.ceil(this.cachedWorkCount / WORKGROUP_SIZE);

    // Pass 1: Compute meshlet culling (main + shadow cascades)
    const cullPass = encoder.beginComputePass({
      label: 'meshlet-cull-pass',
      timestampWrites: this.profiler.cullTimestamps,
    });
    if (workgroups > 0) {
      cullPass.setPipeline(this.cullPipeline);
      cullPass.setBindGroup(0, this.cullBindGroup);
      cullPass.dispatchWorkgroups(workgroups);

      if (cascades >= 1) {
        cullPass.setPipeline(this.shadowCullPipeline);
        cullPass.setBindGroup(0, this.shadowCullBindGroups[0]);
        cullPass.dispatchWorkgroups(workgroups);
      }
      if (cascades >= 2) {
        cullPass.setPipeline(this.shadowCullPipeline);
        cullPass.setBindGroup(0, this.shadowCullBindGroups[1]);
        cullPass.dispatchWorkgroups(workgroups);
      }
    }
    cullPass.end();

    // Pass 2: CSM shadow passes (0..2 cascades)
    const shadowActive = cascades >= 1 && workgroups > 0;
    if (shadowActive) {
      for (let c = 0; c < cascades; c++) {
        const sp = encoder.beginRenderPass({
          label: `csm-shadow-pass-c${c}`,
          colorAttachments: [],
          depthStencilAttachment: {
            view: this.shadowLayerViews[c],
            depthClearValue: 1.0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
          timestampWrites: c === 0 ? this.profiler.shadowTimestamps : undefined,
        });
        sp.setPipeline(this.shadowPipeline);
        sp.setBindGroup(0, this.shadowBindGroups[c]);
        sp.drawIndirect(this.shadowDrawArgsBuffers[c], 0);
        sp.end();
      }
    }

    // Pass 3: Main HDR Geometry + Sky Dome (ONE drawIndirect for the entire world!)
    const mainPass = encoder.beginRenderPass({
      label: 'hdr-main-meshlet-pass',
      colorAttachments: [
        {
          view: this.hdrView,
          clearValue: { r: atmo.fogColor[0], g: atmo.fogColor[1], b: atmo.fogColor[2], a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 0.0, // Reversed-Z far = 0.0
        depthLoadOp: 'clear',
        depthStoreOp: 'store', // kept for Hi-Z pyramid pass
      },
      timestampWrites: this.profiler.mainTimestamps,
    });
    if (workgroups > 0) {
      mainPass.setPipeline(this.mainPipeline);
      mainPass.setBindGroup(0, this.mainBindGroup);
      mainPass.drawIndirect(this.drawArgsBuffer, 0);
    }
    // Procedural sky dome drawn only on background pixels (depth == 0.0)
    mainPass.setPipeline(this.skyPipeline);
    mainPass.setBindGroup(0, this.skyBindGroup);
    mainPass.draw(3);
    mainPass.end();

    // Pass 4: Build Hi-Z min-depth pyramid for next frame
    const hizActive = this.enableHiZ;
    if (hizActive) {
      const hp = encoder.beginComputePass({
        label: 'hiz-pyramid-pass',
        timestampWrites: this.profiler.hizTimestamps,
      });
      hp.setPipeline(this.hizInitPipeline);
      hp.setBindGroup(0, this.hizInitBindGroup);
      hp.dispatchWorkgroups(Math.ceil(this.hizWidth / 8), Math.ceil(this.hizHeight / 8));

      hp.setPipeline(this.hizDownPipeline);
      let sw = this.hizWidth;
      let sh = this.hizHeight;
      for (let m = 1; m < this.hizMipCount; m++) {
        const dw = Math.max(1, sw >> 1);
        const dh = Math.max(1, sh >> 1);
        hp.setBindGroup(0, this.hizDownBindGroups[m - 1]);
        hp.dispatchWorkgroups(Math.ceil(dw / 8), Math.ceil(dh / 8));
        sw = dw;
        sh = dh;
      }
      hp.end();
      this.hizReady = true;
    } else {
      this.hizReady = false;
    }

    // Pass 5: Half-res HDR Bloom (when enabled)
    if (this.enableBloom) {
      const b0 = encoder.beginRenderPass({
        label: 'bloom-bright-pass',
        colorAttachments: [
          { view: this.bloomViewA, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      b0.setPipeline(this.bloomBrightPipeline);
      b0.setBindGroup(0, this.bloomBrightBindGroup);
      b0.draw(3);
      b0.end();

      const b1 = encoder.beginRenderPass({
        label: 'bloom-blur-h-pass',
        colorAttachments: [
          { view: this.bloomViewB, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      b1.setPipeline(this.bloomBlurPipeline);
      b1.setBindGroup(0, this.bloomHBindGroup);
      b1.draw(3);
      b1.end();

      const b2 = encoder.beginRenderPass({
        label: 'bloom-blur-v-pass',
        colorAttachments: [
          { view: this.bloomViewA, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      b2.setPipeline(this.bloomBlurPipeline);
      b2.setBindGroup(0, this.bloomVBindGroup);
      b2.draw(3);
      b2.end();
    }

    // Pass 6: Final composite + FXAA + ACES Tonemap + Dither -> Swapchain
    const swapView = this.context.getCurrentTexture().createView({ label: 'swapchain-view' });
    const postPass = encoder.beginRenderPass({
      label: 'post-composite-pass',
      colorAttachments: [
        { view: swapView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
      ],
      timestampWrites: this.profiler.postTimestamps,
    });
    postPass.setPipeline(this.postPipeline);
    postPass.setBindGroup(0, this.postBindGroup);
    postPass.draw(3);
    postPass.end();

    const slot = this.profiler.encodeResolve(encoder, shadowActive, hizActive);

    let commands: GPUCommandBuffer;
    try {
      commands = encoder.finish({ label: `og-frame-${this.frameIndex}-cmds` });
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

    // Save camera matrix for next frame's Hi-Z reprojection
    this.prevViewProj.set(camera.viewProjectionMatrix.elements);
    this.prevCamPos[0] = camera.position.x;
    this.prevCamPos[1] = camera.position.y;
    this.prevCamPos[2] = camera.position.z;

    this.frameIndex++;
    const cpuMs = performance.now() - cpuT0;
    this.cpuEma = this.cpuEma === null ? cpuMs : this.cpuEma + (cpuMs - this.cpuEma) * 0.12;
  }

  getStats(): RendererFrameStats {
    return {
      profiler: this.profiler.stats,
      profilerSkipped: this.profiler.skipped,
      cpuSubmitMs: this.cpuEma,
      totalWorkItems: this.cachedWorkCount,
      totalInstances: this.lastTotalInstances,
      activeLights: this.lastActiveLights,
      drawCallsMain: 1,
      backingWidth: this.canvas.width,
      backingHeight: this.canvas.height,
      dprUsed: this.dprUsed,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.profiler.destroy();
    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();
    this.hizTexture?.destroy();
    this.shadowTexture?.destroy();
    for (const b of this.hizParamBuffers) b.destroy();
    for (const b of [
      this.frameUniformBuffer,
      this.lightBuffer,
      this.drawArgsBuffer,
      this.cullStatsBuffer,
      this.shadowUniformBuffers[0],
      this.shadowUniformBuffers[1],
      this.shadowCullUniformBuffers[0],
      this.shadowCullUniformBuffers[1],
      this.shadowDrawArgsBuffers[0],
      this.shadowDrawArgsBuffers[1],
      this.blurBrightUniformBuffer,
      this.blurHUniformBuffer,
      this.blurVUniformBuffer,
      this.postUniformBuffer,
      this.megaVertexBuffer,
      this.megaDescBuffer,
      this.megaMeshletVertBuffer,
      this.megaMeshletTriBuffer,
      this.megaMaterialBuffer,
      this.instanceBuffer,
      this.workItemBuffer,
      this.visibleMeshletBuffer,
      this.shadowVisibleBuffers[0],
      this.shadowVisibleBuffers[1],
    ]) {
      b.destroy();
    }
  }
}
