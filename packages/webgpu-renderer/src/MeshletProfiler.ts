/**
 * MeshletProfiler.ts — Multi-pass GPU timestamp + culling telemetry profiler with a 3-slot
 * non-blocking readback ring and orphan-safe teardown.
 *
 * Timestamps (10 queries = 5 passes):
 *   0..1  compute meshlet cull (frustum + cone + Hi-Z)
 *   2..3  CSM shadow pass (0..2 cascades)
 *   4..5  HDR main meshlet PBR + sky pass
 *   6..7  Hi-Z pyramid compute pass
 *   8..9  HDR bloom + FXAA/tonemap post pass
 *
 * Counters (20 bytes = 5 x u32):
 *   0  visibleMeshlets (copied from drawArgs.instanceCount at byte offset 4)
 *   1  frustumCulled
 *   2  coneCulled
 *   3  hizCulled
 *   4  visibleTris
 */

export interface MeshletProfilerStats {
  cullMs: number | null;
  shadowMs: number | null;
  mainMs: number | null;
  hizMs: number | null;
  postMs: number | null;
  totalGpuMs: number | null;
  visibleMeshlets: number | null;
  frustumCulled: number | null;
  coneCulled: number | null;
  hizCulled: number | null;
  visibleTris: number | null;
}

const SLOT_COUNT = 3;
const TIMESTAMP_COUNT = 10;
const TIMESTAMP_BYTES = TIMESTAMP_COUNT * 8; // 80 B
const COUNTERS_OFFSET = TIMESTAMP_BYTES; // 80
const COUNTERS_BYTES = 20; // 5 x u32
const STAGING_BYTES = 104; // 80 + 20 = 100, padded to multiple of 8
const EMA_ALPHA = 0.14;
const MAX_SANE_MS = 1000;

interface Slot {
  readonly buffer: GPUBuffer;
  encoded: boolean;
  pending: boolean;
  mapped: boolean;
  orphaned: boolean;
  shadowActive: boolean;
  hizActive: boolean;
}

function ema(prev: number | null, sample: number): number {
  return prev === null ? sample : prev + (sample - prev) * EMA_ALPHA;
}

export class MeshletProfiler {
  readonly timestampSupported: boolean;
  readonly cullTimestamps?: GPUComputePassTimestampWrites;
  readonly shadowTimestamps?: GPURenderPassTimestampWrites;
  readonly mainTimestamps?: GPURenderPassTimestampWrites;
  readonly hizTimestamps?: GPUComputePassTimestampWrites;
  readonly postTimestamps?: GPURenderPassTimestampWrites;

  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolveBuffer: GPUBuffer | null = null;
  private readonly drawArgsBuffer: GPUBuffer;
  private readonly cullStatsBuffer: GPUBuffer;
  private readonly cullStatsOffset: number;
  private readonly slots: Slot[] = [];
  private destroyed = false;

  private cullEma: number | null = null;
  private shadowEma: number | null = null;
  private mainEma: number | null = null;
  private hizEma: number | null = null;
  private postEma: number | null = null;
  private totalEma: number | null = null;

  private visibleMeshlets: number | null = null;
  private frustumCulled: number | null = null;
  private coneCulled: number | null = null;
  private hizCulled: number | null = null;
  private visibleTris: number | null = null;
  private skippedSamples = 0;

  constructor(
    device: GPUDevice,
    drawArgsBuffer: GPUBuffer,
    cullStatsBuffer: GPUBuffer,
    timestampSupported: boolean,
    cullStatsOffset = 0,
  ) {
    this.drawArgsBuffer = drawArgsBuffer;
    this.cullStatsBuffer = cullStatsBuffer;
    this.cullStatsOffset = cullStatsOffset;
    this.timestampSupported = timestampSupported;

    if (timestampSupported) {
      this.querySet = device.createQuerySet({
        label: 'meshlet-profiler-timestamps',
        type: 'timestamp',
        count: TIMESTAMP_COUNT,
      });
      this.resolveBuffer = device.createBuffer({
        label: 'meshlet-profiler-resolve',
        size: TIMESTAMP_BYTES,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.cullTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
      this.shadowTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 };
      this.mainTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 4, endOfPassWriteIndex: 5 };
      this.hizTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 6, endOfPassWriteIndex: 7 };
      this.postTimestamps = { querySet: this.querySet, beginningOfPassWriteIndex: 8, endOfPassWriteIndex: 9 };
    }

