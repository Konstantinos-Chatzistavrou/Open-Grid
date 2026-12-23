#!/usr/bin/env node
// Export the web build's car models as plain glTF that Unreal 5.8's Interchange importer takes, split the way
// AOpenGridCarPawn uses them, with:
//   1. Recursive scene-graph extraction for wheel_FL..RR, caliper_FL..RR, and stock_wing across all 18 cars (including
//      cars whose wheel/caliper/wing nodes sit inside a root wrapper node rather than directly under the scene).
//   2. Standardized UE 5.8 attachment sockets (`SOCKET_Wheel_FL..RR`, `SOCKET_Caliper_FL..RR`, `SOCKET_Wing`,
//      `SOCKET_Splitter`, `SOCKET_Diffuser`, `SOCKET_Skirt_L`, `SOCKET_Skirt_R`, `SOCKET_Exhaust_L`, `SOCKET_Exhaust_R`,
//      `SOCKET_Plate_Rear`) embedded as child nodes of `body.glb` and recorded in `manifest.json` (in metres and UE cm).
//   3. Baked GPU Morph Targets on `body.glb`:
//      - 6 directional crash crumple zones (`crush_front`, `crush_rear`, `crush_left`, `crush_right`, `crush_top`,
//        `crush_hood`) matching `web/src/scene/dents.ts` (with wheel-well arch keep-out masks so tyres never clip),
//      - 2 seamless widebody swell targets (`widebody_street`, `widebody_race`) matching `web/src/scene/parts/widebody.ts`.
//   4. Every part the garage offers for the car (bumpers, bonnets, doors, boot lids, roofs, wings, splitters, diffusers,
//      skirts, canards, tailpipes, tyres), its cabin (dashboards, door cards, cages, dials) and what all cars share (rims,
//      steering wheels, seats, levers, pedals, the driver). They come from the browser game's own code, run in a page
//      without a window (car_page.mjs), so both engines show the same parts. Needs Chrome and `npm install` in web/.
//   A body slot `<material>__<panel>` belongs to a panel a part can replace: hide it when the part goes on.
//
//   cd tools/ue5 && npm install
//   node export_cars_for_ue.mjs                  every car in data/cars/*.visual.json
//   node export_cars_for_ue.mjs kestrel_gt       one car (the .visual.json base name), or several
//   node export_cars_for_ue.mjs --shared         only what all cars share
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, prune, textureCompress, transformPrimitive } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { openCarPage } from './car_page.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const DATA = path.join(REPO, 'data', 'cars');
const OUT = path.join(REPO, 'ue5', 'Import');
const WHEELS = ['FL', 'FR', 'RL', 'RR'];

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const quiet = new Logger(Logger.Verbosity.WARN);

