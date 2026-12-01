/**
 * ProceduralMeshlets.ts — Zero-dependency runtime `.ogmesh` v1 builder and procedural racing assets.
 *
 * Emits bit-exact version-1 `.ogmesh` binaries that pass `parseOgMesh()` identically to offline
 * `tools/pack-meshlets.mjs` output, so both procedural assets (sculpted GT car, 10-spoke wheels,
 * stepped skyscrapers, streetlamps, road deck) and real packed Open-Grid GLBs run through the
 * exact same GPU-driven meshlet culling + single indirect draw pipeline.
 */
import {
  MATERIAL_STRIDE,
  MESHLET_DESC_STRIDE,
  MESH_VERTEX_STRIDE,
  OGMESH_ALIGNMENT,
  OGMESH_FLAG_HAS_NORMALS,
  OGMESH_FLAG_HAS_UVS,
  OGMESH_HEADER_BYTES,
  OGMESH_MAGIC,
  OGMESH_VERSION,
  parseOgMesh,
  type ParsedOgMesh,
} from './MeshletAsset.ts';
import type { Vec3Tuple } from './Math.ts';

export interface OgMaterialDef {
  /** Linear RGBA base colour factor. */
  baseColor: readonly [number, number, number, number];
  metallic: number;
  roughness: number;
  /** Scalar emissive multiplier (or clearcoat boost when negative? Always >= 0). */
  emissive: number;
  /** Clearcoat factor in [0, 1] stored in pbrParams.w. */
  clearcoat?: number;
}

export interface RawPrimitive {
  /** Interleaved flat positions [x, y, z, ...]. */
  positions: number[];
  /** Interleaved flat normals [nx, ny, nz, ...]. */
  normals: number[];
  /** Interleaved flat UVs [u, v, ...]. */
  uvs: number[];
  /** Triangle index list (length multiple of 3). */
  indices: number[];
  materialIndex: number;
}

function align16(v: number): number {
  return (v + (OGMESH_ALIGNMENT - 1)) & ~(OGMESH_ALIGNMENT - 1);
}

function align4(v: number): number {
  return (v + 3) & ~3;
}

interface BuiltMeshlet {
  globalVerts: number[];
  localTris: number[];
  materialIndex: number;
  center: [number, number, number];
  radius: number;
  coneAxis: [number, number, number];
  coneCutoff: number;
}

/**
 * Packs indexed primitives into a spec-compliant v1 `.ogmesh` ArrayBuffer.
 * Clusters triangles greedily into meshlets of <= `maxVerts` (64) and <= `maxTris` (124),
 * computing tight bounding spheres and normal cones (pinning degenerate cones to cutoff = 1.0).
 */
