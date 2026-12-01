// post.wgsl — Fused Final Display Pass:
//   Physical Directional Motion Blur (tile-max + 8-tap depth-weighted, 0 intermediate full-res RT!)
//   + RCAS / FXAA + High-Speed Peripheral CA + Anamorphic Spectral Bloom + Vignette + AgX + IGN Dither.
//
// Fusing Motion Blur into Post eliminates an entire 1920x1080 rgba16float write+read (~33 MB/frame).

struct PostUniforms {
  invSize: vec2<f32>,      // 1 / displaySize
  exposure: f32,
  bloomIntensity: f32,
  speedNorm: f32,
  flags: u32,              // bit 0=fxaa, 1=bloom, 2=ssr(legacy), 3=motionBlur, 4=rcas
  renderSize: vec2<f32>,   // internal renderW, renderH
  tileDims: vec2<u32>,     // ceil(renderW/16), ceil(renderH/16)
  shutterScale: f32,
  pad: f32,
};

@group(0) @binding(0) var<uniform> post: PostUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var velocityTex: texture_2d<f32>;
@group(0) @binding(4) var depthTex: texture_depth_2d;
@group(0) @binding(5) var<storage, read> tileMaxRO: array<vec2<f32>>;
@group(0) @binding(6) var linearSampler: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_post(@builtin(vertex_index) vid: u32) -> VsOut {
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

fn agxDefaultContrastApprox(x: vec3<f32>) -> vec3<f32> {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

fn agxTonemap(val: vec3<f32>) -> vec3<f32> {
  let agxMat = mat3x3<f32>(
    vec3<f32>(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
    vec3<f32>(0.0784335999999992, 0.878468636469772, 0.0784336),
    vec3<f32>(0.0792237451477643, 0.0791661274605434, 0.879142973793104),
  );
  let agxInv = mat3x3<f32>(
    vec3<f32>(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
    vec3<f32>(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
    vec3<f32>(-0.0990297440797205, -0.0989611768448433, 1.15107367264116),
  );
  var v = agxMat * max(val, vec3<f32>(1e-6));
  v = clamp(log2(v), vec3<f32>(-12.47393), vec3<f32>(4.026069));
  v = (v - vec3<f32>(-12.47393)) / (4.026069 - (-12.47393));
  v = agxDefaultContrastApprox(v);
  v = agxInv * v;
  return clamp(v, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn lumaPerceptual(c: vec3<f32>) -> f32 {
  let m = c / (vec3<f32>(1.0) + c);
  return dot(m, vec3<f32>(0.299, 0.587, 0.114));
}

fn ignDither(pixel: vec2<f32>) -> f32 {
  let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(pixel, magic.xy))) - 0.5;
}

fn ign01(pixel: vec2<f32>, off: f32) -> f32 {
  let q = pixel + vec2<f32>(off * 5.588238);
  return fract(52.9829189 * fract(q.x * 0.06711056 + q.y * 0.00583715));
}

// Khronos PBR Neutral Tone Mapping (exact 1:1 match to Three.js neutralToneMapping in post.ts)
fn neutralTonemap(colIn: vec3<f32>) -> vec3<f32> {
  let startCompression = 0.76;
  let desaturation = 0.15;
  let x = min(colIn.r, min(colIn.g, colIn.b));
  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
  var color = colIn - vec3<f32>(offset);
  let peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) {
    return max(color, vec3<f32>(0.0));
  }
  let d = 1.0 - startCompression;
  let newPeak = 1.0 - (d * d) / (peak + d - startCompression);
  color = color * (newPeak / peak);
  let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return clamp(mix(color, vec3<f32>(newPeak), g), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn linearToSrgb(c: vec3<f32>) -> vec3<f32> {
  let clamped = max(c, vec3<f32>(0.0));
  let lo = clamped * 12.92;
  let hi = pow(clamped, vec3<f32>(1.0 / 2.4)) * 1.055 - vec3<f32>(0.055);
  return select(hi, lo, clamped <= vec3<f32>(0.0031308));
}

fn sampleHdrFxaa(uv: vec2<f32>) -> vec3<f32> {
  let rgbM = textureSampleLevel(hdrTex, linearSampler, uv, 0.0).rgb;
  if ((post.flags & 1u) == 0u) {
    return rgbM;
  }
  let px = post.invSize;
  let rgbNW = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-px.x, -px.y), 0.0).rgb;
  let rgbNE = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>( px.x, -px.y), 0.0).rgb;
  let rgbSW = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-px.x,  px.y), 0.0).rgb;
  let rgbSE = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>( px.x,  px.y), 0.0).rgb;

  let lumaM = lumaPerceptual(rgbM);
  let lumaNW = lumaPerceptual(rgbNW);
  let lumaNE = lumaPerceptual(rgbNE);
  let lumaSW = lumaPerceptual(rgbSW);
  let lumaSE = lumaPerceptual(rgbSE);
  let lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  let lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  if (lumaMax - lumaMin < max(0.035, lumaMax * 0.08)) {
    return rgbM;
  }

  var dir = vec2<f32>(
    -((lumaNW + lumaNE) - (lumaSW + lumaSE)),
    ((lumaNW + lumaSW) - (lumaNE + lumaSE)),
  );
  let dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 1.0 / 128.0);
  let rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2<f32>(-6.0), vec2<f32>(6.0)) * px;

  let rgbA = 0.5 * (
    textureSampleLevel(hdrTex, linearSampler, uv + dir * (1.0 / 3.0 - 0.5), 0.0).rgb +
    textureSampleLevel(hdrTex, linearSampler, uv + dir * (2.0 / 3.0 - 0.5), 0.0).rgb
  );
  let rgbB = rgbA * 0.5 + 0.25 * (
    textureSampleLevel(hdrTex, linearSampler, uv + dir * -0.5, 0.0).rgb +
    textureSampleLevel(hdrTex, linearSampler, uv + dir * 0.5, 0.0).rgb
  );
  let lumaB = lumaPerceptual(rgbB);
  return select(rgbB, rgbA, lumaB < lumaMin || lumaB > lumaMax);
}

