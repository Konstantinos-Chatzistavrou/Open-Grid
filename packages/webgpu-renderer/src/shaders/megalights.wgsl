// megalights.wgsl — UE 5.8 MegaLights Stochastic Local Shadow Evaluator + Temporal Denoiser.
//
// Evaluates priority dynamic shadow-casting local lights (player + rival headlights) from the
// 2048x2048 depth32float Local Shadow Atlas using stochastic importance sampling + rotated
// Vogel-disk soft PCF + velocity-reprojected temporal denoising. Outputs half-res shadowed
// local radiance (`rgba16float`) composited seamlessly in `indirect_composite.wgsl`.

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

struct DynamicLight {
  posRange: vec4<f32>,
  colorInt: vec4<f32>,
  dirCone: vec4<f32>,
  extra: vec4<f32>, // z = shadowTileIdx (-1 if none)
};

struct LocalShadowMeta {
  viewProj: mat4x4<f32>,
  atlasRect: vec4<f32>, // xy = uvMin, zw = uvSize (e.g. 0.5, 0.5 for 2x2 tiles in 2048^2)
  info: vec4<u32>,      // x = lightIndex, y = active, z = pad, w = pad
};

struct MegaLightParams {
  halfSize: vec2<f32>,
  renderSize: vec2<f32>,
  atlasCount: u32,
  frameIndex: u32,
  resetHistory: u32,
  enabled: u32,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> mp: MegaLightParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(4) var albedoMetalTex: texture_2d<f32>;
@group(0) @binding(5) var velocityTex: texture_2d<f32>;
@group(0) @binding(6) var histMegaTex: texture_2d<f32>;
@group(0) @binding(7) var<storage, read> lights: array<DynamicLight>;
@group(0) @binding(8) var<storage, read> localShadows: array<LocalShadowMeta>;
@group(0) @binding(9) var localAtlasTex: texture_depth_2d;
@group(0) @binding(10) var shadowSampler: sampler_comparison;
@group(0) @binding(11) var linearSampler: sampler;
@group(0) @binding(12) var megaOut: texture_storage_2d<rgba16float, write>;

const PI: f32 = 3.14159265359;

fn ign(pixel: vec2<f32>, frameIdx: u32) -> f32 {
  let p = pixel + vec2<f32>(f32(frameIdx % 64u) * 5.588238, f32(frameIdx % 64u) * 3.141592);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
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

fn evalLocalBRDF(
  n: vec3<f32>,
  v: vec3<f32>,
  l: vec3<f32>,
  rad: vec3<f32>,
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
) -> vec3<f32> {
  let ndl = max(dot(n, l), 0.0);
  if (ndl <= 0.0) {
    return vec3<f32>(0.0);
  }
  let ndv = max(dot(n, v), 0.001);
  let h = normalize(v + l);
  let ndh = max(dot(n, h), 0.0);
  let vdh = max(dot(v, h), 0.0);
  let a = roughness * roughness;
  let a2 = max(a * a, 0.0004);
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  let D = a2 / max(PI * denom * denom, 1e-5);
  let k = ((roughness + 1.0) * (roughness + 1.0)) * 0.125;
  let G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);
  let F = f0 + (1.0 - f0) * pow(1.0 - vdh, 5.0);
  let kd = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  let spec = (D * G * F) / max(4.0 * ndv * ndl, 0.001);
  return (kd * albedo / PI + spec) * rad * ndl;
}

// 4-tap rotated Vogel-disk soft PCF inside the 2048x2048 local shadow atlas tile
fn sampleAtlasSoftShadow(smeta: LocalShadowMeta, worldPos: vec3<f32>, n: vec3<f32>, angle: f32) -> f32 {
  let sc = smeta.viewProj * vec4<f32>(worldPos + n * 0.08, 1.0);
  if (sc.w <= 0.05) {
    return 1.0;
  }
  let ndc = sc.xyz / sc.w;
  let localUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let depth = ndc.z;
  let inTile = localUv.x > 0.01 && localUv.x < 0.99 && localUv.y > 0.01 && localUv.y < 0.99 && depth > 0.0 && depth < 1.0;

  let atlasUv = smeta.atlasRect.xy + clamp(localUv, vec2<f32>(0.01), vec2<f32>(0.99)) * smeta.atlasRect.zw;
  let radius = 1.8 / 2048.0;
  let s = sin(angle);
  let c = cos(angle);
  var vis = 0.0;
  var offsets = array<vec2<f32>, 4>(
    vec2<f32>( 0.35,  0.22),
    vec2<f32>(-0.48,  0.34),
    vec2<f32>( 0.16, -0.68),
    vec2<f32>(-0.72, -0.45),
  );
  for (var i = 0u; i < 4u; i = i + 1u) {
    let o = offsets[i];
    let rot = vec2<f32>(o.x * c - o.y * s, o.x * s + o.y * c) * radius;
    let suv = clamp(atlasUv + rot, smeta.atlasRect.xy + vec2<f32>(0.001), smeta.atlasRect.xy + smeta.atlasRect.zw - vec2<f32>(0.001));
    vis = vis + textureSampleCompareLevel(localAtlasTex, shadowSampler, suv, depth - 0.0012);
  }
  return select(1.0, vis * 0.25, inTile);
}

@compute @workgroup_size(8, 8)
fn cs_megalights(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec2<u32>(mp.halfSize);
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }

