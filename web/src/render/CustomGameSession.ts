/**
 * CustomGameSession.ts — Live Open-Grid gameplay host for `WebGPUGameBackend` (`?engine=custom`).
 *
 * ZERO Three.js imports. Phase 1 boots the clean RenderBackend lifecycle + render loop;
 * Phases 2–4 wire on-demand `.ogmesh` v2 streaming, `rs_core.wasm` + Rapier physics,
 * real circuits/cities, traffic, pedestrians, camera modes, garage switching, and HUD.
 */
import type { RenderBackendOptions, SimFrameSnapshot, VehicleFrameState } from './RenderBackend';
import { WebGPUGameBackend } from './WebGPUGameBackend';

export async function bootCustomWebGPUSession(
  canvas: HTMLCanvasElement,
  opts: RenderBackendOptions,
): Promise<WebGPUGameBackend> {
  // Dismiss fullscreen click gate & loading screen cleanly
  document.getElementById('enter')?.remove();
  const loadingEl = document.getElementById('loading');
  if (loadingEl) loadingEl.hidden = true;

  const backend = new WebGPUGameBackend();
  await backend.init(canvas, opts);
  await backend.loadSession({
    cityId: opts.cityId ?? 'nyc',
    cityName: 'New York',
    tilesBase: '/assets/nyc/tiles/',
    routePath: '/data/tracks/nyc_route.json',
    leftHandTraffic: false,
    spawn: { x: 0, y: 0, z: 0, yaw: 0 },
    vehicles: [
      {
        id: opts.carId ?? 'tornado_gt',
        name: 'Tornado GT',
        glbPath: '/assets/cars/v5/tornado_gt_hero.glb',
        paintHex: '#e8ecf0',
        cgInModel: [0, 0.45, 0],
        bodyYawOffset: Math.PI,
        isPlayer: true,
      },
    ],
    trafficCount: opts.trafficCount ?? 18,
    pedestrianCount: opts.pedestrianCount ?? 24,
  });

  const playerState: VehicleFrameState = {
    slotIndex: 0,
    x: 0,
    y: 0,
    z: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    yaw: 0,
    pitch: 0,
    roll: 0,
    steerAngle: 0,
    wheelSpin: 0,
    speedMs: 0,
    braking: 0,
    brakeHeat: 0,
    throttle: 0,
    slipRatio: 0,
    visible: true,
  };
  const emptyTraffic = new Float32Array(0);
  const emptyPeds = new Float32Array(0);
  const snap: SimFrameSnapshot = {
    timeSec: 0,
    dt: 1 / 60,
    camera: { mode: 'chase', eyeX: 0, eyeY: 2.1, eyeZ: 6.5, targetX: 0, targetY: 0.9, targetZ: -12, fovDeg: 62 },
    vehicles: [playerState],
    traffic: { count: 0, data: emptyTraffic },
    pedestrians: { count: 0, data: emptyPeds },
    wetness: backend.world.wetness,
    rainIntensity: backend.world.rainIntensity,
  };

  let lastTs = performance.now();
  let rafId = 0;
  const onFrame = (now: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) * 0.001));
    lastTs = now;
    snap.timeSec = now * 0.001;
    snap.dt = dt;
    backend.syncFrame(snap);
    backend.render(dt);
    rafId = requestAnimationFrame(onFrame);
  };
  rafId = requestAnimationFrame(onFrame);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    backend.dispose();
  });

  return backend;
}
