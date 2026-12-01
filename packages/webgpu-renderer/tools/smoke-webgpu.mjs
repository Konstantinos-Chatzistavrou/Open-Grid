#!/usr/bin/env node
/**
 * smoke-webgpu.mjs — Headless Chrome WebGPU runtime verification for @open-grid/webgpu-renderer.
 *
 * Serves `dist/` over loopback HTTP, launches headless Chrome with Vulkan/WebGPU, verifies:
 *   - zero WGSL compilation errors, zero WebGPU validation errors, zero console/page errors
 *   - GPU compute frustum + normal-cone + Hi-Z culling runs and populates indirect draw stats
 *   - switching presets (high -> low -> ultra) and time-of-day (night -> dusk -> day) stays error-free
 *   - optionally captures a PNG screenshot (`--shot /tmp/ogmesh-test/render.png`)
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.join(pkgRoot, 'dist');

const shotIdx = process.argv.indexOf('--shot');
const shotPath = shotIdx >= 0 ? process.argv[shotIdx + 1] : null;
const debugShotIdx = process.argv.indexOf('--shot-debug');
const debugShotPath = debugShotIdx >= 0 ? process.argv[debugShotIdx + 1] : null;
const meshIdx = process.argv.indexOf('--mesh');
const meshPath = meshIdx >= 0 ? path.resolve(process.argv[meshIdx + 1]) : null;
const resIdx = process.argv.indexOf('--res');
const resStr = resIdx >= 0 ? process.argv[resIdx + 1] : '1280x720';
const [vpWidth, vpHeight] = resStr.split('x').map((n) => Math.max(320, parseInt(n, 10) || 720));
const presetArgIdx = process.argv.indexOf('--preset');
const startPreset = presetArgIdx >= 0 ? process.argv[presetArgIdx + 1] : 'high';
const todArgIdx = process.argv.indexOf('--tod');
const startTod = todArgIdx >= 0 ? process.argv[todArgIdx + 1] : 'night';
const camArgIdx = process.argv.indexOf('--cam');
const startCam = camArgIdx >= 0 ? process.argv[camArgIdx + 1] : null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ogmesh': 'application/octet-stream',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      if (cleanUrl === '/__test.ogmesh' && meshPath && fs.existsSync(meshPath)) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        fs.createReadStream(meshPath).pipe(res);
        return;
      }
      const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
      const full = path.join(distDir, rel);
      if (!full.startsWith(distDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(full);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function connectCdp(cdpPort, errors) {
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = list.find((t) => t.type === 'page');
    } catch {
      // Chrome not ready yet
    }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('Timed out connecting to headless Chrome CDP');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      const text = msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text;
      errors.push(`Page exception: ${text}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      errors.push(`Console error: ${text}`);
    }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.rej(new Error(msg.error.message));
      else p.res(msg.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
    }
    return r.result.value;
  };
  return { ws, send, evaluate };
}

async function main() {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/ not built; run `npm run build` first');
  }

  const { server, port } = await startStaticServer();
  const cdpPort = 9355 + Math.floor(Math.random() * 400);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-webgpu-smoke-'));
  const errors = [];

  const chrome = spawn(
    'google-chrome',
    [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--headless=new',
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--use-angle=vulkan',
      '--ignore-gpu-blocklist',
      `--window-size=${vpWidth},${vpHeight}`,
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      'about:blank',
    ],
    { stdio: 'ignore', detached: true },
  );

  let cdp = null;
  try {
    cdp = await connectCdp(cdpPort, errors);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vpWidth,
      height: vpHeight,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const meshQuery = meshPath ? '&mesh=/__test.ogmesh' : '';
    const url = `http://127.0.0.1:${port}/?preset=${startPreset}&tod=${startTod}${meshQuery}`;
    await cdp.send('Page.navigate', { url });

    // Wait for renderer hook to initialize and produce GPU readback stats
    let stats = null;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      const ready = await cdp.evaluate(`Boolean(window.__ogRenderer)`);
      if (!ready) continue;
      stats = await cdp.evaluate(`window.__ogRenderer.getStats()`);
      if (stats?.profiler?.visibleMeshlets !== null && stats?.profiler?.visibleMeshlets > 0) break;
    }

    if (!stats || stats.profiler.visibleMeshlets === null) {
      const hud = await cdp.evaluate(`document.getElementById('hud')?.textContent || ''`);
      throw new Error(`Renderer never produced GPU readback stats. HUD:\n${hud}\nErrors:\n${errors.join('\n')}`);
    }

    if (startCam) {
      await cdp.evaluate(`window.__ogRenderer.setCameraMode('${startCam}')`);
      await sleep(300);
    }
    // Let Hi-Z settle for a few frames
    await sleep(600);
    const highStats = await cdp.evaluate(`window.__ogRenderer.getStats()`);
    const hudText = await cdp.evaluate(`document.getElementById('hud')?.textContent || ''`);
    const gpuErr1 = await cdp.evaluate(`window.__ogRenderer.getLastError()`);
    if (gpuErr1) errors.push(`WebGPU error (high/night): ${gpuErr1}`);

    console.log('=== HUD (high / night) ===');
    console.log(hudText);

    if (shotPath) {
      fs.mkdirSync(path.dirname(shotPath), { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
      console.log(`Saved screenshot: ${shotPath}`);
    }

    if (debugShotPath) {
      await cdp.evaluate(`window.__ogRenderer.setDebugMeshlets(true)`);
      await sleep(400);
      fs.mkdirSync(path.dirname(debugShotPath), { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(debugShotPath, Buffer.from(shot.data, 'base64'));
      console.log(`Saved meshlet debug screenshot: ${debugShotPath}`);
      await cdp.evaluate(`window.__ogRenderer.setDebugMeshlets(false)`);
    }

    // Test preset switching + time of day switching + Hi-Z toggle
    for (const [preset, tod] of [
      ['low', 'dusk'],
      ['ultra', 'day'],
      ['cinematic', 'night'],
    ]) {
      await cdp.evaluate(`window.__ogRenderer.setPreset('${preset}'); window.__ogRenderer.setTimeOfDay('${tod}');`);
      await sleep(500);
      const err = await cdp.evaluate(`window.__ogRenderer.getLastError()`);
      if (err) errors.push(`WebGPU error (${preset}/${tod}): ${err}`);
    }

    // Compare visible meshlets with Hi-Z OFF vs ON
    await cdp.evaluate(`window.__ogRenderer.setPreset('high'); window.__ogRenderer.setHiZ(false);`);
    await sleep(400);
    const noHiz = await cdp.evaluate(`window.__ogRenderer.getStats()`);
    await cdp.evaluate(`window.__ogRenderer.setHiZ(true);`);
    await sleep(500);
    const withHiz = await cdp.evaluate(`window.__ogRenderer.getStats()`);

    console.log('\n=== Telemetry summary ===');
    console.log(
      `High/Night: visible ${highStats.profiler.visibleMeshlets}/${highStats.totalWorkItems} ` +
        `(frustum ${highStats.profiler.frustumCulled}, cone ${highStats.profiler.coneCulled}, hiz ${highStats.profiler.hizCulled}), ` +
        `tris ${highStats.profiler.visibleTris}, CPU ${highStats.cpuSubmitMs?.toFixed(2)} ms`,
    );
    console.log(
      `Hi-Z check: OFF=${noHiz.profiler.visibleMeshlets} (hizCulled=${noHiz.profiler.hizCulled}) ` +
        `-> ON=${withHiz.profiler.visibleMeshlets} (hizCulled=${withHiz.profiler.hizCulled})`,
    );

    if (highStats.profiler.visibleMeshlets <= 0 || highStats.profiler.visibleMeshlets >= highStats.totalWorkItems) {
      throw new Error(`Unexpected visible meshlets count: ${highStats.profiler.visibleMeshlets} / ${highStats.totalWorkItems}`);
    }
    if (errors.length > 0) {
      throw new Error(`Runtime errors detected:\n${errors.join('\n')}`);
    }
    console.log('\nPASS — Headless Chrome WebGPU runtime verification clean (0 errors).');
  } finally {
    if (cdp) {
      try {
        cdp.ws.close();
      } catch {
        // ignore
      }
    }
    try {
      process.kill(-chrome.pid, 'SIGKILL');
    } catch {
      try {
        chrome.kill('SIGKILL');
      } catch {
        // already exited
      }
    }
    server.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAIL:', err.message || err);
  process.exit(1);
});
