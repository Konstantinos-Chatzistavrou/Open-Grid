/**
 * Quality.ts — Racing-specific graphics presets (`low`..`max`) and atmosphere/weather configs
 * tuned for smooth AAA racing frame pacing on integrated and discrete WebGPU hardware.
 */

export type QualityPresetName = 'low' | 'medium' | 'high' | 'ultra' | 'max';

export interface QualityPreset {
  readonly name: QualityPresetName;
  readonly maxDpr: number;
  readonly renderScale: number;
  readonly drsMinScale: number;
  readonly shadowMapSize: number;
  readonly shadowCascades: 0 | 1 | 2;
  readonly depthPrepass: boolean;
  readonly hizOcclusion: boolean;
  readonly ssrReflections: boolean;
  readonly gpuParticles: boolean;
  readonly particleCount: number;
  readonly bloom: boolean;
  readonly bloomIntensity: number;
  readonly motionBlur: boolean;
  readonly fxaa: boolean;
  readonly maxDynamicLights: number;
  readonly maxDrawDistance: number;
}

export const QUALITY_PRESETS: Readonly<Record<QualityPresetName, QualityPreset>> = {
  low: {
    name: 'low',
    maxDpr: 1.0,
    renderScale: 0.75,
    drsMinScale: 0.55,
    shadowMapSize: 0,
    shadowCascades: 0,
    depthPrepass: true,
    hizOcclusion: true,
    ssrReflections: false,
    gpuParticles: false,
    particleCount: 0,
    bloom: false,
    bloomIntensity: 0.0,
    motionBlur: false,
    fxaa: false,
    maxDynamicLights: 4,
    maxDrawDistance: 750,
  },
  medium: {
    name: 'medium',
    maxDpr: 1.15,
    renderScale: 0.85,
    drsMinScale: 0.65,
    shadowMapSize: 1024,
    shadowCascades: 1,
    depthPrepass: true,
    hizOcclusion: true,
    ssrReflections: true,
    gpuParticles: true,
    particleCount: 512,
    bloom: true,
    bloomIntensity: 0.34,
    motionBlur: true,
    fxaa: true,
    maxDynamicLights: 8,
    maxDrawDistance: 950,
  },
  high: {
    name: 'high',
    maxDpr: 1.35,
    renderScale: 0.95,
    drsMinScale: 0.70,
    shadowMapSize: 1536,
    shadowCascades: 2,
    depthPrepass: true,
    hizOcclusion: true,
    ssrReflections: true,
    gpuParticles: true,
    particleCount: 1024,
    bloom: true,
    bloomIntensity: 0.42,
    motionBlur: true,
    fxaa: true,
    maxDynamicLights: 14,
    maxDrawDistance: 1150,
  },
  ultra: {
    name: 'ultra',
    maxDpr: 1.5,
    renderScale: 1.0,
    drsMinScale: 0.75,
    shadowMapSize: 2048,
    shadowCascades: 2,
    depthPrepass: true,
    hizOcclusion: true,
    ssrReflections: true,
    gpuParticles: true,
    particleCount: 2048,
    bloom: true,
    bloomIntensity: 0.48,
    motionBlur: true,
    fxaa: true,
    maxDynamicLights: 16,
    maxDrawDistance: 1350,
  },
  max: {
    name: 'max',
    maxDpr: 2.0,
    renderScale: 1.0,
    drsMinScale: 0.80,
    shadowMapSize: 2048,
    shadowCascades: 2,
    depthPrepass: true,
    hizOcclusion: true,
    ssrReflections: true,
    gpuParticles: true,
    particleCount: 4096,
    bloom: true,
    bloomIntensity: 0.54,
    motionBlur: true,
    fxaa: true,
    maxDynamicLights: 16,
    maxDrawDistance: 1600,
  },
};

export const QUALITY_ORDER: readonly QualityPresetName[] = ['low', 'medium', 'high', 'ultra', 'max'];

export function resolvePreset(name: string | null | undefined, fallback: QualityPresetName = 'high'): QualityPreset {
  if (name && name in QUALITY_PRESETS) {
    return QUALITY_PRESETS[name as QualityPresetName];
  }
  return QUALITY_PRESETS[fallback];
}

export type TimeOfDayPreset = 'night' | 'dusk' | 'day';

export interface AtmosphereSettings {
  readonly name: TimeOfDayPreset;
  readonly sunDirection: readonly [number, number, number];
  readonly sunColor: readonly [number, number, number];
  readonly sunIntensity: number;
  readonly skyHorizon: readonly [number, number, number];
  readonly skyZenith: readonly [number, number, number];
  readonly groundBounce: readonly [number, number, number];
  readonly fogColor: readonly [number, number, number];
  readonly fogDensity: number;
  readonly exposure: number;
  readonly nightFactor: number;
  readonly wetness: number;
  readonly rainIntensity: number;
}

export const ATMOSPHERE_PRESETS: Readonly<Record<TimeOfDayPreset, AtmosphereSettings>> = {
  night: {
    name: 'night',
    sunDirection: [-0.36, 0.78, 0.51],
    sunColor: [0.58, 0.74, 1.25],
    sunIntensity: 1.15,
    skyHorizon: [0.022, 0.040, 0.092],
    skyZenith: [0.003, 0.008, 0.028],
    groundBounce: [0.018, 0.022, 0.038],
    fogColor: [0.006, 0.012, 0.030],
    fogDensity: 0.00115,
    exposure: 1.15,
    nightFactor: 1.0,
    wetness: 0.78,
    rainIntensity: 0.45,
  },
  dusk: {
    name: 'dusk',
    sunDirection: [-0.72, 0.24, -0.65],
    sunColor: [2.05, 0.78, 0.34],
    sunIntensity: 2.35,
    skyHorizon: [0.62, 0.22, 0.13],
    skyZenith: [0.040, 0.062, 0.18],
    groundBounce: [0.075, 0.050, 0.055],
    fogColor: [0.15, 0.080, 0.092],
    fogDensity: 0.00095,
    exposure: 1.0,
    nightFactor: 0.55,
    wetness: 0.52,
    rainIntensity: 0.15,
  },
  day: {
    name: 'day',
    sunDirection: [-0.46, 0.81, -0.36],
    sunColor: [1.0, 0.96, 0.89],
    sunIntensity: 3.4,
    skyHorizon: [0.50, 0.68, 0.92],
    skyZenith: [0.13, 0.32, 0.76],
    groundBounce: [0.16, 0.17, 0.19],
    fogColor: [0.40, 0.53, 0.72],
    fogDensity: 0.00055,
    exposure: 0.86,
    nightFactor: 0.0,
    wetness: 0.14,
    rainIntensity: 0.0,
  },
};
