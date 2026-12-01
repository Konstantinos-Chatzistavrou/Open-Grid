/**
 * Profiler.ts — GPU pass timing + exact GPU-visible instance readback.
 *
 * Timestamps: 4 per frame (0..1 = compute cull pass, 2..3 = indirect render pass), written through
 * `timestampWrites` on the pass descriptors (no `commandEncoder.writeTimestamp()`).
 * Readback: a 3-slot ring of MAP_READ | COPY_DST staging buffers. Each slot tracks `encoded` /
 * `pending` / `mapped`, and a slot is only reused when all three are false, so `mapAsync` is never
 * called on a pending or mapped buffer and nothing ever blocks requestAnimationFrame.
 */

export interface ProfilerStats {
  /** Smoothed (EMA) GPU ms, or null when `timestamp-query` is unsupported / no sample yet. */
  cullMs: number | null;
  renderMs: number | null;
  totalGpuMs: number | null;
  /** Smoothed (EMA) visible instance count. */
  visibleInstances: number | null;
  /** Latest raw GPU-visible instance count (exact integer from drawArgs.instanceCount). */
  visibleInstancesExact: number | null;
}

const SLOT_COUNT = 3;
const TIMESTAMP_COUNT = 4;
const TIMESTAMP_BYTES = TIMESTAMP_COUNT * 8; // 4 × u64 = 32
const VISIBLE_OFFSET = TIMESTAMP_BYTES; // 4-byte instanceCount copy
const STAGING_BYTES = 40; // 32 + 4, padded to a multiple of 8
const EMA_ALPHA = 0.12;
const MAX_SANE_MS = 1000;

interface Slot {
  readonly buffer: GPUBuffer;
  encoded: boolean; // copy recorded in an encoder that has not been submitted/scheduled yet
  pending: boolean; // mapAsync in flight
  mapped: boolean; // currently mapped (being read synchronously)
  orphaned: boolean; // destroy() ran while mapAsync was in flight: the promise destroys the buffer
}

function ema(prev: number | null, sample: number): number {
  return prev === null ? sample : prev + (sample - prev) * EMA_ALPHA;
}

export class GpuProfiler {
  readonly timestampSupported: boolean;
  readonly computeTimestampWrites?: GPUComputePassTimestampWrites;
  readonly renderTimestampWrites?: GPURenderPassTimestampWrites;

  private readonly device: GPUDevice;
  private readonly indirectBuffer: GPUBuffer;
  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolveBuffer: GPUBuffer | null = null;
  private readonly slots: Slot[] = [];
  private destroyed = false;

  private cullEma: number | null = null;
  private renderEma: number | null = null;
  private totalEma: number | null = null;
  private visibleEma: number | null = null;
  private visibleExact: number | null = null;
  private skippedSamples = 0;

