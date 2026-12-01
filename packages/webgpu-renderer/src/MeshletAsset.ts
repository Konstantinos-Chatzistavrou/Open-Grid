/**
 * MeshletAsset.ts — zero-dependency parser + GPU uploader for the `.ogmesh` meshlet container (version 1).
 *
 * The file is a little-endian, 16-byte-aligned blob so every section can be uploaded to a WebGPU
 * storage buffer with `device.queue.writeBuffer` and *no* repacking or reformatting. All typed array
 * views returned by `parseOgMesh` alias the caller's ArrayBuffer: parsing copies nothing.
 *
 * Layout (all section starts are `ceil16` of the previous section's end):
 *
 *   header      64 B                  magic / version / counts / flags / bounds
 *   vertices    vertexCount      * 32 B  interleaved MeshVertex (posU, normV)
 *   meshletDesc meshletCount     * 48 B  MeshletDesc (3 x vec4<f32|u32>)
 *   meshletVerts meshletVerticesCount * 4 B  Uint32Array, local -> global vertex index
 *   meshletTris meshletTrianglesBytes   B  triangleByteOffset % 4 === 0 per meshlet
 *   materials   materialCount    * 32 B  base PBR header (baseColorFactor, pbrParams)
 *
 * WGSL mirror of the two vertex/descriptor records:
 *
 *   struct MeshVertex {
 *     posU  : vec4<f32>,   // xyz = position (metres), w = uv.x
 *     normV : vec4<f32>,   // xyz = unit normal,      w = uv.y
 *   };
 *   struct MeshletDesc {
 *     boundsSphere   : vec4<f32>,  // xyz = local sphere center, w = radius
 *     coneAxisCutoff : vec4<f32>,  // xyz = unit cone axis,      w = coneCutoff (1.0 = never cull)
 *     countsOffsets  : vec4<u32>,  // x = vertexOffset, y = triangleByteOffset,
 *                                  // z = vertexCount | triangleCount << 8 | materialIndex << 16, w = 0
 *   };
 *
 * This module must stay dependency-free (no imports) and must not touch WebGPU at import time:
 * tools/verify-meshlets.mjs loads it directly under Node's type stripping.
 */

// --------------------------------------------------------------------------- format constants
/** ASCII 'GMSH' read as a little-endian u32. */
export const OGMESH_MAGIC = 0x48534d47;
export const OGMESH_VERSION = 1;
/** Interleaved vertex record: vec4<f32> posU + vec4<f32> normV. */
export const MESH_VERTEX_STRIDE = 32;
/** Meshlet descriptor: 3 x vec4 (boundsSphere, coneAxisCutoff, countsOffsets). */
export const MESHLET_DESC_STRIDE = 48;
/** Material record: vec4<f32> baseColorFactor + vec4<f32> pbrParams. */
export const MATERIAL_STRIDE = 32;
/** Fixed header size; already 16-byte aligned. */
export const OGMESH_HEADER_BYTES = 64;
/** Section alignment of every payload block in the file. */
export const OGMESH_ALIGNMENT = 16;

/** Header `flags` bit 0: the file carries usable normals. */
export const OGMESH_FLAG_HAS_NORMALS = 1 << 0;
/** Header `flags` bit 1: the file carries authored UVs (not the (0, 0) fallback). */
export const OGMESH_FLAG_HAS_UVS = 1 << 1;

/** `countsOffsets.z` packs the per-meshlet counts into bytes. */
export const MESH_MAX_VERTICES = 0xff; // local vertex indices are u8
export const MESH_MAX_TRIANGLES = 0xff; // triangle count field is u8

export type Vec3Tuple = readonly [number, number, number];

export interface OgMeshHeader {
  readonly version: number;
  readonly vertexCount: number;
  readonly meshletCount: number;
  /** Number of u32 entries in the meshlet-vertices buffer. */
  readonly meshletVerticesCount: number;
  /** Total byte length of the meshlet-triangles buffer (always a multiple of 4). */
  readonly meshletTrianglesBytes: number;
  readonly materialCount: number;
  readonly flags: number;
  readonly hasNormals: boolean;
  readonly hasUVs: boolean;
  /** AABB minimum in metres. */
  readonly boundsMin: Vec3Tuple;
  /** Radius of the sphere centred on the AABB centre that contains every vertex. */
  readonly boundsRadius: number;
  /** AABB maximum in metres. */
  readonly boundsMax: Vec3Tuple;
}

export interface OgMeshSections {
  readonly vertices: number;
  readonly meshletDescriptors: number;
  readonly meshletVertices: number;
  readonly meshletTriangles: number;
  readonly materials: number;
  /** Byte length of the whole file including trailing alignment padding. */
  readonly totalBytes: number;
}

