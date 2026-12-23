// The picture behind a menu screen: the game itself ('live'), a city or a car. It stays in the page while the screens in
// front of it are redrawn, so a change is a cross-fade between two layers and nothing else moves.
export type Shade = 'left' | 'full' | 'soft' | 'none';

const small = () => Math.max(innerWidth, innerHeight) * Math.min(2, devicePixelRatio || 1) <= 1400 || matchMedia('(pointer: coarse) and (max-width: 1000px), (pointer: coarse) and (max-height: 500px)').matches;
export const cityPicture = (id: string, thumb = false) => `${import.meta.env.BASE_URL}ui/cities/${id}${thumb || small() ? '_s' : ''}.webp`;
export const carPicture = (id: string, thumb = false) => `${import.meta.env.BASE_URL}ui/cars/${id}${thumb || small() ? '_s' : ''}.webp`;

export class Backdrop {
  readonly el = document.createElement('div');
  private layers: HTMLDivElement[] = [];
  private top = 0;
  private url: string | null = null;
  constructor() {
    this.el.className = 'bg';
    this.el.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 2; i++) { const l = document.createElement('div'); l.className = 'bg-pic'; this.layers.push(l); this.el.appendChild(l); }
    const s = document.createElement('div'); s.className = 'bg-shade'; this.el.appendChild(s);
  }
  /** `url` null = the live game shows through. The new picture is decoded before it fades in; the last request wins. */
  set(url: string | null, shade: Shade) {
    this.el.dataset.shade = shade;
    if (url === this.url) return;
    this.url = url;
    if (!url) { for (const l of this.layers) l.classList.remove('on'); this.el.classList.add('live'); return; }
    this.el.classList.remove('live');
    const img = new Image();
    img.src = url;
    const put = () => {
      if (this.url !== url) return;
      const next = this.layers[(this.top ^= 1)];
      next.dataset.of = url.includes('/cars/') ? 'car' : 'city';
      next.style.backgroundImage = `url("${url}")`;
      next.classList.add('on');
      this.layers[this.top ^ 1].classList.remove('on');
    };
    img.decode().then(put, put);
  }
}
