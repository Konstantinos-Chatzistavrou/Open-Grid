/**
 * MeshletAsset.ts — zero-dependency parser + GPU uploader for `.ogmesh` meshlet containers (v1 & v2).
 *
 * v1 Layout (all section starts are `ceil16` of the previous section's end):
 *   header       64 B                       magic / version / counts / flags / bounds
 *   vertices     vertexCount          * 32 B  interleaved MeshVertex (posU, normV)
 *   meshletDesc  meshletCount         * 48 B  MeshletDesc (boundsSphere, coneAxisCutoff, countsOffsets)
 *   meshletVerts meshletVerticesCount *  4 B  Uint32Array, local -> global vertex index
 *   meshletTris  meshletTrianglesBytes    B   triangleByteOffset % 4 === 0 per meshlet
 *   materials    materialCount        * 32 B  base PBR header (baseColorFactor, pbrParams)
 *
 * v2 Extensions (strictly backward-compatible; v1 files synthesize default LOD meta on parse):
 *   lodMeta      meshletCount         * 32 B  MeshletLodMeta (parentBounds, lodParams) [when FLAG_HAS_LOD_DAG]
 *   tangents     vertexCount          * 16 B  vec4<f32> tangent.xyz + handedness.w    [when FLAG_HAS_TANGENTS]
 *
 * This module must stay dependency-free (no imports) and must not touch WebGPU at import time:
 * tools/verify-meshlets.mjs and tools/test-renderer.mjs load it directly under Node's type stripping.
 */

// --------------------------------------------------------------------------- format constants
/** ASCII 'GMSH' read as a little-endian u32. */
export const OGMESH_MAGIC = 0x48534d47;
export const OGMESH_VERSION = 1;
export const OGMESH_VERSION_2 = 2;
/** Interleaved vertex record: vec4<f32> posU + vec4<f32> normV. */
export const MESH_VERTEX_STRIDE = 32;
/** Meshlet descriptor: 3 x vec4 (boundsSphere, coneAxisCutoff, countsOffsets). */
export const MESHLET_DESC_STRIDE = 48;
/** Material record: vec4<f32> baseColorFactor + vec4<f32> pbrParams. */
export const MATERIAL_STRIDE = 32;
/** Meshlet LOD DAG record (v2): vec4<f32> parentBounds + vec4<f32> (clusterErr, parentErr, lodLevel, flags). */
export const MESHLET_LOD_META_STRIDE = 32;
/** Per-vertex tangent record (v2 optional): vec4<f32> (tx, ty, tz, sign). */
export const MESH_TANGENT_STRIDE = 16;
/** Fixed header size; already 16-byte aligned. */
export const OGMESH_HEADER_BYTES = 64;
/** Section alignment of every payload block in the file. */
export const OGMESH_ALIGNMENT = 16;

/** Header `flags` bit 0: the file carries usable normals. */
export const OGMESH_FLAG_HAS_NORMALS = 1 << 0;
/** Header `flags` bit 1: the file carries authored UVs (not the (0, 0) fallback). */
export const OGMESH_FLAG_HAS_UVS = 1 << 1;
/** Header `flags` bit 2: v2 trailing `lodMeta` section with hierarchical meshlet LOD error bounds. */
export const OGMESH_FLAG_HAS_LOD_DAG = 1 << 2;
/** Header `flags` bit 3: v2 trailing `tangents` section (vec4<f32> per vertex). */
export const OGMESH_FLAG_HAS_TANGENTS = 1 << 3;

/** `countsOffsets.z` packs the per-meshlet counts into bytes. */
export const MESH_MAX_VERTICES = 0xff;
export const MESH_MAX_TRIANGLES = 0xff;

export type Vec3Tuple = readonly [number, number, number];

export interface OgMeshHeader {
  readonly version: number;
  readonly vertexCount: number;
  readonly meshletCount: number;
  readonly meshletVerticesCount: number;
  readonly meshletTrianglesBytes: number;
  readonly materialCount: number;
  readonly flags: number;
  readonly hasNormals: boolean;
  readonly hasUVs: boolean;
  readonly hasLodDag: boolean;
  readonly hasTangents: boolean;
  readonly boundsMin: Vec3Tuple;
  readonly boundsRadius: number;
  readonly boundsMax: Vec3Tuple;
}

