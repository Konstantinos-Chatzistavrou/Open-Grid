// Menus without a mouse: D-pad / left stick / arrow keys move one focus between the buttons (spatial: the nearest one in that
// direction), A / Cross / Enter presses it, B / Circle / Backspace / Esc goes back, LB / RB changes the tab. A settings row is
// one stop: left / right change its value. Something always has the focus except on touch; the mouse moves it too.
// Every move sends a 'nav-focus' event from the element (the city selector and the garage show what has the focus).
const SEL = 'button[data-act]:not([disabled]), a.source-link, input:not([type=color]):not([disabled]), label.sw';
/** what gets the focus when a screen opens: the first of these that is there */
const FIRST = ['.city-name.on', '.entry.primary', '.step input', '.form input', '.thumb.on', '.tabs.main .on', '.opts .seg .on', '.scr-foot .primary', '.primary', '.tabs .on', '.entry'];

export class MenuNav {
  private prev = new Map<number, boolean[]>();
  /** second button buffer per pad (swapped with prev each frame: no arrays per frame) */
  private spare = new Map<number, boolean[]>();
  private repeatAt = 0;
  private held = '';
  private focused: HTMLElement | null = null;
  /** off while a wheel is being calibrated (its buttons are being captured) */
  paused = false;
  private shown = false;
  private screen = '';

