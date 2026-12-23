#!/usr/bin/env node
// The landmarks that stand in the cities as models of their own (web/src/scene/nyc/cityLandmarks.ts), for Unreal Engine 5.8.
//
//   node tools/ue5/export_landmarks_for_ue.mjs [paris london ...] [--out folder] [--raw folder]        (default: every city that has one)
//
// The model is the author's original (raw.glb in assets_source/downloads/sketchfab_aaa/<id>/, checked against the hash in its licence ledger): Nanite wants the
// full detail. Without it the browser's reduced copy is taken, as long as that one can be read.
//
// -> ue5/Import/Cities/_shared/landmarks/<id>.glb     real size in metres, origin at the middle of its foot; plain glTF: no meshopt, no quantisation, PNG textures
//    ue5/Import/Cities/_shared/landmarks/index.json   author, licence and source of each (CC BY: they belong in the credits)
//    ue5/Import/Cities/<city>/landmarks.json          {landmarks: [{id, name, x, y, z, yaw, height_m, in_browser, tile_height_m}]}   Unreal axes, cm, degrees; in_browser false: its file in web/public is damaged, the game shows nothing there;
//                                                     tile_height_m: height of what the building tiles already hold on this spot (our own model or massing of the same landmark)
//
// Which landmark stands where is read from cityLandmarks.ts itself, so the two games cannot drift apart. The landmarks built by our own Python
// (tools/nyc/landmarks3d.py, landmark_models.py) are part of the building tiles and come with export_facades_for_ue.mjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from '../../web/node_modules/three/examples/jsm/libs/meshopt_decoder.module.js';
import { cityBase, groundOf, readGlb } from './export_facades_for_ue.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), BASIS_DIR = path.join(ROOT, 'web/node_modules/three/examples/jsm/libs/basis');
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }, r1 = (v) => Math.round(v * 10) / 10, r4 = (v) => Math.round(v * 1e4) / 1e4;

/** never exported, whatever the browser's table says */
const LEFT_OUT = {
  landmark_empire_state: 'its mesh and material names (BuildingMesh-00000, BuildingMat-00041 ...) are those of a tool that captures Google Maps 3D: the CC BY label is not the author\'s to give. The tiles hold our own Empire State Building',
};
/** real companies' signs painted into a texture: areas filled with their own mean colour. [x0, y0, x1, y1] as shares of the picture */
const SIGNS = {
  landmark_shinjuku_tower: [[0, 0.898, 0.094, 1], [0.082, 0.912, 0.258, 1], [0.29, 0.83, 0.396, 0.904], [0.308, 0.896, 0.628, 0.922], [0.484, 0.752, 0.752, 0.765], [0.668, 0.854, 0.81, 0.9]],
};
/** surfaces whose author left the factors at glTF's default (bare, mirror-like metal): [metalness, roughness] */
const LOOK = { landmark_eiffel_tower: [0, 0.55] };                       // painted iron
/** the table and the depth of the foundation, from the browser's source */
export function browserLandmarks() {
  const src = fs.readFileSync(path.join(ROOT, 'web/src/scene/nyc/cityLandmarks.ts'), 'utf8');
  const table = /const CITY_LANDMARKS[^=]*= (\{[\s\S]*?\n\});/.exec(src), sunk = /wrap\.position\.set\(spec\.x, groundY - ([\d.]+), -spec\.y\)/.exec(src), turn = /wrap\.rotation\.y = spec\.yaw \?\? 0;/.test(src), size = /spec\.heightM \/ sz\.y/.test(src);
  if (!table || !sunk || !turn || !size) throw new Error('cityLandmarks.ts places its models in another way now: bring export_landmarks_for_ue.mjs up to date');
  return { cities: JSON.parse(JSON.stringify(vm.runInNewContext(`(${table[1]})`))), sunk: Number(sunk[1]) };
}

// ---- textures: KTX2 -> PNG --------------------------------------------------------------------------------------------------------
let basis = null;
async function loadBasis() {
  if (basis) return basis;
  const make = new Function(`${fs.readFileSync(path.join(BASIS_DIR, 'basis_transcoder.js'), 'utf8')};return BASIS;`)();
  basis = await make({ wasmBinary: fs.readFileSync(path.join(BASIS_DIR, 'basis_transcoder.wasm')) });
  basis.initializeBasis();
  return basis;
}
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function png(rgba, w, h) {
  const k = 3, raw = Buffer.alloc((w * k + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * k + 1); raw[o] = 2;                               // each row stored as the difference to the one above
    for (let x = 0; x < w; x++) for (let c = 0; c < k; c++) raw[o + 1 + x * k + c] = rgba[(y * w + x) * 4 + c] - (y ? rgba[((y - 1) * w + x) * 4 + c] : 0);
  }
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
    let crc = 0xffffffff; for (let i = 4; i < 8 + data.length; i++) crc = CRC[(crc ^ b[i]) & 255] ^ (crc >>> 8);
    b.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length); return b;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
