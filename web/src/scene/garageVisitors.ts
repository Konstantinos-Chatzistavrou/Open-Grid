// Apache-2.0 — 3D Friend Avatars standing/walking inside the Live Co-Op Garage.
// Powered by Three.js AnimationMixer + Additive Animation Blending (idle <-> walk <-> run
// warped crossfades + additive wave/agree/inspect gestures on live emotes).
import * as THREE from 'three/webgpu';
import {
  AdditiveHumanoidController,
  buildArticulatedHumanoid,
  type ArticulatedHumanoidRig,
} from './animation/additiveHumanoid';

interface VisitorEntry {
  root: THREE.Group;
  rig: ArticulatedHumanoidRig;
  anim: AdditiveHumanoidController;
  tagSprite: THREE.Sprite;
  tagCanvas: HTMLCanvasElement;
  tagTex: THREE.CanvasTexture;
  targetPos: THREE.Vector3;
  targetYaw: number;
  name: string;
  skin: string;
  reaction: string;
  reactionUntil: number;
  slot: number;
}

// Natural default standing positions around the garage turntable (clear of the car & showroom camera).
const DEFAULT_SLOTS: [number, number, number][] = [
  [-3.2,  2.3,  2.35],
  [ 3.3,  2.1, -2.30],
  [-3.1, -2.3,  0.85],
  [ 3.2, -2.2, -0.85],
  [ 0.0,  3.8,  3.14],
  [-4.2,  0.2,  1.57],
  [ 4.2,  0.2, -1.57],
];

function drawBadge(canvas: HTMLCanvasElement, name: string, reaction: string) {
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const label = reaction ? `${name}  ·  ${reaction}` : name;
  ctx.font = '700 24px system-ui, -apple-system, sans-serif';
  const tw = Math.min(canvas.width - 36, ctx.measureText(label).width);
  const bw = tw + 30;
  const bx = (canvas.width - bw) / 2;
  const by = 14;
  const bh = 40;
  ctx.fillStyle = reaction ? 'rgba(255, 107, 45, 0.92)' : 'rgba(13, 16, 23, 0.82)';
  ctx.strokeStyle = reaction ? 'rgba(255, 224, 178, 0.9)' : 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, 12);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, by + bh / 2 + 1, canvas.width - 40);
}

export class GarageVisitors {
  readonly group = new THREE.Group();
  private entries = new Map<string, VisitorEntry>();
  private nextSlot = 0;

  constructor() {
    this.group.name = 'garage_visitors';
  }

  attachTo(parent: THREE.Object3D) {
    if (this.group.parent !== parent) parent.add(this.group);
  }

