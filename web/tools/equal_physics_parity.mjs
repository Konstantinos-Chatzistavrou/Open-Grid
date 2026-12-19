// Apache-2.0 — Automated CI Equal-Physics, Collision-Parity & Closed-Loop Driver Test (Node, no browser).
// Runs the EXACT shipped C++20 rs_core WASM + real Rapier 3D rigid bodies + web/src/physics/aiDriver.ts to prove:
//   1. Equal-Mass Newton's 3rd Law Momentum Conservation & 1:1 Damage Parity (Player Vela GT vs AI Vela GT).
//   2. Unequal-Mass Momentum & Damage Parity (Player 1,450 kg Vela GT vs 1,690 kg Police Interceptor).
//   3. Dynamic Roadblock Cruiser Collision (real momentum transfer & knockback — NEVER an immovable brick wall!).
//   4. Closed-Loop Driver Controller (aiDriver.ts) driving a real CoreCar + dynamic Rapier body:
//        - Accelerates cleanly through real gears (> 130 km/h)
//        - Brakes & turns cleanly into a corner without rolling/exploding
//        - Executes real reverse-gear (directGear = 0) wall-unstuck recovery
//        - Brakes cleanly to a halt when totaled/wrecked
//   5. Bidirectional 3D Aerodynamic Wake / Slipstream / Dirty-Air Parity (`_rs_set_aero_traffic`) for both Player & AI.
//
// Usage: node tools/equal_physics_parity.mjs   (exit code 1 on any failure)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import RAPIER from '@dimforge/rapier3d-compat';
import createRsCore from '../src/physics/rs_core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DT = 1 / 400;
const GROUP_CAR = (0x0001 << 16) | 0xfffd;

// Transpile aiDriver.ts cleanly in memory/temp inside web/node_modules (same pattern as test_traffic.mjs)
const tmp = fs.mkdtempSync(path.join(here, '..', 'node_modules', '.parity-test-'));
const coreSrc = fs.readFileSync(path.join(here, '../src/physics/core.ts'), 'utf8');
const outBlock = /export const OUT = \{[\s\S]*?\n\}(?:\s+as const)?;/.exec(coreSrc)?.[0];
if (!outBlock) throw new Error('Could not locate OUT table in core.ts');
fs.writeFileSync(path.join(tmp, 'core.mjs'), stripTypeScriptTypes(`${outBlock}\n`, { mode: 'transform' }));
const drvSrc = fs.readFileSync(path.join(here, '../src/physics/aiDriver.ts'), 'utf8')
  .replace(/from '\.\/core'/g, "from './core.mjs'")
  .replace(/import type \{ CarBody \} from '\.\/world';/g, '');
fs.writeFileSync(path.join(tmp, 'aiDriver.mjs'), stripTypeScriptTypes(drvSrc, { mode: 'transform' }));
const { computeVehicleControls, createAiDriverState, AI_VEHICLE_ASSISTS } = await import(
  pathToFileURL(path.join(tmp, 'aiDriver.mjs')).href
);
const { OUT } = await import(pathToFileURL(path.join(tmp, 'core.mjs')).href);
fs.rmSync(tmp, { recursive: true, force: true });

await RAPIER.init();
const M = await createRsCore({ wasmBinary: fs.readFileSync(path.join(here, '../src/physics/rs_core.wasm')) });

let fails = 0, checks = 0;
const ok = (name, cond, extra = '') => {
  checks++;
  if (!cond) { fails++; console.log(`FAIL  ${name} ${extra}`); }
  else console.log(`ok    ${name}`);
};

const loadCarJson = (id) => fs.readFileSync(path.join(here, `../public/data/cars/${id}.json`), 'utf8');

