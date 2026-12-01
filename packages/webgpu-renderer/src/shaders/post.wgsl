// post.wgsl — Final HDR composite: FXAA edge smoothing, half-res bloom blend,
// speed-reactive vignette, ACES filmic tone mapping, IGN dithering, and sRGB output.

struct PostUniforms {
  invSize: vec2<f32>,
  exposure: f32,
  bloomIntensity: f32,
  speedNorm: f32,
  flags: u32, // bit 0 = FXAA, bit 1 = bloom
  _pad0: u32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> post: PostUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;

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

fn acesFilmic(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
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
  let contrast = lumaMax - lumaMin;
  if (contrast < max(0.0312, lumaMax * 0.125)) {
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

@fragment
fn fs_post(fin: VsOut) -> @location(0) vec4<f32> {
  var hdr = sampleHdrFxaa(fin.uv);

  if ((post.flags & 2u) != 0u && post.bloomIntensity > 0.001) {
    let bloom = textureSampleLevel(bloomTex, linearSampler, fin.uv, 0.0).rgb;
    hdr = hdr + bloom * post.bloomIntensity;
  }

  // Subtle racing speed vignette (strengthens slightly past ~120 km/h)
  let centered = fin.uv * 2.0 - vec2<f32>(1.0);
  let r2 = dot(centered, centered);
  let vigStrength = 0.14 + 0.14 * clamp(post.speedNorm, 0.0, 1.0);
  hdr = hdr * (1.0 - r2 * vigStrength);

  var mapped = acesFilmic(hdr * post.exposure);
  mapped = srgbEncode(mapped);
  // 1-LSB triangular/IGN dither to eliminate 8-bit dark-sky banding
  mapped = clamp(mapped + vec3<f32>(ignDither(fin.pos.xy) / 255.0), vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(mapped, 1.0);
}
