// Visual customisation, part by part (the garage's Paint / Aero / Wheels / Lights / Glass & exhaust tabs).
// Rules that keep it smooth: everything a player can change is a UNIFORM (colour, roughness, a style index) or an
// object's visibility, never a material swap or a new shader, so changing a part never compiles a pipeline. The few
// new meshes (procedural wings, underglow) are built once per car, hidden until chosen.
//
// Liveries: the models have no paint UV layout, so stripes are drawn in the car's own space (model space, x = left,
// y = up, z = forward) from the world position and a per-car inverse matrix (updated every frame by syncLivery).
import * as THREE from 'three/webgpu';
import { float, materialColor, mix, smoothstep, texture, uniform, uv, vec4 } from 'three/tsl';
import { installDualLayerCarPaint, type CarPaintWgslUniforms } from '../fx/carPaintWgsl';
/** a colour uniform as an rgb node (the typings keep 'color' and 'vec3' apart; the shader does not) */
const rgb = (u: THREE.UniformNode<'color', THREE.Color>) => u as unknown as THREE.Node<'vec3'>;

import { AERO_NAMES } from '../parts-names';
import { BodyFit, DIFFUSERS_FIT, SKIRTS_FIT, SPLITTERS_FIT, SeamPin, exactBox, fittedDiffuser, fittedSkirt, fittedSplitter, reshaped, type FitWheel } from './parts/fit';
import { WIDEBODY, WidebodyDeformer, widebodyTrack } from './parts/widebody';
import { CANARDS_FIT, DOORS_FIT, ROOFS_FIT, TIPS_FIT, TRUNKS_FIT, TYRES_FIT, buildCanards, buildTips, buildTyre, doorMove, panelAdd, pressed, roofMove, tipNozzles, trunkMove, type HingeStyle, type Nozzle, type PanelP } from './parts/modular';
import { RIM_SPECS } from './parts/rims';
import { WING_SPECS } from './parts/wings';
import { AERO_FINISHES, HEAD_TINTS, RIM_FINISHES, WINGS, cleanCustom, defaultCustom, type AeroFinish, type Custom, type HeadTint, type RimFinish, type WingKind } from '../custom-data';
import type { ModularPanelRig } from './garage/carPanelSplitter';
export { AERO_FINISHES, CANARDS, DIFFUSERS, DOORS, FENDERS, FRONT_BUMPERS, GLOW_COLOURS, HEAD_TINTS, HINGES, HOODS, LIVERIES, PART_COLOURS, REAR_BUMPERS, REAR_RIMS, RIM_FINISHES, RIMS, ROOFS, SKIRTS, SPLITTERS, TIPS, TRUNKS, TYRES, WINGS, cleanCustom, defaultCustom } from '../custom-data';
export type { AeroFinish, Custom, HeadTint, RimFinish, WingKind } from '../custom-data';

/**
 * Hidden garage parts (every wing, kit, bumper, hood, flare kit and rim set a car offers: hundreds of nodes) still had
 * their world matrices recomputed every frame: three walks hidden subtrees in updateMatrixWorld, and the car moves every
 * frame. A hidden part now skips that walk. Shown again, its next update recomputes it (updateMatrix() marks it dirty).
 * Raycasts and box fits use updateWorldMatrix, which is not affected.
 */
const frozen = new WeakSet<THREE.Object3D>();
function freezeWhenHidden(o: THREE.Object3D) {
  if (frozen.has(o)) return;
  frozen.add(o);
  const base = o.updateMatrixWorld;
  o.updateMatrixWorld = function (this: THREE.Object3D, force?: boolean) { if (this.visible) base.call(this, force); };
}

// ---- shader nodes installed once on a car's paint / carbon material (setupCarMaterials) -------------------------------
export type LiveryUniforms = CarPaintWgslUniforms;
/** Paint: dual-layer PBR clear-coat WGSL shader + model-space livery mask + dynamic dirt/wear mask + underglow sill wash. */
export function installLivery(paint: THREE.MeshPhysicalMaterial): LiveryUniforms {
  return installDualLayerCarPaint(paint as unknown as THREE.MeshPhysicalNodeMaterial);
}
export interface AeroUniforms { flat: THREE.UniformNode<'float', number>; color: THREE.UniformNode<'color', THREE.Color>; rough: THREE.UniformNode<'float', number> }
/** Carbon parts: the weave, or a flat colour (gloss / matte black, body colour). */
export function installAero(carbon: THREE.MeshPhysicalMaterial): AeroUniforms {
  const u: AeroUniforms = { flat: uniform(0), color: uniform(new THREE.Color(0x0b0c0e)), rough: uniform(0.28) };
  const weave = carbon.map ? texture(carbon.map, uv()).rgb.mul(materialColor) : materialColor;
  carbon.colorNode = mix(weave, rgb(u.color), u.flat);
  carbon.roughnessNode = u.rough;
  return u;
}

// ---- per car: parts, colours, lights ----------------------------------------------------------------------------------
type Std = THREE.MeshStandardMaterial;
const RIM: Record<RimFinish, [number, number]> = { chrome: [1, 0.05], gloss: [0.55, 0.18], satin: [0.7, 0.38], matte: [0.35, 0.7] };
const HEAD: Record<HeadTint, number> = { white: 0xfff3e0, ice: 0xd8e8ff, yellow: 0xffd98a };
const ONE = new THREE.Vector3(1, 1, 1);

