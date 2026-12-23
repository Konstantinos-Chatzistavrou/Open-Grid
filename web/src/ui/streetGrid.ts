// The street grid of a city, drawn from our own map data (web/public/ui/grids/<id>.json, tools/ui/build_street_grids.py):
// it draws itself when a city is chosen, carries the race route, and fills in with the progress on the loading screen.
export interface GridData { v: 1; id: string; km: number; size: [number, number]; roads: [number, number[]][]; route: number[]; water: number[][] }

const cache = new Map<string, Promise<GridData | null>>();
export const loadGrid = (id: string): Promise<GridData | null> => {
  let p = cache.get(id);
  if (!p) cache.set(id, (p = fetch(`${import.meta.env.BASE_URL}ui/grids/${id}.json`).then((r) => (r.ok ? r.json() as Promise<GridData> : null)).catch(() => null)));
  return p;
};
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const DRAW_MS = 700;
/** line width (css px at 1080p) and opacity by road class: main, street, lane */
const PEN: [number, number][] = [[2.1, 0.95], [1.1, 0.5], [0.8, 0.28]];

/** One canvas that lives outside the re-rendered HTML; `place` moves it into the screen on show. */
export class StreetGrid {
  readonly canvas = document.createElement('canvas');
  private data: GridData | null = null;
  private id = '';
  private raf = 0;
  /** roads whose length is drawn, 0..1 */
  private at = 1;
  private total = 0;
  showRoute = false;

  constructor(private o: { route?: boolean } = {}) {
    this.canvas.className = 'streets';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.showRoute = !!o.route;
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.paint()).observe(this.canvas);
  }

  /** Into this element (again after every render); keeps the picture it has. */
  place(host: Element | null) { if (host && this.canvas.parentElement !== host) { host.appendChild(this.canvas); this.paint(); } }

  /** Another city: draw its streets, main roads first. `progress` holds the drawing at that share (loading). */
  async show(id: string, progress?: number) {
    if (id === this.id) { if (progress !== undefined) this.progress(progress); return; }
    this.id = id;
    const d = await loadGrid(id);
    if (this.id !== id) return;
    this.data = d;
    this.total = d ? d.roads.reduce((n, r) => n + r[1].length, 0) : 0;
    cancelAnimationFrame(this.raf);
    if (progress !== undefined || calm()) { this.at = progress ?? 1; this.paint(); return; }
    const t0 = performance.now();
    const step = (t: number) => {
      const f = Math.min(1, Math.max(0, (t - t0) / DRAW_MS));
      this.at = 1 - (1 - f) * (1 - f);
      this.paint();
      if (f < 1) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
  progress(f: number) { const v = Math.max(0, Math.min(1, f)); if (Math.abs(v - this.at) > 0.004 || v === 1) { this.at = v; this.paint(); } }

  private paint() {
    const c = this.canvas, d = this.data, w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!d) return;
    // a tall city (Manhattan) is fitted by its height; the drawing is anchored where the CSS says (left unless data-align)
    const pad = 3 * dpr, k = Math.min((W - 2 * pad) / d.size[0], (H - 2 * pad) / d.size[1]);
    const align = getComputedStyle(c).getPropertyValue('--grid-x').trim();
    const ox = align === 'right' ? W - pad - d.size[0] * k : align === 'center' ? (W - d.size[0] * k) / 2 : pad, oy = (H - d.size[1] * k) / 2;
    const px = dpr * Math.max(0.75, Math.min(1.3, Math.max(w, h) / 620));
    const line = (p: number[], n = p.length) => { g.moveTo(ox + p[0] * k, oy + p[1] * k); for (let i = 2; i + 1 < n; i += 2) g.lineTo(ox + p[i] * k, oy + p[i + 1] * k); };
    g.lineCap = g.lineJoin = 'round';
    g.fillStyle = 'rgba(241,239,234,.07)';
    for (const p of d.water) { g.beginPath(); line(p); g.closePath(); g.fill(); }
    let left = this.at * this.total;
    for (let cls = 0; cls < 3 && left > 0; cls++) {
      g.beginPath();
      for (const r of d.roads) {
        if (r[0] !== cls) continue;
        line(r[1], Math.min(r[1].length, 2 * Math.ceil(left / 2)));
        if ((left -= r[1].length) <= 0) break;
      }
      g.lineWidth = PEN[cls][0] * px;
      g.strokeStyle = `rgba(241,239,234,${PEN[cls][1]})`;
      g.stroke();
    }
    if (this.showRoute && d.route.length > 3) {
      g.beginPath();
      line(d.route, Math.max(4, 2 * Math.ceil((this.at * d.route.length) / 2)));
      g.lineWidth = 7 * px; g.strokeStyle = 'rgba(14,16,18,.9)'; g.stroke();
      g.lineWidth = 3.6 * px; g.strokeStyle = '#FFB454'; g.stroke();
      g.beginPath(); g.arc(ox + d.route[0] * k, oy + d.route[1] * k, 5.5 * px, 0, 7); g.fillStyle = '#F1EFEA'; g.fill(); g.lineWidth = 2 * px; g.strokeStyle = '#0E1012'; g.stroke();
    }
  }
}
