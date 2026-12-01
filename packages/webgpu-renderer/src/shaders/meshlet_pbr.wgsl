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
@group(0) @binding(21) var signAtlasTex: texture_2d<f32>;
@group(0) @binding(22) var signAtlasSampler: sampler;

const PI: f32 = 3.14159265;
const FLAG_DEBUG_MESHLETS: u32 = 4u;
const FLAG_WET_REFLECTIONS: u32 = 8u;
const FLAG_LUMEN_INDIRECT: u32 = 128u;
const FLAG_MEGALIGHTS: u32 = 256u;
const FLAG_ENV_CUBE_DIRECT: u32 = 512u;
const FLAG_LEGACY_PARITY: u32 = 1024u;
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
  @location(12) vColor: vec4<f32>,
  @location(13) @interpolate(flat) vBld: vec4<f32>,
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

  // Unpack per-vertex COLOR_0 + _BLD attributes stored in `tangents` by pack-meshlets.mjs
  let surfKind = inst.colorKind.w;
  if (abs(surfKind - 2.0) < 0.25) {
    // CityBuilding (.bld.glb / .far.glb): facade packs RGB24 in lt.x, a8+seed in lt.y, floors*16+kind in lt.z, era in lt.w
    if (lt.x > 1.5 || lt.y > 1.5) {
      let rgbInt = u32(max(lt.x, 0.0) + 0.5);
      let r = f32(rgbInt & 255u) / 255.0;
      let g = f32((rgbInt >> 8u) & 255u) / 255.0;
      let b = f32((rgbInt >> 16u) & 255u) / 255.0;
      let ao = clamp(floor(lt.y) / 255.0, 0.15, 1.0);
      let seed = fract(lt.y);
      let fk = u32(max(lt.z, 0.0) + 0.5);
      let bKind = f32(fk & 15u);
      let floors = f32(fk >> 4u);
      vout.vColor = vec4<f32>(r, g, b, ao);
      vout.vBld = vec4<f32>(seed, floors, bKind, lt.w);
    } else {
      vout.vColor = lt;
      vout.vBld = vec4<f32>(fract(inst.extra.z * 0.137), 8.0, 1.0, 0.5);
    }
  } else if (abs(surfKind - 1.0) < 0.25 || abs(surfKind - 7.0) < 0.25) {
    // Ground tiles (.ground.glb COLOR_0) & LegacyProp (color.rgb + glow)
    vout.vColor = lt;
    vout.vBld = vec4<f32>(0.0);
  } else if (abs(surfKind - 6.0) < 0.25) {
    // SignAtlas: colorKind.x = kind, colorKind.y = seed, scale.x = W, scale.y = H
    vout.vColor = vec4<f32>(1.0);
    vout.vBld = vec4<f32>(inst.colorKind.x, inst.colorKind.y, sqrt(c0Len2), sqrt(c1Len2));
  } else {
    vout.vColor = vec4<f32>(1.0);
    vout.vBld = vec4<f32>(0.0);
  }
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

// ---- Exact 1:1 Legacy Facade / Ground / Signage helpers (web/src/scene/nyc/facade.ts & groundMaterials.ts)
fn legHash11(p: f32) -> f32 {
  return fract(sin(p * 127.1) * 43758.5453);
}
fn legHash12(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453);
}
fn legCov(d: f32, w: f32) -> f32 {
  return smoothstep(-w, w, d);
}
fn legPulse(x: f32, a: f32, b: f32, w: f32) -> f32 {
  return legCov(x - a, w) * legCov(b - x, w);
}
fn legLines(x: f32, period: f32, w: f32, fwx: f32) -> f32 {
  let d = abs(fract(x / period + 0.5) - 0.5) * period;
  return (1.0 - smoothstep(w * 0.5, fwx + w * 0.5, d)) * (1.0 - smoothstep(period * 0.25, period * 0.6, fwx));
}

struct LegacySurfOut {
  albedo: vec3<f32>,
  emissive: vec3<f32>,
  normal: vec3<f32>,
  roughness: f32,
  metallic: f32,
  clearcoat: f32,
  unlit: bool,
};

// Exact 3D Ray-Box Interior Mapping from web/src/scene/nyc/facade.ts
struct RoomHit {
  hitX: f32,
  hitY: f32,
  hitZ: f32,
  midX: f32,
  midY: f32,
  inMid: f32,
  onCeil: f32,
  onFloor: f32,
  onSide: f32,
  onBack: f32,
  roomAO: f32,
};

fn rayBoxRoom(uWin: f32, vWin: f32, rayX: f32, rayY: f32, rayZ: f32, depth: f32) -> RoomHit {
  let rx = rayX * 0.54;
  let ry = rayY * 0.64;
  let rz = max(mix(rayZ, 0.82, 0.58), 0.48);
  let tBack = depth / rz;
  let rySafe = select(min(ry, -0.001), max(ry, 0.001), ry >= 0.0);
  let tY = select(-vWin / rySafe, (1.0 - vWin) / rySafe, ry >= 0.0);
  let rxSafe = select(min(rx, -0.001), max(rx, 0.001), rx >= 0.0);
  let tX = select(-uWin / rxSafe, (1.0 - uWin) / rxSafe, rx >= 0.0);
  let tHit = min(tBack, min(tY, tX));

  let hitX = clamp(uWin + rx * tHit, 0.0, 1.0);
  let hitY = clamp(vWin + ry * tHit, 0.0, 1.0);
  let hitZ = clamp((rz * tHit) / depth, 0.0, 1.0);

  let tMid = tBack * 0.46;
  let midX = uWin + rx * tMid;
  let midY = vWin + ry * tMid;
  let inMid = step(tMid, tHit) * step(0.02, midX) * step(midX, 0.98) * step(0.0, midY) * step(midY, 0.96);

  let onCeil = step(tY - 0.002, tHit) * step(0.0, ry);
  let onFloor = step(tY - 0.002, tHit) * step(ry, 0.0);
  let onSide = step(tX - 0.002, tHit) * (1.0 - onCeil) * (1.0 - onFloor);
  let onBack = 1.0 - max(onCeil, max(onFloor, onSide));

  let edgeX = smoothstep(0.0, 0.16, min(hitX, 1.0 - hitX));
  let edgeY = smoothstep(0.0, 0.16, min(hitY, 1.0 - hitY));
  let edgeZ = smoothstep(0.0, 0.22, 1.0 - hitZ + 0.12);
  let roomAO = mix(0.18, 1.0, min(edgeX, edgeY) * edgeZ);

  var rm: RoomHit;
  rm.hitX = hitX; rm.hitY = hitY; rm.hitZ = hitZ;
  rm.midX = midX; rm.midY = midY; rm.inMid = inMid;
  rm.onCeil = onCeil; rm.onFloor = onFloor; rm.onSide = onSide; rm.onBack = onBack;
  rm.roomAO = roomAO;
  return rm;
}

