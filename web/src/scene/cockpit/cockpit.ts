// Everything inside the player's car: steering wheel, live gauges, mirror, levers, pedals, seats, cage and - in cars whose
// model came without one, or by choice - a whole cabin built to the body's measured inside (cabin.ts). Each part is rebuilt
// only when its own choice changes; colours and patterns are uniforms. Parts follow the physics every frame.
import * as THREE from 'three/webgpu';
import { float, mix, texture, uniform, uv, vec2, vec3 } from 'three/tsl';
import { PROP_DETAIL_LAYER } from '../../fx/roadReflections';
import { OUT } from '../../physics/core';
import { defaultCabin, type Cabin } from '../../cabin-data';
import type { ModularPanelRig as ModularCarPanels } from '../garage/carPanelSplitter';
import type { Driver } from '../driver';
import { mergeStaticMeshes } from '../merge';
import { Space, buildCabin, buildCage, hips, type CabinParts, type CockpitCfg } from './cabin';
import { buildHanger, buildMirror, buildPedals, buildShifter, buildToy, type Lever, type Pedals } from './controls';
import { Cluster, FACTORY_GAUGES, Pod, ShiftLights } from './gauges';
import { Kit, type V3 } from './kit';
import { doorTrim, lineShell } from './shell';
import { CabinMaterials, cabinFill, installTint, type Tint } from './materials';
import { Room } from './room';
import { harnessInto, seatInto } from './seats';
import { DIM, dressStock, insideName, listed, lookOf } from './stock';
import { FACTORY_WHEEL, STEERING, buildWheel, type BuiltWheel } from './steering';

export type { CockpitCfg } from './cabin';
/** cabin style and seat of the cars whose model has an empty cabin */
const BUILT: Record<string, { style: 'street' | 'gt' | 'race'; seat: string; seatMat: string; color: string; insertMat: string; insert: string; trim: string }> = {
  valenza_fiamma: { style: 'gt', seat: 'seat-sport', seatMat: 'leather', color: '#5e1d15', insertMat: 'ribbed', insert: '#521a12', trim: 'carbon' },
  falcorn_hellhound: { style: 'street', seat: 'seat-sport', seatMat: 'leather', color: '#1a1a1c', insertMat: 'perforated', insert: '#5a1512', trim: 'alu' },
  kaze_kurogane: { style: 'street', seat: 'seat-sport', seatMat: 'leather', color: '#1b1b1e', insertMat: 'suede', insert: '#34343a', trim: 'piano' },
  hayate: { style: 'street', seat: 'seat-classic', seatMat: 'leather', color: '#191919', insertMat: 'tartan', insert: '#7c2a20', trim: 'piano' },
  kaze_senkou_tr: { style: 'gt', seat: 'seat-comfort', seatMat: 'leather', color: '#232427', insertMat: 'suede', insert: '#4a0f13', trim: 'carbon' },
  valenza_corsa: { style: 'gt', seat: 'seat-bucket', seatMat: 'leather', color: '#2a2523', insertMat: 'suede', insert: '#58392a', trim: 'carbon' },
  kronos_fulmine: { style: 'gt', seat: 'seat-bucket', seatMat: 'suede', color: '#222327', insertMat: 'suede', insert: '#2b3820', trim: 'forged' },
  kronos_taurus: { style: 'gt', seat: 'seat-bucket', seatMat: 'leather', color: '#1f2023', insertMat: 'suede', insert: '#5a3216', trim: 'carbon' },
  basilisk_v12: { style: 'gt', seat: 'seat-bucket', seatMat: 'leather', color: '#26282b', insertMat: 'suede', insert: '#3a3c40', trim: 'forged' },
  tornado_gt: { style: 'gt', seat: 'seat-comfort', seatMat: 'leather', color: '#5f4029', insertMat: 'quilted', insert: '#5f4029', trim: 'wood' },
  tornado_gt3: { style: 'race', seat: 'seat-fia', seatMat: 'suede', color: '#141416', insertMat: 'suede', insert: '#1f1f23', trim: 'carbon' },
};
const NEW = { style: 'gt' as const, seat: 'seat-sport', seatMat: 'leather', color: '#1b1b1e', insertMat: 'suede', insert: '#2a2a2f', trim: 'carbon' };
/** what the feet and the left hand do: not in the car's telemetry, so the game passes it on */
export interface CockpitInput { clutch: number; handbrake: number }

