/**
 * Quality.ts — Scalable UE 5.8-grade WebGPU racing presets (`low` -> `cinematic`)
 * plus atmosphere & weather presets.
 *
 * Targets on Intel Core i3-1315U Gen12-LP (1920x1080):
 *   - low / medium / high: 60+ FPS (High <= 15 ms GPU at 75% TSR)
 *   - ultra / cinematic:   ~30-35+ FPS (<= 30 ms GPU, zero visual compromises, 100+ FPS on dGPU)
 */

export type QualityPresetName = 'low' | 'medium' | 'high' | 'ultra' | 'cinematic';

export interface QualityPreset {
  readonly name: QualityPresetName;
  readonly maxDpr: number;
  /** Internal render scale before TSR/composite (e.g. 0.75 = 75% -> 100% TSR). */
  readonly renderScale: number;
  readonly drsMinScale: number;
  /** Continuous GPU meshlet LOD screen-space pixel error threshold. */
  readonly lodErrorThresholdPx: number;
  readonly shadowMapSize: number;
  readonly shadowCascades: 0 | 1 | 2 | 4;
  readonly pcssShadows: boolean;
  readonly contactShadows: boolean;
  readonly depthPrepass: boolean;
  readonly twoPhaseHiZ: boolean;
  readonly hizOcclusion: boolean;
  readonly tsrEnabled: boolean;
  readonly ssgiEnabled: boolean;
  readonly ssgiRays: number;
  readonly ssrReflections: boolean;
  readonly envCubeFacesPerFrame: 0 | 1 | 2 | 6;
  readonly volumetricFog: boolean;
  readonly megaLightsShadows: boolean;
  readonly gpuParticles: boolean;
  readonly particleCount: number;
  readonly bloom: boolean;
  readonly bloomIntensity: number;
  readonly motionBlur: boolean;
  readonly fxaa: boolean;
  readonly dofInOrbit: boolean;
  readonly maxDynamicLights: number;
  readonly maxDrawDistance: number;
}

