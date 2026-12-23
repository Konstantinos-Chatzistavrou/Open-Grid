// The city pictures of the menus, taken in the game itself: web/public/ui/cities/<id>.webp (2560x1440) and
// <id>_s.webp (1280x720, for phones). The views are in tools/ui/plates.json: `at` and `look` are game metres
// (x east, y north), heights in metres above the ground there, `hour` of the game clock.
//
//   cd web && npx vite --port 5187 --strictPort          (the game must be served; another address: BASE=http://...)
//   node tools/ui/capture_city_plates.mjs [city ...]     all cities by default
//
//   VIEWS=other.json   another list of views, "paris#2" style names allowed (the part before # is the city)
//   OUT=folder         write there instead
//   DRAFT=1            1280x720 jpeg only, for finding a view
//   PNG=1              also <id>.png at 1920x1080 (the Unreal version's pictures)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const base = process.env.BASE ?? 'http://127.0.0.1:5187';
const out = process.env.OUT ?? path.join(here, '../../web/public/ui/cities');
const draft = process.env.DRAFT === '1', png = process.env.PNG === '1';
const views = JSON.parse(fs.readFileSync(process.env.VIEWS ?? path.join(here, 'plates.json'), 'utf8'));
const wanted = process.argv.slice(2);
const names = Object.keys(views).filter((k) => !wanted.length || wanted.includes(k) || wanted.includes(k.split('#')[0]));
const LIMIT = 350_000, LIMIT_SMALL = 120_000;
const port = Number(process.env.CDP_PORT ?? 9346);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-plates-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(out, { recursive: true });

const chrome = spawn(process.env.CHROME ?? 'google-chrome', [
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--mute-audio',
  '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--window-size=1280,800', '--headless=new', '--use-angle=vulkan', '--ignore-gpu-blocklist', 'about:blank',
], { stdio: 'ignore' });
let ws, seq = 0, failed = 0;
const pending = new Map();
const send = (method, params = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => pending.set(id, { res, rej })); };
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval error');
  return r.result.value;
};
const until = async (what, expr, ms) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(400)) if (await evaluate(expr).catch(() => false)) return;
  throw new Error(`waited ${ms / 1000} s for ${what}`);
};
const size = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
const picture = async (file, w, h, format, limit) => {
  let quality = format === 'webp' ? 84 : 88, data;
  const clip = { x: 0, y: 0, width: draft ? 1280 : 2560, height: draft ? 720 : 1440, scale: w / (draft ? 1280 : 2560) };
  do {
    data = Buffer.from((await send('Page.captureScreenshot', { format, clip, ...(format === 'png' ? {} : { quality }) })).data, 'base64');
    quality -= 6;
  } while (limit && data.length > limit && quality > 30);
  fs.writeFileSync(path.join(out, file), data);
  return `${file} ${Math.round(data.length / 1024)} KB`;
};

try {
  let target;
  for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ } }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); }
  };
  await send('Page.enable'); await send('Runtime.enable');
  let loaded = '';
  for (const name of names) {
    const v = views[name], city = name.split('#')[0];
    try {
      if (loaded !== city) {
        loaded = '';
        await size(1280, 720);
        await send('Page.navigate', { url: `${base}/?menu=1&touch=0&user=plates&city=${city}&quality=ultra&cap=0&near=700&nearkeep=900&far=4000&farkeep=4400&cops=0&weather=${v.weather ?? 'dry'}` });
        await sleep(1500);
        await until('the game', `!!window.__game && !document.getElementById('loading')`, 90_000);
        await evaluate(`(__game.menu().hooks.play('free'), 1)`);
        await until('the city', `__game.state === 'race' && !__game.menu().loader.shown`, 120_000);
        await send('Runtime.evaluate', { expression: `document.head.insertAdjacentHTML('beforeend', '<style>body > *:not(canvas):not(:has(canvas.webgl)):not(#app) { visibility: hidden !important }</style>')` });
        loaded = city;
      }
      await evaluate(`(() => {
        const g = __game, v = ${JSON.stringify(v)}, p = g.photoMode, T = g.THREE;
        const y = (x, n) => p.hooks.groundHeightAt(x, -n);
        if (!p.active) g.menu().hooks.photoMode();
        const from = new T.Vector3(v.at[0], y(...v.at) + (v.h ?? 2), -v.at[1]);
        p.focusPoint.set(v.at[0], y(...v.at), -v.at[1]);
        const aim = () => {
          from.y = y(...v.at) + (v.h ?? 2); p.focusPoint.y = from.y; p.camPos.copy(from);
          const d = new T.Vector3(v.look[0], y(...v.look) + (v.lookH ?? 10), -v.look[1]).sub(from).normalize();
          p.yaw = Math.atan2(-d.x, -d.z); p.pitch = Math.asin(d.y);
        };
        aim(); window.__aim = aim;
        p.state.fov = v.fov ?? 45; p.state.exposure = v.exposure ?? 1.15; p.state.dofAperture = 22;
        g.worldClock.setHour(v.hour); g.visual.root.visible = false;
        return 1;
      })()`);
      // the streamed tiles around the camera; the ground height is only known once they are there
      await sleep(3000);
      await until('the streets', `(() => { const s = __game.nyc?.streamer ?? __game.nyc; return !s?.pending || s.pending.size === 0; })()`, 60_000).catch((e) => console.log(name, e.message));
      if (!draft) await size(2560, 1440);
      await evaluate(`(__aim(), __game.worldClock.setHour(${v.hour}), __game.setScale(1), 1)`);
      await sleep(draft ? 1200 : 4000);
      const files = draft ? [await picture(`${name}.jpg`, 1280, 720, 'jpeg')]
        : [await picture(`${name}.webp`, 2560, 1440, 'webp', LIMIT), await picture(`${name}_s.webp`, 1280, 720, 'webp', LIMIT_SMALL), ...(png ? [await picture(`${name}.png`, 1920, 1080, 'png')] : [])];
      console.log(files.join(', '));
      if (!draft) await size(1280, 720);
    } catch (e) { failed++; loaded = ''; console.log(name, 'FAILED:', e.message.slice(0, 300)); }
  }
} finally { try { ws?.close(); } catch { /* gone */ } chrome.kill(); await sleep(500); fs.rmSync(profile, { recursive: true, force: true }); }
process.exit(failed ? 1 : 0);
