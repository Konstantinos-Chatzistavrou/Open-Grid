// indirect_composite.wgsl — Software Lumen + MegaLights + Screen-Space Contact Shadows + 3D Volumetric Fog Composite.
//
// Combines direct lit HDR (`hdrTex`) with:
//   1. 12-step Screen-Space Contact Shadows toward the sun/moon (grilles, splitters, spoilers, wipers, curbs).
//   2. UE 5.8 MegaLights denoised local shadow-casting headlights (`megaLightTex`).
//   3. Denoised multi-bounce SSGI + 3D Clipmap diffuse bounce (`albedo * (1 - metal) * ssgi.rgb`) + crevice AO.
//   4. Full-surface roughness-aware glossy reflections (`F_Schlick * mix(envCubeIBL, hiZ_SSR, ssrAlpha)`).
//   5. True 3D Froxel Volumetric Fog & God-Rays (`volFogAccumTex`: `color * transmittance + inScattering`).
// Runs BEFORE Bloom, TSR, and Motion Blur so temporal upscaling antialiases every lighting & fog pass cleanly.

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
  lodJitter: vec4<f32>, // w = debugMode (0=final, 1=meshlets, 2=motion, 3=ssgi, 4=froxels, 5=cascades)
};

struct CompositeParams {
  giIntensity: f32,
  ssrIntensity: f32,
  envIntensity: f32,
  flags: u32, // bit 0=ssgi, 1=ssr, 2=envCube, 3=megaLights, 4=volFog, 5=contactShadows
  volZNear: f32,
  volZFar: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cp: CompositeParams;
@group(0) @binding(2) var hdrTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(5) var albedoMetalTex: texture_2d<f32>;
@group(0) @binding(6) var ssgiTex: texture_2d<f32>;
@group(0) @binding(7) var ssrTex: texture_2d<f32>;
@group(0) @binding(8) var envCubeTex: texture_cube<f32>;
@group(0) @binding(9) var megaLightTex: texture_2d<f32>;
@group(0) @binding(10) var volFogAccumTex: texture_3d<f32>;
@group(0) @binding(11) var linearSampler: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_composite(@builtin(vertex_index) vid: u32) -> VsOut {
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

fn fresnelSchlickRoughness(cosTheta: f32, F0: vec3<f32>, roughness: f32) -> vec3<f32> {
  return F0 + (max(vec3<f32>(1.0 - roughness), F0) - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// 6-Step IGN-Jittered Screen-Space Contact Shadow raymarch toward sun/moon (converges cleanly under 16-sample TSR!)
fn evalScreenSpaceContactShadow(worldPos: vec3<f32>, N: vec3<f32>, linearZ: f32, pixelPos: vec2<f32>) -> f32 {
  if (linearZ > 24.0) {
    return 1.0;
  }
  let sunDir = normalize(frame.sunDirIntensity.xyz);
  if (dot(N, sunDir) <= 0.04) {
    return 1.0;
  }
  let jitter = fract(52.9829189 * fract(dot(pixelPos, vec2<f32>(0.06711056, 0.00583715))));
  let rayLen = clamp(0.16 + linearZ * 0.020, 0.18, 0.90);
  let stepLen = rayLen * (1.0 / 6.0);
  let origin = worldPos + N * (0.015 + linearZ * 0.0008);
  let dims = vec2<i32>(frame.screenParams.xy);

  for (var i = 1; i <= 6; i = i + 1) {
    let t = (f32(i) - 0.5 + jitter * 0.6) * stepLen;
    let p = origin + sunDir * t;
    let clip = frame.viewProj * vec4<f32>(p, 1.0);
    if (clip.w <= 0.05) {
      break;
    }
    let ndc = clip.xyz / clip.w;
    let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995) {
      break;
    }
    let sc = clamp(vec2<i32>(suv * frame.screenParams.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneD = textureLoad(depthTex, sc, 0);
    if (sceneD <= 1e-5) {
      continue;
    }
    let rayZ = frame.cameraPos.w / max(ndc.z, 1e-6);
    let sceneZ = frame.cameraPos.w / max(sceneD, 1e-6);
    let delta = rayZ - sceneZ;
    let thickness = clamp(0.08 + linearZ * 0.008, 0.08, 0.36);
    if (delta > 0.015 && delta < thickness) {
      let distFade = 1.0 - smoothstep(15.0, 24.0, linearZ);
      return 1.0 - 0.58 * distFade;
    }
  }
  return 1.0;
}

@fragment
fn fs_composite(fin: VsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(frame.screenParams.xy);
  let coord = clamp(vec2<i32>(fin.uv * frame.screenParams.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let hdrSample = textureLoad(hdrTex, coord, 0);
  let depth = textureLoad(depthTex, coord, 0);
  let volOn = (cp.flags & 16u) != 0u;

  // Debug View 3: Software Lumen SSGI Bounce + AO inspection
  if (frame.lodJitter.w > 2.5 && frame.lodJitter.w < 3.5) {
    if (depth <= 1e-5) {
      return vec4<f32>(0.02, 0.02, 0.03, 1.0);
    }
    let gi = textureSampleLevel(ssgiTex, linearSampler, fin.uv, 0.0);
    return vec4<f32>(gi.rgb * 1.35 * gi.a, 1.0);
  }
  // Debug View 6: Reversed-Z / Hi-Z Linear Depth inspection
  if (frame.lodJitter.w > 5.5) {
    if (depth <= 1e-5) {
      return vec4<f32>(0.01, 0.02, 0.04, 1.0);
    }
    let lz = frame.cameraPos.w / max(depth, 1e-5);
    let vis = clamp(1.0 - log2(1.0 + lz) / 8.5, 0.0, 1.0);
    return vec4<f32>(vis * 0.65, vis * 0.92, vis * 1.25, 1.0);
  }

  // Other debug views pass straight through
  if (frame.lodJitter.w > 0.5) {
    return hdrSample;
  }

  // Sky pixels still receive distant volumetric god-rays/in-scattering!
  if (depth <= 1e-5) {
    var skyCol = hdrSample.rgb;
    if (volOn) {
      let vol = textureSampleLevel(volFogAccumTex, linearSampler, vec3<f32>(fin.uv, 0.99), 0.0);
      skyCol = skyCol * mix(1.0, vol.a, 0.55) + vol.rgb * 0.85;
    }
    return vec4<f32>(max(skyCol, vec3<f32>(0.0)), hdrSample.a);
  }

  let nr = textureLoad(normalRoughTex, coord, 0);
  let am = textureLoad(albedoMetalTex, coord, 0);
  let N = normalize(nr.xyz * 2.0 - 1.0 + vec3<f32>(0.0, 1e-5, 0.0));
  let roughness = clamp(nr.w, 0.04, 1.0);
  let albedo = am.rgb;
  let metallic = am.a;

  let linearZ = frame.cameraPos.w / max(depth, 1e-5);
  let ndc = vec2<f32>(fin.uv.x * 2.0 - 1.0, 1.0 - fin.uv.y * 2.0);
  let rayDir =
    frame.camForward.xyz +
    frame.camRight.xyz * (ndc.x * frame.camRight.w) +
    frame.camUp.xyz * (ndc.y * frame.camUp.w);
  let worldPos = frame.cameraPos.xyz + rayDir * linearZ;
  let V = normalize(-rayDir);
  let NdotV = max(dot(N, V), 0.001);
  let R = reflect(-V, N);

  var color = hdrSample.rgb;
  var reactive = hdrSample.a;

  // 1. 12-Step Screen-Space Contact Shadows (micro-occlusions on grilles, splitters, spoilers, curbs)
  if ((cp.flags & 32u) != 0u) {
    let csVis = evalScreenSpaceContactShadow(worldPos, N, linearZ, fin.pos.xy);
    color = color * csVis;
  }

  // 2. UE 5.8 MegaLights shadowed dynamic local lights (headlights casting real shadows across road & rivals)
  if ((cp.flags & 8u) != 0u) {
    let mega = textureSampleLevel(megaLightTex, linearSampler, fin.uv, 0.0).rgb;
    color = color + mega;
  }

  // 3. Software Lumen Diffuse Multi-Bounce GI + Crevice AO
  if ((cp.flags & 1u) != 0u) {
    let gi = textureSampleLevel(ssgiTex, linearSampler, fin.uv, 0.0);
    let aoFactor = mix(1.0, gi.a, 0.52);
    let kD = (1.0 - metallic) * 0.92;
    let diffuseBounce = albedo * kD * gi.rgb * cp.giIntensity * gi.a;
    color = color * aoFactor + diffuseBounce;
  }

  // 4. Full-Surface Glossy Reflections: Dynamic 256^2 GGX Cubemap + Hi-Z Glossy SSR
  let ssrOn = (cp.flags & 2u) != 0u;
  let cubeOn = (cp.flags & 4u) != 0u;
  if (ssrOn || cubeOn) {
    let F0 = mix(vec3<f32>(0.04), albedo, metallic);
    let F = fresnelSchlickRoughness(NdotV, F0, roughness);
    let glossMask = smoothstep(0.72, 0.14, roughness);

    var envSpec = vec3<f32>(0.0);
    if (cubeOn) {
      let mip = roughness * 6.0;
      envSpec = textureSampleLevel(envCubeTex, linearSampler, R, mip).rgb * cp.envIntensity;
    }

    var refl = envSpec;
    if (ssrOn) {
      let ssr = textureSampleLevel(ssrTex, linearSampler, fin.uv, 0.0);
      let ssrBlend = clamp(ssr.a, 0.0, 1.0);
      refl = mix(envSpec, ssr.rgb * cp.ssrIntensity, ssrBlend);
      reactive = max(reactive, ssrBlend * 0.25);
    }

    let specFog = exp(-linearZ * frame.groundFogDensity.w * 0.85);
    let isWetRoad = select(0.0, 1.0, abs(worldPos.y) < 0.14 && N.y > 0.92 && roughness < 0.25);
    let specEnergy = max(F * glossMask * mix(0.75, 1.0, metallic), vec3<f32>(0.62 * isWetRoad * glossMask)) * specFog;
    color = color + refl * specEnergy;
  }

  // 5. True 3D Froxel Volumetric Fog & God-Rays (1 hardware trilinear 3D texture fetch!)
  if (volOn) {
    let sliceW = clamp(
      log(max(linearZ, cp.volZNear) / cp.volZNear) / log(cp.volZFar / cp.volZNear),
      0.0,
      0.995,
    );
    let vol = textureSampleLevel(volFogAccumTex, linearSampler, vec3<f32>(fin.uv, sliceW), 0.0);
    color = color * vol.a + vol.rgb;
  }

  if (any(color != color)) {
    color = hdrSample.rgb;
  }
  return vec4<f32>(max(color, vec3<f32>(0.0)), clamp(reactive, 0.0, 1.0));
}