function modelFile(model) {
  return path.join(REPO, 'web', 'public', model.replace(/^res:\/\//, ''));
}

function usesKtx2(file) {
  const b = fs.readFileSync(file);
  const json = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
  return (json.extensionsUsed || []).includes('KHR_texture_basisu');
}

const png = (item, data) => sharp(data.subarray(item.raw[0], item.raw[0] + item.raw[1]), { raw: { width: item.w, height: item.h, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
let page = null;
/** the packed pictures of a model file as PNG, by their number (decoded once by the browser game's own decoder) */
async function carPictures(doc, visual) {
  const out = new Map();
  for (const [i, tex] of doc.getRoot().listTextures().entries()) if (tex.getMimeType() === 'image/ktx2') { const r = await page.run(`ogCar.then((o) => o.modelPicture(${JSON.stringify(visual)}, ${i}))`); out.set(i, await png(r.items[0], r.data)); }
  return out;
}

const smoother = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Compute the world-space bounding box and centroid of a node and its subtree (after dequantize). */
function nodeBounds(targetNode) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const visit = (n) => {
    const mesh = n.getMesh();
    if (mesh) {
      const m = n.getWorldMatrix();
      for (const p of mesh.listPrimitives()) {
        const pos = p.getAttribute('POSITION');
        if (!pos) continue;
        const v = [0, 0, 0];
        for (let i = 0; i < pos.getCount(); i++) {
          pos.getElement(i, v);
          const wx = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12];
          const wy = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13];
          const wz = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14];
          if (wx < min[0]) min[0] = wx;
          if (wy < min[1]) min[1] = wy;
          if (wz < min[2]) min[2] = wz;
          if (wx > max[0]) max[0] = wx;
          if (wy > max[1]) max[1] = wy;
          if (wz > max[2]) max[2] = wz;
        }
      }
    }
    n.listChildren().forEach(visit);
  };
  visit(targetNode);
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [0, 0, 0], center: targetNode.getWorldTranslation(), size: [0, 0, 0] };
  return {
    min,
    max,
    center: [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

/**
 * Walk the entire scene graph and merge primitives from nodes where `includeNode(n, ancestorMatched)` is true into one
 * mesh node. If `recentreTo` ([x,y,z]) is given, translates all merged vertices by `-recentreTo` so the part is centred
 * on its hub/socket origin.
 */
function isolateTree(doc, includeNode, outName, recentreTo = null) {
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  const merged = doc.createMesh(outName);
  const walk = (n, inheritedKeep) => {
    const keepHere = includeNode(n, inheritedKeep);
    const mesh = n.getMesh();
    if (keepHere && mesh) {
      const m = n.getWorldMatrix().slice();
      if (recentreTo) {
        m[12] -= recentreTo[0];
        m[13] -= recentreTo[1];
        m[14] -= recentreTo[2];
      }
      for (const p of mesh.listPrimitives()) {
        const copy = p.clone();
        transformPrimitive(copy, m);
        merged.addPrimitive(copy);
      }
    }
    for (const c of n.listChildren()) walk(c, keepHere);
  };
  for (const c of scene.listChildren()) walk(c, false);
  for (const n of [...scene.listChildren()]) n.dispose();
  const outNode = doc.createNode(outName).setMesh(merged);
  scene.addChild(outNode);
  return { node: outNode, mesh: merged, prims: merged.listPrimitives().length };
}

/**
 * Sample the car's body surface (all body primitives in model space) into the same outline grids as `BodyFit`
 * (`web/src/scene/parts/fit.ts`) so offline-exported UE 5.8 aero/widebody parts hug the exact bumper, sill, fender, and
 * rear deck contours.
 */
function sampleBodyFit(bodyMesh, wheels) {
  const NX = 72, NY = 24, NZ = 180;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const pts = [];
  for (const p of bodyMesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION');
    if (!pos) continue;
    const v = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, v);
      pts.push(v[0], v[1], v[2]);
      for (let k = 0; k < 3; k++) {
        if (v[k] < min[k]) min[k] = v[k];
        if (v[k] > max[k]) max[k] = v[k];
      }
    }
  }
  if (!pts.length) {
    min[0] = -0.95; min[1] = 0; min[2] = -2.2;
    max[0] = 0.95; max[1] = 1.25; max[2] = 2.2;
  }
  const ground = wheels.length ? Math.min(...wheels.map((w) => w.y - w.r)) : min[1];
  const x0 = min[0], dx = Math.max(0.01, (max[0] - min[0]) / NX);
  const y0 = ground, dy = Math.max(0.02, (max[1] - ground) / NY);
  const z0 = min[2], dz = Math.max(0.01, (max[2] - min[2]) / NZ);
  const noseZ = new Float32Array(NX).fill(-Infinity);
  const noseY = new Float32Array(NX).fill(Infinity);
  const tailZ = new Float32Array(NX).fill(Infinity);
  const tailY = new Float32Array(NX).fill(Infinity);
  const sillX = [new Float32Array(NZ).fill(0), new Float32Array(NZ).fill(0)];
  const sillY = [new Float32Array(NZ).fill(Infinity), new Float32Array(NZ).fill(Infinity)];
  const shoulderX = [new Float32Array(NZ).fill(0), new Float32Array(NZ).fill(0)];
  const sideX = [new Float32Array(NY * NZ).fill(0), new Float32Array(NY * NZ).fill(0)];
  const deck = new Float32Array(NX * NZ).fill(-Infinity);

  const col = (x) => Math.min(NX - 1, Math.max(0, Math.floor((x - x0) / dx)));
  const yrow = (y) => Math.min(NY - 1, Math.max(0, Math.floor((y - y0) / dy)));
  const row = (z) => Math.min(NZ - 1, Math.max(0, Math.floor((z - z0) / dz)));
  const low = ground + 0.5;
  const sill = ground + 0.36;
  const wy = wheels.length ? wheels[0].y : ground + 0.34;
  const wr = wheels.length ? wheels[0].r : 0.34;

  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2];
    const c = col(x), r = row(z), yr = yrow(y), s = x >= 0 ? 0 : 1, ax = Math.abs(x);
    if (y > deck[r * NX + c]) deck[r * NX + c] = y;
    if (ax > sideX[s][yr * NZ + r]) sideX[s][yr * NZ + r] = ax;
    if (y < low) { if (z > noseZ[c]) noseZ[c] = z; if (z < tailZ[c]) tailZ[c] = z; }
    if (y < sill && ax > sillX[s][r]) sillX[s][r] = ax;
    if (y > wy && y < wy + wr + 0.3 && ax > shoulderX[s][r]) shoulderX[s][r] = ax;
  }
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2];
    const c = col(x), r = row(z), s = x >= 0 ? 0 : 1;
    if (y >= low) continue;
    if (z > noseZ[c] - 0.3 && y < noseY[c]) noseY[c] = y;
    if (z < tailZ[c] + 0.3 && y < tailY[c]) tailY[c] = y;
    if (y < sill && Math.abs(x) > sillX[s][r] - 0.14 && y < sillY[s][r]) sillY[s][r] = y;
  }
  const heal = (a, k = 1) => {
    const n = a.length;
    let last = NaN;
    for (let i = 0; i < n; i++) { if (Number.isFinite(a[i]) && a[i] !== 0) last = a[i]; else if (Number.isFinite(last)) a[i] = last; }
    last = NaN;
    for (let i = n - 1; i >= 0; i--) { if (Number.isFinite(a[i]) && a[i] !== 0) last = a[i]; else if (Number.isFinite(last)) a[i] = last; }
    const tmp = a.slice();
    for (let i = 0; i < n; i++) {
      let sum = 0, cnt = 0;
      for (let j = Math.max(0, i - k); j <= Math.min(n - 1, i + k); j++) if (Number.isFinite(tmp[j])) { sum += tmp[j]; cnt++; }
      if (cnt) a[i] = sum / cnt;
    }
  };
  for (let s = 0; s < 2; s++) for (let yr = 0; yr < NY; yr++) heal(sideX[s].subarray(yr * NZ, (yr + 1) * NZ), 2);
  for (const a of [noseZ, noseY, tailZ, tailY, ...shoulderX]) heal(a, 1);
  for (const a of [...sillX, ...sillY]) heal(a, 4);

  const sample = (a, t) => {
    const f = Math.min(a.length - 1.001, Math.max(0, t - 0.5)), i = Math.floor(f), k = f - i;
    const v = a[i] * (1 - k) + a[Math.min(a.length - 1, i + 1)] * k;
    return Number.isFinite(v) ? v : 0;
  };
  const halfWidth = Math.max(0.7, Math.max(max[0], -min[0]));
  const deckAt = (x, z, r = 0.06) => {
    let y = -Infinity;
    const c0 = Math.max(0, Math.floor((x - r - x0) / dx)), c1 = Math.min(NX - 1, Math.floor((x + r - x0) / dx));
    const r0 = Math.max(0, Math.floor((z - r - z0) / dz)), r1 = Math.min(NZ - 1, Math.floor((z + r - z0) / dz));
    for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) y = Math.max(y, deck[rr * NX + cc]);
    return Number.isFinite(y) ? y : max[1] * 0.78;
  };
  const wingMount = () => {
    const zt = min[2], maxDeckY = ground + (max[1] - ground) * 0.84;
    let bestZ = zt + 0.22, bestY = -Infinity, bestScore = -Infinity;
    for (let z = zt + 0.14; z <= zt + 0.34; z += 0.025) {
      const yL = deckAt(halfWidth * 0.28, z, 0.05), yR = deckAt(-halfWidth * 0.28, z, 0.05), yC = deckAt(0, z, 0.05);
      const yy = Math.min(yL, yR, Math.max(yC, Math.min(yL, yR)));
      if (!Number.isFinite(yy) || yy > maxDeckY) continue;
      const yFwd = Math.min(deckAt(halfWidth * 0.28, z + 0.08, 0.05), deckAt(-halfWidth * 0.28, z + 0.08, 0.05));
      const score = yy - Math.max(0, yFwd - yy) * 1.4 - (z - (zt + 0.18)) * 0.12;
      if (score > bestScore) { bestScore = score; bestY = yy; bestZ = z; }
    }
    if (!Number.isFinite(bestY)) bestY = Math.min(maxDeckY, ground + (max[1] - ground) * 0.68);
    return { x: 0, y: bestY - 0.012, z: bestZ, span: halfWidth * 1.64 };
  };
  return {
    min, max, ground, halfWidth, wheels,
    nose: (x) => ({ z: sample(noseZ, (x - x0) / dx) || max[2], y: sample(noseY, (x - x0) / dx) || (ground + 0.16) }),
    tail: (x) => ({ z: sample(tailZ, (x - x0) / dx) || min[2], y: sample(tailY, (x - x0) / dx) || (ground + 0.18) }),
    sill: (z, side) => {
      const t = (z - z0) / dz, s = side > 0 ? 0 : 1;
      return { x: sample(sillX[s], t) || (halfWidth * 0.92), y: sample(sillY[s], t) || (ground + 0.13) };
    },
    bodySideAt: (y, z, side) => {
      const s = side > 0 ? 0 : 1;
      const fy = Math.min(NY - 1.001, Math.max(0, (y - y0) / dy - 0.5));
      const iy0 = Math.floor(fy), ky = fy - iy0, iy1 = Math.min(NY - 1, iy0 + 1);
      const tz = (z - z0) / dz;
      const sx0 = sample(sideX[s].subarray(iy0 * NZ, (iy0 + 1) * NZ), tz);
      const sx1 = sample(sideX[s].subarray(iy1 * NZ, (iy1 + 1) * NZ), tz);
      const v = sx0 * (1 - ky) + sx1 * ky;
      return v > 0.25 ? v : (sample(shoulderX[s], tz) || halfWidth * 0.92);
    },
    wingMount: wingMount(),
  };
}

