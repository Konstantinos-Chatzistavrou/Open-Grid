// The 3D pieces on building fronts near the camera: window surrounds, balconies, shutters, cornices, shopfronts, awnings, dormers ...
// Models: tools/nyc/facade_kit.py (Blender). Places: facadeLayout.ts. City looks: data/cities/facades.json. Unreal uses all three as well.
//
// One instanced draw per piece. A piece is not scaled but stretched to its opening (attribute `fit`: metres moved per metre of width and
// height), so mouldings keep their real thickness. Beyond its range a piece sinks into the wall instead of popping, and the painted version
// in facade.ts takes over.
import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, clamp, dFdx, dFdy, dot, float, floor, fract, positionWorld, texture, vec2, length, mix, smoothstep, step, transformNormalToView, uniform, vec3, vec4 } from 'three/tsl';
import data from '../../../../data/cities/facades.json';
import { loadGLTF } from '../loaders';
import { cityTint } from './facade';
import { cityNight as facadeNight } from './cityNight';
import { placeModules, surroundings, type Run } from './facadeLayout';
import shops from '../../../../data/cities/shops.json';
import { getRoomAtlas, roomAt, roomHit, ROOM, SIGN_ROW_M, signTexture } from './rooms';

/** metres: range of the small pieces; big ones (cornices, dormers, balconies) reach further */
export const KIT_NEAR = 80;
export const kitOn = uniform(0);
const FAR: Record<string, number> = { cornice_classical: 105, cornice_simple: 150, coping: 140, dormer: 150, balcony_long: 90, balcony_slab: 120, balcony_glass: 140, bay_window: 160, awning: 110, belt: 100, mullion: 110, shop_pane: 105, shop_sign: 105, shop_shutter: 90, shop_timber: 95, shop_modern: 95, house_door: 80, house_door_wall: 80, terrace: 90, quoins: 65, quoins_r: 65 };
/** pieces deep enough to throw a shadow worth drawing */
const CASTS = new Set(['cornice_classical', 'cornice_simple', 'balcony_iron', 'balcony_long', 'balcony_slab', 'balcony_glass', 'bay_window', 'dormer', 'awning', 'terrace']);
const STRIDE = 12, URL_ = 'assets/cities/facade_kit.glb';

const models = new Map<string, THREE.Mesh[]>();
/** Call (and await) before the first tile. */
export async function loadFacadeKit() {
  if (models.size) return;
  const { scene } = await loadGLTF(URL_);
  scene.updateMatrixWorld(true);
  for (const top of scene.children) { const found: THREE.Mesh[] = []; top.traverse((o) => { if ((o as THREE.Mesh).isMesh) found.push(o as THREE.Mesh); }); models.set(top.name, found); }
}

type Rec = Map<string, Float32Array>;
interface Pool { name: string; base: THREE.BufferGeometry; mesh: THREE.Mesh; cap: number; reach: number }

export class FacadeKit {
  readonly root = new THREE.Group();
  private pools: Pool[] = [];
  private tiles = new Map<string, { x0: number; z0: number; x1: number; z1: number; rec: Rec }>();
  private at = new THREE.Vector3(1e9, 0, 0);
  private look = new THREE.Vector3(0, 0, 1);
  private dir = new THREE.Vector3();
  private next = -1;
  private again = false;
  private signs: THREE.Texture | null = null;

  constructor(private scene: THREE.Scene, private city: string) {
    this.root.name = 'facade_kit'; this.root.matrixAutoUpdate = false;
    for (const name of models.keys()) {
      const base = this.model(name), reach = FAR[name] ?? KIT_NEAR, mesh = new THREE.Mesh(this.geometry(base, 64), this.material(reach, name));
      mesh.name = 'facade_' + name; mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.receiveShadow = true; mesh.visible = false;
      this.root.add(mesh); this.pools.push({ name, base, mesh, cap: 64, reach });
    }
    scene.add(this.root); kitOn.value = 1;
  }