  /** Ensure a visiting friend is visible in the garage (with articulated additive animation rig). */
  ensure(id: string, name: string, skin = 'classic') {
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.name !== name) {
        existing.name = name;
        drawBadge(existing.tagCanvas, existing.name, existing.reaction);
        existing.tagTex.needsUpdate = true;
      }
      if (skin && existing.skin !== skin) {
        existing.skin = skin;
        existing.rig.applySkin(skin);
      }
      return;
    }
    const slot = this.nextSlot++ % DEFAULT_SLOTS.length;
    const [dx, dz, dyaw] = DEFAULT_SLOTS[slot];
    const root = new THREE.Group();
    root.position.set(dx, 0, dz);
    root.rotation.y = dyaw;

    const rig = buildArticulatedHumanoid(skin);
    rig.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    const anim = new AdditiveHumanoidController(rig.root);
    // Offset initial idle phase per slot so friends breathe asynchronously
    anim.update(slot * 0.45);
    root.add(rig.root);

    const tagCanvas = document.createElement('canvas');
    tagCanvas.width = 512;
    tagCanvas.height = 68;
    drawBadge(tagCanvas, name, '');
    const tagTex = new THREE.CanvasTexture(tagCanvas);
    tagTex.colorSpace = THREE.SRGBColorSpace;
    const tagMat = new THREE.SpriteMaterial({ map: tagTex, transparent: true, depthTest: false });
    const tagSprite = new THREE.Sprite(tagMat);
    tagSprite.position.set(0, 2.02, 0);
    tagSprite.scale.set(1.75, 0.24, 1);
    root.add(tagSprite);

    this.group.add(root);
    this.entries.set(id, {
      root, rig, anim, tagSprite, tagCanvas, tagTex,
      targetPos: new THREE.Vector3(dx, 0, dz),
      targetYaw: dyaw,
      name, skin, reaction: '', reactionUntil: 0, slot,
    });
  }

  /** Update a friend's live walking position inside the garage. */
  setWalk(id: string, x: number, z: number, yaw: number, name: string, skin?: string) {
    this.ensure(id, name, skin);
    const e = this.entries.get(id);
    if (!e) return;
    e.targetPos.set(Math.max(-9.2, Math.min(9.2, x)), 0, Math.max(-7.4, Math.min(7.6, z)));
    e.targetYaw = yaw;
  }

  /** Show a floating reaction bubble AND play an additive gesture (wave / agree / inspect) over their current animation! */
  react(id: string, text: string, nowMs: number) {
    const e = this.entries.get(id);
    if (!e) return;
    e.reaction = text.slice(0, 24);
    e.reactionUntil = nowMs + 4200;
    drawBadge(e.tagCanvas, e.name, e.reaction);
    e.tagTex.needsUpdate = true;

    const lower = text.toLowerCase();
    if (lower.includes('fire') || lower.includes('rev') || lower.includes('wave')) {
      e.anim.pulseAdditive('wave', 1.8, 1.0);
    } else if (lower.includes('mint') || lower.includes('inspect')) {
      e.anim.pulseAdditive('inspect_pose', 2.4, 1.0);
    } else {
      e.anim.pulseAdditive('agree', 1.4, 1.0);
    }
  }

  remove(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.anim.dispose();
    e.rig.dispose();
    this.group.remove(e.root);
    e.tagTex.dispose();
    (e.tagSprite.material as THREE.SpriteMaterial).dispose();
    this.entries.delete(id);
  }

  clear() {
    for (const id of [...this.entries.keys()]) this.remove(id);
    this.nextSlot = 0;
  }

  /** Smoothly interpolate visitor avatars, drive idle/walk/run crossfades & additive gestures. */
  update(dt: number, nowMs: number) {
    const safeDt = Math.max(0.001, Math.min(0.08, dt));
    const k = 1 - Math.exp(-safeDt * 10);
    for (const e of this.entries.values()) {
      const prevX = e.root.position.x;
      const prevZ = e.root.position.z;
      e.root.position.lerp(e.targetPos, k);
      const moveSpeed = Math.hypot(e.root.position.x - prevX, e.root.position.z - prevZ) / safeDt;

      let dYaw = e.targetYaw - e.root.rotation.y;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      e.root.rotation.y += dYaw * k;

      // Crossfade idle <-> walk <-> run based on actual movement velocity
      if (moveSpeed > 3.2) e.anim.setBaseAction('run', 0.24);
      else if (moveSpeed > 0.25) e.anim.setBaseAction('walk', 0.26);
      else e.anim.setBaseAction('idle', 0.32);

      // Gently look toward the turntable car while standing still
      const distToCar = Math.hypot(e.root.position.x, e.root.position.z);
      e.anim.setAdditiveWeight('inspect_pose', moveSpeed < 0.2 && distToCar < 4.5 && !e.reaction ? 0.35 : 0);
      e.anim.update(safeDt, Math.max(0.75, Math.min(1.35, moveSpeed / 2.6)));

      if (e.reaction && nowMs > e.reactionUntil) {
        e.reaction = '';
        drawBadge(e.tagCanvas, e.name, '');
        e.tagTex.needsUpdate = true;
      }
    }
  }
}
