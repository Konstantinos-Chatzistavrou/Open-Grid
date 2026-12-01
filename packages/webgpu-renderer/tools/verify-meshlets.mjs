#!/usr/bin/env node
/**
 * verify-meshlets.mjs — end-to-end verification of the `.ogmesh` packer.
 *
 *   node tools/verify-meshlets.mjs
 *
 * Packs two assets through the real CLI (`tools/pack-meshlets.mjs`) into /tmp/ogmesh-test/:
 *   1. a synthetic high-poly mesh written on the fly (subdivided sphere with normals + UVs under a
 *      non-uniform node transform, plus a no-NORMAL/no-UV cube to exercise the fallback paths), and
 *   2. one real .glb found inside Open-Grid's `web/` folder (read-only — nothing there is written).
 *
 * Then it re-parses both `.ogmesh` files with the zero-dependency browser parser and checks:
 *   - every source triangle appears exactly once, with vertex positions matching within 1e-5
 *   - meshlet vertex/triangle counts stay inside 64 / 124
 *   - every meshlet's triangleByteOffset is 4-byte aligned
 *   - every local triangle index is < vertexCount, every meshletVertices entry is < global vertexCount
 *   - every vertex of a meshlet lies inside its boundsSphere (radius + 1e-4)
 *
 * Exits non-zero on the first failed asset. Requires Node >= 22.6 (type stripping).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import {
  MESHLET_DESC_STRIDE,
  MESH_VERTEX_STRIDE,
  OGMESH_ALIGNMENT,
  OGMESH_HEADER_BYTES,
  parseOgMesh,
  readMeshletDesc,
} from '../src/MeshletAsset.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKER = path.join(HERE, 'pack-meshlets.mjs');
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const WEB_ROOT = path.join(REPO_ROOT, 'web');
const OUT_DIR = '/tmp/ogmesh-test';

const MAX_VERTICES_PER_MESHLET = 64;
const MAX_TRIANGLES_PER_MESHLET = 124;
const POSITION_TOLERANCE = 1e-5;
const SPHERE_TOLERANCE = 1e-4;
/** Bucket size for candidate lookup; the real comparison is still POSITION_TOLERANCE. */
const MATCH_CELL = 1e-3;

// --------------------------------------------------------------------------- synthetic asset
function cone(indices, positions, a, b, c) {
  indices.push(a, b, c);
}

/** Subdivided UV sphere: positions, unit normals, UVs, triangle indices. */
function buildSphere(segments, rings, radius) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const rowStride = segments + 1;
  for (let r = 0; r <= rings; r++) {
    const v = r / rings;
    const phi = v * Math.PI;
    for (let s = 0; s <= segments; s++) {
      const u = s / segments;
      const theta = u * Math.PI * 2;
      const x = Math.sin(phi) * Math.cos(theta);
      const y = Math.cos(phi);
      const z = Math.sin(phi) * Math.sin(theta);
      positions.push(x * radius, y * radius, z * radius);
      normals.push(x, y, z);
      uvs.push(u, v);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * rowStride + s;
      const b = a + 1;
      const c = a + rowStride;
      const d = c + 1;
      cone(indices, positions, a, c, b);
      cone(indices, positions, b, c, d);
    }
  }
  return { positions, normals, uvs, indices };
}

/** Subdivided cube with POSITION only, to exercise flat-normal + default-UV generation. */
function buildCube(dim, half) {
  const positions = [];
  const indices = [];
  const lookup = new Map();
  const vertexFor = (x, y, z) => {
    const key = `${x},${y},${z}`;
    let index = lookup.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      positions.push(x * half, y * half, z * half);
      lookup.set(key, index);
    }
    return index;
  };
  const faces = [
    { axis: 2, dir: 1 },
    { axis: 2, dir: -1 },
    { axis: 0, dir: 1 },
    { axis: 0, dir: -1 },
    { axis: 1, dir: 1 },
    { axis: 1, dir: -1 },
  ];
  for (const face of faces) {
    const axes = [0, 1, 2].filter((a) => a !== face.axis);
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) {
        const u0 = -1 + (2 * i) / dim;
        const u1 = -1 + (2 * (i + 1)) / dim;
        const v0 = -1 + (2 * j) / dim;
        const v1 = -1 + (2 * (j + 1)) / dim;
        const point = (u, v) => {
          const p = [0, 0, 0];
          p[face.axis] = face.dir;
          p[axes[0]] = u;
          p[axes[1]] = v;
          return p;
        };
        const p00 = point(u0, v0);
        const p10 = point(u1, v0);
        const p11 = point(u1, v1);
        const p01 = point(u0, v1);
        const a = vertexFor(p00[0], p00[1], p00[2]);
        const b = vertexFor(p10[0], p10[1], p10[2]);
        const c = vertexFor(p11[0], p11[1], p11[2]);
        const d = vertexFor(p01[0], p01[1], p01[2]);
        if (face.dir > 0) {
          indices.push(a, b, c, a, c, d);
        } else {
          indices.push(a, c, b, a, d, c);
        }
      }
    }
  }
  return { positions, indices };
}