export interface OgMeshSections {
  readonly vertices: number;
  readonly meshletDescriptors: number;
  readonly meshletVertices: number;
  readonly meshletTriangles: number;
  readonly materials: number;
  readonly lodMeta: number;
  readonly tangents: number;
  readonly totalBytes: number;
}

export interface OgMeshSectionBytes {
  readonly vertices: number;
  readonly meshletDescriptors: number;
  readonly meshletVertices: number;
  readonly meshletTriangles: number;
  readonly materials: number;
  readonly lodMeta: number;
  readonly tangents: number;
}

export interface ParsedOgMesh {
  readonly magic: number;
  readonly header: OgMeshHeader;
  readonly sections: OgMeshSections;
  readonly sectionBytes: OgMeshSectionBytes;
  readonly byteLength: number;
  readonly vertices: Float32Array;
  readonly meshletDescs: Uint32Array;
  readonly meshletDescsF32: Float32Array;
  readonly meshletVertices: Uint32Array;
  readonly meshletTriangles: Uint8Array;
  readonly materials: Float32Array;
  /** `meshletCount * 8` floats: parentBounds.xyzw, (clusterError, parentError, lodLevel, matFlags). */
  readonly lodMeta: Float32Array;
  /** Optional `vertexCount * 4` floats: tangent.xyz + sign.w (empty when !hasTangents). */
  readonly tangents: Float32Array;
  readonly buffer: ArrayBuffer;
}

export interface MeshletDescView {
  readonly center: Vec3Tuple;
  readonly radius: number;
  readonly coneAxis: Vec3Tuple;
  readonly coneCutoff: number;
  readonly vertexOffset: number;
  readonly triangleByteOffset: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly materialIndex: number;
}

export interface MeshletLodMetaView {
  readonly parentCenter: Vec3Tuple;
  readonly parentRadius: number;
  readonly clusterError: number;
  readonly parentError: number;
  readonly lodLevel: number;
  readonly flags: number;
}

export interface GpuMeshletAsset {
  readonly vertexBuffer: GPUBuffer;
  readonly meshletDescBuffer: GPUBuffer;
  readonly meshletVertexBuffer: GPUBuffer;
  readonly meshletTriangleBuffer: GPUBuffer;
  readonly materialBuffer: GPUBuffer;
  readonly lodMetaBuffer: GPUBuffer;
  readonly header: OgMeshHeader;
  readonly byteLength: number;
  destroy(): void;
}

function align16(value: number): number {
  return (value + (OGMESH_ALIGNMENT - 1)) & ~(OGMESH_ALIGNMENT - 1);
}

function align4(value: number): number {
  return (value + 3) & ~3;
}

function fail(message: string): never {
  throw new Error(`ogmesh: ${message}`);
}

