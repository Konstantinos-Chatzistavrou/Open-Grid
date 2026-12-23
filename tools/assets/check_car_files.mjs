#!/usr/bin/env node
// Apache-2.0 - Open Grid. Every car file: all data inside the file, and the lighter copy as big as the car it stands for.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web/public/assets/cars');
const mul = (a, b) => { const o = Array(16).fill(0); for (let c = 0; c < 4; ++c) for (let r = 0; r < 4; ++r) for (let k = 0; k < 4; ++k) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const local = (n) => {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], s = n.scale ?? [1, 1, 1], t = n.translation ?? [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0, 2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, ...t, 1];
};
const full = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
let bad = 0; const fail = (m) => { ++bad; console.log('  [FAIL] ' + m); };
function look(f) {
  const b = fs.readFileSync(f), n = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + n)), size = b.length - 28 - n, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const [i, v] of (j.bufferViews ?? []).entries()) {
    const e = v.extensions?.EXT_meshopt_compression ?? v;
    if (!e.buffer && (e.byteOffset ?? 0) + e.byteLength > size) { fail(`${path.basename(f)}: data block ${i} lies outside the file`); break; }
  }
  const walk = (i, M) => {
    const d = j.nodes[i], W = mul(M, local(d));
    for (const p of d.mesh === undefined ? [] : j.meshes[d.mesh].primitives) {
      const a = j.accessors[p.attributes.POSITION], k = a.normalized ? 1 / full[a.componentType] : 1;
      for (let c = 0; c < 8; ++c) for (let r = 0, q = [0, 1, 2].map((x) => (c >> x & 1 ? a.max : a.min)[x] * k); r < 3; ++r) {
        const v = W[r] * q[0] + W[4 + r] * q[1] + W[8 + r] * q[2] + W[12 + r]; lo[r] = Math.min(lo[r], v); hi[r] = Math.max(hi[r], v);
      }
    }
    for (const c of d.children ?? []) walk(c, W);
  };
  for (const r of j.scenes[j.scene ?? 0].nodes) walk(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return hi.map((v, i) => v - lo[i]);
}
let files = 0;
for (const v of fs.readdirSync(dir)) for (const f of fs.readdirSync(path.join(dir, v)).filter((x) => x.endsWith('.glb'))) {
  ++files; const s = look(path.join(dir, v, f)), hero = path.join(dir, v, f.replace(/_lod1\.glb$/, '_hero.glb'));
  if (!/_lod1\.glb$/.test(f) || !fs.existsSync(hero)) continue;
  const h = look(hero); if (h.some((x, i) => Math.abs(s[i] / x - 1) > 0.04)) fail(`${f}: ${s.map((x) => x.toFixed(2))} m, the car is ${h.map((x) => x.toFixed(2))} m`);
}
console.log(bad ? `${bad} faults in ${files} car files` : `${files} car files OK`); process.exit(bad ? 1 : 0);
