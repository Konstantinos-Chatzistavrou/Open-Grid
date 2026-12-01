// transparent_glass.wgsl — Dedicated Transparent Automotive Glass & Headlight Lens Forward Pass.
//
// Draws glass/alpha-blend meshlets (`material.baseColorFactor.a < 0.95`) AFTER opaque PBR and
// Indirect Composite using the exact same GPU-driven `visibleMeshlets` indirect draw buffer:
//   - Schlick Fresnel reflections (grazing mirror reflection on windshields & side windows)
//   - Beer-Lambert tinted absorption (smoked cockpit glass vs crystal headlight lenses)
//   - Screen-space refraction sampling the already-lit `hdrCompositeTex`
//   - Live 256x256 Dynamic Car Cubemap reflection (`envCubeTex` mip 0 mirror-sharp!)
//   - Speed-driven animated windshield raindrop streaks when wet!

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

struct InstanceRecord {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  colorKind: vec4<f32>,
  extra: vec4<f32>,
};

struct MeshVertex {
  posU: vec4<f32>,
  normV: vec4<f32>,
};

struct MeshletDesc {
  boundsSphere: vec4<f32>,
  coneAxisCutoff: vec4<f32>,
  countsOffsets: vec4<u32>,
};

struct MeshletWorkItem {
  instanceIndex: u32,
  meshletIndex: u32,
};

struct MaterialRecord {
  baseColorFactor: vec4<f32>,
  pbrParams: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceRecord>;
@group(0) @binding(2) var<storage, read> vertices: array<MeshVertex>;
@group(0) @binding(3) var<storage, read> descs: array<MeshletDesc>;
@group(0) @binding(4) var<storage, read> meshletVertices: array<u32>;
@group(0) @binding(5) var<storage, read> meshletTriangles: array<u32>;
@group(0) @binding(6) var<storage, read> materials: array<MaterialRecord>;
@group(0) @binding(7) var<storage, read> visibleMeshlets: array<MeshletWorkItem>;
@group(0) @binding(8) var sceneHdrTex: texture_2d<f32>;
@group(0) @binding(9) var envCubeTex: texture_cube<f32>;
@group(0) @binding(10) var linearSampler: sampler;

struct GlassVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) @interpolate(flat) matColor: vec4<f32>,
  @location(4) @interpolate(flat) pbrParams: vec4<f32>,
};

fn readTriIdx(byteOffset: u32) -> u32 {
  let word = meshletTriangles[byteOffset >> 2u];
  let shift = (byteOffset & 3u) * 8u;
  return (word >> shift) & 0xffu;
}