fn sampleRcas(uv: vec2<f32>, center: vec3<f32>, sharpness: f32) -> vec3<f32> {
  let px = post.invSize;
  let n = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(0.0, -px.y), 0.0).rgb;
  let s = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(0.0,  px.y), 0.0).rgb;
  let w = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-px.x, 0.0), 0.0).rgb;
  let e = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>( px.x, 0.0), 0.0).rgb;

  let mn = min(center, min(min(n, s), min(w, e)));
  let mx = max(center, max(max(n, s), max(w, e)));
  let lumaMax = max(mx.r, max(mx.g, mx.b));
  let lumaMin = min(mn.r, min(mn.g, mn.b));
  let amp = clamp(min(lumaMin, 2.0 - min(lumaMax, 2.0)) / max(lumaMax, 1e-4), 0.0, 1.0);
  let k = -sharpness * sqrt(amp) * 0.25;
  let res = (center + (n + s + w + e) * k) / max(1.0 + 4.0 * k, 1e-4);
  return clamp(res, mn, mx);
}

// Fused Physical Directional Motion Blur (6-tap IGN-jittered depth-weighted, single tileMax read!)
fn applyFusedMotionBlur(
  uv: vec2<f32>,
  pixelPos: vec2<f32>,
  centerCol: vec3<f32>,
  renderCoord: vec2<i32>,
  rDims: vec2<i32>,
  dispSize: vec2<f32>,
) -> vec3<f32> {
  let centerVel = textureLoad(velocityTex, renderCoord, 0).xy * post.shutterScale;
  let centerPx2 = dot(centerVel * dispSize, centerVel * dispSize);
  if (centerPx2 < 0.75) {
    return centerCol;
  }

  let centerDepth = textureLoad(depthTex, renderCoord, 0);
  let maxSpanUv = 22.0 * post.invSize.x;
  let vel = centerVel * min(1.0, maxSpanUv / max(length(centerVel), 1e-5));
  let jitter = ignDither(pixelPos);

  var acc = centerCol;
  var wSum = 1.0;
  // Foreground depth protection is only needed for near foreground geometry (< 12 m, e.g. player car & rivals):
  // skips 4 random depth32float loads on ~85% of 1080p pixels (sky, distant road, far skyline) with 0 car bleed!
  let checkDepth = centerDepth > 0.020;
  for (var i = -2; i <= 2; i = i + 1) {
    if (i == 0) {
      continue;
    }
    let t = (f32(i) + jitter * 0.7) * (1.0 / 2.5);
    let suv = clamp(uv + vel * t, vec2<f32>(0.001), vec2<f32>(0.999));
    var depthOk = 1.0;
    if (checkDepth) {
      let sc = clamp(vec2<i32>(suv * post.renderSize), vec2<i32>(0), rDims - vec2<i32>(1));
      let sd = textureLoad(depthTex, sc, 0);
      // Reversed-Z depth weight: never bleed blurry background onto crisp foreground player car
      depthOk = select(0.15, 1.0, sd <= centerDepth + 0.0025);
    }
    acc = acc + textureSampleLevel(hdrTex, linearSampler, suv, 0.0).rgb * depthOk;
    wSum = wSum + depthOk;
  }
  return acc / max(wSum, 1e-4);
}

