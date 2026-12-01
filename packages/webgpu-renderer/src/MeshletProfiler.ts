// MeshletProfiler.ts — Multi-pass GPU timestamp query + culling readback profiler.
//
// Measures ALL 10 GPU pipeline stages with 20 hardware timestamps via a double-buffered
// ring of staging readback buffers (zero GPU stalls, 0% skipped frames in steady state):
//   0: Cull+Froxel+Sim   1: CSM4+Atlas      2: PrePass+2P-HiZ   3: PBR+Sky+Ptcl
//   4: Final Hi-Z        5: Lumen+Mega+Fog  6: SSR+Comp+Glass   7: Bloom
//   8: TSR+MB+DoF        9: Post AgX

export const GPU_PASS_COUNT = 10;
const QUERIES_PER_SLOT = GPU_PASS_COUNT * 2; // 20 timestamps per frame slot
const RING_SLOTS = 3;

export interface MeshletProfilerStats {
  cullMs: number | null;
  shadowMs: number | null;
  prepassMs: number | null;
  mainMs: number | null;
  hizMs: number | null;
  lumenMs: number | null;
  ssrCompMs: number | null;
  bloomMs: number | null;
  tsrMs: number | null;
  postMs: number | null;
  totalGpuMs: number | null;
  visibleMeshlets: number | null;
  visibleTris: number | null;
  frustumCulled: number | null;
  coneCulled: number | null;
  hizCulled: number | null;
}

export class MeshletProfiler {
  readonly stats: MeshletProfilerStats = {
    cullMs: null,
    shadowMs: null,
    prepassMs: null,
    mainMs: null,
    hizMs: null,
    lumenMs: null,
    ssrCompMs: null,
    bloomMs: null,
    tsrMs: null,
    postMs: null,
    totalGpuMs: null,
    visibleMeshlets: null,
    visibleTris: null,
    frustumCulled: null,
    coneCulled: null,
    hizCulled: null,
  };
  skipped = 0;

  private readonly device: GPUDevice;
  private readonly drawArgsBuffer: GPUBuffer;
  private readonly cullStatsBuffer: GPUBuffer;
  private readonly cullStatsOffset: number;
  private readonly hasTimestamps: boolean;
  private readonly querySet: GPUQuerySet | null;
  private readonly resolveBuffer: GPUBuffer | null;
  private readonly tsReadback: GPUBuffer[];
  private readonly statsReadback: GPUBuffer[];
  private readonly slotBusy: boolean[] = Array(RING_SLOTS).fill(false);
  private readonly slotActiveMask: number[] = Array(RING_SLOTS).fill(0);
  private slotCursor = 0;
  private currentActiveMask = 0;
  private destroyed = false;

  readonly cullTimestamps?: GPUComputePassTimestampWrites;
  readonly shadowTimestamps?: GPURenderPassTimestampWrites;
  readonly prepassTimestamps?: GPURenderPassTimestampWrites;
  readonly mainTimestamps?: GPURenderPassTimestampWrites;
  readonly hizTimestamps?: GPUComputePassTimestampWrites;
  readonly lumenTimestamps?: GPUComputePassTimestampWrites;
  readonly ssrCompTimestamps?: GPURenderPassTimestampWrites;
  readonly bloomTimestamps?: GPURenderPassTimestampWrites;
  readonly tsrTimestamps?: GPURenderPassTimestampWrites;
  readonly postTimestamps?: GPURenderPassTimestampWrites;

