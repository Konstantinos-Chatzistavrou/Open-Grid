#!/usr/bin/env node
/**
 * Open-Grid Stage 1 Repeatable Fixed-Camera Visual & Telemetry Benchmark Harness
 * (`scripts/benchmark-shots.mjs`)
 *
 * Captures deterministic golden PNGs and GPU/scene telemetry (frame time median/p95,
 * FPS estimate, draw calls, triangles, texture count, KTX2 ratio, VRAM MB, backend,
 * active preset & render scale) across 4 canonical fixed scenes:
 *   - garage         (showroom car at fixed orbit)
 *   - race_day       (NYC Midtown, fixed 13:30 dry daylight)
 *   - race_night_wet (NYC Midtown, fixed 22:30 wet rain & neon)
 *   - replay         (Crete Imbros Pass, fixed 18:12 golden-hour trackside view)
 *
 * Usage:
 *   # Start dev server first: cd web && npm run dev -- --host 127.0.0.1 --port 5173
 *   flock /tmp/racing-gpu.lock node scripts/benchmark-shots.mjs --out shots/baseline --label baseline --quality ultra
 *   flock /tmp/racing-gpu.lock node scripts/benchmark-shots.mjs --out shots/webgl2 --label webgl2 --webgl --scenes garage,race_day
 *   node scripts/benchmark-shots.mjs --compare shots/baseline shots/after
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const SCENES = {
  garage: {
    id: 'garage',
    kind: 'garage',
    city: 'nyc',
    car: 'vela_gt',
    weather: 'dry',
    hour: 22.5,
    timeOverride: null,
    orbit: { az: 0.80, el: 0.15, dist: 5.4 },
    settleMs: 4500,
    description: 'Garage showroom fixed 3/4 hero framing',
  },
  race_day: {
    id: 'race_day',
    kind: 'street',
    city: 'nyc',
    car: 'vela_gt',
    weather: 'dry',
    hour: 13.5,
    timeOverride: 'day',
    settleMs: 9000,
    description: 'NYC Midtown clear midday dry asphalt & skyline',
  },
  race_night_wet: {
    id: 'race_night_wet',
    kind: 'street',
    city: 'nyc',
    car: 'vela_gt',
    weather: 'rain',
    hour: 22.5,
    timeOverride: 'night',
    settleMs: 9000,
    description: 'NYC Midtown wet rain street with neon & reflections',
  },
  replay: {
    id: 'replay',
    kind: 'replay',
    city: 'crete',
    car: 'falcorn_9r_rs',
    weather: 'dry',
    hour: 18.2,
    timeOverride: 'golden',
    replayOffset: { dx: 5.8, dy: 1.65, dz: 6.2 },
    settleMs: 9000,
    description: 'Crete Imbros Pass golden-hour fixed trackside replay view',
  },
};

function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.BASE ?? 'http://127.0.0.1:5173',
    outDir: 'benchmark_out',
    label: 'run',
    quality: 'ultra',
    webgl: false,
    carOverride: null,
    extra: '',
    scenes: Object.keys(SCENES),
    width: 1600,
    height: 900,
    sampleFrames: 45,
    compare: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') opts.baseUrl = argv[++i];
    else if (a === '--out') opts.outDir = argv[++i];
    else if (a === '--label') opts.label = argv[++i];
    else if (a === '--quality') opts.quality = argv[++i];
    else if (a === '--webgl') opts.webgl = true;
    else if (a === '--car') opts.carOverride = argv[++i];
    else if (a === '--extra') opts.extra = argv[++i];
    else if (a === '--scenes') opts.scenes = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--width') opts.width = Number(argv[++i]);
    else if (a === '--height') opts.height = Number(argv[++i]);
    else if (a === '--frames') opts.sampleFrames = Number(argv[++i]);
    else if (a === '--compare') opts.compare = [argv[++i], argv[++i]];
    else if (a === '-h' || a === '--help') {
      console.log(`Usage: node scripts/benchmark-shots.mjs [--out dir] [--label name] [--quality max|ultra|high|medium|low] [--webgl] [--scenes ${Object.keys(SCENES).join(',')}] [--extra "k=v"] [--compare beforeDir afterDir]`);
      process.exit(0);
    }
  }
  return opts;
}

async function loadChromium() {
  const candidates = [
    path.join(ROOT, 'web/node_modules/playwright/index.mjs'),
    path.join(ROOT, 'web/node_modules/playwright/index.js'),
    path.join(ROOT, 'tools/assets/node_modules/playwright-core/index.mjs'),
    path.join(ROOT, 'tools/assets/node_modules/playwright-core/index.js'),
  ];
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    try {
      if (c.endsWith('.mjs')) {
        const mod = await import(pathToFileURL(c).href);
        if (mod.chromium) return mod.chromium;
      } else {
        const req = createRequire(import.meta.url);
        const mod = req(c);
        if (mod.chromium) return mod.chromium;
      }
    } catch {
      /* try next */
    }
  }
  throw new Error('Playwright not found in web/node_modules/playwright or tools/assets/node_modules/playwright-core');
}

