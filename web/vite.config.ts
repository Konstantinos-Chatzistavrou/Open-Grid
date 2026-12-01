import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { defineConfig, type Plugin } from 'vite';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const OGMESH_CACHE_DIR = path.resolve(__dirname, '.cache/ogmesh');
const PACKER_SCRIPT = path.resolve(__dirname, '../packages/webgpu-renderer/tools/pack-meshlets.mjs');

/** Reads the lightweight JSON chunk of a GLB binary to extract material & texture metadata. */
function extractGlbMaterialManifest(glbPath: string): Record<string, unknown> {
  const buf = fs.readFileSync(glbPath);
  if (buf.byteLength < 20 || buf.readUInt32LE(0) !== 0x46546c67) {
    return { materials: [] };
  }
  const chunkLen = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== 0x4e4f534a || 20 + chunkLen > buf.byteLength) {
    return { materials: [] };
  }
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + chunkLen)) as {
    materials?: Array<{
      name?: string;
      alphaMode?: string;
      pbrMetallicRoughness?: {
        baseColorFactor?: number[];
        metallicFactor?: number;
        roughnessFactor?: number;
        baseColorTexture?: { index: number };
        metallicRoughnessTexture?: { index: number };
      };
      normalTexture?: { index: number };
      emissiveFactor?: number[];
    }>;
  };
  const materials = (gltf.materials ?? []).map((m, index) => {
    const name = m.name ?? `mat_${index}`;
    const low = name.toLowerCase();
    const pbr = m.pbrMetallicRoughness ?? {};
    const bcf = pbr.baseColorFactor ?? [1, 1, 1, 1];
    const isGlass =
      m.alphaMode === 'BLEND' ||
      (typeof bcf[3] === 'number' && bcf[3] < 0.95) ||
      /glass|windshield|window|lens|canopy|visor/.test(low);
    const isPaint = /paint|body|coat|livery|carpaint|chassis_ext/.test(low) && !isGlass;
    const isCarbon = /carbon|cf_|splitter|diffuser|wing/.test(low);
    const isBrake = /brake|rotor|disc|caliper/.test(low);
    const isAlloy = /rim|wheel|alloy|chrome|exhaust/.test(low);
    return {
      index,
      name,
      baseColorFactor: bcf,
      metallicFactor: pbr.metallicFactor ?? 0.5,
      roughnessFactor: pbr.roughnessFactor ?? 0.5,
      emissiveFactor: m.emissiveFactor ?? [0, 0, 0],
      isGlass,
      isPaint,
      isCarbon,
      isBrake,
      isAlloy,
      hasBaseColorTexture: Boolean(pbr.baseColorTexture),
      hasNormalTexture: Boolean(m.normalTexture),
      hasOrmTexture: Boolean(pbr.metallicRoughnessTexture),
    };
  });
  return { materials };
}

/**
 * On-demand `.ogmesh` v2 packer middleware:
 * Intercepts `/@ogmesh/<relPath>.ogmesh` and `/@ogmesh/<relPath>.manifest.json`, packs the source
 * `.glb` under `web/public/` via `pack-meshlets.mjs --v2` into gitignored `web/.cache/ogmesh/`,
 * and serves the cached binary with deduplicated concurrent packing.
 */
const ogmeshOnDemand: Plugin = {
  name: 'ogmesh-on-demand',
  configureServer(server) {
    attachOgMeshMiddleware(server.middlewares);
  },
  configurePreviewServer(server) {
    attachOgMeshMiddleware(server.middlewares);
  },
};