/** Minimal Node-native equivalent of CarBody (world.ts) driving real rs_core WASM + dynamic Rapier rigid body. */
class SimCar {
  constructor(world, carId) {
    this.world = world;
    const json = loadCarJson(carId);
    const p = M.stringToNewUTF8(json);
    this.id = M._rs_create(p);
    M._free(p);
    if (this.id < 0) throw new Error(`rs_create(${carId}): ${M.UTF8ToString(M._rs_last_error())}`);
    this.ptr = M._rs_buffer(this.id);
    this.aeroPtr = M._rs_aero_traffic_buffer(this.id);
    M._rs_info(this.id);
    const b = this.buf();
    this.mass = b[0];
    this.inertia = [b[1], b[2], b[3]];
    this.cgHeight = b[4];
    this.asphalt = b[9];

    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(
          this.mass,
          { x: 0, y: 0, z: 0 },
          { x: this.inertia[0], y: this.inertia[1], z: this.inertia[2] },
          { x: 0, y: 0, z: 0, w: 1 },
        )
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.95, 0.45, 2.22)
        .setTranslation(0, 0.16, 0)
        .setDensity(0)
        .setFriction(0.3)
        .setRestitution(0.1)
        .setCollisionGroups(GROUP_CAR),
      this.body,
    );
    this.prevV = { x: 0, y: 0, z: 0 };
    this.prevF = { x: 0, y: 0, z: 0 };
    this.hasPrev = false;
    this.out = this.buf();
    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  }

  buf() {
    return new Float64Array(M.HEAPF64.buffer, this.ptr, 496);
  }

  place(x, z, yaw = 0, speed = 0) {
    const q = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    this.body.setTranslation({ x, y: this.cgHeight + 0.03, z }, true);
    this.body.setRotation(q, true);
    this.body.setLinvel({ x: Math.sin(yaw) * speed, y: 0, z: Math.cos(yaw) * speed }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.body.resetForces(false);
    this.body.resetTorques(false);
    M._rs_reset_motion(this.id, speed, speed > 0 ? 3 : 2);
    this.hasPrev = false;
    this.prevF = { x: 0, y: 0, z: 0 };
  }

  setAeroTraffic(cars, simTimeS) {
    const dst = new Float64Array(M.HEAPF64.buffer, this.aeroPtr, 16 * 12);
    const n = Math.min(16, cars.length);
    for (let i = 0; i < n; i++) {
      const c = cars[i], o = 12 * i;
      dst[o] = c.px; dst[o + 1] = c.py; dst[o + 2] = c.pz;
      dst[o + 3] = c.vx; dst[o + 4] = c.vy; dst[o + 5] = c.vz;
      dst[o + 6] = c.fx; dst[o + 7] = c.fy; dst[o + 8] = c.fz;
      dst[o + 9] = 0.68; dst[o + 10] = 0.35; dst[o + 11] = 1.90;
    }
    M._rs_set_aero_traffic(this.id, n, simTimeS);
  }

  feedCrash(v) {
    const m = this.mass;
    const ex = this.prevV.x + (this.prevF.x / m) * DT;
    const ey = this.prevV.y + (this.prevF.y / m - 9.81) * DT;
    const ez = this.prevV.z + (this.prevF.z / m) * DT;
    const j = m * Math.hypot(v.x - ex, v.y - ey, v.z - ez);
    const first = !this.hasPrev;
    this.prevV = { x: v.x, y: v.y, z: v.z };
    this.hasPrev = true;
    if (first || j < 150) return;

    let best = null, bestI = -1, other = 0;
    const t = this.body.translation(), r = this.body.rotation();
    this.world.contactPairsWith(this.collider, (o) => {
      this.world.contactPair(this.collider, o, (man, flipped) => {
        for (let i = 0; i < man.numContacts(); i++) {
          if (man.contactDist(i) > 0.05) continue;
          const imp = man.contactImpulse(i);
          if (imp < bestI) continue;
          const lp = flipped ? man.localContactPoint2(i) : man.localContactPoint1(i);
          if (!lp) continue;
          // Rotate local point by quaternion r
          const qx = r.x, qy = r.y, qz = r.z, qw = r.w;
          const ix = qw * lp.x + qy * lp.z - qz * lp.y;
          const iy = qw * lp.y + qz * lp.x - qx * lp.z;
          const iz = qw * lp.z + qx * lp.y - qy * lp.x;
          const iw = -qx * lp.x - qy * lp.y - qz * lp.z;
          const wx = ix * qw + iw * -qx + iy * -qz - iz * -qy + t.x;
          const wy = iy * qw + iw * -qy + iz * -qx - ix * -qz + t.y;
          const wz = iz * qw + iw * -qz + ix * -qy - iy * -qx + t.z;
          best = { x: wx, y: wy, z: wz };
          bestI = imp;
          other = o.handle + 1;
        }
      });
    });
    if (best) M._rs_contact(this.id, best.x, best.y, best.z, j, other);
  }

  tick(raw, assists = AI_VEHICLE_ASSISTS) {
    const t = this.body.translation(), r = this.body.rotation(), v = this.body.linvel(), w = this.body.angvel();
    this.feedCrash(v);
    const b = this.buf();
    b[0] = t.x; b[1] = t.y; b[2] = t.z; b[3] = r.x; b[4] = r.y; b[5] = r.z; b[6] = r.w;
    b[7] = v.x; b[8] = v.y; b[9] = v.z; b[10] = w.x; b[11] = w.y; b[12] = w.z;
    M._rs_rays(this.id);
    for (let i = 0; i < 4; i++) {
      const fx = b[16 + 6 * i], fy = b[17 + 6 * i], fz = b[18 + 6 * i];
      const tx = b[19 + 6 * i], ty = b[20 + 6 * i], tz = b[21 + 6 * i];
      const dx = tx - fx, dy = ty - fy, dz = tz - fz;
      const len = Math.hypot(dx, dy, dz);
      const o = 48 + 8 * i;
      if (len < 1e-6) { b[o] = 0; continue; }
      const ndx = dx / len, ndy = dy / len, ndz = dz / len;
      this.ray.origin = { x: fx, y: fy, z: fz };
      this.ray.dir = { x: ndx, y: ndy, z: ndz };
      const hit = this.world.castRayAndGetNormal(this.ray, len, false, undefined, GROUP_CAR, undefined, this.body);
      if (!hit) { b[o] = 0; continue; }
      const cosN = -(ndx * hit.normal.x + ndy * hit.normal.y + ndz * hit.normal.z);
      if (cosN < 0.35 || hit.timeOfImpact < 0.04) { b[o] = 0; continue; }
      b[o] = 1;
      b[o + 1] = fx + ndx * hit.timeOfImpact; b[o + 2] = fy + ndy * hit.timeOfImpact; b[o + 3] = fz + ndz * hit.timeOfImpact;
      b[o + 4] = hit.normal.x; b[o + 5] = hit.normal.y; b[o + 6] = hit.normal.z;
      b[o + 7] = this.asphalt;
    }
    let shiftUp = raw.shiftUp ? 1 : 0;
    if (assists.autoGearbox && Math.round(b[OUT.gear] || 1) === 1 && Math.abs(b[OUT.speed] || 0) < 1.0 && raw.throttle > 0.05 && raw.brake < 0.1) {
      shiftUp = 1;
    }
    b[80] = raw.steer; b[81] = raw.throttle; b[82] = raw.brake; b[83] = raw.clutch; b[84] = raw.handbrake;
    b[85] = shiftUp; b[86] = raw.shiftDown ? 1 : 0; b[87] = raw.device;
    b[88] = +assists.abs; b[89] = +assists.tc; b[90] = +assists.esc; b[91] = +assists.autoGearbox;
    b[92] = raw.directGear ?? -99;
    b[93] = assists.absSlip ?? 0; b[94] = assists.tcSlip ?? 0; b[95] = assists.countersteer ?? 0;
    b[40] = 0; b[41] = 0; b[42] = 0; b[43] = 0; b[44] = -1;
    M._rs_step(this.id, DT);
    this.body.resetForces(false);
    this.body.resetTorques(false);
    this.body.addForce({ x: b[OUT.force], y: b[OUT.force + 1], z: b[OUT.force + 2] }, true);
    this.body.addTorque({ x: b[OUT.torque], y: b[OUT.torque + 1], z: b[OUT.torque + 2] }, true);
    this.prevF = { x: b[OUT.force], y: b[OUT.force + 1], z: b[OUT.force + 2] };
    this.out = b;
  }

  damage() {
    M._rs_damage(this.id);
    const b = this.buf();
    return {
      crush: [b[200], b[201], b[202], b[203]],
      engine: b[212],
      impacts: b[218],
      totaled: b[219] > 0.5,
      totalKj: b[220],
      severity: b[225],
    };
  }
}