function compareRuns(dirA, dirB) {
  const loadSummary = (d) => {
    const p = path.join(path.resolve(d), 'telemetry.json');
    if (!fs.existsSync(p)) throw new Error(`Missing telemetry.json in ${d}`);
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  };
  const a = loadSummary(dirA);
  const b = loadSummary(dirB);
  const byId = (arr) => new Map(arr.map((x) => [x.scene, x]));
  const mapA = byId(a.scenes ?? []);
  const mapB = byId(b.scenes ?? []);
  const ids = [...new Set([...mapA.keys(), ...mapB.keys()])];

  console.log(`| Scene | Frame ms (med / p95) | Draw Calls | Triangles | Texture VRAM | Backend / Preset |`);
  console.log(`|---|---:|---:|---:|---:|---|`);
  for (const id of ids) {
    const x = mapA.get(id);
    const y = mapB.get(id);
    const fmt = (u, v, unit = '') => (u !== undefined && v !== undefined ? `${u}${unit} -> ${v}${unit}` : `${u ?? v ?? 'n/a'}${unit}`);
    const msA = x ? `${x.frameMsMedian}/${x.frameMsP95}` : 'n/a';
    const msB = y ? `${y.frameMsMedian}/${y.frameMsP95}` : 'n/a';
    console.log(
      `| ${id} | ${msA} -> ${msB} ms | ${fmt(x?.calls, y?.calls)} | ${fmt(x?.triangles, y?.triangles)} | ${fmt(x?.textureMB, y?.textureMB, ' MB')} | ${x?.backend ?? '?'}/${x?.preset ?? '?'} -> ${y?.backend ?? '?'}/${y?.preset ?? '?'} |`,
    );
  }
}

async function sampleTelemetry(page, sampleFrames) {
  return await page.evaluate(async (nFrames) => {
    const intervals = [];
    let last = performance.now();
    for (let i = 0; i < nFrames; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      intervals.push(now - last);
      last = now;
    }
    intervals.sort((a, b) => a - b);
    const med = intervals[Math.floor(intervals.length * 0.5)] ?? 0;
    const p95 = intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))] ?? 0;
    const g = window.__game;
    const st = g?.stats ? g.stats() : {};
    const tx = g?.texStats ? g.texStats() : {};
    const isWebGPU = Boolean(g?.renderer?.backend?.isWebGPUBackend);
    return {
      frameMsMedian: Number(med.toFixed(2)),
      frameMsP95: Number(p95.toFixed(2)),
      fpsEst: med > 0 ? Number((1000 / med).toFixed(1)) : 0,
      calls: st.calls ?? 0,
      triangles: st.triangles ?? 0,
      textures: tx.textures ?? st.textures ?? 0,
      compressedTextures: tx.compressed ?? 0,
      noMips: tx.noMips ?? st.noMips ?? 0,
      textureMB: st.textureMB ?? Math.round((tx.bytes ?? 0) / 1048576),
      textureBytes: tx.bytes ?? st.bytes ?? 0,
      backend: isWebGPU ? 'webgpu' : 'webgl2',
      preset: g?.post?.preset ?? 'unknown',
      renderScale: Number((g?.post?.scale ?? 1).toFixed(3)),
      hour: g?.worldClock?.hour !== undefined ? Number(g.worldClock.hour.toFixed(2)) : null,
      weather: g?.worldClock?.weather ?? null,
    };
  }, sampleFrames);
}

