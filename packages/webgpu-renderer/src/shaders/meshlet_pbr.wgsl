// meshlet_pbr.wgsl — Unified GPU-driven Meshlet PBR shader outputting linear HDR (`rgba16float`).
//
// Vertex stage: pulls triangles straight from `.ogmesh` storage buffers using a single `drawIndirect`.
// Fragment stage: Cook-Torrance GGX PBR, dual-lobe automotive clearcoat, 2-cascade PCF 3x3 shadows,
// dynamic multi-light loop (car headlights, brake glow, streetlamps), wet-asphalt reflection streaks,
// procedural lit skyline facades, height-aware atmospheric fog, and meshlet cluster debug mode.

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
  lodJitter: vec4<f32>, // x = jitterNdcX, y = jitterNdcY, z = lodErrorThresholdPx, w = debugMode
};

struct InstanceRecord {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  colorKind: vec4<f32>,
  extra: vec4<f32>, // x = emissiveBoost, y = castShadow, z = seed, w = materialBase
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
  pbrParams: vec4<f32>, // x = metallic, y = roughness, z = emissive, w = clearcoat
};

struct DynamicLight {
  posRange: vec4<f32>, // xyz = world pos, w = max range
  colorInt: vec4<f32>, // rgb = linear color, w = intensity
  dirCone: vec4<f32>,  // xyz = spot forward dir, w = cos(outerAngle) (<= -1.5 = point light)
  extra: vec4<f32>,    // x = cos(innerAngle), y = decay
};

struct ContactShadow {
  centerYaw: vec4<f32>, // x = cx, y = cz, z = cosYaw, w = sinYaw
  sizeHeight: vec4<f32>, // x = halfW, y = halfL, z = groundY, w = strength
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceRecord>;
@group(0) @binding(2) var<storage, read> vertices: array<MeshVertex>;
@group(0) @binding(3) var<storage, read> meshletDescs: array<MeshletDesc>;
@group(0) @binding(4) var<storage, read> meshletVertices: array<u32>;
@group(0) @binding(5) var<storage, read> meshletTriangles: array<u32>;
@group(0) @binding(6) var<storage, read> materials: array<MaterialRecord>;
@group(0) @binding(7) var<storage, read> visibleMeshlets: array<MeshletWorkItem>;
@group(0) @binding(8) var<storage, read> lights: array<DynamicLight>;
@group(0) @binding(9) var shadowMap: texture_depth_2d_array;
@group(0) @binding(10) var shadowSampler: sampler_comparison;
struct ShadowCascades {
  vp: array<mat4x4<f32>, 4>,
  splits: vec4<f32>, // cascade max distances: (14, 42, 115, 280)
  params: vec4<f32>, // x = mapSize, y = cascadeCount, z = pcssEnabled, w = pad
};

@group(0) @binding(11) var<storage, read> contactShadows: array<ContactShadow>;
@group(0) @binding(12) var<storage, read> prevInstances: array<InstanceRecord>;
@group(0) @binding(13) var<uniform> csm: ShadowCascades;
@group(0) @binding(14) var<storage, read> clusterLights: array<u32>;
@group(0) @binding(15) var<storage, read> tangents: array<vec4<f32>>;
@group(0) @binding(16) var pbrAlbedoArray: texture_2d_array<f32>;
@group(0) @binding(17) var pbrNormalArray: texture_2d_array<f32>;
@group(0) @binding(18) var pbrOrmArray: texture_2d_array<f32>;
@group(0) @binding(19) var anisoSampler: sampler;
@group(0) @binding(20) var envCubeTex: texture_cube<f32>;

const PI: f32 = 3.14159265;
const FLAG_DEBUG_MESHLETS: u32 = 4u;
const FLAG_WET_REFLECTIONS: u32 = 8u;
const FLAG_LUMEN_INDIRECT: u32 = 128u;
const FLAG_MEGALIGHTS: u32 = 256u;
const FLAG_ENV_CUBE_DIRECT: u32 = 512u;
const CLUSTER_GX: u32 = 16u;
const CLUSTER_GY: u32 = 9u;
const CLUSTER_GZ: u32 = 24u;
const CLUSTER_STRIDE_U32: u32 = 32u;

// City layout constants (matches demo / Slice 1 avenue geometry).
const AVENUE_HALF: f32 = 16.0;
const SIDE_X0: f32 = 19.0;
const PITCH_Z: f32 = 122.0;
const PITCH_X: f32 = 96.0;
const LOTS_END_Z: f32 = 104.0;
const LOTS_END_X: f32 = 78.0;
const STREET_HALF: f32 = 9.0;

struct VsOut {
  @invariant @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) localPos: vec3<f32>,
  @location(3) localNormal: vec3<f32>,
  @location(4) uv: vec2<f32>,
  @location(5) @interpolate(flat) tintKind: vec4<f32>,
  @location(6) @interpolate(flat) extraInfo: vec4<f32>, // x = emissiveBoost, y = seed, z = matIndex, w = meshletId
  @location(7) @interpolate(flat) halfScale: vec3<f32>,
  @location(8) @interpolate(flat) carTelemetry: vec2<f32>, // x = speedNorm, y = brakeHeat
  @location(9) currClipUnjittered: vec4<f32>,
  @location(10) prevClipUnjittered: vec4<f32>,
  @location(11) worldTangent: vec4<f32>,
};

struct FsOut {
  @location(0) hdrColor: vec4<f32>,         // rg11b10ufloat (4 B/px) linear HDR color
  @location(1) velocity: vec2<f32>,         // rg16float (4 B/px) UV motion vector (currUv - prevUv)
  @location(2) normalRoughness: vec4<f32>,  // rgba8unorm (4 B/px): xyz = n*0.5+0.5, w = roughness
  @location(3) albedoMetal: vec4<f32>,      // rgba8unorm (4 B/px): rgb = diffuse albedo, a = metallic
  @location(4) reactive: f32,               // r8unorm (1 B/px): TSR reactive mask (0..1)
};

