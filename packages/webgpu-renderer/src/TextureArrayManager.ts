/**
 * TextureArrayManager.ts — Core WebGPU `texture_2d_array` PBR Material Manager + Procedural Synthesizer
 * + Configurable 1 GB VRAM Budget Tracker with LRU Eviction.
 *
 * Uses strictly core WebGPU 1.0 `texture_2d_array` buckets (zero experimental bindless extensions)
 * with full CPU-generated mipmap chains and 16x anisotropic filtering:
 *   - Layer 0: Micro-aggregate wet racing asphalt + tar cracks + pebble normal map
 *   - Layer 1: 2x2 Twill Carbon Fiber weave (albedo + anisotropic weave normal + clearcoat ORM)
 *   - Layer 2: Anisotropic Brushed Alloy (machined grooves for rims, exhausts, trim)
 *   - Layer 3: Cross-Drilled Carbon-Ceramic Brake Rotor (radial vent holes + friction grooves)
 *   - Layer 4: Glass-Curtain Skyscraper Facade (metallic mullions + recessed window glass)
 */

export const PBR_LAYER_ASPHALT = 0;
export const PBR_LAYER_CARBON = 1;
export const PBR_LAYER_BRUSHED_ALLOY = 2;
export const PBR_LAYER_CERAMIC_ROTOR = 3;
export const PBR_LAYER_BUILDING_GLASS = 4;

export interface VramTextureEntry {
  readonly id: string;
  readonly layerIndex: number;
  readonly bytes: number;
  lastUsedFrame: number;
  pinned: boolean;
}

export interface VramBudgetStats {
  readonly budgetBytes: number;
  readonly usedBytes: number;
  readonly layerCount: number;
  readonly evictions: number;
}

/**
 * Pure-JS VRAM Budget & LRU Eviction tracker (works identically in Node unit tests and browser).
 */
export class VramLruTracker {
  readonly budgetBytes: number;
  private readonly entries = new Map<string, VramTextureEntry>();
  private usedBytes = 0;
  private evictionCount = 0;

  constructor(budgetBytes = 1024 * 1024 * 1024) {
    this.budgetBytes = Math.max(1024, budgetBytes);
  }

