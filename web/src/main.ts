/**
 * main.ts — Zero-Three.js Open-Grid engine router.
 *
 * URL routing:
 *   - `?engine=custom` (on WebGPU-capable browsers, unless `?webgl=1` or `?engine=three`):
 *       Loads the custom UE 5.8–class `@open-grid/webgpu-renderer` session with 0 KB of Three.js!
 *       Options: `?quality=low|medium|high|ultra|cinematic`, `?weather=night|dusk|day`,
 *       `?hud=gpu`, `?car=<id>`, `?city=<id>`, `?scale=0.75`.
 *   - Default URL `/`, `?webgl=1`, `?engine=three`, or browsers without WebGPU:
 *       Lazily loads `ThreeWebGLBackend` via dynamic `import()` so Three.js lives strictly
 *       in a separate async chunk.
 */
import type { AtmospherePresetId, QualityPresetId, RenderBackendOptions } from './render/RenderBackend';

const VALID_QUALITIES = new Set<QualityPresetId>(['low', 'medium', 'high', 'ultra', 'cinematic']);
const VALID_WEATHER = new Set<AtmospherePresetId>(['night', 'dusk', 'day']);

function parseBackendOptions(params: URLSearchParams): RenderBackendOptions {
  const qRaw = (params.get('quality') ?? 'high').toLowerCase() as QualityPresetId;
  const quality: QualityPresetId = VALID_QUALITIES.has(qRaw) ? qRaw : 'high';
  const wRaw = (params.get('weather') ?? params.get('tod') ?? 'night').toLowerCase() as AtmospherePresetId;
  const atmosphere: AtmospherePresetId = VALID_WEATHER.has(wRaw) ? wRaw : 'night';
  const scaleRaw = params.get('scale');
  const scale = scaleRaw !== null && Number.isFinite(Number(scaleRaw)) ? Number(scaleRaw) : undefined;
  const modeRaw = params.get('mode');
  return {
    quality,
    atmosphere,
    showGpuHud: params.get('hud') === 'gpu' || params.get('gpuhud') === '1',
    scale,
    cityId: params.get('city') ?? undefined,
    carId: params.get('car') ?? undefined,
    mode: modeRaw === 'race' ? 'race' : 'free',
    rivals: params.has('ai') ? Math.max(0, Math.min(5, Number(params.get('ai')))) : undefined,
    trafficCount: params.has('traffic') ? Math.max(0, Math.min(60, Number(params.get('traffic')))) : undefined,
    pedestrianCount: params.has('peds') ? Math.max(0, Math.min(80, Number(params.get('peds')))) : undefined,
  };
}

async function hasWebGPUAdapter(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return adapter !== null;
  } catch {
    return false;
  }
}

async function bootstrap(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const engineParam = (params.get('engine') ?? '').toLowerCase();
  const forceLegacy = params.get('webgl') === '1' || engineParam === 'three';
  const wantsCustom = engineParam === 'custom' && !forceLegacy;
  const canvas = document.getElementById('view') as HTMLCanvasElement | null;
  const opts = parseBackendOptions(params);

  if (wantsCustom && canvas) {
    const webgpuOk = await hasWebGPUAdapter();
    if (webgpuOk) {
      try {
        const { bootCustomWebGPUSession } = await import('./render/CustomGameSession');
        await bootCustomWebGPUSession(canvas, opts);
        return;
      } catch (err) {
        console.warn('[Open-Grid] Custom WebGPU backend init failed, falling back to Three.js WebGL 2:', err);
      }
    } else {
      console.warn('[Open-Grid] WebGPU unavailable on this browser/adapter, falling back to Three.js WebGL 2.');
    }
  }

  const { bootThreeLegacyBackend } = await import('./render/ThreeWebGLBackend');
  await bootThreeLegacyBackend(canvas ?? document.createElement('canvas'), opts);
}

void bootstrap();