function assertAligned16(offset: number, what: string): void {
  if (offset % OGMESH_ALIGNMENT !== 0) {
    fail(`${what} starts at byte ${offset}, which is not ${OGMESH_ALIGNMENT}-byte aligned`);
  }
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

/**
 * Synthesizes default always-active LOD 0 metadata for v1 assets (or v2 assets without FLAG_HAS_LOD_DAG).
 */
export function buildDefaultLodMeta(meshletDescsF32: Float32Array, meshletCount: number): Float32Array {
  const out = new Float32Array(meshletCount * 8);
  for (let i = 0; i < meshletCount; i++) {
    const src = i * 12;
    const dst = i * 8;
    out[dst + 0] = meshletDescsF32[src + 0];
    out[dst + 1] = meshletDescsF32[src + 1];
    out[dst + 2] = meshletDescsF32[src + 2];
    out[dst + 3] = meshletDescsF32[src + 3];
    out[dst + 4] = 0.0; // clusterError = 0 (always passes <= threshold)
    out[dst + 5] = 1e30; // parentError = inf (always passes > threshold)
    out[dst + 6] = 0.0; // lodLevel = 0
    out[dst + 7] = 0.0; // flags = opaque
  }
  return out;
}

/**
 * Parses a v1 or v2 `.ogmesh` file. Every core typed array is a zero-copy view over `buffer`.
 */
export function parseOgMesh(buffer: ArrayBuffer): ParsedOgMesh {
  if (!(buffer instanceof ArrayBuffer)) {
    fail(`expected an ArrayBuffer, got ${Object.prototype.toString.call(buffer)}`);
  }
  if (buffer.byteLength < OGMESH_HEADER_BYTES) {
    fail(`buffer is ${buffer.byteLength} bytes, needs at least ${OGMESH_HEADER_BYTES} for the header`);
  }

  const view = new DataView(buffer);
  const magic = readU32(view, 0);
  if (magic !== OGMESH_MAGIC) {
    fail(`bad magic 0x${magic.toString(16).padStart(8, '0')} (expected 0x${OGMESH_MAGIC.toString(16)} / 'GMSH')`);
  }
  const version = readU32(view, 4);
  if (version !== OGMESH_VERSION && version !== OGMESH_VERSION_2) {
    fail(`unsupported version ${version} (this loader understands versions ${OGMESH_VERSION} and ${OGMESH_VERSION_2})`);
  }

  const vertexCount = readU32(view, 8);
  const meshletCount = readU32(view, 12);
  const meshletVerticesCount = readU32(view, 16);
  const meshletTrianglesBytes = readU32(view, 20);
  const materialCount = readU32(view, 24);
  const flags = readU32(view, 28);

  if (meshletTrianglesBytes % 4 !== 0) {
    fail(`meshletTrianglesBytes ${meshletTrianglesBytes} is not a multiple of 4`);
  }
  if (materialCount > 0x10000) {
    fail(`materialCount ${materialCount} does not fit the 16-bit materialIndex field`);
  }

  const hasLodDag = version >= OGMESH_VERSION_2 && (flags & OGMESH_FLAG_HAS_LOD_DAG) !== 0;
  const hasTangents = version >= OGMESH_VERSION_2 && (flags & OGMESH_FLAG_HAS_TANGENTS) !== 0;

  const header: OgMeshHeader = {
    version,
    vertexCount,
    meshletCount,
    meshletVerticesCount,
    meshletTrianglesBytes,
    materialCount,
    flags,
    hasNormals: (flags & OGMESH_FLAG_HAS_NORMALS) !== 0,
    hasUVs: (flags & OGMESH_FLAG_HAS_UVS) !== 0,
    hasLodDag,
    hasTangents,
    boundsMin: [view.getFloat32(32, true), view.getFloat32(36, true), view.getFloat32(40, true)],
    boundsRadius: view.getFloat32(44, true),
    boundsMax: [view.getFloat32(48, true), view.getFloat32(52, true), view.getFloat32(56, true)],
  };

  const sectionBytes: OgMeshSectionBytes = {
    vertices: vertexCount * MESH_VERTEX_STRIDE,
    meshletDescriptors: meshletCount * MESHLET_DESC_STRIDE,
    meshletVertices: meshletVerticesCount * 4,
    meshletTriangles: meshletTrianglesBytes,
    materials: materialCount * MATERIAL_STRIDE,
    lodMeta: hasLodDag ? meshletCount * MESHLET_LOD_META_STRIDE : 0,
    tangents: hasTangents ? vertexCount * MESH_TANGENT_STRIDE : 0,
  };

  const vertices = OGMESH_HEADER_BYTES;
  const meshletDescriptors = align16(vertices + sectionBytes.vertices);
  const meshletVertices = align16(meshletDescriptors + sectionBytes.meshletDescriptors);
  const meshletTriangles = align16(meshletVertices + sectionBytes.meshletVertices);
  const materials = align16(meshletTriangles + sectionBytes.meshletTriangles);
  const lodMetaOff = align16(materials + sectionBytes.materials);
  const tangentsOff = align16(lodMetaOff + sectionBytes.lodMeta);
  const totalBytes = align16(tangentsOff + sectionBytes.tangents);

  assertAligned16(vertices, 'vertex buffer');
  assertAligned16(meshletDescriptors, 'meshlet descriptor buffer');
  assertAligned16(meshletVertices, 'meshlet vertices buffer');
  assertAligned16(meshletTriangles, 'meshlet triangles buffer');
  assertAligned16(materials, 'material table');
  assertAligned16(lodMetaOff, 'lod metadata buffer');
  assertAligned16(tangentsOff, 'tangents buffer');

  if (buffer.byteLength < totalBytes) {
    fail(
      `buffer is ${buffer.byteLength} bytes but the header describes ${totalBytes} bytes ` +
        `(${vertexCount} vertices, ${meshletCount} meshlets, ${materialCount} materials, v${version})`,
    );
  }

  const sections: OgMeshSections = {
    vertices,
    meshletDescriptors,
    meshletVertices,
    meshletTriangles,
    materials,
    lodMeta: lodMetaOff,
    tangents: tangentsOff,
    totalBytes,
  };

  if (meshletVerticesCount > 0) {
    const verts = new Uint32Array(buffer, meshletVertices, meshletVerticesCount);
    for (let i = 0; i < verts.length; i++) {
      if (verts[i] >= vertexCount) {
        fail(`meshletVertices[${i}] is ${verts[i]} but vertexCount is ${vertexCount}`);
      }
    }
  }

  const meshletDescsF32 =
    meshletCount > 0 ? new Float32Array(buffer, meshletDescriptors, meshletCount * 12) : new Float32Array(0);
  const lodMeta = hasLodDag
    ? new Float32Array(buffer, lodMetaOff, meshletCount * 8)
    : buildDefaultLodMeta(meshletDescsF32, meshletCount);
  const tangents = hasTangents
    ? new Float32Array(buffer, tangentsOff, vertexCount * 4)
    : new Float32Array(0);

  const parsed: ParsedOgMesh = {
    magic,
    header,
    sections,
    sectionBytes,
    byteLength: totalBytes,
    vertices: vertexCount > 0 ? new Float32Array(buffer, vertices, vertexCount * 8) : new Float32Array(0),
    meshletDescs:
      meshletCount > 0 ? new Uint32Array(buffer, meshletDescriptors, meshletCount * 12) : new Uint32Array(0),
    meshletDescsF32,
    meshletVertices:
      meshletVerticesCount > 0 ? new Uint32Array(buffer, meshletVertices, meshletVerticesCount) : new Uint32Array(0),
    meshletTriangles:
      meshletTrianglesBytes > 0 ? new Uint8Array(buffer, meshletTriangles, meshletTrianglesBytes) : new Uint8Array(0),
    materials: materialCount > 0 ? new Float32Array(buffer, materials, materialCount * 8) : new Float32Array(0),
    lodMeta,
    tangents,
    buffer,
  };

  for (let i = 0; i < meshletCount; i++) {
    const d = readMeshletDesc(parsed, i);
    if (d.triangleByteOffset % 4 !== 0) {
      fail(`meshlet ${i} triangleByteOffset ${d.triangleByteOffset} is not a multiple of 4`);
    }
    if (d.vertexOffset + d.vertexCount > meshletVerticesCount) {
      fail(
        `meshlet ${i} vertices [${d.vertexOffset}, ${d.vertexOffset + d.vertexCount}) exceed ` +
          `meshletVerticesCount ${meshletVerticesCount}`,
      );
    }
    if (d.triangleByteOffset + d.triangleCount * 3 > meshletTrianglesBytes) {
      fail(
        `meshlet ${i} triangles [${d.triangleByteOffset}, +${d.triangleCount * 3}) exceed ` +
          `meshletTrianglesBytes ${meshletTrianglesBytes}`,
      );
    }
    if (d.vertexCount > MESH_MAX_VERTICES) {
      fail(`meshlet ${i} has ${d.vertexCount} vertices, the u8 count field allows at most ${MESH_MAX_VERTICES}`);
    }
    if (d.triangleCount > MESH_MAX_TRIANGLES) {
      fail(`meshlet ${i} has ${d.triangleCount} triangles, the u8 count field allows at most ${MESH_MAX_TRIANGLES}`);
    }
  }

  return parsed;
}

export function readMeshletDesc(mesh: ParsedOgMesh, index: number): MeshletDescView {
  if (index < 0 || index >= mesh.header.meshletCount) {
    fail(`meshlet index ${index} out of range (meshletCount ${mesh.header.meshletCount})`);
  }
  const base = index * 12;
  const f32 = mesh.meshletDescsF32;
  const u32 = mesh.meshletDescs;
  const packed = u32[base + 10];
  return {
    center: [f32[base + 0], f32[base + 1], f32[base + 2]],
    radius: f32[base + 3],
    coneAxis: [f32[base + 4], f32[base + 5], f32[base + 6]],
    coneCutoff: f32[base + 7],
    vertexOffset: u32[base + 8],
    triangleByteOffset: u32[base + 9],
    vertexCount: packed & 0xff,
    triangleCount: (packed >>> 8) & 0xff,
    materialIndex: packed >>> 16,
  };
}

export function readMeshletLodMeta(mesh: ParsedOgMesh, index: number): MeshletLodMetaView {
  if (index < 0 || index >= mesh.header.meshletCount) {
    fail(`meshlet index ${index} out of range (meshletCount ${mesh.header.meshletCount})`);
  }
  const base = index * 8;
  const m = mesh.lodMeta;
  return {
    parentCenter: [m[base + 0], m[base + 1], m[base + 2]],
    parentRadius: m[base + 3],
    clusterError: m[base + 4],
    parentError: m[base + 5],
    lodLevel: m[base + 6],
    flags: m[base + 7],
  };
}

export function uploadOgMeshToGPU(device: GPUDevice, mesh: ParsedOgMesh, labelPrefix = 'ogmesh'): GpuMeshletAsset {
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
  const create = (label: string, size: number): GPUBuffer =>
    device.createBuffer({
      label: `${labelPrefix}:${label}`,
      size: Math.max(4, align4(size)),
      usage,
    });
  const write = (buffer: GPUBuffer, data: ArrayBufferView, size: number): void => {
    if (size > 0) device.queue.writeBuffer(buffer, 0, data, 0, size);
  };

  const vertexBuffer = create('vertices', mesh.sectionBytes.vertices);
  const meshletDescBuffer = create('meshlet-descs', mesh.sectionBytes.meshletDescriptors);
  const meshletVertexBuffer = create('meshlet-vertices', mesh.sectionBytes.meshletVertices);
  const meshletTriangleBuffer = create('meshlet-triangles', mesh.sectionBytes.meshletTriangles);
  const materialBuffer = create('materials', mesh.sectionBytes.materials);
  const lodMetaBuffer = create('lod-meta', mesh.lodMeta.byteLength);

  write(vertexBuffer, mesh.vertices, mesh.sectionBytes.vertices);
  write(meshletDescBuffer, mesh.meshletDescs, mesh.sectionBytes.meshletDescriptors);
  write(meshletVertexBuffer, mesh.meshletVertices, mesh.sectionBytes.meshletVertices);
  write(meshletTriangleBuffer, mesh.meshletTriangles, mesh.sectionBytes.meshletTriangles);
  write(materialBuffer, mesh.materials, mesh.sectionBytes.materials);
  write(lodMetaBuffer, mesh.lodMeta, mesh.lodMeta.byteLength);

  let destroyed = false;
  return {
    vertexBuffer,
    meshletDescBuffer,
    meshletVertexBuffer,
    meshletTriangleBuffer,
    materialBuffer,
    lodMetaBuffer,
    header: mesh.header,
    byteLength: mesh.byteLength,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      for (const b of [
        vertexBuffer,
        meshletDescBuffer,
        meshletVertexBuffer,
        meshletTriangleBuffer,
        materialBuffer,
        lodMetaBuffer,
      ]) {
        b.destroy();
      }
    },
  };
}
