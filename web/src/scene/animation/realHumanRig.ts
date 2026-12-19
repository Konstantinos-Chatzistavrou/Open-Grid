// Real Photorealistic Rigged Human Avatar Loader & Three.js Additive Animation Mixer (Open Grid).
// Loads MIT-licensed Google/UCF VALID 114-bone skinned human GLBs (real anatomy, eyes, hair, PBR skin/clothing),
// computes exact world-axis-to-bone-local quaternion tracks so EVERY real human bone bends anatomically
// (lowering arms from T-pose, natural stride/knees, breathing, additive crouch/inspect/wave/nod/headShake),
// and mounts optional customizable racing helmet + HANS collar directly on the real Head & Spine2 bones!
import * as THREE from 'three/webgpu';
import { pubUrl } from '../../assetBase';
import { gltfLoader } from '../loaders';
import type { DriverAvatarProfile } from '../garage/avatarCustomizer';
import { getHumanModelUrl } from '../garage/avatarCustomizer';
import type { HumanoidAdditiveAction, HumanoidBaseAction } from './additiveHumanoid';

const _v3 = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();

interface BoneRestInfo {
  bone: THREE.Object3D;
  restLocalQ: THREE.Quaternion;
  restLocalPos: THREE.Vector3;
  parentWorldQ: THREE.Quaternion;
}

/**
 * Compute target local quaternion for `bone` when applying a sequence of world-space axis rotations
 * `(axis, angleRad)` on top of its rest bind pose — works regardless of FBX/glTF bone local axis conventions!
 */
function worldRotToBoneLocalQ(
  info: BoneRestInfo,
  rotations: Array<[number, number, number, number]>, // [ax, ay, az, angleRad] in character-root space
): THREE.Quaternion {
  const qWorld = new THREE.Quaternion();
  for (const [ax, ay, az, ang] of rotations) {
    if (Math.abs(ang) < 1e-6) continue;
    _v3.set(ax, ay, az).normalize();
    _qA.setFromAxisAngle(_v3, ang);
    qWorld.premultiply(_qA);
  }
  // qLocalDelta = parentWorldQ^-1 * qWorld * parentWorldQ
  _qInv.copy(info.parentWorldQ).invert();
  const qLocalDelta = _qInv.multiply(qWorld).multiply(info.parentWorldQ);
  return qLocalDelta.multiply(info.restLocalQ).normalize();
}