const NOT_RIM = /tyre|tire|dis[ck]|rotor|brake|frein|caliper|radiator|mechanical/i;
export class CarCustomizer {
  private rim: Std[] = [];
  private caliper: Std[] = [];
  private exhaust: Std[] = [];
  private lens: Std[] = [];
  private tail: Std[] = [];
  private tailBase = new Map<Std, THREE.Color>();
  private lensBase = new Map<Std, number>();
  private m4 = new THREE.Matrix4();
  private stockWing: THREE.Object3D[] = [];
  private wings: Partial<Record<WingKind, THREE.Object3D>> = {};
  /** splitter / diffuser / skirt designs, by id (one visible per kind) */
  private kits: Record<string, THREE.Object3D> = {};
  /** generated rim designs: four copies each, parented to the wheel nodes */
  private wheelRims: Record<string, THREE.Object3D[]> = {};
  private rimMat!: THREE.MeshPhysicalMaterial;
  /** the model's own rim meshes: hidden when a generated rim is fitted */
  private rimMeshes: THREE.Mesh[] = [];
  /** the model's own aero panels: replaced (hidden) when a generated splitter/skirt is fitted */
  private stockPanels: Record<string, THREE.Object3D[]> = { splitter: [], skirt: [] };
  /** generated bumpers / hoods / doors / boot lids / roofs / canards, by id (doors: `<id>_L`, `<id>_R`) */
  private bodyParts: Record<string, THREE.Object3D> = {};
  /** how to make the ones not chosen yet: a part's geometry is built the first time it is fitted (ensure) */
  private makers: Record<string, () => THREE.Object3D> = {};
  /** the car's own door / boot / roof skins, hidden while a replacement is fitted */
  private skins: { doorL: THREE.Mesh[]; doorR: THREE.Mesh[]; trunk: THREE.Mesh[]; roof: THREE.Mesh[] } = { doorL: [], doorR: [], trunk: [], roof: [] };
  private tyreSets: Record<string, THREE.Object3D[]> = {};
  private stockTyres: THREE.Mesh[] | null = null;
  /** the room a rim has on each wheel, in metres of the wheel's own space (the Unreal export scales its shared rims to it) */
  readonly rimDims: { R: number; W: number; x: number; k: number }[] = [];
  private wheelDims: { R: number; r: number; W: number; x: number; k: number; side: 1 | -1 }[] = [];
  private tipSets: Record<string, { node: THREE.Object3D; nozzles: Nozzle[] }> = {};
  private tipMat!: Std;
  private readonly boreMat = new THREE.MeshStandardMaterial({ name: 'exhaust_bore', color: 0x060607, roughness: 0.9, metalness: 0.2 });
  private readonly pinMat = new THREE.MeshStandardMaterial({ name: 'panel_detail', color: 0x8c1512, roughness: 0.5, metalness: 0.3 });
  private blackMat: THREE.MeshPhysicalMaterial | null = null;
  /** a fleet car's own rims (materials not called rim): they keep their look until the player picks a colour or finish */
  private ownRims: { m: Std; color: THREE.Color; metal: number; rough: number }[] = [];
  /** where this car's own tailpipes end (CarVisual), and where the fitted ones do (null: stock) */
  stockNozzles?: () => Nozzle[];
  fittedNozzles: Nozzle[] | null = null;
  /** the fitted pipes changed (CarVisual moves the flames) */
  onTips?: () => void;
  /** a part was built after the car (DamageVisuals registers it, so it dents like the panel it replaces) */
  onPart?: (o: THREE.Object3D) => void;
  /** the model's own bumpers and hood, hidden when a generated one is fitted */
  private bodyStock: { front?: THREE.Object3D; rear?: THREE.Object3D; hood?: THREE.Object3D } = {};
  /** Gameplay-driven paint wear uniforms: wear (road grime), scuff (scrapes/damage), wakeSpray (drafting mist). */
  private wear = 0;
  private scuff = 0;
  private wakeSpray = 0;
  /** Update the WGSL dynamic dirt/wear mask uniforms (zero material mutations, zero shader recompiles). */
  setWear(t: number, scuff = this.scuff, wakeSpray = this.wakeSpray) {
    const w = Math.max(0, Math.min(1, t));
    const sc = Math.max(0, Math.min(1, scuff));
    const ws = Math.max(0, Math.min(1, wakeSpray));
    if (Math.abs(w - this.wear) < 0.002 && Math.abs(sc - this.scuff) < 0.002 && Math.abs(ws - this.wakeSpray) < 0.002) return;
    this.wear = w;
    this.scuff = sc;
    this.wakeSpray = ws;
    const lu = this.paint?.userData.livery as LiveryUniforms | undefined;
    if (lu) {
      lu.wear.value = w;
      lu.scuff.value = sc;
      lu.wakeSpray.value = ws;
    }
  }
  getWear() { return { wear: this.wear, scuff: this.scuff, wakeSpray: this.wakeSpray }; }
  /** Update the 8 localized perimeter clearcoat/paint scratch intensities (0..1: FL, FC, FR, L, R, RL, RC, RR). */
  setScratches(nodes: readonly number[]) {
    const lu = this.paint?.userData.livery as LiveryUniforms | undefined;
    if (!lu) return;
    lu.scratchA.value.set(nodes[0] ?? 0, nodes[1] ?? 0, nodes[2] ?? 0, nodes[3] ?? 0);
    lu.scratchB.value.set(nodes[4] ?? 0, nodes[5] ?? 0, nodes[6] ?? 0, nodes[7] ?? 0);
  }
  /** paint clone for imported parts: double-sided, so an inverted-winding export can never read as a black hole */
  private extraMat?: THREE.Material;
  /** widebody kits: the car's own body swells around the arches (parts/widebody.ts), no added flare part */
  private widebody!: WidebodyDeformer;
  /** rivet heads along the arch lips for the bolt-on kits (one mesh, re-seated on the swollen surface per kit) */
  private rivets: THREE.Mesh | null = null;
  private wheelNodes: THREE.Object3D[] = [];
  /** the body's outlines every generated part is fitted to (parts/fit.ts) */
  fit!: BodyFit;
  private glow: THREE.Mesh;
  /** the pool's real size: the warm-up trick scales optional parts to ~0 and restores 1, which is not the pool's size */
  private glowScale = new THREE.Vector3(1, 1, 1);
  private glowColor = uniform(new THREE.Color(0xff2d55));
  /** Underglow look (all uniforms, so it tunes without a rebuild). ?glow=strength:3.4,outer:0.95,inner:0.16,power:1.6 */
  private glowStrength = uniform(3.2);
  private glowInner = uniform(0.16);
  private glowOuter = uniform(0.9);
  private glowPower = uniform(1.6);
  private box = new THREE.Box3();
  private aeroMat: THREE.MeshPhysicalMaterial;
  current = defaultCustom();
  /** frames left in which the optional parts are drawn at ~zero size (their shaders compile now, behind the loading
   *  screen, not as a hitch the first time the player picks one) */
  private warm = 3;