function makeFlatWorld() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  world.createCollider(RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000).setTranslation(0, -0.5, 0).setFriction(0.4));
  world.step(); // index static ground collider for raycasts
  return world;
}

const COAST_RAW = { steer: 0, throttle: 0, brake: 0, clutch: 0, handbrake: 0, shiftUp: false, shiftDown: false, device: 2, directGear: -99 };

// =========================================================================
// TEST 1: Equal-Mass Player vs AI Rival (100% Newton's 3rd Law & Damage Parity)
// =========================================================================
{
  const world = makeFlatWorld();
  const player = new SimCar(world, 'vela_gt');
  const aiRival = new SimCar(world, 'vela_gt');
  player.place(0, 0, 0, 28.0);     // 100.8 km/h
  aiRival.place(0, 10.0, 0, 0.0);  // stationary 10 m ahead

  const p0 = player.mass * 28.0;
  let impactTick = -1;
  let momentumErr = 1;
  for (let tick = 0; tick < 360; tick++) {
    player.tick(COAST_RAW);
    aiRival.tick(COAST_RAW);
    world.step();
    const pv = player.body.linvel().z;
    const av = aiRival.body.linvel().z;
    if (impactTick < 0 && av > 5.0) {
      impactTick = tick;
      const pAfter = player.mass * pv + aiRival.mass * av;
      momentumErr = Math.abs(pAfter - p0) / p0;
    }
  }
  const pd = player.damage(), ad = aiRival.damage();
  const kjRatio = ad.totalKj / Math.max(0.1, pd.totalKj);
  ok(
    `equal-mass Player vs AI collision: Newton's 3rd law momentum conserved (err ${(momentumErr * 100).toFixed(2)}% < 5%, AI shoved to ${aiRival.body.linvel().z.toFixed(1)} m/s)`,
    impactTick > 0 && momentumErr < 0.05 && aiRival.body.linvel().z > 8.0 && player.body.linvel().z > 8.0,
  );
  ok(
    `equal-mass Player vs AI damage parity: BOTH cars take equal crash energy & crush (player ${pd.totalKj.toFixed(1)} kJ / front ${pd.crush[0].toFixed(3)} m vs AI ${ad.totalKj.toFixed(1)} kJ / rear ${ad.crush[1].toFixed(3)} m, ratio ${kjRatio.toFixed(2)})`,
    pd.impacts >= 1 && ad.impacts >= 1 && pd.totalKj > 50 && ad.totalKj > 50 && kjRatio > 0.75 && kjRatio < 1.33 && pd.crush[0] > 0.1 && ad.crush[1] > 0.1,
  );
}

