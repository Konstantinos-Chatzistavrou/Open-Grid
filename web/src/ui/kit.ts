// The few building blocks every menu screen is made of (docs/ui_design.md): the frame, a settings row, text tabs, a
// two-column fact, the key prompts. Screens are functions that return HTML; menu.ts owns the state and the clicks.
import { L } from './text';

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const attrs = (act: string, v?: string | number, k?: string) => `data-act="${act}"${k !== undefined ? ` data-k="${esc(k)}"` : ''}${v !== undefined ? ` data-v="${esc(String(v))}"` : ''}`;

/** A plain button. `main` is the one main action of the screen (red), `back` answers Esc / B. */
export function btn(label: string, act: string, o: { v?: string | number; k?: string; main?: boolean; back?: boolean; quiet?: boolean; off?: boolean; id?: string; cls?: string; title?: string } = {}) {
  const cls = [o.main ? 'primary' : '', o.back ? 'back-btn' : '', o.quiet ? 'quiet' : '', o.cls ?? ''].filter(Boolean).join(' ');
  return `<button type="button"${o.id ? ` id="${o.id}"` : ''}${cls ? ` class="${cls}"` : ''} ${attrs(act, o.v, o.k)}${o.title ? ` aria-label="${esc(o.title)}"` : ''}${o.off ? ' disabled' : ''}>${label}</button>`;
}

export interface Choice { v: string | number; label: string; on: boolean; act?: string; k?: string; off?: boolean; note?: string }

/** The values of one setting side by side; the chosen one is lit. Left / right change it while the row has the focus. */
export const choices = (act: string, list: Choice[], k?: string) => `<div class="seg" role="group">${list.map((c) =>
  `<button type="button" class="${c.on ? 'on' : ''}" aria-pressed="${c.on}" ${attrs(c.act ?? act, c.v, c.k ?? k)}${c.off ? ' disabled' : ''}>${c.label}</button>`).join('')}</div>`;

/** A settings row: name and one sentence at the left, the values at the right. */
export const row = (name: string, value: string, note = '') => `<div class="opt"><div class="opt-name"><b>${name}</b>${note ? `<small>${note}</small>` : ''}</div><div class="opt-val">${value}</div></div>`;
/** A switch: a press sends the other value. */
export const onOff = (act: string, on: boolean, k?: string) => `<button type="button" class="toggle${on ? ' on' : ''}" role="switch" aria-checked="${on}" ${attrs(act, on ? '0' : '1', k)}><i aria-hidden="true"></i></button>`;

/** The parts of a screen as words in a line; the open one is lit. */
export const tabs = (act: string, list: { v: string; label: string }[], cur: string, cls = '') =>
  `<nav class="tabs ${cls}">${list.map((t) => `<button type="button" class="${t.v === cur ? 'on' : ''}"${t.v === cur ? ' aria-current="page"' : ''} ${attrs(act, t.v)}>${t.label}</button>`).join('')}</nav>`;

export const fact = (name: string, value: string, extra = '') => `<div class="fact"><small>${name}</small><b>${value}</b>${extra}</div>`;
export const note = (text: string, kind: 'ok' | 'bad' | '' = '') => (text ? `<p class="pnote ${kind}" role="status">${text}</p>` : '');
/** a message line whose first character says how it went ("✓ ..." = fine) */
export const verdict = (text: string) => note(esc(text.replace(/^✓\s*/, '')), text ? (text.startsWith('✓') ? 'ok' : 'bad') : '');
export const section = (title: string, body: string, side = '') => `<section class="sec"><h2>${title}${side ? `<small>${side}</small>` : ''}</h2>${body}</section>`;
export const wait = (text: string) => `<p class="wait"><i class="spin" aria-hidden="true"></i>${text}</p>`;

const spots = new Map<string, string>();
/** After a redraw: every group of choices gets its highlight under the chosen one, and it slides there from where it was. */
export function slideChoices(root: HTMLElement) {
  for (const seg of root.querySelectorAll<HTMLElement>('.seg')) {
    const on = seg.querySelector<HTMLElement>(':scope > .on'), first = seg.querySelector<HTMLElement>('button');
    if (!on || !first || !on.offsetWidth) continue;
    const id = `${first.dataset.act}|${first.dataset.k ?? ''}|${seg.childElementCount}`, at = `--x:${on.offsetLeft}px;--y:${on.offsetTop}px;--w:${on.offsetWidth}px;--h:${on.offsetHeight}px`, was = spots.get(id);
    seg.classList.add('lit');
    if (was && was !== at) { seg.style.cssText = was; void seg.offsetWidth; seg.classList.add('go'); } else seg.classList.remove('go');
    seg.style.cssText = at;
    spots.set(id, at);
  }
}

/** What the keys / pad buttons do here. Only the device in use shows (body[data-in]); nothing on touch. */
export const prompts = (extra: [key: string, pad: string, text: string][] = []) => `<div class="prompts" aria-hidden="true">${([['Enter', 'A', L('Choose')], ['Esc', 'B', L('Back')], ...extra] as [string, string, string][])
  .map(([k, p, text]) => `<span><kbd class="pk">${k}</kbd><kbd class="pp" data-pad="${p}"></kbd>${text}</span>`).join('')}</div>`;

/** The frame of a screen: title line, body, foot (prompts left, actions right). */
export function frame(o: { name: string; title: string; back?: { act: string; label?: string } | null; side?: string; tabs?: string; body: string; foot?: string; cls?: string }) {
  return `<div class="scr scr-${o.name} ${o.cls ?? ''}">
    <header class="scr-head">
      ${o.back ? btn(`<svg viewBox="0 0 12 20" aria-hidden="true"><path d="M10 2 2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.4"/></svg><span>${o.back.label ?? L('Back')}</span>`, o.back.act, { back: true }) : ''}
      <h1>${o.title}</h1>${o.side ? `<div class="scr-side">${o.side}</div>` : ''}
    </header>
    ${o.tabs ?? ''}
    <main class="scr-body">${o.body}</main>
    <footer class="scr-foot">${prompts()}<div class="acts">${o.foot ?? ''}</div></footer>
  </div>`;
}
