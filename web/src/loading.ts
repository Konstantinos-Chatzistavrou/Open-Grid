// The loading screen, at start-up and for everything after it (another city, a session, another car): the street grid of
// the city fills in with the progress, its name, and one hint. Two pictures a second at most, so it costs nothing next to
// the work behind it.
import { StreetGrid } from './ui/streetGrid';
import { L } from './ui/text';

const TIPS: [text: string, where: 'keys' | 'touch' | 'all'][] = [
  ['Brake in a straight line, then turn in: a tyre that brakes and steers at once has less of both.', 'all'],
  ['The driving line turns red where you have to brake at your present speed.', 'all'],
  ['Cold tyres slide. Give them a few corners before you push.', 'all'],
  ['A crash bends the steering and the suspension. Repair the car in the garage.', 'all'],
  ['Driving help can be changed at any time from the pause page.', 'all'],
  ['Shop windows and house corners break. A lamp post costs you the front of the car.', 'all'],
  ['Rain needs earlier braking and a softer right foot.', 'all'],
  ['Tab opens the map. A click on it sets a destination.', 'keys'],
  ['Hold F behind a rival in free roam to challenge them.', 'keys'],
  ['P takes a photo, T plays back the last five minutes, C changes the camera.', 'keys'],
  ['A controller or a steering wheel works as soon as you press a button on it.', 'keys'],
  ['Hold the brake when standing still to reverse.', 'touch'],
  ['You can steer by tilting the phone: Settings, Controls.', 'touch'],
];

export class Loader {
  private el: HTMLElement;
  private grid = new StreetGrid();
  private title: HTMLElement;
  private line: HTMLElement;
  private tip: HTMLElement;
  private hideTimer = 0;
  private n = Math.floor(Math.random() * TIPS.length);
  private at = 0;
  shown = false;
  /** while set, hide() requests are ignored (the game is still warming up behind the screen) */
  hold = false;
  /** whose streets are drawn (main.ts: the city on show) */
  city = () => 'nyc';

  /** `el`: the one that is already in the page at start-up (index.html) */
  constructor(el?: HTMLElement) {
    this.shown = !!el && !el.hidden;
    this.el = el ?? document.createElement('div');
    if (!el) { this.el.id = 'loader'; this.el.hidden = true; document.body.appendChild(this.el); }
    this.el.className = 'ld';
    this.el.innerHTML = '<div class="ld-streets"></div><div class="wordmark">OPEN <span>GRID</span></div><div class="ld-text"><h1></h1><p class="ld-line"></p></div><p class="ld-tip"></p>';
    [this.title, this.line, this.tip] = ['h1', '.ld-line', '.ld-tip'].map((q) => this.el.querySelector<HTMLElement>(q)!);
  }

  /** Show it, or change its texts. Resolves after two frames, so heavy work can start behind it. */
  show(title: string, line = '', pct = 0): Promise<void> {
    clearTimeout(this.hideTimer);
    this.title.textContent = title;
    this.line.textContent = line;
    if (!this.shown) {
      this.shown = true;
      this.at = 0;
      this.el.hidden = false;
      this.el.classList.remove('out');
    }
    if (!this.tip.textContent || !this.at) {
      const touch = document.body.classList.contains('touch') || matchMedia('(pointer: coarse)').matches;
      do this.n = (this.n + 1) % TIPS.length; while (TIPS[this.n][1] === (touch ? 'keys' : 'touch'));
      this.tip.textContent = L(TIPS[this.n][0]);
    }
    this.grid.place(this.el.querySelector('.ld-streets'));
    this.progress(pct);
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  }

  /** 0..100; never runs backwards while the screen is up */
  progress(pct: number) {
    this.at = Math.max(this.at, Math.min(100, pct));
    this.el.dataset.pct = String(Math.round(this.at));
    void this.grid.show(this.city(), 0.04 + 0.96 * (this.at / 100));
  }

  /** Fade out (unless held). */
  hide() {
    if (!this.shown || this.hold) return;
    this.shown = false;
    this.el.classList.add('out');
    this.hideTimer = window.setTimeout(() => { this.el.hidden = true; }, 240);
  }
}

/**
 * Resolves when the game renders steadily again: `count` consecutive frames under `ms`, or after `maxMs`.
 * Used behind the loading screen so it lifts onto a smooth picture.
 */
export function steadyFrames(count = 5, ms = 68, maxMs = 4500): Promise<void> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let prev = t0, ok = 0;
    const f = (t: number) => {
      ok = t - prev < ms ? ok + 1 : 0;
      prev = t;
      if (ok >= count || t - t0 > maxMs) resolve(); else requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
}
