// A headless page with the browser game's own modules (vite) and no game in it: car_page_script.js builds the cars there and
// posts every piece back. No window opens; nothing is drawn.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), WEB = path.resolve(HERE, '..', '..', 'web');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/** @returns {{ run: (expression: string) => Promise<{ said: unknown, info: any, items: any[], data: Buffer }>, close: () => void }} */
export async function openCarPage() {
  const vp = await free(), cp = await free(), profile = fs.mkdtempSync(path.join(os.tmpdir(), 'og-page-')), base = `http://127.0.0.1:${vp}`;
  const vite = spawn(process.execPath, [path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(vp), '--strictPort', '--host', '127.0.0.1'], { cwd: WEB, stdio: 'ignore', detached: true });
  const chrome = spawn(process.env.CHROME ?? 'google-chrome', [`--remote-debugging-port=${cp}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--headless=new', '--disable-gpu', '--mute-audio', 'about:blank'], { stdio: 'ignore', detached: true });
  let got = null; const sink = http.createServer((q, r) => {
    r.setHeader('access-control-allow-origin', '*'); r.setHeader('cross-origin-resource-policy', 'cross-origin'); if (q.method !== 'POST') { r.end(); return; }
    const parts = []; q.on('data', (d) => parts.push(d)); q.on('end', () => { got = Buffer.concat(parts); r.end('ok'); });
  }); await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  let open = true; const close = () => { if (!open) return; open = false; for (const p of [chrome, vite]) { try { process.kill(-p.pid); } catch { /* already gone */ } } sink.close(); setTimeout(() => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }), 300); };
  process.on('exit', close); for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { close(); process.exit(130); });
  let page = null; for (let i = 0; i < 160 && !page; i++) { await sleep(200); try { await fetch(`${base}/assets/kit/models/manifest.json`); page = (await (await fetch(`http://127.0.0.1:${cp}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ } }
  if (!page) { close(); throw new Error('the page did not open: is Chrome installed (CHROME=/path/to/chrome) and `npm install` done in web/?'); }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let n = 0; const wait = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (process.env.OG_DEBUG && d.method === 'Runtime.consoleAPICalled') console.log('[page]', d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400)); wait.get(d.id)?.(d); wait.delete(d.id); };
  const send = (method, params = {}) => { const id = ++n; ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => wait.set(id, r)); };
  const evaluate = async (expression) => { const r = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result; if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate', { url: `${base}/assets/kit/models/manifest.json?merge=0` }); await sleep(500);   // any file of the site: same origin, no game
  await evaluate(`globalThis.OG_SINK = 'http://127.0.0.1:${sink.address().port}/'; globalThis.OG_MODEL = (m) => '/' + m.replace(/^res:\\/\\//, ''); 0`);
  await evaluate(`${fs.readFileSync(path.join(HERE, 'car_page_script.js'), 'utf8')}\nogCar.then(() => 1)`);
  return { close, async run(expression) { got = null; const said = await evaluate(expression); if (!got) return { said, info: null, items: [], data: Buffer.alloc(0) }; const h = got.readUInt32LE(0), { info, items } = JSON.parse(got.subarray(4, 4 + h).toString('utf8')); return { said, info, items, data: got.subarray(4 + h) }; } };
}
