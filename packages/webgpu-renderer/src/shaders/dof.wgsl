// dof.wgsl — Cinematic Bokeh Depth-of-Field Pass (active in Orbit / Photomode or toggled via `O`).
//
// 12-tap rotated Vogel-disk circular bokeh weighted by physical Circle-of-Confusion (CoC)
// relative to the hero car's focal distance, preserving razor-sharp focus on the car body while
// softly blooming background skyscrapers & bokeh streetlamp orbs.

struct DofUniforms {
  invSize: vec2<f32>,
  focusDist: f32,
  aperture: f32,      // CoC radius scale (pixels)
  nearPlane: f32,
  enabled: u32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> dof: DofUniforms;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var linearSampler: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_dof(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let xy = p[vid];
  var out: VsOut;
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}

fn computeCoc(linearZ: f32) -> f32 {
  let diff = abs(linearZ - dof.focusDist) / max(linearZ, 1.0);
  // Subtle dead-zone around the hero car so the whole vehicle stays tack-sharp
  return clamp((diff - 0.14) * dof.aperture, 0.0, 11.0);
}

@fragment
fn fs_dof(fin: VsOut) -> @location(0) vec4<f32> {
  let centerCol = textureSampleLevel(srcTex, linearSampler, fin.uv, 0.0).rgb;
  if (dof.enabled == 0u || dof.aperture <= 0.01) {
    return vec4<f32>(centerCol, 1.0);
  }

  let depthDims = vec2<f32>(textureDimensions(depthTex, 0));
  let dCoord = clamp(vec2<i32>(fin.uv * depthDims), vec2<i32>(0), vec2<i32>(depthDims) - vec2<i32>(1));
  let centerDepth = textureLoad(depthTex, dCoord, 0);
  let centerZ = select(250.0, dof.nearPlane / max(centerDepth, 1e-5), centerDepth > 1e-5);
  let centerCoc = computeCoc(centerZ);
  if (centerCoc < 0.35) {
    return vec4<f32>(centerCol, 1.0);
  }

  let rot = fract(52.9829189 * fract(dot(fin.pos.xy, vec2<f32>(0.06711056, 0.00583715)))) * 6.2831853;
  var acc = centerCol;
  var wSum = 1.0;

  // 12-tap Vogel-disk bokeh kernel with highlight-preserving optical weight
  for (var i = 0u; i < 12u; i = i + 1u) {
    let r = sqrt((f32(i) + 0.5) / 12.0);
    let theta = f32(i) * 2.39996323 + rot;
    let off = vec2<f32>(cos(theta), sin(theta)) * (r * centerCoc) * dof.invSize;
    let suv = clamp(fin.uv + off, vec2<f32>(0.001), vec2<f32>(0.999));

    let sc = clamp(vec2<i32>(suv * depthDims), vec2<i32>(0), vec2<i32>(depthDims) - vec2<i32>(1));
    let sd = textureLoad(depthTex, sc, 0);
    let sz = select(250.0, dof.nearPlane / max(sd, 1e-5), sd > 1e-5);
    let sCoc = computeCoc(sz);

    // Prevent sharp foreground car from bleeding into soft background
    let bgMask = select(1.0, clamp(sCoc / max(centerCoc, 0.01), 0.0, 1.0), sz < centerZ - 0.8);
    let col = textureSampleLevel(srcTex, linearSampler, suv, 0.0).rgb;
    let bokehBoost = 1.0 + clamp(max(col.r, max(col.g, col.b)) - 1.0, 0.0, 2.5) * 0.35;
    let w = bgMask * bokehBoost;
    acc = acc + col * w;
    wSum = wSum + w;
  }

  let res = acc / max(wSum, 1e-4);
  return vec4<f32>(max(res, vec3<f32>(0.0)), 1.0);
}