function makeBoneTrack(
  info: BoneRestInfo | undefined,
  times: number[],
  frames: Array<Array<[number, number, number, number]>>,
): THREE.QuaternionKeyframeTrack | null {
  if (!info) return null;
  const values: number[] = [];
  for (const rots of frames) {
    const q = worldRotToBoneLocalQ(info, rots);
    values.push(q.x, q.y, q.z, q.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${info.bone.name}.quaternion`, times, values);
}

function makeHipsPosTrack(
  info: BoneRestInfo | undefined,
  times: number[],
  offsetsWorldM: Array<[number, number, number]>,
): THREE.VectorKeyframeTrack | null {
  if (!info) return null;
  // VALID root Hips sits directly under scene root (world metres directly, scale 0.01 applies to children)
  const values: number[] = [];
  for (const [ox, oy, oz] of offsetsWorldM) {
    values.push(
      info.restLocalPos.x + ox,
      info.restLocalPos.y + oy,
      info.restLocalPos.z + oz,
    );
  }
  return new THREE.VectorKeyframeTrack(`${info.bone.name}.position`, times, values);
}

// Shared carbon weave texture for optional helmet / HANS collar
let cachedCarbonTex: THREE.CanvasTexture | null = null;
function getCarbonTex(): THREE.CanvasTexture | null {
  if (cachedCarbonTex) return cachedCarbonTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#181b22';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const d = ((x + y) / 8) % 2 === 0;
      ctx.fillStyle = d ? '#2b303c' : '#12151b';
      ctx.fillRect(x, y, 7, 3);
      ctx.fillStyle = d ? '#12151b' : '#262b36';
      ctx.fillRect(x, y + 4, 7, 3);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedCarbonTex = tex;
  return tex;
}

export class RealHumanDriverAvatar {
  readonly root = new THREE.Group();
  private modelWrap = new THREE.Group();
  private loadedModelId = '';
  private loadGen = 0;
  private isReady = false;

  private mixer: THREE.AnimationMixer | null = null;
  private baseActions: Partial<Record<HumanoidBaseAction, THREE.AnimationAction>> = {};
  private additiveActions: Partial<Record<HumanoidAdditiveAction, THREE.AnimationAction>> = {};
  private activeBase: HumanoidBaseAction = 'idle';
  private targetAddWeights: Record<HumanoidAdditiveAction, number> = {
    crouch_pose: 0,
    inspect_pose: 0,
    agree: 0,
    headShake: 0,
    wave: 0,
  };
  private currentAddWeights: Record<HumanoidAdditiveAction, number> = {
    crouch_pose: 0,
    inspect_pose: 0,
    agree: 0,
    headShake: 0,
    wave: 0,
  };
  private pulseTimers: Partial<Record<HumanoidAdditiveAction, number>> = {};

  private bones = new Map<string, BoneRestInfo>();
  private bodyMaterials: THREE.MeshStandardMaterial[] = [];
  private hairMaterials: THREE.MeshStandardMaterial[] = [];
  private hairMeshes: THREE.Object3D[] = [];

  // Optional 3D racing helmet & HANS collar mounted cleanly on the real human Head / Spine2 bones
  private helmetRoot: THREE.Group | null = null;
  private visorPivot: THREE.Group | null = null;
  private helmetMat: THREE.MeshStandardNodeMaterial | null = null;
  private accentMat: THREE.MeshStandardNodeMaterial | null = null;
  private visorMat: THREE.MeshStandardNodeMaterial | null = null;
  private hansRoot: THREE.Group | null = null;

  private pendingProfile: DriverAvatarProfile | null = null;

  constructor(profile: DriverAvatarProfile) {
    this.root.name = 'real_human_driver_root';
    this.modelWrap.name = 'real_human_wrap';
    this.root.add(this.modelWrap);
    this.pendingProfile = { ...profile };
    void this.ensureModel(profile.humanModelId);
  }

  get ready(): boolean {
    return this.isReady;
  }

  applyProfile(profile: DriverAvatarProfile): void {
    const prevId = this.pendingProfile?.humanModelId ?? '';
    this.pendingProfile = { ...profile };
    if (profile.humanModelId !== prevId && profile.humanModelId !== this.loadedModelId) {
      void this.ensureModel(profile.humanModelId);
      return;
    }
    this.applyStyleToLoadedModel(profile);
  }

  setBaseAction(next: HumanoidBaseAction, fadeSec = 0.26): void {
    if (!this.mixer || next === this.activeBase) return;
    const fromAct = this.baseActions[this.activeBase];
    const toAct = this.baseActions[next];
    if (!toAct) return;
    toAct.enabled = true;
    toAct.setEffectiveTimeScale(1);
    toAct.setEffectiveWeight(1);
    if (fromAct && fromAct !== toAct) {
      toAct.time = 0;
      fromAct.crossFadeTo(toAct, fadeSec, true);
    } else {
      toAct.play();
    }
    this.activeBase = next;
  }

  setAdditiveWeight(name: HumanoidAdditiveAction, weight: number): void {
    this.targetAddWeights[name] = Math.max(0, Math.min(1, weight));
  }

  pulseAdditive(name: HumanoidAdditiveAction, durationSec = 1.5, peakWeight = 1.0): void {
    const act = this.additiveActions[name];
    if (act) {
      act.time = 0;
      act.enabled = true;
    }
    this.targetAddWeights[name] = Math.max(0, Math.min(1, peakWeight));
    this.pulseTimers[name] = durationSec;
  }

  update(dt: number, speedScale = 1.0, headYawRel = 0, headPitch = 0): void {
    if (!this.mixer || !this.isReady) return;
    const clamped = Math.max(0, Math.min(0.06, dt));

    for (const key of Object.keys(this.pulseTimers) as HumanoidAdditiveAction[]) {
      const rem = this.pulseTimers[key];
      if (rem === undefined) continue;
      const next = rem - clamped;
      if (next <= 0) {
        delete this.pulseTimers[key];
        this.targetAddWeights[key] = 0;
      } else {
        this.pulseTimers[key] = next;
      }
    }

    const damp = Math.min(1, clamped * 11);
    for (const key of Object.keys(this.additiveActions) as HumanoidAdditiveAction[]) {
      const act = this.additiveActions[key];
      if (!act) continue;
      const cur = this.currentAddWeights[key];
      const tgt = this.targetAddWeights[key];
      const nw = cur + (tgt - cur) * damp;
      this.currentAddWeights[key] = Math.abs(nw - tgt) < 0.002 ? tgt : nw;
      act.setEffectiveWeight(this.currentAddWeights[key]);
    }

    const curBase = this.baseActions[this.activeBase];
    if (curBase) curBase.setEffectiveTimeScale(speedScale);

    this.mixer.update(clamped);

    // Apply live camera head-look smoothly on top of the real human Neck & Head bones!
    const neckInfo = this.bones.get('Neck');
    const headInfo = this.bones.get('Head');
    if (neckInfo) {
      const qNeck = worldRotToBoneLocalQ(neckInfo, [
        [0, 1, 0, THREE.MathUtils.clamp(headYawRel * 0.42, -0.45, 0.45)],
        [1, 0, 0, THREE.MathUtils.clamp(-headPitch * 0.35, -0.30, 0.30)],
      ]);
      // Multiply delta relative to rest onto current mixer quaternion
      _qB.copy(neckInfo.restLocalQ).invert().premultiply(qNeck);
      neckInfo.bone.quaternion.premultiply(_qB).normalize();
    }
    if (headInfo) {
      const qHead = worldRotToBoneLocalQ(headInfo, [
        [0, 1, 0, THREE.MathUtils.clamp(headYawRel * 0.58, -0.68, 0.68)],
        [1, 0, 0, THREE.MathUtils.clamp(-headPitch * 0.55, -0.42, 0.42)],
      ]);
      _qB.copy(headInfo.restLocalQ).invert().premultiply(qHead);
      headInfo.bone.quaternion.premultiply(_qB).normalize();
    }
  }

  private async ensureModel(modelId: string): Promise<void> {
    const gen = ++this.loadGen;
    const url = getHumanModelUrl(modelId, pubUrl);
    try {
      const loaded = await gltfLoader().loadAsync(url);
      if (gen !== this.loadGen) return;
      this.mountModel(loaded.scene, modelId);
    } catch (err) {
      console.warn('[RealHumanDriverAvatar] Failed to load', url, err);
      // Fallback to bundled offline local human if CDN is unreachable
      if (modelId !== 'driver_m_util' && gen === this.loadGen) {
        try {
          const fallback = await gltfLoader().loadAsync(pubUrl('assets/avatars/driver_m_util.glb'));
          if (gen === this.loadGen) this.mountModel(fallback.scene, 'driver_m_util');
        } catch { /* ignore */ }
      }
    }
  }

  private clearModel(): void {
    this.isReady = false;
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.baseActions = {};
    this.additiveActions = {};
    this.bones.clear();
    this.bodyMaterials = [];
    this.hairMaterials = [];
    this.hairMeshes = [];
    this.helmetRoot = null;
    this.visorPivot = null;
    this.hansRoot = null;
    this.helmetMat?.dispose(); this.helmetMat = null;
    this.accentMat?.dispose(); this.accentMat = null;
    this.visorMat?.dispose(); this.visorMat = null;
    while (this.modelWrap.children.length > 0) {
      const ch = this.modelWrap.children[0];
      ch.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.geometry?.dispose();
      });
      this.modelWrap.remove(ch);
    }
  }

  private mountModel(sceneRoot: THREE.Object3D, modelId: string): void {
    this.clearModel();
    this.loadedModelId = modelId;
    this.modelWrap.add(sceneRoot);
    this.modelWrap.updateMatrixWorld(true);

    // Inspect materials & enable crisp shadows
    sceneRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false; // SkinnedMesh safety
        if (/wig|hair/i.test(mesh.name)) this.hairMeshes.push(mesh);
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          const sm = m as THREE.MeshStandardMaterial;
          if (!sm || !sm.color) continue;
          if (/hair/i.test(sm.name)) {
            this.hairMaterials.push(sm);
          } else {
            this.bodyMaterials.push(sm);
          }
        }
      }
    });

    // Capture exact bind-pose world orientations of all key skeleton bones
    const targetBoneNames = [
      'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
      'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
      'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
      'LeftUpLeg', 'LeftLeg', 'LeftFoot',
      'RightUpLeg', 'RightLeg', 'RightFoot',
    ];
    for (const nm of targetBoneNames) {
      const bone = sceneRoot.getObjectByName(nm);
      if (bone && bone.parent) {
        const parentWorldQ = new THREE.Quaternion();
        bone.parent.getWorldQuaternion(parentWorldQ);
        this.bones.set(nm, {
          bone,
          restLocalQ: bone.quaternion.clone(),
          restLocalPos: bone.position.clone(),
          parentWorldQ,
        });
      }
    }

    // Attach optional racing helmet to real Head bone & optional carbon HANS to Spine2
    this.buildHelmetAndHans();

    // Build real-human AnimationMixer with warped base crossfades + makeClipAdditive pose/gesture layers!
    this.buildSkeletonAnimations(sceneRoot);

    this.isReady = true;
    if (this.pendingProfile) this.applyStyleToLoadedModel(this.pendingProfile);
  }

  private buildHelmetAndHans(): void {
    const headInfo = this.bones.get('Head');
    const spine2Info = this.bones.get('Spine2');
    const carbonTex = getCarbonTex();

    this.helmetMat = new THREE.MeshStandardNodeMaterial({ color: 0xf0f4f8, roughness: 0.16, metalness: 0.24 });
    this.accentMat = new THREE.MeshStandardNodeMaterial({ color: 0xff1f4b, roughness: 0.34, metalness: 0.22 });
    this.visorMat = new THREE.MeshStandardNodeMaterial({
      color: 0x0b1018,
      roughness: 0.05,
      metalness: 0.94,
      transparent: true,
      opacity: 0.90,
    });

    if (headInfo) {
      // VALID bones are in cm scale (Hips.scale = 0.01), so mount a metre-space wrapper (scale 100) aligned to character root!
      const mount = new THREE.Group();
      mount.name = 'driver_helmet_mount';
      const headWorldQ = new THREE.Quaternion();
      headInfo.bone.getWorldQuaternion(headWorldQ);
      mount.quaternion.copy(headWorldQ).invert();
      mount.scale.setScalar(100);
      mount.position.set(0, 7.5, 0);

      const shell = new THREE.Mesh(new THREE.SphereGeometry(0.148, 24, 18), this.helmetMat);
      shell.scale.set(0.95, 1.04, 1.10);
      shell.position.set(0, 0.03, 0.005);
      mount.add(shell);

      const chinBar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.136, 0.124, 0.078, 20, 1, true, -0.95, 1.9),
        this.helmetMat,
      );
      chinBar.position.set(0, -0.035, 0.025);
      mount.add(chinBar);

      const crest = new THREE.Mesh(new THREE.BoxGeometry(0.040, 0.034, 0.24), this.accentMat);
      crest.position.set(0, 0.165, -0.005);
      mount.add(crest);

      const spoiler = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.020, 0.072), this.accentMat);
      spoiler.position.set(0, 0.070, -0.142);
      spoiler.rotation.x = 0.25;
      mount.add(spoiler);

      const visorPivot = new THREE.Group();
      visorPivot.position.set(0, 0.042, 0.015);
      const visor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.146, 0.144, 0.092, 22, 1, true, -0.98, 1.96),
        this.visorMat,
      );
      visor.position.set(0, -0.005, 0.010);
      visorPivot.add(visor);
      mount.add(visorPivot);

      this.visorPivot = visorPivot;
      this.helmetRoot = mount;
      headInfo.bone.add(mount);
    }

    if (spine2Info) {
      const hans = new THREE.Group();
      hans.name = 'driver_hans_mount';
      const s2WorldQ = new THREE.Quaternion();
      spine2Info.bone.getWorldQuaternion(s2WorldQ);
      hans.quaternion.copy(s2WorldQ).invert();
      hans.scale.setScalar(100);
      hans.position.set(0, 21.0, 0);

      const carbonMat = new THREE.MeshStandardNodeMaterial({
        color: 0x262b35,
        roughness: 0.28,
        metalness: 0.38,
        map: carbonTex ?? undefined,
      });
      const yoke = new THREE.Mesh(new THREE.TorusGeometry(0.102, 0.022, 8, 18, Math.PI * 1.25), carbonMat);
      yoke.rotation.set(Math.PI / 2, 0, -Math.PI * 0.12);
      yoke.position.set(0, 0.03, -0.01);
      hans.add(yoke);
      for (const sx of [-0.09, 0.09]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.018, 0.21), carbonMat);
        arm.position.set(sx, 0.0, 0.075);
        arm.rotation.x = 0.28;
        hans.add(arm);
      }
      this.hansRoot = hans;
      spine2Info.bone.add(hans);
    }
  }

  private buildSkeletonAnimations(sceneRoot: THREE.Object3D): void {
    const b = (name: string) => this.bones.get(name);
    const add = (list: THREE.KeyframeTrack[], tr: THREE.KeyframeTrack | null) => { if (tr) list.push(tr); };

    // Natural arms-down rest pose from T-pose (LeftArm along +X -> -Z lowers; RightArm along -X -> +Z lowers)
    const armDownL = -1.30;
    const armDownR = 1.30;

    // 1. IDLE (2.6 s organic breathing, subtle weight shift, relaxed arms at sides)
    const iT = [0, 0.65, 1.3, 1.95, 2.6];
    const idleTracks: THREE.KeyframeTrack[] = [];
    add(idleTracks, makeHipsPosTrack(b('Hips'), iT, [[0, 0, 0], [0.006, 0.008, 0], [0, -0.004, 0], [-0.006, 0.007, 0], [0, 0, 0]]));
    add(idleTracks, makeBoneTrack(b('Spine1'), iT, [[[1, 0, 0, 0.02]], [[1, 0, 0, -0.01], [0, 1, 0, 0.02]], [[1, 0, 0, 0.03]], [[1, 0, 0, -0.01], [0, 1, 0, -0.02]], [[1, 0, 0, 0.02]]]));
    add(idleTracks, makeBoneTrack(b('LeftArm'), iT, [
      [[0, 0, 1, armDownL], [1, 0, 0, 0.05]],
      [[0, 0, 1, armDownL + 0.03], [1, 0, 0, 0.02]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.06]],
      [[0, 0, 1, armDownL + 0.02], [1, 0, 0, 0.02]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.05]],
    ]));
    add(idleTracks, makeBoneTrack(b('RightArm'), iT, [
      [[0, 0, 1, armDownR], [1, 0, 0, 0.05]],
      [[0, 0, 1, armDownR - 0.03], [1, 0, 0, 0.02]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.06]],
      [[0, 0, 1, armDownR - 0.02], [1, 0, 0, 0.02]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.05]],
    ]));
    add(idleTracks, makeBoneTrack(b('LeftForeArm'), iT, [[[1, 0, 0, -0.18]], [[1, 0, 0, -0.22]], [[1, 0, 0, -0.18]], [[1, 0, 0, -0.21]], [[1, 0, 0, -0.18]]]));
    add(idleTracks, makeBoneTrack(b('RightForeArm'), iT, [[[1, 0, 0, -0.18]], [[1, 0, 0, -0.22]], [[1, 0, 0, -0.18]], [[1, 0, 0, -0.21]], [[1, 0, 0, -0.18]]]));
    add(idleTracks, makeBoneTrack(b('LeftUpLeg'), iT, [[[0, 0, 1, 0.02]], [[0, 0, 1, 0.02]], [[0, 0, 1, 0.02]], [[0, 0, 1, 0.02]], [[0, 0, 1, 0.02]]]));
    add(idleTracks, makeBoneTrack(b('RightUpLeg'), iT, [[[0, 0, 1, -0.02]], [[0, 0, 1, -0.02]], [[0, 0, 1, -0.02]], [[0, 0, 1, -0.02]], [[0, 0, 1, -0.02]]]));
    add(idleTracks, makeBoneTrack(b('LeftLeg'), iT, [[[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]]]));
    add(idleTracks, makeBoneTrack(b('RightLeg'), iT, [[[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]], [[1, 0, 0, 0.04]]]));
    const idleClip = new THREE.AnimationClip('idle', 2.6, idleTracks);

    // 2. WALK (0.96 s natural human stride with knee flexion & opposite arm swing)
    const wT = [0, 0.24, 0.48, 0.72, 0.96];
    const walkTracks: THREE.KeyframeTrack[] = [];
    add(walkTracks, makeHipsPosTrack(b('Hips'), wT, [[0, -0.02, 0], [0, 0.02, 0], [0, -0.02, 0], [0, 0.02, 0], [0, -0.02, 0]]));
    add(walkTracks, makeBoneTrack(b('Hips'), wT, [[[0, 1, 0, 0.06]], [[0, 1, 0, 0]], [[0, 1, 0, -0.06]], [[0, 1, 0, 0]], [[0, 1, 0, 0.06]]]));
    add(walkTracks, makeBoneTrack(b('Spine1'), wT, [[[1, 0, 0, 0.05], [0, 1, 0, -0.07]], [[1, 0, 0, 0.03]], [[1, 0, 0, 0.05], [0, 1, 0, 0.07]], [[1, 0, 0, 0.03]], [[1, 0, 0, 0.05], [0, 1, 0, -0.07]]]));
    add(walkTracks, makeBoneTrack(b('LeftUpLeg'), wT, [[[1, 0, 0, -0.44]], [[1, 0, 0, 0.05]], [[1, 0, 0, 0.42]], [[1, 0, 0, -0.10]], [[1, 0, 0, -0.44]]]));
    add(walkTracks, makeBoneTrack(b('LeftLeg'), wT, [[[1, 0, 0, 0.12]], [[1, 0, 0, 0.10]], [[1, 0, 0, 0.24]], [[1, 0, 0, 0.72]], [[1, 0, 0, 0.12]]]));
    add(walkTracks, makeBoneTrack(b('RightUpLeg'), wT, [[[1, 0, 0, 0.42]], [[1, 0, 0, -0.10]], [[1, 0, 0, -0.44]], [[1, 0, 0, 0.05]], [[1, 0, 0, 0.42]]]));
    add(walkTracks, makeBoneTrack(b('RightLeg'), wT, [[[1, 0, 0, 0.24]], [[1, 0, 0, 0.72]], [[1, 0, 0, 0.12]], [[1, 0, 0, 0.10]], [[1, 0, 0, 0.24]]]));
    add(walkTracks, makeBoneTrack(b('LeftArm'), wT, [
      [[0, 0, 1, armDownL], [1, 0, 0, 0.34]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownL], [1, 0, 0, -0.32]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.34]],
    ]));
    add(walkTracks, makeBoneTrack(b('LeftForeArm'), wT, [[[1, 0, 0, -0.14]], [[1, 0, 0, -0.26]], [[1, 0, 0, -0.42]], [[1, 0, 0, -0.26]], [[1, 0, 0, -0.14]]]));
    add(walkTracks, makeBoneTrack(b('RightArm'), wT, [
      [[0, 0, 1, armDownR], [1, 0, 0, -0.32]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.34]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownR], [1, 0, 0, -0.32]],
    ]));
    add(walkTracks, makeBoneTrack(b('RightForeArm'), wT, [[[1, 0, 0, -0.42]], [[1, 0, 0, -0.26]], [[1, 0, 0, -0.14]], [[1, 0, 0, -0.26]], [[1, 0, 0, -0.42]]]));
    const walkClip = new THREE.AnimationClip('walk', 0.96, walkTracks);

    // 3. RUN (0.64 s athletic sprint)
    const rT = [0, 0.16, 0.32, 0.48, 0.64];
    const runTracks: THREE.KeyframeTrack[] = [];
    add(runTracks, makeHipsPosTrack(b('Hips'), rT, [[0, -0.05, 0], [0, 0.04, 0], [0, -0.05, 0], [0, 0.04, 0], [0, -0.05, 0]]));
    add(runTracks, makeBoneTrack(b('Spine1'), rT, [[[1, 0, 0, 0.16], [0, 1, 0, -0.12]], [[1, 0, 0, 0.13]], [[1, 0, 0, 0.16], [0, 1, 0, 0.12]], [[1, 0, 0, 0.13]], [[1, 0, 0, 0.16], [0, 1, 0, -0.12]]]));
    add(runTracks, makeBoneTrack(b('LeftUpLeg'), rT, [[[1, 0, 0, -0.78]], [[1, 0, 0, 0.08]], [[1, 0, 0, 0.68]], [[1, 0, 0, -0.22]], [[1, 0, 0, -0.78]]]));
    add(runTracks, makeBoneTrack(b('LeftLeg'), rT, [[[1, 0, 0, 0.24]], [[1, 0, 0, 0.18]], [[1, 0, 0, 0.48]], [[1, 0, 0, 1.15]], [[1, 0, 0, 0.24]]]));
    add(runTracks, makeBoneTrack(b('RightUpLeg'), rT, [[[1, 0, 0, 0.68]], [[1, 0, 0, -0.22]], [[1, 0, 0, -0.78]], [[1, 0, 0, 0.08]], [[1, 0, 0, 0.68]]]));
    add(runTracks, makeBoneTrack(b('RightLeg'), rT, [[[1, 0, 0, 0.48]], [[1, 0, 0, 1.15]], [[1, 0, 0, 0.24]], [[1, 0, 0, 0.18]], [[1, 0, 0, 0.48]]]));
    add(runTracks, makeBoneTrack(b('LeftArm'), rT, [
      [[0, 0, 1, armDownL], [1, 0, 0, 0.68]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownL], [1, 0, 0, -0.68]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownL], [1, 0, 0, 0.68]],
    ]));
    add(runTracks, makeBoneTrack(b('LeftForeArm'), rT, [[[1, 0, 0, -0.75]], [[1, 0, 0, -0.92]], [[1, 0, 0, -1.08]], [[1, 0, 0, -0.92]], [[1, 0, 0, -0.75]]]));
    add(runTracks, makeBoneTrack(b('RightArm'), rT, [
      [[0, 0, 1, armDownR], [1, 0, 0, -0.68]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.68]],
      [[0, 0, 1, armDownR], [1, 0, 0, 0.04]],
      [[0, 0, 1, armDownR], [1, 0, 0, -0.68]],
    ]));
    add(runTracks, makeBoneTrack(b('RightForeArm'), rT, [[[1, 0, 0, -1.08]], [[1, 0, 0, -0.92]], [[1, 0, 0, -0.75]], [[1, 0, 0, -0.92]], [[1, 0, 0, -1.08]]]));
    const runClip = new THREE.AnimationClip('run', 0.64, runTracks);

    // ---- ADDITIVE LAYERS (converted via THREE.AnimationUtils.makeClipAdditive + subclip!) ----
    const poseT = [0, 1 / 30, 2 / 30];
    const buildAdditivePose = (name: string, tracks: THREE.KeyframeTrack[]) => {
      let clip = new THREE.AnimationClip(name, -1, tracks);
      THREE.AnimationUtils.makeClipAdditive(clip);
      clip = THREE.AnimationUtils.subclip(clip, name, 1, 2, 30);
      return clip;
    };

    const crouchTracks: THREE.KeyframeTrack[] = [];
    add(crouchTracks, makeHipsPosTrack(b('Hips'), poseT, [[0, 0, 0], [0, -0.34, -0.04], [0, -0.34, -0.04]]));
    add(crouchTracks, makeBoneTrack(b('Spine1'), poseT, [[], [[1, 0, 0, 0.24]], [[1, 0, 0, 0.24]]]));
    add(crouchTracks, makeBoneTrack(b('LeftUpLeg'), poseT, [[], [[1, 0, 0, -0.66]], [[1, 0, 0, -0.66]]]));
    add(crouchTracks, makeBoneTrack(b('RightUpLeg'), poseT, [[], [[1, 0, 0, -0.66]], [[1, 0, 0, -0.66]]]));
    add(crouchTracks, makeBoneTrack(b('LeftLeg'), poseT, [[], [[1, 0, 0, 1.08]], [[1, 0, 0, 1.08]]]));
    add(crouchTracks, makeBoneTrack(b('RightLeg'), poseT, [[], [[1, 0, 0, 1.08]], [[1, 0, 0, 1.08]]]));
    const crouchClip = buildAdditivePose('crouch_pose', crouchTracks);

    const inspectTracks: THREE.KeyframeTrack[] = [];
    add(inspectTracks, makeBoneTrack(b('Spine1'), poseT, [[], [[1, 0, 0, 0.20], [0, 1, 0, -0.10]], [[1, 0, 0, 0.20], [0, 1, 0, -0.10]]]));
    add(inspectTracks, makeBoneTrack(b('RightArm'), poseT, [[], [[1, 0, 0, -0.45]], [[1, 0, 0, -0.45]]]));
    add(inspectTracks, makeBoneTrack(b('RightForeArm'), poseT, [[], [[1, 0, 0, -0.95]], [[1, 0, 0, -0.95]]]));
    const inspectClip = buildAdditivePose('inspect_pose', inspectTracks);

    const waveT = [0, 0.25, 0.55, 0.85, 1.15, 1.45];
    const waveTracks: THREE.KeyframeTrack[] = [];
    add(waveTracks, makeBoneTrack(b('RightArm'), waveT, [
      [],
      [[0, 0, 1, -2.15], [1, 0, 0, -0.25]],
      [[0, 0, 1, -2.25], [1, 0, 0, -0.25]],
      [[0, 0, 1, -2.05], [1, 0, 0, -0.25]],
      [[0, 0, 1, -2.20], [1, 0, 0, -0.25]],
      [],
    ]));
    add(waveTracks, makeBoneTrack(b('RightForeArm'), waveT, [
      [],
      [[0, 0, 1, 0.35]],
      [[0, 0, 1, -0.45]],
      [[0, 0, 1, 0.40]],
      [[0, 0, 1, -0.35]],
      [],
    ]));
    const waveClip = new THREE.AnimationClip('wave', 1.45, waveTracks);
    THREE.AnimationUtils.makeClipAdditive(waveClip);

    const nodT = [0, 0.22, 0.44, 0.66, 0.90];
    const agreeTracks: THREE.KeyframeTrack[] = [];
    add(agreeTracks, makeBoneTrack(b('Head'), nodT, [[], [[1, 0, 0, 0.24]], [[1, 0, 0, -0.06]], [[1, 0, 0, 0.20]], []]));
    const agreeClip = new THREE.AnimationClip('agree', 0.90, agreeTracks);
    THREE.AnimationUtils.makeClipAdditive(agreeClip);

    const shakeTracks: THREE.KeyframeTrack[] = [];
    add(shakeTracks, makeBoneTrack(b('Head'), nodT, [[], [[0, 1, 0, 0.30]], [[0, 1, 0, -0.30]], [[0, 1, 0, 0.20]], []]));
    const headShakeClip = new THREE.AnimationClip('headShake', 0.90, shakeTracks);
    THREE.AnimationUtils.makeClipAdditive(headShakeClip);

    this.mixer = new THREE.AnimationMixer(sceneRoot);
    const bases: Record<HumanoidBaseAction, THREE.AnimationClip> = { idle: idleClip, walk: walkClip, run: runClip };
    for (const [k, clip] of Object.entries(bases) as Array<[HumanoidBaseAction, THREE.AnimationClip]>) {
      const act = this.mixer.clipAction(clip);
      act.enabled = true;
      act.setEffectiveTimeScale(1);
      act.setEffectiveWeight(k === 'idle' ? 1 : 0);
      act.play();
      this.baseActions[k] = act;
    }

    const adds: Record<HumanoidAdditiveAction, THREE.AnimationClip> = {
      crouch_pose: crouchClip,
      inspect_pose: inspectClip,
      wave: waveClip,
      agree: agreeClip,
      headShake: headShakeClip,
    };
    for (const [k, clip] of Object.entries(adds) as Array<[HumanoidAdditiveAction, THREE.AnimationClip]>) {
      const act = this.mixer.clipAction(clip);
      act.enabled = true;
      act.setEffectiveTimeScale(1);
      act.setEffectiveWeight(0);
      act.play();
      this.additiveActions[k] = act;
    }
    this.activeBase = 'idle';
  }

  private applyStyleToLoadedModel(p: DriverAvatarProfile): void {
    const carbonTex = getCarbonTex();

    // Outfit / Hair tint (keeps original photorealistic skin & clothing textures when set to '#ffffff' natural!)
    for (const m of this.bodyMaterials) {
      m.color.set(p.outfitTint || '#ffffff');
    }
    for (const m of this.hairMaterials) {
      m.color.set(p.hairTint || '#ffffff');
    }
    for (const hm of this.hairMeshes) {
      // Tuck hair neatly when wearing a full racing helmet so it never clips through the shell!
      hm.visible = p.helmetMode === 'off';
    }

    // Optional racing helmet & HANS collar
    if (this.helmetRoot && this.helmetMat && this.accentMat && this.visorMat && this.visorPivot) {
      this.helmetRoot.visible = p.helmetMode !== 'off';
      this.visorPivot.rotation.x = p.helmetMode === 'visor_up' ? -0.78 : 0.0;
      this.helmetMat.color.set(p.helmetFinish === 'carbon' ? '#2c323d' : p.helmetColor);
      this.helmetMat.map = p.helmetFinish === 'carbon' ? carbonTex : null;
      this.helmetMat.roughness = p.helmetFinish === 'matte' ? 0.68 : p.helmetFinish === 'carbon' ? 0.24 : 0.14;
      this.helmetMat.metalness = p.helmetFinish === 'matte' ? 0.08 : p.helmetFinish === 'carbon' ? 0.36 : 0.26;
      this.helmetMat.needsUpdate = true;
      this.accentMat.color.set(p.accentColor);
      this.visorMat.color.set(p.visorTint);
      this.visorMat.opacity = p.visorTint.toLowerCase() === '#9eb6cc' ? 0.42 : 0.90;
    }
    if (this.hansRoot) {
      this.hansRoot.visible = p.hansDevice;
    }

    // Height & build scaling (preserves feet firmly on y = 0!)
    const hScale = THREE.MathUtils.clamp(p.heightScale || 1.0, 0.90, 1.10);
    const wScale = p.build === 'broad' ? 1.06 : p.build === 'lean' ? 0.94 : 1.0;
    this.modelWrap.scale.set(hScale * wScale, hScale, hScale * wScale);
  }

  dispose(): void {
    this.clearModel();
    this.root.removeFromParent();
  }
}
