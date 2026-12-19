// Apache-2.0 — Shared closed-loop vehicle driver controller for real C++20 rs_core + Rapier CarBody vehicles.
// Used by BOTH AI Race Rivals (ai.ts) and Police Interceptors (cops.ts) so every vehicle drives through
// the EXACT same RawInput pedals, steering rack, Pacejka tyres, 4-wheel suspension, drivetrain, aero,
// and C++20 rs::DamageModel as the player car — zero kinematic rails, zero teleporting, zero unequal physics.
import { OUT, type AssistToggles, type RawInput } from './core';
import type { CarBody } from './world';

/** Assists used by AI drivers & police officers (same real ABS / TC / ESC / auto-gearbox / countersteer available to the player). */
export const AI_VEHICLE_ASSISTS: AssistToggles = {
  abs: true,
  tc: true,
  esc: true,
  autoGearbox: true,
  absSlip: 0.14,
  tcSlip: 0.16,
  countersteer: 0.55,
  steeringAssist: 0,
  brakingAssist: 0,
  autoClutch: 'perfect',
};

/** Scratch state per dynamic AI / police driver (zero per-tick allocations). */
export interface AiDriverState {
  steerSmoothed: number;
  stuckTimer: number;
  reverseTimer: number;
  reverseSteer: number;
  flippedTimer: number;
  raw: RawInput;
}

export function createAiDriverState(): AiDriverState {
  return {
    steerSmoothed: 0,
    stuckTimer: 0,
    reverseTimer: 0,
    reverseSteer: 1,
    flippedTimer: 0,
    raw: {
      steer: 0,
      throttle: 0,
      brake: 0,
      clutch: 0,
      handbrake: 0,
      shiftUp: false,
      shiftDown: false,
      device: 2, // Wheel mode: 1:1 physical steering rack angle, no keyboard ramp lag
      directGear: -99,
    },
  };
}

export function resetAiDriverState(s: AiDriverState) {
  s.steerSmoothed = 0;
  s.stuckTimer = 0;
  s.reverseTimer = 0;
  s.reverseSteer = 1;
  s.flippedTimer = 0;
  s.raw.steer = 0;
  s.raw.throttle = 0;
  s.raw.brake = 0;
  s.raw.clutch = 0;
  s.raw.handbrake = 0;
  s.raw.shiftUp = false;
  s.raw.shiftDown = false;
  s.raw.directGear = -99;
}

export interface DriverTarget {
  /** World-space lookahead aim point (three.js x, z). */
  aimX: number;
  aimZ: number;
  /** Desired forward speed along the road (m/s). */
  targetSpeed: number;
  /** Wheelbase (m) of this car's physics config (default 2.65 m). */
  wheelbaseM: number;
  /** Max front steering lock (rad) of this car's physics config (default 32 deg). */
  maxSteerRad: number;
  /** True while held on starting grid or parked (applies brakes + handbrake cleanly). */
  holdBrake: boolean;
  /** True when rs_core reports totaled/wrecked (brakes to a smoking halt, never drives on). */
  wrecked: boolean;
  /** Optional throttle ceiling 0..1 (scales driver aggression / difficulty honestly without cheating physics). */
  maxThrottle?: number;
  /** Optional reverse steering bias (+1 left / -1 right) away from nearest road wall. */
  wallEscapeSign?: number;
}