/**
 * Add 6 crash crumple morph targets (`crush_front`, `crush_rear`, `crush_left`, `crush_right`, `crush_top`, `crush_hood`)
 * and 2 seamless widebody morph targets (`widebody_street`, `widebody_race`) to every primitive of `bodyMesh`.
 */
function addBodyMorphTargets(doc, bodyMesh, fit) {
  const buf = doc.getRoot().listBuffers()[0] || doc.createBuffer();
  const zRear = fit.min[2], zFront = fit.max[2], hw = fit.halfWidth, midY = fit.ground + (fit.max[1] - fit.ground) * 0.45;
  const whs = fit.wheels;
  const zAxleF = whs.length ? Math.max(...whs.map((w) => w.z)) : 1.35;
  const zAxleR = whs.length ? Math.min(...whs.map((w) => w.z)) : -1.35;
  const axleY = whs.length ? whs.reduce((a, w) => a + w.y, 0) / whs.length : 0.34;

  const archKeepOut = (x, y, z) => {
    let m = 1.0;
    for (const w of whs) {
      const dx = (x - w.x) / 0.24, dy = (y - w.y) / (w.r + 0.06), dz = (z - w.z) / (w.r + 0.06);
      const ed = Math.hypot(dx, dy, dz);
      m = Math.min(m, smoothstep(0.92, 1.48, ed));
    }
    return m;
  };

  const wbDispX = (x, y, z, wPush, reach, sillFrac) => {
    const s = x >= 0 ? 1 : -1;
    const skin = smoother(hw * 0.62, hw * 0.86, Math.abs(x));
    if (skin <= 0) return 0;
    let acc = 0;
    for (const w of whs) {
      if ((w.x >= 0 ? 1 : -1) !== s) continue;
      const d = Math.hypot(y - w.y, z - w.z), core = w.r + 0.07;
      const arch = 1 - smoother(core, core + reach, d);
      if (arch > 0) {
        const v = arch * (1 - smoother(w.y + w.r + 0.02, w.y + w.r + 0.38, y));
        acc += v ** 6;
      }
    }
    if (sillFrac > 0) {
      const span = smoother(zAxleR - 0.1, zAxleR + 0.85, z) * (1 - smoother(zAxleF - 0.85, zAxleF + 0.1, z));
      const v = sillFrac * span * (1 - smoother(axleY - 0.15, axleY + 0.45, y));
      if (v > 0) acc += v ** 6;
    }
    const shape = acc <= 0 ? 0 : Math.min(1, acc ** (1 / 6));
    return s * wPush * shape * skin;
  };

  const TARGET_DEFS = [
    {
      name: 'crush_front',
      fn: (x, y, z) => {
        const cz = 0.26, L = 0.9 + cz * 1.2;
        const along = Math.min(1, Math.max(0, (zFront - z) / L));
        const s = smoothstep(0, 1, 1 - along) * archKeepOut(x, y, z);
        if (s <= 1e-5) return [0, 0, 0];
        const upper = smoothstep(midY - 0.1, midY + 0.35, y);
        const buckle = Math.sin(along * Math.PI) * (cz * 0.32) * (upper * 1.3 - 0.3) * archKeepOut(x, y, z);
        const wrinkle = Math.sin(z * 17 + y * 9) * (cz * 0.07) * s * (x >= 0 ? 1 : -1);
        return [wrinkle, buckle, -cz * s];
      },
    },
    {
      name: 'crush_rear',
      fn: (x, y, z) => {
        const cz = 0.24, L = 0.9 + cz * 1.2;
        const along = Math.min(1, Math.max(0, (z - zRear) / L));
        const s = smoothstep(0, 1, 1 - along) * archKeepOut(x, y, z);
        if (s <= 1e-5) return [0, 0, 0];
        const upper = smoothstep(midY - 0.1, midY + 0.35, y);
        const buckle = Math.sin(along * Math.PI) * (cz * 0.28) * (upper * 1.3 - 0.3) * archKeepOut(x, y, z);
        const wrinkle = Math.sin(z * 17 + y * 9) * (cz * 0.06) * s * (x >= 0 ? 1 : -1);
        return [wrinkle, buckle, cz * s];
      },
    },
    {
      name: 'crush_left',
      fn: (x, y, z) => {
        if (x <= 0.15) return [0, 0, 0];
        const lat = smoothstep(hw * 0.45, hw, x);
        const lon = smoothstep(zRear + 0.2, zRear + 0.9, z) * (1 - smoothstep(zFront - 0.9, zFront - 0.2, z));
        const s = lat * (0.35 + 0.65 * lon) * archKeepOut(x, y, z);
        return [-0.16 * s, 0.03 * s * Math.sin(z * 9), 0];
      },
    },
    {
      name: 'crush_right',
      fn: (x, y, z) => {
        if (x >= -0.15) return [0, 0, 0];
        const lat = smoothstep(hw * 0.45, hw, -x);
        const lon = smoothstep(zRear + 0.2, zRear + 0.9, z) * (1 - smoothstep(zFront - 0.9, zFront - 0.2, z));
        const s = lat * (0.35 + 0.65 * lon) * archKeepOut(x, y, z);
        return [0.16 * s, 0.03 * s * Math.sin(z * 9), 0];
      },
    },
    {
      name: 'crush_top',
      fn: (x, y, z) => {
        const roofLow = fit.ground + (fit.max[1] - fit.ground) * 0.62;
        const s = smoothstep(roofLow, fit.max[1], y);
        return [0, -0.14 * s, -0.04 * s];
      },
    },
    {
      name: 'crush_hood',
      fn: (x, y, z) => {
        const inHoodZ = smoothstep(0.15, 0.55, z) * (1 - smoothstep(zFront - 0.25, zFront, z));
        const inHoodY = smoothstep(midY - 0.05, midY + 0.25, y) * (1 - smoothstep(midY + 0.45, fit.max[1], y));
        const s = inHoodZ * inHoodY * (1 - smoothstep(hw * 0.65, hw * 0.92, Math.abs(x)));
        const tent = Math.sin(Math.min(1, Math.max(0, (z - 0.2) / Math.max(0.4, zFront - 0.3))) * Math.PI);
        return [0, 0.14 * s * tent, -0.04 * s];
      },
    },
    {
      name: 'widebody_street',
      fn: (x, y, z) => [wbDispX(x, y, z, 0.048, 0.46, 0.0), 0, 0],
    },
    {
      name: 'widebody_race',
      fn: (x, y, z) => [wbDispX(x, y, z, 0.095, 0.60, 0.42), 0, 0],
    },
  ];

  for (const prim of bodyMesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    if (!pos) continue;
    const count = pos.getCount();
    const v = [0, 0, 0];
    for (const def of TARGET_DEFS) {
      const arr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        pos.getElement(i, v);
        const d = def.fn(v[0], v[1], v[2]);
        arr[i * 3] = d[0];
        arr[i * 3 + 1] = d[1];
        arr[i * 3 + 2] = d[2];
      }
      const acc = doc.createAccessor(`${def.name}_POSITION`).setType('VEC3').setArray(arr).setBuffer(buf);
      const target = doc.createPrimitiveTarget(def.name).setAttribute('POSITION', acc);
      prim.addTarget(target);
    }
  }
  return TARGET_DEFS.map((d) => d.name);
}

