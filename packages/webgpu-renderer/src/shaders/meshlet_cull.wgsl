// meshlet_cull.wgsl — Phase 1 + Phase 2 GPU-driven Nanite-style Meshlet LOD & Two-Phase Hi-Z Culling.
//
// Supports optional `subgroups` ballot compaction (injected via `// @SUBGROUPS_ENABLE` by RacingRenderer
// when `device.features.has('subgroups')`) so each subgroup executes ONE global atomicAdd.
//
// Pipeline:
//   1. `cull_phase1`: Continuous screen-space LOD DAG cut -> 6-plane frustum -> distance -> sub-pixel
//      -> normal-cone backface -> prev-frame Hi-Z occlusion.
//      Survivors go to `visibleMeshlets` (Phase 1 draw). Hi-Z occluded go to `occludedCandidates`.
//   2. `prepare_phase2`: Computes indirect dispatch workgroup count `ceil(occludedCount / 64)`.
//   3. `cull_phase2`: Re-tests `occludedCandidates` against the FRESH current-frame Hi-Z pyramid
//      using `frame.viewProj`. Newly unoccluded meshlets append to BOTH `phase2VisibleMeshlets`
//      (for depth patch) and `visibleMeshlets` (so main PBR draws everything in 1 drawIndirect).

// @SUBGROUPS_ENABLE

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
  extra: vec4<f32>,
};

struct MeshletDesc {
  boundsSphere: vec4<f32>,
  coneAxisCutoff: vec4<f32>,
  countsOffsets: vec4<u32>,
};

struct MeshletLodMeta {
  parentBounds: vec4<f32>, // xyz = local parent group center, w = radius
  lodParams: vec4<f32>,    // x = clusterError, y = parentError (1e30 = coarsest), z = lodLevel, w = matFlags
};

struct MeshletWorkItem {
  instanceIndex: u32,
  meshletIndex: u32,
};