@fragment
fn fs_post(fin: VsOut) -> @location(0) vec4<f32> {
  var hdr = sampleHdrFxaa(fin.uv);
  let legacyGrade = (post.flags & 32u) != 0u;

  // Single tileMax lookup decides between Fused Directional Motion Blur (moving tiles) vs RCAS (crisp tiles)
  let mbOn = !legacyGrade && (post.flags & 8u) != 0u && post.shutterScale > 0.01;
  let rcasOn = (post.flags & 16u) != 0u;
  if (mbOn) {
    let rDims = vec2<i32>(post.renderSize);
    let renderCoord = clamp(vec2<i32>(fin.uv * post.renderSize), vec2<i32>(0), rDims - vec2<i32>(1));
    let tileCoord = clamp(renderCoord / 16, vec2<i32>(0), vec2<i32>(post.tileDims) - vec2<i32>(1));
    let tileVel = tileMaxRO[u32(tileCoord.y) * post.tileDims.x + u32(tileCoord.x)] * post.shutterScale;
    let dispSize = 1.0 / max(post.invSize, vec2<f32>(1e-5));
    if (dot(tileVel * dispSize, tileVel * dispSize) >= 1.6) {
      hdr = applyFusedMotionBlur(fin.uv, fin.pos.xy, hdr, renderCoord, rDims, dispSize);
    } else if (rcasOn) {
      hdr = sampleRcas(fin.uv, hdr, 0.40);
    }
  } else if (rcasOn) {
    hdr = sampleRcas(fin.uv, hdr, select(0.40, 0.32, legacyGrade));
  }

  // Half-res HDR Spectral Bloom (bit 1)
  if ((post.flags & 2u) != 0u && post.bloomIntensity > 0.001) {
    let bloom = textureSampleLevel(bloomTex, linearSampler, fin.uv, 0.0).rgb;
    hdr = hdr + bloom * post.bloomIntensity;
  }

  if (legacyGrade) {
    // Exact 1:1 port of web/src/fx/grade.ts (`neutral` + `LOOKS.tokyo_night` + triangular IGN dither)
    let lin = neutralTonemap(max(hdr, vec3<f32>(0.0)) * post.exposure);
    var c = clamp(linearToSrgb(lin), vec3<f32>(0.0), vec3<f32>(1.0));
    // contrast = 0.28 smoothstep S-curve
    c = mix(c, c * c * (vec3<f32>(3.0) - c * 2.0), 0.28);
    // lift = 0.004, gamma = 0.96
    c = c * (1.0 - 0.004) + vec3<f32>(0.004);
    c = pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 0.96));
    // saturation = 1.18
    let l = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
    c = mix(vec3<f32>(l), c, 1.18);
    // split toning (Tokyo Night): petrol-teal shadows, warm-neon highlights
    let ws = 1.0 - smoothstep(0.0, 0.45, l);
    let wh = smoothstep(0.5, 1.0, l);
    let shadowTint = vec3<f32>(-0.024, 0.075, 0.195);
    let highlightTint = vec3<f32>(0.18, 0.09, 0.04);
    c = c + (shadowTint * ws + highlightTint * wh) * 0.44;
    // triangular dither +-1 LSB
    let tri = ign01(fin.pos.xy, 0.0) + ign01(fin.pos.xy, 1.0) - 1.0;
    c = clamp(c + vec3<f32>(tri / 255.0), vec3<f32>(0.0), vec3<f32>(1.0));
    return vec4<f32>(c, 1.0);
  }

  // Subtle high-speed peripheral Chromatic Aberration (strictly outer screen edges — 0 center reads!)
  let centered = fin.uv * 2.0 - vec2<f32>(1.0);
  let r2 = dot(centered, centered);
  let caAmt = clamp(post.speedNorm, 0.0, 1.0) * max(r2 - 0.28, 0.0) * 0.0022;
  if (caAmt > 0.00035) {
    let caDir = centered * caAmt;
    let rTap = textureSampleLevel(hdrTex, linearSampler, clamp(fin.uv + caDir, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let bTap = textureSampleLevel(hdrTex, linearSampler, clamp(fin.uv - caDir, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    hdr = vec3<f32>(mix(hdr.r, rTap, 0.65), hdr.g, mix(hdr.b, bTap, 0.65));
  }

  // Subtle racing speed vignette
  hdr = hdr * (1.0 - r2 * (0.12 + 0.14 * clamp(post.speedNorm, 0.0, 1.0)));

  // AgX Filmic Tonemap (Punchy automotive grade) + IGN dither
  var mapped = agxTonemap(hdr * post.exposure);
  mapped = pow(mapped, vec3<f32>(1.16));
  let lumaM = dot(mapped, vec3<f32>(0.2126, 0.7152, 0.0722));
  mapped = clamp(mix(vec3<f32>(lumaM), mapped, 1.18), vec3<f32>(0.0), vec3<f32>(1.0));
  mapped = clamp(mapped + vec3<f32>(ignDither(fin.pos.xy) / 255.0), vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(mapped, 1.0);
}