export function buildOgMeshFromPrimitives(
  primitives: readonly RawPrimitive[],
  materials: readonly OgMaterialDef[],
  maxVerts = 64,
  maxTris = 124,
): ArrayBuffer {
  const safeMaxVerts = Math.min(255, Math.max(3, maxVerts));
  const safeMaxTris = Math.min(255, Math.max(1, maxTris));

  const globalPos: number[] = [];
  const globalNorm: number[] = [];
  const globalUv: number[] = [];
  const meshlets: BuiltMeshlet[] = [];

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const finalizeMeshlet = (
    localVerts: number[],
    localTris: number[],
    materialIndex: number,
  ): void => {
    if (localTris.length === 0) return;

    // AABB centre -> bounding sphere enclosing every vertex of the meshlet
    let lx0 = Infinity;
    let ly0 = Infinity;
    let lz0 = Infinity;
    let lx1 = -Infinity;
    let ly1 = -Infinity;
    let lz1 = -Infinity;
    for (let i = 0; i < localVerts.length; i++) {
      const vi = localVerts[i] * 3;
      const x = globalPos[vi];
      const y = globalPos[vi + 1];
      const z = globalPos[vi + 2];
      if (x < lx0) lx0 = x;
      if (y < ly0) ly0 = y;
      if (z < lz0) lz0 = z;
      if (x > lx1) lx1 = x;
      if (y > ly1) ly1 = y;
      if (z > lz1) lz1 = z;
    }
    const cx = 0.5 * (lx0 + lx1);
    const cy = 0.5 * (ly0 + ly1);
    const cz = 0.5 * (lz0 + lz1);
    let r2 = 0;
    for (let i = 0; i < localVerts.length; i++) {
      const vi = localVerts[i] * 3;
      const dx = globalPos[vi] - cx;
      const dy = globalPos[vi + 1] - cy;
      const dz = globalPos[vi + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) r2 = d2;
    }
    const radius = Math.sqrt(r2);

    // Normal cone from triangle face normals
    let ax = 0;
    let ay = 0;
    let az = 0;
    const faceNormals: number[] = [];
    for (let t = 0; t < localTris.length; t += 3) {
      const i0 = localVerts[localTris[t]] * 3;
      const i1 = localVerts[localTris[t + 1]] * 3;
      const i2 = localVerts[localTris[t + 2]] * 3;
      const e1x = globalPos[i1] - globalPos[i0];
      const e1y = globalPos[i1 + 1] - globalPos[i0 + 1];
      const e1z = globalPos[i1 + 2] - globalPos[i0 + 2];
      const e2x = globalPos[i2] - globalPos[i0];
      const e2y = globalPos[i2 + 1] - globalPos[i0 + 1];
      const e2z = globalPos[i2 + 2] - globalPos[i0 + 2];
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz);
      if (nl > 1e-10) {
        nx /= nl;
        ny /= nl;
        nz /= nl;
        ax += nx;
        ay += ny;
        az += nz;
        faceNormals.push(nx, ny, nz);
      }
    }

    let coneAxis: [number, number, number] = [0, 0, 1];
    let coneCutoff = 1.0; // degenerate = never cone-cull
    const al = Math.hypot(ax, ay, az);
    if (al > 1e-5 && faceNormals.length > 0) {
      ax /= al;
      ay /= al;
      az /= al;
      let minDot = 1.0;
      for (let i = 0; i < faceNormals.length; i += 3) {
        const d = ax * faceNormals[i] + ay * faceNormals[i + 1] + az * faceNormals[i + 2];
        if (d < minDot) minDot = d;
      }
      if (minDot > 0.1) {
        // Meshopt convention: sin(halfAngle) = sqrt(1 - minDot^2); backface cull when dot(axis, viewDir) >= cutoff
        const sinHalf = Math.sqrt(Math.max(0, 1 - minDot * minDot));
        coneAxis = [ax, ay, az];
        coneCutoff = Math.min(0.99, sinHalf + 0.02);
      }
    }

    meshlets.push({
      globalVerts: localVerts,
      localTris,
      materialIndex,
      center: [cx, cy, cz],
      radius,
      coneAxis,
      coneCutoff,
    });
  };

  for (const prim of primitives) {
    const baseVertex = globalPos.length / 3;
    const vertCount = prim.positions.length / 3;
    for (let i = 0; i < vertCount; i++) {
      const px = prim.positions[i * 3];
      const py = prim.positions[i * 3 + 1];
      const pz = prim.positions[i * 3 + 2];
      globalPos.push(px, py, pz);
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;

      const nx = prim.normals[i * 3] ?? 0;
      const ny = prim.normals[i * 3 + 1] ?? 1;
      const nz = prim.normals[i * 3 + 2] ?? 0;
      const nl = Math.hypot(nx, ny, nz) || 1;
      globalNorm.push(nx / nl, ny / nl, nz / nl);
      globalUv.push(prim.uvs[i * 2] ?? 0, prim.uvs[i * 2 + 1] ?? 0);
    }

    let localVerts: number[] = [];
    let localTris: number[] = [];
    let vertMap = new Map<number, number>();

    for (let t = 0; t + 2 < prim.indices.length; t += 3) {
      const g0 = baseVertex + prim.indices[t];
      const g1 = baseVertex + prim.indices[t + 1];
      const g2 = baseVertex + prim.indices[t + 2];
      let needed = 0;
      if (!vertMap.has(g0)) needed++;
      if (!vertMap.has(g1) && g1 !== g0) needed++;
      if (!vertMap.has(g2) && g2 !== g0 && g2 !== g1) needed++;

      if (localTris.length / 3 >= safeMaxTris || localVerts.length + needed > safeMaxVerts) {
        finalizeMeshlet(localVerts, localTris, prim.materialIndex);
        localVerts = [];
        localTris = [];
        vertMap = new Map<number, number>();
      }

      const addLocal = (g: number): number => {
        let l = vertMap.get(g);
        if (l === undefined) {
          l = localVerts.length;
          localVerts.push(g);
          vertMap.set(g, l);
        }
        return l;
      };
      localTris.push(addLocal(g0), addLocal(g1), addLocal(g2));
    }
    if (localTris.length > 0) {
      finalizeMeshlet(localVerts, localTris, prim.materialIndex);
    }
  }

  const vertexCount = globalPos.length / 3;
  const meshletCount = meshlets.length;
  const materialCount = Math.max(1, materials.length);

  let meshletVerticesCount = 0;
  let meshletTrianglesBytes = 0;
  for (const m of meshlets) {
    meshletVerticesCount += m.globalVerts.length;
    meshletTrianglesBytes += align4(m.localTris.length);
  }

  if (!Number.isFinite(minX)) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 0;
  }
  const bcx = 0.5 * (minX + maxX);
  const bcy = 0.5 * (minY + maxY);
  const bcz = 0.5 * (minZ + maxZ);
  let boundsRadius = 0;
  for (let i = 0; i < vertexCount; i++) {
    const dx = globalPos[i * 3] - bcx;
    const dy = globalPos[i * 3 + 1] - bcy;
    const dz = globalPos[i * 3 + 2] - bcz;
    const d = Math.hypot(dx, dy, dz);
    if (d > boundsRadius) boundsRadius = d;
  }

  const offVerts = OGMESH_HEADER_BYTES;
  const offDescs = align16(offVerts + vertexCount * MESH_VERTEX_STRIDE);
  const offMVerts = align16(offDescs + meshletCount * MESHLET_DESC_STRIDE);
  const offMTris = align16(offMVerts + meshletVerticesCount * 4);
  const offMats = align16(offMTris + meshletTrianglesBytes);
  const totalBytes = align16(offMats + materialCount * MATERIAL_STRIDE);

  const out = new ArrayBuffer(totalBytes);
  const dv = new DataView(out);
  dv.setUint32(0, OGMESH_MAGIC, true);
  dv.setUint32(4, OGMESH_VERSION, true);
  dv.setUint32(8, vertexCount, true);
  dv.setUint32(12, meshletCount, true);
  dv.setUint32(16, meshletVerticesCount, true);
  dv.setUint32(20, meshletTrianglesBytes, true);
  dv.setUint32(24, materialCount, true);
  dv.setUint32(28, OGMESH_FLAG_HAS_NORMALS | OGMESH_FLAG_HAS_UVS, true);
  dv.setFloat32(32, minX, true);
  dv.setFloat32(36, minY, true);
  dv.setFloat32(40, minZ, true);
  dv.setFloat32(44, boundsRadius, true);
  dv.setFloat32(48, maxX, true);
  dv.setFloat32(52, maxY, true);
  dv.setFloat32(56, maxZ, true);
  dv.setFloat32(60, 0, true);

  const vertsF32 = new Float32Array(out, offVerts, vertexCount * 8);
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 8;
    vertsF32[o] = globalPos[i * 3];
    vertsF32[o + 1] = globalPos[i * 3 + 1];
    vertsF32[o + 2] = globalPos[i * 3 + 2];
    vertsF32[o + 3] = globalUv[i * 2];
    vertsF32[o + 4] = globalNorm[i * 3];
    vertsF32[o + 5] = globalNorm[i * 3 + 1];
    vertsF32[o + 6] = globalNorm[i * 3 + 2];
    vertsF32[o + 7] = globalUv[i * 2 + 1];
  }

  const descF32 = new Float32Array(out, offDescs, meshletCount * 12);
  const descU32 = new Uint32Array(out, offDescs, meshletCount * 12);
  const mVertsU32 = new Uint32Array(out, offMVerts, meshletVerticesCount);
  const mTrisU8 = new Uint8Array(out, offMTris, meshletTrianglesBytes);

  let vCursor = 0;
  let tByteCursor = 0;
  for (let i = 0; i < meshletCount; i++) {
    const m = meshlets[i];
    const base = i * 12;
    descF32[base] = m.center[0];
    descF32[base + 1] = m.center[1];
    descF32[base + 2] = m.center[2];
    descF32[base + 3] = m.radius;
    descF32[base + 4] = m.coneAxis[0];
    descF32[base + 5] = m.coneAxis[1];
    descF32[base + 6] = m.coneAxis[2];
    descF32[base + 7] = m.coneCutoff;
    descU32[base + 8] = vCursor;
    descU32[base + 9] = tByteCursor;
    const triCount = m.localTris.length / 3;
    descU32[base + 10] = (m.globalVerts.length & 0xff) | ((triCount & 0xff) << 8) | ((m.materialIndex & 0xffff) << 16);
    descU32[base + 11] = 0;

    for (let k = 0; k < m.globalVerts.length; k++) {
      mVertsU32[vCursor++] = m.globalVerts[k];
    }
    for (let k = 0; k < m.localTris.length; k++) {
      mTrisU8[tByteCursor + k] = m.localTris[k];
    }
    tByteCursor += align4(m.localTris.length);
  }

  const matsF32 = new Float32Array(out, offMats, materialCount * 8);
  const matList: readonly OgMaterialDef[] =
    materials.length > 0
      ? materials
      : [{ baseColor: [0.8, 0.8, 0.8, 1], metallic: 0, roughness: 0.5, emissive: 0, clearcoat: 0 }];
  for (let i = 0; i < matList.length; i++) {
    const mat = matList[i];
    const o = i * 8;
    matsF32[o] = mat.baseColor[0];
    matsF32[o + 1] = mat.baseColor[1];
    matsF32[o + 2] = mat.baseColor[2];
    matsF32[o + 3] = mat.baseColor[3];
    matsF32[o + 4] = mat.metallic;
    matsF32[o + 5] = mat.roughness;
    matsF32[o + 6] = mat.emissive;
    matsF32[o + 7] = mat.clearcoat ?? 0;
  }

  return out;
}

