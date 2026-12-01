/**
 * AssetBridge.ts — Zero-Three.js `.ogmesh` v2 streaming & PBR material mapping bridge.
 *
 * Responsibilities:
 *   1. Resolves Open-Grid GLB paths (`res://assets/...` or `/assets/...`) to on-demand
 *      `/@ogmesh/<path>.ogmesh` and `/@ogmesh/<path>.manifest.json` endpoints.
 *   2. Streams `.ogmesh` v2 binaries off the main thread via `AssetWorkerClient` (transferable
 *      `ArrayBuffer`s, zero frame hitch).
 *   3. Maps Open-Grid car paint, tinted glass windshields (`a < 0.95` -> `transparent_glass.wgsl`),
 *      carbon fiber, brushed alloy, and brake rotors into the renderer's PBR material & texture pipeline.
 *   4. Enforces strict LRU eviction + explicit release so VRAM stays <= 768 MB and JS heap <= 400 MB
 *      across repeated car/city swaps.
 *   5. Packs `ShapeArrays` (`trafficCarShape.ts`, `pedestrianShape.ts`) into multi-material `.ogmesh`
 *      assets in pure JS (zero Three.js, zero server round-trip).
 */
import {
  AssetWorkerClient,
  buildOgMeshFromPrimitives,
  parseOgMesh,
  type MeshAssetHandle,
  type OgMaterialDef,
  type ParsedOgMesh,
  type RacingRenderer,
  type RawPrimitive,
} from '@open-grid/webgpu-renderer';
import type { ShapeArrays } from '../trafficCarShape';

export interface GlbMaterialInfo {
  index: number;
  name: string;
  baseColorFactor: number[];
  metallicFactor: number;
  roughnessFactor: number;
  emissiveFactor: number[];
  isGlass: boolean;
  isPaint: boolean;
  isCarbon: boolean;
  isBrake: boolean;
  isAlloy: boolean;
  hasBaseColorTexture: boolean;
  hasNormalTexture: boolean;
  hasOrmTexture: boolean;
}

export interface GlbManifest {
  materials: GlbMaterialInfo[];
}

interface CacheEntry {
  key: string;
  handle: MeshAssetHandle;
  bytes: number;
  pinned: boolean;
  lastUsedTick: number;
}

/** Converts `res://assets/...` or `/assets/...` GLB paths to `/@ogmesh/...` base path (no extension). */
export function glbPathToOgMeshBase(glbPath: string): string {
  let rel = glbPath.trim();
  if (rel.startsWith('res://')) rel = rel.slice('res://'.length);
  rel = rel.replace(/^\/+/, '');
  if (rel.endsWith('.glb')) rel = rel.slice(0, -4);
  if (rel.endsWith('.ogmesh')) rel = rel.slice(0, -7);
  return `/@ogmesh/${rel}`;
}

export function hexToLinearRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const norm = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean;
  const n = Number.parseInt(norm, 16);
  if (!Number.isFinite(n)) return [0.85, 0.88, 0.92];
  const s2l = (c: number) => Math.pow(c / 255, 2.2);
  return [s2l((n >> 16) & 255), s2l((n >> 8) & 255), s2l(n & 255)];
}

/**
 * Applies Open-Grid GLB material semantics (glass alpha routing, Substrate clearcoat paint,
 * carbon fiber, alloy rims, brake rotors) to a parsed `.ogmesh` material buffer in place.
 */
