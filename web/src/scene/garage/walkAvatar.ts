// Articulated walkable player avatar powered by Three.js AnimationMixer + Additive Animation Blending
// (works identically in your own garage and when visiting a friend's live garage).
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../loaders';
import { pubUrl } from '../../assetBase';
import type { AvatarGear } from '../../carMeet';
import type { DriverAvatarProfile } from './avatarCustomizer';
import {
  AdditiveHumanoidController,
  buildArticulatedHumanoid,
  type ArticulatedHumanoidRig,
  type HumanoidAdditiveAction,
} from '../animation/additiveHumanoid';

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
  inspecting: boolean;
  /** True when the player opened the door and stepped inside the car cockpit! */
  seated: boolean;
  /** True while the Avatar Customizer drawer is open (swings camera cleanly in front of avatar). */
  customizingAvatar: boolean;
  /** Analog mobile touch joystick input (-1..1). Pulling past 0.78 auto-sprints! */
  joyX: number;
  joyY: number;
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
    inspecting: false,
    seated: false,
    customizingAvatar: false,
    joyX: 0,
    joyY: 0,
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
  state.joyX = 0;
  state.joyY = 0;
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
  pos.x = THREE.MathUtils.clamp(pos.x, -9.2, 9.2);
  pos.z = THREE.MathUtils.clamp(pos.z, -7.4, 7.6);

  const carHalfX = 1.52;
  const carHalfZ = 2.75;
  if (Math.abs(pos.x) < carHalfX && Math.abs(pos.z) < carHalfZ) {
    const pushX = carHalfX - Math.abs(pos.x);
    const pushZ = carHalfZ - Math.abs(pos.z);
    if (pushX < pushZ) pos.x = Math.sign(pos.x || 1) * carHalfX;
    else pos.z = Math.sign(pos.z || 1) * carHalfZ;
  }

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

const DRIVER_RIGGED_URL = pubUrl('/assets/kit/models/sketchfab_nathan_animated/model.glb');
const DRIVER_SCULPT_URL = pubUrl('/assets/kit/models/sketchfab_driver_3duvpro/model.glb');

export class GarageWalkAvatar {
  readonly root: THREE.Group;
  private readonly rig: ArticulatedHumanoidRig;
  private readonly anim: AdditiveHumanoidController;
  private ccbyDriver: THREE.Group | null = null;
  private ccbyMixer: THREE.AnimationMixer | null = null;
  private ccbyWalkAction: THREE.AnimationAction | null = null;
  private driverMats: THREE.MeshStandardMaterial[] = [];
  private walkPhase = 0;
  private disposed = false;

