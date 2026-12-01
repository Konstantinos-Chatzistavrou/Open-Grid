// meshlet_cull.wgsl — Unified GPU-driven meshlet culling:
// 1. World-space bounding sphere frustum culling (6 Gribb-Hartmann planes)
// 2. Normal-cone backface culling (using MeshletDesc.coneAxisCutoff)
// 3. Previous-frame Hi-Z occlusion culling (Reversed-Z min-depth pyramid)
// Compacts surviving (instanceIndex, meshletIndex) pairs into `visibleMeshlets` and populates
// `drawArgs.instanceCount` for a single `drawIndirect(372, visibleMeshlets, 0, 0)` draw call.

struct FrameUniforms {
  viewProj: mat4x4<f32>,              // 0..64
  prevViewProj: mat4x4<f32>,          // 64..128
  shadowViewProj0: mat4x4<f32>,       // 128..192
  shadowViewProj1: mat4x4<f32>,       // 192..256
  frustumPlanes: array<vec4<f32>, 6>, // 256..352
  cameraPos: vec4<f32>,               // 352..368 (xyz = eye, w = near)
  prevCameraPos: vec4<f32>,           // 368..384 (xyz = prevEye, w = 0)
  camRight: vec4<f32>,                // 384..400 (xyz = right, w = tanHalfFov * aspect)
  camUp: vec4<f32>,                   // 400..416 (xyz = up, w = tanHalfFov)
  camForward: vec4<f32>,              // 416..432 (xyz = forward, w = timeSec)
  sunDirIntensity: vec4<f32>,         // 432..448
  sunColorWetness: vec4<f32>,         // 448..464
  skyHorizonNight: vec4<f32>,         // 464..480
  skyZenithExposure: vec4<f32>,       // 480..496
  groundFogDensity: vec4<f32>,        // 496..512
  fogColorSpeed: vec4<f32>,           // 512..528
  screenParams: vec4<f32>,            // 528..544 (x=w, y=h, z=hizW, w=hizH)
  shadowParams: vec4<f32>,            // 544..560 (x=split0, y=split1, z=mapSize, w=cascades)
  counts: vec4<u32>,                  // 560..576 (x=totalWorkItems, y=lightCount, z=flags, w=hizMipCount)
};

struct InstanceRecord {
  col0: vec4<f32>,      // xyz = model col 0, w = unused
  col1: vec4<f32>,      // xyz = model col 1, w = unused
  col2: vec4<f32>,      // xyz = model col 2, w = unused
  col3: vec4<f32>,      // xyz = translation, w = maxScale
  colorKind: vec4<f32>, // rgb = tint, w = surfaceKind
  extra: vec4<f32>,     // x = emissiveBoost, y = castShadow, z = seed, w = materialBase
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

struct DrawIndirectArgs {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};

struct CullStats {
  frustumCulled: atomic<u32>,
  coneCulled: atomic<u32>,
  hizCulled: atomic<u32>,
  visibleTris: atomic<u32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceRecord>;
@group(0) @binding(2) var<storage, read> meshletDescs: array<MeshletDesc>;
@group(0) @binding(3) var<storage, read> workItems: array<MeshletWorkItem>;
@group(0) @binding(4) var<storage, read_write> visibleMeshlets: array<MeshletWorkItem>;
@group(0) @binding(5) var<storage, read_write> drawArgs: DrawIndirectArgs;
@group(0) @binding(6) var<storage, read_write> stats: CullStats;
@group(0) @binding(7) var hizTexture: texture_2d<f32>;

const FLAG_CONE_CULL: u32 = 1u;
const FLAG_HIZ_CULL: u32 = 2u;

fn transformPoint(inst: InstanceRecord, p: vec3<f32>) -> vec3<f32> {
  return inst.col0.xyz * p.x + inst.col1.xyz * p.y + inst.col2.xyz * p.z + inst.col3.xyz;
}

fn transformDir(inst: InstanceRecord, d: vec3<f32>) -> vec3<f32> {
  return inst.col0.xyz * d.x + inst.col1.xyz * d.y + inst.col2.xyz * d.z;
}

fn isOccludedByHiZ(worldCenter: vec3<f32>, worldRadius: f32) -> bool {
  let prevCam = frame.prevCameraPos.xyz;
  let toCam = prevCam - worldCenter;
  let dist = length(toCam);
  // Never Hi-Z cull geometry that overlaps or approaches the near plane.
  if (dist <= worldRadius * 1.15 + frame.cameraPos.w * 4.0) {
    return false;
  }

  // Nearest point on bounding sphere toward previous camera gives conservative max Reversed-Z depth.
  let nearestWorld = worldCenter + (toCam / dist) * worldRadius;
  let nearestClip = frame.prevViewProj * vec4<f32>(nearestWorld, 1.0);
  if (nearestClip.w <= 0.0) {
    return false;
  }
  let nearestZ = nearestClip.z / nearestClip.w;

  // Project the 8 corners of the world-space sphere AABB into previous clip space.
  var minUv = vec2<f32>(1.0, 1.0);
  var maxUv = vec2<f32>(0.0, 0.0);
  for (var i = 0u; i < 8u; i = i + 1u) {
    let sx = select(-1.0, 1.0, (i & 1u) != 0u);
    let sy = select(-1.0, 1.0, (i & 2u) != 0u);
    let sz = select(-1.0, 1.0, (i & 4u) != 0u);
    let corner = worldCenter + vec3<f32>(sx, sy, sz) * worldRadius;
    let clip = frame.prevViewProj * vec4<f32>(corner, 1.0);
    if (clip.w <= 0.001) {
      return false;
    }
    let ndc = clip.xy / clip.w;
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    minUv = min(minUv, uv);
    maxUv = max(maxUv, uv);
  }

  if (maxUv.x <= 0.0 || maxUv.y <= 0.0 || minUv.x >= 1.0 || minUv.y >= 1.0) {
    // Was outside previous frame's viewport: cannot prove occluded.
    return false;
  }

  minUv = clamp(minUv, vec2<f32>(0.0), vec2<f32>(0.9999));
  maxUv = clamp(maxUv, vec2<f32>(0.0), vec2<f32>(0.9999));

  let hizW = frame.screenParams.z;
  let hizH = frame.screenParams.w;
  let rectPx = max((maxUv.x - minUv.x) * hizW, (maxUv.y - minUv.y) * hizH);
  let maxMip = i32(max(frame.counts.w, 1u) - 1u);
  let mip = clamp(i32(ceil(log2(max(rectPx, 1.0)))), 0, maxMip);

  let mipDims = vec2<f32>(textureDimensions(hizTexture, mip));
  let maxCoord = vec2<i32>(mipDims) - vec2<i32>(1);
  let p0 = clamp(vec2<i32>(floor(minUv * mipDims)), vec2<i32>(0), maxCoord);
  let p1 = clamp(vec2<i32>(floor(maxUv * mipDims)), vec2<i32>(0), maxCoord);

  let d00 = textureLoad(hizTexture, vec2<i32>(p0.x, p0.y), mip).x;
  let d10 = textureLoad(hizTexture, vec2<i32>(p1.x, p0.y), mip).x;
  let d01 = textureLoad(hizTexture, vec2<i32>(p0.x, p1.y), mip).x;
  let d11 = textureLoad(hizTexture, vec2<i32>(p1.x, p1.y), mip).x;
  let occluderMinZ = min(min(d00, d10), min(d01, d11));

  // Reversed-Z: smaller depth means farther away. If nearest point is strictly farther than
  // the farthest occluder texel (with tiny bias), the meshlet is completely occluded.
  return (nearestZ + 0.0004) < occluderMinZ;
}

@compute @workgroup_size(64)
fn cull_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let workIdx = gid.x;
  if (workIdx >= frame.counts.x) {
    return;
  }

