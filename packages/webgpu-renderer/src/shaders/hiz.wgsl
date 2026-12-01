// hiz.wgsl — Hierarchical-Z (Hi-Z) min-depth pyramid generator for Reversed-Z occlusion culling.
// In Reversed-Z (near = 1.0, far = 0.0), the conservative occluder depth of a footprint is the
// MINIMUM depth across all covered texels (farthest point in the footprint).

struct HizParams {
  srcSize: vec2<u32>,
  dstSize: vec2<u32>,
};

@group(0) @binding(0) var<uniform> params: HizParams;
@group(0) @binding(1) var srcDepth: texture_depth_2d;
@group(0) @binding(2) var dstHiz: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn init_from_depth(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.dstSize.x || gid.y >= params.dstSize.y) {
    return;
  }
  let base = gid.xy * 2u;
  let maxCoord = params.srcSize - vec2<u32>(1u);

  let c00 = min(base + vec2<u32>(0u, 0u), maxCoord);
  let c10 = min(base + vec2<u32>(1u, 0u), maxCoord);
  let c01 = min(base + vec2<u32>(0u, 1u), maxCoord);
  let c11 = min(base + vec2<u32>(1u, 1u), maxCoord);

  var d = min(
    min(textureLoad(srcDepth, c00, 0), textureLoad(srcDepth, c10, 0)),
    min(textureLoad(srcDepth, c01, 0), textureLoad(srcDepth, c11, 0)),
  );

  // Conservative extra column/row when src dimensions are odd.
  let oddX = (params.srcSize.x & 1u) != 0u && gid.x + 1u == params.dstSize.x;
  let oddY = (params.srcSize.y & 1u) != 0u && gid.y + 1u == params.dstSize.y;
  if (oddX) {
    let c20 = min(base + vec2<u32>(2u, 0u), maxCoord);
    let c21 = min(base + vec2<u32>(2u, 1u), maxCoord);
    d = min(d, min(textureLoad(srcDepth, c20, 0), textureLoad(srcDepth, c21, 0)));
  }
  if (oddY) {
    let c02 = min(base + vec2<u32>(0u, 2u), maxCoord);
    let c12 = min(base + vec2<u32>(1u, 2u), maxCoord);
    d = min(d, min(textureLoad(srcDepth, c02, 0), textureLoad(srcDepth, c12, 0)));
  }
  if (oddX && oddY) {
    let c22 = min(base + vec2<u32>(2u, 2u), maxCoord);
    d = min(d, textureLoad(srcDepth, c22, 0));
  }

  textureStore(dstHiz, gid.xy, vec4<f32>(d, 0.0, 0.0, 0.0));
}

@group(0) @binding(1) var srcHiz: texture_2d<f32>;

@compute @workgroup_size(8, 8)
fn downsample_hiz(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.dstSize.x || gid.y >= params.dstSize.y) {
    return;
  }
  let base = gid.xy * 2u;
  let maxCoord = params.srcSize - vec2<u32>(1u);

  let c00 = min(base + vec2<u32>(0u, 0u), maxCoord);
  let c10 = min(base + vec2<u32>(1u, 0u), maxCoord);
  let c01 = min(base + vec2<u32>(0u, 1u), maxCoord);
  let c11 = min(base + vec2<u32>(1u, 1u), maxCoord);

  var d = min(
    min(textureLoad(srcHiz, c00, 0).x, textureLoad(srcHiz, c10, 0).x),
    min(textureLoad(srcHiz, c01, 0).x, textureLoad(srcHiz, c11, 0).x),
  );

  let oddX = (params.srcSize.x & 1u) != 0u && gid.x + 1u == params.dstSize.x;
  let oddY = (params.srcSize.y & 1u) != 0u && gid.y + 1u == params.dstSize.y;
  if (oddX) {
    let c20 = min(base + vec2<u32>(2u, 0u), maxCoord);
    let c21 = min(base + vec2<u32>(2u, 1u), maxCoord);
    d = min(d, min(textureLoad(srcHiz, c20, 0).x, textureLoad(srcHiz, c21, 0).x));
  }
  if (oddY) {
    let c02 = min(base + vec2<u32>(0u, 2u), maxCoord);
    let c12 = min(base + vec2<u32>(1u, 2u), maxCoord);
    d = min(d, min(textureLoad(srcHiz, c02, 0).x, textureLoad(srcHiz, c12, 0).x));
  }
  if (oddX && oddY) {
    let c22 = min(base + vec2<u32>(2u, 2u), maxCoord);
    d = min(d, textureLoad(srcHiz, c22, 0).x);
  }

  textureStore(dstHiz, gid.xy, vec4<f32>(d, 0.0, 0.0, 0.0));
}