async function captureScene(browser, opts, spec) {
  const car = opts.carOverride ?? spec.car;
  const queryParts = [
    `menu=${spec.kind === 'garage' ? 1 : 0}`,
    'touch=0',
    'cap=0',
    'traffic=0',
    'people=0',
    'user=bench_test',
    `car=${car}`,
    `city=${spec.city}`,
    `weather=${spec.weather}`,
    opts.webgl ? 'webgl=1' : `quality=${opts.quality}`,
    spec.timeOverride ? `time=${spec.timeOverride}` : '',
    opts.extra,
  ].filter(Boolean);

  const url = `${opts.baseUrl.replace(/\/$/, '')}/?${queryParts.join('&')}`;
  const ctx = await browser.newContext({ viewport: { width: opts.width, height: opts.height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 300)));

  try {
    await page.goto(url, { waitUntil: 'load', timeout: 180000 });
    await page.waitForFunction(
      () => Boolean(window.__game && window.__game.state && window.__game.state !== 'boot'),
      null,
      { timeout: 240000, polling: 500 },
    );

    if (spec.kind === 'garage') {
      await page.evaluate(async (orbit) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const g = window.__game;
        if (document.querySelector('[data-act=uname-save]')) {
          const inp = document.querySelector('#menu input');
          if (inp) {
            inp.focus();
            inp.value = 'bench_test';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          await wait(200);
          document.querySelector('[data-act=uname-save]')?.click();
          await wait(1200);
        }
        for (let i = 0; i < 90 && g.menu?.().tuning; i++) await wait(500);
        if (g.menu?.().screen !== 'garage') {
          document.querySelector('[data-act=garage-open]')?.click();
          await wait(2500);
        }
        const menuEl = document.getElementById('menu');
        if (menuEl) menuEl.style.visibility = 'hidden';
        if (g.orbit) {
          g.orbit.az = orbit.az;
          g.orbit.el = orbit.el;
          g.orbit.dist = orbit.dist;
          g.orbit.holdUntil = performance.now() + 180000;
        }
      }, spec.orbit);
    } else {
      await page.evaluate((s) => {
        const g = window.__game;
        if (g.input) g.input.hold = true;
        if (g.worldClock) {
          g.worldClock.dynamic = false;
          if (typeof g.worldClock.setHour === 'function') g.worldClock.setHour(s.hour);
          if (typeof g.worldClock.setWeather === 'function') g.worldClock.setWeather(s.weather);
        }
        // Hide HUD overlays for clean visual regression PNGs
        for (const id of ['hud', 'perf', 'radio-toast', 'menu']) {
          const el = document.getElementById(id);
          if (el) el.style.visibility = 'hidden';
        }
      }, spec);
    }

    await sleep(spec.settleMs);

    if (spec.kind === 'replay' && spec.replayOffset) {
      await page.evaluate((off) => {
        const g = window.__game;
        if (g?.camera && g?.visual?.root) {
          const p = g.visual.root.position;
          g.camera.position.set(p.x + off.dx, p.y + off.dy, p.z + off.dz);
          g.camera.lookAt(p.x, p.y + 0.65, p.z);
          g.camera.updateMatrixWorld(true);
        }
      }, spec.replayOffset);
      await sleep(600);
    }

    const metrics = await sampleTelemetry(page, opts.sampleFrames);
    const pngName = `${opts.label}_${spec.id}.png`;
    const pngPath = path.join(path.resolve(opts.outDir), pngName);
    await page.screenshot({ path: pngPath });

    return {
      scene: spec.id,
      description: spec.description,
      city: spec.city,
      car,
      screenshot: pngName,
      url,
      pageErrors,
      ...metrics,
    };
  } finally {
    await ctx.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.compare) {
    compareRuns(opts.compare[0], opts.compare[1]);
    return;
  }

  const unknown = opts.scenes.filter((s) => !(s in SCENES));
  if (unknown.length) {
    console.error(`Unknown scene(s): ${unknown.join(', ')}. Valid: ${Object.keys(SCENES).join(', ')}`);
    process.exit(1);
  }

  fs.mkdirSync(path.resolve(opts.outDir), { recursive: true });
  const chromium = await loadChromium();
  const executablePath = process.env.CHROME ?? (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
  const launchArgs = [
    '--ignore-gpu-blocklist',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    ...(opts.webgl
      ? ['--use-gl=angle', '--use-angle=swiftshader-webgl']
      : ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan']),
  ];

  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: launchArgs,
  });

  const results = [];
  try {
    console.log(`=== Open-Grid Benchmark Harness (label=${opts.label}, quality=${opts.webgl ? 'webgl2' : opts.quality}) ===`);
    for (const sceneId of opts.scenes) {
      const spec = SCENES[sceneId];
      console.log(`Capturing [${sceneId}] (${spec.description})...`);
      const res = await captureScene(browser, opts, spec);
      console.log(
        `  -> ${res.screenshot}: ${res.fpsEst} fps (${res.frameMsMedian}/${res.frameMsP95} ms), `
        + `${res.calls} calls, ${res.triangles} tris, ${res.textureMB} MB VRAM (${res.compressedTextures}/${res.textures} KTX2), `
        + `${res.backend}/${res.preset} @ scale=${res.renderScale}`
        + (res.pageErrors.length ? ` [${res.pageErrors.length} pageError(s)]` : ''),
      );
      results.push(res);
    }
  } finally {
    await browser.close();
  }

  const telemetry = {
    generatedAt: new Date().toISOString(),
    label: opts.label,
    requestedQuality: opts.webgl ? 'webgl2' : opts.quality,
    viewport: { width: opts.width, height: opts.height },
    scenes: results,
  };
  const outJson = path.join(path.resolve(opts.outDir), 'telemetry.json');
  fs.writeFileSync(outJson, JSON.stringify(telemetry, null, 2) + '\n');
  console.log(`\nTelemetry written to ${outJson}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