/** what the generated parts are made of, until ue5_import_cabins.py gives them their real materials: colour, metal, roughness */
const GENERATED = {
  og_paint: ['#c0160f', 0.1, 0.25], og_aero: ['#101215', 0.2, 0.3], og_rim: ['#9aa0aa', 1, 0.2], og_exhaust: ['#e8eaee', 1, 0.05], og_bore: ['#060607', 0.2, 0.9], og_detail: ['#8c1512', 0.3, 0.5], og_black: ['#050506', 0.1, 0.12],
};
const blank = () => new Document().setLogger(quiet);
const RIM_R = 0.24, RIM_W = 0.24;       // the shared rims are built in this size and scaled to the car's wheels
const findKey = (o, k) => { if (!o || typeof o !== 'object') return null; if (k in o) return o[k]; for (const v of Object.values(o)) { const r = findKey(v, k); if (r !== null) return r; } return null; };
const lin = (h) => [1, 3, 5].map((k) => { const c = parseInt(h.slice(k, k + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
/** Unreal makes "_" of most signs in a slot name: the names are made plain here, so that they still match there */
const plainName = (n) => (n || 'unnamed').replace(/[^A-Za-z0-9_]/g, '_');
/**
 * The page's pieces as glTF meshes. `mats`: the source file's materials by name (textures and all); any other slot gets a
 * plain material of that name. A slot `<material>__<panel>` is the same material kept apart, so that the panel can be hidden.
 */
function addMeshes(doc, name, item, data, mats = new Map()) {
  const buf = doc.getRoot().listBuffers()[0] || doc.createBuffer(), mesh = doc.createMesh(name), made = new Map(), F = (r) => new Float32Array(data.buffer.slice(data.byteOffset + r[0], data.byteOffset + r[0] + r[1] * 4));
  const material = (slot) => {
    let m = made.get(slot); if (m) return m; const [base, panel] = slot.split('__'), src = mats.get(base);
    if (src) m = panel || base === 'og_paint' ? src.clone() : src; else { const [c, me, ro] = GENERATED[base] ?? ['#808080', 0, 0.6]; m = doc.createMaterial().setBaseColorFactor([...lin(c), 1]).setMetallicFactor(me).setRoughnessFactor(ro); }
    m.setName(plainName(base) + (panel ? `__${panel}` : '')); made.set(slot, m); return m;
  };
  const list = [...item.meshes].sort((a, b) => b.slot.startsWith('og_paint') - a.slot.startsWith('og_paint'));   // the paint is slot 0
  for (const { slot, attrs, index } of list) {
    const pr = doc.createPrimitive().setMaterial(material(slot)), ix = new Uint32Array(F(index).buffer);
    pr.setIndices(doc.createAccessor().setType('SCALAR').setArray(ix).setBuffer(buf));
    if (slot === 'driver_helmet') { const p = F(attrs.position), n = p.length / 3, uv = (f) => doc.createAccessor().setType('VEC2').setArray(Float32Array.from({ length: n * 2 }, (_, i) => f(Math.floor(i / 2) * 3, i % 2))).setBuffer(buf);      // the helmet's designs are drawn by place: x, y, z of the head's own frame travel as UVs
      pr.setAttribute('TEXCOORD_1', uv((i, k) => p[i + k])).setAttribute('TEXCOORD_2', uv((i, k) => (k ? 0 : p[i + 2]))); }
    const T = { position: 'POSITION', normal: 'NORMAL', uv: 'TEXCOORD_0', uv1: 'TEXCOORD_1', uv2: 'TEXCOORD_2', uv3: 'TEXCOORD_3', color: 'COLOR_0' };
    for (const [k, r] of Object.entries(attrs)) { const a = F(r); if (k === 'uv' && /^gauge_(face|pod)|^cabin_mirror/.test(slot)) for (let i = 1; i < a.length; i += 2) a[i] = 1 - a[i];   // pictures drawn from the top: v runs down
      pr.setAttribute(T[k], doc.createAccessor().setType(['', 'SCALAR', 'VEC2', 'VEC3', 'VEC4'][r[2]]).setArray(a).setBuffer(buf)); }
    mesh.addPrimitive(pr);
  }
  return mesh;
}
/** the page's piece `item` in place of everything `doc` drew; its materials stay (`paint`: the one the player colours) */
function fromPage(doc, name, item, data, paint) {
  const root = doc.getRoot(), mats = new Map(root.listMaterials().map((m) => [m.getName(), m])), scene = root.getDefaultScene() || root.listScenes()[0] || doc.createScene();
  if (paint && mats.has(paint)) mats.set('og_paint', mats.get(paint)); for (const x of [...root.listSkins(), ...root.listAnimations(), ...root.listNodes(), ...root.listMeshes()]) x.dispose(); root.setDefaultScene(scene);
  const mesh = addMeshes(doc, name, item, data, mats), node = doc.createNode(name).setMesh(mesh); scene.addChild(node); return { node, mesh, prims: mesh.listPrimitives().length };
}
/** the corrections the browser makes to a cabin that came as flat or wrong colours (cockpit/stock.ts) */
function dressMaterials(doc, looks) {
  for (const m of doc.getRoot().listMaterials()) { const l = looks.get(m.getName()); if (!l) continue; if (l.plain) m.setBaseColorTexture(null).setNormalTexture(null).setMetallicRoughnessTexture(null); if (l.color) m.setBaseColorFactor([...lin(l.color), 1]); if (l.is !== 'as is') m.setMetallicFactor(0); }
}
/** cabin.json: the page's measurements in Unreal's axes, for UOpenGridCabinComponent */
function cabinForUnreal(c) {
  const at = (p) => (p ? pose(p) : null), frame = (n) => { if (!n) return null; const [x, y, z] = n.n, l = Math.hypot(x, y, z), Z = [x / l, y / l, z / l], h = Math.hypot(Z[2], Z[0]), X = [Z[2] / h, 0, -Z[0] / h], Y = [Z[1] * X[2] - Z[2] * X[1], Z[2] * X[0] - Z[0] * X[2], Z[0] * X[1] - Z[1] * X[0]]; return pose([...X, 0, ...Y, 0, ...Z, 0, ...n.c, 1]); };
  const styles = Object.fromEntries(Object.entries(c.styles).map(([k, s]) => [k, { built: !!s.built, ...Object.fromEntries(['cluster', 'shifter', 'pedals', 'mirror', 'hanger', 'toy'].map((n) => [n, at(s[n])])), pods: s.pods.map(at), nav: frame(s.nav) }]));
  return { units: 'cm, degrees; X forward, Y right, Z up', built: c.built, factory: c.factory, eye: pt(c.eye), floor_cm: c.floor * 100, roof_cm: c.roof * 100, hips: c.hips.map(pt), column: at(c.column), cluster_cm: [c.cluster.w * 100, c.cluster.h * 100], styles, looks: c.looks ?? null, gauges: c.gauges, stars: c.stars ? Array.from({ length: c.stars.length / 3 }, (_, i) => pt(c.stars.slice(i * 3, i * 3 + 3))) : [],
    driver: { root: at(c.driver.root), body: at(c.driver.body), head: at(c.driver.head), limbs: c.driver.limbs.map((l) => ({ side: l.side, S: pt(l.S), E: pt(l.E), W: pt(l.W), off: pt(l.off) })) } };
}
/**
 * Unreal reads glTF (x, y, z) as (x, z, y): a nose on +z would end on Unreal's +Y. Everything of a car is turned a quarter
 * about its height here, (x, y, z) -> (z, y, -x), so that it arrives nose on +X, left on -Y, with no rotation to set.
 */
function turnForUnreal(doc) {
  const seen = new Set(), turn = (a) => { if (!a || seen.has(a)) return; seen.add(a); const v = []; for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); const x = v[0]; v[0] = v[2]; v[2] = -x; a.setElement(i, v); } };
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) { p.setAttribute('TANGENT', null); for (const t of [p, ...p.listTargets()]) for (const k of ['POSITION', 'NORMAL']) turn(t.getAttribute(k)); }
  for (const n of doc.getRoot().listNodes()) { const [x, y, z] = n.getTranslation(); n.setTranslation([z, y, -x]); }
}
/** a point and a placement (three's column matrix) in Unreal's axes and centimetres */
const pt = ([x, y, z]) => [z * 100, -x * 100, y * 100].map((v) => +v.toFixed(3));
function pose(m) {
  const s = Math.hypot(m[0], m[1], m[2]), col = (k, g) => { const a = [m[k * 4] / s, m[k * 4 + 1] / s, m[k * 4 + 2] / s]; return [a[2] * g, -a[0] * g, a[1] * g]; }, X = col(2, 1), Y = col(0, -1), Z = col(1, 1);
  const t = X[0] + Y[1] + Z[2]; let q; if (t > 0) { const w = Math.sqrt(t + 1) * 2; q = [(Y[2] - Z[1]) / w, (Z[0] - X[2]) / w, (X[1] - Y[0]) / w, w / 4]; }
  else if (X[0] > Y[1] && X[0] > Z[2]) { const w = Math.sqrt(1 + X[0] - Y[1] - Z[2]) * 2; q = [w / 4, (Y[0] + X[1]) / w, (Z[0] + X[2]) / w, (Y[2] - Z[1]) / w]; }
  else if (Y[1] > Z[2]) { const w = Math.sqrt(1 + Y[1] - X[0] - Z[2]) * 2; q = [(Y[0] + X[1]) / w, w / 4, (Z[1] + Y[2]) / w, (Z[0] - X[2]) / w]; }
  else { const w = Math.sqrt(1 + Z[2] - X[0] - Y[1]) * 2; q = [(Z[0] + X[2]) / w, (Z[1] + Y[2]) / w, w / 4, (X[1] - Y[0]) / w]; }
  return { p: pt([m[12], m[13], m[14]]), q: q.map((v) => +v.toFixed(6)), s: +s.toFixed(5) };
}
/** the cabin's own trim gets its leather, cloth and plastic from the shared scans: laid on in metres along each face, as in the browser (cockpit/stock.ts) */
function addScanUV(mesh, looks) {
  for (const p of mesh.listPrimitives()) {
    const look = looks.get(p.getMaterial().getName()); if (!look || look.is === 'as is') continue; const ix = p.getIndices(), n = ix.getCount(), old = new Map(p.listSemantics().map((k) => [k, p.getAttribute(k)])), buf = ix.getBuffer(), v = [], uv = new Float32Array(n * 2), P = old.get('POSITION'), N = old.get('NORMAL');
    for (const [k, a] of old) { const w = a.getElementSize(), o = new Float32Array(n * w); for (let i = 0; i < n; i++) { a.getElement(ix.getScalar(i), v); for (let j = 0; j < w; j++) o[i * w + j] = v[j]; } old.set(k, p.getAttribute(k).clone().setArray(o)); }
    for (let i = 0; i < n; i += 3) { const s = [0, 0, 0]; for (let j = 0; j < 3; j++) { N.getElement(ix.getScalar(i + j), v); for (let k = 0; k < 3; k++) s[k] += Math.abs(v[k]); } for (let j = i; j < i + 3; j++) { P.getElement(ix.getScalar(j), v); const [a, b] = s[0] > s[1] && s[0] > s[2] ? [v[2], v[1]] : s[1] > s[2] ? [v[0], v[2]] : [v[0], v[1]]; uv[j * 2] = a; uv[j * 2 + 1] = b; } }
    for (const [k, a] of old) if (!/^TEXCOORD_[1-9]/.test(k)) p.setAttribute(k, a); else p.setAttribute(k, null);
    if (!old.has('TEXCOORD_0')) p.setAttribute('TEXCOORD_0', p.getAttribute('POSITION').clone().setType('VEC2').setArray(new Float32Array(n * 2)));
    p.setAttribute('TEXCOORD_1', p.getAttribute('TEXCOORD_0').clone().setArray(uv).setBuffer(buf)); p.setIndices(ix.clone().setArray(Uint32Array.from({ length: n }, (_, i) => i)));
    p.getMaterial().setOcclusionTexture(null);       // its coordinates made way; the cabin has its own shade
  }
}

async function exportCar(id) {
  const visual = JSON.parse(fs.readFileSync(path.join(DATA, `${id}.visual.json`), 'utf8'));
  const src = modelFile(visual.model);
  if (!fs.existsSync(src)) return { id, error: `model not found: ${src}` };
  const note = usesKtx2(src) ? 'KTX2 textures decoded to PNG' : null, spec = JSON.parse(fs.readFileSync(path.join(DATA, `${id}.json`), 'utf8')), redline = findKey(spec, 'redline_rpm') ?? 7500;

  const nodes = visual.wheel_nodes || {};
  const wheelNames = WHEELS.map((w) => nodes[w.toLowerCase()] || `wheel_${w}`);
  const caliperNames = WHEELS.map((w) => `caliper_${w}`);
  const wingName = 'wing';
  const outDir = path.join(OUT, id);
  fs.mkdirSync(outDir, { recursive: true });
  const manifest = {
    car: visual.name,
    source: path.relative(REPO, src),
    notes: [note].filter(Boolean),
    files: {},
    hubs_m: {},
    sockets_m: {},
    sockets_ue_cm: {},
    morph_targets: [],
  };

  // Probe the full scene graph (not just direct scene children) after dequantize so nested wheel/caliper/wing nodes are found.
  const probe = await io.read(src);
  probe.setLogger(quiet);
  await probe.transform(dequantize());
  const pictures = await carPictures(probe, visual), readSource = async () => { const d = await io.read(src); d.setLogger(quiet); for (const [i, b] of pictures) d.getRoot().listTextures()[i].setImage(b).setMimeType('image/png'); await d.transform(dequantize()); return d; };
  const built = await page.run(`ogCar.then((o) => o.exportCar(${JSON.stringify(id)}, ${JSON.stringify(visual)}, ${redline}))`), pieces = new Map(built.items.map((i) => [i.file, i])), info = built.info;
  const allNodes = new Map();
  for (const n of probe.getRoot().listNodes()) if (n.getName()) allNodes.set(n.getName(), n);

  const movingNames = new Set([...wheelNames, ...caliperNames].filter((n) => allNodes.has(n)));
  const hasStockWing = allNodes.has(wingName);
  const excludeFromBody = new Set([...movingNames, ...(hasStockWing ? [wingName] : [])]);

  const wheelFit = [];
  for (let i = 0; i < 4; i++) {
    const wn = allNodes.get(wheelNames[i]);
    if (wn) {
      const wb = nodeBounds(wn);
      const r = Math.max(0.28, (wb.size[1] + wb.size[2]) * 0.25);
      manifest.hubs_m[`wheel_${WHEELS[i]}`] = wb.center.map((v) => +v.toFixed(4));
      wheelFit.push({ x: wb.center[0], y: wb.center[1], z: wb.center[2], r });
    }
    const cn = allNodes.get(caliperNames[i]);
    if (cn) {
      const cb = nodeBounds(cn);
      manifest.hubs_m[`caliper_${WHEELS[i]}`] = cb.center.map((v) => +v.toFixed(4));
    }
  }

  let fit = null;
  const finalizeAndWrite = async (doc, outName, addExtras = null) => {
    await doc.transform(
      textureCompress({ encoder: sharp, targetFormat: 'png', slots: /.*/ }),
      prune({ keepAttributes: true }),
    );
    if (addExtras) addExtras(doc);
    turnForUnreal(doc);
    for (const ext of doc.getRoot().listExtensionsUsed()) {
      if (['EXT_meshopt_compression', 'KHR_mesh_quantization', 'EXT_texture_webp', 'KHR_texture_basisu'].includes(ext.extensionName)) ext.dispose();
    }
    const out = path.join(outDir, `${outName}.glb`); fs.mkdirSync(path.dirname(out), { recursive: true });
    await io.write(out, doc);
    return fs.statSync(out).size;
  };

  // 1. Export body.glb (with 6 crash morph targets, 2 widebody morph targets, and SOCKET_* child nodes)
  {
    const doc = await readSource(), { node: bodyNode, mesh: bodyMesh, prims } = fromPage(doc, 'body', pieces.get('body'), built.data, info.paint);
    fit = sampleBodyFit(bodyMesh, wheelFit);
    const wm = fit.wingMount;
    const noseMid = fit.nose(0), tailMid = fit.tail(0);
    const sillL = fit.sill(0, 1), sillR = fit.sill(0, -1);
    const sockets = {
      SOCKET_Wheel_FL: manifest.hubs_m.wheel_FL || [fit.halfWidth * 0.82, 0.34, 1.38],
      SOCKET_Wheel_FR: manifest.hubs_m.wheel_FR || [-fit.halfWidth * 0.82, 0.34, 1.38],
      SOCKET_Wheel_RL: manifest.hubs_m.wheel_RL || [fit.halfWidth * 0.82, 0.34, -1.38],
      SOCKET_Wheel_RR: manifest.hubs_m.wheel_RR || [-fit.halfWidth * 0.82, 0.34, -1.38],
      SOCKET_Caliper_FL: manifest.hubs_m.caliper_FL || manifest.hubs_m.wheel_FL || [fit.halfWidth * 0.82, 0.34, 1.38],
      SOCKET_Caliper_FR: manifest.hubs_m.caliper_FR || manifest.hubs_m.wheel_FR || [-fit.halfWidth * 0.82, 0.34, 1.38],
      SOCKET_Caliper_RL: manifest.hubs_m.caliper_RL || manifest.hubs_m.wheel_RL || [fit.halfWidth * 0.82, 0.34, -1.38],
      SOCKET_Caliper_RR: manifest.hubs_m.caliper_RR || manifest.hubs_m.wheel_RR || [-fit.halfWidth * 0.82, 0.34, -1.38],
      SOCKET_Wing: [wm.x, wm.y, wm.z],
      SOCKET_Splitter: [0, Math.min(noseMid.y, fit.ground + 0.16), noseMid.z],
      SOCKET_Diffuser: [0, Math.min(tailMid.y, fit.ground + 0.18), tailMid.z],
      SOCKET_Skirt_L: [sillL.x, Math.min(sillL.y, fit.ground + 0.15), 0],
      SOCKET_Skirt_R: [-sillR.x, Math.min(sillR.y, fit.ground + 0.15), 0],
      SOCKET_Exhaust_L: [fit.halfWidth * 0.42, Math.min(tailMid.y + 0.04, fit.ground + 0.22), tailMid.z - 0.02],
      SOCKET_Exhaust_R: [-fit.halfWidth * 0.42, Math.min(tailMid.y + 0.04, fit.ground + 0.22), tailMid.z - 0.02],
      SOCKET_Plate_Rear: [0, fit.ground + (fit.max[1] - fit.ground) * 0.38, tailMid.z - 0.015],
    };
    for (const [sName, pos] of Object.entries(sockets)) {
      const p = pos.map((v) => +v.toFixed(4));
      manifest.sockets_m[sName] = p;
      // glTF (+Z forward, +X left, +Y up, m) -> UE 5.8 (+X forward, +Y right, +Z up, cm)
      manifest.sockets_ue_cm[sName] = [+(p[2] * 100).toFixed(2), +(-p[0] * 100).toFixed(2), +(p[1] * 100).toFixed(2)];
    }
    const bytes = await finalizeAndWrite(doc, 'body', (d) => {
      manifest.morph_targets = addBodyMorphTargets(d, bodyMesh, fit);
      for (const [sName, pos] of Object.entries(manifest.sockets_m)) {
        bodyNode.addChild(d.createNode(sName).setTranslation(pos));
      }
    });
    manifest.files.body = { primitives: prims, bytes };
  }

  // 2. Export wheel_FL..RR.glb and caliper_FL..RR.glb centred on their hubs
  for (let i = 0; i < 4; i++) {
    for (const [prefix, targetName] of [['wheel', wheelNames[i]], ['caliper', caliperNames[i]]]) {
      if (!movingNames.has(targetName)) continue;
      const outKey = `${prefix}_${WHEELS[i]}`;
      const hub = manifest.hubs_m[outKey] || manifest.hubs_m[`wheel_${WHEELS[i]}`] || [0, 0, 0];
      const doc = await readSource();
      const { prims } = isolateTree(
        doc,
        (n) => {
          let p = n;
          while (p) { if (p.getName() === targetName) return true; p = p.getParentNode(); }
          return false;
        },
        outKey,
        hub,
      );
      if (prims > 0) {
        const bytes = await finalizeAndWrite(doc, outKey);
        manifest.files[outKey] = { primitives: prims, bytes };
      }
    }
  }

  // 3. Export stock_wing.glb (if present, recentred to SOCKET_Wing so UE 5.8 can toggle/replace it cleanly)
  if (hasStockWing) {
    const doc = await readSource();
    const { prims } = isolateTree(
      doc,
      (n) => {
        let p = n;
        while (p) { if (p.getName() === wingName) return true; p = p.getParentNode(); }
        return false;
      },
      'stock_wing',
      manifest.sockets_m.SOCKET_Wing,
    );
    if (prims > 0) {
      const bytes = await finalizeAndWrite(doc, 'stock_wing');
      manifest.files.stock_wing = { primitives: prims, bytes };
    }
  }

  // 4. Every part the garage offers for this car, and the pieces of its cabin (car_page_script.js)
  for (const d of ['parts', 'cabin']) fs.rmSync(path.join(outDir, d), { recursive: true, force: true });      // an earlier export of this car
  const looks = new Map(Object.entries(info.cabin?.looks ?? {}).map(([k, v]) => [plainName(k), v])), wing = manifest.sockets_m.SOCKET_Wing, wings = new Set(info.parts.wing ?? []);
  for (const [file, item] of pieces) {
    if (file === 'body') continue; fs.mkdirSync(path.join(outDir, path.dirname(file)), { recursive: true });
    if (item.png) { fs.writeFileSync(path.join(outDir, `${file}.png`), built.data.subarray(item.png[0], item.png[0] + item.png[1])); continue; }
    // a part made from the car's own panels names their materials; only the body and the factory cabin carry the pictures
    const own = file.startsWith('cabin/stock_') && item.meshes.some((m) => !m.slot.startsWith('cabin_')), doc = own ? await readSource() : blank(), { node, mesh, prims } = fromPage(doc, path.basename(file), item, built.data, own ? info.paint : null);
    if (/^cabin\/stock_(dash|seats)$/.test(file)) { dressMaterials(doc, looks); addScanUV(mesh, looks); }
    if (wings.has(path.basename(file)) && file.startsWith('parts/')) node.setTranslation(wing.map((v) => -v));       // a wing hangs on its socket
    manifest.files[file] = { primitives: prims, bytes: await finalizeAndWrite(doc, file) };
  }
  manifest.parts = info.parts; manifest.panels = [...new Set(pieces.get('body').meshes.map((m) => m.slot.split('__')[1]).filter(Boolean))]; manifest.notes.push(...new Set(info.warn));
  manifest.wheel_slots = Object.fromEntries(Object.entries(info.wheel_slots).map(([k, v]) => [k, v.map(plainName)]));
  manifest.rims = info.rims.map((r) => ({ offset_cm: +(-r.x * 100).toFixed(2), scale: [r.r / RIM_R, r.w / RIM_W, r.r / RIM_R].map((v) => +v.toFixed(4)) }));
  for (let i = 0; i < 4; i++) { const a = manifest.hubs_m[`wheel_${WHEELS[i]}`], b = info.hubs[i]; if (a && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 0.02) manifest.notes.push(`wheel ${WHEELS[i]}: hub ${a.map((v) => v.toFixed(3))} here, ${b.map((v) => v.toFixed(3))} in the game`); }
  fs.writeFileSync(path.join(outDir, 'fit.json'), JSON.stringify({ parts: manifest.parts, panels: manifest.panels, wheel_slots: manifest.wheel_slots, rims: manifest.rims }, null, 1));       // what UOpenGridCustomizationComponent needs to put parts on this car
  if (info.cabin) fs.writeFileSync(path.join(outDir, 'cabin.json'), JSON.stringify(cabinForUnreal(info.cabin), null, 1));

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { id, files: Object.keys(manifest.files).length, morphs: manifest.morph_targets.length, notes: manifest.notes };
}

/** ue5/Import/_shared/cabin and /rims: what every car can wear, built once */
async function exportShared() {
  const visual = JSON.parse(fs.readFileSync(path.join(DATA, 'vela_gt.visual.json'), 'utf8')), r = await page.run(`ogCar.then((o) => o.exportShared(${JSON.stringify(visual)}))`), out = path.join(OUT, '_shared'), i = r.info;
  for (const d of ['cabin', 'rims', 'driver']) { fs.rmSync(path.join(out, d), { recursive: true, force: true }); fs.mkdirSync(path.join(out, d), { recursive: true }); }
  const write = async (doc, file) => { turnForUnreal(doc); await io.write(path.join(out, `${file}.glb`), doc); };
  for (const item of r.items) {
    if (item.png) fs.writeFileSync(path.join(out, `${item.file}.png`), r.data.subarray(item.png[0], item.png[0] + item.png[1])); else if (item.raw) fs.writeFileSync(path.join(out, `${item.file}.png`), await png(item, r.data));
    else { const doc = blank(); fromPage(doc, path.basename(item.file), item, r.data, null); await write(doc, item.file); }
  }
  // the arms keep their bones
  const doc = await io.read(path.join(REPO, 'web', 'public', 'assets', 'kit', 'models', 'driver', 'model.glb')); doc.setLogger(quiet); await doc.transform(dequantize()); const root = doc.getRoot(), scene = root.getDefaultScene() || root.listScenes()[0], rig = root.listNodes().find((n) => n.getName() === 'arm_rig'), arms = root.listNodes().find((n) => n.getSkin());
  const keep = new Set([arms]); rig.traverse((n) => keep.add(n)); for (const n of root.listNodes()) if (!keep.has(n)) n.dispose();
  const turn = doc.createNode('driver_arms').setRotation([0, Math.SQRT1_2, 0, Math.SQRT1_2]); for (const n of [...scene.listChildren()]) { scene.removeChild(n); turn.addChild(n); } scene.addChild(turn); await doc.transform(prune({ keepAttributes: true }));      // the quarter turn of turnForUnreal, on the rig as a whole
  for (const ext of root.listExtensionsUsed()) ext.dispose(); await io.write(path.join(out, 'driver', 'arms.glb'), doc);
  const v3 = (a) => (a ? pt(a) : null), lib = { units: 'cm; X forward, Y right, Z up', rims: i.rims, rim_size_m: [RIM_R, RIM_W], wheels: Object.fromEntries(Object.entries(i.wheels).map(([k, w]) => [k, { r: w.r * 100, grips: w.grips.map(pt), screen_cm: w.screen?.map((v) => v * 100) ?? null, fixed_hands: w.fixed_hands }])), seats: i.seats,
    shifters: Object.fromEntries(Object.entries(i.shifters).map(([k, s]) => [k, { ...s, stick: v3(s.stick), brake: v3(s.brake) }])), pedals: Object.fromEntries(Object.entries(i.pedals).map(([k, p]) => [k, Object.fromEntries(Object.entries(p).map(([n, a]) => [n, v3(a)]))])), hangers: i.hangers, toys: Object.fromEntries(Object.entries(i.toys).map(([k, t]) => [k, { head: v3(t.head) }])), belts: i.belts, patterns: i.patterns, defaults: i.options.defaults, rules: i.options.rules, driver: i.driver };
  fs.writeFileSync(path.join(out, 'cabin', 'library.json'), JSON.stringify(lib, null, 1)); return r.items.length + 1;
}

const args = process.argv.slice(2), only = args.filter((a) => !a.startsWith('--')), sharedOnly = args.includes('--shared');
const ids = fs.readdirSync(DATA).filter((f) => f.endsWith('.visual.json')).map((f) => f.replace('.visual.json', '')).filter((id) => !only.length || only.includes(id));
for (const id of only) if (!ids.includes(id)) { console.error(`no car "${id}" in data/cars`); process.exit(2); }
let failed = 0; page = await openCarPage();
try {
  if (sharedOnly || !only.length || !fs.existsSync(path.join(OUT, '_shared', 'cabin', 'library.json'))) console.log(`✓ shared: ${await exportShared()} rims, wheels, seats, levers, pedals and driver pieces -> ue5/Import/_shared/`);
  if (!sharedOnly) for (const id of ids) {
    try {
      const r = await exportCar(id); if (r.error) { failed++; console.log(`✗ ${id}: ${r.error}`); } else console.log(`✓ ${id}: ${r.files} glTFs (${r.morphs} morph targets, 16 sockets) -> ue5/Import/${id}/${r.notes.length ? '  (' + r.notes.join('; ') + ')' : ''}`);
    } catch (e) { failed++; console.log(`✗ ${id}: ${process.env.OG_DEBUG ? e.stack : e.message}`); }
  }
} finally { page.close(); }
process.exit(failed ? 1 : 0);