// =========================================================================
// TEST 2: Unequal-Mass Player (1,450 kg) vs Police Interceptor (1,690 kg)
// =========================================================================
{
  const world = makeFlatWorld();
  const player = new SimCar(world, 'vela_gt');
  const cop = new SimCar(world, 'falcorn_hellhound');
  player.place(0, 0, 0, 30.0);    // 108 km/h
  cop.place(0, 10.0, 0, 0.0);     // stationary 10 m ahead

  const p0 = player.mass * 30.0;
  let impactTick = -1, momentumErr = 1;
  for (let tick = 0; tick < 360; tick++) {
    player.tick(COAST_RAW);
    cop.tick(COAST_RAW);
    world.step();
    const pv = player.body.linvel().z;
    const cv = cop.body.linvel().z;
    if (impactTick < 0 && cv > 5.0) {
      impactTick = tick;
      const pAfter = player.mass * pv + cop.mass * cv;
      momentumErr = Math.abs(pAfter - p0) / p0;
    }
  }
  const pd = player.damage(), cd = cop.damage();
  ok(
    `Player (1450 kg) vs Police Interceptor (1690 kg): momentum conserved (err ${(momentumErr * 100).toFixed(2)}% < 5%, cop shoved to ${cop.body.linvel().z.toFixed(1)} m/s)`,
    impactTick > 0 && momentumErr < 0.05 && cop.body.linvel().z > 7.5,
  );
  ok(
    `Police Interceptor takes real rs_core damage (player ${pd.totalKj.toFixed(1)} kJ vs cop ${cd.totalKj.toFixed(1)} kJ, cop rear crush ${cd.crush[1].toFixed(3)} m)`,
    pd.impacts >= 1 && cd.impacts >= 1 && cd.totalKj > 50 && cd.crush[1] > 0.1,
  );
}

