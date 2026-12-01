/**
 * @open-grid/webgpu-renderer — Standalone, zero-dependency, Three.js-inspired
 * GPU-driven WebGPU renderer for Open-Grid.
 */

export { initWebGPU, type FeatureFlags, type GpuInfo, type WebGPUContext } from './Device';
export {
  Color,
  Euler,
  Matrix4,
  Quaternion,
  Sphere,
  Vector3,
  clamp,
  expLerpAlpha,
  wrapAngle,
  type EulerOrder,
  type Vec3Tuple,
} from './Math';
export {
  ATMOSPHERE_PRESETS,
  QUALITY_ORDER,
  QUALITY_PRESETS,
  resolvePreset,
  type AtmosphereSettings,
  type QualityPreset,
  type QualityPresetName,
  type TimeOfDayPreset,
} from './Quality';
export {
  DirectionalLight,
  FogExp2,
  Group,
  HemisphereLight,
  InstancedMesh,
  Light,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  PointLight,
  Scene,
  SpotLight,
  SurfaceKind,
  type MeshAssetHandle,
  type PhysicalMaterialParams,
  type StandardMaterialParams,
  type SurfaceKindValue,
} from './SceneGraph';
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
} from './MeshletAsset';
export {
  buildOgMeshFromPrimitives,
  buildSportsCarOgMesh,
  buildStreetLampOgMesh,
  buildTowerOgMesh,
  buildUnitCubeOgMesh,
  buildWheelOgMesh,
  type OgMaterialDef,
  type RawPrimitive,
} from './ProceduralMeshlets';
export { MeshletProfiler, type MeshletProfilerStats } from './MeshletProfiler';
export { WebGPURenderer, type RendererFrameStats, type WebGPURendererOptions } from './WebGPURenderer';
export { GpuProfiler, type ProfilerStats } from './Profiler';
export {
  INSTANCE_COUNT,
  Renderer,
  buildCube,
  extractFrustumPlanes,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveReversedZ,
  type CameraMode,
} from './Renderer';
