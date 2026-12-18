// Three.js Additive Animation Blending & Synchronized Base-Action Crossfade Rig for Open Grid.
// Implements the exact Three.js `webgl_animation_skinning_additive_blending` pattern:
// - Named articulated joint hierarchy (hips -> spine/chest -> head, 2-segment arms & legs)
// - THREE.AnimationMixer with base actions (idle, walk, run) using warped crossFadeTo()
// - Additive pose & gesture layers converted via THREE.AnimationUtils.makeClipAdditive()
//   and THREE.AnimationUtils.subclip() with smooth per-frame effectiveWeight blending.
import * as THREE from 'three/webgpu';
import { skinOf } from '../driver';
import type { AvatarGear } from '../../carMeet';
import { DEFAULT_AVATAR_PROFILE, type DriverAvatarProfile } from '../garage/avatarCustomizer';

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
  applyProfile(profile: DriverAvatarProfile): void;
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

// ---- Procedural Photorealistic PBR Motorsport Textures (Nomex Suit, 3K Carbon, Back Number) ----
let cachedNomexBump: THREE.CanvasTexture | null = null;
let cachedCarbonTex: THREE.CanvasTexture | null = null;

function getNomexSuitBump(): THREE.CanvasTexture | null {
  if (cachedNomexBump) return cachedNomexBump;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 256, 256);
  // Quilted FIA Nomex diamond stitching + fine horizontal fireproof weave
  ctx.strokeStyle = '#4c4c4c';
  ctx.lineWidth = 2;
  for (let i = -256; i < 512; i += 24) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 256, 256); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(i + 256, 0); ctx.lineTo(i, 256); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1;
  for (let y = 0; y < 256; y += 4) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(256, y); ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  cachedNomexBump = tex;
  return tex;
}

