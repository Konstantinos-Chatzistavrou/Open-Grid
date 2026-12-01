#!/usr/bin/env node
/**
 * pack-meshlets.mjs — offline GLB/glTF -> `.ogmesh` meshlet packer.
 *
 *   node tools/pack-meshlets.mjs <input.glb> <output.ogmesh> \
 *        [--max-verts 64] [--max-tris 124] [--cone-weight 0.25] [--json]
 *
 * Pipeline: @gltf-transform/core reads the asset (meshopt-compressed GLBs decode through
 * meshoptimizer's MeshoptDecoder), every mesh instance is baked into world space, meshoptimizer's
 * MeshoptClusterizer splits each material primitive into meshlets, and the result is written as the
 * 16-byte-aligned `.ogmesh` container documented in ../src/MeshletAsset.ts.
 *
 * Only this offline tool depends on npm packages; ../src/ stays dependency-free for the browser.
 * Requires Node >= 22.6 (type stripping) because the format constants are imported from the
 * zero-dependency TypeScript module so the reader and the writer can never disagree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptClusterizer } from 'meshoptimizer/clusterizer';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { MeshoptSimplifier } from 'meshoptimizer';
import {
  MESHLET_DESC_STRIDE,
  MESHLET_LOD_META_STRIDE,
  MESH_TANGENT_STRIDE,
  MATERIAL_STRIDE,
  MESH_VERTEX_STRIDE,
  OGMESH_ALIGNMENT,
  OGMESH_FLAG_HAS_LOD_DAG,
  OGMESH_FLAG_HAS_NORMALS,
  OGMESH_FLAG_HAS_TANGENTS,
  OGMESH_FLAG_HAS_UVS,
  OGMESH_HEADER_BYTES,
  OGMESH_MAGIC,
  OGMESH_VERSION,
  OGMESH_VERSION_2,
} from '../src/MeshletAsset.ts';

/** pos.xyz, uv.x, normal.xyz, uv.y — exactly the 32-byte MeshVertex the shader reads. */
const FLOATS_PER_VERTEX = MESH_VERTEX_STRIDE / 4; // 8
/** meshoptimizer takes the vertex stride in Float32 units and expects positions at offset 0. */
const POSITION_STRIDE_FLOATS = FLOATS_PER_VERTEX;
const TRIANGLES_MODE = 4; // glTF primitive mode TRIANGLES
const DESC_U32 = MESHLET_DESC_STRIDE / 4; // 12

// --------------------------------------------------------------------------- CLI
function usage() {
  return [
    'usage: node tools/pack-meshlets.mjs <input.glb|input.gltf> <output.ogmesh> [options]',
    '',
    'options:',
    '  --max-verts <n>     max vertices per meshlet (default 64, max 255)',
    '  --max-tris <n>      max triangles per meshlet (default 124, max 255)',
    '  --cone-weight <f>   cone culling weight 0..1 (default 0.25)',
    '  --v2                emit .ogmesh v2 with hierarchical LOD 0/1/2 DAG + tangents',
    '  --json              machine-readable result on stdout',
    '  -h, --help          this text',
  ].join('\n');
}