@vertex
fn vs_glass(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> GlassVsOut {
  var out: GlassVsOut;
  let item = visibleMeshlets[iid];
  let desc = descs[item.meshletIndex];
  let triCount = (desc.countsOffsets.z >> 8u) & 0xffu;
  let triIndex = vid / 3u;
  let inst = instances[item.instanceIndex];
  let matIndex = u32(inst.extra.w) + (desc.countsOffsets.z >> 16u);
  let mat = materials[matIndex];

  // Emit ONLY transparent / glass meshlets (`alpha < 0.95`)
  if (triIndex >= triCount || mat.baseColorFactor.a >= 0.95) {
    out.clipPos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return out;
  }

  let localVert = readTriIdx(desc.countsOffsets.y + vid);
  let vertIdx = meshletVertices[desc.countsOffsets.x + localVert];
  let v = vertices[vertIdx];

  let lp = v.posU.xyz;
  let ln = v.normV.xyz;
  let wp = inst.col0.xyz * lp.x + inst.col1.xyz * lp.y + inst.col2.xyz * lp.z + inst.col3.xyz;
  let wn = normalize(inst.col0.xyz * ln.x + inst.col1.xyz * ln.y + inst.col2.xyz * ln.z);

  var clip = frame.viewProj * vec4<f32>(wp, 1.0);
  clip.x = clip.x + frame.lodJitter.x * clip.w;
  clip.y = clip.y + frame.lodJitter.y * clip.w;
  out.clipPos = clip;
  out.worldPos = wp;
  out.worldNormal = wn;
  out.uv = vec2<f32>(v.posU.w, v.normV.w);
  out.matColor = mat.baseColorFactor;
  out.pbrParams = mat.pbrParams;
  return out;
}

fn raindropStreak(uv: vec2<f32>, t: f32, speed: f32) -> vec2<f32> {
  // Animated rain droplets sliding upward across a sloping windshield at racing speed
  let flow = uv * vec2<f32>(28.0, 14.0) + vec2<f32>(0.0, -t * (1.8 + speed * 0.08));
  let cell = floor(flow);
  let f = fract(flow) - 0.5;
  let h = fract(sin(dot(cell, vec2<f32>(127.1, 311.7))) * 43758.5453);
  let drop = exp(-dot(f * vec2<f32>(2.4, 0.9), f * vec2<f32>(2.4, 0.9)) * 22.0) * step(0.55, h);
  return f * drop * 0.25;
}

@fragment
fn fs_glass(fin: GlassVsOut) -> @location(0) vec4<f32> {
  var N = normalize(fin.worldNormal);
  let V = normalize(frame.cameraPos.xyz - fin.worldPos);
  if (dot(N, V) < 0.0) {
    N = -N;
  }

  let legacyParity = (frame.counts.z & 1024u) != 0u;
  let wet = frame.sunColorWetness.w;
  if (!legacyParity && wet > 0.05 && N.y > 0.15) {
    let dropOff = raindropStreak(fin.uv + fin.worldPos.xz * 0.35, frame.camForward.w, frame.fogColorSpeed.w);
    N = normalize(N + vec3<f32>(dropOff.x, 0.0, dropOff.y) * wet);
  }

  let NdotV = max(dot(N, V), 0.001);
  // Schlick Fresnel (IOR ~ 1.52 automotive laminated glass -> F0 = 0.043)
  let F = 0.043 + 0.957 * pow(1.0 - NdotV, 5.0);

  if (legacyParity) {
    // Legacy dark smoked automotive glass: sleek tinted cabin, soft streetlamp/city reflection, zero blown-out white glare
    let R = reflect(-V, N);
    let envRefl = textureSampleLevel(envCubeTex, linearSampler, R, 0.55).rgb * 0.72;
    let baseGlass = vec3<f32>(0.008, 0.010, 0.014);
    let emissive = fin.matColor.rgb * fin.pbrParams.z * 1.4;
    let reflMix = clamp(0.14 + F * 0.62, 0.12, 0.72);
    let finalCol = mix(baseGlass, envRefl, reflMix) + emissive;
    return vec4<f32>(max(finalCol, vec3<f32>(0.0)), clamp(0.84 + F * 0.16, 0.0, 1.0));
  }

  // Screen-space refraction with subtle Beer-Lambert smoked glass tint
  let screenUv = clamp(fin.clipPos.xy / max(frame.screenParams.xy, vec2<f32>(1.0)), vec2<f32>(0.002), vec2<f32>(0.998));
  let refractOff = vec2<f32>(dot(N, frame.camRight.xyz), -dot(N, frame.camUp.xyz)) * 0.012;
  let bgCol = textureSampleLevel(sceneHdrTex, linearSampler, clamp(screenUv + refractOff, vec2<f32>(0.002), vec2<f32>(0.998)), 0.0).rgb;

  let tint = mix(vec3<f32>(0.12, 0.16, 0.22), fin.matColor.rgb, 0.65);
  let thickness = 1.0 / max(NdotV, 0.25);
  let beerLambert = exp(-(vec3<f32>(1.0) - tint) * (0.45 * thickness));
  let transmitted = bgCol * beerLambert;

  // Mirror-sharp 256^2 Dynamic Car Cubemap reflection + crisp sun/moon specular glint
  let R = reflect(-V, N);
  let rough = clamp(fin.pbrParams.y, 0.02, 0.25);
  let envRefl = textureSampleLevel(envCubeTex, linearSampler, R, rough * 4.0).rgb * 1.15;

  let sunDir = normalize(frame.sunDirIntensity.xyz);
  let H = normalize(V + sunDir);
  let specGlint = pow(max(dot(N, H), 0.0), 320.0) * 6.0 * frame.sunDirIntensity.w;
  let reflCol = envRefl + frame.sunColorWetness.rgb * specGlint;

  // Emissive headlight/taillight lens glow if glass material carries emissive
  let emissive = fin.matColor.rgb * fin.pbrParams.z * 2.2;

  let finalCol = mix(transmitted, reflCol, clamp(F * 1.18, 0.06, 0.96)) + emissive;
  // High reactive alpha ensures TSR keeps moving glass reflections razor-sharp
  return vec4<f32>(max(finalCol, vec3<f32>(0.0)), clamp(0.65 + F * 0.35, 0.0, 1.0));
}
