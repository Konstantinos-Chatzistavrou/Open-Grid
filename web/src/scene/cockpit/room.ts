// How much daylight reaches each spot of a cabin. The car (bodywork, seats, dash) is laid into a voxel grid; from every point
// near a surface rays go out: through the glass they reach the sky, on a seat or the roof they end in shade. The result is a
// small 3D texture (first-order harmonics, so it also knows from which side the light comes) that every cabin material and
// the driver read as ambient occlusion: dark footwells, soft shade behind the seats, light along the windscreen.
import * as THREE from 'three/webgpu';
import { cameraPosition, float, normalWorld, positionWorld, texture3D, uniform, varying, vec3, vec4 } from 'three/tsl';

const CELL = 0.05, FINE = 0.025, RAYS = 40, REACH = 1.7;
const SKIP = /driver|^wheel_(?!well)|_steer_|cluster|mirror|hanger|toy|contact|shadow|flame|beam|blur|nav_|_glow|backs|stars|underglow/i, GLASS = /glass|window|windshield|windscreen|lunas/i;
const DIRS = Array.from({ length: RAYS }, (_, i) => { const y = 1 - (2 * (i + 0.5)) / RAYS, r = Math.sqrt(1 - y * y), a = i * 2.399963; return [Math.cos(a) * r, y, Math.sin(a) * r]; });
const blank = () => { const t = new THREE.Data3DTexture(new Uint8Array([255, 128, 128, 128]), 1, 1, 1); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };   // the sampler of the first texture stays when the picture changes

export class Room {
  private inv = uniform(new THREE.Matrix4()); private lo = uniform(new THREE.Vector3()); private size = uniform(new THREE.Vector3(1, 1, 1)); private on = uniform(0); private vol = texture3D(blank());
  /** 0..1: the share of the sky's light that gets here */
  readonly light: THREE.Node<'float'>;
  /** the courtesy lamp in the roof and a soft light from the windscreen: light on a white surface */
  readonly lamps: THREE.Node<'vec3'>; private amt = uniform(0);
  lamp(k: number) { this.amt.value = k; }
  constructor(private model: THREE.Object3D, dome: THREE.Vector3, front: THREE.Vector3) {
    this.inv.onRenderUpdate(() => { this.inv.value.copy(this.model.matrixWorld).invert(); });
    const inv = this.inv as unknown as THREE.Node<'mat4'>, p = varying(inv.mul(vec4(positionWorld, 1)).xyz) as unknown as THREE.Node<'vec3'>, n = inv.mul(vec4(normalWorld, 0)).xyz.normalize() as unknown as THREE.Node<'vec3'>;
    const s = (this.vol as unknown as { sample(u: unknown): THREE.Node<'vec4'> }).sample(p.add(n.mul(0.045)).sub(this.lo as unknown as THREE.Node<'vec3'>).div(this.size as unknown as THREE.Node<'vec3'>));
    const v = s.x.add(s.yzw.sub(vec3(128 / 255)).mul(2).dot(n)).clamp(0.015, 1);
    const eye = inv.mul(vec4(cameraPosition, 1)).xyz.sub(p).normalize(), from = (at: THREE.Vector3, color: THREE.Color, k: number, soft: number) => {
      const d = vec3(at.x, at.y, at.z).sub(p), l = d.normalize(), h = l.add(eye).normalize(), f = float(k).div(d.dot(d).add(soft));
      return vec3(color.r, color.g, color.b).mul(f.mul(n.dot(l).mul(0.85).add(0.15).max(0).add(n.dot(h).max(0).pow(28).mul(0.55))));
    };
    this.lamps = from(dome, new THREE.Color(1, 0.90, 0.78), 0.80, 0.62).add(from(front, new THREE.Color(0.72, 0.84, 1), 0.50, 0.85)).mul(v.sqrt().mul(0.6).add(0.4)).mul(this.amt) as unknown as THREE.Node<'vec3'>;
    this.light = float(1).sub(this.on).add(v.pow(0.62).mul(1.35).min(1.1).mul(this.on)) as unknown as THREE.Node<'float'>;
  }
  dispose() { this.vol.value.dispose(); }