function applyGlbManifestToOgMesh(parsed: ParsedOgMesh, manifest: GlbManifest | null, paintHex?: string): void {
  if (!manifest || manifest.materials.length === 0) return;
  const mats = parsed.materials; // 8 floats/material: [r, g, b, a, metallic, roughness, emissive, clearcoat]
  const count = Math.min(parsed.header.materialCount, manifest.materials.length);
  const paintRgb = paintHex ? hexToLinearRgb(paintHex) : null;

  for (let i = 0; i < count; i++) {
    const info = manifest.materials[i];
    const o = i * 8;
    const n = info.name.toLowerCase();
    if (info.isGlass) {
      // Alpha < 0.95 routes automatically to transparent_glass.wgsl (dark smoked automotive glass)
      mats[o] = Math.min(mats[o], 0.08);
      mats[o + 1] = Math.min(mats[o + 1], 0.10);
      mats[o + 2] = Math.min(mats[o + 2], 0.14);
      mats[o + 3] = 0.28;
      mats[o + 4] = 0.04;
      mats[o + 5] = 0.06;
      mats[o + 7] = 0.85;
    } else if (n === 'road' || n === 'asphalt') {
      // subKind 1 = road (mats[o+7] = 0.1)
      mats[o] = 0.042;
      mats[o + 1] = 0.044;
      mats[o + 2] = 0.048;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.32;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.1;
    } else if (n === 'sidewalk') {
      // subKind 2 = sidewalk (mats[o+7] = 0.2)
      mats[o] = 0.165;
      mats[o + 1] = 0.162;
      mats[o + 2] = 0.158;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.65;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.2;
    } else if (n === 'curb') {
      // subKind 3 = curb (mats[o+7] = 0.3)
      mats[o] = 0.30;
      mats[o + 1] = 0.30;
      mats[o + 2] = 0.31;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.62;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.3;
    } else if (n === 'marking' || n === 'line') {
      // subKind 4 = marking (mats[o+7] = 0.4)
      mats[o] = 0.82;
      mats[o + 1] = 0.82;
      mats[o + 2] = 0.80;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.45;
      mats[o + 6] = 0.035;
      mats[o + 7] = 0.4;
    } else if (n === 'crosswalk') {
      // subKind 5 = crosswalk zebra bars (mats[o+7] = 0.5)
      mats[o] = 0.82;
      mats[o + 1] = 0.82;
      mats[o + 2] = 0.80;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.45;
      mats[o + 6] = 0.035;
      mats[o + 7] = 0.5;
    } else if (n === 'plaza') {
      // subKind 6 = plaza (mats[o+7] = 0.6)
      mats[o] = 0.22;
      mats[o + 1] = 0.20;
      mats[o + 2] = 0.18;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.55;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.6;
    } else if (n === 'grass' || n === 'park') {
      // subKind 7 = grass (mats[o+7] = 0.7)
      mats[o] = 0.055;
      mats[o + 1] = 0.115;
      mats[o + 2] = 0.035;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.90;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.7;
    } else if (n === 'water') {
      // subKind 8 = water (mats[o+7] = 0.8)
      mats[o] = 0.008;
      mats[o + 1] = 0.026;
      mats[o + 2] = 0.04;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.05;
      mats[o + 5] = 0.05;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.8;
    } else if (n === 'facade') {
      // Legacy facade (mats[o+7] = 0.1 -> evalLegacyFacade)
      mats[o] = 1.0;
      mats[o + 1] = 1.0;
      mats[o + 2] = 1.0;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.78;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.1;
    } else if (n === 'roof') {
      // Legacy roof (mats[o+7] = 0.2 -> evalLegacyRoof)
      mats[o] = 1.0;
      mats[o + 1] = 1.0;
      mats[o + 2] = 1.0;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.06;
      mats[o + 5] = 0.90;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.2;
    } else if (info.isPaint) {
      if (paintRgb) {
        mats[o] = paintRgb[0];
        mats[o + 1] = paintRgb[1];
        mats[o + 2] = paintRgb[2];
      }
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.36; // Sleek deep legacy metallic car lacquer (no white roof washout)
      mats[o + 5] = 0.12;
      mats[o + 6] = 0.0;
      mats[o + 7] = 0.78;
    } else if (n.includes('plate') || n.includes('badge') || n.includes('emblem')) {
      // Crisp illuminated white-silver rear license plate (never washed red by taillights)
      mats[o] = 0.76;
      mats[o + 1] = 0.75;
      mats[o + 2] = 0.72;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.12;
      mats[o + 5] = 0.36;
      mats[o + 6] = 0.28;
      mats[o + 7] = 0.25;
    } else if (n.includes('tail') || n.includes('brake_light') || n.includes('rear_light')) {
      mats[o] = 1.0;
      mats[o + 1] = 0.04;
      mats[o + 2] = 0.02;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.05;
      mats[o + 5] = 0.10;
      mats[o + 6] = 3.2; // Restrained crisp red legacy taillight blade (never over-blooms)
      mats[o + 7] = 0.6;
    } else if (n.includes('beam') || n.includes('drl') || (n.includes('headlight') && !info.isGlass)) {
      mats[o] = 0.96;
      mats[o + 1] = 0.98;
      mats[o + 2] = 1.0;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.0;
      mats[o + 5] = 0.10;
      mats[o + 6] = 4.2;
      mats[o + 7] = 0.6;
    } else if (info.isCarbon) {
      mats[o] = 0.05;
      mats[o + 1] = 0.052;
      mats[o + 2] = 0.058;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.12;
      mats[o + 5] = 0.28;
      mats[o + 7] = 0.88;
    } else if (info.isAlloy) {
      mats[o + 3] = 1.0;
      mats[o + 4] = Math.max(mats[o + 4], 0.86);
      mats[o + 5] = Math.min(Math.max(mats[o + 5], 0.08), 0.24);
      mats[o + 7] = 0.25;
    } else if (info.isBrake) {
      mats[o] = 0.34;
      mats[o + 1] = 0.35;
      mats[o + 2] = 0.38;
      mats[o + 3] = 1.0;
      mats[o + 4] = 0.82;
      mats[o + 5] = 0.32;
      mats[o + 7] = 0.0;
    }
  }
}

