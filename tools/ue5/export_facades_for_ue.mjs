#!/usr/bin/env node
// The buildings of a city for Unreal Engine 5.8: walls with real openings, the 3D pieces that stand on them and the furnished shops behind.
// The layout is the browser game's own (web/src/scene/nyc/facadeLayout.ts), so both show the same street.
//
//   node tools/ue5/export_facades_for_ue.mjs paris [--radius 900] [--at x,y] [--out folder]     (metres, around the spawn; default: the whole city)
//   blender -b --factory-startup -P tools/nyc/facade_kit.py -- ue paris          then builds the pieces listed in pieces.json
//   blender -b --factory-startup -P tools/nyc/shop_rooms.py -- ue                 and the rooms (shared by all cities)
//
// -> ue5/Import/Cities/<city>/facades/
//      walls_<tile>.glb     one mesh per 256 m tile, origin at the tile's corner on height 0; slots `wall_brick`, `wall_stone`, `wall_plaster`, `wall_panel`, `monument`, `roof`; vertex colour = the wall's tint, UV in metres
//      pieces.json          {pieces: {name: {model, w, h}}}: sizes (m) to build once; `rooms`: names used from Cities/_shared/rooms
//      place_<tile>.json    {origin: [X, Y, Z] cm, pieces: {name: [[X, Y, Z, yaw, scaleX, scaleY, scaleZ, vary, r, g, b], ...]}}   (Unreal axes, cm, degrees)
//      index.json           tiles and totals
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from '../../web/node_modules/three/examples/jsm/libs/meshopt_decoder.module.js';
import { assignShops, dimsOf, fitFacade, placeModules, surroundings } from '../../web/src/scene/nyc/facadeLayout.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FACADES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities/facades.json'))), SHOPS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities/shops.json')));
const TILE = 256, r4 = (v) => Math.round(v * 1e4) / 1e4, r1 = (v) => Math.round(v * 10) / 10;

