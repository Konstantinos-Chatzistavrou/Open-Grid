// indirect_composite.wgsl — Software Lumen Indirect Lighting Composite Pass.
//
// Combines direct lit HDR (`hdrTex`) with:
//   1. Denoised multi-bounce SSGI + 3D Clipmap diffuse bounce (`albedo * (1 - metal) * ssgi.rgb`)
//      and multi-bounce crevice AO (`ssgi.a`).
//   2. Full-surface roughness-aware glossy reflections (`F_Schlick * mix(envCubeIBL, hiZ_SSR, ssrAlpha)`)
//      for car paint, chrome trim, wet asphalt, and skyscraper glass facades.
// Runs at internal render resolution BEFORE Bloom, TSR, and Motion Blur so temporal upscaling
// antialiases both diffuse GI and glossy reflections seamlessly.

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
  lodJitter: vec4<f32>, // w = debugMode (0=final, 1=meshlets, 2=motion, 3=ssgi bounce)
};

struct CompositeParams {
  giIntensity: f32,
  ssrIntensity: f32,
  envIntensity: f32,
  flags: u32, // bit 0 = ssgi, bit 1 = ssr, bit 2 = envCube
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
@group(0) @binding(9) var linearSampler: sampler;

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

@fragment
fn fs_composite(fin: VsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(frame.screenParams.xy);
  let coord = clamp(vec2<i32>(fin.uv * frame.screenParams.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let hdrSample = textureLoad(hdrTex, coord, 0);
  let depth = textureLoad(depthTex, coord, 0);

  // Debug View 3: Software Lumen SSGI Bounce + AO inspection
  if (frame.lodJitter.w > 2.5 && frame.lodJitter.w < 3.5) {
    if (depth <= 1e-5) {
      return vec4<f32>(0.02, 0.02, 0.03, 1.0);
    }
    let gi = textureSampleLevel(ssgiTex, linearSampler, fin.uv, 0.0);
    return vec4<f32>(gi.rgb * 1.35 * gi.a, 1.0);
  }

  // Sky pixels pass straight through (no GI or SSR on sky dome)
  if (depth <= 1e-5 || frame.lodJitter.w > 0.5) {
    return hdrSample;
  }

  let nr = textureLoad(normalRoughTex, coord, 0);
  let am = textureLoad(albedoMetalTex, coord, 0);
  let N = normalize(nr.xyz + vec3<f32>(0.0, 1e-5, 0.0));
  let roughness = clamp(nr.w, 0.04, 1.0);
  let albedo = am.rgb;
  let metallic = am.a;

  let ndc = vec2<f32>(fin.uv.x * 2.0 - 1.0, 1.0 - fin.uv.y * 2.0);
  let rayDir = normalize(
    frame.camForward.xyz +
    frame.camRight.xyz * (ndc.x * frame.camRight.w) +
    frame.camUp.xyz * (ndc.y * frame.camUp.w),
  );
  let V = -rayDir;
  let NdotV = max(dot(N, V), 0.001);
  let R = reflect(-V, N);

  var color = hdrSample.rgb;
  var reactive = hdrSample.a;

  // 1. Software Lumen Diffuse Multi-Bounce GI + Crevice AO
  let giOn = (cp.flags & 1u) != 0u;
  if (giOn) {
    let gi = textureSampleLevel(ssgiTex, linearSampler, fin.uv, 0.0);
    // Subtle crevice darkening on existing direct+ambient lighting, plus real colored indirect bounce
    let aoFactor = mix(1.0, gi.a, 0.52);
    let kD = (1.0 - metallic) * 0.92;
    let diffuseBounce = albedo * kD * gi.rgb * cp.giIntensity * gi.a;
    color = color * aoFactor + diffuseBounce;
  }

  // 2. Full-Surface Glossy Reflections: Dynamic 256^2 GGX Cubemap + Hi-Z Glossy SSR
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
      // Hi-Z glossy SSR seamlessly overrides the cubemap where screen-space hit succeeded
      let ssrBlend = clamp(ssr.a, 0.0, 1.0);
      refl = mix(envSpec, ssr.rgb * cp.ssrIntensity, ssrBlend);
      // Mark strong moving wet/glossy reflections slightly reactive for clean TSR
      reactive = max(reactive, ssrBlend * 0.25);
    }

    // Distance fog attenuation on indirect specular so distant silhouettes stay atmospheric
    let linearZ = frame.cameraPos.w / max(depth, 1e-5);
    let specFog = exp(-linearZ * frame.groundFogDensity.w * 0.95);
    let specEnergy = F * glossMask * specFog * mix(0.68, 1.0, metallic);
    color = color + refl * specEnergy;
  }

  if (any(color != color)) {
    color = hdrSample.rgb;
  }
  return vec4<f32>(max(color, vec3<f32>(0.0)), clamp(reactive, 0.0, 1.0));
}
