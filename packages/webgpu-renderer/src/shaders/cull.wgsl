// cull.wgsl — GPU frustum culling.
// One thread per instance: test the bounding sphere against the 6 (normalized) frustum planes and
// append survivors to `visibleIndices`, bumping `drawArgs.instanceCount` (the indirect draw's count).

struct FrameUniforms {
  viewProj: mat4x4<f32>,              // offset 0,   size 64
  frustumPlanes: array<vec4<f32>, 6>, // offset 64,  size 96
  cameraPos: vec4<f32>,               // offset 160, size 16
  params: vec4<u32>,                  // offset 176, size 16 (x = instanceCount, y = frameIndex)
}; // total = 192 bytes

struct InstanceData {
  posScale: vec4<f32>,                // xyz = world center, w = bounding sphere radius
  halfExtents: vec4<f32>,             // xyz = half box size, w = yaw radians
  colorKind: vec4<f32>,               // rgb = linear color, w = 0 road, 1 building, 2 car
}; // total = 48 bytes

struct DrawIndexedIndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
}; // total = 20 bytes

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceData>;
@group(0) @binding(2) var<storage, read_write> visibleIndices: array<u32>;
@group(0) @binding(3) var<storage, read_write> drawArgs: DrawIndexedIndirectArgs;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= frame.params.x) {
    return;
  }

  let inst = instances[idx];
  let center = inst.posScale.xyz;
  let radius = inst.posScale.w;

  var visible = true;
  for (var i = 0u; i < 6u; i = i + 1u) {
    let plane = frame.frustumPlanes[i];
    if (dot(plane.xyz, center) + plane.w < -radius) {
      visible = false;
      break;
    }
  }

  if (visible) {
    let slot = atomicAdd(&drawArgs.instanceCount, 1u);
    visibleIndices[slot] = idx;
  }
}
