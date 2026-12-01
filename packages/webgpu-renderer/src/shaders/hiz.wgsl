// hiz.wgsl — Hardware `textureGather` + Fused 4-Mip SPD Workgroup Hi-Z Min-Depth Pyramid.
//
// Builds an exact power-of-2 512x512 Reversed-Z min-depth pyramid in ONLY 3 dispatches total:
//   - Dispatch 0 (`init_from_depth`): 2 hardware `textureGather` calls/px (4 for >1024p) cover the
//     exact conservative footprint into mip 0 (512x512) and reduce mips 1, 2, 3 (256, 128, 64)
//     in on-chip `var<workgroup> spdTile` with ZERO mip-0 VRAM read-back!
//   - Dispatch 1 (`downsample_hiz_spd`): 4x4 WGs reduce mips 4, 5, 6, 7 (32, 16, 8, 4) in one pass!
//   - Dispatch 2 (`downsample_hiz_spd`): 1x1 WG reduces mips 8, 9 (2, 1)!

struct HizParams {
  srcSize: vec2<u32>,
  dstSize: vec2<u32>, // size of first output mip written by this dispatch
  numMips: u32,       // 1..4 output mips written in this dispatch
  pad0: u32,
  pad1: u32,
  pad2: u32,
};

@group(0) @binding(0) var<uniform> params: HizParams;
@group(0) @binding(1) var srcDepth: texture_depth_2d;
@group(0) @binding(1) var srcHiz: texture_2d<f32>;
@group(0) @binding(2) var dstMip0: texture_storage_2d<r32float, write>; // 8x8 per WG
@group(0) @binding(3) var dstMip1: texture_storage_2d<r32float, write>; // 4x4 per WG
@group(0) @binding(4) var dstMip2: texture_storage_2d<r32float, write>; // 2x2 per WG
@group(0) @binding(5) var dstMip3: texture_storage_2d<r32float, write>; // 1x1 per WG
@group(0) @binding(6) var gatherSampler: sampler;

var<workgroup> spdTile: array<f32, 64>;

fn min4(v: vec4<f32>) -> f32 {
  return min(min(v.x, v.y), min(v.z, v.w));
}

fn reduceSpdTail(gid: vec2<u32>, lid: vec2<u32>, d0: f32) {
  let lIdx = lid.y * 8u + lid.x;
  spdTile[lIdx] = d0;
  workgroupBarrier();

  if (params.numMips < 2u) {
    return;
  }

  // Stage 1: mip+0 -> mip+1 (4x4 active threads per workgroup)
  let sz1 = max(vec2<u32>(1u), params.dstSize >> vec2<u32>(1u));
  if ((lid.x & 1u) == 0u && (lid.y & 1u) == 0u) {
    let v = min(
      min(spdTile[lIdx], spdTile[lIdx + 1u]),
      min(spdTile[lIdx + 8u], spdTile[lIdx + 9u]),
    );
    let c1 = gid >> vec2<u32>(1u);
    if (c1.x < sz1.x && c1.y < sz1.y) {
      textureStore(dstMip1, c1, vec4<f32>(v, 0.0, 0.0, 0.0));
    }
    spdTile[lIdx] = v;
  }
  workgroupBarrier();

  if (params.numMips < 3u) {
    return;
  }

  // Stage 2: mip+1 -> mip+2 (2x2 active threads per workgroup)
  let sz2 = max(vec2<u32>(1u), sz1 >> vec2<u32>(1u));
  if ((lid.x & 3u) == 0u && (lid.y & 3u) == 0u) {
    let v = min(
      min(spdTile[lIdx], spdTile[lIdx + 2u]),
      min(spdTile[lIdx + 16u], spdTile[lIdx + 18u]),
    );
    let c2 = gid >> vec2<u32>(2u);
    if (c2.x < sz2.x && c2.y < sz2.y) {
      textureStore(dstMip2, c2, vec4<f32>(v, 0.0, 0.0, 0.0));
    }
    spdTile[lIdx] = v;
  }
  workgroupBarrier();

  if (params.numMips < 4u) {
    return;
  }

  // Stage 3: mip+2 -> mip+3 (1 active thread per workgroup)
  let sz3 = max(vec2<u32>(1u), sz2 >> vec2<u32>(1u));
  if (lid.x == 0u && lid.y == 0u) {
    let v = min(
      min(spdTile[0], spdTile[4]),
      min(spdTile[32], spdTile[36]),
    );
    let c3 = gid >> vec2<u32>(3u);
    if (c3.x < sz3.x && c3.y < sz3.y) {
      textureStore(dstMip3, c3, vec4<f32>(v, 0.0, 0.0, 0.0));
    }
  }
}

