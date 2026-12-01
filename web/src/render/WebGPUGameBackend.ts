/**
 * WebGPUGameBackend.ts — Custom UE 5.8–class WebGPU backend (`@open-grid/webgpu-renderer`).
 *
 * ZERO Three.js imports anywhere in this file or its transitive module graph.
 * Phase 1 establishes the clean `RenderBackend` implementation around `RacingRenderer`,
 * `RacingWorld`, and `RacingCamera`; Phases 2–4 connect on-demand `.ogmesh` v2 streaming,
 * live `rs_core.wasm` physics, real circuits/cities, traffic, and pedestrians.
 */
import {
  Matrix4,
  RacingCamera,
  RacingRenderer,
  RacingWorld,
  SurfaceKind,
  buildSportsCarOgMesh,
  buildStreetLampOgMesh,
  buildTowerOgMesh,
  buildUnitCubeOgMesh,
  buildWheelOgMesh,
  type MeshAssetHandle,
  type QualityPresetName,
  type TimeOfDayPreset,
} from '@open-grid/webgpu-renderer';
import type {
  AtmospherePresetId,
  QualityPresetId,
  RenderBackend,
  RenderBackendOptions,
  RenderBackendTelemetry,
  SessionWorldSpec,
  SimFrameSnapshot,
} from './RenderBackend';
import { AssetBridge } from './AssetBridge';
import { uploadLegacyCityTextures } from './KitTextureBridge';

function parseHexLinear(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
  if (!Number.isFinite(n)) return [0.85, 0.88, 0.92];
  const s2l = (c: number) => Math.pow(c / 255, 2.2);
  return [s2l((n >> 16) & 255), s2l((n >> 8) & 255), s2l(n & 255)];
}

export class WebGPUGameBackend implements RenderBackend {
  readonly kind = 'webgpu-custom' as const;

  renderer: RacingRenderer | null = null;
  assets: AssetBridge | null = null;
  readonly world = new RacingWorld();
  readonly camera = new RacingCamera();

  protected canvas: HTMLCanvasElement | null = null;
  protected preset: QualityPresetId = 'high';
  protected atmosphere: AtmospherePresetId = 'night';
  protected fpsEma = 0;
  protected lastFrameMs = 0;
  protected lastTimeSec = 0;
  protected disposed = false;

  protected unitCubeAsset: MeshAssetHandle | null = null;
  protected towerAsset: MeshAssetHandle | null = null;
  protected lampAsset: MeshAssetHandle | null = null;
  protected fallbackCarAsset: MeshAssetHandle | null = null;
  protected wheelAsset: MeshAssetHandle | null = null;

  async init(canvas: HTMLCanvasElement, opts: RenderBackendOptions): Promise<void> {
    this.canvas = canvas;
    this.preset = opts.quality;
    this.atmosphere = opts.atmosphere;

    const renderer = await RacingRenderer.create(canvas, {
      preset: opts.quality as QualityPresetName,
      parityMode: 'legacy1to1',
      scale: opts.scale,
    });
    this.renderer = renderer;
    this.assets = new AssetBridge(renderer);
    this.world.legacyParity = true;
    this.world.setTimeOfDay(opts.atmosphere as TimeOfDayPreset);
    // Upload exact legacy 2048x2048 Sign Atlas + Kit v1 scanned KTX2 PBR materials
    await uploadLegacyCityTextures(renderer, 'nyc');

    this.unitCubeAsset = renderer.registerMeshletAsset(buildUnitCubeOgMesh(), 'og-unit-cube');
    this.towerAsset = renderer.registerMeshletAsset(buildTowerOgMesh(), 'og-city-tower');
    this.lampAsset = renderer.registerMeshletAsset(buildStreetLampOgMesh(), 'og-street-lamp');
    this.fallbackCarAsset = renderer.registerMeshletAsset(buildSportsCarOgMesh(), 'og-fallback-car');
    this.wheelAsset = renderer.registerMeshletAsset(buildWheelOgMesh(), 'og-racing-wheel');
  }