  register(id: string, layerIndex: number, bytes: number, frame: number, pinned = false): string[] {
    const existing = this.entries.get(id);
    if (existing) {
      this.usedBytes -= existing.bytes;
      this.entries.delete(id);
    }
    const evicted: string[] = [];
    while (this.usedBytes + bytes > this.budgetBytes) {
      let oldestKey: string | null = null;
      let oldestFrame = Infinity;
      for (const [k, v] of this.entries) {
        if (!v.pinned && v.lastUsedFrame < oldestFrame) {
          oldestFrame = v.lastUsedFrame;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const victim = this.entries.get(oldestKey)!;
      this.usedBytes -= victim.bytes;
      this.entries.delete(oldestKey);
      this.evictionCount++;
      evicted.push(oldestKey);
    }
    this.entries.set(id, { id, layerIndex, bytes, lastUsedFrame: frame, pinned });
    this.usedBytes += bytes;
    return evicted;
  }

  touch(id: string, frame: number): void {
    const e = this.entries.get(id);
    if (e) e.lastUsedFrame = frame;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  getStats(): VramBudgetStats {
    return {
      budgetBytes: this.budgetBytes,
      usedBytes: this.usedBytes,
      layerCount: this.entries.size,
      evictions: this.evictionCount,
    };
  }
}

function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function tileNoise(u: number, v: number, freq: number): number {
  const x = u * freq;
  const y = v * freq;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const sx = xf * xf * (3 - 2 * xf);
  const sy = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % freq) + freq) % freq;
  const x1 = (x0 + 1) % freq;
  const y0 = ((yi % freq) + freq) % freq;
  const y1 = (y0 + 1) % freq;
  const a = hash2(x0, y0);
  const b = hash2(x1, y0);
  const c = hash2(x0, y1);
  const d = hash2(x1, y1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

function buildMipChain(base: Uint8Array, size: number, isNormal: boolean): Uint8Array[] {
  const mips: Uint8Array[] = [base];
  let cur = base;
  let w = size;
  while (w > 1) {
    const nw = w >> 1;
    const next = new Uint8Array(nw * nw * 4);
    for (let y = 0; y < nw; y++) {
      for (let x = 0; x < nw; x++) {
        const i00 = ((y * 2) * w + (x * 2)) * 4;
        const i10 = ((y * 2) * w + (x * 2 + 1)) * 4;
        const i01 = ((y * 2 + 1) * w + (x * 2)) * 4;
        const i11 = ((y * 2 + 1) * w + (x * 2 + 1)) * 4;
        const dst = (y * nw + x) * 4;
        if (isNormal) {
          let nx = (cur[i00] + cur[i10] + cur[i01] + cur[i11]) * 0.25 / 127.5 - 1;
          let ny = (cur[i00 + 1] + cur[i10 + 1] + cur[i01 + 1] + cur[i11 + 1]) * 0.25 / 127.5 - 1;
          let nz = (cur[i00 + 2] + cur[i10 + 2] + cur[i01 + 2] + cur[i11 + 2]) * 0.25 / 127.5 - 1;
          const len = Math.hypot(nx, ny, nz) || 1;
          next[dst] = clampByte((nx / len) * 0.5 + 0.5);
          next[dst + 1] = clampByte((ny / len) * 0.5 + 0.5);
          next[dst + 2] = clampByte((nz / len) * 0.5 + 0.5);
          next[dst + 3] = 255;
        } else {
          next[dst] = (cur[i00] + cur[i10] + cur[i01] + cur[i11] + 2) >> 2;
          next[dst + 1] = (cur[i00 + 1] + cur[i10 + 1] + cur[i01 + 1] + cur[i11 + 1] + 2) >> 2;
          next[dst + 2] = (cur[i00 + 2] + cur[i10 + 2] + cur[i01 + 2] + cur[i11 + 2] + 2) >> 2;
          next[dst + 3] = (cur[i00 + 3] + cur[i10 + 3] + cur[i01 + 3] + cur[i11 + 3] + 2) >> 2;
        }
      }
    }
    mips.push(next);
    cur = next;
    w = nw;
  }
  return mips;
}

interface ProceduralLayerData {
  albedo: Uint8Array;
  normal: Uint8Array;
  orm: Uint8Array;
}

function synthesizeLayer(kind: number, size: number): ProceduralLayerData {
  const albedo = new Uint8Array(size * size * 4);
  const normal = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const o = idx * 4;

      if (kind === PBR_LAYER_ASPHALT) {
        // Micro-aggregate racing asphalt with tar seams & pebble grain
        const n1 = tileNoise(u, v, 16);
        const n2 = tileNoise(u, v, 48);
        const n3 = tileNoise(u, v, 128);
        const h = n1 * 0.45 + n2 * 0.35 + n3 * 0.20;
        const crack = Math.abs(tileNoise(u * 0.5, v * 0.5, 8) - 0.5) < 0.012 ? 0.35 : 1.0;
        heights[idx] = h * crack;
        const base = (0.09 + h * 0.14) * crack;
        albedo[o] = clampByte(base * 0.96);
        albedo[o + 1] = clampByte(base * 1.0);
        albedo[o + 2] = clampByte(base * 1.08);
        albedo[o + 3] = 255;
        orm[o] = clampByte(0.65 + h * 0.35); // AO
        orm[o + 1] = clampByte(0.32 + (1.0 - h) * 0.42); // Roughness
        orm[o + 2] = 0; // Metallic
        orm[o + 3] = clampByte(0.2 + (1.0 - crack) * 0.8);
      } else if (kind === PBR_LAYER_CARBON) {
        // 2x2 Twill Carbon Fiber weave
        const cellX = u * 32;
        const cellY = v * 32;
        const ix = Math.floor(cellX);
        const iy = Math.floor(cellY);
        const fx = cellX - ix;
        const fy = cellY - iy;
        const phase = ((ix + iy) & 3) < 2; // 2x2 twill diagonal step
        const strand = phase ? Math.sin(fx * Math.PI) : Math.sin(fy * Math.PI);
        const fiber = 0.72 + 0.28 * Math.sin((phase ? fy : fx) * Math.PI * 6);
        heights[idx] = strand * 0.7 + fiber * 0.15;
        const c = 0.055 + strand * 0.085 * fiber + (phase ? 0.012 : -0.008);
        albedo[o] = clampByte(c);
        albedo[o + 1] = clampByte(c * 1.02);
        albedo[o + 2] = clampByte(c * 1.08);
        albedo[o + 3] = 255;
        orm[o] = clampByte(0.75 + strand * 0.25);
        orm[o + 1] = clampByte(0.16 + (1.0 - strand) * 0.22);
        orm[o + 2] = clampByte(0.18);
        orm[o + 3] = 240; // Strong clearcoat resin
      } else if (kind === PBR_LAYER_BRUSHED_ALLOY) {
        // Anisotropic Brushed Alloy (machined fine streaks)
        const streak = tileNoise(u, v * 0.08, 64) * 0.6 + tileNoise(u, v * 0.25, 128) * 0.4;
        heights[idx] = streak * 0.35;
        const tone = 0.64 + streak * 0.18;
        albedo[o] = clampByte(tone * 0.96);
        albedo[o + 1] = clampByte(tone * 0.98);
        albedo[o + 2] = clampByte(tone * 1.02);
        albedo[o + 3] = 255;
        orm[o] = 240;
        orm[o + 1] = clampByte(0.18 + streak * 0.16);
        orm[o + 2] = 235; // High metallic
        orm[o + 3] = 80;
      } else if (kind === PBR_LAYER_CERAMIC_ROTOR) {
        // Cross-drilled Carbon-Ceramic Brake Rotor
        const dx = u - 0.5;
        const dy = v - 0.5;
        const r = Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        const groove = 0.5 + 0.5 * Math.sin(r * 220);
        const spoke = ((ang * 12) / (2 * Math.PI) + 12) % 1;
        const hole = r > 0.24 && r < 0.45 && Math.abs(spoke - 0.5) < 0.12 && Math.abs(((r - 0.24) * 18) % 1 - 0.5) < 0.22;
        heights[idx] = hole ? 0.05 : 0.65 + groove * 0.2;
        const base = hole ? 0.04 : 0.26 + groove * 0.12;
        albedo[o] = clampByte(base);
        albedo[o + 1] = clampByte(base * 0.98);
        albedo[o + 2] = clampByte(base * 0.95);
        albedo[o + 3] = 255;
        orm[o] = clampByte(hole ? 0.2 : 0.9);
        orm[o + 1] = clampByte(hole ? 0.85 : 0.30 + groove * 0.12);
        orm[o + 2] = clampByte(hole ? 0.1 : 0.72);
        orm[o + 3] = 0;
      } else {
        // Glass-curtain skyscraper facade mullions + recessed glass panels
        const gx = (u * 8) % 1;
        const gy = (v * 8) % 1;
        const mullion = gx < 0.08 || gx > 0.92 || gy < 0.10 || gy > 0.90;
        const blind = tileNoise(Math.floor(u * 8) / 8, Math.floor(v * 8) / 8, 8);
        heights[idx] = mullion ? 0.85 : 0.2 + blind * 0.1;
        const c = mullion ? 0.14 : 0.05 + blind * 0.06;
        albedo[o] = clampByte(c * 0.9);
        albedo[o + 1] = clampByte(c * 0.98);
        albedo[o + 2] = clampByte(c * 1.12);
        albedo[o + 3] = 255;
        orm[o] = clampByte(mullion ? 0.95 : 0.78);
        orm[o + 1] = clampByte(mullion ? 0.42 : 0.08);
        orm[o + 2] = clampByte(mullion ? 0.75 : 0.10);
        orm[o + 3] = clampByte(mullion ? 0.0 : 0.95);
      }
    }
  }

  // Sobel normal map derivation from procedural heightfield
  const strength = kind === PBR_LAYER_ASPHALT ? 2.4 : kind === PBR_LAYER_CARBON ? 2.8 : 1.6;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
      const len = Math.hypot(-dx, -dy, 1.0) || 1;
      const o = (y * size + x) * 4;
      normal[o] = clampByte((-dx / len) * 0.5 + 0.5);
      normal[o + 1] = clampByte((-dy / len) * 0.5 + 0.5);
      normal[o + 2] = clampByte((1.0 / len) * 0.5 + 0.5);
      normal[o + 3] = 255;
    }
  }

  return { albedo, normal, orm };
}