// --------------------------------------------------------------------------- Geometry builders
class PrimBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly indices: number[] = [];
  readonly materialIndex: number;

  constructor(materialIndex: number) {
    this.materialIndex = materialIndex;
  }

  pushVertex(p: Vec3Tuple, n: Vec3Tuple, u = 0, v = 0): number {
    const idx = this.positions.length / 3;
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(u, v);
    return idx;
  }

  quad(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d: Vec3Tuple, outwardHint?: Vec3Tuple): void {
    const e1x = b[0] - a[0];
    const e1y = b[1] - a[1];
    const e1z = b[2] - a[2];
    const e2x = c[0] - a[0];
    const e2y = c[1] - a[1];
    const e2z = c[2] - a[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-8) return;
    nx /= nl;
    ny /= nl;
    nz /= nl;

    let flip = false;
    if (outwardHint) {
      const cx = (a[0] + b[0] + c[0] + d[0]) * 0.25 - outwardHint[0];
      const cy = (a[1] + b[1] + c[1] + d[1]) * 0.25 - outwardHint[1];
      const cz = (a[2] + b[2] + c[2] + d[2]) * 0.25 - outwardHint[2];
      if (nx * cx + ny * cy + nz * cz < 0) {
        flip = true;
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
    }

    const n: Vec3Tuple = [nx, ny, nz];
    const i0 = this.pushVertex(a, n, 0, 0);
    const i1 = this.pushVertex(b, n, 1, 0);
    const i2 = this.pushVertex(c, n, 1, 1);
    const i3 = this.pushVertex(d, n, 0, 1);
    if (flip) {
      this.indices.push(i0, i2, i1, i0, i3, i2);
    } else {
      this.indices.push(i0, i1, i2, i0, i2, i3);
    }
  }

  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): void {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const v = (dx: number, dy: number, dz: number): Vec3Tuple => [cx + dx * hx, cy + dy * hy, cz + dz * hz];
    const hint: Vec3Tuple = [cx, cy, cz];
    this.quad(v(1, -1, 1), v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), hint);
    this.quad(v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1), hint);
    this.quad(v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), v(-1, 1, -1), hint);
    this.quad(v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1), hint);
    this.quad(v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1), hint);
    this.quad(v(1, -1, -1), v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1), hint);
  }

  /** Extrudes a symmetric loft along Z (`stations`: [z, yBottom, yBelt, yRoof, halfWBottom, halfWBelt, halfWRoof]). */
  loftCarBody(stations: ReadonlyArray<readonly [number, number, number, number, number, number, number]>): void {
    const ring = (s: readonly [number, number, number, number, number, number, number]): Vec3Tuple[] => {
      const [z, yb, ym, yr, wb, wm, wr] = s;
      return [
        [-wb, yb, z],
        [-wm, ym, z],
        [-wr, yr, z],
        [wr, yr, z],
        [wm, ym, z],
        [wb, yb, z],
      ];
    };
    const center: Vec3Tuple = [0, 0.55, 0];
    for (let i = 0; i < stations.length - 1; i++) {
      const r0 = ring(stations[i]);
      const r1 = ring(stations[i + 1]);
      for (let k = 0; k < r0.length; k++) {
        const kn = (k + 1) % r0.length;
        this.quad(r0[k], r0[kn], r1[kn], r1[k], center);
      }
    }
    // Front cap (station 0) and rear cap (last station)
    const first = ring(stations[0]);
    const last = ring(stations[stations.length - 1]);
    this.quad(first[0], first[1], first[4], first[5], center);
    this.quad(first[1], first[2], first[3], first[4], center);
    this.quad(last[0], last[1], last[4], last[5], center);
    this.quad(last[1], last[2], last[3], last[4], center);
  }

  cylinderX(cx: number, cy: number, cz: number, radius: number, width: number, segments = 24): void {
    const hw = width * 0.5;
    const hint: Vec3Tuple = [cx, cy, cz];
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0) * radius;
      const s0 = Math.sin(a0) * radius;
      const c1 = Math.cos(a1) * radius;
      const s1 = Math.sin(a1) * radius;
      const p0: Vec3Tuple = [cx - hw, cy + s0, cz + c0];
      const p1: Vec3Tuple = [cx - hw, cy + s1, cz + c1];
      const p2: Vec3Tuple = [cx + hw, cy + s1, cz + c1];
      const p3: Vec3Tuple = [cx + hw, cy + s0, cz + c0];
      this.quad(p0, p1, p2, p3, hint);
      // Outer and inner disc caps (triangles as degenerate quads or explicit tris)
      const cOut: Vec3Tuple = [cx + hw, cy, cz];
      const cIn: Vec3Tuple = [cx - hw, cy, cz];
      const i0 = this.pushVertex(cOut, [1, 0, 0], 0.5, 0.5);
      const i1 = this.pushVertex(p3, [1, 0, 0], 0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0));
      const i2 = this.pushVertex(p2, [1, 0, 0], 0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1));
      this.indices.push(i0, i1, i2);
      const j0 = this.pushVertex(cIn, [-1, 0, 0], 0.5, 0.5);
      const j1 = this.pushVertex(p1, [-1, 0, 0], 0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1));
      const j2 = this.pushVertex(p0, [-1, 0, 0], 0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0));
      this.indices.push(j0, j1, j2);
    }
  }

  toPrimitive(): RawPrimitive {
    return {
      positions: this.positions,
      normals: this.normals,
      uvs: this.uvs,
      indices: this.indices,
      materialIndex: this.materialIndex,
    };
  }
}

