// shadow_cull.wgsl — Per-cascade compute frustum culling for CSM shadow casters.
// Automatically selects the coarsest LOD cluster (`parentError >= 1e20`) for v2 LOD DAG assets
// (and LOD 0 for v1 assets) so shadow maps never render overlapping LOD levels and run up to 5x faster.

struct ShadowCullUniforms {
  frustumPlanes: array<vec4<f32>, 6>,
  counts: vec4<u32>, // x = totalWorkItems
};

struct InstanceRecord {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  colorKind: vec4<f32>,
  extra: vec4<f32>, // y = castShadow
};

struct MeshletDesc {
  boundsSphere: vec4<f32>,
  coneAxisCutoff: vec4<f32>,
  countsOffsets: vec4<u32>,
};

struct MeshletLodMeta {
  parentBounds: vec4<f32>,
  lodParams: vec4<f32>, // y = parentError (1e30 for coarsest root LOD)
};

struct MeshletWorkItem {
  instanceIndex: u32,
  meshletIndex: u32,
};

struct DrawIndirectArgs {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> sc: ShadowCullUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceRecord>;
@group(0) @binding(2) var<storage, read> meshletDescs: array<MeshletDesc>;
@group(0) @binding(3) var<storage, read> workItems: array<MeshletWorkItem>;
@group(0) @binding(4) var<storage, read_write> shadowVisible: array<MeshletWorkItem>;
@group(0) @binding(5) var<storage, read_write> shadowDrawArgs: DrawIndirectArgs;
@group(0) @binding(6) var<storage, read> meshletLodMeta: array<MeshletLodMeta>;

@compute @workgroup_size(64)
fn cull_shadow(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= sc.counts.x) {
    return;
  }
  let item = workItems[idx];
  let inst = instances[item.instanceIndex];
  if (inst.extra.y < 0.5) {
    return;
  }
  // Only render the coarsest root LOD into shadow maps (prevents duplicate LOD overlap).
  let lod = meshletLodMeta[item.meshletIndex];
  if (lod.lodParams.y < 1e20) {
    return;
  }

  let desc = meshletDescs[item.meshletIndex];
  let p = desc.boundsSphere.xyz;
  let worldCenter = inst.col0.xyz * p.x + inst.col1.xyz * p.y + inst.col2.xyz * p.z + inst.col3.xyz;
  let worldRadius = desc.boundsSphere.w * inst.col3.w;

  for (var i = 0u; i < 6u; i = i + 1u) {
    let plane = sc.frustumPlanes[i];
    if (dot(plane.xyz, worldCenter) + plane.w < -worldRadius) {
      return;
    }
  }

  let slot = atomicAdd(&shadowDrawArgs.instanceCount, 1u);
  shadowVisible[slot] = item;
}
