/**
 * demo.ts — boots the renderer on #gpu-canvas, wires input and refreshes the HUD at 4 Hz.
 * Controls: W/S or Up/Down = throttle/brake, A/D or Left/Right = steer, C = chase/orbit camera.
 * Query: ?scale=0.25..1.0 scales the canvas backing resolution.
 */
import { INSTANCE_COUNT, Renderer } from './Renderer';

const canvas = document.getElementById('gpu-canvas') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;

const fmt = (v: number | null, digits = 3): string => (v === null ? 'n/a' : v.toFixed(digits));
const mark = (on: boolean): string => (on ? '✓' : '✗');

function bindInput(renderer: Renderer): void {
  const down = new Set<string>();
  const update = (): void => {
    const axis = (pos: string[], neg: string[]): number =>
      (pos.some((k) => down.has(k)) ? 1 : 0) - (neg.some((k) => down.has(k)) ? 1 : 0);
    renderer.controls.throttle = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);
    renderer.controls.steer = axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
  };
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyC') {
      if (!e.repeat) renderer.toggleCamera();
      return;
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      e.preventDefault();
      down.add(e.code);
      update();
    }
  });
  window.addEventListener('keyup', (e) => {
    down.delete(e.code);
    update();
  });
  window.addEventListener('blur', () => {
    down.clear();
    update();
  });
}

function hudText(renderer: Renderer, fps: number): string {
  const { gpuInfo, features } = renderer;
  const stats = renderer.profilerStats;
  const lines: string[] = [];

  const name = gpuInfo.description || [gpuInfo.vendor, gpuInfo.architecture, gpuInfo.device].filter(Boolean).join(' ');
  lines.push('OPEN-GRID · WebGPU renderer · Slice 1');
  lines.push(`GPU      ${name} [${gpuInfo.vendor}]`);
  if (gpuInfo.isFallbackAdapter) lines.push('⚠ FALLBACK ADAPTER (software rendering, expect low performance)');
  const subgroup =
    features.subgroups && gpuInfo.subgroupMinSize !== null
      ? ` (${gpuInfo.subgroupMinSize}-${gpuInfo.subgroupMaxSize ?? '?'})`
      : '';
  lines.push(
    `Features f16 ${mark(features.shaderF16)}  subgroups ${mark(features.subgroups)}${subgroup}  timestamp ${mark(features.timestampQuery)}  bc ${mark(features.textureCompressionBC)}`,
  );
  lines.push(
    `Backing  ${renderer.backingWidth}×${renderer.backingHeight}  (?scale=${renderer.scale.toFixed(2)} × dpr ${renderer.devicePixelRatioUsed.toFixed(2)})`,
  );
  lines.push(`Frame    ${fps.toFixed(1)} FPS   CPU submit ${fmt(renderer.cpuSubmitMs, 2)} ms`);
  const skippedSuffix = `   skipped ${renderer.profilerSkipped}`;
  if (features.timestampQuery) {
    lines.push(`GPU Cull ${fmt(stats.cullMs)} ms   Render ${fmt(stats.renderMs)} ms   Total ${fmt(stats.totalGpuMs)} ms${skippedSuffix}`);
  } else {
    lines.push(`GPU time n/a (timestamp-query unsupported)${skippedSuffix}`);
  }
  const visible = stats.visibleInstancesExact;
  if (visible === null) {
    lines.push(`Visible  … / ${INSTANCE_COUNT}`);
  } else {
    const culled = (1 - visible / INSTANCE_COUNT) * 100;
    lines.push(`Visible  ${visible} / ${INSTANCE_COUNT}   ${culled.toFixed(1)}% culled`);
  }
  lines.push('Draws    1 indirect');
  lines.push(
    `Car      ${renderer.speedKmh.toFixed(0)} km/h · ${renderer.driveMode} · camera ${renderer.cameraMode} (C)  WASD/Arrows drive`,
  );
  const err = renderer.getLastError();
  lines.push(err ? `⚠ WebGPU error: ${err}` : 'Errors   none');
  return lines.join('\n');
}

async function main(): Promise<void> {
  let renderer: Renderer;
  try {
    renderer = await Renderer.create(canvas);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    hud.textContent = `⚠ ${message}`;
    console.error(e);
    return;
  }
  bindInput(renderer);

  let fps = 0;
  let frames = 0;
  let windowStart = performance.now();
  let lastHud = 0;

  const loop = (now: number): void => {
    try {
      renderer.frame(now);
    } catch (e) {
      // A failed finish()/submit() releases the profiler ring slot inside frame(); stop cleanly here
      // instead of spinning on a broken device with an empty canvas.
      const message = e instanceof Error ? e.message : String(e);
      hud.textContent = `⚠ frame failed: ${message}`;
      console.error(e);
      return;
    }
    frames++;
    const t = performance.now();
    if (t - windowStart >= 500) {
      fps = (frames * 1000) / (t - windowStart);
      frames = 0;
      windowStart = t;
    }
    if (t - lastHud >= 250) {
      lastHud = t;
      hud.textContent = hudText(renderer, fps);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

void main();
