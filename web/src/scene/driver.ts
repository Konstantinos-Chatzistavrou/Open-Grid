// The driver in the seat: suit, gloves, helmet with a design and a visor. Hands hold the rim of the car's own steering wheel
// (scene/cockpit) and the arms bend to follow them; in the cockpit view head and chest are left out and the arms stay. Skins are bought in the Shop, equipped in the Garage, and are the player's avatar in
// multiplayer (lobby list as an SVG helmet, and in their car on everyone else's screen).
// Low poly (~2k triangles) and three materials whose looks are uniforms: changing skin never compiles a shader.
import * as THREE from 'three/webgpu';
import { Fn, abs, float, mix, positionLocal, smoothstep, uniform, vec3 } from 'three/tsl';
import { PROP_DETAIL_LAYER } from '../fx/roadReflections';
import { mergeStaticMeshes } from './merge';

/** a colour uniform as an rgb node (the typings keep 'color' and 'vec3' apart; the shader does not) */
const rgb = (u: THREE.UniformNode<'color', THREE.Color>) => u as unknown as THREE.Node<'vec3'>;

export interface Skin {
  id: string; name: string; price: number;
  helmet: string; accent: string; visor: string; suit: string; gloves: string;
  /** helmet design: 0 solid, 1 centre stripe, 2 split crown, 3 chevron, 4 halves, 5 band */
  design: number;
}
export const SKINS: Skin[] = [
  { id: 'classic', name: 'Classic', price: 0, helmet: '#f4f4f6', accent: '#c0160f', visor: '#1a1d24', suit: '#e9e9ec', gloves: '#15171c', design: 1 },
  { id: 'midnight', name: 'Midnight', price: 2_500, helmet: '#15171c', accent: '#9aa0aa', visor: '#0c0e14', suit: '#202328', gloves: '#15171c', design: 5 },
  { id: 'rosso', name: 'Rosso', price: 4_000, helmet: '#c0160f', accent: '#f4f4f6', visor: '#1a1d24', suit: '#b3140e', gloves: '#f4f4f6', design: 2 },
  { id: 'volt', name: 'Volt', price: 6_000, helmet: '#e6c619', accent: '#15171c', visor: '#30260a', suit: '#15171c', gloves: '#e6c619', design: 3 },
  { id: 'glacier', name: 'Glacier', price: 6_000, helmet: '#f4f4f6', accent: '#2a9dff', visor: '#5a8fd0', suit: '#1d4ed8', gloves: '#f4f4f6', design: 4 },
  { id: 'neon', name: 'Neon', price: 9_000, helmet: '#d946a8', accent: '#14b8a6', visor: '#3a1550', suit: '#2b1838', gloves: '#14b8a6', design: 3 },
  { id: 'apex', name: 'Apex', price: 12_000, helmet: '#ff6a00', accent: '#1d4ed8', visor: '#1a1d24', suit: '#ff6a00', gloves: '#1d4ed8', design: 1 },
  { id: 'jade', name: 'Jade', price: 12_000, helmet: '#1f9d55', accent: '#f4f4f6', visor: '#0e2a1c', suit: '#14532d', gloves: '#f4f4f6', design: 2 },
  { id: 'royal', name: 'Royal', price: 18_000, helmet: '#6d28d9', accent: '#c8a24a', visor: '#c8a24a', suit: '#2e1065', gloves: '#c8a24a', design: 5 },
  { id: 'gold', name: 'Gold Rush', price: 25_000, helmet: '#c8a24a', accent: '#15171c', visor: '#6b4a10', suit: '#15171c', gloves: '#c8a24a', design: 4 },
];
export const skinOf = (id?: string) => SKINS.find((s) => s.id === id) ?? SKINS[0];

/** Side view of the helmet as inline SVG (lobby avatars, shop cards). */
export function helmetSvg(s: Skin, size = 34) {
  const d = s.design;
  const deco = d === 1 ? `<path d="M19 4 Q8 6 5 20" stroke="${s.accent}" stroke-width="4" fill="none"/>`
    : d === 2 ? `<path d="M4 15 Q6 4 20 3 Q31 4 33 14 Z" fill="${s.accent}"/>`
    : d === 3 ? `<path d="M7 11 L17 17 L28 9" stroke="${s.accent}" stroke-width="4" fill="none"/>`
    : d === 4 ? `<path d="M19 2 A16 16 0 0 1 35 18 L19 18 Z" fill="${s.accent}"/>`
    : d === 5 ? `<path d="M3 17 Q19 9 35 17" stroke="${s.accent}" stroke-width="4" fill="none"/>` : '';
  return `<svg class="helmet" viewBox="0 0 38 38" width="${size}" height="${size}" aria-hidden="true">
    <clipPath id="hc-${s.id}"><path d="M3 22 Q3 3 20 2 Q36 3 36 20 L36 31 Q30 35 20 35 L8 35 Q3 33 3 26 Z"/></clipPath>
    <g clip-path="url(#hc-${s.id})"><rect width="38" height="38" fill="${s.helmet}"/>${deco}</g>
    <path d="M14 17 Q24 13 36 16 L36 26 Q26 27 15 25 Q12 21 14 17 Z" fill="${s.visor}" stroke="#000" stroke-opacity=".35"/>
    <path d="M3 22 Q3 3 20 2 Q36 3 36 20 L36 31 Q30 35 20 35 L8 35 Q3 33 3 26 Z" fill="none" stroke="#000" stroke-opacity=".4"/></svg>`;
}

