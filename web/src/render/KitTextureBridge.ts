/**
 * KitTextureBridge.ts — Zero-Three.js WebGPU loader for Open-Grid's exact legacy textures:
 *   1. The 2048x2048 Times Square & NYC Storefront Sign Atlas (`signAtlasCanvas.ts`)
 *   2. The Kit v1 scanned CC0 PBR KTX2 materials (`/assets/kit/materials/`) transcoded directly
 *      via `/libs/basis/basis_transcoder.wasm` (standalone Khronos BasisU WASM, 0 KB Three.js).
 */
import {
  PBR_LAYER_KIT_BRICK,
  PBR_LAYER_KIT_CONCRETE,
  PBR_LAYER_KIT_DRY_ASPHALT,
  PBR_LAYER_KIT_PLASTER,
  PBR_LAYER_KIT_STONE,
  PBR_LAYER_KIT_WORN_ASPHALT,
  type RacingRenderer,
} from '@open-grid/webgpu-renderer';
import { pubUrl } from '../assetBase';
import { renderSignAtlasCanvas, setSignCityCanvas } from '../scene/nyc/signAtlasCanvas';

interface BasisKTX2File {
  isValid(): boolean;
  getLevels(): number;
  getImageLevelInfo(mip: number, layer: number, face: number): { width: number; height: number; origWidth: number; origHeight: number };
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(mip: number, layer: number, face: number, format: number): number;
  transcodeImage(dst: Uint8Array, mip: number, layer: number, face: number, format: number, getAlpha: number, etc1s: number, uastc: number): boolean;
  close(): void;
  delete(): void;
}

interface BasisModule {
  initializeBasis(): void;
  KTX2File: new (data: Uint8Array) => BasisKTX2File;
}

interface KitManifestEntry {
  role: string;
  files: { diff: string; nor: string; arm: string };
}

const BASIS_TF_RGBA32 = 13;

let basisPromise: Promise<BasisModule> | null = null;

function loadBasisModule(): Promise<BasisModule> {
  if (basisPromise) return basisPromise;
  basisPromise = (async () => {
    const [jsText, wasmBinary] = await Promise.all([
      fetch(pubUrl('/libs/basis/basis_transcoder.js')).then((r) => {
        if (!r.ok) throw new Error(`basis_transcoder.js HTTP ${r.status}`);
        return r.text();
      }),
      fetch(pubUrl('/libs/basis/basis_transcoder.wasm')).then((r) => {
        if (!r.ok) throw new Error(`basis_transcoder.wasm HTTP ${r.status}`);
        return r.arrayBuffer();
      }),
    ]);
    // Evaluate standalone Emscripten factory in module scope (zero Three.js!)
    const factory = new Function(`${jsText}\nreturn BASIS;`)() as (cfg: Record<string, unknown>) => Promise<BasisModule>;
    const mod = await new Promise<BasisModule>((resolve) => {
      const cfg: Record<string, unknown> = {
        wasmBinary,
        onRuntimeInitialized() {
          resolve(cfg as unknown as BasisModule);
        },
      };
      void factory(cfg);
    });
    mod.initializeBasis();
    return mod;
  })();
  basisPromise.catch(() => {
    basisPromise = null;
  });
  return basisPromise;
}

async function decodeKtx2ToRgba(
  basis: BasisModule,
  url: string,
  targetSize: number,
): Promise<{ rgba: Uint8Array; width: number; height: number } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    const file = new basis.KTX2File(buf);
    try {
      if (!file.isValid() || !file.startTranscoding()) return null;
      const levels = Math.max(1, file.getLevels());
      let pickMip = 0;
      let info = file.getImageLevelInfo(0, 0, 0);
      for (let m = 0; m < levels; m++) {
        const li = file.getImageLevelInfo(m, 0, 0);
        if (li.origWidth >= targetSize && li.origHeight >= targetSize) {
          pickMip = m;
          info = li;
        }
      }
      const w = info.origWidth || info.width;
      const h = info.origHeight || info.height;
      const byteSize = file.getImageTranscodedSizeInBytes(pickMip, 0, 0, BASIS_TF_RGBA32);
      const dst = new Uint8Array(byteSize);
      const ok = file.transcodeImage(dst, pickMip, 0, 0, BASIS_TF_RGBA32, 0, -1, -1);
      if (!ok) return null;
      return { rgba: dst, width: w, height: h };
    } finally {
      file.close();
      file.delete();
    }
  } catch (err) {
    console.warn('[KitTextureBridge] KTX2 decode failed:', url, err);
    return null;
  }
}

const ROLE_TO_LAYER: ReadonlyArray<{ role: string; layer: number }> = [
  { role: 'dry_asphalt', layer: PBR_LAYER_KIT_DRY_ASPHALT },
  { role: 'worn_asphalt', layer: PBR_LAYER_KIT_WORN_ASPHALT },
  { role: 'brick', layer: PBR_LAYER_KIT_BRICK },
  { role: 'stone_wall', layer: PBR_LAYER_KIT_STONE },
  { role: 'smooth_plaster', layer: PBR_LAYER_KIT_PLASTER },
  { role: 'concrete_kerb', layer: PBR_LAYER_KIT_CONCRETE },
];

/**
 * Uploads the exact legacy 2048x2048 Sign Atlas and Kit v1 scanned PBR textures into `RacingRenderer`.
 */
export async function uploadLegacyCityTextures(renderer: RacingRenderer, cityId = 'nyc'): Promise<number> {
  // 1. Immediately upload the exact 2048x2048 Canvas2D Sign Atlas (Times Square LEDs + NYC storefronts)
  setSignCityCanvas(cityId);
  const canvas = renderSignAtlasCanvas(cityId);
  renderer.textures.uploadSignAtlasCanvas(canvas);

  // 2. Transcode & upload Kit v1 scanned KTX2 PBR maps directly into texture_2d_array layers 5..10
  const base = pubUrl('/assets/kit/materials/');
  let uploaded = 0;
  try {
    const [basis, manifestRes] = await Promise.all([
      loadBasisModule(),
      fetch(`${base}manifest.json`),
    ]);
    if (!manifestRes.ok) return 0;
    const manifest = (await manifestRes.json()) as { materials?: KitManifestEntry[] };
    const byRole = new Map<string, KitManifestEntry>();
    for (const m of manifest.materials ?? []) byRole.set(m.role, m);
    const targetSize = renderer.textures.size;

    await Promise.all(
      ROLE_TO_LAYER.map(async ({ role, layer }) => {
        const entry = byRole.get(role);
        if (!entry) return;
        const [diff, nor, arm] = await Promise.all([
          decodeKtx2ToRgba(basis, `${base}${entry.files.diff}`, targetSize),
          decodeKtx2ToRgba(basis, `${base}${entry.files.nor}`, targetSize),
          decodeKtx2ToRgba(basis, `${base}${entry.files.arm}`, targetSize),
        ]);
        const ref = diff ?? nor ?? arm;
        if (!ref) return;
        renderer.textures.uploadLayerRGBA(
          layer,
          diff?.rgba ?? null,
          nor?.rgba ?? null,
          arm?.rgba ?? null,
          ref.width,
          ref.height,
        );
        uploaded++;
      }),
    );
  } catch (err) {
    console.warn('[KitTextureBridge] Kit KTX2 upload skipped:', err);
  }
  return uploaded;
}