  constructor(
    device: GPUDevice,
    drawArgsBuffer: GPUBuffer,
    cullStatsBuffer: GPUBuffer,
    hasTimestamps: boolean,
    cullStatsOffset = 0,
  ) {
    this.device = device;
    this.drawArgsBuffer = drawArgsBuffer;
    this.cullStatsBuffer = cullStatsBuffer;
    this.cullStatsOffset = cullStatsOffset;
    this.hasTimestamps = hasTimestamps;

    if (hasTimestamps) {
      this.querySet = device.createQuerySet({
        label: 'racing-profiler-qs',
        type: 'timestamp',
        count: QUERIES_PER_SLOT,
      });
      this.resolveBuffer = device.createBuffer({
        label: 'racing-profiler-resolve',
        size: QUERIES_PER_SLOT * 8,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.cullTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
      this.shadowTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 };
      this.prepassTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 4, endOfPassWriteIndex: 5 };
      this.mainTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 6, endOfPassWriteIndex: 7 };
      this.hizTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 8, endOfPassWriteIndex: 9 };
      this.lumenTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 10, endOfPassWriteIndex: 11 };
      this.ssrCompTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 12, endOfPassWriteIndex: 13 };
      this.bloomTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 14, endOfPassWriteIndex: 15 };
      this.tsrTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 16, endOfPassWriteIndex: 17 };
      this.postTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 18, endOfPassWriteIndex: 19 };
    } else {
      this.querySet = null;
      this.resolveBuffer = null;
    }

    this.tsReadback = Array.from({ length: RING_SLOTS }, (_, i) =>
      device.createBuffer({
        label: `racing-profiler-ts-rb-${i}`,
        size: QUERIES_PER_SLOT * 8,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    );
    this.statsReadback = Array.from({ length: RING_SLOTS }, (_, i) =>
      device.createBuffer({
        label: `racing-profiler-stats-rb-${i}`,
        size: 32, // 4 u32 drawArgs + 4 u32 cullStats
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    );
  }

  /** Resets active-pass bitmask at the start of each frame before recording passes. */
  beginFrame(): void {
    this.currentActiveMask = 0;
  }

  /** Marks pass `slotIndex` (0..9) as recorded this frame and returns its timestampWrites descriptor. */
  passTimestamps(slotIndex: number): GPUComputePassTimestampWrites & GPURenderPassTimestampWrites | undefined {
    this.currentActiveMask |= 1 << slotIndex;
    if (!this.querySet) return undefined;
    return {
      querySet: this.querySet,
      beginningOfPassWriteIndex: slotIndex * 2,
      endOfPassWriteIndex: slotIndex * 2 + 1,
    };
  }

  encodeResolve(encoder: GPUCommandEncoder, shadowActive = true, hizActive = true): number {
    // Support legacy callers that didn't call beginFrame/passTimestamps
    if (this.currentActiveMask === 0) {
      this.currentActiveMask =
        (1 << 0) |
        (shadowActive ? 1 << 1 : 0) |
        (1 << 3) |
        (hizActive ? 1 << 4 : 0) |
        (1 << 9);
    }

    let slot = -1;
    for (let i = 0; i < RING_SLOTS; i++) {
      const idx = (this.slotCursor + i) % RING_SLOTS;
      if (!this.slotBusy[idx]) {
        slot = idx;
        this.slotCursor = (idx + 1) % RING_SLOTS;
        break;
      }
    }
    if (slot < 0) {
      this.skipped++;
      return -1;
    }

    this.slotBusy[slot] = true;
    this.slotActiveMask[slot] = this.currentActiveMask;

    if (this.hasTimestamps && this.querySet && this.resolveBuffer) {
      encoder.resolveQuerySet(this.querySet, 0, QUERIES_PER_SLOT, this.resolveBuffer, 0);
      encoder.copyBufferToBuffer(this.resolveBuffer, 0, this.tsReadback[slot], 0, QUERIES_PER_SLOT * 8);
    }
    encoder.copyBufferToBuffer(this.drawArgsBuffer, 0, this.statsReadback[slot], 0, 16);
    encoder.copyBufferToBuffer(this.cullStatsBuffer, this.cullStatsOffset, this.statsReadback[slot], 16, 16);
    return slot;
  }

  releaseSlot(slot: number): void {
    if (slot >= 0 && slot < RING_SLOTS) this.slotBusy[slot] = false;
  }

  scheduleReadback(slot: number): void {
    if (slot < 0 || this.destroyed) return;
    const statsBuf = this.statsReadback[slot];
    const tsBuf = this.tsReadback[slot];
    const mask = this.slotActiveMask[slot];

    const promises: Promise<void>[] = [statsBuf.mapAsync(GPUMapMode.READ)];
    if (this.hasTimestamps) promises.push(tsBuf.mapAsync(GPUMapMode.READ));

    Promise.all(promises)
      .then(() => {
        if (this.destroyed) return;
        const u = new Uint32Array(statsBuf.getMappedRange());
        this.stats.visibleMeshlets = u[1];
        this.stats.frustumCulled = u[4];
        this.stats.coneCulled = u[5];
        this.stats.hizCulled = u[6];
        this.stats.visibleTris = u[7];
        statsBuf.unmap();

        if (this.hasTimestamps) {
          const ts = new BigUint64Array(tsBuf.getMappedRange());
          const deltaMs = (idx: number): number => {
            if ((mask & (1 << idx)) === 0) return 0;
            const t0 = ts[idx * 2];
            const t1 = ts[idx * 2 + 1];
            if (t1 <= t0) return 0;
            const ms = Number(t1 - t0) * 1e-6;
            return ms >= 0 && ms < 250 ? ms : 0;
          };
          const ema = (prev: number | null, v: number): number => (prev === null ? v : prev + (v - prev) * 0.18);

          const c0 = deltaMs(0);
          const c1 = deltaMs(1);
          const c2 = deltaMs(2);
          const c3 = deltaMs(3);
          const c4 = deltaMs(4);
          const c5 = deltaMs(5);
          const c6 = deltaMs(6);
          const c7 = deltaMs(7);
          const c8 = deltaMs(8);
          const c9 = deltaMs(9);
          const sum = c0 + c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8 + c9;

          this.stats.cullMs = ema(this.stats.cullMs, c0);
          this.stats.shadowMs = ema(this.stats.shadowMs, c1);
          this.stats.prepassMs = ema(this.stats.prepassMs, c2);
          this.stats.mainMs = ema(this.stats.mainMs, c3);
          this.stats.hizMs = ema(this.stats.hizMs, c4);
          this.stats.lumenMs = ema(this.stats.lumenMs, c5);
          this.stats.ssrCompMs = ema(this.stats.ssrCompMs, c6);
          this.stats.bloomMs = ema(this.stats.bloomMs, c7);
          this.stats.tsrMs = ema(this.stats.tsrMs, c8);
          this.stats.postMs = ema(this.stats.postMs, c9);
          this.stats.totalGpuMs = ema(this.stats.totalGpuMs, sum);
          tsBuf.unmap();
        }
        this.slotBusy[slot] = false;
      })
      .catch(() => {
        this.slotBusy[slot] = false;
      });
  }

  destroy(): void {
    this.destroyed = true;
    this.querySet?.destroy();
    this.resolveBuffer?.destroy();
    for (const b of this.tsReadback) b.destroy();
    for (const b of this.statsReadback) b.destroy();
  }
}
