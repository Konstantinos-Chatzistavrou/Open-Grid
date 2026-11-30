// geometry.wgsl — instanced unit-cube renderer driven by the culled index list.
// Night city: moonlight + sky hemisphere lighting, procedural lit windows, lane markings,
// clearcoat car with head/tail lights, exponential fog and ACES filmic tone mapping.
//
// City layout constants below MUST match Renderer.ts (LOT / LOTS_X / LOTS_Z / STREET / AVENUE_HALF / SIDE_X0).

struct FrameUniforms {
  viewProj: mat4x4<f32>,              // offset 0,   size 64
  frustumPlanes: array<vec4<f32>, 6>, // offset 64,  size 96
  cameraPos: vec4<f32>,               // offset 160, size 16
  params: vec4<u32>,                  // offset 176, size 16 (x = instanceCount, y = frameIndex)
}; // total = 192 bytes

struct InstanceData {
  posScale: vec4<f32>,                // xyz = world center, w = bounding sphere radius
  halfExtents: vec4<f32>,             // xyz = half box size, w = yaw radians
  colorKind: vec4<f32>,               // rgb = linear color, w = 0 road, 1 building, 2 car
}; // total = 48 bytes

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceData>;
@group(0) @binding(2) var<storage, read> visibleIndices: array<u32>;

const AVENUE_HALF: f32 = 16.0;   // avenue roadway spans |x| < 16
const SIDE_X0: f32 = 19.0;       // first lot column starts at |x| = 19 (3 m sidewalk)
const PITCH_Z: f32 = 122.0;      // 4 lots * 26 m + 18 m cross street
const PITCH_X: f32 = 96.0;       // 3 lots * 26 m + 18 m side street
const LOTS_END_Z: f32 = 104.0;   // cross street occupies [104, 122) of each Z pitch
const LOTS_END_X: f32 = 78.0;    // side street occupies [78, 96) of each X pitch
const STREET_HALF: f32 = 9.0;

const FOG_COLOR = vec3<f32>(0.004, 0.007, 0.018);

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @builtin(instance_index) instanceIdx: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) @interpolate(flat) color: vec3<f32>,
  @location(3) @interpolate(flat) kind: f32,
  @location(4) localPos: vec3<f32>,
  @location(5) @interpolate(flat) localNormal: vec3<f32>,
  @location(6) @interpolate(flat) halfExt: vec3<f32>,
  @location(7) @interpolate(flat) seed: f32,
};

@vertex
fn vs_main(vin: VsIn) -> VsOut {
  let instIndex = visibleIndices[vin.instanceIdx];
  let inst = instances[instIndex];

  let he = inst.halfExtents.xyz;
  let yaw = inst.halfExtents.w;
  let c = cos(yaw);
  let s = sin(yaw);

  let local = vin.position * he;
  // Rotation about +Y by `yaw` (right-handed): x' = x c + z s, z' = -x s + z c
  let rotated = vec3<f32>(local.x * c + local.z * s, local.y, -local.x * s + local.z * c);
  let worldPos = rotated + inst.posScale.xyz;
  let worldNormal = vec3<f32>(
    vin.normal.x * c + vin.normal.z * s,
    vin.normal.y,
    -vin.normal.x * s + vin.normal.z * c,
  );

  var vout: VsOut;
  vout.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  vout.worldPos = worldPos;
  vout.worldNormal = worldNormal;
  vout.color = inst.colorKind.rgb;
  vout.kind = inst.colorKind.w;
  vout.localPos = local;
  vout.localNormal = vin.normal;
  vout.halfExt = he;
  vout.seed = f32(instIndex);
  return vout;
}

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(0.1031, 0.1030));
  q = q + dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}

fn skyGradient(dir: vec3<f32>) -> vec3<f32> {
  let h = clamp(dir.y, -1.0, 1.0);
  let horizon = vec3<f32>(0.020, 0.032, 0.070);
  let zenith = vec3<f32>(0.004, 0.008, 0.030);
  var sky = mix(horizon, zenith, pow(max(h, 0.0), 0.6));
  let moonDir = normalize(vec3<f32>(-0.35, 0.82, 0.45));
  let md = dot(dir, moonDir);
  sky = sky + vec3<f32>(0.9, 0.95, 1.1) * smoothstep(0.9985, 0.9995, md) * 6.0;
  sky = sky + vec3<f32>(0.2, 0.25, 0.4) * pow(max(md, 0.0), 24.0) * 0.35;
  return mix(sky, vec3<f32>(0.010, 0.012, 0.022), clamp(-h, 0.0, 1.0));
}