/** Byte lengths of each payload section, derived from the header counts. */
export interface OgMeshSectionBytes {
  readonly vertices: number;
  readonly meshletDescriptors: number;
  readonly meshletVertices: number;
  readonly meshletTriangles: number;
  readonly materials: number;
}

export interface ParsedOgMesh {
  readonly magic: number;
  readonly header: OgMeshHeader;
  readonly sections: OgMeshSections;
  readonly sectionBytes: OgMeshSectionBytes;
  /** Total parsed byte length (the aligned end of the materials section). */
  readonly byteLength: number;
  /** `vertexCount * 8` floats: interleaved `MeshVertex`, 32 bytes each. */
  readonly vertices: Float32Array;
  /** `meshletCount * 12` u32: `MeshletDesc`, 48 bytes each (mixed f32/u32; see `readMeshletDesc`). */
  readonly meshletDescs: Uint32Array;
  /** Float32 alias of the exact same descriptor bytes (bounds + cone fields). */
  readonly meshletDescsF32: Float32Array;
  /** `meshletVerticesCount` u32: local meshlet vertex index -> global vertex index. */
  readonly meshletVertices: Uint32Array;
  /** `meshletTrianglesBytes` bytes: 3 u8 local indices per triangle, 4-byte padded per meshlet. */
  readonly meshletTriangles: Uint8Array;
  /** `materialCount * 8` floats: baseColorFactor.xyzw, pbrParams.xyzw. */
  readonly materials: Float32Array;
  /** The buffer these views alias (zero-copy). */
  readonly buffer: ArrayBuffer;
}

/** Decoded, de-packed `MeshletDesc`. */
export interface MeshletDescView {
  readonly center: Vec3Tuple;
  readonly radius: number;
  /** Unit normal-cone axis (`[0, 0, 0]` only if the cone was degenerate and normalised to +Z). */
  readonly coneAxis: Vec3Tuple;
  /** cos(half-angle); `1` means the cone is degenerate and the meshlet must never be cone-culled. */
  readonly coneCutoff: number;
  /** Element offset into `meshletVertices`. */
  readonly vertexOffset: number;
  /** Byte offset into `meshletTriangles` (always a multiple of 4). */
  readonly triangleByteOffset: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly materialIndex: number;
}

export interface GpuMeshletAsset {
  readonly vertexBuffer: GPUBuffer;
  readonly meshletDescBuffer: GPUBuffer;
  readonly meshletVertexBuffer: GPUBuffer;
  readonly meshletTriangleBuffer: GPUBuffer;
  readonly materialBuffer: GPUBuffer;
  readonly header: OgMeshHeader;
  readonly byteLength: number;
  /** Destroys all five buffers (idempotent). */
  destroy(): void;
}