// ---- GLB in and out ---------------------------------------------------------------------------------------------------------------
const COMP = { 5120: [Int8Array, 127], 5121: [Uint8Array, 255], 5122: [Int16Array, 32767], 5123: [Uint16Array, 65535], 5125: [Uint32Array, 1], 5126: [Float32Array, 1] }, SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function readGlb(file) {
  const buf = fs.readFileSync(file), n = buf.readUInt32LE(12), j = JSON.parse(buf.subarray(20, 20 + n)), bin = buf.subarray(28 + n), views = [];
  const view = (i) => views[i] ??= (() => {
    const v = j.bufferViews[i], e = v.extensions?.EXT_meshopt_compression;
    if (!e) return { data: new Uint8Array(bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)), stride: v.byteStride };
    const out = new Uint8Array(e.count * e.byteStride);
    MeshoptDecoder.decodeGltfBuffer(out, e.count, e.byteStride, new Uint8Array(bin.subarray(e.byteOffset ?? 0, (e.byteOffset ?? 0) + e.byteLength)), e.mode, e.filter ?? 'NONE');
    return { data: out, stride: e.byteStride };
  })();
  const read = (i) => {
    const a = j.accessors[i], { data, stride } = view(a.bufferView), [T, max] = COMP[a.componentType], k = SIZE[a.type], b = T.BYTES_PER_ELEMENT, step = stride || k * b, out = new Float64Array(a.count * k), dv = new DataView(data.buffer, data.byteOffset);
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
    for (let q = 0; q < a.count; q++) for (let c = 0; c < k; c++) { const v = dv[get]((a.byteOffset ?? 0) + q * step + c * b, true); out[q * k + c] = a.normalized ? Math.max(-1, v / max) : v; }
    return { v: out, k };
  };
  const parts = [];
  for (const node of j.nodes) {
    if (node.mesh === undefined) continue;
    if (node.rotation || node.matrix) throw new Error('unexpected node transform in ' + file);
    const t = node.translation ?? [0, 0, 0], s = node.scale ?? [1, 1, 1];
    for (const p of j.meshes[node.mesh].primitives) {
      const at = Object.fromEntries(Object.entries(p.attributes).map(([k, i]) => [k, read(i)])), pos = at.POSITION.v;
      for (let i = 0; i < pos.length; i++) pos[i] = pos[i] * s[i % 3] + t[i % 3];
      parts.push({ name: j.materials[p.material].name, pos, uv: at.TEXCOORD_0?.v, col: at.COLOR_0, bld: at._BLD?.v ?? at._bld?.v, index: p.indices === undefined ? null : Uint32Array.from(read(p.indices).v) });
    }
  }
  return parts;
}
class Mesh {
  p = []; n = []; t = []; c = []; i = [];
  vert(x, y, z, nx, ny, nz, u, v, c) { this.p.push(x, y, z); this.n.push(nx, ny, nz); this.t.push(u, -v); this.c.push(c[0], c[1], c[2]); return this.p.length / 3 - 1; }
  tri(a, b, c) {                                                          // front side = the side the normal of a looks to
    const P = (q, k) => this.p[q * 3 + k], u = [0, 1, 2].map((k) => P(b, k) - P(a, k)), w = [0, 1, 2].map((k) => P(c, k) - P(a, k)), N = this.n;
    const d = (u[1] * w[2] - u[2] * w[1]) * N[a * 3] + (u[2] * w[0] - u[0] * w[2]) * N[a * 3 + 1] + (u[0] * w[1] - u[1] * w[0]) * N[a * 3 + 2];
    if (d >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
  }
}
function writeGlb(file, name, meshes, origin) {
  const bin = [], j = { asset: { version: '2.0', generator: 'export_facades_for_ue' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name, mesh: 0 }], meshes: [{ name, primitives: [] }], materials: [], accessors: [], bufferViews: [], buffers: [] };
  let off = 0;
  const add = (arr, type, target, extra = {}) => { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); j.bufferViews.push({ buffer: 0, byteOffset: off, byteLength: b.length, target }); bin.push(b); off += b.length; j.accessors.push({ bufferView: j.bufferViews.length - 1, componentType: arr instanceof Uint32Array ? 5125 : 5126, count: arr.length / SIZE[type], type, ...extra }); return j.accessors.length - 1; };
  for (const [slot, m] of Object.entries(meshes)) {
    if (!m.i.length) continue;
    const P = Float32Array.from(m.p, (v, i) => v - origin[i % 3]), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; P.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
    j.materials.push({ name: slot, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], roughnessFactor: slot === 'roof' ? 0.7 : 0.82, metallicFactor: 0 } });
    j.meshes[0].primitives.push({ material: j.materials.length - 1, attributes: { POSITION: add(P, 'VEC3', 34962, { min: lo, max: hi }), NORMAL: add(Float32Array.from(m.n), 'VEC3', 34962), TEXCOORD_0: add(Float32Array.from(m.t), 'VEC2', 34962), COLOR_0: add(Float32Array.from(m.c), 'VEC3', 34962) }, indices: add(Uint32Array.from(m.i), 'SCALAR', 34963) });
  }
  j.buffers.push({ byteLength: off });
  let js = Buffer.from(JSON.stringify(j)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 32)]);
  const h = Buffer.alloc(20); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + js.length + off, 8); h.writeUInt32LE(js.length, 12); h.writeUInt32LE(0x4e4f534a, 16);
  const b = Buffer.alloc(8); b.writeUInt32LE(off, 0); b.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(file, Buffer.concat([h, js, b, ...bin]));
}