const dispose = (o: THREE.Object3D | null) => { if (!o) return; o.removeFromParent(); o.traverse((c) => { const m = c as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); };
/** a frame looking along +z = n, upright */
function face(o: THREE.Object3D, at: V3, n: V3) { const z = new THREE.Vector3(...n).normalize(), x = new THREE.Vector3(0, 1, 0).cross(z).normalize(), y = z.clone().cross(x); o.position.set(...at); o.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }

const PANE = 0.07, WINDOW = /^(?!.*(light|lamp|tail|indicator)).*(glass|window|windscreen)/i;
const NIGHT_FILL = new THREE.Color(0.19, 0.178, 0.17);
export class Cockpit {
  readonly root = new THREE.Group();
  private readonly room: Room; readonly mats: CabinMaterials; private stale = true;
  readonly eye = new THREE.Vector3();
  /** where the navigation screen goes (null: nowhere to see it) */
  nav: { c: V3; n: V3 } | null;
  onNav?: (nav: { c: V3; n: V3 } | null) => void;
  readonly input: CockpitInput = { clutch: 0, handbrake: 0 };
  /** set by the camera: sitting inside, and what of the driver to show */
  view = { seated: false, wheel: true, arms: true, range: 0, mph: false, /** courtesy lights: 1 in the garage, a glimmer on the road */ lamp: 0.3 };
  private space: Space; private stock: { interior: THREE.Object3D[]; seats: THREE.Object3D[] } = { interior: [], seats: [] }; private liners: THREE.Object3D[] = []; private tints: Tint[] = [];
  private col = new THREE.Group(); private spin = new THREE.Group(); private wheel!: BuiltWheel; private wheelId = ''; private leds = new ShiftLights(); private screen: Cluster | null = null;
  private cluster!: Cluster; private pods: Pod[] = []; private cabin: THREE.Group | null = null; private doorCards: THREE.Object3D[] = []; private at: CabinParts | null = null; private seats: THREE.Group | null = null; private cage: THREE.Group | null = null; private belts: THREE.Group | null = null;
  private lever: Lever | null = null; private pedals: Pedals | null = null; private mirror: THREE.Group | null = null; private hanger: THREE.Group | null = null; private toy: ReturnType<typeof buildToy> = null; private stars: THREE.Points | null = null;
  private keys: Record<string, string> = {}; private angle = 0; private cur: Cabin = defaultCabin(); private gearAt = -1e9; private lastGear = 0; private sw = new THREE.Vector2(); private swV = new THREE.Vector2(); private bobX = 0; private bobV = 0; private leverPos = new THREE.Vector2();
  static mirrorTex = texture(new THREE.DataTexture(new Uint8Array([40, 44, 50, 255]), 1, 1)); static mirrorOn = uniform(0); private static glass: THREE.MeshBasicNodeMaterial | null = null;
  static get mirrorGlass() { if (!this.glass) { (this.mirrorTex.value as THREE.Texture).needsUpdate = true; const m = new THREE.MeshBasicNodeMaterial({ reflectivity: 0, name: 'cabin_mirror' }), p = uv(); m.colorNode = mix(vec3(0.05, 0.055, 0.065).mul(p.y.mul(0.8).add(0.4)), (this.mirrorTex.sample(vec2(float(1).sub(p.x), p.y.oneMinus())) as unknown as THREE.Node<'vec4'>).rgb.mul(0.92), this.mirrorOn); this.glass = m; } return this.glass; }

  private sideGlass = new THREE.Group();
  /** live glass in the door mirrors, each turned halfway between the driver's eyes and the road behind like a set mirror */
  private doorMirrors(m: NonNullable<CockpitCfg['mirrors']>) {
    { let A = 0; m.p.forEach(([x, y], i) => { const q = m.p[(i + 1) % m.p.length]; A += x * q[1] - q[0] * y; }); if (A < 0) m = { c: m.c, p: [...m.p].reverse() }; }   // outlines were measured either way round; drawn backwards the glass is invisible
    const xs = m.p.map((q) => q[0]), ys = m.p.map((q) => q[1]), x0 = Math.min(...xs), w = Math.max(...xs) - x0, y0 = Math.min(...ys), h = Math.max(...ys) - y0;
    for (const s of [1, -1]) {
      const c = new THREE.Vector3(m.c[0] * s, m.c[1], m.c[2]), n = this.eye.clone().sub(c).normalize().add(new THREE.Vector3(0, 0, -1)).normalize(), ax = new THREE.Vector3(0, 1, 0).cross(n).normalize(), ay = n.clone().cross(ax);
      const P: number[] = [0, 0, 0], U: number[] = [], I: number[] = [], N: number[] = [], put = (x: number, y: number) => U.push((s > 0 ? 0 : 0.58) + 0.42 * (s > 0 ? (x - x0) / w : 1 - (x - x0) / w), (y - y0) / h); put(0, 0);
      m.p.forEach(([x, y], i) => { P.push(x * s, y, 0); put(x, y); const a = i + 1, b = (i + 1) % m.p.length + 1; if (s > 0) I.push(0, a, b); else I.push(0, b, a); }); for (let i = 0; i < P.length / 3; i++) N.push(0, 0, 1);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); g.setIndex(I);
      const q = new THREE.Mesh(g, Cockpit.mirrorGlass); q.name = 'wheel_driver_side_mirror'; q.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax, ay, n)); q.position.copy(c); q.layers.set(PROP_DETAIL_LAYER); this.sideGlass.add(q);
    }
    this.sideGlass.name = 'wheel_driver_side_mirrors'; this.root.add(this.sideGlass); this.freeze(this.sideGlass);
  }

  constructor(readonly model: THREE.Object3D, readonly cfg: CockpitCfg, readonly id: string, private driver: Driver, private panels: ModularCarPanels, scale: number, private redline = 7500, private fuelMax = 40) {
    this.room = new Room(model, new THREE.Vector3(0, cfg.roof - 0.05, cfg.eye[2] + 0.22), new THREE.Vector3(0, cfg.roof + 0.05, cfg.eye[2] + 1.15)); this.mats = new CabinMaterials(this.room); driver.setRoom(this.room);
    this.root.name = 'wheel_driver_cockpit'; this.space = new Space(cfg); this.eye.set(...cfg.eye); this.nav = cfg.nav; model.add(this.root);
    for (const nm of ['interior', 'seat_L', 'seat_R']) { const o = model.getObjectByName(nm); if (o) (nm === 'interior' ? this.stock.interior : this.stock.seats).push(o); }
    // some files keep the windscreen among the cabin's parts: it stays with the body when another cabin goes in
    for (const o of this.stock.interior) { const W: THREE.Mesh[] = [], b = new THREE.Box3(), v = new THREE.Vector3(); o.updateWorldMatrix(true, true); const inv = new THREE.Matrix4().copy(model.matrixWorld).invert(); o.traverse((c) => { const m = c as THREE.Mesh; if (m.isMesh && !Array.isArray(m.material) && m.material.transparent && b.setFromObject(m).applyMatrix4(inv).getSize(v).length() > 0.8 && b.max.y > this.eye.y + 0.05) W.push(m); }); for (const m of W) { m.name = `glass_${m.name}`; o.parent!.attach(m); } }
    if (cfg.mirrors) this.doorMirrors(cfg.mirrors);
    // the cabin's own materials, apart from the outside's, so that they can be recoloured
    const own = new Map<THREE.Material, THREE.Material>(), take = (m: THREE.Mesh) => {
      if (Array.isArray(m.material)) return; let k = own.get(m.material);
      if (!k) { k = m.material.clone(); own.set(m.material, k); const s = k as THREE.MeshStandardMaterial, look = lookOf(id, k.name), stuff = look.is; if (!k.transparent && s.isMeshStandardMaterial) { if (look.plain) s.map = s.normalMap = s.roughnessMap = s.metalnessMap = null; if (look.color) s.color.set(look.color); } if (!k.transparent && s.isMeshStandardMaterial) { const t = installTint(s, this.room, (b) => dressStock(s, stuff, b)); if (stuff !== 'as is' || s.metalness < 0.6) this.tints.push(t); } }
      m.material = k;
    };
    for (const o of [...this.stock.interior, ...this.stock.seats]) o.traverse((c) => { if ((c as THREE.Mesh).isMesh) take(c as THREE.Mesh); });
    // the cabin's trim on doors and body wears the same
    if (this.stock.interior.length) model.traverse((c) => { const m = c as THREE.Mesh; if (m.isMesh && !Array.isArray(m.material) && !/^wheel|tyre|driver/i.test(m.name) && (!/underbody/i.test(m.name) || (listed(id, m.material.name) && this.within(m))) && insideName(id, m.material.name) && !m.material.transparent) take(m); });
    model.traverse((c) => { const l = ((c as THREE.Mesh).material as THREE.Material | undefined)?.userData?.livery as { cabin?: { value: THREE.Vector4 } } | undefined; if ((l?.cabin?.value as THREE.Vector4 | undefined)?.isVector4) this.skins.add(l!.cabin!.value); });   // (a cloned material's userData is a plain copy; its shader still reads the original)
    if (DIM[id]) model.traverse((c) => { const m = (c as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined, v = m && !Array.isArray(m) ? DIM[id][m.name] : undefined; if (v !== undefined) m!.emissiveIntensity = v; });
    for (const nm of ['interior_door_shell_L', 'interior_door_shell_R']) { const o = model.getObjectByName(nm); if (o) this.liners.push(o, ...(o.parent?.children.filter((c) => /card/i.test(c.name)) ?? [])); }
    face(this.col, cfg.wheel.c, cfg.wheel.n); this.col.add(this.spin); this.root.add(this.col);
    const h = hips(cfg)[0]; driver.place(new THREE.Vector3(...h), this.eye, scale);
    this.cluster = new Cluster(cfg.cluster.w, cfg.cluster.h, this.mats, cfg.cabin === 'built'); this.root.add(this.cluster.group);
    this.apply(this.cur);
  }
  private seatedWas: boolean | null = null; private skins = new Set<THREE.Vector4>(); private panes = new Map<THREE.Material, number>();
  /** window tint is for those outside: from the seat every pane is nearly clear (several bodies have two of them, one behind the other) */
  private clearPanes(inside: boolean) {
    if (!inside) { for (const [m, o] of this.panes) if (m.opacity === PANE) m.opacity = o; this.panes.clear(); return; }
    this.model.traverse((c) => { const m = (c as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (!m || Array.isArray(m) || !m.transparent || !m.color || m.opacity <= PANE || (!WINDOW.test(m.name) && (m.map || m.opacity > 0.9)) || this.panes.has(m) || /^wheel|driver|beam|flame|blur|glow|shadow/i.test(c.name)) return; const { r, g, b } = m.color; if (Math.max(r, g, b) - Math.min(r, g, b) < 0.12) this.panes.set(m, m.opacity); });
    for (const m of this.panes.keys()) m.opacity = PANE;
  }
  /** the mesh lies in the cabin, not under the floor or in a wheel arch */
  private within(m: THREE.Mesh) { const g = m.geometry; if (!g.boundingBox) g.computeBoundingBox(); m.updateWorldMatrix(true, false); this.model.updateWorldMatrix(true, false); const p = g.boundingBox!.getCenter(new THREE.Vector3()).applyMatrix4(m.matrixWorld).applyMatrix4(new THREE.Matrix4().copy(this.model.matrixWorld).invert()), e = this.cfg.eye; return Math.abs(p.x) < 0.95 && p.y > this.space.floor - 0.12 && p.y < this.cfg.roof + 0.08 && p.z > e[2] - 1.2 && p.z < this.cfg.wheel.c[2] + 1.0; }
  /** the engine in the car: where the red line is */
  setRedline(r: number) { if (r > 500 && r !== this.redline) { this.redline = r; this.apply(this.cur); } }
  get hasMirror() { return !!this.mirror; }
  ownedNodes() { return [this.root, ...this.stock.interior, ...this.stock.seats, ...this.doorCards]; }
  /** after the car's own merge: the factory cabin's meshes become a few */
  mergeStock() { let n = 0; for (const o of [...this.stock.interior, ...this.stock.seats]) n += mergeStaticMeshes(o, []); for (const o of [...this.stock.interior, ...this.stock.seats]) this.freeze(o); return n; }
  private freeze(o: THREE.Object3D, moving: THREE.Object3D[] = []) { o.traverse((c) => { if ((c as THREE.Mesh).isMesh || (c as THREE.Points).isPoints) { c.layers.set(PROP_DETAIL_LAYER); c.castShadow = false; } if (!moving.includes(c)) { c.updateMatrix(); c.matrixAutoUpdate = false; } }); }
  private changed(k: string, ...v: unknown[]) { const s = v.join('|'); if (this.keys[k] === s) return false; this.keys[k] = s; return true; }

  apply(c: Cabin) {
    this.cur = c; const M = this.mats, empty = this.cfg.cabin === 'built', b = BUILT[this.id] ?? NEW, style = c.cabin === 'stock' ? (empty ? b.style : null) : (c.cabin as 'street' | 'gt' | 'race'), S = this.space, d = defaultCabin();
    // colours: "as built" for a car that has its own look
    const asB = (k: keyof Cabin, own: string) => (c[k] === d[k] ? own : (c[k] as string)); const own = BUILT[this.id] ?? NEW;
    M.soft.set(asB('seatMat', own.seatMat), asB('seatColor', own.color)); M.top.set(['suede', 'cloth'].includes(asB('seatMat', own.seatMat)) ? asB('seatMat', own.seatMat) : 'leather', asB('seatColor', own.color)); M.soft2.set(asB('insertMat', own.insertMat), asB('insertColor', own.insert)); M.grip.set(c.wrap, c.wrapColor); M.trim.set(asB('trim', own.trim), c.trimColor); M.carpet.set('carpet', c.carpet); M.lining.set('suede', c.lining);
    M.glowColor.value.set(c.ambient || '#000000'); M.glowAmt.value = c.ambient ? 1.5 : 0; for (const t of this.tints) { t.amt.value = c.dashColor ? 1 : 0; if (c.dashColor) t.color.value.set(c.dashColor); }

    const seatId = c.seats === 'stock' ? (style ? b.seat : 'stock') : c.seats;
    if (this.changed('room', style, seatId, c.cage)) this.stale = true;
    if (this.changed('cabin', style)) {
      dispose(this.cabin); this.doorCards.forEach(dispose); this.doorCards = []; this.cabin = null; this.at = null;
      if (style) { const K = new Kit(), D: [Kit, Kit] = [new Kit(), new Kit()]; const w = this.cfg.wheel.c, inner = this.panels.whileShut(() => doorTrim(this.model, [this.panels.doorLPivot, this.panels.doorRPivot], w[2] - 1.15, w[2] + 0.62, S.floor - 0.02, this.cfg.roof));
        this.at = buildCabin(K, D, S, style, inner); this.cabin = K.build(M.slots, 'cabin'); this.root.add(this.cabin); this.freeze(this.cabin);
        this.doorCards = D.map((k, i) => { const g = k.build(M.slots, 'door_card'), piv = i ? this.panels.doorRPivot : this.panels.doorLPivot, r = i ? this.panels.doorRRest : this.panels.doorLRest; g.position.copy(r).negate(); piv.add(g); this.freeze(g); return g; }); }
      for (const o of this.stock.interior) o.visible = !style; for (const o of this.liners) o.visible = !style;
      this.nav = this.at?.nav ?? this.cfg.nav; this.onNav?.(this.nav);
    }
    for (const o of this.stock.seats) o.visible = !style && seatId === 'stock';
    if (this.changed('seats', seatId, style)) { dispose(this.seats); this.seats = null; if (seatId !== 'stock' && (style || this.stock.seats.length)) { const K = new Kit(); for (const h of hips(this.cfg)) seatInto(K, seatId, h); this.seats = K.build(M.slots, 'seats'); this.root.add(this.seats); this.freeze(this.seats); } }
    if (this.changed('belts', c.harness, c.harnessColor)) { dispose(this.belts); this.belts = null; if (c.harness !== 'none') { const K = new Kit(); hips(this.cfg).forEach((h) => harnessInto(K, h, parseInt(c.harnessColor.slice(1), 16), c.harness === 'six' ? 6 : 3)); this.belts = K.build(M.slots, 'belts'); this.root.add(this.belts); this.freeze(this.belts); } }
    const cage = c.cage === 'none' && style === 'race' && c.cabin === 'stock' ? 'full' : c.cage; if (this.changed('cage', cage, c.cageColor)) { dispose(this.cage); this.cage = null; if (cage !== 'none') { const K = new Kit(); buildCage(K, S, cage === 'full', parseInt(c.cageColor.slice(1), 16)); this.cage = K.build(M.slots, 'cage'); this.root.add(this.cage); this.freeze(this.cage); } }

    const wid = c.wheel === 'stock' ? FACTORY_WHEEL[this.id] ?? 'sw-gt' : c.wheel; this.wheelId = wid;
    if (this.changed('wheel', wid, c.wheelSize, c.mark, c.stitch)) {
      dispose(this.wheel?.group ?? null); dispose(this.screen?.group ?? null); this.screen = null; this.wheel = buildWheel(wid, M, c.wheelSize, c.mark, c.stitch, this.leds.mat); this.spin.add(this.wheel.group);
      if (STEERING[wid].hub === 'race') { this.screen = new Cluster(0.092, 0.046, M, false, false); this.screen.group.position.set(0, 0.014, STEERING[wid].shape === 'gt3' ? 0.0084 : 0.0104); this.wheel.group.add(this.screen.group); this.keys.dials = ''; } this.freeze(this.wheel.group);
    }
    const gid = c.gauges === 'stock' ? FACTORY_GAUGES[this.id] ?? 'gg-sport' : c.gauges, cl = this.at?.cluster ?? this.cfg.cluster, info = { redline: this.redline, mph: this.view.mph };
    if (this.changed('dials', gid, c.gaugeColor, this.view.mph, this.redline, cl.c.join())) { face(this.cluster.group, cl.c, cl.n); this.cluster.set(gid, c.gaugeColor, info); this.screen?.set('gg-race', c.gaugeColor, info); this.freeze(this.cluster.group, this.cluster.moving()); if (this.screen) this.freeze(this.screen.group); }
    if (this.changed('pods', c.pods, c.gaugeColor, style)) { this.pods.forEach((p) => dispose(p.group)); this.pods = []; const kinds = ({ none: [], one: ['boost'], two: ['boost', 'oil'], three: ['boost', 'oil', 'water'] } as Record<string, ('boost' | 'oil' | 'water')[]>)[c.pods] ?? []; kinds.forEach((k, i) => { const p = new Pod(k, 0.029, M, c.gaugeColor || undefined), base = this.nav?.c ?? cl.c, sx = Math.sign(cl.c[0] - base[0]) || 1, at: V3 = [cl.c[0] - sx * (this.cfg.cluster.w / 2 + 0.050 + i * 0.066), cl.c[1] + 0.012, cl.c[2]], n: V3 = [this.eye.x - at[0], this.eye.y - at[1], this.eye.z - at[2]]; face(p.group, at, n); this.root.add(p.group); this.freeze(p.group, [p.needle]); this.pods.push(p); }); }

    const sh = c.shifter === 'stock' ? (style === 'race' ? 'sequential' : style === 'street' ? 'manual' : 'none') : c.shifter, hx = Math.sign(this.cfg.wheel.c[0]) || 1;
    if (this.changed('shift', sh, c.knob, c.knobColor, style)) { dispose(this.lever?.group ?? null); this.lever = buildShifter(sh, c.knob, c.knobColor, M, hx); if (this.lever) { const w = this.cfg.wheel.c, p: V3 = this.at?.shifter ?? [w[0] - hx * Math.max(0.26, Math.abs(w[0]) - 0.02), Math.max(S.floor + 0.24, w[1] - 0.30), w[2] - 0.08]; this.lever.group.position.set(...p); this.root.add(this.lever.group); this.freeze(this.lever.group, [this.lever.stick, this.lever.brake!]); } }
    if (this.changed('pedals', c.pedals, sh)) { dispose(this.pedals?.group ?? null); const p = buildPedals(c.pedals, M, ['manual', 'short', 'gated', 'sequential', 'rally'].includes(sh)); p.group.position.set(this.cfg.wheel.c[0], S.floor, Math.min(this.cfg.wheel.c[2] + 0.42, S.z[0] - 0.12)); this.root.add(p.group); this.freeze(p.group, [p.throttle, p.brake, ...(p.clutch ? [p.clutch] : [])]); this.pedals = p; }
    if (this.changed('mirror', c.mirror, c.hanger, style)) { dispose(this.mirror); dispose(this.hanger); this.mirror = this.hanger = null; const p = [...(this.at?.mirror ?? this.cfg.mirror ?? [0, this.cfg.roof - 0.085, this.eye.z + 0.46])] as V3; { const z = this.eye.z + 0.46; if (p[2] < z) { p[2] = z; p[1] = Math.max(this.eye.y + 0.005, Math.min(p[1], S.top(z) - 0.075)); } } const n: V3 = [(this.eye.x - p[0]) * 0.5, (this.eye.y - p[1]) * 0.5, -0.6];
      if (c.mirror !== 'none') { this.mirror = buildMirror(c.mirror, M, Cockpit.mirrorGlass); face(this.mirror, p, n); this.root.add(this.mirror); this.freeze(this.mirror); } this.hanger = buildHanger(c.hanger, M); if (this.hanger) { this.hanger.position.set(p[0], p[1] - 0.022, p[2] + 0.018); this.hanger.rotation.order = 'XZY'; this.root.add(this.hanger); this.freeze(this.hanger, [this.hanger]); } }
    if (this.changed('toy', c.toy, style)) { dispose(this.toy?.group ?? null); this.toy = buildToy(c.toy, M); if (this.toy) { const n = this.cfg.nav, p: V3 = this.at?.toy ?? (n ? [n.c[0] - hx * 0.24, n.c[1] - 0.05, n.c[2] + 0.06] : [0, this.cfg.cluster.c[1] + 0.06, this.cfg.cluster.c[2] + 0.1]); this.toy.group.position.set(...p); this.root.add(this.toy.group); this.freeze(this.toy.group, this.toy.bob ? [this.toy.bob] : []); } }
    if (this.changed('stars', c.stars)) { if (this.stars) { this.stars.geometry.dispose(); this.stars.removeFromParent(); this.stars = null; } if (c.stars) this.stars = this.makeStars(); }
  }
  private backs: THREE.Mesh[] = [];
  /** once the car's meshes are final: the inside of its panels */
  line() { this.backs = lineShell(this.model, this.mats.shell, PROP_DETAIL_LAYER); }
  /** fibre-optic points in the headliner */
  private makeStars() {
    const P: number[] = []; let s = 11; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647); for (let i = 0; i < 900 && P.length < 900; i++) { const z = this.eye.z + 0.42 - r() * 1.1, x = (r() * 2 - 1) * 0.52, y = this.space.top(z) - 0.020; if (y < this.eye.y + 0.05 || Math.abs(x) > this.space.w(z, y - 0.07) - 0.03) continue; P.push(x, y - 0.05 * Math.pow(Math.abs(x) / 0.6, 5), z); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); const m = new THREE.PointsMaterial({ color: new THREE.Color(1.6, 1.8, 2.4), size: 1.4, sizeAttenuation: false, toneMapped: false }); const p = new THREE.Points(g, m); p.name = 'wheel_driver_stars'; this.root.add(p); this.freeze(p); return p;
  }

  private hp = [new THREE.Vector3(), new THREE.Vector3()]; private rimAt = [0, 1].map(() => ({ along: new THREE.Vector3(), out: new THREE.Vector3() })); private v = new THREE.Vector3(); private kn = new THREE.Vector3();
  /** how the daylight falls in: measured with the doors shut, once the parts are in */
  private measure() {
    this.stale = false; const c = this.cfg, z = c.wheel.c[2], back = this.backs.map((b) => b.visible);
    this.panels.whileShut(() => { this.model.updateWorldMatrix(true, true); this.room.measure(new THREE.Vector3(-0.95, this.space.floor - 0.08, c.eye[2] - 0.95), new THREE.Vector3(0.95, c.roof + 0.08, z + 0.95)); }); this.backs.forEach((b, i) => { b.visible = back[i]; });
  }
  update(out: Float64Array, dt: number, now: number, on = true) {
    if (this.stale && (this.view.range > 0 || this.view.seated)) this.measure();   // only the player's own car: nobody looks into the others that closely
    if (this.backs.length && this.backs[0].visible !== this.view.seated) for (const b of this.backs) b.visible = this.view.seated;
    if (this.seatedWas !== this.view.seated) { this.seatedWas = this.view.seated; this.clearPanes(this.view.seated); const tub = this.cfg.tub; for (const v of this.skins) if (tub && !this.view.seated) v.set(...tub); else v.set(this.view.seated ? 0.88 : 0, this.cfg.eye[1] - 0.17, this.cfg.eye[2] - 0.8, this.cfg.wheel.c[2] + 0.45); }
    const V = this.view, info = { redline: this.redline, mph: V.mph }, st = Math.max(-1, Math.min(1, out[OUT.steer] || 0)), range = (V.range || 540) * Math.PI / 360;
    this.angle += (st * range - this.angle) * Math.min(1, dt * 30); this.spin.rotation.z = this.angle; this.col.visible = !V.seated || V.wheel; this.driver.setView(V.seated, V.arms && V.wheel);
    if (!V.seated) this.room.lamp(V.lamp); if (V.seated) { const f = cabinFill.value; if (on) f.set(this.cur.ambient || '#000000').multiplyScalar(0.10).add(NIGHT_FILL); else f.copy(NIGHT_FILL); this.room.lamp(this.view.lamp); }
    if (this.keys.mph !== String(V.mph)) { this.keys.mph = String(V.mph); this.apply(this.cur); }
    this.fuelMax = Math.max(this.fuelMax, out[OUT.fuelLiters] || 0); this.cluster.update(out, info, now, on, V.seated, this.fuelMax); this.screen?.update(out, info, now, on, V.seated && V.wheel, this.fuelMax); this.leds.update(out, this.redline, now, on); if (V.seated) for (const p of this.pods) p.update(out, on, this.fuelMax);
    if (this.pedals) { const p = this.pedals; p.throttle.rotation.x = 0.28 * (out[OUT.throttle] || 0); p.brake.rotation.x = -0.16 * (out[OUT.brake] || 0); if (p.clutch) p.clutch.rotation.x = -0.30 * this.input.clutch; }

    const gear = Math.round(out[OUT.gear] || 0), L = this.lever; if (gear !== this.lastGear) { this.gearAt = now; if (L?.sequential) this.leverPos.y = gear > this.lastGear ? -0.22 : 0.22; this.lastGear = gear; }
    if (L) {
      if (L.sequential) this.leverPos.multiplyScalar(Math.exp(-dt * 9)); else { const hx = gear <= 0 ? (gear < 0 ? 1.5 : 0) : Math.floor((gear - 1) / 2) - 1, hz = gear === 0 ? 0 : gear < 0 ? -1 : gear % 2 ? 1 : -1; this.leverPos.lerp(this.v2.set(-hx * 0.17, hz * 0.20), Math.min(1, dt * 14)); }
      L.stick.rotation.set(this.leverPos.y, 0, -this.leverPos.x); if (L.brake) L.brake.rotation.x = (L.sequential ? -0.35 : 0.42) * this.input.handbrake;
    }
    // hands: on the rim; past a turn of the arms they slide along it; the one at the lever goes there for a gear change
    const w = this.wheel, s = this.driver.root.scale.x, lim = 1.95, fixed = !w || ['gt3', 'formula', 'yoke'].includes(STEERING[this.wheelId].shape), reach = L && gear !== 0 ? Math.max(0, 1 - Math.abs((now - this.gearAt) / 1000 - 0.16) / 0.20) : 0, hand = this.cfg.wheel.c[0] >= 0 ? 1 : 0;
    this.col.updateMatrix(); for (const i of [0, 1]) {
      const g = w.grips[i], a0 = Math.atan2(g[1], g[0]), a = a0 + Math.max(-lim, Math.min(lim, this.angle)), r = fixed || Math.abs(this.angle) < lim ? Math.hypot(g[0], g[1]) : w.r - 0.016, z = g[2], q = this.hp[i].set(Math.cos(a) * r, Math.sin(a) * r, z).applyMatrix4(this.col.matrix), R = this.rimAt[i], k = i ? 1 : -1;
      R.out.set(Math.cos(a), Math.sin(a), 0).transformDirection(this.col.matrix); R.along.set(-Math.sin(a) * k, Math.cos(a) * k, 0).transformDirection(this.col.matrix);
      if (i === hand && reach > 0 && L) { const e = reach * reach * (3 - 2 * reach); L.stick.updateMatrix(); this.kn.set(0, 0.17, 0).applyMatrix4(L.stick.matrix).add(L.group.position); q.lerp(this.kn, e); }
      q.sub(this.driver.root.position).divideScalar(s);
    }
    this.driver.setHands(this.hp, this.rimAt);
    if (V.seated && (this.hanger || this.toy?.bob)) {     // pendulum and nodding head, driven by the car's acceleration
      const ax = out[OUT.steer + 2] || 0, h = Math.min(dt, 0.033); this.swV.x += (-ax * 5 - this.sw.x * 60 - this.swV.x * 1.6) * h; this.swV.y += ((out[OUT.throttle] - out[OUT.brake] * 2 || 0) * 22 - this.sw.y * 60 - this.swV.y * 1.6) * h; this.sw.addScaledVector(this.swV, h); this.sw.clampScalar(-0.8, 0.8);
      if (this.hanger) { this.hanger.rotation.z = this.sw.x; this.hanger.rotation.x = this.sw.y; } if (this.toy?.bob) { this.bobV += ((this.swV.x + this.swV.y) * 3 - this.bobX * 170 - this.bobV * 3) * h; this.bobX += this.bobV * h; this.toy.bob.rotation.set(this.bobX * 0.5, 0, this.sw.x * 0.5); }
    }
  }
  private v2 = new THREE.Vector2();
  dispose() { for (const o of [this.root, ...this.doorCards]) dispose(o); }
}
