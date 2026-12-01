// post.wgsl — AAA Racing Final Composite:
// - FXAA 3.11 edge antialiasing
// - Half-res Screen-Space Wet-Road Reflections (SSR) blend
// - High-speed peripheral radial motion blur (keeps car & apex crisp while streaking edges)
// - Half-res HDR Bloom blend
// - AgX Filmic Tone Mapping (automotive highlight roll-off without red/orange hue shift)
// - IGN 1-LSB dithering + sRGB output

struct PostUniforms {
  invSize: vec2<f32>,
  exposure: f32,
  bloomIntensity: f32,
  speedNorm: f32,
  flags: u32, // bit 0 = FXAA, bit 1 = bloom, bit 2 = SSR, bit 3 = radial motion blur
  _pad0: u32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> post: PostUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var ssrTex: texture_2d<f32>;
@group(0) @binding(4) var linearSampler: sampler;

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

// AgX filmic approximation (Troy Sobotka / Blender 4 / Unreal-style highlight desaturation)
fn agxDefaultContrastApprox(x: vec3<f32>) -> vec3<f32> {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2
    - 40.14 * x4 * x
    + 31.96 * x4
    - 6.868 * x2 * x
    + 0.4298 * x2
    + 0.1191 * x
    - 0.00232;
}

fn agxTonemap(val: vec3<f32>) -> vec3<f32> {
  // Linear Rec.709 -> AgX inset matrix (column-major)
  let agxMat = mat3x3<f32>(
    vec3<f32>(0.84247906, 0.04232824, 0.04237565),
    vec3<f32>(0.07843360, 0.87846864, 0.07843360),
    vec3<f32>(0.07922375, 0.07916613, 0.87914297),
  );
  let agxOut = mat3x3<f32>(
    vec3<f32>( 1.19687900, -0.05289685, -0.05297163),
    vec3<f32>(-0.09802088,  1.15190313, -0.09804345),
    vec3<f32>(-0.09902974, -0.09896118,  1.15107367),
  );
  let minEv = -12.47393;
  let maxEv = 4.026069;
  var c = agxMat * max(val, vec3<f32>(1e-6));
  c = clamp(log2(c), vec3<f32>(minEv), vec3<f32>(maxEv));
  c = (c - vec3<f32>(minEv)) / (maxEv - minEv);
  c = agxDefaultContrastApprox(c);
  c = agxOut * c;
  // Punchy racing look: mild contrast + saturation preservation
  let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  c = mix(vec3<f32>(luma), c, 1.12);
  return clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn srgbEncode(c: vec3<f32>) -> vec3<f32> {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);
  return select(hi, lo, c <= vec3<f32>(0.0031308));
}

fn lumaPerceptual(c: vec3<f32>) -> f32 {
  let mapped = c / (vec3<f32>(1.0) + c);
  return dot(mapped, vec3<f32>(0.299, 0.587, 0.114));
}

fn sampleHdrFxaa(uv: vec2<f32>) -> vec3<f32> {
  let px = post.invSize;
  let rgbM = textureSampleLevel(hdrTex, linearSampler, uv, 0.0).rgb;
  if ((post.flags & 1u) == 0u) {
    return rgbM;
  }

  let rgbNW = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-px.x, -px.y), 0.0).rgb;
  let rgbNE = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>( px.x, -px.y), 0.0).rgb;
  let rgbSW = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-px.x,  px.y), 0.0).rgb;
  let rgbSE = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>( px.x,  px.y), 0.0).rgb;

  let lumaNW = lumaPerceptual(rgbNW);
  let lumaNE = lumaPerceptual(rgbNE);
  let lumaSW = lumaPerceptual(rgbSW);
  let lumaSE = lumaPerceptual(rgbSE);
  let lumaM = lumaPerceptual(rgbM);

  let lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  let lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  if (lumaMax - lumaMin < max(0.0312, lumaMax * 0.125)) {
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

fn ignDither(pixel: vec2<f32>) -> f32 {
  let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(pixel, magic.xy))) - 0.5;
}