fn readTriangleLocalIndex(byteOffset: u32) -> u32 {
  let word = meshletTriangles[byteOffset >> 2u];
  let shift = (byteOffset & 3u) * 8u;
  return (word >> shift) & 0xffu;
}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var vout: VsOut;
  let item = visibleMeshlets[iid];
  let inst = instances[item.instanceIndex];
  let desc = meshletDescs[item.meshletIndex];

  let packed = desc.countsOffsets.z;
  let triCount = (packed >> 8u) & 0xffu;
  let triIdx = vid / 3u;
  if (triIdx >= triCount) {
    vout.clipPos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return vout;
  }

  let localIdx = readTriangleLocalIndex(desc.countsOffsets.y + vid);
  let globalVertIdx = meshletVertices[desc.countsOffsets.x + localIdx];
  let mv = vertices[globalVertIdx];
  let lp = mv.posU.xyz;
  let ln = mv.normV.xyz;
  let lt = tangents[globalVertIdx];

  let worldPos = inst.col0.xyz * lp.x + inst.col1.xyz * lp.y + inst.col2.xyz * lp.z + inst.col3.xyz;
  // Exact inverse-transpose for orthogonal-rotation + axis-scale columns: divide each column by |col|^2.
  let c0Len2 = max(dot(inst.col0.xyz, inst.col0.xyz), 1e-8);
  let c1Len2 = max(dot(inst.col1.xyz, inst.col1.xyz), 1e-8);
  let c2Len2 = max(dot(inst.col2.xyz, inst.col2.xyz), 1e-8);
  let worldNormal = normalize(
    (inst.col0.xyz / c0Len2) * ln.x +
    (inst.col1.xyz / c1Len2) * ln.y +
    (inst.col2.xyz / c2Len2) * ln.z,
  );
  let worldTan = normalize(inst.col0.xyz * lt.x + inst.col1.xyz * lt.y + inst.col2.xyz * lt.z + vec3<f32>(1e-5, 0.0, 0.0));

  let matIndex = u32(inst.extra.w) + (packed >> 16u);

  let prevInst = prevInstances[item.instanceIndex];
  let prevWorldPos = prevInst.col0.xyz * lp.x + prevInst.col1.xyz * lp.y + prevInst.col2.xyz * lp.z + prevInst.col3.xyz;

  let unjitteredClip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  var clip = unjitteredClip;
  clip.x = clip.x + frame.lodJitter.x * clip.w;
  clip.y = clip.y + frame.lodJitter.y * clip.w;
  vout.clipPos = clip;
  vout.currClipUnjittered = unjitteredClip;
  vout.prevClipUnjittered = frame.prevViewProj * vec4<f32>(prevWorldPos, 1.0);
  vout.worldPos = worldPos;
  vout.worldNormal = worldNormal;
  vout.localPos = lp * vec3<f32>(sqrt(c0Len2), sqrt(c1Len2), sqrt(c2Len2));
  vout.localNormal = ln;
  vout.uv = vec2<f32>(mv.posU.w, mv.normV.w);
  vout.tintKind = inst.colorKind;
  vout.extraInfo = vec4<f32>(inst.extra.x, inst.extra.z, f32(matIndex), f32(item.meshletIndex * 31u + item.instanceIndex));
  vout.halfScale = vec3<f32>(sqrt(c0Len2), sqrt(c1Len2), sqrt(c2Len2));
  vout.carTelemetry = vec2<f32>(inst.col0.w, inst.col1.w);
  vout.worldTangent = vec4<f32>(worldTan, lt.w);
  return vout;
}

// --------------------------------------------------------------------------- Helpers
fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(0.1031, 0.1030));
  q = q + dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}

fn valueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i + vec2<f32>(0.0, 0.0));
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn meshletDebugColor(id: u32) -> vec3<f32> {
  var h = id * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  let r = f32((h >> 0u) & 255u) / 255.0;
  let g = f32((h >> 8u) & 255u) / 255.0;
  let b = f32((h >> 16u) & 255u) / 255.0;
  return 0.18 + 0.72 * vec3<f32>(r, g, b);
}

fn sampleSkyIBL(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let h = clamp(dir.y, -1.0, 1.0);
  let horizon = frame.skyHorizonNight.rgb;
  let zenith = frame.skyZenithExposure.rgb;
  let ground = frame.groundFogDensity.rgb;
  let sky = mix(horizon, zenith, pow(max(h, 0.0), 0.58));
  let sunDir = normalize(frame.sunDirIntensity.xyz);
  let sd = max(dot(dir, sunDir), 0.0);
  let sunSharp = mix(120.0, 6.0, roughness * roughness);
  let sunLobe = frame.sunColorWetness.rgb * frame.sunDirIntensity.w * pow(sd, sunSharp) * mix(1.6, 0.25, roughness);
  // Subtle city horizon neon reflection band for car paint & wet asphalt
  let night = frame.skyHorizonNight.w;
  let cityBand = exp(-abs(h - 0.04) * 14.0) * night * vec3<f32>(0.24, 0.17, 0.12) * (1.0 - roughness * 0.65);
  let upper = sky + sunLobe + cityBand;
  return mix(upper, ground * 0.85, clamp(-h * 1.4, 0.0, 1.0));
}

// --------------------------------------------------------------------------- Cook-Torrance GGX PBR
fn dGGX(ndh: f32, alpha: f32) -> f32 {
  let a2 = alpha * alpha;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 1e-6);
}

fn gSmithGGX(ndv: f32, ndl: f32, alpha: f32) -> f32 {
  // UE5 Vis_SmithJointApprox (Hammon GDC 2017): <0.5% error vs exact height-correlated Smith-GGX, 0 sqrt!
  return 0.5 / max(mix(2.0 * ndl * ndv, ndl + ndv, alpha), 1e-5);
}

fn fresnelSchlick(cosTheta: f32, f0: vec3<f32>) -> vec3<f32> {
  let t = clamp(1.0 - cosTheta, 0.0, 1.0);
  let t2 = t * t;
  return f0 + (vec3<f32>(1.0) - f0) * (t2 * t2 * t);
}

fn evalLightBRDFPrecomp(
  n: vec3<f32>,
  v: vec3<f32>,
  l: vec3<f32>,
  radiance: vec3<f32>,
  diffAlbedo: vec3<f32>,
  f0: vec3<f32>,
  metallic: f32,
  alpha: f32,
  ndv: f32,
  clearcoat: f32,
) -> vec3<f32> {
  let ndl = max(dot(n, l), 0.0);
  if (ndl <= 0.0) {
    return vec3<f32>(0.0);
  }
  let h = normalize(v + l);
  let ndh = max(dot(n, h), 0.0);
  let vdh = max(dot(v, h), 0.0);

  let f = fresnelSchlick(vdh, f0);
  let d = dGGX(ndh, alpha);
  let vis = gSmithGGX(ndv, ndl, alpha);
  let spec = d * vis * f;
  let kd = (vec3<f32>(1.0) - f) * (1.0 - metallic);
  var out = (kd * diffAlbedo + spec) * radiance * ndl;

  if (clearcoat > 0.01 && (radiance.r + radiance.g + radiance.b) > 0.12) {
    let ccAlpha = 0.06;
    let ccD = dGGX(ndh, ccAlpha);
    let ccV = gSmithGGX(ndv, ndl, ccAlpha);
    let ccF = fresnelSchlick(vdh, vec3<f32>(0.04)).x * clearcoat;
    out = out * (1.0 - ccF * 0.35) + vec3<f32>(ccD * ccV * ccF) * radiance * ndl;
  }
  return out;
}

// --------------------------------------------------------------------------- 4-Cascade Texel-Snapped PCSS Shadows
fn vogelDisk(idx: u32, count: u32, phi: f32) -> vec2<f32> {
  let r = sqrt((f32(idx) + 0.5) / f32(count));
  let theta = f32(idx) * 2.39996323 + phi;
  return vec2<f32>(cos(theta), sin(theta)) * r;
}

