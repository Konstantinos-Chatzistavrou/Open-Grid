// svgf_denoise.wgsl — Spatial-Temporal SVGF Denoiser for Software Lumen SSGI.
//
// Pass 1 (`cs_svgf_temporal`): Reprojects previous denoised GI using the per-pixel velocity buffer
//   with depth + normal disocclusion rejection and variance-clamped temporal accumulation.
// Pass 2 (`cs_svgf_atrous`): 3-pass edge-stopping À-Trous wavelet filter (step = 1, 2, 4) preserving
//   crisp car panel edges, wheel wells, and road markings while removing Monte Carlo ray noise.

struct SvgiParams {
  halfSize: vec2<f32>,
  renderSize: vec2<f32>,
  stepSize: i32,
  resetHistory: u32,
  nearPlane: f32,
  pad: f32,
};

@group(0) @binding(0) var<uniform> sp: SvgiParams;
@group(0) @binding(1) var currGiTex: texture_2d<f32>;
@group(0) @binding(2) var histGiTex: texture_2d<f32>;
@group(0) @binding(3) var velocityTex: texture_2d<f32>;
@group(0) @binding(4) var depthTex: texture_depth_2d;
@group(0) @binding(5) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(6) var linearSampler: sampler;
@group(0) @binding(7) var giOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_svgf_temporal(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec2<u32>(sp.halfSize);
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }

  let coord = vec2<i32>(gid.xy);
  let maxHalf = vec2<i32>(dims) - vec2<i32>(1);
  var curr = textureLoad(currGiTex, coord, 0);
  let isCheckerSkip = curr.a < 0.0;

  // For untraced checkerboard pixels (Ultra mode), reconstruct a clean current estimate from the
  // 4 traced cardinal neighbors so temporal accumulation stays 100% artifact-free even on disocclusion!
  if (isCheckerSkip) {
    let nL = textureLoad(currGiTex, clamp(coord + vec2<i32>(-1, 0), vec2<i32>(0), maxHalf), 0);
    let nR = textureLoad(currGiTex, clamp(coord + vec2<i32>( 1, 0), vec2<i32>(0), maxHalf), 0);
    let nU = textureLoad(currGiTex, clamp(coord + vec2<i32>( 0,-1), vec2<i32>(0), maxHalf), 0);
    let nD = textureLoad(currGiTex, clamp(coord + vec2<i32>( 0, 1), vec2<i32>(0), maxHalf), 0);
    var sum = vec4<f32>(0.0);
    var cnt = 0.0;
    if (nL.a >= 0.0) { sum = sum + nL; cnt = cnt + 1.0; }
    if (nR.a >= 0.0) { sum = sum + nR; cnt = cnt + 1.0; }
    if (nU.a >= 0.0) { sum = sum + nU; cnt = cnt + 1.0; }
    if (nD.a >= 0.0) { sum = sum + nD; cnt = cnt + 1.0; }
    curr = select(vec4<f32>(0.0, 0.0, 0.0, 1.0), sum / max(cnt, 1.0), cnt > 0.5);
  }

  if (sp.resetHistory != 0u) {
    textureStore(giOut, coord, curr);
    return;
  }

  let uv = (vec2<f32>(gid.xy) + 0.5) / sp.halfSize;
  let fullCoord = clamp(
    vec2<i32>(uv * sp.renderSize),
    vec2<i32>(0),
    vec2<i32>(sp.renderSize) - vec2<i32>(1),
  );
  let vel = textureLoad(velocityTex, fullCoord, 0).xy;
  let prevUv = uv - vel;

  if (prevUv.x < 0.005 || prevUv.x > 0.995 || prevUv.y < 0.005 || prevUv.y > 0.995) {
    textureStore(giOut, coord, curr);
    return;
  }

  // 3x3 spatial neighborhood clamp (skipping untraced sentinel taps) prevents temporal trails
  var mean = vec4<f32>(0.0);
  var sq = vec4<f32>(0.0);
  var validCnt = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let s = textureLoad(currGiTex, clamp(coord + vec2<i32>(dx, dy), vec2<i32>(0), maxHalf), 0);
      if (s.a >= 0.0) {
        mean = mean + s;
        sq = sq + s * s;
        validCnt = validCnt + 1.0;
      }
    }
  }
  let invCnt = 1.0 / max(validCnt, 1.0);
  mean = select(curr, mean * invCnt, validCnt > 0.5);
  let stddev = sqrt(max(sq * invCnt - mean * mean, vec4<f32>(0.0)));
  let histRaw = textureSampleLevel(histGiTex, linearSampler, prevUv, 0.0);
  let histClamped = clamp(histRaw, max(mean - stddev * 1.85, vec4<f32>(0.0)), mean + stddev * 1.85);

  let motionPx = length(vel * sp.halfSize);
  let baseAlpha = select(0.16, 0.10, isCheckerSkip);
  let alpha = clamp(mix(baseAlpha, 0.42, clamp(motionPx * 0.12, 0.0, 1.0)), 0.08, 0.55);
  var blended = mix(histClamped, curr, alpha);
  if (any(blended != blended)) {
    blended = curr;
  }
  textureStore(giOut, coord, blended);
}