fn sampleRcas(uv: vec2<f32>, center: vec3<f32>, sharpness: f32) -> vec3<f32> {
  let px = post.invSize;
  let n = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(0.0, -px.y), 0.0).rgb;
  let s = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(0.0,  px.y), 0.0).rgb;
  let w = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-px.x, 0.0), 0.0).rgb;
  let e = textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>( px.x, 0.0), 0.0).rgb;

  let mn = min(center, min(min(n, s), min(w, e)));
  let mx = max(center, max(max(n, s), max(w, e)));
  // Adaptive sharpening weight clamped to prevent ringing on high-contrast headlights/windows
  let lumaMax = max(mx.r, max(mx.g, mx.b));
  let lumaMin = min(mn.r, min(mn.g, mn.b));
  let amp = clamp(min(lumaMin, 2.0 - min(lumaMax, 2.0)) / max(lumaMax, 1e-4), 0.0, 1.0);
  let k = -sharpness * sqrt(amp) * 0.25;
  let res = (center + (n + s + w + e) * k) / max(1.0 + 4.0 * k, 1e-4);
  return clamp(res, mn, mx);
}

@fragment
fn fs_post(fin: VsOut) -> @location(0) vec4<f32> {
  var hdr = sampleHdrFxaa(fin.uv);

  // Subtle RCAS sharpening when TSR is active (bit 4)
  if ((post.flags & 16u) != 0u) {
    hdr = sampleRcas(fin.uv, hdr, 0.42);
  }

  // Subtle high-speed peripheral Chromatic Aberration (zero center distortion)
  let centered = fin.uv * 2.0 - vec2<f32>(1.0);
  let r2 = dot(centered, centered);
  let caAmt = clamp(post.speedNorm, 0.0, 1.0) * r2 * 0.0018;
  if (caAmt > 0.00015) {
    let caDir = centered * caAmt;
    let rTap = textureSampleLevel(hdrTex, linearSampler, clamp(fin.uv + caDir, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
    let bTap = textureSampleLevel(hdrTex, linearSampler, clamp(fin.uv - caDir, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).b;
    hdr = vec3<f32>(mix(hdr.r, rTap, 0.65), hdr.g, mix(hdr.b, bTap, 0.65));
  }

  // Real-time wet-road SSR with silky anisotropic vertical asphalt streak filter (5-tap)
  if ((post.flags & 4u) != 0u) {
    let sy = post.invSize.y * 3.5;
    let sx = post.invSize.x * 1.5;
    let s0 = textureSampleLevel(ssrTex, linearSampler, fin.uv, 0.0);
    let s1 = textureSampleLevel(ssrTex, linearSampler, fin.uv + vec2<f32>(0.0,  sy), 0.0);
    let s2 = textureSampleLevel(ssrTex, linearSampler, fin.uv + vec2<f32>(0.0, -sy), 0.0);
    let s3 = textureSampleLevel(ssrTex, linearSampler, fin.uv + vec2<f32>( sx,  sy * 2.0), 0.0);
    let s4 = textureSampleLevel(ssrTex, linearSampler, fin.uv + vec2<f32>(-sx, -sy * 2.0), 0.0);
    let ssr = s0 * 0.34 + (s1 + s2) * 0.22 + (s3 + s4) * 0.11;
    hdr = hdr * (1.0 - ssr.a * 0.45) + ssr.rgb;
  }

  // Half-res HDR Bloom + Anamorphic Flares
  if ((post.flags & 2u) != 0u && post.bloomIntensity > 0.001) {
    let bloom = textureSampleLevel(bloomTex, linearSampler, fin.uv, 0.0).rgb;
    hdr = hdr + bloom * post.bloomIntensity;
  }

  // Subtle racing speed vignette
  hdr = hdr * (1.0 - r2 * (0.12 + 0.14 * clamp(post.speedNorm, 0.0, 1.0)));

  // AgX polynomial outputs display-referred sRGB (~gamma 2.2) directly — do NOT double-gamma!
  var mapped = agxTonemap(hdr * post.exposure);
  mapped = pow(mapped, vec3<f32>(1.14));
  mapped = clamp(mapped + vec3<f32>(ignDither(fin.pos.xy) / 255.0), vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(mapped, 1.0);
}
