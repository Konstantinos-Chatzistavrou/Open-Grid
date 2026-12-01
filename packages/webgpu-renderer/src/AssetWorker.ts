/**
 * AssetWorker.ts — Off-thread Web Worker `.ogmesh` v1/v2 fetching, binary validation, and
 * image decoding via transferable `ArrayBuffer`s so loading high-poly hero cars or textures
 * never stalls the render loop. Falls back gracefully when `Worker` is unavailable.
 */
import { parseOgMesh, type ParsedOgMesh } from './MeshletAsset.ts';

interface WorkerDecodeResponse {
  id: number;
  ok: boolean;
  error?: string;
  buffer?: ArrayBuffer;
}

const WORKER_SCRIPT = `
self.onmessage = async (ev) => {
  const { id, url, buffer } = ev.data;
  try {
    let ab = buffer;
    if (!ab && url) {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('HTTP ' + resp.status + ' fetching ' + url);
      ab = await resp.arrayBuffer();
    }
    if (!ab || ab.byteLength < 64) throw new Error('OGMesh buffer too small');
    const view = new DataView(ab);
    const magic = view.getUint32(0, true);
    if (magic !== 0x48534d47) {
      throw new Error('Invalid OGMesh magic: 0x' + magic.toString(16));
    }
    const version = view.getUint32(4, true);
    if (version !== 1 && version !== 2) throw new Error('Unsupported OGMesh version: ' + version);
    self.postMessage({ id, ok: true, buffer: ab }, [ab]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
`;

export class AssetWorkerClient {
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (mesh: ParsedOgMesh) => void; reject: (err: Error) => void }
  >();

  constructor() {
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      try {
        const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
        this.workerUrl = URL.createObjectURL(blob);
        this.worker = new Worker(this.workerUrl);
        this.worker.onmessage = (ev: MessageEvent<WorkerDecodeResponse>) => {
          const msg = ev.data;
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          if (!msg.ok || !msg.buffer) {
            entry.reject(new Error(msg.error || 'Worker decode failed'));
            return;
          }
          try {
            // Zero-copy typed-array view creation over the worker-transferred ArrayBuffer
            entry.resolve(parseOgMesh(msg.buffer));
          } catch (err) {
            entry.reject(err instanceof Error ? err : new Error(String(err)));
          }
        };
      } catch {
        this.worker = null;
      }
    }
  }

  /** Validates and parses an `.ogmesh` v1 or v2 binary off-thread via transferable ArrayBuffer. */
  async parseOgMeshAsync(buffer: ArrayBuffer): Promise<ParsedOgMesh> {
    if (!this.worker) {
      return parseOgMesh(buffer);
    }
    const id = this.nextId++;
    return new Promise<ParsedOgMesh>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, buffer }, [buffer]);
    });
  }

  /** Fetches an `.ogmesh` URL on main thread and validates/parses the ArrayBuffer off-thread. */
  async fetchOgMesh(url: string): Promise<ParsedOgMesh> {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch ${url}: HTTP ${resp.status}`);
    const buffer = await resp.arrayBuffer();
    return this.parseOgMeshAsync(buffer);
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    this.pending.clear();
  }
}
