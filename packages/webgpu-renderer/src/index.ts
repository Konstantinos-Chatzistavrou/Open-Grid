/**
 * @open-grid/webgpu-renderer — Standalone, zero-dependency, data-oriented
 * AAA WebGPU Racing Renderer built specifically for Open-Grid.
 */

export { initWebGPU, type FeatureFlags, type GpuInfo, type WebGPUContext } from './Device.ts';
export {
  Color,
  Euler,
  Matrix4,
  Quaternion,
  Sphere,
  Vector3,
  clamp,
  expLerpAlpha,
  halton,
  halton23JitterNdc,
  wrapAngle,
  type EulerOrder,
  type Vec3Tuple,
} from './Math.ts';
export {
  ATMOSPHERE_PRESETS,
  LEGACY_NIGHT_ATMOSPHERE,
  QUALITY_ORDER,
  QUALITY_PRESETS,
  resolvePreset,
  type AtmosphereSettings,
  type QualityPreset,
  type QualityPresetName,
  type TimeOfDayPreset,
} from './Quality.ts';
export { AssetWorkerClient } from './AssetWorker.ts';
export { AdaptiveDRS, type AdaptiveDrsOptions } from './AdaptiveDRS.ts';
export {
  TextureArrayManager,
  VramLruTracker,
  PBR_LAYER_ASPHALT,
  PBR_LAYER_CARBON,
  PBR_LAYER_BRUSHED_ALLOY,
  PBR_LAYER_CERAMIC_ROTOR,
  PBR_LAYER_BUILDING_GLASS,
  PBR_LAYER_KIT_DRY_ASPHALT,
  PBR_LAYER_KIT_WORN_ASPHALT,
  PBR_LAYER_KIT_BRICK,
  PBR_LAYER_KIT_STONE,
  PBR_LAYER_KIT_PLASTER,
  PBR_LAYER_KIT_CONCRETE,
  PBR_LAYER_COUNT,
  type VramBudgetStats,
  type VramTextureEntry,
} from './TextureArrayManager.ts';
export {
  CONTACT_SHADOW_STRIDE_FLOATS,
  DEFAULT_WHEEL_LAYOUT,
  INSTANCE_STRIDE_BYTES,
  INSTANCE_STRIDE_FLOATS,
  LIGHT_STRIDE_FLOATS,
  MAX_AMBIENT_LIGHTS,
  MAX_CONTACT_SHADOWS,
  MAX_DYNAMIC_LIGHTS,
  RacingCamera,
  RacingWorld,
  SurfaceKind,
  type DynamicPropSlot,
  type DynamicPropSpec,
  type MeshAssetHandle,
  type StaticInstanceDesc,
  type SurfaceKindValue,
  type VehiclePose,
  type VehicleSlot,
  type VehicleSpec,
  type VehicleWheelLayout,
} from './RacingWorld.ts';
export {
  MATERIAL_STRIDE,
  MESHLET_DESC_STRIDE,
  MESH_MAX_TRIANGLES,
  MESH_MAX_VERTICES,
  MESH_VERTEX_STRIDE,
  OGMESH_ALIGNMENT,
  OGMESH_FLAG_HAS_NORMALS,
  OGMESH_FLAG_HAS_UVS,
  OGMESH_HEADER_BYTES,
  OGMESH_MAGIC,
  OGMESH_VERSION,
  parseOgMesh,
  readMeshletDesc,
  uploadOgMeshToGPU,
  type GpuMeshletAsset,
  type MeshletDescView,
  type OgMeshHeader,
  type OgMeshSectionBytes,
  type OgMeshSections,
  type ParsedOgMesh,
} from './MeshletAsset.ts';
export {
  buildOgMeshFromPrimitives,
  buildSportsCarOgMesh,
  buildStreetLampOgMesh,
  buildTowerOgMesh,
  buildUnitCubeOgMesh,
  buildWheelOgMesh,
  type OgMaterialDef,
  type RawPrimitive,
} from './ProceduralMeshlets.ts';
export { MeshletProfiler, type MeshletProfilerStats } from './MeshletProfiler.ts';
export { RacingRenderer, type RacingFrameStats, type RacingRendererOptions } from './RacingRenderer.ts';
export { GpuProfiler, type ProfilerStats } from './Profiler.ts';
export {
  INSTANCE_COUNT,
  Renderer,
  buildCube,
  extractFrustumPlanes,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveReversedZ,
  type CameraMode,
} from './Renderer.ts';