struct CullControl {
  // offset 0..16: Main DrawIndirectArgs (drawIndirect offset 0)
  mainVertexCount: u32,
  mainInstanceCount: atomic<u32>,
  mainFirstVertex: u32,
  mainFirstInstance: u32,
  // offset 16..32: Phase 2 Depth Patch DrawIndirectArgs (drawIndirect offset 16)
  p2VertexCount: u32,
  p2InstanceCount: atomic<u32>,
  p2FirstVertex: u32,
  p2FirstInstance: u32,
  // offset 32..48: Phase 2 DispatchWorkgroupsIndirect (dispatchWorkgroupsIndirect offset 32)
  p2WorkgroupsX: u32,
  p2WorkgroupsY: u32,
  p2WorkgroupsZ: u32,
  p2CandidateCount: atomic<u32>,
  // offset 48..64: Telemetry counters (read by MeshletProfiler at offset 48)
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
@group(0) @binding(5) var<storage, read_write> ctrl: CullControl;
@group(0) @binding(6) var<storage, read> meshletLodMeta: array<MeshletLodMeta>;
@group(0) @binding(7) var hizTexture: texture_2d<f32>;
@group(0) @binding(8) var<storage, read_write> occludedCandidates: array<MeshletWorkItem>;
@group(0) @binding(9) var<storage, read_write> phase2Visible: array<MeshletWorkItem>;

const FLAG_CONE_CULL: u32 = 1u;
const FLAG_HIZ_CULL: u32 = 2u;
const FLAG_TWO_PHASE_HIZ: u32 = 16u;

fn transformPoint(inst: InstanceRecord, p: vec3<f32>) -> vec3<f32> {
  return inst.col0.xyz * p.x + inst.col1.xyz * p.y + inst.col2.xyz * p.z + inst.col3.xyz;
}

fn transformDir(inst: InstanceRecord, d: vec3<f32>) -> vec3<f32> {
  return inst.col0.xyz * d.x + inst.col1.xyz * d.y + inst.col2.xyz * d.z;
}

/** Projects a world-space geometric error (metres) at parent sphere to screen pixels. */
fn projectErrorPx(worldError: f32, parentCenterWorld: vec3<f32>, parentRadiusWorld: f32) -> f32 {
  if (worldError >= 1e20) {
    return 1e20;
  }
  if (worldError <= 0.0) {
    return 0.0;
  }
  let d = max(length(parentCenterWorld - frame.cameraPos.xyz) - parentRadiusWorld, frame.cameraPos.w);
  return (worldError * frame.screenParams.y * 0.5) / max(d * frame.camUp.w, 1e-4);
}

fn isOccludedByHiZMat(
  worldCenter: vec3<f32>,
  worldRadius: f32,
  vp: mat4x4<f32>,
  camEye: vec3<f32>,
) -> bool {
  let toCam = camEye - worldCenter;
  let dist = length(toCam);
  if (dist <= worldRadius * 1.15 + frame.cameraPos.w * 4.0) {
    return false;
  }

  let nearestWorld = worldCenter + (toCam / dist) * worldRadius;
  let nearestClip = vp * vec4<f32>(nearestWorld, 1.0);
  if (nearestClip.w <= 0.0) {
    return false;
  }
  let nearestZ = nearestClip.z / nearestClip.w;

  var minUv = vec2<f32>(1.0, 1.0);
  var maxUv = vec2<f32>(0.0, 0.0);
  for (var i = 0u; i < 8u; i = i + 1u) {
    let sx = select(-1.0, 1.0, (i & 1u) != 0u);
    let sy = select(-1.0, 1.0, (i & 2u) != 0u);
    let sz = select(-1.0, 1.0, (i & 4u) != 0u);
    let corner = worldCenter + vec3<f32>(sx, sy, sz) * worldRadius;
    let clip = vp * vec4<f32>(corner, 1.0);
    if (clip.w <= 0.001) {
      return false;
    }
    let ndc = clip.xy / clip.w;
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    minUv = min(minUv, uv);
    maxUv = max(maxUv, uv);
  }

  if (maxUv.x <= 0.0 || maxUv.y <= 0.0 || minUv.x >= 1.0 || minUv.y >= 1.0) {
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

  return (nearestZ + 0.0004) < occluderMinZ;
}

@compute @workgroup_size(64)
fn cull_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let workIdx = gid.x;
  let inRange = workIdx < frame.counts.x;

  var isVisible = false;
  var isPhase2Candidate = false;
  var frustumMiss = false;
  var coneMiss = false;
  var hizMiss = false;
  var item = MeshletWorkItem(0u, 0u);
  var triCount = 0u;

  if (inRange) {
    item = workItems[workIdx];
    let inst = instances[item.instanceIndex];
    let desc = meshletDescs[item.meshletIndex];
    let lod = meshletLodMeta[item.meshletIndex];
    let scale = inst.col3.w;

    // 0. Nanite-style continuous screen-space LOD DAG cut
    var lodActive = true;
    let threshPx = max(frame.lodJitter.z, 0.25);
    if (lod.lodParams.x > 0.0 || lod.lodParams.y < 1e20) {
      let parentW = transformPoint(inst, lod.parentBounds.xyz);
      let parentR = lod.parentBounds.w * scale;
      let clusterErrPx = projectErrorPx(lod.lodParams.x * scale, parentW, parentR);
      let parentErrPx = projectErrorPx(lod.lodParams.y * scale, parentW, parentR);
      lodActive = (clusterErrPx <= threshPx) && (parentErrPx > threshPx);
    }

    if (lodActive) {
      let worldCenter = transformPoint(inst, desc.boundsSphere.xyz);
      let worldRadius = desc.boundsSphere.w * scale;
      let isGroundDeck = abs(inst.colorKind.w - 1.0) < 0.25;

      // 1. Frustum cull (6 planes)
      var inFrustum = true;
      for (var i = 0u; i < 6u; i = i + 1u) {
        let plane = frame.frustumPlanes[i];
        if (dot(plane.xyz, worldCenter) + plane.w < -worldRadius) {
          inFrustum = false;
          break;
        }
      }

      // 1b. Distance & sub-pixel cull
      let camToSphere = worldCenter - frame.cameraPos.xyz;
      let dist = length(camToSphere);
      if (inFrustum && !isGroundDeck && dist > worldRadius) {
        let maxDrawDist = select(1150.0, frame.prevCameraPos.w, frame.prevCameraPos.w > 50.0);
        if (dist - worldRadius > maxDrawDist) {
          inFrustum = false;
        } else {
          let projPx = (worldRadius * frame.screenParams.y) / max(dist * frame.camUp.w, 1e-4);
          if (projPx < 1.35) {
            inFrustum = false;
          }
        }
      }

      if (!inFrustum) {
        frustumMiss = true;
      } else {
        // 2. Normal-cone backface cull
        let flags = frame.counts.z;
        let coneCutoff = desc.coneAxisCutoff.w;
        var backfaced = false;
        if ((flags & FLAG_CONE_CULL) != 0u && coneCutoff < 0.995) {
          let worldAxisRaw = transformDir(inst, desc.coneAxisCutoff.xyz);
          let axisLen = length(worldAxisRaw);
          if (axisLen > 1e-5 && dist > worldRadius) {
            let worldAxis = worldAxisRaw / axisLen;
            if (dot(camToSphere, worldAxis) >= coneCutoff * dist + worldRadius) {
              backfaced = true;
            }
          }
        }

        if (backfaced) {
          coneMiss = true;
        } else {
          // 3. Previous-frame Hi-Z occlusion test
          var occluded = false;
          if ((flags & FLAG_HIZ_CULL) != 0u && !isGroundDeck) {
            occluded = isOccludedByHiZMat(worldCenter, worldRadius, frame.prevViewProj, frame.prevCameraPos.xyz);
          }

          if (occluded) {
            if ((flags & FLAG_TWO_PHASE_HIZ) != 0u) {
              // Defer to Phase 2 fresh Hi-Z re-test (zero 1-frame pop-in!)
              isPhase2Candidate = true;
            } else {
              hizMiss = true;
            }
          } else {
            isVisible = true;
            triCount = (desc.countsOffsets.z >> 8u) & 0xffu;
          }
        }
      }
    }
  }

  // @SUBGROUPS_COMPACT_START
  if (frustumMiss) { atomicAdd(&ctrl.frustumCulled, 1u); }
  if (coneMiss) { atomicAdd(&ctrl.coneCulled, 1u); }
  if (hizMiss) { atomicAdd(&ctrl.hizCulled, 1u); }
  if (isPhase2Candidate) {
    let cSlot = atomicAdd(&ctrl.p2CandidateCount, 1u);
    occludedCandidates[cSlot] = item;
  }
  if (isVisible) {
    let slot = atomicAdd(&ctrl.mainInstanceCount, 1u);
    visibleMeshlets[slot] = item;
    atomicAdd(&ctrl.visibleTris, triCount);
  }
  // @SUBGROUPS_COMPACT_END
}

@compute @workgroup_size(1)
fn prepare_phase2() {
  let count = atomicLoad(&ctrl.p2CandidateCount);
  ctrl.p2WorkgroupsX = (count + 63u) / 64u;
  ctrl.p2WorkgroupsY = 1u;
  ctrl.p2WorkgroupsZ = 1u;
}

@compute @workgroup_size(64)
fn cull_phase2(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let totalCandidates = atomicLoad(&ctrl.p2CandidateCount);
  if (idx >= totalCandidates) {
    return;
  }

  let item = occludedCandidates[idx];
  let inst = instances[item.instanceIndex];
  let desc = meshletDescs[item.meshletIndex];
  let worldCenter = transformPoint(inst, desc.boundsSphere.xyz);
  let worldRadius = desc.boundsSphere.w * inst.col3.w;

  // Re-test against FRESH current-frame Hi-Z using current frame.viewProj!
  if (isOccludedByHiZMat(worldCenter, worldRadius, frame.viewProj, frame.cameraPos.xyz)) {
    atomicAdd(&ctrl.hizCulled, 1u);
    return;
  }

  // Newly revealed in this frame: draw into Phase 2 depth patch AND main PBR pass!
  let p2Slot = atomicAdd(&ctrl.p2InstanceCount, 1u);
  phase2Visible[p2Slot] = item;

  let mainSlot = atomicAdd(&ctrl.mainInstanceCount, 1u);
  visibleMeshlets[mainSlot] = item;

  let triCount = (desc.countsOffsets.z >> 8u) & 0xffu;
  atomicAdd(&ctrl.visibleTris, triCount);
}
