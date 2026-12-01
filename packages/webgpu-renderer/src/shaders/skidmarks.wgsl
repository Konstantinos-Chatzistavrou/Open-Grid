// skidmarks.wgsl — Persistent GPU Ring-Buffered Tire Skidmarks Shader.
//
// Renders up to 1,024 persistent vulcanized rubber tire-skid ribbon segments stamped behind
// drifting / hard-braking rear tires with dual-tread modulation, roughness sheen, and depth bias.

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

struct SkidSegment {
  p0Alpha: vec4<f32>,   // xyz = start world pos, w = start opacity (0..1)
  p1Alpha: vec4<f32>,   // xyz = end world pos, w = end opacity (0..1)
  r0Width: vec4<f32>,   // xyz = start right vector, w = half tire width (m)
  r1Heat: vec4<f32>,    // xyz = end right vector, w = rubber heat/gloss
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> skids: array<SkidSegment>;

struct SkidVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) alpha: f32,
  @location(2) dist: f32,
};

@vertex
fn vs_skid(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> SkidVsOut {
  var out: SkidVsOut;
  let seg = skids[iid];
  if (seg.p0Alpha.w <= 0.005 && seg.p1Alpha.w <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return out;
  }

  // 2 triangles (6 verts) per skid ribbon segment
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, 0.0),
    vec2<f32>( 1.0, 0.0),
    vec2<f32>( 1.0, 1.0),
    vec2<f32>(-1.0, 0.0),
    vec2<f32>( 1.0, 1.0),
    vec2<f32>(-1.0, 1.0),
  );
  let c = uvs[vid];
  let isEnd = c.y > 0.5;
  let center = select(seg.p0Alpha.xyz, seg.p1Alpha.xyz, isEnd);
  let right = select(seg.r0Width.xyz, seg.r1Heat.xyz, isEnd);
  let alpha = select(seg.p0Alpha.w, seg.p1Alpha.w, isEnd);
  let halfW = seg.r0Width.w;

  // Lift 1.6 cm above y=0 road plane to eliminate Z-fighting in Reversed-Z depth
  let wp = center + right * (c.x * halfW) + vec3<f32>(0.0, 0.016, 0.0);
  let clip = frame.viewProj * vec4<f32>(wp, 1.0);
  out.clipPos = vec4<f32>(
    clip.x + frame.lodJitter.x * clip.w,
    clip.y + frame.lodJitter.y * clip.w,
    clip.z,
    clip.w,
  );
  out.uv = vec2<f32>(c.x * 0.5 + 0.5, c.y);
  out.alpha = alpha;
  out.dist = length(wp - frame.cameraPos.xyz);
  return out;
}

@fragment
fn fs_skid(fin: SkidVsOut) -> @location(0) vec4<f32> {
  // Subtle racing slick / grooved tyre tread pattern across width
  let edge = 1.0 - smoothstep(0.68, 1.0, abs(fin.uv.x * 2.0 - 1.0));
  let tread = 0.78 + 0.22 * sin(fin.uv.x * 18.8495);
  let distFade = 1.0 - smoothstep(85.0, 165.0, fin.dist);
  let a = clamp(fin.alpha * edge * tread * distFade * 0.72, 0.0, 0.82);
  if (a <= 0.01) {
    discard;
  }
  // Dark vulcanized rubber with faint wet road sheen
  let rubberCol = vec3<f32>(0.008, 0.009, 0.012);
  return vec4<f32>(rubberCol, a);
}
