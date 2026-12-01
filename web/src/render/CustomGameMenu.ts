/**
 * CustomGameMenu.ts — Zero-Three.js Open-Grid Full Game Menu (Pause / Mode / Garage / Paint / City / Graphics / Audio)
 * layered cleanly inside `#menu` for the custom UE 5.8 WebGPU engine (`?engine=custom`).
 */
import type { CityInfo } from '../cities';
import type { AtmospherePresetId, QualityPresetId } from './RenderBackend';

export interface CustomMenuCar {
  id: string;
  name: string;
  paint?: string;
}

export interface CustomMenuOptions {
  cars: readonly CustomMenuCar[];
  cities: readonly CityInfo[];
  activeCarId: string;
  activePaintHex: string;
  activeCityId: string;
  mode: 'race' | 'free';
  quality: QualityPresetId;
  atmosphere: AtmospherePresetId;
  audioMuted: boolean;
  onResume: () => void;
  onRestartRace: () => void;
  onModeChange: (mode: 'race' | 'free') => void;
  onCarSelect: (carId: string, paintHex?: string) => void;
  onCitySelect: (cityId: string) => void;
  onQualityChange: (q: QualityPresetId) => void;
  onAtmosphereChange: (a: AtmospherePresetId) => void;
  onAudioToggle: (muted: boolean) => void;
}

const PAINT_SWATCHES: readonly { name: string; hex: string }[] = [
  { name: 'Rosso Corsa', hex: '#c81018' },
  { name: 'Pearl White', hex: '#e8ecf0' },
  { name: 'Cobalt Blue', hex: '#1d5cf0' },
  { name: 'Emerald GT', hex: '#188a3b' },
  { name: 'Solar Gold', hex: '#e6a800' },
  { name: 'Sunset Orange', hex: '#ff5a00' },
  { name: 'Midnight Purple', hex: '#6c2bd9' },
  { name: 'Stealth Carbon', hex: '#1b1e26' },
];

export class CustomGameMenu {
  private readonly host: HTMLElement;
  private openState = false;
  private activeCarId: string;
  private activePaintHex: string;
  private activeMode: 'race' | 'free';
  private activeQuality: QualityPresetId;
  private activeAtmo: AtmospherePresetId;
  private audioMuted: boolean;

  constructor(private readonly opts: CustomMenuOptions) {
    this.host = document.getElementById('menu') ?? document.createElement('div');
    if (!this.host.parentElement) document.body.appendChild(this.host);
    this.activeCarId = opts.activeCarId;
    this.activePaintHex = opts.activePaintHex;
    this.activeMode = opts.mode;
    this.activeQuality = opts.quality;
    this.activeAtmo = opts.atmosphere;
    this.audioMuted = opts.audioMuted;
  }

  get isOpen(): boolean {
    return this.openState;
  }

  syncState(patch: {
    carId?: string;
    paintHex?: string;
    mode?: 'race' | 'free';
    quality?: QualityPresetId;
    atmosphere?: AtmospherePresetId;
    audioMuted?: boolean;
  }): void {
    if (patch.carId !== undefined) this.activeCarId = patch.carId;
    if (patch.paintHex !== undefined) this.activePaintHex = patch.paintHex;
    if (patch.mode !== undefined) this.activeMode = patch.mode;
    if (patch.quality !== undefined) this.activeQuality = patch.quality;
    if (patch.atmosphere !== undefined) this.activeAtmo = patch.atmosphere;
    if (patch.audioMuted !== undefined) this.audioMuted = patch.audioMuted;
    if (this.openState) this.render();
  }

  open(): void {
    this.openState = true;
    this.host.hidden = false;
    this.render();
  }

  close(): void {
    this.openState = false;
    this.host.hidden = true;
    this.host.innerHTML = '';
  }

  toggle(): void {
    if (this.openState) {
      this.close();
      this.opts.onResume();
    } else {
      this.open();
    }
  }