// ---- pieces -----------------------------------------------------------------------------------------------------------------------
const fixed = new Set(['ac_unit', 'hoist', 'terrace']);
/** sizes in steps of 15 %: a piece is never stretched by more than 8 % */
const snap = (v) => Math.round(1.15 ** Math.round(Math.log(v) / Math.log(1.15)) * 100) / 100;
const pieces = {}, rooms = new Set();
function sized(model, w, h) {
  if (fixed.has(model) || (w === 0 && h === 0)) { pieces[model] = { model, w: 1, h: 1 }; return [model, 1, 1]; }
  const W = snap(Math.max(0.2, w)), H = snap(Math.max(0.05, h || 1));
  const name = `${model}_${Math.round(W * 100)}x${Math.round(H * 100)}`;
  pieces[name] = { model, w: W, h: H };
  return [name, w > 0 ? w / W : 1, h > 0 ? h / H : 1];
}

const mix = (a, b, t) => a + (b - a) * t, step01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }, light = (c) => c[0] * 0.3 + c[1] * 0.5 + c[2] * 0.2;
/** the wall's colour as the browser shows it by day (web/src/scene/nyc/facade.ts cityTint) */
export function cityTint(c, city) {
  const B = FACADES.bricks[city] ?? FACADES.bricks.other, red = step01(0.74, 0.62, c[1] / Math.max(c[0], 0.01)) * B[3], k = Math.min(1.25, Math.max(0.8, light(c) / 0.25));
  const blue = city === 'nyc' ? 0 : step01(1.4, 2.4, c[2] / Math.max(c[0], 0.01)) * 0.85, g = light(c) * 1.5 + 0.03;
  return [0.98, 1, 1.03].map((h, i) => mix(mix(c[i], B[i] * k, red), h * g, blue));
}
/** brick, cut stone, plaster or smooth panels: the browser's rules, one material per building */
export function wallOf(kind, era, seed, c, city) {
  const B = FACADES.bricks[city] ?? FACADES.bricks.other;
  if (kind > 5.5) return 'wall_stone';
  if (kind === 2 || kind === 3) return 'wall_panel';
  if (city === 'nyc' ? kind === 0 || (kind === 1 && era < 0.55) || (kind === 4 && era < 0.45) : c[0] < 0.505 && c[0] / Math.max(c[2], 0.01) > 1.5 && c[1] / Math.max(c[0], 0.01) < B[4]) return 'wall_brick';
  return (Math.abs(seed) * 57.31) % 1 < FACADES.cities[city].plaster ? 'wall_plaster' : 'wall_stone';
}
const SLOTS = ['wall_brick', 'wall_stone', 'wall_plaster', 'wall_panel', 'monument', 'roof'];

