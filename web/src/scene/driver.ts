// The driver in the seat: suit, gloves, helmet with a design and a visor. Hands hold the rim of the car's own steering wheel
// (scene/cockpit) and the arms bend to follow them; in the cockpit view head and chest are left out and the arms stay. Skins are bought in the Shop, equipped in the Garage, and are the player's avatar in
// multiplayer (lobby list as an SVG helmet, and in their car on everyone else's screen).
// The figure is Blender Studio's realistic base body (CC0) in our own clothes: the race suit was draped over the seated body with a
// cloth simulation (tools/pipeline/driver_*.py), the weave and suede are scans, the helmet is our design. One model file is shared by
// everyone; each driver has a few materials whose looks are uniforms: changing skin never compiles a shader.
import * as THREE from 'three/webgpu';
import { Fn, abs, dot, float, mix, normalMap, normalView, normalize, positionLocal, positionViewDirection, smoothstep, texture, uniform, uv, vec3 } from 'three/tsl';
import { clone as cloneRig } from 'three/addons/utils/SkeletonUtils.js';
import { pubUrl } from '../assetBase';
import { loadGLTF, loadKTX2 } from './loaders';
import { filled, type CabinLight } from './cockpit/materials';
import { PROP_DETAIL_LAYER } from '../fx/roadReflections';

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

const V = THREE.Vector3;
interface Figure { scene: THREE.Object3D; tex: Record<'suitN' | 'suitM' | 'clothC' | 'clothN' | 'suedeC' | 'suedeN', THREE.Texture>; hand: THREE.BufferGeometry; handR: THREE.BufferGeometry; at: THREE.Vector3; rim: THREE.Matrix4; wrist: THREE.Vector3; uvM: number }
let figure: Promise<Figure> | null = null;
/** the shared model: loaded once, with the glove turned over for the right hand */
function loadFigure(): Promise<Figure> {
  figure ??= (async () => {
    const at = pubUrl('/assets/kit/models/driver/'), cab = pubUrl('/assets/kit/materials/');
    const [g, suitN, suitM, clothC, clothN, suedeC, suedeN] = await Promise.all([loadGLTF(`${at}model.glb`), loadKTX2(`${at}suit_normal.ktx2`, false, 4), loadKTX2(`${at}suit_mask.ktx2`, false, 4), loadKTX2(`${cab}fabric_030/col.ktx2`, true), loadKTX2(`${cab}fabric_030/nor.ktx2`, false), loadKTX2(`${cab}leather_026/col.ktx2`, true), loadKTX2(`${cab}leather_026/nor.ktx2`, false)]);
    const x = g.scene.getObjectByName('head')!.userData as { at: number[]; wrist: number[]; rim: number[]; uv_m: number }, v = (a: number[], i = 0) => new V(a[i], a[i + 2], -a[i + 1]);   // Blender's axes to the game's
    g.scene.updateMatrixWorld(true); const gl = g.scene.getObjectByName('glove') as THREE.Mesh, hand = plain(gl.geometry).applyMatrix4(gl.matrixWorld), handR = hand.clone().scale(-1, 1, 1), ix = handR.index!; for (let i = 0; i < ix.count; i += 3) { const b = ix.getX(i + 1); ix.setX(i + 1, ix.getX(i + 2)); ix.setX(i + 2, b); }
    const rim = new THREE.Matrix4().makeBasis(v(x.rim, 3), v(x.rim, 9), v(x.rim, 6).negate()).setPosition(v(x.rim)), wrist = v(x.wrist).applyMatrix4(rim.clone().invert());
    return { scene: g.scene, tex: { suitN, suitM, clothC, clothN, suedeC, suedeN }, hand, handR, at: v(x.at), rim, wrist, uvM: x.uv_m };
  })();
  figure.catch(() => { figure = null; }); return figure;
}
/** packed attributes to floats, so that a geometry can be moved */
function plain(src: THREE.BufferGeometry) {
  const g = src.clone(); for (const [k, a] of Object.entries(g.attributes)) { const n = a.itemSize, o = new Float32Array(a.count * n); for (let i = 0; i < a.count; i++) for (let j = 0; j < n; j++) o[i * n + j] = a.getComponent(i, j); g.setAttribute(k, new THREE.BufferAttribute(o, n)); } return g;
}
/** two normal maps in one: the folds, and the weave over them */
const layered = (a: THREE.Node<'vec4'>, b: THREE.Node<'vec4'>, k: number) => { const p = a.xyz.mul(2).sub(1), q = b.xyz.mul(2).sub(1); return normalMap(normalize(vec3(p.x.add(q.x.mul(k)), p.y.add(q.y.mul(k)), p.z)).mul(0.5).add(0.5)) as unknown as THREE.Node<'vec3'>; };