fn aces(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn srgbEncode(c: vec3<f32>) -> vec3<f32> {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);
  return select(hi, lo, c <= vec3<f32>(0.0031308));
}

@fragment
fn fs_main(fin: VsOut) -> @location(0) vec4<f32> {
  let n = normalize(fin.worldNormal);
  let toCam = frame.cameraPos.xyz - fin.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 0.0001);
  let kind = fin.kind;
  let top = fin.localNormal.y > 0.5;

  var albedo = fin.color;
  var emissive = vec3<f32>(0.0);
  var specStrength = 0.04;
  var shininess = 24.0;
  var clearcoat = 0.0;

  if (kind < 0.5) {
    // ---------------------------------------------------------------- road / ground deck
    let p = fin.worldPos;
    let ax = abs(p.x);
    let s = -p.z; // distance driven down the avenue
    let sm = s - floor(s / PITCH_Z) * PITCH_Z;
    let sideU = ax - SIDE_X0;
    let um = sideU - floor(sideU / PITCH_X) * PITCH_X;
    let onAvenue = ax < AVENUE_HALF;
    let inCross = sm >= LOTS_END_Z;
    let inSide = sideU >= 0.0 && um >= LOTS_END_X;
    let isRoad = onAvenue || inCross || inSide;

    var paint = 0.0;
    var paintColor = vec3<f32>(0.62, 0.64, 0.68);
    if (top) {
      if (onAvenue && !inCross) {
        // dashed white lane lines at |x| = 4, 8, 12 (12 m period, 6 m dash)
        let dash = step(fract(s / 12.0), 0.5);
        let laneD = min(abs(ax - 4.0), min(abs(ax - 8.0), abs(ax - 12.0)));
        paint = max(paint, (1.0 - step(0.08, laneD)) * dash);
        // solid white edge lines
        paint = max(paint, 1.0 - step(0.10, abs(ax - 15.3)));
        // double yellow centre line
        let yellow = 1.0 - step(0.07, abs(ax - 0.25));
        paintColor = mix(paintColor, vec3<f32>(0.70, 0.50, 0.06), yellow);
        paint = max(paint, yellow);
      }
      if (inCross) {
        // zebra crosswalks at both ends of each intersection
        let zone = min(step(sm, LOTS_END_Z + 2.8) + step(PITCH_Z - 2.8, sm), 1.0);
        paint = max(paint, zone * step(fract(p.x / 1.4), 0.55));
        if (!onAvenue) {
          let cl = 1.0 - step(0.12, abs(sm - (LOTS_END_Z + STREET_HALF)));
          paint = max(paint, cl * step(fract(p.x / 8.0), 0.5));
        }
      }
      if (inSide && !inCross) {
        let cl = 1.0 - step(0.12, abs(um - (LOTS_END_X + STREET_HALF)));
        paint = max(paint, cl * step(fract(s / 8.0), 0.5));
      }
    }

    let gf = 1.0 - smoothstep(60.0, 200.0, dist);
    let grain = mix(0.5, hash21(floor(p.xz * 3.0)), gf);
    let base = select(vec3<f32>(0.10, 0.105, 0.12), vec3<f32>(0.040, 0.042, 0.050), isRoad);
    albedo = mix(base * (0.85 + 0.3 * grain), paintColor, paint);
    specStrength = select(0.03, 0.5, isRoad);
    shininess = 60.0;
    clearcoat = select(0.0, 0.35, isRoad && top);

    if (top && onAvenue) {
      // sodium street-lamp light pools along the avenue
      let dz = (fract(s / 36.0) - 0.5) * 36.0;
      let dx = ax - 14.0;
      let pool = exp(-(dz * dz) / 90.0 - (dx * dx) / 150.0);
      emissive = albedo * vec3<f32>(1.0, 0.62, 0.28) * pool * 6.0;
    }
  } else if (kind < 1.5) {
    // ---------------------------------------------------------------- building
    let r0 = hash21(vec2<f32>(fin.seed, 17.0));
    albedo = fin.color * (0.75 + 0.5 * r0);
    specStrength = 0.10;
    shininess = 40.0;

    if (abs(fin.localNormal.y) < 0.5) {
      let t = select(fin.localPos.x, fin.localPos.z, abs(fin.localNormal.x) > 0.5);
      let h = fin.localPos.y + fin.halfExt.y; // metres above the ground
      let cu = t / 3.2;
      let cv = h / 3.6;
      let cell = vec2<f32>(floor(cu), floor(cv));
      let fu = fract(cu);
      let fv = fract(cv);
      let inWin = step(0.16, fu) * step(fu, 0.84) * step(0.22, fv) * step(fv, 0.80);
      let faceSeed = fin.seed + dot(fin.localNormal, vec3<f32>(1.7, 3.1, 5.3));
      let r = hash21(cell + vec2<f32>(faceSeed * 1.37, faceSeed * 0.61));
      let band = hash21(vec2<f32>(cell.y, faceSeed));
      let thresh = select(0.62, 0.22, band > 0.78); // some whole floors are mostly lit
      let groundGate = step(3.0, h);
      let lit = step(thresh, r) * inWin * groundGate;
      let warm = mix(
        vec3<f32>(1.0, 0.76, 0.42),
        vec3<f32>(0.62, 0.78, 1.0),
        hash21(cell * 1.7 + vec2<f32>(3.1, faceSeed)),
      );
      // Fade the window pattern to its average glow with distance to avoid shimmer.
      let fade = 1.0 - smoothstep(160.0, 520.0, dist);
      let glowAvg = vec3<f32>(0.85, 0.70, 0.50) * 0.12 * groundGate;
      emissive = mix(glowAvg, warm * (1.5 + 1.8 * r) * lit, fade);
      albedo = mix(albedo, vec3<f32>(0.015, 0.022, 0.040), inWin * (1.0 - lit) * 0.85 * fade);
      specStrength = mix(0.10, 0.60, inWin * fade);
      shininess = 80.0;
    } else if (top) {
      albedo = albedo * 1.15;
    }
  } else {
    // ---------------------------------------------------------------- player car (clearcoat)
    let lx = fin.localPos.x;
    let lz = fin.localPos.z;
    let yb = fin.localPos.y + fin.halfExt.y; // height above ground in metres
    let front = fin.localNormal.z < -0.5;
    let rear = fin.localNormal.z > 0.5;
    let sideFace = abs(fin.localNormal.x) > 0.5;
    specStrength = 1.0;
    shininess = 180.0;
    clearcoat = 1.0;

    let glass = (sideFace && abs(lz) < 1.5 && yb > 0.78) || (front && yb > 0.85) || (rear && yb > 0.85);
    albedo = mix(albedo, vec3<f32>(0.006, 0.008, 0.014), select(0.0, 1.0, glass));

    let grille = front && abs(lx) < 0.35 && yb < 0.55;
    albedo = mix(albedo, albedo * 0.1, select(0.0, 1.0, grille));

    let headlight = front && abs(abs(lx) - 0.66) < 0.27 && yb > 0.38 && yb < 0.62;
    emissive = emissive + vec3<f32>(7.0, 6.6, 5.6) * select(0.0, 1.0, headlight);

    let tailStrip = rear && abs(lx) < 0.93 && yb > 0.52 && yb < 0.66;
    let tailPair = rear && abs(abs(lx) - 0.72) < 0.2 && yb > 0.30 && yb < 0.50;
    emissive = emissive + vec3<f32>(4.5, 0.08, 0.04) * select(0.0, 1.0, tailStrip || tailPair);
  }

  // ------------------------------------------------------------------ lighting
  let moonDir = normalize(vec3<f32>(-0.35, 0.82, 0.45));
  let moonCol = vec3<f32>(0.63, 0.78, 1.28);
  let skyAmb = vec3<f32>(0.060, 0.085, 0.170);
  let gndAmb = vec3<f32>(0.016, 0.020, 0.034);
  let hemi = mix(gndAmb, skyAmb, 0.5 + 0.5 * n.y);
  let ndl = max(dot(n, moonDir), 0.0);

  var color = albedo * (moonCol * ndl + hemi) + emissive;
  let hv = normalize(moonDir + v);
  color = color + moonCol * pow(max(dot(n, hv), 0.0), shininess) * specStrength * ndl;
  let fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
  color = color + skyGradient(reflect(-v, n)) * fres * clearcoat;

  // exponential distance fog, then ACES + sRGB (canvas format is non-sRGB)
  let fogAmt = 1.0 - exp(-dist * 0.0011);
  color = mix(color, FOG_COLOR, fogAmt);
  color = srgbEncode(aces(color * 1.15));
  return vec4<f32>(color, 1.0);
}
