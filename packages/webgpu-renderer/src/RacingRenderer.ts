/**
 * RacingRenderer.ts — Purpose-built, zero-dependency, data-oriented AAA WebGPU Racing Renderer.
 *
 * Engineered specifically to run AAA web racing games smoothly on integrated and discrete GPUs:
 *   - Static/Dynamic world split: static city/track geometry uploads ONCE (0 bytes/frame CPU).
 *     Dynamic vehicles (chassis + 4 wheels + suspension + brake heat) upload only a tiny ~3 KB slice.
 *   - Reversed-Z Depth Pre-Pass + Zero-Overdraw Early-Z PBR (`depthCompare: 'equal'`).
 *   - Unified GPU Mega-Buffer: ALL registered `.ogmesh` assets draw in ONE `drawIndirect`.
 *   - Full GPU compute culling: Frustum + Distance + Sub-pixel + Normal-Cone + Hi-Z Occlusion.
 *   - 2-Cascade texel-snapped CSM Shadows + Analytical Underbody Contact Shadows (up to 16 cars).
 *   - Real-time half-res Screen-Space Wet-Road Reflections (SSR).
 *   - 100% GPU Compute Racing Particle System (rear tyre spray/drift smoke + falling rain streaks).
 *   - Half-res Karis HDR Bloom + High-Speed Peripheral Radial Motion Blur + AgX Filmic Tonemap + FXAA.
 *   - Built-in Dynamic Resolution Scaling (DRS) for locked frame pacing.
 */
import hizWgsl from './shaders/hiz.wgsl?raw';
import meshletCullWgsl from './shaders/meshlet_cull.wgsl?raw';
import shadowCullWgsl from './shaders/shadow_cull.wgsl?raw';
import shadowWgsl from './shaders/shadow.wgsl?raw';
import depthPrepassWgsl from './shaders/depth_prepass.wgsl?raw';
import meshletPbrWgsl from './shaders/meshlet_pbr.wgsl?raw';
import skyWgsl from './shaders/sky.wgsl?raw';
import particlesWgsl from './shaders/particles.wgsl?raw';
import ssrWgsl from './shaders/ssr.wgsl?raw';
import bloomWgsl from './shaders/bloom.wgsl?raw';
import postWgsl from './shaders/post.wgsl?raw';

import { AdaptiveDRS } from './AdaptiveDRS.ts';
import { initWebGPU, type FeatureFlags, type GpuInfo, type WebGPUContext } from './Device.ts';
import { clamp, Matrix4, Vector3 } from './Math.ts';
import {
  MATERIAL_STRIDE,
  MESHLET_DESC_STRIDE,
  MESH_VERTEX_STRIDE,
  type ParsedOgMesh,
} from './MeshletAsset.ts';
import { MeshletProfiler, type MeshletProfilerStats } from './MeshletProfiler.ts';
import { QUALITY_PRESETS, resolvePreset, type QualityPreset, type QualityPresetName } from './Quality.ts';
import {
  CONTACT_SHADOW_STRIDE_FLOATS,
  INSTANCE_STRIDE_BYTES,
  INSTANCE_STRIDE_FLOATS,
  LIGHT_STRIDE_FLOATS,
  MAX_CONTACT_SHADOWS,
  MAX_DYNAMIC_LIGHTS,
  type MeshAssetHandle,
  type RacingCamera,
  type RacingWorld,
} from './RacingWorld.ts';

const FRAME_UNIFORM_BYTES = 576;
const SHADOW_UNIFORM_BYTES = 80;
const SHADOW_CULL_UNIFORM_BYTES = 112;
const PARTICLE_UNIFORM_BYTES = 176; // mat4 (64) + 6 x vec4 (96) + vec4<u32> (16)
const PARTICLE_STRIDE_BYTES = 48; // 3 x vec4<f32>
const MAX_PARTICLES = 4096;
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

export interface RacingRendererOptions {
  preset?: QualityPresetName;
  scale?: number;
  enableDrs?: boolean;
  targetFps?: number;
  enableDepthPrepass?: boolean;
  enableConeCulling?: boolean;
  enableHiZ?: boolean;
  enableSsr?: boolean;
  enableParticles?: boolean;
  enableBloom?: boolean;
  enableMotionBlur?: boolean;
  enableFxaa?: boolean;
  debugMeshlets?: boolean;
}

export interface RacingFrameStats {
  readonly profiler: MeshletProfilerStats;
  readonly profilerSkipped: number;
  readonly cpuSubmitMs: number | null;
  readonly totalWorkItems: number;
  readonly staticInstances: number;
  readonly dynamicInstances: number;
  readonly activeLights: number;
  readonly activeParticles: number;
  readonly drawCallsMain: number;
  readonly backingWidth: number;
  readonly backingHeight: number;
  readonly dprUsed: number;
  readonly effectiveScale: number;
  readonly drsEnabled: boolean;
}

