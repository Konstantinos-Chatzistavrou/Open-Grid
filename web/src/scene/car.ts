// Car visuals: glTF model, wheels driven by the core's suspension output, headlights, brake lights,
// soft ground contact shadow, and realistic radial spoke motion blur.
import * as THREE from 'three/webgpu';
import { applyPlate } from './plate';
import { abs, float, max, mix, normalView, pow, sin, smoothstep, texture, time, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { noise01 } from '../fx/noiseTex';
import { OUT, incandescence } from '../physics/core';
import { materialsOf } from './city';
import { assetUrl, loadGLTF } from './loaders';

import type { DamageVisualConfig } from './damage';
import { Lamps } from './lamps';
import { FINISHES, type Finish } from '../garage';
import { CarCustomizer, installAero, installLivery } from './custom';
import type { CarPaintWgslUniforms } from '../fx/carPaintWgsl';
import { exactBox } from './parts/fit';
import { Driver } from './driver';
import { mergeStaticMeshes } from './merge';
import { Cockpit, type CockpitCfg } from './cockpit/cockpit';
import { PROP_DETAIL_LAYER } from '../fx/roadReflections';
import { prepareModularCarPanels, type ModularPanelRig } from './garage/carPanelSplitter';

// Brake glow: nits per renderer emissive unit (see CarVisual.applyRotorTemp). The renderer is not calibrated in nits, so
// this is the one look choice: 25 (chosen: the brighter, more cinematic option, a strong bloom from ~900 C), 78 would
// match the old art peak in the red channel (deep red light carries ~3.8x its luminance in red). ?glownits=x overrides it, ?brakeglowc=T forces every disc to T C (look tests).
const glowParam = (k: string) => { try { const v = new URLSearchParams(location.search).get(k); return v === null ? null : Number(v); } catch { return null; } };
const GLOW_NITS_PER_UNIT = glowParam('glownits') ?? 25;
const GLOW_FORCE_C = glowParam('brakeglowc');

/**
 * The garage's click-a-part classes, in the order main.ts (partTab) tests them on "mesh name + material name + ancestor
 * names". When a part's own or ancestor names give it a class its merged mesh's name and material would not, the merged
 * mesh carries that class's token, so a click on it opens the same tab a click on the original part did (each token
 * matches its own class and no earlier one).
 */
const PICK: [RegExp, string][] = [
  [/wheel|rim|tire|tyre|caliper|disc/i, 'disc'],
  [/headlight|tail|lamp|light/i, 'lamp'],
  [/glass|window|windshield|exhaust/i, 'window'],
  [/wing|spoiler|diffuser|splitter|skirt/i, 'diffuser'],
  [/fender/i, 'fender'],
  [/hood|bumper/i, 'bumper'],
  [/driver|helmet/i, 'helmet'],
];
const pickClass = (s: string) => PICK.findIndex(([re]) => re.test(s));
/** main.ts dimLamps finds the showroom-dimmed lamp materials by material OR mesh name */
const DIM = /light|drl|lens|beam|tail/i;
/** CarVisual.detectExhaustNozzles finds the tailpipes by mesh OR material name (cars without baked exhaust_nozzles) */
const EXH = /exhaust|tailpipe|muffler/i;

export interface CarVisualConfig extends DamageVisualConfig {
  model: string;
  lod_model: string;
  /** Optional dedicated LOD1/LOD2 glTF paths (Stage 2 multi-tier vehicle LODs; falls back cleanly to lod_model). */
  lod1_model?: string;
  lod2_model?: string;
  cg_in_model_m: [number, number, number];
  wheel_nodes: { fl: string; fr: string; rl: string; rr: string };
  /** driver's hip point in model space (x = left, y = up, z = forward) and figure scale */
  driver_seat_m?: [number, number, number];
  driver_scale?: number;
  /** measured cabin (tools/pipeline/car_cockpit.py): wheel, eye point, gauges, inner shape */
  cockpit?: CockpitCfg;
  /** opaque cabin shells that would hide the driver (no cockpit is drawn: the driver is) */
  hide_for_driver?: string[];
  /** Model track minus physics track, per side (m): the wheels sit this much further out. */
  wheel_visual_offset_m?: number;
  /** rear axle, when it differs (a body whose rear track is not the front's) */
  wheel_visual_offset_rear_m?: number;
  collision_box: { size_m: [number, number, number]; centre_in_model_m: [number, number, number]; end_lift_m: number; end_lift_start_m: number };
  paint_material: string;
  default_paint: [number, number, number];
  headlights: [number, number, number][];
}

/**
 * Subtle sprayed clear-coat waviness normal map (256x256 tileable fractal value noise).
 * Kept fine so reflections look like mirror-polished factory lacquer rather than pebbled plastic.
 */
let peelTex: THREE.DataTexture | null = null;
function orangePeel() {
  if (peelTex) return peelTex;
  const N = 256, h = new Float32Array(N * N);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let oct = 0, cells = 32, amp = 1; oct < 3; oct++, cells *= 2, amp *= 0.5) {
    const g = new Float32Array(cells * cells).map(rnd);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const fx = (x / N) * cells, fy = (y / N) * cells, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = g[(y0 % cells) * cells + (x0 % cells)], b = g[(y0 % cells) * cells + ((x0 + 1) % cells)];
      const c = g[((y0 + 1) % cells) * cells + (x0 % cells)], d = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
      h[y * N + x] += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
    }
  }
  const px = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)];
    const dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
    const nx = -dx * 4.5, ny = -dy * 4.5, l = Math.hypot(nx, ny, 1), i = (y * N + x) * 4;
    px[i] = (nx / l * 0.5 + 0.5) * 255; px[i + 1] = (ny / l * 0.5 + 0.5) * 255; px[i + 2] = (1 / l * 0.5 + 0.5) * 255; px[i + 3] = 255;
  }
  peelTex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat);
  peelTex.wrapS = peelTex.wrapT = THREE.RepeatWrapping;
  peelTex.repeat.set(28, 28);
  peelTex.generateMipmaps = true;
  peelTex.minFilter = THREE.LinearMipmapLinearFilter;
  peelTex.magFilter = THREE.LinearFilter;
  peelTex.anisotropy = 4;
  peelTex.needsUpdate = true;
  return peelTex;
}

/**
 * Fine metallic basecoat micro-flake normal map for cars whose GLB paint has no embedded flake map.
 * Gives metallic/pearl/candy finishes authentic sparkling micro-facets beneath the smooth clear coat.
 */
let flakeTex: THREE.DataTexture | null = null;
function metallicFlake() {
  if (flakeTex) return flakeTex;
  const N = 256, px = new Uint8Array(N * N * 4);
  let seed = 987654321;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  // Tileable 2x2 micro-grain cells so adjacent pixels form crisp tiny metallic platelets
  const G = 128, gx = new Float32Array(G * G), gy = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) {
    const ang = rnd() * Math.PI * 2, tilt = 0.08 * Math.sqrt(rnd());
    gx[i] = Math.cos(ang) * tilt;
    gy[i] = Math.sin(ang) * tilt;
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const cx = Math.floor((x / N) * G) % G, cy = Math.floor((y / N) * G) % G;
    const nx = gx[cy * G + cx], ny = gy[cy * G + cx], nz = Math.sqrt(Math.max(0.1, 1 - nx * nx - ny * ny));
    const i = (y * N + x) * 4;
    px[i] = (nx * 0.5 + 0.5) * 255;
    px[i + 1] = (ny * 0.5 + 0.5) * 255;
    px[i + 2] = (nz * 0.5 + 0.5) * 255;
    px[i + 3] = 255;
  }
  flakeTex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat);
  flakeTex.wrapS = flakeTex.wrapT = THREE.RepeatWrapping;
  // 56 repeats over a ~4 m body put each platelet at a few tenths of a millimetre - invisible at 2 m, which read as
  // "no flake" in the garage. 24 repeats is a ~1.3 mm platelet, the Heat-scale sparkle you can see standing next to it.
  flakeTex.repeat.set(24, 24);
  flakeTex.generateMipmaps = true;
  flakeTex.minFilter = THREE.LinearMipmapLinearFilter;
  flakeTex.magFilter = THREE.LinearFilter;
  flakeTex.anisotropy = 4;
  flakeTex.needsUpdate = true;
  return flakeTex;
}

/**
 * De-branded high-performance tyre tread & vulcanized rubber micro-grain detail normal map (256x256 tileable).
 * Adds crisp diagonal water-evacuation grooves, circumferential ribs, and sidewall rubber grain without extra polygons.
 */
let tyreNormalTex: THREE.DataTexture | null = null;
function tyreDetailNormal() {
  if (tyreNormalTex) return tyreNormalTex;
  const N = 256, h = new Float32Array(N * N);
  let seed = 424242;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      // 3 main circumferential rain grooves + asymmetric V-chevron sipes + fine vulcanized rubber micro-grain
      const g1 = Math.abs(u - 0.25) < 0.032 ? -0.85 : 0;
      const g2 = Math.abs(u - 0.50) < 0.036 ? -0.95 : 0;
      const g3 = Math.abs(u - 0.75) < 0.032 ? -0.85 : 0;
      const side = u < 0.5 ? 1 : -1;
      const diag = ((v * 14 + side * u * 3.4) % 1 + 1) % 1;
      const sipe = diag < 0.14 ? -0.58 * Math.sin((diag / 0.14) * Math.PI) : 0;
      const grain = (rnd() - 0.5) * 0.14;
      h[y * N + x] = Math.min(g1, g2, g3) + sipe * 0.65 + grain;
    }
  }
  const px = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)];
    const dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
    const nx = -dx * 2.4, ny = -dy * 2.4, l = Math.hypot(nx, ny, 1), i = (y * N + x) * 4;
    px[i] = (nx / l * 0.5 + 0.5) * 255;
    px[i + 1] = (ny / l * 0.5 + 0.5) * 255;
    px[i + 2] = (1 / l * 0.5 + 0.5) * 255;
    px[i + 3] = 255;
  }
  tyreNormalTex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat);
  tyreNormalTex.wrapS = tyreNormalTex.wrapT = THREE.RepeatWrapping;
  tyreNormalTex.repeat.set(6, 6);
  tyreNormalTex.generateMipmaps = true;
  tyreNormalTex.minFilter = THREE.LinearMipmapLinearFilter;
  tyreNormalTex.magFilter = THREE.LinearFilter;
  tyreNormalTex.anisotropy = 8;
  tyreNormalTex.needsUpdate = true;
  return tyreNormalTex;
}

/**
 * 2x2 twill automotive carbon-fiber weave albedo + detail normal maps (128x128 tileable).
 * Applied cleanly to any `carbon` material lacking embedded textures (zero extra polygons).
 */
