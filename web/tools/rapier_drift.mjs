// How far does Rapier, as the web build drives it, take the car from where the core's own integrator would?
//
// Two copies of the same car run the same open-loop drive (settle, launch, brake, step steer, slalom, brake) on the same flat
// ground (rays answered analytically, so ground queries are identical). The ONLY difference is who integrates the chassis:
//   rapier     Rapier 0.x, configured exactly as web/src/physics/world.ts (400 Hz, setAdditionalMassProperties with the spec
//              inertia, no damping, gravity from the world, mass refreshed as fuel burns, forces/torques from the core)
//   reference  a line-by-line port of the core's RigidBody::integrate (core/src/sim.cpp): symplectic Euler for the linear part,
//              RK4 on Euler's equations in body axes, orientation by the mean body rate. The native core, the conformance logs
//              and the Unreal plugin's reference all mean this integrator.
// For scale it also runs:
//   euler      semi-implicit Euler with the gyroscopic term (the integrator of web/tools/check_core.mjs and the JS harness)
//   reference+1um  the reference again with the start nudged 1 micrometre sideways: how fast ANY tiny difference grows on this
//              drive. A gap no bigger than this is noise, not integrator error.
//   reference f32  the reference, its state rounded to 32-bit floats after every tick as Rapier stores it (rapier3d-compat is
//              single precision): how much of Rapier's gap is precision rather than the integration scheme.
//   reference (rerun)  the reference again, unchanged: must come out exactly 0 (proves each run is deterministic on its own).
// Each run gets its own WASM instance: the street surface is one shared grid per module (tyres lay rubber and marbles that later
// cars drive on, web/wasm/bridge.cpp g_street_evo), so runs in one module would feel each other's rubber.
//
//   node tools/rapier_drift.mjs [--car vela_gt] [--json]
//
// Not a pass/fail test: it measures. CI does not run it. Chaos (Unreal) cannot be measured here: same method, once UE runs.
import fs from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import createRsCore from '../src/physics/rs_core.js';

const arg = (name, d) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : d; };
const CAR = arg('car', 'vela_gt');
const DT = 1 / 400, G = 9.81;
await RAPIER.init();
const wasmBinary = fs.readFileSync(new URL('../src/physics/rs_core.wasm', import.meta.url));
const freshCore = () => createRsCore({ wasmBinary });
const carJson = fs.readFileSync(new URL(`../../data/cars/${CAR}.json`, import.meta.url), 'utf8');

// ---- quaternion helpers (x, y, z, w), three axes: X left, Y up, Z forward
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qconj = (q) => [-q[0], -q[1], -q[2], q[3]];
const qrot = (q, v) => { const r = qmul(qmul(q, [v[0], v[1], v[2], 0]), qconj(q)); return [r[0], r[1], r[2]]; };
const qnorm = (q) => { const n = Math.hypot(...q); return q.map((c) => c / n); };
const qaxis = (axis, ang) => { const n = Math.hypot(...axis), s = Math.sin(ang / 2) / n; return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(ang / 2)]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

/** One core car: state in, flat-ground contacts, inputs, step; returns force (gravity excluded), torque, mass. */
class CoreCar {
  constructor(M) {
    this.M = M;
    const p = M.stringToNewUTF8(carJson); this.id = M._rs_create(p); M._free(p);
    if (this.id < 0) throw new Error(M.UTF8ToString(M._rs_last_error()));
    this.ptr = M._rs_buffer(this.id);
    M._rs_info(this.id);
    const b = this.b;
    this.mass = b[0]; this.inertia = [b[1], b[2], b[3]]; this.cg = b[4]; this.asphalt = b[9];
  }
  get b() { return new Float64Array(this.M.HEAPF64.buffer, this.ptr, 496); }
  step(pos, q, v, w, input) {
    const M = this.M;
    let b = this.b;
    b.set([...pos, ...q, ...v, ...w], 0);
    M._rs_rays(this.id);
    b = this.b;
    for (let i = 0; i < 4; i++) {
      const fy = b[17 + 6 * i], ty = b[20 + 6 * i], o = 48 + 8 * i;
      if (fy > 0 && ty <= 0) {
        const t = fy / (fy - ty);
        b.set([1, b[16 + 6 * i] + (b[19 + 6 * i] - b[16 + 6 * i]) * t, 0, b[18 + 6 * i] + (b[21 + 6 * i] - b[18 + 6 * i]) * t, 0, 1, 0, this.asphalt], o);
      } else b.fill(0, o, o + 8);
    }
    // steer, throttle, brake, clutch, handbrake, shiftUp, shiftDown, device | abs, tc, esc, autoGearbox | directGear | slips, countersteer
    b.set([input.steer, input.throttle, input.brake, 0, 0, 0, 0, 0, 1, 1, 0, 1, -99, 0, 0, 0], 80);
    b[40] = 0; b[41] = 0; b[42] = 0; b[43] = 0; b[44] = -1;
    M._rs_step(this.id, DT);
    b = this.b;
    return { f: [b[96], b[97], b[98]], t: [b[99], b[100], b[101]], mass: b[274] > 0 ? b[274] : this.mass };
  }
}