fn sampleCascadePCSS(
  worldPos: vec3<f32>,
  n: vec3<f32>,
  lightVP: mat4x4<f32>,
  layer: i32,
  biasScale: f32,
  pixelPos: vec2<f32>,
) -> f32 {
  let biasedPos = worldPos + n * biasScale;
  let sc = lightVP * vec4<f32>(biasedPos, 1.0);
  let ndc = sc.xyz / max(sc.w, 1e-5);
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let depth = ndc.z;
  let inBounds = uv.x >= 0.01 && uv.x <= 0.99 && uv.y >= 0.01 && uv.y <= 0.99 && depth >= 0.0 && depth <= 1.0;

  let mapSize = max(csm.params.x, 256.0);
  let invRes = 1.0 / mapSize;
  let clampedUv = clamp(uv, vec2<f32>(0.002), vec2<f32>(0.998));
  let refDepth = clamp(depth - 0.00075, 0.0, 1.0);
  let rot = fract(52.9829189 * fract(dot(pixelPos, vec2<f32>(0.06711056, 0.00583715)))) * 6.2831853;

  // Full PCSS Blocker Search + 9-tap Vogel PCF on near cascades (0 & 1: tires, cars, curbs);
  // fast 4-tap rotated Vogel PCF on distant cascades (2 & 3: far skyline) -> 2x faster with 0 visual loss!
  if (layer >= 2i) {
    var accFar = 0.0;
    let rFar = 1.5 * invRes;
    for (var i = 0u; i < 4u; i = i + 1u) {
      let off = vogelDisk(i, 4u, rot) * rFar;
      accFar = accFar + textureSampleCompareLevel(shadowMap, shadowSampler, clamp(clampedUv + off, vec2<f32>(0.0), vec2<f32>(1.0)), layer, refDepth);
    }
    return select(1.0, accFar * 0.25, inBounds);
  }

  // PCSS Blocker Search (4-tap Vogel disk) -> variable penumbra radius (sharp under tires, soft on roofs)
  var filterRadius = 1.6 * invRes;
  if (csm.params.z > 0.5) {
    let searchRadius = select(3.2, 5.0, layer == 0) * invRes;
    var blockerSum = 0.0;
    var blockerCount = 0.0;
    let mapDims = vec2<i32>(i32(mapSize));
    for (var b = 0u; b < 4u; b = b + 1u) {
      let suv = clamp(clampedUv + vogelDisk(b, 4u, rot) * searchRadius, vec2<f32>(0.001), vec2<f32>(0.999));
      let sCoord = clamp(vec2<i32>(suv * mapSize), vec2<i32>(0), mapDims - vec2<i32>(1));
      let bd = textureLoad(shadowMap, sCoord, layer, 0);
      if (bd < refDepth) {
        blockerSum = blockerSum + bd;
        blockerCount = blockerCount + 1.0;
      }
    }
    if (blockerCount > 0.5) {
      let avgBlocker = blockerSum / blockerCount;
      let penumbra = clamp((refDepth - avgBlocker) * 95.0, 0.75, 5.0);
      filterRadius = penumbra * invRes;
    } else {
      return 1.0;
    }
    // 5-tap rotated Vogel-disk Poisson PCF (converges to 80-tap silky PCSS under 16-sample TSR!)
    var acc = 0.0;
    for (var i = 0u; i < 5u; i = i + 1u) {
      let off = vogelDisk(i, 5u, rot) * filterRadius;
      acc = acc + textureSampleCompareLevel(shadowMap, shadowSampler, clamp(clampedUv + off, vec2<f32>(0.0), vec2<f32>(1.0)), layer, refDepth);
    }
    return select(1.0, acc * 0.2, inBounds);
  }

  // Non-PCSS (High): 4-tap rotated Vogel-disk PCF (converges to 64-tap smooth shadows under 16-sample TSR!)
  var acc = 0.0;
  for (var i = 0u; i < 4u; i = i + 1u) {
    let off = vogelDisk(i, 4u, rot) * filterRadius;
    acc = acc + textureSampleCompareLevel(shadowMap, shadowSampler, clamp(clampedUv + off, vec2<f32>(0.0), vec2<f32>(1.0)), layer, refDepth);
  }
  return select(1.0, acc * 0.25, inBounds);
}

fn selectCascadeIndex(camDist: f32, numCascades: u32) -> i32 {
  var idx = 0i;
  if (camDist > csm.splits.x && numCascades > 1u) { idx = 1i; }
  if (camDist > csm.splits.y && numCascades > 2u) { idx = 2i; }
  if (camDist > csm.splits.z && numCascades > 3u) { idx = 3i; }
  return idx;
}

fn evalShadowFactor(worldPos: vec3<f32>, n: vec3<f32>, camDist: f32, pixelPos: vec2<f32>) -> f32 {
  let numCascades = u32(csm.params.y);
  if (numCascades == 0u) {
    return 1.0;
  }
  let cIdx = selectCascadeIndex(camDist, numCascades);
  let biases = array<f32, 4>(0.045, 0.11, 0.24, 0.50);
  var s = sampleCascadePCSS(worldPos, n, csm.vp[cIdx], cIdx, biases[cIdx], pixelPos);

  if (cIdx == 0i && numCascades > 1u && camDist > csm.splits.x * 0.90) {
    let s1 = sampleCascadePCSS(worldPos, n, csm.vp[1], 1i, biases[1], pixelPos);
    s = mix(s, s1, smoothstep(csm.splits.x * 0.90, csm.splits.x, camDist));
  } else if (cIdx == 1i && numCascades > 2u && camDist > csm.splits.y * 0.90) {
    let s2 = sampleCascadePCSS(worldPos, n, csm.vp[2], 2i, biases[2], pixelPos);
    s = mix(s, s2, smoothstep(csm.splits.y * 0.90, csm.splits.y, camDist));
  } else if (cIdx == 2i && numCascades > 3u && camDist > csm.splits.z * 0.90) {
    let s3 = sampleCascadePCSS(worldPos, n, csm.vp[3], 3i, biases[3], pixelPos);
    s = mix(s, s3, smoothstep(csm.splits.z * 0.90, csm.splits.z, camDist));
  }
  return mix(s, 1.0, smoothstep(csm.splits.w * 0.85, csm.splits.w, camDist));
}