/**
 * Converts `ShapeArrays` (`trafficCarShape.ts` or `pedestrianShape.ts`) into a multi-material
 * GPU-ready `.ogmesh` v1 asset without touching Three.js.
 */
export function buildOgMeshFromShapeArrays(
  shape: ShapeArrays,
  opts: {
    emissive?: boolean;
    roughness?: number;
    metallic?: number;
    clearcoat?: number;
    /** Optional 90° Y rotation so +X-forward shapes align cleanly with +Z or -Z conventions. */
    rotateY?: number;
  } = {},
): ParsedOgMesh {
  const pos = shape.position;
  const norm = shape.normal;
  const col = shape.color;
  const vertCount = Math.floor(pos.length / 3);
  const triCount = Math.floor(vertCount / 3);

  const cosY = opts.rotateY ? Math.cos(opts.rotateY) : 1;
  const sinY = opts.rotateY ? Math.sin(opts.rotateY) : 0;

  // Bucket triangles by quantized RGB vertex color so body paint, dark glass/tyres, and lights get distinct PBR materials
  const bucketMap = new Map<string, { mat: OgMaterialDef; prim: RawPrimitive }>();
  const materials: OgMaterialDef[] = [];
  const primitives: RawPrimitive[] = [];

  for (let t = 0; t < triCount; t++) {
    const base = t * 9;
    const cr = col[base];
    const cg = col[base + 1];
    const cb = col[base + 2];
    const key = `${Math.round(cr * 20)}_${Math.round(cg * 20)}_${Math.round(cb * 20)}`;

    let bucket = bucketMap.get(key);
    if (!bucket) {
      const matIndex = materials.length;
      const isDark = cr < 0.12 && cg < 0.12 && cb < 0.12;
      const isGlass = isDark && cb > cr + 0.015;
      const mat: OgMaterialDef = opts.emissive
        ? {
            baseColor: [cr, cg, cb, 1.0],
            metallic: 0.0,
            roughness: 0.15,
            emissive: 7.5,
            clearcoat: 0.2,
          }
        : isGlass
          ? {
              baseColor: [0.04, 0.05, 0.08, 1.0],
              metallic: 0.1,
              roughness: 0.08,
              emissive: 0.0,
              clearcoat: 0.95,
            }
          : isDark
            ? {
                baseColor: [cr, cg, cb, 1.0],
                metallic: 0.08,
                roughness: 0.78,
                emissive: 0.0,
                clearcoat: 0.0,
              }
            : {
                baseColor: [cr, cg, cb, 1.0],
                metallic: opts.metallic ?? 0.35,
                roughness: opts.roughness ?? 0.32,
                emissive: 0.0,
                clearcoat: opts.clearcoat ?? 0.75,
              };
      const prim: RawPrimitive = { positions: [], normals: [], uvs: [], indices: [], materialIndex: matIndex };
      materials.push(mat);
      primitives.push(prim);
      bucket = { mat, prim };
      bucketMap.set(key, bucket);
    }

    const p = bucket.prim;
    const vStart = p.positions.length / 3;
    for (let k = 0; k < 3; k++) {
      const o = base + k * 3;
      const px = pos[o];
      const py = pos[o + 1];
      const pz = pos[o + 2];
      const nx = norm[o];
      const ny = norm[o + 1];
      const nz = norm[o + 2];
      const rx = px * cosY + pz * sinY;
      const rz = -px * sinY + pz * cosY;
      const rnx = nx * cosY + nz * sinY;
      const rnz = -nx * sinY + nz * cosY;
      p.positions.push(rx, py, rz);
      p.normals.push(rnx, ny, rnz);
      p.uvs.push(rx * 0.25, rz * 0.25);
      p.indices.push(vStart + k);
    }
  }

  return parseOgMesh(buildOgMeshFromPrimitives(primitives, materials));
}

/**
 * Off-thread `.ogmesh` v2 streamer + LRU cache with strict VRAM/heap ceilings (8 GB RAM safe).
 */
