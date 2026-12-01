// particles.wgsl — 100% GPU Compute + Instanced Billboard Racing Particle System.
// Simulates rear-tyre wet spray / drift smoke + camera-locked falling rain streaks with zero CPU cost.

struct ParticleUniforms {
  viewProj: mat4x4<f32>,
  camRight: vec4<f32>,     // xyz = camera right, w = dt
  camUp: vec4<f32>,        // xyz = camera up, w = timeSec
  camPos: vec4<f32>,       // xyz = camera pos, w = rainIntensity
  playerPos: vec4<f32>,    // xyz = player car pos, w = speedMs
  playerFwd: vec4<f32>,    // xyz = car forward (-sin yaw, 0, -cos yaw), w = slipRatio
  playerRight: vec4<f32>,  // xyz = car right (cos yaw, 0, -sin yaw), w = wetness
  counts: vec4<u32>,       // x = totalParticles, y = sprayCount, z = frameIndex, w = unused
};

struct Particle {
  posAge: vec4<f32>,    // xyz = world pos, w = age (sec)
  velLife: vec4<f32>,   // xyz = velocity (m/s), w = maxLife (sec)
  sizeKind: vec4<f32>,  // x = size (m), y = kind (0=spray/smoke, 1=rain), z = alpha, w = seed
};

@group(0) @binding(0) var<uniform> pu: ParticleUniforms;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;

fn hash1(n: u32) -> f32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  x = (x >> 22u) ^ x;
  return f32(x) / 4294967295.0;
}

@compute @workgroup_size(64)
fn cs_particles(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= pu.counts.x) {
    return;
  }

  let dt = clamp(pu.camRight.w, 0.0, 0.05);
  var p = particles[idx];
  let isRain = idx >= pu.counts.y;
  let rngBase = idx * 1973u + pu.counts.z * 9277u;

  p.posAge.w = p.posAge.w + dt;

  if (!isRain) {
    // ---- Rear tyre spray / drift smoke
    let needSpawn = p.velLife.w <= 0.01 || p.posAge.w >= p.velLife.w;
    if (needSpawn) {
      let speed = pu.playerPos.w;
      let slip = pu.playerFwd.w;
      let rain = pu.camPos.w;
      // Only emit tyre smoke on real drifts/wheelspin (slip > 0.22) or high-speed mist during active rainfall!
      let driftEmit = clamp((slip - 0.22) * 1.8, 0.0, 1.0);
      let rainEmit = clamp((speed - 36.0) / 28.0, 0.0, 1.0) * clamp(rain * 1.4, 0.0, 0.55);
      let emitStrength = max(driftEmit, rainEmit);
      if (emitStrength < 0.05) {
        p.sizeKind.z = 0.0;
        p.velLife.w = 0.25;
        p.posAge.w = 0.0;
        particles[idx] = p;
        return;
      }
      let side = select(-0.92, 0.92, (idx & 1u) != 0u);
      let r1 = hash1(rngBase + 1u);
      let r2 = hash1(rngBase + 2u);
      let r3 = hash1(rngBase + 3u);
      let r4 = hash1(rngBase + 4u);

      // Spawn directly behind the left/right rear tyres
      let origin = pu.playerPos.xyz - pu.playerFwd.xyz * (1.75 + r1 * 0.45) + pu.playerRight.xyz * (side + (r2 - 0.5) * 0.26) + vec3<f32>(0.0, 0.14 + r3 * 0.18, 0.0);
      let kickVel = -pu.playerFwd.xyz * (speed * 0.25 + 2.5 + r1 * 3.0) + pu.playerRight.xyz * ((r2 - 0.5) * 2.2) + vec3<f32>(0.0, 1.1 + r3 * 2.1, 0.0);

      p.posAge = vec4<f32>(origin, r4 * 0.12);
      p.velLife = vec4<f32>(kickVel, 0.42 + r4 * 0.45);
      p.sizeKind = vec4<f32>(0.24 + r3 * 0.22, 0.0, 0.18 * emitStrength, r1);
    } else {
      p.velLife.x = p.velLife.x * (1.0 - dt * 1.9);
      p.velLife.z = p.velLife.z * (1.0 - dt * 1.9);
      p.velLife.y = p.velLife.y - 2.6 * dt;
      let nextPos = p.posAge.xyz + p.velLife.xyz * dt;
      p.posAge.x = nextPos.x;
      p.posAge.y = max(0.08, nextPos.y);
      p.posAge.z = nextPos.z;
      p.sizeKind.x = p.sizeKind.x + dt * 0.85;
    }
  } else {
    // ---- Camera-anchored falling rain streaks
    let rain = pu.camPos.w;
    let rel = p.posAge.xyz - pu.camPos.xyz;
    let outOfBox = p.velLife.w <= 0.01 || p.posAge.y < 0.0 || abs(rel.x) > 36.0 || abs(rel.z) > 48.0 || rel.y > 24.0;
    if (outOfBox) {
      let r1 = hash1(rngBase + 11u);
      let r2 = hash1(rngBase + 13u);
      let r3 = hash1(rngBase + 17u);
      let spawnPos = pu.camPos.xyz + vec3<f32>((r1 - 0.5) * 64.0, 6.0 + r2 * 16.0, (r3 - 0.5) * 84.0) - pu.playerFwd.xyz * -14.0;
      p.posAge = vec4<f32>(spawnPos, 0.0);
      p.velLife = vec4<f32>((r1 - 0.5) * 1.5, -22.0 - r2 * 7.0, (r3 - 0.5) * 1.5, 2.0);
      p.sizeKind = vec4<f32>(0.028, 1.0, rain * 0.38, r1);
    } else {
      let nextPos = p.posAge.xyz + p.velLife.xyz * dt;
      p.posAge.x = nextPos.x;
      p.posAge.y = nextPos.y;
      p.posAge.z = nextPos.z;
      p.sizeKind.z = rain * 0.38;
    }
  }

  particles[idx] = p;
}