/** PNG of up to 8 bits without interlacing: grey, colour, palette, with or without alpha */
function decodePng(buf) {
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), kind = buf[25], data = []; let palette = null, o = 8;
  const bits = buf[24]; if (bits > 8 || buf[28]) throw new Error('unsupported PNG');
  while (o < buf.length) { const n = buf.readUInt32BE(o), t = buf.toString('latin1', o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + n); if (t === 'IDAT') data.push(d); if (t === 'PLTE') palette = d; o += 12 + n; }
  const k = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[kind], raw = zlib.inflateSync(Buffer.concat(data)), row = Math.ceil((w * k * bits) / 8), left = Math.max(1, (k * bits) >> 3), px8 = new Uint8Array(row * h), px = new Uint8Array(w * h * k), rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let i = 0; i < row; i++) {
    const at = y * row + i, a = i >= left ? px8[at - left] : 0, b = y ? px8[at - row] : 0, c = i >= left && y ? px8[at - row - left] : 0, q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
    px8[at] = raw[y * (row + 1) + 1 + i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][raw[y * (row + 1)]];
  }
  const full = kind === 3 ? 1 : 255 / (2 ** bits - 1);                    // palette numbers stay as they are
  for (let y = 0; y < h; y++) for (let i = 0; i < w * k; i++) { const bit = i * bits; px[y * w * k + i] = ((px8[y * row + (bit >> 3)] >> (8 - bits - (bit % 8))) & (2 ** bits - 1)) * full; }
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 4; c++) rgba[i * 4 + c] = c === 3 ? (k === 4 ? px[i * 4 + 3] : k === 2 ? px[i * 2 + 1] : 255) : kind === 3 ? palette[px[i] * 3 + c] : px[i * k + (k > 2 ? c : 0)];
  return { rgba, w, h };
}
function blank({ rgba, w, h }, areas) {
  for (const [x0, y0, x1, y1] of areas) {
    const X0 = Math.floor(x0 * w), X1 = Math.ceil(x1 * w), Y0 = Math.floor(y0 * h), Y1 = Math.ceil(y1 * h), sum = [0, 0, 0], each = (f) => { for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) f((y * w + x) * 4); };
    each((i) => { for (let c = 0; c < 3; c++) sum[c] += rgba[i + c]; });
    each((i) => { for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(sum[c] / ((X1 - X0) * (Y1 - Y0))); });
  }
}
async function decodeKtx2(bytes) {
  const B = await loadBasis(), f = new B.KTX2File(new Uint8Array(bytes));
  if (!f.isValid() || !f.startTranscoding()) throw new Error('unreadable KTX2 texture');
  const w = f.getWidth(), h = f.getHeight(), RGBA32 = 13, out = new Uint8Array(f.getImageTranscodedSizeInBytes(0, 0, 0, RGBA32));
  if (!f.transcodeImage(out, 0, 0, 0, RGBA32, 0, -1, -1)) throw new Error('KTX2 texture could not be decoded');
  f.close(); f.delete();
  return { rgba: out, w, h };
}

