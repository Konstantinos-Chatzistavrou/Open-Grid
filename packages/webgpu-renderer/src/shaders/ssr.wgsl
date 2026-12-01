// ssr.wgsl — Full-Surface Roughness-Aware Hi-Z Glossy Screen-Space Reflections + Temporal Resolve.
//
// Upgraded from wet-road-only to full-surface glossy reflections (car paint, chrome, wet asphalt,
// skyscraper glass facades):
//   - Reads `normalRoughTex` for exact per-pixel normal + roughness
//   - Importance-samples a roughness-driven GGX lobe with spatiotemporal IGN noise
//   - Traces hierarchically through the Reversed-Z Hi-Z min-depth pyramid + binary refinement
//   - Falls back smoothly to the dynamic 256x256 pre-filtered Car Reflection Cubemap on screen-edge/miss
//   - Temporally stabilizes stochastic GGX jitter using the `rg16float` velocity buffer

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  prevViewProj: mat4x4<f32>,
  shadowViewProj0: mat4x4<f32>,
  shadowViewProj1: mat4x4<f32>,
  frustumPlanes: array<vec4<f32>, 6>,
  cameraPos: vec4<f32>,
  prevCameraPos: vec4<f32>,
  camRight: vec4<f32>,
  camUp: vec4<f32>,
  camForward: vec4<f32>,
  sunDirIntensity: vec4<f32>,
  sunColorWetness: vec4<f32>,
  skyHorizonNight: vec4<f32>,
  skyZenithExposure: vec4<f32>,
  groundFogDensity: vec4<f32>,
  fogColorSpeed: vec4<f32>,
  screenParams: vec4<f32>,
  shadowParams: vec4<f32>,
  counts: vec4<u32>,
  lodJitter: vec4<f32>,
};

