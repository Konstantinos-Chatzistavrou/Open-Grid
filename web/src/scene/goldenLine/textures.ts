// Procedural tileable noise & LEAN-variance water ripple textures for Open Grid.
// Adapted from StarKnightt/golden-line (MIT) — zero external image files, baked once & cached.
import * as THREE from 'three/webgpu';

const NOISE_SIZE = 512;
const RIPPLE_SIZE = 256;
const RIPPLE_WAVES = 96;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lattice(period: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const v = new Float32Array(period * period);
  for (let i = 0; i < v.length; i++) v[i] = rand();
  return v;
}

function periodicValue(table: Float32Array, period: number, x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const x0 = ((xi % period) + period) % period;
  const y0 = ((yi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = table[y0 * period + x0];
  const b = table[y0 * period + x1];
  const c = table[y1 * period + x0];
  const d = table[y1 * period + x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbmField(base: number, octaves: number, gain: number, seed: number): Float32Array {
  const tables: Float32Array[] = [];
  for (let o = 0; o < octaves; o++) tables.push(lattice(base << o, seed + o * 101));
  const out = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  let minVal = 1e9;
  let maxVal = -1e9;
  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      let sum = 0;
      let amp = 1;
      let norm = 0;
      for (let o = 0; o < octaves; o++) {
        const period = base << o;
        sum += amp * periodicValue(tables[o], period, (x / NOISE_SIZE) * period, (y / NOISE_SIZE) * period);
        norm += amp;
        amp *= gain;
      }
      const val = sum / norm;
      out[y * NOISE_SIZE + x] = val;
      if (val < minVal) minVal = val;
      if (val > maxVal) maxVal = val;
    }
  }
  const inv = 1 / Math.max(1e-6, maxVal - minVal);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - minVal) * inv;
  return out;
}

function cellField(cells: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const pts = new Float32Array(cells * cells * 2);
  for (let i = 0; i < pts.length; i++) pts[i] = rand();
  const out = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      const px = (x / NOISE_SIZE) * cells;
      const py = (y / NOISE_SIZE) * cells;
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      let best = 9;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cx = (ix + dx + cells) % cells;
          const cy = (iy + dy + cells) % cells;
          const k = (cy * cells + cx) * 2;
          const ex = ix + dx + pts[k] - px;
          const ey = iy + dy + pts[k + 1] - py;
          const d = ex * ex + ey * ey;
          if (d < best) best = d;
        }
      }
      out[y * NOISE_SIZE + x] = Math.min(1, Math.sqrt(best));
    }
  }
  return out;
}

export interface GoldenTextures {
  noise: THREE.DataTexture;
  normal: THREE.DataTexture;
}

let cachedNoise: GoldenTextures | null = null;
let cachedRipples: THREE.DataTexture | null = null;

/**
 * Tileable 512x512 mipmapped noise textures (baked once):
 * - noise:  R broad fBM (4 cells), G medium fBM (16 cells), B fine (64 cells), A cellular Worley (24 cells)
 * - normal: RG finite-difference slope of medium field, B fine fBM, A 128-cell fine fBM
 */
export function getGoldenTextures(): GoldenTextures {
  if (cachedNoise) return cachedNoise;

  const makeTex = (channels: [Float32Array, Float32Array, Float32Array, Float32Array]) => {
    const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
    for (let c = 0; c < 4; c++) {
      const ch = channels[c];
      for (let i = 0; i < NOISE_SIZE * NOISE_SIZE; i++) data[i * 4 + c] = Math.round(ch[i] * 255);
    }
    const tex = new THREE.DataTexture(data, NOISE_SIZE, NOISE_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  };

  const broad = fbmField(4, 6, 0.55, 11);
  const medium = fbmField(16, 5, 0.55, 23);
  const fine = fbmField(64, 3, 0.62, 37);
  const cells = cellField(24, 51);

  const sx = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  const sy = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      const i = y * NOISE_SIZE + x;
      const dx = medium[y * NOISE_SIZE + ((x + 2) % NOISE_SIZE)] - medium[y * NOISE_SIZE + ((x + NOISE_SIZE - 2) % NOISE_SIZE)];
      const dy = medium[((y + 2) % NOISE_SIZE) * NOISE_SIZE + x] - medium[((y + NOISE_SIZE - 2) % NOISE_SIZE) * NOISE_SIZE + x];
      sx[i] = Math.max(0, Math.min(1, 0.5 + dx * 2.6));
      sy[i] = Math.max(0, Math.min(1, 0.5 + dy * 2.6));
    }
  }
  const fine2 = fbmField(128, 2, 0.6, 71);

  cachedNoise = {
    noise: makeTex([broad, medium, fine, cells]),
    normal: makeTex([sx, sy, fine, fine2]),
  };
  return cachedNoise;
}

/**
 * Tileable 256x256 HalfFloat LEAN-variance wind-ripple texture (96 periodic waves):
 * R = su, G = sv, B = su^2, A = sv^2 (normalized to unit RMS slope).
 */
export function getGoldenRippleTexture(): THREE.DataTexture {
  if (cachedRipples) return cachedRipples;

  const rand = mulberry32(90210);
  const su = new Float64Array(RIPPLE_SIZE * RIPPLE_SIZE);
  const sv = new Float64Array(RIPPLE_SIZE * RIPPLE_SIZE);

  for (let w = 0; w < RIPPLE_WAVES; w++) {
    const mag = 3 * Math.pow(12, rand());
    const spread = rand() < 0.25 ? (rand() - 0.5) * Math.PI * 2 : (rand() + rand() - 1) * 1.15;
    const m = Math.round(Math.cos(spread) * mag);
    const n = Math.round(Math.sin(spread) * mag);
    if (m === 0 && n === 0) continue;
    const k = Math.hypot(m, n);
    const amp = Math.pow(k, -1.5) * (0.55 + rand() * 0.9);
    const phase = rand() * Math.PI * 2;
    const ax = amp * m;
    const ay = amp * n;
    const stepRe = Math.cos((Math.PI * 2 * m) / RIPPLE_SIZE);
    const stepIm = Math.sin((Math.PI * 2 * m) / RIPPLE_SIZE);
    for (let y = 0; y < RIPPLE_SIZE; y++) {
      const start = phase + (Math.PI * 2 * n * y) / RIPPLE_SIZE;
      let re = Math.cos(start);
      let im = Math.sin(start);
      for (let x = 0; x < RIPPLE_SIZE; x++) {
        const i = y * RIPPLE_SIZE + x;
        su[i] += ax * re;
        sv[i] += ay * re;
        const next = re * stepRe - im * stepIm;
        im = re * stepIm + im * stepRe;
        re = next;
      }
    }
  }

  let energy = 0;
  for (let i = 0; i < su.length; i++) energy += su[i] * su[i] + sv[i] * sv[i];
  const scale = 1 / Math.sqrt(Math.max(1e-12, energy / su.length));

  const data = new Uint16Array(RIPPLE_SIZE * RIPPLE_SIZE * 4);
  const half = THREE.DataUtils.toHalfFloat;
  for (let i = 0; i < su.length; i++) {
    const a = su[i] * scale;
    const b = sv[i] * scale;
    data[i * 4] = half(a);
    data[i * 4 + 1] = half(b);
    data[i * 4 + 2] = half(a * a);
    data[i * 4 + 3] = half(b * b);
  }
  const tex = new THREE.DataTexture(data, RIPPLE_SIZE, RIPPLE_SIZE, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  cachedRipples = tex;
  return tex;
}