    for (let i = 0; i < SLOT_COUNT; i++) {
      this.slots.push({
        buffer: device.createBuffer({
          label: `meshlet-profiler-staging-${i}`,
          size: STAGING_BYTES,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        }),
        encoded: false,
        pending: false,
        mapped: false,
        orphaned: false,
        shadowActive: false,
        hizActive: false,
      });
    }
  }

  encodeResolve(encoder: GPUCommandEncoder, shadowActive: boolean, hizActive: boolean): number {
    if (this.destroyed) return -1;
    const index = this.slots.findIndex((s) => !s.encoded && !s.pending && !s.mapped);
    if (index < 0) {
      this.skippedSamples++;
      return -1;
    }
    const slot = this.slots[index];
    slot.shadowActive = shadowActive;
    slot.hizActive = hizActive;

    if (this.querySet && this.resolveBuffer) {
      encoder.resolveQuerySet(this.querySet, 0, TIMESTAMP_COUNT, this.resolveBuffer, 0);
      encoder.copyBufferToBuffer(this.resolveBuffer, 0, slot.buffer, 0, TIMESTAMP_BYTES);
    }
    // drawArgs.instanceCount lives at offset 4 (4 bytes), cullStats has 4 x u32 (16 bytes).
    encoder.copyBufferToBuffer(this.drawArgsBuffer, 4, slot.buffer, COUNTERS_OFFSET, 4);
    encoder.copyBufferToBuffer(this.cullStatsBuffer, this.cullStatsOffset, slot.buffer, COUNTERS_OFFSET + 4, 16);
    slot.encoded = true;
    return index;
  }

  releaseSlot(index: number): void {
    if (index < 0 || index >= this.slots.length) return;
    const slot = this.slots[index];
    if (slot.pending) return;
    slot.encoded = false;
  }

  scheduleReadback(index: number): void {
    if (index < 0 || this.destroyed) return;
    const slot = this.slots[index];
    slot.encoded = false;
    slot.pending = true;
    slot.buffer
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        slot.pending = false;
        if (this.destroyed || slot.orphaned) {
          this.disposeSlot(slot);
          return;
        }
        slot.mapped = true;
        try {
          this.consume(slot.buffer.getMappedRange(0, STAGING_BYTES), slot.shadowActive, slot.hizActive);
        } finally {
          this.unmapSlot(slot);
        }
      })
      .catch(() => {
        slot.pending = false;
        if (this.destroyed || slot.orphaned) this.disposeSlot(slot);
        else this.unmapSlot(slot);
      });
  }

  private consume(range: ArrayBuffer, shadowActive: boolean, hizActive: boolean): void {
    const counts = new Uint32Array(range, COUNTERS_OFFSET, 5);
    this.visibleMeshlets = counts[0];
    this.frustumCulled = counts[1];
    this.coneCulled = counts[2];
    this.hizCulled = counts[3];
    this.visibleTris = counts[4];

    if (!this.timestampSupported) return;
    const ts = new BigUint64Array(range, 0, TIMESTAMP_COUNT);
    const span = (a: number, b: number): number | null => {
      if (ts[b] < ts[a]) return null;
      const ms = Number(ts[b] - ts[a]) / 1e6;
      return ms <= MAX_SANE_MS ? ms : null;
    };

    const cull = span(0, 1);
    const shadow = shadowActive ? span(2, 3) : 0;
    const main = span(4, 5);
    const hiz = hizActive ? span(6, 7) : 0;
    const post = span(8, 9);

    if (cull !== null) this.cullEma = ema(this.cullEma, cull);
    if (shadow !== null) this.shadowEma = ema(this.shadowEma, shadow);
    if (main !== null) this.mainEma = ema(this.mainEma, main);
    if (hiz !== null) this.hizEma = ema(this.hizEma, hiz);
    if (post !== null) this.postEma = ema(this.postEma, post);
    if (cull !== null && shadow !== null && main !== null && hiz !== null && post !== null) {
      this.totalEma = ema(this.totalEma, cull + shadow + main + hiz + post);
    }
  }

  get stats(): MeshletProfilerStats {
    return {
      cullMs: this.cullEma,
      shadowMs: this.shadowEma,
      mainMs: this.mainEma,
      hizMs: this.hizEma,
      postMs: this.postEma,
      totalGpuMs: this.totalEma,
      visibleMeshlets: this.visibleMeshlets,
      frustumCulled: this.frustumCulled,
      coneCulled: this.coneCulled,
      hizCulled: this.hizCulled,
      visibleTris: this.visibleTris,
    };
  }

  get skipped(): number {
    return this.skippedSamples;
  }

  private unmapSlot(slot: Slot): void {
    try {
      if (slot.mapped) slot.buffer.unmap();
    } catch {
      // Idempotent unmap.
    }
    slot.mapped = false;
  }

  private disposeSlot(slot: Slot): void {
    this.unmapSlot(slot);
    try {
      slot.buffer.destroy();
    } catch {
      // Idempotent destroy.
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.querySet?.destroy();
    this.resolveBuffer?.destroy();
    for (const slot of this.slots) {
      slot.encoded = false;
      if (slot.pending) {
        slot.orphaned = true;
        continue;
      }
      this.disposeSlot(slot);
    }
  }
}