/** Unit cube [-1, 1] packed as a single meshlet (for city deck & instanced towers). */
export function buildUnitCubeOgMesh(): ParsedOgMesh {
  const b = new PrimBuilder(0);
  b.box(0, 0, 0, 2, 2, 2);
  const buf = buildOgMeshFromPrimitives(
    [b.toPrimitive()],
    [{ baseColor: [1, 1, 1, 1], metallic: 0.05, roughness: 0.55, emissive: 0, clearcoat: 0 }],
  );
  return parseOgMesh(buf);
}

/** Stepped architectural skyline tower [-1, 1] x [-1, 1] x [-1, 1] with base podium + crown. */
export function buildTowerOgMesh(): ParsedOgMesh {
  const body = new PrimBuilder(0);
  const trim = new PrimBuilder(1);
  // Main lower-mid shaft
  body.box(0, -0.1, 0, 2.0, 1.8, 2.0);
  // Upper stepped setback
  body.box(0, 0.85, 0, 1.56, 0.30, 1.56);
  // Rooftop mechanical crown + parapet trim
  trim.box(0, 0.99, 0, 0.95, 0.08, 0.95);
  trim.box(0, 0.805, 0, 2.04, 0.03, 2.04);

  const buf = buildOgMeshFromPrimitives(
    [body.toPrimitive(), trim.toPrimitive()],
    [
      { baseColor: [1, 1, 1, 1], metallic: 0.12, roughness: 0.48, emissive: 0, clearcoat: 0.15 },
      { baseColor: [0.16, 0.18, 0.22, 1], metallic: 0.35, roughness: 0.42, emissive: 0, clearcoat: 0.0 },
    ],
  );
  return parseOgMesh(buf);
}

