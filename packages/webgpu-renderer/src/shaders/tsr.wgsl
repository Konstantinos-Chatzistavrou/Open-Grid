// tsr.wgsl — UE 5.8-style Temporal Super Resolution (TSR) upscaler + antialiasing.
//
// Upsamples internal `renderW x renderH` jittered HDR color to full display resolution `displayW x displayH`:
//   - 3x3 closest-depth (Reversed-Z max) velocity dilation for crisp moving-car silhouettes
//   - 5-tap Catmull-Rom bicubic history sampling (sharp lane markings & skyscraper windows)
//   - Velocity-adaptive YCoCg variance clipping (zero ghosting at 250+ km/h)
//   - Reactive mask blending for rain, tyre spray, and glowing emissives

struct TsrUniforms {
  displaySize: vec2<f32>,
  renderSize: vec2<f32>,
  jitterPx: vec2<f32>, // sub-pixel jitter in render-pixel units (-0.5..+0.5)
  resetHistory: u32,
  flags: u32,
};

@group(0) @binding(0) var<uniform> tsr: TsrUniforms;
@group(0) @binding(1) var currHdr: texture_2d<f32>;      // rgba16float (rgb = HDR, a = reactive 0..1)
@group(0) @binding(2) var historyHdr: texture_2d<f32>;   // rgba16float display-res previous TSR output
@group(0) @binding(3) var velocityTex: texture_2d<f32>;  // rg16float (currUv - prevUv)
@group(0) @binding(4) var depthTex: texture_depth_2d;    // depth32float Reversed-Z
@group(0) @binding(5) var linearSampler: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_tsr(@builtin(vertex_index) vid: u32) -> VsOut {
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

fn rgbToYCoCg(c: vec3<f32>) -> vec3<f32> {
  let y = 0.25 * c.r + 0.5 * c.g + 0.25 * c.b;
  let co = 0.5 * c.r - 0.5 * c.b;
  let cg = -0.25 * c.r + 0.5 * c.g - 0.25 * c.b;
  return vec3<f32>(y, co, cg);
}

fn yCoCgToRgb(ycc: vec3<f32>) -> vec3<f32> {
  let tmp = ycc.x - ycc.z;
  return max(vec3<f32>(tmp + ycc.y, ycc.x + ycc.z, tmp - ycc.y), vec3<f32>(0.0));
}

// Reinhard reversible luminance compression prevents bright HDR highlights from blowing up variance bounds
fn tonemapWeight(c: vec3<f32>) -> vec3<f32> {
  let l = max(c.r, max(c.g, c.b));
  return c / (1.0 + l);
}

fn untonemapWeight(c: vec3<f32>) -> vec3<f32> {
  let l = min(max(c.r, max(c.g, c.b)), 0.992);
  return c / max(1.0 - l, 0.008);
}

// 5-tap Catmull-Rom bicubic filter (Filmic SMAA / UE TSR standard)
fn sampleHistoryCatmullRom(uv: vec2<f32>) -> vec3<f32> {
  let texSize = tsr.displaySize;
  let invTex = 1.0 / texSize;
  let samplePos = uv * texSize;
  let tc1 = floor(samplePos - 0.5) + 0.5;
  let f = samplePos - tc1;
  let f2 = f * f;
  let f3 = f2 * f;

  let w0 = f2 - 0.5 * (f3 + f);
  let w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  let w3 = 0.5 * (f3 - f2);
  let w2 = 1.0 - w0 - w1 - w3;

  let w12 = w1 + w2;
  let tc0 = (tc1 - 1.0) * invTex;
  let tc3 = (tc1 + 2.0) * invTex;
  let tc12 = (tc1 + w2 / max(w12, vec2<f32>(1e-4))) * invTex;

  let c0 = textureSampleLevel(historyHdr, linearSampler, clamp(vec2<f32>(tc12.x, tc0.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let c1 = textureSampleLevel(historyHdr, linearSampler, clamp(vec2<f32>(tc0.x, tc12.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let c2 = textureSampleLevel(historyHdr, linearSampler, clamp(vec2<f32>(tc12.x, tc12.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let c3 = textureSampleLevel(historyHdr, linearSampler, clamp(vec2<f32>(tc3.x, tc12.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let c4 = textureSampleLevel(historyHdr, linearSampler, clamp(vec2<f32>(tc12.x, tc3.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;

  let s0 = w12.x * w0.y;
  let s1 = w0.x * w12.y;
  let s2 = w12.x * w12.y;
  let s3 = w3.x * w12.y;
  let s4 = w12.x * w3.y;
  let total = max(s0 + s1 + s2 + s3 + s4, 1e-4);
  return max((c0 * s0 + c1 * s1 + c2 * s2 + c3 * s3 + c4 * s4) / total, vec3<f32>(0.0));
}

@fragment
fn fs_tsr(fin: VsOut) -> @location(0) vec4<f32> {
  let renderDims = vec2<i32>(tsr.renderSize);
  let maxCoord = renderDims - vec2<i32>(1);
  let baseCoord = clamp(vec2<i32>(floor(fin.uv * tsr.renderSize)), vec2<i32>(0), maxCoord);

  // 1. 3x3 neighborhood stats (YCoCg variance) + closest-depth (Reversed-Z max) velocity dilation
  var bestDepth = -1.0;
  var bestVelCoord = baseCoord;
  var m1 = vec3<f32>(0.0);
  var m2 = vec3<f32>(0.0);
  var maxReactive = 0.0;

  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let c = clamp(baseCoord + vec2<i32>(dx, dy), vec2<i32>(0), maxCoord);
      let d = textureLoad(depthTex, c, 0);
      if (d > bestDepth) {
        bestDepth = d;
        bestVelCoord = c;
      }
      let tap = textureLoad(currHdr, c, 0);
      maxReactive = max(maxReactive, tap.a);
      let ycc = rgbToYCoCg(tonemapWeight(max(tap.rgb, vec3<f32>(0.0))));
      m1 = m1 + ycc;
      m2 = m2 + ycc * ycc;
    }
  }

  let mean = m1 / 9.0;
  let variance = max(m2 / 9.0 - mean * mean, vec3<f32>(0.0));
  let stddev = sqrt(variance);

  // Unjittered current sample at exact display pixel location
  let invRender = 1.0 / tsr.renderSize;
  let unjitteredUv = clamp(fin.uv - tsr.jitterPx * invRender, vec2<f32>(0.0), vec2<f32>(1.0));
  let currSample = max(textureSampleLevel(currHdr, linearSampler, unjitteredUv, 0.0).rgb, vec3<f32>(0.0));

  if (tsr.resetHistory != 0u) {
    return vec4<f32>(currSample, 1.0);
  }

  // 2. Reproject history via dilated closest-depth velocity
  let vel = textureLoad(velocityTex, bestVelCoord, 0).xy;
  let prevUv = fin.uv - vel;
  let outOfBounds = prevUv.x < 0.001 || prevUv.x > 0.999 || prevUv.y < 0.001 || prevUv.y > 0.999;
  if (outOfBounds) {
    return vec4<f32>(currSample, 1.0);
  }

  let rawHist = sampleHistoryCatmullRom(prevUv);
  let histYcc = rgbToYCoCg(tonemapWeight(rawHist));
  let currYcc = rgbToYCoCg(tonemapWeight(currSample));

  // Velocity-adaptive variance clipping (tighter when moving fast to prevent ghosting)
  let velPx = length(vel * tsr.displaySize);
  let gamma = mix(1.35, 0.78, clamp(velPx / 18.0, 0.0, 1.0));
  let boxMin = mean - stddev * gamma;
  let boxMax = mean + stddev * gamma;
  let clippedHistYcc = clamp(histYcc, boxMin, boxMax);

  // Reactive & velocity-aware blend weight
  let baseBlend = mix(0.08, 0.22, clamp(velPx / 24.0, 0.0, 1.0));
  let alpha = clamp(max(baseBlend, maxReactive * 0.65), 0.07, 0.85);
  let blendedYcc = mix(clippedHistYcc, currYcc, alpha);
  let finalRgb = untonemapWeight(yCoCgToRgb(blendedYcc));

  // NaN / Inf guard
  let safeRgb = select(currSample, finalRgb, all(finalRgb == finalRgb) && all(finalRgb < vec3<f32>(65000.0)));
  return vec4<f32>(max(safeRgb, vec3<f32>(0.0)), 1.0);
}