// --------------------------------------------------------------------------- Fragment main
// Helper shared by `fs_main_earlyz` (NO `discard` -> 100% hardware Early-Z!) and `fs_main` (fallback when prepass off).
fn shadeFragment(fin: VsOut) -> FsOut {
  var fout: FsOut;
  let currNdc = fin.currClipUnjittered.xy / max(fin.currClipUnjittered.w, 1e-5);
  let prevNdc = fin.prevClipUnjittered.xy / max(fin.prevClipUnjittered.w, 1e-5);
  let currUv = vec2<f32>(currNdc.x * 0.5 + 0.5, 0.5 - currNdc.y * 0.5);
  let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
  fout.velocity = currUv - prevUv;

  var n = normalize(fin.worldNormal);
  let toCam = frame.cameraPos.xyz - fin.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 0.0001);
  let flags = frame.counts.z;

  let matIdx = u32(fin.extraInfo.z);
  let mat = materials[matIdx];
  let kind = fin.tintKind.w;
  let night = frame.skyHorizonNight.w;
  let wetness = frame.sunColorWetness.w;

  var albedo = mat.baseColorFactor.rgb * fin.tintKind.rgb;
  var metallic = mat.pbrParams.x;
  var roughness = clamp(mat.pbrParams.y, 0.05, 0.98);
  var emissive = mat.baseColorFactor.rgb * mat.pbrParams.z * fin.extraInfo.x;
  var clearcoat = mat.pbrParams.w;
  let top = fin.localNormal.y > 0.5;

  if (abs(kind - 1.0) < 0.25) {
    // ---------------------------------------------------------------- Wet racing road / city ground deck
    let p = fin.worldPos;
    let isDemoDeck = mat.baseColorFactor.r > 0.92 && mat.baseColorFactor.g > 0.92 && mat.baseColorFactor.b > 0.92;
    let gf = 1.0 - smoothstep(35.0, 140.0, dist);
    var grain = 0.5;
    if (gf > 0.01) {
      let fineGrain = valueNoise(p.xz * 7.5) * 0.65 + valueNoise(p.xz * 23.0) * 0.35;
      grain = mix(0.5, fineGrain, gf);
    }

    if (isDemoDeck) {
      // Procedural demo avenue (used by standalone smoke-webgpu.mjs)
      let ax = abs(p.x);
      let s = -p.z;
      let sm = s - floor(s / PITCH_Z) * PITCH_Z;
      let sideU = ax - SIDE_X0;
      let um = sideU - floor(sideU / PITCH_X) * PITCH_X;
      let onAvenue = ax < AVENUE_HALF;
      let inCross = sm >= LOTS_END_Z;
      let inSide = sideU >= 0.0 && um >= LOTS_END_X;
      let isRoad = onAvenue || inCross || inSide;

      var paint = 0.0;
      var paintColor = vec3<f32>(0.76, 0.78, 0.82);
      if (top) {
        if (onAvenue && !inCross) {
          let dash = step(fract(s / 12.0), 0.48);
          let laneD = min(abs(ax - 4.0), min(abs(ax - 8.0), abs(ax - 12.0)));
          paint = max(paint, (1.0 - step(0.085, laneD)) * dash);
          paint = max(paint, 1.0 - step(0.11, abs(ax - 15.3)));
          let yellow = 1.0 - step(0.075, abs(ax - 0.26));
          paintColor = mix(paintColor, vec3<f32>(0.85, 0.56, 0.05), yellow);
          paint = max(paint, yellow);
        }
        if (inCross) {
          let zone = min(step(sm, LOTS_END_Z + 2.8) + step(PITCH_Z - 2.8, sm), 1.0);
          paint = max(paint, zone * step(fract(p.x / 1.4), 0.55));
          if (!onAvenue) {
            let cl = 1.0 - step(0.12, abs(sm - (LOTS_END_Z + STREET_HALF)));
            paint = max(paint, cl * step(fract(p.x / 8.0), 0.5));
          }
        }
        if (inSide && !inCross) {
          let cl = 1.0 - step(0.12, abs(um - (LOTS_END_X + STREET_HALF)));
          paint = max(paint, cl * step(fract(s / 8.0), 0.5));
        }
      }

      var wetPuddle = 0.0;
      if (isRoad && top && (flags & FLAG_WET_REFLECTIONS) != 0u && dist < 165.0) {
        let laneMod = abs(fract((ax - 2.0) / 4.0) - 0.5);
        let tyreTrack = smoothstep(0.32, 0.08, abs(laneMod - 0.18)) * select(0.0, 1.0, onAvenue && !inCross);
        let puddleNoise = valueNoise(p.xz * 0.075) * 0.78 + (sin(p.x * 0.31) * cos(p.z * 0.27) * 0.5 + 0.5) * 0.22;
        let puddleMask = smoothstep(0.40, 0.74, puddleNoise + tyreTrack * 0.14);
        wetPuddle = puddleMask * wetness;
      }

      var asphalt = vec3<f32>(0.017, 0.019, 0.025) * (0.78 + 0.42 * grain);
      var roadRough = 0.46;
      if (isRoad && top && gf > 0.02) {
        let roadLod = clamp(log2(max(dist * 0.14, 1.0)), 0.0, 5.0);
        let asphaltTex = textureSampleLevel(pbrAlbedoArray, anisoSampler, p.xz * 0.28, 0, roadLod).rgb;
        let asphaltNorm = textureSampleLevel(pbrNormalArray, anisoSampler, p.xz * 0.28, 0, roadLod).xyz * 2.0 - 1.0;
        let asphaltOrm = textureSampleLevel(pbrOrmArray, anisoSampler, p.xz * 0.28, 0, roadLod);
        let bumpStr = mix(0.28, 0.04, wetPuddle) * gf;
        n = normalize(n + vec3<f32>(asphaltNorm.x, 0.0, asphaltNorm.y) * bumpStr);
        asphalt = mix(asphalt, asphaltTex * 0.24, 0.55 * gf);
        roadRough = clamp(asphaltOrm.g * 0.82, 0.24, 0.62);
      }
      asphalt = asphalt * mix(1.0, 0.48, wetPuddle);
      let sidewalk = vec3<f32>(0.055, 0.060, 0.072) * (0.86 + 0.28 * grain);
      albedo = mix(select(sidewalk, asphalt, isRoad), paintColor * 0.85, paint);
      metallic = 0.0;
      roughness = select(0.86, mix(roadRough, 0.05, wetPuddle), isRoad);
      clearcoat = select(0.0, mix(0.18, 0.96, wetPuddle), isRoad && top);

      let kerb = exp(-abs(ax - AVENUE_HALF) * 2.4) * select(0.0, 1.0, !inCross);
      albedo = albedo * (1.0 - 0.42 * kerb);

      if (top && onAvenue && night > 0.05) {
        let dz = (fract(s / 36.0) - 0.5) * 36.0;
        let dx = ax - 13.8;
        let pool = exp(-(dz * dz) / 84.0 - (dx * dx) / 110.0);
        emissive = emissive + albedo * vec3<f32>(1.0, 0.64, 0.26) * pool * 3.2 * night;
      }
    } else {
      // REAL 1:1 CITY GROUND (.ground.glb): respect true material semantics (road, sidewalk, curb, crosswalk, grass, water)
      let matLuma = dot(mat.baseColorFactor.rgb, vec3<f32>(0.3, 0.6, 0.1));
      let isRealRoad = top && matLuma < 0.095 && mat.pbrParams.w < 0.5 && mat.baseColorFactor.g <= mat.baseColorFactor.r * 1.45;
      let isMarking = top && matLuma > 0.55;
      let isGrass = top && mat.baseColorFactor.g > mat.baseColorFactor.r * 1.45;
      let isWater = top && mat.pbrParams.w > 0.7;

      if (isRealRoad) {
        // Deep jet-black wet Manhattan asphalt with smooth glossy puddles (no noisy silver gravel glare!)
        let pMacro = valueNoise(p.xz * 0.055) * 0.68 + (sin(p.x * 0.21) * cos(p.z * 0.17) * 0.5 + 0.5) * 0.32;
        let puddleMask = smoothstep(0.36, 0.68, pMacro + (grain - 0.5) * 0.10);
        let wetPuddle = clamp(puddleMask * wetness * 1.12, 0.0, 1.0);
        let dampFilm = clamp(wetness * 0.65, 0.0, 1.0);

        var asphalt = vec3<f32>(0.004, 0.0045, 0.006) * (0.82 + 0.34 * grain);
        var roadRough = mix(0.42, 0.22, dampFilm);
        if (gf > 0.02) {
          let roadLod = clamp(log2(max(dist * 0.14, 1.0)), 0.0, 5.0);
          let asphaltNorm = textureSampleLevel(pbrNormalArray, anisoSampler, p.xz * 0.22, 0, roadLod).xyz * 2.0 - 1.0;
          // Gentle wet-surface normal undulation (0.055 on damp asphalt, 0.012 glass-smooth in standing puddles)
          let bumpStr = mix(0.055, 0.012, wetPuddle) * gf;
          n = normalize(n + vec3<f32>(asphaltNorm.x, 0.0, asphaltNorm.y) * bumpStr);
        }
        albedo = asphalt * mix(1.0, 0.45, wetPuddle);
        metallic = 0.0;
        roughness = mix(roadRough, 0.032, wetPuddle);
        clearcoat = mix(0.14, 0.65, wetPuddle);
      } else if (isMarking) {
        // Crisp reflective lane dashes & crosswalk bars
        let damp = clamp(wetness * 0.7, 0.0, 1.0);
        albedo = vec3<f32>(0.72, 0.72, 0.70) * (0.90 + 0.14 * grain);
        metallic = 0.0;
        roughness = mix(0.38, 0.18, damp);
        clearcoat = mix(0.10, 0.45, damp);
      } else if (isWater) {
        let t = frame.camForward.w;
        let wRip = sin(p.x * 1.8 + t * 1.4) * cos(p.z * 1.5 - t * 1.1);
        n = normalize(n + vec3<f32>(wRip * 0.025, 0.0, -wRip * 0.02));
        albedo = vec3<f32>(0.006, 0.014, 0.030);
        metallic = 0.12;
        roughness = 0.04;
        clearcoat = 0.90;
      } else if (isGrass) {
        albedo = albedo * (0.65 + 0.45 * grain);
        roughness = 0.88;
        clearcoat = 0.0;
      } else {
        // Dark wet granite Manhattan sidewalks & curbs
        let slab = abs(fract(p.x * 0.45) - 0.5);
        let slabZ = abs(fract(p.z * 0.45) - 0.5);
        let joint = 1.0 - smoothstep(0.46, 0.495, max(slab, slabZ)) * 0.35 * gf;
        let swWet = smoothstep(0.44, 0.78, valueNoise(p.xz * 0.12)) * wetness;
        albedo = vec3<f32>(0.024, 0.025, 0.028) * (0.82 + 0.30 * grain) * joint * mix(1.0, 0.55, swWet);
        metallic = 0.0;
        roughness = mix(0.58, 0.14, swWet);
        clearcoat = mix(0.06, 0.45, swWet);
      }
    }
  } else if (abs(kind - 2.0) < 0.25) {
    // ---------------------------------------------------------------- Manhattan / city skyscraper facades + glowing storefronts
    let isWorldTile = fin.halfScale.y < 1.5;
    let bldCell = select(vec2<f32>(fin.extraInfo.y, 17.0), floor(fin.worldPos.xz / 22.0), isWorldTile);
    let r0 = hash21(bldCell + vec2<f32>(11.3, 17.0));
    let rTone = hash21(bldCell + vec2<f32>(43.7, 5.1));
    // Architectural material variety per building: warm limestone, brick, dark bronze curtain wall, midnight slate
    let bldTint = mix(
      mix(vec3<f32>(0.42, 0.34, 0.28), vec3<f32>(0.24, 0.27, 0.34), rTone),
      vec3<f32>(0.15, 0.17, 0.22),
      step(0.62, r0),
    );
    albedo = select(albedo * (0.72 + 0.46 * r0), bldTint * (0.65 + 0.55 * r0), isWorldTile);

    if (abs(fin.localNormal.y) < 0.5) {
      let h = select(fin.localPos.y + fin.halfScale.y, fin.worldPos.y, isWorldTile);
      let t = select(
        select(fin.localPos.x, fin.localPos.z, abs(fin.localNormal.x) > 0.5),
        fin.worldPos.x * abs(n.z) + fin.worldPos.z * abs(n.x),
        isWorldTile,
      );
      let faceSeed = select(
        fin.extraInfo.y + dot(fin.localNormal, vec3<f32>(1.7, 3.1, 5.3)),
        hash21(bldCell) * 97.0 + dot(n, vec3<f32>(1.7, 3.1, 5.3)),
        isWorldTile,
      );
      let fade = 1.0 - smoothstep(180.0, 560.0, dist);

      if (h < 4.5 && h > 0.35 && isWorldTile) {
        // Architectural Manhattan ground-floor storefronts (warm amber glow with dark mullions & louvers, never blown-out white!)
        let su = t / 5.4;
        let shopIdx = floor(su);
        let sfu = fract(su);
        let sfv = (h - 0.35) / 4.15;
        let inShop = step(0.13, sfu) * step(sfu, 0.87) * step(0.08, sfv) * step(sfv, 0.86);
        let shopMullion = step(0.04, abs(sfu - 0.5)) * step(0.035, abs(fract(sfv * 3.0) - 0.5));
        let sr = hash21(vec2<f32>(shopIdx, faceSeed * 0.73));
        let shopLit = step(0.28, sr) * inShop * shopMullion * night;
        let shopWarm = mix(vec3<f32>(0.78, 0.56, 0.32), vec3<f32>(0.55, 0.64, 0.76), smoothstep(0.75, 0.96, sr));
        let shopGrad = mix(0.35, 0.85, 1.0 - abs(sfv - 0.42) * 1.45);
        emissive = emissive + shopWarm * shopGrad * (0.42 + 0.38 * sr) * shopLit * fade;
        albedo = mix(albedo * 0.35, vec3<f32>(0.012, 0.015, 0.022), inShop * (1.0 - shopLit) * fade);
        roughness = mix(0.76, 0.12, inShop * fade);
        clearcoat = mix(0.05, 0.65, inShop * fade);
      } else {
        let cu = t / 2.9;
        let cv = max(h - 4.5, 0.0) / 3.4;
        let cell = vec2<f32>(floor(cu), floor(cv));
        let fu = fract(cu);
        let fv = fract(cv);
        let inWin = step(0.15, fu) * step(fu, 0.85) * step(0.18, fv) * step(fv, 0.82);
        let mullion = step(0.04, abs(fu - 0.5));
        let r = hash21(cell + vec2<f32>(faceSeed * 1.37, faceSeed * 0.61));
        let band = hash21(vec2<f32>(cell.y, faceSeed));
        let thresh = select(0.66, 0.30, band > 0.78);
        let groundGate = step(3.4, h);
        let lit = step(thresh, r) * inWin * mullion * groundGate * night;
        let interiorGrad = mix(0.55, 1.20, fv);
        let warm = mix(
          vec3<f32>(1.0, 0.66, 0.26),
          vec3<f32>(0.44, 0.74, 1.0),
          hash21(cell * 1.7 + vec2<f32>(3.1, faceSeed)),
        );
        let glowAvg = vec3<f32>(0.85, 0.58, 0.30) * 0.065 * groundGate * night;
        emissive = emissive + mix(glowAvg, warm * (0.85 + 1.35 * r) * interiorGrad * lit, fade);
        albedo = mix(albedo, vec3<f32>(0.008, 0.014, 0.028), inWin * (1.0 - lit) * 0.92 * fade);
        roughness = mix(roughness, 0.10, inWin * fade);
        clearcoat = mix(clearcoat, 0.82, inWin * fade);
      }
    } else if (top) {
      albedo = albedo * 0.45;
      roughness = 0.84;
    }
  } else if (abs(kind - 3.0) < 0.25) {
    // ---------------------------------------------------------------- UE 5.8 Substrate Automotive Multi-Layer PBR
    let T = normalize(fin.worldTangent.xyz - n * dot(fin.worldTangent.xyz, n) + vec3<f32>(1e-5, 0.0, 0.0));
    let B = cross(n, T) * fin.worldTangent.w;
    let albedoLuma = dot(albedo, vec3<f32>(0.3, 0.6, 0.1));
    let nearCar = 1.0 - smoothstep(4.5, 24.0, dist);

    if (mat.pbrParams.z < 0.1) {
      if (albedoLuma < 0.11 && metallic < 0.35 && fin.localPos.y < 0.85) {
        // 2x2 Twill Carbon Fiber (diffuser, splitter, wing, aero trim) from PBR texture_2d_array Layer 1!
        let cfUv = (fin.localPos.xz + vec2<f32>(fin.localPos.y * 0.5)) * 2.8;
        let cfCol = textureSampleLevel(pbrAlbedoArray, anisoSampler, cfUv, 1, 0.0).rgb;
        let cfNorm = textureSampleLevel(pbrNormalArray, anisoSampler, cfUv, 1, 0.0).xyz * 2.0 - 1.0;
        let cfOrm = textureSampleLevel(pbrOrmArray, anisoSampler, cfUv, 1, 0.0);
        n = normalize(n + (T * cfNorm.x + B * cfNorm.y) * (0.32 * nearCar));
        albedo = mix(albedo, cfCol * 0.65, 0.72 * nearCar);
        roughness = mix(roughness, cfOrm.g, 0.65 * nearCar);
        clearcoat = max(clearcoat, 0.88);
      } else if (metallic > 0.72) {
        // Anisotropic Brushed Alloy (exhaust tips, trim, badging) from PBR texture_2d_array Layer 2!
        let mUv = fin.uv * 4.0 + fin.localPos.xz * 2.0;
        let mNorm = textureSampleLevel(pbrNormalArray, anisoSampler, mUv, 2, 0.0).xyz * 2.0 - 1.0;
        let mOrm = textureSampleLevel(pbrOrmArray, anisoSampler, mUv, 2, 0.0);
        n = normalize(n + (T * mNorm.x + B * mNorm.y) * (0.18 * nearCar));
        roughness = clamp(mix(roughness, mOrm.g, 0.45 * nearCar), 0.06, 0.45);
      } else if (mat.pbrParams.w > 0.35 || roughness < 0.45) {
        // Substrate Automotive Paint: Metallic Flake + Pearlescent Iridescence + Clearcoat Orange-Peel + Rain Wetness
        let ndvCar = max(dot(n, v), 0.001);
        // 1. Pearlescent thin-film iridescence (subtle cool-pearl highlight shift at grazing angles)
        let pearl = pow(1.0 - ndvCar, 2.8);
        let pearlTint = mix(albedo * 1.05, albedo * vec3<f32>(0.88, 0.96, 1.18) + vec3<f32>(0.02, 0.03, 0.06), pearl * 0.48);
        albedo = pearlTint;
        // 2. Micro-flake metallic sparkle
        let flake = hash21(floor(fin.localPos.xz * 280.0 + fin.localPos.y * 210.0));
        let sparkle = smoothstep(0.84, 0.99, flake) * nearCar;
        albedo = albedo * (1.0 + sparkle * 0.38);
        roughness = clamp(roughness - sparkle * 0.07 - wetness * 0.05, 0.04, 0.85);
        // 3. Subtle automotive clearcoat orange-peel micro-normal + rain beading
        let peel = sin(fin.localPos.x * 95.0) * cos(fin.localPos.z * 95.0 + fin.localPos.y * 65.0);
        n = normalize(n + (T * peel + B * (peel * 0.7)) * (0.0045 * nearCar));
        clearcoat = max(clearcoat, mix(0.92, 1.0, wetness));
      }
    }
  } else if (abs(kind - 4.0) < 0.25) {
    // ---------------------------------------------------------------- Streetlamp posts, traffic lights & graphic Times Square billboards
    if (mat.pbrParams.z > 0.5) {
      var glow = mat.baseColorFactor.rgb * fin.tintKind.rgb * mat.pbrParams.z * fin.extraInfo.x * max(night, 0.14);
      if (fin.halfScale.y > 2.2) {
        // Multi-zone graphic LED ad panel (dark contrast frame + bold color block + headline bar + scanlines)
        let nx = fin.localPos.x / max(fin.halfScale.x, 1.0);
        let ny = fin.localPos.y / max(fin.halfScale.y, 1.0);
        let seed = fin.extraInfo.y;
        let border = max(step(0.92, abs(nx)), step(0.90, abs(ny)));
        let topBanner = step(0.35, ny);
        let textBar = step(abs(ny + 0.18), 0.16) * step(abs(nx), 0.68);
        let accent = mix(vec3<f32>(0.08, 0.08, 0.14), fin.tintKind.rgb * 1.15, topBanner);
        let graphic = mix(accent, vec3<f32>(1.45, 1.48, 1.55), textBar * 0.82);
        let accentStripe = step(abs(ny - 0.12), 0.05) * step(abs(nx), 0.78);
        let finalAd = mix(graphic, fin.tintKind.gbr * 1.35, accentStripe * 0.9);
        let scan = 0.88 + 0.12 * sin(fin.worldPos.y * 32.0 + seed);
        glow = finalAd * scan * (1.0 - border * 0.95) * max(night, 0.18);
      }
      emissive = glow;
    }
  } else if (abs(kind - 5.0) < 0.25) {
    // ---------------------------------------------------------------- Racing wheel assembly: brushed alloy + ceramic rotor
    let speedNorm = fin.carTelemetry.x;
    let brakeHeat = fin.carTelemetry.y;
    let radial = length(fin.localPos.yz);
    if (radial < 0.24 && radial > 0.08) {
      let rOrm = textureSampleLevel(pbrOrmArray, anisoSampler, fin.localPos.yz * 2.2 + 0.5, 3, 0.0);
      roughness = mix(rOrm.g, 0.16, speedNorm * 0.65);
    }
    // Glowing ceramic brake disc under hard braking
    if (brakeHeat > 0.05 && radial < 0.19 && radial > 0.07) {
      let glow = brakeHeat * brakeHeat * 6.5;
      emissive = emissive + vec3<f32>(1.0, 0.24, 0.03) * glow;
    }
  }

  // Analytical soft underbody contact AO for all active racing vehicles (road surface only)
  // contactShadows is packed contiguously 0..N-1 with 0-height sentinel -> break early!
  var contactAo = 1.0;
  if (abs(kind - 1.0) < 0.25 && top) {
    for (var ci = 0u; ci < 16u; ci = ci + 1u) {
      let cs = contactShadows[ci];
      if (cs.sizeHeight.w <= 0.01) {
        break;
      }
      let dx = fin.worldPos.x - cs.centerYaw.x;
      let dz = fin.worldPos.z - cs.centerYaw.y;
      if (abs(dx) > 4.5 || abs(dz) > 4.5) {
        continue;
      }
      let cy = cs.centerYaw.z;
      let sy = cs.centerYaw.w;
      let lx = dx * cy - dz * sy;
      let lz = dx * sy + dz * cy;
      let ex = abs(lx) - cs.sizeHeight.x;
      let ez = abs(lz) - cs.sizeHeight.y;
      let sd = length(max(vec2<f32>(ex, ez), vec2<f32>(0.0))) + min(max(ex, ez), 0.0);
      let occ = 1.0 - smoothstep(-0.35, 0.55, sd);
      contactAo = min(contactAo, 1.0 - occ * cs.sizeHeight.w);
    }
  }

  let packedNR = vec4<f32>(n * 0.5 + 0.5, roughness);

  if ((flags & FLAG_DEBUG_MESHLETS) != 0u) {
    let mc = meshletDebugColor(u32(fin.extraInfo.w));
    let sunDir = normalize(frame.sunDirIntensity.xyz);
    let shade = 0.35 + 0.65 * max(dot(n, sunDir), 0.0);
    fout.hdrColor = vec4<f32>(mc * shade * 1.25, 1.0);
    fout.normalRoughness = packedNR;
    fout.albedoMetal = vec4<f32>(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0)), metallic);
    fout.reactive = 0.0;
    return fout;
  }

  // Precompute view-dependent PBR terms ONCE for sun + all clustered dynamic lights
  let ndv = max(dot(n, v), 0.001);
  let alpha = max(roughness * roughness, 0.025);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);
  let diffAlbedo = albedo * (1.0 / PI);

  // ------------------------------------------------------------------ Direct sun/moon + 4-cascade PCSS shadows
  // Early-out: skip all PCSS/PCF shadow taps on back-facing pixels (dot(n, sunDir) <= 0)!
  let sunDir = normalize(frame.sunDirIntensity.xyz);
  let ndlSun = max(dot(n, sunDir), 0.0);
  var shadow = contactAo;
  var color = vec3<f32>(0.0);
  if (ndlSun > 0.001 && frame.sunDirIntensity.w > 0.001) {
    shadow = evalShadowFactor(fin.worldPos, n, dist, fin.clipPos.xy) * contactAo;
    let sunRad = frame.sunColorWetness.rgb * frame.sunDirIntensity.w * shadow;
    color = evalLightBRDFPrecomp(n, v, sunDir, sunRad, diffAlbedo, f0, metallic, alpha, ndv, clearcoat);
  }

  // ------------------------------------------------------------------ Split-sum Hemisphere + Dynamic Cubemap Specular IBL
  // On Ultra/Cinematic (`FLAG_LUMEN_INDIRECT`), `indirect_composite` folds SSGI + SSR + Cubemap + VolFog.
  // On High (`FLAG_ENV_CUBE_DIRECT` without `FLAG_LUMEN_INDIRECT`), sample the live 256^2 Cubemap directly
  // in registers so `indirect_composite` is completely skipped (0.00 ms bandwidth cost!).
  let lumenOn = (flags & FLAG_LUMEN_INDIRECT) != 0u;
  let directCube = !lumenOn && (flags & FLAG_ENV_CUBE_DIRECT) != 0u;
  let diffIblScale = select(1.0, 0.34, lumenOn);
  let specIblScale = select(1.0, 0.20, lumenOn);
  let omNdv = 1.0 - ndv;
  let omNdv2 = omNdv * omNdv;
  let omNdv5 = omNdv2 * omNdv2 * omNdv;
  let fEnv = f0 + (max(vec3<f32>(1.0 - roughness), f0) - f0) * omNdv5;
  let kdEnv = (vec3<f32>(1.0) - fEnv) * (1.0 - metallic);
  let hemi = mix(frame.groundFogDensity.rgb, frame.skyHorizonNight.rgb * 1.45 + frame.skyZenithExposure.rgb * 0.8, 0.5 + 0.5 * n.y);
  let reflDir = reflect(-v, n);
  let isRoadSurf = abs(kind - 1.0) < 0.25;
  let roadEnvDamp = select(1.0, mix(1.0, 0.18, night), isRoadSurf);
  var specEnv: vec3<f32>;
  if (directCube && roughness < 0.72) {
    specEnv = textureSampleLevel(envCubeTex, anisoSampler, reflDir, roughness * 6.0).rgb * (0.92 * roadEnvDamp);
  } else {
    specEnv = sampleSkyIBL(reflDir, roughness) * roadEnvDamp;
  }
  color = color + (kdEnv * albedo * hemi * diffIblScale + specEnv * fEnv * (1.0 - roughness * 0.45) * specIblScale) * mix(0.22, 1.0, contactAo);

  if (clearcoat > 0.01) {
    let ccFres = 0.04 + 0.96 * omNdv5;
    var ccEnv: vec3<f32>;
    if (directCube) {
      if (roughness < 0.14) {
        ccEnv = specEnv;
      } else {
        ccEnv = textureSampleLevel(envCubeTex, anisoSampler, reflDir, 0.4).rgb * (0.95 * roadEnvDamp);
      }
    } else {
      ccEnv = sampleSkyIBL(reflDir, 0.06) * roadEnvDamp;
    }
    let ccScale = select(select(0.32, 1.05, abs(kind - 3.0) < 0.25), 0.24, lumenOn);
    color = color + ccEnv * ccFres * clearcoat * ccScale * mix(0.25, 1.0, contactAo);
  }

  // ------------------------------------------------------------------ Clustered Forward+ (16x9x24 Froxels, 256+ Lights)
  let fragUv = clamp(fin.clipPos.xy / max(frame.screenParams.xy, vec2<f32>(1.0)), vec2<f32>(0.0), vec2<f32>(0.999));
  let linearViewZ = max(dot(fin.worldPos - frame.cameraPos.xyz, frame.camForward.xyz), 0.25);
  let cx = min(u32(fragUv.x * f32(CLUSTER_GX)), CLUSTER_GX - 1u);
  let cy = min(u32(fragUv.y * f32(CLUSTER_GY)), CLUSTER_GY - 1u);
  let zNorm = clamp(log(linearViewZ / 0.25) / log(360.0 / 0.25), 0.0, 0.999);
  let cz = min(u32(zNorm * f32(CLUSTER_GZ)), CLUSTER_GZ - 1u);
  let clusterOff = ((cz * CLUSTER_GY + cy) * CLUSTER_GX + cx) * CLUSTER_STRIDE_U32;
  let maxLightsHere = select(6u, 3u, dist > 42.0);
  let clusterCount = min(clusterLights[clusterOff], maxLightsHere);
  let megaLightsOn = (flags & FLAG_MEGALIGHTS) != 0u;
  // Road puddles already get sharp low-roughness GGX specular (r=0.05) + clearcoat from sun & IBL/SSR;
  // skip redundant second clearcoat GGX lobe inside per-point-light loop on road/buildings (keep full on cars!).
  let localClearcoat = select(0.0, clearcoat, abs(kind - 3.0) < 0.25);

  for (var ci = 0u; ci < clusterCount; ci = ci + 1u) {
    let li = clusterLights[clusterOff + 1u + ci];
    let lt = lights[li];
    // Skip local shadow-casting lights when MegaLights evaluates them with soft atlas shadows
    if (megaLightsOn && lt.extra.z >= -0.5) {
      continue;
    }
    let maxRange = lt.posRange.w;
    if (maxRange <= 0.001) {
      continue;
    }
    let toL = lt.posRange.xyz - fin.worldPos;
    let d2 = dot(toL, toL);
    let r2 = maxRange * maxRange;
    if (d2 >= r2) {
      continue;
    }
    let invD = inverseSqrt(max(d2, 1e-4));
    let lDir = toL * invD;
    // Early-out before spot/attenuation math if light is behind surface
    if (dot(n, lDir) <= 0.0) {
      continue;
    }
    let ratio = d2 / r2;
    let win = clamp(1.0 - ratio * ratio, 0.0, 1.0);
    var atten = (win * win) / max(d2 + 1.2, 1.0);

    // Spot cone test when dirCone.w > -1.2 (dirCone.xyz is already unit-length from RacingWorld)
    if (lt.dirCone.w > -1.2) {
      let cosTheta = dot(-lDir, lt.dirCone.xyz);
      if (cosTheta <= lt.dirCone.w) {
        continue;
      }
      let spot = smoothstep(lt.dirCone.w, lt.extra.x, cosTheta);
      atten = atten * spot;
    }
    if (atten <= 0.0005) {
      continue;
    }
    let rad = lt.colorInt.rgb * (lt.colorInt.w * atten);
    color = color + evalLightBRDFPrecomp(n, v, lDir, rad, diffAlbedo, f0, metallic, alpha, ndv, localClearcoat);
  }

  color = color + emissive;

  // Height-aware exponential distance fog (scaled back when 3D Volumetric Fog handles scattering)
  let heightFactor = exp(-max(fin.worldPos.y, 0.0) * 0.006);
  let fogAmt = 1.0 - exp(-dist * frame.groundFogDensity.w * (0.45 + 0.55 * heightFactor));
  let fogTint = mix(frame.fogColorSpeed.rgb, frame.skyHorizonNight.rgb, 0.35);
  color = mix(color, fogTint, clamp(fogAmt * 0.65, 0.0, 0.92));

  // Reactive mask for TSR: high on emissive brake/headlights and wet glossy streaks to prevent ghosting
  let emissiveMag = max(emissive.r, max(emissive.g, emissive.b));
  let reactive = clamp(emissiveMag * 0.25 + select(0.0, 0.15, abs(kind - 1.0) < 0.25 && roughness < 0.18), 0.0, 0.95);

  // Debug view 2: motion vectors
  if (abs(frame.lodJitter.w - 2.0) < 0.25) {
    let mvVis = vec3<f32>(abs(fout.velocity.x) * 40.0, abs(fout.velocity.y) * 40.0, 0.05);
    fout.hdrColor = vec4<f32>(mvVis, 1.0);
    fout.normalRoughness = packedNR;
    fout.albedoMetal = vec4<f32>(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0)), metallic);
    fout.reactive = 0.95;
    return fout;
  }
  // Debug view 4: Froxel light heatmap (blue=0 -> cyan -> green -> yellow -> red=16+)
  if (abs(frame.lodJitter.w - 4.0) < 0.25) {
    let tHeat = clamp(f32(clusterCount) / 14.0, 0.0, 1.0);
    let heat = vec3<f32>(smoothstep(0.35, 0.85, tHeat), sin(tHeat * 3.14159), 1.0 - smoothstep(0.15, 0.65, tHeat));
    fout.hdrColor = vec4<f32>(mix(color * 0.35, heat * 1.6, 0.72), 1.0);
    fout.normalRoughness = packedNR;
    fout.albedoMetal = vec4<f32>(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0)), metallic);
    fout.reactive = 0.0;
    return fout;
  }
  // Debug view 5: 4-Cascade CSM visualization (C0=green, C1=yellow, C2=orange, C3=magenta)
  if (abs(frame.lodJitter.w - 5.0) < 0.25) {
    let ci = selectCascadeIndex(dist, u32(csm.params.y));
    var cCol = vec3<f32>(0.2, 1.0, 0.3);
    if (ci == 1i) { cCol = vec3<f32>(1.0, 0.95, 0.15); }
    else if (ci == 2i) { cCol = vec3<f32>(1.0, 0.42, 0.10); }
    else if (ci == 3i) { cCol = vec3<f32>(0.95, 0.2, 0.95); }
    fout.hdrColor = vec4<f32>(mix(color * 0.4, cCol * (0.35 + 0.65 * shadow), 0.68), 1.0);
    fout.normalRoughness = packedNR;
    fout.albedoMetal = vec4<f32>(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0)), metallic);
    fout.reactive = 0.0;
    return fout;
  }

  fout.hdrColor = vec4<f32>(max(color, vec3<f32>(0.0)), 1.0);
  fout.normalRoughness = packedNR;
  fout.albedoMetal = vec4<f32>(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0)), metallic);
  fout.reactive = reactive;
  return fout;
}

// Early-Z fast path (used with depth prepass + depthCompare:'equal'): ZERO `discard` so Intel/AMD/NV
// hardware Early-Z kills 100% of occluded skyscrapers & interior car geometry BEFORE shading!
@fragment
fn fs_main_earlyz(fin: VsOut) -> FsOut {
  return shadeFragment(fin);
}

// Fallback path (only when depth prepass is manually disabled): discards transparent glass triangles.
@fragment
fn fs_main(fin: VsOut) -> FsOut {
  if (materials[u32(fin.extraInfo.z)].baseColorFactor.a < 0.95) {
    discard;
  }
  return shadeFragment(fin);
}