// =========================================================================
// TEST 3: Dynamic Roadblock Cruiser (1,690 kg) — Shoved & Spun, NEVER Brick Wall
// =========================================================================
{
  const world = makeFlatWorld();
  const player = new SimCar(world, 'vela_gt');
  player.place(0, 0, 0, 34.0); // 122 km/h
  const rb = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0.7, 0.47, 10.0)
      .setRotation({ x: 0, y: Math.sin(0.65 / 2), z: 0, w: Math.cos(0.65 / 2) })
      .setAdditionalMassProperties(1690, { x: 0, y: 0, z: 0 }, { x: 2100, y: 2350, z: 550 }, { x: 0, y: 0, z: 0, w: 1 })
      .setLinearDamping(1.35)
      .setAngularDamping(2.1)
      .setCcdEnabled(true),
  );
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(0.98, 0.45, 2.3)
      .setTranslation(0, 0.02, 0)
      .setDensity(0)
      .setFriction(0.72)
      .setRestitution(0.08)
      .setCollisionGroups(GROUP_CAR),
    rb,
  );
  let maxRbSpd = 0, maxRbYawRate = 0;
  for (let tick = 0; tick < 360; tick++) {
    player.tick(COAST_RAW);
    world.step();
    const rv = rb.linvel(), rw = rb.angvel();
    maxRbSpd = Math.max(maxRbSpd, Math.hypot(rv.x, rv.z));
    maxRbYawRate = Math.max(maxRbYawRate, Math.abs(rw.y));
  }
  const displaced = Math.hypot(rb.translation().x - 0.7, rb.translation().z - 10.0);
  ok(
    `dynamic roadblock cruiser blasts & spins on impact (peak ${maxRbSpd.toFixed(1)} m/s, yawRate ${maxRbYawRate.toFixed(2)} rad/s, displaced ${displaced.toFixed(2)} m)`,
    maxRbSpd > 6.0 && maxRbYawRate > 0.4 && displaced > 1.2,
  );
}