// ---- one model --------------------------------------------------------------------------------------------------------------------
const READ = { 5120: ['getInt8', 1, 127], 5121: ['getUint8', 1, 255], 5122: ['getInt16', 2, 32767], 5123: ['getUint16', 2, 65535], 5125: ['getUint32', 4, 1], 5126: ['getFloat32', 4, 1] };
const mul = (a, b) => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((q, k) => q + a[k * 4 + (i % 4)] * b[(i >> 2) * 4 + k], 0));   // column-major, as glTF
function matrixOf(node) {
  if (node.matrix) return node.matrix;
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1], [a, b, c] = node.scale ?? [1, 1, 1], t = node.translation ?? [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0, 2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0, 2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, ...t, 1];
}
/** the model of `file`, `height` metres tall, the middle of its foot at the origin, as the browser stands it up -> GLB */
async function convert(file, id, height) {
  const buf = fs.readFileSync(file), n = buf.readUInt32LE(12), j = JSON.parse(buf.subarray(20, 20 + n)), bin = buf.subarray(28 + n);
  const view = (i) => {
    const v = j.bufferViews[i], e = v.extensions?.EXT_meshopt_compression;
    if (!e) return { data: new Uint8Array(bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)), stride: v.byteStride };
    const out = new Uint8Array(e.count * e.byteStride);
    MeshoptDecoder.decodeGltfBuffer(out, e.count, e.byteStride, new Uint8Array(bin.subarray(e.byteOffset ?? 0, (e.byteOffset ?? 0) + e.byteLength)), e.mode, e.filter ?? 'NONE');
    return { data: out, stride: e.byteStride };
  };
  const read = (i) => {
    const a = j.accessors[i], { data, stride } = view(a.bufferView), [get, bytes, max] = READ[a.componentType], k = SIZE[a.type], step = stride || k * bytes, dv = new DataView(data.buffer, data.byteOffset), out = new Float64Array(a.count * k);
    for (let q = 0; q < a.count; q++) for (let c = 0; c < k; c++) { const v = dv[get]((a.byteOffset ?? 0) + q * step + c * bytes, true); out[q * k + c] = a.normalized ? Math.max(-1, v / max) : v; }
    return out;
  };
  const parts = [], lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  const todo = (j.scenes[j.scene ?? 0].nodes ?? []).map((i) => [i, matrixOf({})]);
  while (todo.length) {
    const [ni, up] = todo.pop(), node = j.nodes[ni], M = mul(up, matrixOf(node)); todo.push(...(node.children ?? []).map((i) => [i, M]));
    if (node.mesh === undefined) continue;
    // normals turn with the inverse transpose
    const c3 = (r, q) => M[((r + 1) % 3) + ((q + 1) % 3) * 4] * M[((r + 2) % 3) + ((q + 2) % 3) * 4] - M[((r + 1) % 3) + ((q + 2) % 3) * 4] * M[((r + 2) % 3) + ((q + 1) % 3) * 4], flip = [0, 1, 2].reduce((q, k) => q + M[k] * c3(k, 0), 0) < 0 ? -1 : 1;
    for (const p of j.meshes[node.mesh].primitives) {
      if ((p.mode ?? 4) !== 4) throw new Error(`${id}: not a triangle mesh`);
      const pos = read(p.attributes.POSITION), nor = read(p.attributes.NORMAL), uv = p.attributes.TEXCOORD_0 === undefined ? null : read(p.attributes.TEXCOORD_0), index = Uint32Array.from(read(p.indices));
      for (let i = 0; i < pos.length; i += 3) {
        const [x, y, z] = pos.subarray(i, i + 3), [e, f, g] = nor.subarray(i, i + 3);
        for (let c = 0; c < 3; c++) { const v = M[c] * x + M[4 + c] * y + M[8 + c] * z + M[12 + c]; pos[i + c] = v; lo[c] = Math.min(lo[c], v); hi[c] = Math.max(hi[c], v); nor[i + c] = flip * (c3(c, 0) * e + c3(c, 1) * f + c3(c, 2) * g); }
      }
      for (let i = 0; i < nor.length; i += 3) { const l = Math.hypot(nor[i], nor[i + 1], nor[i + 2]) || 1; for (let c = 0; c < 3; c++) nor[i + c] /= l; }
      // a triangle whose corners look the other way than its winding says is turned round (the models are drawn from both sides, so the browser never shows it)
      for (let q = 0; q < index.length; q += 3) {
        const [a, b, c] = index.subarray(q, q + 3), P = (i, k) => pos[i * 3 + k], u = [0, 1, 2].map((k) => P(b, k) - P(a, k)), w = [0, 1, 2].map((k) => P(c, k) - P(a, k)), N = [0, 1, 2].map((k) => nor[a * 3 + k] + nor[b * 3 + k] + nor[c * 3 + k]);
        if ((u[1] * w[2] - u[2] * w[1]) * N[0] + (u[2] * w[0] - u[0] * w[2]) * N[1] + (u[0] * w[1] - u[1] * w[0]) * N[2] < 0) { index[q + 1] = c; index[q + 2] = b; }
      }
      parts.push({ pos, nor, uv, index, mat: j.materials[p.material], id: p.material });
    }
  }
  // one mesh per material
  const byMat = new Map();
  for (const p of parts) byMat.set(p.id, [...(byMat.get(p.id) ?? []), p]);
  parts.length = 0;
  for (const list of byMat.values()) {
    const join = (k) => { if (!list[0][k]) return null; const o = new Float64Array(list.reduce((q, p) => q + p[k].length, 0)); let at = 0; for (const p of list) { o.set(p[k], at); at += p[k].length; } return o; };
    const index = new Uint32Array(list.reduce((q, p) => q + p.index.length, 0)); let at = 0, base = 0;
    for (const p of list) { for (const i of p.index) index[at++] = i + base; base += p.pos.length / 3; }
    parts.push({ pos: join('pos'), nor: join('nor'), uv: join('uv'), index, mat: list[0].mat });
  }
  const sc = height / (hi[1] - lo[1]), mid = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
  const out = { asset: { version: '2.0', generator: 'export_landmarks_for_ue', extras: j.asset.extras }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: id, mesh: 0 }], meshes: [{ name: id, primitives: [] }], materials: [], textures: [], images: [], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }], accessors: [], bufferViews: [], buffers: [] }, blobs = [];
  let off = 0;
  const blob = (b, extra = {}) => { const pad = (4 - (b.length % 4)) % 4; out.bufferViews.push({ buffer: 0, byteOffset: off, byteLength: b.length, ...extra }); blobs.push(b, Buffer.alloc(pad)); off += b.length + pad; return out.bufferViews.length - 1; };
  const add = (arr, type, target, extra = {}) => { out.accessors.push({ bufferView: blob(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), { target }), componentType: arr instanceof Uint32Array ? 5125 : 5126, count: arr.length / SIZE[type], type, ...extra }); return out.accessors.length - 1; };
  const pixels = new Map(), images = new Map();
  const load = async (i) => { const k = j.textures[i].extensions?.KHR_texture_basisu?.source ?? j.textures[i].source; if (!pixels.has(k)) { const v = view(j.images[k].bufferView); pixels.set(k, j.images[k].mimeType === 'image/ktx2' ? await decodeKtx2(v.data) : j.images[k].mimeType === 'image/png' ? decodePng(Buffer.from(v.data)) : { file: Buffer.from(v.data), type: j.images[k].mimeType }); } return pixels.get(k); };
  const store = (key, name, { rgba, w, h, file: own, type }) => { if (!images.has(key)) { out.images.push({ name, mimeType: type ?? 'image/png', bufferView: blob(own ?? png(rgba, w, h)) }); out.textures.push({ sampler: 0, source: out.images.length - 1 }); images.set(key, out.textures.length - 1); } return { index: images.get(key) }; };
  for (const [q, p] of parts.entries()) {
    const m = p.mat, pbr = m.pbrMetallicRoughness ?? {}, sg = m.extensions?.KHR_materials_pbrSpecularGlossiness, mr = { baseColorFactor: pbr.baseColorFactor ?? sg?.diffuseFactor ?? [1, 1, 1, 1], metallicFactor: pbr.metallicFactor ?? 1, roughnessFactor: pbr.roughnessFactor ?? 1 }, mat = { name: `${id}_${q}`, pbrMetallicRoughness: mr, doubleSided: Boolean(m.doubleSided) };
    const base = pbr.baseColorTexture ?? sg?.diffuseTexture, gloss = sg?.specularGlossinessTexture, first = base ?? m.normalTexture, tf = first?.extensions?.KHR_texture_transform ?? {};
    for (const t of [pbr.metallicRoughnessTexture, m.normalTexture, m.occlusionTexture, gloss]) if (t && JSON.stringify(t.extensions?.KHR_texture_transform ?? {}) !== JSON.stringify(tf)) throw new Error(`${id}: textures with different UV transforms`);
    if (base) { const px = await load(base.index); if (SIGNS[id]) { if (!px.rgba) throw new Error(`${id}: cannot paint over the signs of a JPEG`); blank(px, SIGNS[id]); } mr.baseColorTexture = store(`c${base.index}`, `${id}_BaseColor`, px); }   // (buildings: always opaque)
    if (sg) {                                                            // the older "specular / glossiness" materials: neither three.js nor Unreal reads them; stone and glass are no metals
      mr.metallicFactor = 0; mr.roughnessFactor = 1 - (sg.glossinessFactor ?? 1);
      if (gloss) {
        // gloss is the picture's alpha; without one everything would be equally shiny, and only its bright areas are glass
        const s = await load(gloss.index), rgba = new Uint8Array(s.rgba.length), own = s.rgba.some((v, i) => i % 4 === 3 && v < 250);
        for (let i = 0; i < rgba.length; i += 4) {
          const shine = (own ? s.rgba[i + 3] : Math.min(255, Math.max(...s.rgba.subarray(i, i + 3)) * 1.3)) / 255, dull = own ? 1 - shine * (sg.glossinessFactor ?? 1) : 0.85 + (1 - (sg.glossinessFactor ?? 1) - 0.85) * shine;
          rgba[i] = 255; rgba[i + 1] = Math.round(255 * Math.min(1, Math.max(0.05, dull))); rgba[i + 2] = 0; rgba[i + 3] = 255;
        }
        mr.roughnessFactor = 1; mr.metallicRoughnessTexture = store(`g${gloss.index}`, `${id}_ORM`, { ...s, rgba });
      }
    }
    if (LOOK[id]) [mr.metallicFactor, mr.roughnessFactor] = LOOK[id];
    if (pbr.metallicRoughnessTexture) mr.metallicRoughnessTexture = store(`m${pbr.metallicRoughnessTexture.index}`, `${id}_ORM`, await load(pbr.metallicRoughnessTexture.index));
    if (m.occlusionTexture) mat.occlusionTexture = { ...store(`m${m.occlusionTexture.index}`, `${id}_AO`, await load(m.occlusionTexture.index)), strength: m.occlusionTexture.strength ?? 1 };
    const flat = m.normalTexture && (await load(m.normalTexture.index)).rgba?.every((v, i, px) => Math.abs(v - px[i % 4]) < 3);      // (a normal map of one colour says nothing)
    if (m.normalTexture && !flat) mat.normalTexture = { ...store(`n${m.normalTexture.index}`, `${id}_Normal`, await load(m.normalTexture.index)), scale: m.normalTexture.scale ?? 1 };
    // (an emissive picture without an emissive factor gives no light: glTF's default is 0, the browser shows none)
    if (m.emissiveTexture && (m.emissiveFactor ?? [0, 0, 0]).some((v) => v > 0)) { mat.emissiveFactor = m.emissiveFactor; mat.emissiveTexture = store(`c${m.emissiveTexture.index}`, `${id}_Emissive`, await load(m.emissiveTexture.index)); }
    out.materials.push(mat);
    const P = Float32Array.from(p.pos, (v, i) => (v - mid[i % 3]) * sc), mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; P.forEach((v, i) => { mn[i % 3] = Math.min(mn[i % 3], v); mx[i % 3] = Math.max(mx[i % 3], v); });
    const at = { POSITION: add(P, 'VEC3', 34962, { min: mn, max: mx }), NORMAL: add(Float32Array.from(p.nor), 'VEC3', 34962) };
    if (p.uv) at.TEXCOORD_0 = add(Float32Array.from(p.uv, (v, i) => v * (tf.scale?.[i % 2] ?? 1) + (tf.offset?.[i % 2] ?? 0)), 'VEC2', 34962);
    out.meshes[0].primitives.push({ material: out.materials.length - 1, attributes: at, indices: add(p.index, 'SCALAR', 34963) });
  }
  if (!out.images.length) { delete out.images; delete out.textures; delete out.samplers; }
  out.buffers.push({ byteLength: off });
  let js = Buffer.from(JSON.stringify(out)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 32)]);
  const h = Buffer.alloc(20); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + js.length + off, 8); h.writeUInt32LE(js.length, 12); h.writeUInt32LE(0x4e4f534a, 16);
  const b = Buffer.alloc(8); b.writeUInt32LE(off, 0); b.writeUInt32LE(0x004e4942, 4);
  return { glb: Buffer.concat([h, js, b, ...blobs]), triangles: parts.reduce((s, p) => s + p.index.length / 3, 0), size: [0, 1, 2].map((c) => r1((hi[c] - lo[c]) * sc)) };
}