function getCarbonWeaveTex(): THREE.CanvasTexture | null {
  if (cachedCarbonTex) return cachedCarbonTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#181b22';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const diag = ((x + y) / 8) % 2 === 0;
      ctx.fillStyle = diag ? '#2b303c' : '#12151b';
      ctx.fillRect(x, y, 7, 3);
      ctx.fillStyle = diag ? '#12151b' : '#262b36';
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

function makeNumberPatchTex(numText: string, bgHex: string, fgHex: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = fgHex;
  ctx.lineWidth = 10;
  ctx.strokeRect(14, 14, 228, 228);
  ctx.fillStyle = fgHex;
  ctx.font = 'italic 900 132px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText((numText || '07').slice(0, 2), 128, 134);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Build a photorealistic sculpted PBR motorsport human driver with 2-segment limbs, customizable face/hair/helmet & AnimationMixer joints. */
export function buildArticulatedHumanoid(skinId = 'classic', gear?: AvatarGear): ArticulatedHumanoidRig {
  const root = new THREE.Group();
  root.name = 'humanoid_root';

  const nomexBump = getNomexSuitBump();
  const carbonTex = getCarbonWeaveTex();

  const suitMat = new THREE.MeshStandardNodeMaterial({
    color: 0x1b2029,
    roughness: 0.76,
    metalness: 0.05,
    bumpMap: nomexBump ?? undefined,
    bumpScale: 0.012,
  });
  const helmetMat = new THREE.MeshStandardNodeMaterial({ color: 0xf0f4f8, roughness: 0.16, metalness: 0.24 });
  const accentMat = new THREE.MeshStandardNodeMaterial({ color: 0xff1f4b, roughness: 0.36, metalness: 0.22 });
  const visorMat = new THREE.MeshStandardNodeMaterial({
    color: 0x0b1018,
    roughness: 0.05,
    metalness: 0.94,
    transparent: true,
    opacity: 0.92,
  });
  const gloveMat = new THREE.MeshStandardNodeMaterial({ color: 0x15181f, roughness: 0.82, metalness: 0.06 });
  const bootMat = new THREE.MeshStandardNodeMaterial({ color: 0x111318, roughness: 0.58, metalness: 0.14 });
  const soleMat = new THREE.MeshStandardNodeMaterial({ color: 0x0b0c10, roughness: 0.92, metalness: 0.02 });
  const skinMat = new THREE.MeshStandardNodeMaterial({ color: 0xcf9872, roughness: 0.58, metalness: 0.02 });
  const lipMat = new THREE.MeshStandardNodeMaterial({ color: 0xa6695b, roughness: 0.52, metalness: 0.02 });
  const hairMat = new THREE.MeshStandardNodeMaterial({ color: 0x2a1d15, roughness: 0.74, metalness: 0.05 });
  const scleraMat = new THREE.MeshStandardNodeMaterial({ color: 0xf2f0ec, roughness: 0.25, metalness: 0.0 });
  const irisMat = new THREE.MeshStandardNodeMaterial({ color: 0x5c3c22, roughness: 0.18, metalness: 0.08 });
  const pupilMat = new THREE.MeshStandardNodeMaterial({ color: 0x06070a, roughness: 0.1, metalness: 0.1 });
  const carbonMat = new THREE.MeshStandardNodeMaterial({
    color: 0x262b35,
    roughness: 0.28,
    metalness: 0.38,
    map: carbonTex ?? undefined,
  });
  const numberMat = new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.68, metalness: 0.05 });

  const hips = new THREE.Group();
  hips.name = 'hips';
  hips.position.set(0, 0.90, 0);
  root.add(hips);

  // Sculpted pelvis + FIA waist belt + buckle
  const pelvis = new THREE.Mesh(new THREE.CapsuleGeometry(0.145, 0.12, 6, 14), suitMat);
  pelvis.rotation.z = Math.PI / 2;
  pelvis.scale.set(0.88, 1.0, 0.78);
  pelvis.position.y = 0.01;
  hips.add(pelvis);

  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.168, 0.172, 0.052, 18), gloveMat);
  belt.scale.set(1.12, 1, 0.72);
  belt.position.y = 0.06;
  hips.add(belt);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.044, 0.022), accentMat);
  buckle.position.set(0, 0.06, 0.128);
  hips.add(buckle);

  // 2-segment sculpted legs: thigh -> knee pad -> calf -> articulated racing boot + sole
  const thighGeo = new THREE.CylinderGeometry(0.090, 0.072, 0.40, 14);
  const kneeGeo = new THREE.SphereGeometry(0.072, 12, 10);
  const shinGeo = new THREE.CylinderGeometry(0.069, 0.053, 0.38, 14);
  const stripeGeo = new THREE.BoxGeometry(0.026, 0.34, 0.042);
  const bootUpperGeo = new THREE.CapsuleGeometry(0.054, 0.11, 5, 10);
  const bootSoleGeo = new THREE.BoxGeometry(0.112, 0.032, 0.265);

  const makeLeg = (name: string, shinName: string, sx: number) => {
    const leg = new THREE.Group();
    leg.name = name;
    leg.position.set(sx, -0.02, 0);
    const thigh = new THREE.Mesh(thighGeo, suitMat);
    thigh.position.y = -0.20;
    leg.add(thigh);
    const stripe = new THREE.Mesh(stripeGeo, accentMat);
    stripe.position.set(sx > 0 ? 0.078 : -0.078, -0.20, 0);
    leg.add(stripe);

    const shin = new THREE.Group();
    shin.name = shinName;
    shin.position.set(0, -0.41, 0);
    const knee = new THREE.Mesh(kneeGeo, suitMat);
    knee.scale.set(0.95, 0.9, 1.04);
    shin.add(knee);
    const calf = new THREE.Mesh(shinGeo, suitMat);
    calf.position.y = -0.20;
    shin.add(calf);
    const calfStripe = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.26, 0.034), accentMat);
    calfStripe.position.set(sx > 0 ? 0.060 : -0.060, -0.18, 0);
    shin.add(calfStripe);

    const boot = new THREE.Mesh(bootUpperGeo, bootMat);
    boot.rotation.x = Math.PI / 2;
    boot.position.set(0, -0.405, 0.052);
    shin.add(boot);
    const ankle = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.058, 0.09, 12), bootMat);
    ankle.position.set(0, -0.37, 0.0);
    shin.add(ankle);
    const sole = new THREE.Mesh(bootSoleGeo, soleMat);
    sole.position.set(0, -0.452, 0.050);
    shin.add(sole);

    leg.add(shin);
    hips.add(leg);
    return { leg, shin };
  };

  const { leg: legL, shin: shinL } = makeLeg('legL', 'shinL', -0.115);
  const { leg: legR, shin: shinR } = makeLeg('legR', 'shinR', 0.115);

  // Sculpted athletic torso (contoured waist -> ribcage -> broad shoulders + FIA epaulettes + back number plate)
  const torso = new THREE.Group();
  torso.name = 'torso';
  torso.position.set(0, 0.06, 0);

  const abdomen = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.158, 0.24, 18), suitMat);
  abdomen.scale.set(1.14, 1, 0.72);
  abdomen.position.y = 0.13;
  torso.add(abdomen);

  const upperChest = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.174, 0.26, 18), suitMat);
  upperChest.scale.set(1.16, 1, 0.72);
  upperChest.position.y = 0.36;
  torso.add(upperChest);

  const shoulderYoke = new THREE.Mesh(new THREE.CapsuleGeometry(0.088, 0.30, 6, 14), suitMat);
  shoulderYoke.rotation.z = Math.PI / 2;
  shoulderYoke.position.set(0, 0.47, 0);
  torso.add(shoulderYoke);

  // Accent chest chevron + shoulder extraction epaulettes
  const chestStripe = new THREE.Mesh(new THREE.CylinderGeometry(0.207, 0.198, 0.072, 18), accentMat);
  chestStripe.scale.set(1.17, 1, 0.73);
  chestStripe.position.y = 0.38;
  torso.add(chestStripe);

  for (const sx of [-0.17, 0.17]) {
    const ep = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.022, 0.052), accentMat);
    ep.position.set(sx, 0.545, 0.0);
    ep.rotation.z = sx > 0 ? -0.18 : 0.18;
    torso.add(ep);
  }

  // Racing number patch on back of suit
  const backNumber = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), numberMat);
  backNumber.position.set(0, 0.34, -0.152);
  backNumber.rotation.y = Math.PI;
  torso.add(backNumber);

  // High FIA fireproof suit collar + optional carbon HANS device
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.102, 0.082, 16), gloveMat);
  collar.position.y = 0.54;
  torso.add(collar);

  const hansGroup = new THREE.Group();
  hansGroup.name = 'hans_device';
  const hansCollar = new THREE.Mesh(new THREE.TorusGeometry(0.098, 0.022, 8, 18, Math.PI * 1.2), carbonMat);
  hansCollar.rotation.set(Math.PI / 2, 0, -Math.PI * 0.1);
  hansCollar.position.set(0, 0.56, -0.02);
  hansGroup.add(hansCollar);
  for (const sx of [-0.085, 0.085]) {
    const hansArm = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.018, 0.20), carbonMat);
    hansArm.position.set(sx, 0.525, 0.06);
    hansArm.rotation.x = 0.25;
    hansGroup.add(hansArm);
  }
  torso.add(hansGroup);
  hips.add(torso);

  // 2-segment sculpted arms: shoulder deltoid -> bicep -> elbow -> forearm -> racing glove with thumb & fingers
  const deltoidGeo = new THREE.SphereGeometry(0.074, 12, 10);
  const upperArmGeo = new THREE.CylinderGeometry(0.060, 0.050, 0.26, 12);
  const elbowGeo = new THREE.SphereGeometry(0.049, 10, 8);
  const forearmGeo = new THREE.CylinderGeometry(0.049, 0.040, 0.24, 12);
  const cuffGeo = new THREE.CylinderGeometry(0.046, 0.044, 0.052, 12);
  const palmGeo = new THREE.BoxGeometry(0.046, 0.086, 0.076);
  const thumbGeo = new THREE.CapsuleGeometry(0.014, 0.034, 4, 6);

  const makeArm = (name: string, forearmName: string, sx: number) => {
    const arm = new THREE.Group();
    arm.name = name;
    arm.position.set(sx, 0.47, 0);
    const delt = new THREE.Mesh(deltoidGeo, suitMat);
    arm.add(delt);
    const upper = new THREE.Mesh(upperArmGeo, suitMat);
    upper.position.y = -0.14;
    arm.add(upper);

    const forearm = new THREE.Group();
    forearm.name = forearmName;
    forearm.position.set(0, -0.28, 0);
    forearm.add(new THREE.Mesh(elbowGeo, suitMat));
    const lower = new THREE.Mesh(forearmGeo, suitMat);
    lower.position.y = -0.12;
    forearm.add(lower);
    const cuff = new THREE.Mesh(cuffGeo, accentMat);
    cuff.position.y = -0.22;
    forearm.add(cuff);
    const palm = new THREE.Mesh(palmGeo, gloveMat);
    palm.position.set(0, -0.275, 0.01);
    forearm.add(palm);
    const thumb = new THREE.Mesh(thumbGeo, gloveMat);
    thumb.position.set(sx > 0 ? -0.028 : 0.028, -0.265, 0.038);
    thumb.rotation.x = 0.55;
    forearm.add(thumb);

    arm.add(forearm);
    torso.add(arm);
    return { arm, forearm };
  };

  const { arm: armL, forearm: forearmL } = makeArm('armL', 'forearmL', -0.265);
  const { arm: armR, forearm: forearmR } = makeArm('armR', 'forearmR', 0.265);

  // ---- Head (`head` animated by AnimationMixer clips; `headAim` child applies manual camera head-look!) ----
  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.59, 0);
  const headAim = new THREE.Group();
  headAim.name = 'headAim';
  head.add(headAim);

  // Photorealistic sculpted human head (visible when helmet is off or visor is up!)
  const humanHeadGroup = new THREE.Group();
  humanHeadGroup.name = 'human_head';
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.062, 0.10, 14), skinMat);
  neck.position.set(0, 0.01, -0.005);
  humanHeadGroup.add(neck);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.108, 22, 18), skinMat);
  cranium.scale.set(0.88, 1.06, 0.98);
  cranium.position.set(0, 0.115, 0.0);
  humanHeadGroup.add(cranium);

  const jaw = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.052, 0.082, 14), skinMat);
  jaw.scale.set(0.95, 1, 0.96);
  jaw.position.set(0, 0.058, 0.022);
  humanHeadGroup.add(jaw);

  const chin = new THREE.Mesh(new THREE.SphereGeometry(0.044, 12, 10), skinMat);
  chin.scale.set(0.92, 0.78, 0.92);
  chin.position.set(0, 0.028, 0.044);
  humanHeadGroup.add(chin);

  // Nose bridge + nostrils
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.017, 0.046, 10), skinMat);
  nose.rotation.x = Math.PI * 0.42;
  nose.position.set(0, 0.098, 0.104);
  humanHeadGroup.add(nose);

  // Ears
  for (const sx of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), skinMat);
    ear.scale.set(0.45, 1.25, 0.75);
    ear.position.set(sx * 0.094, 0.102, -0.004);
    humanHeadGroup.add(ear);
  }

  // Detailed eyes (sclera + colored iris + pupil + eyebrows) & mouth
  for (const sx of [-0.035, 0.035]) {
    const eyeSocket = new THREE.Group();
    eyeSocket.position.set(sx, 0.118, 0.088);
    const sclera = new THREE.Mesh(new THREE.SphereGeometry(0.0155, 12, 10), scleraMat);
    eyeSocket.add(sclera);
    const iris = new THREE.Mesh(new THREE.SphereGeometry(0.0095, 10, 8), irisMat);
    iris.position.z = 0.010;
    eyeSocket.add(iris);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.0052, 8, 8), pupilMat);
    pupil.position.z = 0.0145;
    eyeSocket.add(pupil);
    humanHeadGroup.add(eyeSocket);

    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.0085, 0.012), hairMat);
    brow.position.set(sx, 0.140, 0.094);
    brow.rotation.z = sx < 0 ? 0.08 : -0.08;
    humanHeadGroup.add(brow);
  }
  const mouth = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.028, 4, 8), lipMat);
  mouth.rotation.z = Math.PI / 2;
  mouth.position.set(0, 0.058, 0.088);
  humanHeadGroup.add(mouth);

  // Hair styles (toggled cleanly by profile.hairStyle when helmet is off)
  const hairGroups: Record<string, THREE.Group> = {};
  const addHair = (style: string, buildFn: (g: THREE.Group) => void) => {
    const g = new THREE.Group();
    g.name = `hair_${style}`;
    buildFn(g);
    humanHeadGroup.add(g);
    hairGroups[style] = g;
  };
  addHair('fade', (g) => {
    const top = new THREE.Mesh(new THREE.SphereGeometry(0.106, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat);
    top.scale.set(0.90, 1.05, 1.02);
    top.position.set(0, 0.128, -0.006);
    g.add(top);
    const fringe = new THREE.Mesh(new THREE.CapsuleGeometry(0.028, 0.09, 5, 10), hairMat);
    fringe.rotation.z = Math.PI / 2;
    fringe.position.set(0, 0.195, 0.056);
    g.add(fringe);
  });
  addHair('slick', (g) => {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.110, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.64), hairMat);
    cap.scale.set(0.92, 1.04, 1.10);
    cap.position.set(0, 0.126, -0.014);
    g.add(cap);
  });
  addHair('crew', (g) => {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.107, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat);
    cap.scale.set(0.89, 1.02, 1.00);
    cap.position.set(0, 0.122, -0.004);
    g.add(cap);
  });
  addHair('wavy', (g) => {
    const base = new THREE.Mesh(new THREE.SphereGeometry(0.115, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.68), hairMat);
    base.scale.set(0.96, 1.08, 1.06);
    base.position.set(0, 0.126, -0.012);
    g.add(base);
    for (let i = -2; i <= 2; i++) {
      const tuft = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), hairMat);
      tuft.position.set(i * 0.032, 0.215 - Math.abs(i) * 0.012, 0.045 - Math.abs(i) * 0.01);
      g.add(tuft);
    }
  });
  addHair('ponytail', (g) => {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.109, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.66), hairMat);
    cap.scale.set(0.91, 1.06, 1.03);
    cap.position.set(0, 0.124, -0.008);
    g.add(cap);
    const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.028, 0.16, 6, 10), hairMat);
    tail.position.set(0, 0.095, -0.125);
    tail.rotation.x = 0.42;
    g.add(tail);
  });
  addHair('bald', () => { /* clean shaven */ });

  headAim.add(humanHeadGroup);

  // Full-Face Snell/FIA Carbon-Composite Racing Helmet + Articulated Pivoting Visor!
  const helmetGroup = new THREE.Group();
  helmetGroup.name = 'racing_helmet';
  const helmetShell = new THREE.Mesh(new THREE.SphereGeometry(0.146, 24, 18), helmetMat);
  helmetShell.position.y = 0.108;
  helmetShell.scale.set(0.94, 1.03, 1.08);
  helmetGroup.add(helmetShell);

  const chinBar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.132, 0.122, 0.072, 20, 1, true, -0.95, 1.9),
    helmetMat,
  );
  chinBar.position.set(0, 0.048, 0.024);
  helmetGroup.add(chinBar);

  const aeroSpoiler = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.022, 0.075), accentMat);
  aeroSpoiler.position.set(0, 0.145, -0.138);
  aeroSpoiler.rotation.x = 0.25;
  helmetGroup.add(aeroSpoiler);

  const crest = new THREE.Mesh(new THREE.BoxGeometry(0.040, 0.036, 0.24), accentMat);
  crest.position.set(0, 0.232, -0.01);
  helmetGroup.add(crest);

  const visorPivot = new THREE.Group();
  visorPivot.name = 'visor_pivot';
  visorPivot.position.set(0, 0.120, 0.012);
  const visor = new THREE.Mesh(
    new THREE.CylinderGeometry(0.142, 0.140, 0.088, 22, 1, true, -0.98, 1.96),
    visorMat,
  );
  visor.position.set(0, -0.004, 0.010);
  visorPivot.add(visor);
  helmetGroup.add(visorPivot);

  headAim.add(helmetGroup);
  torso.add(head);

  let currentSkinKey = '';
  let lastNumKey = '';
  let activeProfile: DriverAvatarProfile = { ...DEFAULT_AVATAR_PROFILE };

  const applyProfile = (p: DriverAvatarProfile) => {
    activeProfile = { ...p };
    suitMat.color.set(p.suitColor);
    accentMat.color.set(p.accentColor);
    visorMat.color.set(p.visorTint);
    visorMat.opacity = p.visorTint.toLowerCase() === '#9eb6cc' ? 0.42 : 0.90;
    gloveMat.color.set(p.glovesColor);
    bootMat.color.set(p.bootsColor);
    skinMat.color.set(p.skinTone);
    hairMat.color.set(p.hairColor);
    irisMat.color.set(p.eyeColor);

    // Helmet finish (gloss / 3K carbon / matte stealth)
    helmetMat.color.set(p.helmetFinish === 'carbon' ? '#2c323d' : p.helmetColor);
    helmetMat.map = p.helmetFinish === 'carbon' ? carbonTex : null;
    helmetMat.roughness = p.helmetFinish === 'matte' ? 0.68 : p.helmetFinish === 'carbon' ? 0.24 : 0.14;
    helmetMat.metalness = p.helmetFinish === 'matte' ? 0.08 : p.helmetFinish === 'carbon' ? 0.36 : 0.26;
    helmetMat.needsUpdate = true;

    // Helmet mode: closed | visor_up (open visor showing face/eyes!) | off (full human head + hair!)
    helmetGroup.visible = p.helmetMode !== 'off';
    visorPivot.rotation.x = p.helmetMode === 'visor_up' ? -0.78 : 0.0;
    humanHeadGroup.visible = p.helmetMode !== 'closed';
    for (const [style, grp] of Object.entries(hairGroups)) {
      grp.visible = p.helmetMode === 'off' && style === p.hairStyle;
    }

    // HANS neck restraint & body build proportions
    hansGroup.visible = p.hansDevice;
    const widthScale = p.build === 'broad' ? 1.12 : p.build === 'lean' ? 0.90 : 1.0;
    torso.scale.set(widthScale, 1.0, p.build === 'broad' ? 1.08 : p.build === 'lean' ? 0.93 : 1.0);

    // Back racing number patch
    const numKey = `${p.driverNumber}|${p.suitColor}|${p.accentColor}`;
    if (numKey !== lastNumKey) {
      lastNumKey = numKey;
      numberMat.map?.dispose();
      numberMat.map = makeNumberPatchTex(p.driverNumber, p.suitColor, p.accentColor);
      numberMat.needsUpdate = true;
    }
  };

  const applySkin = (id: string, g?: AvatarGear) => {
    const key = `${id}|${g ? JSON.stringify(g) : ''}`;
    if (key === currentSkinKey) return;
    currentSkinKey = key;
    const sk = skinOf(id);
    applyProfile({
      ...activeProfile,
      suitColor: g?.suit ?? sk.suit,
      helmetColor: g?.helmet ?? sk.helmet,
      accentColor: g?.accent ?? sk.accent,
      visorTint: g?.visor ?? sk.visor,
      glovesColor: g?.gloves ?? sk.gloves,
      bootsColor: g?.shoes ?? activeProfile.bootsColor,
    });
  };
  applySkin(skinId, gear);

  const dispose = () => {
    root.removeFromParent();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose();
    });
    numberMat.map?.dispose();
    [suitMat, helmetMat, accentMat, visorMat, gloveMat, bootMat, soleMat, skinMat, lipMat, hairMat, scleraMat, irisMat, pupilMat, carbonMat, numberMat]
      .forEach((m) => m.dispose());
  };

  return {
    root, hips, torso, head, headAim,
    armL, forearmL, armR, forearmR,
    legL, shinL, legR, shinR,
    applySkin, applyProfile, dispose,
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