const capsule = (a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material) => {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.01, len), 3, 8), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return m;
};

export class Driver {
  readonly root = new THREE.Group();
  /** head and chest: hidden when the camera sits where the eyes are */
  private body = new THREE.Group();
  private arms = new THREE.Group();
  private limbs: { up: THREE.Mesh; lo: THREE.Mesh; hand: THREE.Object3D; sh: THREE.Vector3; side: number }[] = [];
  private head = new THREE.Group();
  private mixer: THREE.AnimationMixer;
  private leanLeftAct: THREE.AnimationAction;
  private leanRightAct: THREE.AnimationAction;
  private u = { helmet: uniform(new THREE.Color()), accent: uniform(new THREE.Color()), design: uniform(0) };
  private suit: THREE.MeshStandardMaterial;
  private gloves: THREE.MeshStandardMaterial;
  private visor: THREE.MeshPhysicalMaterial;
  private roll = 0;

  /** seat: hip point in the car's model space (x = left, y = up, z = forward). */
  constructor(seat: THREE.Vector3) {
    this.root.name = 'wheel_driver';   // 'wheel_' prefix: the damage code never dents it
    this.root.position.copy(seat);
    this.suit = new THREE.MeshStandardMaterial({ color: 0xe9e9ec, roughness: 0.85, metalness: 0, name: 'driver_suit' });
    this.gloves = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.7, metalness: 0, name: 'driver_gloves' });
    this.visor = new THREE.MeshPhysicalMaterial({ color: 0x1a1d24, roughness: 0.04, metalness: 0.9, clearcoat: 1, envMapIntensity: 1.6, name: 'driver_visor' });
    const helmet = new THREE.MeshPhysicalMaterial({ roughness: 0.25, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.05, name: 'driver_helmet' });
    const u = this.u;
    helmet.colorNode = Fn(() => {
      const p = positionLocal;
      const ax = abs(p.x);
      const is = (k: number) => float(1).sub(smoothstep(0.4, 0.6, abs(u.design.sub(k))));
      const stripe = float(1).sub(smoothstep(0.022, 0.03, ax)).mul(smoothstep(-0.02, 0.0, p.y));
      const crown = smoothstep(0.035, 0.045, p.y);
      const chev = smoothstep(0.0, 0.012, p.y.sub(ax.mul(0.55)).sub(0.01)).mul(float(1).sub(smoothstep(0.03, 0.042, p.y.sub(ax.mul(0.55)))));
      const halves = smoothstep(-0.005, 0.005, p.x);
      const band = smoothstep(0.0, 0.008, p.y).mul(float(1).sub(smoothstep(0.022, 0.03, p.y)));
      const mask = stripe.mul(is(1)).add(crown.mul(is(2))).add(chev.mul(is(3))).add(halves.mul(is(4))).add(band.mul(is(5))).clamp(0, 1);
      return mix(rgb(u.helmet), rgb(u.accent), mask);
    })();
    // torso, reclined like a sports-car seat; shoulders, neck
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.3, 3, 10), this.suit);
    torso.position.set(0, 0.29, -0.06); torso.rotation.x = -0.38; torso.scale.set(1.15, 1, 0.8);
    const neck = capsule(new THREE.Vector3(0, 0.5, -0.14), new THREE.Vector3(0, 0.58, -0.13), 0.05, this.suit);
    // head: helmet (slightly long front to back) and visor
    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 14), helmet);
    shell.scale.set(0.95, 1, 1.08);
    const visor = new THREE.Mesh(new THREE.SphereGeometry(0.133, 18, 8, -Math.PI * 0.32, Math.PI * 0.64, Math.PI * 0.36, Math.PI * 0.22), this.visor);
    visor.scale.set(0.96, 1, 1.09);
    visor.rotation.y = Math.PI / 2;   // the sphere's phi = 0 faces +x: turn the visor window to face +z (forward)
    this.head.name = 'driver_head';
    this.head.add(shell, visor);
    this.head.position.set(0, 0.7, -0.11);
    // thighs toward the pedals (mostly hidden below the dash)
    const legs = [-1, 1].map((sx) => capsule(new THREE.Vector3(sx * 0.1, 0.06, 0.02), new THREE.Vector3(sx * 0.12, 0.12, 0.42), 0.075, this.suit));
    // arms: two bones and a hand each; setHands() poses them every frame
    this.arms.name = 'driver_arms';
    const bone = (r0: number, r1: number) => { const g = new THREE.CylinderGeometry(r1, r0, 1, 12, 1); g.translate(0, 0.5, 0); const ball = new THREE.SphereGeometry(r0, 12, 8); return [g, ball] as const; };
    for (const side of [1, -1]) {
      const mk = (r0: number, r1: number) => { const [g, b] = bone(r0, r1), m = new THREE.Mesh(g, this.suit), j = new THREE.Mesh(b, this.suit); m.add(j); return m; };
      const up = mk(0.056, 0.044), lo = mk(0.045, 0.032), hand = this.makeHand(side);
      this.arms.add(up, lo, hand);
      this.limbs.push({ up, lo, hand, sh: new THREE.Vector3(side * 0.185, 0.47, -0.13), side });
    }
    this.body.name = 'driver_body'; this.body.add(torso, neck, this.head);
    this.root.add(this.body, this.arms, ...legs);
    this.root.updateMatrixWorld(true);
    mergeStaticMeshes(this.body, [this.head]);
    mergeStaticMeshes(this.root, [this.body, this.arms]);
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = false;
        o.receiveShadow = true;
        o.layers.set(PROP_DETAIL_LAYER);   // visible in main camera & garage, skipped in wet-road planar reflection & mirror
        if (!this.limbs.some((l) => l.up === o || l.lo === o)) { o.updateMatrix(); o.matrixAutoUpdate = false; }
      }
    });
    this.setHands([new THREE.Vector3(0.17, 0.4, 0.33), new THREE.Vector3(-0.17, 0.4, 0.33)], null);
    this.setSkin(SKINS[0]);

    // Three.js AnimationMixer + makeClipAdditive pose layers for organic cockpit breathing, steering & cornering g-force head lean
    this.mixer = new THREE.AnimationMixer(this.root);
    const qOf = (rx: number, ry: number, rz: number) => {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ'));
      return [q.x, q.y, q.z, q.w];
    };
    const breathClip = new THREE.AnimationClip('driver_idle', 2.6, [
      new THREE.QuaternionKeyframeTrack('driver_head.quaternion', [0, 1.3, 2.6], [...qOf(0, 0, 0), ...qOf(-0.035, 0.02, 0), ...qOf(0, 0, 0)]),
    ]);
    const baseAct = this.mixer.clipAction(breathClip);
    baseAct.play();

    const makeAdditivePose = (name: string, target: string, rx: number, ry: number, rz: number) => {
      const raw = new THREE.AnimationClip(name, 0.1, [
        new THREE.QuaternionKeyframeTrack(`${target}.quaternion`, [0, 1 / 30, 2 / 30], [...qOf(0, 0, 0), ...qOf(rx, ry, rz), ...qOf(rx, ry, rz)]),
      ]);
      THREE.AnimationUtils.makeClipAdditive(raw, 0, raw, 30);
      const sub = THREE.AnimationUtils.subclip(raw, name, 1, 2, 30);
      const act = this.mixer.clipAction(sub);
      act.blendMode = THREE.AdditiveAnimationBlendMode;
      act.setEffectiveWeight(0);
      act.play();
      return act;
    };

    this.leanLeftAct = makeAdditivePose('lean_left', 'driver_head', 0.04, 0.14, 0.22);
    this.leanRightAct = makeAdditivePose('lean_right', 'driver_head', 0.04, -0.14, -0.22);
  }

  /** a gloved hand closed round a rim: local z along the rim, x away from the wheel's centre, y towards the driver */
  private makeHand(side: number) {
    const g = new THREE.Group(), parts: THREE.Mesh[] = [], add = (geo: THREE.BufferGeometry) => { const m = new THREE.Mesh(geo, this.gloves); parts.push(m); g.add(m); return m; };
    add(new THREE.SphereGeometry(0.036, 14, 10)).scale.set(0.62, 0.72, 1.25); parts[0].position.set(0.022, 0.012, 0);
    for (let k = 0; k < 4; k++) { const z = (k - 1.5) * 0.0205, a: THREE.Vector3[] = []; for (let i = 0; i <= 7; i++) { const t = -0.55 - i * 0.50, r = 0.0265; a.push(new THREE.Vector3(Math.cos(t) * r, Math.sin(t) * r, z)); } add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(a), 10, 0.0098, 7)); }
    const th = [[0.024, 0.018, 0.028], [0.006, 0.028, 0.044], [-0.014, 0.022, 0.054]].map(([x, y, z]) => new THREE.Vector3(x, y, z)); add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(th), 8, 0.0115, 8));
    const cuff = add(new THREE.CylinderGeometry(0.036, 0.031, 0.05, 12)); cuff.position.set(0.045, 0.022, -0.030); cuff.rotation.z = -1.1;
    if (side < 0) g.userData.mirror = true;
    g.updateMatrixWorld(true); mergeStaticMeshes(g, []); g.scale.setScalar(0.88); return g;
  }
  private t1 = new THREE.Vector3(); private t2 = new THREE.Vector3(); private t3 = new THREE.Vector3(); private el = new THREE.Vector3(); private hm = new THREE.Matrix4();
  /**
   * Hands to these points (left, right; the driver's own space), bent round the rim when `rim` gives its direction and the
   * wheel's axis there. The elbows drop down and out.
   */
  setHands(at: THREE.Vector3[], rim: { along: THREE.Vector3; out: THREE.Vector3 }[] | null) {
    this.limbs.forEach((l, i) => {
      const H = at[i], S = l.sh, w = this.t1.copy(H).addScaledVector(rim ? rim[i].out : this.t3.set(0, 0, 0), 0.05).add(this.t2.set(0, -0.012, -0.040)), d = this.t2.subVectors(w, S), D = Math.max(0.2, d.length()), k = Math.max(1, D / 0.545), a = 0.285 * k, b = 0.275 * k;
      const c = (a * a + D * D - b * b) / (2 * a * D), s = Math.sqrt(Math.max(0, 1 - c * c)); d.divideScalar(D); const pole = this.t3.set(l.side * 0.75, -1, -0.15); pole.addScaledVector(d, -pole.dot(d)).normalize();
      this.el.copy(S).addScaledVector(d, a * c).addScaledVector(pole, a * s);
      const pose = (m: THREE.Mesh, p: THREE.Vector3, q: THREE.Vector3) => { const v = this.t3.subVectors(q, p), n = v.length(); m.position.copy(p); m.quaternion.setFromUnitVectors(this.yAxis, v.divideScalar(n)); m.scale.set(1, n, 1); (m.children[0] as THREE.Object3D | undefined)?.scale.set(1, 1 / n, 1); (m.children[0] as THREE.Object3D | undefined)?.updateMatrix(); };
      pose(l.up, S, this.el); pose(l.lo, this.el, w);
      l.hand.position.copy(H);
      if (rim) { const x = rim[i].out, z = this.t2.copy(rim[i].along).multiplyScalar(-1), y = this.t3.crossVectors(z, x); l.hand.quaternion.setFromRotationMatrix(this.hm.makeBasis(x, y, z)); }
    });
  }
  private yAxis = new THREE.Vector3(0, 1, 0);
  /** hip and eyes in the car's model space: the figure is set to them */
  place(hip: THREE.Vector3, eye: THREE.Vector3, scale: number) {
    this.root.position.copy(hip); this.root.scale.setScalar(scale);
    this.head.position.copy(eye).sub(hip).divideScalar(scale).add(this.t1.set(0, -0.005, -0.085));
  }
  /** cockpit view: no head or chest in front of the camera; arms and legs as chosen */
  setView(seated: boolean, arms: boolean) { this.body.visible = !seated; this.arms.visible = !seated || arms; }

  setSkin(s: Skin, override?: { helmet?: string; accent?: string; visor?: string; suit?: string; gloves?: string }) {
    this.u.helmet.value.set(override?.helmet || s.helmet);
    this.u.accent.value.set(override?.accent || s.accent);
    this.u.design.value = s.design;
    this.suit.color.set(override?.suit || s.suit);
    this.gloves.color.set(override?.gloves || s.gloves);
    this.visor.color.set(override?.visor || s.visor);
  }

  /** Every frame: cornering g-force head lean, smoothly over breathing. */
  update(latAccel: number, dt: number) {
    const safeDt = Math.max(0.001, Math.min(0.06, dt));
    this.roll += (Math.max(-1, Math.min(1, latAccel / 12)) - this.roll) * Math.min(1, safeDt * 5);
    this.leanLeftAct.setEffectiveWeight(Math.max(0, this.roll));
    this.leanRightAct.setEffectiveWeight(Math.max(0, -this.roll));
    this.mixer.update(safeDt);
  }
}