  /** One mesh with this city's colours: color.a = how much the wall's own colour counts, look = roughness, metalness, lit at night */
  private model(name: string) {
    const c = data.cities[(this.city in data.cities ? this.city : 'nyc') as keyof typeof data.cities], roles = data.roles as Record<string, { rough: number; metal: number; wall?: number; gain?: number; glow?: number; col?: number[] }>;
    const out: Record<string, number[]> = { position: [], normal: [], fit: [], color: [], look: [] };
    for (const m of models.get(name)!) {
      const role = (m.material as THREE.Material).name, r = roles[role], g = m.geometry, ix = g.index!, A = (n: string) => g.attributes[n] as THREE.BufferAttribute;
      const own: Record<string, number[]> = { frame: c.frame, shutter: c.shutter_col, trim: c.kit.trim_col }, col = own[role] ?? r.col ?? [0.4, 0.4, 0.4];
      // shop and awning colours vary by instance: marked with look.w = 1 / 2
      const wall = role === 'trim' ? c.kit.trim_wall : r.wall ?? 0, vary = role === 'shop' ? 1 : role === 'awning' ? 2 : role === 'room' ? 3 : role === 'sign' ? 4 : 0;
      const P = A('position'), N = A('_nor'), F = A('_fit');
      for (let i = 0; i < ix.count; i++) {
        const k = ix.getX(i);
        out.position.push(P.getX(k), P.getY(k), P.getZ(k)); out.normal.push(N.getX(k), N.getY(k), N.getZ(k)); out.fit.push(F.getX(k), F.getY(k));
        out.color.push(...col.map((v) => v * (r.gain ?? 1)), wall); out.look.push(r.rough, r.metal, r.glow ?? 0, vary);
      }
    }
    const g = new THREE.BufferGeometry();
    for (const [n, size] of [['position', 3], ['normal', 3], ['fit', 2], ['color', 4], ['look', 4]] as const) g.setAttribute(n, new THREE.BufferAttribute(new Float32Array(out[n]), size));
    return g;
  }

  private geometry(base: THREE.BufferGeometry, cap: number) {
    const g = new THREE.InstancedBufferGeometry();
    for (const [n, a] of Object.entries(base.attributes)) g.setAttribute(n, a);
    for (const n of ['iA', 'iB', 'iC']) { const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(n, a); }
    g.instanceCount = 0;
    return g;
  }

  private material(reach: number, name: string) {
    const m = new THREE.MeshStandardNodeMaterial(), k = data.cities[(this.city in data.cities ? this.city : 'nyc') as keyof typeof data.cities].kit;
    // iA = x, y, z, direction x · iB = direction z, width, height, variation · iC = wall colour, height above the street
    const a = attribute('iA', 'vec4'), b = attribute('iB', 'vec4'), c = attribute('iC', 'vec4'), p = attribute('position', 'vec3'), n = attribute('normal', 'vec3'), fit = attribute('fit', 'vec2'), col = attribute('color', 'vec4'), look = attribute('look', 'vec4');
    const near = float(1).sub(smoothstep(reach * 0.82, reach, length(a.xyz.sub(cameraPosition)))), there = step(0.001, near);
    const x = p.x.add(fit.x.mul(b.y)).mul(there), y = p.y.add(fit.y.mul(b.z)).mul(there), z = p.z.mul(near).add(0.004);
    m.positionNode = vec3(a.x.add(a.w.mul(x)).sub(b.x.mul(z)), a.y.add(y), a.z.add(b.x.mul(x)).add(a.w.mul(z)));
    const nw = vec3(a.w.mul(n.x).sub(b.x.mul(n.z)), n.y, b.x.mul(n.x).add(a.w.mul(n.z)));
    m.normalNode = transformNormalToView(nw).toVarying().normalize();
    const list = (cols: number[][], v: any) => { let o: any = vec3(...(cols[0] as [number, number, number])); for (let i = 1; i < cols.length; i++) o = mix(o, vec3(...(cols[i] as [number, number, number])), step(i / cols.length, v)); return o; };
    const own = mix(mix(col.rgb, list(k.shop_cols, fract(b.w)), step(0.5, look.w).mul(step(look.w, 1.5))), list(k.awning_cols, fract(b.w.mul(13.7))), step(1.5, look.w).mul(step(look.w, 2.5)));
    // the stone keeps the wall's tone; the same pale street glow as the walls after dark
    const albedo = mix(own, cityTint(c.rgb).mul(name === 'house_door_wall' ? 0.84 : 1.12), col.a).toVarying(), up = c.w.add(y);
    m.colorNode = vec4(albedo, 1);
    const glow = float(1).sub(smoothstep(0, 28, up)).mul(0.14).add(0.055), lit = step(fract(b.w), 0.4).mul(look.z);
    m.emissiveNode = albedo.mul(glow).mul(facadeNight).add(vec3(1.0, 0.72, 0.42).mul(lit).mul(facadeNight).mul(0.9)).toVarying();
    m.roughnessNode = look.x; m.metalnessNode = look.y;
    if (name === 'shop_pane' && getRoomAtlas()) {
      // the shop's room behind the glass: the view ray in the shopfront's own axes
      const V = positionWorld.sub(cameraPosition), wide = b.y, depth = clamp(wide.mul(ROOM.depth / ROOM.width), 3.5, 7), o = vec2(x.div(wide).add(0.5), y.div(3.2)).toVarying();
      const hit = roomHit(o, vec3(dot(V, vec3(a.w, 0, b.x)).div(wide), V.y.div(3.2), dot(V, vec3(b.x, 0, a.w.negate())).div(depth)).normalize());
      const turn = step(0.5, fract(a.x.mul(0.37).add(a.z.mul(0.53)))), across = mix(hit.x, float(1).sub(hit.x), turn);   // half of the rooms mirrored
      const room = roomAt(floor(b.w.add(0.001)), across, hit.y, hit.z, dFdx(o), dFdy(o)).mul(step(2.5, look.w));
      m.emissiveNode = (m.emissiveNode as any).add(room.mul(mix(0.42, 0.85, facadeNight)));
    }
    if (name === 'shop_sign') {
      const n = shops.kinds.length, row = floor(b.w.add(0.001)), u = x.div(SIGN_ROW_M).add(0.5), v = clamp(y.sub(0.04).div(b.z.sub(0.08)), 0.02, 0.98);
      const uvS = vec2(u, float(1).sub(row.add(float(1).sub(v)).div(n))).toVarying(), ink = texture(this.signs ??= signTexture(this.city), uvS).r.mul(step(3.5, look.w));
      const board = list(k.shop_cols, fract(b.w)).mul(0.8), cream = vec3(0.72, 0.64, 0.46);
      const face = mix(albedo, mix(board, cream, ink), step(3.5, look.w));
      m.colorNode = vec4(face, 1);
      m.emissiveNode = face.mul(glow).mul(facadeNight).add(cream.mul(ink).mul(facadeNight).mul(1.3));
    }
    m.name = 'facade_kit';
    return m;
  }

