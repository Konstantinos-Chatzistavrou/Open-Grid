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
import radianceClipmapWgsl from './shaders/radiance_clipmap.wgsl?raw';
import envCubemapWgsl from './shaders/env_cubemap.wgsl?raw';
import ssgiWgsl from './shaders/ssgi.wgsl?raw';
import svgfDenoiseWgsl from './shaders/svgf_denoise.wgsl?raw';
import froxelCullWgsl from './shaders/froxel_cull.wgsl?raw';
import megaLightsWgsl from './shaders/megalights.wgsl?raw';
import volumetricFogWgsl from './shaders/volumetric_fog.wgsl?raw';
import indirectCompositeWgsl from './shaders/indirect_composite.wgsl?raw';
import transparentGlassWgsl from './shaders/transparent_glass.wgsl?raw';
import skidmarksWgsl from './shaders/skidmarks.wgsl?raw';
import bloomWgsl from './shaders/bloom.wgsl?raw';
import tsrWgsl from './shaders/tsr.wgsl?raw';
import motionBlurWgsl from './shaders/motion_blur.wgsl?raw';
import dofWgsl from './shaders/dof.wgsl?raw';
import postWgsl from './shaders/post.wgsl?raw';

import { AdaptiveDRS } from './AdaptiveDRS.ts';
import { initWebGPU, type FeatureFlags, type GpuInfo, type WebGPUContext } from './Device.ts';
import { clamp, halton23JitterNdc, Matrix4, Vector3 } from './Math.ts';
import {
  MATERIAL_STRIDE,
  MESHLET_DESC_STRIDE,
  MESHLET_LOD_META_STRIDE,
  MESH_TANGENT_STRIDE,
  MESH_VERTEX_STRIDE,
  type ParsedOgMesh,
} from './MeshletAsset.ts';
import { MeshletProfiler, type MeshletProfilerStats } from './MeshletProfiler.ts';
import { TextureArrayManager } from './TextureArrayManager.ts';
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

const FRAME_UNIFORM_BYTES = 592;
const SHADOW_UNIFORM_BYTES = 80;
const SHADOW_CULL_UNIFORM_BYTES = 112;
const PARTICLE_UNIFORM_BYTES = 176; // mat4 (64) + 6 x vec4 (96) + vec4<u32> (16)
const PARTICLE_STRIDE_BYTES = 48; // 3 x vec4<f32>
const MAX_PARTICLES = 4096;
const MAX_SKIDMARKS = 1024;
const SKIDMARK_STRIDE_FLOATS = 16; // 4 x vec4<f32> = 64 bytes
const SKIDMARK_STRIDE_BYTES = SKIDMARK_STRIDE_FLOATS * 4;
const POST_UNIFORM_BYTES = 48;
const TSR_UNIFORM_BYTES = 32;
const MOTION_BLUR_UNIFORM_BYTES = 32;
const DOF_UNIFORM_BYTES = 32;
const CLIPMAP_W = 32;
const CLIPMAP_H = 12;
const CLIPMAP_D = 32;
const CLIPMAP_UNIFORM_BYTES = 128;
const ENV_CUBE_SIZE = 256;
const ENV_CUBE_MIPS = 7;
const ENV_CUBE_UNIFORM_BYTES = 128;
const ENV_PREFILTER_UNIFORM_BYTES = 32;
const SSGI_UNIFORM_BYTES = 64;
const SVGF_UNIFORM_BYTES = 32;
const SSR_UNIFORM_BYTES = 112; // 32 B params + 64 B planarViewProj + 16 B carPosIntensity
const PLANAR_W = 400;
const PLANAR_H = 224;
const NUM_CSM_CASCADES = 4;
const SHADOW_CASCADES_UNIFORM_BYTES = 288; // 4 x mat4 (256) + splits (16) + params (16)
const FROXEL_GX = 16;
const FROXEL_GY = 9;
const FROXEL_GZ = 24;
const FROXEL_STRIDE_U32 = 32;
const FROXEL_UNIFORM_BYTES = 96;
const CLUSTER_LIGHTS_BYTES = FROXEL_GX * FROXEL_GY * FROXEL_GZ * FROXEL_STRIDE_U32 * 4;
const LOCAL_SHADOW_ATLAS_SIZE = 2048;
const LOCAL_SHADOW_MAX = 4;
const LOCAL_SHADOW_META_STRIDE = 96; // mat4 (64) + rect (16) + info (16)
const MEGALIGHT_UNIFORM_BYTES = 32;
const VOL_FOG_W = 128;
const VOL_FOG_H = 72;
const VOL_FOG_D = 48;
const VOL_FOG_UNIFORM_BYTES = 48;
const VOL_FOG_Z_NEAR = 0.5;
const VOL_FOG_Z_FAR = 220.0;
const COMPOSITE_UNIFORM_BYTES = 32;
const BLUR_UNIFORM_BYTES = 16;
const HIZ_PARAM_BYTES = 32;
const WORKGROUP_SIZE = 64;
const MAX_TRIS_PER_MESHLET = 124;
const MESHLET_DRAW_VERTICES = MAX_TRIS_PER_MESHLET * 3; // 372

const FLAG_CONE_CULL = 1;
const FLAG_HIZ_CULL = 2;
const FLAG_DEBUG_MESHLETS = 4;
const FLAG_WET_REFLECTIONS = 8;
const FLAG_TWO_PHASE_HIZ = 16;
const FLAG_LUMEN_INDIRECT = 128;
const FLAG_MEGALIGHTS = 256;
const FLAG_ENV_CUBE_DIRECT = 512;
const FLAG_LEGACY_PARITY = 1024;

function patchSubgroupsCull(source: string, useSubgroups: boolean): string {
  if (!useSubgroups) return source;
  const subgroupBlock = `
  let fSum = subgroupAdd(select(0u, 1u, frustumMiss));
  if (subgroupElect() && fSum > 0u) { atomicAdd(&ctrl.frustumCulled, fSum); }
  let cSum = subgroupAdd(select(0u, 1u, coneMiss));
  if (subgroupElect() && cSum > 0u) { atomicAdd(&ctrl.coneCulled, cSum); }
  let hSum = subgroupAdd(select(0u, 1u, hizMiss));
  if (subgroupElect() && hSum > 0u) { atomicAdd(&ctrl.hizCulled, hSum); }

  let p2Add = subgroupAdd(select(0u, 1u, isPhase2Candidate));
  let p2Off = subgroupExclusiveAdd(select(0u, 1u, isPhase2Candidate));
  var p2Base = 0u;
  if (subgroupElect() && p2Add > 0u) { p2Base = atomicAdd(&ctrl.p2CandidateCount, p2Add); }
  p2Base = subgroupBroadcastFirst(p2Base);
  if (isPhase2Candidate) { occludedCandidates[p2Base + p2Off] = item; }

  let visAdd = subgroupAdd(select(0u, 1u, isVisible));
  let visOff = subgroupExclusiveAdd(select(0u, 1u, isVisible));
  var visBase = 0u;
  if (subgroupElect() && visAdd > 0u) { visBase = atomicAdd(&ctrl.mainInstanceCount, visAdd); }
  visBase = subgroupBroadcastFirst(visBase);
  if (isVisible) { visibleMeshlets[visBase + visOff] = item; }
  let triSum = subgroupAdd(select(0u, triCount, isVisible));
  if (subgroupElect() && triSum > 0u) { atomicAdd(&ctrl.visibleTris, triSum); }`;
  return `enable subgroups;\n${source.replace(
    /\/\/ @SUBGROUPS_COMPACT_START[\s\S]*?\/\/ @SUBGROUPS_COMPACT_END/,
    subgroupBlock,
  )}`;
}

function patchF16Bloom(source: string, useF16: boolean): string {
  if (!useF16) return source;
  return `enable f16;\n${source.replace(
    'var sum = textureSampleLevel(srcTex, linearSampler, fin.uv, 0.0).rgb * 0.22702703;',
    'var sum = vec3<f16>(textureSampleLevel(srcTex, linearSampler, fin.uv, 0.0).rgb) * f16(0.22702703);',
  ).replace(
    'sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv + stepUv * 1.3846154, 0.0).rgb * 0.31621622;',
    'sum = sum + vec3<f16>(textureSampleLevel(srcTex, linearSampler, fin.uv + stepUv * 1.3846154, 0.0).rgb) * f16(0.31621622);',
  ).replace(
    'sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv - stepUv * 1.3846154, 0.0).rgb * 0.31621622;',
    'sum = sum + vec3<f16>(textureSampleLevel(srcTex, linearSampler, fin.uv - stepUv * 1.3846154, 0.0).rgb) * f16(0.31621622);',
  ).replace(
    'sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv + stepUv * 3.2307692, 0.0).rgb * 0.07027027;',
    'sum = sum + vec3<f16>(textureSampleLevel(srcTex, linearSampler, fin.uv + stepUv * 3.2307692, 0.0).rgb) * f16(0.07027027);',
  ).replace(
    'sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv - stepUv * 3.2307692, 0.0).rgb * 0.07027027;',
    'sum = sum + vec3<f16>(textureSampleLevel(srcTex, linearSampler, fin.uv - stepUv * 3.2307692, 0.0).rgb) * f16(0.07027027);',
  ).replace(
    'sum = sum + vec3<f32>(streak * tint * anam);',
    'sum = sum + vec3<f16>(streak * tint * anam);',
  ).replace(
    'return vec4<f32>(sum, 1.0);',
    'return vec4<f32>(vec3<f32>(sum), 1.0);',
  )}`;
}

interface RegisteredAsset {
  readonly handle: MeshAssetHandle;
  meshletBase: number;
  materialBase: number;
  meshletCount: number;
}

export interface RacingRendererOptions {
  preset?: QualityPresetName;
  /** 'legacy1to1' bypasses non-legacy UE 5.8 visual overrides and matches Three.js visuals 1:1. */
  parityMode?: 'ue58' | 'legacy1to1';
  scale?: number;
  enableDrs?: boolean;
  targetFps?: number;
  enableDepthPrepass?: boolean;
  enableConeCulling?: boolean;
  enableHiZ?: boolean;
  enableTsr?: boolean;
  enableSsgi?: boolean;
  enableEnvCube?: boolean;
  enableMegaLights?: boolean;
  enableVolumetricFog?: boolean;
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
  readonly renderWidth: number;
  readonly renderHeight: number;
  readonly dprUsed: number;
  readonly effectiveScale: number;
  readonly drsEnabled: boolean;
  readonly tsrEnabled: boolean;
  readonly ssgiEnabled: boolean;
  readonly envCubeEnabled: boolean;
  readonly megaLightsEnabled: boolean;
  readonly volFogEnabled: boolean;
  readonly vramUsedMb: number;
  readonly activeSkidmarks: number;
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
  enableTwoPhaseHiZ: boolean;
  enableConeCulling: boolean;
  enableHiZ: boolean;
  enableTsr: boolean;
  enableSsgi: boolean;
  enableEnvCube: boolean;
  enableMegaLights: boolean;
  enableVolumetricFog: boolean;
  enableSsr: boolean;
  enableParticles: boolean;
  enableBloom: boolean;
  enableAnamorphic = true;
  enableDof = false;
  dofFocusDistance = 11.5;
  enableMotionBlur: boolean;
  enableFxaa: boolean;
  debugMeshlets: boolean;
  debugViewMode = 0; // 0=final, 1=meshlets, 2=motion, 3=ssgi, 4=froxels, 5=cascades, 6=hiz
  parityMode: 'ue58' | 'legacy1to1';

  private preset: QualityPreset;
  private scaleOverride: number | null;
  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly hdrFormat: GPUTextureFormat;

  // Pipelines & layouts
  private readonly cullPipeline: GPUComputePipeline;
  private readonly preparePhase2Pipeline: GPUComputePipeline;
  private readonly cullPhase2Pipeline: GPUComputePipeline;
  private readonly cullLayout: GPUBindGroupLayout;
  private readonly shadowCullPipeline: GPUComputePipeline;
  private readonly shadowCullLayout: GPUBindGroupLayout;
  private readonly shadowPipeline: GPURenderPipeline;
  private readonly shadowLayout: GPUBindGroupLayout;
  private readonly depthPrepassPipeline: GPURenderPipeline;
  private readonly depthPrepassLayout: GPUBindGroupLayout;
  private readonly mainEqualPipeline: GPURenderPipeline;
  private readonly mainEqualDirectPipeline: GPURenderPipeline;
  private readonly mainGreaterPipeline: GPURenderPipeline;
  private readonly planarPipeline: GPURenderPipeline;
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
  private readonly clipmapPipeline: GPUComputePipeline;
  private readonly clipmapLayout: GPUBindGroupLayout;
  private readonly envCubeRenderPipeline: GPUComputePipeline;
  private readonly envCubeRenderLayout: GPUBindGroupLayout;
  private readonly envCubePrefilterPipeline: GPUComputePipeline;
  private readonly envCubePrefilterLayout: GPUBindGroupLayout;
  private readonly ssgiPipeline: GPUComputePipeline;
  private readonly ssgiLayout: GPUBindGroupLayout;
  private readonly svgfTemporalPipeline: GPUComputePipeline;
  private readonly svgfTemporalLayout: GPUBindGroupLayout;
  private readonly svgfAtrousPipeline: GPUComputePipeline;
  private readonly svgfAtrousLayout: GPUBindGroupLayout;
  private readonly froxelCullPipeline: GPUComputePipeline;
  private readonly froxelCullLayout: GPUBindGroupLayout;
  private readonly megaLightsPipeline: GPUComputePipeline;
  private readonly megaLightsLayout: GPUBindGroupLayout;
  private readonly volFogInjectPipeline: GPUComputePipeline;
  private readonly volFogInjectLayout: GPUBindGroupLayout;
  private readonly volFogIntegratePipeline: GPUComputePipeline;
  private readonly volFogIntegrateLayout: GPUBindGroupLayout;
  private readonly ssrPipeline: GPURenderPipeline;
  private readonly ssrLayout: GPUBindGroupLayout;
  private readonly indirectCompositePipeline: GPURenderPipeline;
  private readonly indirectCompositeLayout: GPUBindGroupLayout;
  private readonly glassPipeline: GPURenderPipeline;
  private readonly glassLayout: GPUBindGroupLayout;
  private readonly skidmarkPipeline: GPURenderPipeline;
  private readonly skidmarkLayout: GPUBindGroupLayout;
  private readonly bloomBrightPipeline: GPURenderPipeline;
  private readonly bloomBlurPipeline: GPURenderPipeline;
  private readonly bloomLayout: GPUBindGroupLayout;
  private readonly tsrPipeline: GPURenderPipeline;
  private readonly tsrLayout: GPUBindGroupLayout;
  private readonly tileMaxPipeline: GPUComputePipeline;
  private readonly tileMaxLayout: GPUBindGroupLayout;
  private readonly dofPipeline: GPURenderPipeline;
  private readonly dofLayout: GPUBindGroupLayout;
  private readonly postPipeline: GPURenderPipeline;
  private readonly postLayout: GPUBindGroupLayout;

  // Samplers
  private readonly linearSampler: GPUSampler;
  private readonly nearestSampler: GPUSampler;
  private readonly shadowSampler: GPUSampler;

  // Persistent GPU buffers
  private readonly frameUniformBuffer: GPUBuffer;
  private readonly planarFrameUniformBuffer: GPUBuffer;
  private readonly planarCullControlBuffer: GPUBuffer;
  private readonly planarTex: GPUTexture;
  private readonly planarView: GPUTextureView;
  private readonly planarDepthTex: GPUTexture;
  private readonly planarDepthView: GPUTextureView;
  private readonly planarViewMat = new Matrix4();
  private readonly planarProjMat = new Matrix4();
  private readonly planarVPMat = new Matrix4();
  private readonly planarFrustumPlanes = new Float32Array(24);
  private readonly planarFrameBytes = new ArrayBuffer(FRAME_UNIFORM_BYTES);
  private readonly planarFrameF32 = new Float32Array(this.planarFrameBytes);
  private readonly planarFrameU32 = new Uint32Array(this.planarFrameBytes);
  private planarVisibleMeshletBuffer!: GPUBuffer;
  private planarCullBindGroup!: GPUBindGroup;
  private planarMainBindGroup!: GPUBindGroup;
  private planarReady = false;
  private readonly lightBuffer: GPUBuffer;
  private readonly contactShadowBuffer: GPUBuffer;
  private readonly cullControlBuffer: GPUBuffer;
  private readonly phase2IndirectBuffer: GPUBuffer;
  private readonly cullControlInit = new Uint32Array([
    MESHLET_DRAW_VERTICES, 0, 0, 0, // offset 0: main drawArgs
    MESHLET_DRAW_VERTICES, 0, 0, 0, // offset 16: phase2 drawArgs
    0, 1, 1, 0,                     // offset 32: phase2 dispatch + candidateCount
    0, 0, 0, 0,                     // offset 48: cull stats
  ]);
  private readonly shadowUniformBuffers: GPUBuffer[];
  private readonly shadowCullUniformBuffers: GPUBuffer[];
  private readonly shadowDrawArgsBuffers: GPUBuffer[];
  private readonly shadowCascadesBuffer: GPUBuffer;
  private readonly localShadowUniformBuffers: GPUBuffer[];
  private readonly localShadowCullUniformBuffers: GPUBuffer[];
  private readonly localShadowDrawArgsBuffers: GPUBuffer[];
  private readonly localShadowMetaBuffer: GPUBuffer;
  private readonly froxelUniformBuffer: GPUBuffer;
  private readonly clusterLightsBuffer: GPUBuffer;
  private readonly megaLightUniformBuffer: GPUBuffer;
  private readonly volFogUniformBuffer: GPUBuffer;
  private readonly particleUniformBuffer: GPUBuffer;
  private readonly particleBuffer: GPUBuffer;
  private readonly skidmarkBuffer: GPUBuffer;
  private readonly skidmarkStaging = new Float32Array(MAX_SKIDMARKS * SKIDMARK_STRIDE_FLOATS);
  private skidCursor = 0;
  private skidActiveCount = 0;
  private readonly prevRearTirePos = new Map<number, [number, number, number, number, number, number]>();
  private readonly textureArrays: TextureArrayManager;
  private readonly blurBrightUniformBuffer: GPUBuffer;
  private readonly blurHUniformBuffer: GPUBuffer;
  private readonly blurVUniformBuffer: GPUBuffer;
  private readonly clipmapUniformBuffer: GPUBuffer;
  private readonly envCubeUniformBuffer: GPUBuffer;
  private readonly envPrefilterUniformBuffers: GPUBuffer[];
  private readonly ssgiUniformBuffer: GPUBuffer;
  private readonly svgfTemporalUniformBuffer: GPUBuffer;
  private readonly svgfAtrousUniformBuffers: [GPUBuffer, GPUBuffer, GPUBuffer, GPUBuffer]; // steps: 1, 2, 4, 3(ultra)
  private readonly ssrUniformBuffer: GPUBuffer;
  private readonly compositeUniformBuffer: GPUBuffer;
  private readonly tsrUniformBuffer: GPUBuffer;
  private readonly motionBlurUniformBuffer: GPUBuffer;
  private readonly dofUniformBuffer: GPUBuffer;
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
  private megaLodMetaBuffer: GPUBuffer;
  private megaTangentBuffer: GPUBuffer;

  // Split Static/Dynamic GPU buffers (static uploaded ONCE, dynamic uploaded as small slice!)
  private instanceCapacity = 256;
  private workCapacity = 1024;
  private instanceBuffer: GPUBuffer;
  private prevInstanceBuffer: GPUBuffer;
  private workItemBuffer: GPUBuffer;
  private visibleMeshletBuffer: GPUBuffer;
  private occludedCandidateBuffer: GPUBuffer;
  private phase2VisibleBuffer: GPUBuffer;
  private shadowVisibleBuffers: GPUBuffer[];
  private localShadowVisibleBuffers: GPUBuffer[];
  private prevInstancesSynced = false;

  private uploadedStaticVersion = -1;
  private uploadedDynamicTopoVersion = -1;
  private staticInstanceCount = 0;
  private staticWorkCount = 0;
  private dynamicInstanceCount = 0;
  private totalWorkCount = 0;
  private dynamicStaging = new Float32Array(256 * INSTANCE_STRIDE_FLOATS);

