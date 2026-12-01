// env_cubemap.wgsl — Dynamic 256x256 rgba16float Car Reflection Cubemap + Compute GGX Prefilter.
//
// Pass 1 (`cs_render_cubemap`): Evaluates the live racing environment around the player car
//   (physically graded sky, sun/moon disc, wet avenue road, dynamic scrolling skyscraper facades
//   with lit windows, overhead streetlamps, and live headlights/taillights from `lights`) into
//   1, 2, or 6 cubemap faces per frame (based on quality preset).
// Pass 2 (`cs_prefilter_cubemap`): Generates the 6 GGX importance-sampled pre-filtered mip levels
//   (128 -> 64 -> 32 -> 16 -> 8 -> 4) so mirror chrome, clearcoat paint, satin carbon, and wet
//   asphalt all receive physically roughness-matched IBL and SSR miss fallback.

struct EnvCubeUniforms {
  playerPosTime: vec4<f32>,    // xyz = car center + (0,1.1,0), w = timeSec
  skyHorizonNight: vec4<f32>,
  skyZenithWet: vec4<f32>,     // rgb = zenith, w = wetness
  sunDirIntensity: vec4<f32>,
  sunColor: vec4<f32>,
  groundBounce: vec4<f32>,
  fogColorDensity: vec4<f32>,
  params: vec4<u32>,           // x = faceStart, y = faceCount, z = lightCount, w = baseSize (256)
};

struct DynamicLight {
  posRange: vec4<f32>,
  colorInt: vec4<f32>,
  dirCone: vec4<f32>,
  extra: vec4<f32>,
};

@group(0) @binding(0) var<uniform> ec: EnvCubeUniforms;
@group(0) @binding(1) var<storage, read> lights: array<DynamicLight>;
@group(0) @binding(2) var cubeMip0Out: texture_storage_2d_array<rgba16float, write>;

const PI: f32 = 3.14159265359;