let carbonMapsCache: { map: THREE.DataTexture; normalMap: THREE.DataTexture } | null = null;
function carbonWeaveMaps() {
  if (carbonMapsCache) return carbonMapsCache;
  const N = 128;
  const col = new Uint8Array(N * N * 4);
  const h = new Float32Array(N * N);
  const cell = 8; // 8 px per fiber tow -> 4x4 twill repeat = 32 px -> 4 full repeats per 128 px
  for (let y = 0; y < N; y++) {
    const cy = Math.floor(y / cell), ly = (y % cell) / cell;
    for (let x = 0; x < N; x++) {
      const cx = Math.floor(x / cell), lx = (x % cell) / cell;
      const phase = (cx + cy) & 3;
      const warp = phase < 2; // 2-over-2 twill pattern
      const profile = warp ? Math.sin(lx * Math.PI) : Math.sin(ly * Math.PI);
      const cross = warp ? Math.sin(ly * Math.PI) : Math.sin(lx * Math.PI);
      const relief = (0.35 + 0.65 * profile) * (0.72 + 0.28 * cross);
      h[y * N + x] = relief;
      const shade = warp ? 26 + relief * 28 : 16 + relief * 20;
      const i = (y * N + x) * 4;
      col[i] = Math.round(shade);
      col[i + 1] = Math.round(shade * 1.02);
      col[i + 2] = Math.round(shade * 1.07);
      col[i + 3] = 255;
    }
  }
  const nor = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)];
    const dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
    const nx = -dx * 2.2, ny = -dy * 2.2, l = Math.hypot(nx, ny, 1), i = (y * N + x) * 4;
    nor[i] = (nx / l * 0.5 + 0.5) * 255;
    nor[i + 1] = (ny / l * 0.5 + 0.5) * 255;
    nor[i + 2] = (1 / l * 0.5 + 0.5) * 255;
    nor[i + 3] = 255;
  }
  const map = new THREE.DataTexture(col, N, N, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(18, 18);
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = new THREE.DataTexture(nor, N, N, THREE.RGBAFormat);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(18, 18);
  normalMap.generateMipmaps = true;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  carbonMapsCache = { map, normalMap };
  return carbonMapsCache;
}

/**
 * Cross-drilled & radially slotted brushed-steel ventilated brake rotor maps (256x256).
 * Preserves live thermal incandescence (`rotorGlow`) while giving rotors realistic close-up mechanical detail.
 */
let rotorMapsCache: { map: THREE.DataTexture; normalMap: THREE.DataTexture } | null = null;
function brakeRotorMaps() {
  if (rotorMapsCache) return rotorMapsCache;
  const N = 256;
  const col = new Uint8Array(N * N * 4);
  const h = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const dy = (y / (N - 1)) * 2 - 1;
    for (let x = 0; x < N; x++) {
      const dx = (x / (N - 1)) * 2 - 1;
      const r = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      // Concentric pad-wear lathe grooves + 10 curved ventilation slots + 4-row cross-drilled cooling holes
      const brushed = 0.5 + 0.5 * Math.sin(r * 210) * 0.6 + 0.25 * Math.sin(r * 92);
      const inBand = r > 0.44 && r < 0.94;
      let hole = 0;
      let slot = 0;
      if (inBand) {
        const sector = ((ang / (Math.PI * 2)) * 10 + 10) % 1;
        const curved = ((sector - (r - 0.44) * 0.55) % 1 + 1) % 1;
        if (curved < 0.038) slot = 1;
        for (const hr of [0.54, 0.66, 0.78, 0.88]) {
          const ha = ((ang + hr * 1.15) / (Math.PI * 2) * 18 + 18) % 1;
          const d = Math.hypot((r - hr) * 1.1, (ha - 0.5) * 0.22);
          if (d < 0.026) hole = 1;
        }
      }
      const recessed = Math.max(hole, slot * 0.85);
      h[y * N + x] = (inBand ? brushed * 0.22 : 0.05) - recessed * 0.95;
      const baseLum = r < 0.42 ? 58 : inBand ? 148 + brushed * 32 : 90;
      const lum = Math.round(baseLum * (1 - recessed * 0.78));
      const i = (y * N + x) * 4;
      col[i] = lum;
      col[i + 1] = Math.min(255, Math.round(lum * 1.01));
      col[i + 2] = Math.min(255, Math.round(lum * 1.04));
      col[i + 3] = 255;
    }
  }
  const nor = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)];
    const dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
    const nx = -dx * 3.0, ny = -dy * 3.0, l = Math.hypot(nx, ny, 1), i = (y * N + x) * 4;
    nor[i] = (nx / l * 0.5 + 0.5) * 255;
    nor[i + 1] = (ny / l * 0.5 + 0.5) * 255;
    nor[i + 2] = (1 / l * 0.5 + 0.5) * 255;
    nor[i + 3] = 255;
  }
  const map = new THREE.DataTexture(col, N, N, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const normalMap = new THREE.DataTexture(nor, N, N, THREE.RGBAFormat);
  normalMap.generateMipmaps = true;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;

  rotorMapsCache = { map, normalMap };
  return rotorMapsCache;
}

/**
 * Soft under-chassis + 4-tire contact ambient-occlusion shadow map (256x256).
 * Grounds every car onto wet asphalt and showroom floors without dynamic shadow-map cost.
 */
let shadowTex: THREE.DataTexture | null = null;
function contactShadowTex() {
  if (shadowTex) return shadowTex;
  const N = 256, px = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    const v = (y / (N - 1)) * 2 - 1; // -1 rear .. +1 front
    for (let x = 0; x < N; x++) {
      const u = (x / (N - 1)) * 2 - 1; // -1 right .. +1 left
      // Rounded-box signed distance for the underbody footprint (u in [-0.70, 0.70], v in [-0.76, 0.76])
      const qx = Math.max(0, Math.abs(u) - 0.56), qy = Math.max(0, Math.abs(v) - 0.62);
      const dist = Math.hypot(qx, qy);
      const bodyAo = Math.max(0, 1 - dist / 0.34);
      const bodySoft = bodyAo * bodyAo * (3 - 2 * bodyAo) * 0.86;
      // Extra concentrated contact patches directly beneath the 4 tires
      let tyreAo = 0;
      for (const tu of [-0.66, 0.66]) {
        for (const tv of [-0.52, 0.50]) {
          const d = Math.hypot((u - tu) / 0.19, (v - tv) / 0.22);
          const w = Math.max(0, 1 - d);
          tyreAo = Math.max(tyreAo, w * w * 0.94);
        }
      }
      const alpha = Math.min(1, Math.max(bodySoft, tyreAo));
      const i = (y * N + x) * 4;
      px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = Math.round(alpha * 255);
    }
  }
  shadowTex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat);
  shadowTex.generateMipmaps = true;
  shadowTex.minFilter = THREE.LinearMipmapLinearFilter;
  shadowTex.magFilter = THREE.LinearFilter;
  shadowTex.needsUpdate = true;
  return shadowTex;
}

/**
 * Soft radial wet-road / garage-floor exhaust flame bounce reflection texture (128x128 RGBA).
 * Elongated rearward behind the tailpipes for realistic Forza wet-asphalt reflection without any PointLight.
 */
let bounceGlowTex: THREE.DataTexture | null = null;
function exhaustBounceTex() {
  if (bounceGlowTex) return bounceGlowTex;
  const N = 128, px = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    const v = (y / (N - 1)) * 2 - 1; // -1..+1 along car Z
    for (let x = 0; x < N; x++) {
      const u = (x / (N - 1)) * 2 - 1; // -1..+1 across car X
      // Slightly concentrated hot pool near pipe exit, softer long wet-asphalt sheen trailing behind
      const d = Math.hypot(u * 1.12, (v + 0.16) * 0.92);
      const core = Math.max(0, 1 - d / 0.52);
      const halo = Math.max(0, 1 - d / 1.0);
      const val = Math.min(1, core * core * 0.72 + halo * halo * halo * 0.58);
      const c = Math.round(val * 255);
      const i = (y * N + x) * 4;
      px[i] = c; px[i + 1] = c; px[i + 2] = c; px[i + 3] = c;
    }
  }
  bounceGlowTex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat);
  bounceGlowTex.generateMipmaps = true;
  bounceGlowTex.minFilter = THREE.LinearMipmapLinearFilter;
  bounceGlowTex.magFilter = THREE.LinearFilter;
  bounceGlowTex.needsUpdate = true;
  return bounceGlowTex;
}

/**
 * Radial motion-blurred forged-alloy spoke texture (256x256 RGBA) for high-speed wheels.
 * Keeps semi-transparent swept gaps between blurred spoke arcs so brake calipers & rotors remain subtly visible.
 */
let blurSpokeTex: THREE.DataTexture | null = null;
function spokeBlurTex() {
  if (blurSpokeTex) return blurSpokeTex;
  const N = 256, px = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    const dy = (y / (N - 1)) * 2 - 1;
    for (let x = 0; x < N; x++) {
      const dx = (x / (N - 1)) * 2 - 1;
      const r = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      // 5 twin-spoke radial blur harmonics + concentric machined rings
      const s5 = 0.5 + 0.5 * Math.cos(ang * 5);
      const s10 = 0.5 + 0.5 * Math.cos(ang * 10 + 0.4);
      const spokeBand = 0.52 + 0.30 * s5 + 0.18 * s10;
      const ring = 0.88 + 0.12 * Math.sin(r * 38);
      const hub = r < 0.28 ? 0.95 : 0;
      const innerFade = THREE.MathUtils.smoothstep(r, 0.16, 0.26);
      const outerFade = 1 - THREE.MathUtils.smoothstep(r, 0.84, 0.98);
      const alpha = Math.max(hub * (1 - THREE.MathUtils.smoothstep(r, 0.22, 0.30)), innerFade * outerFade * (0.38 + 0.42 * spokeBand));
      const lum = Math.round(THREE.MathUtils.clamp((0.26 + 0.28 * spokeBand) * ring, 0, 1) * 255);
      const i = (y * N + x) * 4;
      px[i] = lum;
      px[i + 1] = Math.min(255, Math.round(lum * 1.02));
      px[i + 2] = Math.min(255, Math.round(lum * 1.06));
      px[i + 3] = Math.round(THREE.MathUtils.clamp(alpha, 0, 1) * 255);
    }
  }
  blurSpokeTex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat);
  blurSpokeTex.colorSpace = THREE.SRGBColorSpace;
  blurSpokeTex.generateMipmaps = true;
  blurSpokeTex.minFilter = THREE.LinearMipmapLinearFilter;
  blurSpokeTex.magFilter = THREE.LinearFilter;
  blurSpokeTex.needsUpdate = true;
  return blurSpokeTex;
}

