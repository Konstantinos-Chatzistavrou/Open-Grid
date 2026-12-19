#!/usr/bin/env node
/**
 * Open-Grid Stage 1 GLB Optimization & LOD Generator (`scripts/optimize-glb.mjs`)
 *
 * Prepares runtime GLBs using Open-Grid's exact loader contract:
 *   - Geometry: EXT_meshopt_compression (`gltfpack -cc`)
 *   - Textures: KHR_texture_basisu KTX2 via native `toktx` (`tools/ktx/KTX-Software-<ver>/bin/toktx`):
 *       * Data maps (normalTexture, occlusionTexture, metallicRoughnessTexture, clearcoatNormalTexture)
 *         -> UASTC + RDO + zstd 18 + mipmaps (linear)
 *       * Color maps (baseColorTexture, emissiveTexture, other)
 *         -> ETC1S q=192 + mipmaps (sRGB)
 *   - Hierarchy preservation: `-kn -km` (preserves wheel_FL/FR/RL/RR, calipers, doors/hood/trunk, paint/glass/carbon)
 *   - Multi-tier LOD generation (`_hero`/`_lod0`, `_lod1`, `_lod2`) strictly aligned to mission budgets
 *
 * Presets & LOD Budgets (triangles):
 *   hero_car     -> LOD0 <= 120k (cap 150k), LOD1 <= 60k,  LOD2 <= 24k,  maxTex 2048
 *   rival_car    -> LOD0 <= 60k,             LOD1 <= 25k,  LOD2 <= 10k,  maxTex 1024
 *   traffic_car  -> LOD0 <= 15k,             LOD1 <= 6k,   LOD2 <= 2k,   maxTex 512
 *   building     -> LOD0 <= 30k,             LOD1 <= 10k,  LOD2 <= 3k,   maxTex 2048 (border-locked)
 *   prop         -> LOD0 <= 3k,              LOD1 <= 1k,                 maxTex 512  (border-locked)
 *
 * Usage:
 *   node scripts/optimize-glb.mjs <input.glb> <outDir> --preset hero_car [--name my_car] [--lods 0,1,2]
 *   node scripts/optimize-glb.mjs <input.glb> <outDir> --preset prop --lock-border --no-ktx2
 *   node scripts/optimize-glb.mjs <input.glb> --inspect
 *   node scripts/optimize-glb.mjs <input.glb> <outDir> --preset building --dry-run
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectGlb } from './audit-assets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PRESETS = {
  hero_car: {
    lods: [
      { level: 0, maxTris: 120_000, error: 0.002, maxTex: 2048, suffix: '_hero' },
      { level: 1, maxTris: 60_000, error: 0.006, maxTex: 1024, suffix: '_lod1' },
      { level: 2, maxTris: 24_000, error: 0.02, maxTex: 512, suffix: '_lod2' },
    ],
    keepNodes: true,
    keepMaterials: true,
    lockBorder: false,
  },
  rival_car: {
    lods: [
      { level: 0, maxTris: 60_000, error: 0.006, maxTex: 1024, suffix: '_lod0' },
      { level: 1, maxTris: 25_000, error: 0.015, maxTex: 512, suffix: '_lod1' },
      { level: 2, maxTris: 10_000, error: 0.03, maxTex: 512, suffix: '_lod2' },
    ],
    keepNodes: true,
    keepMaterials: true,
    lockBorder: false,
  },
  traffic_car: {
    lods: [
      { level: 0, maxTris: 15_000, error: 0.01, maxTex: 512, suffix: '_lod0' },
      { level: 1, maxTris: 6_000, error: 0.025, maxTex: 512, suffix: '_lod1' },
      { level: 2, maxTris: 2_000, error: 0.05, maxTex: 256, suffix: '_lod2' },
    ],
    keepNodes: true,
    keepMaterials: true,
    lockBorder: false,
  },
  building: {
    lods: [
      { level: 0, maxTris: 30_000, error: 0.005, maxTex: 2048, suffix: '_lod0' },
      { level: 1, maxTris: 10_000, error: 0.015, maxTex: 1024, suffix: '_lod1' },
      { level: 2, maxTris: 3_000, error: 0.035, maxTex: 512, suffix: '_lod2' },
    ],
    keepNodes: false,
    keepMaterials: true,
    lockBorder: true,
  },
  prop: {
    lods: [
      { level: 0, maxTris: 3_000, error: 0.01, maxTex: 512, suffix: '_lod0' },
      { level: 1, maxTris: 1_000, error: 0.03, maxTex: 512, suffix: '_lod1' },
    ],
    keepNodes: false,
    keepMaterials: true,
    lockBorder: true,
  },
};

function findToktx() {
  const ktxRoot = path.join(ROOT, 'tools', 'ktx');
  if (fs.existsSync(ktxRoot)) {
    for (const e of fs.readdirSync(ktxRoot, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const bin = path.join(ktxRoot, e.name, 'bin', 'toktx');
      if (fs.existsSync(bin)) return bin;
    }
  }
  try {
    return execFileSync('which', ['toktx'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function findGltfpack() {
  const local = path.join(ROOT, 'web', 'node_modules', '.bin', 'gltfpack');
  if (fs.existsSync(local)) return local;
  return 'gltfpack';
}

function parseArgs(argv) {
  const positional = [];
  const opts = {
    preset: 'prop',
    name: null,
    lods: null,
    maxTex: null,
    ktx2: true,
    keepNodes: null,
    keepMaterials: null,
    lockBorder: null,
    aggressive: false,
    inspectOnly: false,
    dryRun: false,
    jsonReport: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--preset') opts.preset = argv[++i];
    else if (a === '--name') opts.name = argv[++i];
    else if (a === '--lods') opts.lods = argv[++i].split(',').map((s) => Number(s.trim()));
    else if (a === '--max-tex') opts.maxTex = Number(argv[++i]);
    else if (a === '--no-ktx2') opts.ktx2 = false;
    else if (a === '--keep-nodes') opts.keepNodes = true;
    else if (a === '--merge-nodes') opts.keepNodes = false;
    else if (a === '--lock-border') opts.lockBorder = true;
    else if (a === '--aggressive') opts.aggressive = true;
    else if (a === '--inspect') opts.inspectOnly = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--report') opts.jsonReport = argv[++i];
    else if (a === '-h' || a === '--help') {
      console.log(`Usage: node scripts/optimize-glb.mjs <input.glb> [outDir] --preset <${Object.keys(PRESETS).join('|')}> [options]`);
      process.exit(0);
    } else if (!a.startsWith('-')) {
      positional.push(a);
    }
  }
  return { input: positional[0], outDir: positional[1], opts };
}

/**
 * Re-encodes all non-KTX2 embedded images inside a GLB to block-compressed KTX2 using native `toktx`
 * (UASTC + RDO + zstd for data maps; ETC1S for sRGB color/emissive maps) and caps resolution to `maxTex`
 * (rounded to multiples of 4 for BasisU/BC7 compatibility).
 */
