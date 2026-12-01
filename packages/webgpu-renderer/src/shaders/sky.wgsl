// sky.wgsl — Procedural Night / Dusk / Day sky dome rendered at depth == 0.0 (Reversed-Z infinite far).
// Uses `depthCompare: 'equal'` so sky fragments ONLY execute on uncovered background pixels (zero overdraw).

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  prevViewProj: mat4x4<f32>,
  shadowViewProj0: mat4x4<f32>,
  shadowViewProj1: mat4x4<f32>,
  frustumPlanes: array<vec4<f32>, 6>,
  cameraPos: vec4<f32>,
  prevCameraPos: vec4<f32>,
  camRight: vec4<f32>,   // xyz = right, w = tanHalfFov * aspect
  camUp: vec4<f32>,      // xyz = up, w = tanHalfFov
  camForward: vec4<f32>, // xyz = forward, w = timeSec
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

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct SkyVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vid: u32) -> SkyVsOut {
  // Fullscreen triangle at depth = 0.0 (Reversed-Z far plane)
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pos[vid];
  var out: SkyVsOut;
  out.clipPos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

fn hash31(p: vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

struct SkyFsOut {
  @location(0) hdrColor: vec4<f32>,
  @location(1) velocity: vec2<f32>,
  @location(2) normalRoughness: vec4<f32>,
  @location(3) albedoMetal: vec4<f32>,
  @location(4) reactive: f32,
};

@fragment
fn fs_sky(fin: SkyVsOut) -> SkyFsOut {
  var fout: SkyFsOut;
  let ray = normalize(
    frame.camForward.xyz +
    frame.camRight.xyz * (fin.ndc.x * frame.camRight.w) +
    frame.camUp.xyz * (fin.ndc.y * frame.camUp.w),
  );

  // Exact camera-rotation sky velocity for TSR & Motion Blur
  let farWorld = frame.cameraPos.xyz + ray * 10000.0;
  let prevClip = frame.prevViewProj * vec4<f32>(farWorld, 1.0);
  let currUv = vec2<f32>(fin.ndc.x * 0.5 + 0.5, 0.5 - fin.ndc.y * 0.5);
  let prevNdc = prevClip.xy / max(prevClip.w, 1e-4);
  let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
  fout.velocity = select(vec2<f32>(0.0), currUv - prevUv, prevClip.w > 0.0);

  let h = clamp(ray.y, -1.0, 1.0);
  let horizon = frame.skyHorizonNight.rgb;
  let zenith = frame.skyZenithExposure.rgb;
  let night = frame.skyHorizonNight.w;
  let legacyParity = (frame.counts.z & 1024u) != 0u;

  var sky: vec3<f32>;
  if (legacyParity && night > 0.5) {
    // Exact 1:1 port of web/src/scene/nyc/atmosphere.ts (zero stars, zero moon disc)
    let low = vec3<f32>(0.032, 0.022, 0.036);
    let t1 = smoothstep(0.0, 0.18, h);
    let t2 = smoothstep(0.08, 0.68, h);
    let skyUp = mix(mix(horizon, low, t1), zenith, t2);
    let below = horizon * 0.45;
    let horizDir = normalize(vec3<f32>(ray.x, 0.0, ray.z) + vec3<f32>(1e-5, 0.0, 0.0));
    let glowPatch = pow(clamp(dot(normalize(vec3<f32>(0.3, 0.0, -0.95)), horizDir), 0.0, 1.0), 4.0) * smoothstep(0.32, 0.0, h) * 0.42;
    sky = mix(below, skyUp * (1.0 + glowPatch), smoothstep(-0.02, 0.01, h));
  } else {
    sky = mix(horizon, zenith, pow(max(h, 0.0), 0.52));
    let cityGlow = exp(-max(h, 0.0) * 8.5) * vec3<f32>(0.055, 0.016, 0.052) * night;
    sky = sky + cityGlow;

    let sunDir = normalize(frame.sunDirIntensity.xyz);
    let sd = dot(ray, sunDir);
    let disc = smoothstep(0.9986, 0.9995, sd);
    let halo = pow(max(sd, 0.0), 36.0) * 0.35 + pow(max(sd, 0.0), 5.0) * 0.04;
    sky = sky + frame.sunColorWetness.rgb * frame.sunDirIntensity.w * (disc * 8.0 + halo);

    if (night > 0.25 && h > 0.06) {
      let cell = floor(ray * 260.0);
      let r = hash31(cell);
      let star = smoothstep(0.9965, 0.9997, r) * smoothstep(0.06, 0.35, h) * night;
      sky = sky + vec3<f32>(0.75, 0.85, 1.0) * star * 1.4;
    }

    let below = mix(horizon, frame.fogColorSpeed.rgb, clamp(-h * 4.0, 0.0, 1.0));
    sky = select(below, sky, h >= 0.0);
  }
  fout.hdrColor = vec4<f32>(max(sky, vec3<f32>(0.0)), 1.0);
  fout.normalRoughness = vec4<f32>(0.5, 1.0, 0.5, 1.0); // packed (0, 1, 0) normal + roughness 1.0
  fout.albedoMetal = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  fout.reactive = 0.0;
  return fout;
}