async function writeSyntheticGlb(filePath) {
  const document = new Document();
  const buffer = document.createBuffer();
  const scene = document.createScene('synthetic');
  const root = document.getRoot();

  // ---- high-poly sphere with normals + UVs, under a non-uniform transformed node
  const sphere = buildSphere(160, 80, 2);
  const spherePosition = document
    .createAccessor('sphere-pos')
    .setType('VEC3')
    .setArray(new Float32Array(sphere.positions))
    .setBuffer(buffer);
  const sphereNormal = document
    .createAccessor('sphere-norm')
    .setType('VEC3')
    .setArray(new Float32Array(sphere.normals))
    .setBuffer(buffer);
  const sphereUv = document
    .createAccessor('sphere-uv')
    .setType('VEC2')
    .setArray(new Float32Array(sphere.uvs))
    .setBuffer(buffer);
  const sphereIndex = document
    .createAccessor('sphere-idx')
    .setType('SCALAR')
    .setArray(new Uint32Array(sphere.indices))
    .setBuffer(buffer);
  const spherePrimitive = document
    .createPrimitive()
    .setAttribute('POSITION', spherePosition)
    .setAttribute('NORMAL', sphereNormal)
    .setAttribute('TEXCOORD_0', sphereUv)
    .setIndices(sphereIndex);
  const sphereMaterial = document
    .createMaterial('paint')
    .setBaseColorFactor([0.55, 0.02, 0.02, 1])
    .setMetallicFactor(0.9)
    .setRoughnessFactor(0.25);
  spherePrimitive.setMaterial(sphereMaterial);

  const sphereNode = document
    .createNode('sphere')
    .setMesh(document.createMesh('sphere').addPrimitive(spherePrimitive))
    .setTranslation([1.5, 0.75, -2])
    // 40 deg about Y: baked world transforms must agree with the verifier's own traversal.
    .setRotation([0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)])
    .setScale([1, 1.5, 0.75]);

  // ---- cube with POSITION only (no NORMAL, no TEXCOORD_0)
  const cube = buildCube(6, 0.6);
  const cubePosition = document
    .createAccessor('cube-pos')
    .setType('VEC3')
    .setArray(new Float32Array(cube.positions))
    .setBuffer(buffer);
  const cubeIndex = document
    .createAccessor('cube-idx')
    .setType('SCALAR')
    .setArray(new Uint32Array(cube.indices))
    .setBuffer(buffer);
  const cubePrimitive = document
    .createPrimitive()
    .setAttribute('POSITION', cubePosition)
    .setIndices(cubeIndex);
  const cubeNode = document
    .createNode('cube')
    .setMesh(document.createMesh('cube').addPrimitive(cubePrimitive))
    .setTranslation([-1.2, 0, 2.5]);

  scene.addChild(sphereNode).addChild(cubeNode);
  root.setDefaultScene(scene);

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  await io.write(filePath, document);
  return { triangles: sphere.indices.length / 3 + cube.indices.length / 3 };
}