function parseArgs(argv) {
  const positional = [];
  const options = { maxVerts: 64, maxTris: 124, coneWeight: 0.25, v2: false, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--v2' || arg === '--lods') options.v2 = true;
    else if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--max-verts') options.maxVerts = Number(argv[++i]);
    else if (arg === '--max-tris') options.maxTris = Number(argv[++i]);
    else if (arg === '--cone-weight') options.coneWeight = Number(argv[++i]);
    else if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`);
    else positional.push(arg);
  }
  if (options.help) return { options, positional };
  if (positional.length !== 2) throw new Error('expected exactly two paths: <input.glb> <output.ogmesh>');
  if (!Number.isInteger(options.maxVerts) || options.maxVerts < 3 || options.maxVerts > 255) {
    throw new Error('--max-verts must be an integer in [3, 255] (the count field is 8 bits)');
  }
  if (!Number.isInteger(options.maxTris) || options.maxTris < 1 || options.maxTris > 255) {
    throw new Error('--max-tris must be an integer in [1, 255] (the count field is 8 bits)');
  }
  if (!(options.coneWeight >= 0 && options.coneWeight <= 1)) {
    throw new Error('--cone-weight must be in [0, 1]');
  }
  return { options, positional };
}

// --------------------------------------------------------------------------- matrix helpers
/** Column-major mat4 -> row-major 3x3 rows of the upper-left block. */
function upper3x3(m) {
  return [
    [m[0], m[4], m[8]],
    [m[1], m[5], m[9]],
    [m[2], m[6], m[10]],
  ];
}

function det3(a) {
  return (
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
    a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
    a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
  );
}

/**
 * Inverse-transpose of the upper-left 3x3 (= the cofactor matrix divided by the determinant), which
 * is the correct transform for normals under non-uniform scale. Falls back to the identity for
 * singular transforms.
 */
function normalMatrix(m) {
  const a = upper3x3(m);
  const det = det3(a);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], det: 1 };
  }
  const inv = 1 / det;
  // cofactor(row, col) of the row-major 3x3
  const cf = (r, c) => {
    const rr = [0, 1, 2].filter((i) => i !== r);
    const cc = [0, 1, 2].filter((i) => i !== c);
    const minor = a[rr[0]][cc[0]] * a[rr[1]][cc[1]] - a[rr[0]][cc[1]] * a[rr[1]][cc[0]];
    return ((r + c) % 2 === 0 ? 1 : -1) * minor;
  };
  return {
    rows: [
      [cf(0, 0) * inv, cf(0, 1) * inv, cf(0, 2) * inv],
      [cf(1, 0) * inv, cf(1, 1) * inv, cf(1, 2) * inv],
      [cf(2, 0) * inv, cf(2, 1) * inv, cf(2, 2) * inv],
    ],
    det,
  };
}

function transformPoint(m, x, y, z, out) {
  out[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  return out;
}

function transformNormal(rows, x, y, z, out) {
  out[0] = rows[0][0] * x + rows[0][1] * y + rows[0][2] * z;
  out[1] = rows[1][0] * x + rows[1][1] * y + rows[1][2] * z;
  out[2] = rows[2][0] * x + rows[2][1] * y + rows[2][2] * z;
  const len = Math.hypot(out[0], out[1], out[2]);
  if (len > 1e-12) {
    out[0] /= len;
    out[1] /= len;
    out[2] /= len;
  } else {
    // Collapsed normal (zero-area triangle or singular transform): keep it unit-length so the
    // normal-cone maths downstream stays finite.
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
  }
  return out;
}

// --------------------------------------------------------------------------- geometry collection
function collectGeometry(document, warnings) {
  const root = document.getRoot();
  const materials = root.listMaterials();
  const materialIndexOf = new Map();
  materials.forEach((material, i) => materialIndexOf.set(material, i));
  const fallbackMaterialIndex = 0;
  const hasMaterials = materials.length > 0;

  /** Flat vertex data, FLOATS_PER_VERTEX floats per vertex. */
  const vertexData = [];
  /** Optional per-vertex aux vec4 (COLOR_0 / packed _BLD) when GLB carries vertex attributes. */
  const auxData = [];
  let hasAuxAttr = false;
  const dedupe = new Map();
  const primitives = [];
  const scratchF32 = new Float32Array(FLOATS_PER_VERTEX + 4);
  const scratchU32 = new Uint32Array(scratchF32.buffer);

  let sourceTriangles = 0;
  let sourceVertices = 0;
  let skippedPrimitives = 0;
  let generatedFlatNormals = 0;
  let missingUvs = 0;
  let mirroredNodes = 0;

  function vertexKey() {
    // Exact bit pattern of the 12 floats (pos, u, norm, v, aux4): identical records dedupe, nothing else does.
    return `${scratchU32[0]},${scratchU32[1]},${scratchU32[2]},${scratchU32[3]},${scratchU32[4]},${scratchU32[5]},${scratchU32[6]},${scratchU32[7]},${scratchU32[8]},${scratchU32[9]},${scratchU32[10]},${scratchU32[11]}`;
  }

  function emitVertex(px, py, pz, nx, ny, nz, u, v, a0 = 1, a1 = 1, a2 = 1, a3 = 1) {
    scratchF32[0] = px;
    scratchF32[1] = py;
    scratchF32[2] = pz;
    scratchF32[3] = u;
    scratchF32[4] = nx;
    scratchF32[5] = ny;
    scratchF32[6] = nz;
    scratchF32[7] = v;
    scratchF32[8] = a0;
    scratchF32[9] = a1;
    scratchF32[10] = a2;
    scratchF32[11] = a3;
    const key = vertexKey();
    const existing = dedupe.get(key);
    if (existing !== undefined) return existing;
    const index = vertexData.length / FLOATS_PER_VERTEX;
    vertexData.push(px, py, pz, u, nx, ny, nz, v);
    auxData.push(a0, a1, a2, a3);
    dedupe.set(key, index);
    return index;
  }

  const positionScratch = [0, 0, 0];
  const normalScratch = [0, 0, 0];
  const uvScratch = [0, 0];
  const colorScratch = [1, 1, 1, 1];
  const bldScratch = [0, 0, 0, 0];
  const worldPosition = [0, 0, 0];
  const worldNormal = [0, 0, 0];

  function packAux(colorAttr, bldAttr, idx, outAux) {
    let r = 1, g = 1, b = 1, a = 1;
    if (colorAttr) {
      colorScratch[0] = 1; colorScratch[1] = 1; colorScratch[2] = 1; colorScratch[3] = 1;
      colorAttr.getElement(idx, colorScratch);
      r = colorScratch[0]; g = colorScratch[1]; b = colorScratch[2];
      a = colorAttr.getElementSize() >= 4 ? colorScratch[3] : 1;
    }
    if (bldAttr) {
      bldScratch[0] = 0; bldScratch[1] = 0; bldScratch[2] = 0; bldScratch[3] = 0;
      bldAttr.getElement(idx, bldScratch);
      const r8 = Math.max(0, Math.min(255, Math.round(r * 255)));
      const g8 = Math.max(0, Math.min(255, Math.round(g * 255)));
      const b8 = Math.max(0, Math.min(255, Math.round(b * 255)));
      const a8 = Math.max(0, Math.min(255, Math.round(a * 255)));
      const seed = Math.max(0, Math.min(0.9999, bldScratch[0]));
      const floors = Math.max(0, Math.floor(bldScratch[1]));
      const kind = Math.max(0, Math.min(15, Math.round(bldScratch[2])));
      outAux[0] = r8 + g8 * 256 + b8 * 65536;
      outAux[1] = a8 + seed;
      outAux[2] = floors * 16 + kind;
      outAux[3] = bldScratch[3];
    } else {
      outAux[0] = r;
      outAux[1] = g;
      outAux[2] = b;
      outAux[3] = a;
    }
  }
  const auxScratch = [1, 1, 1, 1];

  const defaultScene = root.getDefaultScene() || root.listScenes()[0] || null;
  const roots = defaultScene ? defaultScene.listChildren() : root.listNodes();

  function visitNode(node) {
    const mesh = node.getMesh();
    if (mesh) {
      const world = node.getWorldMatrix();
      const { rows, det } = normalMatrix(world);
      const mirrored = det < 0;
      if (mirrored) mirroredNodes++;
      for (const prim of mesh.listPrimitives()) {
        const mode = prim.getMode();
        if (mode !== TRIANGLES_MODE) {
          skippedPrimitives++;
          warnings.push(`skipped a primitive with mode ${mode} (only TRIANGLES = 4 is supported)`);
          continue;
        }
        const position = prim.getAttribute('POSITION');
        if (!position) {
          skippedPrimitives++;
          warnings.push('skipped a primitive without POSITION');
          continue;
        }
        const normalAttribute = prim.getAttribute('NORMAL');
        const uvAttribute = prim.getAttribute('TEXCOORD_0');
        const colorAttribute = prim.getAttribute('COLOR_0');
        const bldAttribute = prim.getAttribute('_BLD');
        if (colorAttribute || bldAttribute) hasAuxAttr = true;
        if (!uvAttribute) missingUvs++;

        const vertexCount = position.getCount();
        if (vertexCount === 0) continue;

        const indexAccessor = prim.getIndices();
        const rawIndices = indexAccessor ? indexAccessor.getArray() : null;
        const sourceIndex = (i) => (rawIndices ? rawIndices[i] : i);
        const indexCount = rawIndices ? rawIndices.length : vertexCount;
        const triangleCount = Math.floor(indexCount / 3);
        if (triangleCount === 0) continue;

        const material = prim.getMaterial();
        const materialIndex = hasMaterials && material ? materialIndexOf.get(material) ?? fallbackMaterialIndex : 0;
        const indices = new Uint32Array(triangleCount * 3);

        if (normalAttribute) {
          // Shared-vertex path: bake each vertex once, then remap the index stream.
          const remap = new Uint32Array(vertexCount);
          for (let i = 0; i < vertexCount; i++) {
            position.getElement(i, positionScratch);
            transformPoint(world, positionScratch[0], positionScratch[1], positionScratch[2], worldPosition);
            normalAttribute.getElement(i, normalScratch);
            transformNormal(rows, normalScratch[0], normalScratch[1], normalScratch[2], worldNormal);
            let u = 0;
            let v = 0;
            if (uvAttribute) {
              uvAttribute.getElement(i, uvScratch);
              u = uvScratch[0];
              v = uvScratch[1];
            }
            packAux(colorAttribute, bldAttribute, i, auxScratch);
            remap[i] = emitVertex(
              worldPosition[0],
              worldPosition[1],
              worldPosition[2],
              worldNormal[0],
              worldNormal[1],
              worldNormal[2],
              u,
              v,
              auxScratch[0],
              auxScratch[1],
              auxScratch[2],
              auxScratch[3],
            );
          }
          for (let t = 0; t < triangleCount; t++) {
            // A negative-determinant node mirrors the mesh, which flips the winding order.
            const a = mirrored ? sourceIndex(t * 3 + 2) : sourceIndex(t * 3);
            const b = sourceIndex(t * 3 + 1);
            const c = mirrored ? sourceIndex(t * 3) : sourceIndex(t * 3 + 2);
            indices[t * 3] = remap[a];
            indices[t * 3 + 1] = remap[b];
            indices[t * 3 + 2] = remap[c];
          }
        } else {
          // No NORMAL: generate flat per-face normals (each triangle gets its own vertices).
          generatedFlatNormals++;
          const worldPositions = new Float32Array(vertexCount * 3);
          for (let i = 0; i < vertexCount; i++) {
            position.getElement(i, positionScratch);
            transformPoint(world, positionScratch[0], positionScratch[1], positionScratch[2], worldPosition);
            worldPositions[i * 3] = worldPosition[0];
            worldPositions[i * 3 + 1] = worldPosition[1];
            worldPositions[i * 3 + 2] = worldPosition[2];
          }
          const point = (index) => [worldPositions[index * 3], worldPositions[index * 3 + 1], worldPositions[index * 3 + 2]];
          for (let t = 0; t < triangleCount; t++) {
            const i0 = sourceIndex(t * 3);
            // Swap the last two indices on mirrored nodes so the face normal matches the new winding.
            const i1 = mirrored ? sourceIndex(t * 3 + 2) : sourceIndex(t * 3 + 1);
            const i2 = mirrored ? sourceIndex(t * 3 + 1) : sourceIndex(t * 3 + 2);
            const p0 = point(i0);
            const p1 = point(i1);
            const p2 = point(i2);
            const e1x = p1[0] - p0[0];
            const e1y = p1[1] - p0[1];
            const e1z = p1[2] - p0[2];
            const e2x = p2[0] - p0[0];
            const e2y = p2[1] - p0[1];
            const e2z = p2[2] - p0[2];
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            const len = Math.hypot(nx, ny, nz);
            if (len > 1e-12) {
              nx /= len;
              ny /= len;
              nz /= len;
            } else {
              nx = 0;
              ny = 1;
              nz = 0;
            }
            for (const [slot, index] of [
              [0, i0],
              [1, i1],
              [2, i2],
            ]) {
              let u = 0;
              let v = 0;
              if (uvAttribute) {
                uvAttribute.getElement(index, uvScratch);
                u = uvScratch[0];
                v = uvScratch[1];
              }
              packAux(colorAttribute, bldAttribute, index, auxScratch);
              indices[t * 3 + slot] = emitVertex(
                worldPositions[index * 3],
                worldPositions[index * 3 + 1],
                worldPositions[index * 3 + 2],
                nx,
                ny,
                nz,
                u,
                v,
                auxScratch[0],
                auxScratch[1],
                auxScratch[2],
                auxScratch[3],
              );
            }
          }
        }

        sourceTriangles += triangleCount;
        sourceVertices += vertexCount;
        primitives.push({ indices, materialIndex, triangles: triangleCount });
      }
    }
    for (const child of node.listChildren()) visitNode(child);
  }

  for (const node of roots) visitNode(node);

  return {
    vertices: Float32Array.from(vertexData),
    aux: hasAuxAttr ? Float32Array.from(auxData) : null,
    vertexCount: vertexData.length / FLOATS_PER_VERTEX,
    primitives,
    materials,
    hasMaterials,
    sourceTriangles,
    sourceVertices,
    skippedPrimitives,
    generatedFlatNormals,
    missingUvs,
    mirroredNodes,
  };
}

// --------------------------------------------------------------------------- material table
function buildMaterialTable(materials) {
  // Default: a neutral dielectric so a primitive without a material still shades sensibly.
  if (materials.length === 0) {
    return { floats: new Float32Array([1, 1, 1, 1, 0, 0.75, 0, 0]), alphaFlags: [0], count: 1 };
  }
  const floats = new Float32Array(materials.length * (MATERIAL_STRIDE / 4));
  const alphaFlags = new Array(materials.length).fill(0);
  materials.forEach((material, i) => {
    const o = i * (MATERIAL_STRIDE / 4);
    const baseColor = material.getBaseColorFactor(); // linear RGBA
    const emissive = material.getEmissiveFactor();
    const strength = material.getEmissiveStrength ? material.getEmissiveStrength() : 1;
    const emissiveStrength = Math.max(emissive[0], emissive[1], emissive[2]) > 0 ? strength : 0;
    const alphaMode = material.getAlphaMode ? material.getAlphaMode() : 'OPAQUE';
    const name = (material.getName ? material.getName() : '') || '';
    const isGlass = alphaMode === 'BLEND' || baseColor[3] < 0.96 || /glass|window|windshield|lens/i.test(name);
    alphaFlags[i] = isGlass ? 1 : 0;
    floats[o + 0] = baseColor[0];
    floats[o + 1] = baseColor[1];
    floats[o + 2] = baseColor[2];
    floats[o + 3] = baseColor[3];
    floats[o + 4] = material.getMetallicFactor();
    floats[o + 5] = material.getRoughnessFactor();
    floats[o + 6] = emissiveStrength;
    floats[o + 7] = isGlass ? 0.95 : (material.getMetallicFactor() > 0.35 ? 0.9 : 0.0);
  });
  return { floats, alphaFlags, count: materials.length };
}

/** Computes orthonormal per-vertex tangents (tx, ty, tz, handedness) from indexed triangles + UVs. */
function computeTangents(vertices, vertexCount, primitives) {
  const tan1 = new Float32Array(vertexCount * 3);
  const tan2 = new Float32Array(vertexCount * 3);
  for (const prim of primitives) {
    const idx = prim.indices;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const i0 = idx[t];
      const i1 = idx[t + 1];
      const i2 = idx[t + 2];
      const o0 = i0 * FLOATS_PER_VERTEX;
      const o1 = i1 * FLOATS_PER_VERTEX;
      const o2 = i2 * FLOATS_PER_VERTEX;
      const x1 = vertices[o1] - vertices[o0];
      const y1 = vertices[o1 + 1] - vertices[o0 + 1];
      const z1 = vertices[o1 + 2] - vertices[o0 + 2];
      const x2 = vertices[o2] - vertices[o0];
      const y2 = vertices[o2 + 1] - vertices[o0 + 1];
      const z2 = vertices[o2 + 2] - vertices[o0 + 2];
      const s1 = vertices[o1 + 3] - vertices[o0 + 3];
      const t1 = vertices[o1 + 7] - vertices[o0 + 7];
      const s2 = vertices[o2 + 3] - vertices[o0 + 3];
      const t2 = vertices[o2 + 7] - vertices[o0 + 7];
      const denom = s1 * t2 - s2 * t1;
      if (Math.abs(denom) < 1e-8) continue;
      const r = 1 / denom;
      const sx = (t2 * x1 - t1 * x2) * r;
      const sy = (t2 * y1 - t1 * y2) * r;
      const sz = (t2 * z1 - t1 * z2) * r;
      const bx = (s1 * x2 - s2 * x1) * r;
      const by = (s1 * y2 - s2 * y1) * r;
      const bz = (s1 * z2 - s2 * z1) * r;
      for (const vi of [i0, i1, i2]) {
        tan1[vi * 3] += sx;
        tan1[vi * 3 + 1] += sy;
        tan1[vi * 3 + 2] += sz;
        tan2[vi * 3] += bx;
        tan2[vi * 3 + 1] += by;
        tan2[vi * 3 + 2] += bz;
      }
    }
  }
  const out = new Float32Array(vertexCount * 4);
  for (let i = 0; i < vertexCount; i++) {
    const o = i * FLOATS_PER_VERTEX;
    const nx = vertices[o + 4];
    const ny = vertices[o + 5];
    const nz = vertices[o + 6];
    let tx = tan1[i * 3];
    let ty = tan1[i * 3 + 1];
    let tz = tan1[i * 3 + 2];
    const ndt = nx * tx + ny * ty + nz * tz;
    tx -= nx * ndt;
    ty -= ny * ndt;
    tz -= nz * ndt;
    let len = Math.hypot(tx, ty, tz);
    if (len < 1e-6) {
      // Deterministic orthogonal fallback when UVs are absent/degenerate
      const ax = Math.abs(nx) < 0.9 ? 1 : 0;
      const ay = Math.abs(nx) < 0.9 ? 0 : 1;
      tx = ny * 0 - nz * ay;
      ty = nz * ax - nx * 0;
      tz = nx * ay - ny * ax;
      len = Math.hypot(tx, ty, tz) || 1;
    }
    tx /= len;
    ty /= len;
    tz /= len;
    const cx = ny * tz - nz * ty;
    const cy = nz * tx - nx * tz;
    const cz = nx * ty - ny * tx;
    const sign = cx * tan2[i * 3] + cy * tan2[i * 3 + 1] + cz * tan2[i * 3 + 2] < 0 ? -1 : 1;
    out[i * 4] = tx;
    out[i * 4 + 1] = ty;
    out[i * 4 + 2] = tz;
    out[i * 4 + 3] = sign;
  }
  return out;
}

/** Computes a tight bounding sphere over the vertices referenced by `indices`. */
function computePrimitiveSphere(vertices, indices) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < indices.length; i++) {
    const o = indices[i] * FLOATS_PER_VERTEX;
    const x = vertices[o], y = vertices[o + 1], z = vertices[o + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const cx = 0.5 * (minX + maxX), cy = 0.5 * (minY + maxY), cz = 0.5 * (minZ + maxZ);
  let r2 = 0;
  for (let i = 0; i < indices.length; i++) {
    const o = indices[i] * FLOATS_PER_VERTEX;
    const dx = vertices[o] - cx, dy = vertices[o + 1] - cy, dz = vertices[o + 2] - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) r2 = d2;
  }
  return [cx, cy, cz, Math.sqrt(r2)];
}

// --------------------------------------------------------------------------- assembly
function assemble({
  version,
  vertices,
  vertexCount,
  meshletVertices,
  triangleBytes,
  descs,
  meshletCount,
  materialFloats,
  materialCount,
  lodMetaFloats,
  tangentFloats,
  flags,
  bounds,
}) {
  const vertexBytes = vertexCount * MESH_VERTEX_STRIDE;
  const descBytes = meshletCount * MESHLET_DESC_STRIDE;
  const meshletVertexBytes = meshletVertices.length * 4;
  const materialBytes = materialCount * MATERIAL_STRIDE;
  const lodMetaBytes = lodMetaFloats ? meshletCount * MESHLET_LOD_META_STRIDE : 0;
  const tangentBytes = tangentFloats ? vertexCount * MESH_TANGENT_STRIDE : 0;

  const align = (value) => (value + (OGMESH_ALIGNMENT - 1)) & ~(OGMESH_ALIGNMENT - 1);
  const vertexOffset = OGMESH_HEADER_BYTES;
  const descOffset = align(vertexOffset + vertexBytes);
  const meshletVertexOffset = align(descOffset + descBytes);
  const triangleOffset = align(meshletVertexOffset + meshletVertexBytes);
  const materialOffset = align(triangleOffset + triangleBytes.length);
  const lodMetaOffset = align(materialOffset + materialBytes);
  const tangentOffset = align(lodMetaOffset + lodMetaBytes);
  const total = align(tangentOffset + tangentBytes);

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);

  view.setUint32(0, OGMESH_MAGIC, true);
  view.setUint32(4, version, true);
  view.setUint32(8, vertexCount, true);
  view.setUint32(12, meshletCount, true);
  view.setUint32(16, meshletVertices.length, true);
  view.setUint32(20, triangleBytes.length, true);
  view.setUint32(24, materialCount, true);
  view.setUint32(28, flags, true);
  view.setFloat32(32, bounds.min[0], true);
  view.setFloat32(36, bounds.min[1], true);
  view.setFloat32(40, bounds.min[2], true);
  view.setFloat32(44, bounds.radius, true);
  view.setFloat32(48, bounds.max[0], true);
  view.setFloat32(52, bounds.max[1], true);
  view.setFloat32(56, bounds.max[2], true);
  view.setUint32(60, 0, true); // reserved

  out.set(new Uint8Array(vertices.buffer, vertices.byteOffset, vertexBytes), vertexOffset);
  out.set(new Uint8Array(descs.buffer, descs.byteOffset, descBytes), descOffset);
  out.set(new Uint8Array(meshletVertices.buffer, meshletVertices.byteOffset, meshletVertexBytes), meshletVertexOffset);
  out.set(triangleBytes, triangleOffset);
  out.set(new Uint8Array(materialFloats.buffer, materialFloats.byteOffset, materialBytes), materialOffset);
  if (lodMetaFloats && lodMetaBytes > 0) {
    out.set(new Uint8Array(lodMetaFloats.buffer, lodMetaFloats.byteOffset, lodMetaBytes), lodMetaOffset);
  }
  if (tangentFloats && tangentBytes > 0) {
    out.set(new Uint8Array(tangentFloats.buffer, tangentFloats.byteOffset, tangentBytes), tangentOffset);
  }

  return {
    bytes: out,
    layout: {
      header: 0,
      vertices: vertexOffset,
      meshletDescriptors: descOffset,
      meshletVertices: meshletVertexOffset,
      meshletTriangles: triangleOffset,
      materials: materialOffset,
      lodMeta: lodMetaOffset,
      tangents: tangentOffset,
      totalBytes: total,
    },
  };
}

// --------------------------------------------------------------------------- main
async function main() {
  const argv = process.argv.slice(2);
  const { options, positional } = parseArgs(argv);
  if (options.help) {
    console.log(usage());
    return;
  }
  const [inputPath, outputPath] = positional;
  if (!fs.existsSync(inputPath)) throw new Error(`input not found: ${inputPath}`);

  const warnings = [];

  await MeshoptDecoder.ready;
  await MeshoptClusterizer.ready;
  if (options.v2) await MeshoptSimplifier.ready;
  if (!MeshoptClusterizer.supported) throw new Error('meshoptimizer clusterizer is not supported on this platform');

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

  const document = await io.read(path.resolve(inputPath));
  const geometry = collectGeometry(document, warnings);
  const { vertices, vertexCount, primitives } = geometry;
  if (primitives.length === 0) throw new Error('no triangle primitives found in the input asset');

  const materialTable = buildMaterialTable(geometry.materials);
  const materialCount = materialTable.count;

  const meshletVerticesList = [];
  const triangleBytesList = [];
  const descFloatList = [];
  const descIntList = [];
  const lodMetaList = [];
  let vertexOffset = 0;
  let triangleByteOffset = 0;
  let degenerateCones = 0;
  let meshletTriangleTotal = 0;
  const lodCounts = [0, 0, 0];

  const meshScale = options.v2 ? Math.max(MeshoptSimplifier.getScale(vertices, POSITION_STRIDE_FLOATS), 1e-4) : 1;

  function emitClusterLevel(indices, materialIndex, parentSphere, clusterErr, parentErr, lodLevel, matFlag) {
    const buffers = MeshoptClusterizer.buildMeshlets(
      indices,
      vertices,
      POSITION_STRIDE_FLOATS,
      options.maxVerts,
      options.maxTris,
      options.coneWeight,
    );
    const bounds = MeshoptClusterizer.computeMeshletBounds(buffers, vertices, POSITION_STRIDE_FLOATS);
    let emitted = 0;

    for (let i = 0; i < buffers.meshletCount; i++) {
      const meshlet = MeshoptClusterizer.extractMeshlet(buffers, i);
      const meshletVertexCount = meshlet.vertices.length;
      const meshletTriangleCount = meshlet.triangles.length / 3;
      if (meshletVertexCount === 0 || meshletTriangleCount === 0) continue;

      for (let v = 0; v < meshletVertexCount; v++) meshletVerticesList.push(meshlet.vertices[v]);
      for (let t = 0; t < meshlet.triangles.length; t++) triangleBytesList.push(meshlet.triangles[t]);
      while (triangleBytesList.length % 4 !== 0) triangleBytesList.push(0);

      const b = bounds[i];
      const axisLength = Math.hypot(b.coneAxisX, b.coneAxisY, b.coneAxisZ);
      let axisX = b.coneAxisX;
      let axisY = b.coneAxisY;
      let axisZ = b.coneAxisZ;
      let cutoff = b.coneCutoff;
      if (!(axisLength > 1e-6) || !Number.isFinite(cutoff) || cutoff >= 1) {
        if (axisLength > 1e-6) {
          axisX /= axisLength;
          axisY /= axisLength;
          axisZ /= axisLength;
        } else {
          axisX = 0;
          axisY = 1;
          axisZ = 0;
        }
        cutoff = 1;
        degenerateCones++;
      } else {
        axisX /= axisLength;
        axisY /= axisLength;
        axisZ /= axisLength;
      }

      descFloatList.push(b.centerX, b.centerY, b.centerZ, b.radius, axisX, axisY, axisZ, cutoff);
      const packedCounts =
        ((meshletVertexCount & 0xff) | ((meshletTriangleCount & 0xff) << 8) | ((materialIndex & 0xffff) << 16)) >>> 0;
      descIntList.push(vertexOffset >>> 0, triangleByteOffset >>> 0, packedCounts, 0);

      if (options.v2) {
        lodMetaList.push(
          parentSphere[0],
          parentSphere[1],
          parentSphere[2],
          parentSphere[3],
          clusterErr,
          parentErr,
          lodLevel,
          matFlag,
        );
      }

      vertexOffset += meshletVertexCount;
      if (lodLevel === 0) meshletTriangleTotal += meshletTriangleCount;
      triangleByteOffset = triangleBytesList.length;
      lodCounts[lodLevel] = (lodCounts[lodLevel] || 0) + 1;
      emitted++;
    }
    return emitted;
  }

  for (const primitive of primitives) {
    let materialIndex = primitive.materialIndex;
    if (materialIndex >= materialCount) materialIndex = 0;
    const matFlag = materialTable.alphaFlags[materialIndex] || 0;

    if (!options.v2 || primitive.indices.length < 180) {
      const sp = options.v2 ? computePrimitiveSphere(vertices, primitive.indices) : [0, 0, 0, 1];
      emitClusterLevel(primitive.indices, materialIndex, sp, 0.0, 1e30, 0, matFlag);
      continue;
    }

    // Build 3-level monotonic LOD hierarchy (LOD 0 = 100%, LOD 1 = ~45%, LOD 2 = ~18%)
    const parentSphere = computePrimitiveSphere(vertices, primitive.indices);
    const target1 = Math.max(36, Math.floor((primitive.indices.length / 3) * 0.45) * 3);
    const [idx1, relErr1] = MeshoptSimplifier.simplify(primitive.indices, vertices, POSITION_STRIDE_FLOATS, target1, 0.04);
    const hasLod1 = idx1.length > 0 && idx1.length < primitive.indices.length * 0.85;

    let idx2 = null;
    let relErr2 = 0;
    let hasLod2 = false;
    if (hasLod1 && idx1.length >= 120) {
      const target2 = Math.max(24, Math.floor((primitive.indices.length / 3) * 0.18) * 3);
      const [cand2, e2] = MeshoptSimplifier.simplify(idx1, vertices, POSITION_STRIDE_FLOATS, target2, 0.12);
      if (cand2.length > 0 && cand2.length < idx1.length * 0.85) {
        idx2 = cand2;
        relErr2 = e2;
        hasLod2 = true;
      }
    }

    const err1 = hasLod1 ? Math.max(relErr1 * meshScale, parentSphere[3] * 0.004) : 1e30;
    const err2 = hasLod2 ? Math.max(relErr2 * meshScale, err1 * 2.2) : 1e30;

    emitClusterLevel(primitive.indices, materialIndex, parentSphere, 0.0, err1, 0, matFlag);
    if (hasLod1) emitClusterLevel(idx1, materialIndex, parentSphere, err1, err2, 1, matFlag);
    if (hasLod2 && idx2) emitClusterLevel(idx2, materialIndex, parentSphere, err2, 1e30, 2, matFlag);
  }

  if (descFloatList.length === 0) throw new Error('meshlet generation produced no meshlets');

  const meshletCount = descFloatList.length / 8;
  const meshletVertices = Uint32Array.from(meshletVerticesList);
  const triangleBytes = Uint8Array.from(triangleBytesList);
  // One buffer, two views: floats for bounds/cone, u32 for countsOffsets.
  const descBuffer = new ArrayBuffer(meshletCount * MESHLET_DESC_STRIDE);
  const descFloatView = new Float32Array(descBuffer);
  const descU32View = new Uint32Array(descBuffer);
  for (let i = 0; i < meshletCount; i++) {
    for (let k = 0; k < 8; k++) descFloatView[i * DESC_U32 + k] = descFloatList[i * 8 + k];
    for (let k = 0; k < 4; k++) descU32View[i * DESC_U32 + 8 + k] = descIntList[i * 4 + k];
  }
  const descs = descU32View;

  // Header bounds: AABB over the final float32 vertex data, plus the radius of the sphere centred on
  // the AABB centre that encloses every vertex.
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertexCount; i++) {
    const o = i * FLOATS_PER_VERTEX;
    for (let k = 0; k < 3; k++) {
      const value = vertices[o + k];
      if (value < min[k]) min[k] = value;
      if (value > max[k]) max[k] = value;
    }
  }
  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let radius = 0;
  for (let i = 0; i < vertexCount; i++) {
    const o = i * FLOATS_PER_VERTEX;
    const dx = vertices[o] - center[0];
    const dy = vertices[o + 1] - center[1];
    const dz = vertices[o + 2] - center[2];
    const distance = Math.hypot(dx, dy, dz);
    if (distance > radius) radius = distance;
  }

  const hasUvs = geometry.missingUvs < primitives.length;
  let flags = OGMESH_FLAG_HAS_NORMALS;
  if (hasUvs) flags |= OGMESH_FLAG_HAS_UVS;
  let lodMetaFloats = null;
  let tangentFloats = null;
  if (options.v2) {
    flags |= OGMESH_FLAG_HAS_LOD_DAG | OGMESH_FLAG_HAS_TANGENTS;
    lodMetaFloats = Float32Array.from(lodMetaList);
    tangentFloats = geometry.aux ?? computeTangents(vertices, vertexCount, primitives);
  }

  const { bytes, layout } = assemble({
    version: options.v2 ? OGMESH_VERSION_2 : OGMESH_VERSION,
    vertices,
    vertexCount,
    meshletVertices,
    triangleBytes,
    descs,
    meshletCount,
    materialFloats: materialTable.floats,
    materialCount,
    lodMetaFloats,
    tangentFloats,
    flags,
    bounds: { min, max, radius },
  });

  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, bytes);

  const inputBytes = fs.statSync(inputPath).size;
  const sourceIsCompressed = document
    .getRoot()
    .listExtensionsUsed()
    .some((extension) => /meshopt|draco|quantization/i.test(extension.extensionName));
  const outputBytes = bytes.byteLength;
  const avgVerts = vertexOffset / meshletCount;
  const avgTris = meshletTriangleTotal / meshletCount;

  const result = {
    input: path.resolve(inputPath),
    output: path.resolve(outputPath),
    inputBytes,
    outputBytes,
    primitives: primitives.length,
    materials: materialCount,
    sourceTriangles: geometry.sourceTriangles,
    sourceVertices: geometry.sourceVertices,
    uniqueVertices: vertexCount,
    meshlets: meshletCount,
    meshletVertices: meshletVertices.length,
    meshletTriangleBytes: triangleBytes.length,
    averageVerticesPerMeshlet: Number(avgVerts.toFixed(2)),
    averageTrianglesPerMeshlet: Number(avgTris.toFixed(2)),
    degenerateCones,
    generatedFlatNormals: geometry.generatedFlatNormals,
    skippedPrimitives: geometry.skippedPrimitives,
    mirroredNodes: geometry.mirroredNodes,
    ratio: Number((outputBytes / inputBytes).toFixed(3)),
    layout,
    flags,
    bounds: { min, max, radius },
    meshletTriangleTotal,
    warnings,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  const pad = (n) => n.toLocaleString('en-US');
  console.log(`packed ${path.basename(inputPath)} -> ${outputPath}`);
  console.log(
    `  input      ${pad(geometry.sourceTriangles)} tris · ${pad(geometry.sourceVertices)} verts · ` +
      `${primitives.length} primitives · ${materialCount} materials`,
  );
  console.log(`  vertices   ${pad(vertexCount)} unique (deduped from ${pad(geometry.sourceVertices)})`);
  console.log(
    `  meshlets   ${pad(meshletCount)} · avg ${avgVerts.toFixed(1)} verts / ${avgTris.toFixed(1)} tris`,
  );
  const sizeWord =
    outputBytes < inputBytes
      ? `${(inputBytes / outputBytes).toFixed(2)}x smaller than`
      : `${(outputBytes / inputBytes).toFixed(2)}x larger than`;
  console.log(`  output     ${kb(outputBytes)}  (${sizeWord} the ${kb(inputBytes)} source)`);
  if (sourceIsCompressed) {
    // Say it plainly: comparing against a meshopt/DRACO-compressed container is not a fair fight.
    console.log('             note: the source GLB is meshopt-compressed; .ogmesh is raw, GPU-ready data');
  }
  if (degenerateCones > 0) console.log(`  cones      ${pad(degenerateCones)} degenerate (cutoff pinned to 1.0)`);
  if (geometry.generatedFlatNormals > 0) {
    console.log(`  normals    ${geometry.generatedFlatNormals} primitive(s) had none: flat normals generated`);
  }
  if (geometry.mirroredNodes > 0) console.log(`  winding    ${geometry.mirroredNodes} mirrored node(s) flipped`);
  for (const warning of [...new Set(warnings)].slice(0, 8)) console.error(`warning: ${warning}`);
}

main().catch((error) => {
  console.error(`pack-meshlets failed: ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof Error && error.stack && process.env.OGMESH_DEBUG) console.error(error.stack);
  process.exitCode = 1;
});