  private render(): void {
    const carButtons = this.opts.cars
      .map(
        (c) =>
          `<button type="button" data-car="${c.id}" style="text-align:left;padding:8px 10px;border-radius:8px;cursor:pointer;border:1px solid ${
            c.id === this.activeCarId ? '#38bdf8' : 'rgba(148,163,184,0.22)'
          };background:${
            c.id === this.activeCarId ? 'rgba(14,165,233,0.24)' : 'rgba(15,23,42,0.75)'
          };color:#f8fafc;font:600 12px/1.25 'Barlow Condensed',system-ui,sans-serif;letter-spacing:0.03em;display:flex;align-items:center;gap:8px;">` +
          `<span style="width:10px;height:10px;border-radius:50%;background:${c.paint ?? '#e8ecf0'};flex:none;border:1px solid rgba(255,255,255,0.4);"></span>` +
          `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${c.name}</span></button>`,
      )
      .join('');

    const swatchButtons = PAINT_SWATCHES.map(
      (s) =>
        `<button type="button" data-paint="${s.hex}" title="${s.name}" style="width:26px;height:26px;border-radius:50%;cursor:pointer;background:${s.hex};border:${
          this.activePaintHex.toLowerCase() === s.hex.toLowerCase() ? '2px solid #fff' : '1px solid rgba(255,255,255,0.35)'
        };box-shadow:0 2px 8px rgba(0,0,0,0.45);"></button>`,
    ).join('');

    const cityButtons = this.opts.cities
      .map(
        (city) =>
          `<button type="button" data-city="${city.id}" style="padding:7px 12px;border-radius:8px;cursor:pointer;border:1px solid ${
            city.id === this.opts.activeCityId ? '#f97316' : 'rgba(148,163,184,0.25)'
          };background:${
            city.id === this.opts.activeCityId ? 'rgba(249,115,22,0.25)' : 'rgba(15,23,42,0.72)'
          };color:#f8fafc;font:700 12px/1.2 system-ui,sans-serif;">${city.name}</button>`,
      )
      .join('');

    const presetButtons = (['low', 'medium', 'high', 'ultra', 'cinematic'] as const)
      .map(
        (q) =>
          `<button type="button" data-quality="${q}" style="padding:6px 11px;border-radius:7px;cursor:pointer;border:1px solid ${
            q === this.activeQuality ? '#38bdf8' : 'rgba(148,163,184,0.25)'
          };background:${
            q === this.activeQuality ? 'rgba(56,189,248,0.24)' : 'rgba(15,23,42,0.72)'
          };color:#f8fafc;font:700 12px/1.2 system-ui,sans-serif;text-transform:uppercase;">${q}</button>`,
      )
      .join('');

    const atmoButtons = (['night', 'dusk', 'day'] as const)
      .map(
        (a) =>
          `<button type="button" data-atmo="${a}" style="padding:6px 11px;border-radius:7px;cursor:pointer;border:1px solid ${
            a === this.activeAtmo ? '#a855f7' : 'rgba(148,163,184,0.25)'
          };background:${
            a === this.activeAtmo ? 'rgba(168,85,247,0.25)' : 'rgba(15,23,42,0.72)'
          };color:#f8fafc;font:700 12px/1.2 system-ui,sans-serif;text-transform:uppercase;">${a}</button>`,
      )
      .join('');

    this.host.innerHTML = `
      <div style="position:fixed;inset:0;z-index:80;background:rgba(5,8,16,0.78);backdrop-filter:blur(12px);display:flex;align-items:center;justify-content:center;padding:20px;font-family:'Barlow Condensed',system-ui,sans-serif;color:#f8fafc;">
        <div style="width:min(860px,94vw);max-height:90vh;overflow:auto;background:linear-gradient(160deg,rgba(12,18,32,0.96),rgba(8,10,20,0.96));border:1px solid rgba(99,102,241,0.35);border-radius:16px;padding:22px 26px;box-shadow:0 24px 64px rgba(0,0,0,0.7);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid rgba(148,163,184,0.2);padding-bottom:14px;margin-bottom:16px;">
            <div>
              <div style="font-size:28px;font-weight:800;font-style:italic;letter-spacing:0.06em;">OPEN <span style="color:#ef4444;">GRID</span> <span style="font-size:12px;font-style:normal;background:linear-gradient(135deg,#0ea5e9,#6366f1);padding:2px 8px;border-radius:6px;vertical-align:middle;">WebGPU UE5.8</span></div>
              <div style="font:500 12px/1.3 system-ui,sans-serif;color:#94a3b8;">6-Car Circuit Racing · 1:1 Cities · 400 Hz Tire & Chassis Physics · 0 KB Three.js</div>
            </div>
            <div style="display:flex;gap:8px;">
              <button id="ogm-restart" type="button" style="padding:9px 16px;border-radius:9px;cursor:pointer;border:1px solid rgba(251,146,60,0.5);background:rgba(249,115,22,0.2);color:#ffedd5;font:700 13px/1 system-ui,sans-serif;">RESTART GRID</button>
              <button id="ogm-resume" type="button" style="padding:9px 20px;border-radius:9px;cursor:pointer;border:none;background:linear-gradient(135deg,#ef4444,#f97316);color:#fff;font:800 13px/1 system-ui,sans-serif;letter-spacing:0.04em;">DRIVE ▶</button>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px;">
            <div style="background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.18);border-radius:12px;padding:12px 14px;">
              <div style="font:700 11px/1.2 'JetBrains Mono',monospace;color:#94a3b8;margin-bottom:8px;letter-spacing:0.08em;">GAME MODE</div>
              <div style="display:flex;gap:8px;">
                <button type="button" data-mode="race" style="flex:1;padding:9px;border-radius:8px;cursor:pointer;border:1px solid ${
                  this.activeMode === 'race' ? '#ef4444' : 'rgba(148,163,184,0.25)'
                };background:${
                  this.activeMode === 'race' ? 'rgba(239,68,68,0.24)' : 'rgba(15,23,42,0.72)'
                };color:#fff;font:700 13px/1.2 system-ui,sans-serif;">🏁 6-CAR RACE (3 LAPS)</button>
                <button type="button" data-mode="free" style="flex:1;padding:9px;border-radius:8px;cursor:pointer;border:1px solid ${
                  this.activeMode === 'free' ? '#22c55e' : 'rgba(148,163,184,0.25)'
                };background:${
                  this.activeMode === 'free' ? 'rgba(34,197,94,0.22)' : 'rgba(15,23,42,0.72)'
                };color:#fff;font:700 13px/1.2 system-ui,sans-serif;">🌃 FREE ROAM</button>
              </div>
            </div>
            <div style="background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.18);border-radius:12px;padding:12px 14px;">
              <div style="font:700 11px/1.2 'JetBrains Mono',monospace;color:#94a3b8;margin-bottom:8px;letter-spacing:0.08em;">CITY (1:1 OPENSTREETMAP)</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;">${cityButtons}</div>
            </div>
          </div>

          <div style="background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.18);border-radius:12px;padding:12px 14px;margin-bottom:16px;">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
              <div style="font:700 11px/1.2 'JetBrains Mono',monospace;color:#94a3b8;letter-spacing:0.08em;">GARAGE &amp; PAINT SHOP (${this.opts.cars.length} CARS)</div>
              <div style="display:flex;align-items:center;gap:7px;">${swatchButtons}</div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:7px;max-height:200px;overflow:auto;padding-right:4px;">${carButtons}</div>
          </div>

          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.18);border-radius:12px;padding:12px 14px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
              <span style="font:700 11px/1 'JetBrains Mono',monospace;color:#94a3b8;margin-right:4px;">QUALITY</span>
              ${presetButtons}
            </div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
              <span style="font:700 11px/1 'JetBrains Mono',monospace;color:#94a3b8;margin-right:4px;">TIME</span>
              ${atmoButtons}
              <button id="ogm-audio" type="button" style="padding:6px 11px;border-radius:7px;cursor:pointer;border:1px solid rgba(148,163,184,0.3);background:rgba(30,41,59,0.85);color:#f8fafc;font:700 12px/1.2 system-ui,sans-serif;">${
                this.audioMuted ? '🔇 AUDIO OFF' : '🔊 AUDIO ON'
              }</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.host.querySelector('#ogm-resume')?.addEventListener('click', () => {
      this.close();
      this.opts.onResume();
    });
    this.host.querySelector('#ogm-restart')?.addEventListener('click', () => {
      this.close();
      this.opts.onRestartRace();
    });
    this.host.querySelector('#ogm-audio')?.addEventListener('click', () => {
      this.audioMuted = !this.audioMuted;
      this.opts.onAudioToggle(this.audioMuted);
      this.render();
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as 'race' | 'free';
        this.activeMode = mode;
        this.opts.onModeChange(mode);
        this.render();
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-car]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const carId = btn.dataset.car!;
        this.activeCarId = carId;
        this.opts.onCarSelect(carId);
        this.render();
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-paint]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = btn.dataset.paint!;
        this.activePaintHex = hex;
        this.opts.onCarSelect(this.activeCarId, hex);
        this.render();
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-city]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cityId = btn.dataset.city!;
        if (cityId !== this.opts.activeCityId) this.opts.onCitySelect(cityId);
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.quality as QualityPresetId;
        this.activeQuality = q;
        this.opts.onQualityChange(q);
        this.render();
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-atmo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = btn.dataset.atmo as AtmospherePresetId;
        this.activeAtmo = a;
        this.opts.onAtmosphereChange(a);
        this.render();
      });
    });
  }
}