// --------------------------------------------------------------------------- real asset discovery
function findRealGlb() {
  const searchRoots = [path.join(WEB_ROOT, 'public', 'assets'), path.join(WEB_ROOT, 'assets')];
  const candidates = [];
  const walk = (dir, depth) => {
    if (depth > 6 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.name.toLowerCase().endsWith('.glb')) {
        candidates.push({ path: full, size: fs.statSync(full).size });
      }
    }
  };
  for (const root of searchRoots) walk(root, 0);
  if (candidates.length === 0) return null;
  // Prefer a full hero car (v4/v5) that is not a giant city tile, smallest first for a fast check.
  const cars = candidates.filter((c) => /assets[\\/]cars[\\/]v[45][\\/]/.test(c.path) && c.size < 8e6);
  const pool = cars.length > 0 ? cars : candidates.filter((c) => c.size < 8e6);
  const chosenFrom = pool.length > 0 ? pool : candidates;
  chosenFrom.sort((a, b) => a.size - b.size);
  return chosenFrom[0];
}

// --------------------------------------------------------------------------- reference geometry
const TRIANGLES_MODE = 4;

/**
 * Independent reference implementation: walks the glTF scene graph, bakes world transforms and
 * returns every triangle as 9 double-precision floats. Deliberately shares no code with the packer.
 */
async function referenceTriangles(glbPath) {
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const document = await io.read(glbPath);
  const root = document.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  const nodes = scene ? scene.listChildren() : root.listNodes();

  const triangles = [];
  const scratch = [0, 0, 0];
  let primitiveCount = 0;
  let skippedPrimitives = 0;

  const visit = (node) => {
    const mesh = node.getMesh();
    if (mesh) {
      const m = node.getWorldMatrix();
      for (const prim of mesh.listPrimitives()) {
        if (prim.getMode() !== TRIANGLES_MODE) {
          skippedPrimitives++;
          continue;
        }
        const position = prim.getAttribute('POSITION');
        if (!position) continue;
        primitiveCount++;
        const count = position.getCount();
        const world = new Float64Array(count * 3);
        for (let i = 0; i < count; i++) {
          position.getElement(i, scratch);
          world[i * 3] = m[0] * scratch[0] + m[4] * scratch[1] + m[8] * scratch[2] + m[12];
          world[i * 3 + 1] = m[1] * scratch[0] + m[5] * scratch[1] + m[9] * scratch[2] + m[13];
          world[i * 3 + 2] = m[2] * scratch[0] + m[6] * scratch[1] + m[10] * scratch[2] + m[14];
        }
        const index = prim.getIndices();
        const raw = index ? index.getArray() : null;
        const indexCount = raw ? raw.length : count;
        for (let t = 0; t + 2 < indexCount; t += 3) {
          for (let k = 0; k < 3; k++) {
            const vi = raw ? raw[t + k] : t + k;
            triangles.push(world[vi * 3], world[vi * 3 + 1], world[vi * 3 + 2]);
          }
        }
      }
    }
    for (const child of node.listChildren()) visit(child);
  };
  for (const node of nodes) visit(node);

  return {
    data: Float64Array.from(triangles),
    triangleCount: triangles.length / 9,
    primitiveCount,
    skippedPrimitives,
  };
}

// --------------------------------------------------------------------------- triangle matching
/**
 * Canonical triangle key.
 *
 * The three vertices are quantised, turned into strings and sorted lexicographically, so the key does
 * not depend on the order the vertices happen to be stored in. That matters: the source is computed
 * in double precision while the packed file holds float32, so two vertices of a sliver triangle can
 * swap order under a tiny numeric perturbation. Sorting quantised *strings* is deterministic on both
 * sides even when two vertices land in the same cell.
 *
 * Two grids offset by half a cell mean a coordinate sitting exactly on a cell edge in one grid is
 * never on an edge in the other, so the f32/f64 difference can never hide a triangle.
 */
function triangleKeys(tri) {
  const keys = [];
  for (const shift of [0, 0.5]) {
    const vertices = [];
    for (let v = 0; v < 3; v++) {
      const o = v * 3;
      vertices.push(
        `${Math.round(tri[o] / MATCH_CELL - shift)},${Math.round(tri[o + 1] / MATCH_CELL - shift)},${Math.round(
          tri[o + 2] / MATCH_CELL - shift,
        )}`,
      );
    }
    vertices.sort();
    keys.push(vertices.join('|'));
  }
  return keys;
}