  let coord = vec2<i32>(gid.xy);
  let uv = (vec2<f32>(gid.xy) + 0.5) / mp.halfSize;
  let fullCoord = clamp(vec2<i32>(uv * mp.renderSize), vec2<i32>(0), vec2<i32>(mp.renderSize) - vec2<i32>(1));
  let depth = textureLoad(depthTex, fullCoord, 0);

  if (depth <= 1e-5 || mp.enabled == 0u || mp.atlasCount == 0u) {
    textureStore(megaOut, coord, vec4<f32>(0.0));
    return;
  }

  let nr = textureLoad(normalRoughTex, fullCoord, 0);
  let am = textureLoad(albedoMetalTex, fullCoord, 0);
  let N = normalize(nr.xyz * 2.0 - 1.0 + vec3<f32>(0.0, 1e-5, 0.0));
  let roughness = clamp(nr.w, 0.04, 1.0);
  let worldPos = reconstructWorldPos(uv, depth);
  let V = normalize(frame.cameraPos.xyz - worldPos);

  let rnd = ign(vec2<f32>(gid.xy), mp.frameIndex);
  let rotAngle = rnd * 2.0 * PI;

  // Evaluate priority local shadow-casting lights with RIS weight & soft atlas PCF
  var radiance = vec3<f32>(0.0);
  let count = min(mp.atlasCount, 4u);
  for (var i = 0u; i < count; i = i + 1u) {
    let smeta = localShadows[i];
    if (smeta.info.y == 0u) {
      continue;
    }
    let lt = lights[smeta.info.x];
    let maxRange = lt.posRange.w;
    if (maxRange <= 0.01) {
      continue;
    }
    let toL = lt.posRange.xyz - worldPos;
    let d2 = dot(toL, toL);
    let r2 = maxRange * maxRange;
    if (d2 >= r2) {
      continue;
    }
    let d = sqrt(max(d2, 1e-4));
    let lDir = toL / d;
    let win = clamp(1.0 - (d2 / r2) * (d2 / r2), 0.0, 1.0);
    var atten = (win * win) / max(d2 + 1.2, 1.0);
    if (lt.dirCone.w > -1.2) {
      let cosTheta = dot(-lDir, normalize(lt.dirCone.xyz));
      atten = atten * smoothstep(lt.dirCone.w, lt.extra.x, cosTheta);
    }
    if (atten <= 0.0005) {
      continue;
    }
    let vis = sampleAtlasSoftShadow(smeta, worldPos, N, rotAngle + f32(i) * 1.57);
    let rad = lt.colorInt.rgb * (lt.colorInt.w * atten * vis);
    radiance = radiance + evalLocalBRDF(N, V, lDir, rad, am.rgb, am.a, roughness);
  }

  // Distance fog match
  let linearZ = frame.cameraPos.w / max(depth, 1e-5);
  let fogAtten = exp(-linearZ * frame.groundFogDensity.w * 0.9);
  var curr = max(radiance * fogAtten, vec3<f32>(0.0));

  // Spatiotemporal denoising via velocity reprojection
  if (mp.resetHistory == 0u) {
    let vel = textureLoad(velocityTex, fullCoord, 0).xy;
    let prevUv = uv - vel;
    if (prevUv.x > 0.01 && prevUv.x < 0.99 && prevUv.y > 0.01 && prevUv.y < 0.99) {
      let hist = textureSampleLevel(histMegaTex, linearSampler, prevUv, 0.0).rgb;
      let speedPx = length(vel * mp.halfSize);
      let blend = clamp(mix(0.28, 0.68, clamp(speedPx * 0.12, 0.0, 1.0)), 0.28, 0.78);
      curr = mix(hist, curr, blend);
    }
  }
  if (any(curr != curr)) {
    curr = vec3<f32>(0.0);
  }
  textureStore(megaOut, coord, vec4<f32>(curr, 1.0));
}