/** Grounded under-car contact shadow plane (shared by player, AI traffic, and remote cars). */
export function createContactShadow(width = 2.35, length = 4.95, centerZ = -0.05, strengthNode?: THREE.Node<'float'>) {
  const geo = new THREE.PlaneGeometry(width, length);
  geo.rotateX(-Math.PI / 2);
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const tex = texture(contactShadowTex(), uv());
  const op = strengthNode ? tex.a.mul(strengthNode) : tex.a.mul(0.88);
  m.colorNode = vec4(0, 0, 0, 1);
  m.opacityNode = op;
  const mesh = new THREE.Mesh(geo, m);
  mesh.name = 'wheel_contact_shadow'; // 'wheel_' prefix: ignored by DamageVisuals denting
  mesh.position.set(0, 0.015, centerZ);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = -1;
  return mesh;
}

/** Deep-clone a cached GLTF scene along with its material table (preserving intra-model material sharing). */
function cloneCarScene(src: THREE.Object3D): THREE.Object3D {
  const root = src.clone(true);
  const clonedMats = new Map<THREE.Material, THREE.Material>();
  const mapMat = (m: THREE.Material) => {
    let c = clonedMats.get(m);
    if (!c) { c = m.clone(); clonedMats.set(m, c); }
    return c;
  };
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(mapMat) : mapMat(mesh.material);
  });
  return root;
}

const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1), ONE = new THREE.Vector3(1, 1, 1);
/** Shared unit ring geometries across all cars & wheels (cuts mobile GPU buffer allocations by 8x). */
let sharedBlurRingGeo: THREE.RingGeometry | null = null;
let sharedRotorRingGeo: THREE.RingGeometry | null = null;

/**
 * Game-side material setup shared by the player, AI and remote cars:
 *  - paint: dual-layer automotive clear coat + metallic micro-flake normal + fine lacquer orange peel;
 *  - glass: smoked automotive laminated physical glass with sharp Fresnel clear-coat sky/neon reflections;
 *  - carbon, mirrors, rims, rotors, and tyres tuned for physically plausible night/studio response.
 */
export function setupCarMaterials(model: THREE.Object3D, cfg: CarVisualConfig, paint: THREE.ColorRepresentation | null, shadows = true) {
  let paintMat: THREE.MeshPhysicalMaterial | null = null;
  let glassMat: THREE.MeshPhysicalMaterial | null = null;
  let carbonMat: THREE.MeshPhysicalMaterial | null = null;
  const color = paint === null ? new THREE.Color().setRGB(...cfg.default_paint, THREE.SRGBColorSpace) : new THREE.Color(paint);
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.name === 'wheel_contact_shadow') return;
    m.castShadow = true;
    m.receiveShadow = shadows;
    const mats = materialsOf(m);
    mats.forEach((mat, i) => {
      const assign = (next: THREE.Material) => {
        if (Array.isArray(m.material)) m.material[i] = next; else m.material = next;
      };
      if (mat.name === cfg.paint_material) {
        if (!paintMat) {
          const src = mat as unknown as THREE.MeshPhysicalMaterial;
          const nodePaint = new THREE.MeshPhysicalNodeMaterial({
            name: mat.name,
            map: src.map ?? null,
            normalMap: src.normalMap ?? metallicFlake(),
            normalScale: src.normalMap ? src.normalScale.clone() : new THREE.Vector2(0.05, 0.05),
            roughnessMap: src.roughnessMap ?? null,
            metalnessMap: src.metalnessMap ?? null,
            aoMap: src.aoMap ?? null,
            metalness: 0.45,
            roughness: 0.22,
          });
          nodePaint.clearcoat = 1;
          nodePaint.clearcoatRoughness = 0.018;   // hard, near-mirror lacquer coat highlight
          nodePaint.clearcoatNormalMap = orangePeel();
          nodePaint.clearcoatNormalScale.set(0.018, 0.018);
          nodePaint.ior = 1.52;
          nodePaint.specularIntensity = 1.08;
          nodePaint.iridescenceIOR = 1.7;
          nodePaint.iridescenceThicknessMinimum = 200;   // r187: replaces iridescenceThicknessRange = [200, 520]
          nodePaint.iridescenceThicknessMaximum = 520;
          nodePaint.envMapIntensity = 1.45;
          nodePaint.color.copy(color);
          nodePaint.userData.livery = installLivery(nodePaint as unknown as THREE.MeshPhysicalMaterial);   // dual-layer WGSL car paint + liveries + dirt/wear
          paintMat = nodePaint as unknown as THREE.MeshPhysicalMaterial;
        }
        if (paintMat) assign(paintMat);
        return;
      }
      if (mat.name === 'glass') {
        if (!glassMat) {
          glassMat = new THREE.MeshPhysicalMaterial({
            name: 'glass',
            color: new THREE.Color(0x070a10),
            transparent: true,
            opacity: 0.56,
            roughness: 0.012,
            metalness: 0.05,
            ior: 1.52,
            specularIntensity: 1.05,
            clearcoat: 1.0,
            clearcoatRoughness: 0.008,
            envMapIntensity: 2.05,
            depthWrite: false,
          });
        }
        assign(glassMat);
        return;
      }
      if (mat.name === 'carbon') {
        if (!carbonMat) {
          const std = mat as THREE.MeshStandardMaterial;
          const cw = (!std.map && !std.normalMap) ? carbonWeaveMaps() : null;
          carbonMat = new THREE.MeshPhysicalMaterial({
            name: 'carbon',
            color: std.color ? std.color.clone() : new THREE.Color(cw ? 0xffffff : 0x101215),
            map: std.map ?? cw?.map ?? null,
            normalMap: std.normalMap ?? cw?.normalMap ?? null,
            normalScale: std.normalMap ? std.normalScale.clone() : new THREE.Vector2(0.45, 0.45),
            roughnessMap: std.roughnessMap ?? null,
            aoMap: std.aoMap ?? null,
            metalness: 0.28,
            roughness: 0.25,
            clearcoat: 0.90,
            clearcoatRoughness: 0.045,
            envMapIntensity: 1.45,
          });
          carbonMat.userData.aero = installAero(carbonMat);      // garage aero finishes
        }
        assign(carbonMat);
        return;
      }
      if (/^mirror_glass$|^mirror\./i.test(mat.name)) {
        const std = mat as THREE.MeshStandardMaterial;
        std.color?.setHex(0xf2f6ff);
        std.metalness = 1.0;
        std.roughness = 0.015;
        std.envMapIntensity = 1.85;
      } else if (/^tyre|^tire/i.test(mat.name)) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std.color && std.color.r < 0.025) std.color.setRGB(0.036, 0.038, 0.042);
        std.metalness = 0.0;
        std.roughness = Math.min(Math.max(std.roughness ?? 0.78, 0.70), 0.84);
        if (!std.normalMap) {
          std.normalMap = tyreDetailNormal();
          std.normalScale = new THREE.Vector2(0.55, 0.55);
        }
        std.envMapIntensity = 0.85;
      } else if (/^rim/i.test(mat.name)) {
        const std = mat as THREE.MeshStandardMaterial;
        std.metalness = Math.max(std.metalness ?? 0.92, 0.90);
        std.roughness = Math.min(std.roughness ?? 0.20, 0.22);
        std.envMapIntensity = 1.65;
      } else if (mat.name === 'disc' || /^brake_?disc|^rotor/i.test(mat.name)) {
        const std = mat as THREE.MeshStandardMaterial;
        std.metalness = 0.94;
        std.roughness = 0.24;
        std.envMapIntensity = 1.50;
        if (!std.map && !std.normalMap) {
          const rm = brakeRotorMaps();
          std.map = rm.map;
          std.normalMap = rm.normalMap;
          std.normalScale = new THREE.Vector2(0.6, 0.6);
        }
      } else if (/^caliper/i.test(mat.name)) {
        const phys = mat as THREE.MeshPhysicalMaterial;
        phys.metalness = Math.max(phys.metalness ?? 0.45, 0.45);
        phys.roughness = Math.min(phys.roughness ?? 0.28, 0.28);
        if ('clearcoat' in phys) {
          phys.clearcoat = 0.78;
          phys.clearcoatRoughness = 0.12;
        }
        if (!phys.normalMap) {
          phys.normalMap = orangePeel();
          phys.normalScale = new THREE.Vector2(0.08, 0.08);
        }
        phys.envMapIntensity = 1.4;
      } else if (/lens|headlight_glass|lamp_glass/i.test(mat.name)) {
        const phys = mat as THREE.MeshPhysicalMaterial;
        phys.roughness = Math.min(phys.roughness ?? 0.03, 0.03);
        if ('clearcoat' in phys) {
          phys.clearcoat = 1.0;
          phys.clearcoatRoughness = 0.015;
        }
        phys.envMapIntensity = 1.9;
      }
      // glass that asks for real refraction costs a second drawing of the whole scene and, being black, shows nothing: plain tinted panes instead
      { const p = mat as THREE.MeshPhysicalMaterial; if ((p.transmission ?? 0) > 0) { const c = p.color, dark = Math.max(c.r, c.g, c.b) < 0.2; p.transmission = 0; p.transmissionMap = null; p.thickness = 0; p.transparent = true; p.depthWrite = false; p.opacity = Math.min(p.opacity < 1 ? p.opacity : 0.35, dark ? 0.6 : 0.35); if (dark) p.opacity = 0.6; } }
      if (mat.name === 'light_beam') m.visible = false;   // fake beams: replaced by real spot lights
    });
  });
  model.userData.carMats = { paint: paintMat, glass: glassMat, carbon: carbonMat };
  // Panel badges: if the GLB doesn't already carry our Blender-sculpted OpenGrid 3D crests (`badge_nose`/`badge_rear`),
  // place a clean chrome fallback emblem sized from the model's own bounds.
  try {
    const hasBakedBadges = !!(model.getObjectByName('badge_nose') || model.getObjectByName('badge_rear'));
    const bb = new THREE.Box3().setFromObject(model);
    const h = bb.max.y - bb.min.y;
    if (!hasBakedBadges && h > 0.5) {
      const chrome = new THREE.MeshPhysicalMaterial({ name: 'badge_chrome', color: 0xdfe3e8, metalness: 1, roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.04 });
      const ring = new THREE.TorusGeometry(h * 0.042, h * 0.0075, 8, 32);
      const nose = new THREE.Mesh(ring, chrome);
      nose.position.set(0, bb.min.y + h * 0.46, bb.max.z + 0.012);
      nose.name = 'badge_nose';
      const rear = new THREE.Mesh(ring, chrome);
      rear.position.set(0, bb.min.y + h * 0.5, bb.min.z - 0.012);
      rear.name = 'badge_rear';
      model.add(nose, rear);
    }
  } catch { /* badges are cosmetic */ }
  return paintMat as THREE.MeshPhysicalMaterial | null;
}