function embedKtx2InGlb(glbPath, toktxBin, maxTex, tmpDir) {
  const py = `
import io, json, os, struct, subprocess, sys
from PIL import Image

glb_path, toktx_bin, max_tex, work_dir = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
data = open(glb_path, 'rb').read()
magic, ver, _ = struct.unpack_from('<4sII', data, 0)
assert magic == b'glTF'
jlen, jtype = struct.unpack_from('<II', data, 12)
assert jtype == 0x4E4F534A
gltf = json.loads(data[20:20+jlen].decode('utf-8'))
boff = 20 + jlen
blen, btype = struct.unpack_from('<II', data, boff)
assert btype == 0x004E4942
bin_data = data[boff+8:boff+8+blen]

images = gltf.get('images', [])
if not images:
    print('0 images')
    sys.exit(0)

textures = gltf.get('textures', [])
bvs = gltf.get('bufferViews', [])

def tex_image_idx(tex_idx):
    if tex_idx is None or tex_idx >= len(textures):
        return None
    t = textures[tex_idx]
    if 'source' in t:
        return t['source']
    ext = t.get('extensions', {})
    for k in ('EXT_texture_webp', 'KHR_texture_basisu'):
        if k in ext and 'source' in ext[k]:
            return ext[k]['source']
    return None

data_images = set()
for mat in gltf.get('materials', []):
    pbr = mat.get('pbrMetallicRoughness', {})
    for slot in (
        mat.get('normalTexture'),
        mat.get('occlusionTexture'),
        pbr.get('metallicRoughnessTexture'),
        mat.get('extensions', {}).get('KHR_materials_clearcoat', {}).get('clearcoatNormalTexture'),
        mat.get('extensions', {}).get('KHR_materials_clearcoat', {}).get('clearcoatRoughnessTexture'),
    ):
        if isinstance(slot, dict) and 'index' in slot:
            idx = tex_image_idx(slot['index'])
            if idx is not None:
                data_images.add(idx)

# Collect image bufferView indices so we can rebuild clean binary payload without dead old image bytes
img_bv_set = set()
for img in images:
    if 'bufferView' in img:
        img_bv_set.add(img['bufferView'])

new_bin = bytearray()
bv_remap = {}
for i, bv in enumerate(bvs):
    if i in img_bv_set:
        continue
    off = bv.get('byteOffset', 0)
    length = bv['byteLength']
    while len(new_bin) % 4 != 0:
        new_bin.append(0)
    new_off = len(new_bin)
    new_bin.extend(bin_data[off:off+length])
    bv['byteOffset'] = new_off
    bv_remap[i] = i

def round4(n):
    return max(4, (n // 4) * 4)

encoded = 0
for idx, img in enumerate(images):
    bv_idx = img.get('bufferView')
    if bv_idx is None:
        continue
    bv = bvs[bv_idx]
    off = bv.get('byteOffset', 0)
    length = bv['byteLength']
    raw = bin_data[off:off+length]

    if img.get('mimeType') == 'image/ktx2':
        ktx_bytes = raw
    else:
        im = Image.open(io.BytesIO(raw))
        if im.mode not in ('RGB', 'RGBA'):
            im = im.convert('RGBA' if 'A' in im.getbands() else 'RGB')
        w, h = im.size
        scale = min(1.0, max_tex / max(w, h)) if max_tex > 0 else 1.0
        nw, nh = round4(int(round(w * scale))), round4(int(round(h * scale)))
        if (nw, nh) != (w, h):
            im = im.resize((nw, nh), Image.Resampling.LANCZOS)
        png_path = os.path.join(work_dir, f'img_{idx}.png')
        ktx_path = os.path.join(work_dir, f'img_{idx}.ktx2')
        im.save(png_path, format='PNG', compress_level=1)
        is_data = idx in data_images
        if is_data:
            cmd = [
                toktx_bin, '--t2', '--genmipmap', '--encode', 'uastc',
                '--uastc_quality', '2', '--uastc_rdo_l', '2.0', '--zcmp', '18',
                '--assign_oetf', 'linear', ktx_path, png_path,
            ]
        else:
            cmd = [
                toktx_bin, '--t2', '--genmipmap', '--encode', 'etc1s',
                '--qlevel', '192', '--assign_oetf', 'srgb', ktx_path, png_path,
            ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        ktx_bytes = open(ktx_path, 'rb').read()
        encoded += 1

    while len(new_bin) % 4 != 0:
        new_bin.append(0)
    new_off = len(new_bin)
    new_bin.extend(ktx_bytes)
    bv['byteOffset'] = new_off
    bv['byteLength'] = len(ktx_bytes)
    img['mimeType'] = 'image/ktx2'

for tex in textures:
    src_idx = tex.get('source')
    ext = tex.setdefault('extensions', {})
    if src_idx is None and 'EXT_texture_webp' in ext:
        src_idx = ext['EXT_texture_webp'].get('source')
    if src_idx is None and 'KHR_texture_basisu' in ext:
        src_idx = ext['KHR_texture_basisu'].get('source')
    if 'EXT_texture_webp' in ext:
        del ext['EXT_texture_webp']
    if src_idx is not None:
        ext['KHR_texture_basisu'] = {'source': src_idx}
        if 'source' in tex:
            del tex['source']

for key in ('extensionsUsed', 'extensionsRequired'):
    arr = [e for e in gltf.get(key, []) if e != 'EXT_texture_webp']
    if 'KHR_texture_basisu' not in arr:
        arr.append('KHR_texture_basisu')
    gltf[key] = sorted(arr)

if gltf.get('buffers'):
    gltf['buffers'][0]['byteLength'] = len(new_bin)

jbytes = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
while len(jbytes) % 4 != 0:
    jbytes += b' '
while len(new_bin) % 4 != 0:
    new_bin.append(0)

total_len = 12 + 8 + len(jbytes) + 8 + len(new_bin)
with open(glb_path, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', ver, total_len))
    f.write(struct.pack('<II', len(jbytes), 0x4E4F534A))
    f.write(jbytes)
    f.write(struct.pack('<II', len(new_bin), 0x004E4942))
    f.write(new_bin)

print(f'encoded {encoded} image(s) to KTX2 (data/UASTC={len(data_images)}, color/ETC1S={len(images)-len(data_images)})')
`;
  const msg = execFileSync('python3', ['-c', py, glbPath, toktxBin, String(maxTex), tmpDir], { encoding: 'utf8' }).trim();
  return msg;
}