  /** origin = where the tile's own coordinates start; roof = its roof mesh in the same coordinates (dormers) */
  /** height of the street (sloping cities) */
  ground?: (x: number, z: number) => number;
  setTile(key: string, runs: Run[], origin: THREE.Vector3, roof?: { pos: ArrayLike<number>; index?: ArrayLike<number> | null }) {
    const lists = new Map<string, number[]>(), box = { x0: 1e9, z0: 1e9, x1: -1e9, z1: -1e9 };
    placeModules(runs, this.city, surroundings(runs, roof), (model, x, y, z, dx, dz, w, h, vary, r) => {
      let l = lists.get(model); if (!l) lists.set(model, (l = []));
      const X = x + origin.x, Z = z + origin.z;
      l.push(X, r.groundY + y + origin.y, Z, dx, dz, w, h, vary, r.tint[0], r.tint[1], r.tint[2], y);
      box.x0 = Math.min(box.x0, X); box.x1 = Math.max(box.x1, X); box.z0 = Math.min(box.z0, Z); box.z1 = Math.max(box.z1, Z);
    }, this.ground);
    this.tiles.set(key, { ...box, rec: new Map([...lists].map(([n, l]) => [n, new Float32Array(l)])) });
    this.again = true;
  }
  casters() { return this.pools.filter((p) => CASTS.has(p.name) && p.mesh.visible).map((p) => p.mesh); }
  removeTile(key: string) { if (this.tiles.delete(key)) this.again = true; }

  /** The cafe tables and chairs about to be hit by a car: taken out of the picture here, returned as separate models at the same place. */
  takeTerraces(hit: (x: number, z: number) => boolean) {
    const out: { x: number; y: number; z: number; yaw: number; parts: { pos: number[]; nor: number[]; mat: number[][]; box: number[] }[] }[] = [];
    for (const t of this.tiles.values()) {
      const r = t.rec.get('terrace'); if (!r) continue;
      for (let i = 0; i < r.length; i += STRIDE) {
        const [X, Y, Z, dx, dz] = r.subarray(i, i + 5), cx = X - dz * 1.35, cz = Z + dx * 1.35;
        if (Y < -1e3 || !hit(cx, cz)) continue;
        r[i + 1] = -1e4;
        out.push({ x: X, y: Y, z: Z, yaw: Math.atan2(-dz, dx), parts: this.terraceParts() });
      }
    }
    if (out.length) { const p = this.pools.find((q) => q.name === 'terrace'); if (p) this.fill(p); }
    return out;
  }
  private parts: { pos: number[]; nor: number[]; mat: number[][]; box: number[] }[] | null = null;
  /** two tables and four chairs, in metres: x along the wall, y up, z away from it */
  private terraceParts() {
    if (this.parts) return this.parts;
    const g = this.pools.find((q) => q.name === 'terrace')!.base, P = g.attributes.position.array, N = g.attributes.normal.array, C = g.attributes.color.array, L = g.attributes.look.array;
    const by = new Map<number, { pos: number[]; nor: number[]; mat: number[][]; box: number[] }>();
    for (let t = 0; t < P.length; t += 9) {
      const x = (P[t] + P[t + 3] + P[t + 6]) / 3, table = x < 0 ? -0.85 : 0.85, d = x - table, id = table * 10 + (Math.abs(d) < 0.345 ? 0 : Math.sign(d)), v = t / 3;
      let q = by.get(id); if (!q) by.set(id, (q = { pos: [], nor: [], mat: [], box: [1e9, -1e9, 1e9, -1e9, 1e9, -1e9] }));
      for (let k = 0; k < 9; k++) { q.pos.push(P[t + k]); q.nor.push(N[t + k]); const a = (k % 3) * 2; q.box[a] = Math.min(q.box[a], P[t + k]); q.box[a + 1] = Math.max(q.box[a + 1], P[t + k]); }
      q.mat.push([C[v * 4], C[v * 4 + 1], C[v * 4 + 2], L[v * 4], L[v * 4 + 1]]);
    }
    return (this.parts = [...by.values()]);
  }