/** The core's RigidBody::integrate, in three axes (inertia diagonal in body axes; gravity added to the force like Simulation::step). */
class Reference {
  constructor(M, nudge = 0, float32 = false) { this.car = new CoreCar(M); this.f32 = float32; this.pos = [nudge, this.car.cg, 0]; this.q = [0, 0, 0, 1]; this.v = [0, 0, 0]; this.w = [0, 0, 0]; }
  tick(input) {
    const { f, t, mass } = this.car.step(this.pos, this.q, this.v, this.w, input);
    const I = this.car.inertia;
    const F = [f[0], f[1] - mass * G, f[2]];
    this.v = add(this.v, F, DT / mass);
    const qi = qconj(this.q);
    const w0 = qrot(qi, this.w), tb = qrot(qi, t);
    const rate = (w) => { const g = cross(w, [I[0] * w[0], I[1] * w[1], I[2] * w[2]]); return [(tb[0] - g[0]) / I[0], (tb[1] - g[1]) / I[1], (tb[2] - g[2]) / I[2]]; };
    const k1 = rate(w0), k2 = rate(add(w0, k1, 0.5 * DT)), k3 = rate(add(w0, k2, 0.5 * DT)), k4 = rate(add(w0, k3, DT));
    const w1 = w0.map((c, i) => c + (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]) * (DT / 6));
    this.pos = add(this.pos, this.v, DT);
    const wm = w0.map((c, i) => (c + w1[i]) / 2), ang = Math.hypot(...wm) * DT;
    if (ang > 1e-12) this.q = qnorm(qmul(this.q, qaxis(wm, ang)));
    this.w = qrot(this.q, w1);
    if (this.f32) for (const a of [this.pos, this.q, this.v, this.w]) for (let i = 0; i < a.length; i++) a[i] = Math.fround(a[i]);
  }
}

/** Semi-implicit Euler with the gyroscopic term, world-frame rotation update (web/tools/check_core.mjs). */
class Euler {
  constructor(M) { this.car = new CoreCar(M); this.pos = [0, this.car.cg, 0]; this.q = [0, 0, 0, 1]; this.v = [0, 0, 0]; this.w = [0, 0, 0]; }
  tick(input) {
    const { f, t, mass } = this.car.step(this.pos, this.q, this.v, this.w, input);
    const I = this.car.inertia;
    this.v = add(this.v, [f[0], f[1] - mass * G, f[2]], DT / mass);
    const qi = qconj(this.q), wb = qrot(qi, this.w), tb = qrot(qi, t);
    const g = cross(wb, [I[0] * wb[0], I[1] * wb[1], I[2] * wb[2]]);
    const wb1 = [wb[0] + (tb[0] - g[0]) / I[0] * DT, wb[1] + (tb[1] - g[1]) / I[1] * DT, wb[2] + (tb[2] - g[2]) / I[2] * DT];
    this.w = qrot(this.q, wb1);
    this.pos = add(this.pos, this.v, DT);
    const ang = Math.hypot(...this.w) * DT;
    if (ang > 0) this.q = qnorm(qmul(qaxis(this.w, ang), this.q));
  }
}

/** Rapier as web/src/physics/world.ts sets it up (one body, no collider needed on analytic flat ground). */
class Rapier {
  constructor(M) {
    this.car = new CoreCar(M);
    this.world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    this.world.timestep = DT;
    const I = this.car.inertia;
    this.inertiaVec = { x: I[0], y: I[1], z: I[2] };
    this.body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0, this.car.cg, 0)
      .setAdditionalMassProperties(this.car.mass, { x: 0, y: 0, z: 0 }, this.inertiaVec, { x: 0, y: 0, z: 0, w: 1 })
      .setCcdEnabled(true).setCanSleep(false));
    this.appliedMass = this.car.mass;
  }
  get pos() { const p = this.body.translation(); return [p.x, p.y, p.z]; }
  get q() { const r = this.body.rotation(); return [r.x, r.y, r.z, r.w]; }
  get v() { const v = this.body.linvel(); return [v.x, v.y, v.z]; }
  get w() { const w = this.body.angvel(); return [w.x, w.y, w.z]; }
  tick(input) {
    const { f, t, mass } = this.car.step(this.pos, this.q, this.v, this.w, input);
    this.body.resetForces(false); this.body.resetTorques(false);
    this.body.addForce({ x: f[0], y: f[1], z: f[2] }, true);
    this.body.addTorque({ x: t[0], y: t[1], z: t[2] }, true);
    if (Math.abs(mass - this.appliedMass) > 0.25) {   // world.ts: refresh every 0.25 kg of burnt fuel
      this.body.setAdditionalMassProperties(mass, { x: 0, y: 0, z: 0 }, this.inertiaVec, { x: 0, y: 0, z: 0, w: 1 }, true);
      this.appliedMass = mass;
    }
    this.world.step();
  }
}

