// Three.js Additive Animation Blending & Synchronized Base-Action Crossfade Rig for Open Grid.
// Implements the exact Three.js `webgl_animation_skinning_additive_blending` pattern:
// - Named articulated joint hierarchy (hips -> spine/chest -> head, 2-segment arms & legs)
// - THREE.AnimationMixer with base actions (idle, walk, run) using warped crossFadeTo()
// - Additive pose & gesture layers converted via THREE.AnimationUtils.makeClipAdditive()
//   and THREE.AnimationUtils.subclip() with smooth per-frame effectiveWeight blending.
import * as THREE from 'three/webgpu';
import { skinOf } from '../driver';
import type { AvatarGear } from '../../carMeet';

export type HumanoidBaseAction = 'idle' | 'walk' | 'run';
export type HumanoidAdditiveAction = 'crouch_pose' | 'inspect_pose' | 'agree' | 'headShake' | 'wave';

export interface ArticulatedHumanoidRig {
  root: THREE.Group;
  hips: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  headAim: THREE.Group;
  armL: THREE.Group;
  forearmL: THREE.Group;
  armR: THREE.Group;
  forearmR: THREE.Group;
  legL: THREE.Group;
  shinL: THREE.Group;
  legR: THREE.Group;
  shinR: THREE.Group;
  applySkin(skinId: string, gear?: AvatarGear): void;
  dispose(): void;
}

const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();