  constructor(device: GPUDevice, indirectBuffer: GPUBuffer, timestampSupported: boolean) {
    this.device = device;
    this.indirectBuffer = indirectBuffer;
    this.timestampSupported = timestampSupported;

    if (timestampSupported) {
      this.querySet = device.createQuerySet({
        label: 'profiler-timestamp-query-set',
        type: 'timestamp',
        count: TIMESTAMP_COUNT,
      });
      this.resolveBuffer = device.createBuffer({
        label: 'profiler-timestamp-resolve-buffer',
        size: TIMESTAMP_BYTES,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.computeTimestampWrites = {
        querySet: this.querySet,
        beginningOfPassWriteIndex: 0,
        endOfPassWriteIndex: 1,
      };
      this.renderTimestampWrites = {
        querySet: this.querySet,
        beginningOfPassWriteIndex: 2,
        endOfPassWriteIndex: 3,
      };
    }

    for (let i = 0; i < SLOT_COUNT; i++) {
      this.slots.push({
        buffer: device.createBuffer({
          label: `profiler-staging-slot-${i}`,
          size: STAGING_BYTES,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        }),
        encoded: false,
        pending: false,
        mapped: false,
        orphaned: false,
      });
    }
  }

  /**
   * Call after both passes have been encoded (before `encoder.finish()`).
   * Returns the claimed slot index, or -1 when every slot is still busy (that frame is skipped).
   */
  encodeResolve(encoder: GPUCommandEncoder): number {
    if (this.destroyed) return -1;
    const index = this.slots.findIndex((s) => !s.encoded && !s.pending && !s.mapped);
    if (index < 0) {
      this.skippedSamples++;
      return -1;
    }
    const slot = this.slots[index];
    if (this.querySet && this.resolveBuffer) {
      encoder.resolveQuerySet(this.querySet, 0, TIMESTAMP_COUNT, this.resolveBuffer, 0);
      encoder.copyBufferToBuffer(this.resolveBuffer, 0, slot.buffer, 0, TIMESTAMP_BYTES);
    }
    // drawArgs.instanceCount lives at byte offset 4 of the indirect buffer.
    encoder.copyBufferToBuffer(this.indirectBuffer, 4, slot.buffer, VISIBLE_OFFSET, 4);
    slot.encoded = true;
    return index;
  }

  /**
   * Puts a slot claimed by `encodeResolve` back to idle without scheduling a readback.
   *
   * Call this when the encoder that recorded the resolve is abandoned (`encoder.finish()` or
   * `queue.submit()` threw): the copy never runs, so leaving `encoded = true` would leak the slot
   * out of the ring forever. Safe to call with -1 or with an index that never became pending.
   */
  releaseSlot(index: number): void {
    if (index < 0 || index >= this.slots.length) return;
    const slot = this.slots[index];
    if (slot.pending) return; // a readback owns it now; the promise will free it
    slot.encoded = false;
  }

  /** Call right after `queue.submit()`. Non-blocking; safe to call with -1. */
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
          // destroy() ran while this map was in flight: it is our job to release the buffer.
          this.disposeSlot(slot);
          return;
        }
        slot.mapped = true;
        try {
          this.consume(slot.buffer.getMappedRange(0, STAGING_BYTES));
        } finally {
          this.unmapSlot(slot);
        }
      })
      .catch(() => {
        // Device lost / buffer destroyed / aborted map: just free the slot.
        slot.pending = false;
        if (this.destroyed || slot.orphaned) this.disposeSlot(slot);
        else this.unmapSlot(slot);
      });
  }

  private consume(range: ArrayBuffer): void {
    const visible = new Uint32Array(range, VISIBLE_OFFSET, 1)[0];
    this.visibleExact = visible;
    this.visibleEma = ema(this.visibleEma, visible);

    if (!this.timestampSupported) return;
    const ts = new BigUint64Array(range, 0, TIMESTAMP_COUNT);
    if (ts[1] < ts[0] || ts[3] < ts[2]) return;
    const cull = Number(ts[1] - ts[0]) / 1e6;
    const render = Number(ts[3] - ts[2]) / 1e6;
    if (cull > MAX_SANE_MS || render > MAX_SANE_MS) return;
    this.cullEma = ema(this.cullEma, cull);
    this.renderEma = ema(this.renderEma, render);
    this.totalEma = ema(this.totalEma, cull + render);
  }

  get stats(): ProfilerStats {
    return {
      cullMs: this.cullEma,
      renderMs: this.renderEma,
      totalGpuMs: this.totalEma,
      visibleInstances: this.visibleEma,
      visibleInstancesExact: this.visibleExact,
    };
  }

  /** Frames whose readback was skipped because all ring slots were still in flight. */
  get skipped(): number {
    return this.skippedSamples;
  }

  private unmapSlot(slot: Slot): void {
    try {
      if (slot.mapped) slot.buffer.unmap();
    } catch {
      // Already unmapped or destroyed: nothing left to do.
    }
    slot.mapped = false;
  }

  /** Releases a staging buffer exactly once, after any in-flight map has settled. */
  private disposeSlot(slot: Slot): void {
    this.unmapSlot(slot);
    try {
      slot.buffer.destroy();
    } catch {
      // Destroyed already (destroy() ran twice, or a prior failure): idempotent by contract.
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
        // `mapAsync` is still in flight. Destroying the buffer now would reject the map promise and
        // drop it on the floor: hand ownership to the readback handler instead, so the staging buffer
        // is destroyed the moment the map settles (resolve or reject) and nothing leaks.
        slot.orphaned = true;
        continue;
      }
      this.disposeSlot(slot);
    }
    void this.device;
  }
}
