// froxel_cull.wgsl — Clustered Forward+ 16 x 9 x 24 Logarithmic-Z Light Culling Compute Shader.
//
// Partitions the camera view frustum into 3,456 3D froxel clusters and assigns overlapping lights
// out of up to 256 active dynamic Point & Spot lights (headlights, brake pools, streetlamps,
// neon storefronts, emergency strobes) so fragment shading & volumetric fog run in O(local lights).

struct FroxelUniforms {
  viewMatrix: mat4x4<f32>,
  camParams: vec4<f32>,    // x = tanHalfFov * aspect, y = tanHalfFov, z = nearZ, w = farZ
  gridParams: vec4<u32>,   // x = 16, y = 9, z = 24, w = lightCount
};

struct DynamicLight {
  posRange: vec4<f32>,     // xyz = world pos, w = range
  colorInt: vec4<f32>,     // rgb = linear color, w = intensity
  dirCone: vec4<f32>,      // xyz = spot dir, w = cosOuter (<= -1.5 = point)
  extra: vec4<f32>,        // x = cosInner, y = decay, z = shadowAtlasTile (-1 if none), w = pad
};

const MAX_LIGHTS_PER_CLUSTER: u32 = 31u;
const CLUSTER_STRIDE_U32: u32 = 32u; // [0] = count, [1..31] = light indices

@group(0) @binding(0) var<uniform> fx: FroxelUniforms;
@group(0) @binding(1) var<storage, read> lights: array<DynamicLight>;
@group(0) @binding(2) var<storage, read_write> clusterLights: array<u32>;

fn sliceDepth(slice: u32, slices: u32, zNear: f32, zFar: f32) -> f32 {
  return zNear * pow(zFar / max(zNear, 0.05), f32(slice) / f32(slices));
}

@compute @workgroup_size(4, 4, 4)
fn cs_froxel_cull(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = fx.gridParams.x;
  let gy = fx.gridParams.y;
  let gz = fx.gridParams.z;
  if (gid.x >= gx || gid.y >= gy || gid.z >= gz) {
    return;
  }

  let zNear = fx.camParams.z;
  let zFar = fx.camParams.w;
  let z0 = sliceDepth(gid.z, gz, zNear, zFar);
  let z1 = sliceDepth(gid.z + 1u, gz, zNear, zFar);

  // NDC bounds of this tile (Y flipped: tile 0 = top of screen, +Y view = up)
  let u0 = (f32(gid.x) / f32(gx)) * 2.0 - 1.0;
  let u1 = (f32(gid.x + 1u) / f32(gx)) * 2.0 - 1.0;
  let vTop = 1.0 - (f32(gid.y) / f32(gy)) * 2.0;
  let vBot = 1.0 - (f32(gid.y + 1u) / f32(gy)) * 2.0;

  let tx = fx.camParams.x;
  let ty = fx.camParams.y;

  // View-space AABB (Right-handed view space: camera looks down -Z, so z is negative)
  let xMin0 = u0 * tx * z0;
  let xMax0 = u1 * tx * z0;
  let xMin1 = u0 * tx * z1;
  let xMax1 = u1 * tx * z1;
  let yMin0 = vBot * ty * z0;
  let yMax0 = vTop * ty * z0;
  let yMin1 = vBot * ty * z1;
  let yMax1 = vTop * ty * z1;

  let aabbMin = vec3<f32>(min(xMin0, xMin1), min(yMin0, yMin1), -z1);
  let aabbMax = vec3<f32>(max(xMax0, xMax1), max(yMax0, yMax1), -z0);

  let clusterIdx = (gid.z * gy + gid.y) * gx + gid.x;
  let baseOff = clusterIdx * CLUSTER_STRIDE_U32;

  let lightCount = min(fx.gridParams.w, 256u);
  var found = 0u;

  for (var i = 0u; i < lightCount; i = i + 1u) {
    let L = lights[i];
    let range = L.posRange.w;
    if (range <= 0.01 || L.colorInt.w <= 0.001) {
      continue;
    }

    // Transform light center to camera view space
    let vPos = (fx.viewMatrix * vec4<f32>(L.posRange.xyz, 1.0)).xyz;
    // Quick Z rejection before full 3D sphere-AABB test
    if (vPos.z - range > aabbMax.z || vPos.z + range < aabbMin.z) {
      continue;
    }

    let closest = clamp(vPos, aabbMin, aabbMax);
    let delta = vPos - closest;
    if (dot(delta, delta) <= range * range) {
      if (found < MAX_LIGHTS_PER_CLUSTER) {
        clusterLights[baseOff + 1u + found] = i;
        found = found + 1u;
      }
    }
  }

  clusterLights[baseOff] = found;
}