  async loadSession(worldSpec: SessionWorldSpec): Promise<void> {
    if (!this.renderer || !this.unitCubeAsset || !this.fallbackCarAsset) return;
    this.world.clearStaticWorld();
    this.world.clearDynamicProps();
    this.world.vehicles.length = 0;
    this.world.ambientPointLightCount = 0;
    this.world.dynamicTopologyVersion++;

    // Baseline ground apron 6 cm below real tile roads (buildUnitCubeOgMesh spans [-1, +1] -> top at y = -0.06)
    const m = new Matrix4();
    m.compose(
      { x: worldSpec.spawn.x, y: -1.06, z: worldSpec.spawn.z } as never,
      { x: 0, y: 0, z: 0, w: 1 } as never,
      { x: 6000, y: 1, z: 6000 } as never,
    );
    this.world.addStaticInstance(this.unitCubeAsset, m, [0.06, 0.065, 0.072], SurfaceKind.RoadDeck, false, 1);

    for (let i = 0; i < worldSpec.vehicles.length; i++) {
      const v = worldSpec.vehicles[i];
      let bodyAsset = this.fallbackCarAsset;
      let useSeparateWheels = true;
      if (this.assets && v.glbPath) {
        try {
          bodyAsset = await this.assets.loadGlbAsset(v.glbPath, {
            paintHex: v.paintHex,
            pinned: v.isPlayer,
            label: v.id,
          });
          useSeparateWheels = false; // Hero GLBs include their own wheel & brake geometry
        } catch (err) {
          console.warn(`[AssetBridge] Failed to stream ${v.glbPath}, using fallback GT mesh:`, err);
        }
      }
      // Under exact Rapier quaternions (+Z forward), hero GLBs need bodyYawOffset = 0 while
      // the procedural fallback GT car (-Z forward) needs bodyYawOffset = Math.PI.
      const yawOffset = v.bodyYawOffset ?? (useSeparateWheels ? Math.PI : 0);
      const slot = this.world.addVehicle({
        bodyAsset,
        wheelAsset: useSeparateWheels ? this.wheelAsset : null,
        paintTint: useSeparateWheels ? parseHexLinear(v.paintHex) : [1, 1, 1],
        bodyYawOffset: yawOffset,
        emitHeadlights: v.isPlayer || i < 4,
        emitTaillight: true,
      });
      if (v.isPlayer) this.world.playerVehicleId = slot;
    }
    this.renderer.invalidateHiZ();
  }

  /** Hot-swaps the player vehicle mesh at runtime and evicts unpinned assets to keep VRAM flat. */
  async swapPlayerCar(spec: SessionWorldSpec['vehicles'][number]): Promise<void> {
    if (!this.renderer || !this.assets || !this.fallbackCarAsset) return;
    const playerId = this.world.playerVehicleId;
    if (playerId >= this.world.vehicles.length) return;

    this.assets.evictUnpinned();
    let bodyAsset = this.fallbackCarAsset;
    let useSeparateWheels = true;
    if (spec.glbPath) {
      try {
        bodyAsset = await this.assets.loadGlbAsset(spec.glbPath, {
          paintHex: spec.paintHex,
          pinned: false,
          label: spec.id,
        });
        useSeparateWheels = false;
      } catch (err) {
        console.warn(`[AssetBridge] Failed to swap ${spec.glbPath}, falling back to GT mesh:`, err);
      }
    }
    const v = this.world.vehicles[playerId];
    const tint = useSeparateWheels ? parseHexLinear(spec.paintHex) : ([1, 1, 1] as const);
    v.paintTint[0] = tint[0];
    v.paintTint[1] = tint[1];
    v.paintTint[2] = tint[2];
    const yawOffset = spec.bodyYawOffset ?? (useSeparateWheels ? Math.PI : 0);
    this.world.swapVehicleBody(playerId, bodyAsset, !useSeparateWheels, yawOffset);
    if (useSeparateWheels && this.wheelAsset) {
      v.wheelAsset = this.wheelAsset;
      this.world.dynamicTopologyVersion++;
    }
    this.renderer.invalidateHiZ();
  }