  /** measure again (new dash, seats, cage). `lo`..`hi`: the cabin, in the car's axes */
  measure(lo: THREE.Vector3, hi: THREE.Vector3) {
    const F = [0, 1, 2].map((k) => Math.ceil((hi.getComponent(k) - lo.getComponent(k)) / FINE)), [X, Y, Z] = F, solid = new Uint8Array(X * Y * Z), inv = new THREE.Matrix4().copy(this.model.matrixWorld).invert(), m4 = new THREE.Matrix4(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const mark = (x: number, y: number, z: number) => { const i = Math.floor((x - lo.x) / FINE), j = Math.floor((y - lo.y) / FINE), k = Math.floor((z - lo.z) / FINE); if (i >= 0 && j >= 0 && k >= 0 && i < X && j < Y && k < Z) solid[(k * Y + j) * X + i] = 1; };
    const walk = (o: THREE.Object3D) => {
      if (o !== this.model && (!o.visible || (SKIP.test(o.name) && !/_(cabin|seats|cage|door_card)_/.test(o.name) && !/cockpit$/.test(o.name)))) return;
      const m = o as THREE.Mesh, P = m.isMesh ? m.geometry?.attributes.position : null, k = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshPhysicalMaterial;
      if (P && k && !k.transparent && !(k.transmission > 0) && !GLASS.test(k.name)) {
        m4.multiplyMatrices(inv, m.matrixWorld); const I = m.geometry.index, n = I ? I.count : P.count;
        for (let i = 0; i < n; i += 3) {
          a.fromBufferAttribute(P, I ? I.getX(i) : i).applyMatrix4(m4); b.fromBufferAttribute(P, I ? I.getX(i + 1) : i + 1).applyMatrix4(m4); c.fromBufferAttribute(P, I ? I.getX(i + 2) : i + 2).applyMatrix4(m4);
          if (Math.max(a.x, b.x, c.x) < lo.x || Math.min(a.x, b.x, c.x) > hi.x || Math.max(a.y, b.y, c.y) < lo.y || Math.min(a.y, b.y, c.y) > hi.y || Math.max(a.z, b.z, c.z) < lo.z || Math.min(a.z, b.z, c.z) > hi.z) continue;
          const s = Math.min(160, Math.ceil(Math.sqrt(Math.max(a.distanceToSquared(b), b.distanceToSquared(c), c.distanceToSquared(a))) / (FINE * 0.8)));
          for (let u = 0; u <= s; u++) for (let v = 0; v <= s - u; v++) { const p = u / (s || 1), q = v / (s || 1), r = 1 - p - q; mark(a.x * r + b.x * p + c.x * q, a.y * r + b.y * p + c.y * q, a.z * r + b.z * p + c.z * q); }
        }
      }
      for (const q of o.children) walk(q);
    };
    walk(this.model);
    const N = [0, 1, 2].map((k) => Math.ceil(F[k] * FINE / CELL)), [A, B, C] = N, val = new Float32Array(A * B * C * 4), ok = new Uint8Array(A * B * C), R = CELL / FINE, steps = Math.floor(REACH / FINE), at = (i: number, j: number, k: number) => i < 0 || j < 0 || k < 0 || i >= X || j >= Y || k >= Z ? 0 : solid[(k * Y + j) * X + i];
    for (let k = 0; k < C; k++) for (let j = 0; j < B; j++) for (let i = 0; i < A; i++) {
      const x = (i + 0.5) * R, y = (j + 0.5) * R, z = (k + 0.5) * R, fi = Math.floor(x), fj = Math.floor(y), fk = Math.floor(z); if (at(fi, fj, fk)) continue;
      let near = false; for (let d = 1; d <= 4 && !near; d++) near = !!(at(fi + d, fj, fk) || at(fi - d, fj, fk) || at(fi, fj + d, fk) || at(fi, fj - d, fk) || at(fi, fj, fk + d) || at(fi, fj, fk - d)); if (!near) continue;
      let s = 0, sx = 0, sy = 0, sz = 0;
      for (const [dx, dy, dz] of DIRS) {
        let L = dy > -0.05 ? 1 : 0.22;                                                        // out through the glass: sky, or the road's reflected light
        for (let t = 1; t <= steps; t++) { const p = Math.floor(x + dx * t), q = Math.floor(y + dy * t), r = Math.floor(z + dz * t); if (p < 0 || q < 0 || r < 0 || p >= X || q >= Y || r >= Z) { if (q < 0) L = 0.03; break; } if (solid[(r * Y + q) * X + p]) { L = 0.02 + 0.20 * Math.min(1, (t * FINE) / 0.6); break; } }
        s += L; sx += L * dx; sy += L * dy; sz += L * dz;
      }
      const o = (k * B + j) * A + i; ok[o] = 1; val[o * 4] = s / RAYS; val[o * 4 + 1] = (2 * sx) / RAYS; val[o * 4 + 2] = (2 * sy) / RAYS; val[o * 4 + 3] = (2 * sz) / RAYS;
    }
    // points inside walls take their neighbours' light, so that nothing dark bleeds through
    for (let pass = 0; pass < 3; pass++) { const add: number[] = []; for (let k = 0; k < C; k++) for (let j = 0; j < B; j++) for (let i = 0; i < A; i++) { const o = (k * B + j) * A + i; if (ok[o]) continue; let n = 0; const s = [0, 0, 0, 0]; for (const [p, q, r] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const x = i + p, y = j + q, z = k + r; if (x < 0 || y < 0 || z < 0 || x >= A || y >= B || z >= C) continue; const w = (z * B + y) * A + x; if (ok[w] !== 1) continue; n++; for (let e = 0; e < 4; e++) s[e] += val[w * 4 + e]; } if (n) { for (let e = 0; e < 4; e++) val[o * 4 + e] = s[e] / n; add.push(o); } } for (const o of add) ok[o] = 1; }
    const d = new Uint8Array(A * B * C * 4); for (let o = 0; o < A * B * C; o++) { if (!ok[o]) { d[o * 4] = 90; d[o * 4 + 1] = d[o * 4 + 2] = d[o * 4 + 3] = 128; continue; } d[o * 4] = Math.min(255, val[o * 4] * 255); for (let e = 1; e < 4; e++) d[o * 4 + e] = Math.max(0, Math.min(255, 128 + val[o * 4 + e] * 127.5)); }
    const t = new THREE.Data3DTexture(d, A, B, C); t.format = THREE.RGBAFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
    const old = this.vol.value; this.vol.value = t; old.dispose(); this.lo.value.copy(lo); this.size.value.set(A * CELL, B * CELL, C * CELL); this.on.value = 1;
  }
}