// --------------------------------------------------------------------------- Billboard Render Stage
@group(0) @binding(1) var<storage, read> particlesRO: array<Particle>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localUv: vec2<f32>,
  @location(1) colorAlpha: vec4<f32>,
  @location(2) @interpolate(flat) kind: f32,
};

@vertex
fn vs_particles(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let p = particlesRO[iid];
  let lifeFrac = clamp(p.posAge.w / max(p.velLife.w, 0.001), 0.0, 1.0);
  let alpha = p.sizeKind.z * select(sin(lifeFrac * 3.14159), 1.0, p.sizeKind.y > 0.5);

  if (alpha <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return out;
  }

  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
  );
  let c = corners[vid];
  let isRain = p.sizeKind.y > 0.5;
  let sx = p.sizeKind.x;
  let sy = select(sx, sx * 22.0, isRain);

  let right = pu.camRight.xyz;
  let up = select(pu.camUp.xyz, vec3<f32>(0.0, 1.0, 0.0), isRain);
  let worldPos = p.posAge.xyz + right * (c.x * sx) + up * (c.y * sy);

  // Subtle translucent grey tyre smoke / cool rain streaks (no opaque pink cloud!)
  let sprayCol = mix(vec3<f32>(0.26, 0.27, 0.30), vec3<f32>(0.18, 0.20, 0.24), lifeFrac);
  let rainCol = vec3<f32>(0.58, 0.68, 0.85);

  out.clipPos = pu.viewProj * vec4<f32>(worldPos, 1.0);
  out.localUv = c;
  out.colorAlpha = vec4<f32>(select(sprayCol, rainCol, isRain), alpha);
  out.kind = p.sizeKind.y;
  return out;
}

struct ParticleFsOut {
  @location(0) color: vec4<f32>,
  @location(4) reactive: f32,
};

@fragment
fn fs_particles(fin: VsOut) -> ParticleFsOut {
  var out: ParticleFsOut;
  if (fin.kind > 0.5) {
    // Rain streak: crisp horizontal core, soft vertical ends
    let core = exp(-fin.localUv.x * fin.localUv.x * 7.0) * (1.0 - fin.localUv.y * fin.localUv.y);
    let a = clamp(core * fin.colorAlpha.a, 0.0, 1.0);
    out.color = vec4<f32>(fin.colorAlpha.rgb * a, a);
    out.reactive = clamp(a * 1.4, 0.0, 1.0);
    return out;
  }
  // Soft radial mist / tyre smoke puff
  let r2 = dot(fin.localUv, fin.localUv);
  if (r2 >= 1.0) {
    discard;
  }
  let puff = (1.0 - r2) * (1.0 - r2);
  let a = clamp(puff * fin.colorAlpha.a, 0.0, 0.65);
  out.color = vec4<f32>(fin.colorAlpha.rgb * a, a);
  out.reactive = clamp(a * 1.1, 0.0, 1.0);
  return out;
}