  // Render target textures (internal render res + display res)
  private renderWidth = 2;
  private renderHeight = 2;
  private depthTexture!: GPUTexture;
  private depthView!: GPUTextureView;
  private hdrTexture!: GPUTexture;
  private hdrView!: GPUTextureView;
  private hdrCompositeTexture!: GPUTexture;
  private hdrCompositeView!: GPUTextureView;
  private prevHdrTexture!: GPUTexture;
  private prevHdrView!: GPUTextureView;
  private velocityTexture!: GPUTexture;
  private velocityView!: GPUTextureView;
  private normalRoughTexture!: GPUTexture;
  private normalRoughView!: GPUTextureView;
  private albedoMetalTexture!: GPUTexture;
  private albedoMetalView!: GPUTextureView;
  private reactiveTexture!: GPUTexture;
  private reactiveView!: GPUTextureView;
  private readonly clipmapTexture: GPUTexture;
  private readonly clipmapStorageView: GPUTextureView;
  private readonly clipmapSampleView: GPUTextureView;
  private readonly envCubeTexture: GPUTexture;
  private readonly envCubeSampleView: GPUTextureView;
  private readonly envCubeMipStorageViews: GPUTextureView[];
  private readonly envCubeMipReadCubeViews: GPUTextureView[];
  private envCubeFaceCursor = 0;
  private envCubeNeedsFullInit = true;
  private ssgiRawTexture!: GPUTexture;
  private ssgiRawView!: GPUTextureView;
  private svgfHistoryTex: [GPUTexture, GPUTexture] | null = null;
  private svgfHistoryViews!: [GPUTextureView, GPUTextureView];
  private svgfTempTexture!: GPUTexture;
  private svgfTempView!: GPUTextureView;
  private ssrHistoryTex: [GPUTexture, GPUTexture] | null = null;
  private ssrHistoryViews!: [GPUTextureView, GPUTextureView];
  private megaLightHistoryTex: [GPUTexture, GPUTexture] | null = null;
  private megaLightHistoryViews!: [GPUTextureView, GPUTextureView];
  private readonly localShadowAtlasTexture: GPUTexture;
  private readonly localShadowAtlasView: GPUTextureView;
  private readonly volFogInjectTex: [GPUTexture, GPUTexture];
  private readonly volFogInjectStorageViews: [GPUTextureView, GPUTextureView];
  private readonly volFogInjectSampleViews: [GPUTextureView, GPUTextureView];
  private readonly volFogAccumTex: GPUTexture;
  private readonly volFogAccumStorageView: GPUTextureView;
  private readonly volFogAccumSampleView: GPUTextureView;
  private lumenHistIdx = 0;
  private lumenResetPending = true;
  private halfWidth = 1;
  private halfHeight = 1;
  private tsrHistoryTex: [GPUTexture, GPUTexture] | null = null;
  private tsrHistoryViews!: [GPUTextureView, GPUTextureView];
  private tsrHistoryIdx = 0;
  private tsrResetPending = true;
  private dofTexture!: GPUTexture;
  private dofView!: GPUTextureView;
  private tileMaxBuffer!: GPUBuffer;
  private tileDimsX = 1;
  private tileDimsY = 1;
  private bloomTexA!: GPUTexture;
  private bloomViewA!: GPUTextureView;
  private bloomTexB!: GPUTexture;
  private bloomViewB!: GPUTextureView;
  private hizTexture!: GPUTexture;
  private hizFullView!: GPUTextureView;
  private hizMipViews: GPUTextureView[] = [];
  private readonly hizDummyTextures: [GPUTexture, GPUTexture, GPUTexture];
  private readonly hizDummyViews: [GPUTextureView, GPUTextureView, GPUTextureView];
  private hizParamBuffers: GPUBuffer[] = [];
  private hizInitBindGroup!: GPUBindGroup;
  private hizSpdBatches: Array<{ bg: GPUBindGroup; wgx: number; wgy: number }> = [];
  private hizWidth = 1;
  private hizHeight = 1;
  private hizMipCount = 1;
  private hizReady = false;

  // Shadow map textures (4-Cascade CSM)
  private shadowTexture!: GPUTexture;
  private shadowArrayView!: GPUTextureView;
  private shadowLayerViews!: GPUTextureView[];
  private shadowCurrentSize = -1;

  // Bind groups
  private bindGroupsDirty = true;
  private cullBindGroup!: GPUBindGroup;
  private shadowCullBindGroups!: GPUBindGroup[];
  private shadowBindGroups!: GPUBindGroup[];
  private localShadowCullBindGroups!: GPUBindGroup[];
  private localShadowBindGroups!: GPUBindGroup[];
  private depthPrepassBindGroup!: GPUBindGroup;
  private depthPrepassPhase2BindGroup!: GPUBindGroup;
  private mainBindGroup!: GPUBindGroup;
  private skyBindGroup!: GPUBindGroup;
  private particleComputeBindGroup!: GPUBindGroup;
  private particleRenderBindGroup!: GPUBindGroup;
  private readonly froxelCullBindGroup: GPUBindGroup;
  private readonly clipmapBindGroup: GPUBindGroup;
  private readonly envCubeRenderBindGroup: GPUBindGroup;
  private readonly envCubePrefilterBindGroups: GPUBindGroup[];
  private ssgiBindGroup!: GPUBindGroup;
  private svgfTemporalBindGroups!: [GPUBindGroup, GPUBindGroup];       // writes svgfTemp (3-pass Cinematic)
  private svgfTemporalDirectBindGroups!: [GPUBindGroup, GPUBindGroup]; // writes hist[w] (2-pass Ultra)
  private svgfAtrousPass1BindGroups!: [GPUBindGroup, GPUBindGroup];    // step 1: temp -> hist[write]
  private svgfAtrousPass2BindGroups!: [GPUBindGroup, GPUBindGroup];    // step 2: hist[write] -> temp
  private svgfAtrousPass3BindGroups!: [GPUBindGroup, GPUBindGroup];    // step 4: temp -> hist[write]
  private svgfAtrousUltra1BindGroups!: [GPUBindGroup, GPUBindGroup];   // step 1: hist[write] -> temp
  private svgfAtrousUltra2BindGroups!: [GPUBindGroup, GPUBindGroup];   // step 3: temp -> hist[write]
  private megaLightsBindGroups!: [GPUBindGroup, GPUBindGroup];
  private volFogInjectBindGroups!: [GPUBindGroup, GPUBindGroup];
  private readonly volFogIntegrateBindGroups: [GPUBindGroup, GPUBindGroup];
  private ssrBindGroups!: [GPUBindGroup, GPUBindGroup];
  private indirectCompositeBindGroups!: [GPUBindGroup, GPUBindGroup];
  private glassBindGroup!: GPUBindGroup;
  private readonly skidmarkBindGroup: GPUBindGroup;
  private bloomBrightBindGroups!: [GPUBindGroup, GPUBindGroup]; // 0=hdrDirect(High), 1=hdrComposite(Ultra/Cin)
  private bloomHBindGroup!: GPUBindGroup;
  private bloomVBindGroup!: GPUBindGroup;
  private tsrDirectBindGroups!: [GPUBindGroup, GPUBindGroup, GPUBindGroup, GPUBindGroup]; // High path [tsrW*2 + ssrW]
  private tsrCompositeBindGroups!: [GPUBindGroup, GPUBindGroup]; // Ultra/Cin path (reads hdrCompositeView)
  private tileMaxBindGroup!: GPUBindGroup;
  private dofBindGroups!: [GPUBindGroup, GPUBindGroup, GPUBindGroup, GPUBindGroup]; // 0=tsr0, 1=tsr1, 2=hdrDir, 3=hdrComp
  private postBindGroups!: [GPUBindGroup, GPUBindGroup, GPUBindGroup, GPUBindGroup, GPUBindGroup]; // 0=tsr0, 1=tsr1, 2=hdrDir, 3=hdrComp, 4=dof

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
  private readonly clipmapBytes = new ArrayBuffer(CLIPMAP_UNIFORM_BYTES);
  private readonly clipmapF32 = new Float32Array(this.clipmapBytes);
  private readonly clipmapU32 = new Uint32Array(this.clipmapBytes);
  private readonly envCubeBytes = new ArrayBuffer(ENV_CUBE_UNIFORM_BYTES);
  private readonly envCubeF32 = new Float32Array(this.envCubeBytes);
  private readonly envCubeU32 = new Uint32Array(this.envCubeBytes);
  private readonly envPrefilterBytes = new ArrayBuffer(ENV_PREFILTER_UNIFORM_BYTES);
  private readonly envPrefilterF32 = new Float32Array(this.envPrefilterBytes);
  private readonly envPrefilterU32 = new Uint32Array(this.envPrefilterBytes);
  private readonly ssgiBytes = new ArrayBuffer(SSGI_UNIFORM_BYTES);
  private readonly ssgiF32 = new Float32Array(this.ssgiBytes);
  private readonly ssgiU32 = new Uint32Array(this.ssgiBytes);
  private readonly svgfBytes = new ArrayBuffer(SVGF_UNIFORM_BYTES);
  private readonly svgfF32 = new Float32Array(this.svgfBytes);
  private readonly svgfU32 = new Uint32Array(this.svgfBytes);
  private readonly svgfI32 = new Int32Array(this.svgfBytes);
  private readonly ssrBytes = new ArrayBuffer(SSR_UNIFORM_BYTES);
  private readonly ssrF32 = new Float32Array(this.ssrBytes);
  private readonly ssrU32 = new Uint32Array(this.ssrBytes);
  private readonly froxelBytes = new ArrayBuffer(FROXEL_UNIFORM_BYTES);
  private readonly froxelF32 = new Float32Array(this.froxelBytes);
  private readonly froxelU32 = new Uint32Array(this.froxelBytes);
  private readonly shadowCascadesF32 = new Float32Array(SHADOW_CASCADES_UNIFORM_BYTES / 4);
  private readonly localShadowMetaBytes = new ArrayBuffer(LOCAL_SHADOW_MAX * LOCAL_SHADOW_META_STRIDE);
  private readonly localShadowMetaF32 = new Float32Array(this.localShadowMetaBytes);
  private readonly localShadowMetaU32 = new Uint32Array(this.localShadowMetaBytes);
  private readonly megaLightBytes = new ArrayBuffer(MEGALIGHT_UNIFORM_BYTES);
  private readonly megaLightF32 = new Float32Array(this.megaLightBytes);
  private readonly megaLightU32 = new Uint32Array(this.megaLightBytes);
  private readonly volFogBytes = new ArrayBuffer(VOL_FOG_UNIFORM_BYTES);
  private readonly volFogF32 = new Float32Array(this.volFogBytes);
  private readonly volFogU32 = new Uint32Array(this.volFogBytes);
  private readonly compBytes = new ArrayBuffer(COMPOSITE_UNIFORM_BYTES);
  private readonly compF32 = new Float32Array(this.compBytes);
  private readonly compU32 = new Uint32Array(this.compBytes);
  private readonly tsrBytes = new ArrayBuffer(TSR_UNIFORM_BYTES);
  private readonly tsrF32 = new Float32Array(this.tsrBytes);
  private readonly tsrU32 = new Uint32Array(this.tsrBytes);
  private readonly mbBytes = new ArrayBuffer(MOTION_BLUR_UNIFORM_BYTES);
  private readonly mbF32 = new Float32Array(this.mbBytes);
  private readonly mbU32 = new Uint32Array(this.mbBytes);
  private readonly dofBytes = new ArrayBuffer(DOF_UNIFORM_BYTES);
  private readonly dofF32 = new Float32Array(this.dofBytes);
  private readonly dofU32 = new Uint32Array(this.dofBytes);
  private readonly blurHScratch = new Float32Array(4);
  private lastAnamorphicState: boolean | null = null;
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
  private readonly shadowVPs: Matrix4[] = [new Matrix4(), new Matrix4(), new Matrix4(), new Matrix4()];
  private readonly localShadowVP = new Matrix4();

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

    const cullCode = patchSubgroupsCull(meshletCullWgsl, gpu.features.subgroups);
    const bloomCode = patchF16Bloom(bloomWgsl, gpu.features.shaderF16);