fn hash21(p: vec2<f32>) -> f32 {
  let h = dot(p, vec2<f32>(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

// Convert cubemap face index (0..5) + normalized uv (-1..+1) to world direction (WebGPU cube layout)
fn cubeFaceDir(face: u32, uv: vec2<f32>) -> vec3<f32> {
  switch (face) {
    case 0u: { return normalize(vec3<f32>( 1.0, -uv.y, -uv.x)); } // +X
    case 1u: { return normalize(vec3<f32>(-1.0, -uv.y,  uv.x)); } // -X
    case 2u: { return normalize(vec3<f32>( uv.x,  1.0,  uv.y)); } // +Y
    case 3u: { return normalize(vec3<f32>( uv.x, -1.0, -uv.y)); } // -Y
    case 4u: { return normalize(vec3<f32>( uv.x, -uv.y,  1.0)); } // +Z
    default: { return normalize(vec3<f32>(-uv.x, -uv.y, -1.0)); } // -Z
  }
}

fn evalSky(dir: vec3<f32>) -> vec3<f32> {
  let y = clamp(dir.y, 0.0, 1.0);
  var col = mix(ec.skyHorizonNight.rgb, ec.skyZenithWet.rgb, pow(y, 0.55));
  let sunDir = normalize(ec.sunDirIntensity.xyz);
  let sunDot = max(dot(dir, sunDir), 0.0);
  let glow = pow(sunDot, 24.0) * 0.55 + pow(sunDot, 220.0) * 2.8;
  col = col + ec.sunColor.rgb * (glow * ec.sunDirIntensity.w * 0.28);
  // Subtle urban horizon haze
  col = mix(col, ec.fogColorDensity.rgb * 1.15, pow(1.0 - y, 6.0) * 0.6);
  return col;
}

fn evalAvenueEnvironment(origin: vec3<f32>, dir: vec3<f32>) -> vec3<f32> {
  let night = ec.skyHorizonNight.w;
  var col = evalSky(dir);
  var hitT = 400.0;

  // 1. Intersect left/right avenue skyscraper canyon walls (x = +/- 18.5 m)
  if (abs(dir.x) > 0.02) {
    let wallX = select(-18.5, 18.5, dir.x > 0.0);
    let t = (wallX - origin.x) / dir.x;
    if (t > 1.0 && t < hitT) {
      let hp = origin + dir * t;
      // Procedural stepped building height per 26m lot
      let lotZ = floor(hp.z / 26.0);
      let lotSide = select(0.0, 1.0, dir.x > 0.0);
      let bHash = hash21(vec2<f32>(lotZ, lotSide * 13.7 + 1.0));
      let bHeight = 16.0 + 95.0 * bHash * bHash;
      // Street gaps every 122m
      let streetFrac = fract(hp.z / 122.0);
      if (hp.y >= 0.0 && hp.y <= bHeight && streetFrac > 0.14) {
        hitT = t;
        let baseDark = mix(vec3<f32>(0.10, 0.12, 0.16), vec3<f32>(0.025, 0.032, 0.055), night);
        let winCell = vec2<f32>(floor(hp.z * 0.42), floor(hp.y * 0.30));
        let winF = fract(vec2<f32>(hp.z * 0.42, hp.y * 0.30));
        let inPane = step(0.16, winF.x) * step(winF.x, 0.84) * step(0.18, winF.y) * step(winF.y, 0.80);
        let litSeed = hash21(winCell + vec2<f32>(lotSide * 31.0, 7.0));
        let isLit = step(0.48, litSeed) * inPane * step(2.5, hp.y);
        let warm = hash21(winCell * 1.7 + vec2<f32>(3.0, 11.0));
        let winCol = mix(vec3<f32>(0.45, 0.72, 1.15), vec3<f32>(1.15, 0.84, 0.48), warm);
        let facade = baseDark + winCol * (isLit * mix(0.20, 0.75, night));
        // Subtle storefront accent strip at ground level
        let neonBand = step(2.2, hp.y) * step(hp.y, 3.2) * night;
        let neonCol = mix(vec3<f32>(0.08, 0.55, 0.85), vec3<f32>(0.95, 0.52, 0.18), bHash);
        let wallCol = facade + neonCol * (neonBand * 0.55);
        let fog = 1.0 - exp(-t * ec.fogColorDensity.w * 1.6);
        col = mix(wallCol, ec.fogColorDensity.rgb, clamp(fog, 0.0, 0.92));
      }
    }
  }

  // 2. Intersect road plane (y = 0)
  if (dir.y < -0.005) {
    let t = -origin.y / dir.y;
    if (t > 0.2 && t < hitT) {
      hitT = t;
      let hp = origin + dir * t;
      let wet = ec.skyZenithWet.w;
      let asphalt = ec.groundBounce.rgb * 0.45 + vec3<f32>(0.02, 0.022, 0.028);
      // Center double-yellow & dashed lane reflections
      let yellow = smoothstep(0.32, 0.12, abs(hp.x)) * (1.0 - smoothstep(0.05, 0.12, abs(hp.x)));
      let dash = step(0.45, fract(hp.z * 0.085)) * smoothstep(0.22, 0.08, abs(abs(hp.x) - 5.5));
      var roadCol = asphalt + vec3<f32>(0.75, 0.52, 0.08) * yellow * 0.45 + vec3<f32>(0.65, 0.68, 0.72) * dash * 0.35;
      // Wet asphalt specular reflection of sky
      let reflSky = evalSky(vec3<f32>(dir.x, -dir.y, dir.z));
      roadCol = mix(roadCol, reflSky * 0.55, wet * 0.45);
      let fog = 1.0 - exp(-t * ec.fogColorDensity.w * 1.6);
      col = mix(roadCol, ec.fogColorDensity.rgb, clamp(fog, 0.0, 0.92));
    }
  }

  // 3. Inject bright angular glints from dynamic streetlamps, headlights & red brake lights
  let lightCount = min(ec.params.z, 32u);
  for (var i = 0u; i < lightCount; i = i + 1u) {
    let L = lights[i];
    if (L.colorInt.w <= 0.1) {
      continue;
    }
    let toL = L.posRange.xyz - origin;
    let dist2 = dot(toL, toL);
    if (dist2 < 0.64 || dist2 > 4200.0) {
      continue;
    }
    let invDist = inverseSqrt(dist2);
    let lDir = toL * invDist;
    let alignment = max(dot(dir, lDir), 0.0);
    if (alignment < 0.72) {
      continue;
    }
    // Tight specular lobe representing the emissive bulb / light housing on car paint!
    let a2 = alignment * alignment;
    let a4 = a2 * a2;
    let a16 = a4 * a4 * a4 * a4;
    let bulb = a16 * a16 * a16 * 1.2 + a16 * 0.14;
    let atten = clamp(1.0 - (dist2 * invDist) / max(L.posRange.w * 1.8, 25.0), 0.0, 1.0);
    col = col + L.colorInt.rgb * (L.colorInt.w * bulb * atten * 0.016);
  }

  return clamp(col, vec3<f32>(0.0), vec3<f32>(8.0));
}

@compute @workgroup_size(8, 8, 1)
fn cs_render_cubemap(@builtin(global_invocation_id) gid: vec3<u32>) {
  let size = ec.params.w;
  let faceLocal = gid.z;
  if (gid.x >= size || gid.y >= size || faceLocal >= ec.params.y) {
    return;
  }
  let face = (ec.params.x + faceLocal) % 6u;
  let uv = ((vec2<f32>(gid.xy) + 0.5) / f32(size)) * 2.0 - 1.0;
  let dir = cubeFaceDir(face, uv);
  let col = evalAvenueEnvironment(ec.playerPosTime.xyz, dir);
  textureStore(cubeMip0Out, vec2<i32>(gid.xy), i32(face), vec4<f32>(col, 1.0));
}

// --------------------------------------------------------------------------- Compute GGX Prefilter Mips
struct PrefilterParams {
  dstSize: u32,
  faceStart: u32,
  faceCount: u32,
  pad: u32,
  roughness: f32,
  srcMip: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> pf: PrefilterParams;
@group(0) @binding(1) var srcCube: texture_cube<f32>;
@group(0) @binding(2) var cubeSampler: sampler;
@group(0) @binding(3) var dstCubeMip: texture_storage_2d_array<rgba16float, write>;

fn radicalInverseVdC(bitsIn: u32) -> f32 {
  var bits = bitsIn;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

fn importanceSampleGGX(xi: vec2<f32>, N: vec3<f32>, roughness: f32) -> vec3<f32> {
  let a = roughness * roughness;
  let phi = 2.0 * PI * xi.x;
  let cosTheta = sqrt((1.0 - xi.y) / max(1.0 + (a * a - 1.0) * xi.y, 1e-4));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));

  let H = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(N.z) < 0.999);
  let tangent = normalize(cross(up, N));
  let bitangent = cross(N, tangent);
  return normalize(tangent * H.x + bitangent * H.y + N * H.z);
}

@compute @workgroup_size(8, 8, 1)
fn cs_prefilter_cubemap(@builtin(global_invocation_id) gid: vec3<u32>) {
  let faceLocal = gid.z;
  if (gid.x >= pf.dstSize || gid.y >= pf.dstSize || faceLocal >= pf.faceCount) {
    return;
  }
  let face = (pf.faceStart + faceLocal) % 6u;
  let uv = ((vec2<f32>(gid.xy) + 0.5) / f32(pf.dstSize)) * 2.0 - 1.0;
  let N = cubeFaceDir(face, uv);
  let R = N;
  let V = R;

  // 8 Hammersley GGX samples per hierarchical mip (each mip reads pre-filtered m-1 -> silky & 2x faster)
  const SAMPLE_COUNT: u32 = 8u;
  var acc = vec3<f32>(0.0);
  var totalW = 0.0;
  for (var i = 0u; i < SAMPLE_COUNT; i = i + 1u) {
    let xi = vec2<f32>(f32(i) / f32(SAMPLE_COUNT), radicalInverseVdC(i));
    let H = importanceSampleGGX(xi, N, pf.roughness);
    let L = normalize(2.0 * dot(V, H) * H - V);
    let NdotL = max(dot(N, L), 0.0);
    if (NdotL > 0.0) {
      let s = textureSampleLevel(srcCube, cubeSampler, L, pf.srcMip).rgb;
      acc = acc + s * NdotL;
      totalW = totalW + NdotL;
    }
  }
  let res = acc / max(totalW, 1e-4);
  textureStore(dstCubeMip, vec2<i32>(gid.xy), i32(face), vec4<f32>(res, 1.0));
}