fn evalLegacyFacade(
  uvIn: vec2<f32>,
  uvFw: vec2<f32>,
  worldPos: vec3<f32>,
  worldNormal: vec3<f32>,
  vColor: vec4<f32>,
  vBld: vec4<f32>,
  dist: f32,
  night: f32,
  timeSec: f32,
) -> LegacySurfOut {
  var out: LegacySurfOut;
  out.unlit = false;
  out.clearcoat = 0.0;
  let u = uvIn.x;
  let v = uvIn.y;
  let tint = vColor.rgb;
  let ao = vColor.a;
  let seed = vBld.x;
  let floors = vBld.y;
  let kind = vBld.z;
  let era = vBld.w;

  let fw = max(uvFw, vec2<f32>(1e-4, 1e-4));
  let dfade = 1.0 - smoothstep(90.0, 260.0, dist);
  let mfade = 1.0 - smoothstep(22.0, 72.0, dist);

  let V = normalize(worldPos - frame.cameraPos.xyz);
  let Nw = normalize(worldNormal);
  let Tw = normalize(vec3<f32>(-Nw.z, 0.0, Nw.x) + vec3<f32>(1e-5, 0.0, 0.0));
  let rayX = dot(V, Tw);
  let rayY = V.y;
  let rayZ = max(dot(-V, Nw), 0.05);

  let k0 = step(kind, 0.5);
  let k1 = step(0.5, kind) * step(kind, 1.5);
  let k2 = step(1.5, kind) * step(kind, 2.5);
  let k3 = step(2.5, kind) * step(kind, 3.5);
  let k4 = step(3.5, kind) * step(kind, 4.5);

  let fh = select(select(select(select(select(4.0, 4.2, kind < 4.5), 4.1, kind < 3.5), 4.0, kind < 2.5), 3.6, kind < 1.5), 3.4, kind < 0.5);
  let bw = select(select(select(select(select(2.6, 3.4, kind < 4.5), 1.9, kind < 3.5), 2.8, kind < 2.5), 2.2, kind < 1.5), 1.75, kind < 0.5);
  let wf = select(select(select(select(select(0.55, 0.70, kind < 4.5), 0.88, kind < 3.5), 0.68, kind < 2.5), 0.54, kind < 1.5), 0.46, kind < 0.5);
  let hf = select(select(select(select(select(0.62, 0.68, kind < 4.5), 0.82, kind < 3.5), 0.66, kind < 2.5), 0.58, kind < 1.5), 0.56, kind < 0.5);
  let gf = select(select(4.8, 4.2, kind < 1.5), 3.8, kind < 0.5);
  let isMon = step(5.5, kind);
  let notMon = 1.0 - isMon;

  let xF = u / bw;
  let yF = (v - gf) / fh;
  let bid = floor(xF);
  let fidx = floor(yF);
  let fx = fract(xF);
  let fy = fract(yF);
  let wx = fw.x / bw;
  let wy = fw.y / fh;

  let x0 = (1.0 - wf) * 0.5;
  let x1 = 1.0 - x0;
  let y0 = 0.18;
  let y1 = y0 + hf;
  let inX = legPulse(fx, x0, x1, wx);
  let inY = legPulse(fy, y0, y1, wy);
  let win = inX * inY * notMon;

  let hasTrim = 1.0 - k3;
  let sill = legPulse(fx, x0 - 0.04, x1 + 0.04, wx) * legPulse(fy, y0 - 0.055, y0, wy) * (k0 + k1 + k4);
  let lint = legPulse(fx, x0 - 0.05, x1 + 0.05, wx) * legPulse(fy, y1, y1 + 0.075, wy) * (k0 + k1);
  let spandrel = legCov(y0 - fy, wy) * (k2 + k4 + step(4.5, kind) + k1 * step(0.6, era));
  let fmod4 = fidx - floor(fidx / 4.0) * 4.0;
  let belt = legCov(0.09 - fy, wy) * step(abs(fmod4), 0.5) * hasTrim;
  let quoin = legCov(0.38 - u, fw.x) * step(0.5, fract(v * 1.25)) * (k0 + k1);
  let trim = (sill + lint + spandrel * 0.6 + belt * 0.8 + quoin * 0.5) * dfade;

  let wl = clamp((fy - y0) / hf, 0.0, 1.0);
  let sash = (1.0 - legCov(abs(wl - 0.5) - 0.022, wy)) * (k0 + k1 + k4);
  let munt = (1.0 - legCov(abs(fx - 0.5) - 0.018, wx)) * k4;
  let mull = (1.0 - legCov(min(fx, 1.0 - fx) - 0.03, wx)) * (k2 + k3);
  let rail = sash * dfade;

  let isBrick = k0 + k1 * step(era, 0.55) + k4 * step(era, 0.45);
  let bCourses = fract(v * 12.0);
  let bRow = floor(v * 12.0);
  let bCols = fract(u * 4.2 + (bRow - floor(bRow * 0.5) * 2.0) * 0.5);
  let brickJ = 1.0 - smoothstep(0.0, 0.14, bCourses) * smoothstep(0.0, 0.1, bCols);
  let sCourses = fract(v * 2.2);
  let sRow = floor(v * 2.2);
  let sCols = fract(u * 0.9 + (sRow - floor(sRow * 0.5) * 2.0) * 0.5);
  let stoneJ = 1.0 - smoothstep(0.0, 0.06, sCourses) * smoothstep(0.0, 0.05, sCols);
  let joint = mix(stoneJ, brickJ, isBrick) * mfade;
  let courseVar = (legHash11(mix(sRow, bRow, isBrick) + seed * 37.0) - 0.5) * 0.07 * mfade;
  var wallLit = tint * (1.0 + courseVar) * (1.0 - joint * 0.22);
  var wallRoughBase = mix(0.88, 0.68, 1.0 - isBrick);
  var wallNorm = Nw;

  // Real scanned Kit v1 brick (Layer 7) & stone_wall (Layer 8) PBR textures (matches facade.ts lines 292-320)
  if (mfade > 0.01) {
    let kitLod = clamp(log2(max(dist * 0.08, 1.0)), 0.0, 5.0);
    let uvB = vec2<f32>(u / (1.4 * 1.35), v / (1.4 * 1.35));
    let uvS = vec2<f32>(u / (1.52 * 1.4), v / (1.52 * 1.4));
    let bkDiff = textureSampleLevel(pbrAlbedoArray, anisoSampler, uvB, 7, kitLod).rgb;
    let bkArm = textureSampleLevel(pbrOrmArray, anisoSampler, uvB, 7, kitLod);
    let bkNor = textureSampleLevel(pbrNormalArray, anisoSampler, uvB, 7, kitLod).xyz * 2.0 - 1.0;
    let stDiff = textureSampleLevel(pbrAlbedoArray, anisoSampler, uvS, 8, kitLod).rgb;
    let stArm = textureSampleLevel(pbrOrmArray, anisoSampler, uvS, 8, kitLod);
    let stNor = textureSampleLevel(pbrNormalArray, anisoSampler, uvS, 8, kitLod).xyz * 2.0 - 1.0;

    let scanDiff = mix(stDiff, bkDiff, isBrick);
    let scanAo = mix(stArm.r, bkArm.r, isBrick);
    let scanRough = mix(stArm.g, bkArm.g, isBrick);
    let scanNor = mix(stNor, bkNor, isBrick);
    let tintedScan = mix(scanDiff, tint * (scanDiff * 2.1), 0.55) * mix(0.68, 1.0, scanAo);
    wallLit = mix(wallLit, tintedScan, mfade * 0.88 * (1.0 - k3 * 0.8));
    wallRoughBase = mix(wallRoughBase, scanRough, mfade * 0.85);
    let Bw = vec3<f32>(0.0, 1.0, 0.0);
    wallNorm = normalize(Nw + (Tw * scanNor.x + Bw * scanNor.y) * (mfade * 0.55 * (1.0 - k3 * 0.8)));
  }

  let stoneCol = mix(wallLit, vec3<f32>(0.56, 0.52, 0.44), 0.55);
  let mullCol = mix(wallLit * 0.25, vec3<f32>(0.035, 0.04, 0.05), k3);
  let wallCol = mix(wallLit, mullCol, mull * dfade);

  // Upper-floor & ground-floor window/shop hashes
  let sd2 = floor(seed * 997.0);
  let cell = vec2<f32>(bid + sd2, fidx + sd2 * 0.73);
  let h1 = legHash12(cell);
  let h2 = legHash12(cell + vec2<f32>(17.3, 41.9));
  let h3 = legHash12(cell + vec2<f32>(73.1, 19.7));
  let h4 = legHash12(cell + vec2<f32>(11.7, 83.3));
  let office = step(1.5, kind) * step(kind, 3.5);
  let litFrac = legHash11(seed * 3.1) * 0.22 + 0.28 - office * 0.06;
  let fullFloor = step(legHash12(vec2<f32>(fidx + sd2, sd2 * 0.31)), 0.12) * office;
  let litOn = max(step(h1, litFrac), fullFloor * step(h3, 0.92));

  // Ground-floor bay layout
  let gAA = legCov(gf - v, fw.y) * notMon;
  let isGround = step(v, gf);
  let sbw = legHash11(seed * 3.3) * 2.6 + 4.6;
  let sxF = u / sbw + fract(seed * 5.9);
  let sid = floor(sxF);
  let sf = fract(sxF);
  let swx = fw.x / sbw;
  let pier = select(legHash11(seed * 5.1) * 0.05 + 0.12, 0.09, kind > 2.5);
  let sgx = legCov(sf - pier, swx) * legCov(1.0 - pier - sf, swx);
  let sgy = legCov(v - 0.58, fw.y) * legCov(gf - 1.28 - v, fw.y);
  let shopGlass = sgx * sgy;

  let hs = legHash12(vec2<f32>(sid * 1.37, sd2 + 11.0));
  let hs2 = legHash12(vec2<f32>(sid * 3.91 + 19.7, sd2 + 47.3));
  let hs3 = legHash12(vec2<f32>(sid * 7.13 + 53.1, sd2 + 89.1));
  let openShop = step(hs, 0.84);
  let shut = step(0.84, hs) * step(hs, 0.91) * (1.0 - k3);
  let lobby = step(0.91, hs);

  // Storefront neon sign above shop window (real 2048x2048 signAtlasTex!)
  let signY = legCov(v - (gf - 1.18), fw.y) * legCov((gf - 0.36) - v, fw.y);
  let signX = legCov(sf - 0.16, swx) * legCov(0.84 - sf, swx);
  let signOn = step(0.28, hs2) * (1.0 - k3) * openShop;
  let signMask = signX * signY * signOn;
  let sRaw = sid + sd2;
  let sIdx = clamp(floor(sRaw - floor(sRaw / 8.0) * 8.0), 0.0, 7.0);
  let signCol = sIdx - floor(sIdx * 0.5) * 2.0;
  let signRow = floor(sIdx * 0.5);
  let su = clamp((sf - 0.16) / 0.68, 0.02, 0.98);
  let sv = clamp((v - (gf - 1.18)) / 0.82, 0.05, 0.95);
  let signAtlasVThree = 0.25 - (signRow + (1.0 - sv)) * 0.0625;
  let signAtlasUv = vec2<f32>(signCol * 0.5 + su * 0.5, 1.0 - signAtlasVThree);
  let signLod = clamp(log2(max(dist * 0.06, 1.0)), 0.0, 6.0);
  let signTexCol = textureSampleLevel(signAtlasTex, signAtlasSampler, signAtlasUv, signLod).rgb;

  let transom = (1.0 - legCov(abs(v - 2.62) - 0.035, fw.y)) * 0.88;
  let mullion = (1.0 - legCov(abs(sf - 0.5) * sbw - 0.028, fw.x)) * 0.85;
  let shopFrame = 1.0 - max(transom, mullion);

  // Unified 3D Ray-Box Room Emissive (exact facade.ts upperRoomEmissive + storefrontEmissive)
  var emSplit = vec3<f32>(0.0);
  let glassHere = max(win, max(shopGlass, signMask));
  if (glassHere > 0.001) {
    let uWin = clamp((fx - x0) / wf, 0.0, 1.0);
    let roomDepth = mix(0.36, 0.56, h2);
    let uShop = clamp((sf - pier) / max(1.0 - pier * 2.0, 0.2), 0.0, 1.0);
    let vShop = clamp((v - 0.58) / max(gf - 1.86, 1.4), 0.0, 1.0);
    let shopDepth = mix(0.38, 0.62, hs2);
    let rm = rayBoxRoom(mix(uWin, uShop, isGround), mix(wl, vShop, isGround), rayX, rayY, rayZ, mix(roomDepth, shopDepth, isGround));
    let zAtten = 1.04 - rm.hitZ * 0.36;
    let floorBounce = rm.onFloor * mix(0.22, 0.44, 1.0 - rm.hitZ);

    var eU = vec3<f32>(0.0);
    if (gAA < 0.999) {
      let ceilGridX = fract(rm.hitX * mix(1.0, 2.0, office) + h1 * 0.3);
      let ceilGridZ = fract(rm.hitZ * 2.0);
      let officeTroffer = legPulse(ceilGridX, 0.22, 0.78, 0.08) * legPulse(ceilGridZ, 0.18, 0.82, 0.08);
      let homePendant = 1.0 - smoothstep(0.06, 0.34, length(vec2<f32>(rm.hitX - 0.5, rm.hitZ - 0.45)));
      let ceilFixture = mix(homePendant, officeTroffer, office) * rm.onCeil;
      let ceilPlenum = rm.onCeil * 0.32;
      let wallAccent = mix(
        vec3<f32>(0.95, 0.88, 0.78),
        select(select(vec3<f32>(0.85, 0.92, 0.86), vec3<f32>(0.98, 0.76, 0.56), h3 < 0.7), vec3<f32>(0.72, 0.82, 0.95), h3 < 0.35),
        0.45,
      );
      let sideShelves = mix(0.76, 1.0, smoothstep(0.12, 0.28, fract(rm.hitY * 3.0 + h2)));
      let backPanel = legPulse(rm.hitX, 0.18, 0.82, 0.06) * legPulse(rm.hitY, 0.38, 0.80, 0.06);
      let backSurf = rm.onBack * mix(0.56, 0.74, backPanel * step(0.35, h3)) * zAtten;
      let sideSurf = rm.onSide * 0.48 * sideShelves * zAtten;
      let deskX0 = h1 * 0.35 + 0.12;
      let midDesk = legPulse(rm.midX, deskX0, deskX0 + 0.42, 0.06) * (1.0 - smoothstep(0.24, 0.36, rm.midY)) * rm.inMid;
      let monitorGlow = legPulse(rm.midX, deskX0 + 0.08, deskX0 + 0.32, 0.04) * legPulse(rm.midY, 0.32, 0.52, 0.04) * rm.inMid * step(0.45, h4);
      let wallSurf = (backSurf + sideSurf + ceilPlenum + floorBounce) * (1.0 - midDesk * 0.42);
      let warm = mix(vec3<f32>(1.0, 0.68, 0.38), vec3<f32>(1.0, 0.86, 0.66), clamp(h2 * 1.8, 0.0, 1.0));
      let cool = select(vec3<f32>(0.82, 0.91, 1.0), vec3<f32>(0.45, 0.68, 1.0), h2 > 0.92);
      let lightCol = mix(warm, cool, step(0.72 - office * 0.28, h2)) * wallAccent;
      let curtain = step(0.68, h4) * (1.0 - office);
      let wlx = select(1.0 - uWin, uWin, h3 > 0.5);
      let curt = mix(1.0, smoothstep(0.08, 0.42, wlx) * 0.82 + 0.18, curtain);
      let hasBlinds = step(0.64, h4) * office;
      let blindDrop = smoothstep(1.0 - (h2 * 0.55 + 0.15), 1.0 - (h2 * 0.55 + 0.11), wl);
      let blindSlats = mix(0.35, 0.92, step(0.35, fract(fy * 22.0)));
      let blinds = mix(1.0, mix(1.0, blindSlats, blindDrop), hasBlinds * dfade);
      let roomLum = (wallSurf + ceilFixture * 1.25 + monitorGlow * 0.85) * rm.roomAO;
      let unlitRoom = (wallSurf * 0.08 + ceilFixture * 0.04) * rm.roomAO;
      let lamp = mix(unlitRoom, roomLum * (h3 * 0.38 + 0.64), litOn) * curt * blinds;
      let lit = mix(litFrac * 0.28, lamp, dfade);
      eU = lightCol * win * lit * 1.35 * max(1.0 - rail * 0.8 - munt * 0.8, 0.0);
    }

    var eG = vec3<f32>(0.0);
    if (gAA > 0.001) {
      let nSpots = floor(hs3 * 3.0) + 2.0;
      let spX = fract(rm.hitX * nSpots + hs * 0.25) - 0.5;
      let spZ = fract(rm.hitZ * 2.0) - 0.5;
      let shopCeilLights = (1.0 - smoothstep(0.05, 0.28, length(vec2<f32>(spX, spZ)))) * rm.onCeil;
      let shopCeilPlenum = rm.onCeil * 0.30;
      let wallSpotPool = 1.0 - smoothstep(0.08, 0.52, length(vec2<f32>(fract(rm.hitX * 2.0) - 0.5, rm.hitY - 0.62)));
      let shelfRows = mix(0.74, 1.0, smoothstep(0.12, 0.32, fract(rm.hitY * 4.0 + hs3)));
      let shopBackLit = rm.onBack * mix(0.52, 0.78, wallSpotPool * 0.65 + 0.35) * mix(1.0, shelfRows, step(0.45, hs2)) * zAtten;
      let shopSideLit = rm.onSide * 0.46 * shelfRows * zAtten;
      let cntX0 = hs * 0.28 + 0.14;
      let midCounter = legPulse(rm.midX, cntX0, cntX0 + 0.46, 0.06) * (1.0 - smoothstep(0.20, 0.32, rm.midY)) * rm.inMid;
      let midCaseGlow = legPulse(rm.midX, cntX0 + 0.06, cntX0 + 0.40, 0.04) * legPulse(rm.midY, 0.18, 0.28, 0.03) * rm.inMid * step(0.4, hs3);
      let shopWallLit = (shopBackLit + shopSideLit + shopCeilPlenum) * (1.0 - midCounter * 0.38);
      let shop3D = (shopWallLit + floorBounce + shopCeilLights * 1.15 + midCaseGlow * 0.65) * rm.roomAO;
      let shopCol = select(
        select(select(vec3<f32>(1.0, 0.64, 0.42), vec3<f32>(0.78, 0.90, 1.0), hs2 < 0.85), vec3<f32>(0.98, 0.90, 0.78), hs2 < 0.64),
        vec3<f32>(1.0, 0.78, 0.50),
        hs2 < 0.32,
      );
      let lobbyGlow = shop3D * lobby * 0.78;
      eG = shopCol * shopGlass * (openShop * shop3D + lobbyGlow) * shopFrame * 1.25 + signTexCol * signMask * 3.6;
    }
    emSplit = mix(eU, eG, gAA);
  }

  // 3D Exterior Architectural Glass Reflections (facade.ts lines 433-445)
  let paneWarp = sin(fx * 3.14159) * sin(wl * 3.14159) * (h2 - 0.5) * 0.06;
  let Nglass = normalize(Nw + Tw * (paneWarp * 0.12));
  let R = reflect(V, Nglass);
  let fres = clamp(0.06 + pow(1.0 - clamp(dot(-V, Nglass), 0.0, 1.0), 4.0) * 0.65, 0.0, 1.0);
  let horizonBand = smoothstep(-0.22, 0.04, R.y) * (1.0 - smoothstep(0.02, 0.38, R.y));
  let neonBand = sin(R.x * 5.5 + R.z * 6.5) * 0.5 + 0.5;
  let horizonCol = mix(vec3<f32>(0.42, 0.24, 0.12), vec3<f32>(0.18, 0.34, 0.55), neonBand);
  let skyEnv = mix(vec3<f32>(0.04, 0.05, 0.08), vec3<f32>(0.015, 0.025, 0.055), clamp(R.y * 2.0 + 0.2, 0.0, 1.0));
  let envReflCol = skyEnv + horizonCol * horizonBand * 0.55;
  let glassMask = mix(win, shopGlass * (1.0 - shut), gAA);
  let refl = envReflCol * fres * mix(0.35, 1.15, k3) * glassMask;

  let ribs = step(0.5, fract(v * 8.0)) * 0.22 + 0.78;
  let cornice = legCov(v - (gf - 0.28), fw.y) * legCov(gf - v, fw.y);
  let pierCol = mix(wallLit * 0.76, stoneCol * 0.85, cornice);
  let gCol = mix(pierCol, vec3<f32>(0.012, 0.015, 0.02), shopGlass);
  let gCol2 = mix(gCol, vec3<f32>(0.07, 0.075, 0.085) * ribs, shopGlass * shut);
  let gAlb = mix(gCol2, vec3<f32>(0.015, 0.018, 0.022), signMask);

  let glassKind = mix(vec3<f32>(0.012, 0.016, 0.024), tint * 0.85, k3);
  let stoneMix = clamp(trim, 0.0, 1.0);
  let upperWall = mix(wallCol, stoneCol, stoneMix);
  let upperAlb = mix(upperWall, glassKind, win * max(1.0 - rail * 0.7 - munt * 0.7, 0.0));
  let albedo = mix(upperAlb, gAlb, gAA);
  let aoG = mix(0.62, 1.0, smoothstep(0.0, 5.0, v));
  let winMask = mix(win, clamp(shopGlass + signMask, 0.0, 1.0), gAA);

  let glow = upperWall * ((1.0 - smoothstep(0.0, 28.0, v)) * 0.14 + 0.055) * (1.0 - winMask) * (1.0 - k3 * 0.5);
  let isLandmark = step(4.5, kind);
  let topFrac = clamp(v / max(floors * fh, 40.0), 0.0, 1.0);
  let crownBand = smoothstep(0.68, 0.96, topFrac) * (isLandmark + step(120.0, v) * 0.35);
  let crownCol = mix(vec3<f32>(1.0, 0.76, 0.44), vec3<f32>(0.55, 0.78, 1.0), step(0.55, fract(seed * 19.3)));
  let crownGlow = crownCol * crownBand * (1.0 - win * 0.5) * 0.38;
  let faaPulse = smoothstep(0.35, 0.95, sin(timeSec * 2.4 + seed * 19.0) * 0.5 + 0.5);
  let faaPos = step(95.0, v) * smoothstep(0.955, 0.992, topFrac) * step(0.88, fract(u * 0.11 + seed));
  let faaBeacon = vec3<f32>(2.8, 0.08, 0.04) * faaPos * faaPulse;
  let flood = vec3<f32>(1.0, 0.74, 0.46) * isMon * mix(0.16, 0.05, smoothstep(0.0, 90.0, v)) * (tint + vec3<f32>(0.15));

  out.albedo = albedo * (ao * aoG);
  out.emissive = (emSplit + flood + glow + crownGlow + faaBeacon) * night + refl * (night * 0.85 + 0.25);
  out.roughness = mix(wallRoughBase, mix(0.09, 0.035, k3), winMask);
  out.metallic = mix(0.0, mix(0.22, 0.45, k3), winMask);
  out.normal = mix(wallNorm, Nw, winMask);
  return out;
}