  constructor(private model: THREE.Object3D, private paint: THREE.MeshPhysicalMaterial | null, private glass: THREE.MeshPhysicalMaterial | null,
              carbon: THREE.MeshPhysicalMaterial | null, private headlights: THREE.SpotLight[] = [], wheelNodes?: THREE.Object3D[],
              private modularPanels?: ModularPanelRig) {
    model.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(model.matrixWorld).invert(), tmp = new THREE.Box3();
    // own copies of the shared (cached glTF) materials this car recolours, so another car with the same model keeps its own
    const own = new Map<THREE.Material, Std>();
    const mine = (m: THREE.Mesh, i: number, mat: THREE.Material, list: Std[]) => {
      let c = own.get(mat);
      if (!c) { c = (mat as Std).clone(); own.set(mat, c); list.push(c); }
      if (Array.isArray(m.material)) m.material[i] = c; else m.material = c;
      return c;
    };
    // Fleet wheels (tools/pipeline: tyre faces are 'og_tyre') name their rim materials as the source did: everything on
    // such a wheel that is not the tyre or the brake is its rim.
    const fleetRims = new Set<THREE.Mesh>();
    for (const w of wheelNodes ?? []) {
      const ms: THREE.Mesh[] = [];
      w.traverse((o) => { if ((o as THREE.Mesh).isMesh && !/blur|glow/.test(o.name)) ms.push(o as THREE.Mesh); });
      const nm = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material[0] : m.material).name ?? '';
      if (ms.some((m) => /^og_tyre/.test(nm(m)))) for (const m of ms) if (!/^og_tyre|dis[ck]|rotor|brake|frein|caliper|radiator|mechanical/i.test(nm(m))) fleetRims.add(m);
    }
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (fleetRims.has(m)) {
        const list: Std[] = [], c = mine(m, 0, Array.isArray(m.material) ? m.material[0] : m.material, list);
        if (list.length && c.color) this.ownRims.push({ m: c, color: c.color.clone(), metal: c.metalness, rough: c.roughness });
        this.rimMeshes.push(m);
        return;
      }
      if (m.geometry && !m.name.startsWith('wheel_contact')) {
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        tmp.copy(m.geometry.boundingBox!).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
        if (!/^beam|shadow|blur/.test(m.name)) this.box.union(tmp);
      }
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mat, i) => {
        const n = mat.name ?? '';
        if (/^rim/i.test(n)) { mine(m, i, mat, this.rim); if (!this.rimMeshes.includes(m)) this.rimMeshes.push(m); }
        else if (n === 'caliper') mine(m, i, mat, this.caliper);
        else if (/exhaust_chrome/.test(n) || (/exhaust_tips/.test(m.name) && n === 'chrome')) mine(m, i, mat, this.exhaust);
        else if (/^light_head$|^headlight_lens$/.test(n) || /^drl_/.test(m.name)) { const c = mine(m, i, mat, this.lens); if (!this.lensBase.has(c)) this.lensBase.set(c, c.emissive ? Math.max(c.emissive.r, c.emissive.g, c.emissive.b) : 0); }
        else if (/^light_tail$|^taillight$|^tail_lens$/.test(n)) { const c = mine(m, i, mat, this.tail); if (!this.tailBase.has(c)) this.tailBase.set(c, c.color.clone()); }
      });
    });
    // Stock wing(s): every node that looks like the model's own spoiler, not just the first node called 'wing'.
    // A model can carry the blade and its stands as siblings (or a 'wing_assembly' under 'wing'), and missing one of
    // them is exactly what leaves a second spoiler on the car; collect them all, outermost first, de-duplicated.
    {
      const stockName = /^(wing|wing_assembly|spoiler|rear_wing|ducktail|gt_wing|tail_wing)([_ .-]|$)/i;
      const collect = (o: THREE.Object3D) => {
        if (!stockName.test(o.name)) return false;
        for (let q: THREE.Object3D | null = o; q && q !== model; q = q.parent) if (this.stockWing.includes(q)) return true;
        this.stockWing.push(o);
        return true;
      };
      model.traverse((o) => { collect(o); });
      // the old single-node fallback, kept for models whose assembly is named differently from its parts
      if (!this.stockWing.length) {
        const w = model.getObjectByName('wing') ?? model.getObjectByName('wing_assembly');
        if (w) this.stockWing.push(w);
      }
    }
    for (const o of [model.getObjectByName('splitter')]) if (o) this.stockPanels.splitter.push(o);
    for (const n of ['skirt_L', 'skirt_R']) { const o = model.getObjectByName(n); if (o) this.stockPanels.skirt.push(o); }
    // The body's own outlines (parts/fit.ts): every generated part is swept along them, so it sits on THIS car.
    // the wheel nodes come from the car (its visual config names them); the fallback is the Vela's naming
    this.wheelNodes = wheelNodes?.length ? wheelNodes : ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']
      .map((n) => model.getObjectByName(n)).filter((w): w is THREE.Object3D => !!w);
    // a rim is also anything under a node called *rim* inside a wheel (models that do not name the material)
    for (const wn of this.wheelNodes) wn.traverse((o) => {
      const mm = o as THREE.Mesh;
      if (!mm.isMesh || this.rimMeshes.includes(mm) || NOT_RIM.test((Array.isArray(mm.material) ? mm.material[0] : mm.material).name ?? '')) return;   // the node may hold the whole wheel (aether_solis)
      for (let q: THREE.Object3D | null = mm; q && q !== wn; q = q.parent) if (/rim/i.test(q.name)) { this.rimMeshes.push(mm); break; }
    });
    // and where nothing says rim (hayate), it is what the wheel has besides its tyre and brakes
    for (const wn of this.wheelNodes) {
      const ms: THREE.Mesh[] = [], nm = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material[0] : m.material).name ?? ''; wn.traverse((o) => { if ((o as THREE.Mesh).isMesh && !/blur|shadow|contact/.test(o.name)) ms.push(o as THREE.Mesh); });
      if (!ms.some((m) => this.rimMeshes.includes(m)) && ms.some((m) => /tyre|tire/i.test(nm(m)))) for (const m of ms) if (!NOT_RIM.test(nm(m) + m.name)) this.rimMeshes.push(m);
    }
    const fitWheels: FitWheel[] = this.wheelNodes.map((wn) => {
      const wbx = exactBox(wn, inv, (mm) => /blur|shadow/.test(mm.name));
      const c = wbx.getCenter(new THREE.Vector3());
      return { x: c.x, y: c.y, z: c.z, r: wbx.isEmpty() ? 0.34 : (wbx.max.y - wbx.min.y) / 2, w: wbx.isEmpty() ? 0.25 : wbx.max.x - wbx.min.x } as FitWheel & { w: number };
    });
    const notBody = /^wheel|caliper|^beam|shadow|blur|interior|seat|dashboard|steering|driver|plate|disc|^hub/i;
    const fit = new BodyFit(model, fitWheels, (mesh) => {
      for (let o: THREE.Object3D | null = mesh; o && o !== model; o = o.parent) if (notBody.test(o.name) || this.stockWing.includes(o)) return true;
      return false;
    });
    this.fit = fit;
    // rear wings stand on the tail deck (the stock wing's own box hung them in the air above its stands)
    const wb = fit.wingBase();
    this.aeroMat = carbon ?? new THREE.MeshPhysicalMaterial({ color: 0x101215, roughness: 0.3, metalness: 0.2, clearcoat: 0.8, name: 'carbon' });
    // every wing design in parts/wings.ts: built once against this car's boxes, hidden until chosen
    for (const spec of WING_SPECS) {
      const g = spec.build({ box: this.box, wb, mat: this.aeroMat });
      g.name = 'wing_' + spec.id;
      g.visible = false;
      this.wings[spec.id] = g;
      model.add(g);
    }
    // aero kits: splitters / diffusers / skirts, each a thin section following the bumper / sill it belongs to
    for (const spec of AERO_NAMES) {
      const g = spec.kind === 'splitter' ? fittedSplitter(fit, this.aeroMat, SPLITTERS_FIT[spec.id] ?? { out: 0.05 })
        : spec.kind === 'diffuser' ? fittedDiffuser(fit, this.aeroMat, DIFFUSERS_FIT[spec.id] ?? { out: 0.05 })
        : fittedSkirt(fit, this.aeroMat, SKIRTS_FIT[spec.id] ?? { out: 0.04 });
      g.name = 'kit_' + spec.id;
      g.visible = false;
      this.kits[spec.id] = g;
      model.add(g);
    }
    // Body panels. A generated shell cannot follow a real nose, so every bumper / hood option is the car's OWN panel,
    // copied and reshaped (parts/fit.ts reshaped): it seats in the same opening by construction. The edge that meets
    // the fenders never moves; the change grows from there to the nose / tail.
    this.bodyStock = { front: model.getObjectByName('bumper_front') ?? undefined, rear: model.getObjectByName('bumper_rear') ?? undefined, hood: model.getObjectByName('hood') ?? undefined };
    const paintMat = this.paint ?? this.aeroMat;
    const boxOf = (o: THREE.Object3D) => {
      const bx = new THREE.Box3();
      o.updateWorldMatrix(true, true);
      o.traverse((mm) => {
        const mesh = mm as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        bx.union(tmp.copy(mesh.geometry.boundingBox!).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld)));
      });
      return bx;
    };
    const sm = (a0: number, b0: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a0) / (b0 - a0))); return k * k * (3 - 2 * k); };
    const G = fit.ground;
    /** bumper: wider by `wide` (share), its lower edge `lip` m further out and `drop` m lower; dir +1 front, -1 rear */
    // where each replaceable panel touches the rest of the car (parts/fit.ts SeamPin): its variants never move there
    const isBodyMesh = (mesh: THREE.Mesh) => {
      for (let o: THREE.Object3D | null = mesh; o && o !== model; o = o.parent) if (notBody.test(o.name) || this.stockWing.includes(o)) return false;
      return true;
    };
    const pins = new Map<THREE.Object3D, SeamPin>();
    const pinOf = (stock: THREE.Object3D) => { let p = pins.get(stock); if (!p) pins.set(stock, (p = new SeamPin(model, stock, isBodyMesh))); return p; };
    const bumper = (stock: THREE.Object3D, dir: 1 | -1, wide: number, lip: number, drop: number, chin = 0) => {
      const bx = boxOf(stock), seam = dir > 0 ? bx.min.z : bx.max.z, len = Math.max(0.2, bx.max.z - bx.min.z), pin = pinOf(stock);
      // each mesh keeps its own material: the grille, the mesh insert and the lamps of a bumper are not paint
      return shape(stock, null, (v) => {
        // 0 where the bumper meets the fenders, hood, lamps or grille (wherever that seam runs on this car), 1 at the nose
        const k = sm(0.05, 0.6, ((v.z - seam) * dir) / len) * pin.pin(v);
        const lowK = 1 - sm(0.02, 0.26, v.y - G - 0.1);               // 1 along the lower edge, 0 above the grille line
        v.x *= 1 + wide * k;
        v.z += dir * (lip * lowK * k + 0.004 * k);                    // 4 mm proud: never fights the panel it replaces
        v.y -= drop * lowK * k;
        if (chin) v.z += dir * chin * k * (1 - sm(0.0, 0.34, Math.abs(v.x))) * lowK;   // a pointed centre section
      });
    };
    const FRONTS: Record<string, [number, number, number, number]> = {
      'front-smooth': [0.004, 0.0, 0.0, 0], 'front-gt': [0.02, 0.025, 0.012, 0], 'front-intake': [0.012, 0.01, 0.02, 0.03],
      'front-split': [0.008, 0.045, 0.014, 0], 'front-canard': [0.026, 0.02, 0.008, 0], 'front-track': [0.036, 0.05, 0.022, 0.02],
      'front-rs-canard': [0.038, 0.052, 0.024, 0.016], 'front-sp3-louvre': [0.024, 0.038, 0.016, 0.036],
      'front-shell-wide': [0.045, 0.02, 0.0, 0], 'front-shell-track': [0.03, 0.04, 0.03, 0],
    };
    const REARS: Record<string, [number, number, number, number]> = {
      'rear-smooth': [0.004, 0.0, 0.0, 0], 'rear-diffuser': [0.01, 0.02, 0.02, 0], 'rear-twin': [0.016, 0.015, 0.01, 0.02],
      'rear-aggressive': [0.03, 0.04, 0.02, 0], 'rear-gt': [0.022, 0.025, 0.012, 0], 'rear-track': [0.036, 0.045, 0.024, 0.02],
      'rear-shell-wide': [0.045, 0.02, 0.0, 0], 'rear-shell-deep': [0.02, 0.05, 0.03, 0],
    };
    const addBody = (id: string, make: () => THREE.Object3D) => { this.makers[id] = make; };
    /** a panel cut out of a one-piece body has loose triangles: it needs its own normals carried along (parts/modular.ts) */
    const shape = (stock: THREE.Object3D, mat: THREE.Material | null, move: (v: THREE.Vector3) => void) => {
      let loose = false;
      stock.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !m.geometry.index) loose = true; });
      return loose ? pressed(model, stock, mat, move) : reshaped(model, stock, mat, move);
    };
    if (this.bodyStock.front) for (const [id, [wd, lp, dr, ch]] of Object.entries(FRONTS)) addBody(id, () => bumper(this.bodyStock.front!, 1, wd, lp, dr, ch));
    if (this.bodyStock.rear) for (const [id, [wd, lp, dr, ch]] of Object.entries(REARS)) addBody(id, () => bumper(this.bodyStock.rear!, -1, wd, lp, dr, ch));
    if (this.bodyStock.hood) {
      const hb = boxOf(this.bodyStock.hood), hw2 = Math.max(0.2, (hb.max.x - hb.min.x) / 2), hc = (hb.max.z + hb.min.z) / 2, hl = Math.max(0.3, (hb.max.z - hb.min.z) / 2);
      // a hood: raised by `h` over the middle `wshare` of its width, with a trough of `dip` down the centre; its rim stays flush
      const stockHood = this.bodyStock.hood;
      const hood = (h: number, wshare: number, dip: number, mat: THREE.Material) => { const hoodPin = pinOf(stockHood); return shape(stockHood, mat, (v) => {
        const u = Math.abs(v.x) / hw2, t = Math.abs(v.z - hc) / hl, w = hoodPin.pin(v);
        const edge = (1 - sm(0.72, 0.98, u)) * (1 - sm(0.7, 0.98, t)) * w;   // flush with the fenders, cowl and lamps
        const dome = 1 - sm(wshare * 0.45, wshare, u);
        v.y += 0.003 * w + edge * (h * dome - dip * (1 - sm(0.04, 0.2, u)));
      }); };
      const HOODS_FIT: Record<string, [number, number, number, boolean]> = {
        'hood-smooth': [0.0, 1, 0, false], 'hood-vented': [0.024, 0.7, 0.03, false], 'hood-bulge': [0.03, 0.75, 0, false],
        'hood-power': [0.05, 0.42, 0, false], 'hood-carbon': [0.0, 1, 0, true], 'hood-track': [0.034, 0.6, 0.02, true],
        'hood-rs-nostril': [0.028, 0.66, 0.038, true], 'hood-evo-louvre': [0.036, 0.78, 0.026, false],
      };
      for (const [id, [h, ws, dip, cf]] of Object.entries(HOODS_FIT)) addBody(id, () => hood(h, ws, dip, cf ? this.aeroMat : paintMat));
    }
    // Doors, boot lid, roof: the car's own skins (cut or authored: garage/carPanelSplitter.ts), pressed into another shape
    const mp = this.modularPanels;
    if (mp) {
      const skinOf = (root: THREE.Object3D | undefined) => {
        const out: THREE.Mesh[] = [];
        root?.traverse((o) => {
          const m = o as THREE.Mesh; if (!m.isMesh || !m.visible) return;
          for (let q: THREE.Object3D | null = m; q && q !== root; q = q.parent) if (/glass|window|mirror|liner|card|shell|safety/i.test(q.name)) return;
          if (!/glass|window|mirror/i.test((Array.isArray(m.material) ? m.material[0] : m.material).name ?? '')) out.push(m);
        });
        return out;
      };
      this.skins = { doorL: skinOf(mp.doorLPivot), doorR: skinOf(mp.doorRPivot), trunk: skinOf(mp.trunkPivot), roof: skinOf(model.getObjectByName('roof_skin') ?? undefined) };
      const matOf = (p: PanelP) => (p.skin === 'carbon' ? this.aeroMat : p.skin === 'black' ? (this.blackMat ??= new THREE.MeshPhysicalMaterial({ name: 'panel_black', color: 0x050506, roughness: 0.12, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.03 })) : null);
      const boxOfAll = (ms: THREE.Mesh[]) => ms.reduce((b, m) => b.union(boxOf(m)), new THREE.Box3());
      /** stock skins -> one pressed copy, with its bolt-on hardware */
      const panel = (ms: THREE.Mesh[], part: THREE.Object3D, p: PanelP, move: (b: THREE.Box3, pin: (v: THREE.Vector3) => number) => (v: THREE.Vector3) => void, side: 0 | 1 | -1) => {
        const b = boxOfAll(ms), pin = pinOf(part), f = move(b, (v) => pin.pin(v)), g = new THREE.Group(), mat = matOf(p);
        for (const m of ms) for (const c of [...pressed(model, m, mat, f).children]) g.add(c);
        if (p.add && p.add !== 'none') {
          const t = new THREE.Vector3(), surf = side ? (y: number, z: number) => fit.bodySideAt(y, z, side) : (x: number, z: number) => { t.set(x, 0, z); return fit.deckAt(x, z, 0.07); };
          g.add(...panelAdd(p.add, b, side, mp.beltY, surf, this.aeroMat, this.pinMat));
        }
        return g;
      };
      if (this.skins.doorL.length && this.skins.doorR.length) for (const [id, p] of Object.entries(DOORS_FIT)) {
        addBody(`${id}_L`, () => panel(this.skins.doorL, mp.doorLPivot, p, (b, pin) => doorMove(p, b, 1, mp.beltY, pin), 1));
        addBody(`${id}_R`, () => panel(this.skins.doorR, mp.doorRPivot, p, (b, pin) => doorMove(p, b, -1, mp.beltY, pin), -1));
      }
      if (this.skins.trunk.length) for (const [id, p] of Object.entries(TRUNKS_FIT)) addBody(id, () => panel(this.skins.trunk, mp.trunkPivot, p, (b, pin) => trunkMove(p, b, pin), 0));
      if (this.skins.roof.length) for (const [id, p] of Object.entries(ROOFS_FIT)) addBody(id, () => panel(this.skins.roof, this.skins.roof[0].parent!, p, (b, pin) => roofMove(p, b, pin), 0));
    }
    for (const [id, p] of Object.entries(CANARDS_FIT)) addBody(id, () => buildCanards(fit, p, this.aeroMat));
    this.tipMat = new THREE.MeshStandardMaterial({ name: 'exhaust_tip_metal', color: 0xe8eaee, metalness: 1, roughness: 0.05, side: THREE.DoubleSide });
    this.exhaust.push(this.tipMat);
    // widebody: built at prepareWidebody() (after the car's draw-call merge), applied per kit in showOptional()
    this.widebody = new WidebodyDeformer(fit);
    // rims: a generated face per wheel, parented to the wheel node so it steers and spins with it
    this.rimMat = new THREE.MeshPhysicalMaterial({ name: 'rim_generated', color: 0x9aa0aa, metalness: 1, roughness: 0.2, clearcoat: 0.4 });
    // The size comes from the wheel itself: the model's own rim (its 'rim' material meshes), else 70 % of the tyre.
    const rimR: number[] = [], rimW: number[] = [], rimX: number[] = [];
    this.wheelNodes.forEach((wn, i) => {
      const rb = exactBox(wn, new THREE.Matrix4().copy(wn.matrixWorld).invert(), (mm) => !this.rimMeshes.includes(mm));
      const fw = fitWheels[i] as FitWheel & { w: number };
      const sc = new THREE.Vector3().setFromMatrixScale(wn.matrixWorld).y / (new THREE.Vector3().setFromMatrixScale(model.matrixWorld).y || 1) || 1;
      rimR.push(rb.isEmpty() ? (fw.r * 0.7) / sc : Math.min(fw.r * 0.8 / sc, (rb.max.y - rb.min.y) / 2));
      rimW.push(rb.isEmpty() ? (fw.w * 0.92) / sc : Math.min(fw.w / sc, rb.max.x - rb.min.x));
      rimX.push(rb.isEmpty() ? 0 : (rb.max.x + rb.min.x) / 2);
      this.rimDims.push({ R: rimR[i], W: rimW[i], x: rimX[i], k: 1 / sc });
      const isTyre = (mm: THREE.Mesh) => /tyre|tire/i.test((Array.isArray(mm.material) ? mm.material[0] : mm.material).name ?? '');
      const tb = exactBox(wn, new THREE.Matrix4().copy(wn.matrixWorld).invert(), (mm) => !isTyre(mm));
      this.wheelDims.push(tb.isEmpty() ? { R: fw.r / sc, r: rimR[i], W: (fw.w * 0.92) / sc, x: rimX[i], k: 1 / sc, side: fw.x > 0 ? 1 : -1 }
        : { R: (tb.max.y - tb.min.y) / 2, r: Math.min(rimR[i], (tb.max.y - tb.min.y) * 0.42), W: tb.max.x - tb.min.x, x: (tb.max.x + tb.min.x) / 2, k: 1 / sc, side: fw.x > 0 ? 1 : -1 });
    });
    for (const spec of RIM_SPECS) {
      const list: THREE.Object3D[] = [];
      this.wheelNodes.forEach((w, i) => {
        const side = w.name.endsWith('L') ? 1 : -1;
        const rim = spec.build({ radius: rimR[i], width: rimW[i], mat: this.rimMat });
        rim.rotation.y = (side * Math.PI) / 2;   // the builder's axle is +z; a wheel's is x
        rim.position.x = rimX[i];
        rim.visible = false;
        w.add(rim);
        list.push(rim);
      });
      this.wheelRims[spec.id] = list;
    }
    // underglow: a soft additive pool on the ground under the car (no light: adding lights recompiles everything).
    // Underground reads as a bright core about a car wide with a fast falloff, so the plane is generous (the geometry
    // is built once) and the VISIBLE pool is shaped by the falloff uniforms: ?glow=outer:0.95 widens it, inner tightens
    // the core, strength and power set the punch. Tuning never touches geometry.
    for (const kv of (new URLSearchParams(location.search).get('glow') ?? '').split(',')) {
      const [k, v] = kv.split(':'); const n = Number(v);
      if (!Number.isFinite(n)) continue;
      if (k === 'strength') this.glowStrength.value = n;
      else if (k === 'inner') this.glowInner.value = n;
      else if (k === 'outer') this.glowOuter.value = n;
      else if (k === 'power') this.glowPower.value = n;
    }
    const gm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const d = uv().sub(0.5).mul(2);
    const fall = float(1).sub(smoothstep(this.glowInner, this.glowOuter, d.length())).pow(this.glowPower);
    gm.colorNode = vec4(rgb(this.glowColor).mul(fall.mul(this.glowStrength)), fall);
    const sx = this.box.max.x - this.box.min.x, sz = this.box.max.z - this.box.min.z;
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), gm);
    this.glow.scale.set(sx * 3.0, 1, sz * 2.2);   // the falloff uniforms decide how much of that is lit
    this.glowScale.copy(this.glow.scale);
    this.glow.rotation.x = -Math.PI / 2;
    this.glow.position.set((this.box.max.x + this.box.min.x) / 2, this.box.min.y + 0.02, (this.box.max.z + this.box.min.z) / 2);
    this.glow.name = 'wheel_underglow';   // 'wheel_' prefix: never dented
    this.glow.renderOrder = 1;
    model.add(this.glow);
    for (const o of this.optional()) { o.visible = true; o.scale.setScalar(1e-4); }
    const lu = this.paint?.userData.livery as LiveryUniforms | undefined;
    if (lu) { lu.bottom.value = this.box.min.y + 0.1; lu.top.value = this.box.max.y; }
    for (const o of this.ownedNodes()) freezeWhenHidden(o);
  }

  /**
   * After the car's draw-call merge (CarVisual), before the load-time warm-up: the body meshes the widebody field reaches
   * get their own float geometry (parts/widebody.ts), and the rivet mesh is built. Never the wheels, calipers, interior,
   * driver, glass-only cabin parts above the beltline (the field is 0 there anyway), wings or the underglow.
   */
  prepareWidebody() {
    const model = this.model, skipNodes = new Set<THREE.Object3D>([...this.wheelNodes, this.glow, ...this.stockWing, ...(Object.values(this.wings).filter(Boolean) as THREE.Object3D[])]);
    const skipName = /caliper|interior|seat|dashboard|steering|driver|helmet|shadow|blur|beam|flame|underglow|underbody|modular_|^wheel/i;
    this.widebody.prepare(model, (m) => {
      for (let o: THREE.Object3D | null = m; o && o !== model; o = o.parent) if (skipNodes.has(o) || skipName.test(o.name)) return false;
      return true;
    });
    // rivets: 9 per arch, one merged mesh in dark anodised hardware
    const head = new THREE.CylinderGeometry(0.0062, 0.0068, 0.005, 10, 1);
    head.rotateZ(Math.PI / 2);
    const pts = this.widebody.rivetPoints(), per = head.attributes.position.count, idx = head.index!.array;
    const P = new Float32Array(pts.length * per * 3), Nn = new Float32Array(pts.length * per * 3), I = new Uint16Array(pts.length * idx.length);
    pts.forEach((_, k) => { for (let i = 0; i < idx.length; i++) I[k * idx.length + i] = idx[i] + k * per; });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(Nn, 3));
    g.setIndex(new THREE.BufferAttribute(I, 1));
    g.userData.head = head;
    const mat = new THREE.MeshStandardMaterial({ name: 'widebody_rivet', color: 0x2a2d33, metalness: 0.85, roughness: 0.32 });
    this.rivets = new THREE.Mesh(g, mat);
    this.rivets.name = 'fender_rivets';   // a click on one opens the fenders tab (main.ts partTab)
    this.rivets.castShadow = false;
    this.rivets.visible = false;
    model.add(this.rivets);
    freezeWhenHidden(this.rivets);
    this.seatRivets();
    if (this.warm > 0) { this.rivets.visible = true; this.rivets.scale.setScalar(1e-4); }   // compiled with the other optional parts
  }

  /** put every rivet head on the arch lip of the body as it is now (the field depends on the kit) */
  private seatRivets() {
    const r = this.rivets;
    if (!r) return;
    const head = r.geometry.userData.head as THREE.BufferGeometry, hp = head.attributes.position, hn = head.attributes.normal;
    const pts = this.widebody.rivetPoints(), per = hp.count;
    const P = r.geometry.attributes.position.array as Float32Array, N = r.geometry.attributes.normal.array as Float32Array;
    pts.forEach(([x, y, z, s], k) => {
      for (let i = 0; i < per; i++) {
        const o = (k * per + i) * 3;
        P[o] = x + s * (hp.getX(i) + 0.001); P[o + 1] = y + hp.getY(i); P[o + 2] = z + hp.getZ(i);   // half sunk into the panel
        N[o] = s * hn.getX(i); N[o + 1] = hn.getY(i); N[o + 2] = hn.getZ(i);
      }
    });
    r.geometry.attributes.position.needsUpdate = true;
    r.geometry.attributes.normal.needsUpdate = true;
    r.geometry.computeBoundingSphere();
  }

  /**
   * Every node this customizer shows, hides or moves, and every part it built: the player's car keeps these out of its
   * draw-call merge (CarVisual), so a garage choice still toggles exactly the meshes it did.
   */
  ownedNodes(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [...this.stockWing, ...this.stockPanels.splitter, ...this.stockPanels.skirt, ...this.rimMeshes, this.glow];
    for (const o of [this.bodyStock.front, this.bodyStock.rear, this.bodyStock.hood]) if (o) out.push(o);
    for (const o of [...Object.values(this.wings), ...Object.values(this.kits), ...Object.values(this.bodyParts)]) if (o) out.push(o);
    if (this.rivets) out.push(this.rivets);
    for (const list of Object.values(this.wheelRims)) out.push(...list);
    return out;
  }

  /**
   * Swap in shells authored in Blender (GLBs that already sit at the car's own coordinates): they replace the
   * runtime-derived clones and are fitted by construction because they were cut from this car's bumper.
   */
  setShells(wide: THREE.Object3D, track: THREE.Object3D) {
    const pairs: [string, THREE.Object3D][] = [['front-shell-wide', wide], ['front-shell-track', track]];
    for (const [id, g] of pairs) {
      this.bodyParts[id]?.removeFromParent();
      delete this.makers[id];
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        // Blender exports can carry inverted/loose normals: recompute them and draw the imported part double-sided
        if (m.geometry) m.geometry.computeVertexNormals();
        if (!this.extraMat) { this.extraMat = (this.paint ?? this.aeroMat).clone(); this.extraMat.side = THREE.DoubleSide; }
        m.material = this.extraMat;
        m.castShadow = false;
        m.frustumCulled = false;
      });
      g.name = 'shell_' + id;
      g.visible = false;
      freezeWhenHidden(g);
      this.bodyParts[id] = g;
      this.model.add(g);
      if (id.startsWith('hood') && this.modularPanels) {
        this.model.updateMatrixWorld(true);
        this.modularPanels.hoodPivot.attach(g);
      }
    }
    this.showOptional();
  }

  /** Swap in extra authored parts (hood / rear shells) keyed by their option id. */
  setExtraParts(map: Record<string, THREE.Object3D>) {
    for (const [id, g] of Object.entries(map)) {
      this.bodyParts[id]?.removeFromParent();
      delete this.makers[id];
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        // Blender exports can carry inverted/loose normals: recompute them and draw the imported part double-sided
        if (m.geometry) m.geometry.computeVertexNormals();
        if (!this.extraMat) { this.extraMat = (this.paint ?? this.aeroMat).clone(); this.extraMat.side = THREE.DoubleSide; }
        m.material = this.extraMat;
        m.castShadow = false;
        m.frustumCulled = false;
      });
      g.name = 'extra_' + id;
      g.visible = false;
      freezeWhenHidden(g);
      this.bodyParts[id] = g;
      this.model.add(g);
      if (id.startsWith('hood') && this.modularPanels) {
        this.model.updateMatrixWorld(true);
        this.modularPanels.hoodPivot.attach(g);
      }
    }
    this.showOptional();
  }

  /** Is there a bumper / hood / door / boot / roof with this id for this car? (The garage lists only those.) */
  hasBody(id: string) { return id in this.bodyParts || id in this.makers || `${id}_L` in this.makers || `${id}_L` in this.bodyParts; }

  /** Build part `id` if this car has one and it is not built yet: from the panels shut and without the widebody swell. */
  private ensure(id: string) {
    const make = this.makers[id];
    if (!make) return;
    delete this.makers[id];
    const build = () => {
      this.widebody.apply(null);
      this.model.updateMatrixWorld(true);
      const g = make(), rig = this.modularPanels;
      g.name = 'fit_' + id;
      g.traverse((o) => { o.castShadow = false; });
      this.model.add(g);
      g.updateMatrixWorld(true);
      const pivot = !rig ? null : id.startsWith('hood') ? rig.hoodPivot : id.startsWith('boot') ? rig.trunkPivot : id.startsWith('door') ? (id.endsWith('_L') ? rig.doorLPivot : rig.doorRPivot) : null;
      if (pivot) pivot.attach(g);
      const tag = id.startsWith('hood') ? 'hood' : id.startsWith('boot') ? 'trunk' : id.endsWith('_L') ? 'doorL' : id.endsWith('_R') ? 'doorR' : '';
      if (tag) g.traverse((o) => { o.userData.carPart = tag; });
      this.widebody.prepare(this.model, () => true, g);
      this.adopt(g);
      this.bodyParts[id] = g;
    };
    if (this.modularPanels) this.modularPanels.whileShut(build); else build();
  }
  /** a node built after the car: static matrices, skipped while hidden, dented like the rest */
  private adopt(g: THREE.Object3D) {
    g.traverse((o) => { o.updateMatrix(); o.matrixAutoUpdate = false; });
    freezeWhenHidden(g);
    this.onPart?.(g);
  }

  private showTyres(id: string) {
    const p = TYRES_FIT[id];
    if (p && !this.tyreSets[id]) {
      const own: THREE.Mesh[] = [];
      for (const w of this.wheelNodes) w.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !/tyre_(custom|mark)/.test(m.name) && /tyre|tire/i.test((Array.isArray(m.material) ? m.material[0] : m.material).name ?? '')) own.push(m); });
      this.stockTyres ??= own;
      const rubber = (own[0]?.material as THREE.Material | undefined) ?? new THREE.MeshStandardMaterial({ name: 'tyre', color: 0x0b0c0d, roughness: 0.8, metalness: 0 });
      this.tyreSets[id] = this.wheelNodes.map((w, i) => {
        const d = this.wheelDims[i], g = buildTyre(d.R, d.r, d.W, d.k, d.side, p, rubber);
        g.position.x = d.x; g.traverse((o) => { o.castShadow = false; });
        w.add(g);
        this.adopt(g);
        return g;
      });
    }
    for (const [k, list] of Object.entries(this.tyreSets)) for (const g of list) g.visible = k === id;
    for (const m of this.stockTyres ?? []) m.visible = !this.tyreSets[id];
  }

  private tailPts: number[] | null = null;
  /** the tail's surface: the rearmost point of the car around (x, y) */
  private rearZ(x: number, y: number): number {
    if (!this.tailPts) {
      const pts: number[] = [], inv = new THREE.Matrix4().copy(this.model.matrixWorld).invert(), m4 = new THREE.Matrix4(), v = new THREE.Vector3();
      this.model.traverseVisible((o) => {
        const m = o as THREE.Mesh, p = m.isMesh ? m.geometry?.attributes.position : null;
        if (!p || /wheel|glow|shadow|flame|wing|fit_|driver/i.test(m.name)) return;
        m4.multiplyMatrices(inv, m.matrixWorld);
        for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(m4); if (v.z < this.box.min.z + 0.7) pts.push(v.x, v.y, v.z); }
      });
      this.tailPts = pts;
    }
    for (const r of [0.05, 0.1, 0.2]) {
      let z = Infinity;
      for (let i = 0; i < this.tailPts.length; i += 3) if (Math.abs(this.tailPts[i] - x) < r && Math.abs(this.tailPts[i + 1] - y) < r) z = Math.min(z, this.tailPts[i + 2]);
      if (Number.isFinite(z)) return z;
    }
    return this.fit.tail(x).z;
  }
  private showTips(id: string) {
    const p = TIPS_FIT[id];
    if (p && !this.tipSets[id]) {
      this.model.updateMatrixWorld(true);
      const stock = this.stockNozzles?.() ?? [], nozzles = tipNozzles(p, stock, this.fit, (x, y) => this.rearZ(x, y));
      const node = buildTips(p, nozzles, stock, this.tipMat, this.boreMat);
      node.name = 'exhaust_fitted_' + id;
      node.traverse((o) => { o.castShadow = false; });
      this.model.add(node);
      this.adopt(node);
      this.tipSets[id] = { node, nozzles };
    }
    for (const [k, t] of Object.entries(this.tipSets)) t.node.visible = k === id;
    const own = new Set<THREE.Material>(this.exhaust.filter((m) => m !== this.tipMat));
    this.model.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !Array.isArray(m.material) && own.has(m.material)) m.visible = !this.tipSets[id]; });
    const fitted = this.tipSets[id]?.nozzles ?? null;
    if (fitted !== this.fittedNozzles) { this.fittedNozzles = fitted; this.onTips?.(); }
  }
  private shownTips = 'stock';
  private shownTyres = 'stock';
  /** Choose a wing atomically: the generated wing and the stock one can never both be visible. */
  setWing(id: WingKind) {
    this.current = { ...this.current, wing: id };
    this.showOptional();
  }

  /** Apply a full set of choices (cheap: uniforms and visibility only). paintHex: the body colour (aero 'body'). */
  apply(c: Custom, paintHex?: string) {
    this.current = c;
    const lu = this.paint?.userData.livery as LiveryUniforms | undefined;
    if (lu) { lu.style.value = c.livery; lu.color.value.set(c.liveryColor); }
    const au = this.aeroMat.userData.aero as AeroUniforms | undefined;
    if (au) {
      au.flat.value = c.aero === 'carbon' ? 0 : 1;
      au.color.value.set(c.aero === 'body' ? paintHex ?? '#888888' : '#0b0c0e');
      au.rough.value = c.aero === 'matte' ? 0.72 : c.aero === 'carbon' ? 0.28 : 0.14;
    }
    this.showOptional();
    this.onCabin?.(c.cabin);
    const [met, rough] = RIM[c.rimFinish];
    for (const m of this.rim) { m.color.set(c.rimColor); m.metalness = met; m.roughness = rough; }
    const d0 = defaultCustom(), asBuilt = c.rimColor === d0.rimColor && c.rimFinish === d0.rimFinish;
    for (const o of this.ownRims) { if (asBuilt) { o.m.color.copy(o.color); o.m.metalness = o.metal; o.m.roughness = o.rough; } else { o.m.color.set(c.rimColor); o.m.metalness = met; o.m.roughness = rough; } }
    if (this.rimMat) { this.rimMat.color.set(c.rimColor); this.rimMat.metalness = met; this.rimMat.roughness = rough; }
    for (const m of this.caliper) m.color.set(c.caliper);
    for (const m of this.exhaust) {
      if (c.exhaust === 'black') { m.color.set(0x111214); m.metalness = 0.5; m.roughness = 0.45; }
      else if (c.exhaust === 'titanium') { m.color.set(0x7a6aa0); m.metalness = 1; m.roughness = 0.22; }
      else { m.color.set(0xe8eaee); m.metalness = 1; m.roughness = 0.05; }
    }
    const hc = new THREE.Color(HEAD[c.headlights]);
    for (const s of this.headlights) s.color.copy(hc);
    for (const m of this.lens) if (m.emissive) m.emissive.copy(hc).multiplyScalar(this.lensBase.get(m) ?? 0);
    for (const m of this.tail) m.color.copy(this.tailBase.get(m) ?? m.color).multiplyScalar(c.smokedTails ? 0.25 : 1);
    if (this.glass) { this.glass.opacity = [0.5, 0.64, 0.86][c.tint]; this.glass.color.setHex([0x101418, 0x06080c, 0x020203][c.tint]); }
    // Underglow on the car itself: the paint's sills take the colour and the rims pick it up. Emissive on materials
    // that already have the input is a uniform write, so this costs nothing per frame and compiles nothing.
    const glow = c.underglow;
    if (glow) this.glowColor.value.set(glow);
    const lv = this.paint?.userData.livery as LiveryUniforms | undefined;
    if (lv) { lv.glow.value.set(glow || 0x000000); lv.glowAmt.value = glow ? 1 : 0; }
    for (const m of this.rim) { m.emissive.set(glow || 0x000000); m.emissiveIntensity = glow ? 0.12 : 0; }
    this.showOptional();
  }

  private optional() { return [...(Object.values(this.wings) as THREE.Object3D[]), this.glow, ...(this.rivets ? [this.rivets] : [])]; }
  private showOptional() {
    const c = this.current;
    // panels, tyres and tailpipes first: what the player drives with is built and drawn from the first frame on
    const on = [c.frontB, c.rearB, c.hood, `${c.doors}_L`, `${c.doors}_R`, c.trunk, c.roof, c.canards];
    for (const id of on) this.ensure(id);
    for (const [k, g] of Object.entries(this.bodyParts)) g.visible = on.includes(k);
    const swap = (list: THREE.Mesh[], id: string) => { for (const m of list) m.visible = !this.bodyParts[id]; };
    swap(this.skins.doorL, on[3]); swap(this.skins.doorR, on[4]); swap(this.skins.trunk, c.trunk); swap(this.skins.roof, c.roof);
    if (this.modularPanels) this.modularPanels.doorStyle = c.hinge as HingeStyle;
    if (c.tyres !== this.shownTyres) { this.showTyres(c.tyres); this.shownTyres = c.tyres; }
    if (c.tips !== this.shownTips) { this.showTips(c.tips); this.shownTips = c.tips; }
    if (this.warm > 0) return;   // still warming: the rest stays drawn, tiny
    for (const [k, w] of Object.entries(this.wings)) if (w) w.visible = c.wing === k;
    // Stock wing: shown ONLY for 'stock' and only when no generated wing is actually drawn. Deriving it from the
    // rendered state (not from the id alone) makes a double spoiler impossible even if a caller applies a stale
    // Custom: 'none' and every generated id hide it, and a generated wing that is visible always wins.
    const anyWing = Object.values(this.wings).some((w) => !!w && w.visible);
    const stockVisible = c.wing === 'stock' && !anyWing;
    for (const w of this.stockWing) w.visible = stockVisible;
    for (const [k, w] of Object.entries(this.kits)) w.visible = c.splitter === k || c.diffuser === k || c.skirt === k;
    for (const [k, list] of Object.entries(this.wheelRims)) list.forEach((r, i) => { r.visible = this.rimsAt(i) === k; });
    for (const m of this.rimMeshes) m.visible = this.rimsAt(this.wheelOf(m)) === 'stock';
    const wb = WIDEBODY[c.fenders] ?? null;
    this.widebody.apply(wb);
    if (this.rivets) { this.rivets.visible = !!wb?.bolts; if (wb?.bolts) this.seatRivets(); }
    // the stock panel makes way only for a replacement this car really has (an option without one keeps the stock panel)
    if (this.bodyStock.front) this.bodyStock.front.visible = !this.bodyParts[c.frontB];
    if (this.bodyStock.rear) this.bodyStock.rear.visible = !this.bodyParts[c.rearB];
    if (this.bodyStock.hood) this.bodyStock.hood.visible = !this.bodyParts[c.hood];
    this.glow.visible = !!c.underglow;
    this.onWidebodyTrack?.(this.getWidebodyTrackOffset());
  }

  /** the rim design on wheel i: the rear axle may carry its own (staggered set) */
  private rimsAt(i: number) { const c = this.current, rear = (this.wheelNodes[i]?.position.z ?? 1) < 0; return rear && c.rimsR !== 'same' ? c.rimsR : c.rims; }
  private wheelIx = new Map<THREE.Object3D, number>();
  private wheelOf(m: THREE.Object3D) {
    let i = this.wheelIx.get(m);
    if (i === undefined) { i = 0; for (let p: THREE.Object3D | null = m; p; p = p.parent) { const k = this.wheelNodes.indexOf(p); if (k >= 0) { i = k; break; } } this.wheelIx.set(m, i); }
    return i;
  }

  /** Every frame, after the car root moved (root at pos / quat, in the scene): updates model-space inverse matrix for WGSL paint/flakes/dirt/livery. */
  sync(pos: THREE.Vector3, quat: THREE.Quaternion) {
    if (this.warm > 0 && --this.warm === 0) { for (const o of this.optional()) { if (o === this.glow) o.scale.copy(this.glowScale); else o.scale.setScalar(1); } this.showOptional(); }
    const lu = this.paint?.userData.livery as LiveryUniforms | undefined;
    if (!lu) return;
    this.model.updateMatrix();
    lu.inv.value.copy(this.m4.compose(pos, quat, ONE).multiply(this.model.matrix)).invert();
  }

  /** Outward wheel track spacer (m) matching the currently equipped widebody kit so wheels sit flush inside the arches. */
  getWidebodyTrackOffset(): number {
    return widebodyTrack(WIDEBODY[this.current.fenders]);
  }

  /** the inside of the car (scene/cockpit), wired by CarVisual */
  onCabin?: (c: Custom['cabin']) => void;

  /** Optional callback notified whenever widebody track offset changes (wired by CarVisual). */
  onWidebodyTrack?: (offsetM: number) => void;

  /** Active Aero wing pitch angle (rad): smoothed toward -0.15 (DRS) or +0.36 (Airbrake). */
  private aeroPitch = 0;
  private hoodOpenFrac = 0;
  private hoodPivot: THREE.Vector3 | null = null;
  private hoodBox: THREE.Box3 | null = null;
  private hoodRest = new WeakMap<THREE.Object3D, { pos: THREE.Vector3; quat: THREE.Quaternion }>();
  private hoodBay: THREE.Group | null = null;
  private hoodRotQ = new THREE.Quaternion();
  private hoodTmpV = new THREE.Vector3();
  private hoodAxisX = new THREE.Vector3(1, 0, 0);

  private ensureHoodMetrics() {
    if (this.hoodPivot && this.hoodBox) return;
    if (this.modularPanels) {
      this.hoodBox = this.modularPanels.hoodBox.clone();
      this.hoodPivot = this.modularPanels.hoodPivot.position.clone();
      return;
    }
    const stock = this.bodyStock.hood;
    if (stock) {
      this.model.updateMatrixWorld(true);
      const invModel = new THREE.Matrix4().copy(this.model.matrixWorld).invert();
      const box = new THREE.Box3();
      const v = new THREE.Vector3();
      const m = new THREE.Matrix4();
      stock.traverse((o) => {
        const mesh = o as THREE.Mesh;
        const p = mesh.isMesh ? mesh.geometry?.attributes.position : null;
        if (!p) return;
        m.multiplyMatrices(invModel, mesh.matrixWorld);
        for (let i = 0; i < p.count; i++) {
          v.fromBufferAttribute(p, i).applyMatrix4(m);
          box.expandByPoint(v);
        }
      });
      if (!box.isEmpty()) {
        this.hoodBox = box;
        // Rear windshield-side hinge edge (nose points toward +z)
        this.hoodPivot = new THREE.Vector3(0, box.max.y - 0.015, box.min.z + 0.05);
        return;
      }
    }
    const b = this.box;
    this.hoodBox = new THREE.Box3(
      new THREE.Vector3(-0.68, b.min.y + 0.55, b.max.z - 1.35),
      new THREE.Vector3(0.68, b.min.y + 0.88, b.max.z - 0.15),
    );
    this.hoodPivot = new THREE.Vector3(0, this.hoodBox.max.y - 0.015, this.hoodBox.min.z + 0.05);
  }

  private ensureHoodBay(): THREE.Group {
    if (this.hoodBay) return this.hoodBay;
    this.ensureHoodMetrics();
    const hb = this.hoodBox!;
    const g = new THREE.Group();
    g.name = 'garage_engine_bay_cavity';
    const w = Math.max(0.85, Math.min(1.42, (hb.max.x - hb.min.x) * 0.86));
    const len = Math.max(0.75, Math.min(1.32, (hb.max.z - hb.min.z) * 0.82));
    const cz = (hb.min.z + hb.max.z) * 0.5;
    const topY = hb.min.y - 0.03;
    const bayMat = new THREE.MeshStandardMaterial({ color: 0x0b0d11, metalness: 0.45, roughness: 0.82 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0x222730, metalness: 0.72, roughness: 0.42 });
    const strutMat = new THREE.MeshStandardMaterial({ color: 0xb51d24, metalness: 0.58, roughness: 0.30 });
    const radMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.88, roughness: 0.28 });

    // Recessed dark floor & side inner aprons
    const floor = new THREE.Mesh(new THREE.BoxGeometry(w, 0.04, len), bayMat);
    floor.position.set(0, topY - 0.34, cz);
    g.add(floor);
    for (const s of [-1, 1] as const) {
      const apron = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.32, len), bayMat);
      apron.position.set(s * (w * 0.48), topY - 0.18, cz);
      g.add(apron);
      // Strut shock tower dome
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.12, 0.24, 14), railMat);
      tower.position.set(s * (w * 0.39), topY - 0.12, cz - len * 0.08);
      g.add(tower);
    }
    // Firewall bulkhead & front radiator core support
    const fw = new THREE.Mesh(new THREE.BoxGeometry(w, 0.32, 0.05), bayMat);
    fw.position.set(0, topY - 0.18, cz - len * 0.48);
    g.add(fw);
    const rad = new THREE.Mesh(new THREE.BoxGeometry(w * 0.82, 0.24, 0.06), radMat);
    rad.position.set(0, topY - 0.19, cz + len * 0.44);
    g.add(rad);
    const coreBar = new THREE.Mesh(new THREE.BoxGeometry(w * 0.94, 0.045, 0.07), railMat);
    coreBar.position.set(0, topY - 0.04, cz + len * 0.46);
    g.add(coreBar);
    // Performance red strut-tower brace across the firewall edge
    const brace = new THREE.Mesh(new THREE.BoxGeometry(w * 0.78, 0.025, 0.035), strutMat);
    brace.position.set(0, topY - 0.01, cz - len * 0.22);
    g.add(brace);

    g.visible = false;
    this.model.add(g);
    this.hoodBay = g;
    return g;
  }

  /** Return the model-space center of the front engine bay (used by GarageWorkshop to align the engine crane). */
  getEngineBayPose(): { y: number; z: number; topY: number; frontZ: number } {
    this.ensureHoodMetrics();
    const hb = this.hoodBox!;
    return {
      y: hb.min.y - 0.20,
      z: (hb.min.z + hb.max.z) * 0.5,
      topY: hb.max.y,
      frontZ: hb.max.z,
    };
  }

  /**
   * Smoothly hinge the car's hood (stock + inner + any fitted aftermarket hood) open (0 = shut .. 1 = ~45° open).
   * Zero reparenting so damage/customizer visibility stays 100% intact.
   */
  setHoodOpen(frac: number) {
    const f = Math.max(0, Math.min(1, frac));
    if (this.modularPanels) {
      if (Math.abs(f - this.hoodOpenFrac) < 1e-4 && f === 0) return;
      this.hoodOpenFrac = f;
      // Negative X rotation around the cowl hinge lifts front nose (+Z) smoothly upward
      this.modularPanels.hoodPivot.rotation.set(-f * this.modularPanels.hoodMaxAngle, 0, 0);
      this.modularPanels.hoodPivot.updateMatrix();
      this.modularPanels.setHoodVisual(f);
      return;
    }
    if (Math.abs(f - this.hoodOpenFrac) < 1e-4 && f === 0 && !this.hoodBay?.visible) return;
    this.hoodOpenFrac = f;
    this.ensureHoodMetrics();
    const pivot = this.hoodPivot!;
    const angle = -f * 0.82; // negative X rotation lifts nose (+z) upward toward windshield
    this.hoodRotQ.setFromAxisAngle(this.hoodAxisX, angle);

    const targets: THREE.Object3D[] = [];
    if (this.bodyStock.hood) targets.push(this.bodyStock.hood);
    const inner = this.model.getObjectByName('hood_inner');
    if (inner) targets.push(inner);
    for (const [k, g] of Object.entries(this.bodyParts)) {
      if (k.startsWith('hood') && g) targets.push(g);
    }

    for (const node of targets) {
      let rest = this.hoodRest.get(node);
      if (!rest) {
        rest = { pos: node.position.clone(), quat: node.quaternion.clone() };
        this.hoodRest.set(node, rest);
      }
      if (f <= 1e-4) {
        node.position.copy(rest.pos);
        node.quaternion.copy(rest.quat);
      } else {
        this.hoodTmpV.copy(rest.pos).sub(pivot).applyQuaternion(this.hoodRotQ).add(pivot);
        node.position.copy(this.hoodTmpV);
        node.quaternion.multiplyQuaternions(this.hoodRotQ, rest.quat);
      }
      node.updateMatrix();
    }

    if (f > 0.02 || this.hoodBay) {
      const bay = this.ensureHoodBay();
      bay.visible = f > 0.02;
    }
  }

  /** Animate active rear wing pitch cleanly around the wing's own rear deck pivot (never around car origin!). */
  setActiveAero(drs: boolean, airbrake: boolean, dt: number) {
    const target = airbrake ? 0.32 : drs ? -0.14 : 0;
    const next = this.aeroPitch + (target - this.aeroPitch) * Math.min(1, dt * 10);
    if (Math.abs(next - this.aeroPitch) < 1e-4 && Math.abs(target - next) < 1e-4) return;
    this.aeroPitch = next;
    const wb = this.fit?.wingBase();
    const py = wb ? wb.max.y + 0.16 : 0.96;
    const pz = wb ? (wb.min.z + wb.max.z) * 0.5 : -2.0;
    const applyPivot = (o: THREE.Object3D) => {
      o.rotation.x = this.aeroPitch;
      // Compensate origin pivot so the wing rotates smoothly in-place around (0, py, pz)
      const c = Math.cos(this.aeroPitch), s = Math.sin(this.aeroPitch);
      o.position.y = py - (py * c - pz * s);
      o.position.z = pz - (py * s + pz * c);
    };
    for (const w of Object.values(this.wings)) {
      if (w && w.visible) applyPivot(w);
    }
    for (const sw of this.stockWing) {
      if (sw.visible) applyPivot(sw);
    }
  }

  /** Model-space box of the body (for the driver seat estimate and the garage camera). */
  get bounds() { return this.box; }
}