// ---- the drive: [seconds, input]; open loop, so every car gets exactly the same inputs at the same ticks
const DRIVE = [
  ['settle', 1.0, () => ({ steer: 0, throttle: 0, brake: 0 })],
  ['launch', 6.0, () => ({ steer: 0, throttle: 1, brake: 0 })],
  ['brake', 1.5, () => ({ steer: 0, throttle: 0, brake: 1 })],
  ['step steer', 3.0, () => ({ steer: 0.12, throttle: 0.35, brake: 0 })],
  ['slalom', 5.0, (t) => ({ steer: 0.18 * Math.sin(2 * Math.PI * 0.5 * t), throttle: 0.4, brake: 0 })],
  ['brake out', 2.5, () => ({ steer: 0, throttle: 0, brake: 1 })],
];

const yawOf = (q) => { const f = qrot(q, [0, 0, 1]); return Math.atan2(f[0], f[2]); };
function run(sim) {
  const log = [];
  let tick = 0;
  for (const [phase, secs, input] of DRIVE) {
    const n = Math.round(secs / DT);
    for (let k = 0; k < n; k++, tick++) {
      sim.tick(input(k * DT));
      if (tick % 4 === 0) {
        const w = sim.w, q = sim.q, v = sim.v;
        log.push({ phase, t: tick * DT, pos: sim.pos, yaw: yawOf(q), yawRate: w[1], speed: Math.hypot(v[0], v[2]), roll: qrot(q, [1, 0, 0])[1] });
      }
    }
  }
  return log;
}

const t0 = performance.now();
const runs = {
  reference: run(new Reference(await freshCore())), 'reference (rerun)': run(new Reference(await freshCore())),
  rapier: run(new Rapier(await freshCore())), 'reference f32': run(new Reference(await freshCore(), 0, true)), euler: run(new Euler(await freshCore())), 'reference+1um': run(new Reference(await freshCore(), 1e-6)),
};
const ms = performance.now() - t0;

function compare(a, b) {
  const byPhase = {};
  let maxPos = 0, maxYawRate = 0, maxSpeed = 0, maxYawDeg = 0;
  for (let i = 0; i < a.length; i++) {
    const p = Math.hypot(a[i].pos[0] - b[i].pos[0], a[i].pos[2] - b[i].pos[2]);
    let dy = Math.abs(a[i].yaw - b[i].yaw); if (dy > Math.PI) dy = 2 * Math.PI - dy;
    maxPos = Math.max(maxPos, p); maxYawRate = Math.max(maxYawRate, Math.abs(a[i].yawRate - b[i].yawRate));
    maxSpeed = Math.max(maxSpeed, Math.abs(a[i].speed - b[i].speed)); maxYawDeg = Math.max(maxYawDeg, dy * 180 / Math.PI);
    byPhase[a[i].phase] = { posM: p, yawDeg: dy * 180 / Math.PI, speedKmh: Math.abs(a[i].speed - b[i].speed) * 3.6 };
  }
  return { maxPosM: maxPos, maxYawDeg, maxYawRateDegS: maxYawRate * 180 / Math.PI, maxSpeedKmh: maxSpeed * 3.6, endOfPhase: byPhase };
}

const ref = runs.reference, end = ref[ref.length - 1];
const result = {
  car: CAR, seconds: end.t, distanceM: ref.reduce((s, r, i) => i ? s + Math.hypot(r.pos[0] - ref[i - 1].pos[0], r.pos[2] - ref[i - 1].pos[2]) : 0, 0),
  peakSpeedKmh: Math.max(...ref.map((r) => r.speed)) * 3.6,
  vsReference: { 'reference (rerun)': compare(ref, runs['reference (rerun)']), rapier: compare(ref, runs.rapier), 'reference f32': compare(ref, runs['reference f32']), euler: compare(ref, runs.euler), 'reference+1um': compare(ref, runs['reference+1um']) },
  runtimeMs: Math.round(ms),
};

if (process.argv.includes('--json')) { console.log(JSON.stringify(result, null, 2)); process.exit(0); }
const f = (x, d = 3) => x < 10 ** -d && x > 0 ? x.toExponential(1) : x.toFixed(d);
console.log(`${CAR}: ${result.seconds.toFixed(1)} s open-loop drive, ${result.distanceM.toFixed(0)} m, peak ${result.peakSpeedKmh.toFixed(0)} km/h (reference integrator)`);
console.log('gap to the core\'s own integrator (max over the drive):');
console.log('  integrator       position m   heading deg   yaw rate deg/s   speed km/h');
for (const [name, c] of Object.entries(result.vsReference)) {
  console.log(`  ${name.padEnd(15)}  ${f(c.maxPosM).padStart(10)}   ${f(c.maxYawDeg).padStart(11)}   ${f(c.maxYawRateDegS).padStart(14)}   ${f(c.maxSpeedKmh).padStart(10)}`);
}
console.log('\nposition gap at the end of each phase, m:');
console.log('  ' + ['integrator'.padEnd(15), ...DRIVE.map(([p]) => p.padStart(11))].join(' '));
for (const [name, c] of Object.entries(result.vsReference)) console.log('  ' + [name.padEnd(15), ...DRIVE.map(([p]) => f(c.endOfPhase[p].posM).padStart(11))].join(' '));
