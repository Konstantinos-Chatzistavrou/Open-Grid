// ssgi.wgsl — UE 5.8 Software Lumen Equivalent: Half-Res Hi-Z Screen-Space Diffuse GI + Clipmap Fallback.
//
// Traces 2 (High) or 4 (Ultra/Cinematic) cosine-weighted hemisphere rays per half-res pixel
// through the Reversed-Z Hi-Z depth pyramid against the previous frame's lit HDR color.
//   - On hit: samples reprojected previous-frame HDR color (colored bounce from neon, brake lights,
//     sunlit asphalt, and glowing facades) and computes short-range multi-bounce crevice AO.
//   - On miss / off-screen: queries the 3D World-Space Radiance Clipmap (`32x12x32`), eliminating
//     dark off-screen GI flickering just like Software Lumen.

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

struct SsgiUniforms {
  halfSize: vec2<f32>,
  renderSize: vec2<f32>,
  clipOrigin: vec4<f32>, // xyz = min corner, w = horizVoxelSize
  clipDims: vec4<f32>,   // xyz = (32,12,32), w = vertVoxelSize
  params: vec4<u32>,     // x = rayCount (2 or 4), y = steps (8..12), z = frameIndex, w = enabled
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ssgi: SsgiUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(4) var prevHdrTex: texture_2d<f32>;
@group(0) @binding(5) var hizTex: texture_2d<f32>;
@group(0) @binding(6) var clipmapTex: texture_3d<f32>;
@group(0) @binding(7) var linearSampler: sampler;
@group(0) @binding(8) var ssgiOut: texture_storage_2d<rgba16float, write>;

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

fn cosineSampleHemisphere(u1: f32, u2: f32, N: vec3<f32>) -> vec3<f32> {
  let r = sqrt(max(u1, 0.0));
  let phi = 2.0 * PI * u2;
  let x = r * cos(phi);
  let y = r * sin(phi);
  let z = sqrt(max(1.0 - u1, 0.0));
  let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(N.z) < 0.999);
  let T = normalize(cross(up, N));
  let B = cross(N, T);
  return normalize(T * x + B * y + N * z);
}

fn sampleClipmapFallback(worldPos: vec3<f32>, dir: vec3<f32>) -> vec3<f32> {
  let samplePos = worldPos + dir * 4.0;
  let ext = vec3<f32>(
    ssgi.clipDims.x * ssgi.clipOrigin.w,
    ssgi.clipDims.y * ssgi.clipDims.w,
    ssgi.clipDims.z * ssgi.clipOrigin.w,
  );
  let uvw = (samplePos - ssgi.clipOrigin.xyz) / max(ext, vec3<f32>(1.0));
  let clamped = clamp(uvw, vec3<f32>(0.02), vec3<f32>(0.98));
  let clipRad = textureSampleLevel(clipmapTex, linearSampler, clamped, 0.0).rgb;
  // Blend smoothly to sky dome if ray points high outside clipmap bounds
  let skyCol = mix(frame.skyHorizonNight.rgb, frame.skyZenithExposure.rgb, clamp(dir.y, 0.0, 1.0));
  let skyBlend = smoothstep(0.35, 0.95, dir.y) * 0.45;
  return mix(clipRad, skyCol * 0.45, skyBlend);
}