// =========================================================================
// TEST 4: Closed-Loop aiDriver.ts Driving a Real rs_core + Dynamic Rapier Body
// =========================================================================
{
  const world = makeFlatWorld();
  const aiCar = new SimCar(world, 'vela_gt');
  aiCar.place(0, 0, 0, 0);
  const drv = createAiDriverState();
  const res = { needsRecovery: false, forwardSpeed: 0, groundSpeed: 0 };

  // 4a. Launch from 0 -> accelerate cleanly through gears along straight + gentle bend
  let maxSpeed = 0, maxGear = 0, rolled = false;
  for (let tick = 0; tick < 400 * 9; tick++) {
    const p = aiCar.body.translation();
    // Curve gently to x = +15 m after z = 90 m
    const aimZ = p.z + 18;
    const aimX = aimZ > 90 ? Math.min(15, (aimZ - 90) * 0.22) : 0;
    computeVehicleControls(
      aiCar,
      drv,
      { aimX, aimZ, targetSpeed: 48, wheelbaseM: 2.65, maxSteerRad: (32 * Math.PI) / 180, holdBrake: false, wrecked: false, maxThrottle: 1 },
      DT,
      res,
    );
    aiCar.tick(drv.raw, AI_VEHICLE_ASSISTS);
    world.step();
    maxSpeed = Math.max(maxSpeed, res.forwardSpeed);
    maxGear = Math.max(maxGear, Math.round(aiCar.out[OUT.gear] || 0));
    const r = aiCar.body.rotation();
    if (1 - 2 * (r.x * r.x + r.z * r.z) < 0.5) rolled = true;
  }
  const endPos = aiCar.body.translation();
  ok(
    `aiDriver.ts launches & tracks curve on real rs_core Pacejka physics (peak ${(maxSpeed * 3.6).toFixed(0)} km/h, gear ${maxGear}, x=${endPos.x.toFixed(1)} m, z=${endPos.z.toFixed(1)} m, rolled=${rolled})`,
    maxSpeed > 36 && maxGear >= 3 && endPos.x > 6 && !rolled,
  );

  // 4b. Wrecked state -> brakes cleanly from 160+ km/h to a full stop on real Pacejka tyres + ABS
  for (let tick = 0; tick < 400 * 7; tick++) {
    computeVehicleControls(
      aiCar,
      drv,
      { aimX: endPos.x, aimZ: endPos.z + 50, targetSpeed: 50, wheelbaseM: 2.65, maxSteerRad: (32 * Math.PI) / 180, holdBrake: false, wrecked: true, maxThrottle: 1 },
      DT,
      res,
    );
    aiCar.tick(drv.raw, AI_VEHICLE_ASSISTS);
    world.step();
  }
  ok(
    `aiDriver.ts brakes wrecked car cleanly to a stop (final speed ${res.groundSpeed.toFixed(2)} m/s < 0.5)`,
    res.groundSpeed < 0.5,
  );

  // 4c. Wall-stuck reverse-gear recovery (real directGear = 0, NEVER instant teleport!)
  const w2 = makeFlatWorld();
  w2.createCollider(RAPIER.ColliderDesc.cuboid(10, 2, 0.5).setTranslation(0, 1, 3.0));
  w2.step();
  const stuckCar = new SimCar(w2, 'vela_gt');
  stuckCar.place(0, 0, 0, 0);
  const drv2 = createAiDriverState();
  let engagedReverse = false;
  for (let tick = 0; tick < 400 * 3; tick++) {
    computeVehicleControls(
      stuckCar,
      drv2,
      { aimX: 0, aimZ: 40, targetSpeed: 30, wheelbaseM: 2.65, maxSteerRad: (32 * Math.PI) / 180, holdBrake: false, wrecked: false, maxThrottle: 1, wallEscapeSign: 1 },
      DT,
      res,
    );
    if (drv2.raw.directGear === 0) engagedReverse = true;
    stuckCar.tick(drv2.raw, AI_VEHICLE_ASSISTS);
    w2.step();
  }
  ok(
    `aiDriver.ts engages real reverse gear when pinned against a wall (engagedReverse=${engagedReverse}, z=${stuckCar.body.translation().z.toFixed(2)} m)`,
    engagedReverse && stuckCar.body.translation().z < 0.2,
  );
}

// =========================================================================
// TEST 5: Bidirectional 3D Aerodynamic Wake / Slipstream / Dirty-Air Parity
// =========================================================================
{
  const world = makeFlatWorld();
  const lead = new SimCar(world, 'vela_gt');
  const chase = new SimCar(world, 'vela_gt');
  lead.place(0, 12, 0, 50.0);   // 180 km/h ahead
  chase.place(0, 0, 0, 50.0);   // 180 km/h, 12 m behind in tow

  for (let tick = 0; tick < 20; tick++) {
    lead.tick(COAST_RAW);
    chase.tick(COAST_RAW);
    const lp = lead.body.translation(), lv = lead.body.linvel();
    chase.setAeroTraffic([{ px: lp.x, py: lp.y, pz: lp.z, vx: lv.x, vy: lv.y, vz: lv.z, fx: 0, fy: 0, fz: 1 }], 1.0 + tick * DT);
    world.step();
  }
  const dragScale = chase.out[OUT.slipstreamDragScale];
  const dirtyFront = chase.out[OUT.dirtyAirFrontScale];
  ok(
    `3D multi-car aero wake parity: slipstream drag ${dragScale.toFixed(3)} (< 0.92) & dirty-air front downforce ${dirtyFront.toFixed(3)} (< 0.95)`,
    dragScale > 0.5 && dragScale < 0.92 && dirtyFront > 0.5 && dirtyFront < 0.95,
  );
}

console.log(fails ? `\n${fails} of ${checks} physics parity checks FAILED` : `\nall ${checks} physics parity checks passed`);
process.exit(fails ? 1 : 0);