/** can the browser's own copy be read at all? (a file whose packed parts lie beyond its end never appears in the game) */
function readable(file) {
  const b = fs.readFileSync(file), n = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + n)), size = b.length - 28 - n;
  return j.bufferViews.every((v) => { const e = v.extensions?.EXT_meshopt_compression ?? v; return (e.byteOffset ?? 0) + e.byteLength <= size; });
}

/** highest point of the building tiles within 12 m of (x, y) */
function tileHeight(tiles, x, y) {
  let top = 0; const names = new Set([[-12, -12], [-12, 12], [12, -12], [12, 12]].map(([a, b]) => `${Math.floor((x + a) / 256)}_${Math.floor((y + b) / 256)}.bld.glb`));
  for (const f of names) if (fs.existsSync(path.join(tiles, f))) for (const p of readGlb(path.join(tiles, f))) for (let i = 0; i < p.pos.length; i += 3) if (Math.hypot(p.pos[i] - x, -p.pos[i + 2] - y) < 12) top = Math.max(top, p.pos[i + 1]);
  return r1(top);
}

export async function exportLandmarks(only = [], to = path.join(ROOT, 'ue5/Import/Cities'), raw = path.join(ROOT, 'assets_source/downloads/sketchfab_aaa')) {
  await MeshoptDecoder.ready;
  const { cities, sunk } = browserLandmarks(), shared = path.join(to, '_shared/landmarks'), listFile = path.join(shared, 'index.json'), report = [];
  for (const c of only) if (!cities[c]) console.warn(`[ue landmarks] ${c}: no separate landmark models`);
  fs.mkdirSync(shared, { recursive: true });
  const list = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile)) : { landmarks: {} };
  for (const [city, specs] of Object.entries(cities)) {
    if (only.length && !only.includes(city)) continue;
    const tiles = path.join(cityBase(city), 'tiles'), ground = groundOf(tiles, JSON.parse(fs.readFileSync(path.join(tiles, 'index.json')))), placed = [];
    for (const s of specs) {
      const ledger = path.join(ROOT, 'assets_source/masters/kit', s.id, 'source.json'); if (!fs.existsSync(ledger)) throw new Error(`${s.id}: no licence ledger`);
      if (LEFT_OUT[s.id]) { console.warn(`[ue landmarks] ${s.id} is left out: ${LEFT_OUT[s.id]}`); fs.rmSync(path.join(shared, `${s.id}.glb`), { force: true }); delete list.landmarks[s.id]; continue; }
      const from = JSON.parse(fs.readFileSync(ledger)), web = path.join(ROOT, 'web/public/assets/kit/models', s.id, 'model.glb'), own = path.join(raw, s.id, 'raw.glb'), shown = readable(web);
      const hash = /raw glb sha256=([0-9a-f]+)/.exec(from.notes ?? '')?.[1], original = Boolean(hash) && fs.existsSync(own) && crypto.createHash('sha256').update(fs.readFileSync(own)).digest('hex').startsWith(hash);
      if (!original && !shown) { console.warn(`[ue landmarks] ${s.id}: no original at ${path.relative(ROOT, own)} and the browser's copy is damaged; skipped`); continue; }
      const { glb, triangles, size } = await convert(original ? own : web, s.id, s.heightM);
      fs.writeFileSync(path.join(shared, `${s.id}.glb`), glb);
      list.landmarks[s.id] = { name: s.name, size_m: size, triangles, model: original ? 'original' : 'browser copy', changes: `scaled to ${s.heightM} m, foot at the origin${SIGNS[s.id] ? ', company signs painted over' : ''}${LOOK[s.id] ? ', paint instead of bare metal' : ''}`, title: from.name, author: from.author, licence: from.licence, licence_url: from.licence_url, url: from.url };
      // three.js turns counter-clockwise seen from above, Unreal clockwise
      placed.push({ id: s.id, name: s.name, x: r1(s.x * 100), y: r1(-s.y * 100), z: r1(((ground ? ground(s.x, -s.y) : 0) - sunk) * 100), yaw: r4((-(s.yaw ?? 0) * 180) / Math.PI), height_m: s.heightM, in_browser: shown, tile_height_m: tileHeight(tiles, s.x, s.y) });
      report.push({ city, id: s.id, from: original ? 'original' : 'browser copy', triangles, size, mb: r1(glb.length / 1e6) });
    }
    fs.mkdirSync(path.join(to, city), { recursive: true });
    fs.writeFileSync(path.join(to, city, 'landmarks.json'), JSON.stringify({ city, units: 'cm', axes: 'Unreal: X east, Y south, Z up', meshes: '../_shared/landmarks/<id>.glb', landmarks: placed }, null, 1));
  }
  fs.writeFileSync(listFile, JSON.stringify(list, null, 1));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? undefined : a.splice(i, 2)[1]; }, out = opt('out'), raw = opt('raw');
  for (const r of await exportLandmarks(a, out, raw)) console.log(`[ue landmarks] ${r.city}: ${r.id} (${r.from}), ${r.triangles} triangles, ${r.size.join(' x ')} m, ${r.mb} MB`);
}