@compute @workgroup_size(8, 8)
fn init_from_depth(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let inMip0 = gid.x < params.dstSize.x && gid.y < params.dstSize.y;
  var d0 = 1.0;

  if (inMip0) {
    let srcF = vec2<f32>(params.srcSize);
    let invSrc = 1.0 / srcF;
    let x0 = (gid.x * params.srcSize.x) / params.dstSize.x;
    let x1 = max(x0 + 2u, ((gid.x + 1u) * params.srcSize.x + params.dstSize.x - 1u) / params.dstSize.x);
    let y0 = (gid.y * params.srcSize.y) / params.dstSize.y;
    let y1 = max(y0 + 2u, ((gid.y + 1u) * params.srcSize.y + params.dstSize.y - 1u) / params.dstSize.y);

    let maxX = srcF.x - 1.0;
    let maxY = srcF.y - 1.0;
    let ux0 = clamp(f32(x0) + 1.0, 1.0, maxX) * invSrc.x;
    let ux1 = clamp(f32(x1) - 1.0, 1.0, maxX) * invSrc.x;
    let vy0 = clamp(f32(y0) + 1.0, 1.0, maxY) * invSrc.y;

    d0 = min4(textureGather(srcDepth, gatherSampler, vec2<f32>(ux0, vy0)));
    if (x1 > x0 + 2u) {
      d0 = min(d0, min4(textureGather(srcDepth, gatherSampler, vec2<f32>(ux1, vy0))));
    }
    if (y1 > y0 + 2u) {
      let vy1 = clamp(f32(y1) - 1.0, 1.0, maxY) * invSrc.y;
      d0 = min(d0, min4(textureGather(srcDepth, gatherSampler, vec2<f32>(ux0, vy1))));
      if (x1 > x0 + 2u) {
        d0 = min(d0, min4(textureGather(srcDepth, gatherSampler, vec2<f32>(ux1, vy1))));
      }
    }
    textureStore(dstMip0, gid.xy, vec4<f32>(d0, 0.0, 0.0, 0.0));
  }

  reduceSpdTail(gid.xy, lid.xy, d0);
}

@compute @workgroup_size(8, 8)
fn downsample_hiz_spd(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let maxSrc = params.srcSize - vec2<u32>(1u);
  let inMip0 = gid.x < params.dstSize.x && gid.y < params.dstSize.y;

  var d0 = 1.0;
  if (inMip0) {
    let base = gid.xy * 2u;
    d0 = min(
      min(textureLoad(srcHiz, min(base, maxSrc), 0).x, textureLoad(srcHiz, min(base + vec2<u32>(1u, 0u), maxSrc), 0).x),
      min(textureLoad(srcHiz, min(base + vec2<u32>(0u, 1u), maxSrc), 0).x, textureLoad(srcHiz, min(base + vec2<u32>(1u, 1u), maxSrc), 0).x),
    );
    let oddX = (params.srcSize.x & 1u) != 0u && gid.x + 1u == params.dstSize.x;
    let oddY = (params.srcSize.y & 1u) != 0u && gid.y + 1u == params.dstSize.y;
    if (oddX) {
      d0 = min(d0, min(textureLoad(srcHiz, min(base + vec2<u32>(2u, 0u), maxSrc), 0).x, textureLoad(srcHiz, min(base + vec2<u32>(2u, 1u), maxSrc), 0).x));
    }
    if (oddY) {
      d0 = min(d0, min(textureLoad(srcHiz, min(base + vec2<u32>(0u, 2u), maxSrc), 0).x, textureLoad(srcHiz, min(base + vec2<u32>(1u, 2u), maxSrc), 0).x));
    }
    if (oddX && oddY) {
      d0 = min(d0, textureLoad(srcHiz, min(base + vec2<u32>(2u, 2u), maxSrc), 0).x);
    }
    textureStore(dstMip0, gid.xy, vec4<f32>(d0, 0.0, 0.0, 0.0));
  }

  reduceSpdTail(gid.xy, lid.xy, d0);
}