interface Arm { up: THREE.Bone; lo: THREE.Bone; hand: THREE.Mesh; S: THREE.Vector3; E: THREE.Vector3; W: THREE.Vector3; up0: THREE.Quaternion; lo0: THREE.Quaternion; r1: THREE.Quaternion; r2: THREE.Quaternion; off: THREE.Vector3; side: number }

export class Driver {
  readonly root = new THREE.Group();
  /** head and chest: hidden when the camera sits where the eyes are */
  private body = new THREE.Group();
  private arms = new THREE.Group();
  private legs = new THREE.Group();
  private head = new THREE.Group();
  private limbs: Arm[] = [];
  private u = { helmet: uniform(new THREE.Color()), accent: uniform(new THREE.Color()), design: uniform(0), suit: uniform(new THREE.Color()), gloves: uniform(new THREE.Color()) };
  private visor = new THREE.MeshPhysicalMaterial({ color: 0x1a1d24, roughness: 0.05, metalness: 0.85, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.5, name: 'driver_visor' });
  private roll = 0; private clock = 0; private headAt = new V(); private bodyM = new THREE.Matrix4(); private fig: Figure | null = null; private hands: { at: THREE.Vector3[]; rim: { along: THREE.Vector3; out: THREE.Vector3 }[] | null } | null = null;
  private eyeRel: THREE.Vector3 | null = null;

  /** seat: hip point in the car's model space (x = left, y = up, z = forward). */
  constructor(seat: THREE.Vector3) {
    this.root.name = 'wheel_driver';   // 'wheel_' prefix: the damage code never dents it
    this.root.position.copy(seat); this.body.name = 'driver_body'; this.arms.name = 'driver_arms'; this.legs.name = 'driver_legs'; this.head.name = 'driver_head';
    this.body.add(this.head); this.root.add(this.body, this.arms, this.legs); this.setSkin(SKINS[0]);
    void loadFigure().then((f) => this.build(f), () => { /* the seat stays empty */ });
  }

