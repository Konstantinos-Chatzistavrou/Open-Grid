// volumetric_fog.wgsl — True 3D Froxel Volumetric Fog & God-Rays (160 x 90 x 64).
//
// Pass 1 (`cs_fog_inject`): Evaluates exponential height fog + 3D animated street mist +
//   Henyey-Greenstein Mie sun/moon skyscraper god-rays (via 4-cascade CSM lookup) + clustered
//   headlight & streetlamp volumetric shafts, temporally blended with previous frame's volume.
// Pass 2 (`cs_fog_integrate`): Front-to-back Beer-Lambert transmittance integration along all 64
//   depth slices into `volAccumOut` (`rgb = in-scattering`, `a = transmittance`), sampled in
//   `indirect_composite.wgsl` with a single hardware trilinear 3D texture fetch!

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

struct ShadowCascades {
  vp: array<mat4x4<f32>, 4>,
  splits: vec4<f32>, // cascade max distances: (14, 42, 115, 280)
  params: vec4<f32>, // x = mapSize, y = cascadeCount, z = pcssEnabled, w = contactShadowEnabled
};

struct DynamicLight {
  posRange: vec4<f32>,
  colorInt: vec4<f32>,
  dirCone: vec4<f32>,
  extra: vec4<f32>,
};

struct VolFogParams {
  volDims: vec4<u32>,      // x = 160, y = 90, z = 64, w = frameIndex
  zParams: vec4<f32>,      // x = zNear (0.5), y = zFar (220.0), z = densityScale, w = resetHistory
  clusterDims: vec4<u32>,  // x = 16, y = 9, z = 24, w = lightCount
};

const PI: f32 = 3.14159265359;
const CLUSTER_STRIDE_U32: u32 = 32u;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> vf: VolFogParams;
@group(0) @binding(2) var<uniform> csm: ShadowCascades;
@group(0) @binding(3) var<storage, read> lights: array<DynamicLight>;
@group(0) @binding(4) var<storage, read> clusterLights: array<u32>;
@group(0) @binding(5) var shadowMap: texture_depth_2d_array;
@group(0) @binding(6) var shadowSampler: sampler_comparison;
@group(0) @binding(7) var prevVolTex: texture_3d<f32>;
@group(0) @binding(8) var linearSampler: sampler;
@group(0) @binding(9) var volInjectOut: texture_storage_3d<rgba16float, write>;

fn sliceToDepth(sliceF: f32, slices: f32, zNear: f32, zFar: f32) -> f32 {
  return zNear * pow(zFar / max(zNear, 0.1), clamp(sliceF / slices, 0.0, 1.0));
}

fn depthToSliceNorm(z: f32, zNear: f32, zFar: f32) -> f32 {
  return clamp(log(max(z, zNear) / zNear) / log(zFar / zNear), 0.0, 1.0);
}

fn henyeyGreenstein(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.05);
  return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
}

fn mistNoise3D(p: vec3<f32>) -> f32 {
  let s1 = sin(p.x * 0.09 + p.z * 0.07) * cos(p.y * 0.16 - p.z * 0.05);
  let s2 = sin(p.z * 0.17 - p.x * 0.11 + p.y * 0.21);
  return 0.5 + 0.3 * s1 + 0.2 * s2;
}

fn sampleCsmForFog(worldPos: vec3<f32>, linearZ: f32) -> f32 {
  let numC = u32(csm.params.y);
  if (numC == 0u) {
    return 1.0;
  }
  var cIdx = 0i;
  if (linearZ > csm.splits.x && numC > 1u) { cIdx = 1i; }
  if (linearZ > csm.splits.y && numC > 2u) { cIdx = 2i; }
  if (linearZ > csm.splits.z && numC > 3u) { cIdx = 3i; }
  let sc = csm.vp[cIdx] * vec4<f32>(worldPos, 1.0);
  let suv = vec2<f32>(sc.x * 0.5 + 0.5, 0.5 - sc.y * 0.5);
  let valid = suv.x > 0.01 && suv.x < 0.99 && suv.y > 0.01 && suv.y < 0.99 && sc.z > 0.0 && sc.z < 1.0;
  let vis = textureSampleCompareLevel(shadowMap, shadowSampler, clamp(suv, vec2<f32>(0.01), vec2<f32>(0.99)), cIdx, sc.z - 0.002);
  return select(1.0, vis, valid);
}