/** Sculpted multi-material GT sports car (forward = -Z, wheels sit separately at y = 0.34). */
export function buildSportsCarOgMesh(): ParsedOgMesh {
  // Material slots:
  // 0 = metallic clearcoat body paint
  // 1 = dark tinted cabin glass
  // 2 = forged carbon splitter / diffuser / wing / grille
  // 3 = HDR LED headlights
  // 4 = HDR LED full-width brake/tail bar
  // 5 = brushed alloy exhaust & accents
  const body = new PrimBuilder(0);
  const glass = new PrimBuilder(1);
  const carbon = new PrimBuilder(2);
  const headlights = new PrimBuilder(3);
  const taillights = new PrimBuilder(4);
  const metal = new PrimBuilder(5);

  // Lower sculpted GT wedge hull (z from -2.28 front to +2.25 rear)
  body.loftCarBody([
    [-2.28, 0.18, 0.42, 0.48, 0.78, 0.88, 0.74], // nose tip
    [-1.85, 0.16, 0.56, 0.64, 0.92, 0.98, 0.86], // front fenders
    [-1.15, 0.16, 0.68, 0.76, 0.96, 1.00, 0.88], // hood / cowl
    [-0.55, 0.17, 0.74, 0.82, 0.94, 0.98, 0.88], // front doors
    [0.55, 0.17, 0.78, 0.86, 0.96, 1.02, 0.90], // rear haunches
    [1.45, 0.19, 0.82, 0.92, 0.98, 1.04, 0.92], // wide rear fenders
    [2.15, 0.24, 0.78, 0.86, 0.90, 0.98, 0.86], // rear deck
    [2.26, 0.28, 0.70, 0.78, 0.82, 0.90, 0.78], // tail fascia
  ]);

  // Greenhouse canopy (tinted glass + painted roof cap)
  glass.loftCarBody([
    [-0.95, 0.72, 0.76, 0.78, 0.74, 0.72, 0.68],
    [-0.25, 0.76, 1.06, 1.18, 0.82, 0.72, 0.60],
    [0.62, 0.80, 1.08, 1.20, 0.82, 0.72, 0.60],
    [1.45, 0.84, 0.92, 0.96, 0.76, 0.70, 0.62],
  ]);
  // Painted roof panel sitting slightly proud of glass
  body.box(0, 1.185, 0.18, 1.14, 0.045, 0.92);

  // Side mirrors
  body.box(-0.96, 0.86, -0.52, 0.22, 0.09, 0.16);
  body.box(0.96, 0.86, -0.52, 0.22, 0.09, 0.16);

  // Carbon aero: front splitter, side skirts, rear diffuser + fins, swan-neck GT wing
  carbon.box(0, 0.13, -2.18, 1.88, 0.05, 0.44); // front splitter
  carbon.box(0, 0.34, -2.26, 1.18, 0.22, 0.08); // front grille intake
  carbon.box(-0.96, 0.15, 0.05, 0.10, 0.07, 2.35); // left skirt
  carbon.box(0.96, 0.15, 0.05, 0.10, 0.07, 2.35); // right skirt
  carbon.box(0, 0.21, 2.18, 1.66, 0.18, 0.28); // rear diffuser
  for (const fx of [-0.52, -0.22, 0.22, 0.52]) {
    carbon.box(fx, 0.21, 2.26, 0.04, 0.18, 0.20);
  }
  // GT rear wing + uprights + endplates
  carbon.box(0, 1.15, 2.08, 1.88, 0.045, 0.30);
  carbon.box(-0.46, 0.98, 2.02, 0.045, 0.32, 0.16);
  carbon.box(0.46, 0.98, 2.02, 0.045, 0.32, 0.16);
  carbon.box(-0.95, 1.14, 2.08, 0.04, 0.22, 0.36);
  carbon.box(0.95, 1.14, 2.08, 0.04, 0.22, 0.36);

  // Dual sculpted LED headlights (high HDR emissive)
  headlights.box(-0.66, 0.51, -2.16, 0.42, 0.10, 0.24);
  headlights.box(0.66, 0.51, -2.16, 0.42, 0.10, 0.24);

  // Full-width LED rear light bar + corner brake pods
  taillights.box(0, 0.72, 2.25, 1.74, 0.065, 0.06);
  taillights.box(-0.72, 0.62, 2.24, 0.30, 0.11, 0.07);
  taillights.box(0.72, 0.62, 2.24, 0.30, 0.11, 0.07);

  // Quad chrome exhaust tips
  for (const ex of [-0.40, -0.28, 0.28, 0.40]) {
    metal.box(ex, 0.26, 2.29, 0.08, 0.08, 0.12);
  }

  const materials: OgMaterialDef[] = [
    { baseColor: [0.68, 0.022, 0.032, 1], metallic: 0.72, roughness: 0.22, emissive: 0.0, clearcoat: 1.0 },
    { baseColor: [0.015, 0.022, 0.038, 1], metallic: 0.10, roughness: 0.06, emissive: 0.0, clearcoat: 1.0 },
    { baseColor: [0.032, 0.035, 0.042, 1], metallic: 0.18, roughness: 0.34, emissive: 0.0, clearcoat: 0.35 },
    { baseColor: [1.0, 0.94, 0.82, 1], metallic: 0.0, roughness: 0.10, emissive: 10.5, clearcoat: 0.5 },
    { baseColor: [1.0, 0.05, 0.02, 1], metallic: 0.0, roughness: 0.12, emissive: 7.5, clearcoat: 0.5 },
    { baseColor: [0.82, 0.84, 0.88, 1], metallic: 0.95, roughness: 0.18, emissive: 0.0, clearcoat: 0.2 },
  ];

  const buf = buildOgMeshFromPrimitives(
    [
      body.toPrimitive(),
      glass.toPrimitive(),
      carbon.toPrimitive(),
      headlights.toPrimitive(),
      taillights.toPrimitive(),
      metal.toPrimitive(),
    ],
    materials,
  );
  return parseOgMesh(buf);
}

