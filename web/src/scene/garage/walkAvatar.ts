// Articulated walkable player avatar & collision/camera controller for Open Grid's Garage
// (works identically in your own garage and when visiting a friend's live garage).
import * as THREE from 'three/webgpu';
import { skinOf } from '../driver';
import type { AvatarGear } from '../../carMeet';

export type WalkHoldAction =
  | 'fwd'
  | 'back'
  | 'left'
  | 'right'
  | 'lookLeft'
  | 'lookRight'
  | 'lookUp'
  | 'lookDown';

export interface GarageWalkControllerState {
  active: boolean;
  pos: THREE.Vector3;
  /** Facing / head horizontal angle in radians (0 = looking toward +Z, Math.PI = -Z). */
  yaw: number;
  /** Head vertical pitch in radians (-0.72 down .. +0.62 up). */
  pitch: number;
  /** Smooth body facing angle (follows walk movement or head look). */
  bodyYaw: number;
  crouch: boolean;
  viewMode: 'third' | 'first';
  holds: Record<WalkHoldAction, boolean>;
}

export function createGarageWalkState(): GarageWalkControllerState {
  return {
    active: false,
    pos: new THREE.Vector3(2.8, 0, 3.8),
    yaw: -2.45,
    pitch: -0.14,
    bodyYaw: -2.45,
    crouch: false,
    viewMode: 'third',
    holds: {
      fwd: false,
      back: false,
      left: false,
      right: false,
      lookLeft: false,
      lookRight: false,
      lookUp: false,
      lookDown: false,
    },
  };
}

export function clearWalkHolds(state: GarageWalkControllerState): void {
  (Object.keys(state.holds) as WalkHoldAction[]).forEach((k) => {
    state.holds[k] = false;
  });
}

/** Point the player's head smoothly at the center of the vehicle on the turntable. */
export function focusAvatarOnCar(state: GarageWalkControllerState, carHeightY = 0.85): void {
  const dx = -state.pos.x;
  const dz = -state.pos.z;
  state.yaw = Math.atan2(dx, dz);
  state.bodyYaw = state.yaw;
  const dist = Math.max(1.2, Math.hypot(dx, dz));
  const eyeY = state.crouch ? 1.02 : 1.58;
  state.pitch = THREE.MathUtils.clamp(Math.atan2(carHeightY - eyeY, dist), -0.72, 0.55);
}

/** Clamp avatar position cleanly inside the garage walls and outside the car & lift posts. */
function resolveGarageCollision(pos: THREE.Vector3): void {
  // Room interior bounds (ROOM hw=12, hd=9; keep clear of perimeter shelves/desks)
  pos.x = THREE.MathUtils.clamp(pos.x, -9.2, 9.2);
  pos.z = THREE.MathUtils.clamp(pos.z, -7.4, 7.6);

  // Hero / friend car collision capsule (AABB at turntable origin with smooth push-out)
  const carHalfX = 1.52;
  const carHalfZ = 2.75;
  if (Math.abs(pos.x) < carHalfX && Math.abs(pos.z) < carHalfZ) {
    const pushX = carHalfX - Math.abs(pos.x);
    const pushZ = carHalfZ - Math.abs(pos.z);
    if (pushX < pushZ) pos.x = Math.sign(pos.x || 1) * carHalfX;
    else pos.z = Math.sign(pos.z || 1) * carHalfZ;
  }

  // 2-Post hydraulic lift columns at x = ±2.48, z = -0.22
  for (const postX of [-2.48, 2.48]) {
    const dx = pos.x - postX;
    const dz = pos.z - (-0.22);
    const d = Math.hypot(dx, dz);
    const minR = 0.52;
    if (d < minR && d > 1e-4) {
      pos.x = postX + (dx / d) * minR;
      pos.z = -0.22 + (dz / d) * minR;
    }
  }
}

export class GarageWalkAvatar {
  readonly root = new THREE.Group();
  private readonly hipPivot = new THREE.Group();
  private readonly torsoGroup = new THREE.Group();
  private readonly headPivot = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();