export class CarVisual {
  readonly root = new THREE.Group();          // placed at the physics body (CG)
  private wheels: { node: THREE.Object3D; rest: THREE.Quaternion; restPos: THREE.Vector3; radius: number; caliper?: THREE.Object3D; caliperRest?: THREE.Quaternion; spin: number; off: boolean; hub: THREE.Vector3; rotorHeat: THREE.UniformNode<'float', number>; rotorGlow: THREE.UniformNode<'vec3', THREE.Vector3>; blur?: THREE.Object3D; glow?: THREE.Object3D }[] = [];
  /** seconds between DRAWN frames (main.ts sets it from the cap): decides when the spokes alias and the blur disc takes over */
  renderDt = 1 / 60;
  private blurMat: THREE.MeshStandardNodeMaterial | null = null;
  /** blur disc strength (0..1): a shader uniform, because a plain material.opacity change is not picked up after the first compile */
  private blurOp = uniform(0);
  private shadowOp = uniform(0.92);
  private contactShadow: THREE.Mesh;
  private tailMats: THREE.MeshStandardMaterial[] = []; private lamps: Lamps | null = null;
  /** the file's own glowing lamp materials (config lamps.*_materials) with the glow they were made with */
  private lampMats: { mat: THREE.MeshStandardMaterial; full: number; head: boolean }[] = [];
  private lastUpdate = 0;
  /** headlight strength factor: 1 driving, ~0.015 in the showroom (title/garage), where bright nose spots otherwise bloom into a fireball */
  dim = 1;
  private qa = new THREE.Quaternion();
  private qb = new THREE.Quaternion();
  private tmpCentre = new THREE.Vector3();
  private physInv = new THREE.Matrix4();
  readonly cg: THREE.Vector3;
  headlights: THREE.SpotLight[] = [];
  readonly headlightIntensity = 900;
  /** Headlight switch (L). Off = intensity 0, never visible = false (that recompiles every material). */
  lightsOn = true;
  lightsBroken = false;
  /** the tail and brake lights, broken by a rear hit (a front one leaves them working) */
  rearLightsBroken = false;
  readonly velocity = new THREE.Vector3();   // m/s, world (for debris)
  /** The car's own clone of the paint material (garage colour + finish). */
  readonly paint: THREE.MeshPhysicalMaterial | null;
  /** garage parts and colours (custom.ts) and the driver in the seat (driver.ts) */
  readonly custom: CarCustomizer;
  readonly driver: Driver;
  /** steering wheel, instruments, mirror, seats and the rest of the inside (null: a car without cabin measurements) */
  readonly cockpit: Cockpit | null = null;
  /** True modular hinged doors, hood, trunk, hydraulic struts & engine/frunk/trunk bays (carPanelSplitter.ts). */
  readonly modularPanels: ModularPanelRig;