export const QUALITY_PRESETS: Readonly<Record<QualityPresetName, QualityPreset>> = {
  low: {
    name: 'low',
    maxDpr: 1.0,
    renderScale: 0.67,
    drsMinScale: 0.55,
    lodErrorThresholdPx: 2.5,
    shadowMapSize: 0,
    shadowCascades: 0,
    pcssShadows: false,
    contactShadows: false,
    depthPrepass: true,
    twoPhaseHiZ: false,
    hizOcclusion: true,
    tsrEnabled: false,
    ssgiEnabled: false,
    ssgiRays: 0,
    ssrReflections: false,
    envCubeFacesPerFrame: 0,
    volumetricFog: false,
    megaLightsShadows: false,
    gpuParticles: false,
    particleCount: 0,
    bloom: false,
    bloomIntensity: 0.0,
    motionBlur: false,
    fxaa: true,
    dofInOrbit: false,
    maxDynamicLights: 16,
    maxDrawDistance: 750,
  },
  medium: {
    name: 'medium',
    maxDpr: 1.0,
    renderScale: 0.67,
    drsMinScale: 0.60,
    lodErrorThresholdPx: 1.8,
    shadowMapSize: 1024,
    shadowCascades: 2,
    pcssShadows: false,
    contactShadows: false,
    depthPrepass: true,
    twoPhaseHiZ: true,
    hizOcclusion: true,
    tsrEnabled: true,
    ssgiEnabled: false,
    ssgiRays: 0,
    ssrReflections: true,
    envCubeFacesPerFrame: 0,
    volumetricFog: false,
    megaLightsShadows: false,
    gpuParticles: true,
    particleCount: 512,
    bloom: true,
    bloomIntensity: 0.34,
    motionBlur: true,
    fxaa: false,
    dofInOrbit: false,
    maxDynamicLights: 48,
    maxDrawDistance: 950,
  },
  high: {
    name: 'high',
    maxDpr: 1.0,
    renderScale: 0.75,
    drsMinScale: 0.65,
    lodErrorThresholdPx: 2.4,
    shadowMapSize: 1024,
    shadowCascades: 2,
    pcssShadows: false,
    contactShadows: false,
    depthPrepass: true,
    twoPhaseHiZ: true,
    hizOcclusion: true,
    tsrEnabled: true,
    ssgiEnabled: false,
    ssgiRays: 0,
    ssrReflections: true,
    envCubeFacesPerFrame: 1,
    volumetricFog: false,
    megaLightsShadows: false,
    gpuParticles: true,
    particleCount: 1024,
    bloom: true,
    bloomIntensity: 0.42,
    motionBlur: true,
    fxaa: false,
    dofInOrbit: true,
    maxDynamicLights: 128,
    maxDrawDistance: 1200,
  },
  ultra: {
    name: 'ultra',
    maxDpr: 1.0,
    renderScale: 0.85,
    drsMinScale: 0.75,
    lodErrorThresholdPx: 1.0,
    shadowMapSize: 2048,
    shadowCascades: 4,
    pcssShadows: true,
    contactShadows: true,
    depthPrepass: true,
    twoPhaseHiZ: true,
    hizOcclusion: true,
    tsrEnabled: true,
    ssgiEnabled: true,
    ssgiRays: 4,
    ssrReflections: true,
    envCubeFacesPerFrame: 2,
    volumetricFog: true,
    megaLightsShadows: true,
    gpuParticles: true,
    particleCount: 2048,
    bloom: true,
    bloomIntensity: 0.48,
    motionBlur: true,
    fxaa: false,
    dofInOrbit: true,
    maxDynamicLights: 256,
    maxDrawDistance: 1450,
  },
  cinematic: {
    name: 'cinematic',
    maxDpr: 1.0,
    renderScale: 1.0,
    drsMinScale: 0.85,
    lodErrorThresholdPx: 0.75,
    shadowMapSize: 2048,
    shadowCascades: 4,
    pcssShadows: true,
    contactShadows: true,
    depthPrepass: true,
    twoPhaseHiZ: true,
    hizOcclusion: true,
    tsrEnabled: true,
    ssgiEnabled: true,
    ssgiRays: 4,
    ssrReflections: true,
    envCubeFacesPerFrame: 6,
    volumetricFog: true,
    megaLightsShadows: true,
    gpuParticles: true,
    particleCount: 4096,
    bloom: true,
    bloomIntensity: 0.54,
    motionBlur: true,
    fxaa: false,
    dofInOrbit: true,
    maxDynamicLights: 256,
    maxDrawDistance: 1650,
  },
};

export const QUALITY_ORDER: readonly QualityPresetName[] = ['low', 'medium', 'high', 'ultra', 'cinematic'];

export function resolvePreset(name: string | null | undefined, fallback: QualityPresetName = 'high'): QualityPreset {
  if (name === 'max') return QUALITY_PRESETS.cinematic;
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
    sunColor: [0.42, 0.50, 0.95],
    sunIntensity: 0.16,
    skyHorizon: [0.032, 0.011, 0.056],
    skyZenith: [0.003, 0.002, 0.014],
    groundBounce: [0.002, 0.002, 0.005],
    fogColor: [0.008, 0.005, 0.016],
    fogDensity: 0.00045,
    exposure: 1.28,
    nightFactor: 1.0,
    wetness: 0.90,
    rainIntensity: 0.0,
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

/** Exact 1:1 legacy Three.js NYC night atmosphere (web/src/scene/nyc/atmosphere.ts + threeLegacyApp.ts). */
export const LEGACY_NIGHT_ATMOSPHERE: AtmosphereSettings = {
  name: 'night',
  sunDirection: [-0.40, 0.82, 0.28],
  sunColor: [0.44, 0.53, 0.75],
  sunIntensity: 0.04,
  skyHorizon: [0.085, 0.048, 0.042],
  skyZenith: [0.005, 0.008, 0.018],
  groundBounce: [0.035, 0.030, 0.038],
  fogColor: [0.036, 0.026, 0.032],
  fogDensity: 0.0020,
  exposure: 1.54,
  nightFactor: 1.0,
  wetness: 0.45,
  rainIntensity: 0.0,
};