fn evalLegacyRoof(uvIn: vec2<f32>, uvFw: vec2<f32>, worldPos: vec3<f32>, worldNormal: vec3<f32>, vColor: vec4<f32>, night: f32) -> LegacySurfOut {
  var out: LegacySurfOut;
  out.unlit = false;
  out.clearcoat = 0.0;
  out.normal = normalize(worldNormal);
  let code = floor((uvIn.x + 8192.0) / 16384.0);
  let U = vec2<f32>(uvIn.x - code * 16384.0, uvIn.y);
  let up = step(0.7, out.normal.y);
  let g1 = (legHash12(floor(U * 3.5)) - 0.5) * 0.12;
  let g2 = (legHash12(floor(U * 19.0)) - 0.5) * 0.08;
  let tar = vColor.rgb * (1.0 + g1 + g2);
  let seam = (1.0 - legCov(abs(fract(U.y * 0.9) - 0.5) - 0.03, max(uvFw.y * 0.9, 1e-4))) * 0.18;
  let flatCol = mix(vColor.rgb * (1.0 - seam), tar, up);
  let lit = step(5.5, code);
  out.albedo = flatCol * vColor.a;
  out.emissive = vColor.rgb * lit * mix(2.4, 1.1, smoothstep(0.0, 250.0, worldPos.y)) * night;
  out.roughness = select(0.90, 0.50, code >= 1.5);
  out.metallic = select(0.06, 0.45, code >= 2.5);
  return out;
}