  syncFrame(snap: SimFrameSnapshot): void {
    this.lastTimeSec = snap.timeSec;
    this.world.wetness = snap.wetness;
    this.world.rainIntensity = snap.rainIntensity;

    const cam = snap.camera;
    this.camera.setLookAt(cam.eyeX, cam.eyeY, cam.eyeZ, cam.targetX, cam.targetY, cam.targetZ, cam.fovDeg);
    if (this.renderer) {
      this.renderer.enableDof = cam.mode === 'orbit' && this.renderer.currentPreset.dofInOrbit;
      if (this.renderer.enableDof) {
        this.renderer.dofFocusDistance = Math.max(
          2.0,
          Math.hypot(cam.targetX - cam.eyeX, cam.targetY - cam.eyeY, cam.targetZ - cam.eyeZ),
        );
      }
    }

    for (let i = 0; i < snap.vehicles.length; i++) {
      const v = snap.vehicles[i];
      if (v.slotIndex < this.world.vehicles.length) {
        const slot = this.world.vehicles[v.slotIndex];
        slot.visible = v.visible;
        this.world.setVehiclePose(v.slotIndex, {
          x: v.x,
          y: v.y,
          z: v.z,
          yaw: v.yaw,
          pitch: v.pitch,
          roll: v.roll,
          qx: v.qx,
          qy: v.qy,
          qz: v.qz,
          qw: v.qw,
          useQuat: true,
          steerAngle: v.steerAngle,
          wheelSpin: v.wheelSpin,
          speedMs: v.speedMs,
          braking: v.braking,
          brakeHeat: v.brakeHeat,
          throttle: v.throttle,
          slipRatio: v.slipRatio,
        });
      }
    }

    const player = snap.vehicles[this.world.playerVehicleId];
    if (player) {
      this.world.shadowFocus.set(player.x, player.y, player.z);
    }
  }

  render(dt: number): void {
    if (!this.renderer || this.disposed) return;
    if (dt > 1e-4) {
      const instFps = 1 / dt;
      this.fpsEma = this.fpsEma === 0 ? instFps : this.fpsEma + (instFps - this.fpsEma) * 0.1;
    }
    this.renderer.render(this.world, this.camera, this.lastTimeSec || performance.now() * 0.001);
  }

  setQuality(preset: QualityPresetId): void {
    this.preset = preset;
    this.renderer?.setPreset(preset as QualityPresetName);
  }

  setAtmosphere(preset: AtmospherePresetId): void {
    this.atmosphere = preset;
    this.world.setTimeOfDay(preset as TimeOfDayPreset);
  }

  resize(_w: number, _h: number): void {
    // RacingRenderer observes canvas clientWidth/clientHeight automatically on next frame.
    this.renderer?.invalidateHiZ();
  }

  getLampAsset(): MeshAssetHandle | null {
    return this.lampAsset;
  }

  getUnitCubeAsset(): MeshAssetHandle | null {
    return this.unitCubeAsset;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.assets?.dispose();
    this.assets = null;
    this.renderer?.destroy();
    this.renderer = null;
  }

  getTelemetry(): RenderBackendTelemetry | null {
    if (!this.renderer) return null;
    const s = this.renderer.getStats();
    const p = s.profiler;
    const info = this.renderer.gpuInfo;
    const gpuName =
      info.description || [info.vendor, info.architecture, info.device].filter(Boolean).join(' ') || 'WebGPU';
    return {
      backend: 'webgpu-custom',
      gpuName,
      preset: this.preset,
      atmosphere: this.atmosphere,
      fps: this.fpsEma,
      totalGpuMs: p.totalGpuMs,
      cpuSubmitMs: s.cpuSubmitMs,
      renderWidth: s.renderWidth,
      renderHeight: s.renderHeight,
      backingWidth: s.backingWidth,
      backingHeight: s.backingHeight,
      visibleMeshlets: p.visibleMeshlets,
      totalWorkItems: s.totalWorkItems,
      visibleTris: p.visibleTris,
      activeLights: s.activeLights,
      activeParticles: s.activeParticles,
      vramUsedMb: s.vramUsedMb,
      passMs: {
        cull: p.cullMs,
        shadow: p.shadowMs,
        prepass: p.prepassMs,
        pbr: p.mainMs,
        hiz: p.hizMs,
        lumen: p.lumenMs,
        comp: p.ssrCompMs,
        bloom: p.bloomMs,
        tsr: p.tsrMs,
        post: p.postMs,
      },
      lastError: this.renderer.getLastError(),
    };
  }
}
