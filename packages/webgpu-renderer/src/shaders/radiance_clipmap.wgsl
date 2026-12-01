// radiance_clipmap.wgsl — 3D World-Space Radiance Clipmap (32x12x32) for Software Lumen GI Fallback.
//
// Centered around the player car (snapped to voxel centers to eliminate sliding flicker),
// injected every frame from sky hemisphere, direct sun/moon ground bounce, and all dynamic
// city/vehicle lights. Sampled by `ssgi.wgsl` whenever a screen-space GI ray misses or exits the screen.

struct ClipmapUniforms {
  gridOrigin: vec4<f32>,    // xyz = world min corner of clipmap, w = horizVoxelSize (m)
  gridDims: vec4<f32>,      // xyz = (32, 12, 32), w = vertVoxelSize (m)
  skyHorizonNight: vec4<f32>,
  skyZenith: vec4<f32>,
  sunDirIntensity: vec4<f32>,
  sunColor: vec4<f32>,
  groundBounce: vec4<f32>,
  counts: vec4<u32>,        // x = lightCount, y = frameIndex, z = 0, w = 0
};

struct DynamicLight {
  posRange: vec4<f32>,
  colorInt: vec4<f32>,
  dirCone: vec4<f32>,
  extra: vec4<f32>,
};

@group(0) @binding(0) var<uniform> cm: ClipmapUniforms;
@group(0) @binding(1) var<storage, read> lights: array<DynamicLight>;
@group(0) @binding(2) var clipmapOut: texture_storage_3d<rgba16float, write>;

@compute @workgroup_size(4, 4, 4)
fn cs_update_clipmap(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec3<u32>(cm.gridDims.xyz);
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }

  let hStep = cm.gridOrigin.w;
  let vStep = cm.gridDims.w;
  let worldPos = cm.gridOrigin.xyz + vec3<f32>(
    (f32(gid.x) + 0.5) * hStep,
    (f32(gid.y) + 0.5) * vStep,
    (f32(gid.z) + 0.5) * hStep,
  );

  // 1. Sky canyon hemisphere ambient (brighter higher up, shaded in street canyon)
  let heightFrac = clamp(worldPos.y / 30.0, 0.0, 1.0);
  let canyonVis = mix(0.42, 1.0, heightFrac) * mix(0.65, 1.0, clamp(abs(worldPos.x) / 18.0, 0.0, 1.0));
  let skyCol = mix(cm.skyHorizonNight.rgb, cm.skyZenith.rgb, 0.45 + 0.35 * heightFrac);
  var radiance = skyCol * (0.28 * canyonVis);

  // 2. Direct sun/moon bounce off road deck near ground
  let sunUp = max(cm.sunDirIntensity.y, 0.0);
  let groundNear = exp(-max(worldPos.y, 0.0) * 0.22);
  radiance = radiance + cm.groundBounce.rgb * (0.35 * groundNear);
  radiance = radiance + cm.sunColor.rgb * (cm.sunDirIntensity.w * sunUp * 0.14 * groundNear);

  // 3. Subtle avenue neon/window canyon glow at night along the building walls (|x| ~ 16..34)
  let night = cm.skyHorizonNight.w;
  if (night > 0.05) {
    let wallProximity = exp(-abs(abs(worldPos.x) - 18.0) * 0.14);
    let warmCool = 0.5 + 0.5 * sin(worldPos.z * 0.11 + worldPos.x * 0.07);
    let facadeGlow = mix(vec3<f32>(0.30, 0.45, 0.85), vec3<f32>(0.95, 0.62, 0.28), warmCool);
    radiance = radiance + facadeGlow * (0.12 * night * wallProximity * (0.4 + 0.6 * (1.0 - heightFrac)));
  }

  // 4. Accumulate all dynamic lights (headlights, brake pools, streetlamps, neon)
  let lightCount = cm.counts.x;
  for (var i = 0u; i < lightCount; i = i + 1u) {
    let L = lights[i];
    if (L.colorInt.w <= 0.001) {
      continue;
    }
    let toVoxel = worldPos - L.posRange.xyz;
    let dist2 = dot(toVoxel, toVoxel);
    let maxR = L.posRange.w;
    if (dist2 >= maxR * maxR) {
      continue;
    }
    let dist = sqrt(max(dist2, 0.35));
    let dir = toVoxel / dist;
    var atten = 1.0 / (1.0 + 0.35 * dist2);
    let edge = clamp(1.0 - dist / maxR, 0.0, 1.0);
    atten = atten * edge * edge;
    if (L.dirCone.w > -1.5) {
      let c = dot(dir, L.dirCone.xyz);
      atten = atten * smoothstep(L.dirCone.w - 0.15, L.extra.x, c);
    }
    // Bounce factor (light hits nearby surfaces and re-radiates diffusely)
    radiance = radiance + L.colorInt.rgb * (L.colorInt.w * atten * 0.11);
  }

  // Clamp extreme values for stable GI energy
  radiance = clamp(radiance, vec3<f32>(0.0), vec3<f32>(16.0));
  textureStore(clipmapOut, vec3<i32>(gid), vec4<f32>(radiance, 1.0));
}
