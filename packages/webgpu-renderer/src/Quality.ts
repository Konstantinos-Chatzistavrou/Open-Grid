/**
 * Quality.ts — Graphics quality presets matching Open-Grid's preset ladder,
 * plus a hysteresis adaptive resolution controller.
 */

export type QualityPresetName = 'low' | 'medium' | 'high' | 'ultra' | 'max';

export interface QualityPreset {
  readonly name: QualityPresetName;
  readonly maxDpr: number;
  readonly renderScale: number;
  readonly shadowMapSize: number;
  readonly shadowCascades: 0 | 1 | 2;
  readonly hizOcclusion: boolean;
  readonly bloom: boolean;
  readonly bloomIntensity: number;
  readonly fxaa: boolean;
  readonly maxDynamicLights: number;
  readonly streetLampRadius: number;
  readonly wetReflections: boolean;
}

export const QUALITY_PRESETS: Readonly<Record<QualityPresetName, QualityPreset>> = {
  low: {
    name: 'low',
    maxDpr: 1.0,
    renderScale: 0.75,
    shadowMapSize: 0,
    shadowCascades: 0,
    hizOcclusion: true,
    bloom: false,
    bloomIntensity: 0.0,
    fxaa: false,
    maxDynamicLights: 4,
    streetLampRadius: 65,
    wetReflections: false,
  },
  medium: {
    name: 'medium',
    maxDpr: 1.15,
    renderScale: 0.85,
    shadowMapSize: 1024,
    shadowCascades: 1,
    hizOcclusion: true,
    bloom: true,
    bloomIntensity: 0.32,
    fxaa: true,
    maxDynamicLights: 8,
    streetLampRadius: 95,
    wetReflections: true,
  },
  high: {
    name: 'high',
    maxDpr: 1.35,
    renderScale: 0.95,
    shadowMapSize: 1536,
    shadowCascades: 2,
    hizOcclusion: true,
    bloom: true,
    bloomIntensity: 0.42,
    fxaa: true,
    maxDynamicLights: 12,
    streetLampRadius: 125,
    wetReflections: true,
  },
  ultra: {
    name: 'ultra',
    maxDpr: 1.5,
    renderScale: 1.0,
    shadowMapSize: 2048,
    shadowCascades: 2,
    hizOcclusion: true,
    bloom: true,
    bloomIntensity: 0.48,
    fxaa: true,
    maxDynamicLights: 16,
    streetLampRadius: 155,
    wetReflections: true,
  },
  max: {
    name: 'max',
    maxDpr: 2.0,
    renderScale: 1.0,
    shadowMapSize: 2048,
    shadowCascades: 2,
    hizOcclusion: true,
    bloom: true,
    bloomIntensity: 0.55,
    fxaa: true,
    maxDynamicLights: 16,
    streetLampRadius: 185,
    wetReflections: true,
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
}

export const ATMOSPHERE_PRESETS: Readonly<Record<TimeOfDayPreset, AtmosphereSettings>> = {
  night: {
    name: 'night',
    sunDirection: [-0.36, 0.78, 0.51],
    sunColor: [0.58, 0.74, 1.25],
    sunIntensity: 1.15,
    skyHorizon: [0.024, 0.042, 0.095],
    skyZenith: [0.004, 0.009, 0.032],
    groundBounce: [0.022, 0.026, 0.044],
    fogColor: [0.008, 0.015, 0.036],
    fogDensity: 0.00115,
    exposure: 1.18,
    nightFactor: 1.0,
    wetness: 0.68,
  },
  dusk: {
    name: 'dusk',
    sunDirection: [-0.72, 0.24, -0.65],
    sunColor: [1.95, 0.78, 0.36],
    sunIntensity: 2.2,
    skyHorizon: [0.58, 0.22, 0.14],
    skyZenith: [0.045, 0.065, 0.19],
    groundBounce: [0.08, 0.055, 0.06],
    fogColor: [0.16, 0.085, 0.095],
    fogDensity: 0.00095,
    exposure: 1.02,
    nightFactor: 0.55,
    wetness: 0.45,
  },
  day: {
    name: 'day',
    sunDirection: [-0.46, 0.81, -0.36],
    sunColor: [1.0, 0.96, 0.89],
    sunIntensity: 3.4,
    skyHorizon: [0.52, 0.70, 0.92],
    skyZenith: [0.14, 0.34, 0.78],
    groundBounce: [0.18, 0.19, 0.21],
    fogColor: [0.42, 0.55, 0.72],
    fogDensity: 0.00055,
    exposure: 0.85,
    nightFactor: 0.0,
    wetness: 0.12,
  },
};
