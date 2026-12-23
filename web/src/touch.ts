// On-screen controls for phones and tablets (multi-touch, pointer events).
//   left, bottom:  always-visible horizontal pill steering slider (direct tap-to-steer + drag,
//                  precision non-linear curve, spring return to centre)
//   right, bottom: minimal glass Brake and Gas icon pedals + circular Handbrake pill above Gas
//                  (BRAKE held at a standstill = reverse: core's pedal reverse, same as keyboard S)
//   top right:     camera and pause (reset, gearbox, full screen and the rest are on the pause page); shift up/down in manual
import { L } from './ui/text';

export interface TouchState {
  active: boolean;
  steer: number; throttle: number; brake: number; handbrake: number;
  shiftUp: boolean; shiftDown: boolean;
}

export interface TouchActions { camera(): void; pause(): void; unlockAudio(): void; recentre?(): void; tilt?(): boolean }

export class TouchControls {
  readonly state: TouchState = { active: false, steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false };
  private root = document.createElement('div');

  constructor(private actions: TouchActions) {
    this.root.id = 'touch';
    this.root.innerHTML = `
      <div class="steer" data-c="steer" aria-label="Steering slider">
        <div class="steer-rail"><div class="steer-center"></div></div>
        <div class="steer-fill"></div>
        <div class="knob"></div>
      </div>
      <div class="pedals">
        <button class="pad hb" data-c="handbrake" title="Handbrake" aria-label="Handbrake">HB</button>
        <button class="pad brake" data-c="brake" title="Brake / Hold to reverse" aria-label="Brake">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11.5" cy="12" r="7.5"/>
            <circle cx="11.5" cy="12" r="2.6"/>
            <path d="M16.8 5.2a9 9 0 0 1 3.7 7.3 9 9 0 0 1-1.3 4.6" stroke-width="2.8"/>
          </svg>
        </button>
        <button class="pad gas" data-c="gas" title="Gas" aria-label="Gas">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 19V5"/>
            <path d="M6 11l6-6 6 6"/>
          </svg>
        </button>
      </div>
      <div class="shift" hidden>
        <button class="small" data-c="up" title="Shift up" aria-label="Shift up">▲</button>
        <button class="small" data-c="down" title="Shift down" aria-label="Shift down">▼</button>
      </div>
      <div class="top">
        <button class="small tilt-only" data-c="recentre">${L('Straight')}</button>
        <button class="small" data-c="camera" aria-label="${L('Camera')}"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.6"/></svg></button>
        <button class="small" data-c="pause" aria-label="${L('Pause')}"><svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg></button>
      </div>`;
    document.body.appendChild(this.root);
    const on = (c: string, f: (e: PointerEvent, el: HTMLElement) => void) => {
      const el = this.root.querySelector<HTMLElement>(`[data-c="${c}"]`)!;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        this.state.active = true;
        this.actions.unlockAudio();
        f(e, el);
      });
      return el;
    };
    const hold = (c: string, set: (v: number) => void) => {
      const el = on(c, (_e, el) => { set(1); el.classList.add('down'); });
      const up = () => { set(0); el.classList.remove('down'); };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('lostpointercapture', up);
    };
    hold('gas', (v) => (this.state.throttle = v));
    hold('brake', (v) => (this.state.brake = v));
    hold('handbrake', (v) => (this.state.handbrake = v));
    on('up', () => (this.state.shiftUp = true));
    on('down', () => (this.state.shiftDown = true));
    on('pause', () => this.actions.pause());
    on('camera', () => this.actions.camera());
    on('recentre', () => this.actions.recentre?.());
    this.setTilt(!!this.actions.tilt?.());
    // Always-visible horizontal pill steering slider: direct tap-to-steer + smooth drag.
    const pad = this.root.querySelector<HTMLElement>('.steer')!;
    const knob = pad.querySelector<HTMLElement>('.knob')!;
    const fill = pad.querySelector<HTMLElement>('.steer-fill')!;
    let id = -1, centerX = 0, halfTrackPx = 1, lastU = 0;

    const applySteer = (clientX: number, force = false) => {
      const u = Math.max(-1, Math.min(1, (clientX - centerX) / halfTrackPx));
      // Send linear 1:1 thumb position — core's Controls already applies smooth Gamepad shaping
      // (a second quadratic curve here stacked with pad_curve crushed mid-turn steering by ~68%!).
      this.state.steer = -u;   // core: +1 = left
      if (force || Math.abs(u - lastU) >= 0.002 || Math.abs(u) === 1 || u === 0) {
        lastU = u;
        const dx = u * halfTrackPx;
        knob.style.transform = `translate3d(calc(-50% + ${dx.toFixed(1)}px), -50%, 0)`;
        fill.style.transform = `translate3d(0, -50%, 0) scaleX(${u.toFixed(4)})`;
      }
    };

    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (id !== -1) return;
      id = e.pointerId;
      pad.setPointerCapture(id);
      this.state.active = true;
      this.actions.unlockAudio();
      const rect = pad.getBoundingClientRect();
      const inset = knob.offsetWidth ? knob.offsetWidth / 2 + 2 : 28;
      centerX = rect.left + rect.width / 2;
      halfTrackPx = Math.max(1, rect.width / 2 - inset);
      pad.classList.add('active');
      applySteer(e.clientX, true);
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      applySteer(e.clientX);
    });
    const release = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = -1;
      lastU = 0;
      this.state.steer = 0;
      pad.classList.remove('active');
      knob.style.transform = 'translate3d(-50%, -50%, 0)';
      fill.style.transform = 'translate3d(0, -50%, 0) scaleX(0)';
    };
    pad.addEventListener('pointerup', release);
    pad.addEventListener('pointercancel', release);
    pad.addEventListener('lostpointercapture', release);

    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Tilt steering: the steering pad goes away and a "straight" (recentre) button appears. */
  private tiltOn: boolean | null = null;
  setTilt(on: boolean) {
    if (on === this.tiltOn) return;
    this.tiltOn = on;
    this.root.classList.toggle('tilt', on);
  }

  /** Shift buttons beside the pedals while the gearbox is manual. */
  setManual(on: boolean) { this.root.querySelector<HTMLElement>('.shift')!.hidden = !on; }

  /** Edge events are consumed once per physics tick. */
  takeShifts(): { up: boolean; down: boolean } {
    const r = { up: this.state.shiftUp, down: this.state.shiftDown };
    this.state.shiftUp = this.state.shiftDown = false;
    return r;
  }
}

/** Touch-first device (phone/tablet) or a touch actually used: show the on-screen controls. */
export function wantsTouch(): boolean {
  return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1 && !matchMedia('(pointer: fine)').matches;
}