@compute @workgroup_size(8, 4, 2)
fn cs_fog_inject(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vf.volDims.xyz;
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }

  // Temporal jitter inside slice for smooth volumetric anti-aliasing
  let j = fract(52.9829189 * fract(dot(vec2<f32>(gid.xy) + f32(vf.volDims.w % 16u) * 3.17, vec2<f32>(0.06711056, 0.00583715))));
  let uv = (vec2<f32>(gid.xy) + 0.5) / vec2<f32>(dims.xy);
  let zNear = vf.zParams.x;
  let zFar = vf.zParams.y;
  let z = sliceToDepth(f32(gid.z) + 0.25 + j * 0.5, f32(dims.z), zNear, zFar);

  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let viewRay =
    frame.camForward.xyz +
    frame.camRight.xyz * (ndc.x * frame.camRight.w) +
    frame.camUp.xyz * (ndc.y * frame.camUp.w);
  let worldPos = frame.cameraPos.xyz + viewRay * z;
  let V = normalize(viewRay);

  // 1. Exponential height density + scrolling street mist (tuned for crisp dark night contrast + rich god-rays)
  let t = frame.camForward.w;
  let heightFalloff = exp(-max(worldPos.y, 0.0) * 0.075);
  let mist = mistNoise3D(worldPos + vec3<f32>(t * 1.4, -t * 0.4, t * 2.2));
  let wetBoost = 1.0 + frame.sunColorWetness.w * 0.45;
  let nightTrim = mix(1.0, 0.52, frame.skyHorizonNight.w);
  let baseDensity = (0.0008 + 0.0024 * heightFalloff * mist) * wetBoost * nightTrim * vf.zParams.z;

  // 2. Ambient sky/city scattering
  var scatter = mix(frame.fogColorSpeed.rgb, frame.skyHorizonNight.rgb, 0.35) * (0.22 * baseDensity);

  // 3. Sun / Moon Mie god-rays gated by 4-cascade CSM shadows!
  let sunDir = normalize(frame.sunDirIntensity.xyz);
  let sunVis = sampleCsmForFog(worldPos, z);
  let sunPhase = henyeyGreenstein(dot(V, sunDir), 0.66);
  scatter = scatter + frame.sunColorWetness.rgb * (frame.sunDirIntensity.w * sunVis * sunPhase * baseDensity * 1.35);

  // 4. Clustered Forward+ volumetric headlight cones & golden streetlamp halos (top 6 lights per froxel)
  let cx = min(u32(uv.x * f32(vf.clusterDims.x)), vf.clusterDims.x - 1u);
  let cy = min(u32(uv.y * f32(vf.clusterDims.y)), vf.clusterDims.y - 1u);
  let cz = min(u32(depthToSliceNorm(z, 0.25, 360.0) * f32(vf.clusterDims.z)), vf.clusterDims.z - 1u);
  let cOff = ((cz * vf.clusterDims.y + cy) * vf.clusterDims.x + cx) * CLUSTER_STRIDE_U32;
  let lCount = min(clusterLights[cOff], 4u);

  for (var i = 0u; i < lCount; i = i + 1u) {
    let li = clusterLights[cOff + 1u + i];
    let L = lights[li];
    let toL = L.posRange.xyz - worldPos;
    let d2 = dot(toL, toL);
    let r2 = L.posRange.w * L.posRange.w;
    if (d2 >= r2) {
      continue;
    }
    let d = sqrt(max(d2, 0.25));
    let lDir = toL / d;
    let win = clamp(1.0 - (d2 / r2) * (d2 / r2), 0.0, 1.0);
    var atten = (win * win) / max(d2 + 2.5, 1.0);
    var phase = 0.085;
    if (L.dirCone.w > -1.2) {
      let cosCone = dot(-lDir, normalize(L.dirCone.xyz));
      atten = atten * smoothstep(L.dirCone.w - 0.05, L.extra.x, cosCone);
      // Forward-scattering Mie shaft for dramatic volumetric headlight beams!
      phase = henyeyGreenstein(dot(V, -lDir), 0.52) * 1.45;
    }
    scatter = scatter + L.colorInt.rgb * (L.colorInt.w * atten * phase * baseDensity * 1.8);
  }

  var curr = vec4<f32>(clamp(scatter, vec3<f32>(0.0), vec3<f32>(8.0)), baseDensity);

  // 5. Temporal reprojection into previous frame's 3D froxel volume (eliminates slice aliasing)
  if (vf.zParams.w < 0.5) {
    let prevClip = frame.prevViewProj * vec4<f32>(worldPos, 1.0);
    if (prevClip.w > zNear) {
      let prevNdc = prevClip.xy / prevClip.w;
      let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
      let prevW = depthToSliceNorm(prevClip.w, zNear, zFar);
      if (prevUv.x > 0.01 && prevUv.x < 0.99 && prevUv.y > 0.01 && prevUv.y < 0.99 && prevW > 0.0 && prevW < 1.0) {
        let hist = textureSampleLevel(prevVolTex, linearSampler, vec3<f32>(prevUv, prevW), 0.0);
        curr = mix(hist, curr, 0.22);
      }
    }
  }
  if (any(curr != curr)) {
    curr = vec4<f32>(0.0);
  }
  textureStore(volInjectOut, vec3<i32>(gid), curr);
}

// --------------------------------------------------------------------------- Pass 2: Front-to-Back Integration
@group(0) @binding(0) var<uniform> vfInt: VolFogParams;
@group(0) @binding(1) var volInjectSrc: texture_3d<f32>;
@group(0) @binding(2) var volAccumOut: texture_storage_3d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn cs_fog_integrate(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vfInt.volDims.xyz;
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }

  let zNear = vfInt.zParams.x;
  let zFar = vfInt.zParams.y;
  let slicesF = f32(dims.z);
  var accumScatter = vec3<f32>(0.0);
  var transmittance = 1.0;

  var prevZ = zNear;
  for (var s = 0u; s < dims.z; s = s + 1u) {
    let nextZ = sliceToDepth(f32(s + 1u), slicesF, zNear, zFar);
    let dz = max(nextZ - prevZ, 0.01);
    prevZ = nextZ;

    let sample = textureLoad(volInjectSrc, vec3<i32>(i32(gid.x), i32(gid.y), i32(s)), 0);
    let sigmaT = max(sample.a, 1e-5);
    let stepTrans = exp(-sigmaT * dz);
    // Exact analytical step integration avoids banding on dense headlight beams
    let stepScatter = sample.rgb * ((1.0 - stepTrans) / sigmaT);
    accumScatter = accumScatter + transmittance * stepScatter;
    transmittance = transmittance * stepTrans;

    textureStore(volAccumOut, vec3<i32>(i32(gid.x), i32(gid.y), i32(s)), vec4<f32>(accumScatter, transmittance));
  }
}
