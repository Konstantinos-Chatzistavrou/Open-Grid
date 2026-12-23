// Every screen of the menu at any window size, for pictures and for the layout test. It talks to the browser that
// `node tools/cdp.mjs start "<url>?menu=1&touch=1&user=drive_test" 1920x1080` left running (port CDP_PORT, default 9344).
//
//   node tools/ui_screens.mjs shots <folder> [sizes] [screens]     e.g.  shots /tmp/out phone home,cities
//
// sizes: names from SIZES (or "phone", "desktop", "all"); screens: names from SCREENS (default: all of them).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** name: [width, height, device pixels per css pixel, touch] */
export const SIZES = {
  '844x390': [844, 390, 2, true], '932x430': [932, 430, 2, true], '740x360': [740, 360, 2, true], '667x375': [667, 375, 2, true],
  '390x844': [390, 844, 2, true], '360x800': [360, 800, 2, true], '1024x768': [1024, 768, 2, true],
  '1920x1080': [1920, 1080, 1, false], '1280x720': [1280, 720, 1, false], '2560x1080': [2560, 1080, 1, false],
};
export const GROUPS = { phone: Object.keys(SIZES).filter((k) => SIZES[k][3]), desktop: Object.keys(SIZES).filter((k) => !SIZES[k][3]), all: Object.keys(SIZES) };

const RESULT = `{ total: 254.318, best: 82.914, laps: [86.204, 82.914, 85.2], laps_target: 3, routeLength: 4200, online: false, earned: 1450, damagePct: 14, repairBillXp: 120, insured: true,
  standings: [['Vasquez', 251.9, 82.1], ['drive_test', 254.318, 82.914], ['Konstantinopoulos_99', 258.44, 84.02], ['Moreau', 260.1, 84.6], ['Tanaka', -1, 85.9], ['Okafor', -1, 0]].map(([name, fin, best], i) => ({ name, you: i === 1, fin, d: 12600 - i * 90, best, ai: true, dnf: i === 5, why: i === 5 ? 'wrecked' : '' })) }`;
const PARTY = (host) => `{ code: 'K7QXM', link: 'https://open-grid.racing/?party=K7QXM', selfId: 'a', isHost: ${host}, phase: 'lobby', mode: 'race', laps: 3, realism: true, copMode: true, maxMembers: 8, liveGarage: null, members: [
  { id: 'a', name: 'drive_test', host: ${host}, ready: true, car: m.sel.car, skin: m.sel.skin, paint: 0xc0160f, city: m.hooks.cities().current },
  { id: 'b', name: 'Konstantinopoulos_99', host: ${!host}, ready: true, car: m.cars[2].id, skin: m.sel.skin, paint: 0x1d4ed8, city: m.hooks.cities().current },
  { id: 'c', name: 'Moreau', host: false, ready: false, car: m.cars[5].id, skin: m.sel.skin, paint: 0xe6c619, city: m.hooks.cities().current }] }`;

/** name: page code with `m` = the Menu; may return a promise */
export const SCREENS = {
  home: `m.show('title')`,
  cities: `m.show('title'); m.openCities('title')`,
  race: `m.show('modes')`,
  garage: `m.garagePillar = 'style'; m.garageTab = 'paint'; m.show('garage')`,
  garage_cars: `m.garagePillar = 'rides'; m.show('garage')`,
  garage_tune: `m.garagePillar = 'perf'; m.garageTab = 'perf'; m.show('garage')`,
  garage_service: `m.garagePillar = 'perf'; m.garageTab = 'care'; m.show('garage')`,
  garage_cabin: `m.garagePillar = 'cabin'; m.garageTab = 'i-wheel'; m.show('garage')`,
  market: `m.shopTab = 'market'; m.show('shop')`,
  market_lots: `m.shopTab = 'lots'; m.show('shop')`,
  market_sell: `m.shopTab = 'sell'; m.show('shop')`,
  multiplayer: `m.lobbyTab = 'splits'; m.show('lobby')`,
  party: `m.party = ${PARTY(true)}; m.show('lobby')`,
  profile: `m.show('profile')`,
  settings: `m.settingsFrom = 'title'; m.show('settings')`,
  controls: `m.controlsFrom = 'title'; m.show('controls')`,
  pause: `m.show('pause')`,
  results: `m.showResults(${RESULT})`,
  welcome: `m.show('welcome')`,
  pickname: `Object.defineProperty(m.identity, 'needsPick', { get: () => true, configurable: true }); m.show('title')`,
  loading: `m.show('title'); m.loader.show('Loading the streets', '', 62)`,
};
const CLEAN = `delete m.identity.needsPick; m.party = null; m.loader.hold = false; m.loader.hide();`;

export async function connect(port = Number(process.env.CDP_PORT ?? 9344)) {
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  if (!target) throw new Error(`no page on port ${port}: run "node tools/cdp.mjs start" first`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const pending = new Map(), errors = [];
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text).slice(0, 400));
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); }
  };
  const send = (method, params = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => pending.set(id, { res, rej })); };
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval error');
    return r.result.value;
  };
  await send('Runtime.enable');
  const size = async (name) => {
    const [width, height, deviceScaleFactor, touch] = SIZES[name] ?? name.split('x').map(Number).concat([1, false]);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: touch, screenOrientation: width > height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } });
    await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
    await sleep(250);
  };
  const shot = async (file) => { const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); };
  /** opens a screen and waits until it stands still (the garage loads its room once) */
  const open = async (name) => {
    await evaluate(`(async () => { const m = __game.menu(); ${CLEAN} await (async () => { ${SCREENS[name]}; })(); })()`);
    await sleep(400);
    if (name !== 'loading') for (let i = 0; i < 120 && await evaluate(`__game.menu().loader.shown`); i++) await sleep(500);
    await sleep(name.startsWith('garage') ? 1200 : 500);
  };
  return { ws, send, evaluate, size, shot, open, errors, close: () => ws.close() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, out, sizes = 'all', screens = ''] = process.argv.slice(2);
  if (cmd !== 'shots' || !out) { console.log('node tools/ui_screens.mjs shots <folder> [sizes] [screens]'); process.exit(1); }
  const c = await connect();
  for (const s of GROUPS[sizes] ?? sizes.split(',')) {
    await c.size(s);
    for (const n of screens ? screens.split(',') : Object.keys(SCREENS)) {
      try { await c.open(n); await c.shot(path.join(out, `${s}_${n}.jpg`)); } catch (e) { console.log(s, n, 'FAILED', e.message.slice(0, 200)); }
    }
    console.log(s, 'done');
  }
  if (c.errors.length) console.log('page errors:', [...new Set(c.errors)].join('\n'));
  c.close();
}