export class TextureArrayManager {
  readonly size: number;
  readonly layerCount: number;
  readonly mipCount: number;
  readonly albedoTexture: GPUTexture;
  readonly normalTexture: GPUTexture;
  readonly ormTexture: GPUTexture;
  readonly albedoArrayView: GPUTextureView;
  readonly normalArrayView: GPUTextureView;
  readonly ormArrayView: GPUTextureView;
  readonly anisoSampler: GPUSampler;
  readonly vram: VramLruTracker;

  constructor(device: GPUDevice, size = 256, vramBudgetBytes = 1024 * 1024 * 1024) {
    this.size = size;
    this.layerCount = 5;
    this.mipCount = Math.floor(Math.log2(size)) + 1;
    this.vram = new VramLruTracker(vramBudgetBytes);

    this.albedoTexture = device.createTexture({
      label: `racing-pbr-albedo-array-${size}`,
      size: [size, size, this.layerCount],
      mipLevelCount: this.mipCount,
      format: 'rgba8unorm-srgb',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.normalTexture = device.createTexture({
      label: `racing-pbr-normal-array-${size}`,
      size: [size, size, this.layerCount],
      mipLevelCount: this.mipCount,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.ormTexture = device.createTexture({
      label: `racing-pbr-orm-array-${size}`,
      size: [size, size, this.layerCount],
      mipLevelCount: this.mipCount,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    this.albedoArrayView = this.albedoTexture.createView({
      label: 'racing-pbr-albedo-array-view',
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: this.layerCount,
    });
    this.normalArrayView = this.normalTexture.createView({
      label: 'racing-pbr-normal-array-view',
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: this.layerCount,
    });
    this.ormArrayView = this.ormTexture.createView({
      label: 'racing-pbr-orm-array-view',
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: this.layerCount,
    });

    this.anisoSampler = device.createSampler({
      label: 'racing-pbr-aniso16-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      maxAnisotropy: 16,
    });

    const layerNames = ['asphalt', 'carbon-twill', 'brushed-alloy', 'ceramic-rotor', 'building-glass'];
    const bytesPerLayer = Math.ceil(size * size * 4 * 1.334) * 3; // albedo + normal + orm mipmaps

    for (let layer = 0; layer < this.layerCount; layer++) {
      const data = synthesizeLayer(layer, size);
      this.uploadMipChain(device, this.albedoTexture, layer, buildMipChain(data.albedo, size, false));
      this.uploadMipChain(device, this.normalTexture, layer, buildMipChain(data.normal, size, true));
      this.uploadMipChain(device, this.ormTexture, layer, buildMipChain(data.orm, size, false));
      this.vram.register(layerNames[layer], layer, bytesPerLayer, 0, true);
    }
  }

  private uploadMipChain(device: GPUDevice, tex: GPUTexture, layer: number, mips: Uint8Array[]): void {
    let w = this.size;
    for (let m = 0; m < mips.length; m++) {
      device.queue.writeTexture(
        { texture: tex, mipLevel: m, origin: [0, 0, layer] },
        mips[m].buffer as ArrayBuffer,
        { offset: mips[m].byteOffset, bytesPerRow: w * 4, rowsPerImage: w },
        [w, w, 1],
      );
      w = Math.max(1, w >> 1);
    }
  }

  destroy(): void {
    this.albedoTexture.destroy();
    this.normalTexture.destroy();
    this.ormTexture.destroy();
  }
}