  private suitMat: THREE.MeshStandardNodeMaterial;
  private helmetMat: THREE.MeshStandardNodeMaterial;
  private accentMat: THREE.MeshStandardNodeMaterial;
  private visorMat: THREE.MeshStandardNodeMaterial;
  private gloveMat: THREE.MeshStandardNodeMaterial;
  private bootMat: THREE.MeshStandardNodeMaterial;

  private walkPhase = 0;
  private crouchLerp = 0;
  private currentSkinId = '';

  constructor(skinId = 'default', gear?: AvatarGear) {
    this.root.name = 'local_garage_avatar';

    this.suitMat = new THREE.MeshStandardNodeMaterial({ color: 0x1b2029, roughness: 0.72, metalness: 0.06 });
    this.helmetMat = new THREE.MeshStandardNodeMaterial({ color: 0xf0f4f8, roughness: 0.22, metalness: 0.28 });
    this.accentMat = new THREE.MeshStandardNodeMaterial({ color: 0xff1111, roughness: 0.34, metalness: 0.22 });
    this.visorMat = new THREE.MeshStandardNodeMaterial({ color: 0x0b1018, roughness: 0.08, metalness: 0.92 });
    this.gloveMat = new THREE.MeshStandardNodeMaterial({ color: 0x15181f, roughness: 0.85, metalness: 0.04 });
    this.bootMat = new THREE.MeshStandardNodeMaterial({ color: 0x111318, roughness: 0.65, metalness: 0.12 });

    // Hip pivot (lowers during crouch)
    this.hipPivot.position.y = 0.88;
    this.root.add(this.hipPivot);

    // Legs (pivot at hip)
    const legGeo = new THREE.CapsuleGeometry(0.082, 0.56, 6, 10);
    const bootGeo = new THREE.BoxGeometry(0.13, 0.12, 0.27);
    const stripeGeo = new THREE.BoxGeometry(0.035, 0.50, 0.04);
    for (const [grp, sx] of [[this.legL, -0.115], [this.legR, 0.115]] as const) {
      grp.position.set(sx, 0, 0);
      const legMesh = new THREE.Mesh(legGeo, this.suitMat);
      legMesh.position.y = -0.36;
      grp.add(legMesh);
      const stripe = new THREE.Mesh(stripeGeo, this.accentMat);
      stripe.position.set(sx > 0 ? 0.07 : -0.07, -0.35, 0);
      grp.add(stripe);
      const boot = new THREE.Mesh(bootGeo, this.bootMat);
      boot.position.set(0, -0.78, 0.045);
      grp.add(boot);
      this.hipPivot.add(grp);
    }

    // Torso
    this.torsoGroup.position.set(0, 0.06, 0);
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.24), this.suitMat);
    chest.position.y = 0.27;
    this.torsoGroup.add(chest);
    const chestStripe = new THREE.Mesh(new THREE.BoxGeometry(0.435, 0.085, 0.252), this.accentMat);
    chestStripe.position.y = 0.34;
    this.torsoGroup.add(chestStripe);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.11, 0.08, 12), this.gloveMat);
    collar.position.y = 0.55;
    this.torsoGroup.add(collar);
    this.hipPivot.add(this.torsoGroup);

    // Arms (pivot at shoulders)
    const armGeo = new THREE.CapsuleGeometry(0.062, 0.44, 6, 10);
    const handGeo = new THREE.SphereGeometry(0.064, 10, 8);
    for (const [grp, sx] of [[this.armL, -0.27], [this.armR, 0.27]] as const) {
      grp.position.set(sx, 0.48, 0);
      const armMesh = new THREE.Mesh(armGeo, this.suitMat);
      armMesh.position.y = -0.26;
      grp.add(armMesh);
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.066, 0.06, 10), this.accentMat);
      cuff.position.y = -0.45;
      grp.add(cuff);
      const hand = new THREE.Mesh(handGeo, this.gloveMat);
      hand.position.y = -0.54;
      grp.add(hand);
      this.torsoGroup.add(grp);
    }

    // Head + Racing Helmet + Visor (pivots with head look yaw/pitch!)
    this.headPivot.position.set(0, 0.62, 0);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.145, 16, 14), this.helmetMat);
    helmet.position.y = 0.09;
    helmet.scale.set(0.95, 1.02, 1.08);
    this.headPivot.add(helmet);
    const crest = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.05, 0.25), this.accentMat);
    crest.position.set(0, 0.21, -0.01);
    this.headPivot.add(crest);
    const visor = new THREE.Mesh(
      new THREE.CylinderGeometry(0.142, 0.140, 0.092, 16, 1, true, -0.95, 1.9),
      this.visorMat,
    );
    visor.position.set(0, 0.10, 0.018);
    this.headPivot.add(visor);
    this.torsoGroup.add(this.headPivot);

    this.applySkin(skinId, gear);
  }

  applySkin(skinId: string, gear?: AvatarGear): void {
    const key = `${skinId}|${gear ? JSON.stringify(gear) : ''}`;
    if (key === this.currentSkinId) return;
    this.currentSkinId = key;
    const sk = skinOf(skinId);
    this.suitMat.color.set(gear?.suit ?? sk.suit);
    this.helmetMat.color.set(gear?.helmet ?? sk.helmet);
    this.accentMat.color.set(gear?.accent ?? sk.accent);
    this.visorMat.color.set(gear?.visor ?? sk.visor);
    this.gloveMat.color.set(gear?.gloves ?? sk.gloves);
    this.bootMat.color.set(gear?.shoes ?? 0x111318);
  }

  /** Step avatar movement, head rotation, limb animation, and position the camera cleanly. */
  step(
    dt: number,
    state: GarageWalkControllerState,
    camera: THREE.PerspectiveCamera,
    keyInput: {
      fwd: number;
      strafe: number;
      lookYaw: number;
      lookPitch: number;
    },
    clampCamera?: (target: THREE.Vector3, pos: THREE.Vector3) => void,
  ): void {
    const clampedDt = Math.max(0, Math.min(0.06, dt));

    // Combine keyboard + on-screen hold buttons
    const moveFwd = THREE.MathUtils.clamp(
      keyInput.fwd + (state.holds.fwd ? 1 : 0) - (state.holds.back ? 1 : 0),
      -1,
      1,
    );
    const moveStrafe = THREE.MathUtils.clamp(
      keyInput.strafe + (state.holds.right ? 1 : 0) - (state.holds.left ? 1 : 0),
      -1,
      1,
    );
    const lookYawRate = THREE.MathUtils.clamp(
      keyInput.lookYaw + (state.holds.lookLeft ? 1 : 0) - (state.holds.lookRight ? 1 : 0),
      -1,
      1,
    );
    const lookPitchRate = THREE.MathUtils.clamp(
      keyInput.lookPitch + (state.holds.lookUp ? 1 : 0) - (state.holds.lookDown ? 1 : 0),
      -1,
      1,
    );

    // Rotate head (yaw + pitch)
    state.yaw += lookYawRate * clampedDt * 1.9;
    state.pitch = THREE.MathUtils.clamp(state.pitch + lookPitchRate * clampedDt * 1.45, -0.72, 0.62);

    // Move relative to head facing direction (forward = (sin(yaw), cos(yaw)), right = (-cos(yaw), sin(yaw)))
    const fx = Math.sin(state.yaw);
    const fz = Math.cos(state.yaw);
    const rx = -fz;
    const rz = fx;
    let vx = fx * moveFwd + rx * moveStrafe;
    let vz = fz * moveFwd + rz * moveStrafe;
    const mag = Math.hypot(vx, vz);
    const walkSpeed = state.crouch ? 1.85 : 3.05;
    if (mag > 0.01) {
      vx = (vx / mag) * walkSpeed;
      vz = (vz / mag) * walkSpeed;
      state.pos.x += vx * clampedDt;
      state.pos.z += vz * clampedDt;
      resolveGarageCollision(state.pos);

      // Smoothly turn body toward travel direction
      const travelYaw = Math.atan2(vx, vz);
      let dYaw = travelYaw - state.bodyYaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      state.bodyYaw += dYaw * Math.min(1, clampedDt * 10);
      this.walkPhase += clampedDt * (state.crouch ? 6.2 : 8.5);
    } else {
      // Gently align body toward head if head turns past ~48 deg
      let headRel = state.yaw - state.bodyYaw;
      while (headRel > Math.PI) headRel -= Math.PI * 2;
      while (headRel < -Math.PI) headRel += Math.PI * 2;
      if (Math.abs(headRel) > 0.85) {
        state.bodyYaw += (headRel - Math.sign(headRel) * 0.85) * Math.min(1, clampedDt * 8);
      }
      this.walkPhase *= Math.exp(-6 * clampedDt);
    }

    // Crouch interpolation & limb animation
    const targetCrouch = state.crouch ? 1 : 0;
    this.crouchLerp += (targetCrouch - this.crouchLerp) * Math.min(1, clampedDt * 9);
    const swing = mag > 0.01 ? Math.sin(this.walkPhase) * (state.crouch ? 0.34 : 0.56) : 0;
    const bob = mag > 0.01 ? Math.abs(Math.sin(this.walkPhase)) * 0.045 : Math.sin(performance.now() * 0.0026) * 0.01;

    this.root.position.set(state.pos.x, 0, state.pos.z);
    this.root.rotation.y = state.bodyYaw;
    this.hipPivot.position.y = 0.88 - this.crouchLerp * 0.34 + bob;
    this.torsoGroup.rotation.x = this.crouchLerp * 0.24;

    this.legL.rotation.x = swing - this.crouchLerp * 0.26;
    this.legR.rotation.x = -swing - this.crouchLerp * 0.26;
    this.armL.rotation.x = -swing * 0.72 + this.crouchLerp * 0.18;
    this.armR.rotation.x = swing * 0.72 + this.crouchLerp * 0.18;

    // Head tracks exact look yaw (clamped relative to shoulders) & vertical pitch!
    let headYawRel = state.yaw - state.bodyYaw;
    while (headYawRel > Math.PI) headYawRel -= Math.PI * 2;
    while (headYawRel < -Math.PI) headYawRel += Math.PI * 2;
    this.headPivot.rotation.y = THREE.MathUtils.clamp(headYawRel, -1.15, 1.15);
    this.headPivot.rotation.x = -state.pitch * 0.75;

    // Camera placement: 3rd-person over-shoulder behind avatar OR 1st-person eye-level close inspect
    const eyeY = (state.crouch ? 1.02 : 1.58) + bob * 0.5;
    const lookDirX = Math.sin(state.yaw) * Math.cos(state.pitch);
    const lookDirY = Math.sin(state.pitch);
    const lookDirZ = Math.cos(state.yaw) * Math.cos(state.pitch);

    if (state.viewMode === 'first') {
      this.root.visible = false;
      camera.position.set(state.pos.x, eyeY, state.pos.z);
      camera.lookAt(
        state.pos.x + lookDirX * 6,
        eyeY + lookDirY * 6,
        state.pos.z + lookDirZ * 6,
      );
    } else {
      this.root.visible = true;
      const shoulderY = eyeY + 0.14;
      const followDist = state.crouch ? 1.85 : 2.35;
      const camPos = new THREE.Vector3(
        state.pos.x - lookDirX * followDist + rx * 0.28,
        Math.max(0.45, shoulderY - lookDirY * followDist * 0.68),
        state.pos.z - lookDirZ * followDist + rz * 0.28,
      );
      const targetPos = new THREE.Vector3(
        state.pos.x + lookDirX * 3.2 + rx * 0.18,
        Math.max(0.25, eyeY - 0.08 + lookDirY * 3.2),
        state.pos.z + lookDirZ * 3.2 + rz * 0.18,
      );
      clampCamera?.(targetPos, camPos);
      camera.position.copy(camPos);
      camera.lookAt(targetPos);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose();
    });
    this.suitMat.dispose();
    this.helmetMat.dispose();
    this.accentMat.dispose();
    this.visorMat.dispose();
    this.gloveMat.dispose();
    this.bootMat.dispose();
  }
}