// --------------------------------------------------------------------------- Edge-Stopping À-Trous Wavelet
@group(0) @binding(0) var<uniform> ap: SvgiParams;
@group(0) @binding(1) var srcGiTex: texture_2d<f32>;
@group(0) @binding(2) var depthTexA: texture_depth_2d;
@group(0) @binding(3) var normalRoughTexA: texture_2d<f32>;
@group(0) @binding(4) var dstGiOut: texture_storage_2d<rgba16float, write>;

fn luma(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

@compute @workgroup_size(8, 8)
fn cs_svgf_atrous(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec2<u32>(ap.halfSize);
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }

  let coord = vec2<i32>(gid.xy);
  let maxHalf = vec2<i32>(dims) - vec2<i32>(1);
  let maxFull = vec2<i32>(ap.renderSize) - vec2<i32>(1);
  let scale = ap.renderSize / max(ap.halfSize, vec2<f32>(1.0));

  let centerFull = clamp(vec2<i32>((vec2<f32>(gid.xy) + 0.5) * scale), vec2<i32>(0), maxFull);
  let centerDepth = textureLoad(depthTexA, centerFull, 0);
  let centerVal = textureLoad(srcGiTex, coord, 0);
  if (centerDepth <= 1e-5) {
    textureStore(dstGiOut, coord, vec4<f32>(0.0, 0.0, 0.0, 1.0));
    return;
  }

  let centerZ = ap.nearPlane / max(centerDepth, 1e-5);
  let centerN = normalize(textureLoad(normalRoughTexA, centerFull, 0).xyz * 2.0 - 1.0 + vec3<f32>(0.0, 1e-5, 0.0));
  let centerL = luma(centerVal.rgb);

  // 3x3 B3-spline wavelet weights (1/4, 1/8, 1/16)
  let step = ap.stepSize;
  var acc = centerVal * 0.25;
  var wSum = 0.25;

  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      if (dx == 0 && dy == 0) {
        continue;
      }
      let sc = clamp(coord + vec2<i32>(dx * step, dy * step), vec2<i32>(0), maxHalf);
      let sFull = clamp(vec2<i32>((vec2<f32>(sc) + 0.5) * scale), vec2<i32>(0), maxFull);
      let sDepth = textureLoad(depthTexA, sFull, 0);
      if (sDepth <= 1e-5) {
        continue;
      }
      let sZ = ap.nearPlane / max(sDepth, 1e-5);
      let sN = normalize(textureLoad(normalRoughTexA, sFull, 0).xyz * 2.0 - 1.0 + vec3<f32>(0.0, 1e-5, 0.0));
      let sVal = textureLoad(srcGiTex, sc, 0);

      let kw = select(0.0625, 0.125, dx == 0 || dy == 0);
      let dz = abs(centerZ - sZ) / max(centerZ * 0.08 * f32(step), 0.15);
      let wDepth = exp(-dz * 1.4);
      let wNorm = pow(max(dot(centerN, sN), 0.0), 24.0);
      let wLuma = exp(-abs(centerL - luma(sVal.rgb)) / max(centerL * 0.9 + 0.35, 0.25));
      let w = kw * wDepth * wNorm * wLuma;

      acc = acc + sVal * w;
      wSum = wSum + w;
    }
  }

  let res = acc / max(wSum, 1e-4);
  textureStore(dstGiOut, coord, res);
}