/** Detailed racing wheel + tyre + 10-spoke alloy rim + brake rotor (radius = 0.34 m, width = 0.28 m). */
export function buildWheelOgMesh(): ParsedOgMesh {
  const tyre = new PrimBuilder(0);
  const rim = new PrimBuilder(1);
  const rotor = new PrimBuilder(2);

  tyre.cylinderX(0, 0, 0, 0.34, 0.28, 22);
  rim.cylinderX(0, 0, 0, 0.23, 0.295, 16);
  // 5 twin spokes on both faces
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const cy = Math.sin(a) * 0.11;
    const cz = Math.cos(a) * 0.11;
    rim.box(0.0, cy, cz, 0.305, 0.042, 0.042);
  }
  rotor.cylinderX(-0.04, 0, 0, 0.175, 0.05, 14);

  const buf = buildOgMeshFromPrimitives(
    [tyre.toPrimitive(), rim.toPrimitive(), rotor.toPrimitive()],
    [
      { baseColor: [0.025, 0.026, 0.030, 1], metallic: 0.02, roughness: 0.82, emissive: 0, clearcoat: 0 },
      { baseColor: [0.78, 0.80, 0.84, 1], metallic: 0.92, roughness: 0.22, emissive: 0, clearcoat: 0.4 },
      { baseColor: [0.46, 0.44, 0.44, 1], metallic: 0.88, roughness: 0.36, emissive: 0, clearcoat: 0 },
    ],
  );
  return parseOgMesh(buf);
}

/** Roadside streetlamp post + arm + emissive sodium/LED luminaire (origin at base y = 0, height = 8.4 m). */
export function buildStreetLampOgMesh(): ParsedOgMesh {
  const pole = new PrimBuilder(0);
  const bulb = new PrimBuilder(1);
  pole.box(0, 4.1, 0, 0.22, 8.2, 0.22); // mast
  pole.box(1.2, 8.15, 0, 2.5, 0.14, 0.16); // horizontal arm reaching over road (+X local)
  pole.box(2.35, 8.12, 0, 0.56, 0.12, 0.28); // housing
  bulb.box(2.35, 8.02, 0, 0.48, 0.07, 0.22); // glowing lamp face

  const buf = buildOgMeshFromPrimitives(
    [pole.toPrimitive(), bulb.toPrimitive()],
    [
      { baseColor: [0.09, 0.10, 0.12, 1], metallic: 0.78, roughness: 0.36, emissive: 0, clearcoat: 0 },
      { baseColor: [1.0, 0.76, 0.42, 1], metallic: 0.0, roughness: 0.1, emissive: 9.0, clearcoat: 0 },
    ],
  );
  return parseOgMesh(buf);
}