async function compileShader(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  if (errors.length > 0) {
    throw new Error(
      `${label} failed to compile:\n` + errors.map((m) => `  ${m.lineNum}:${m.linePos} ${m.message}`).join('\n'),
    );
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

export class RacingRenderer {
  readonly gpuInfo: GpuInfo;
  readonly features: FeatureFlags;
  readonly getLastError: () => string | null;
  readonly drs: AdaptiveDRS;

  enableDepthPrepass: boolean;
  enableConeCulling: boolean;
  enableHiZ: boolean;
  enableSsr: boolean;
  enableParticles: boolean;
  enableBloom: boolean;
  enableMotionBlur: boolean;
  enableFxaa: boolean;
  debugMeshlets: boolean;

  private preset: QualityPreset;
  private scaleOverride: number | null;
  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;

  // Pipelines & layouts
  private readonly cullPipeline: GPUComputePipeline;
  private readonly cullLayout: GPUBindGroupLayout;
  private readonly shadowCullPipeline: GPUComputePipeline;
  private readonly shadowCullLayout: GPUBindGroupLayout;
  private readonly shadowPipeline: GPURenderPipeline;
  private readonly shadowLayout: GPUBindGroupLayout;
  private readonly depthPrepassPipeline: GPURenderPipeline;
  private readonly depthPrepassLayout: GPUBindGroupLayout;
  private readonly mainEqualPipeline: GPURenderPipeline;
  private readonly mainGreaterPipeline: GPURenderPipeline;
  private readonly mainLayout: GPUBindGroupLayout;
  private readonly skyPipeline: GPURenderPipeline;
  private readonly skyLayout: GPUBindGroupLayout;
  private readonly particleComputePipeline: GPUComputePipeline;
  private readonly particleComputeLayout: GPUBindGroupLayout;
  private readonly particleRenderPipeline: GPURenderPipeline;
  private readonly particleRenderLayout: GPUBindGroupLayout;
  private readonly hizInitPipeline: GPUComputePipeline;
  private readonly hizInitLayout: GPUBindGroupLayout;
  private readonly hizDownPipeline: GPUComputePipeline;
  private readonly hizDownLayout: GPUBindGroupLayout;
  private readonly ssrPipeline: GPURenderPipeline;
  private readonly ssrLayout: GPUBindGroupLayout;
  private readonly bloomBrightPipeline: GPURenderPipeline;
  private readonly bloomBlurPipeline: GPURenderPipeline;
  private readonly bloomLayout: GPUBindGroupLayout;
  private readonly postPipeline: GPURenderPipeline;
  private readonly postLayout: GPUBindGroupLayout;

  // Samplers
  private readonly linearSampler: GPUSampler;
  private readonly shadowSampler: GPUSampler;

  // Persistent GPU buffers
  private readonly frameUniformBuffer: GPUBuffer;
  private readonly lightBuffer: GPUBuffer;
  private readonly contactShadowBuffer: GPUBuffer;
  private readonly drawArgsBuffer: GPUBuffer;
  private readonly cullStatsBuffer: GPUBuffer;
  private readonly shadowUniformBuffers: [GPUBuffer, GPUBuffer];
  private readonly shadowCullUniformBuffers: [GPUBuffer, GPUBuffer];
  private readonly shadowDrawArgsBuffers: [GPUBuffer, GPUBuffer];
  private readonly particleUniformBuffer: GPUBuffer;
  private readonly particleBuffer: GPUBuffer;
  private readonly blurBrightUniformBuffer: GPUBuffer;
  private readonly blurHUniformBuffer: GPUBuffer;
  private readonly blurVUniformBuffer: GPUBuffer;
  private readonly postUniformBuffer: GPUBuffer;

  // Mega-buffer asset registry
  private nextAssetId = 1;
  private readonly assets = new Map<number, RegisteredAsset>();
  private megaDirty = true;
  private megaVertexBuffer: GPUBuffer;
  private megaDescBuffer: GPUBuffer;
  private megaMeshletVertBuffer: GPUBuffer;
  private megaMeshletTriBuffer: GPUBuffer;
  private megaMaterialBuffer: GPUBuffer;

  // Split Static/Dynamic GPU buffers (static uploaded ONCE, dynamic uploaded as small slice!)
  private instanceCapacity = 256;
  private workCapacity = 1024;
  private instanceBuffer: GPUBuffer;
  private workItemBuffer: GPUBuffer;
  private visibleMeshletBuffer: GPUBuffer;
  private shadowVisibleBuffers: [GPUBuffer, GPUBuffer];

  private uploadedStaticVersion = -1;
  private uploadedDynamicTopoVersion = -1;
  private staticInstanceCount = 0;
  private staticWorkCount = 0;
  private dynamicInstanceCount = 0;
  private totalWorkCount = 0;
  private dynamicStaging = new Float32Array(256 * INSTANCE_STRIDE_FLOATS);

  // Render target textures
  private depthTexture!: GPUTexture;
  private depthView!: GPUTextureView;
  private hdrTexture!: GPUTexture;
  private hdrView!: GPUTextureView;
  private ssrTexture!: GPUTexture;
  private ssrView!: GPUTextureView;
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

  // Bind groups
  private bindGroupsDirty = true;
  private cullBindGroup!: GPUBindGroup;
  private shadowCullBindGroups!: [GPUBindGroup, GPUBindGroup];
  private shadowBindGroups!: [GPUBindGroup, GPUBindGroup];
  private depthPrepassBindGroup!: GPUBindGroup;
  private mainBindGroup!: GPUBindGroup;
  private skyBindGroup!: GPUBindGroup;
  private particleComputeBindGroup!: GPUBindGroup;
  private particleRenderBindGroup!: GPUBindGroup;
  private ssrBindGroup!: GPUBindGroup;
  private bloomBrightBindGroup!: GPUBindGroup;
  private bloomHBindGroup!: GPUBindGroup;
  private bloomVBindGroup!: GPUBindGroup;
  private postBindGroup!: GPUBindGroup;

  // Profiler & scratch typed arrays (zero per-frame heap allocation)
  private readonly profiler: MeshletProfiler;
  private readonly frameBytes = new ArrayBuffer(FRAME_UNIFORM_BYTES);
  private readonly frameF32 = new Float32Array(this.frameBytes);
  private readonly frameU32 = new Uint32Array(this.frameBytes);
  private readonly lightStaging = new Float32Array(MAX_DYNAMIC_LIGHTS * LIGHT_STRIDE_FLOATS);
  private readonly contactShadowStaging = new Float32Array(MAX_CONTACT_SHADOWS * CONTACT_SHADOW_STRIDE_FLOATS);
  private readonly particleBytes = new ArrayBuffer(PARTICLE_UNIFORM_BYTES);
  private readonly particleF32 = new Float32Array(this.particleBytes);
  private readonly particleU32 = new Uint32Array(this.particleBytes);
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

  private frameIndex = 0;
  private lastTimeSec = 0;
  private dprUsed = 1;
  private effectiveScale = 1;
  private cpuEma: number | null = null;
  private lastActiveLights = 0;
  private lastActiveParticles = 0;
  private destroyed = false;

  static async create(canvas: HTMLCanvasElement, options: RacingRendererOptions = {}): Promise<RacingRenderer> {
    const gpu = await initWebGPU(canvas);
    const { device } = gpu;

    const [
      hizMod,
      cullMod,
      shadowCullMod,
      shadowMod,
      depthMod,
      mainMod,
      skyMod,
      partMod,
      ssrMod,
      bloomMod,
      postMod,
    ] = await Promise.all([
      compileShader(device, 'hiz.wgsl', hizWgsl),
      compileShader(device, 'meshlet_cull.wgsl', meshletCullWgsl),
      compileShader(device, 'shadow_cull.wgsl', shadowCullWgsl),
      compileShader(device, 'shadow.wgsl', shadowWgsl),
      compileShader(device, 'depth_prepass.wgsl', depthPrepassWgsl),
      compileShader(device, 'meshlet_pbr.wgsl', meshletPbrWgsl),
      compileShader(device, 'sky.wgsl', skyWgsl),
      compileShader(device, 'particles.wgsl', particlesWgsl),
      compileShader(device, 'ssr.wgsl', ssrWgsl),
      compileShader(device, 'bloom.wgsl', bloomWgsl),
      compileShader(device, 'post.wgsl', postWgsl),
    ]);

    const cullLayout = device.createBindGroupLayout({
      label: 'racing-cull-bgl',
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
      label: 'racing-shadow-cull-bgl',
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
      label: 'racing-shadow-render-bgl',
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

    const depthPrepassLayout = device.createBindGroupLayout({
      label: 'racing-depth-prepass-bgl',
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
      label: 'racing-pbr-bgl',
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
        { binding: 11, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });

    const skyLayout = device.createBindGroupLayout({
      label: 'racing-sky-bgl',
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });

    const particleComputeLayout = device.createBindGroupLayout({
      label: 'racing-particles-cs-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });

    const particleRenderLayout = device.createBindGroupLayout({
      label: 'racing-particles-vs-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    const hizInitLayout = device.createBindGroupLayout({
      label: 'racing-hiz-init-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
      ],
    });

    const hizDownLayout = device.createBindGroupLayout({
      label: 'racing-hiz-down-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
      ],
    });

    const ssrLayout = device.createBindGroupLayout({
      label: 'racing-ssr-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const bloomLayout = device.createBindGroupLayout({
      label: 'racing-bloom-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const postLayout = device.createBindGroupLayout({
      label: 'racing-post-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const mainPL = device.createPipelineLayout({ label: 'racing-pbr-pl', bindGroupLayouts: [mainLayout] });

    const [
      cullPipeline,
      shadowCullPipeline,
      shadowPipeline,
      depthPrepassPipeline,
      mainEqualPipeline,
      mainGreaterPipeline,
      skyPipeline,
      particleComputePipeline,
      particleRenderPipeline,
      hizInitPipeline,
      hizDownPipeline,
      ssrPipeline,
      bloomBrightPipeline,
      bloomBlurPipeline,
      postPipeline,
    ] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'racing-cull-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-cull-pl', bindGroupLayouts: [cullLayout] }),
        compute: { module: cullMod, entryPoint: 'cull_main' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-shadow-cull-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-shadow-cull-pl', bindGroupLayouts: [shadowCullLayout] }),
        compute: { module: shadowCullMod, entryPoint: 'cull_shadow' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-shadow-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-shadow-pl', bindGroupLayouts: [shadowLayout] }),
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
        label: 'racing-depth-prepass-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-depth-prepass-pl', bindGroupLayouts: [depthPrepassLayout] }),
        vertex: { module: depthMod, entryPoint: 'vs_depth' },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-pbr-equal-pipeline',
        layout: mainPL,
        vertex: { module: mainMod, entryPoint: 'vs_main' },
        fragment: { module: mainMod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-pbr-greater-pipeline',
        layout: mainPL,
        vertex: { module: mainMod, entryPoint: 'vs_main' },
        fragment: { module: mainMod, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-sky-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-sky-pl', bindGroupLayouts: [skyLayout] }),
        vertex: { module: skyMod, entryPoint: 'vs_sky' },
        fragment: { module: skyMod, entryPoint: 'fs_sky', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-particles-cs-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-particles-cs-pl', bindGroupLayouts: [particleComputeLayout] }),
        compute: { module: partMod, entryPoint: 'cs_particles' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-particles-render-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-particles-vs-pl', bindGroupLayouts: [particleRenderLayout] }),
        vertex: { module: partMod, entryPoint: 'vs_particles' },
        fragment: {
          module: partMod,
          entryPoint: 'fs_particles',
          targets: [
            {
              format: 'rgba16float',
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-hiz-init-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-hiz-init-pl', bindGroupLayouts: [hizInitLayout] }),
        compute: { module: hizMod, entryPoint: 'init_from_depth' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-hiz-down-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-hiz-down-pl', bindGroupLayouts: [hizDownLayout] }),
        compute: { module: hizMod, entryPoint: 'downsample_hiz' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-ssr-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-ssr-pl', bindGroupLayouts: [ssrLayout] }),
        vertex: { module: ssrMod, entryPoint: 'vs_ssr' },
        fragment: { module: ssrMod, entryPoint: 'fs_ssr', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-bloom-bright-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-bloom-bright-pl', bindGroupLayouts: [bloomLayout] }),
        vertex: { module: bloomMod, entryPoint: 'vs_fullscreen' },
        fragment: { module: bloomMod, entryPoint: 'fs_bright', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-bloom-blur-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-bloom-blur-pl', bindGroupLayouts: [bloomLayout] }),
        vertex: { module: bloomMod, entryPoint: 'vs_fullscreen' },
        fragment: { module: bloomMod, entryPoint: 'fs_blur', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-post-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-post-pl', bindGroupLayouts: [postLayout] }),
        vertex: { module: postMod, entryPoint: 'vs_post' },
        fragment: { module: postMod, entryPoint: 'fs_post', targets: [{ format: gpu.format }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
    ]);

    return new RacingRenderer(canvas, gpu, options, {
      cullPipeline,
      cullLayout,
      shadowCullPipeline,
      shadowCullLayout,
      shadowPipeline,
      shadowLayout,
      depthPrepassPipeline,
      depthPrepassLayout,
      mainEqualPipeline,
      mainGreaterPipeline,
      mainLayout,
      skyPipeline,
      skyLayout,
      particleComputePipeline,
      particleComputeLayout,
      particleRenderPipeline,
      particleRenderLayout,
      hizInitPipeline,
      hizInitLayout,
      hizDownPipeline,
      hizDownLayout,
      ssrPipeline,
      ssrLayout,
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
    options: RacingRendererOptions,
    pipes: {
      cullPipeline: GPUComputePipeline;
      cullLayout: GPUBindGroupLayout;
      shadowCullPipeline: GPUComputePipeline;
      shadowCullLayout: GPUBindGroupLayout;
      shadowPipeline: GPURenderPipeline;
      shadowLayout: GPUBindGroupLayout;
      depthPrepassPipeline: GPURenderPipeline;
      depthPrepassLayout: GPUBindGroupLayout;
      mainEqualPipeline: GPURenderPipeline;
      mainGreaterPipeline: GPURenderPipeline;
      mainLayout: GPUBindGroupLayout;
      skyPipeline: GPURenderPipeline;
      skyLayout: GPUBindGroupLayout;
      particleComputePipeline: GPUComputePipeline;
      particleComputeLayout: GPUBindGroupLayout;
      particleRenderPipeline: GPURenderPipeline;
      particleRenderLayout: GPUBindGroupLayout;
      hizInitPipeline: GPUComputePipeline;
      hizInitLayout: GPUBindGroupLayout;
      hizDownPipeline: GPUComputePipeline;
      hizDownLayout: GPUBindGroupLayout;
      ssrPipeline: GPURenderPipeline;
      ssrLayout: GPUBindGroupLayout;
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
    this.gpuInfo = gpu.gpuInfo;
    this.features = gpu.features;
    this.getLastError = gpu.getLastError;

    this.preset = resolvePreset(options.preset, 'high');
    this.scaleOverride = options.scale !== undefined ? clamp(options.scale, 0.25, 1.0) : null;
    this.drs = new AdaptiveDRS({
      targetFps: options.targetFps ?? 55,
      minScale: this.preset.drsMinScale,
      maxScale: this.preset.renderScale,
    });
    this.drs.enabled = options.enableDrs ?? false;

    this.enableDepthPrepass = options.enableDepthPrepass ?? this.preset.depthPrepass;
    this.enableConeCulling = options.enableConeCulling ?? true;
    this.enableHiZ = options.enableHiZ ?? this.preset.hizOcclusion;
    this.enableSsr = options.enableSsr ?? this.preset.ssrReflections;
    this.enableParticles = options.enableParticles ?? this.preset.gpuParticles;
    this.enableBloom = options.enableBloom ?? this.preset.bloom;
    this.enableMotionBlur = options.enableMotionBlur ?? this.preset.motionBlur;
    this.enableFxaa = options.enableFxaa ?? this.preset.fxaa;
    this.debugMeshlets = options.debugMeshlets ?? false;

    this.cullPipeline = pipes.cullPipeline;
    this.cullLayout = pipes.cullLayout;
    this.shadowCullPipeline = pipes.shadowCullPipeline;
    this.shadowCullLayout = pipes.shadowCullLayout;
    this.shadowPipeline = pipes.shadowPipeline;
    this.shadowLayout = pipes.shadowLayout;
    this.depthPrepassPipeline = pipes.depthPrepassPipeline;
    this.depthPrepassLayout = pipes.depthPrepassLayout;
    this.mainEqualPipeline = pipes.mainEqualPipeline;
    this.mainGreaterPipeline = pipes.mainGreaterPipeline;
    this.mainLayout = pipes.mainLayout;
    this.skyPipeline = pipes.skyPipeline;
    this.skyLayout = pipes.skyLayout;
    this.particleComputePipeline = pipes.particleComputePipeline;
    this.particleComputeLayout = pipes.particleComputeLayout;
    this.particleRenderPipeline = pipes.particleRenderPipeline;
    this.particleRenderLayout = pipes.particleRenderLayout;
    this.hizInitPipeline = pipes.hizInitPipeline;
    this.hizInitLayout = pipes.hizInitLayout;
    this.hizDownPipeline = pipes.hizDownPipeline;
    this.hizDownLayout = pipes.hizDownLayout;
    this.ssrPipeline = pipes.ssrPipeline;
    this.ssrLayout = pipes.ssrLayout;
    this.bloomBrightPipeline = pipes.bloomBrightPipeline;
    this.bloomBlurPipeline = pipes.bloomBlurPipeline;
    this.bloomLayout = pipes.bloomLayout;
    this.postPipeline = pipes.postPipeline;
    this.postLayout = pipes.postLayout;

    const d = this.device;
    this.linearSampler = d.createSampler({
      label: 'racing-linear-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.shadowSampler = d.createSampler({
      label: 'racing-shadow-pcf-sampler',
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    this.frameUniformBuffer = d.createBuffer({
      label: 'racing-frame-uniforms',
      size: FRAME_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.lightBuffer = d.createBuffer({
      label: 'racing-dynamic-lights',
      size: MAX_DYNAMIC_LIGHTS * LIGHT_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.contactShadowBuffer = d.createBuffer({
      label: 'racing-contact-shadows',
      size: MAX_CONTACT_SHADOWS * CONTACT_SHADOW_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.drawArgsBuffer = d.createBuffer({
      label: 'racing-draw-indirect-args',
      size: 16,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    d.queue.writeBuffer(this.drawArgsBuffer, 0, new Uint32Array([MESHLET_DRAW_VERTICES, 0, 0, 0]));
    this.cullStatsBuffer = d.createBuffer({
      label: 'racing-cull-stats',
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    const mkShadowU = (i: number) =>
      d.createBuffer({
        label: `racing-shadow-u-c${i}`,
        size: SHADOW_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    const mkShadowCullU = (i: number) =>
      d.createBuffer({
        label: `racing-shadow-cull-u-c${i}`,
        size: SHADOW_CULL_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    const mkShadowArgs = (i: number) => {
      const b = d.createBuffer({
        label: `racing-shadow-args-c${i}`,
        size: 16,
        usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      d.queue.writeBuffer(b, 0, new Uint32Array([MESHLET_DRAW_VERTICES, 0, 0, 0]));
      return b;
    };
    this.shadowUniformBuffers = [mkShadowU(0), mkShadowU(1)];
    this.shadowCullUniformBuffers = [mkShadowCullU(0), mkShadowCullU(1)];
    this.shadowDrawArgsBuffers = [mkShadowArgs(0), mkShadowArgs(1)];

    this.particleUniformBuffer = d.createBuffer({
      label: 'racing-particle-uniforms',
      size: PARTICLE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.particleBuffer = d.createBuffer({
      label: 'racing-particle-storage',
      size: MAX_PARTICLES * PARTICLE_STRIDE_BYTES,
      usage: GPUBufferUsage.STORAGE,
    });
    this.particleComputeBindGroup = d.createBindGroup({
      label: 'racing-particles-cs-bg',
      layout: this.particleComputeLayout,
      entries: [
        { binding: 0, resource: { buffer: this.particleUniformBuffer } },
        { binding: 1, resource: { buffer: this.particleBuffer } },
      ],
    });
    this.particleRenderBindGroup = d.createBindGroup({
      label: 'racing-particles-vs-bg',
      layout: this.particleRenderLayout,
      entries: [
        { binding: 0, resource: { buffer: this.particleUniformBuffer } },
        { binding: 1, resource: { buffer: this.particleBuffer } },
      ],
    });

    this.blurBrightUniformBuffer = d.createBuffer({
      label: 'racing-bloom-bright-u',
      size: BLUR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.blurHUniformBuffer = d.createBuffer({
      label: 'racing-bloom-h-u',
      size: BLUR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.blurVUniformBuffer = d.createBuffer({
      label: 'racing-bloom-v-u',
      size: BLUR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.postUniformBuffer = d.createBuffer({
      label: 'racing-post-u',
      size: POST_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const minStorage = (label: string, size: number) =>
      d.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.megaVertexBuffer = minStorage('mega-vertices-init', MESH_VERTEX_STRIDE);
    this.megaDescBuffer = minStorage('mega-descs-init', MESHLET_DESC_STRIDE);
    this.megaMeshletVertBuffer = minStorage('mega-mverts-init', 4);
    this.megaMeshletTriBuffer = minStorage('mega-mtris-init', 4);
    this.megaMaterialBuffer = minStorage('mega-mats-init', MATERIAL_STRIDE);

    this.instanceBuffer = minStorage('racing-instances', this.instanceCapacity * INSTANCE_STRIDE_BYTES);
    this.workItemBuffer = minStorage('racing-work-items', this.workCapacity * 8);
    this.visibleMeshletBuffer = d.createBuffer({
      label: 'racing-visible-meshlets',
      size: this.workCapacity * 8,
      usage: GPUBufferUsage.STORAGE,
    });
    this.shadowVisibleBuffers = [
      d.createBuffer({ label: 'racing-shadow-vis-c0', size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
      d.createBuffer({ label: 'racing-shadow-vis-c1', size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
    ];

    this.skyBindGroup = d.createBindGroup({
      label: 'racing-sky-bg',
      layout: this.skyLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });

    this.profiler = new MeshletProfiler(d, this.drawArgsBuffer, this.cullStatsBuffer, gpu.features.timestampQuery);
    this.ensureShadowMap();
    this.resizeIfNeeded();
  }

  // ------------------------------------------------------------------------- Quality & DRS
  get currentPreset(): QualityPreset {
    return this.preset;
  }

  setPreset(name: QualityPresetName): void {
    const next = QUALITY_PRESETS[name];
    if (!next) return;
    this.preset = next;
    this.enableDepthPrepass = next.depthPrepass;
    this.enableHiZ = next.hizOcclusion;
    this.enableSsr = next.ssrReflections;
    this.enableParticles = next.gpuParticles;
    this.enableBloom = next.bloom;
    this.enableMotionBlur = next.motionBlur;
    this.enableFxaa = next.fxaa;
    this.drs.reset(next.drsMinScale, next.renderScale);
    this.ensureShadowMap();
    this.resizeIfNeeded();
  }

  invalidateHiZ(): void {
    this.hizReady = false;
  }

  // ------------------------------------------------------------------------- Mega-Buffer Asset Registry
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
    this.uploadedStaticVersion = -1;
    this.uploadedDynamicTopoVersion = -1;
    return handle;
  }

  replaceMeshletAsset(handle: MeshAssetHandle, parsed: ParsedOgMesh, label = handle.label): MeshAssetHandle {
    const updated: MeshAssetHandle = { id: handle.id, parsed, label };
    this.assets.set(handle.id, {
      handle: updated,
      meshletBase: 0,
      materialBase: 0,
      meshletCount: parsed.header.meshletCount,
    });
    this.megaDirty = true;
    this.uploadedStaticVersion = -1;
    this.uploadedDynamicTopoVersion = -1;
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

      if (h.vertexCount > 0) vertsF32.set(p.vertices, vCursor * 8);

      for (let i = 0; i < h.meshletCount; i++) {
        const src = i * 12;
        const dst = (dCursor + i) * 12;
        for (let k = 0; k < 12; k++) descsU32[dst + k] = p.meshletDescs[src + k];
        descsU32[dst + 8] = p.meshletDescs[src + 8] + mvCursor;
        descsU32[dst + 9] = p.meshletDescs[src + 9] + mtByteCursor;
      }

      for (let i = 0; i < h.meshletVerticesCount; i++) {
        mVertsU32[mvCursor + i] = p.meshletVertices[i] + vCursor;
      }
      if (h.meshletTrianglesBytes > 0) mTrisU8.set(p.meshletTriangles, mtByteCursor);

      if (h.materialCount > 0) {
        matsF32.set(p.materials, matCursor * 8);
      } else {
        const o = matCursor * 8;
        matsF32[o] = 0.8;
        matsF32[o + 1] = 0.8;
        matsF32[o + 2] = 0.8;
        matsF32[o + 3] = 1.0;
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

  // ------------------------------------------------------------------------- Static/Dynamic GPU Sync
  private syncWorldBuffers(world: RacingWorld): void {
    const needStatic = world.staticVersion !== this.uploadedStaticVersion;
    const needDynTopo = needStatic || world.dynamicTopologyVersion !== this.uploadedDynamicTopoVersion;

    if (needStatic || needDynTopo) {
      const staticCount = world.staticInstances.length;
      const dynCount = world.countDynamicInstances();
      let staticWork = 0;
      for (let i = 0; i < staticCount; i++) {
        const reg = this.assets.get(world.staticInstances[i].asset.id);
        if (reg) staticWork += reg.meshletCount;
      }
      let dynWork = 0;
      for (let i = 0; i < world.vehicles.length; i++) {
        const v = world.vehicles[i];
        const bReg = this.assets.get(v.bodyAsset.id);
        if (bReg) dynWork += bReg.meshletCount;
        if (v.wheelAsset) {
          const wReg = this.assets.get(v.wheelAsset.id);
          if (wReg) dynWork += wReg.meshletCount * v.wheelLayout.length;
        }
      }

      const grew = this.ensureCapacity(Math.max(1, staticCount + dynCount), Math.max(1, staticWork + dynWork));
      const forceStaticUpload = needStatic || grew;

      if (forceStaticUpload) {
        this.staticInstanceCount = staticCount;
        this.staticWorkCount = staticWork;
        if (staticCount > 0) {
          const staticF32 = new Float32Array(staticCount * INSTANCE_STRIDE_FLOATS);
          for (let i = 0; i < staticCount; i++) {
            const s = world.staticInstances[i];
            const e = s.matrix;
            const reg = this.assets.get(s.asset.id);
            const sx = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
            const sy = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
            const sz = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
            const o = i * INSTANCE_STRIDE_FLOATS;
            staticF32[o] = e[0];
            staticF32[o + 1] = e[1];
            staticF32[o + 2] = e[2];
            staticF32[o + 3] = 0;
            staticF32[o + 4] = e[4];
            staticF32[o + 5] = e[5];
            staticF32[o + 6] = e[6];
            staticF32[o + 7] = 0;
            staticF32[o + 8] = e[8];
            staticF32[o + 9] = e[9];
            staticF32[o + 10] = e[10];
            staticF32[o + 11] = 0;
            staticF32[o + 12] = e[12];
            staticF32[o + 13] = e[13];
            staticF32[o + 14] = e[14];
            staticF32[o + 15] = Math.sqrt(Math.max(sx, sy, sz));
            staticF32[o + 16] = s.tint[0];
            staticF32[o + 17] = s.tint[1];
            staticF32[o + 18] = s.tint[2];
            staticF32[o + 19] = s.surfaceKind;
            staticF32[o + 20] = 1.0;
            staticF32[o + 21] = s.castShadow ? 1 : 0;
            staticF32[o + 22] = s.seed;
            staticF32[o + 23] = reg ? reg.materialBase : 0;
          }
          this.device.queue.writeBuffer(this.instanceBuffer, 0, staticF32);
        }

        if (staticWork > 0) {
          const staticWorkU32 = new Uint32Array(staticWork * 2);
          let wCursor = 0;
          for (let i = 0; i < staticCount; i++) {
            const reg = this.assets.get(world.staticInstances[i].asset.id);
            if (!reg) continue;
            for (let k = 0; k < reg.meshletCount; k++) {
              staticWorkU32[wCursor * 2] = i;
              staticWorkU32[wCursor * 2 + 1] = reg.meshletBase + k;
              wCursor++;
            }
          }
          this.device.queue.writeBuffer(this.workItemBuffer, 0, staticWorkU32);
        }
        this.uploadedStaticVersion = world.staticVersion;
      }

      // Dynamic work items appended right after staticWorkCount
      this.dynamicInstanceCount = dynCount;
      this.totalWorkCount = this.staticWorkCount + dynWork;
      if (dynCount * INSTANCE_STRIDE_FLOATS > this.dynamicStaging.length) {
        this.dynamicStaging = new Float32Array(nextPow2(dynCount) * INSTANCE_STRIDE_FLOATS);
      }
      if (dynWork > 0) {
        const dynWorkU32 = new Uint32Array(dynWork * 2);
        let wCursor = 0;
        let instIdx = this.staticInstanceCount;
        for (let i = 0; i < world.vehicles.length; i++) {
          const v = world.vehicles[i];
          const bReg = this.assets.get(v.bodyAsset.id);
          if (bReg) {
            for (let k = 0; k < bReg.meshletCount; k++) {
              dynWorkU32[wCursor * 2] = instIdx;
              dynWorkU32[wCursor * 2 + 1] = bReg.meshletBase + k;
              wCursor++;
            }
          }
          instIdx++;
          if (v.wheelAsset) {
            const wReg = this.assets.get(v.wheelAsset.id);
            for (let w = 0; w < v.wheelLayout.length; w++) {
              if (wReg) {
                for (let k = 0; k < wReg.meshletCount; k++) {
                  dynWorkU32[wCursor * 2] = instIdx;
                  dynWorkU32[wCursor * 2 + 1] = wReg.meshletBase + k;
                  wCursor++;
                }
              }
              instIdx++;
            }
          }
        }
        this.device.queue.writeBuffer(this.workItemBuffer, this.staticWorkCount * 8, dynWorkU32);
      }
      this.uploadedDynamicTopoVersion = world.dynamicTopologyVersion;
    }

    // Per-frame fast path: ONLY upload the tiny dynamic vehicle slice (~2–4 KB)!
    if (this.dynamicInstanceCount > 0) {
      const written = world.packDynamicInstances(this.dynamicStaging, 0, (assetId) => {
        const reg = this.assets.get(assetId);
        return reg ? reg.materialBase : 0;
      });
      if (written > 0) {
        this.device.queue.writeBuffer(
          this.instanceBuffer,
          this.staticInstanceCount * INSTANCE_STRIDE_BYTES,
          this.dynamicStaging.buffer,
          0,
          written * INSTANCE_STRIDE_BYTES,
        );
      }
    }
  }

  private ensureCapacity(instCount: number, workCount: number): boolean {
    const d = this.device;
    let grew = false;
    if (instCount > this.instanceCapacity) {
      this.instanceCapacity = nextPow2(instCount);
      this.instanceBuffer.destroy();
      this.instanceBuffer = d.createBuffer({
        label: `racing-instances-${this.instanceCapacity}`,
        size: this.instanceCapacity * INSTANCE_STRIDE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.bindGroupsDirty = true;
      grew = true;
    }
    if (workCount > this.workCapacity) {
      this.workCapacity = nextPow2(workCount);
      this.workItemBuffer.destroy();
      this.visibleMeshletBuffer.destroy();
      this.shadowVisibleBuffers[0].destroy();
      this.shadowVisibleBuffers[1].destroy();
      this.workItemBuffer = d.createBuffer({
        label: `racing-work-items-${this.workCapacity}`,
        size: this.workCapacity * 8,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.visibleMeshletBuffer = d.createBuffer({
        label: `racing-visible-meshlets-${this.workCapacity}`,
        size: this.workCapacity * 8,
        usage: GPUBufferUsage.STORAGE,
      });
      this.shadowVisibleBuffers = [
        d.createBuffer({ label: `racing-shadow-vis-c0-${this.workCapacity}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
        d.createBuffer({ label: `racing-shadow-vis-c1-${this.workCapacity}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
      ];
      this.bindGroupsDirty = true;
      grew = true;
    }
    return grew;
  }

  // ------------------------------------------------------------------------- Render Targets & Shadow Maps
  private ensureShadowMap(): void {
    const wanted = this.preset.shadowCascades > 0 ? Math.max(256, this.preset.shadowMapSize) : 1;
    if (wanted === this.shadowCurrentSize && this.shadowTexture) return;
    this.shadowCurrentSize = wanted;
    this.shadowTexture?.destroy();
    this.shadowTexture = this.device.createTexture({
      label: `racing-csm-${wanted}`,
      size: [wanted, wanted, 2],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowArrayView = this.shadowTexture.createView({
      label: 'racing-csm-array',
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: 2,
    });
    this.shadowLayerViews = [
      this.shadowTexture.createView({ label: 'racing-csm-0', dimension: '2d', baseArrayLayer: 0, arrayLayerCount: 1 }),
      this.shadowTexture.createView({ label: 'racing-csm-1', dimension: '2d', baseArrayLayer: 1, arrayLayerCount: 1 }),
    ];
    this.bindGroupsDirty = true;
  }

  private resizeIfNeeded(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, this.preset.maxDpr);
    const scale = this.scaleOverride ?? (this.drs.enabled ? this.drs.currentScale : this.preset.renderScale);
    this.dprUsed = dpr;
    this.effectiveScale = scale;
    const k = scale * dpr;
    const w = Math.max(2, Math.floor(this.canvas.clientWidth * k));
    const h = Math.max(2, Math.floor(this.canvas.clientHeight * k));
    if (this.depthTexture && w === this.canvas.width && h === this.canvas.height) return;

    this.canvas.width = w;
    this.canvas.height = h;
    const d = this.device;

    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.ssrTexture?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();
    this.hizTexture?.destroy();
    for (const b of this.hizParamBuffers) b.destroy();
    this.hizParamBuffers = [];

    this.depthTexture = d.createTexture({
      label: 'racing-depth32f',
      size: [w, h],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.depthView = this.depthTexture.createView({ label: 'racing-depth32f-view' });

    this.hdrTexture = d.createTexture({
      label: 'racing-hdr-rgba16f',
      size: [w, h],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.hdrView = this.hdrTexture.createView({ label: 'racing-hdr-view' });

    const hw = Math.max(1, w >> 1);
    const hh = Math.max(1, h >> 1);
    this.ssrTexture = d.createTexture({
      label: 'racing-ssr-half',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.ssrView = this.ssrTexture.createView({ label: 'racing-ssr-view' });

    this.bloomTexA = d.createTexture({
      label: 'racing-bloom-a',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bloomViewA = this.bloomTexA.createView({ label: 'racing-bloom-a-view' });
    this.bloomTexB = d.createTexture({
      label: 'racing-bloom-b',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bloomViewB = this.bloomTexB.createView({ label: 'racing-bloom-b-view' });

    d.queue.writeBuffer(this.blurBrightUniformBuffer, 0, new Float32Array([1 / w, 1 / h, 1.0, 0.45]));
    d.queue.writeBuffer(this.blurHUniformBuffer, 0, new Float32Array([1 / hw, 0, 0, 0]));
    d.queue.writeBuffer(this.blurVUniformBuffer, 0, new Float32Array([0, 1 / hh, 0, 0]));

    this.hizWidth = hw;
    this.hizHeight = hh;
    this.hizMipCount = Math.max(1, Math.floor(Math.log2(Math.max(hw, hh))) + 1);
    this.hizTexture = d.createTexture({
      label: 'racing-hiz-pyramid',
      size: [hw, hh],
      mipLevelCount: this.hizMipCount,
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });
    this.hizFullView = this.hizTexture.createView({
      label: 'racing-hiz-full',
      baseMipLevel: 0,
      mipLevelCount: this.hizMipCount,
    });
    this.hizMipViews = [];
    for (let m = 0; m < this.hizMipCount; m++) {
      this.hizMipViews.push(
        this.hizTexture.createView({ label: `racing-hiz-mip-${m}`, baseMipLevel: m, mipLevelCount: 1 }),
      );
    }

    const initBuf = d.createBuffer({
      label: 'racing-hiz-p0',
      size: HIZ_PARAM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    d.queue.writeBuffer(initBuf, 0, new Uint32Array([w, h, hw, hh]));
    this.hizParamBuffers.push(initBuf);
    this.hizInitBindGroup = d.createBindGroup({
      label: 'racing-hiz-init-bg',
      layout: this.hizInitLayout,
      entries: [
        { binding: 0, resource: { buffer: initBuf } },
        { binding: 1, resource: this.depthView },
        { binding: 2, resource: this.hizMipViews[0] },
      ],
    });

    this.hizDownBindGroups = [];
    let sw = hw;
    let sh = hh;
    for (let m = 1; m < this.hizMipCount; m++) {
      const dw = Math.max(1, sw >> 1);
      const dh = Math.max(1, sh >> 1);
      const pBuf = d.createBuffer({
        label: `racing-hiz-p${m}`,
        size: HIZ_PARAM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      d.queue.writeBuffer(pBuf, 0, new Uint32Array([sw, sh, dw, dh]));
      this.hizParamBuffers.push(pBuf);
      this.hizDownBindGroups.push(
        d.createBindGroup({
          label: `racing-hiz-down-bg-${m}`,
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

    this.ssrBindGroup = d.createBindGroup({
      label: 'racing-ssr-bg',
      layout: this.ssrLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: this.hdrView },
        { binding: 2, resource: this.depthView },
        { binding: 3, resource: this.linearSampler },
      ],
    });
    this.bloomBrightBindGroup = d.createBindGroup({
      label: 'racing-bloom-bright-bg',
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurBrightUniformBuffer } },
        { binding: 1, resource: this.hdrView },
        { binding: 2, resource: this.linearSampler },
      ],
    });
    this.bloomHBindGroup = d.createBindGroup({
      label: 'racing-bloom-h-bg',
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurHUniformBuffer } },
        { binding: 1, resource: this.bloomViewA },
        { binding: 2, resource: this.linearSampler },
      ],
    });
    this.bloomVBindGroup = d.createBindGroup({
      label: 'racing-bloom-v-bg',
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.blurVUniformBuffer } },
        { binding: 1, resource: this.bloomViewB },
        { binding: 2, resource: this.linearSampler },
      ],
    });
    this.postBindGroup = d.createBindGroup({
      label: 'racing-post-bg',
      layout: this.postLayout,
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.hdrView },
        { binding: 2, resource: this.bloomViewA },
        { binding: 3, resource: this.ssrView },
        { binding: 4, resource: this.linearSampler },
      ],
    });

    this.hizReady = false;
    this.bindGroupsDirty = true;
  }

  private rebuildBindGroupsIfNeeded(): void {
    if (!this.bindGroupsDirty) return;
    this.bindGroupsDirty = false;
    const d = this.device;

    this.cullBindGroup = d.createBindGroup({
      label: 'racing-cull-bg',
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
        label: `racing-shadow-cull-bg-c${i}`,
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
        label: `racing-shadow-bg-c${i}`,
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

    this.depthPrepassBindGroup = d.createBindGroup({
      label: 'racing-depth-prepass-bg',
      layout: this.depthPrepassLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.megaVertexBuffer } },
        { binding: 3, resource: { buffer: this.megaDescBuffer } },
        { binding: 4, resource: { buffer: this.megaMeshletVertBuffer } },
        { binding: 5, resource: { buffer: this.megaMeshletTriBuffer } },
        { binding: 6, resource: { buffer: this.visibleMeshletBuffer } },
      ],
    });

    this.mainBindGroup = d.createBindGroup({
      label: 'racing-pbr-bg',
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
        { binding: 11, resource: { buffer: this.contactShadowBuffer } },
      ],
    });
  }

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
    this.shadowView.makeLookAtView(
      [focus.x + lx * 180, focus.y + ly * 180, focus.z + lz * 180],
      [focus.x, focus.y, focus.z],
      [0, 1, 0],
    );
    const ve = this.shadowView.elements;
    const texelWorld = (radius * 2) / Math.max(mapSize, 1);
    ve[12] = Math.round(ve[12] / texelWorld) * texelWorld;
    ve[13] = Math.round(ve[13] / texelWorld) * texelWorld;
    this.shadowProj.makeOrthographic(-radius, radius, -radius, radius, 1.0, 420.0);
    out.multiplyMatrices(this.shadowProj, this.shadowView);
  }

  // ------------------------------------------------------------------------- Frame Render
  render(world: RacingWorld, camera: RacingCamera, timeSec = performance.now() * 0.001): void {
    if (this.destroyed) return;
    const cpuT0 = performance.now();
    const dt = this.lastTimeSec === 0 ? 1 / 60 : clamp(timeSec - this.lastTimeSec, 0.001, 0.05);
    this.lastTimeSec = timeSec;

    if (this.drs.sample(cpuT0, this.profiler.stats.totalGpuMs)) {
      this.resizeIfNeeded();
    } else {
      this.resizeIfNeeded();
    }

    this.rebuildMegaBuffers();
    this.syncWorldBuffers(world);
    this.rebuildBindGroupsIfNeeded();

    camera.aspect = this.canvas.width / this.canvas.height;
    camera.updateMatrices();

    const queue = this.device.queue;
    const lightCount = world.packDynamicLights(this.lightStaging, this.preset.maxDynamicLights);
    this.lastActiveLights = lightCount;
    if (lightCount > 0) {
      queue.writeBuffer(this.lightBuffer, 0, this.lightStaging.buffer, 0, lightCount * LIGHT_STRIDE_FLOATS * 4);
    }

    world.packContactShadows(this.contactShadowStaging);
    queue.writeBuffer(this.contactShadowBuffer, 0, this.contactShadowStaging);

    // CSM Shadow matrices
    const atmo = world.atmosphere;
    const cascades = this.preset.shadowCascades;
    const shadowSize = this.preset.shadowMapSize;
    if (cascades >= 1) {
      this.buildCascadeMatrix(this.shadowVP0, world.shadowFocus, atmo.sunDirection, 30, shadowSize);
      this.shadowUniformF32.set(this.shadowVP0.elements, 0);
      this.shadowUniformU32[16] = 0;
      queue.writeBuffer(this.shadowUniformBuffers[0], 0, this.shadowUniformF32);
      this.shadowVP0.extractFrustumPlanes(this.shadowCullF32, 0);
      this.shadowCullU32[24] = this.totalWorkCount;
      queue.writeBuffer(this.shadowCullUniformBuffers[0], 0, this.shadowCullF32);
      queue.writeBuffer(this.shadowDrawArgsBuffers[0], 4, this.zeroOneU32);
    }
    if (cascades >= 2) {
      this.buildCascadeMatrix(this.shadowVP1, world.shadowFocus, atmo.sunDirection, 120, shadowSize);
      this.shadowUniformF32.set(this.shadowVP1.elements, 0);
      this.shadowUniformU32[16] = 1;
      queue.writeBuffer(this.shadowUniformBuffers[1], 0, this.shadowUniformF32);
      this.shadowVP1.extractFrustumPlanes(this.shadowCullF32, 0);
      this.shadowCullU32[24] = this.totalWorkCount;
      queue.writeBuffer(this.shadowCullUniformBuffers[1], 0, this.shadowCullF32);
      queue.writeBuffer(this.shadowDrawArgsBuffers[1], 4, this.zeroOneU32);
    }

    // FrameUniforms (576 bytes)
    const f = this.frameF32;
    const u = this.frameU32;
    const useHiZNow = this.enableHiZ && this.hizReady && this.frameIndex > 0;
    const flags =
      (this.enableConeCulling ? FLAG_CONE_CULL : 0) |
      (useHiZNow ? FLAG_HIZ_CULL : 0) |
      (this.debugMeshlets ? FLAG_DEBUG_MESHLETS : 0) |
      (world.wetness > 0.05 ? FLAG_WET_REFLECTIONS : 0);

    const player = world.vehicles[world.playerVehicleId];
    const playerSpeed = player ? Math.abs(player.speedMs) : 0;

    f.set(camera.viewProjectionMatrix.elements, 0);
    f.set(this.frameIndex === 0 ? camera.viewProjectionMatrix.elements : this.prevViewProj, 16);
    f.set(this.shadowVP0.elements, 32);
    f.set(this.shadowVP1.elements, 48);
    f.set(camera.frustumPlanes, 64);

    f[88] = camera.position.x;
    f[89] = camera.position.y;
    f[90] = camera.position.z;
    f[91] = camera.near;

    f[92] = this.frameIndex === 0 ? camera.position.x : this.prevCamPos[0];
    f[93] = this.frameIndex === 0 ? camera.position.y : this.prevCamPos[1];
    f[94] = this.frameIndex === 0 ? camera.position.z : this.prevCamPos[2];
    f[95] = this.preset.maxDrawDistance; // far distance cull limit

    const vm = camera.viewMatrix.elements;
    const tanHalfFov = Math.tan(((camera.fovDeg * Math.PI) / 180) * 0.5);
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

    f[108] = atmo.sunDirection[0];
    f[109] = atmo.sunDirection[1];
    f[110] = atmo.sunDirection[2];
    f[111] = atmo.sunIntensity;
    f[112] = atmo.sunColor[0];
    f[113] = atmo.sunColor[1];
    f[114] = atmo.sunColor[2];
    f[115] = world.wetness;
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
    f[127] = atmo.fogDensity;
    f[128] = atmo.fogColor[0];
    f[129] = atmo.fogColor[1];
    f[130] = atmo.fogColor[2];
    f[131] = playerSpeed;
    f[132] = this.canvas.width;
    f[133] = this.canvas.height;
    f[134] = this.hizWidth;
    f[135] = this.hizHeight;
    f[136] = 36;
    f[137] = 155;
    f[138] = shadowSize;
    f[139] = cascades;
    u[140] = this.totalWorkCount;
    u[141] = lightCount;
    u[142] = flags;
    u[143] = this.hizMipCount;

    queue.writeBuffer(this.frameUniformBuffer, 0, this.frameBytes);
    queue.writeBuffer(this.drawArgsBuffer, 4, this.zeroOneU32);
    queue.writeBuffer(this.cullStatsBuffer, 0, this.zeroFourU32);

    // GPU Particle uniforms
    const activeParticles = this.enableParticles ? Math.min(this.preset.particleCount, MAX_PARTICLES) : 0;
    this.lastActiveParticles = activeParticles;
    if (activeParticles > 0 && player) {
      const pf = this.particleF32;
      const pu = this.particleU32;
      pf.set(camera.viewProjectionMatrix.elements, 0);
      pf[16] = vm[0];
      pf[17] = vm[4];
      pf[18] = vm[8];
      pf[19] = dt;
      pf[20] = vm[1];
      pf[21] = vm[5];
      pf[22] = vm[9];
      pf[23] = timeSec;
      pf[24] = camera.position.x;
      pf[25] = camera.position.y;
      pf[26] = camera.position.z;
      pf[27] = world.rainIntensity;
      pf[28] = player.x;
      pf[29] = player.y;
      pf[30] = player.z;
      pf[31] = playerSpeed;
      pf[32] = -Math.sin(player.yaw);
      pf[33] = 0;
      pf[34] = -Math.cos(player.yaw);
      pf[35] = player.slipRatio;
      pf[36] = Math.cos(player.yaw);
      pf[37] = 0;
      pf[38] = -Math.sin(player.yaw);
      pf[39] = world.wetness;
      pu[40] = activeParticles;
      pu[41] = Math.floor(activeParticles * 0.55); // 55% tyre spray/smoke, 45% falling rain
      pu[42] = this.frameIndex >>> 0;
      pu[43] = 0;
      queue.writeBuffer(this.particleUniformBuffer, 0, this.particleBytes);
    }

    // Post-processing uniforms
    const useSsr = this.enableSsr && world.wetness >= 0.05 && !this.debugMeshlets;
    this.postF32[0] = 1 / this.canvas.width;
    this.postF32[1] = 1 / this.canvas.height;
    this.postF32[2] = atmo.exposure;
    this.postF32[3] = this.enableBloom ? this.preset.bloomIntensity : 0;
    this.postF32[4] = clamp((playerSpeed - 24) / 48, 0, 1);
    this.postU32[5] =
      (this.enableFxaa ? 1 : 0) |
      (this.enableBloom ? 2 : 0) |
      (useSsr ? 4 : 0) |
      (this.enableMotionBlur ? 8 : 0);
    queue.writeBuffer(this.postUniformBuffer, 0, this.postBytes);

    // ----------------------------------------------------------------------- Record Command Passes
    const encoder = this.device.createCommandEncoder({ label: `racing-frame-${this.frameIndex}` });
    const workgroups = Math.ceil(this.totalWorkCount / WORKGROUP_SIZE);

    // Pass 1: Compute Culling (Main + CSM Cascades) + GPU Particles Simulation
    const cullPass = encoder.beginComputePass({
      label: 'racing-cull-and-sim-pass',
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
    if (activeParticles > 0) {
      cullPass.setPipeline(this.particleComputePipeline);
      cullPass.setBindGroup(0, this.particleComputeBindGroup);
      cullPass.dispatchWorkgroups(Math.ceil(activeParticles / WORKGROUP_SIZE));
    }
    cullPass.end();

    // Pass 2: 2-Cascade CSM Shadows (depth-only indirect)
    const shadowActive = cascades >= 1 && workgroups > 0;
    if (shadowActive) {
      for (let c = 0; c < cascades; c++) {
        const sp = encoder.beginRenderPass({
          label: `racing-csm-c${c}`,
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

    // Pass 3: Reversed-Z Depth Pre-Pass (hardware depth-only -> 0% fragment overdraw in PBR!)
    const usePrepass = this.enableDepthPrepass && workgroups > 0;
    if (usePrepass) {
      const dp = encoder.beginRenderPass({
        label: 'racing-depth-prepass',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.depthView,
          depthClearValue: 0.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      dp.setPipeline(this.depthPrepassPipeline);
      dp.setBindGroup(0, this.depthPrepassBindGroup);
      dp.drawIndirect(this.drawArgsBuffer, 0);
      dp.end();
    }

    // Pass 4: HDR Main Meshlet PBR (Early-Z equal) + Sky Dome + GPU Particles
    const mainPass = encoder.beginRenderPass({
      label: 'racing-hdr-main-pass',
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
        depthClearValue: 0.0,
        depthLoadOp: usePrepass ? 'load' : 'clear',
        depthStoreOp: 'store',
      },
      timestampWrites: this.profiler.mainTimestamps,
    });
    if (workgroups > 0) {
      mainPass.setPipeline(usePrepass ? this.mainEqualPipeline : this.mainGreaterPipeline);
      mainPass.setBindGroup(0, this.mainBindGroup);
      mainPass.drawIndirect(this.drawArgsBuffer, 0);
    }
    mainPass.setPipeline(this.skyPipeline);
    mainPass.setBindGroup(0, this.skyBindGroup);
    mainPass.draw(3);

    if (activeParticles > 0 && !this.debugMeshlets) {
      mainPass.setPipeline(this.particleRenderPipeline);
      mainPass.setBindGroup(0, this.particleRenderBindGroup);
      mainPass.draw(6, activeParticles);
    }
    mainPass.end();

    // Pass 5: Hi-Z Min-Depth Pyramid (for next frame's occlusion culling)
    const hizActive = this.enableHiZ;
    if (hizActive) {
      const hp = encoder.beginComputePass({
        label: 'racing-hiz-pass',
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

    // Pass 6: Half-Res Wet-Road SSR
    if (useSsr) {
      const sp = encoder.beginRenderPass({
        label: 'racing-ssr-pass',
        colorAttachments: [
          { view: this.ssrView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      sp.setPipeline(this.ssrPipeline);
      sp.setBindGroup(0, this.ssrBindGroup);
      sp.draw(3);
      sp.end();
    }

    // Pass 7: Half-Res HDR Bloom
    if (this.enableBloom) {
      const b0 = encoder.beginRenderPass({
        label: 'racing-bloom-bright',
        colorAttachments: [
          { view: this.bloomViewA, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      b0.setPipeline(this.bloomBrightPipeline);
      b0.setBindGroup(0, this.bloomBrightBindGroup);
      b0.draw(3);
      b0.end();

      const b1 = encoder.beginRenderPass({
        label: 'racing-bloom-h',
        colorAttachments: [
          { view: this.bloomViewB, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      b1.setPipeline(this.bloomBlurPipeline);
      b1.setBindGroup(0, this.bloomHBindGroup);
      b1.draw(3);
      b1.end();

      const b2 = encoder.beginRenderPass({
        label: 'racing-bloom-v',
        colorAttachments: [
          { view: this.bloomViewA, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      b2.setPipeline(this.bloomBlurPipeline);
      b2.setBindGroup(0, this.bloomVBindGroup);
      b2.draw(3);
      b2.end();
    }

    // Pass 8: Final Composite (FXAA + Radial Motion Blur + SSR + Bloom + AgX + Dither)
    const swapView = this.context.getCurrentTexture().createView({ label: 'racing-swapchain-view' });
    const postPass = encoder.beginRenderPass({
      label: 'racing-post-pass',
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
      commands = encoder.finish({ label: `racing-cmds-${this.frameIndex}` });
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

    this.prevViewProj.set(camera.viewProjectionMatrix.elements);
    this.prevCamPos[0] = camera.position.x;
    this.prevCamPos[1] = camera.position.y;
    this.prevCamPos[2] = camera.position.z;
    this.frameIndex++;

    const cpuMs = performance.now() - cpuT0;
    this.cpuEma = this.cpuEma === null ? cpuMs : this.cpuEma + (cpuMs - this.cpuEma) * 0.12;
  }

  getStats(): RacingFrameStats {
    return {
      profiler: this.profiler.stats,
      profilerSkipped: this.profiler.skipped,
      cpuSubmitMs: this.cpuEma,
      totalWorkItems: this.totalWorkCount,
      staticInstances: this.staticInstanceCount,
      dynamicInstances: this.dynamicInstanceCount,
      activeLights: this.lastActiveLights,
      activeParticles: this.lastActiveParticles,
      drawCallsMain: 1,
      backingWidth: this.canvas.width,
      backingHeight: this.canvas.height,
      dprUsed: this.dprUsed,
      effectiveScale: this.effectiveScale,
      drsEnabled: this.drs.enabled,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.profiler.destroy();
    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.ssrTexture?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();
    this.hizTexture?.destroy();
    this.shadowTexture?.destroy();
    for (const b of this.hizParamBuffers) b.destroy();
    for (const b of [
      this.frameUniformBuffer,
      this.lightBuffer,
      this.contactShadowBuffer,
      this.drawArgsBuffer,
      this.cullStatsBuffer,
      this.shadowUniformBuffers[0],
      this.shadowUniformBuffers[1],
      this.shadowCullUniformBuffers[0],
      this.shadowCullUniformBuffers[1],
      this.shadowDrawArgsBuffers[0],
      this.shadowDrawArgsBuffers[1],
      this.particleUniformBuffer,
      this.particleBuffer,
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