  /** Refill the pools around the camera, one piece per frame, when it has moved or tiles have changed. */
  update(camera: THREE.Camera) {
    const eye = camera.position, d = camera.getWorldDirection(this.dir); d.y = 0; d.normalize();
    const turn = d.dot(this.look);
    if (this.next < 0 || turn < 0.6) {
      const moved = Math.hypot(eye.x - this.at.x, eye.z - this.at.z);
      if (moved < 9 && turn > 0.97 && !this.again) return;
      this.look.copy(d);
      if (moved > 60 || turn < 0.6) { this.next = -1; this.at.copy(eye); this.again = false; for (const p of this.pools) this.fill(p); return; }
      this.at.copy(eye); this.again = false; this.next = 0;
    }
    for (let i = 0; i < 2 && this.next < this.pools.length; i++) this.fill(this.pools[this.next++]);
    if (this.next >= this.pools.length) this.next = -1;
  }

  private fill(p: Pool) {
    const { x, z } = this.at, { x: fx, z: fz } = this.look, R = p.reach + 10, R2 = R * R;
    // in range, on a front that can be seen from here and roughly ahead (the eye moves up to 9 m and turns up to 14 degrees before the next refill)
    const seen = (r: Float32Array, i: number) => { const X = x - r[i], Z = z - r[i + 2]; const q = X * X + Z * Z; if (q >= R2 || Z * r[i + 3] - X * r[i + 4] <= -11) return false; const a = -(X * fx + Z * fz); return q < 300 || a > 0.42 * Math.sqrt(q) - 12; };
    const near = [...this.tiles.values()].filter((t) => t.rec.has(p.name) && t.x0 < x + R && t.x1 > x - R && t.z0 < z + R && t.z1 > z - R).map((t) => t.rec.get(p.name)!);
    let n = 0;
    for (const r of near) for (let i = 0; i < r.length; i += STRIDE) if (seen(r, i)) n++;
    let g = p.mesh.geometry as THREE.InstancedBufferGeometry;
    if (n > p.cap) { p.cap = Math.ceil(n * 1.4); const old = g; g = this.geometry(p.base, p.cap); p.mesh.geometry = g; for (const a of ['position', 'normal', 'fit', 'color', 'look']) old.deleteAttribute(a); old.dispose(); }
    const A = ['iA', 'iB', 'iC'].map((k) => g.attributes[k] as THREE.InstancedBufferAttribute), [a, b, c] = A.map((q) => q.array as Float32Array);
    let o = 0;
    for (const r of near) for (let i = 0; i < r.length; i += STRIDE) {
      if (!seen(r, i)) continue;
      for (let k = 0; k < 4; k++) { a[o + k] = r[i + k]; b[o + k] = r[i + 4 + k]; c[o + k] = r[i + 8 + k]; }
      o += 4;
    }
    for (const q of A) { q.clearUpdateRanges(); q.addUpdateRange(0, o); q.needsUpdate = o > 0; }
    g.instanceCount = n; p.mesh.visible = n > 0;
  }

  report() { let pieces = 0, tris = 0; for (const p of this.pools) { const n = (p.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount; pieces += n; tris += (n * p.base.attributes.position.count) / 3; } return { pieces, tris, by: Object.fromEntries(this.pools.map((p) => [p.name, (p.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount])) }; }
  dispose() { kitOn.value = 0; this.root.removeFromParent(); for (const p of this.pools) { p.mesh.geometry.dispose(); (p.mesh.material as THREE.Material).dispose(); } this.signs?.dispose(); this.tiles.clear(); }
}
