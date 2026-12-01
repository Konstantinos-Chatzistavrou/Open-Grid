// ssr.wgsl — Half-resolution Screen-Space Wet-Road Reflections (SSR) for AAA night/rain racing.
//
// Reconstructs exact world position from Reversed-Z depth32float without a 4x4 inverse, detects
// wet asphalt road pixels (y near 0), reflects the view ray across the road plane with organic
// puddle roughness modulation, and ray-marches 20 exponential steps + 3 binary refinements against
// the full-res depth buffer to reflect real skyscrapers, streetlamps, and cars onto the tarmac.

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

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var linearSampler: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_ssr(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let xy = p[vid];
  var out: VsOut;
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(0.1031, 0.1030));
  q = q + dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}

fn valueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(hash21(i + vec2<f32>(0.0, 1.0)), hash21(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

fn loadDepthAtUv(uv: vec2<f32>) -> f32 {
  let dims = vec2<f32>(textureDimensions(depthTex));
  let coord = clamp(vec2<i32>(uv * dims), vec2<i32>(0), vec2<i32>(dims) - vec2<i32>(1));
  return textureLoad(depthTex, coord, 0);
}

fn reconstructWorldPos(uv: vec2<f32>, depth: f32) -> vec3<f32> {
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let viewDist = frame.cameraPos.w / max(depth, 1e-6);
  let ray = frame.camForward.xyz +
    frame.camRight.xyz * (ndc.x * frame.camRight.w) +
    frame.camUp.xyz * (ndc.y * frame.camUp.w);
  return frame.cameraPos.xyz + ray * viewDist;
}

@fragment
fn fs_ssr(fin: VsOut) -> @location(0) vec4<f32> {
  let wetness = frame.sunColorWetness.w;
  if (wetness < 0.05) {
    return vec4<f32>(0.0);
  }

  let depth = loadDepthAtUv(fin.uv);
  if (depth <= 0.0001) {
    return vec4<f32>(0.0);
  }

  let worldPos = reconstructWorldPos(fin.uv, depth);
  // Only trace wet reflections on the road deck surface (y ~ 0) inside the avenue / street plane
  if (abs(worldPos.y) > 0.09) {
    return vec4<f32>(0.0);
  }

  let viewVec = worldPos - frame.cameraPos.xyz;
  let camDist = length(viewVec);
  if (camDist > 260.0) {
    return vec4<f32>(0.0);
  }

  // Organic puddle + tyre-track mask matching meshlet_pbr.wgsl
  let ax = abs(worldPos.x);
  let onAvenue = ax < 16.0;
  let laneMod = abs(fract((ax - 2.0) / 4.0) - 0.5);
  let tyreTrack = smoothstep(0.32, 0.08, abs(laneMod - 0.18)) * select(0.0, 1.0, onAvenue);
  let pNoise = valueNoise(worldPos.xz * 0.065) * 0.62 + valueNoise(worldPos.xz * 0.19) * 0.38;
  let puddle = smoothstep(0.35, 0.74, pNoise + tyreTrack * 0.16);
  let reflStrength = mix(0.16, 0.62, puddle) * wetness * select(0.20, 1.0, onAvenue);

  let vDir = viewVec / max(camDist, 1e-4);
  // Gentle wet tarmac micro-undulation (keeps reflected windows cohesive instead of speckled)
  let rip = (valueNoise(worldPos.xz * 1.4 + vec2<f32>(0.0, frame.camForward.w * 0.25)) - 0.5) * 0.005 * (1.0 - puddle * 0.7);
  let nRoad = normalize(vec3<f32>(rip, 1.0, rip * 0.6));
  let reflDir = reflect(vDir, nRoad);
  if (reflDir.y <= 0.005) {
    return vec4<f32>(0.0);
  }

  // Fresnel grazing boost
  let ndv = clamp(dot(nRoad, -vDir), 0.0, 1.0);
  let fresnel = 0.05 + 0.95 * pow(1.0 - ndv, 3.8);

  // Subtle jitter + tighter marching steps for crisp, artifact-free reflections
  let jitter = fract(52.9829189 * fract(dot(fin.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
  var tPrev = 0.0;
  var t = 0.30 + jitter * 0.20;
  var hit = false;
  var hitUv = vec2<f32>(0.0);
  var hitT = 0.0;

  for (var stepIdx = 0; stepIdx < 24; stepIdx = stepIdx + 1) {
    let samplePos = worldPos + reflDir * t;
    let clip = frame.viewProj * vec4<f32>(samplePos, 1.0);
    if (clip.w <= 0.05) {
      break;
    }
    let ndc = clip.xyz / clip.w;
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    if (uv.x <= 0.005 || uv.x >= 0.995 || uv.y <= 0.005 || uv.y >= 0.995) {
      break;
    }

    let sceneDepth = loadDepthAtUv(uv);
    let rayZ = ndc.z;
    if (sceneDepth > 0.0002 && rayZ <= sceneDepth) {
      let scenePos = reconstructWorldPos(uv, sceneDepth);
      let thickness = max(2.2, t * 0.26);
      if (length(scenePos - samplePos) < thickness) {
        var lo = tPrev;
        var hi = t;
        for (var b = 0; b < 4; b = b + 1) {
          let mid = 0.5 * (lo + hi);
          let mp = worldPos + reflDir * mid;
          let mc = frame.viewProj * vec4<f32>(mp, 1.0);
          let mndc = mc.xyz / max(mc.w, 1e-4);
          let muv = vec2<f32>(mndc.x * 0.5 + 0.5, 0.5 - mndc.y * 0.5);
          let md = loadDepthAtUv(muv);
          if (mndc.z <= md) {
            hi = mid;
            hitUv = muv;
            hitT = mid;
          } else {
            lo = mid;
          }
        }
        hit = true;
        break;
      }
    }

    tPrev = t;
    t = t * 1.19 + 0.35;
    if (t > 240.0) {
      break;
    }
  }

  if (!hit) {
    return vec4<f32>(0.0);
  }

  let edgeFadeX = smoothstep(0.0, 0.10, hitUv.x) * smoothstep(1.0, 0.90, hitUv.x);
  let edgeFadeY = smoothstep(0.0, 0.10, hitUv.y) * smoothstep(1.0, 0.90, hitUv.y);
  let distFade = (1.0 - smoothstep(90.0, 230.0, camDist)) * (1.0 - smoothstep(110.0, 220.0, hitT));
  let alpha = clamp(fresnel * reflStrength * edgeFadeX * edgeFadeY * distFade, 0.0, 0.55);

  let reflColor = textureSampleLevel(hdrTex, linearSampler, hitUv, 0.0).rgb;
  let clamped = min(reflColor, vec3<f32>(4.5));
  return vec4<f32>(clamped * alpha, alpha);
}