function buildGltfpackArgs({ input, output, ratio, error, keepNodes, keepMaterials, lockBorder, aggressive }) {
  const cmdArgs = ['-i', input, '-o', output, '-cc'];
  if (keepNodes) cmdArgs.push('-kn');
  if (keepMaterials) cmdArgs.push('-km');
  if (ratio < 0.999) {
    cmdArgs.push('-si', ratio.toFixed(4), '-se', String(error), '-sv');
    if (lockBorder) cmdArgs.push('-slb');
    if (aggressive) cmdArgs.push('-sa');
  }
  return cmdArgs;
}

function main() {
  const { input, outDir, opts } = parseArgs(process.argv.slice(2));
  if (!input) {
    console.error('Error: <input.glb> is required. Run with --help for usage.');
    process.exit(1);
  }
  const absIn = path.resolve(input);
  if (!fs.existsSync(absIn)) {
    console.error(`Error: input file not found: ${absIn}`);
    process.exit(1);
  }

  const srcInfo = inspectGlb(absIn);
  console.log('=== Input GLB Inspection ===');
  console.log(JSON.stringify(srcInfo, null, 2));
  if (opts.inspectOnly) return;

  const preset = PRESETS[opts.preset];
  if (!preset) {
    console.error(`Error: unknown preset "${opts.preset}". Valid presets: ${Object.keys(PRESETS).join(', ')}`);
    process.exit(1);
  }
  if (!outDir) {
    console.error('Error: <outDir> is required when optimizing.');
    process.exit(1);
  }

  const absOutDir = path.resolve(outDir);
  const baseName = opts.name ?? path.basename(absIn, path.extname(absIn)).replace(/_(hero|lod\d|raw|master)$/i, '');
  const gltfpackBin = findGltfpack();
  const toktxBin = findToktx();
  const useKtx2 = opts.ktx2 && srcInfo.images > 0 && Boolean(toktxBin);
  if (opts.ktx2 && srcInfo.images > 0 && !toktxBin) {
    console.warn('[warn] toktx not found in tools/ktx/ or PATH; skipping KTX2 compression.');
  }

  const keepNodes = opts.keepNodes ?? preset.keepNodes;
  const keepMaterials = opts.keepMaterials ?? preset.keepMaterials;
  const lockBorder = opts.lockBorder ?? preset.lockBorder;

  const selectedLods = preset.lods.filter((l) => !opts.lods || opts.lods.includes(l.level));
  if (!selectedLods.length) {
    console.error('Error: no LOD levels matched --lods filter.');
    process.exit(1);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrid-opt-'));
  const results = [];
  try {
    if (!opts.dryRun) fs.mkdirSync(absOutDir, { recursive: true });
    console.log(`\n=== Optimizing "${baseName}" (preset=${opts.preset}, ktx2=${useKtx2}, kn=${keepNodes}, km=${keepMaterials}, slb=${lockBorder}) ===`);

    for (const lod of selectedLods) {
      const ratio = srcInfo.triangles > 0 ? Math.min(1, lod.maxTris / srcInfo.triangles) : 1;
      const maxTex = opts.maxTex ?? lod.maxTex;
      const outPath = path.join(absOutDir, `${baseName}${lod.suffix}.glb`);
      const cmdArgs = buildGltfpackArgs({
        input: absIn,
        output: outPath,
        ratio,
        error: lod.error,
        keepNodes,
        keepMaterials,
        lockBorder,
        aggressive: opts.aggressive,
      });

      if (opts.dryRun) {
        console.log(`  [dry-run LOD${lod.level}] ${path.basename(gltfpackBin)} ${cmdArgs.join(' ')}${useKtx2 ? ` + toktx(maxTex=${maxTex})` : ''}`);
        results.push({ level: lod.level, targetTris: lod.maxTris, ratio: Number(ratio.toFixed(4)), outPath, dryRun: true });
        continue;
      }

      const t0 = Date.now();
      execFileSync(gltfpackBin, cmdArgs, { stdio: 'pipe' });
      let ktxMsg = '';
      if (useKtx2) {
        const lodTmp = path.join(tmpDir, `lod${lod.level}`);
        fs.mkdirSync(lodTmp, { recursive: true });
        ktxMsg = embedKtx2InGlb(outPath, toktxBin, maxTex, lodTmp);
      }
      const elapsedMs = Date.now() - t0;
      const outInfo = inspectGlb(outPath);
      const budgetOk = outInfo.triangles <= lod.maxTris * 1.05;
      console.log(
        `  [LOD${lod.level}] ${path.basename(outPath)}: ${srcInfo.triangles} -> ${outInfo.triangles} tris `
        + `(budget <=${lod.maxTris}${budgetOk ? ' OK' : ' OVER'}), `
        + `${srcInfo.mb} MB -> ${outInfo.mb} MB, wheels=${outInfo.hasWheels}, `
        + `meshopt=${outInfo.hasMeshopt}, ktx2=${outInfo.hasKtx2}${ktxMsg ? ` [${ktxMsg}]` : ''}, ${elapsedMs} ms`,
      );
      results.push({ level: lod.level, targetTris: lod.maxTris, ratio: Number(ratio.toFixed(4)), elapsedMs, budgetOk, outInfo });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (opts.jsonReport) {
    const rPath = path.resolve(opts.jsonReport);
    fs.mkdirSync(path.dirname(rPath), { recursive: true });
    fs.writeFileSync(rPath, JSON.stringify({ input: srcInfo, preset: opts.preset, outputs: results }, null, 2) + '\n');
    console.log(`\nReport written to ${rPath}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