    const [
      hizMod,
      cullMod,
      shadowCullMod,
      shadowMod,
      depthMod,
      mainMod,
      skyMod,
      partMod,
      clipmapMod,
      envCubeMod,
      ssgiMod,
      svgfMod,
      froxelMod,
      megaMod,
      volFogMod,
      ssrMod,
      compositeMod,
      glassMod,
      skidMod,
      bloomMod,
      tsrMod,
      mbMod,
      dofMod,
      postMod,
    ] = await Promise.all([
      compileShader(device, 'hiz.wgsl', hizWgsl),
      compileShader(device, 'meshlet_cull.wgsl', cullCode),
      compileShader(device, 'shadow_cull.wgsl', shadowCullWgsl),
      compileShader(device, 'shadow.wgsl', shadowWgsl),
      compileShader(device, 'depth_prepass.wgsl', depthPrepassWgsl),
      compileShader(device, 'meshlet_pbr.wgsl', meshletPbrWgsl),
      compileShader(device, 'sky.wgsl', skyWgsl),
      compileShader(device, 'particles.wgsl', particlesWgsl),
      compileShader(device, 'radiance_clipmap.wgsl', radianceClipmapWgsl),
      compileShader(device, 'env_cubemap.wgsl', envCubemapWgsl),
      compileShader(device, 'ssgi.wgsl', ssgiWgsl),
      compileShader(device, 'svgf_denoise.wgsl', svgfDenoiseWgsl),
      compileShader(device, 'froxel_cull.wgsl', froxelCullWgsl),
      compileShader(device, 'megalights.wgsl', megaLightsWgsl),
      compileShader(device, 'volumetric_fog.wgsl', volumetricFogWgsl),
      compileShader(device, 'ssr.wgsl', ssrWgsl),
      compileShader(device, 'indirect_composite.wgsl', indirectCompositeWgsl),
      compileShader(device, 'transparent_glass.wgsl', transparentGlassWgsl),
      compileShader(device, 'skidmarks.wgsl', skidmarksWgsl),
      compileShader(device, 'bloom.wgsl', bloomCode),
      compileShader(device, 'tsr.wgsl', tsrWgsl),
      compileShader(device, 'motion_blur.wgsl', motionBlurWgsl),
      compileShader(device, 'dof.wgsl', dofWgsl),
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
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
        { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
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
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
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
        { binding: 7, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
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
        { binding: 12, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 13, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 14, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 15, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 16, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 17, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 18, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 19, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 20, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 21, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 22, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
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
      label: 'racing-hiz-init-spd-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'non-filtering' } },
      ],
    });

    const hizDownLayout = device.createBindGroupLayout({
      label: 'racing-hiz-down-spd-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
      ],
    });

    const clipmapLayout = device.createBindGroupLayout({
      label: 'racing-clipmap-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '3d' },
        },
      ],
    });

    const envCubeRenderLayout = device.createBindGroupLayout({
      label: 'racing-envcube-render-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d-array' },
        },
      ],
    });

    const envCubePrefilterLayout = device.createBindGroupLayout({
      label: 'racing-envcube-prefilter-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 3,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d-array' },
        },
      ],
    });

    const ssgiLayout = device.createBindGroupLayout({
      label: 'racing-ssgi-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 8,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float' },
        },
      ],
    });

    const svgfTemporalLayout = device.createBindGroupLayout({
      label: 'racing-svgf-temporal-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 7,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float' },
        },
      ],
    });

    const svgfAtrousLayout = device.createBindGroupLayout({
      label: 'racing-svgf-atrous-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        {
          binding: 4,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float' },
        },
      ],
    });

    const ssrLayout = device.createBindGroupLayout({
      label: 'racing-ssr-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });

    const froxelCullLayout = device.createBindGroupLayout({
      label: 'racing-froxel-cull-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });

    const megaLightsLayout = device.createBindGroupLayout({
      label: 'racing-megalights-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 9, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 10, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'comparison' } },
        { binding: 11, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 12,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float' },
        },
      ],
    });

    const volFogInjectLayout = device.createBindGroupLayout({
      label: 'racing-volfog-inject-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'comparison' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 8, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 9,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '3d' },
        },
      ],
    });

    const volFogIntegrateLayout = device.createBindGroupLayout({
      label: 'racing-volfog-integrate-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '3d' } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '3d' },
        },
      ],
    });

    const indirectCompositeLayout = device.createBindGroupLayout({
      label: 'racing-indirect-composite-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 11, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const glassLayout = device.createBindGroupLayout({
      label: 'racing-glass-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const skidmarkLayout = device.createBindGroupLayout({
      label: 'racing-skidmarks-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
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

    const tsrLayout = device.createBindGroupLayout({
      label: 'racing-tsr-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const tileMaxLayout = device.createBindGroupLayout({
      label: 'racing-tilemax-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });

    const dofLayout = device.createBindGroupLayout({
      label: 'racing-dof-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const postLayout = device.createBindGroupLayout({
      label: 'racing-post-fused-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const hdrFormat: GPUTextureFormat = gpu.features.rg11b10ufloatRenderable ? 'rg11b10ufloat' : 'rgba16float';
    const cullPL = device.createPipelineLayout({ label: 'racing-cull-pl', bindGroupLayouts: [cullLayout] });
    const mainPL = device.createPipelineLayout({ label: 'racing-pbr-pl', bindGroupLayouts: [mainLayout] });

    const mrtTargets: GPUColorTargetState[] = [
      { format: hdrFormat },
      { format: 'rg16float' },
      { format: 'rgba8unorm' },
      { format: 'rgba8unorm' },
      { format: 'r8unorm' },
    ];
    // High direct path skips indirect_composite -> mask out unused albedoMetal MRT (saves 4 B/px RTW bandwidth!)
    const mrtTargetsDirect: GPUColorTargetState[] = [
      { format: hdrFormat },
      { format: 'rg16float' },
      { format: 'rgba8unorm' },
      { format: 'rgba8unorm', writeMask: 0 },
      { format: 'r8unorm' },
    ];
    const particleTargets: GPUColorTargetState[] = [
      {
        format: hdrFormat,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        },
      },
      { format: 'rg16float', writeMask: 0 },
      { format: 'rgba8unorm', writeMask: 0 },
      { format: 'rgba8unorm', writeMask: 0 },
      {
        format: 'r8unorm',
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
        },
      },
    ];

    const [
      cullPipeline,
      preparePhase2Pipeline,
      cullPhase2Pipeline,
      shadowCullPipeline,
      shadowPipeline,
      depthPrepassPipeline,
      mainEqualPipeline,
      mainEqualDirectPipeline,
      mainGreaterPipeline,
      planarPipeline,
      skyPipeline,
      particleComputePipeline,
      particleRenderPipeline,
      hizInitPipeline,
      hizDownPipeline,
      clipmapPipeline,
      envCubeRenderPipeline,
      envCubePrefilterPipeline,
      ssgiPipeline,
      svgfTemporalPipeline,
      svgfAtrousPipeline,
      froxelCullPipeline,
      megaLightsPipeline,
      volFogInjectPipeline,
      volFogIntegratePipeline,
      ssrPipeline,
      indirectCompositePipeline,
      glassPipeline,
      skidmarkPipeline,
      bloomBrightPipeline,
      bloomBlurPipeline,
      tsrPipeline,
      tileMaxPipeline,
      dofPipeline,
      postPipeline,
    ] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'racing-cull-pipeline',
        layout: cullPL,
        compute: { module: cullMod, entryPoint: 'cull_main' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-prepare-phase2-pipeline',
        layout: cullPL,
        compute: { module: cullMod, entryPoint: 'prepare_phase2' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-cull-phase2-pipeline',
        layout: cullPL,
        compute: { module: cullMod, entryPoint: 'cull_phase2' },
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
        fragment: { module: mainMod, entryPoint: 'fs_main_earlyz', targets: mrtTargets },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-pbr-equal-direct-pipeline',
        layout: mainPL,
        vertex: { module: mainMod, entryPoint: 'vs_main' },
        fragment: { module: mainMod, entryPoint: 'fs_main_earlyz', targets: mrtTargetsDirect },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-pbr-greater-pipeline',
        layout: mainPL,
        vertex: { module: mainMod, entryPoint: 'vs_main' },
        fragment: { module: mainMod, entryPoint: 'fs_main', targets: mrtTargets },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-planar-reflection-pipeline',
        layout: mainPL,
        vertex: { module: mainMod, entryPoint: 'vs_main' },
        fragment: { module: mainMod, entryPoint: 'fs_planar', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-sky-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-sky-pl', bindGroupLayouts: [skyLayout] }),
        vertex: { module: skyMod, entryPoint: 'vs_sky' },
        fragment: { module: skyMod, entryPoint: 'fs_sky', targets: mrtTargets },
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
          targets: particleTargets,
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
        label: 'racing-hiz-down-spd-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-hiz-down-pl', bindGroupLayouts: [hizDownLayout] }),
        compute: { module: hizMod, entryPoint: 'downsample_hiz_spd' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-clipmap-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-clipmap-pl', bindGroupLayouts: [clipmapLayout] }),
        compute: { module: clipmapMod, entryPoint: 'cs_update_clipmap' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-envcube-render-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-envcube-render-pl', bindGroupLayouts: [envCubeRenderLayout] }),
        compute: { module: envCubeMod, entryPoint: 'cs_render_cubemap' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-envcube-prefilter-pipeline',
        layout: device.createPipelineLayout({
          label: 'racing-envcube-prefilter-pl',
          bindGroupLayouts: [envCubePrefilterLayout],
        }),
        compute: { module: envCubeMod, entryPoint: 'cs_prefilter_cubemap' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-ssgi-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-ssgi-pl', bindGroupLayouts: [ssgiLayout] }),
        compute: { module: ssgiMod, entryPoint: 'cs_ssgi' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-svgf-temporal-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-svgf-temporal-pl', bindGroupLayouts: [svgfTemporalLayout] }),
        compute: { module: svgfMod, entryPoint: 'cs_svgf_temporal' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-svgf-atrous-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-svgf-atrous-pl', bindGroupLayouts: [svgfAtrousLayout] }),
        compute: { module: svgfMod, entryPoint: 'cs_svgf_atrous' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-froxel-cull-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-froxel-cull-pl', bindGroupLayouts: [froxelCullLayout] }),
        compute: { module: froxelMod, entryPoint: 'cs_froxel_cull' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-megalights-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-megalights-pl', bindGroupLayouts: [megaLightsLayout] }),
        compute: { module: megaMod, entryPoint: 'cs_megalights' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-volfog-inject-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-volfog-inject-pl', bindGroupLayouts: [volFogInjectLayout] }),
        compute: { module: volFogMod, entryPoint: 'cs_fog_inject' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-volfog-integrate-pipeline',
        layout: device.createPipelineLayout({
          label: 'racing-volfog-integrate-pl',
          bindGroupLayouts: [volFogIntegrateLayout],
        }),
        compute: { module: volFogMod, entryPoint: 'cs_fog_integrate' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-ssr-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-ssr-pl', bindGroupLayouts: [ssrLayout] }),
        vertex: { module: ssrMod, entryPoint: 'vs_ssr' },
        fragment: { module: ssrMod, entryPoint: 'fs_ssr', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-indirect-composite-pipeline',
        layout: device.createPipelineLayout({
          label: 'racing-indirect-composite-pl',
          bindGroupLayouts: [indirectCompositeLayout],
        }),
        vertex: { module: compositeMod, entryPoint: 'vs_composite' },
        fragment: { module: compositeMod, entryPoint: 'fs_composite', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-glass-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-glass-pl', bindGroupLayouts: [glassLayout] }),
        vertex: { module: glassMod, entryPoint: 'vs_glass' },
        fragment: {
          module: glassMod,
          entryPoint: 'fs_glass',
          targets: [
            {
              format: hdrFormat,
              blend: {
                color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-skidmarks-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-skidmarks-pl', bindGroupLayouts: [skidmarkLayout] }),
        vertex: { module: skidMod, entryPoint: 'vs_skid' },
        fragment: {
          module: skidMod,
          entryPoint: 'fs_skid',
          targets: [
            {
              format: hdrFormat,
              blend: {
                color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-bloom-bright-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-bloom-bright-pl', bindGroupLayouts: [bloomLayout] }),
        vertex: { module: bloomMod, entryPoint: 'vs_fullscreen' },
        fragment: { module: bloomMod, entryPoint: 'fs_bright', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-bloom-blur-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-bloom-blur-pl', bindGroupLayouts: [bloomLayout] }),
        vertex: { module: bloomMod, entryPoint: 'vs_fullscreen' },
        fragment: { module: bloomMod, entryPoint: 'fs_blur', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-tsr-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-tsr-pl', bindGroupLayouts: [tsrLayout] }),
        vertex: { module: tsrMod, entryPoint: 'vs_tsr' },
        fragment: { module: tsrMod, entryPoint: 'fs_tsr', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createComputePipelineAsync({
        label: 'racing-tilemax-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-tilemax-pl', bindGroupLayouts: [tileMaxLayout] }),
        compute: { module: mbMod, entryPoint: 'cs_tile_max' },
      }),
      device.createRenderPipelineAsync({
        label: 'racing-dof-pipeline',
        layout: device.createPipelineLayout({ label: 'racing-dof-pl', bindGroupLayouts: [dofLayout] }),
        vertex: { module: dofMod, entryPoint: 'vs_dof' },
        fragment: { module: dofMod, entryPoint: 'fs_dof', targets: [{ format: hdrFormat }] },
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
      hdrFormat,
      cullPipeline,
      preparePhase2Pipeline,
      cullPhase2Pipeline,
      cullLayout,
      shadowCullPipeline,
      shadowCullLayout,
      shadowPipeline,
      shadowLayout,
      depthPrepassPipeline,
      depthPrepassLayout,
      mainEqualPipeline,
      mainEqualDirectPipeline,
      mainGreaterPipeline,
      planarPipeline,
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
      clipmapPipeline,
      clipmapLayout,
      envCubeRenderPipeline,
      envCubeRenderLayout,
      envCubePrefilterPipeline,
      envCubePrefilterLayout,
      ssgiPipeline,
      ssgiLayout,
      svgfTemporalPipeline,
      svgfTemporalLayout,
      svgfAtrousPipeline,
      svgfAtrousLayout,
      froxelCullPipeline,
      froxelCullLayout,
      megaLightsPipeline,
      megaLightsLayout,
      volFogInjectPipeline,
      volFogInjectLayout,
      volFogIntegratePipeline,
      volFogIntegrateLayout,
      ssrPipeline,
      ssrLayout,
      indirectCompositePipeline,
      indirectCompositeLayout,
      glassPipeline,
      glassLayout,
      skidmarkPipeline,
      skidmarkLayout,
      bloomBrightPipeline,
      bloomBlurPipeline,
      bloomLayout,
      tsrPipeline,
      tsrLayout,
      tileMaxPipeline,
      tileMaxLayout,
      dofPipeline,
      dofLayout,
      postPipeline,
      postLayout,
    });
  }

  private constructor(
    canvas: HTMLCanvasElement,
    gpu: WebGPUContext,
    options: RacingRendererOptions,
    pipes: {
      hdrFormat: GPUTextureFormat;
      cullPipeline: GPUComputePipeline;
      preparePhase2Pipeline: GPUComputePipeline;
      cullPhase2Pipeline: GPUComputePipeline;
      cullLayout: GPUBindGroupLayout;
      shadowCullPipeline: GPUComputePipeline;
      shadowCullLayout: GPUBindGroupLayout;
      shadowPipeline: GPURenderPipeline;
      shadowLayout: GPUBindGroupLayout;
      depthPrepassPipeline: GPURenderPipeline;
      depthPrepassLayout: GPUBindGroupLayout;
      mainEqualPipeline: GPURenderPipeline;
      mainEqualDirectPipeline: GPURenderPipeline;
      mainGreaterPipeline: GPURenderPipeline;
      planarPipeline: GPURenderPipeline;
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
      clipmapPipeline: GPUComputePipeline;
      clipmapLayout: GPUBindGroupLayout;
      envCubeRenderPipeline: GPUComputePipeline;
      envCubeRenderLayout: GPUBindGroupLayout;
      envCubePrefilterPipeline: GPUComputePipeline;
      envCubePrefilterLayout: GPUBindGroupLayout;
      ssgiPipeline: GPUComputePipeline;
      ssgiLayout: GPUBindGroupLayout;
      svgfTemporalPipeline: GPUComputePipeline;
      svgfTemporalLayout: GPUBindGroupLayout;
      svgfAtrousPipeline: GPUComputePipeline;
      svgfAtrousLayout: GPUBindGroupLayout;
      froxelCullPipeline: GPUComputePipeline;
      froxelCullLayout: GPUBindGroupLayout;
      megaLightsPipeline: GPUComputePipeline;
      megaLightsLayout: GPUBindGroupLayout;
      volFogInjectPipeline: GPUComputePipeline;
      volFogInjectLayout: GPUBindGroupLayout;
      volFogIntegratePipeline: GPUComputePipeline;
      volFogIntegrateLayout: GPUBindGroupLayout;
      ssrPipeline: GPURenderPipeline;
      ssrLayout: GPUBindGroupLayout;
      indirectCompositePipeline: GPURenderPipeline;
      indirectCompositeLayout: GPUBindGroupLayout;
      glassPipeline: GPURenderPipeline;
      glassLayout: GPUBindGroupLayout;
      skidmarkPipeline: GPURenderPipeline;
      skidmarkLayout: GPUBindGroupLayout;
      bloomBrightPipeline: GPURenderPipeline;
      bloomBlurPipeline: GPURenderPipeline;
      bloomLayout: GPUBindGroupLayout;
      tsrPipeline: GPURenderPipeline;
      tsrLayout: GPUBindGroupLayout;
      tileMaxPipeline: GPUComputePipeline;
      tileMaxLayout: GPUBindGroupLayout;
      dofPipeline: GPURenderPipeline;
      dofLayout: GPUBindGroupLayout;
      postPipeline: GPURenderPipeline;
      postLayout: GPUBindGroupLayout;
    },
  ) {
    this.canvas = canvas;
    this.device = gpu.device;
    this.context = gpu.context;
    this.gpuInfo = gpu.gpuInfo;
    this.features = gpu.features;
    this.hdrFormat = pipes.hdrFormat;
    this.getLastError = gpu.getLastError;

    this.preset = resolvePreset(options.preset, 'high');
    this.parityMode = options.parityMode ?? 'ue58';
    const isLegacy = this.parityMode === 'legacy1to1';
    this.scaleOverride = options.scale !== undefined ? clamp(options.scale, 0.25, 1.0) : null;
    this.drs = new AdaptiveDRS({
      targetFps: options.targetFps ?? 55,
      minScale: this.preset.drsMinScale,
      maxScale: this.preset.renderScale,
    });
    this.drs.enabled = options.enableDrs ?? false;

    this.enableDepthPrepass = options.enableDepthPrepass ?? this.preset.depthPrepass;
    this.enableTwoPhaseHiZ = this.preset.twoPhaseHiZ;
    this.enableConeCulling = options.enableConeCulling ?? true;
    this.enableHiZ = options.enableHiZ ?? this.preset.hizOcclusion;
    this.enableTsr = options.enableTsr ?? this.preset.tsrEnabled;
    this.enableSsgi = isLegacy ? false : (options.enableSsgi ?? this.preset.ssgiEnabled);
    this.enableEnvCube = options.enableEnvCube ?? this.preset.envCubeFacesPerFrame > 0;
    this.enableMegaLights = isLegacy ? false : (options.enableMegaLights ?? this.preset.megaLightsShadows);
    this.enableVolumetricFog = isLegacy ? false : (options.enableVolumetricFog ?? this.preset.volumetricFog);
    this.enableSsr = options.enableSsr ?? this.preset.ssrReflections;
    this.enableParticles = isLegacy ? false : (options.enableParticles ?? this.preset.gpuParticles);
    this.enableBloom = options.enableBloom ?? this.preset.bloom;
    this.enableAnamorphic = !isLegacy;
    this.enableMotionBlur = isLegacy ? false : (options.enableMotionBlur ?? this.preset.motionBlur);
    this.enableFxaa = options.enableFxaa ?? this.preset.fxaa;
    this.debugMeshlets = options.debugMeshlets ?? false;

    this.cullPipeline = pipes.cullPipeline;
    this.preparePhase2Pipeline = pipes.preparePhase2Pipeline;
    this.cullPhase2Pipeline = pipes.cullPhase2Pipeline;
    this.cullLayout = pipes.cullLayout;
    this.shadowCullPipeline = pipes.shadowCullPipeline;
    this.shadowCullLayout = pipes.shadowCullLayout;
    this.shadowPipeline = pipes.shadowPipeline;
    this.shadowLayout = pipes.shadowLayout;
    this.depthPrepassPipeline = pipes.depthPrepassPipeline;
    this.depthPrepassLayout = pipes.depthPrepassLayout;
    this.mainEqualPipeline = pipes.mainEqualPipeline;
    this.mainEqualDirectPipeline = pipes.mainEqualDirectPipeline;
    this.mainGreaterPipeline = pipes.mainGreaterPipeline;
    this.planarPipeline = pipes.planarPipeline;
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
    this.clipmapPipeline = pipes.clipmapPipeline;
    this.clipmapLayout = pipes.clipmapLayout;
    this.envCubeRenderPipeline = pipes.envCubeRenderPipeline;
    this.envCubeRenderLayout = pipes.envCubeRenderLayout;
    this.envCubePrefilterPipeline = pipes.envCubePrefilterPipeline;
    this.envCubePrefilterLayout = pipes.envCubePrefilterLayout;
    this.ssgiPipeline = pipes.ssgiPipeline;
    this.ssgiLayout = pipes.ssgiLayout;
    this.svgfTemporalPipeline = pipes.svgfTemporalPipeline;
    this.svgfTemporalLayout = pipes.svgfTemporalLayout;
    this.svgfAtrousPipeline = pipes.svgfAtrousPipeline;
    this.svgfAtrousLayout = pipes.svgfAtrousLayout;
    this.froxelCullPipeline = pipes.froxelCullPipeline;
    this.froxelCullLayout = pipes.froxelCullLayout;
    this.megaLightsPipeline = pipes.megaLightsPipeline;
    this.megaLightsLayout = pipes.megaLightsLayout;
    this.volFogInjectPipeline = pipes.volFogInjectPipeline;
    this.volFogInjectLayout = pipes.volFogInjectLayout;
    this.volFogIntegratePipeline = pipes.volFogIntegratePipeline;
    this.volFogIntegrateLayout = pipes.volFogIntegrateLayout;
    this.ssrPipeline = pipes.ssrPipeline;
    this.ssrLayout = pipes.ssrLayout;
    this.indirectCompositePipeline = pipes.indirectCompositePipeline;
    this.indirectCompositeLayout = pipes.indirectCompositeLayout;
    this.glassPipeline = pipes.glassPipeline;
    this.glassLayout = pipes.glassLayout;
    this.skidmarkPipeline = pipes.skidmarkPipeline;
    this.skidmarkLayout = pipes.skidmarkLayout;
    this.bloomBrightPipeline = pipes.bloomBrightPipeline;
    this.bloomBlurPipeline = pipes.bloomBlurPipeline;
    this.bloomLayout = pipes.bloomLayout;
    this.tsrPipeline = pipes.tsrPipeline;
    this.tsrLayout = pipes.tsrLayout;
    this.tileMaxPipeline = pipes.tileMaxPipeline;
    this.tileMaxLayout = pipes.tileMaxLayout;
    this.dofPipeline = pipes.dofPipeline;
    this.dofLayout = pipes.dofLayout;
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
    this.nearestSampler = d.createSampler({
      label: 'racing-nearest-sampler',
      magFilter: 'nearest',
      minFilter: 'nearest',
      mipmapFilter: 'nearest',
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
    this.planarFrameUniformBuffer = d.createBuffer({
      label: 'racing-planar-frame-uniforms',
      size: FRAME_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.planarCullControlBuffer = d.createBuffer({
      label: 'racing-planar-cull-control',
      size: this.cullControlInit.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
    });
    d.queue.writeBuffer(this.planarCullControlBuffer, 0, this.cullControlInit);
    this.planarTex = d.createTexture({
      label: `racing-planar-refl-${PLANAR_W}x${PLANAR_H}`,
      size: [PLANAR_W, PLANAR_H],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.planarView = this.planarTex.createView({ label: 'racing-planar-refl-view' });
    this.planarDepthTex = d.createTexture({
      label: `racing-planar-depth-${PLANAR_W}x${PLANAR_H}`,
      size: [PLANAR_W, PLANAR_H],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.planarDepthView = this.planarDepthTex.createView({ label: 'racing-planar-depth-view' });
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
    this.cullControlBuffer = d.createBuffer({
      label: 'racing-cull-control',
      size: 64,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    d.queue.writeBuffer(this.cullControlBuffer, 0, this.cullControlInit);
    this.phase2IndirectBuffer = d.createBuffer({
      label: 'racing-phase2-indirect',
      size: 16,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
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
    this.shadowUniformBuffers = Array.from({ length: NUM_CSM_CASCADES }, (_, i) => mkShadowU(i));
    this.shadowCullUniformBuffers = Array.from({ length: NUM_CSM_CASCADES }, (_, i) => mkShadowCullU(i));
    this.shadowDrawArgsBuffers = Array.from({ length: NUM_CSM_CASCADES }, (_, i) => mkShadowArgs(i));
    this.shadowCascadesBuffer = d.createBuffer({
      label: 'racing-shadow-cascades-u',
      size: SHADOW_CASCADES_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.localShadowUniformBuffers = Array.from({ length: LOCAL_SHADOW_MAX }, (_, i) => mkShadowU(10 + i));
    this.localShadowCullUniformBuffers = Array.from({ length: LOCAL_SHADOW_MAX }, (_, i) => mkShadowCullU(10 + i));
    this.localShadowDrawArgsBuffers = Array.from({ length: LOCAL_SHADOW_MAX }, (_, i) => mkShadowArgs(10 + i));
    this.localShadowMetaBuffer = d.createBuffer({
      label: 'racing-local-shadow-meta',
      size: LOCAL_SHADOW_MAX * LOCAL_SHADOW_META_STRIDE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.froxelUniformBuffer = d.createBuffer({
      label: 'racing-froxel-u',
      size: FROXEL_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.clusterLightsBuffer = d.createBuffer({
      label: 'racing-cluster-lights',
      size: CLUSTER_LIGHTS_BYTES,
      usage: GPUBufferUsage.STORAGE,
    });
    this.megaLightUniformBuffer = d.createBuffer({
      label: 'racing-megalight-u',
      size: MEGALIGHT_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.volFogUniformBuffer = d.createBuffer({
      label: 'racing-volfog-u',
      size: VOL_FOG_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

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
    this.skidmarkBuffer = d.createBuffer({
      label: 'racing-skidmarks-ring',
      size: MAX_SKIDMARKS * SKIDMARK_STRIDE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.skidmarkBindGroup = d.createBindGroup({
      label: 'racing-skidmarks-bg',
      layout: this.skidmarkLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.skidmarkBuffer } },
      ],
    });
    this.textureArrays = new TextureArrayManager(d, 256);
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
    this.clipmapUniformBuffer = d.createBuffer({
      label: 'racing-clipmap-u',
      size: CLIPMAP_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.envCubeUniformBuffer = d.createBuffer({
      label: 'racing-envcube-u',
      size: ENV_CUBE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.envPrefilterUniformBuffers = [];
    for (let m = 1; m < ENV_CUBE_MIPS; m++) {
      this.envPrefilterUniformBuffers.push(
        d.createBuffer({
          label: `racing-envcube-pf-u-${m}`,
          size: ENV_PREFILTER_UNIFORM_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        }),
      );
    }
    this.ssgiUniformBuffer = d.createBuffer({
      label: 'racing-ssgi-u',
      size: SSGI_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.svgfTemporalUniformBuffer = d.createBuffer({
      label: 'racing-svgf-temporal-u',
      size: SVGF_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.svgfAtrousUniformBuffers = [
      d.createBuffer({ label: 'racing-svgf-atrous-u-1', size: SVGF_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      d.createBuffer({ label: 'racing-svgf-atrous-u-2', size: SVGF_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      d.createBuffer({ label: 'racing-svgf-atrous-u-4', size: SVGF_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      d.createBuffer({ label: 'racing-svgf-atrous-u-3', size: SVGF_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    ];
    // 3 tiny 1x1 dummy r32float storage textures for unused SPD Hi-Z mip slots (prevents storage texture aliasing)
    const mkHizDummy = (i: number) =>
      d.createTexture({
        label: `racing-hiz-dummy-${i}`,
        size: [1, 1],
        format: 'r32float',
        usage: GPUTextureUsage.STORAGE_BINDING,
      });
    this.hizDummyTextures = [mkHizDummy(0), mkHizDummy(1), mkHizDummy(2)];
    this.hizDummyViews = [
      this.hizDummyTextures[0].createView({ label: 'racing-hiz-dummy-v0' }),
      this.hizDummyTextures[1].createView({ label: 'racing-hiz-dummy-v1' }),
      this.hizDummyTextures[2].createView({ label: 'racing-hiz-dummy-v2' }),
    ];
    this.ssrUniformBuffer = d.createBuffer({
      label: 'racing-ssr-u',
      size: SSR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.compositeUniformBuffer = d.createBuffer({
      label: 'racing-composite-u',
      size: COMPOSITE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.tsrUniformBuffer = d.createBuffer({
      label: 'racing-tsr-u',
      size: TSR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.motionBlurUniformBuffer = d.createBuffer({
      label: 'racing-mb-u',
      size: MOTION_BLUR_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.dofUniformBuffer = d.createBuffer({
      label: 'racing-dof-u',
      size: DOF_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.postUniformBuffer = d.createBuffer({
      label: 'racing-post-u',
      size: POST_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const minStorage = (label: string, size: number) =>
      d.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    this.megaVertexBuffer = minStorage('mega-vertices-init', MESH_VERTEX_STRIDE);
    this.megaDescBuffer = minStorage('mega-descs-init', MESHLET_DESC_STRIDE);
    this.megaMeshletVertBuffer = minStorage('mega-mverts-init', 4);
    this.megaMeshletTriBuffer = minStorage('mega-mtris-init', 4);
    this.megaMaterialBuffer = minStorage('mega-mats-init', MATERIAL_STRIDE);
    this.megaLodMetaBuffer = minStorage('mega-lod-meta-init', MESHLET_LOD_META_STRIDE);
    this.megaTangentBuffer = minStorage('mega-tangents-init', MESH_TANGENT_STRIDE);

    this.instanceBuffer = minStorage('racing-instances', this.instanceCapacity * INSTANCE_STRIDE_BYTES);
    this.prevInstanceBuffer = minStorage('racing-prev-instances', this.instanceCapacity * INSTANCE_STRIDE_BYTES);
    this.workItemBuffer = minStorage('racing-work-items', this.workCapacity * 8);
    this.visibleMeshletBuffer = d.createBuffer({
      label: 'racing-visible-meshlets',
      size: this.workCapacity * 8,
      usage: GPUBufferUsage.STORAGE,
    });
    this.planarVisibleMeshletBuffer = d.createBuffer({
      label: 'racing-planar-visible-meshlets',
      size: this.workCapacity * 8,
      usage: GPUBufferUsage.STORAGE,
    });
    this.occludedCandidateBuffer = d.createBuffer({
      label: 'racing-occluded-candidates',
      size: this.workCapacity * 8,
      usage: GPUBufferUsage.STORAGE,
    });
    this.phase2VisibleBuffer = d.createBuffer({
      label: 'racing-phase2-visible',
      size: this.workCapacity * 8,
      usage: GPUBufferUsage.STORAGE,
    });
    this.shadowVisibleBuffers = Array.from({ length: NUM_CSM_CASCADES }, (_, i) =>
      d.createBuffer({ label: `racing-shadow-vis-c${i}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
    );
    this.localShadowVisibleBuffers = Array.from({ length: LOCAL_SHADOW_MAX }, (_, i) =>
      d.createBuffer({ label: `racing-local-shadow-vis-${i}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
    );

    this.froxelCullBindGroup = d.createBindGroup({
      label: 'racing-froxel-cull-bg',
      layout: this.froxelCullLayout,
      entries: [
        { binding: 0, resource: { buffer: this.froxelUniformBuffer } },
        { binding: 1, resource: { buffer: this.lightBuffer } },
        { binding: 2, resource: { buffer: this.clusterLightsBuffer } },
      ],
    });

    // Dynamic 2048x2048 Local Shadow Atlas (2x2 tiles of 1024^2 for MegaLights headlights)
    this.localShadowAtlasTexture = d.createTexture({
      label: 'racing-local-shadow-atlas-2048',
      size: [LOCAL_SHADOW_ATLAS_SIZE, LOCAL_SHADOW_ATLAS_SIZE],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.localShadowAtlasView = this.localShadowAtlasTexture.createView({ label: 'racing-local-shadow-atlas-view' });

    // True 3D Froxel Volumetric Fog volumes (160x90x64 rgba16float)
    const vf0 = d.createTexture({
      label: 'racing-volfog-inject-0',
      size: [VOL_FOG_W, VOL_FOG_H, VOL_FOG_D],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const vf1 = d.createTexture({
      label: 'racing-volfog-inject-1',
      size: [VOL_FOG_W, VOL_FOG_H, VOL_FOG_D],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.volFogInjectTex = [vf0, vf1];
    this.volFogInjectStorageViews = [
      vf0.createView({ label: 'racing-volfog-inj-0-st', dimension: '3d' }),
      vf1.createView({ label: 'racing-volfog-inj-1-st', dimension: '3d' }),
    ];
    this.volFogInjectSampleViews = [
      vf0.createView({ label: 'racing-volfog-inj-0-sm', dimension: '3d' }),
      vf1.createView({ label: 'racing-volfog-inj-1-sm', dimension: '3d' }),
    ];
    this.volFogAccumTex = d.createTexture({
      label: 'racing-volfog-accum-3d',
      size: [VOL_FOG_W, VOL_FOG_H, VOL_FOG_D],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.volFogAccumStorageView = this.volFogAccumTex.createView({ label: 'racing-volfog-accum-st', dimension: '3d' });
    this.volFogAccumSampleView = this.volFogAccumTex.createView({ label: 'racing-volfog-accum-sm', dimension: '3d' });
    this.volFogIntegrateBindGroups = [
      d.createBindGroup({
        label: 'racing-volfog-int-bg-0',
        layout: this.volFogIntegrateLayout,
        entries: [
          { binding: 0, resource: { buffer: this.volFogUniformBuffer } },
          { binding: 1, resource: this.volFogInjectSampleViews[0] },
          { binding: 2, resource: this.volFogAccumStorageView },
        ],
      }),
      d.createBindGroup({
        label: 'racing-volfog-int-bg-1',
        layout: this.volFogIntegrateLayout,
        entries: [
          { binding: 0, resource: { buffer: this.volFogUniformBuffer } },
          { binding: 1, resource: this.volFogInjectSampleViews[1] },
          { binding: 2, resource: this.volFogAccumStorageView },
        ],
      }),
    ];

    this.skyBindGroup = d.createBindGroup({
      label: 'racing-sky-bg',
      layout: this.skyLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });

    // Persistent Phase 3 textures: 32x12x32 3D Radiance Clipmap + 256x256x6 7-mip Dynamic Car Cubemap
    this.clipmapTexture = d.createTexture({
      label: 'racing-radiance-clipmap-3d',
      size: [CLIPMAP_W, CLIPMAP_H, CLIPMAP_D],
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.clipmapStorageView = this.clipmapTexture.createView({ label: 'racing-clipmap-storage', dimension: '3d' });
    this.clipmapSampleView = this.clipmapTexture.createView({ label: 'racing-clipmap-sample', dimension: '3d' });
    this.clipmapBindGroup = d.createBindGroup({
      label: 'racing-clipmap-bg',
      layout: this.clipmapLayout,
      entries: [
        { binding: 0, resource: { buffer: this.clipmapUniformBuffer } },
        { binding: 1, resource: { buffer: this.lightBuffer } },
        { binding: 2, resource: this.clipmapStorageView },
      ],
    });

    this.envCubeTexture = d.createTexture({
      label: 'racing-env-cubemap-256',
      size: [ENV_CUBE_SIZE, ENV_CUBE_SIZE, 6],
      mipLevelCount: ENV_CUBE_MIPS,
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.envCubeSampleView = this.envCubeTexture.createView({
      label: 'racing-env-cube-sample',
      dimension: 'cube',
      baseMipLevel: 0,
      mipLevelCount: ENV_CUBE_MIPS,
    });
    this.envCubeMipStorageViews = [];
    this.envCubeMipReadCubeViews = [];
    for (let m = 0; m < ENV_CUBE_MIPS; m++) {
      this.envCubeMipStorageViews.push(
        this.envCubeTexture.createView({
          label: `racing-env-cube-write-m${m}`,
          dimension: '2d-array',
          baseMipLevel: m,
          mipLevelCount: 1,
          baseArrayLayer: 0,
          arrayLayerCount: 6,
        }),
      );
      if (m < ENV_CUBE_MIPS - 1) {
        this.envCubeMipReadCubeViews.push(
          this.envCubeTexture.createView({
            label: `racing-env-cube-read-m${m}`,
            dimension: 'cube',
            baseMipLevel: m,
            mipLevelCount: 1,
          }),
        );
      }
    }
    this.envCubeRenderBindGroup = d.createBindGroup({
      label: 'racing-envcube-render-bg',
      layout: this.envCubeRenderLayout,
      entries: [
        { binding: 0, resource: { buffer: this.envCubeUniformBuffer } },
        { binding: 1, resource: { buffer: this.lightBuffer } },
        { binding: 2, resource: this.envCubeMipStorageViews[0] },
      ],
    });
    this.envCubePrefilterBindGroups = [];
    for (let m = 1; m < ENV_CUBE_MIPS; m++) {
      this.envCubePrefilterBindGroups.push(
        d.createBindGroup({
          label: `racing-envcube-pf-bg-m${m}`,
          layout: this.envCubePrefilterLayout,
          entries: [
            { binding: 0, resource: { buffer: this.envPrefilterUniformBuffers[m - 1] } },
            { binding: 1, resource: this.envCubeMipReadCubeViews[m - 1] },
            { binding: 2, resource: this.linearSampler },
            { binding: 3, resource: this.envCubeMipStorageViews[m] },
          ],
        }),
      );
    }

    this.profiler = new MeshletProfiler(d, this.cullControlBuffer, this.cullControlBuffer, gpu.features.timestampQuery, 48);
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
    const isLegacy = this.parityMode === 'legacy1to1';
    this.preset = next;
    this.enableDepthPrepass = next.depthPrepass;
    this.enableTwoPhaseHiZ = next.twoPhaseHiZ;
    this.enableHiZ = next.hizOcclusion;
    this.enableTsr = next.tsrEnabled;
    this.enableSsgi = isLegacy ? false : next.ssgiEnabled;
    this.enableEnvCube = next.envCubeFacesPerFrame > 0;
    this.enableMegaLights = isLegacy ? false : next.megaLightsShadows;
    this.enableVolumetricFog = isLegacy ? false : next.volumetricFog;
    this.enableSsr = next.ssrReflections;
    this.enableParticles = isLegacy ? false : next.gpuParticles;
    this.enableBloom = next.bloom;
    this.enableAnamorphic = !isLegacy;
    this.enableMotionBlur = isLegacy ? false : next.motionBlur;
    this.enableFxaa = next.fxaa;
    this.tsrResetPending = true;
    this.lumenResetPending = true;
    this.envCubeNeedsFullInit = true;
    this.drs.reset(next.drsMinScale, next.renderScale);
    this.ensureShadowMap();
    this.resizeIfNeeded();
  }

  invalidateHiZ(): void {
    this.hizReady = false;
    this.tsrResetPending = true;
    this.lumenResetPending = true;
    this.envCubeNeedsFullInit = true;
    this.prevInstancesSynced = false;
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

  /** Removes a meshlet asset from the mega-buffer registry so VRAM stays flat across car/city swaps. */
  unregisterMeshletAsset(handle: MeshAssetHandle): boolean {
    if (!this.assets.delete(handle.id)) return false;
    this.megaDirty = true;
    this.uploadedStaticVersion = -1;
    this.uploadedDynamicTopoVersion = -1;
    return true;
  }

  /** Exposes TextureArrayManager for custom PBR texture array uploads & LRU eviction. */
  get textures(): TextureArrayManager {
    return this.textureArrays;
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
    const tangentsF32 = new Float32Array(Math.max(1, totalVerts) * 4);
    const descsU32 = new Uint32Array(Math.max(1, totalMeshlets) * 12);
    const lodMetaF32 = new Float32Array(Math.max(1, totalMeshlets) * 8);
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
        if (p.tangents && p.tangents.length >= h.vertexCount * 4) {
          tangentsF32.set(p.tangents.subarray(0, h.vertexCount * 4), vCursor * 4);
        } else {
          // Synthesize orthonormal fallback tangents for v1 assets
          for (let vi = 0; vi < h.vertexCount; vi++) {
            const nx = p.vertices[vi * 8 + 4];
            const ny = p.vertices[vi * 8 + 5];
            const nz = p.vertices[vi * 8 + 6];
            const ax = Math.abs(ny) < 0.9 ? 0 : 1;
            const ay = Math.abs(ny) < 0.9 ? 1 : 0;
            const tx = ay * nz;
            const ty = -ax * nz;
            const tz = ax * ny - ay * nx;
            const tl = Math.hypot(tx, ty, tz) || 1;
            const to = (vCursor + vi) * 4;
            tangentsF32[to] = tx / tl;
            tangentsF32[to + 1] = ty / tl;
            tangentsF32[to + 2] = tz / tl;
            tangentsF32[to + 3] = 1.0;
          }
        }
      }

      for (let i = 0; i < h.meshletCount; i++) {
        const src = i * 12;
        const dst = (dCursor + i) * 12;
        for (let k = 0; k < 12; k++) descsU32[dst + k] = p.meshletDescs[src + k];
        descsU32[dst + 8] = p.meshletDescs[src + 8] + mvCursor;
        descsU32[dst + 9] = p.meshletDescs[src + 9] + mtByteCursor;
      }
      if (h.meshletCount > 0) lodMetaF32.set(p.lodMeta, dCursor * 8);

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
    this.megaLodMetaBuffer.destroy();
    this.megaTangentBuffer.destroy();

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
    this.megaLodMetaBuffer = upload('mega-lod-meta', lodMetaF32);
    this.megaTangentBuffer = upload('mega-tangents', tangentsF32);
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
      for (let i = 0; i < world.dynamicProps.length; i++) {
        const pReg = this.assets.get(world.dynamicProps[i].asset.id);
        if (pReg) dynWork += pReg.meshletCount;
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
            staticF32[o + 20] = s.emissiveBoost ?? 1.0;
            staticF32[o + 21] = s.castShadow ? 1 : 0;
            staticF32[o + 22] = s.seed;
            staticF32[o + 23] = reg ? reg.materialBase : 0;
          }
          this.device.queue.writeBuffer(this.instanceBuffer, 0, staticF32);
          this.device.queue.writeBuffer(this.prevInstanceBuffer, 0, staticF32);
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
        for (let i = 0; i < world.dynamicProps.length; i++) {
          const pReg = this.assets.get(world.dynamicProps[i].asset.id);
          if (pReg) {
            for (let k = 0; k < pReg.meshletCount; k++) {
              dynWorkU32[wCursor * 2] = instIdx;
              dynWorkU32[wCursor * 2 + 1] = pReg.meshletBase + k;
              wCursor++;
            }
          }
          instIdx++;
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
      this.prevInstanceBuffer.destroy();
      this.instanceBuffer = d.createBuffer({
        label: `racing-instances-${this.instanceCapacity}`,
        size: this.instanceCapacity * INSTANCE_STRIDE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
      this.prevInstanceBuffer = d.createBuffer({
        label: `racing-prev-instances-${this.instanceCapacity}`,
        size: this.instanceCapacity * INSTANCE_STRIDE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.prevInstancesSynced = false;
      this.bindGroupsDirty = true;
      grew = true;
    }
    if (workCount > this.workCapacity) {
      this.workCapacity = nextPow2(workCount);
      this.workItemBuffer.destroy();
      this.visibleMeshletBuffer.destroy();
      this.planarVisibleMeshletBuffer.destroy();
      this.occludedCandidateBuffer.destroy();
      this.phase2VisibleBuffer.destroy();
      for (const b of this.shadowVisibleBuffers) b.destroy();
      for (const b of this.localShadowVisibleBuffers) b.destroy();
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
      this.planarVisibleMeshletBuffer = d.createBuffer({
        label: `racing-planar-visible-meshlets-${this.workCapacity}`,
        size: this.workCapacity * 8,
        usage: GPUBufferUsage.STORAGE,
      });
      this.occludedCandidateBuffer = d.createBuffer({
        label: `racing-occluded-candidates-${this.workCapacity}`,
        size: this.workCapacity * 8,
        usage: GPUBufferUsage.STORAGE,
      });
      this.phase2VisibleBuffer = d.createBuffer({
        label: `racing-phase2-visible-${this.workCapacity}`,
        size: this.workCapacity * 8,
        usage: GPUBufferUsage.STORAGE,
      });
      this.shadowVisibleBuffers = Array.from({ length: NUM_CSM_CASCADES }, (_, i) =>
        d.createBuffer({ label: `racing-shadow-vis-c${i}-${this.workCapacity}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
      );
      this.localShadowVisibleBuffers = Array.from({ length: LOCAL_SHADOW_MAX }, (_, i) =>
        d.createBuffer({ label: `racing-local-shadow-vis-${i}-${this.workCapacity}`, size: this.workCapacity * 8, usage: GPUBufferUsage.STORAGE }),
      );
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
      label: `racing-csm4-${wanted}`,
      size: [wanted, wanted, NUM_CSM_CASCADES],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowArrayView = this.shadowTexture.createView({
      label: 'racing-csm-array',
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: NUM_CSM_CASCADES,
    });
    this.shadowLayerViews = Array.from({ length: NUM_CSM_CASCADES }, (_, c) =>
      this.shadowTexture.createView({ label: `racing-csm-${c}`, dimension: '2d', baseArrayLayer: c, arrayLayerCount: 1 }),
    );
    this.bindGroupsDirty = true;
  }

  private resizeIfNeeded(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, this.preset.maxDpr);
    const scale = this.scaleOverride ?? (this.drs.enabled ? this.drs.currentScale : this.preset.renderScale);
    this.dprUsed = dpr;
    this.effectiveScale = scale;
    const displayW = Math.max(2, Math.floor(this.canvas.clientWidth * dpr));
    const displayH = Math.max(2, Math.floor(this.canvas.clientHeight * dpr));
    // When upscaling via TSR (scale < 1.0), align internal render dimensions to 16 px so
    // half-res Hi-Z is a multiple of 8 -> fused SPD init writes mips 0..3 in ONE dispatch!
    const rawW = Math.max(2, Math.floor(displayW * scale));
    const rawH = Math.max(2, Math.floor(displayH * scale));
    const w = scale < 0.999 ? Math.max(16, Math.round(rawW / 16) * 16) : rawW;
    const h = scale < 0.999 ? Math.max(16, Math.round(rawH / 16) * 16) : rawH;
    if (
      this.depthTexture &&
      displayW === this.canvas.width &&
      displayH === this.canvas.height &&
      w === this.renderWidth &&
      h === this.renderHeight
    ) {
      return;
    }

    this.canvas.width = displayW;
    this.canvas.height = displayH;
    this.renderWidth = w;
    this.renderHeight = h;
    const d = this.device;

    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.hdrCompositeTexture?.destroy();
    this.prevHdrTexture?.destroy();
    this.velocityTexture?.destroy();
    this.normalRoughTexture?.destroy();
    this.albedoMetalTexture?.destroy();
    this.reactiveTexture?.destroy();
    this.ssgiRawTexture?.destroy();
    if (this.svgfHistoryTex) {
      this.svgfHistoryTex[0].destroy();
      this.svgfHistoryTex[1].destroy();
    }
    this.svgfTempTexture?.destroy();
    if (this.ssrHistoryTex) {
      this.ssrHistoryTex[0].destroy();
      this.ssrHistoryTex[1].destroy();
    }
    if (this.megaLightHistoryTex) {
      this.megaLightHistoryTex[0].destroy();
      this.megaLightHistoryTex[1].destroy();
    }
    if (this.tsrHistoryTex) {
      this.tsrHistoryTex[0].destroy();
      this.tsrHistoryTex[1].destroy();
    }
    this.dofTexture?.destroy();
    this.tileMaxBuffer?.destroy();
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
      label: `racing-hdr-${this.hdrFormat}`,
      size: [w, h],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.hdrView = this.hdrTexture.createView({ label: 'racing-hdr-view' });

    this.hdrCompositeTexture = d.createTexture({
      label: `racing-hdr-composite-${this.hdrFormat}`,
      size: [w, h],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.hdrCompositeView = this.hdrCompositeTexture.createView({ label: 'racing-hdr-composite-view' });

    this.prevHdrTexture = d.createTexture({
      label: `racing-prev-hdr-${this.hdrFormat}`,
      size: [w, h],
      format: this.hdrFormat,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.prevHdrView = this.prevHdrTexture.createView({ label: 'racing-prev-hdr-view' });

    this.velocityTexture = d.createTexture({
      label: 'racing-velocity-rg16f',
      size: [w, h],
      format: 'rg16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.velocityView = this.velocityTexture.createView({ label: 'racing-velocity-view' });

    this.normalRoughTexture = d.createTexture({
      label: 'racing-normal-rough-rgba8',
      size: [w, h],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.normalRoughView = this.normalRoughTexture.createView({ label: 'racing-normal-rough-view' });

    this.albedoMetalTexture = d.createTexture({
      label: 'racing-albedo-metal-rgba8',
      size: [w, h],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.albedoMetalView = this.albedoMetalTexture.createView({ label: 'racing-albedo-metal-view' });

    this.reactiveTexture = d.createTexture({
      label: 'racing-reactive-r8',
      size: [w, h],
      format: 'r8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.reactiveView = this.reactiveTexture.createView({ label: 'racing-reactive-view' });

    // Full display-res TSR ping-pong history in rg11b10ufloat (4 B/px — halves TSR + Post VRAM bandwidth!)
    const tsr0 = d.createTexture({
      label: `racing-tsr-hist-0-${this.hdrFormat}`,
      size: [displayW, displayH],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const tsr1 = d.createTexture({
      label: `racing-tsr-hist-1-${this.hdrFormat}`,
      size: [displayW, displayH],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.tsrHistoryTex = [tsr0, tsr1];
    this.tsrHistoryViews = [
      tsr0.createView({ label: 'racing-tsr-hist-0-view' }),
      tsr1.createView({ label: 'racing-tsr-hist-1-view' }),
    ];
    this.tsrResetPending = true;

    this.dofTexture = d.createTexture({
      label: `racing-dof-${this.hdrFormat}`,
      size: [displayW, displayH],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.dofView = this.dofTexture.createView({ label: 'racing-dof-view' });
    this.lastAnamorphicState = null;

    this.tileDimsX = Math.max(1, Math.ceil(w / 16));
    this.tileDimsY = Math.max(1, Math.ceil(h / 16));
    this.tileMaxBuffer = d.createBuffer({
      label: 'racing-mb-tile-max',
      size: Math.max(8, this.tileDimsX * this.tileDimsY * 8),
      usage: GPUBufferUsage.STORAGE,
    });

    const hw = Math.max(1, w >> 1);
    const hh = Math.max(1, h >> 1);
    this.halfWidth = hw;
    this.halfHeight = hh;

    // Pre-populate static À-Trous step uniforms (0..2 = Cinematic [1,2,4], 3 = Ultra step 3)
    const atrousSteps = [1, 2, 4, 3];
    for (let i = 0; i < 4; i++) {
      this.svgfF32[0] = hw;
      this.svgfF32[1] = hh;
      this.svgfF32[2] = w;
      this.svgfF32[3] = h;
      this.svgfI32[4] = atrousSteps[i];
      this.svgfU32[5] = 0;
      this.svgfF32[6] = 0.25;
      this.svgfF32[7] = 0;
      d.queue.writeBuffer(this.svgfAtrousUniformBuffers[i], 0, this.svgfBytes);
    }

    this.ssgiRawTexture = d.createTexture({
      label: 'racing-ssgi-raw-half',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.ssgiRawView = this.ssgiRawTexture.createView({ label: 'racing-ssgi-raw-view' });

    const svgf0 = d.createTexture({
      label: 'racing-svgf-hist-0',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const svgf1 = d.createTexture({
      label: 'racing-svgf-hist-1',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.svgfHistoryTex = [svgf0, svgf1];
    this.svgfHistoryViews = [
      svgf0.createView({ label: 'racing-svgf-hist-0-view' }),
      svgf1.createView({ label: 'racing-svgf-hist-1-view' }),
    ];
    this.svgfTempTexture = d.createTexture({
      label: 'racing-svgf-temp-half',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.svgfTempView = this.svgfTempTexture.createView({ label: 'racing-svgf-temp-view' });

    const ssr0 = d.createTexture({
      label: 'racing-ssr-hist-0',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const ssr1 = d.createTexture({
      label: 'racing-ssr-hist-1',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.ssrHistoryTex = [ssr0, ssr1];
    this.ssrHistoryViews = [
      ssr0.createView({ label: 'racing-ssr-hist-0-view' }),
      ssr1.createView({ label: 'racing-ssr-hist-1-view' }),
    ];

    const ml0 = d.createTexture({
      label: 'racing-megalight-hist-0',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const ml1 = d.createTexture({
      label: 'racing-megalight-hist-1',
      size: [hw, hh],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.megaLightHistoryTex = [ml0, ml1];
    this.megaLightHistoryViews = [
      ml0.createView({ label: 'racing-megalight-hist-0-view' }),
      ml1.createView({ label: 'racing-megalight-hist-1-view' }),
    ];
    this.lumenResetPending = true;

    this.bloomTexA = d.createTexture({
      label: `racing-bloom-a-${this.hdrFormat}`,
      size: [hw, hh],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bloomViewA = this.bloomTexA.createView({ label: 'racing-bloom-a-view' });
    this.bloomTexB = d.createTexture({
      label: `racing-bloom-b-${this.hdrFormat}`,
      size: [hw, hh],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bloomViewB = this.bloomTexB.createView({ label: 'racing-bloom-b-view' });

    const bloomThr = this.parityMode === 'legacy1to1' ? 1.50 : 1.0;
    const bloomKnee = this.parityMode === 'legacy1to1' ? 0.55 : 0.45;
    d.queue.writeBuffer(this.blurBrightUniformBuffer, 0, new Float32Array([1 / w, 1 / h, bloomThr, bloomKnee]));
    d.queue.writeBuffer(this.blurHUniformBuffer, 0, new Float32Array([1 / hw, 0, 0, 0]));
    d.queue.writeBuffer(this.blurVUniformBuffer, 0, new Float32Array([0, 1 / hh, 0, 0]));

    // Exact power-of-2 512x512 Hi-Z pyramid: hardware `textureGather` + 4-mip SPD builds ALL 10 mips
    // in ONLY 3 dispatches total (512->64, 32->4, 2->1) — cutting Intel L3 barrier stalls in half!
    const hizW = Math.min(512, Math.max(64, 1 << Math.floor(Math.log2(Math.max(hw, 64)))));
    const hizH = Math.min(512, Math.max(64, 1 << Math.ceil(Math.log2(Math.max(hh, 64)))));
    this.hizWidth = hizW;
    this.hizHeight = hizH;
    this.hizMipCount = Math.max(1, Math.floor(Math.log2(Math.max(hizW, hizH))) + 1);
    this.hizTexture = d.createTexture({
      label: 'racing-hiz-pyramid',
      size: [hizW, hizH],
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

    // Batch 0 (`init_from_depth`): depth -> mip 0 (+ mips 1..3 in-workgroup while dims are even or 1!)
    let initCount = 1;
    let initEndW = hizW;
    let initEndH = hizH;
    while (initCount < 4 && initCount < this.hizMipCount) {
      if ((initEndW > 1 && (initEndW & 1) !== 0) || (initEndH > 1 && (initEndH & 1) !== 0)) {
        break;
      }
      initEndW = Math.max(1, initEndW >> 1);
      initEndH = Math.max(1, initEndH >> 1);
      initCount++;
    }
    const initBuf = d.createBuffer({
      label: `racing-hiz-init-p0x${initCount}`,
      size: HIZ_PARAM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    d.queue.writeBuffer(initBuf, 0, new Uint32Array([w, h, hizW, hizH, initCount, 0, 0, 0]));
    this.hizParamBuffers.push(initBuf);
    const initDstView = (slot: number): GPUTextureView =>
      slot < initCount ? this.hizMipViews[slot] : this.hizDummyViews[slot - 1];
    this.hizInitBindGroup = d.createBindGroup({
      label: `racing-hiz-init-spd-bg-0x${initCount}`,
      layout: this.hizInitLayout,
      entries: [
        { binding: 0, resource: { buffer: initBuf } },
        { binding: 1, resource: this.depthView },
        { binding: 2, resource: initDstView(0) },
        { binding: 3, resource: initDstView(1) },
        { binding: 4, resource: initDstView(2) },
        { binding: 5, resource: initDstView(3) },
        { binding: 6, resource: this.nearestSampler },
      ],
    });

    // Remaining tail SPD batches (starting from the last mip written by init_from_depth!)
    this.hizSpdBatches = [];
    let srcMip = initCount - 1;
    let sw = initEndW;
    let sh = initEndH;
    while (srcMip + 1 < this.hizMipCount) {
      const dst0W = Math.max(1, sw >> 1);
      const dst0H = Math.max(1, sh >> 1);
      let count = 1;
      let curW = dst0W;
      let curH = dst0H;
      while (count < 4 && srcMip + count + 1 < this.hizMipCount) {
        if ((curW > 1 && (curW & 1) !== 0) || (curH > 1 && (curH & 1) !== 0)) {
          break;
        }
        curW = Math.max(1, curW >> 1);
        curH = Math.max(1, curH >> 1);
        count++;
      }

      const pBuf = d.createBuffer({
        label: `racing-hiz-spd-p${srcMip + 1}`,
        size: HIZ_PARAM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      d.queue.writeBuffer(pBuf, 0, new Uint32Array([sw, sh, dst0W, dst0H, count, 0, 0, 0]));
      this.hizParamBuffers.push(pBuf);

      const dstView = (slot: number): GPUTextureView =>
        slot < count ? this.hizMipViews[srcMip + 1 + slot] : this.hizDummyViews[slot - 1];

      this.hizSpdBatches.push({
        bg: d.createBindGroup({
          label: `racing-hiz-spd-bg-${srcMip + 1}x${count}`,
          layout: this.hizDownLayout,
          entries: [
            { binding: 0, resource: { buffer: pBuf } },
            { binding: 1, resource: this.hizMipViews[srcMip] },
            { binding: 2, resource: dstView(0) },
            { binding: 3, resource: dstView(1) },
            { binding: 4, resource: dstView(2) },
            { binding: 5, resource: dstView(3) },
          ],
        }),
        wgx: Math.ceil(dst0W / 8),
        wgy: Math.ceil(dst0H / 8),
      });

      srcMip += count;
      sw = curW;
      sh = curH;
    }

    this.ssgiBindGroup = d.createBindGroup({
      label: 'racing-ssgi-bg',
      layout: this.ssgiLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.ssgiUniformBuffer } },
        { binding: 2, resource: this.depthView },
        { binding: 3, resource: this.normalRoughView },
        { binding: 4, resource: this.prevHdrView },
        { binding: 5, resource: this.hizFullView },
        { binding: 6, resource: this.clipmapSampleView },
        { binding: 7, resource: this.linearSampler },
        { binding: 8, resource: this.ssgiRawView },
      ],
    });

    const mkSvgfTempBg = (histRead: GPUTextureView, outWrite: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-svgf-temporal-bg-${tag}`,
        layout: this.svgfTemporalLayout,
        entries: [
          { binding: 0, resource: { buffer: this.svgfTemporalUniformBuffer } },
          { binding: 1, resource: this.ssgiRawView },
          { binding: 2, resource: histRead },
          { binding: 3, resource: this.velocityView },
          { binding: 4, resource: this.depthView },
          { binding: 5, resource: this.normalRoughView },
          { binding: 6, resource: this.linearSampler },
          { binding: 7, resource: outWrite },
        ],
      });
    // Cinematic 3-pass: temporal -> svgfTemp -> step 1 -> hist[w] -> step 2 -> svgfTemp -> step 4 -> hist[w]
    this.svgfTemporalBindGroups = [
      mkSvgfTempBg(this.svgfHistoryViews[1], this.svgfTempView, 'c0'),
      mkSvgfTempBg(this.svgfHistoryViews[0], this.svgfTempView, 'c1'),
    ];
    // Ultra 2-pass: temporal -> hist[w] -> step 1 -> svgfTemp -> step 3 -> hist[w]
    this.svgfTemporalDirectBindGroups = [
      mkSvgfTempBg(this.svgfHistoryViews[1], this.svgfHistoryViews[0], 'u0'),
      mkSvgfTempBg(this.svgfHistoryViews[0], this.svgfHistoryViews[1], 'u1'),
    ];

    const mkAtrousBg = (uBuf: GPUBuffer, src: GPUTextureView, dst: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-svgf-atrous-bg-${tag}`,
        layout: this.svgfAtrousLayout,
        entries: [
          { binding: 0, resource: { buffer: uBuf } },
          { binding: 1, resource: src },
          { binding: 2, resource: this.depthView },
          { binding: 3, resource: this.normalRoughView },
          { binding: 4, resource: dst },
        ],
      });
    this.svgfAtrousPass1BindGroups = [
      mkAtrousBg(this.svgfAtrousUniformBuffers[0], this.svgfTempView, this.svgfHistoryViews[0], 'p1-0'),
      mkAtrousBg(this.svgfAtrousUniformBuffers[0], this.svgfTempView, this.svgfHistoryViews[1], 'p1-1'),
    ];
    this.svgfAtrousPass2BindGroups = [
      mkAtrousBg(this.svgfAtrousUniformBuffers[1], this.svgfHistoryViews[0], this.svgfTempView, 'p2-0'),
      mkAtrousBg(this.svgfAtrousUniformBuffers[1], this.svgfHistoryViews[1], this.svgfTempView, 'p2-1'),
    ];
    this.svgfAtrousPass3BindGroups = [
      mkAtrousBg(this.svgfAtrousUniformBuffers[2], this.svgfTempView, this.svgfHistoryViews[0], 'p3-0'),
      mkAtrousBg(this.svgfAtrousUniformBuffers[2], this.svgfTempView, this.svgfHistoryViews[1], 'p3-1'),
    ];
    this.svgfAtrousUltra1BindGroups = [
      mkAtrousBg(this.svgfAtrousUniformBuffers[0], this.svgfHistoryViews[0], this.svgfTempView, 'u1-0'),
      mkAtrousBg(this.svgfAtrousUniformBuffers[0], this.svgfHistoryViews[1], this.svgfTempView, 'u1-1'),
    ];
    this.svgfAtrousUltra2BindGroups = [
      mkAtrousBg(this.svgfAtrousUniformBuffers[3], this.svgfTempView, this.svgfHistoryViews[0], 'u2-0'),
      mkAtrousBg(this.svgfAtrousUniformBuffers[3], this.svgfTempView, this.svgfHistoryViews[1], 'u2-1'),
    ];

    const mkSsrBg = (histRead: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-ssr-bg-${tag}`,
        layout: this.ssrLayout,
        entries: [
          { binding: 0, resource: { buffer: this.frameUniformBuffer } },
          { binding: 1, resource: { buffer: this.ssrUniformBuffer } },
          { binding: 2, resource: this.hdrView },
          { binding: 3, resource: this.depthView },
          { binding: 4, resource: this.normalRoughView },
          { binding: 5, resource: this.hizFullView },
          { binding: 6, resource: this.velocityView },
          { binding: 7, resource: histRead },
          { binding: 8, resource: this.envCubeSampleView },
          { binding: 9, resource: this.linearSampler },
          { binding: 10, resource: this.planarView },
        ],
      });
    this.ssrBindGroups = [mkSsrBg(this.ssrHistoryViews[1], '0'), mkSsrBg(this.ssrHistoryViews[0], '1')];

    const mkMegaBg = (histRead: GPUTextureView, outWrite: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-megalights-bg-${tag}`,
        layout: this.megaLightsLayout,
        entries: [
          { binding: 0, resource: { buffer: this.frameUniformBuffer } },
          { binding: 1, resource: { buffer: this.megaLightUniformBuffer } },
          { binding: 2, resource: this.depthView },
          { binding: 3, resource: this.normalRoughView },
          { binding: 4, resource: this.albedoMetalView },
          { binding: 5, resource: this.velocityView },
          { binding: 6, resource: histRead },
          { binding: 7, resource: { buffer: this.lightBuffer } },
          { binding: 8, resource: { buffer: this.localShadowMetaBuffer } },
          { binding: 9, resource: this.localShadowAtlasView },
          { binding: 10, resource: this.shadowSampler },
          { binding: 11, resource: this.linearSampler },
          { binding: 12, resource: outWrite },
        ],
      });
    this.megaLightsBindGroups = [
      mkMegaBg(this.megaLightHistoryViews[1], this.megaLightHistoryViews[0], '0'),
      mkMegaBg(this.megaLightHistoryViews[0], this.megaLightHistoryViews[1], '1'),
    ];

    const mkCompBg = (giView: GPUTextureView, ssrView: GPUTextureView, megaView: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-indirect-composite-bg-${tag}`,
        layout: this.indirectCompositeLayout,
        entries: [
          { binding: 0, resource: { buffer: this.frameUniformBuffer } },
          { binding: 1, resource: { buffer: this.compositeUniformBuffer } },
          { binding: 2, resource: this.hdrView },
          { binding: 3, resource: this.depthView },
          { binding: 4, resource: this.normalRoughView },
          { binding: 5, resource: this.albedoMetalView },
          { binding: 6, resource: giView },
          { binding: 7, resource: ssrView },
          { binding: 8, resource: this.envCubeSampleView },
          { binding: 9, resource: megaView },
          { binding: 10, resource: this.volFogAccumSampleView },
          { binding: 11, resource: this.linearSampler },
        ],
      });
    this.indirectCompositeBindGroups = [
      mkCompBg(this.svgfHistoryViews[0], this.ssrHistoryViews[0], this.megaLightHistoryViews[0], '0'),
      mkCompBg(this.svgfHistoryViews[1], this.ssrHistoryViews[1], this.megaLightHistoryViews[1], '1'),
    ];

    const mkBloomBrightBg = (srcView: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-bloom-bright-bg-${tag}`,
        layout: this.bloomLayout,
        entries: [
          { binding: 0, resource: { buffer: this.blurBrightUniformBuffer } },
          { binding: 1, resource: srcView },
          { binding: 2, resource: this.linearSampler },
        ],
      });
    this.bloomBrightBindGroups = [mkBloomBrightBg(this.hdrView, 'direct'), mkBloomBrightBg(this.hdrCompositeView, 'comp')];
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

    const mkTsrBg = (
      currView: GPUTextureView,
      histRead: GPUTextureView,
      ssrView: GPUTextureView,
      tag: string,
    ) =>
      d.createBindGroup({
        label: `racing-tsr-bg-${tag}`,
        layout: this.tsrLayout,
        entries: [
          { binding: 0, resource: { buffer: this.tsrUniformBuffer } },
          { binding: 1, resource: currView },
          { binding: 2, resource: histRead },
          { binding: 3, resource: this.velocityView },
          { binding: 4, resource: this.depthView },
          { binding: 5, resource: this.reactiveView },
          { binding: 6, resource: ssrView },
          { binding: 7, resource: this.normalRoughView },
          { binding: 8, resource: this.linearSampler },
        ],
      });
    // High direct path: index = tsrWriteIdx * 2 + lumenWriteIdx
    this.tsrDirectBindGroups = [
      mkTsrBg(this.hdrView, this.tsrHistoryViews[1], this.ssrHistoryViews[0], 'd0s0'),
      mkTsrBg(this.hdrView, this.tsrHistoryViews[1], this.ssrHistoryViews[1], 'd0s1'),
      mkTsrBg(this.hdrView, this.tsrHistoryViews[0], this.ssrHistoryViews[0], 'd1s0'),
      mkTsrBg(this.hdrView, this.tsrHistoryViews[0], this.ssrHistoryViews[1], 'd1s1'),
    ];
    // Ultra/Cinematic composite path: index = tsrWriteIdx
    this.tsrCompositeBindGroups = [
      mkTsrBg(this.hdrCompositeView, this.tsrHistoryViews[1], this.ssrHistoryViews[0], 'c0'),
      mkTsrBg(this.hdrCompositeView, this.tsrHistoryViews[0], this.ssrHistoryViews[0], 'c1'),
    ];

    this.tileMaxBindGroup = d.createBindGroup({
      label: 'racing-tilemax-bg',
      layout: this.tileMaxLayout,
      entries: [
        { binding: 0, resource: { buffer: this.motionBlurUniformBuffer } },
        { binding: 1, resource: this.velocityView },
        { binding: 2, resource: { buffer: this.tileMaxBuffer } },
      ],
    });

    const mkDofBg = (srcView: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-dof-bg-${tag}`,
        layout: this.dofLayout,
        entries: [
          { binding: 0, resource: { buffer: this.dofUniformBuffer } },
          { binding: 1, resource: srcView },
          { binding: 2, resource: this.depthView },
          { binding: 3, resource: this.linearSampler },
        ],
      });
    this.dofBindGroups = [
      mkDofBg(this.tsrHistoryViews[0], 'tsr0'),
      mkDofBg(this.tsrHistoryViews[1], 'tsr1'),
      mkDofBg(this.hdrView, 'hdr-dir'),
      mkDofBg(this.hdrCompositeView, 'hdr-comp'),
    ];

    const mkPostBg = (srcView: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-post-bg-${tag}`,
        layout: this.postLayout,
        entries: [
          { binding: 0, resource: { buffer: this.postUniformBuffer } },
          { binding: 1, resource: srcView },
          { binding: 2, resource: this.bloomViewA },
          { binding: 3, resource: this.velocityView },
          { binding: 4, resource: this.depthView },
          { binding: 5, resource: { buffer: this.tileMaxBuffer } },
          { binding: 6, resource: this.linearSampler },
        ],
      });
    this.postBindGroups = [
      mkPostBg(this.tsrHistoryViews[0], 'tsr0'),
      mkPostBg(this.tsrHistoryViews[1], 'tsr1'),
      mkPostBg(this.hdrView, 'hdr-dir'),
      mkPostBg(this.hdrCompositeView, 'hdr-comp'),
      mkPostBg(this.dofView, 'dof'),
    ];

    this.hizReady = false;
    this.tsrResetPending = true;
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
        { binding: 5, resource: { buffer: this.cullControlBuffer } },
        { binding: 6, resource: { buffer: this.megaLodMetaBuffer } },
        { binding: 7, resource: this.hizFullView },
        { binding: 8, resource: { buffer: this.occludedCandidateBuffer } },
        { binding: 9, resource: { buffer: this.phase2VisibleBuffer } },
      ],
    });

    const mkShadowCullBg = (uBuf: GPUBuffer, visBuf: GPUBuffer, argsBuf: GPUBuffer, tag: string) =>
      d.createBindGroup({
        label: `racing-shadow-cull-bg-${tag}`,
        layout: this.shadowCullLayout,
        entries: [
          { binding: 0, resource: { buffer: uBuf } },
          { binding: 1, resource: { buffer: this.instanceBuffer } },
          { binding: 2, resource: { buffer: this.megaDescBuffer } },
          { binding: 3, resource: { buffer: this.workItemBuffer } },
          { binding: 4, resource: { buffer: visBuf } },
          { binding: 5, resource: { buffer: argsBuf } },
          { binding: 6, resource: { buffer: this.megaLodMetaBuffer } },
        ],
      });
    this.shadowCullBindGroups = Array.from({ length: NUM_CSM_CASCADES }, (_, i) =>
      mkShadowCullBg(
        this.shadowCullUniformBuffers[i],
        this.shadowVisibleBuffers[i],
        this.shadowDrawArgsBuffers[i],
        `c${i}`,
      ),
    );
    this.localShadowCullBindGroups = Array.from({ length: LOCAL_SHADOW_MAX }, (_, i) =>
      mkShadowCullBg(
        this.localShadowCullUniformBuffers[i],
        this.localShadowVisibleBuffers[i],
        this.localShadowDrawArgsBuffers[i],
        `loc${i}`,
      ),
    );

    const mkShadowBg = (uBuf: GPUBuffer, visBuf: GPUBuffer, tag: string) =>
      d.createBindGroup({
        label: `racing-shadow-bg-${tag}`,
        layout: this.shadowLayout,
        entries: [
          { binding: 0, resource: { buffer: uBuf } },
          { binding: 1, resource: { buffer: this.instanceBuffer } },
          { binding: 2, resource: { buffer: this.megaVertexBuffer } },
          { binding: 3, resource: { buffer: this.megaDescBuffer } },
          { binding: 4, resource: { buffer: this.megaMeshletVertBuffer } },
          { binding: 5, resource: { buffer: this.megaMeshletTriBuffer } },
          { binding: 6, resource: { buffer: visBuf } },
        ],
      });
    this.shadowBindGroups = Array.from({ length: NUM_CSM_CASCADES }, (_, i) =>
      mkShadowBg(this.shadowUniformBuffers[i], this.shadowVisibleBuffers[i], `c${i}`),
    );
    this.localShadowBindGroups = Array.from({ length: LOCAL_SHADOW_MAX }, (_, i) =>
      mkShadowBg(this.localShadowUniformBuffers[i], this.localShadowVisibleBuffers[i], `loc${i}`),
    );

    const mkVolInjBg = (prevView: GPUTextureView, outView: GPUTextureView, tag: string) =>
      d.createBindGroup({
        label: `racing-volfog-inj-bg-${tag}`,
        layout: this.volFogInjectLayout,
        entries: [
          { binding: 0, resource: { buffer: this.frameUniformBuffer } },
          { binding: 1, resource: { buffer: this.volFogUniformBuffer } },
          { binding: 2, resource: { buffer: this.shadowCascadesBuffer } },
          { binding: 3, resource: { buffer: this.lightBuffer } },
          { binding: 4, resource: { buffer: this.clusterLightsBuffer } },
          { binding: 5, resource: this.shadowArrayView },
          { binding: 6, resource: this.shadowSampler },
          { binding: 7, resource: prevView },
          { binding: 8, resource: this.linearSampler },
          { binding: 9, resource: outView },
        ],
      });
    this.volFogInjectBindGroups = [
      mkVolInjBg(this.volFogInjectSampleViews[1], this.volFogInjectStorageViews[0], '0'),
      mkVolInjBg(this.volFogInjectSampleViews[0], this.volFogInjectStorageViews[1], '1'),
    ];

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
        { binding: 7, resource: { buffer: this.megaMaterialBuffer } },
      ],
    });

    this.depthPrepassPhase2BindGroup = d.createBindGroup({
      label: 'racing-depth-prepass-p2-bg',
      layout: this.depthPrepassLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.megaVertexBuffer } },
        { binding: 3, resource: { buffer: this.megaDescBuffer } },
        { binding: 4, resource: { buffer: this.megaMeshletVertBuffer } },
        { binding: 5, resource: { buffer: this.megaMeshletTriBuffer } },
        { binding: 6, resource: { buffer: this.phase2VisibleBuffer } },
        { binding: 7, resource: { buffer: this.megaMaterialBuffer } },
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
        { binding: 12, resource: { buffer: this.prevInstanceBuffer } },
        { binding: 13, resource: { buffer: this.shadowCascadesBuffer } },
        { binding: 14, resource: { buffer: this.clusterLightsBuffer } },
        { binding: 15, resource: { buffer: this.megaTangentBuffer } },
        { binding: 16, resource: this.textureArrays.albedoArrayView },
        { binding: 17, resource: this.textureArrays.normalArrayView },
        { binding: 18, resource: this.textureArrays.ormArrayView },
        { binding: 19, resource: this.textureArrays.anisoSampler },
        { binding: 20, resource: this.envCubeSampleView },
        { binding: 21, resource: this.textureArrays.signAtlasView },
        { binding: 22, resource: this.textureArrays.signAtlasSampler },
      ],
    });

    this.planarCullBindGroup = d.createBindGroup({
      label: 'racing-planar-cull-bg',
      layout: this.cullLayout,
      entries: [
        { binding: 0, resource: { buffer: this.planarFrameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.megaDescBuffer } },
        { binding: 3, resource: { buffer: this.workItemBuffer } },
        { binding: 4, resource: { buffer: this.planarVisibleMeshletBuffer } },
        { binding: 5, resource: { buffer: this.planarCullControlBuffer } },
        { binding: 6, resource: { buffer: this.megaLodMetaBuffer } },
        { binding: 7, resource: this.hizFullView },
        { binding: 8, resource: { buffer: this.occludedCandidateBuffer } },
        { binding: 9, resource: { buffer: this.phase2VisibleBuffer } },
      ],
    });

    this.planarMainBindGroup = d.createBindGroup({
      label: 'racing-planar-pbr-bg',
      layout: this.mainLayout,
      entries: [
        { binding: 0, resource: { buffer: this.planarFrameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.megaVertexBuffer } },
        { binding: 3, resource: { buffer: this.megaDescBuffer } },
        { binding: 4, resource: { buffer: this.megaMeshletVertBuffer } },
        { binding: 5, resource: { buffer: this.megaMeshletTriBuffer } },
        { binding: 6, resource: { buffer: this.megaMaterialBuffer } },
        { binding: 7, resource: { buffer: this.planarVisibleMeshletBuffer } },
        { binding: 8, resource: { buffer: this.lightBuffer } },
        { binding: 9, resource: this.shadowArrayView },
        { binding: 10, resource: this.shadowSampler },
        { binding: 11, resource: { buffer: this.contactShadowBuffer } },
        { binding: 12, resource: { buffer: this.prevInstanceBuffer } },
        { binding: 13, resource: { buffer: this.shadowCascadesBuffer } },
        { binding: 14, resource: { buffer: this.clusterLightsBuffer } },
        { binding: 15, resource: { buffer: this.megaTangentBuffer } },
        { binding: 16, resource: this.textureArrays.albedoArrayView },
        { binding: 17, resource: this.textureArrays.normalArrayView },
        { binding: 18, resource: this.textureArrays.ormArrayView },
        { binding: 19, resource: this.textureArrays.anisoSampler },
        { binding: 20, resource: this.envCubeSampleView },
        { binding: 21, resource: this.textureArrays.signAtlasView },
        { binding: 22, resource: this.textureArrays.signAtlasSampler },
      ],
    });

    this.glassBindGroup = d.createBindGroup({
      label: 'racing-glass-bg',
      layout: this.glassLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.megaVertexBuffer } },
        { binding: 3, resource: { buffer: this.megaDescBuffer } },
        { binding: 4, resource: { buffer: this.megaMeshletVertBuffer } },
        { binding: 5, resource: { buffer: this.megaMeshletTriBuffer } },
        { binding: 6, resource: { buffer: this.megaMaterialBuffer } },
        { binding: 7, resource: { buffer: this.visibleMeshletBuffer } },
        { binding: 8, resource: this.prevHdrView },
        { binding: 9, resource: this.envCubeSampleView },
        { binding: 10, resource: this.linearSampler },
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

  private buildSpotShadowMatrix(
    out: Matrix4,
    px: number,
    py: number,
    pz: number,
    dx: number,
    dy: number,
    dz: number,
    range: number,
  ): void {
    this.shadowView.makeLookAtView([px, py, pz], [px + dx * 10, py + dy * 10, pz + dz * 10], [0, 1, 0]);
    this.shadowProj.makePerspectiveStandardZ((68 * Math.PI) / 180, 1.0, 0.45, Math.max(range, 10));
    out.multiplyMatrices(this.shadowProj, this.shadowView);
  }

  private updateSkidmarks(world: RacingWorld): void {
    const queue = this.device.queue;
    let dirtyMin = MAX_SKIDMARKS;
    let dirtyMax = -1;
    let wrapped = false;
    for (let i = 0; i < world.vehicles.length; i++) {
      const v = world.vehicles[i];
      if (!v.visible) continue;
      const fx = -Math.sin(v.yaw);
      const fz = -Math.cos(v.yaw);
      const rx = Math.cos(v.yaw);
      const rz = -Math.sin(v.yaw);

      const lx = v.x - fx * 1.38 - rx * 0.86;
      const lz = v.z - fz * 1.38 - rz * 0.86;
      const rxp = v.x - fx * 1.38 + rx * 0.86;
      const rzp = v.z - fz * 1.38 + rz * 0.86;

      const prev = this.prevRearTirePos.get(v.id);
      const skidIntensity = Math.max(
        v.slipRatio * 1.35,
        v.braking * 0.95,
        Math.abs(v.speedMs) > 22 && Math.abs(v.steerAngle) > 0.04 ? Math.min(1, Math.abs(v.steerAngle) * 4.5) : 0,
      );

      if (prev && skidIntensity > 0.14) {
        const distL = Math.hypot(lx - prev[0], lz - prev[1]);
        const distR = Math.hypot(rxp - prev[2], rzp - prev[3]);
        // Only stamp connected ribbon segments (ignore teleports/respawns > 8 m)
        if (distL > 0.25 && distL < 8.0 && distR > 0.25 && distR < 8.0) {
          const stamp = (x0: number, z0: number, x1: number, z1: number, prx: number, prz: number): void => {
            const slot = this.skidCursor;
            this.skidCursor = (this.skidCursor + 1) % MAX_SKIDMARKS;
            if (this.skidCursor === 0) wrapped = true;
            if (this.skidActiveCount < MAX_SKIDMARKS) this.skidActiveCount++;
            if (slot < dirtyMin) dirtyMin = slot;
            if (slot > dirtyMax) dirtyMax = slot;
            const o = slot * SKIDMARK_STRIDE_FLOATS;
            const s = this.skidmarkStaging;
            s[o] = x0;
            s[o + 1] = v.y;
            s[o + 2] = z0;
            s[o + 3] = skidIntensity;
            s[o + 4] = x1;
            s[o + 5] = v.y;
            s[o + 6] = z1;
            s[o + 7] = skidIntensity;
            s[o + 8] = prx;
            s[o + 9] = 0;
            s[o + 10] = prz;
            s[o + 11] = 0.17; // 34 cm wide racing slick
            s[o + 12] = rx;
            s[o + 13] = 0;
            s[o + 14] = rz;
            s[o + 15] = world.wetness;
          };
          stamp(prev[0], prev[1], lx, lz, prev[4], prev[5]);
          stamp(prev[2], prev[3], rxp, rzp, prev[4], prev[5]);
          prev[0] = lx;
          prev[1] = lz;
          prev[2] = rxp;
          prev[3] = rzp;
          prev[4] = rx;
          prev[5] = rz;
        } else if (distL >= 8.0) {
          prev[0] = lx;
          prev[1] = lz;
          prev[2] = rxp;
          prev[3] = rzp;
          prev[4] = rx;
          prev[5] = rz;
        }
      } else if (!prev) {
        this.prevRearTirePos.set(v.id, [lx, lz, rxp, rzp, rx, rz]);
      } else {
        prev[0] = lx;
        prev[1] = lz;
        prev[2] = rxp;
        prev[3] = rzp;
        prev[4] = rx;
        prev[5] = rz;
      }
    }
    if (dirtyMax >= dirtyMin) {
      if (wrapped) {
        queue.writeBuffer(this.skidmarkBuffer, 0, this.skidmarkStaging);
      } else {
        const count = dirtyMax - dirtyMin + 1;
        queue.writeBuffer(
          this.skidmarkBuffer,
          dirtyMin * SKIDMARK_STRIDE_BYTES,
          this.skidmarkStaging.buffer,
          dirtyMin * SKIDMARK_STRIDE_BYTES,
          count * SKIDMARK_STRIDE_BYTES,
        );
      }
    }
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
    this.updateSkidmarks(world);

    camera.aspect = this.renderWidth / this.renderHeight;
    camera.updateMatrices();

    const queue = this.device.queue;
    const lightCount = world.packDynamicLights(this.lightStaging, this.preset.maxDynamicLights);
    this.lastActiveLights = lightCount;
    if (lightCount > 0) {
      queue.writeBuffer(this.lightBuffer, 0, this.lightStaging.buffer, 0, lightCount * LIGHT_STRIDE_FLOATS * 4);
    }

    world.packContactShadows(this.contactShadowStaging);
    queue.writeBuffer(this.contactShadowBuffer, 0, this.contactShadowStaging);

    // 4-Cascade Texel-Snapped PCSS Sun/Moon Shadows (skipped in legacy1to1 night where contact shadows + lamps rule)
    const isLegacy = this.parityMode === 'legacy1to1';
    const atmo = world.atmosphere;
    const cascades = isLegacy && atmo.nightFactor > 0.5 ? 0 : Math.min(this.preset.shadowCascades, NUM_CSM_CASCADES);
    const shadowSize = this.preset.shadowMapSize;
    const csmRadii = [14, 42, 115, 280] as const;
    for (let c = 0; c < cascades; c++) {
      this.buildCascadeMatrix(this.shadowVPs[c], world.shadowFocus, atmo.sunDirection, csmRadii[c], shadowSize);
      this.shadowUniformF32.set(this.shadowVPs[c].elements, 0);
      this.shadowUniformU32[16] = c;
      queue.writeBuffer(this.shadowUniformBuffers[c], 0, this.shadowUniformF32);
      this.shadowVPs[c].extractFrustumPlanes(this.shadowCullF32, 0);
      this.shadowCullU32[24] = this.totalWorkCount;
      queue.writeBuffer(this.shadowCullUniformBuffers[c], 0, this.shadowCullF32);
      queue.writeBuffer(this.shadowDrawArgsBuffers[c], 4, this.zeroOneU32);
      this.shadowCascadesF32.set(this.shadowVPs[c].elements, c * 16);
    }
    this.shadowCascadesF32[64] = csmRadii[0];
    this.shadowCascadesF32[65] = csmRadii[1];
    this.shadowCascadesF32[66] = csmRadii[2];
    this.shadowCascadesF32[67] = csmRadii[3];
    this.shadowCascadesF32[68] = shadowSize;
    this.shadowCascadesF32[69] = cascades;
    this.shadowCascadesF32[70] = this.preset.pcssShadows ? 1.0 : 0.0;
    this.shadowCascadesF32[71] = this.preset.contactShadows ? 1.0 : 0.0;
    queue.writeBuffer(this.shadowCascadesBuffer, 0, this.shadowCascadesF32);

    // Dynamic Local Shadow Atlas (up to 4 priority local shadow-casting spotlights in 2048^2 2x2 atlas)
    const useMegaLightsNow = this.enableMegaLights && !this.debugMeshlets && this.debugViewMode === 0;
    let localShadowCount = 0;
    this.localShadowMetaU32.fill(0);
    if (useMegaLightsNow) {
      for (let li = 0; li < lightCount && localShadowCount < LOCAL_SHADOW_MAX; li++) {
        const o = li * LIGHT_STRIDE_FLOATS;
        const tile = this.lightStaging[o + 14];
        if (tile >= -0.5) {
          const slot = localShadowCount;
          this.buildSpotShadowMatrix(
            this.localShadowVP,
            this.lightStaging[o],
            this.lightStaging[o + 1],
            this.lightStaging[o + 2],
            this.lightStaging[o + 8],
            this.lightStaging[o + 9],
            this.lightStaging[o + 10],
            this.lightStaging[o + 3],
          );
          this.shadowUniformF32.set(this.localShadowVP.elements, 0);
          this.shadowUniformU32[16] = slot;
          queue.writeBuffer(this.localShadowUniformBuffers[slot], 0, this.shadowUniformF32);
          this.localShadowVP.extractFrustumPlanes(this.shadowCullF32, 0);
          this.shadowCullU32[24] = this.totalWorkCount;
          queue.writeBuffer(this.localShadowCullUniformBuffers[slot], 0, this.shadowCullF32);
          queue.writeBuffer(this.localShadowDrawArgsBuffers[slot], 4, this.zeroOneU32);

          const mf = slot * 24;
          this.localShadowMetaF32.set(this.localShadowVP.elements, mf);
          this.localShadowMetaF32[mf + 16] = (slot & 1) * 0.5;
          this.localShadowMetaF32[mf + 17] = (slot >> 1) * 0.5;
          this.localShadowMetaF32[mf + 18] = 0.5;
          this.localShadowMetaF32[mf + 19] = 0.5;
          this.localShadowMetaU32[mf + 20] = li;
          this.localShadowMetaU32[mf + 21] = 1;
          localShadowCount++;
        }
      }
      queue.writeBuffer(this.localShadowMetaBuffer, 0, this.localShadowMetaBytes);
    }

    // FrameUniforms (592 bytes)
    const f = this.frameF32;
    const u = this.frameU32;
    const useHiZNow = this.enableHiZ && this.hizReady && this.frameIndex > 0;
    const useTwoPhase = useHiZNow && this.enableTwoPhaseHiZ && this.enableDepthPrepass;
    const useSsgiNow = this.enableSsgi && !this.debugMeshlets && (this.debugViewMode === 0 || this.debugViewMode === 3);
    const useEnvCubeNow = this.enableEnvCube && !this.debugMeshlets && this.debugViewMode === 0;
    const useSsrNow = this.enableSsr && !this.debugMeshlets && this.debugViewMode === 0;
    const useVolFogNow = this.enableVolumetricFog && !this.debugMeshlets && this.debugViewMode === 0;
    const runMegaNow = useMegaLightsNow && localShadowCount > 0;
    // Skip full-screen indirect_composite completely on High (when SSGI, MegaLights, VolFog, ContactShadows are off):
    // PBR samples envCubeTex directly in registers & TSR fuses half-res Glossy SSR straight into its shared tile!
    const useIndirectComposite =
      !isLegacy &&
      (useSsgiNow ||
        runMegaNow ||
        useVolFogNow ||
        this.preset.contactShadows ||
        this.debugViewMode === 3 ||
        this.debugViewMode === 6);
    const flags =
      (this.enableConeCulling ? FLAG_CONE_CULL : 0) |
      (useHiZNow ? FLAG_HIZ_CULL : 0) |
      (this.debugMeshlets ? FLAG_DEBUG_MESHLETS : 0) |
      (world.wetness > 0.05 ? FLAG_WET_REFLECTIONS : 0) |
      (useTwoPhase ? FLAG_TWO_PHASE_HIZ : 0) |
      (useIndirectComposite ? FLAG_LUMEN_INDIRECT : 0) |
      (runMegaNow ? FLAG_MEGALIGHTS : 0) |
      (useEnvCubeNow ? FLAG_ENV_CUBE_DIRECT : 0) |
      (isLegacy ? FLAG_LEGACY_PARITY : 0);

    const player = world.vehicles[world.playerVehicleId];
    const playerSpeed = player ? Math.abs(player.speedMs) : 0;

    f.set(camera.viewProjectionMatrix.elements, 0);
    f.set(this.frameIndex === 0 ? camera.viewProjectionMatrix.elements : this.prevViewProj, 16);
    f.set(this.shadowVPs[0].elements, 32);
    f.set(this.shadowVPs[1].elements, 48);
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
    const useTsrNow = this.enableTsr && !this.debugMeshlets && this.debugViewMode === 0;
    const jitter = useTsrNow
      ? halton23JitterNdc(this.frameIndex, this.renderWidth, this.renderHeight)
      : ([0, 0] as const);

    f[132] = this.renderWidth;
    f[133] = this.renderHeight;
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
    f[144] = jitter[0]; // Halton(2,3) sub-pixel NDC X jitter
    f[145] = jitter[1]; // Halton(2,3) sub-pixel NDC Y jitter
    f[146] = this.preset.lodErrorThresholdPx;
    f[147] = this.debugViewMode; // 0=final, 1=meshlets, 2=motion vectors

    queue.writeBuffer(this.frameUniformBuffer, 0, this.frameBytes);
    queue.writeBuffer(this.cullControlBuffer, 0, this.cullControlInit);

    // Real-time Planar Wet-Road Mirror Reflection camera (legacy1to1, rendered at 480x270 every 2nd frame)
    const runPlanarPass =
      isLegacy && useSsrNow && world.wetness > 0.05 && this.totalWorkCount > 0 && (!this.planarReady || (this.frameIndex & 1) === 0);
    if (isLegacy && useSsrNow && world.wetness > 0.05) {
      const roadY = 0.0;
      const camD = Math.max(camera.position.y - roadY, 0.35);
      const mirEyeY = roadY - camD;
      const mirTgtY = 2.0 * roadY - camera.target.y;
      const mirNear = Math.max(0.3, Math.min(2.0, camD * 0.45));
      this.planarViewMat.makeLookAtView(
        [camera.position.x, mirEyeY, camera.position.z],
        [camera.target.x, mirTgtY, camera.target.z],
        [0, 1, 0],
      );
      this.planarProjMat.makePerspectiveReversedZ((camera.fovDeg * Math.PI) / 180, camera.aspect, mirNear);
      this.planarVPMat.multiplyMatrices(this.planarProjMat, this.planarViewMat);
      if (runPlanarPass) {
        this.planarVPMat.extractFrustumPlanes(this.planarFrustumPlanes, 0);
        const pf = this.planarFrameF32;
        const pu = this.planarFrameU32;
        pf.set(this.frameF32);
        pf.set(this.planarVPMat.elements, 0);
        pf.set(this.planarVPMat.elements, 16);
        pf.set(this.planarFrustumPlanes, 64);
        pf[88] = camera.position.x;
        pf[89] = mirEyeY;
        pf[90] = camera.position.z;
        pf[91] = mirNear;
        pf[95] = 320.0; // planar reflection draw distance (matches legacy planarRoad.ts far = 320)
        const pvm = this.planarViewMat.elements;
        pf[96] = pvm[0]; pf[97] = pvm[4]; pf[98] = pvm[8];
        pf[100] = pvm[1]; pf[101] = pvm[5]; pf[102] = pvm[9];
        pf[104] = -pvm[2]; pf[105] = -pvm[6]; pf[106] = -pvm[10];
        pf[132] = PLANAR_W;
        pf[133] = PLANAR_H;
        // Disable Hi-Z & Two-Phase on planar pass (culls cleanly against mirrored frustum only)
        pu[142] = (flags & ~(FLAG_HIZ_CULL | FLAG_TWO_PHASE_HIZ | FLAG_LUMEN_INDIRECT | FLAG_MEGALIGHTS)) | FLAG_LEGACY_PARITY;
        pf[144] = 0; // zero jitter
        pf[145] = 0;
        pf[146] = Math.max(this.preset.lodErrorThresholdPx * 2.2, 4.5);
        queue.writeBuffer(this.planarFrameUniformBuffer, 0, this.planarFrameBytes);
        queue.writeBuffer(this.planarCullControlBuffer, 0, this.cullControlInit);
        this.planarReady = true;
      }
    }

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

    // Post-processing uniforms (Fused Motion Blur + RCAS/FXAA + CA + Bloom + AgX + IGN Dither, 48 bytes)
    const useMotionBlurNow =
      this.enableMotionBlur && !this.debugMeshlets && this.debugViewMode === 0 && !this.tsrResetPending;
    this.postF32[0] = 1 / this.canvas.width;
    this.postF32[1] = 1 / this.canvas.height;
    this.postF32[2] = atmo.exposure;
    this.postF32[3] = this.enableBloom ? (isLegacy ? 0.42 : this.preset.bloomIntensity) : 0;
    this.postF32[4] = clamp((playerSpeed - 24) / 48, 0, 1);
    this.postU32[5] =
      (this.enableFxaa && !useTsrNow ? 1 : 0) |
      (this.enableBloom ? 2 : 0) |
      (useMotionBlurNow ? 8 : 0) |
      (useTsrNow ? 16 : 0) |
      (isLegacy ? 32 : 0); // bit 32 = exact legacy Khronos PBR Neutral + Tokyo Night grade
    this.postF32[6] = this.renderWidth;
    this.postF32[7] = this.renderHeight;
    this.postU32[8] = this.tileDimsX;
    this.postU32[9] = this.tileDimsY;
    this.postF32[10] = 0.52; // ~180° cinema shutter
    this.postF32[11] = 0;
    queue.writeBuffer(this.postUniformBuffer, 0, this.postBytes);

    // Phase 3 Software Lumen uniforms (Clipmap, Dynamic Car Cubemap, SSGI, SVGF, Glossy SSR, Composite)
    const px = player ? player.x : camera.position.x;
    const py = player ? player.y : 0;
    const pz = player ? player.z : camera.position.z;
    const clipOriginX = Math.floor(px / 4) * 4 - (CLIPMAP_W * 4) * 0.5;
    const clipOriginY = -3.0;
    const clipOriginZ = Math.floor(pz / 4) * 4 - (CLIPMAP_D * 4) * 0.5;

    let envFaceStart = 0;
    let envFaceCount = 0;
    if (useEnvCubeNow) {
      envFaceCount = this.envCubeNeedsFullInit ? 6 : Math.max(1, Math.min(6, this.preset.envCubeFacesPerFrame));
      envFaceStart = this.envCubeNeedsFullInit ? 0 : this.envCubeFaceCursor;
      this.envCubeFaceCursor = (envFaceStart + envFaceCount) % 6;

      this.envCubeF32[0] = px;
      this.envCubeF32[1] = py + 1.15;
      this.envCubeF32[2] = pz;
      this.envCubeF32[3] = timeSec;
      this.envCubeF32[4] = atmo.skyHorizon[0];
      this.envCubeF32[5] = atmo.skyHorizon[1];
      this.envCubeF32[6] = atmo.skyHorizon[2];
      this.envCubeF32[7] = atmo.nightFactor;
      this.envCubeF32[8] = atmo.skyZenith[0];
      this.envCubeF32[9] = atmo.skyZenith[1];
      this.envCubeF32[10] = atmo.skyZenith[2];
      this.envCubeF32[11] = world.wetness;
      this.envCubeF32[12] = atmo.sunDirection[0];
      this.envCubeF32[13] = atmo.sunDirection[1];
      this.envCubeF32[14] = atmo.sunDirection[2];
      this.envCubeF32[15] = atmo.sunIntensity;
      this.envCubeF32[16] = atmo.sunColor[0];
      this.envCubeF32[17] = atmo.sunColor[1];
      this.envCubeF32[18] = atmo.sunColor[2];
      this.envCubeF32[19] = 0;
      this.envCubeF32[20] = atmo.groundBounce[0];
      this.envCubeF32[21] = atmo.groundBounce[1];
      this.envCubeF32[22] = atmo.groundBounce[2];
      this.envCubeF32[23] = 0;
      this.envCubeF32[24] = atmo.fogColor[0];
      this.envCubeF32[25] = atmo.fogColor[1];
      this.envCubeF32[26] = atmo.fogColor[2];
      this.envCubeF32[27] = atmo.fogDensity;
      this.envCubeU32[28] = envFaceStart;
      this.envCubeU32[29] = envFaceCount;
      this.envCubeU32[30] = lightCount;
      this.envCubeU32[31] = ENV_CUBE_SIZE;
      queue.writeBuffer(this.envCubeUniformBuffer, 0, this.envCubeBytes);

      for (let m = 1; m < ENV_CUBE_MIPS; m++) {
        this.envPrefilterU32[0] = Math.max(1, ENV_CUBE_SIZE >> m);
        this.envPrefilterU32[1] = envFaceStart;
        this.envPrefilterU32[2] = envFaceCount;
        this.envPrefilterU32[3] = 0;
        this.envPrefilterF32[4] = m / (ENV_CUBE_MIPS - 1);
        this.envPrefilterF32[5] = 0.0; // srcCube view is already single-mip (m-1)
        this.envPrefilterF32[6] = 0;
        this.envPrefilterF32[7] = 0;
        queue.writeBuffer(this.envPrefilterUniformBuffers[m - 1], 0, this.envPrefilterBytes);
      }
    }

    if (useSsgiNow) {
      this.clipmapF32[0] = clipOriginX;
      this.clipmapF32[1] = clipOriginY;
      this.clipmapF32[2] = clipOriginZ;
      this.clipmapF32[3] = 4.0;
      this.clipmapF32[4] = CLIPMAP_W;
      this.clipmapF32[5] = CLIPMAP_H;
      this.clipmapF32[6] = CLIPMAP_D;
      this.clipmapF32[7] = 3.0;
      this.clipmapF32[8] = atmo.skyHorizon[0];
      this.clipmapF32[9] = atmo.skyHorizon[1];
      this.clipmapF32[10] = atmo.skyHorizon[2];
      this.clipmapF32[11] = atmo.nightFactor;
      this.clipmapF32[12] = atmo.skyZenith[0];
      this.clipmapF32[13] = atmo.skyZenith[1];
      this.clipmapF32[14] = atmo.skyZenith[2];
      this.clipmapF32[15] = 0;
      this.clipmapF32[16] = atmo.sunDirection[0];
      this.clipmapF32[17] = atmo.sunDirection[1];
      this.clipmapF32[18] = atmo.sunDirection[2];
      this.clipmapF32[19] = atmo.sunIntensity;
      this.clipmapF32[20] = atmo.sunColor[0];
      this.clipmapF32[21] = atmo.sunColor[1];
      this.clipmapF32[22] = atmo.sunColor[2];
      this.clipmapF32[23] = 0;
      this.clipmapF32[24] = atmo.groundBounce[0];
      this.clipmapF32[25] = atmo.groundBounce[1];
      this.clipmapF32[26] = atmo.groundBounce[2];
      this.clipmapF32[27] = 0;
      this.clipmapU32[28] = lightCount;
      this.clipmapU32[29] = this.frameIndex >>> 0;
      this.clipmapU32[30] = 0;
      this.clipmapU32[31] = 0;
      queue.writeBuffer(this.clipmapUniformBuffer, 0, this.clipmapBytes);

      const rays = this.preset.name === 'high' ? 1 : Math.min(2, Math.max(1, this.preset.ssgiRays || 2));
      this.ssgiF32[0] = this.halfWidth;
      this.ssgiF32[1] = this.halfHeight;
      this.ssgiF32[2] = this.renderWidth;
      this.ssgiF32[3] = this.renderHeight;
      this.ssgiF32[4] = clipOriginX;
      this.ssgiF32[5] = clipOriginY;
      this.ssgiF32[6] = clipOriginZ;
      this.ssgiF32[7] = 4.0;
      this.ssgiF32[8] = CLIPMAP_W;
      this.ssgiF32[9] = CLIPMAP_H;
      this.ssgiF32[10] = CLIPMAP_D;
      this.ssgiF32[11] = 3.0;
      this.ssgiU32[12] = rays;
      this.ssgiU32[13] = rays >= 2 ? 7 : 6;
      this.ssgiU32[14] = this.frameIndex >>> 0;
      // Ultra: temporal checkerboard SSGI (params.w = 2) filled by SVGF; Cinematic: full non-checkerboard (1)
      this.ssgiU32[15] = this.preset.name === 'ultra' ? 2 : 1;
      queue.writeBuffer(this.ssgiUniformBuffer, 0, this.ssgiBytes);

      const resetGi = this.lumenResetPending || this.frameIndex === 0 ? 1 : 0;
      this.svgfF32[0] = this.halfWidth;
      this.svgfF32[1] = this.halfHeight;
      this.svgfF32[2] = this.renderWidth;
      this.svgfF32[3] = this.renderHeight;
      this.svgfI32[4] = 0;
      this.svgfU32[5] = resetGi;
      this.svgfF32[6] = camera.near;
      this.svgfF32[7] = 0;
      queue.writeBuffer(this.svgfTemporalUniformBuffer, 0, this.svgfBytes);
    }

    if (useSsrNow) {
      this.ssrF32[0] = this.halfWidth;
      this.ssrF32[1] = this.halfHeight;
      this.ssrF32[2] = this.renderWidth;
      this.ssrF32[3] = this.renderHeight;
      this.ssrU32[4] = this.preset.name === 'cinematic' ? 14 : this.preset.name === 'ultra' ? 11 : 8;
      this.ssrU32[5] = this.frameIndex >>> 0;
      this.ssrU32[6] = this.lumenResetPending || this.frameIndex === 0 ? 1 : 0;
      this.ssrU32[7] = 0;
      this.ssrF32.set(this.planarVPMat.elements, 8);
      this.ssrF32[24] = px;
      this.ssrF32[25] = py;
      this.ssrF32[26] = pz;
      this.ssrF32[27] = isLegacy && this.planarReady ? 0.68 : 0.0;
      queue.writeBuffer(this.ssrUniformBuffer, 0, this.ssrBytes);
    }

    // Phase 4 Clustered Forward+ Froxel, MegaLights, 3D Volumetric Fog & Composite uniforms
    this.froxelF32.set(camera.viewMatrix.elements, 0);
    this.froxelF32[16] = tanHalfFov * camera.aspect;
    this.froxelF32[17] = tanHalfFov;
    this.froxelF32[18] = 0.25;
    this.froxelF32[19] = 360.0;
    this.froxelU32[20] = FROXEL_GX;
    this.froxelU32[21] = FROXEL_GY;
    this.froxelU32[22] = FROXEL_GZ;
    this.froxelU32[23] = lightCount;
    queue.writeBuffer(this.froxelUniformBuffer, 0, this.froxelBytes);

    if (useMegaLightsNow && localShadowCount > 0) {
      this.megaLightF32[0] = this.halfWidth;
      this.megaLightF32[1] = this.halfHeight;
      this.megaLightF32[2] = this.renderWidth;
      this.megaLightF32[3] = this.renderHeight;
      this.megaLightU32[4] = localShadowCount;
      this.megaLightU32[5] = this.frameIndex >>> 0;
      this.megaLightU32[6] = this.lumenResetPending || this.frameIndex === 0 ? 1 : 0;
      this.megaLightU32[7] = 1;
      queue.writeBuffer(this.megaLightUniformBuffer, 0, this.megaLightBytes);
    }

    if (useVolFogNow) {
      this.volFogU32[0] = VOL_FOG_W;
      this.volFogU32[1] = VOL_FOG_H;
      this.volFogU32[2] = VOL_FOG_D;
      this.volFogU32[3] = this.frameIndex >>> 0;
      this.volFogF32[4] = VOL_FOG_Z_NEAR;
      this.volFogF32[5] = VOL_FOG_Z_FAR;
      this.volFogF32[6] = 0.85;
      this.volFogF32[7] = this.lumenResetPending || this.frameIndex === 0 ? 1.0 : 0.0;
      this.volFogU32[8] = FROXEL_GX;
      this.volFogU32[9] = FROXEL_GY;
      this.volFogU32[10] = FROXEL_GZ;
      this.volFogU32[11] = lightCount;
      queue.writeBuffer(this.volFogUniformBuffer, 0, this.volFogBytes);
    }

    this.compF32[0] = 0.92;
    this.compF32[1] = 1.08;
    this.compF32[2] = 0.85;
    this.compU32[3] =
      (useSsgiNow ? 1 : 0) |
      (useSsrNow ? 2 : 0) |
      (useEnvCubeNow ? 4 : 0) |
      (useMegaLightsNow && localShadowCount > 0 ? 8 : 0) |
      (useVolFogNow ? 16 : 0) |
      (this.preset.contactShadows ? 32 : 0);
    this.compF32[4] = VOL_FOG_Z_NEAR;
    this.compF32[5] = VOL_FOG_Z_FAR;
    this.compF32[6] = 0;
    this.compF32[7] = 0;
    queue.writeBuffer(this.compositeUniformBuffer, 0, this.compBytes);

    if (useTsrNow) {
      this.tsrF32[0] = this.canvas.width;
      this.tsrF32[1] = this.canvas.height;
      this.tsrF32[2] = this.renderWidth;
      this.tsrF32[3] = this.renderHeight;
      this.tsrF32[4] = jitter[0] * 0.5 * this.renderWidth;
      this.tsrF32[5] = -jitter[1] * 0.5 * this.renderHeight;
      this.tsrU32[6] = this.tsrResetPending || this.frameIndex === 0 ? 1 : 0;
      // bit 0 = fuse half-res Glossy SSR / Planar reflection directly; bit 1 = exact legacy additive road reflection
      this.tsrU32[7] = (!useIndirectComposite && useSsrNow ? 1 : 0) | (isLegacy ? 2 : 0);
      queue.writeBuffer(this.tsrUniformBuffer, 0, this.tsrBytes);
    }

    if (useMotionBlurNow) {
      this.mbF32[0] = this.canvas.width;
      this.mbF32[1] = this.canvas.height;
      this.mbF32[2] = this.renderWidth;
      this.mbF32[3] = this.renderHeight;
      this.mbU32[4] = this.tileDimsX;
      this.mbU32[5] = this.tileDimsY;
      this.mbF32[6] = 0.52; // ~180° cinema shutter
      this.mbU32[7] = 1;
      queue.writeBuffer(this.motionBlurUniformBuffer, 0, this.mbBytes);
    }

    const useDofNow = this.enableDof && !this.debugMeshlets && this.debugViewMode === 0;
    if (useDofNow) {
      this.dofF32[0] = 1 / this.canvas.width;
      this.dofF32[1] = 1 / this.canvas.height;
      this.dofF32[2] = this.dofFocusDistance;
      this.dofF32[3] = 9.5; // silky cinematic bokeh aperture
      this.dofF32[4] = camera.near;
      this.dofU32[5] = 1;
      this.dofF32[6] = 0;
      this.dofF32[7] = 0;
      queue.writeBuffer(this.dofUniformBuffer, 0, this.dofBytes);
    }

    if (this.lastAnamorphicState !== this.enableAnamorphic) {
      this.lastAnamorphicState = this.enableAnamorphic;
      this.blurHScratch[0] = 1 / this.halfWidth;
      this.blurHScratch[1] = 0;
      this.blurHScratch[2] = this.enableAnamorphic ? 0.42 : 0.0;
      this.blurHScratch[3] = 0;
      queue.writeBuffer(this.blurHUniformBuffer, 0, this.blurHScratch);
    }

    // ----------------------------------------------------------------------- Record Command Passes
    this.profiler.beginFrame();
    const encoder = this.device.createCommandEncoder({ label: `racing-frame-${this.frameIndex}` });
    const workgroups = Math.ceil(this.totalWorkCount / WORKGROUP_SIZE);

    // Ensure prevInstanceBuffer is seeded on first frame or after teleport/realloc
    const totalInstances = this.staticInstanceCount + this.dynamicInstanceCount;
    if (!this.prevInstancesSynced && totalInstances > 0) {
      encoder.copyBufferToBuffer(
        this.instanceBuffer,
        0,
        this.prevInstanceBuffer,
        0,
        totalInstances * INSTANCE_STRIDE_BYTES,
      );
      this.prevInstancesSynced = true;
    }

    // Pass 1: Compute Culling (Main + 4 CSM Cascades + Local Shadow Atlas + Froxel Light Grid + Particles)
    const cullPass = encoder.beginComputePass({
      label: 'racing-cull-and-sim-pass',
      timestampWrites: this.profiler.passTimestamps(0),
    });
    // Always run 16x9x24 Clustered Forward+ light culling
    cullPass.setPipeline(this.froxelCullPipeline);
    cullPass.setBindGroup(0, this.froxelCullBindGroup);
    cullPass.dispatchWorkgroups(FROXEL_GX / 4, Math.ceil(FROXEL_GY / 4), FROXEL_GZ / 4);

    if (workgroups > 0) {
      cullPass.setPipeline(this.cullPipeline);
      cullPass.setBindGroup(0, this.cullBindGroup);
      cullPass.dispatchWorkgroups(workgroups);
      if (runPlanarPass) {
        cullPass.setBindGroup(0, this.planarCullBindGroup);
        cullPass.dispatchWorkgroups(workgroups);
      }
      if (cascades > 0 || localShadowCount > 0) {
        cullPass.setPipeline(this.shadowCullPipeline);
        for (let c = 0; c < cascades; c++) {
          cullPass.setBindGroup(0, this.shadowCullBindGroups[c]);
          cullPass.dispatchWorkgroups(workgroups);
        }
        for (let l = 0; l < localShadowCount; l++) {
          cullPass.setBindGroup(0, this.localShadowCullBindGroups[l]);
          cullPass.dispatchWorkgroups(workgroups);
        }
      }
    }
    if (activeParticles > 0) {
      cullPass.setPipeline(this.particleComputePipeline);
      cullPass.setBindGroup(0, this.particleComputeBindGroup);
      cullPass.dispatchWorkgroups(Math.ceil(activeParticles / WORKGROUP_SIZE));
    }
    cullPass.end();

    // Pass 2: 4-Cascade CSM Shadows + Dynamic 2048^2 Local Shadow Atlas (1 pass for all 4 headlight tiles!)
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
          timestampWrites: c === 0 ? this.profiler.passTimestamps(1) : undefined,
        });
        sp.setPipeline(this.shadowPipeline);
        sp.setBindGroup(0, this.shadowBindGroups[c]);
        sp.drawIndirect(this.shadowDrawArgsBuffers[c], 0);
        sp.end();
      }
    }
    if (localShadowCount > 0 && workgroups > 0) {
      const tileSz = LOCAL_SHADOW_ATLAS_SIZE >> 1; // 1024x1024 per tile in 2x2 grid
      const lp = encoder.beginRenderPass({
        label: 'racing-local-shadow-atlas-pass',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.localShadowAtlasView,
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      lp.setPipeline(this.shadowPipeline);
      for (let l = 0; l < localShadowCount; l++) {
        const tx = (l & 1) * tileSz;
        const ty = (l >> 1) * tileSz;
        lp.setViewport(tx, ty, tileSz, tileSz, 0, 1);
        lp.setScissorRect(tx, ty, tileSz, tileSz);
        lp.setBindGroup(0, this.localShadowBindGroups[l]);
        lp.drawIndirect(this.localShadowDrawArgsBuffers[l], 0);
      }
      lp.end();
    }

    const recordHizBuild = (label: string, timestamps?: GPUComputePassTimestampWrites): void => {
      const hp = encoder.beginComputePass({ label, timestampWrites: timestamps });
      hp.setPipeline(this.hizInitPipeline);
      hp.setBindGroup(0, this.hizInitBindGroup);
      hp.dispatchWorkgroups(Math.ceil(this.hizWidth / 8), Math.ceil(this.hizHeight / 8));
      hp.setPipeline(this.hizDownPipeline);
      for (let i = 0; i < this.hizSpdBatches.length; i++) {
        const batch = this.hizSpdBatches[i];
        hp.setBindGroup(0, batch.bg);
        hp.dispatchWorkgroups(batch.wgx, batch.wgy);
      }
      hp.end();
    };

    // Real-time 480x270 Planar Mirror Wet-Road Reflection pass (every 2nd frame in legacy1to1, ~0.4 ms amortized!)
    if (runPlanarPass) {
      const pp = encoder.beginRenderPass({
        label: 'racing-planar-reflection-pass',
        colorAttachments: [
          {
            view: this.planarView,
            clearValue: { r: atmo.skyHorizon[0], g: atmo.skyHorizon[1], b: atmo.skyHorizon[2], a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: this.planarDepthView,
          depthClearValue: 0.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pp.setPipeline(this.planarPipeline);
      pp.setBindGroup(0, this.planarMainBindGroup);
      pp.drawIndirect(this.planarCullControlBuffer, 0);
      pp.end();
    }

    // Pass 3: Reversed-Z Depth Pre-Pass Phase 1 (hardware depth-only -> 0% overdraw in PBR)
    const usePrepass = this.enableDepthPrepass && workgroups > 0;
    if (usePrepass) {
      const dp1 = encoder.beginRenderPass({
        label: 'racing-depth-prepass-p1',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.depthView,
          depthClearValue: 0.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
        timestampWrites: this.profiler.passTimestamps(2),
      });
      dp1.setPipeline(this.depthPrepassPipeline);
      dp1.setBindGroup(0, this.depthPrepassBindGroup);
      dp1.drawIndirect(this.cullControlBuffer, 0);
      dp1.end();

      // Two-Phase Hi-Z: build fresh current-frame Hi-Z -> re-cull occluded candidates -> patch depth!
      if (useTwoPhase) {
        recordHizBuild('racing-hiz-mid-pass');

        const prepPass = encoder.beginComputePass({ label: 'racing-prepare-phase2-pass' });
        prepPass.setPipeline(this.preparePhase2Pipeline);
        prepPass.setBindGroup(0, this.cullBindGroup);
        prepPass.dispatchWorkgroups(1);
        prepPass.end();

        // Copy indirect dispatch args into a dedicated INDIRECT-only buffer so cull_phase2
        // does not alias cullControlBuffer as both STORAGE and INDIRECT in the same dispatch.
        encoder.copyBufferToBuffer(this.cullControlBuffer, 32, this.phase2IndirectBuffer, 0, 12);

        const p2Cull = encoder.beginComputePass({ label: 'racing-cull-phase2-pass' });
        p2Cull.setPipeline(this.cullPhase2Pipeline);
        p2Cull.setBindGroup(0, this.cullBindGroup);
        p2Cull.dispatchWorkgroupsIndirect(this.phase2IndirectBuffer, 0);
        p2Cull.end();

        const dp2 = encoder.beginRenderPass({
          label: 'racing-depth-prepass-p2',
          colorAttachments: [],
          depthStencilAttachment: {
            view: this.depthView,
            depthClearValue: 0.0,
            depthLoadOp: 'load',
            depthStoreOp: 'store',
          },
        });
        dp2.setPipeline(this.depthPrepassPipeline);
        dp2.setBindGroup(0, this.depthPrepassPhase2BindGroup);
        dp2.drawIndirect(this.cullControlBuffer, 16);
        dp2.end();
      }
    }

    // Pass 4: HDR Main Meshlet PBR (5-MRT: HDR rg11b10, Velocity rg16f, NormalRough rgba8, AlbedoMetal rgba8, Reactive r8)
    const mainPass = encoder.beginRenderPass({
      label: 'racing-hdr-main-pass',
      colorAttachments: [
        {
          view: this.hdrView,
          clearValue: { r: atmo.fogColor[0], g: atmo.fogColor[1], b: atmo.fogColor[2], a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
        {
          view: this.velocityView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
        {
          view: this.normalRoughView,
          clearValue: { r: 0.5, g: 1.0, b: 0.5, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
        {
          view: this.albedoMetalView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
        {
          view: this.reactiveView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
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
      timestampWrites: this.profiler.passTimestamps(3),
    });
    if (workgroups > 0) {
      mainPass.setPipeline(
        usePrepass ? (useIndirectComposite ? this.mainEqualPipeline : this.mainEqualDirectPipeline) : this.mainGreaterPipeline,
      );
      mainPass.setBindGroup(0, this.mainBindGroup);
      mainPass.drawIndirect(this.cullControlBuffer, 0);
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

    // Pass 5: Final Hi-Z Min-Depth Pyramid (SPD multi-mip downsampler for SSGI, Glossy SSR, and next-frame Phase 1)
    const hizActive = this.enableHiZ || useSsgiNow || useSsrNow;
    if (hizActive) {
      recordHizBuild('racing-hiz-final-pass', this.profiler.passTimestamps(4));
      this.hizReady = this.enableHiZ;
    } else {
      this.hizReady = false;
    }

    const lumenWriteIdx = this.lumenHistIdx as 0 | 1;

    // Seed prevHdrTexture from current direct HDR on first/reset frame so GI has valid color immediately
    if (useSsgiNow && (this.lumenResetPending || this.frameIndex === 0)) {
      encoder.copyTextureToTexture(
        { texture: this.hdrTexture },
        { texture: this.prevHdrTexture },
        [this.renderWidth, this.renderHeight, 1],
      );
    }

    // Pass 5a-e (Consolidated single compute pass): EnvCube + Clipmap + SSGI + SVGF + MegaLights + 3D VolFog!
    if ((useEnvCubeNow && envFaceCount > 0) || useSsgiNow || runMegaNow || useVolFogNow) {
      const lumenPass = encoder.beginComputePass({
        label: 'racing-lumen-mega-volfog-pass',
        timestampWrites: this.profiler.passTimestamps(5),
      });
      if (useEnvCubeNow && envFaceCount > 0) {
        lumenPass.setPipeline(this.envCubeRenderPipeline);
        lumenPass.setBindGroup(0, this.envCubeRenderBindGroup);
        lumenPass.dispatchWorkgroups(Math.ceil(ENV_CUBE_SIZE / 8), Math.ceil(ENV_CUBE_SIZE / 8), envFaceCount);

        lumenPass.setPipeline(this.envCubePrefilterPipeline);
        for (let m = 1; m < ENV_CUBE_MIPS; m++) {
          const sz = Math.max(1, ENV_CUBE_SIZE >> m);
          lumenPass.setBindGroup(0, this.envCubePrefilterBindGroups[m - 1]);
          lumenPass.dispatchWorkgroups(Math.ceil(sz / 8), Math.ceil(sz / 8), envFaceCount);
        }
        this.envCubeNeedsFullInit = false;
      }

      const giWGX = Math.ceil(this.halfWidth / 8);
      const giWGY = Math.ceil(this.halfHeight / 8);

      if (useSsgiNow) {
        lumenPass.setPipeline(this.clipmapPipeline);
        lumenPass.setBindGroup(0, this.clipmapBindGroup);
        lumenPass.dispatchWorkgroups(CLIPMAP_W / 4, CLIPMAP_H / 4, CLIPMAP_D / 4);

        lumenPass.setPipeline(this.ssgiPipeline);
        lumenPass.setBindGroup(0, this.ssgiBindGroup);
        lumenPass.dispatchWorkgroups(giWGX, giWGY);

        if (this.preset.name === 'ultra') {
          // Ultra: Temporal checkerboard reconstruction -> 2-pass À-Trous (step 1, step 3) -> hist[w]
          lumenPass.setPipeline(this.svgfTemporalPipeline);
          lumenPass.setBindGroup(0, this.svgfTemporalDirectBindGroups[lumenWriteIdx]);
          lumenPass.dispatchWorkgroups(giWGX, giWGY);

          lumenPass.setPipeline(this.svgfAtrousPipeline);
          lumenPass.setBindGroup(0, this.svgfAtrousUltra1BindGroups[lumenWriteIdx]);
          lumenPass.dispatchWorkgroups(giWGX, giWGY);

          lumenPass.setBindGroup(0, this.svgfAtrousUltra2BindGroups[lumenWriteIdx]);
          lumenPass.dispatchWorkgroups(giWGX, giWGY);
        } else {
          // Cinematic: Full non-checkerboard -> 3-pass À-Trous (step 1, 2, 4) -> hist[w]
          lumenPass.setPipeline(this.svgfTemporalPipeline);
          lumenPass.setBindGroup(0, this.svgfTemporalBindGroups[lumenWriteIdx]);
          lumenPass.dispatchWorkgroups(giWGX, giWGY);

          lumenPass.setPipeline(this.svgfAtrousPipeline);
          lumenPass.setBindGroup(0, this.svgfAtrousPass1BindGroups[lumenWriteIdx]);
          lumenPass.dispatchWorkgroups(giWGX, giWGY);

          if (this.preset.name === 'cinematic') {
            lumenPass.setBindGroup(0, this.svgfAtrousPass2BindGroups[lumenWriteIdx]);
            lumenPass.dispatchWorkgroups(giWGX, giWGY);

            lumenPass.setBindGroup(0, this.svgfAtrousPass3BindGroups[lumenWriteIdx]);
            lumenPass.dispatchWorkgroups(giWGX, giWGY);
          }
        }
      }

      if (runMegaNow) {
        lumenPass.setPipeline(this.megaLightsPipeline);
        lumenPass.setBindGroup(0, this.megaLightsBindGroups[lumenWriteIdx]);
        lumenPass.dispatchWorkgroups(giWGX, giWGY);
      }

      // Volumetric fog uses 85% temporal reprojection -> half-rate update on Ultra saves ~1.2 ms with 0 visual loss
      const updateVolFogThisFrame =
        useVolFogNow && (this.preset.name === 'cinematic' || (this.frameIndex & 1) === 0 || this.lumenResetPending);
      if (updateVolFogThisFrame) {
        lumenPass.setPipeline(this.volFogInjectPipeline);
        lumenPass.setBindGroup(0, this.volFogInjectBindGroups[lumenWriteIdx]);
        lumenPass.dispatchWorkgroups(Math.ceil(VOL_FOG_W / 8), Math.ceil(VOL_FOG_H / 4), Math.ceil(VOL_FOG_D / 2));

        lumenPass.setPipeline(this.volFogIntegratePipeline);
        lumenPass.setBindGroup(0, this.volFogIntegrateBindGroups[lumenWriteIdx]);
        lumenPass.dispatchWorkgroups(Math.ceil(VOL_FOG_W / 8), Math.ceil(VOL_FOG_H / 8), 1);
      }
      lumenPass.end();
    }

    // Pass 6: Full-Surface Roughness-Aware Hi-Z Glossy SSR + Temporal Stabilization
    if (useSsrNow) {
      const sp = encoder.beginRenderPass({
        label: 'racing-ssr-glossy-pass',
        colorAttachments: [
          {
            view: this.ssrHistoryViews[lumenWriteIdx],
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        // On High (where Pass 6b is skipped), measure SSR honestly in slot 6 (ssrCompMs)
        timestampWrites: !useIndirectComposite ? this.profiler.passTimestamps(6) : undefined,
      });
      sp.setPipeline(this.ssrPipeline);
      sp.setBindGroup(0, this.ssrBindGroups[lumenWriteIdx]);
      sp.draw(3);
      sp.end();
    }

    // Pass 6b: Indirect Lighting Composite (SKIPPED completely on High -> 0.00 ms Comp overhead!)
    if (useIndirectComposite) {
      const compPass = encoder.beginRenderPass({
        label: 'racing-indirect-composite-pass',
        colorAttachments: [
          {
            view: this.hdrCompositeView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        timestampWrites: this.profiler.passTimestamps(6),
      });
      compPass.setPipeline(this.indirectCompositePipeline);
      compPass.setBindGroup(0, this.indirectCompositeBindGroups[lumenWriteIdx]);
      compPass.draw(3);
      compPass.end();
    }

    const activeHdrTex = useIndirectComposite ? this.hdrCompositeTexture : this.hdrTexture;
    const activeHdrView = useIndirectComposite ? this.hdrCompositeView : this.hdrView;
    const drawGlassOrSkid = !this.debugMeshlets && this.debugViewMode === 0 && (this.skidActiveCount > 0 || workgroups > 0);

    // Single copy into prevHdrTexture serves BOTH zero-aliasing glass refraction (this frame)
    // AND true multi-bounce SSGI (next frame)!
    if (useSsgiNow || (drawGlassOrSkid && workgroups > 0)) {
      encoder.copyTextureToTexture(
        { texture: activeHdrTex },
        { texture: this.prevHdrTexture },
        [this.renderWidth, this.renderHeight, 1],
      );
    }

    // Pass 6c: Persistent Ring-Buffered Tire Skidmarks + Dedicated Transparent Automotive Glass & Lenses
    if (drawGlassOrSkid) {
      const fwdPass = encoder.beginRenderPass({
        label: 'racing-skidmarks-and-glass-pass',
        colorAttachments: [
          {
            view: activeHdrView,
            loadOp: 'load',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: this.depthView,
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
      if (this.skidActiveCount > 0) {
        fwdPass.setPipeline(this.skidmarkPipeline);
        fwdPass.setBindGroup(0, this.skidmarkBindGroup);
        fwdPass.draw(6, this.skidActiveCount);
      }
      if (workgroups > 0) {
        fwdPass.setPipeline(this.glassPipeline);
        fwdPass.setBindGroup(0, this.glassBindGroup);
        fwdPass.drawIndirect(this.cullControlBuffer, 0);
      }
      fwdPass.end();
    }

    this.lumenResetPending = false;
    this.lumenHistIdx ^= 1;

    // Pass 7: Half-Res HDR Bloom + Toggleable Anamorphic Flares
    if (this.enableBloom) {
      const b0 = encoder.beginRenderPass({
        label: 'racing-bloom-bright',
        colorAttachments: [
          { view: this.bloomViewA, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
        ],
        timestampWrites: this.profiler.passTimestamps(7),
      });
      b0.setPipeline(this.bloomBrightPipeline);
      b0.setBindGroup(0, this.bloomBrightBindGroups[useIndirectComposite ? 1 : 0]);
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

    // Pass 7b: Full 1920x1080 Display-Res TSR outputting rg11b10ufloat (4 B/px — halves TSR + Post VRAM!)
    let postSrcIdx: 0 | 1 | 2 | 3 | 4 = useIndirectComposite ? 3 : 2; // 2=hdrDir, 3=hdrComp
    if (useTsrNow) {
      const writeIdx = this.tsrHistoryIdx as 0 | 1;
      const tsrPass = encoder.beginRenderPass({
        label: 'racing-tsr-pass',
        colorAttachments: [
          {
            view: this.tsrHistoryViews[writeIdx],
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        timestampWrites: this.profiler.passTimestamps(8),
      });
      tsrPass.setPipeline(this.tsrPipeline);
      tsrPass.setBindGroup(
        0,
        useIndirectComposite
          ? this.tsrCompositeBindGroups[writeIdx]
          : this.tsrDirectBindGroups[writeIdx * 2 + lumenWriteIdx],
      );
      tsrPass.draw(3);
      tsrPass.end();
      postSrcIdx = writeIdx;
      this.tsrResetPending = false;
    }

    // Pass 7c: 16x16 Tile-Max Velocity Compute (feeds Fused Motion Blur inside Pass 8 Post — 0 intermediate RT!)
    if (useMotionBlurNow) {
      const tmPass = encoder.beginComputePass({ label: 'racing-mb-tilemax-pass' });
      tmPass.setPipeline(this.tileMaxPipeline);
      tmPass.setBindGroup(0, this.tileMaxBindGroup);
      tmPass.dispatchWorkgroups(Math.ceil(this.tileDimsX / 8), Math.ceil(this.tileDimsY / 8));
      tmPass.end();
    }

    // Pass 7d: Cinematic Bokeh Depth-of-Field (conditional — ONLY when actively enabled in Orbit / Photomode)
    if (useDofNow) {
      const dofSrcIdx = postSrcIdx as 0 | 1 | 2 | 3;
      const dofPass = encoder.beginRenderPass({
        label: 'racing-bokeh-dof-pass',
        colorAttachments: [
          {
            view: this.dofView,
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      dofPass.setPipeline(this.dofPipeline);
      dofPass.setBindGroup(0, this.dofBindGroups[dofSrcIdx]);
      dofPass.draw(3);
      dofPass.end();
      postSrcIdx = 4;
    }

    // Pass 8: Fused Final Display Pass (Directional Motion Blur + RCAS/FXAA + CA + Bloom + Vignette + AgX + IGN Dither)
    const swapView = this.context.getCurrentTexture().createView({ label: 'racing-swapchain-view' });
    const postPass = encoder.beginRenderPass({
      label: 'racing-post-pass',
      colorAttachments: [
        { view: swapView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
      ],
      timestampWrites: this.profiler.passTimestamps(9),
    });
    postPass.setPipeline(this.postPipeline);
    postPass.setBindGroup(0, this.postBindGroups[postSrcIdx]);
    postPass.draw(3);
    postPass.end();

    // Save dynamic vehicle/wheel transforms for next frame's exact per-pixel motion vectors
    if (this.dynamicInstanceCount > 0) {
      encoder.copyBufferToBuffer(
        this.instanceBuffer,
        this.staticInstanceCount * INSTANCE_STRIDE_BYTES,
        this.prevInstanceBuffer,
        this.staticInstanceCount * INSTANCE_STRIDE_BYTES,
        this.dynamicInstanceCount * INSTANCE_STRIDE_BYTES,
      );
    }

    if (useTsrNow) {
      this.tsrHistoryIdx ^= 1;
    }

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
      renderWidth: this.renderWidth,
      renderHeight: this.renderHeight,
      dprUsed: this.dprUsed,
      effectiveScale: this.effectiveScale,
      drsEnabled: this.drs.enabled,
      tsrEnabled: this.enableTsr,
      ssgiEnabled: this.enableSsgi,
      envCubeEnabled: this.enableEnvCube,
      megaLightsEnabled: this.enableMegaLights,
      volFogEnabled: this.enableVolumetricFog,
      vramUsedMb: +(this.textureArrays.vram.getStats().usedBytes / (1024 * 1024)).toFixed(1),
      activeSkidmarks: this.skidActiveCount,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.profiler.destroy();
    this.textureArrays.destroy();
    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.hdrCompositeTexture?.destroy();
    this.prevHdrTexture?.destroy();
    this.velocityTexture?.destroy();
    this.normalRoughTexture?.destroy();
    this.albedoMetalTexture?.destroy();
    this.reactiveTexture?.destroy();
    this.clipmapTexture.destroy();
    this.envCubeTexture.destroy();
    this.localShadowAtlasTexture.destroy();
    this.volFogInjectTex[0].destroy();
    this.volFogInjectTex[1].destroy();
    this.volFogAccumTex.destroy();
    this.ssgiRawTexture?.destroy();
    if (this.svgfHistoryTex) {
      this.svgfHistoryTex[0].destroy();
      this.svgfHistoryTex[1].destroy();
    }
    this.svgfTempTexture?.destroy();
    if (this.ssrHistoryTex) {
      this.ssrHistoryTex[0].destroy();
      this.ssrHistoryTex[1].destroy();
    }
    if (this.megaLightHistoryTex) {
      this.megaLightHistoryTex[0].destroy();
      this.megaLightHistoryTex[1].destroy();
    }
    if (this.tsrHistoryTex) {
      this.tsrHistoryTex[0].destroy();
      this.tsrHistoryTex[1].destroy();
    }
    this.dofTexture?.destroy();
    this.tileMaxBuffer?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();
    this.hizTexture?.destroy();
    this.planarTex?.destroy();
    this.planarDepthTex?.destroy();
    for (const t of this.hizDummyTextures) t.destroy();
    this.shadowTexture?.destroy();
    for (const b of this.hizParamBuffers) b.destroy();
    for (const b of this.envPrefilterUniformBuffers) b.destroy();
    for (const b of this.svgfAtrousUniformBuffers) b.destroy();
    for (const b of [
      ...this.shadowUniformBuffers,
      ...this.shadowCullUniformBuffers,
      ...this.shadowDrawArgsBuffers,
      ...this.shadowVisibleBuffers,
      ...this.localShadowUniformBuffers,
      ...this.localShadowCullUniformBuffers,
      ...this.localShadowDrawArgsBuffers,
      ...this.localShadowVisibleBuffers,
      this.shadowCascadesBuffer,
      this.localShadowMetaBuffer,
      this.froxelUniformBuffer,
      this.clusterLightsBuffer,
      this.megaLightUniformBuffer,
      this.volFogUniformBuffer,
      this.frameUniformBuffer,
      this.planarFrameUniformBuffer,
      this.planarCullControlBuffer,
      this.planarVisibleMeshletBuffer,
      this.lightBuffer,
      this.contactShadowBuffer,
      this.cullControlBuffer,
      this.phase2IndirectBuffer,
      this.particleUniformBuffer,
      this.particleBuffer,
      this.blurBrightUniformBuffer,
      this.blurHUniformBuffer,
      this.blurVUniformBuffer,
      this.clipmapUniformBuffer,
      this.envCubeUniformBuffer,
      this.ssgiUniformBuffer,
      this.svgfTemporalUniformBuffer,
      this.ssrUniformBuffer,
      this.compositeUniformBuffer,
      this.tsrUniformBuffer,
      this.motionBlurUniformBuffer,
      this.dofUniformBuffer,
      this.postUniformBuffer,
      this.megaVertexBuffer,
      this.megaDescBuffer,
      this.megaMeshletVertBuffer,
      this.megaMeshletTriBuffer,
      this.megaMaterialBuffer,
      this.megaLodMetaBuffer,
      this.megaTangentBuffer,
      this.skidmarkBuffer,
      this.instanceBuffer,
      this.prevInstanceBuffer,
      this.workItemBuffer,
      this.visibleMeshletBuffer,
      this.occludedCandidateBuffer,
      this.phase2VisibleBuffer,
    ]) {
      b.destroy();
    }
  }
}