  let item = workItems[workIdx];
  let inst = instances[item.instanceIndex];
  let desc = meshletDescs[item.meshletIndex];

  let worldCenter = transformPoint(inst, desc.boundsSphere.xyz);
  let worldRadius = desc.boundsSphere.w * inst.col3.w;
  let isGroundDeck = abs(inst.colorKind.w - 1.0) < 0.25;

  // 1. Frustum cull (6 planes)
  for (var i = 0u; i < 6u; i = i + 1u) {
    let plane = frame.frustumPlanes[i];
    if (dot(plane.xyz, worldCenter) + plane.w < -worldRadius) {
      atomicAdd(&stats.frustumCulled, 1u);
      return;
    }
  }

  // 1b. Sub-pixel & far-fog distance cull (skip giant ground deck)
  let camToSphere = worldCenter - frame.cameraPos.xyz;
  let dist = length(camToSphere);
  if (!isGroundDeck && dist > worldRadius) {
    let maxDrawDist = select(1150.0, frame.prevCameraPos.w, frame.prevCameraPos.w > 50.0);
    if (dist - worldRadius > maxDrawDist) {
      atomicAdd(&stats.frustumCulled, 1u);
      return;
    }
    let projPx = (worldRadius * frame.screenParams.y) / max(dist * frame.camUp.w, 1e-4);
    if (projPx < 1.35) {
      atomicAdd(&stats.frustumCulled, 1u);
      return;
    }
  }

  // 2. Normal-cone backface cull (only for uniform-ish non-mirrored scales with valid cones)
  let flags = frame.counts.z;
  let coneCutoff = desc.coneAxisCutoff.w;
  if ((flags & FLAG_CONE_CULL) != 0u && coneCutoff < 0.995) {
    let worldAxisRaw = transformDir(inst, desc.coneAxisCutoff.xyz);
    let axisLen = length(worldAxisRaw);
    if (axisLen > 1e-5) {
      let worldAxis = worldAxisRaw / axisLen;
      if (dist > worldRadius) {
        // Meshopt backface test: dot(center - cam, axis) >= cutoff * dist + radius
        if (dot(camToSphere, worldAxis) >= coneCutoff * dist + worldRadius) {
          atomicAdd(&stats.coneCulled, 1u);
          return;
        }
      }
    }
  }

  // 3. Previous-frame Hi-Z occlusion cull (skip ground deck to avoid grazing artifacts)
  if ((flags & FLAG_HIZ_CULL) != 0u && !isGroundDeck) {
    if (isOccludedByHiZ(worldCenter, worldRadius)) {
      atomicAdd(&stats.hizCulled, 1u);
      return;
    }
  }

  let slot = atomicAdd(&drawArgs.instanceCount, 1u);
  visibleMeshlets[slot] = item;
  let triCount = (desc.countsOffsets.z >> 8u) & 0xffu;
  atomicAdd(&stats.visibleTris, triCount);
}
