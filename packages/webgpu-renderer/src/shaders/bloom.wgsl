// bloom.wgsl — Half-resolution HDR bright-pass extract + 9-tap separable Gaussian blur.

struct BlurUniforms {
  texelDir: vec4<f32>, // xy = direction * texelSize, z = threshold, w = knee
};

@group(0) @binding(0) var<uniform> params: BlurUniforms;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) vid: u32) -> VsOut {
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

fn luma(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

@fragment
fn fs_bright(fin: VsOut) -> @location(0) vec4<f32> {
  let ts = params.texelDir.xy;
  // 4-tap box filter with Karis-like inverse-luminance weight to prevent specular firefly shimmer
  let c0 = textureSampleLevel(srcTex, linearSampler, fin.uv + vec2<f32>(-ts.x, -ts.y) * 0.5, 0.0).rgb;
  let c1 = textureSampleLevel(srcTex, linearSampler, fin.uv + vec2<f32>( ts.x, -ts.y) * 0.5, 0.0).rgb;
  let c2 = textureSampleLevel(srcTex, linearSampler, fin.uv + vec2<f32>(-ts.x,  ts.y) * 0.5, 0.0).rgb;
  let c3 = textureSampleLevel(srcTex, linearSampler, fin.uv + vec2<f32>( ts.x,  ts.y) * 0.5, 0.0).rgb;

  let w0 = 1.0 / (1.0 + luma(c0));
  let w1 = 1.0 / (1.0 + luma(c1));
  let w2 = 1.0 / (1.0 + luma(c2));
  let w3 = 1.0 / (1.0 + luma(c3));
  let col = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-4);

  let threshold = params.texelDir.z;
  let knee = max(params.texelDir.w, 0.001);
  let br = max(col.r, max(col.g, col.b));
  let soft = clamp(br - threshold + knee, 0.0, 2.0 * knee);
  let softContrib = (soft * soft) / (4.0 * knee);
  let contrib = max(softContrib, br - threshold) / max(br, 1e-4);
  let clamped = min(col * max(contrib, 0.0), vec3<f32>(5.5));
  return vec4<f32>(clamped, 1.0);
}

@fragment
fn fs_blur(fin: VsOut) -> @location(0) vec4<f32> {
  let stepUv = params.texelDir.xy;
  // 9-tap Gaussian (5 bilinear taps using hardware linear filtering)
  var sum = textureSampleLevel(srcTex, linearSampler, fin.uv, 0.0).rgb * 0.22702703;
  sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv + stepUv * 1.3846154, 0.0).rgb * 0.31621622;
  sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv - stepUv * 1.3846154, 0.0).rgb * 0.31621622;
  sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv + stepUv * 3.2307692, 0.0).rgb * 0.07027027;
  sum = sum + textureSampleLevel(srcTex, linearSampler, fin.uv - stepUv * 3.2307692, 0.0).rgb * 0.07027027;

  // Toggleable Anamorphic Horizontal Headlight/Taillight Flare (when params.texelDir.z > 0.01)
  let anam = params.texelDir.z;
  if (anam > 0.01) {
    let f1 = textureSampleLevel(srcTex, linearSampler, clamp(fin.uv + stepUv * 7.5, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    let f2 = textureSampleLevel(srcTex, linearSampler, clamp(fin.uv - stepUv * 7.5, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    let f3 = textureSampleLevel(srcTex, linearSampler, clamp(fin.uv + stepUv * 15.0, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    let f4 = textureSampleLevel(srcTex, linearSampler, clamp(fin.uv - stepUv * 15.0, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
    let streak = (f1 + f2) * 0.22 + (f3 + f4) * 0.11;
    let tint = vec3<f32>(0.82, 0.94, 1.28);
    sum = sum + vec3<f32>(streak * tint * anam);
  }
  return vec4<f32>(sum, 1.0);
}
