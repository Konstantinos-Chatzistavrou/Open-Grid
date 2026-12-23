// The bodywork seen from inside. The painted panels are single-sided: from the driver's seat one would look straight through
// them. lineShell() draws the back of the same panels in dark trim (no geometry of its own, and only while someone sits
// inside). doorTrim() finds how far the doors' own inner trim comes in, so that new door cards stand in front of it.
import * as THREE from 'three/webgpu';

const SKIP = /^(wheel|caliper|disc|interior|seat|driver|underglow|contact|mirror|nav_|flame|beam|blur|shadow)|driver|underbody|liner|_card|bay|strut/i, GLASS = /glass|window|windshield|lens|light/i;
const opaque = (m: THREE.Mesh) => { const k = m.material as THREE.MeshPhysicalMaterial; return !Array.isArray(m.material) && !k.transparent && !((k.transmission ?? 0) > 0) && !GLASS.test(k.name); };

export function lineShell(model: THREE.Object3D, mat: THREE.Material, layer: number): THREE.Mesh[] {
  const todo: THREE.Mesh[] = [], out: THREE.Mesh[] = [];
  const walk = (o: THREE.Object3D) => { if (o !== model && SKIP.test(o.name)) return; const m = o as THREE.Mesh; if (m.isMesh && opaque(m) && (m.material as THREE.Material).side === THREE.FrontSide && m.geometry.attributes.position?.count > 60) todo.push(m); for (const c of o.children) walk(c); }; walk(model);
  for (const m of todo) { const k = new THREE.Mesh(m.geometry, mat); k.name = 'wheel_driver_backs'; k.layers.set(layer); k.castShadow = k.receiveShadow = false; k.visible = false; k.matrixAutoUpdate = false; k.onBeforeRender = () => { if (k.geometry !== m.geometry) k.geometry = m.geometry; }; m.add(k); out.push(k); }
  return out;
}

export function doorTrim(model: THREE.Object3D, doors: THREE.Object3D[], z0: number, z1: number, y0: number, y1: number): (z: number, y: number) => number {
  const S = 0.05, W = Math.ceil((z1 - z0) / S) + 1, H = Math.ceil((y1 - y0) / S) + 1, grid = new Float32Array(W * H).fill(9), inv = new THREE.Matrix4().copy(model.matrixWorld).invert(), m4 = new THREE.Matrix4(), P = [0, 1, 2].map(() => new THREE.Vector3()), c = new THREE.Vector3();
  const mark = (p: THREE.Vector3) => { const x = Math.abs(p.x); if (x < 0.42) return; const i = Math.round((p.z - z0) / S), j = Math.round((p.y - y0) / S); if (i >= 0 && j >= 0 && i < W && j < H && x < grid[j * W + i]) grid[j * W + i] = x; };
  for (const d of doors) { d.updateWorldMatrix(true, true); const walk = (o: THREE.Object3D) => { if (/driver|liner|_card|mirror/i.test(o.name)) return; const m = o as THREE.Mesh, pos = m.isMesh ? m.geometry.attributes.position : null; if (pos && opaque(m)) { m4.multiplyMatrices(inv, m.matrixWorld); const ix = m.geometry.index, T = (ix ? ix.count : pos.count) / 3; for (let t = 0; t < T; t++) { for (let v = 0; v < 3; v++) mark(P[v].fromBufferAttribute(pos, ix ? ix.getX(t * 3 + v) : t * 3 + v).applyMatrix4(m4)); mark(c.copy(P[0]).add(P[1]).add(P[2]).divideScalar(3)); } } o.children.forEach(walk); }; walk(d); }
  return (z, y) => { const i = Math.round((z - z0) / S), j = Math.round((y - y0) / S); let m = 9; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (i + a >= 0 && i + a < W && j + b >= 0 && j + b < H) m = Math.min(m, grid[(j + b) * W + i + a]); return m; };
}