// --------------------------------------------------------------------------- helpers
/** 16-byte aligned start of the section that follows `prevEnd`. */
function align16(value: number): number {
  return (value + (OGMESH_ALIGNMENT - 1)) & ~(OGMESH_ALIGNMENT - 1);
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

// --------------------------------------------------------------------------- parse
/**
 * Parses an `.ogmesh` file. Every returned typed array is a zero-copy view over `buffer`.
 *
 * Validates magic, version, the header counts, every section's 16-byte alignment, the total buffer
 * bounds, `meshletTrianglesBytes % 4 === 0`, and that each meshlet's `triangleByteOffset` is a
 * multiple of 4 with its triangle range inside the triangles buffer.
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
  if (version !== OGMESH_VERSION) {
    fail(`unsupported version ${version} (this loader understands version ${OGMESH_VERSION})`);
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
  };

  const vertices = OGMESH_HEADER_BYTES;
  const meshletDescriptors = align16(vertices + sectionBytes.vertices);
  const meshletVertices = align16(meshletDescriptors + sectionBytes.meshletDescriptors);
  const meshletTriangles = align16(meshletVertices + sectionBytes.meshletVertices);
  const materials = align16(meshletTriangles + sectionBytes.meshletTriangles);
  const totalBytes = align16(materials + sectionBytes.materials);

  assertAligned16(vertices, 'vertex buffer');
  assertAligned16(meshletDescriptors, 'meshlet descriptor buffer');
  assertAligned16(meshletVertices, 'meshlet vertices buffer');
  assertAligned16(meshletTriangles, 'meshlet triangles buffer');
  assertAligned16(materials, 'material table');

  if (buffer.byteLength < totalBytes) {
    fail(
      `buffer is ${buffer.byteLength} bytes but the header describes ${totalBytes} bytes ` +
        `(${vertexCount} vertices, ${meshletCount} meshlets, ${materialCount} materials)`,
    );
  }

  const sections: OgMeshSections = {
    vertices,
    meshletDescriptors,
    meshletVertices,
    meshletTriangles,
    materials,
    totalBytes,
  };

  // Cheap sanity check on the indirection table: every local -> global mapping must be in range.
  if (meshletVerticesCount > 0) {
    const verts = new Uint32Array(buffer, meshletVertices, meshletVerticesCount);
    for (let i = 0; i < verts.length; i++) {
      if (verts[i] >= vertexCount) {
        fail(`meshletVertices[${i}] is ${verts[i]} but vertexCount is ${vertexCount}`);
      }
    }
  }

  const parsed: ParsedOgMesh = {
    magic,
    header,
    sections,
    sectionBytes,
    byteLength: totalBytes,
    vertices: vertexCount > 0 ? new Float32Array(buffer, vertices, vertexCount * 8) : new Float32Array(0),
    meshletDescs:
      meshletCount > 0 ? new Uint32Array(buffer, meshletDescriptors, meshletCount * 12) : new Uint32Array(0),
    meshletDescsF32:
      meshletCount > 0 ? new Float32Array(buffer, meshletDescriptors, meshletCount * 12) : new Float32Array(0),
    meshletVertices:
      meshletVerticesCount > 0 ? new Uint32Array(buffer, meshletVertices, meshletVerticesCount) : new Uint32Array(0),
    meshletTriangles:
      meshletTrianglesBytes > 0 ? new Uint8Array(buffer, meshletTriangles, meshletTrianglesBytes) : new Uint8Array(0),
    materials: materialCount > 0 ? new Float32Array(buffer, materials, materialCount * 8) : new Float32Array(0),
    buffer,
  };

  // Per-meshlet: descriptors must stay inside their buffers and the triangle byte offset must be
  // 4-byte aligned so a WGSL `array<u32>` read never straddles a boundary.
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

/**
 * Decodes meshlet `index` from the descriptor buffer. Reads the floats through a `Float32Array`
 * alias of the same bytes, so no allocation or copying happens per call.
 */
export function readMeshletDesc(mesh: ParsedOgMesh, index: number): MeshletDescView {
  if (index < 0 || index >= mesh.header.meshletCount) {
    fail(`meshlet index ${index} out of range (meshletCount ${mesh.header.meshletCount})`);
  }
  const base = index * 12; // 48 bytes = 12 x u32
  const f32 = mesh.meshletDescsF32;
  const u32 = mesh.meshletDescs;
  // countsOffsets occupies u32 slots 8..11: x = vertexOffset, y = triangleByteOffset, z = counts, w = reserved.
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

// --------------------------------------------------------------------------- GPU upload
/**
 * Uploads a parsed mesh to five `STORAGE | COPY_DST` buffers (vertices, meshlet descriptors,
 * meshlet vertices, meshlet triangles, materials). Every buffer is zero-copy sized from the file's
 * own section lengths, so the bytes land in GPU storage memory exactly as packed.
 */
export function uploadOgMeshToGPU(device: GPUDevice, mesh: ParsedOgMesh, labelPrefix = 'ogmesh'): GpuMeshletAsset {
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
  const create = (label: string, size: number): GPUBuffer =>
    device.createBuffer({
      label: `${labelPrefix}:${label}`,
      // A zero-length storage buffer binding is invalid; empty sections get a minimal buffer.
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

  write(vertexBuffer, mesh.vertices, mesh.sectionBytes.vertices);
  write(meshletDescBuffer, mesh.meshletDescs, mesh.sectionBytes.meshletDescriptors);
  write(meshletVertexBuffer, mesh.meshletVertices, mesh.sectionBytes.meshletVertices);
  write(meshletTriangleBuffer, mesh.meshletTriangles, mesh.sectionBytes.meshletTriangles);
  write(materialBuffer, mesh.materials, mesh.sectionBytes.materials);

  let destroyed = false;
  return {
    vertexBuffer,
    meshletDescBuffer,
    meshletVertexBuffer,
    meshletTriangleBuffer,
    materialBuffer,
    header: mesh.header,
    byteLength: mesh.byteLength,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      for (const b of [vertexBuffer, meshletDescBuffer, meshletVertexBuffer, meshletTriangleBuffer, materialBuffer]) {
        b.destroy();
      }
    },
  };
}

function align4(value: number): number {
  return (value + 3) & ~3;
}
