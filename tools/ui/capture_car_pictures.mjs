// Pictures of every catalogue car in our own garage, for the menus (web/public/ui/cars/<id>.webp and <id>_s.webp).
//
//   cd web && node tools/cdp.mjs start "http://127.0.0.1:5187/?menu=1&touch=0&quality=ultra&user=drive_test" 1920x1080
//   node ../tools/ui/capture_car_pictures.mjs [car ids]
//
// The view is the one of the live home page, so the page can change from the picture to the live car without a jump.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, sleep } from '../../web/tools/ui_screens.mjs';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web/public/ui/cars');
fs.mkdirSync(out, { recursive: true });
const c = await connect();
await c.size('1920x1080');
await c.evaluate(`__game.menu().show('garage')`);
for (let i = 0; i < 60 && !(await c.evaluate('!!__game.garage && !__game.menu().loader.shown')); i++) await sleep(500);
await c.evaluate(`(() => { const m = __game.menu(); window.__was = m.sel.car; m.show('title'); document.getElementById('menu').style.opacity = 0; })()`);
const ids = process.argv.length > 2 ? process.argv.slice(2) : await c.evaluate('__game.menu().cars.map((x) => x.id)');
for (const id of ids) {
  await c.evaluate(`(async () => { const m = __game.menu(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
    m.sel.car = ${JSON.stringify(id)}; m.hooks.preview(); await wait(600); while (m.loader.shown) await wait(200); await wait(900); m.show('garage'); m.show('title'); await wait(1200); })()`);
  const png = (await c.send('Page.captureScreenshot', { format: 'png' })).data, kb = [];
  for (const [name, w, h, max] of [[id, 1920, 1080, 220], [`${id}_s`, 960, 540, 60]]) {
    const data = await c.evaluate(`(async () => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,${png}')).blob()), k = new OffscreenCanvas(${w}, ${h});
      const g = k.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, ${w}, ${h});
      let b; for (let q = 0.86; q > 0.4; q -= 0.06) { b = await k.convertToBlob({ type: 'image/webp', quality: q }); if (b.size < ${max} * 1024) break; }
      let s = ''; for (const x of new Uint8Array(await b.arrayBuffer())) s += String.fromCharCode(x); return btoa(s); })()`);
    fs.writeFileSync(path.join(out, `${name}.webp`), Buffer.from(data, 'base64'));
    kb.push(Math.round(data.length * 0.75 / 1024));
  }
  console.log(id, kb.join(' / '), 'KB');
}
await c.evaluate(`(() => { const m = __game.menu(); m.sel.car = window.__was; m.hooks.preview(); document.getElementById('menu').style.opacity = ''; m.show('title'); })()`);
c.close();