export function exportCity(city, { radius = Infinity, at = null, to = null } = {}) {
  const base = path.join(ROOT, 'web/public/assets', city === 'nyc' ? 'nyc' : `cities/${city}`), tiles = path.join(base, 'tiles'), out = to ?? path.join(ROOT, 'ue5/Import/Cities', city, 'facades');
  const index = JSON.parse(fs.readFileSync(path.join(tiles, 'index.json'))), sp = at ?? [index.spawn?.x ?? 0, index.spawn?.y ?? 0];
  const shops = fs.existsSync(path.join(base, 'shops.json')) ? JSON.parse(fs.readFileSync(path.join(base, 'shops.json'))).tiles : {};
  let ground;
  if (index.terrain) {
    const m = index.terrain, b = fs.readFileSync(path.join(tiles, m.file)), h = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + m.nx * m.ny * 2));
    ground = (x, z) => {
      const fx = Math.min(m.nx - 1.001, Math.max(0, (x - m.x0) / m.step)), fy = Math.min(m.ny - 1.001, Math.max(0, (-z - m.y0) / m.step)), i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j, k = j * m.nx + i;
      return ((h[k] * (1 - a) + h[k + 1] * a) * (1 - b) + (h[k + m.nx] * (1 - a) + h[k + m.nx + 1] * a) * b) * m.scale;
    };
  }
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (/^(walls|place)_.*\.(glb|json)$/.test(f)) fs.unlinkSync(path.join(out, f));   // an earlier export of this folder
  const words = SHOPS.signs[SHOPS.language[city] ?? 'en'], c = FACADES.cities[city], style = c.casement ? 'window_casement' : 'window_sash', done = [], total = { walls: 0, pieces: 0, openings: 0, shops: 0, triangles: 0 };
  for (const f of fs.readdirSync(tiles).filter((q) => q.endsWith('.bld.glb')).sort()) {
    const key = f.slice(0, -8), [ix, iy] = key.split('_').map(Number);
    if (Math.hypot((ix + 0.5) * TILE - sp[0], (iy + 0.5) * TILE - sp[1]) > radius + TILE * 0.71) continue;
    const parts = readGlb(path.join(tiles, f)), mesh = Object.fromEntries(SLOTS.map((k) => [k, new Mesh()])), place = {}, origin = [ix * TILE, 0, -iy * TILE];
    const roof = parts.find((p) => p.name === 'roof');
    const copy = (p, to, skip) => {
      const n = p.index ? p.index.length : p.pos.length / 3, map = new Map();
      for (let t = 0; t + 2 < n; t += 3) {
        const v = [0, 1, 2].map((k) => (p.index ? p.index[t + k] : t + k)); if (skip?.has(v[0])) continue;
        const P = v.map((i) => p.pos.subarray(i * 3, i * 3 + 3)), a = [0, 1, 2].map((k) => P[1][k] - P[0][k]), b = [0, 1, 2].map((k) => P[2][k] - P[0][k]);
        const N = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], l = Math.hypot(...N); if (l < 1e-9) continue;
        const nn = N.map((q) => Math.round((q / l) * 50) / 50);
        to.i.push(...v.map((i, k) => { const id = `${i}|${nn}`; let q = map.get(id); if (q === undefined) { const cc = p.col ? p.col.v.subarray(i * p.col.k, i * p.col.k + 3) : [0.5, 0.5, 0.5]; map.set(id, (q = to.vert(...P[k], N[0] / l, N[1] / l, N[2] / l, p.uv?.[i * 2] ?? 0, p.uv?.[i * 2 + 1] ?? 0, cc))); } return q; }));
      }
    };
    for (const p of parts) {
      if (p.name === 'roof') { copy(p, mesh.roof); continue; }
      const uv = Float64Array.from(p.uv), runs = fitFacade({ pos: p.pos, uv, bld: p.bld, col: p.col.v, colSize: p.col.k, index: p.index }, city, ground), covered = new Set(runs.flatMap((r) => r.verts));
      for (const r of runs) { r.slot = wallOf(r.kind, r.era, r.seed, cityTint(r.tint, city), city); r.tint = cityTint(r.tint, city); }
      copy(p, mesh.monument, covered);
      const near = []; for (let i = ix - 1; i <= ix + 1; i++) for (let k = iy - 1; k <= iy + 1; k++) near.push(...(shops[`${i}_${k}`] ?? []));
      const around = surroundings(runs, roof && { pos: roof.pos, index: roof.index });
      total.shops += assignShops(runs, near, around, city);
      const holes = new Map(runs.map((r) => [r, []])), used = new Set();
      const put = (name, sx, sy, x, y, z, dx, dz, r, vary, sz = 1) => {
        (place[name] ??= []).push([r1((x - origin[0]) * 100), r1((z - origin[2]) * 100), r1(y * 100), r4((Math.atan2(dz, dx) * 180) / Math.PI), r4(sx), r4(sz), r4(sy), r4(vary), ...r.tint.map((q) => Math.round(q * 1e3) / 1e3)]);
        total.pieces++;
      };
      /** depth of the building behind (x, z): the next wall of the same building */
      const depth = (x, z, nx, nz, r) => {
        let best = 1e9;
        for (const q of runs) if (q.seed === r.seed) for (const e of q.edges) {
          const ex = e.bx - e.ax, ez = e.bz - e.az, den = -nx * ez + nz * ex; if (Math.abs(den) < 1e-6) continue;
          const t = ((e.ax - x) * ez - (e.az - z) * ex) / den, u = ((e.ax - x) * -nz + (e.az - z) * nx) / den;
          if (t > 0.5 && u >= -0.01 && u <= 1.01) best = Math.min(best, t);
        }
        return best;
      };
      placeModules(runs, city, around, (model, x, y, z, dx, dz, w, h, vary, r) => {
        used.add(r);
        const Y = r.groundY + y, open = (oy, oh) => {                    // the hole, on the straight piece of wall it lies in
          let e0 = null, bd = 0.05, s0 = 0;
          for (const e of r.edges) { const l = e.s1 - e.s0, ex = (e.bx - e.ax) / l, ez = (e.bz - e.az) / l, t = (x - e.ax) * ex + (z - e.az) * ez, d = Math.abs((x - e.ax) * ez - (z - e.az) * ex) + Math.max(0, -t, t - l); if (d < bd) { bd = d; e0 = e; s0 = e.s0 + t; } }
          if (!e0 || s0 - w / 2 < e0.s0 + 0.02 || s0 + w / 2 > e0.s1 - 0.02 || oy < r.low + 0.02 || oy + oh > r.high - 0.05) return false;
          holes.get(r).push([s0 - w / 2, s0 + w / 2, oy, oy + oh]); total.openings++; return true;
        };
        if (model.startsWith('surround')) { if (open(y, h)) { const [n, a, b] = sized(style, w, h); put(n, a, b, x, Y, z, dx, dz, r, vary); } }
        if (model === 'shop_pane') {
          if (!open(0.5, h - 0.5)) return;
          const [n, a, b] = sized('shop_glazing', w, h - 0.5); put(n, a, b, x, Y + 0.5, z, dx, dz, r, vary % 1);
          const kind = [...SHOPS.kinds, ...SHOPS.homes][Math.floor(vary + 0.001)], bay = r.length / r.bays, d = depth(x, z, -dz, dx, r); rooms.add(kind);
          const R = SHOPS.room, ceil = Math.max(2.6, dimsOf(city, r.kind).ground / r.vScale - 0.4);
          put(`room_${kind}`, (2 * bay - 0.1) / R.width, ceil / R.height, x + dz * 0.35, Y, z - dx * 0.35, dx, dz, r, vary % 1, Math.min(1, Math.max(0.3, (d - 0.6) / R.depth)));
          return;
        }
        if (model === 'shop_sign') { const [n, a, b] = sized('shop_sign', w, h); put(n, a, b, x, Y, z, dx, dz, r, vary);
          const kind = Math.floor(vary + 0.001), text = words[kind], k = h / 0.64, W = snap(w / k), name = `sign_word_${kind}_${Math.round(W * 100)}`;     // the word in raised letters, as high as the browser's
          if (text) { pieces[name] = { model: 'sign_word', w: W, h: 0.64, text }; put(name, k, k, x, Y, z, dx, dz, r, vary, k); }
          return;
        }
        const [n, a, b] = sized(model === 'house_door_wall' ? 'house_door' : model, model.startsWith('house_door') ? 1.5 : w, model.startsWith('house_door') ? 3 : h);
        put(n, a, b, x, Y, z, dx, dz, r, vary);
      }, ground);
      for (const r of runs) {
        const D = dimsOf(city, r.kind), k = 1 / r.vScale, list = holes.get(r), rb = r.bays ? r.length / r.bays : 0;
        // offices and glass towers: a pane in every bay
        if ((r.kind === 2 || r.kind === 3) && r.bays && used.has(r)) for (let fl = 0; fl < r.floors; fl++) for (let b = 0; b < r.bays; b++) {
          const w = D.winW * rb, h = D.winH * D.floor * k, y = (D.ground + (fl + FACADES.sill) * D.floor) * k, s = (b + 0.5) * rb, e = r.edges.find((q) => s - w / 2 > q.s0 + 0.02 && s + w / 2 < q.s1 - 0.02);
          if (!e || y < r.low + 0.02 || y + h > r.high - 0.05) continue;
          const l = e.s1 - e.s0, dx = (e.bx - e.ax) / l, dz = (e.bz - e.az) / l;
          if ([0.1, 0.5, 0.9].some((q) => around.blocked(e.ax + dx * (s - e.s0 + (q - 0.5) * w), e.az + dz * (s - e.s0 + (q - 0.5) * w), -dz, dx, r.groundY + y + h * 0.5, r.seed, 0.3))) continue;   // against the next building
          list.push([s - w / 2, s + w / 2, y, y + h]); total.openings++;
          const [n, a, c2] = sized('window_fixed', w, h);
          put(n, a, c2, e.ax + dx * (s - e.s0), r.groundY + y, e.az + dz * (s - e.s0), dx, dz, r, 0);
        }
        const bottom = Math.min(...r.verts.map((i) => p.pos[i * 3 + 1])) - r.groundY;     // the base below a sloping street
        for (const e of r.edges) {
          const l = e.s1 - e.s0; if (l < 0.01) continue;
          const dx = (e.bx - e.ax) / l, dz = (e.bz - e.az) / l, mine = list.filter((o) => o[0] >= e.s0 && o[1] <= e.s1), cuts = (a, b, q) => [...new Set([a, ...q, b].map(r4))].sort((m, n) => m - n);
          const xs = cuts(e.s0, e.s1, mine.flatMap((o) => [o[0], o[1]])), ys = cuts(bottom, r.high, mine.flatMap((o) => [o[2], o[3]])), W = mesh[r.slot], id = new Map();
          const at = (i, j) => { const q = i * 10000 + j; let v = id.get(q); if (v === undefined) id.set(q, (v = W.vert(e.ax + dx * (xs[i] - e.s0), r.groundY + ys[j], e.az + dz * (xs[i] - e.s0), -dz, 0, dx, xs[i], ys[j], r.tint))); return v; };
          for (let i = 0; i + 1 < xs.length; i++) { const mx = (xs[i] + xs[i + 1]) / 2, col = mine.filter((o) => mx > o[0] && mx < o[1]); for (let j = 0; j + 1 < ys.length; j++) { const my = (ys[j] + ys[j + 1]) / 2; if (col.some((o) => my > o[2] && my < o[3])) continue; W.tri(at(i, j), at(i + 1, j), at(i + 1, j + 1)); W.tri(at(i, j), at(i + 1, j + 1), at(i, j + 1)); } }
        }
        total.walls++;
      }
    }
    writeGlb(path.join(out, `walls_${key}.glb`), `walls_${key}`, mesh, origin);
    total.triangles += SLOTS.reduce((n, k) => n + mesh[k].i.length, 0) / 3;
    fs.writeFileSync(path.join(out, `place_${key}.json`), JSON.stringify({ origin: [origin[0] * 100, origin[2] * 100, 0], pieces: place }));
    done.push(key);
  }
  for (const f of fs.readdirSync(out)) if (f.endsWith('.glb') && !f.startsWith('walls_') && !pieces[f.slice(0, -4)]) fs.unlinkSync(path.join(out, f));   // built pieces no wall needs any more
  fs.writeFileSync(path.join(out, 'pieces.json'), JSON.stringify({ pieces: Object.fromEntries(Object.entries(pieces).sort()), rooms: [...rooms].sort() }, null, 1));
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ city, units: 'cm', axes: 'Unreal: X east, Y south, Z up', data: ['vary', 'r', 'g', 'b'], tiles: done, total }, null, 1));
  return { tiles: done.length, pieces: Object.keys(pieces).length, rooms: rooms.size, ...total };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? null : a[i + 1]; };
  await MeshoptDecoder.ready;
  const city = a[0]; if (!FACADES.cities[city]) { console.error('usage: export_facades_for_ue.mjs <city> [--radius m] [--at x,y]; cities:', Object.keys(FACADES.cities).join(' ')); process.exit(1); }
  console.log(`[ue facades] ${city}`, JSON.stringify(exportCity(city, { radius: Number(opt('radius') ?? Infinity), at: opt('at')?.split(',').map(Number) ?? null, to: opt('out') })));
}