export interface DriverControlResult {
  /** True only when the car has been completely wedged or rolled upside-down for > 4.5 s and needs a gentle upright recovery. */
  needsRecovery: boolean;
  /** Current signed forward speed along the car's heading (m/s). */
  forwardSpeed: number;
  /** Current total horizontal speed (m/s). */
  groundSpeed: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Pure-pursuit + yaw-rate/sideslip stabilized closed-loop vehicle driver for a real dynamic CarBody.
 * Writes `state.raw` in place (zero heap allocations).
 */
export function computeVehicleControls(
  carBody: CarBody,
  state: AiDriverState,
  target: DriverTarget,
  dt: number,
  outRes: DriverControlResult,
): DriverControlResult {
  const r = carBody.body.rotation();
  const p = carBody.body.translation();
  const lv = carBody.body.linvel();
  const av = carBody.body.angvel();

  // Body axes in world space from quaternion (X = left, Y = up, Z = forward)
  const xx = r.x * r.x, yy = r.y * r.y, zz = r.z * r.z;
  const xy = r.x * r.y, xz = r.x * r.z, yz = r.y * r.z;
  const wx = r.w * r.x, wy = r.w * r.y, wz = r.w * r.z;

  const leftX = 1 - 2 * (yy + zz);
  const leftZ = 2 * (xz - wy);
  const upY = 1 - 2 * (xx + zz);
  const fwdX = 2 * (xz + wy);
  const fwdZ = 1 - 2 * (xx + yy);

  const fwdLen = Math.hypot(fwdX, fwdZ) || 1;
  const fx = fwdX / fwdLen;
  const fz = fwdZ / fwdLen;
  const leftLen = Math.hypot(leftX, leftZ) || 1;
  const lx = leftX / leftLen;
  const lz = leftZ / leftLen;

  const fwdSpeed = lv.x * fx + lv.z * fz;
  const latLeftSpeed = lv.x * lx + lv.z * lz;
  const groundSpeed = Math.hypot(lv.x, lv.z);
  const yawRate = av.y; // +Y = turning left
  const sideslip = groundSpeed > 2.0 ? Math.atan2(latLeftSpeed, Math.max(1.0, Math.abs(fwdSpeed))) : 0;

  outRes.forwardSpeed = fwdSpeed;
  outRes.groundSpeed = groundSpeed;
  outRes.needsRecovery = false;

  const raw = state.raw;
  raw.shiftUp = false;
  raw.shiftDown = false;
  raw.clutch = 0;
  raw.directGear = -99;

  // Held on grid / parked: apply full service brake + handbrake on live 4-wheel suspension
  if (target.holdBrake) {
    raw.steer = 0;
    raw.throttle = 0;
    raw.brake = 0.85;
    raw.handbrake = 1;
    state.steerSmoothed = 0;
    state.stuckTimer = 0;
    state.reverseTimer = 0;
    state.flippedTimer = 0;
    return outRes;
  }

  // Wrecked / totaled: real brakes + handbrake so the damaged car physically skids & stops with real momentum
  if (target.wrecked) {
    raw.steer = state.steerSmoothed * Math.exp(-3 * dt);
    state.steerSmoothed = raw.steer;
    raw.throttle = 0;
    raw.brake = groundSpeed > 0.4 ? 0.9 : 0.6;
    raw.handbrake = groundSpeed > 0.4 ? 0.75 : 1.0;
    state.stuckTimer = 0;
    state.reverseTimer = 0;
    state.flippedTimer = 0;
    return outRes;
  }

  // Flipped / rolled check (only triggers gentle uprighting if upside-down > 2.5 s)
  if (upY < 0.35) {
    state.flippedTimer += dt;
    raw.steer = 0;
    raw.throttle = 0;
    raw.brake = 0.8;
    raw.handbrake = 0.5;
    if (state.flippedTimer > 2.5) {
      outRes.needsRecovery = true;
      state.flippedTimer = 0;
      state.stuckTimer = 0;
      state.reverseTimer = 0;
    }
    return outRes;
  }
  state.flippedTimer = Math.max(0, state.flippedTimer - dt * 2);

  // Realistic stuck detection -> real 3-point reverse-gear wall recovery (never instant teleporting!)
  const wantsToMove = target.targetSpeed > 3.5;
  if (wantsToMove && groundSpeed < 1.5 && state.reverseTimer <= 0) {
    state.stuckTimer += dt;
    if (state.stuckTimer > 1.35) {
      state.reverseTimer = 1.45;
      state.reverseSteer = target.wallEscapeSign ?? (Math.random() < 0.5 ? 1 : -1);
      state.stuckTimer = 0;
    }
  } else if (groundSpeed >= 2.2) {
    state.stuckTimer = Math.max(0, state.stuckTimer - dt * 2.5);
  }

  if (state.reverseTimer > 0) {
    state.reverseTimer -= dt;
    // Engage real reverse gear (directGear = 0 = Reverse in rs_core Controls)
    raw.directGear = 0;
    raw.handbrake = 0;
    if (fwdSpeed > 0.4) {
      raw.throttle = 0;
      raw.brake = 0.9;
      raw.steer = 0;
    } else {
      raw.throttle = 0.55;
      raw.brake = 0;
      // Steer opposite while backing up so the nose swings cleanly back onto the road
      raw.steer = clamp(-state.reverseSteer * 0.75, -1, 1);
    }
    state.steerSmoothed = raw.steer;
    if (state.reverseTimer <= 0) {
      raw.directGear = 2; // shift cleanly back to 1st gear
    }
    return outRes;
  }

  // If still severely wedged after repeated reverse attempts, allow gentle upright/lane rescue
  if (wantsToMove && groundSpeed < 0.5) {
    state.stuckTimer += dt * 0.5;
    if (state.stuckTimer > 5.0) {
      outRes.needsRecovery = true;
      state.stuckTimer = 0;
      return outRes;
    }
  }

  // ---- Pure Pursuit steering to world lookahead aim point ----
  const dx = target.aimX - p.x;
  const dz = target.aimZ - p.z;
  const localFwd = dx * fx + dz * fz;
  const localLeft = dx * lx + dz * lz;
  const distSq = dx * dx + dz * dz;
  const dist = Math.max(2.0, Math.sqrt(distSq));

  // Bearing error alpha (+ = target is to our left)
  const alpha = Math.atan2(localLeft, localFwd > 0.5 ? localFwd : 0.5);
  // Pure-pursuit curvature kappa = 2 * sin(alpha) / L_dist -> Ackermann wheel angle delta
  const kappa = (2.0 * Math.sin(alpha)) / dist;
  const wheelAngle = Math.atan(target.wheelbaseM * kappa);

  // Speed-adaptive stabilization: damp high-speed yaw oscillation + countersteer real Pacejka slides
  const speedNorm = clamp(groundSpeed / 35, 0, 1);
  const yawDamp = -yawRate * (0.06 + 0.14 * speedNorm);
  const slipCounter = sideslip * (0.28 + 0.32 * speedNorm);
  const desiredWheelAngle = wheelAngle + yawDamp + slipCounter;

  const maxLock = Math.max(0.25, target.maxSteerRad);
  let steerCmd = clamp(desiredWheelAngle / maxLock, -1, 1);

  // If pointing backward (> 105 deg off target) at low speed, use full lock to turn around smoothly
  if (localFwd < -1.5 && groundSpeed < 12) {
    steerCmd = localLeft >= 0 ? 1 : -1;
  }

  // High-speed steering envelope so drivers don't saw full-lock at 220 km/h and flip/wash out
  const highSpeedLock = clamp(1.0 / (1.0 + Math.max(0, groundSpeed - 18) * 0.035), 0.24, 1.0);
  if (Math.abs(sideslip) < 0.18) {
    steerCmd = clamp(steerCmd, -highSpeedLock, highSpeedLock);
  }

  // Smooth steering rack rate (human-fast ~6.5/s, never instant step snap)
  const maxStep = 6.5 * dt;
  state.steerSmoothed += clamp(steerCmd - state.steerSmoothed, -maxStep, maxStep);
  raw.steer = clamp(state.steerSmoothed, -1, 1);

  // ---- Longitudinal Throttle & Brake Controller ----
  // Gently ease target speed if car is pointing strongly sideways (real driver catches a slide before flooring it)
  let effTarget = Math.max(0, target.targetSpeed);
  if (localFwd < 0 && groundSpeed > 6) {
    effTarget = Math.min(effTarget, 6.0);
  }
  const absSlip = Math.abs(sideslip);
  const slideThrottleCap = absSlip > 0.22 ? clamp(1 - (absSlip - 0.22) * 2.2, 0.25, 1) : 1;

  // Ensure car is in forward gear when driving forward
  const curGear = Math.round(carBody.out[OUT.gear] ?? 2);
  if (curGear === 0 && fwdSpeed > -1.0 && effTarget > 0.5) {
    raw.directGear = 2; // 1st gear
  }

  const spdErr = effTarget - fwdSpeed;
  const maxThr = clamp(target.maxThrottle ?? 1.0, 0.15, 1.0);

  if (effTarget < 0.4 && fwdSpeed < 2.5) {
    raw.throttle = 0;
    raw.brake = 0.7;
    raw.handbrake = fwdSpeed < 0.6 ? 0.8 : 0;
  } else if (spdErr >= -0.35) {
    // Accelerate smoothly (proportional + gentle cruise hold)
    const thr = spdErr > 0 ? clamp(0.18 + spdErr / 4.2, 0, 1) : clamp(0.15 + spdErr * 0.35, 0, 0.2);
    raw.throttle = thr * maxThr * slideThrottleCap;
    raw.brake = 0;
    raw.handbrake = 0;
  } else {
    // Brake cleanly with real ABS (harder deceleration for larger overspeed)
    raw.throttle = 0;
    raw.brake = clamp((-spdErr - 0.35) / 5.5, 0.08, 1.0);
    raw.handbrake = 0;
  }

  return outRes;
}

/**
 * Helper to derive a CarShape for CarBody from either a CarVisualConfig collision_box or measured model bounds.
 */
export function carShapeFromVisualBox(cb: {
  size_m: [number, number, number];
  centre_in_model_m: [number, number, number];
  end_lift_m: number;
  end_lift_start_m: number;
}) {
  return {
    boxSize: cb.size_m,
    boxCentre: cb.centre_in_model_m,
    endLift: cb.end_lift_m,
    endLiftStart: cb.end_lift_start_m,
  };
}
