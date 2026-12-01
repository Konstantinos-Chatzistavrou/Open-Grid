/**
 * ThreeWebGLBackend.ts — Lazy-loaded Three.js WebGPU/WebGL 2 fallback backend.
 *
 * Loaded ONLY via dynamic `await import('./render/ThreeWebGLBackend')` when:
 *   - `?engine=custom` is NOT passed (default URL `/`),
 *   - `?webgl=1` or `?engine=three` is explicitly requested, or
 *   - WebGPU is unavailable (`!navigator.gpu`, `requestAdapter() === null`) or custom init fails.
 */
import type {
  AtmospherePresetId,
  QualityPresetId,
  RenderBackend,
  RenderBackendOptions,
  RenderBackendTelemetry,
  SessionWorldSpec,
  SimFrameSnapshot,
} from './RenderBackend';

export class ThreeWebGLBackend implements RenderBackend {
  readonly kind = 'three-legacy' as const;
  private booted = false;
  private preset: QualityPresetId = 'high';
  private atmosphere: AtmospherePresetId = 'night';

  async init(_canvas: HTMLCanvasElement, opts: RenderBackendOptions): Promise<void> {
    this.preset = opts.quality;
    this.atmosphere = opts.atmosphere;
    if (this.booted) return;
    this.booted = true;
    await import('./threeLegacyApp');
  }

  async loadSession(_worldSpec: SessionWorldSpec): Promise<void> {
    // Legacy Three.js app manages its own session lifecycle internally.
  }

  syncFrame(_simSnapshot: SimFrameSnapshot): void {
    // Legacy Three.js app drives its own requestAnimationFrame loop.
  }

  render(_dt: number): void {
    // Driven internally by threeLegacyApp.
  }

  setQuality(preset: QualityPresetId): void {
    this.preset = preset;
  }

  setAtmosphere(preset: AtmospherePresetId): void {
    this.atmosphere = preset;
  }

  resize(_w: number, _h: number): void {
    // Handled by threeLegacyApp window resize listener.
  }

  dispose(): void {
    // Handled on page unload in legacy Three.js app.
  }

  getTelemetry(): RenderBackendTelemetry | null {
    return {
      backend: 'three-legacy',
      gpuName: 'Three.js Legacy',
      preset: this.preset,
      atmosphere: this.atmosphere,
      fps: 0,
      totalGpuMs: null,
      cpuSubmitMs: null,
      renderWidth: window.innerWidth,
      renderHeight: window.innerHeight,
      backingWidth: window.innerWidth,
      backingHeight: window.innerHeight,
      visibleMeshlets: null,
      totalWorkItems: 0,
      visibleTris: null,
      activeLights: 0,
      activeParticles: 0,
      vramUsedMb: 0,
      passMs: {
        cull: null,
        shadow: null,
        prepass: null,
        pbr: null,
        hiz: null,
        lumen: null,
        comp: null,
        bloom: null,
        tsr: null,
        post: null,
      },
      lastError: null,
    };
  }
}

export async function bootThreeLegacyBackend(
  canvas: HTMLCanvasElement,
  opts: RenderBackendOptions,
): Promise<ThreeWebGLBackend> {
  const backend = new ThreeWebGLBackend();
  await backend.init(canvas, opts);
  return backend;
}
