// depth_prepass.wgsl — Cross-GPU `@invariant` Reversed-Z depth-only meshlet pre-pass.
// Uses identical vertex transform + jitter math as `meshlet_pbr.wgsl` so `depthCompare: 'equal'`
// is 100% bit-exact and flicker-free on Intel, NVIDIA, AMD, and Apple GPUs.

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  prevViewProj: mat4x4<f32>,
  shadowViewProj0: mat4x4<f32>,
  shadowViewProj1: mat4x4<f32>,
  frustumPlanes: array<vec4<f32>, 6>,
  cameraPos: vec4<f32>,
  prevCameraPos: vec4<f32>,
  camRight: vec4<f32>,
  camUp: vec4<f32>,
  camForward: vec4<f32>,
  sunDirIntensity: vec4<f32>,
  sunColorWetness: vec4<f32>,
  skyHorizonNight: vec4<f32>,
  skyZenithExposure: vec4<f32>,
  groundFogDensity: vec4<f32>,
  fogColorSpeed: vec4<f32>,
  screenParams: vec4<f32>,
  shadowParams: vec4<f32>,
  counts: vec4<u32>,
  lodJitter: vec4<f32>, // x = jitterNdcX, y = jitterNdcY, z = lodErrorThresholdPx, w = debugMode
};

struct InstanceRecord {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  colorKind: vec4<f32>,
  extra: vec4<f32>,
};

struct MeshVertex {
  posU: vec4<f32>,
  normV: vec4<f32>,
};

struct MeshletDesc {
  boundsSphere: vec4<f32>,
  coneAxisCutoff: vec4<f32>,
  countsOffsets: vec4<u32>,
};

struct MeshletWorkItem {
  instanceIndex: u32,
  meshletIndex: u32,
};

struct MaterialRecord {
  baseColorFactor: vec4<f32>,
  pbrParams: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceRecord>;
@group(0) @binding(2) var<storage, read> vertices: array<MeshVertex>;
@group(0) @binding(3) var<storage, read> meshletDescs: array<MeshletDesc>;
@group(0) @binding(4) var<storage, read> meshletVertices: array<u32>;
@group(0) @binding(5) var<storage, read> meshletTriangles: array<u32>;
@group(0) @binding(6) var<storage, read> visibleMeshlets: array<MeshletWorkItem>;
@group(0) @binding(7) var<storage, read> materials: array<MaterialRecord>;

struct DepthVsOut {
  @invariant @builtin(position) clipPos: vec4<f32>,
};

fn readTriangleLocalIndex(byteOffset: u32) -> u32 {
  let word = meshletTriangles[byteOffset >> 2u];
  let shift = (byteOffset & 3u) * 8u;
  return (word >> shift) & 0xffu;
}

@vertex
fn vs_depth(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> DepthVsOut {
  var out: DepthVsOut;
  let item = visibleMeshlets[iid];
  let inst = instances[item.instanceIndex];
  let desc = meshletDescs[item.meshletIndex];

  let triCount = (desc.countsOffsets.z >> 8u) & 0xffu;
  let triIdx = vid / 3u;
  let mat = materials[u32(inst.extra.w) + (desc.countsOffsets.z >> 16u)];
  // Skip transparent glass in opaque depth pre-pass so interior & background refract through glass
  if (triIdx >= triCount || mat.baseColorFactor.a < 0.95) {
    out.clipPos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return out;
  }

  let localIdx = readTriangleLocalIndex(desc.countsOffsets.y + vid);
  let globalVertIdx = meshletVertices[desc.countsOffsets.x + localIdx];
  let lp = vertices[globalVertIdx].posU.xyz;

  let worldPos = inst.col0.xyz * lp.x + inst.col1.xyz * lp.y + inst.col2.xyz * lp.z + inst.col3.xyz;
  var clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  clip.x = clip.x + frame.lodJitter.x * clip.w;
  clip.y = clip.y + frame.lodJitter.y * clip.w;
  out.clipPos = clip;
  return out;
}