  constructor(private root: HTMLElement) {
    this.device(matchMedia('(pointer: coarse)').matches ? 'touch' : 'keys');
    addEventListener('keydown', (e) => {
      if (this.paused || this.root.hidden) return;
      const typing = (e.target as HTMLElement)?.tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range';
      if (typing && !['ArrowUp', 'ArrowDown', 'Escape'].includes(e.code)) return;
      const d = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.code] as [number, number] | undefined;
      if (d) { this.device('keys'); this.move(d[0], d[1]); e.preventDefault(); }
      else if (e.code === 'Enter' && this.focused) { this.device('keys'); this.focused.click(); e.preventDefault(); }
      // Esc on the pause page and in the race belongs to main.ts (resume)
      else if (e.code === 'Backspace' || (e.code === 'Escape' && !e.repeat && !['pause', 'results'].includes(this.root.dataset.screen ?? ''))) { this.back(); e.preventDefault(); e.stopPropagation(); }
    }, true);
    addEventListener('pointerdown', (e) => { this.device(e.pointerType === 'mouse' ? 'mouse' : 'touch'); if (e.pointerType !== 'mouse') this.setFocus(null); }, true);
    this.root.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse' || this.paused) return;
      const el = (e.target as HTMLElement).closest<HTMLElement>(SEL);
      if (!el || el === this.focused) return;
      this.device('mouse');
      this.mark(el);
    });
    // a mouse wheel over a strip scrolls it sideways
    this.root.addEventListener('wheel', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('.strip, .g-parts');
      if (el && !e.deltaX && el.scrollWidth > el.clientWidth + 4 && el.scrollHeight <= el.clientHeight + 4) { el.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
  }

  /** which prompts show (ui/kit.ts prompts, menu.css) */
  private device(d: 'keys' | 'pad' | 'mouse' | 'touch', pad?: string) {
    const b = document.body.dataset;
    if (b.in !== d) b.in = d;
    if (pad && b.pad !== pad) b.pad = pad;
  }

  /** Everything the focus can go to. Of the values of one settings row only the chosen one: left / right change it. */
  private stops(): HTMLElement[] {
    return [...this.root.querySelectorAll<HTMLElement>(SEL)].filter((el) => {
      const seg = el.closest('.opt .seg');
      if (seg && el !== (seg.querySelector('.on:not([disabled])') ?? seg.querySelector('button:not([disabled])'))) return false;
      return !el.matches('.step') && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
    });
  }
  private mark(el: HTMLElement | null) {
    this.focused?.classList.remove('nav-focus');
    this.focused = el;
    el?.classList.add('nav-focus');
  }
  private setFocus(el: HTMLElement | null) {
    this.mark(el);
    if (!el) return;
    el.focus({ preventScroll: true });
    (el.closest<HTMLElement>('.opt') ?? el).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    el.dispatchEvent(new CustomEvent('nav-focus', { bubbles: true }));
  }

  /** Move toward (dx, dy): the closest stop that lies that way, first within the list the focus is in. */
  move(dx: number, dy: number) {
    const els = this.stops(), at = this.focused;
    if (!els.length) return;
    if (!at || !els.includes(at)) { this.setFocus(this.first(els)); return; }
    if (dx && at instanceof HTMLInputElement && at.type === 'range') {
      const st = Number(at.step) || 1;
      at.value = String(Math.max(Number(at.min), Math.min(Number(at.max), Number(at.value) + dx * st)));
      at.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (dx && at.matches('.toggle')) { if ((dx > 0) !== at.classList.contains('on')) at.click(); return; }
    if (dx) {
      const step = at.closest('[data-lr]')?.querySelector<HTMLElement>(`.step[data-v="${dx}"]`);
      if (step) { step.click(); return; }
      const seg = at.closest('.opt .seg');
      if (seg) {
        const all = [...seg.querySelectorAll<HTMLElement>('button:not([disabled])')], next = all[all.indexOf(at) + dx];
        if (next) next.click();
        if (next || !at.closest('.scr')?.querySelector('.tabs.side')) return;
      }
    }
    const a = at.getBoundingClientRect(), list = at.closest('[data-scroll]');
    let best: HTMLElement | null = null, bs = Infinity;
    for (const el of els) {
      if (el === at) continue;
      const b = el.getBoundingClientRect();
      const ahead = (b.left + b.width / 2 - a.left - a.width / 2) * dx + (b.top + b.height / 2 - a.top - a.height / 2) * dy;
      if (ahead <= 4) continue;
      const gap = dx > 0 ? b.left - a.right : dx < 0 ? a.left - b.right : dy > 0 ? b.top - a.bottom : a.top - b.bottom;
      const side = dx ? Math.max(0, b.top - a.bottom, a.top - b.bottom) : Math.max(0, b.left - a.right, a.left - b.right);
      const off = dx ? Math.abs(b.top + b.height / 2 - a.top - a.height / 2) : Math.abs(b.left - a.left);
      const score = Math.max(0, gap) + 3 * side + 0.2 * off + (gap < -8 ? 200 : 0) + (list && el.closest('[data-scroll]') !== list ? (dy ? 4000 : 300) : 0);
      if (score < bs) { bs = score; best = el; }
    }
    if (best) this.setFocus(best);
  }
  private first(els: HTMLElement[]) {
    for (const q of FIRST) { const el = this.root.querySelector<HTMLElement>(q); if (el && els.includes(el)) return el; }
    return els[0];
  }

  /** B / Circle: resume, else the screen's back button. */
  back() {
    const els = [...this.root.querySelectorAll<HTMLElement>('button')].filter((e) => e.checkVisibility({ visibilityProperty: true }));
    (els.find((e) => e.dataset.act === 'resume') ?? els.find((e) => e.classList.contains('back-btn')))?.click();
  }
  private tab(d: number) {
    const all = [...this.root.querySelectorAll<HTMLElement>('.tabs:not(.sub) button')].filter((e) => e.checkVisibility());
    all[all.findIndex((e) => e.classList.contains('on')) + d]?.click();
  }

  /** After a redraw or on a new screen: the same button again, or this screen's first one. */
  private keep() {
    const at = this.focused, screen = this.root.dataset.screen ?? '';
    if (screen !== this.screen) { this.screen = screen; this.mark(null); }
    else if (at && this.root.contains(at)) return;
    if (document.body.dataset.in === 'touch') { this.mark(null); return; }
    const typing = document.activeElement;
    if (typing instanceof HTMLInputElement && this.root.contains(typing)) { this.mark(typing); return; }
    const els = this.stops();
    if (!els.length) { this.mark(null); return; }
    const was = this.focused?.dataset;
    // (never a tab that is no longer the open one)
    const same = was?.act && !(this.focused!.closest('.tabs') && !els.some((e) => e.dataset.act === was.act && e.dataset.v === was.v && e.classList.contains('on'))) ? els.find((e) => e.dataset.act === was.act && e.dataset.v === was.v && e.dataset.k === was.k) ?? els.find((e) => e.dataset.act === was.act && e.dataset.k === was.k && !!e.closest('.opt .seg')) : undefined;
    const to = same ?? this.first(els);
    this.mark(to);
    if (!(to instanceof HTMLInputElement)) to.focus({ preventScroll: true });
  }

  /** The pads' buttons as they are now become `prev` (so a button already down is not a press). */
  private snapshot() {
    const pads = navigator.getGamepads?.();
    if (!pads) return;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p) continue;
      let a = this.prev.get(p.index);
      if (!a) this.prev.set(p.index, (a = []));
      a.length = p.buttons.length;
      for (let b = 0; b < p.buttons.length; b++) a[b] = p.buttons[b].pressed;
    }
  }

  /** Every frame while a menu is up. */
  update(now: number) {
    if (this.root.hidden) {
      // driving: no pad reads at all. The frame the menu opens takes the buttons as they are (below), so a button held
      // while it opens (the Start that paused) is still not a press.
      if (this.focused) this.mark(null);
      this.shown = false; this.screen = '';
      return;
    }
    if (this.paused) { this.snapshot(); return; }   // a wheel is being calibrated: keep the state current
    if (!this.shown) {
      // the menu just opened (maybe by the very Start press that is still down): take the buttons as they are now
      this.shown = true;
      this.snapshot();
      return;
    }
    this.keep();
    const pads = navigator.getGamepads?.() ?? [];
    for (let pi = 0; pi < pads.length; pi++) {
      const p = pads[pi];
      if (!p || !p.connected) continue;
      const prev = this.prev.get(p.index) ?? [];
      const now2 = this.spare.get(p.index) ?? [];
      now2.length = p.buttons.length;
      for (let b = 0; b < p.buttons.length; b++) now2[b] = p.buttons[b].pressed;
      this.prev.set(p.index, now2);
      this.spare.set(p.index, prev);
      const edge = (i: number) => !!now2[i] && !prev[i];
      if (now2.some(Boolean)) this.device('pad', /054c|playstation|dualshock|dualsense/i.test(p.id) ? 'ps' : 'xbox');
      if (p.mapping === 'standard') {
        if (edge(0)) { if (this.focused) this.focused.click(); else this.move(0, 1); }
        if (edge(1)) this.back();
        if (edge(4)) this.tab(-1);
        if (edge(5)) this.tab(1);
        if (edge(9)) this.root.querySelector<HTMLElement>('[data-act="resume"]')?.click();   // Start / Options / Menu: resume
      }
      // direction: D-pad (standard 12-15) or the left stick, with key-repeat
      const ax = p.axes[0] ?? 0, ay = p.axes[1] ?? 0;
      let dir = '';
      if (now2[12] || ay < -0.6) dir = 'u'; else if (now2[13] || ay > 0.6) dir = 'd';
      else if (now2[14] || ax < -0.6) dir = 'l'; else if (now2[15] || ax > 0.6) dir = 'r';
      if (p.mapping !== 'standard' && !now2.some(Boolean)) dir = dir && Math.abs(ax) + Math.abs(ay) > 1.2 ? dir : '';   // wheels: ignore the steering axis
      if (!dir) { if (this.held && this.held.startsWith(p.index + ':')) this.held = ''; continue; }
      const key = `${p.index}:${dir}`;
      if (key !== this.held || now >= this.repeatAt) {
        this.repeatAt = now + (key !== this.held ? 380 : 130);
        this.held = key;
        this.device('pad');
        this.move(dir === 'l' ? -1 : dir === 'r' ? 1 : 0, dir === 'u' ? -1 : dir === 'd' ? 1 : 0);
      }
    }
  }
}