function sameTriangle(a, aOffset, b, bOffset) {
  const used = [false, false, false];
  for (let i = 0; i < 3; i++) {
    let found = false;
    for (let j = 0; j < 3; j++) {
      if (used[j]) continue;
      const dx = a[aOffset + i * 3] - b[bOffset + j * 3];
      const dy = a[aOffset + i * 3 + 1] - b[bOffset + j * 3 + 1];
      const dz = a[aOffset + i * 3 + 2] - b[bOffset + j * 3 + 2];
      if (dx * dx + dy * dy + dz * dz <= POSITION_TOLERANCE * POSITION_TOLERANCE) {
        used[j] = true;
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/**
 * Matches every packed triangle to one distinct source triangle.
 * Returns { matched, unmatchedActual, unmatchedExpected, worstError }.
 */
function matchTriangles(expectedData, actualData) {
  const expectedCount = expectedData.length / 9;
  const actualCount = actualData.length / 9;

  const buckets = new Map();
  for (let i = 0; i < expectedCount; i++) {
    const [k0, k1] = triangleKeys(expectedData.subarray(i * 9, i * 9 + 9));
    for (const key of [k0, k1]) {
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, (bucket = []));
      bucket.push(i);
    }
  }

  const consumed = new Uint8Array(expectedCount);
  let matched = 0;
  const unmatchedSamples = [];
  for (let i = 0; i < actualCount; i++) {
    const actualOffset = i * 9;
    const [k0, k1] = triangleKeys(actualData.subarray(actualOffset, actualOffset + 9));
    let hit = -1;
    for (const key of [k0, k1]) {
      const bucket = buckets.get(key);
      if (!bucket) continue;
      for (const candidate of bucket) {
        if (consumed[candidate]) continue;
        if (sameTriangle(actualData, actualOffset, expectedData, candidate * 9)) {
          hit = candidate;
          break;
        }
      }
      if (hit >= 0) break;
    }
    if (hit >= 0) {
      consumed[hit] = 1;
      matched++;
    } else if (unmatchedSamples.length < 3) {
      unmatchedSamples.push(Array.from(actualData.subarray(actualOffset, actualOffset + 9)).map((v) => v.toFixed(4)).join(' '));
    }
  }

  let unmatchedExpected = 0;
  const unmatchedExpectedSamples = [];
  for (let i = 0; i < expectedCount; i++) {
    if (consumed[i]) continue;
    unmatchedExpected++;
    if (unmatchedExpectedSamples.length < 3) {
      unmatchedExpectedSamples.push(
        Array.from(expectedData.subarray(i * 9, i * 9 + 9)).map((v) => v.toFixed(4)).join(' '),
      );
    }
  }

  return {
    matched,
    actualCount,
    expectedCount,
    unmatchedExpected,
    unmatchedSamples,
    unmatchedExpectedSamples,
  };
}

// --------------------------------------------------------------------------- checks
function check(name, ok, detail) {
  return { name, ok, detail };
}

function inspectOgMesh(mesh, expected) {
  const checks = [];
  const { header } = mesh;
  const problems = [];
  let maxVertices = 0;
  let maxTriangles = 0;
  let misaligned = 0;
  let badLocalIndex = 0;
  let badGlobalIndex = 0;
  let outsideSphere = 0;
  let meshletTriangles = 0;
  let meshletVertexRefs = 0;

  for (let i = 0; i < header.meshletCount; i++) {
    const d = readMeshletDesc(mesh, i);
    maxVertices = Math.max(maxVertices, d.vertexCount);
    maxTriangles = Math.max(maxTriangles, d.triangleCount);
    meshletTriangles += d.triangleCount;
    meshletVertexRefs += d.vertexCount;
    if (d.triangleByteOffset % 4 !== 0) misaligned++;
    if (d.vertexCount > MAX_VERTICES_PER_MESHLET && problems.length < 4) {
      problems.push(`meshlet ${i}: ${d.vertexCount} verts > ${MAX_VERTICES_PER_MESHLET}`);
    }
    if (d.triangleCount > MAX_TRIANGLES_PER_MESHLET && problems.length < 4) {
      problems.push(`meshlet ${i}: ${d.triangleCount} tris > ${MAX_TRIANGLES_PER_MESHLET}`);
    }
    for (let t = 0; t < d.triangleCount * 3; t++) {
      if (mesh.meshletTriangles[d.triangleByteOffset + t] >= d.vertexCount) badLocalIndex++;
    }
    for (let v = 0; v < d.vertexCount; v++) {
      const global = mesh.meshletVertices[d.vertexOffset + v];
      if (global >= header.vertexCount) {
        badGlobalIndex++;
        continue;
      }
      const px = mesh.vertices[global * 8] - d.center[0];
      const py = mesh.vertices[global * 8 + 1] - d.center[1];
      const pz = mesh.vertices[global * 8 + 2] - d.center[2];
      if (Math.sqrt(px * px + py * py + pz * pz) > d.radius + SPHERE_TOLERANCE) outsideSphere++;
    }
  }

  checks.push(check('vertexCount <= 64', maxVertices <= MAX_VERTICES_PER_MESHLET, `max ${maxVertices}`));
  checks.push(check('triangleCount <= 124', maxTriangles <= MAX_TRIANGLES_PER_MESHLET, `max ${maxTriangles}`));
  checks.push(check('triangleByteOffset % 4 === 0', misaligned === 0, `${misaligned} misaligned`));
  checks.push(check('local triangle index < vertexCount', badLocalIndex === 0, `${badLocalIndex} violations`));
  checks.push(check('meshletVertices < global vertexCount', badGlobalIndex === 0, `${badGlobalIndex} violations`));
  checks.push(check('vertex inside boundsSphere', outsideSphere === 0, `${outsideSphere} outside`));
  checks.push(
    check(
      'section 16-byte alignment',
      [mesh.sections.vertices, mesh.sections.meshletDescriptors, mesh.sections.meshletVertices, mesh.sections.meshletTriangles, mesh.sections.materials].every(
        (offset) => offset % OGMESH_ALIGNMENT === 0,
      ),
      `header ${OGMESH_HEADER_BYTES} B, total ${(mesh.byteLength / 1024).toFixed(1)} KB`,
    ),
  );
  checks.push(
    check(
      'meshlet vertex refs == meshletVerticesCount',
      meshletVertexRefs === header.meshletVerticesCount,
      `${meshletVertexRefs} vs ${header.meshletVerticesCount}`,
    ),
  );
  checks.push(
    check(
      'meshlet triangles == source triangles',
      meshletTriangles === expected.triangleCount,
      `${meshletTriangles} vs ${expected.triangleCount}`,
    ),
  );

  return {
    checks,
    problems,
    stats: {
      meshlets: header.meshletCount,
      maxVertices,
      maxTriangles,
      meshletTriangleCount: meshletTriangles,
      avgVertices: meshletVertexRefs / Math.max(1, header.meshletCount),
      avgTriangles: meshletTriangles / Math.max(1, header.meshletCount),
      vertexCount: header.vertexCount,
      materialCount: header.materialCount,
      vertexBytes: mesh.sectionBytes.vertices,
      descriptorBytes: mesh.sectionBytes.meshletDescriptors,
      totalBytes: mesh.byteLength,
      boundsRadius: header.boundsRadius,
    },
  };
}

// --------------------------------------------------------------------------- one asset
function packAsset(label, inputPath, outputPath, options = {}) {
  const args = [PACKER, inputPath, outputPath, '--json'];
  if (options.maxVerts) args.push('--max-verts', String(options.maxVerts));
  if (options.maxTris) args.push('--max-tris', String(options.maxTris));
  const stdout = execFileSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function verifyAsset(label, inputPath, expected, options = {}) {
  const outputPath = path.join(OUT_DIR, `${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.ogmesh`);
  const packStats = packAsset(label, inputPath, outputPath, options);
  const raw = fs.readFileSync(outputPath);
  const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const mesh = parseOgMesh(buffer);

  const inspection = inspectOgMesh(mesh, expected);

  // Repack the packed triangles back into a flat double array for matching.
  const packedTriangles = new Float64Array(inspection.stats.meshletTriangleCount * 9);
  let cursor = 0;
  for (let i = 0; i < mesh.header.meshletCount; i++) {
    const d = readMeshletDesc(mesh, i);
    for (let t = 0; t < d.triangleCount * 3; t++) {
      const local = mesh.meshletTriangles[d.triangleByteOffset + t];
      const global = mesh.meshletVertices[d.vertexOffset + local];
      packedTriangles[cursor++] = mesh.vertices[global * 8];
      packedTriangles[cursor++] = mesh.vertices[global * 8 + 1];
      packedTriangles[cursor++] = mesh.vertices[global * 8 + 2];
    }
  }

  const matching = matchTriangles(expected.data, packedTriangles);
  inspection.checks.push(
    check(
      'triangle count preserved',
      matching.actualCount === matching.expectedCount,
      `${matching.actualCount} packed vs ${matching.expectedCount} source`,
    ),
  );
  inspection.checks.push(
    check(
      'every triangle matched once (<= 1e-5)',
      matching.matched === matching.expectedCount && matching.unmatchedExpected === 0,
      `${matching.matched}/${matching.expectedCount} matched, ${matching.unmatchedExpected} source triangles unmatched`,
    ),
  );
  if (matching.unmatchedSamples.length > 0) {
    inspection.problems.push(`unmatched packed triangle, e.g. [${matching.unmatchedSamples[0]}]`);
  }
  if (matching.unmatchedExpectedSamples.length > 0) {
    inspection.problems.push(`unmatched source triangle, e.g. [${matching.unmatchedExpectedSamples[0]}]`);
  }

  return { label, inputPath, outputPath, packStats, mesh, inspection, matching };
}

// --------------------------------------------------------------------------- main
async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  await MeshoptDecoder.ready;

  const results = [];
  const failures = [];

  // 1) synthetic high-poly asset
  const syntheticPath = path.join(OUT_DIR, 'synthetic.glb');
  const synthetic = await writeSyntheticGlb(syntheticPath);
  const syntheticExpected = await referenceTriangles(syntheticPath);
  console.log(
    `synthetic: ${syntheticExpected.triangleCount.toLocaleString('en-US')} triangles, ` +
      `${syntheticExpected.primitiveCount} primitives -> ${syntheticPath}`,
  );
  results.push(await verifyAsset('synthetic', syntheticPath, syntheticExpected));

  // 2) a real asset from the repository (read only)
  const real = findRealGlb();
  if (!real) throw new Error(`no .glb found under ${WEB_ROOT}; cannot run the real-asset check`);
  const realExpected = await referenceTriangles(real.path);
  console.log(
    `real:      ${path.relative(REPO_ROOT, real.path)} — ${realExpected.triangleCount.toLocaleString('en-US')} ` +
      `triangles, ${realExpected.primitiveCount} primitives, ${(real.size / 1024).toFixed(1)} KB`,
  );
  results.push(await verifyAsset('real', real.path, realExpected));

  // ---------------------------------------------------------------- report
  for (const result of results) {
    const { inspection, matching, packStats, outputPath } = result;
    const failed = inspection.checks.filter((c) => !c.ok);
    console.log('');
    console.log(`=== ${result.label} ===`);
    console.log(`  input      ${result.packStats.sourceTriangles.toLocaleString('en-US')} tris · ${result.packStats.sourceVertices.toLocaleString('en-US')} verts · ${result.packStats.primitives} primitives · ${result.packStats.materials} materials`);
    console.log(`  output     ${outputPath}  ${(packStats.outputBytes / 1024).toFixed(1)} KB`);
    console.log(
      `  meshlets   ${inspection.stats.meshlets.toLocaleString('en-US')} · avg ${inspection.stats.avgVertices.toFixed(1)} verts / ` +
        `${inspection.stats.avgTriangles.toFixed(1)} tris · max ${inspection.stats.maxVertices} / ${inspection.stats.maxTriangles}`,
    );
    console.log(
      `  buffers    vertices ${(inspection.stats.vertexBytes / 1024).toFixed(1)} KB · descs ${(inspection.stats.descriptorBytes / 1024).toFixed(1)} KB · ` +
        `total ${(inspection.stats.totalBytes / 1024).toFixed(1)} KB`,
    );
    for (const c of inspection.checks) {
      console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(38)} ${c.detail}`);
    }
    for (const p of inspection.problems) console.log(`  note  ${p}`);
    if (matching.unmatchedSamples.length > 0) {
      console.log(`  first unmatched packed triangle: ${matching.unmatchedSamples[0]}`);
    }
    if (failed.length > 0) failures.push({ label: result.label, failed });
  }

  console.log('');
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`FAILED ${failure.label}: ${failure.failed.map((c) => c.name).join(', ')}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`PASS — ${results.length} assets verified, every check green.`);
}

main().catch((error) => {
  console.error(`verify-meshlets failed: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  process.exitCode = 1;
});