  constructor(skinId = 'classic', gear?: AvatarGear) {
    this.rig = buildArticulatedHumanoid(skinId, gear);
    this.root = this.rig.root;
    this.root.name = 'local_garage_avatar';
    this.anim = new AdditiveHumanoidController(this.root);

    // Prefer the studio-scanned Renderpeople skeletal walking human (CC-BY 4.0) with live AnimationMixer walk cycle,
    // falling back cleanly to the static 3dUVpro rally driver sculpt if needed.
    const installDriver = (gltf: { scene: THREE.Group; animations?: THREE.AnimationClip[] }, isRigged: boolean) => {
      if (this.disposed) return;
      const model = gltf.scene;
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const sz = new THREE.Vector3();
      const ctr = new THREE.Vector3();
      box.getSize(sz);
      box.getCenter(ctr);
      const h = Math.max(0.1, sz.y);
      const sc = 1.78 / h;
      const holder = new THREE.Group();
      holder.name = isRigged ? 'ccby_renderpeople_rigged_human' : 'ccby_photoreal_racing_driver';
      model.scale.setScalar(sc);
      model.position.set(-ctr.x * sc, -box.min.y * sc, -ctr.z * sc);
      model.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false; // skinned skeletal bounds can shift during walk cycle
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mt of mats) {
          const std = mt as THREE.MeshStandardMaterial;
          if (std && std.isMeshStandardMaterial) {
            std.envMapIntensity = 1.1;
            this.driverMats.push(std);
          }
        }
      });
      holder.add(model);
      if (isRigged && gltf.animations && gltf.animations.length > 0) {
        const mixer = new THREE.AnimationMixer(model);
        const action = mixer.clipAction(gltf.animations[0]);
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.play();
        action.timeScale = 0; // starts standing cleanly; ramps smoothly with walk/sprint speed
        this.ccbyMixer = mixer;
        this.ccbyWalkAction = action;
      }
      for (const ch of this.root.children) ch.visible = false;
      this.root.add(holder);
      this.ccbyDriver = holder;
    };

    void loadGLTF(DRIVER_RIGGED_URL)
      .then((g) => installDriver(g, true))
      .catch(() => {
        void loadGLTF(DRIVER_SCULPT_URL)
          .then((g) => installDriver(g, false))
          .catch(() => {});
      });
  }

  applySkin(skinId: string, gear?: AvatarGear): void {
    this.rig.applySkin(skinId, gear);
  }

  applyProfile(profile: DriverAvatarProfile): void {
    this.rig.applyProfile(profile);
    // Keep photorealistic human driver skin/helmet authentic; optionally apply subtle suit-tint cue if chosen
    if (this.ccbyDriver && profile.suitColor) {
      const tint = new THREE.Color(profile.suitColor).lerp(new THREE.Color(0xffffff), 0.78);
      for (const m of this.driverMats) {
        if (/suit|cloth|body|jacket|uniform/i.test(m.name || '')) m.color.copy(tint);
      }
    }
  }

  /** Trigger a smooth additive gesture (wave / agree / headShake) layered over idle/walk/run. */
  triggerGesture(name: HumanoidAdditiveAction, durationSec = 1.55): void {
    this.anim.pulseAdditive(name, durationSec, 1.0);
  }

  /** Step avatar movement, Three.js additive animation mixer, head look & camera placement (outside OR seated inside car). */
  step(
    dt: number,
    state: GarageWalkControllerState,
    camera: THREE.PerspectiveCamera,
    keyInput: {
      fwd: number;
      strafe: number;
      lookYaw: number;
      lookPitch: number;
      sprint?: boolean;
    },
    clampCamera?: (target: THREE.Vector3, pos: THREE.Vector3) => void,
    seatWorldPos?: THREE.Vector3,
  ): void {
    const clampedDt = Math.max(0, Math.min(0.06, dt));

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

    state.yaw += lookYawRate * clampedDt * 1.9;
    state.pitch = THREE.MathUtils.clamp(state.pitch + lookPitchRate * clampedDt * 1.45, -0.72, 0.62);

    // ---- Mode A: Seated Inside Car Cockpit (interior 360° free-look inspection!) ----
    if (state.seated && seatWorldPos) {
      this.root.visible = false;
      const lookDirX = Math.sin(state.yaw) * Math.cos(state.pitch);
      const lookDirY = Math.sin(state.pitch);
      const lookDirZ = Math.cos(state.yaw) * Math.cos(state.pitch);
      camera.position.copy(seatWorldPos);
      camera.lookAt(
        seatWorldPos.x + lookDirX * 5,
        seatWorldPos.y + lookDirY * 5,
        seatWorldPos.z + lookDirZ * 5,
      );
      return;
    }

    // Combine keyboard WASD + held buttons + 360° analog mobile touch joystick (state.joyX/joyY)
    const joyMag = Math.hypot(state.joyX, state.joyY);
    const moveFwd = THREE.MathUtils.clamp(
      keyInput.fwd + (state.holds.fwd ? 1 : 0) - (state.holds.back ? 1 : 0) - state.joyY,
      -1,
      1,
    );
    const moveStrafe = THREE.MathUtils.clamp(
      keyInput.strafe + (state.holds.right ? 1 : 0) - (state.holds.left ? 1 : 0) + state.joyX,
      -1,
      1,
    );

    const fx = Math.sin(state.yaw);
    const fz = Math.cos(state.yaw);
    const rx = -fz;
    const rz = fx;
    let vx = fx * moveFwd + rx * moveStrafe;
    let vz = fz * moveFwd + rz * moveStrafe;
    const mag = Math.min(1, Math.hypot(vx, vz));
    const isRunning = Boolean((keyInput.sprint || joyMag > 0.78) && !state.crouch && mag > 0.15);
    const walkSpeed = state.crouch ? 1.85 : isRunning ? 4.4 : 2.95;

    if (mag > 0.02 && !state.customizingAvatar) {
      const scale = Math.min(1, mag);
      vx = (vx / Math.hypot(vx, vz)) * walkSpeed * scale;
      vz = (vz / Math.hypot(vx, vz)) * walkSpeed * scale;
      state.pos.x += vx * clampedDt;
      state.pos.z += vz * clampedDt;
      resolveGarageCollision(state.pos);

      const travelYaw = Math.atan2(vx, vz);
      let dYaw = travelYaw - state.bodyYaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      state.bodyYaw += dYaw * Math.min(1, clampedDt * 10);
    } else {
      let headRel = state.yaw - state.bodyYaw;
      while (headRel > Math.PI) headRel -= Math.PI * 2;
      while (headRel < -Math.PI) headRel += Math.PI * 2;
      if (Math.abs(headRel) > 0.85) {
        state.bodyYaw += (headRel - Math.sign(headRel) * 0.85) * Math.min(1, clampedDt * 8);
      }
    }

    // Drive Three.js AnimationMixer base crossfades (idle <-> walk <-> run) + additive layers!
    const nextBase = (mag <= 0.02 || state.customizingAvatar) ? 'idle' : isRunning ? 'run' : 'walk';
    this.anim.setBaseAction(nextBase, nextBase === 'idle' ? 0.30 : 0.24);
    this.anim.setAdditiveWeight('crouch_pose', state.crouch ? 1.0 : 0.0);
    this.anim.setAdditiveWeight('inspect_pose', state.inspecting && mag <= 0.05 ? 1.0 : 0.0);
    this.anim.update(clampedDt, state.crouch ? 0.78 : isRunning ? 1.15 : 1.0);

    this.root.position.set(state.pos.x, 0, state.pos.z);
    this.root.rotation.y = state.bodyYaw;
    if (this.ccbyDriver) {
      if (this.ccbyMixer && this.ccbyWalkAction) {
        // Real skeletal walk/run AnimationMixer playback driven smoothly by movement velocity
        const moving = mag > 0.04 && !state.customizingAvatar;
        const targetRate = moving ? (isRunning ? 1.48 : 0.95 * Math.max(0.45, mag)) : 0.0;
        this.ccbyWalkAction.timeScale += (targetRate - this.ccbyWalkAction.timeScale) * Math.min(1, clampedDt * 12);
        this.ccbyMixer.update(clampedDt);
        this.ccbyDriver.rotation.x = moving && isRunning ? 0.06 : 0;
      } else {
        const strideFreq = isRunning ? 10.5 : 7.2;
        if (mag > 0.04 && !state.customizingAvatar) {
          this.walkPhase += clampedDt * strideFreq;
          this.ccbyDriver.position.y = Math.abs(Math.sin(this.walkPhase)) * (isRunning ? 0.055 : 0.032);
          this.ccbyDriver.rotation.z = Math.sin(this.walkPhase) * (isRunning ? 0.045 : 0.025);
          this.ccbyDriver.rotation.x = isRunning ? 0.09 : 0.035;
        } else {
          this.walkPhase += clampedDt * 1.8;
          this.ccbyDriver.position.y = Math.sin(this.walkPhase) * 0.006;
          this.ccbyDriver.rotation.z *= Math.max(0, 1 - clampedDt * 8);
          this.ccbyDriver.rotation.x *= Math.max(0, 1 - clampedDt * 8);
        }
      }
      const targetScaleY = state.crouch ? 0.74 : 1.0;
      this.ccbyDriver.scale.y += (targetScaleY - this.ccbyDriver.scale.y) * Math.min(1, clampedDt * 10);
    }

    // ---- Mode B: Avatar Customizer Close-Up Portrait Camera (lets player inspect face, helmet, suit & back number!) ----
    if (state.customizingAvatar) {
      this.root.visible = true;
      this.rig.headAim.rotation.set(0, 0, 0);
      const orbitYaw = state.yaw;
      const dist = 1.65;
      const camPos = new THREE.Vector3(
        state.pos.x + Math.sin(orbitYaw) * dist,
        THREE.MathUtils.clamp(1.38 - state.pitch * 0.85, 0.72, 1.92),
        state.pos.z + Math.cos(orbitYaw) * dist,
      );
      const lookT = new THREE.Vector3(state.pos.x, 1.24, state.pos.z);
      clampCamera?.(lookT, camPos);
      camera.position.copy(camPos);
      camera.lookAt(lookT);
      return;
    }

    // Layer camera head-look yaw/pitch cleanly on headAim (stacks seamlessly over additive nod/inspect!)
    let headYawRel = state.yaw - state.bodyYaw;
    while (headYawRel > Math.PI) headYawRel -= Math.PI * 2;
    while (headYawRel < -Math.PI) headYawRel += Math.PI * 2;
    this.rig.headAim.rotation.y = THREE.MathUtils.clamp(headYawRel, -1.15, 1.15);
    this.rig.headAim.rotation.x = -state.pitch * 0.75;

    const eyeY = state.crouch ? 1.02 : 1.58;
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
    this.disposed = true;
    this.ccbyMixer?.stopAllAction();
    this.anim.dispose();
    this.rig.dispose();
  }
}