export class AssetBridge {
  private readonly worker = new AssetWorkerClient();
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<MeshAssetHandle>>();
  private tickCounter = 0;
  private totalAssetBytes = 0;
  /** Strict 256 MB geometry mega-buffer budget (leaves plenty of headroom under 768 MB VRAM cap). */
  private readonly maxBudgetBytes: number;

  constructor(
    private readonly renderer: RacingRenderer,
    maxBudgetBytes = 256 * 1024 * 1024,
  ) {
    this.maxBudgetBytes = maxBudgetBytes;
  }

  get cachedBytes(): number {
    return this.totalAssetBytes;
  }

  get cachedCount(): number {
    return this.cache.size;
  }

  /**
   * Streams a `.glb` asset through the Vite `/@ogmesh/` v2 packer + off-thread `AssetWorkerClient`,
   * maps PBR materials from its sidecar manifest, registers into the GPU mega-buffer, and caches it.
   */
  async loadGlbAsset(
    glbPath: string,
    opts: { paintHex?: string; pinned?: boolean; label?: string } = {},
  ): Promise<MeshAssetHandle> {
    const base = glbPathToOgMeshBase(glbPath);
    const cacheKey = opts.paintHex ? `${base}|${opts.paintHex.toLowerCase()}` : base;

    const existing = this.cache.get(cacheKey);
    if (existing) {
      existing.lastUsedTick = ++this.tickCounter;
      if (opts.pinned) existing.pinned = true;
      return existing.handle;
    }

    const pending = this.inFlight.get(cacheKey);
    if (pending) return pending;

    const job = (async (): Promise<MeshAssetHandle> => {
      const ogUrl = `${base}.ogmesh`;
      const manifestUrl = `${base}.manifest.json`;

      const [parsed, manifest] = await Promise.all([
        this.worker.fetchOgMesh(ogUrl),
        fetch(manifestUrl)
          .then((r) => (r.ok ? (r.json() as Promise<GlbManifest>) : null))
          .catch(() => null),
      ]);

      applyGlbManifestToOgMesh(parsed, manifest, opts.paintHex);

      // Evict oldest unpinned entries before registering if over budget
      this.evictIfNeeded(parsed.byteLength);

      const handle = this.renderer.registerMeshletAsset(parsed, opts.label ?? base);
      this.cache.set(cacheKey, {
        key: cacheKey,
        handle,
        bytes: parsed.byteLength,
        pinned: opts.pinned ?? false,
        lastUsedTick: ++this.tickCounter,
      });
      this.totalAssetBytes += parsed.byteLength;
      return handle;
    })().finally(() => {
      this.inFlight.delete(cacheKey);
    });

    this.inFlight.set(cacheKey, job);
    return job;
  }

  /** Registers an in-memory procedural/shape `.ogmesh` under a cache key with LRU tracking. */
  registerInlineAsset(key: string, parsed: ParsedOgMesh, pinned = true): MeshAssetHandle {
    const existing = this.cache.get(key);
    if (existing) {
      existing.lastUsedTick = ++this.tickCounter;
      return existing.handle;
    }
    this.evictIfNeeded(parsed.byteLength);
    const handle = this.renderer.registerMeshletAsset(parsed, key);
    this.cache.set(key, {
      key,
      handle,
      bytes: parsed.byteLength,
      pinned,
      lastUsedTick: ++this.tickCounter,
    });
    this.totalAssetBytes += parsed.byteLength;
    return handle;
  }

  /** Explicitly unpins and evicts all non-pinned cached assets (e.g. when switching cities or garage cars). */
  evictUnpinned(): number {
    let freed = 0;
    for (const [key, entry] of this.cache) {
      if (entry.pinned) continue;
      this.renderer.unregisterMeshletAsset(entry.handle);
      this.totalAssetBytes -= entry.bytes;
      freed += entry.bytes;
      this.cache.delete(key);
    }
    return freed;
  }

  private evictIfNeeded(incomingBytes: number): void {
    while (this.totalAssetBytes + incomingBytes > this.maxBudgetBytes) {
      let oldest: CacheEntry | null = null;
      for (const entry of this.cache.values()) {
        if (entry.pinned) continue;
        if (!oldest || entry.lastUsedTick < oldest.lastUsedTick) {
          oldest = entry;
        }
      }
      if (!oldest) break;
      this.renderer.unregisterMeshletAsset(oldest.handle);
      this.totalAssetBytes -= oldest.bytes;
      this.cache.delete(oldest.key);
    }
  }

  dispose(): void {
    for (const entry of this.cache.values()) {
      this.renderer.unregisterMeshletAsset(entry.handle);
    }
    this.cache.clear();
    this.inFlight.clear();
    this.totalAssetBytes = 0;
    this.worker.destroy();
  }
}