fn evalLegacyRoadAsphalt(worldPos: vec3<f32>, worldNormal: vec3<f32>, ao: f32, dist: f32, wetness: f32) -> LegacySurfOut {
  var out: LegacySurfOut;
  out.unlit = false;
  out.emissive = vec3<f32>(0.0);
  out.clearcoat = 0.0;
  let P = vec2<f32>(worldPos.x, -worldPos.z);
  let R = vec2<f32>(P.x * 0.8746197 - P.y * 0.4848096, P.x * 0.4848096 + P.y * 0.8746197);
  let near = 1.0 - smoothstep(35.0, 95.0, dist);
  let wearLo = valueNoise(P * 0.035);
  let wearMid = valueNoise(P * 0.19 + vec2<f32>(5.3, 1.7));
  let lanePos = abs(fract(R.x / 3.4) - 0.5);
  let tireTrack = smoothstep(0.36, 0.16, abs(lanePos - 0.24)) * smoothstep(0.75, 0.96, ao);

  // Repair patches (9 x 5 m cells)
  let cs = vec2<f32>(9.0, 5.0);
  let cell = floor(R / cs);
  let loc = fract(R / cs);
  let h1 = legHash12(cell);
  let h2 = legHash12(cell + vec2<f32>(3.0, 7.0));
  let h3 = legHash12(cell + vec2<f32>(11.0, 2.0));
  let x0 = 0.1;
  let y0 = 0.15 + h3 * 0.2;
  let roadPatch = step(h1, 0.14) * step(x0, loc.x) * step(loc.x, x0 + h2 * 0.5 + 0.12) * step(y0, loc.y) * step(loc.y, y0 + h2 * 0.25 + 0.12);

  // Cast-iron NYC manholes
  let mcs = vec2<f32>(12.0, 19.0);
  let mCell = floor(R / mcs);
  let mHas = step(legHash12(mCell + vec2<f32>(19.0, 3.0)), 0.58) * step(0.84, ao);
  let mCtr = vec2<f32>(0.32, 0.32) + vec2<f32>(legHash12(mCell), legHash12(mCell + vec2<f32>(7.0, 13.0))) * 0.36;
  let mDist = length((fract(R / mcs) - mCtr) * mcs);
  let manhole = (1.0 - smoothstep(0.39, 0.43, mDist)) * mHas;
  let mCollar = smoothstep(0.37, 0.42, mDist) * (1.0 - smoothstep(0.42, 0.54, mDist)) * mHas;
  let waffle = step(0.42, fract(R.x * 18.0)) * step(0.42, fract(R.y * 18.0)) * near;
  let ironCol = vec3<f32>(0.065, 0.058, 0.054) * (0.82 + waffle * 0.35);

  let gutter = 1.0 - smoothstep(0.76, 0.98, ao);
  let roadLod = clamp(log2(max(dist * 0.12, 1.0)), 0.0, 5.0);
  let uvDry = P / (2.1 * 1.35);
  let uvWorn = P / (3.0 * 1.35);
  let wornMix = smoothstep(0.34, 0.74, wearLo) * (1.0 - roadPatch * 0.85);
  let dryDiff = textureSampleLevel(pbrAlbedoArray, anisoSampler, uvDry, 5, roadLod).rgb;
  let wornDiff = textureSampleLevel(pbrAlbedoArray, anisoSampler, uvWorn, 6, roadLod).rgb;
  let dryArm = textureSampleLevel(pbrOrmArray, anisoSampler, uvDry, 5, roadLod);
  let wornArm = textureSampleLevel(pbrOrmArray, anisoSampler, uvWorn, 6, roadLod);
  let dryNor = textureSampleLevel(pbrNormalArray, anisoSampler, uvDry, 5, roadLod).xyz * 2.0 - 1.0;
  let wornNor = textureSampleLevel(pbrNormalArray, anisoSampler, uvWorn, 6, roadLod).xyz * 2.0 - 1.0;

  let scanAlb = mix(dryDiff, wornDiff, wornMix);
  let scanAo = mix(dryArm.r, wornArm.r, wornMix);
  let scanRough = mix(dryArm.g, wornArm.g, wornMix);
  let scanNor = mix(dryNor, wornNor, wornMix);

  let pudMacro = max(
    smoothstep(0.54, 0.72, valueNoise(P * 0.068 + vec2<f32>(3.1, 9.4))),
    gutter * smoothstep(0.42, 0.70, wearMid),
  ) * (1.0 - manhole);
  let wetFilm = smoothstep(0.14, 0.85, wetness);
  let pud = clamp(pudMacro * mix(0.08, 1.35, wetFilm), 0.0, 1.0);

  var alb = scanAlb * 0.82 * mix(0.86, 1.14, wearMid) * mix(0.68, 1.0, scanAo);
  alb = alb * mix(1.0, 0.66, roadPatch) * mix(1.0, 0.86, tireTrack) * mix(1.0, 0.45, mCollar);
  alb = alb * mix(1.0, 0.48, wetFilm);
  alb = mix(alb, ironCol, manhole) * mix(1.0, 0.50, pud) * mix(0.52, 1.0, ao);

  var rough = scanRough * mix(0.96, 0.42, wetFilm) - tireTrack * 0.08 + roadPatch * 0.04;
  rough = mix(rough, 0.36 - waffle * 0.12, manhole);
  rough = mix(rough, 0.022, pud);

  let nScale = near * 0.32 * (1.0 - pud * 0.92) * (1.0 - manhole * 0.75);
  out.albedo = alb;
  out.roughness = clamp(rough, 0.02, 1.0);
  out.metallic = manhole * 0.65;
  out.normal = normalize(worldNormal + vec3<f32>(scanNor.x, 0.0, scanNor.y) * nScale);
  return out;
}

