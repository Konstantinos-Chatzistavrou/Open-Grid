// motion_blur.wgsl — Physical Per-Pixel Camera + Object Directional Reconstruction Motion Blur.
//
// Pass 1 (`cs_tile_max`): Computes 16x16 tile-max velocity into a compact velocity tile buffer.
// Pass 2 (`fs_motion_blur`): 10-tap depth-weighted directional reconstruction blur using both
//   per-pixel velocity and 3x3 neighbor tile-max velocity so overtaking rival cars, passing
//   guardrails, and spinning wheels blur cleanly without bleeding onto the player car.

struct MotionBlurUniforms {
  displaySize: vec2<f32>,
  renderSize: vec2<f32>,
  tileDims: vec2<u32>,
  shutterScale: f32,
  enabled: u32,
};

@group(0) @binding(0) var<uniform> mb: MotionBlurUniforms;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> tileMaxRW: array<vec2<f32>>;

@compute @workgroup_size(8, 8)
fn cs_tile_max(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= mb.tileDims.x || gid.y >= mb.tileDims.y) {
    return;
  }
  let base = gid.xy * 16u;
  let maxCoord = vec2<u32>(mb.renderSize) - vec2<u32>(1u);
  var bestV = vec2<f32>(0.0);
  var bestLen2 = 0.0;

  // Stride 2 inside each 16x16 tile (64 taps) -> ultra-fast, conservative max velocity
  for (var y = 0u; y < 16u; y = y + 2u) {
    for (var x = 0u; x < 16u; x = x + 2u) {
      let c = min(base + vec2<u32>(x, y), maxCoord);
      let v = textureLoad(velocityTex, c, 0).xy;
      let l2 = dot(v, v);
      if (l2 > bestLen2) {
        bestLen2 = l2;
        bestV = v;
      }
    }
  }
  tileMaxRW[gid.y * mb.tileDims.x + gid.x] = bestV;
}

@group(0) @binding(1) var colorTex: texture_2d<f32>;
@group(0) @binding(2) var velTexFS: texture_2d<f32>;
@group(0) @binding(3) var depthTexFS: texture_depth_2d;
@group(0) @binding(4) var<storage, read> tileMaxRO: array<vec2<f32>>;
@group(0) @binding(5) var linearSampler: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_mb(@builtin(vertex_index) vid: u32) -> VsOut {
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

@fragment
fn fs_motion_blur(fin: VsOut) -> @location(0) vec4<f32> {
  let centerCol = textureSampleLevel(colorTex, linearSampler, fin.uv, 0.0).rgb;
  if (mb.enabled == 0u || mb.shutterScale <= 0.01) {
    return vec4<f32>(centerCol, 1.0);
  }

  let renderCoord = clamp(
    vec2<i32>(fin.uv * mb.renderSize),
    vec2<i32>(0),
    vec2<i32>(mb.renderSize) - vec2<i32>(1),
  );
  let centerVel = textureLoad(velTexFS, renderCoord, 0).xy * mb.shutterScale;
  let centerDepth = textureLoad(depthTexFS, renderCoord, 0);

  // 3x3 neighbor tile max velocity
  let tileCoord = vec2<i32>(renderCoord / 16);
  let maxTile = vec2<i32>(mb.tileDims) - vec2<i32>(1);
  var domVel = centerVel;
  var domLen2 = dot(centerVel, centerVel);
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let tc = clamp(tileCoord + vec2<i32>(dx, dy), vec2<i32>(0), maxTile);
      let tv = tileMaxRO[u32(tc.y) * mb.tileDims.x + u32(tc.x)] * mb.shutterScale;
      let l2 = dot(tv, tv);
      if (l2 > domLen2) {
        domLen2 = l2;
        domVel = tv;
      }
    }
  }

  let domPx = length(domVel * mb.displaySize);
  let centerPx = length(centerVel * mb.displaySize);
  // Early out on stationary car body / low-velocity tiles
  if (domPx < 1.25 || centerPx < 0.75) {
    return vec4<f32>(centerCol, 1.0);
  }

  // Cap maximum blur span to 24 display pixels to keep road details readable
  let maxSpanUv = 24.0 / max(mb.displaySize.x, 1.0);
  let vel = centerVel * min(1.0, maxSpanUv / max(length(centerVel), 1e-5));

  let jitter = fract(52.9829189 * fract(dot(fin.pos.xy, vec2<f32>(0.06711056, 0.00583715)))) - 0.5;
  var acc = centerCol;
  var wSum = 1.0;

  // 10-tap depth-weighted directional reconstruction (prevents background blur leaking onto player car)
  for (var i = -5; i <= 5; i = i + 1) {
    if (i == 0) {
      continue;
    }
    let t = (f32(i) + jitter * 0.65) / 5.0;
    let suv = clamp(fin.uv + vel * t * 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
    let sc = clamp(vec2<i32>(suv * mb.renderSize), vec2<i32>(0), vec2<i32>(mb.renderSize) - vec2<i32>(1));
    let sd = textureLoad(depthTexFS, sc, 0);
    // In Reversed-Z, larger depth = closer to camera. Reject closer foreground leaking onto background,
    // and reject background leaking onto foreground car.
    let depthOk = smoothstep(0.015, 0.0, abs(sd - centerDepth) / max(centerDepth, 0.001));
    let w = (1.0 - abs(t) * 0.55) * mix(0.15, 1.0, depthOk);
    acc = acc + textureSampleLevel(colorTex, linearSampler, suv, 0.0).rgb * w;
    wSum = wSum + w;
  }

  return vec4<f32>(acc / wSum, 1.0);
}