  /** the cabin's shade (cockpit/room.ts); set before the figure has loaded */
  setRoom(room: CabinLight) { this.room = room; }
  private room: CabinLight | null = null;
  private build(f: Figure) {
    this.fig = f; const u = this.u, t = f.tex, U = uv(), fres = float(1).sub(abs(dot(normalView, positionViewDirection))), N4 = (n: unknown) => n as THREE.Node<'vec4'>;
    // suit: folds, seams and ribs from the baked maps, the weave from the scan; accent panels follow the helmet's second colour
    const suit = new THREE.MeshStandardNodeMaterial({ name: 'driver_suit', metalness: 0, envMapIntensity: 0.9 }), W = U.mul(f.uvM / 0.10), mask = N4(texture(t.suitM, U)), cloth = N4(texture(t.clothC, W)), fold = mask.x.max(0.62);   // the bake is nearly black where the sleeve touches itself; cloth lets light through
    const base = mix(rgb(u.suit), rgb(u.accent), mask.y).mul(mix(float(1), float(0.55), mask.z)), knit = cloth.x.mul(1.3).mul(mix(float(1), float(0.86), mask.z));
    suit.colorNode = base.mul(knit).mul(fold.mul(0.5).add(0.5)).mul(fres.pow(3).mul(0.55).add(1)); suit.roughnessNode = float(0.88).add(mask.z.mul(0.08)); suit.aoNode = fold; suit.normalNode = layered(N4(texture(t.suitN, U)), N4(texture(t.clothN, W)), 0.55);
    // gloves: suede palm and back, darker where hands get worn
    const glove = new THREE.MeshStandardNodeMaterial({ name: 'driver_gloves', metalness: 0, envMapIntensity: 0.9 }), G = U.mul(11), sc = N4(texture(t.suedeC, G)); glove.colorNode = rgb(u.gloves).mul(sc.x.mul(1.35)).mul(fres.pow(2.5).mul(0.7).add(0.95)); glove.roughnessNode = float(0.9); glove.normalNode = normalMap(texture(t.suedeN, G) as unknown as THREE.Node<'vec3'>, vec3(1.3, 1.3, 1).xy as never) as unknown as THREE.Node<'vec3'>;
    const knitM = new THREE.MeshStandardNodeMaterial({ name: 'driver_knit', roughness: 0.95 }), kc = N4(texture(t.clothC, U.mul(24))); knitM.colorNode = vec3(0.020, 0.021, 0.024).mul(kc.x.mul(1.6)).mul(fres.pow(2).mul(1.4).add(1)); knitM.normalNode = normalMap(texture(t.clothN, U.mul(24)) as unknown as THREE.Node<'vec3'>) as unknown as THREE.Node<'vec3'>;
    const boots = new THREE.MeshStandardNodeMaterial({ name: 'driver_boots', roughness: 0.75 }), bc = N4(texture(t.suedeC, U.mul(9))); boots.colorNode = mix(rgb(u.gloves), vec3(0.02, 0.02, 0.022), 0.6).mul(bc.x.mul(1.4)); boots.normalNode = normalMap(texture(t.suedeN, U.mul(9)) as unknown as THREE.Node<'vec3'>) as unknown as THREE.Node<'vec3'>;
    for (const m of [suit, glove, knitM, boots]) { const r = this.room; m.emissiveNode = filled(m.colorNode, r); if (r) m.aoNode = m.aoNode ? (m.aoNode as THREE.Node<'float'>).mul(r.light) : r.light; }
    const helmet = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.32, metalness: 0.0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.2, name: 'driver_helmet' });
    helmet.colorNode = Fn(() => {
      const p = positionLocal, ax = abs(p.x), is = (k: number) => float(1).sub(smoothstep(0.4, 0.6, abs(u.design.sub(k)))), ln = (d: THREE.Node<'float'>, w: number) => float(1).sub(smoothstep(w - 0.0008, w + 0.0008, abs(d)));
      const w = p.z.negate().mul(0.10).add(0.024), stripe = float(1).sub(smoothstep(w, w.add(0.0012), ax)).mul(smoothstep(-0.02, -0.019, p.y)), pin = ln(ax.sub(w).sub(0.006), 0.0014).mul(smoothstep(-0.02, -0.019, p.y));
      const c = p.y.sub(0.052).add(p.z.mul(0.22)), crown = smoothstep(0, 0.0014, c), crownPin = ln(c.add(0.006), 0.0014), v = p.y.sub(ax.mul(0.55)).add(p.z.mul(0.25)), chev = smoothstep(0.0, 0.0014, v).mul(float(1).sub(smoothstep(0.034, 0.0354, v)));
      const halves = smoothstep(-0.0008, 0.0008, p.x), b = p.y.add(p.z.mul(0.30)), band = smoothstep(0.010, 0.0114, b).mul(float(1).sub(smoothstep(0.040, 0.0414, b))), bandPin = ln(b.sub(0.046), 0.0014);
      const mask = stripe.max(pin).mul(is(1)).add(crown.max(crownPin).mul(is(2))).add(chev.mul(is(3))).add(halves.mul(is(4))).add(band.max(bandPin).mul(is(5))).clamp(0, 1);
      return mix(rgb(u.helmet), rgb(u.accent), mask);
    })();
    const trim = new THREE.MeshStandardMaterial({ name: 'driver_trim', color: 0x101114, roughness: 0.55 });
    const mats: Record<string, THREE.Material> = { driver_suit: suit, driver_gloves: glove, driver_knit: knitM, driver_boots: boots, driver_helmet: helmet, driver_visor: this.visor, driver_trim: trim };
    const dress = (o: THREE.Object3D) => { o.traverse((c) => { const m = c as THREE.Mesh; if (!m.isMesh) return; m.material = mats[(m.material as THREE.Material).name] ?? trim; m.castShadow = false; m.receiveShadow = true; m.layers.set(PROP_DETAIL_LAYER); }); return o; };   // detail layer: skipped in the wet-road reflection and the mirror
    const src = dress(cloneRig(f.scene)); src.updateMatrixWorld(true); const take = (n: string) => src.getObjectByName(n)!;
    for (const n of ['trunk', 'neck']) this.body.add(take(n)); for (const n of ['legs', 'boots']) this.legs.add(take(n)); const hd = take('head'); hd.position.set(0, 0, 0); this.head.add(hd);
    let rig = take('arm_root') as THREE.Object3D; while (rig.parent && rig.parent !== src) rig = rig.parent; this.arms.add(rig); let sk: THREE.SkinnedMesh | null = null; src.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) sk = o as THREE.SkinnedMesh; }); this.arms.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) sk = o as THREE.SkinnedMesh; }); if (sk) { (sk as THREE.SkinnedMesh).frustumCulled = false; if (!this.arms.getObjectById((sk as THREE.SkinnedMesh).id)) this.arms.add(sk); }
    // rest pose of the arms in the driver's own space
    this.root.updateMatrixWorld(true); const inv = this.root.matrixWorld.clone().invert(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new V(), pos = (o: THREE.Object3D) => { M.multiplyMatrices(inv, o.matrixWorld); const p = new V(); M.decompose(p, q, s); return p; };
    this.rootBone = this.arms.getObjectByName('arm_root') as THREE.Bone; pos(this.rootBone); this.rootRest.multiplyMatrices(inv, this.rootBone.matrixWorld); this.rootParent = this.rootBone.parent!;
    for (const side of [1, -1]) {
      const X = side > 0 ? 'L' : 'R', up = this.arms.getObjectByName('arm_up' + X) as THREE.Bone, lo = this.arms.getObjectByName('arm_lo' + X) as THREE.Bone, S = pos(up), up0 = q.clone(), E = pos(lo), lo0 = q.clone(), Wr = f.wrist.clone().applyMatrix4(f.rim); Wr.x *= side;
      const hand = new THREE.Mesh(side > 0 ? f.hand : f.handR, glove); hand.name = 'driver_hand'; hand.receiveShadow = true; hand.layers.set(PROP_DETAIL_LAYER); this.arms.add(hand);
      this.limbs.push({ up, lo, hand, S, E, W: Wr, up0, lo0, r1: this.frame(new V().subVectors(E, S), new V().subVectors(Wr, E), new THREE.Quaternion()).invert(), r2: this.frame(new V().subVectors(Wr, E), new V().subVectors(E, S).negate(), new THREE.Quaternion(), -1).invert(), off: f.wrist.clone().multiply(new V(side, 1, 1)), side });
    }
    for (const b of [this.rootBone, ...this.limbs.flatMap((l) => [l.up, l.lo])]) b.matrixAutoUpdate = false;
    this.fit(); if (this.hands) this.setHands(this.hands.at, this.hands.rim); else this.rest();
  }
  private rootBone: THREE.Bone | null = null; private rootRest = new THREE.Matrix4(); private rootParent: THREE.Object3D | null = null;
  private f1 = new V(); private f2 = new V(); private f3 = new V(); private fm = new THREE.Matrix4();
  /** orientation with y along `d` and x across the arm's bend (`k` flips the bend's sense) */
  private frame(d: THREE.Vector3, bend: THREE.Vector3, out: THREE.Quaternion, k = 1) { const y = this.f1.copy(d).normalize(), x = this.f2.crossVectors(y, bend).multiplyScalar(k); if (x.lengthSq() < 1e-8) x.set(1, 0, 0); x.normalize(); return out.setFromRotationMatrix(this.fm.makeBasis(x, y, this.f3.crossVectors(x, y))); }
  /** chest and neck lean and stretch so that the head comes to where this car's driver has it */
  private fit() {
    const f = this.fig; if (!f) return; const want = this.eyeRel ?? f.at, a = f.at, k = Math.max(0.9, Math.min(1.12, want.length() / a.length()));
    this.body.quaternion.setFromUnitVectors(this.f1.copy(a).normalize(), this.f2.copy(want).normalize()); this.body.scale.setScalar(k); this.body.updateMatrix(); this.bodyM.copy(this.body.matrix);
    this.headAt.copy(want).applyMatrix4(this.fm.copy(this.bodyM).invert()); this.head.position.copy(this.headAt); this.head.quaternion.copy(this.body.quaternion).invert(); this.lean.copy(this.head.quaternion);
  }
  private lean = new THREE.Quaternion();
  private rest() { const f = this.fig!; for (const l of this.limbs) { const m = this.fm.copy(f.rim); m.decompose(l.hand.position, l.hand.quaternion, this.f1); if (l.side < 0) { l.hand.position.x *= -1; l.hand.quaternion.y *= -1; l.hand.quaternion.z *= -1; } } this.solve(); }

  private w = new V(); private s = new V(); private e = new V(); private d = new V(); private p = new V(); private q = new THREE.Quaternion(); private m1 = new THREE.Matrix4(); private m2 = new THREE.Matrix4(); private m3 = new THREE.Matrix4(); private one = new V(1, 1, 1);
  /** bend both arms from the shoulders to the wrists of the hands where they are now */
  private solve() {
    if (!this.rootBone) return; const base = this.m3.copy(this.rootParent!.matrixWorld).premultiply(this.fm.copy(this.arms.matrixWorld).invert()).invert();   // arms space -> the rig's own
    const rootW = this.m1.multiplyMatrices(this.bodyM, this.rootRest); this.rootBone.matrix.multiplyMatrices(base, rootW); this.rootBone.matrixWorldNeedsUpdate = true; const rootInv = rootW.clone().invert();
    for (const l of this.limbs) {
      const S = this.s.copy(l.S).applyMatrix4(this.bodyM), W = this.w.copy(l.off).applyQuaternion(l.hand.quaternion).add(l.hand.position), a0 = l.S.distanceTo(l.E), b0 = l.E.distanceTo(l.W), d = this.d.subVectors(W, S), D = Math.max(0.22, d.length()), k = Math.max(1, D / ((a0 + b0) * 0.995)), a = a0 * k, b = b0 * k; d.divideScalar(d.length() || 1);
      const c = Math.min(1, Math.max(-1, (a * a + D * D - b * b) / (2 * a * D))), pole = this.p.set(l.side * 0.62, -1, -0.10); pole.addScaledVector(d, -pole.dot(d)).normalize(); const E = this.e.copy(S).addScaledVector(d, a * c).addScaledVector(pole, a * Math.sqrt(1 - c * c));
      const u = new V().subVectors(E, S), v = new V().subVectors(W, E);
      const q1 = this.frame(u, v, new THREE.Quaternion()).multiply(l.r1).multiply(l.up0), q2 = this.frame(v, u.clone().negate(), new THREE.Quaternion(), -1).multiply(l.r2).multiply(l.lo0), sc = this.one.setScalar(k);
      const upW = this.m2.compose(S, q1, sc); l.up.matrix.multiplyMatrices(rootInv, upW); l.lo.matrix.compose(E, q2, sc).premultiply(this.fm.copy(upW).invert()); l.up.matrixWorldNeedsUpdate = l.lo.matrixWorldNeedsUpdate = true;
    }
  }
  /** Hands to these points (left, right; the driver's own space), closed round the rim when `rim` gives its direction and its outer side there. */
  setHands(at: THREE.Vector3[], rim: { along: THREE.Vector3; out: THREE.Vector3 }[] | null) {
    this.hands = { at, rim }; if (!this.fig) return;
    this.limbs.forEach((l, i) => {
      l.hand.position.copy(at[i]); if (!rim) return;
      const out = this.f1.copy(rim[i].out), up = this.f2.copy(rim[i].along).normalize(), x = out.multiplyScalar(l.side), z = this.f3.crossVectors(x, up); if (z.z < 0) { up.negate(); z.crossVectors(x, up); }   // z runs to the front of the car: the thumb is up when the wheel is straight
      l.hand.quaternion.setFromRotationMatrix(this.fm.makeBasis(x, up, z));
    });
    this.solve();
  }
  /** hip and eyes in the car's model space: the figure is set to them */
  place(hip: THREE.Vector3, eye: THREE.Vector3, scale: number) {
    this.root.position.copy(hip); this.root.scale.setScalar(scale); this.eyeRel = new V().subVectors(eye, hip).divideScalar(scale).add(this.f1.set(0, -0.012, -0.088)); this.fit();
  }
  /** cockpit view: no head or chest in front of the camera; arms and legs as chosen */
  setView(seated: boolean, arms: boolean) { this.head.visible = !seated; const n = this.body.getObjectByName('neck'); if (n) n.visible = !seated; this.body.visible = !seated || arms; this.arms.visible = !seated || arms; }

  setSkin(s: Skin, override?: { helmet?: string; accent?: string; visor?: string; suit?: string; gloves?: string }) {
    const o = override; this.u.helmet.value.set(o?.helmet || s.helmet); this.u.accent.value.set(o?.accent || s.accent); this.u.design.value = s.design; this.u.suit.value.set(o?.suit || s.suit); this.u.gloves.value.set(o?.gloves || s.gloves); this.visor.color.set(o?.visor || s.visor);
  }

  private he = new THREE.Euler(); 
  /** Every frame: breathing, and the head leaning into the corner. */
  update(latAccel: number, dt: number) {
    const h = Math.max(0.001, Math.min(0.06, dt)); this.clock += h; this.roll += (Math.max(-1, Math.min(1, latAccel / 12)) - this.roll) * Math.min(1, h * 5); if (!this.body.visible) return;
    const b = 0.5 - 0.5 * Math.cos(this.clock * 2.42), r = this.roll; this.head.quaternion.copy(this.lean).multiply(this.q.setFromEuler(this.he.set(-0.035 * b + 0.04 * Math.abs(r), 0.02 * b + 0.14 * r, 0.22 * r)));
  }
}