function attachOgMeshMiddleware(middlewares: { use: (route: string, fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void }): void {
  const inFlight = new Map<string, Promise<string>>();

  middlewares.use('/@ogmesh/', (req, res, next) => {
    const rawUrl = (req.url ?? '').split('?')[0];
    const cleanRel = decodeURIComponent(rawUrl).replace(/^\/+/, '');
    const isManifest = cleanRel.endsWith('.manifest.json');
    const isOgMesh = cleanRel.endsWith('.ogmesh');
    if (!isManifest && !isOgMesh) {
      next();
      return;
    }

    const baseRel = isManifest
      ? cleanRel.slice(0, -'.manifest.json'.length)
      : cleanRel.slice(0, -'.ogmesh'.length);
    const glbRel = baseRel.endsWith('.glb') ? baseRel : `${baseRel}.glb`;
    const srcGlb = path.resolve(PUBLIC_DIR, glbRel);

    // Strict path traversal guard: must remain inside web/public/
    if (!srcGlb.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(srcGlb)) {
      res.statusCode = 404;
      res.end(`GLB not found for /@ogmesh/${cleanRel}`);
      return;
    }

    if (isManifest) {
      try {
        const manifest = extractGlbMaterialManifest(srcGlb);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(JSON.stringify(manifest));
      } catch (err) {
        res.statusCode = 500;
        res.end(`Manifest extract failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    const outOgMesh = path.resolve(OGMESH_CACHE_DIR, `${baseRel}.ogmesh`);
    if (!outOgMesh.startsWith(OGMESH_CACHE_DIR + path.sep)) {
      res.statusCode = 400;
      res.end('Invalid cache path');
      return;
    }

    const ensurePacked = (): Promise<string> => {
      const existing = inFlight.get(outOgMesh);
      if (existing) return existing;

      const job = (async () => {
        const srcMtime = Math.max(fs.statSync(srcGlb).mtimeMs, fs.statSync(PACKER_SCRIPT).mtimeMs);
        if (fs.existsSync(outOgMesh) && fs.statSync(outOgMesh).mtimeMs >= srcMtime) {
          return outOgMesh;
        }
        fs.mkdirSync(path.dirname(outOgMesh), { recursive: true });
        const tmpOut = `${outOgMesh}.${process.pid}.${Date.now()}.tmp`;
        try {
          await execFileAsync(process.execPath, [PACKER_SCRIPT, '--v2', srcGlb, tmpOut], {
            maxBuffer: 16 * 1024 * 1024,
          });
          fs.renameSync(tmpOut, outOgMesh);
        } catch (err) {
          if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
          throw err;
        }
        return outOgMesh;
      })().finally(() => {
        inFlight.delete(outOgMesh);
      });

      inFlight.set(outOgMesh, job);
      return job;
    };

    void ensurePacked()
      .then((filePath) => {
        const data = fs.readFileSync(filePath);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', String(data.byteLength));
        res.setHeader('Cache-Control', 'no-cache');
        res.end(data);
      })
      .catch((err) => {
        console.error('[ogmesh-on-demand] pack failed:', srcGlb, err);
        res.statusCode = 500;
        res.end(`Pack failed: ${err instanceof Error ? err.message : String(err)}`);
      });
  });
}

// Dev only: the game POSTs its status line here every 2 s, printed in the dev-server log, so a
// session in any browser (including the user's own Chrome profile) can be checked from the terminal.
const telemetry: Plugin = {
  name: 'dev-telemetry',
  configureServer(server) {
    server.middlewares.use('/__telemetry', (req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 2000) req.destroy(); });
      req.on('end', () => {
        console.log(`[game] ${new Date().toLocaleTimeString()} ${body.replace(/[^\x20-\x7e]/g, ' ').slice(0, 300)}`);
        res.statusCode = 204;
        res.end();
      });
    });
  },
};

// Cross-origin isolation enables SharedArrayBuffer + Atomics for the ?physworker=1 physics worker.
// COEP `credentialless` isolates Chrome/Firefox without breaking cross-origin embeds (Car Meet Spotify/YouTube
// iframes), PeerJS signaling, or bearer-token cloud API fetches. Set DISABLE_COOP_COEP=1 to opt out.
const isolationHeaders = process.env.DISABLE_COOP_COEP === '1' ? undefined : {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

const isItchBuild = process.env.VITE_ITCH_BUILD === '1';

// When building for itch.io subpath hosting (`base: './'`), rewrite root-absolute public CSS URLs
// (`/fonts/...`, `/assets/...`) in emitted `assets/*.css` bundles to relative `../` paths.
const itchRelativeCss: Plugin = {
  name: 'itch-relative-css',
  generateBundle(_options, bundle) {
    if (!isItchBuild) return;
    for (const chunk of Object.values(bundle)) {
      if (chunk.type === 'asset' && chunk.fileName.endsWith('.css') && typeof chunk.source === 'string') {
        chunk.source = chunk.source
          .replace(/url\(\s*(['"]?)\/(fonts|assets)\//g, 'url($1../$2/');
      }
    }
  },
};

// public/data is a symlink to ../data; public/assets holds the car and city glTF files.
export default defineConfig({
  base: isItchBuild ? './' : '/',
  resolve: {
    alias: {
      '@open-grid/webgpu-renderer': path.resolve(__dirname, '../packages/webgpu-renderer/src/index.ts'),
    },
  },
  plugins: [telemetry, ogmeshOnDemand, itchRelativeCss],
  server: { fs: { allow: ['..'] }, host: '127.0.0.1', port: 5173, headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // Isolate Three.js into its own async chunk so ?engine=custom downloads 0 KB of Three.js
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three-vendor';
          if (id.includes('node_modules/@dimforge/rapier3d-compat')) return 'rapier-vendor';
          return undefined;
        },
      },
    },
  },
  optimizeDeps: { exclude: ['@dimforge/rapier3d-compat'] },
});
