// Opens every menu screen at phone, tablet and desktop sizes and fails on what makes a screen look broken: sideways
// overflow, text cut off or lying on other text, touch targets under 44 px, controls outside the window.
// Switches are left out: their touch zone is an invisible edge around the drawn part.
//
//   node tools/cdp.mjs start "http://127.0.0.1:5187/?menu=1&touch=1&user=drive_test" 1920x1080
//   node tools/test_ui_layout.mjs [sizes] [screens]
import { GROUPS, SCREENS, connect } from './ui_screens.mjs';

const [sizes = 'all', screens = ''] = process.argv.slice(2);
const CHECK = `(() => {
  const menu = document.getElementById('menu'), out = [], W = innerWidth, H = innerHeight, coarse = matchMedia('(pointer: coarse)').matches;
  const say = (kind, el, more = '') => out.push(kind + ': ' + (el.className || el.tagName) + ' "' + (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30) + '" ' + more);
  /** the part of an element its scrolling parents let through */
  const seen = (el) => { const r = el.getBoundingClientRect(); let l = r.left, t = r.top, x = r.right, b = r.bottom;
    for (let p = el.parentElement; p && p !== menu; p = p.parentElement) { const s = getComputedStyle(p); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const q = p.getBoundingClientRect(); l = Math.max(l, q.left); t = Math.max(t, q.top); x = Math.min(x, q.right); b = Math.min(b, q.bottom); } }
    return { l, t, x, b, w: x - l, h: b - t, full: r }; };
  const vis = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  for (const el of menu.querySelectorAll('.scr, .scr-body, [data-scroll]:not(.strip, .g-parts)')) if (vis(el) && el.scrollWidth > el.clientWidth + 2) say('sideways', el, el.scrollWidth + ' > ' + el.clientWidth);
  const inStrip = (el) => el.closest('.strip, .g-parts, .tabs, .g-sort, .city-list');
  for (const el of menu.querySelectorAll('button, a, input:not([type=color]), h1, h2, h3, p, small, b')) {
    if (!vis(el)) continue;
    const r = seen(el); if (r.w < 2 || r.h < 2) continue;
    if (r.l < -1 || r.x > W + 1 || r.t < -1 || r.b > H + 1) say('outside', el, [r.l, r.t, r.x, r.b].map(Math.round).join());
    if (el.matches('button, a, input') && coarse && !el.matches('.city-name, .toggle') && (r.full.height < 44 || r.full.width < 40)) say('small target', el, Math.round(r.full.width) + 'x' + Math.round(r.full.height));
    if (!inStrip(el) && !el.matches('input, .toggle') && getComputedStyle(el).textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 3 && getComputedStyle(el).display !== 'inline') say('cut off', el, el.scrollWidth + ' > ' + el.clientWidth);
  }
  // text on text: the boxes of the words themselves
  const words = [], walk = document.createTreeWalker(menu, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) { if (!n.data.trim() || !vis(n.parentElement)) continue; const s = seen(n.parentElement), g = document.createRange(); g.selectNodeContents(n);
    for (const q of g.getClientRects()) { const l = Math.max(q.left, s.l), t = Math.max(q.top, s.t), x = Math.min(q.right, s.x), b = Math.min(q.bottom, s.b); if (x - l > 3 && b - t > 5) words.push({ l, t, x, b, n }); } }
  for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) { const a = words[i], c = words[j]; if (a.n === c.n) continue;
    const w = Math.min(a.x, c.x) - Math.max(a.l, c.l), h = Math.min(a.b, c.b) - Math.max(a.t, c.t); if (w > 3 && h > 6) out.push('overlap: "' + a.n.data.trim().slice(0, 24) + '" / "' + c.n.data.trim().slice(0, 24) + '"'); }
  return [...new Set(out)];
})()`;

const c = await connect();
let bad = 0, n = 0;
for (const s of GROUPS[sizes] ?? sizes.split(',')) {
  await c.size(s);
  for (const name of screens ? screens.split(',') : Object.keys(SCREENS).filter((x) => x !== 'loading')) {
    await c.open(name);
    const list = await c.evaluate(CHECK);
    n++; bad += list.length;
    for (const l of list) console.log(`  ${s} ${name}: ${l}`);
  }
}
if (c.errors.length) { bad++; console.log('page errors:', [...new Set(c.errors)].join('\n')); }
c.close();
console.log(bad ? `FAIL: ${bad} problems on ${n} screens` : `ok: ${n} screens`);
process.exit(bad ? 1 : 0);