struct SsrParams {
  halfSize: vec2<f32>,
  renderSize: vec2<f32>,
  maxSteps: u32,
  frameIndex: u32,
  resetHistory: u32,
  pad: u32,
  planarViewProj: mat4x4<f32>,
  carPosIntensity: vec4<f32>, // xyz = playerCarPos, w = planarIntensity (0 = off)
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sp: SsrParams;
@group(0) @binding(2) var hdrTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(5) var hizTex: texture_2d<f32>;
@group(0) @binding(6) var velocityTex: texture_2d<f32>;
@group(0) @binding(7) var histSsrTex: texture_2d<f32>;
@group(0) @binding(8) var envCubeTex: texture_cube<f32>;
@group(0) @binding(9) var linearSampler: sampler;
@group(0) @binding(10) var planarTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_ssr(@builtin(vertex_index) vid: u32) -> VsOut {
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

const PI: f32 = 3.14159265359;

fn ign(pixel: vec2<f32>, frameIdx: u32) -> f32 {
  let p = pixel + vec2<f32>(f32(frameIdx % 64u) * 5.588238, f32(frameIdx % 64u) * 2.718281);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn ssrHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(0.1031, 0.1030));
  q = q + dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}

fn ssrNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(ssrHash21(i), ssrHash21(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(ssrHash21(i + vec2<f32>(0.0, 1.0)), ssrHash21(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

fn reconstructWorldPos(uv: vec2<f32>, depth: f32) -> vec3<f32> {
  let linearZ = frame.cameraPos.w / max(depth, 1e-6);
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let rayDir =
    frame.camForward.xyz +
    frame.camRight.xyz * (ndc.x * frame.camRight.w) +
    frame.camUp.xyz * (ndc.y * frame.camUp.w);
  return frame.cameraPos.xyz + rayDir * linearZ;
}

fn sampleGgxHalfVector(u1: f32, u2: f32, N: vec3<f32>, roughness: f32) -> vec3<f32> {
  // Bias GGX sampling toward the specular peak to cut variance cleanly
  let a = roughness * roughness;
  let u1Clamped = u1 * 0.72;
  let phi = 2.0 * PI * u2;
  let cosTheta = sqrt((1.0 - u1Clamped) / max(1.0 + (a * a - 1.0) * u1Clamped, 1e-4));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let H = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(N.z) < 0.999);
  let T = normalize(cross(up, N));
  let B = cross(N, T);
  return normalize(T * H.x + B * H.y + N * H.z);
}

@fragment
fn fs_ssr(fin: VsOut) -> @location(0) vec4<f32> {
  let fullCoord = clamp(
    vec2<i32>(fin.uv * sp.renderSize),
    vec2<i32>(0),
    vec2<i32>(sp.renderSize) - vec2<i32>(1),
  );
  let depth = textureLoad(depthTex, fullCoord, 0);
  if (depth <= 1e-5) {
    return vec4<f32>(0.0);
  }

  let nr = textureLoad(normalRoughTex, fullCoord, 0);
  let roughness = clamp(nr.w, 0.04, 1.0);
  let worldPos = reconstructWorldPos(fin.uv, depth);
  let linearZ = frame.cameraPos.w / max(depth, 1e-6);
  var N = normalize(nr.xyz * 2.0 - 1.0 + vec3<f32>(0.0, 1e-5, 0.0));
  let isRoad = abs(worldPos.y) < 0.25 && N.y > 0.88;
  let planarInt = sp.carPosIntensity.w;

  // Legacy 1:1 Hybrid Planar + SSR Wet-Road Reflection path (exact port of web/src/fx/depthFx.ts + road_reflections.wgsl)
  if (planarInt > 0.01) {
    if (!isRoad || linearZ > 210.0) {
      return vec4<f32>(0.0);
    }
    let V = normalize(frame.cameraPos.xyz - worldPos);
    let cdx = worldPos.x - sp.carPosIntensity.x;
    let cdz = worldPos.z - sp.carPosIntensity.z;
    let carDist2 = cdx * cdx + cdz * cdz;
    let underChassis = smoothstep(2.05 * 2.05, 0.85 * 0.85, carDist2);
    let roadSpecOcc = 1.0 - underChassis * 0.88;

    let wp = vec2<f32>(worldPos.x, -worldPos.z);
    let pLo = ssrNoise(wp * 0.068 + vec2<f32>(3.1, 9.4));
    let pMid = ssrNoise(wp * 0.19 + vec2<f32>(5.3, 1.7));
    let pud = smoothstep(0.50, 0.68, pLo * 0.72 + pMid * 0.28);
    // High-frequency wet asphalt micro-shimmer matching legacy road_reflections.wgsl (crisp mirror-on-asphalt, not wide waves)
    let rMicro = (ssrNoise(wp * 6.8) * 0.65 + ssrNoise(wp * 15.5) * 0.35) - 0.5;
    let rippleX = rMicro * 0.0085 * (1.0 - pud * 0.72);
    let nRoad = normalize(vec3<f32>(rippleX, 1.0, rippleX));
    let ndotv = clamp(abs(dot(nRoad, V)), 0.0, 1.0);
    let fresnel = pow(1.0 - ndotv, 2.4);
    let wetWeight = mix(mix(0.06, 0.32, fresnel), mix(0.58, 0.96, fresnel), pud) * roadSpecOcc;

    // Project road point through mirrored planar reflection camera
    let pClip = sp.planarViewProj * vec4<f32>(worldPos, 1.0);
    let invW = 1.0 / max(pClip.w, 0.001);
    let pNdc = pClip.xy * invW;
    let pUvRaw = vec2<f32>(pNdc.x * 0.5 + 0.5, 0.5 - pNdc.y * 0.5);
    let pUv = pUvRaw + vec2<f32>(rippleX * 0.68, rippleX * 1.12);
    let inBounds = step(0.005, pUv.x) * step(pUv.x, 0.995) * step(0.005, pUv.y) * step(pUv.y, 0.995) * step(0.05, pClip.w);
    let pSample0 = textureSampleLevel(planarTex, linearSampler, clamp(pUv, vec2<f32>(0.002), vec2<f32>(0.998)), 0.0).rgb;
    let streakOff = mix(0.012, 0.003, pud);
    let pSample1 = textureSampleLevel(planarTex, linearSampler, clamp(pUv + vec2<f32>(0.0, streakOff), vec2<f32>(0.002), vec2<f32>(0.998)), 0.0).rgb;
    let pSample2 = textureSampleLevel(planarTex, linearSampler, clamp(pUv - vec2<f32>(0.0, streakOff), vec2<f32>(0.002), vec2<f32>(0.998)), 0.0).rgb;
    let pSample = pSample0 * 0.50 + (pSample1 + pSample2) * 0.25;
    let pLuma = dot(pSample, vec3<f32>(0.2126, 0.7152, 0.0722));
    let pSafe = pSample * min(1.0, 6.5 / max(pLuma, 0.001));
    let distFade = 1.0 - smoothstep(55.0, 195.0, linearZ);
    let planarRgb = pSafe * (wetWeight * inBounds * distFade * planarInt);
    return vec4<f32>(max(planarRgb, vec3<f32>(0.0)), clamp(wetWeight * inBounds * distFade, 0.0, 1.0));
  }

  // Skip matte surfaces (> 0.62 roughness) — they use cubemap IBL + SSGI instead
  if (roughness > 0.62) {
    return vec4<f32>(0.0);
  }
  if (linearZ > 220.0) {
    return vec4<f32>(0.0);
  }

  // Subtle micro water ripple on flat wet asphalt puddles
  if (isRoad && frame.sunColorWetness.w > 0.05) {
    let t = frame.camForward.w;
    let rip = sin(worldPos.x * 5.2 + t * 1.4) * cos(worldPos.z * 2.1 - t * 1.1);
    N = normalize(N + vec3<f32>(rip * 0.0045, 0.0, rip * 0.0025) * frame.sunColorWetness.w);
  }

  let V = normalize(frame.cameraPos.xyz - worldPos);
  let noise1 = ign(fin.pos.xy, sp.frameIndex);
  let noise2 = ign(fin.pos.xy + vec2<f32>(17.3, 41.7), sp.frameIndex);

  // Importance-sampled GGX reflection direction (mirror-sharp on wet puddles & chrome, soft cone on satin paint)
  let effRough = select(roughness, roughness * 0.22, isRoad);
  let H = sampleGgxHalfVector(noise1, noise2, N, max(effRough, 0.02));
  let R = normalize(reflect(-V, H));

  // Don't trace rays pointing back behind the camera excessively
  let facingCam = dot(R, -frame.camForward.xyz);
  if (facingCam > 0.85) {
    let envBack = textureSampleLevel(envCubeTex, linearSampler, R, roughness * 6.0).rgb;
    return vec4<f32>(envBack, 0.0);
  }

  // Hi-Z hierarchical raymarch
  let maxSteps = clamp(sp.maxSteps, 8u, 24u);
  let maxHizMip = max(f32(frame.counts.w) - 1.0, 0.0);
  let origin = worldPos + N * (0.04 + linearZ * 0.002);
  let baseStep = clamp(0.42 + linearZ * 0.018, 0.35, 2.2);

  var t = baseStep * (0.35 + 0.65 * noise1);
  var stepLen = baseStep;
  var prevT = 0.0;
  var hit = false;
  var hitUv = vec2<f32>(0.0);
  var hitConfidence = 0.0;

  for (var i = 0u; i < maxSteps; i = i + 1u) {
    let p = origin + R * t;
    let clip = frame.viewProj * vec4<f32>(p, 1.0);
    if (clip.w <= 0.1) {
      break;
    }
    let ndc = clip.xyz / clip.w;
    let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995) {
      break;
    }

    // Use Hi-Z coarse mip for fast long-range traversal, finer mip near surface
    let mipU = u32(clamp(floor(log2(max(stepLen * 1.4, 1.0))), 0.0, min(maxHizMip, 3.0)));
    let mipDims = vec2<i32>(textureDimensions(hizTex, mipU));
    let hizCoord = clamp(vec2<i32>(suv * vec2<f32>(mipDims)), vec2<i32>(0), mipDims - vec2<i32>(1));
    let sceneDepth = textureLoad(hizTex, hizCoord, mipU).r;
    if (sceneDepth > 1e-5) {
      let rayZ = frame.cameraPos.w / max(ndc.z, 1e-6);
      let sceneZ = frame.cameraPos.w / max(sceneDepth, 1e-6);
      let deltaZ = rayZ - sceneZ;
      let thickness = max(0.85, stepLen * 1.65);

      if (deltaZ > 0.02 && deltaZ < thickness) {
        // 3 binary-search refinements against mip-0 full depth
        var lo = prevT;
        var hi = t;
        for (var b = 0; b < 3; b = b + 1) {
          let mid = 0.5 * (lo + hi);
          let mp = origin + R * mid;
          let mc = frame.viewProj * vec4<f32>(mp, 1.0);
          let mn = mc.xyz / max(mc.w, 1e-5);
          let muv = vec2<f32>(mn.x * 0.5 + 0.5, 0.5 - mn.y * 0.5);
          let mCoord = clamp(vec2<i32>(muv * sp.renderSize), vec2<i32>(0), vec2<i32>(sp.renderSize) - vec2<i32>(1));
          let sd = textureLoad(depthTex, mCoord, 0);
          let rz = frame.cameraPos.w / max(mn.z, 1e-6);
          let sz = frame.cameraPos.w / max(sd, 1e-6);
          if (rz > sz) {
            hi = mid;
            hitUv = muv;
          } else {
            lo = mid;
          }
        }
        let edgeFade = clamp(min(min(hitUv.x, 1.0 - hitUv.x), min(hitUv.y, 1.0 - hitUv.y)) * 10.0, 0.0, 1.0);
        let distFade = 1.0 - smoothstep(95.0, 210.0, t);
        let roughFade = smoothstep(0.62, 0.10, roughness);
        let camFade = 1.0 - smoothstep(0.45, 0.85, facingCam);
        hitConfidence = edgeFade * distFade * roughFade * camFade;
        hit = true;
        break;
      }
    }

    prevT = t;
    t = t + stepLen;
    stepLen = stepLen * 1.22;
  }

  var currColor = vec3<f32>(0.0);
  var currAlpha = 0.0;
  if (hit && hitConfidence > 0.01) {
    // Soft roughness-aware multi-tap sampling on hit (vertical asphalt streak on wet road, crisp on car paint)
    let c0 = textureSampleLevel(hdrTex, linearSampler, hitUv, 0.0).rgb;
    var sampled = c0;
    if (isRoad || roughness > 0.14) {
      let spread = (0.0015 + roughness * 0.008) * select(1.0, 1.8, isRoad);
      let sgn = select(-1.0, 1.0, noise2 > 0.5);
      let c1 = textureSampleLevel(hdrTex, linearSampler, clamp(hitUv + vec2<f32>(0.0, sgn * spread), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
      sampled = c0 * 0.60 + c1 * 0.40;
    }
    // Firefly clamp for temporal stability
    let maxC = max(sampled.r, max(sampled.g, sampled.b));
    if (maxC > 14.0) {
      sampled = sampled * (14.0 / maxC);
    }
    currColor = sampled;
    currAlpha = hitConfidence;
  } else {
    currColor = textureSampleLevel(envCubeTex, linearSampler, R, roughness * 6.0).rgb;
  }

  let curr = vec4<f32>(currColor, currAlpha);
  if (sp.resetHistory != 0u) {
    return curr;
  }

  // Temporal stabilization of stochastic GGX glossy SSR using velocity reprojection
  let vel = textureLoad(velocityTex, fullCoord, 0).xy;
  let prevUv = fin.uv - vel;
  if (prevUv.x < 0.01 || prevUv.x > 0.99 || prevUv.y < 0.01 || prevUv.y > 0.99) {
    return curr;
  }
  let hist = textureSampleLevel(histSsrTex, linearSampler, prevUv, 0.0);
  let speedPx = length(vel * sp.halfSize);
  let blend = clamp(mix(0.24, 0.65, clamp(speedPx * 0.10, 0.0, 1.0)), 0.22, 0.72);
  // Clamp history close to current reflection energy to prevent ghosting on moving headlights
  let lumDiff = abs(dot(hist.rgb - curr.rgb, vec3<f32>(0.3, 0.6, 0.1)));
  let adaptBlend = clamp(blend + lumDiff * 0.12, blend, 0.85);
  var out = mix(hist, curr, adaptBlend);
  if (any(out != out)) {
    out = curr;
  }
  return vec4<f32>(max(out.rgb, vec3<f32>(0.0)), clamp(out.a, 0.0, 1.0));
}
