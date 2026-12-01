// shadow.wgsl — Depth-only Cascaded Shadow Map (CSM) renderer pulling directly from `.ogmesh` storage buffers.
// Runs hardware depth-only rasterization (no fragment shader) for maximum shadow throughput.

struct ShadowUniforms {
  lightViewProj: mat4x4<f32>,
  cascadeIndex: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

struct InstanceRecord {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  colorKind: vec4<f32>,
  extra: vec4<f32>, // y = castShadow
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

@group(0) @binding(0) var<uniform> shadow: ShadowUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceRecord>;
@group(0) @binding(2) var<storage, read> vertices: array<MeshVertex>;
@group(0) @binding(3) var<storage, read> meshletDescs: array<MeshletDesc>;
@group(0) @binding(4) var<storage, read> meshletVertices: array<u32>;
@group(0) @binding(5) var<storage, read> meshletTriangles: array<u32>;
@group(0) @binding(6) var<storage, read> shadowItems: array<MeshletWorkItem>;

fn readTriangleLocalIndex(byteOffset: u32) -> u32 {
  let word = meshletTriangles[byteOffset >> 2u];
  let shift = (byteOffset & 3u) * 8u;
  return (word >> shift) & 0xffu;
}

@vertex
fn vs_shadow(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> @builtin(position) vec4<f32> {
  let item = shadowItems[iid];
  let inst = instances[item.instanceIndex];
  if (inst.extra.y < 0.5) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let desc = meshletDescs[item.meshletIndex];
  let triCount = (desc.countsOffsets.z >> 8u) & 0xffu;
  let triIdx = vid / 3u;
  if (triIdx >= triCount) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let localIdx = readTriangleLocalIndex(desc.countsOffsets.y + vid);
  let globalVertIdx = meshletVertices[desc.countsOffsets.x + localIdx];
  let p = vertices[globalVertIdx].posU.xyz;

  let worldPos = inst.col0.xyz * p.x + inst.col1.xyz * p.y + inst.col2.xyz * p.z + inst.col3.xyz;
  return shadow.lightViewProj * vec4<f32>(worldPos, 1.0);
}