function quatTrack(nodeName: string, times: number[], eulers: Array<[number, number, number]>): THREE.QuaternionKeyframeTrack {
  const values: number[] = [];
  for (const [rx, ry, rz] of eulers) {
    _euler.set(rx, ry, rz, 'XYZ');
    _quat.setFromEuler(_euler);
    values.push(_quat.x, _quat.y, _quat.z, _quat.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${nodeName}.quaternion`, times, values);
}

function posTrack(nodeName: string, times: number[], positions: Array<[number, number, number]>): THREE.VectorKeyframeTrack {
  const values: number[] = [];
  for (const [x, y, z] of positions) values.push(x, y, z);
  return new THREE.VectorKeyframeTrack(`${nodeName}.position`, times, values);
}

/** Build an articulated motorsport driver humanoid with 2-segment limbs & named joints for AnimationMixer. */
export function buildArticulatedHumanoid(skinId = 'classic', gear?: AvatarGear): ArticulatedHumanoidRig {
  const root = new THREE.Group();
  root.name = 'humanoid_root';

  const suitMat = new THREE.MeshStandardNodeMaterial({ color: 0x1b2029, roughness: 0.72, metalness: 0.06 });
  const helmetMat = new THREE.MeshStandardNodeMaterial({ color: 0xf0f4f8, roughness: 0.22, metalness: 0.28 });
  const accentMat = new THREE.MeshStandardNodeMaterial({ color: 0xff1111, roughness: 0.34, metalness: 0.22 });
  const visorMat = new THREE.MeshStandardNodeMaterial({ color: 0x0b1018, roughness: 0.08, metalness: 0.92 });
  const gloveMat = new THREE.MeshStandardNodeMaterial({ color: 0x15181f, roughness: 0.85, metalness: 0.04 });
  const bootMat = new THREE.MeshStandardNodeMaterial({ color: 0x111318, roughness: 0.65, metalness: 0.12 });

  const hips = new THREE.Group();
  hips.name = 'hips';
  hips.position.set(0, 0.90, 0);
  root.add(hips);

  // 2-segment legs: thigh -> knee/shin -> boot
  const thighGeo = new THREE.CapsuleGeometry(0.080, 0.27, 5, 10);
  const shinGeo = new THREE.CapsuleGeometry(0.068, 0.29, 5, 10);
  const stripeGeo = new THREE.BoxGeometry(0.032, 0.26, 0.038);
  const bootGeo = new THREE.BoxGeometry(0.125, 0.115, 0.265);

  const makeLeg = (name: string, shinName: string, sx: number) => {
    const leg = new THREE.Group();
    leg.name = name;
    leg.position.set(sx, 0, 0);
    const thigh = new THREE.Mesh(thighGeo, suitMat);
    thigh.position.y = -0.21;
    leg.add(thigh);
    const stripe = new THREE.Mesh(stripeGeo, accentMat);
    stripe.position.set(sx > 0 ? 0.068 : -0.068, -0.21, 0);
    leg.add(stripe);

    const shin = new THREE.Group();
    shin.name = shinName;
    shin.position.set(0, -0.42, 0);
    const calf = new THREE.Mesh(shinGeo, suitMat);
    calf.position.y = -0.20;
    shin.add(calf);
    const boot = new THREE.Mesh(bootGeo, bootMat);
    boot.position.set(0, -0.42, 0.045);
    shin.add(boot);
    leg.add(shin);
    hips.add(leg);
    return { leg, shin };
  };

  const { leg: legL, shin: shinL } = makeLeg('legL', 'shinL', -0.115);
  const { leg: legR, shin: shinR } = makeLeg('legR', 'shinR', 0.115);

  // Torso / Spine
  const torso = new THREE.Group();
  torso.name = 'torso';
  torso.position.set(0, 0.05, 0);
  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.50, 0.23), suitMat);
  chest.position.y = 0.26;
  torso.add(chest);
  const chestStripe = new THREE.Mesh(new THREE.BoxGeometry(0.435, 0.085, 0.245), accentMat);
  chestStripe.position.y = 0.34;
  torso.add(chestStripe);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.105, 0.08, 12), gloveMat);
  collar.position.y = 0.53;
  torso.add(collar);
  hips.add(torso);

  // 2-segment arms: upper arm -> elbow/forearm -> glove
  const upperArmGeo = new THREE.CapsuleGeometry(0.060, 0.20, 5, 10);
  const forearmGeo = new THREE.CapsuleGeometry(0.052, 0.19, 5, 10);
  const cuffGeo = new THREE.CylinderGeometry(0.058, 0.058, 0.055, 10);
  const handGeo = new THREE.SphereGeometry(0.058, 10, 8);

  const makeArm = (name: string, forearmName: string, sx: number) => {
    const arm = new THREE.Group();
    arm.name = name;
    arm.position.set(sx, 0.46, 0);
    const upper = new THREE.Mesh(upperArmGeo, suitMat);
    upper.position.y = -0.14;
    arm.add(upper);

    const forearm = new THREE.Group();
    forearm.name = forearmName;
    forearm.position.set(0, -0.28, 0);
    const lower = new THREE.Mesh(forearmGeo, suitMat);
    lower.position.y = -0.12;
    forearm.add(lower);
    const cuff = new THREE.Mesh(cuffGeo, accentMat);
    cuff.position.y = -0.21;
    forearm.add(cuff);
    const hand = new THREE.Mesh(handGeo, gloveMat);
    hand.position.y = -0.26;
    forearm.add(hand);
    arm.add(forearm);
    torso.add(arm);
    return { arm, forearm };
  };

  const { arm: armL, forearm: forearmL } = makeArm('armL', 'forearmL', -0.27);
  const { arm: armR, forearm: forearmR } = makeArm('armR', 'forearmR', 0.27);

  // Head pivot (`head` animated by AnimationMixer clips; `headAim` child applies manual camera head-look cleanly on top!)
  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.59, 0);
  const headAim = new THREE.Group();
  headAim.name = 'headAim';
  head.add(headAim);

  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.145, 16, 14), helmetMat);
  helmet.position.y = 0.095;
  helmet.scale.set(0.95, 1.02, 1.08);
  headAim.add(helmet);
  const crest = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.048, 0.25), accentMat);
  crest.position.set(0, 0.215, -0.01);
  headAim.add(crest);
  const visor = new THREE.Mesh(
    new THREE.CylinderGeometry(0.142, 0.140, 0.092, 16, 1, true, -0.95, 1.9),
    visorMat,
  );
  visor.position.set(0, 0.105, 0.018);
  headAim.add(visor);
  torso.add(head);

  let currentSkinKey = '';
  const applySkin = (id: string, g?: AvatarGear) => {
    const key = `${id}|${g ? JSON.stringify(g) : ''}`;
    if (key === currentSkinKey) return;
    currentSkinKey = key;
    const sk = skinOf(id);
    suitMat.color.set(g?.suit ?? sk.suit);
    helmetMat.color.set(g?.helmet ?? sk.helmet);
    accentMat.color.set(g?.accent ?? sk.accent);
    visorMat.color.set(g?.visor ?? sk.visor);
    gloveMat.color.set(g?.gloves ?? sk.gloves);
    bootMat.color.set(g?.shoes ?? 0x111318);
  };
  applySkin(skinId, gear);

  const dispose = () => {
    root.removeFromParent();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose();
    });
    suitMat.dispose();
    helmetMat.dispose();
    accentMat.dispose();
    visorMat.dispose();
    gloveMat.dispose();
    bootMat.dispose();
  };

  return {
    root, hips, torso, head, headAim,
    armL, forearmL, armR, forearmR,
    legL, shinL, legR, shinR,
    applySkin, dispose,
  };
}

/** Synthesize base locomotion clips & additive pose/gesture clips (cached & shared across all avatars). */
interface SharedHumanoidClips {
  base: Record<HumanoidBaseAction, THREE.AnimationClip>;
  additive: Record<HumanoidAdditiveAction, THREE.AnimationClip>;
}

let cachedClips: SharedHumanoidClips | null = null;

function getHumanoidClips(): SharedHumanoidClips {
  if (cachedClips) return cachedClips;

  // ---- BASE CLIPS (Normal blending, looped) ----
  // 1. IDLE (2.4 s breathing + subtle weight shift)
  const idleT = [0, 0.6, 1.2, 1.8, 2.4];
  const idle = new THREE.AnimationClip('idle', 2.4, [
    posTrack('hips', idleT, [[0, 0.90, 0], [0.008, 0.912, 0], [0, 0.896, 0], [-0.008, 0.910, 0], [0, 0.90, 0]]),
    quatTrack('torso', idleT, [[0.02, 0, 0], [0.0, 0.02, 0.01], [0.03, 0, 0], [0.0, -0.02, -0.01], [0.02, 0, 0]]),
    quatTrack('armL', idleT, [[0.04, 0, 0.08], [0.02, 0, 0.11], [0.05, 0, 0.08], [0.02, 0, 0.10], [0.04, 0, 0.08]]),
    quatTrack('armR', idleT, [[0.04, 0, -0.08], [0.02, 0, -0.11], [0.05, 0, -0.08], [0.02, 0, -0.10], [0.04, 0, -0.08]]),
    quatTrack('forearmL', idleT, [[-0.14, 0, 0], [-0.18, 0, 0], [-0.14, 0, 0], [-0.17, 0, 0], [-0.14, 0, 0]]),
    quatTrack('forearmR', idleT, [[-0.14, 0, 0], [-0.18, 0, 0], [-0.14, 0, 0], [-0.17, 0, 0], [-0.14, 0, 0]]),
    quatTrack('legL', idleT, [[0, 0, 0.02], [0, 0, 0.02], [0, 0, 0.02], [0, 0, 0.02], [0, 0, 0.02]]),
    quatTrack('legR', idleT, [[0, 0, -0.02], [0, 0, -0.02], [0, 0, -0.02], [0, 0, -0.02], [0, 0, -0.02]]),
    quatTrack('shinL', idleT, [[0.04, 0, 0], [0.04, 0, 0], [0.04, 0, 0], [0.04, 0, 0], [0.04, 0, 0]]),
    quatTrack('shinR', idleT, [[0.04, 0, 0], [0.04, 0, 0], [0.04, 0, 0], [0.04, 0, 0], [0.04, 0, 0]]),
  ]);

  // 2. WALK (0.96 s full 2-segment stride cycle with knee flexion & counter-swinging shoulders)
  const wT = [0, 0.24, 0.48, 0.72, 0.96];
  const walk = new THREE.AnimationClip('walk', 0.96, [
    posTrack('hips', wT, [[0, 0.88, 0], [0, 0.925, 0], [0, 0.88, 0], [0, 0.925, 0], [0, 0.88, 0]]),
    quatTrack('hips', wT, [[0, 0.06, -0.02], [0, 0, 0.01], [0, -0.06, 0.02], [0, 0, -0.01], [0, 0.06, -0.02]]),
    quatTrack('torso', wT, [[0.06, -0.07, 0.01], [0.04, 0, 0], [0.06, 0.07, -0.01], [0.04, 0, 0], [0.06, -0.07, 0.01]]),
    quatTrack('legL', wT, [[-0.48, 0, 0], [0.06, 0, 0], [0.46, 0, 0], [-0.12, 0, 0], [-0.48, 0, 0]]),
    quatTrack('shinL', wT, [[0.14, 0, 0], [0.10, 0, 0], [0.22, 0, 0], [0.76, 0, 0], [0.14, 0, 0]]),
    quatTrack('legR', wT, [[0.46, 0, 0], [-0.12, 0, 0], [-0.48, 0, 0], [0.06, 0, 0], [0.46, 0, 0]]),
    quatTrack('shinR', wT, [[0.22, 0, 0], [0.76, 0, 0], [0.14, 0, 0], [0.10, 0, 0], [0.22, 0, 0]]),
    quatTrack('armL', wT, [[0.36, 0, 0.06], [0, 0, 0.06], [-0.38, 0, 0.06], [0, 0, 0.06], [0.36, 0, 0.06]]),
    quatTrack('forearmL', wT, [[-0.22, 0, 0], [-0.32, 0, 0], [-0.52, 0, 0], [-0.28, 0, 0], [-0.22, 0, 0]]),
    quatTrack('armR', wT, [[-0.38, 0, -0.06], [0, 0, -0.06], [0.36, 0, -0.06], [0, 0, -0.06], [-0.38, 0, -0.06]]),
    quatTrack('forearmR', wT, [[-0.52, 0, 0], [-0.28, 0, 0], [-0.22, 0, 0], [-0.32, 0, 0], [-0.52, 0, 0]]),
  ]);

  // 3. RUN (0.64 s athletic jog with deeper knee drive, forward lean, pumped elbows)
  const rT = [0, 0.16, 0.32, 0.48, 0.64];
  const run = new THREE.AnimationClip('run', 0.64, [
    posTrack('hips', rT, [[0, 0.84, 0], [0, 0.935, 0], [0, 0.84, 0], [0, 0.935, 0], [0, 0.84, 0]]),
    quatTrack('hips', rT, [[0, 0.11, -0.03], [0, 0, 0.01], [0, -0.11, 0.03], [0, 0, -0.01], [0, 0.11, -0.03]]),
    quatTrack('torso', rT, [[0.20, -0.12, 0], [0.17, 0, 0], [0.20, 0.12, 0], [0.17, 0, 0], [0.20, -0.12, 0]]),
    quatTrack('legL', rT, [[-0.82, 0, 0], [0.05, 0, 0], [0.74, 0, 0], [-0.26, 0, 0], [-0.82, 0, 0]]),
    quatTrack('shinL', rT, [[0.28, 0, 0], [0.22, 0, 0], [0.46, 0, 0], [1.28, 0, 0], [0.28, 0, 0]]),
    quatTrack('legR', rT, [[0.74, 0, 0], [-0.26, 0, 0], [-0.82, 0, 0], [0.05, 0, 0], [0.74, 0, 0]]),
    quatTrack('shinR', rT, [[0.46, 0, 0], [1.28, 0, 0], [0.28, 0, 0], [0.22, 0, 0], [0.46, 0, 0]]),
    quatTrack('armL', rT, [[0.68, 0, 0.06], [0, 0, 0.06], [-0.72, 0, 0.06], [0, 0, 0.06], [0.68, 0, 0.06]]),
    quatTrack('forearmL', rT, [[-0.95, 0, 0], [-1.05, 0, 0], [-1.25, 0, 0], [-1.00, 0, 0], [-0.95, 0, 0]]),
    quatTrack('armR', rT, [[-0.72, 0, -0.06], [0, 0, -0.06], [0.68, 0, -0.06], [0, 0, -0.06], [-0.72, 0, -0.06]]),
    quatTrack('forearmR', rT, [[-1.25, 0, 0], [-1.00, 0, 0], [-0.95, 0, 0], [-1.05, 0, 0], [-1.25, 0, 0]]),
  ]);

  // ---- ADDITIVE POSE & GESTURE CLIPS (converted via THREE.AnimationUtils.makeClipAdditive!) ----
  // Frame 0 = neutral reference frame; frames 1..end = delta pose.
  const makeAdditivePose = (name: string, tracks: THREE.KeyframeTrack[]) => {
    const raw = new THREE.AnimationClip(name, 0.1, tracks);
    THREE.AnimationUtils.makeClipAdditive(raw, 0, raw, 30);
    return THREE.AnimationUtils.subclip(raw, name, 1, 2, 30);
  };

  // 1. CROUCH POSE (low knee-bend + torso lean, blends smoothly on top of idle OR walk!)
  const pT = [0, 1 / 30, 2 / 30];
  const crouch_pose = makeAdditivePose('crouch_pose', [
    posTrack('hips', pT, [[0, 0.90, 0], [0, 0.62, -0.04], [0, 0.62, -0.04]]),
    quatTrack('torso', pT, [[0, 0, 0], [0.34, 0, 0], [0.34, 0, 0]]),
    quatTrack('legL', pT, [[0, 0, 0], [-0.72, 0, 0.06], [-0.72, 0, 0.06]]),
    quatTrack('shinL', pT, [[0, 0, 0], [1.18, 0, 0], [1.18, 0, 0]]),
    quatTrack('legR', pT, [[0, 0, 0], [-0.72, 0, -0.06], [-0.72, 0, -0.06]]),
    quatTrack('shinR', pT, [[0, 0, 0], [1.18, 0, 0], [1.18, 0, 0]]),
    quatTrack('armL', pT, [[0, 0, 0], [-0.18, 0, 0.12], [-0.18, 0, 0.12]]),
    quatTrack('armR', pT, [[0, 0, 0], [-0.18, 0, -0.12], [-0.18, 0, -0.12]]),
  ]);

  // 2. INSPECT POSE (leaning in, right hand raised to chin / visor examining car finish)
  const inspect_pose = makeAdditivePose('inspect_pose', [
    quatTrack('torso', pT, [[0, 0, 0], [0.22, -0.12, 0.04], [0.22, -0.12, 0.04]]),
    quatTrack('head', pT, [[0, 0, 0], [0.10, 0.12, -0.08], [0.10, 0.12, -0.08]]),
    quatTrack('armR', pT, [[0, 0, 0], [-0.95, 0.35, -0.25], [-0.95, 0.35, -0.25]]),
    quatTrack('forearmR', pT, [[0, 0, 0], [-1.35, 0, 0], [-1.35, 0, 0]]),
    quatTrack('armL', pT, [[0, 0, 0], [0.18, 0, 0.28], [0.18, 0, 0.28]]),
    quatTrack('forearmL', pT, [[0, 0, 0], [-0.75, 0, 0], [-0.75, 0, 0]]),
  ]);

  // 3. AGREE / NOD (looped additive head nod gesture)
  const aT = [0, 0.22, 0.44, 0.68, 0.92];
  const agree = new THREE.AnimationClip('agree', 0.92, [
    quatTrack('head', aT, [[0, 0, 0], [0.28, 0, 0], [-0.08, 0, 0], [0.24, 0, 0], [0, 0, 0]]),
    quatTrack('torso', aT, [[0, 0, 0], [0.05, 0, 0], [0, 0, 0], [0.04, 0, 0], [0, 0, 0]]),
  ]);
  THREE.AnimationUtils.makeClipAdditive(agree, 0, agree, 30);

  // 4. HEAD SHAKE (looped additive head shake)
  const hsT = [0, 0.2, 0.45, 0.7, 0.95];
  const headShake = new THREE.AnimationClip('headShake', 0.95, [
    quatTrack('head', hsT, [[0, 0, 0], [0, 0.36, 0], [0, -0.36, 0], [0, 0.24, 0], [0, 0, 0]]),
  ]);
  THREE.AnimationUtils.makeClipAdditive(headShake, 0, headShake, 30);

  // 5. WAVE / CHEER (additive arm raise & wave layered cleanly on top of idle or walk!)
  const wvT = [0, 0.25, 0.5, 0.75, 1.0, 1.25];
  const wave = new THREE.AnimationClip('wave', 1.25, [
    quatTrack('armR', wvT, [[0, 0, 0], [-2.25, 0, -0.55], [-2.35, 0, -0.25], [-2.25, 0, -0.62], [-2.35, 0, -0.28], [0, 0, 0]]),
    quatTrack('forearmR', wvT, [[0, 0, 0], [-0.65, 0, -0.25], [-0.35, 0, 0.25], [-0.65, 0, -0.25], [-0.35, 0, 0.25], [0, 0, 0]]),
    quatTrack('torso', wvT, [[0, 0, 0], [-0.04, -0.06, 0.06], [-0.04, -0.04, 0.03], [-0.04, -0.06, 0.06], [-0.04, -0.04, 0.03], [0, 0, 0]]),
  ]);
  THREE.AnimationUtils.makeClipAdditive(wave, 0, wave, 30);

  cachedClips = {
    base: { idle, walk, run },
    additive: { crouch_pose, inspect_pose, agree, headShake, wave },
  };
  return cachedClips;
}

/**
 * Three.js AnimationMixer controller implementing synchronized base-action crossfades
 * (`idle` <-> `walk` <-> `run`) + smooth additive overlay weights (`crouch_pose`,
 * `inspect_pose`, `agree`, `headShake`, `wave`).
 */
export class AdditiveHumanoidController {
  readonly mixer: THREE.AnimationMixer;
  private baseActions: Record<HumanoidBaseAction, THREE.AnimationAction>;
  private additiveActions: Record<HumanoidAdditiveAction, THREE.AnimationAction>;
  private currentBase: HumanoidBaseAction = 'idle';
  private additiveTargets: Record<HumanoidAdditiveAction, number> = {
    crouch_pose: 0,
    inspect_pose: 0,
    agree: 0,
    headShake: 0,
    wave: 0,
  };
  private additiveCurrent: Record<HumanoidAdditiveAction, number> = {
    crouch_pose: 0,
    inspect_pose: 0,
    agree: 0,
    headShake: 0,
    wave: 0,
  };
  private pulseTimers: Partial<Record<HumanoidAdditiveAction, number>> = {};

  constructor(root: THREE.Object3D) {
    const clips = getHumanoidClips();
    this.mixer = new THREE.AnimationMixer(root);

    const activate = (clip: THREE.AnimationClip, weight: number, blendMode: THREE.AnimationBlendMode) => {
      const action = this.mixer.clipAction(clip);
      action.blendMode = blendMode;
      action.enabled = true;
      action.setEffectiveTimeScale(1);
      action.setEffectiveWeight(weight);
      action.play();
      return action;
    };

    this.baseActions = {
      idle: activate(clips.base.idle, 1, THREE.NormalAnimationBlendMode),
      walk: activate(clips.base.walk, 0, THREE.NormalAnimationBlendMode),
      run: activate(clips.base.run, 0, THREE.NormalAnimationBlendMode),
    };
    this.additiveActions = {
      crouch_pose: activate(clips.additive.crouch_pose, 0, THREE.AdditiveAnimationBlendMode),
      inspect_pose: activate(clips.additive.inspect_pose, 0, THREE.AdditiveAnimationBlendMode),
      agree: activate(clips.additive.agree, 0, THREE.AdditiveAnimationBlendMode),
      headShake: activate(clips.additive.headShake, 0, THREE.AdditiveAnimationBlendMode),
      wave: activate(clips.additive.wave, 0, THREE.AdditiveAnimationBlendMode),
    };
  }

  get baseState(): HumanoidBaseAction {
    return this.currentBase;
  }

  /** Smoothly crossfade base action with Three.js time warping (`crossFadeTo(..., duration, true)`). */
  setBaseAction(next: HumanoidBaseAction, duration = 0.28): void {
    if (next === this.currentBase) return;
    const startAction = this.baseActions[this.currentBase];
    const endAction = this.baseActions[next];
    this.currentBase = next;

    endAction.enabled = true;
    endAction.setEffectiveTimeScale(1);
    endAction.setEffectiveWeight(1);
    endAction.time = 0;
    startAction.crossFadeTo(endAction, duration, true);
  }

  /** Set target blend weight (0..1) for any additive overlay layer. */
  setAdditiveWeight(name: HumanoidAdditiveAction, weight: number): void {
    this.additiveTargets[name] = Math.max(0, Math.min(1, weight));
  }

  /** Trigger a timed additive gesture (e.g., wave / agree / inspect) layered over current locomotion. */
  pulseAdditive(name: HumanoidAdditiveAction, durationSec = 1.6, weight = 1.0): void {
    const action = this.additiveActions[name];
    action.time = 0;
    this.additiveTargets[name] = Math.max(0, Math.min(1, weight));
    this.pulseTimers[name] = durationSec;
  }

  /** Step AnimationMixer and smoothly damp additive weights. */
  update(dt: number, locomotionSpeedScale = 1): void {
    const safeDt = Math.max(0, Math.min(0.06, dt));

    // Expire timed gesture pulses smoothly
    for (const key of Object.keys(this.pulseTimers) as HumanoidAdditiveAction[]) {
      const rem = this.pulseTimers[key];
      if (rem !== undefined && rem > 0) {
        const nextRem = rem - safeDt;
        if (nextRem <= 0) {
          delete this.pulseTimers[key];
          this.additiveTargets[key] = 0;
        } else {
          this.pulseTimers[key] = nextRem;
        }
      }
    }

    // Smoothly damp every additive layer weight via setEffectiveWeight()
    const blendK = 1 - Math.exp(-safeDt * 9.5);
    for (const key of Object.keys(this.additiveActions) as HumanoidAdditiveAction[]) {
      const cur = this.additiveCurrent[key];
      const tgt = this.additiveTargets[key];
      const next = Math.abs(tgt - cur) < 0.002 ? tgt : cur + (tgt - cur) * blendK;
      this.additiveCurrent[key] = next;
      const act = this.additiveActions[key];
      act.enabled = true;
      act.setEffectiveWeight(next);
    }

    // Scale walk/run speed slightly with actual travel velocity
    const activeBase = this.baseActions[this.currentBase];
    activeBase.setEffectiveTimeScale(this.currentBase === 'idle' ? 1 : Math.max(0.65, Math.min(1.5, locomotionSpeedScale)));

    this.mixer.update(safeDt);
  }

  dispose(): void {
    this.mixer.stopAllAction();
  }
}