@compute @workgroup_size(8, 8)
fn cs_ssgi(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outDims = vec2<u32>(ssgi.halfSize);
  if (gid.x >= outDims.x || gid.y >= outDims.y) {
    return;
  }

  let uv = (vec2<f32>(gid.xy) + 0.5) / ssgi.halfSize;
  let fullCoord = clamp(
    vec2<i32>(uv * ssgi.renderSize),
    vec2<i32>(0),
    vec2<i32>(ssgi.renderSize) - vec2<i32>(1),
  );
  let depth = textureLoad(depthTex, fullCoord, 0);
  if (depth <= 1e-5 || ssgi.params.w == 0u) {
    textureStore(ssgiOut, vec2<i32>(gid.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    return;
  }

  // Temporal checkerboard optimization on Ultra (params.w == 2u): trace half the pixels per frame,
  // flipping parity every frame so SVGF reconstructs smooth full-res GI at 50% raytracing cost!
  if (ssgi.params.w == 2u && (((gid.x + gid.y + ssgi.params.z) & 1u) != 0u)) {
    textureStore(ssgiOut, vec2<i32>(gid.xy), vec4<f32>(0.0, 0.0, 0.0, -1.0));
    return;
  }

  let nr = textureLoad(normalRoughTex, fullCoord, 0);
  let N = normalize(nr.xyz * 2.0 - 1.0 + vec3<f32>(0.0, 1e-5, 0.0));
  let worldPos = reconstructWorldPos(uv, depth);
  let linearZ = frame.cameraPos.w / max(depth, 1e-5);

  let rayCount = clamp(ssgi.params.x, 1u, 4u);
  let maxSteps = clamp(ssgi.params.y, 4u, 14u);
  let baseNoise = ign(vec2<f32>(gid.xy), ssgi.params.z);

  var bounceSum = vec3<f32>(0.0);
  var aoOcc = 0.0;
  let maxHizMip = max(f32(frame.counts.w) - 1.0, 0.0);

  for (var r = 0u; r < rayCount; r = r + 1u) {
    // Low-discrepancy R2 / Golden-ratio offsets per ray
    let u1 = fract(baseNoise + f32(r) * 0.61803399);
    let u2 = fract(baseNoise * 1.32471796 + f32(r) * 0.75487767);
    let rayDir = cosineSampleHemisphere(u1, u2, N);

    // Distance-scaled ray budget: short rays catch crevices/underbody, longer rays catch neon & facades
    let maxDist = clamp(linearZ * 0.45, 5.5, 22.0);
    var t = 0.14 + u1 * 0.22;
    var stepLen = maxDist / f32(maxSteps);
    var hit = false;
    var hitRad = vec3<f32>(0.0);
    var hitDist = maxDist;

    let origin = worldPos + N * (0.04 + linearZ * 0.0025);

    for (var s = 0u; s < maxSteps; s = s + 1u) {
      let samplePos = origin + rayDir * t;
      let clip = frame.viewProj * vec4<f32>(samplePos, 1.0);
      if (clip.w <= 0.1) {
        break;
      }
      let ndc = clip.xyz / clip.w;
      let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
      if (suv.x < 0.01 || suv.x > 0.99 || suv.y < 0.01 || suv.y > 0.99) {
        break;
      }

      // Hierarchical Hi-Z depth test: coarse mip for distant steps, fine mip for near crevices
      let mipU = u32(clamp(floor(log2(max(stepLen * 2.2, 1.0))), 0.0, min(maxHizMip, 3.0)));
      let mipDims = vec2<i32>(textureDimensions(hizTex, mipU));
      let hizCoord = clamp(vec2<i32>(suv * vec2<f32>(mipDims)), vec2<i32>(0), mipDims - vec2<i32>(1));
      let sceneDepth = textureLoad(hizTex, hizCoord, mipU).r;
      let rayZ = frame.cameraPos.w / max(ndc.z, 1e-6);
      let sceneZ = frame.cameraPos.w / max(sceneDepth, 1e-6);
      let deltaZ = rayZ - sceneZ;

      // Hit thickness scales with step size to avoid false hits behind thin poles/cars
      let thickness = max(0.45, stepLen * 1.45);
      if (deltaZ > 0.04 && deltaZ < thickness && sceneDepth > 1e-5) {
        // Reproject hit position into previous frame's lit HDR color
        let prevClip = frame.prevViewProj * vec4<f32>(samplePos, 1.0);
        let prevNdc = prevClip.xy / max(prevClip.w, 1e-4);
        let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
        let sampleUv = select(suv, prevUv, prevUv.x > 0.01 && prevUv.x < 0.99 && prevUv.y > 0.01 && prevUv.y < 0.99);
        var rad = textureSampleLevel(prevHdrTex, linearSampler, sampleUv, 0.0).rgb;
        // Firefly clamping (Lumen radiance clamp prevents single bright emissive pixel noise)
        let luma = max(rad.r, max(rad.g, rad.b));
        if (luma > 8.0) {
          rad = rad * (8.0 / luma);
        }
        // Fade cleanly near screen borders
        let edgeFade = clamp(min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y)) * 12.0, 0.0, 1.0);
        let fallback = sampleClipmapFallback(worldPos, rayDir);
        hitRad = mix(fallback, rad, edgeFade);
        hit = true;
        hitDist = t;
        break;
      }

      t = t + stepLen;
      stepLen = stepLen * 1.18; // exponential step progression covers both crevices and far walls
    }

    if (hit) {
      bounceSum = bounceSum + hitRad;
      // Short-range occlusion (< 3.8 m) drives multi-bounce crevice AO
      aoOcc = aoOcc + clamp(1.0 - hitDist / 3.8, 0.0, 1.0);
    } else {
      bounceSum = bounceSum + sampleClipmapFallback(worldPos, rayDir);
    }
  }

  let invRays = 1.0 / f32(rayCount);
  var indirect = bounceSum * invRays;
  // Guard against NaNs
  if (any(indirect != indirect)) {
    indirect = vec3<f32>(0.0);
  }
  let ao = clamp(1.0 - aoOcc * invRays * 0.72, 0.22, 1.0);
  textureStore(ssgiOut, vec2<i32>(gid.xy), vec4<f32>(indirect, ao));
}