fn evalLegacySignAtlas(uvIn: vec2<f32>, vBld: vec4<f32>, timeSec: f32, dist: f32) -> LegacySurfOut {
  var out: LegacySurfOut;
  out.unlit = true;
  out.albedo = vec3<f32>(0.0);
  out.normal = vec3<f32>(0.0, 1.0, 0.0);
  out.roughness = 0.3;
  out.metallic = 0.0;
  out.clearcoat = 0.0;

  let kind = vBld.x;
  let seed = vBld.y;
  let W = max(vBld.z, 0.5);
  let H = max(vBld.w, 0.5);
  let U = uvIn;
  let isNeon = step(9.5, kind);

  // Physical LED diode pitch (12 cm) + 1.6 m modular cabinet seam grid
  let grid = vec2<f32>(W / 0.12, H / 0.12);
  let F = fract(U * grid);
  let diode = smoothstep(0.66, 0.22, length(F - vec2<f32>(0.5)));
  let cab = smoothstep(0.012, 0.035, min(fract((U.x * W) / 1.6), fract((U.y * H) / 1.6)));
  let ledMask = mix(0.76, 1.0, diode) * mix(0.86, 1.0, cab);

  let bRaw = kind + floor(seed * 8.0);
  let bIdx = clamp(floor(bRaw - floor(bRaw / 8.0) * 8.0), 0.0, 7.0);
  let bCol = bIdx - floor(bIdx * 0.5) * 2.0;
  let bRow = floor(bIdx * 0.5);
  let isTicker = (step(abs(bIdx - 2.0), 0.5) + step(abs(bIdx - 6.0), 0.5)) * step(U.y, 0.16);
  let uScroll = fract(U.x + timeSec * 0.06 * isTicker);
  let uBig = bCol * 0.5 + clamp(uScroll, 0.015, 0.985) * 0.5;
  let vBig = 1.0 - (bRow + (1.0 - clamp(U.y, 0.02, 0.98))) * 0.1875;

  let sRaw = (kind - 10.0) + floor(seed * 8.0);
  let sIdx = clamp(floor(sRaw - floor(sRaw / 8.0) * 8.0), 0.0, 7.0);
  let sCol = sIdx - floor(sIdx * 0.5) * 2.0;
  let sRow = floor(sIdx * 0.5);
  let uShop = sCol * 0.5 + clamp(U.x, 0.015, 0.985) * 0.5;
  let vShop = 0.25 - (sRow + (1.0 - clamp(U.y, 0.04, 0.96))) * 0.0625;

  let atlasUvThree = mix(vec2<f32>(uBig, vBig), vec2<f32>(uShop, vShop), isNeon);
  let signLod = clamp(log2(max(dist * 0.045, 1.0)), 0.0, 6.0);
  let texCol = textureSampleLevel(signAtlasTex, signAtlasSampler, vec2<f32>(atlasUvThree.x, 1.0 - atlasUvThree.y), signLod).rgb;

  let breath = sin(timeSec * 1.4 + seed * 19.0) * 0.06 + 0.96;
  let flick = mix(1.0, 0.72, step(0.96, legHash11(floor(timeSec * 6.0) + seed * 100.0)) * isNeon);
  let edge = min(min(U.x * W, W * (1.0 - U.x)), min(U.y * H, H * (1.0 - U.y)));
  let bezel = smoothstep(0.14, 0.22, edge);
  let screenLit = texCol * ledMask * breath * bezel + vec3<f32>(0.012, 0.014, 0.018);
  let shopLit = texCol * flick * smoothstep(0.03, 0.07, edge);
  let lit = mix(screenLit, shopLit, isNeon);
  out.emissive = min(lit * mix(1.38, 1.55, isNeon), vec3<f32>(2.2));
  return out;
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
  // Compute UV derivatives in uniform control flow (WGSL uniformity rule) before any per-instance branches!
  let uvFw = max(fwidth(fin.uv), vec2<f32>(1e-4, 1e-4));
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
  let legacyParity = (flags & FLAG_LEGACY_PARITY) != 0u;

  let matIdx = u32(fin.extraInfo.z);
  let mat = materials[matIdx];
  let kind = fin.tintKind.w;
  let night = frame.skyHorizonNight.w;
  let wetness = frame.sunColorWetness.w;
  let timeSec = frame.camForward.w;

  var albedo = mat.baseColorFactor.rgb * fin.tintKind.rgb;
  var metallic = mat.pbrParams.x;
  var roughness = clamp(mat.pbrParams.y, 0.05, 0.98);
  var emissive = mat.baseColorFactor.rgb * mat.pbrParams.z * fin.extraInfo.x;
  var clearcoat = mat.pbrParams.w;
  let top = fin.localNormal.y > 0.5;
  var isUnlitSurface = false;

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

    if (legacyParity && !isDemoDeck) {
      // Exact 1:1 port of web/src/scene/nyc/groundMaterials.ts
      let subKind = i32(round(mat.pbrParams.w * 10.0));
      let ao = clamp(fin.vColor.a, 0.5, 1.0);
      let P = vec2<f32>(p.x, -p.z);
      let R = vec2<f32>(P.x * 0.8746197 - P.y * 0.4848096, P.x * 0.4848096 + P.y * 0.8746197);
      let near = 1.0 - smoothstep(35.0, 95.0, dist);

      var shadeAsRoad = subKind == 1 || subKind == 0;
      if (subKind == 5) {
        // Crosswalk: exact 0.5 m paint / 0.4 m gap zebra bars; gaps shade seamlessly as wet asphalt (0 discard!)
        let bar = step(fract(fin.uv.x / 0.9 + 0.05), 0.56);
        let wear = valueNoise(P * 4.5) * 0.6 + valueNoise(P * 23.0) * 0.4;
        let covBar = mix(0.7, bar, 1.0 - smoothstep(22.0, 60.0, dist));
        let eroded = step(0.84, wear);
        if (covBar * (1.0 - eroded) >= 0.5) {
          let dull = mix(0.76, 1.0, valueNoise(P * 0.4));
          albedo = vec3<f32>(0.90, 0.90, 0.88) * dull;
          emissive = vec3<f32>(0.90, 0.90, 0.88) * 0.11;
          roughness = 0.36 + wear * 0.28;
          metallic = 0.0;
          clearcoat = 0.0;
        } else {
          shadeAsRoad = true;
        }
      } else if (subKind == 4) {
        // Lane markings: exact COLOR_0.rgb (yellow centerlines, white dashed lane lines)
        let wear = valueNoise(P * 4.5) * 0.6 + valueNoise(P * 23.0) * 0.4;
        let dull = mix(0.76, 1.0, valueNoise(P * 0.4));
        let colM = fin.vColor.rgb * 0.90;
        albedo = colM * dull;
        emissive = colM * 0.11;
        roughness = 0.36 + wear * 0.28;
        metallic = 0.0;
        clearcoat = 0.0;
      } else if (subKind == 2) {
        // NYC sidewalk: 1.52 x 1.52 m concrete slabs rotated 29 deg + subway grates + Kit concrete_kerb (Layer 10)
        let q = R / 1.52;
        let f = fract(q);
        let id = floor(q);
        let dj = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * 1.52;
        let joint = (1.0 - smoothstep(0.004, 0.022, dj)) * near;
        let jointV = joint * mix(0.35, 1.0, near);
        let sTint = legHash12(id) * 0.24 + 0.88;
        let wearLo = valueNoise(P * 0.05 + vec2<f32>(2.0, 8.0));
        let wearMid = valueNoise(P * 0.31);
        let damp = clamp((step(0.76, legHash12(id + vec2<f32>(5.0, 1.0))) * 0.8 + smoothstep(0.62, 0.8, wearMid) * 0.5) * mix(0.45, 1.35, wetness), 0.0, 1.0);
        let grateCell = step(0.88, legHash12(id + vec2<f32>(23.0, 41.0))) * step(ao, 0.90);
        let grateInset = step(0.08, f.x) * step(f.x, 0.92) * step(0.06, f.y) * step(f.y, 0.94);
        let grateBars = max(step(0.45, fract(R.x * 22.0)), step(0.84, fract(R.y * 5.5)));
        let isGrate = grateCell * grateInset * near;
        let swLod = clamp(log2(max(dist * 0.12, 1.0)), 0.0, 5.0);
        let uvS = R / (2.5 * 1.2);
        let kDiff = textureSampleLevel(pbrAlbedoArray, anisoSampler, uvS, 10, swLod).rgb;
        let kArm = textureSampleLevel(pbrOrmArray, anisoSampler, uvS, 10, swLod);
        let wetFilm = smoothstep(0.14, 0.85, wetness);
        let baseSw = vec3<f32>(0.165, 0.162, 0.158);
        var swAlb = mix(kDiff * 0.85, baseSw * (kDiff * 2.1), 0.55) * sTint * mix(0.82, 1.12, wearLo) * mix(0.7, 1.0, kArm.r);
        swAlb = swAlb * mix(1.0, 0.42, jointV) * mix(1.0, 0.56, damp) * mix(1.0, 0.72, wetFilm) * mix(0.48, 1.0, ao);
        let grateCol = mix(vec3<f32>(0.008, 0.009, 0.011), vec3<f32>(0.095, 0.092, 0.088), grateBars);
        albedo = mix(swAlb, grateCol, isGrate);
        let swRough = mix(kArm.g * mix(1.0, 0.55, wetFilm), 0.18, damp);
        roughness = clamp(mix(mix(swRough, 0.9, jointV), mix(0.95, 0.32, grateBars), isGrate), 0.05, 1.0);
        metallic = isGrate * grateBars * 0.72;
        clearcoat = 0.0;
      } else if (subKind == 3) {
        // NYC granite curb blocks + steel lip
        let cTop = step(0.5, n.y);
        let stoneJ = 1.0 - smoothstep(0.004, 0.018, min(fract(fin.uv.x / 1.8), 1.0 - fract(fin.uv.x / 1.8)) * 1.8);
        let steelLip = smoothstep(0.11, 0.145, abs(fin.uv.y)) * (1.0 - cTop);
        let grad = mix(mix(0.42, 1.0, smoothstep(0.0, 0.14, abs(fin.uv.y))), 1.0, cTop);
        let ckLod = clamp(log2(max(dist * 0.12, 1.0)), 0.0, 5.0);
        let cDiff = textureSampleLevel(pbrAlbedoArray, anisoSampler, fin.uv / (2.5 * 0.85), 10, ckLod).rgb;
        let cArm = textureSampleLevel(pbrOrmArray, anisoSampler, fin.uv / (2.5 * 0.85), 10, ckLod);
        let wetFilm = smoothstep(0.14, 0.85, wetness);
        var cCol = cDiff * fin.vColor.rgb * 1.15 * mix(0.72, 1.0, cArm.r) * grad * mix(1.0, 0.55, stoneJ * near);
        albedo = mix(cCol, vec3<f32>(0.42, 0.43, 0.45), steelLip * 0.7) * mix(1.0, 0.62, wetFilm);
        roughness = clamp(mix(cArm.g * mix(1.0, 0.48, wetFilm), 0.24, steelLip), 0.08, 1.0);
        metallic = steelLip * 0.78;
        clearcoat = 0.0;
      } else if (subKind == 6) {
        // Plaza pavers
        let wearLo = valueNoise(P * 0.06 + vec2<f32>(9.0, 3.0));
        let damp = smoothstep(0.55, 0.78, valueNoise(P * 0.2 + vec2<f32>(1.0, 4.0)));
        albedo = vec3<f32>(0.22, 0.20, 0.18) * fin.vColor.rgb * mix(0.75, 1.1, wearLo) * mix(1.0, 0.65, damp) * mix(0.55, 1.0, ao);
        roughness = mix(0.55, 0.22, damp);
        metallic = 0.0;
        clearcoat = 0.0;
      } else if (subKind == 7) {
        // Park grass
        let big = valueNoise(P * 0.09 + vec2<f32>(4.0, 6.0));
        let mid = valueNoise(P * 0.8);
        albedo = mix(vec3<f32>(0.035, 0.07, 0.022), vec3<f32>(0.075, 0.125, 0.035), mid * 0.6 + big * 0.4);
        roughness = 0.88;
        metallic = 0.0;
        clearcoat = 0.0;
      } else if (subKind == 8) {
        // River water
        let wRip = sin(p.x * 1.8 + timeSec * 1.4) * cos(p.z * 1.5 - timeSec * 1.1);
        n = normalize(n + vec3<f32>(wRip * 0.025, 0.0, -wRip * 0.02));
        albedo = vec3<f32>(0.008, 0.026, 0.04);
        roughness = 0.05;
        metallic = 0.05;
        clearcoat = 0.0;
      }
      if (shadeAsRoad) {
        let rd = evalLegacyRoadAsphalt(p, n, ao, dist, wetness);
        albedo = rd.albedo;
        roughness = rd.roughness;
        metallic = rd.metallic;
        n = rd.normal;
        clearcoat = 0.0;
      }
    } else if (isDemoDeck) {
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
    // ---------------------------------------------------------------- Manhattan / city skyscraper facades + roofs
    let isWorldTile = fin.halfScale.y < 1.5;
    if (legacyParity && isWorldTile) {
      let isRoof = mat.pbrParams.w > 0.15;
      var surf: LegacySurfOut;
      if (isRoof) {
        surf = evalLegacyRoof(fin.uv, uvFw, fin.worldPos, n, fin.vColor, night);
      } else {
        surf = evalLegacyFacade(fin.uv, uvFw, fin.worldPos, n, fin.vColor, fin.vBld, dist, night, timeSec);
      }
      albedo = surf.albedo;
      emissive = surf.emissive;
      roughness = surf.roughness;
      metallic = surf.metallic;
      n = surf.normal;
      clearcoat = 0.0;
    } else {
      let bldCell = select(vec2<f32>(fin.extraInfo.y, 17.0), floor(fin.worldPos.xz / 22.0), isWorldTile);
      let r0 = hash21(bldCell + vec2<f32>(11.3, 17.0));
      let rTone = hash21(bldCell + vec2<f32>(43.7, 5.1));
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
      } else if (top) {
        albedo = albedo * 0.45;
        roughness = 0.84;
      }
    }
  } else if (abs(kind - 3.0) < 0.25) {
    // ---------------------------------------------------------------- Automotive PBR (legacy 1:1 vs UE 5.8 Substrate)
    if (legacyParity) {
      // Exact sleek dark-red legacy lacquer (zero white pearl/flake roof glare!)
      if (mat.pbrParams.z < 0.1) {
        if (mat.pbrParams.w > 0.35 || roughness < 0.45) {
          roughness = clamp(roughness, 0.12, 0.45);
          clearcoat = min(clearcoat, 0.55);
        }
      }
    } else {
      let T = normalize(fin.worldTangent.xyz - n * dot(fin.worldTangent.xyz, n) + vec3<f32>(1e-5, 0.0, 0.0));
      let B = cross(n, T) * fin.worldTangent.w;
      let albedoLuma = dot(albedo, vec3<f32>(0.3, 0.6, 0.1));
      let nearCar = 1.0 - smoothstep(4.5, 24.0, dist);

      if (mat.pbrParams.z < 0.1) {
        if (albedoLuma < 0.11 && metallic < 0.35 && fin.localPos.y < 0.85) {
          let cfUv = (fin.localPos.xz + vec2<f32>(fin.localPos.y * 0.5)) * 2.8;
          let cfCol = textureSampleLevel(pbrAlbedoArray, anisoSampler, cfUv, 1, 0.0).rgb;
          let cfNorm = textureSampleLevel(pbrNormalArray, anisoSampler, cfUv, 1, 0.0).xyz * 2.0 - 1.0;
          let cfOrm = textureSampleLevel(pbrOrmArray, anisoSampler, cfUv, 1, 0.0);
          n = normalize(n + (T * cfNorm.x + B * cfNorm.y) * (0.32 * nearCar));
          albedo = mix(albedo, cfCol * 0.65, 0.72 * nearCar);
          roughness = mix(roughness, cfOrm.g, 0.65 * nearCar);
          clearcoat = max(clearcoat, 0.88);
        } else if (metallic > 0.72) {
          let mUv = fin.uv * 4.0 + fin.localPos.xz * 2.0;
          let mNorm = textureSampleLevel(pbrNormalArray, anisoSampler, mUv, 2, 0.0).xyz * 2.0 - 1.0;
          let mOrm = textureSampleLevel(pbrOrmArray, anisoSampler, mUv, 2, 0.0);
          n = normalize(n + (T * mNorm.x + B * mNorm.y) * (0.18 * nearCar));
          roughness = clamp(mix(roughness, mOrm.g, 0.45 * nearCar), 0.06, 0.45);
        } else if (mat.pbrParams.w > 0.35 || roughness < 0.45) {
          let ndvCar = max(dot(n, v), 0.001);
          let pearl = pow(1.0 - ndvCar, 2.8);
          let pearlTint = mix(albedo * 1.05, albedo * vec3<f32>(0.88, 0.96, 1.18) + vec3<f32>(0.02, 0.03, 0.06), pearl * 0.48);
          albedo = pearlTint;
          let flake = hash21(floor(fin.localPos.xz * 280.0 + fin.localPos.y * 210.0));
          let sparkle = smoothstep(0.84, 0.99, flake) * nearCar;
          albedo = albedo * (1.0 + sparkle * 0.38);
          roughness = clamp(roughness - sparkle * 0.07 - wetness * 0.05, 0.04, 0.85);
          let peel = sin(fin.localPos.x * 95.0) * cos(fin.localPos.z * 95.0 + fin.localPos.y * 65.0);
          n = normalize(n + (T * peel + B * (peel * 0.7)) * (0.0045 * nearCar));
          clearcoat = max(clearcoat, mix(0.92, 1.0, wetness));
        }
      }
    }
  } else if (abs(kind - 4.0) < 0.25) {
    if (mat.pbrParams.z > 0.5) {
      emissive = mat.baseColorFactor.rgb * fin.tintKind.rgb * mat.pbrParams.z * fin.extraInfo.x * max(night, 0.14);
    }
  } else if (abs(kind - 5.0) < 0.25) {
    let speedNorm = fin.carTelemetry.x;
    let brakeHeat = fin.carTelemetry.y;
    let radial = length(fin.localPos.yz);
    if (radial < 0.24 && radial > 0.08) {
      let rOrm = textureSampleLevel(pbrOrmArray, anisoSampler, fin.localPos.yz * 2.2 + 0.5, 3, 0.0);
      roughness = mix(rOrm.g, 0.16, speedNorm * 0.65);
    }
    if (brakeHeat > 0.05 && radial < 0.19 && radial > 0.07) {
      let glow = brakeHeat * brakeHeat * 6.5;
      emissive = emissive + vec3<f32>(1.0, 0.24, 0.03) * glow;
    }
  } else if (abs(kind - 6.0) < 0.25) {
    // ---------------------------------------------------------------- Real Times Square LED Megascreens & Shop Signs (signage.ts)
    let sg = evalLegacySignAtlas(fin.uv, fin.vBld, timeSec, dist);
    albedo = vec3<f32>(0.0);
    emissive = sg.emissive;
    roughness = 0.25;
    metallic = 0.0;
    clearcoat = 0.0;
    isUnlitSurface = true;
  } else if (abs(kind - 7.0) < 0.25) {
    // ---------------------------------------------------------------- Legacy NYC Street Props (trees, traffic signals, lamps, subway globes, kiosks)
    let pCol = fin.vColor.rgb;
    let pGlow = fin.vColor.a;
    if (fin.tintKind.r < -0.5) {
      // Animated Traffic Signals (props.ts signalMaterial: tintKind.g = group, tintKind.b = phase)
      let gp = vec2<f32>(fin.tintKind.g, fin.tintKind.b);
      let cyc = (timeSec + gp.y) - floor((timeSec + gp.y) / 60.0) * 60.0;
      let uSig0 = cyc - gp.x * 31.0 + 60.0;
      let uSig = uSig0 - floor(uSig0 / 60.0) * 60.0;
      let onSig = select(select(step(uSig, 25.999), step(26.0, uSig) * step(uSig, 28.999), pGlow < 2.5), step(29.0, uSig), pGlow < 1.5);
      let isLens = step(0.5, pGlow);
      albedo = pCol;
      emissive = pCol * isLens * (onSig * 5.5 + 0.03);
      roughness = 0.55;
      metallic = 0.15;
      clearcoat = 0.0;
    } else if (fin.tintKind.g < -0.5) {
      // Photoreal NYC Street Trees (props.ts treeMaterial: tintKind.r = treeHash)
      let spTint = mix(vec3<f32>(0.90, 1.02, 0.88), vec3<f32>(1.08, 0.98, 0.90), smoothstep(0.2, 0.85, fin.tintKind.r));
      let macroClump = sin(fin.worldPos.x * 9.5 + fin.worldPos.y * 8.2) * cos(fin.worldPos.z * 10.3 - fin.worldPos.y * 7.1);
      let microLeaf = sin(fin.worldPos.x * 27.0) * cos(fin.worldPos.y * 31.0) * sin(fin.worldPos.z * 25.0);
      let leafClump = smoothstep(-0.42, 0.48, macroClump + microLeaf * 0.45);
      let leafShade = mix(0.24, 1.38, leafClump);
      albedo = pCol * spTint * leafShade;
      emissive = vec3<f32>(1.0, 0.66, 0.30) * pCol * pGlow * leafClump * 1.85;
      roughness = 0.86;
      metallic = 0.02;
      clearcoat = 0.0;
    } else {
      // Cobra lamps, subway green globes, bus shelters, kiosks, hydrants, benches, waste bins
      albedo = pCol;
      emissive = pCol * pGlow * fin.extraInfo.x;
      roughness = clamp(mat.pbrParams.y, 0.15, 0.92);
      metallic = mat.pbrParams.x;
      clearcoat = 0.0;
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

  var color = vec3<f32>(0.0);
  var shadow = contactAo;
  if (!isUnlitSurface) {
    let sunDir = normalize(frame.sunDirIntensity.xyz);
    let ndlSun = max(dot(n, sunDir), 0.0);
    if (ndlSun > 0.001 && frame.sunDirIntensity.w > 0.001) {
      shadow = evalShadowFactor(fin.worldPos, n, dist, fin.clipPos.xy) * contactAo;
      let sunRad = frame.sunColorWetness.rgb * frame.sunDirIntensity.w * shadow;
      color = evalLightBRDFPrecomp(n, v, sunDir, sunRad, diffAlbedo, f0, metallic, alpha, ndv, clearcoat);
    }
    if (legacyParity) {
      // Subtle legacy rim light (threeLegacyApp.ts: 0x8fb4ff, intensity 0.07)
      let rimDir = normalize(vec3<f32>(-0.45, 0.55, -1.0));
      color = color + evalLightBRDFPrecomp(n, v, rimDir, vec3<f32>(0.56, 0.71, 1.0) * 0.07, diffAlbedo, f0, metallic, alpha, ndv, 0.0);
    }

    // ------------------------------------------------------------------ Split-sum Hemisphere + Dynamic Cubemap Specular IBL
    let lumenOn = (flags & FLAG_LUMEN_INDIRECT) != 0u;
    let directCube = !lumenOn && (flags & FLAG_ENV_CUBE_DIRECT) != 0u;
    let diffIblScale = select(1.0, 0.34, lumenOn);
    let specIblScale = select(select(1.0, 0.20, lumenOn), 0.42, legacyParity);
    let omNdv = 1.0 - ndv;
    let omNdv2 = omNdv * omNdv;
    let omNdv5 = omNdv2 * omNdv2 * omNdv;
    let fEnv = f0 + (max(vec3<f32>(1.0 - roughness), f0) - f0) * omNdv5;
    let kdEnv = (vec3<f32>(1.0) - fEnv) * (1.0 - metallic);
    let hemi = select(
      mix(frame.groundFogDensity.rgb, frame.skyHorizonNight.rgb * 1.45 + frame.skyZenithExposure.rgb * 0.8, 0.5 + 0.5 * n.y),
      mix(vec3<f32>(0.042, 0.036, 0.045), vec3<f32>(0.26, 0.19, 0.17), 0.5 + 0.5 * n.y) * 0.56,
      legacyParity,
    );
    let reflDir = reflect(-v, n);
    let isRoadSurf = abs(kind - 1.0) < 0.25;
    let roadEnvDamp = select(1.0, mix(1.0, select(0.18, 0.35, legacyParity), night), isRoadSurf);
    var specEnv: vec3<f32>;
    if (directCube && roughness < 0.72) {
      specEnv = textureSampleLevel(envCubeTex, anisoSampler, reflDir, roughness * 6.0).rgb * (select(0.92, 0.55, legacyParity) * roadEnvDamp);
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
          ccEnv = textureSampleLevel(envCubeTex, anisoSampler, reflDir, 0.4).rgb * (select(0.95, 0.45, legacyParity) * roadEnvDamp);
        }
      } else {
        ccEnv = sampleSkyIBL(reflDir, 0.06) * roadEnvDamp;
      }
      let ccScale = select(select(select(0.32, 1.05, abs(kind - 3.0) < 0.25), 0.24, lumenOn), 0.38, legacyParity);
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
    let maxLightsHere = select(select(6u, 3u, dist > 42.0), select(4u, 2u, dist > 38.0), legacyParity);
    let clusterCount = select(min(clusterLights[clusterOff], maxLightsHere), 0u, legacyParity && dist > 115.0);
    let megaLightsOn = (flags & FLAG_MEGALIGHTS) != 0u;
    let localClearcoat = select(0.0, clearcoat, abs(kind - 3.0) < 0.25);

    for (var ci = 0u; ci < clusterCount; ci = ci + 1u) {
      let li = clusterLights[clusterOff + 1u + ci];
      let lt = lights[li];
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
      if (dot(n, lDir) <= 0.0) {
        continue;
      }
      let ratio = d2 / r2;
      let win = clamp(1.0 - ratio * ratio, 0.0, 1.0);
      var atten = (win * win) / max(d2 + 1.2, 1.0);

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
  }

  color = color + emissive;

  // Exponential distance fog (exact Three.js FogExp2 in legacyParity)
  if (legacyParity) {
    let fd = dist * frame.groundFogDensity.w;
    let fogExp2 = 1.0 - exp(-fd * fd);
    color = mix(color, frame.fogColorSpeed.rgb, clamp(fogExp2, 0.0, 0.96));
  } else {
    let heightFactor = exp(-max(fin.worldPos.y, 0.0) * 0.006);
    let fogAmt = 1.0 - exp(-dist * frame.groundFogDensity.w * (0.45 + 0.55 * heightFactor));
    let fogTint = mix(frame.fogColorSpeed.rgb, frame.skyHorizonNight.rgb, 0.35);
    color = mix(color, fogTint, clamp(fogAmt * 0.65, 0.0, 0.92));
  }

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
  let s = shadeFragment(fin);
  if (materials[u32(fin.extraInfo.z)].baseColorFactor.a < 0.95) {
    discard;
  }
  return s;
}

// Single-target HDR path for the quarter-res Planar Wet-Road Mirror Reflection pass (4 B/px, 0 MRT waste!)
@fragment
fn fs_planar(fin: VsOut) -> @location(0) vec4<f32> {
  let s = shadeFragment(fin);
  if (fin.worldPos.y < -0.15 || materials[u32(fin.extraInfo.z)].baseColorFactor.a < 0.95) {
    discard;
  }
  return s.hdrColor;
}
