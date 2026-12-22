// Lamp signatures for cars whose file has no lamp parts of its own: rings, discs and light bars drawn on the car's own
// lens surface. The triangles under each shape are copied from the model (so the light follows a boot lid or a bumper
// and has the lens' curve), and one small additive shader, the same for every car, cuts the shape out of them.
import * as THREE from 'three/webgpu';
import { Fn, Loop, attribute, float, fwidth, mix, smoothstep, uniform, uniformArray, vec3, vec4 } from 'three/tsl';

/** Left side, seen in the model's x/y plane (m); the right side is its reflection. A bar that ends at x = 0 runs across. */
export type LampShape = ['ring', number, number, number, number] | ['disc', number, number, number] | ['bar', number, number, number, number, number];
export interface LampCfg {
  tail?: LampShape[]; head?: LampShape[];
  /** the file's own glowing lamp materials, by name: put on the light switch and the brake pedal (car.ts) */
  tail_materials?: string[]; head_materials?: string[];
}
const MAX = 10;

export class Lamps {
  readonly tail = uniform(0); readonly head = uniform(0);
  private constructor() { /* build() */ }

  static build(model: THREE.Object3D, cfg: LampCfg): Lamps | null {
    const list = [...(cfg.tail ?? []).map((s) => ({ s, k: 0 })), ...(cfg.head ?? []).map((s) => ({ s, k: 1 }))].slice(0, MAX); if (!list.length) return null;
    const L = new Lamps(), seg: THREE.Vector4[] = [], dim: THREE.Vector4[] = [], box: { k: number; b: [number, number, number, number] }[] = [];
    for (const { s, k } of list) {
      const bar = s[0] === 'bar', x0 = s[1], y0 = s[2], x1 = bar ? s[3] : x0, y1 = bar ? (s[4] as number) : y0, r = s[0] === 'ring' ? s[3] : 0, w = s[0] === 'disc' ? s[3] : bar ? (s[5] as number) : (s[4] as number), m = r + w + 0.012;
      seg.push(new THREE.Vector4(x0, y0, x1, y1)); dim.push(new THREE.Vector4(r, w, k, 1)); box.push({ k, b: [Math.min(x0, x1) - m, Math.min(y0, y1) - m, Math.max(x0, x1) + m, Math.max(y0, y1) + m] });
    }
    while (seg.length < MAX) { seg.push(new THREE.Vector4()); dim.push(new THREE.Vector4()); }

    model.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(model.matrixWorld).invert(), M = new THREE.Matrix4(), N = new THREE.Matrix4(), bb = new THREE.Box3(), all = new THREE.Box3();
    const src: { mesh: THREE.Mesh; box: THREE.Box3 }[] = [];
    model.traverse((o) => {
      const mesh = o as THREE.Mesh; if (!mesh.isMesh || (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh || !mesh.geometry.attributes.position) return;
      for (let p: THREE.Object3D | null = o; p && p !== model; p = p.parent) if (/^wheel|^seat|^interior|^driver|^badge|cabin|shadow|exhaust/.test(p.name)) return;
      mesh.geometry.computeBoundingBox(); const b = mesh.geometry.boundingBox!.clone().applyMatrix4(M.multiplyMatrices(inv, mesh.matrixWorld)); all.union(b); src.push({ mesh, box: b });
    });
    const out = new Map<THREE.Object3D, { p: number[]; q: number[] }>(), v = [0, 1, 2].map(() => new THREE.Vector3()), l = [0, 1, 2].map(() => new THREE.Vector3());
    for (const { mesh, box: b } of src) {
      // a lamp sits in the last 70 cm of its end of the car
      const hits = box.filter(({ k, b: q }) => (k ? b.max.z > all.max.z - 0.7 : b.min.z < all.min.z + 0.7) && b.max.y > q[1] && b.min.y < q[3]); if (!hits.length) continue;
      const P = mesh.geometry.attributes.position, I = mesh.geometry.index, n = (I ? I.count : P.count) / 3, parent = mesh.parent ?? model; M.multiplyMatrices(inv, mesh.matrixWorld); N.copy(mesh.matrix);
      for (let t = 0; t < n; t++) {
        for (let j = 0; j < 3; j++) v[j].copy(l[j].fromBufferAttribute(P, I ? I.getX(t * 3 + j) : t * 3 + j)).applyMatrix4(M);
        const y0 = Math.min(v[0].y, v[1].y, v[2].y), y1 = Math.max(v[0].y, v[1].y, v[2].y), z = (v[0].z + v[1].z + v[2].z) / 3, a = v.map((p) => Math.abs(p.x)), x0 = v[0].x * v[1].x < 0 || v[1].x * v[2].x < 0 ? 0 : Math.min(...a), x1 = Math.max(...a);
        const h = hits.find(({ k, b: q }) => (k ? z > all.max.z - 0.7 : z < all.min.z + 0.7) && y1 > q[1] && y0 < q[3] && x1 > q[0] && x0 < q[2]); if (!h) continue;
        // faces turned away from the end of the car are the inside of the housing
        const nz = (v[1].x - v[0].x) * (v[2].y - v[0].y) - (v[1].y - v[0].y) * (v[2].x - v[0].x); if (h.k ? nz <= 0 : nz >= 0) continue;
        let g = out.get(parent); if (!g) out.set(parent, g = { p: [], q: [] });
        for (let j = 0; j < 3; j++) { l[j].applyMatrix4(N); g.p.push(l[j].x, l[j].y, l[j].z); g.q.push(v[j].x, v[j].y, h.k); }
      }
    }
    if (!out.size) return null;
    const mat = new THREE.MeshBasicNodeMaterial({ name: 'lamp_glow', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, reflectivity: 0 });
    const S = uniformArray<'vec4'>(seg, 'vec4'), D = uniformArray<'vec4'>(dim, 'vec4'), q = attribute('lamp', 'vec3') as unknown as THREE.Node<'vec3'>;
    mat.colorNode = Fn(() => {
      const p = vec3(q.x.abs(), q.y, q.z).toVar(), lit = float(0).toVar(), core = float(0).toVar(), aa = fwidth(q.y).add(fwidth(q.x)).mul(0.7).max(0.0006).toVar();
      Loop(MAX, ({ i }: { i: THREE.Node<'int'> }) => {
        const s = S.element(i) as unknown as THREE.Node<'vec4'>, d = D.element(i) as unknown as THREE.Node<'vec4'>, e = s.zw.sub(s.xy), a = p.xy.sub(s.xy), t = a.dot(e).div(e.dot(e).max(1e-6)).clamp(0, 1);
        const dist = a.sub(e.mul(t)).length().sub(d.x).abs().sub(d.y), on = d.w.mul(float(1).sub(smoothstep(0.2, 0.8, p.z.sub(d.z).abs())));
        lit.assign(lit.max(on.mul(float(1).sub(smoothstep(aa.negate(), aa, dist))))); core.assign(core.max(on.mul(smoothstep(0, 1, dist.negate().div(d.y.max(1e-4))))));
      });
      const white = p.z.greaterThan(0.5).select(float(1), float(0)), amt = mix(L.tail, L.head, white);
      const tint = mix(mix(vec3(1, 0.015, 0.02), vec3(1, 0.10, 0.07), core), vec3(0.92, 0.97, 1), white);
      return vec4(tint.mul(lit).mul(core.mul(0.65).add(0.35)).mul(amt), 1);
    })();
    for (const [parent, g] of out) {
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(g.p, 3)); geo.setAttribute('lamp', new THREE.Float32BufferAttribute(g.q, 3));
      const mesh = new THREE.Mesh(geo, mat); mesh.name = 'lamp_glow'; mesh.renderOrder = 4; mesh.castShadow = mesh.receiveShadow = false; parent.add(mesh);
    }
    return L;
  }
}
