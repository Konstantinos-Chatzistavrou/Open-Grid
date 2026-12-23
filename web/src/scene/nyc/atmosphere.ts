// Unified Golden Line Atmosphere wrapper for Open Grid streamed cities & mountain passes.
// Replaces the static night-only gradient with golden-line's unified sky, clouds, far mountain
// ridgelines, chromatic aerial perspective + valley height mist, and synchronized sun/hemi/fog
// across Golden Hour (Sanctioned Day Circuit / daytime) through Sunset, Dusk & Underground Night.
import * as THREE from 'three/webgpu';
import { createGoldenAtmosphere, type GoldenAtmosphereHandle } from '../goldenLine/atmosphere';

export interface NycAtmosphere {
  fog: THREE.FogExp2;
  hemi: THREE.HemisphereLight;
  /** raise/lower the whole city glow (0.5 .. 1.5) */
  glow: { value: number };
  /** underlying Golden Line unified atmosphere handle for per-frame time/weather/camera sync */
  golden: GoldenAtmosphereHandle;
  dispose(): void;
}

export interface NycAtmosphereOptions {
  /** fog density (FogExp2); 0.0026 = ~5 % contrast at 700 m. */
  fogDensity?: number;
  /** disable per-fragment fogNode on potato/low-end mobile (keeps FogExp2 only) */
  enableFogNode?: boolean;
}

export function applyNycAtmosphere(scene: THREE.Scene, renderer?: THREE.WebGPURenderer, opts: NycAtmosphereOptions = {}): NycAtmosphere {
  const isWebGPU = !!(renderer?.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend;
  const q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
  const heat = q?.get('look') === 'heat';
  const potato = q?.get('quality') === 'potato' || !isWebGPU;
  const enableFogNode = opts.enableFogNode ?? false;

  const golden = createGoldenAtmosphere(scene, {
    fogDensity: opts.fogDensity ?? 0.0,
    heat,
    enableFogNode,
    streetFill: potato ? 0 : 1,
  });

  return {
    fog: golden.fog,
    hemi: golden.hemi,
    glow: golden.glow,
    golden,
    dispose() {
      golden.dispose();
    },
  };
}
