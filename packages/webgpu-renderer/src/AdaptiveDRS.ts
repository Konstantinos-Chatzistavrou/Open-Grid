/**
 * AdaptiveDRS.ts — Dynamic Resolution Scaling (DRS) controller for locked racing frame pacing.
 *
 * Uses 1-second frame-time windows with 2-window confirmation and settle hysteresis so the
 * backing resolution never oscillates, holding target FPS smoothly on integrated laptop GPUs.
 */
import { clamp } from './Math.ts';

export interface AdaptiveDrsOptions {
  targetFps?: number;
  minScale?: number;
  maxScale?: number;
  stepDown?: number;
  stepUp?: number;
}

export class AdaptiveDRS {
  enabled = false;
  targetFps: number;
  minScale: number;
  maxScale: number;
  private readonly stepDown: number;
  private readonly stepUp: number;
  private scale: number;

  private windowStartMs = 0;
  private windowFrames = 0;
  private badWindows = 0;
  private goodWindows = 0;
  private settleWindows = 0;

  constructor(options: AdaptiveDrsOptions = {}) {
    this.targetFps = options.targetFps ?? 55;
    this.minScale = options.minScale ?? 0.65;
    this.maxScale = options.maxScale ?? 1.0;
    this.stepDown = options.stepDown ?? 0.08;
    this.stepUp = options.stepUp ?? 0.05;
    this.scale = this.maxScale;
  }

  get currentScale(): number {
    return this.scale;
  }

  reset(minScale: number, maxScale: number): void {
    this.minScale = minScale;
    this.maxScale = maxScale;
    this.scale = maxScale;
    this.windowStartMs = 0;
    this.windowFrames = 0;
    this.badWindows = 0;
    this.goodWindows = 0;
    this.settleWindows = 2;
  }

  /** Call once per rendered frame. Returns true when `currentScale` changed. */
  sample(nowMs: number, gpuMs: number | null): boolean {
    if (!this.enabled) return false;
    if (this.windowStartMs === 0) {
      this.windowStartMs = nowMs;
      this.windowFrames = 0;
      return false;
    }
    this.windowFrames++;
    const elapsed = nowMs - this.windowStartMs;
    if (elapsed < 1000) return false;

    const fps = (this.windowFrames * 1000) / elapsed;
    this.windowStartMs = nowMs;
    this.windowFrames = 0;

    if (this.settleWindows > 0) {
      this.settleWindows--;
      return false;
    }

    const budgetMs = 1000 / this.targetFps;
    const gpuOverBudget = gpuMs !== null && gpuMs > budgetMs * 0.92;
    const fpsLow = fps < this.targetFps * 0.92;

    if (fpsLow || gpuOverBudget) {
      this.badWindows++;
      this.goodWindows = 0;
      if (this.badWindows >= 2 && this.scale > this.minScale + 1e-3) {
        this.scale = clamp(this.scale - this.stepDown, this.minScale, this.maxScale);
        this.badWindows = 0;
        this.settleWindows = 3;
        return true;
      }
    } else if (fps >= this.targetFps * 0.98 && (gpuMs === null || gpuMs < budgetMs * 0.68)) {
      this.goodWindows++;
      this.badWindows = 0;
      if (this.goodWindows >= 4 && this.scale < this.maxScale - 1e-3) {
        this.scale = clamp(this.scale + this.stepUp, this.minScale, this.maxScale);
        this.goodWindows = 0;
        this.settleWindows = 3;
        return true;
      }
    } else {
      this.badWindows = 0;
      this.goodWindows = 0;
    }
    return false;
  }
}