  private constructor(readonly cfg: CarVisualConfig, readonly model: THREE.Object3D, shared?: THREE.SpotLight[]) {
    this.cg = new THREE.Vector3(...cfg.cg_in_model_m);
    model.position.copy(this.cg).negate();
    this.root.add(model);
    const n = cfg.wheel_nodes;
    for (const name of [n.fl, n.fr, n.rl, n.rr]) {
      const node = model.getObjectByName(name)!;
      const caliper = model.getObjectByName(name.replace('wheel', 'caliper'));
      this.recentreWheel(node);
      const rotorHeat = uniform(0);
      const rotorGlow = uniform(new THREE.Vector3());
      const radius = this.addBlurDisc(node, rotorGlow);
      this.wheels.push({
        node,
        rest: node.quaternion.clone(),
        restPos: node.position.clone(),
        radius,
        caliper,
        caliperRest: caliper?.quaternion.clone(),
        spin: 0,
        off: false,
        hub: node.position.clone(),
        rotorHeat,
        rotorGlow,
        blur: node.getObjectByName(`wheel_blur_${node.name}`),
        glow: node.getObjectByName(`wheel_rotor_glow_${node.name}`),
      });
    }
    this.paint = setupCarMaterials(model, cfg, null);
    // Collect rear taillight materials so braking dynamically boosts tail glow
    const seenTail = new Set<THREE.Material>();
    for (const nm of cfg.rear_lights ?? []) {
      model.getObjectByName(nm)?.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        for (const mat of materialsOf(m) as THREE.MeshStandardMaterial[]) {
          if (mat.emissive && (mat.emissive.r > 0.05 || /tail/i.test(mat.name)) && !seenTail.has(mat)) {
            seenTail.add(mat);
            this.tailMats.push(mat);
          }
        }
      });
    }
    if (cfg.lamps) {
      this.lamps = Lamps.build(model, cfg.lamps);
      const seen = new Set<THREE.Material>(), T = cfg.lamps.tail_materials ?? [], H = cfg.lamps.head_materials ?? [];
      if (T.length + H.length) model.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) for (const mat of materialsOf(o as THREE.Mesh) as THREE.MeshStandardMaterial[]) {
          const head = H.includes(mat.name); if (seen.has(mat) || !(head || T.includes(mat.name))) continue;
          seen.add(mat); this.lampMats.push({ mat, full: Math.max(mat.emissiveIntensity, 1), head });
        }
      });
    }
    // Soft ground contact shadow beneath chassis + 4 tires
    const cb = cfg.collision_box;
    this.contactShadow = createContactShadow(cb.size_m[0] * 1.24, cb.size_m[2] * 1.18, cb.centre_in_model_m[2], this.shadowOp as unknown as THREE.Node<'float'>);
    // Seat contact shadow (and therefore visual.groundY) immediately from measured tyre bottoms so frame 0 in Garage sits flush on the turntable
    if (this.wheels.length) {
      let minB = Infinity;
      for (const w of this.wheels) minB = Math.min(minB, w.restPos.y - w.radius);
      if (Number.isFinite(minB)) this.contactShadow.position.y = minB + 0.014;
    }
    model.add(this.contactShadow);

    // The player's own car never needs to be in its headlight shadow map (the spots sit at its nose and shine away
    // from it): skipping its triangles + dent shader saves the biggest part of every shadow-update frame.
    model.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = false; });

    for (const [i, hp] of cfg.headlights.entries()) {
      const s = shared?.[i] ?? new THREE.SpotLight(0xfff3e0, this.headlightIntensity, 70, 0.42, 0.45, 2);
      s.position.set(hp[0], hp[1], hp[2]).sub(this.cg);
      s.target.position.copy(s.position).add(new THREE.Vector3(0, -1.1, 14));
      if (!shared) {
        s.castShadow = i === 0;
        s.shadow.mapSize.set(1024, 1024);
        s.shadow.camera.near = 0.3;
        s.shadow.bias = -0.0004;
      }
      this.root.add(s, s.target);
      this.headlights.push(s);
    }
    const mats = model.userData.carMats as { paint: THREE.MeshPhysicalMaterial | null; glass: THREE.MeshPhysicalMaterial | null; carbon: THREE.MeshPhysicalMaterial | null };
    this.modularPanels = prepareModularCarPanels(model, this.wheels.map((w) => w.node), cfg.model);
    this.custom = new CarCustomizer(model, mats.paint, mats.glass, mats.carbon, this.headlights, this.wheels.map((w) => w.node), this.modularPanels);
    this.custom.stockNozzles = () => this.detectExhaustNozzles();
    this.custom.onTips = () => { this.flameGroup?.removeFromParent(); this.flameGroup = null; this.flameNozzles = []; };   // rebuilt at the new pipes
    this.custom.onWidebodyTrack = (m) => { this.widebodyTrackM = m; };
    this.driver = new Driver(new THREE.Vector3(...(cfg.driver_seat_m ?? [0.36, 0.25, -0.3])));
    this.driver.root.scale.setScalar(cfg.driver_scale ?? 0.93);
    model.add(this.driver.root);
    if (cfg.cockpit) this.cockpit = new Cockpit(model, cfg.cockpit, cfg.model.match(/([a-z0-9_]+)_hero/)?.[1] ?? '', this.driver, this.modularPanels, cfg.driver_scale ?? 0.93);
    this.custom.onCabin = (c) => this.cockpit?.apply(c);
    for (const nm of cfg.hide_for_driver ?? []) { const o = model.getObjectByName(nm); if (o) o.visible = false; }
    if (typeof location === 'undefined' || new URLSearchParams(location.search).get('merge') !== '0') this.mergeStatic();
    this.custom.prepareWidebody();   // after the merge: the widebody deforms the meshes the car really draws
    this.cockpit?.line();
  }

  /**
   * Draw calls: the hero models are 34-143 meshes, and the car is drawn in the main pass, the planar road reflection and
   * the rear-view mirror (each draw costs CPU in three's WebGPU backend). Meshes that never move or change on their own
   * are merged by material (merge.ts) into the model; the rigid parts that move as one (the detachable bumpers and mirrors:
   * they sag and break off) are merged inside themselves. Kept as they are: wheels and calipers, every node the garage
   * swaps, hides or moves (custom.ts ownedNodes), the lamp nodes crash damage darkens (front_lights / rear_lights), a lamp
   * or tailpipe mesh whose material name does not say so (dimLamps and the flame anchors find those by mesh name), the
   * cockpit shells hidden for the driver, the driver, the contact shadow and anything hidden. Dents, paint and part colours
   * are per material and the dent matrices are taken after this (DamageVisuals), so they work on the merged meshes.
   * ?merge=0 keeps every mesh.
   */
  private mergeStatic() {
    const cfg = this.cfg, model = this.model;
    const keep: THREE.Object3D[] = [this.contactShadow, this.driver.root, ...(this.cockpit?.ownedNodes() ?? []), ...this.modularPanels.ownedNodes(), ...this.custom.ownedNodes()];
    for (const w of this.wheels) { keep.push(w.node); if (w.caliper) keep.push(w.caliper); }
    for (const nm of [...(cfg.front_lights ?? []), ...(cfg.rear_lights ?? []), ...(cfg.hide_for_driver ?? [])]) {
      const o = model.getObjectByName(nm);
      if (o) keep.push(o);
    }
    const scanExhaust = !(cfg as unknown as { exhaust_nozzles?: unknown[] }).exhaust_nozzles?.length;
    const named = (o: THREE.Object3D) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return false;
      const mat = materialsOf(m)[0]?.name ?? '';
      return (DIM.test(m.name) && !DIM.test(mat)) || (scanExhaust && EXH.test(m.name) && !EXH.test(mat));
    };
    // garage click class: the part's (mesh + material + ancestors) against the merged mesh's (name + material + ancestors)
    const tagFor = (root: THREE.Object3D) => {
      let above = '';
      for (let p: THREE.Object3D | null = root; p && p !== model; p = p.parent) above += ` ${p.name}`;
      return (m: THREE.Mesh, mat: THREE.Material, mergedName: string) => {
        let s = `${m.name} ${mat.name}`;
        for (let p = m.parent; p && p !== model; p = p.parent) s += ` ${p.name}`;
        const c = pickClass(s);
        return c < 0 || c === pickClass(`${mergedName} ${mat.name}${above}`) ? '' : PICK[c][1];
      };
    };
    const rigid = Object.keys(cfg.detachable ?? {}).map((nm) => model.getObjectByName(nm)).filter((o): o is THREE.Object3D => !!o);
    let saved = 0;
    for (const r of rigid) saved += mergeStaticMeshes(r, keep.filter((k) => k !== r), named, tagFor(r));
    saved += mergeStaticMeshes(model, [...keep, ...rigid], named, tagFor(model));
    // Also merge duplicate static sub-meshes inside each wheel hub (e.g. rim/bolt/tyre primitives sharing a material)
    // while keeping blur discs and brake glow rings intact so spin/steer/blur animations work identically.
    for (const w of this.wheels) {
      saved += mergeStaticMeshes(w.node, [], (o) => o.name.startsWith('wheel_blur_') || o.name.startsWith('wheel_brake_glow'));
    }

    // Move cabin interior, calipers, discs, wheel wells, mirrors, and small trim to PROP_DETAIL_LAYER:
    // 100% rendered in main camera & garage, skipped in wet-road planar reflection & rear-view mirror.
    const DETAIL_RE = /^(interior|seat|dashboard|dash|steering|wheel_well|underbody|caliper|disc|hood_inner|hardware|mechanical|nav_screen|wheel_driver|mirror_)/i;
    const movingDirect = new Set<THREE.Object3D>([
      this.contactShadow,
      this.driver.root,
      ...(this.cockpit?.ownedNodes() ?? []),
      ...rigid,
      ...this.modularPanels.ownedNodes(),
      ...this.custom.ownedNodes(),
      ...this.wheels.map((w) => w.node),
      ...this.wheels.map((w) => w.caliper).filter((c): c is THREE.Object3D => !!c),
    ]);
    const isDetailPart = (o: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = o; p && p !== model; p = p.parent) {
        if (DETAIL_RE.test(p.name)) return true;
      }
      const matName = ((o as THREE.Mesh).isMesh && !Array.isArray((o as THREE.Mesh).material))
        ? ((o as THREE.Mesh).material as THREE.Material)?.name ?? ''
        : '';
      return /^(interior|dash|hardware|mechanical|caliper|disc|wheel_well|trim|rubber|grille|exhaust_bore)/i.test(matName);
    };
    const inCabin = new Set<THREE.Object3D>();   // these freeze and layer their own
    for (const r of [this.driver.root, ...(this.cockpit?.ownedNodes() ?? [])]) r.traverse((o) => { inCabin.add(o); });
    saved += this.cockpit?.mergeStock() ?? 0;
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      if (o === model || inCabin.has(o)) return;
      if ((o as THREE.Mesh).isMesh && isDetailPart(o)) {
        o.layers.set(PROP_DETAIL_LAYER);
      }
      // Freeze local matrices on all static car sub-meshes & hidden aftermarket children (~1,250+ nodes skipped per frame!)
      // Moving container nodes themselves (wheels, calipers, detachable rigid groups, customizer anchors) stay auto-updated.
      if (!movingDirect.has(o) && o.parent !== this.driver.root) {
        o.updateMatrix();
        o.matrixAutoUpdate = false;
      }
    });

    let drawn = 0;
    model.traverseVisible((o) => { if ((o as THREE.Mesh).isMesh) drawn++; });
    model.userData.mergedAway = saved;
    console.info(`car ${cfg.model}: ${saved} meshes merged away, ${drawn} visible meshes left`);
  }

  /**
   * Radial spoke motion-blur ring placed slightly inboard of the outer rim lip so the 3D tyre sidewall,
   * outer rim lip, and inner brake caliper/rotor stay sharp while alloy spokes blur naturally at speed.
   * Returns measured outer tyre radius (m).
   */
  /**
   * A wheel node must sit at its hub, in the model's own space: the game steers and spins the node about its origin.
   * A node authored with its origin elsewhere is re-pivoted (the node moves to the hub, its children move back by the
   * same amount); nothing changes on screen.
   */
  private recentreWheel(node: THREE.Object3D) {
    // First: the node hangs directly under the model. Everything below places a wheel in MODEL space (hub position
    // from the physics, steer about the model's Y, spin about its X). The K-Concept's wheels hang under a node turned
    // -90 deg about X (a Z-up export): their "y" was the model's -z, so the car measured its ground 1.8 m too low and
    // stood that far above the garage floor.
    if (node.parent && node.parent !== this.model) { this.model.updateWorldMatrix(true, true); this.model.attach(node); }
    // A leaf mesh wheel (e.g. meshopt-quantized Sketchfab wheel_FL with 0 children) already carries its origin at the hub;
    // shifting node.position without children would displace it without moving its geometry.
    if (node.children.length === 0) return;
    node.updateWorldMatrix(true, true);
    const b = exactBox(node, new THREE.Matrix4().copy(node.matrixWorld).invert(), (m) => m.name.startsWith('wheel_blur_'));
    if (b.isEmpty()) return;
    const c = b.getCenter(new THREE.Vector3());
    if (c.length() < 0.02) return;
    for (const ch of node.children) ch.position.sub(c);
    node.position.add(c.clone().multiply(node.scale).applyQuaternion(node.quaternion));
    node.updateMatrixWorld(true);
  }

  private addBlurDisc(node: THREE.Object3D, glowNits: THREE.UniformNode<'vec3', THREE.Vector3>): number {
    const rimBox = new THREE.Box3(), all = new THREE.Box3(), tmp = new THREE.Box3();
    // Boxes in the wheel node's own space for child meshes (blur ring / rotor glow inherit node.scale), while the
    // returned tyreRadius MUST be in model-space metres — meshopt-quantized leaf wheel meshes carry `node.scale = r`
    // (vertices in [-1, 1]), so without multiplying by nodeScale the tyre measured 1.0 m and floated the car +0.66 m!
    node.updateWorldMatrix(true, true);
    const nodeScale = Math.max(Math.abs(node.scale.x), Math.abs(node.scale.y), Math.abs(node.scale.z)) || 1;
    // exact vertex extents (exactBox): a tyre mesh modelled at an angle inflates a transformed bounding box
    const nodeInv = new THREE.Matrix4().copy(node.matrixWorld).invert();
    const isRim = (m: THREE.Object3D) => { for (let o: THREE.Object3D | null = m; o && o !== node; o = o.parent) if (/rim/i.test(o.name)) return true; return false; };
    all.copy(exactBox(node, nodeInv, (m) => m.name.startsWith('wheel_blur_')));
    rimBox.copy(exactBox(node, nodeInv, (m) => m.name.startsWith('wheel_blur_') || !isRim(m)));
    void tmp;
    const box = rimBox.isEmpty() ? all : rimBox;
    const localTyreRadius = all.isEmpty() ? (0.335 / nodeScale) : Math.max(all.max.y - all.min.y, all.max.z - all.min.z) / 2;
    const tyreRadius = localTyreRadius * nodeScale;
    if (box.isEmpty()) return tyreRadius;
    const rimRadius = Math.min(localTyreRadius * 0.76, Math.max(box.max.y - box.min.y, box.max.z - box.min.z) / 2 * 0.92);
    const side = node.position.x >= 0 ? 1 : -1;
    // Place recessed 14 mm (in model metres -> divided by nodeScale in local space) inside the outer rim lip
    const outerX = side > 0 ? box.max.x : box.min.x;
    const x = outerX - side * (0.014 / nodeScale);
    if (!this.blurMat) {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.24, metalness: 0.88, transparent: true, depthWrite: false, side: THREE.DoubleSide });
      const st = texture(spokeBlurTex(), uv());
      m.colorNode = vec4(st.rgb, 1);
      m.opacityNode = st.a.mul(this.blurOp);
      this.blurMat = m;
    }
    if (!sharedBlurRingGeo) sharedBlurRingGeo = new THREE.RingGeometry(0.16, 1.0, 36, 1);
    const ring = new THREE.Mesh(sharedBlurRingGeo, this.blurMat);
    ring.scale.setScalar(rimRadius);
    ring.name = `wheel_blur_${node.name}`;   // 'wheel_' prefix: never dented
    ring.rotation.y = side * Math.PI / 2;
    ring.position.set(x, (box.max.y + box.min.y) / 2, (box.max.z + box.min.z) / 2);
    node.add(ring);

    // Thermal incandescent carbon-ceramic brake rotor glow ring inboard of spokes (uniform-only: 0 extra lights, 0 shader recompiles)
    const rMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const rp = uv().sub(0.5);
    const rr = rp.length().mul(2.0); // ~0.42 inner hat .. 0.79 outer rotor rim
    // Swept brake-pad band with fine machined grooves (the disc face, not the hat, carries the heat)
    const padBand = smoothstep(float(0.41), float(0.50), rr).mul(smoothstep(float(0.80), float(0.70), rr));
    const grooves = sin(rr.mul(76.0)).mul(0.09).add(0.91);
    const profile = padBand.mul(0.55).add(0.45).mul(grooves).clamp(0, 1);
    // Physical incandescence (core rs::incandescence): colour and brightness both come from the disc temperature
    rMat.colorNode = vec4(glowNits.mul(profile), 1);
    rMat.opacityNode = profile;
    if (!sharedRotorRingGeo) sharedRotorRingGeo = new THREE.RingGeometry(0.42, 0.79, 28, 1);
    const rotorGlow = new THREE.Mesh(sharedRotorRingGeo, rMat);
    rotorGlow.scale.setScalar(rimRadius);
    rotorGlow.name = `wheel_rotor_glow_${node.name}`;
    rotorGlow.rotation.y = side * Math.PI / 2;
    rotorGlow.position.set(outerX - side * (0.052 / nodeScale), (box.max.y + box.min.y) / 2, (box.max.z + box.min.z) / 2);
    node.add(rotorGlow);

    return tyreRadius;
  }

  /**
   * Paint for a finish. Clearcoat is the layer that makes paint read as paint instead of plastic (Metalness-only paint
   * looks like coloured plastic); the flake normal is what gives the metallic sparkle under a key light.
   *
   * Only a define change may set `needsUpdate`: colour, metalness, roughness, clearcoat and the flake normal scale are
   * uniforms, and marking the material dirty for those re-compiled the shader every time the garage changed a finish
   * (a visible hitch while browsing paint).
   */
  setPaint(hex: string, finish: Finish) {
    const m = this.paint;
    if (!m) return;
    const f = FINISHES[finish];
    const wasIri = (m.iridescence ?? 0) > 0;
    m.color.set(hex);
    m.clearcoat = f.clearcoat;
    m.specularIntensity = 1 - 0.88 * f.clearcoat;   // colour under lacquer has no surface of its own to glint: only bare finishes do
    m.clearcoatRoughness = f.ccRough;   // the coat's own highlight: crisp on candy, a sheen on satin
    m.roughness = f.roughness;
    m.metalness = f.metalness;
    m.iridescence = f.iridescence ?? 0;
    m.envMapIntensity = f.env;          // how much of the city mirrors in the coat (probe per frame)
    // NFS Heat read: metallic and candy flake read as glitter standing next to the car, pearl shimmers, gloss has a
    // quiet grain, satin/matte barely any. normalScale is a uniform, so this costs no recompile.
    const flake = finish === 'metallic' ? 0.20 : finish === 'candy' ? 0.24 : finish === 'pearl' ? 0.14 : finish === 'satin' ? 0.05 : finish === 'matte' ? 0 : 0.01;   // solid gloss has no flake
    m.normalScale.set(flake, flake);
    const lu = m.userData.livery as CarPaintWgslUniforms | undefined;
    if (lu) {
      lu.flakeStrength.value = finish === 'candy' ? 0.55 : finish === 'metallic' ? 0.48 : finish === 'pearl' ? 0.36 : finish === 'gloss' ? 0 : finish === 'satin' ? 0.08 : 0.0;
      lu.flopStrength.value = finish === 'pearl' ? 0.85 : finish === 'candy' ? 0.72 : finish === 'metallic' ? 0.58 : finish === 'gloss' ? 0.06 : finish === 'satin' ? 0.18 : 0.06;
    }
    if (wasIri !== ((m.iridescence ?? 0) > 0)) m.needsUpdate = true;
  }

  /** Model-space height of the tyres' lowest point: the garage sets the model down by this much onto its floor. */
  get groundY() { return this.contactShadow.position.y - 0.014; }

  /** Spot intensity from the switch and the damage state. */
  /** The driver's name on the number plate (plate.ts). */
  setPlate(name: string) { applyPlate(this.model, name); }

  applyHeadlights() {
    for (const s of this.headlights) s.intensity = this.lightsOn && !this.lightsBroken ? this.headlightIntensity * this.dim : 0;
  }

  /** Wheel i (FL FR RL RR): its node, tyre radius and current hub centre in MODEL space (crash damage tears wheels off). */
  wheel(i: number): { node: THREE.Object3D; radius: number; hub: THREE.Vector3 } { return this.wheels[i]; }
  /** A torn-off wheel is no longer placed by the suspension (DamageVisuals flies it as debris); false puts it back. */
  setWheelOff(i: number, off: boolean) { this.wheels[i].off = off; }

  /** Wheel hub centres and outer tyre radii in car MODEL space (used by Dents to keep crumpled fenders out of tyres). */
  wheelWells(): { pos: THREE.Vector3; radius: number }[] {
    return this.wheels.map((w) => ({
      pos: new THREE.Vector3(w.restPos.x + Math.sign(w.restPos.x) * this.widebodyTrackM, w.restPos.y, w.restPos.z),
      radius: w.radius,
    }));
  }

  /** Visual stance camber (radians, negative = top tilted inward) matching tuned physics camber 1:1. */
  private camberFrontRad = 0;
  private camberRearRad = 0;
  /** Outward wheel track spacer (m) synced with equipped widebody fender kit so wheels sit flush inside widebody arches. */
  private widebodyTrackM = 0;
  private qc = new THREE.Quaternion();
  /** Photorealistic dual-stage Mach-diamond exhaust VFX + wet-road bounce quad + exhaust heat shimmer (0 PointLights). */
  private flameGroup: THREE.Group | null = null;
  private flamePlumeGroup: THREE.Group | null = null;
  private flameBounceQuad: THREE.Mesh | null = null;
  private flameShimmerGroup: THREE.Group | null = null;
  private flameNozzles: THREE.Object3D[] = [];
  private flameIntU: THREE.UniformNode<'float', number> = uniform(0);
  private flameNosU: THREE.UniformNode<'float', number> = uniform(0);
  private flameBounceOpU: THREE.UniformNode<'float', number> = uniform(0);
  private flameHeatU: THREE.UniformNode<'float', number> = uniform(0);
  /** load-time warm-up running (main.ts): every on-demand mesh is drawn so its pipelines compile behind the loader */
  private warming = false;
  private flameLevel = 0;
  private exhaustHeatLevel = 0;
  private externalBrakeGlow = false;

  /**
   * Drive physical incandescent carbon-ceramic brake rotor glow per wheel [FL, FR, RL, RR].
   * Accepts physical temperatures in Celsius (360 C dull cherry -> 920 C incandescent orange-gold)
   * or pre-normalized intensities in [0..1]. Zero allocations, uniform-only (0 shader recompiles).
   */
  /**
   * Disc temperature (C) -> the glow ring's emission, from physics (core rs::incandescence, oxidised iron): nothing
   * below ~500 C, 1.1 nit at 700 C (dull red), 71 nit at 900 C. GLOW_NITS_PER_UNIT maps nits into this renderer's
   * (uncalibrated) emissive units, 25 nit per unit (see GLOW_NITS_PER_UNIT). Returns units.
   */
  private applyRotorTemp(w: CarVisual['wheels'][number], tempC: number): number {
    const t = GLOW_FORCE_C ?? tempC;
    const g = incandescence(t);
    w.rotorGlow.value.set(g[1] / GLOW_NITS_PER_UNIT, g[2] / GLOW_NITS_PER_UNIT, g[3] / GLOW_NITS_PER_UNIT);
    w.rotorHeat.value = g[0] / GLOW_NITS_PER_UNIT;
    return w.rotorHeat.value;
  }

  setBrakeGlow(tempsC: readonly [number, number, number, number]) {
    this.externalBrakeGlow = true;
    for (let i = 0; i < this.wheels.length && i < 4; i++) {
      const w = this.wheels[i];
      const t = tempsC[i] ?? 20;
      const heat = this.applyRotorTemp(w, t <= 1.5 ? 360 + THREE.MathUtils.clamp(t, 0, 1) * 560 : t);   // <= 1.5: old 0..1 input
      if (w.glow) {
        const v = this.warming || heat > 0.002;
        if (w.glow.visible !== v) w.glow.visible = v;
      }
    }
  }

  setStance(camberFrontDeg: number, camberRearDeg: number) {
    this.camberFrontRad = (camberFrontDeg * Math.PI) / 180;
    this.camberRearRad = (camberRearDeg * Math.PI) / 180;
  }

  /** Detect the exact rear-exit mouth (x, y, z) of every real exhaust pipe on this car model. */
  private detectExhaustNozzles(): { x: number; y: number; z: number; r: number }[] {
    const baked = (this.cfg as unknown as { exhaust_nozzles?: { x: number; y: number; z: number; r?: number }[] }).exhaust_nozzles;
    if (Array.isArray(baked) && baked.length) {
      return baked.map((n) => ({ x: n.x, y: n.y, z: n.z, r: n.r ?? 0.055 }));
    }
    this.model.updateMatrixWorld(true);
    const invModel = this.model.matrixWorld.clone().invert();
    const mLocal = new THREE.Matrix4();
    const vTmp = new THREE.Vector3();
    const buckets: { sx: number; sy: number; minZ: number; minY: number; maxY: number; n: number }[] = [];

    this.model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      const mats = materialsOf(mesh);
      const isEx = /exhaust|tailpipe|muffler/i.test(mesh.name || '')
        || mats.some((m) => /exhaust|tailpipe|muffler/i.test(m.name || ''));
      if (!isEx || /flame/i.test(mesh.name || '')) return;
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!pos || pos.count === 0) return;
      mLocal.multiplyMatrices(invModel, mesh.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        vTmp.fromBufferAttribute(pos, i).applyMatrix4(mLocal);
        // Only consider vertices near the rear half of the car
        if (vTmp.z > -0.5) continue;
        let b = buckets.find((k) => Math.abs(k.sx / k.n - vTmp.x) < 0.14 && Math.abs(k.sy / k.n - vTmp.y) < 0.14);
        if (!b) {
          b = { sx: 0, sy: 0, minZ: Infinity, minY: Infinity, maxY: -Infinity, n: 0 };
          buckets.push(b);
        }
        b.sx += vTmp.x;
        b.sy += vTmp.y;
        if (vTmp.z < b.minZ) b.minZ = vTmp.z;
        if (vTmp.y < b.minY) b.minY = vTmp.y;
        if (vTmp.y > b.maxY) b.maxY = vTmp.y;
        b.n++;
      }
    });

    if (buckets.length > 0) {
      return buckets
        .filter((b) => b.n >= 4)
        .sort((a, b) => a.sx / a.n - b.sx / b.n)
        .slice(0, 4)
        .map((b) => ({
          x: b.sx / b.n,
          y: (b.minY + b.maxY) * 0.5,
          z: b.minZ + 0.02, // tucked 2 cm inside pipe lip so flame erupts strictly from the bore!
          r: Math.max(0.036, Math.min(0.068, (b.maxY - b.minY) * 0.48)),
        }));
    }

    // Fallback for models without named exhaust meshes: tucked directly into the rear diffuser exit
    const cb = this.cfg.collision_box;
    const rearZ = cb.centre_in_model_m[2] - cb.size_m[2] * 0.5 + 0.04;
    const centerExit = /strix|basilisk/i.test(this.cfg.model);
    const xs = centerExit ? [-0.14, 0.14] : [-0.46, 0.46];
    return xs.map((x) => ({ x, y: centerExit ? 0.34 : 0.28, z: rearZ, r: 0.052 }));
  }

  /** Build contoured volumetric flame plume + crossed internal plasma fins (pointing along -Z from bore origin 0). */
  private buildExhaustPlumeGeo(): THREE.BufferGeometry {
    // Smooth aerodynamic jet envelope (v=0 at pipe mouth -> v=1 at flame tip)
    const pts: THREE.Vector2[] = [
      new THREE.Vector2(0.035, 0.00),
      new THREE.Vector2(0.060, 0.08),
      new THREE.Vector2(0.072, 0.20),
      new THREE.Vector2(0.062, 0.38),
      new THREE.Vector2(0.042, 0.58),
      new THREE.Vector2(0.018, 0.78),
      new THREE.Vector2(0.001, 0.94),
    ];
    const geo = new THREE.LatheGeometry(pts, 14);
    // Lathe grows along +Y -> rotate -90 deg around X so it shoots straight backward along -Z out of the tailpipe!
    geo.rotateX(-Math.PI / 2);
    return geo;
  }

  /** Photorealistic WebGPU TSL outer turbulent Mach-diamond flame tongue shader (zero hard edges, HDR bloom). */
  private createExhaustFlameMat(): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial();
    m.name = 'exhaust_mach_flame';
    m.transparent = true;
    m.blending = THREE.AdditiveBlending;
    m.depthWrite = false;
    m.side = THREE.DoubleSide;

    const p = uv();
    const v = p.y; // 0 = inside exhaust mouth, 1 = flame tip
    const u = p.x;

    // Fast supersonic turbulent gas flow scrolling backward out of the tailpipe
    const flowA = noise01(vec2(u.mul(3.5), v.mul(3.2).sub(time.mul(24.0))));
    const flowB = noise01(vec2(u.mul(7.0).add(2.3), v.mul(6.8).sub(time.mul(38.0))));
    const turb = flowA.mul(0.60).add(flowB.mul(0.40));

    // Standing Mach shock diamonds near the nozzle exit (signature real GT3 / anti-lag / titanium flame physics!)
    const shockWave = pow(max(float(0), sin(v.mul(29.0).sub(time.mul(18.0)))), float(3.4))
      .mul(smoothstep(float(0.02), float(0.10), v))
      .mul(smoothstep(float(0.70), float(0.14), v));

    // Soft view-angle Fresnel fade removes all hard cone silhouette lines from any viewing angle
    const fresnel = pow(abs(normalView.z), float(0.85));
    const throat = smoothstep(float(0.0), float(0.045), v);
    const tailFade = pow(max(float(0), float(1).sub(v).add(turb.sub(0.5).mul(0.30))), float(1.55));

    // Normal gasoline/anti-lag palette: white-blue throat -> cobalt Mach diamonds -> flickering amber-orange -> deep crimson tip
    const gasOuter = mix(vec3(1.0, 0.44, 0.04), vec3(0.86, 0.08, 0.01), smoothstep(float(0.32), float(0.95), v));
    const gasMid = mix(vec3(1.0, 0.86, 0.48), gasOuter, smoothstep(float(0.09), float(0.44), v));
    const gasCol = mix(gasMid, vec3(0.42, 0.82, 1.0), shockWave.mul(0.88))
      .add(vec3(0.94, 0.98, 1.0).mul(smoothstep(float(0.16), float(0.0), v).mul(1.15)));

    // Nitrous oxide [X] plasma palette: white-hot throat -> cyan-cobalt shock diamonds -> electric violet tip
    const nosOuter = mix(vec3(0.10, 0.56, 1.0), vec3(0.44, 0.14, 1.0), smoothstep(float(0.34), float(0.95), v));
    const nosCol = mix(vec3(0.82, 0.98, 1.0), nosOuter, smoothstep(float(0.09), float(0.48), v))
      .add(vec3(1.0, 1.0, 1.0).mul(shockWave.mul(0.98)));

    const flameRgb = mix(gasCol, nosCol, this.flameNosU);
    const alpha = throat.mul(tailFade).mul(fresnel).mul(turb.mul(0.55).add(0.45)).mul(this.flameIntU).clamp(0, 1);
    // HDR energy > 1.5 triggers rich emitter-biased WebGPU bloom right around the tailpipes
    const hdrBoost = float(3.9).add(shockWave.mul(2.6)).mul(this.flameIntU);
    m.colorNode = vec4(flameRgb.mul(hdrBoost), alpha);
    return m;
  }

  /** Inner white-blue supersonic plasma core with crisp cobalt Mach shock-diamond nodes. */
  private createExhaustCoreMat(): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial();
    m.name = 'exhaust_mach_core';
    m.transparent = true;
    m.blending = THREE.AdditiveBlending;
    m.depthWrite = false;
    m.side = THREE.DoubleSide;

    const p = uv();
    const v = p.y;
    const u = p.x;
    const flow = noise01(vec2(u.mul(4.5), v.mul(5.5).sub(time.mul(32.0))));
    const diamonds = pow(max(float(0), sin(v.mul(36.0).sub(time.mul(20.0)))), float(4.0))
      .mul(smoothstep(float(0.02), float(0.08), v))
      .mul(smoothstep(float(0.78), float(0.18), v));
    const fresnel = pow(abs(normalView.z), float(0.75));
    const coreFade = smoothstep(float(0.0), float(0.04), v).mul(pow(max(float(0), float(1).sub(v)), float(1.35)));
    const gasCore = mix(vec3(0.92, 0.97, 1.0), vec3(0.32, 0.72, 1.0), smoothstep(float(0.08), float(0.55), v))
      .add(vec3(1.0, 0.94, 0.85).mul(diamonds.mul(1.25)));
    const nosCore = mix(vec3(1.0, 1.0, 1.0), vec3(0.24, 0.86, 1.0), smoothstep(float(0.10), float(0.60), v))
      .add(vec3(0.85, 0.98, 1.0).mul(diamonds.mul(1.4)));
    const rgb = mix(gasCore, nosCore, this.flameNosU);
    const alpha = coreFade.mul(fresnel).mul(flow.mul(0.35).add(0.65)).mul(this.flameIntU).clamp(0, 1);
    const hdr = float(4.8).add(diamonds.mul(3.2)).mul(this.flameIntU);
    m.colorNode = vec4(rgb.mul(hdr), alpha);
    return m;
  }

  /** Shader-free wet-road & garage-floor ground-bounce reflection quad material (ZERO PointLights, ZERO recompiles!). */
  private createExhaustBounceMat(): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    m.name = 'exhaust_ground_bounce';
    const p = uv();
    const radial = texture(exhaustBounceTex(), p).r;
    // Wet asphalt micro-streak shimmer along the reflection axis
    const sheen = noise01(vec2(p.x.mul(10.0), p.y.mul(3.5).sub(time.mul(6.0)))).mul(0.28).add(0.72);
    const gasGlow = vec3(1.55, 0.50, 0.08);
    const nosGlow = vec3(0.16, 0.66, 1.95);
    const col = mix(gasGlow, nosGlow, this.flameNosU);
    const a = radial.mul(sheen).mul(this.flameBounceOpU).clamp(0, 1);
    m.colorNode = vec4(col.mul(a), a);
    return m;
  }

  /** Exhaust tip inner hot-bore orange glow + subtle rising thermal heat shimmer (zero PointLights). */
  private createExhaustShimmerMat(): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    m.name = 'exhaust_heat_shimmer';
    const p = uv();
    const centered = p.sub(0.5);
    const r = centered.length().mul(2.0);
    const wave = noise01(vec2(p.x.mul(5.0), p.y.mul(4.5).sub(time.mul(6.5))));
    const soft = smoothstep(float(1.0), float(0.15), r);
    // Deep hot titanium-amber bore glow + faint shimmering warm air haze
    const col = mix(vec3(1.35, 0.36, 0.04), vec3(1.85, 0.72, 0.16), wave.mul(0.65));
    const a = soft.mul(wave.mul(0.45).add(0.55)).mul(this.flameHeatU).mul(0.55).clamp(0, 1);
    m.colorNode = vec4(col.mul(a.mul(2.2)), a);
    return m;
  }

  /**
   * Load-time warm-up (main.ts, next to damage.warmup): the exhaust flames, ground-bounce reflection quad, and heat
   * shimmer are built now and drawn at zero intensity through the warm-up frames, and the wheel blur discs and rotor
   * glows stay drawn too, so their pipelines compile behind the loading screen instead of mid-drive.
   */
  warmup(on: boolean) {
    this.warming = on;         // wheel blur discs and rotor glows stay drawn too (update), so they compile now as well
    this.setExhaustFlame(0, false, 0, 0);   // builds all exhaust VFX meshes once
    if (!this.flameGroup) return;
    this.flameLevel = 0;
    this.exhaustHeatLevel = 0;
    this.flameIntU.value = 0;
    this.flameBounceOpU.value = 0;
    this.flameHeatU.value = 0;
    this.flameGroup.visible = on;
    if (this.flamePlumeGroup) this.flamePlumeGroup.visible = on;
    if (this.flameBounceQuad) this.flameBounceQuad.visible = on;
    if (this.flameShimmerGroup) this.flameShimmerGroup.visible = on;
  }

  /**
   * Trigger or sustain photorealistic dual-stage Mach-diamond flames, wet-road ground-bounce reflection glow,
   * and exhaust tip heat shimmer strictly from this car's exhaust pipes (ZERO PointLights, ZERO allocations).
   */
  setExhaustFlame(intensity: number, blueNos = false, roadWetness = 0.35, exhaustHeat = 0) {
    if (!this.flameGroup) {
      const g = new THREE.Group();
      g.name = 'wheel_exhaust_flames';
      const plumes = new THREE.Group();
      plumes.name = 'wheel_exhaust_plumes';
      const shimmers = new THREE.Group();
      shimmers.name = 'wheel_exhaust_shimmer';

      const plumeGeo = this.buildExhaustPlumeGeo();
      const outerMat = this.createExhaustFlameMat();
      const coreMat = this.createExhaustCoreMat();
      const shimmerMat = this.createExhaustShimmerMat();
      const boreGeo = new THREE.CircleGeometry(0.048, 16);
      boreGeo.rotateY(Math.PI); // face backward (-Z) out of the tailpipe
      const shimmerFinGeo = new THREE.PlaneGeometry(0.11, 0.22);

      const nozzles = this.custom.fittedNozzles ?? this.detectExhaustNozzles();
      let avgX = 0, avgZ = 0, minX = Infinity, maxX = -Infinity;
      for (const nz of nozzles) {
        const pair = new THREE.Group();
        pair.position.set(nz.x, nz.y, nz.z);
        const rScale = nz.r / 0.052;
        // Stage 1: Outer flickering turbulent amber-orange tongue
        const outer = new THREE.Mesh(plumeGeo, outerMat);
        outer.scale.set(rScale * 1.18, rScale * 1.18, 0.96);
        // Stage 2: Tight inner white-blue supersonic plasma core + cobalt Mach shock diamonds
        const inner = new THREE.Mesh(plumeGeo, coreMat);
        inner.scale.set(rScale * 0.54, rScale * 0.54, 0.62);
        inner.rotation.z = Math.PI * 0.5;
        pair.add(outer, inner);
        plumes.add(pair);
        this.flameNozzles.push(pair);

        // Exhaust tip inner hot bore glow + subtle rising heat shimmer right behind the pipe mouth
        const tipGlow = new THREE.Mesh(boreGeo, shimmerMat);
        tipGlow.name = 'wheel_exhaust_bore';
        tipGlow.scale.setScalar(rScale * 0.92);
        tipGlow.position.set(nz.x, nz.y, nz.z - 0.015);
        const finA = new THREE.Mesh(shimmerFinGeo, shimmerMat);
        finA.name = 'wheel_exhaust_haze_a';
        finA.scale.setScalar(rScale);
        finA.position.set(nz.x, nz.y + 0.06, nz.z - 0.10);
        const finB = new THREE.Mesh(shimmerFinGeo, shimmerMat);
        finB.name = 'wheel_exhaust_haze_b';
        finB.scale.setScalar(rScale);
        finB.rotation.y = Math.PI * 0.5;
        finB.position.set(nz.x, nz.y + 0.06, nz.z - 0.10);
        shimmers.add(tipGlow, finA, finB);

        avgX += nz.x; avgZ += nz.z;
        if (nz.x < minX) minX = nz.x;
        if (nz.x > maxX) maxX = nz.x;
      }

      // Pre-built additive wet-road / garage-floor ground-bounce reflection quad right below the exhaust tips
      const n = Math.max(1, nozzles.length);
      const spanX = Number.isFinite(minX) ? Math.max(0.6, maxX - minX) : 0.9;
      const bounceGeo = new THREE.PlaneGeometry(spanX + 1.85, 2.75);
      bounceGeo.rotateX(-Math.PI / 2);
      const bounceQuad = new THREE.Mesh(bounceGeo, this.createExhaustBounceMat());
      bounceQuad.name = 'wheel_exhaust_bounce';
      bounceQuad.position.set(avgX / n, this.contactShadow.position.y + 0.008, avgZ / n - 0.62);
      bounceQuad.castShadow = false;
      bounceQuad.receiveShadow = false;
      bounceQuad.renderOrder = 1;

      mergeStaticMeshes(shimmers, []);
      g.add(plumes, shimmers, bounceQuad);
      g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.layers.set(PROP_DETAIL_LAYER); });
      g.visible = false;
      this.model.add(g);
      this.flameGroup = g;
      this.flamePlumeGroup = plumes;
      this.flameShimmerGroup = shimmers;
      this.flameBounceQuad = bounceQuad;
    }

    const clampedInt = Math.max(0, Math.min(1.4, intensity));
    this.flameLevel = Math.max(this.flameLevel * 0.72, clampedInt);
    const targetHeat = Math.max(Math.min(1, exhaustHeat), this.flameLevel * 0.85);
    this.exhaustHeatLevel = Math.max(this.exhaustHeatLevel * 0.92, targetHeat);

    const flameOn = this.flameLevel > 0.06;
    const heatOn = this.exhaustHeatLevel > 0.04;
    const wet = Math.max(0, Math.min(1, roadWetness));
    // Ground reflection intensifies cleanly with road wetness (still shows a subtle dry-asphalt / garage floor bounce)
    const bounceOp = flameOn
      ? Math.min(0.95, this.flameLevel * (0.24 + 0.76 * wet) * (0.85 + Math.random() * 0.25))
      : (heatOn ? this.exhaustHeatLevel * (0.04 + 0.08 * wet) : 0);

    this.flameGroup.visible = this.warming || flameOn || heatOn;
    if (this.flamePlumeGroup) this.flamePlumeGroup.visible = this.warming || flameOn;
    if (this.flameShimmerGroup) this.flameShimmerGroup.visible = this.warming || heatOn;
    if (this.flameBounceQuad) this.flameBounceQuad.visible = this.warming || bounceOp > 0.01;

    this.flameIntU.value = flameOn ? Math.min(1.28, this.flameLevel) : 0;
    this.flameNosU.value = blueNos ? 1 : 0;
    this.flameBounceOpU.value = bounceOp;
    this.flameHeatU.value = heatOn ? Math.min(1.0, this.exhaustHeatLevel) : 0;

    if (flameOn) {
      for (let i = 0; i < this.flameNozzles.length; i++) {
        const flick = 0.72 + Math.random() * 0.58;
        const wFlick = 0.84 + Math.random() * 0.32;
        this.flameNozzles[i].scale.set(
          wFlick * (0.76 + this.flameLevel * 0.34),
          wFlick * (0.76 + this.flameLevel * 0.34),
          (0.32 + this.flameLevel * 0.92) * flick,
        );
      }
    }
  }

  static async load(cfg: CarVisualConfig, sharedHeadlights?: THREE.SpotLight[]): Promise<CarVisual> {
    const gltf = await loadGLTF(assetUrl(cfg.model));
    return new CarVisual(cfg, cloneCarScene(gltf.scene), sharedHeadlights);
  }

  update(pos: THREE.Vector3, quat: THREE.Quaternion, out: Float64Array, physPos = pos, physQuat = quat) {
    this.root.position.copy(pos);
    this.root.quaternion.copy(quat);
    this.root.updateMatrixWorld();
    this.custom.sync(pos, quat);
    const inv = this.physInv.compose(physPos, physQuat, ONE).invert();
    const offF = (this.cfg.wheel_visual_offset_m ?? 0) + this.widebodyTrackM, offR = (this.cfg.wheel_visual_offset_rear_m ?? this.cfg.wheel_visual_offset_m ?? 0) + this.widebodyTrackM;
    const tNow = performance.now(), dtS = Math.min(0.05, Math.max(0.001, (tNow - this.lastUpdate) / 1000));
    const first = this.lastUpdate === 0;
    this.lastUpdate = tNow;
    this.driver.update(out[OUT.steer + 2] || 0, dtS); this.cockpit?.update(out, dtS, tNow, this.dim > 0.5 || !this.cockpit.view.seated);   // steering applied; body lateral accel (core y = left)

    // Detect uninitialised `out` (all wheel world centres at origin while car isn't at origin)
    const outValid = (out[OUT.wheel(0)] !== 0 || out[OUT.wheel(0) + 1] !== 0 || out[OUT.wheel(0) + 2] !== 0
      || out[OUT.wheel(1)] !== 0 || out[OUT.wheel(1) + 2] !== 0);

    let spinFrame = 0;
    let wheelMinBottom = Infinity;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i], o = OUT.wheel(i);
      const side = w.restPos.x >= 0 ? 1 : -1;
      const trackTargetX = w.restPos.x + side * this.widebodyTrackM;
      let centre: THREE.Vector3;
      if (outValid) {
        centre = this.tmpCentre.set(out[o], out[o + 1], out[o + 2]).applyMatrix4(inv).add(this.cg);
        centre.x += Math.sign(centre.x || side) * (i < 2 ? offF : offR);
        // Enforce physical wheel-arch envelope around widebody-adjusted rest track so crash impulses NEVER pop wheels out
        centre.x = THREE.MathUtils.clamp(centre.x, trackTargetX - 0.06, trackTargetX + 0.06);
        centre.y = THREE.MathUtils.clamp(centre.y, w.restPos.y - 0.075, w.restPos.y + 0.062);
        centre.z = THREE.MathUtils.clamp(centre.z, w.restPos.z - 0.032, w.restPos.z + 0.032);
      } else {
        centre = this.tmpCentre.copy(w.restPos);
        centre.x = trackTargetX;
      }
      w.hub.copy(centre);
      if (w.off) {            // torn off (DamageVisuals owns the wheel now): the caliper stays on the hub
        if (w.caliper) w.caliper.position.copy(centre);
        continue;
      }
      wheelMinBottom = Math.min(wheelMinBottom, centre.y - w.radius);

      const steer = outValid ? THREE.MathUtils.clamp(out[o + 3], -0.62, 0.62) : 0;
      const omega = outValid ? out[o + 10] : 0;   // exact wheel angular velocity (rad/s), immune to 2*pi fmod wraps
      if (first || (Math.abs(omega) < 0.02 && Math.abs(out[o + 4]) < 1e-4)) {
        w.spin = outValid ? out[o + 4] : 0;
      } else {
        w.spin = (w.spin + omega * dtS) % (Math.PI * 2);
      }
      spinFrame = Math.max(spinFrame, Math.abs(omega) * this.renderDt);

      const camb = i < 2 ? this.camberFrontRad : this.camberRearRad;
      this.qa.setFromAxisAngle(Y, steer);
      this.qc.setFromAxisAngle(Z, side * camb);
      this.qb.setFromAxisAngle(X, w.spin);
      w.node.position.copy(centre);
      w.node.quaternion.copy(this.qa).multiply(this.qc).multiply(this.qb).multiply(w.rest);
      if (w.caliper) {
        w.caliper.position.copy(centre);
        w.caliper.quaternion.copy(this.qa);
        if (w.caliperRest) w.caliper.quaternion.multiply(w.caliperRest);
      }
      // Thermal incandescent brake rotor glow fallback when external VehicleVfxController thermal integrator is not driving it
      if (!this.externalBrakeGlow) {
        const bt = outValid ? (out[OUT.brakeTemp(i)] || 150) : 150;
        this.applyRotorTemp(w, bt);
      }
    }

    // Active Aero rear wing animation (DRS flat low-drag vs. Airbrake high-downforce braking pitch)
    if (outValid) {
      this.custom.setActiveAero((out[OUT.drsActive] || 0) > 0.5, (out[OUT.airbrakeActive] || 0) > 0.5, dtS);
    }

    // Keep soft contact shadow & wet-road exhaust bounce quad planted right on the road surface beneath the tyres
    if (Number.isFinite(wheelMinBottom)) {
      this.contactShadow.position.y = wheelMinBottom + 0.014;
      if (this.flameBounceQuad) this.flameBounceQuad.position.y = this.contactShadow.position.y + 0.008;
      const clearance = Math.max(0, wheelMinBottom);
      this.shadowOp.value = 0.92 * (1 - THREE.MathUtils.smoothstep(clearance, 0.04, 0.35));
    }

    // Dynamic brake light response (running tail glow -> crisp HDR crimson under braking)
    if (this.lamps || this.lampMats.length) {
      const rear = !this.rearLightsBroken, braking = rear && this.dim > 0.5 ? THREE.MathUtils.clamp(out[OUT.brake] || 0, 0, 1) : 0, press = braking > 0.05 ? 0.4 + braking * 0.6 : 0;
      // a loose connector flickers the beams (damage.ts): the lamps go with them
      const spot = this.headlights[0], full = this.headlightIntensity * this.dim, front = this.lightsOn && !this.lightsBroken ? (spot && full > 0 ? THREE.MathUtils.clamp(spot.intensity / full, 0, 1) : 1) : 0;
      if (this.lamps) { this.lamps.tail.value = rear ? (this.lightsOn ? 1.5 : 0) + press * 6.5 : 0; this.lamps.head.value = front * 3.4; }
      for (const l of this.lampMats) l.mat.emissiveIntensity = l.full * (l.head ? front : rear ? Math.max(this.lightsOn ? 0.3 : 0, press) : 0);
    }
    if (this.tailMats.length && !this.rearLightsBroken) {
      const braking = this.dim > 0.5 && out[OUT.brake] > 0.05 ? THREE.MathUtils.clamp(out[OUT.brake], 0, 1) : 0;
      const baseGlow = this.lightsOn ? (this.dim > 0.5 ? 1.85 : 1.15) : 0.08;
      const targetGlow = baseGlow + braking * 7.5;
      for (const tm of this.tailMats) tm.emissiveIntensity = targetGlow;
    }

    if (this.blurMat) {
      const target = 0.88 * THREE.MathUtils.smoothstep(spinFrame, 0.42, 1.35);
      this.blurOp.value += (target - this.blurOp.value) * 0.25;
    }
    // The spin-blur discs and rotor glows are transparent, depthWrite off and double-sided (two draws each): at zero
    // opacity / heat they add nothing to the picture, so they are not drawn then (16 draws per pass on a parked car,
    // 8 at speed with cool brakes). A torn-off wheel keeps its blur hidden (DamageVisuals).
    const blurOn = this.warming || this.blurOp.value > 0.002;
    for (const w of this.wheels) {
      if (w.blur) { const v = blurOn && !w.off; if (w.blur.visible !== v) w.blur.visible = v; }
      if (w.glow) { const v = this.warming || w.rotorHeat.value > 0.002; if (w.glow.visible !== v) w.glow.visible = v; }
    }
  }
}
