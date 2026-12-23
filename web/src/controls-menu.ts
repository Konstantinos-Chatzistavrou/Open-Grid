// The Controls screen: every input device in one place.
//   devices     what is connected and which one drives (the last one touched)
//   keyboard    the key list
//   controller  Xbox / PlayStation / Switch / generic layout with that pad's own button names, vibration
//   wheel       calibration wizard (axes, pedals, paddles, buttons, H-shifter gates), rotation, the car's lock-to-lock,
//               force feedback: connect (WebHID), strength, safety cap, direction, test pulse
//   phone       touch pad or tilt steering, recentre, vibration
// Rendered by Menu (menu.ts) as HTML; live readouts (pedal bars, calibration feedback) update every frame in tick().
import { Calibration } from './calibrate';
import { PAD_BINDINGS, PAD_LABELS, axisValue, classify, defaultSettings, deviceKey, type PadFamily } from './devices';
import { ForceFeedback } from './ffb';
import type { BindAction, Input } from './input';
import { btn, choices, esc, note, onOff, row, section } from './ui/kit';
import { L } from './ui/text';

const FAMILY_NAME: Record<PadFamily, string> = { xbox: 'Xbox', playstation: 'PlayStation', switch: 'Switch Pro', generic: 'Generic' };
const ROTATIONS = [270, 540, 900, 1080];
const LOCKS = [360, 540, 720, 900];
type RumblePad = Gamepad & { vibrationActuator?: { playEffect(t: string, o: object): Promise<unknown> } };

export class ControlsUi {
  cal: Calibration | null = null;
  note = '';
  /** pad family whose layout is shown (follows the pad in use; chips switch it) */
  layout: PadFamily | null = null;
  private wheelIndex = -1;

  constructor(private input: Input, readonly ffb: ForceFeedback, private rerender: () => void, private gears: () => number) {
    ffb.onChange = () => { this.applyRange(); this.rerender(); };
    addEventListener('gamepadconnected', () => this.rerender());
    addEventListener('gamepaddisconnected', () => this.rerender());
  }

  private pads() { return (navigator.getGamepads?.() ?? []).filter((p): p is Gamepad => !!p && p.connected); }
  private wheelPad(): Gamepad | null {
    const ws = this.pads().filter((p) => classify(p).kind === 'wheel');
    return ws.find((p) => p.index === this.wheelIndex) ?? ws[0] ?? null;
  }
  private s() { return this.input.settings; }
  private save() { this.input.saveSettings(); }
  /** Hardware rotation range = the rotation setting (soft lock at the car's lock is done by the force feedback). */
  applyRange() {
    const w = this.wheelPad();
    if (w && this.ffb.driver) void this.ffb.setRange(this.input.rotation(w));
  }

  get calibrating() { return !!this.cal; }

  html(): string {
    const s = this.s(), pads = this.pads();
    if (this.cal) return this.wheelHtml();
    const dev = (on: boolean, name: string, about: string) => `<p class="dev${on ? ' on' : ''}"><b>${name}</b><small>${about}</small></p>`;
    const devices = [dev(this.input.device === 'keys', L('Keyboard'), L('always on'))];
    for (const p of pads) {
      const c = classify(p), live = (this.input.device === 'pad' || this.input.device === 'wheel') && this.input.activeIndex === p.index;
      devices.push(dev(live, c.kind === 'wheel' ? esc(c.model.name) : L('{name} controller', { name: FAMILY_NAME[c.family] }), esc(p.id.slice(0, 64))));
    }
    const touch = matchMedia('(pointer: coarse)').matches;
    if (touch) devices.push(dev(this.input.device === 'touch', L('Touch screen'), s.touchSteering === 'tilt' ? L('steer by tilting') : L('steer with the pad on the screen')));

    // Full remappable Keyboard & Controller actions (console-cert accessibility requirement)
    const ACTIONS: { id: BindAction; label: string; pad?: boolean }[] = [
      { id: 'throttle', label: 'Throttle', pad: true },
      { id: 'brake', label: 'Brake and reverse', pad: true },
      { id: 'steerLeft', label: 'Steer left' },
      { id: 'steerRight', label: 'Steer right' },
      { id: 'shiftUp', label: 'Shift up', pad: true },
      { id: 'shiftDown', label: 'Shift down', pad: true },
      { id: 'handbrake', label: 'Handbrake', pad: true },
      { id: 'lineLock', label: 'Line lock (front brakes: burnout)', pad: true },
      { id: 'clutch', label: 'Clutch', pad: true },
      { id: 'reset', label: 'Back on the road', pad: true },
      { id: 'camera', label: 'Camera', pad: true },
      { id: 'lights', label: 'Lights', pad: true },
      { id: 'flash', label: 'Challenge a rival', pad: true },
      { id: 'stake', label: 'Change the stake', pad: true },
      { id: 'board', label: 'Tables of the zones', pad: true },
      { id: 'photo', label: 'Photo', pad: true },
      { id: 'replay', label: 'Replay', pad: true },
      { id: 'carMeet', label: 'Car meet', pad: true },
      { id: 'stepOut', label: 'Get out and walk', pad: true },
      { id: 'interact', label: 'Join a race on the street', pad: true },
      { id: 'hud', label: 'Hide the display', pad: true },
      { id: 'map', label: 'Map' },
      { id: 'garage', label: 'Menu' },
      { id: 'pause', label: 'Pause', pad: true },
    ];
    const fmtKey = (code: string) => code.replace(/^Key/, '').replace(/^Digit/, '');
    const listen = this.input.listeningBind;
    const bind = (act: string, id: string, label: string, wait: boolean, now: string, ask: string) =>
      `<div class="bind${wait ? ' listen' : ''}"><span>${L(label)}</span>${btn(wait ? ask : esc(now), act, { v: id })}</div>`;
    const keys = ACTIONS.map((a) => bind('c-rebind-key', a.id, a.label, listen?.kind === 'key' && listen.action === a.id, fmtKey(this.input.keyBinds[a.id]), L('Press a key'))).join('');

    // controller: every button can be changed, shown with the names printed on that pad
    const fam = this.layout ?? (this.input.device === 'pad' ? this.input.family : (pads.map((p) => classify(p)).find((c) => c.kind === 'pad') as { family: PadFamily } | undefined)?.family ?? 'xbox');
    const names = Object.values(PAD_LABELS[fam]), nameOf = (i: number) => (i < 0 ? L('None') : names[i] ?? ({ 12: 'D-pad ↑', 13: 'D-pad ↓', 14: 'D-pad ←', 15: 'D-pad →' } as Record<number, string>)[i] ?? L('Button {n}', { n: i }));
    const binds = ACTIONS.filter((a) => a.pad).map((a) => bind('c-rebind-pad', a.id, a.label, listen?.kind === 'pad' && listen.action === a.id, nameOf(this.input.padBinds[a.id]), L('Press a button'))).join('');
    const phone = section(L('Phone and tablet'), `<div class="opts">
      ${row(L('Steering'), choices('c-tilt', [{ v: 0, label: L('Pad on the screen'), on: s.touchSteering === 'touch' }, { v: 1, label: L('Tilt the phone'), on: s.touchSteering === 'tilt' }]), L('35° of tilt is full lock'))}
      ${s.touchSteering === 'tilt' ? row(L('Straight ahead'), btn(L('Set now'), 'c-recentre'), L('Hold the phone the way you want to drive straight, then press')) : ''}
      ${row(L('Vibration'), onOff('c-haptics', s.haptics), L('On crashes and slides. iPhones do not allow it.'))}</div>`);
    return `${note(esc(this.note))}
      ${touch ? phone : ''}
      ${section(L('Connected'), devices.join('') + (pads.length ? '' : `<p class="dim">${L('Plug in a controller or a wheel and press a button on it.')}</p>`), L('The one you touched last drives'))}
      ${section(L('Controller'), `<div class="opts">${row(L('Button names'), choices('c-layout', (Object.keys(FAMILY_NAME) as PadFamily[]).map((f) => ({ v: f, label: FAMILY_NAME[f], on: f === fam }))))}
        ${row(L('Vibration'), onOff('c-vib', s.padVibration) + btn(L('Try it'), 'c-vibtest', { quiet: true }))}</div><div class="binds">${binds}</div>`)}
      ${section(L('Steering wheel'), this.wheelHtml())}
      ${section(L('Keyboard'), `<div class="binds">${keys}</div>`)}
      ${touch ? '' : phone}`;
  }

  private wheelHtml(): string {
    const s = this.s(), w = this.wheelPad();
    if (this.cal) {
      const st = this.cal.current;
      return `<p class="dim">${L('Step {n} of {all}', { n: this.cal.step + 1, all: this.cal.steps.length })}</p>
        <p class="cal-prompt">${esc(st?.prompt ?? '')}</p><p class="cal-live" id="c-live">${esc(this.cal.live)}</p>
        <div class="acts">${btn(L('Next'), 'c-next', { main: true })}${st?.optional ? btn(L('Skip'), 'c-skip') : ''}${btn(L('Cancel'), 'c-cancel', { quiet: true })}</div>`;
    }
    if (!w) return `<p class="dim">${L('Plug in a wheel and press a button on it.')}</p>${this.ffbHtml()}`;
    const c = classify(w), cal = s.calibration[deviceKey(w)], rot = this.input.rotation(w);
    const wheels = this.pads().filter((p) => classify(p).kind === 'wheel');
    const degrees = (act: string, list: number[], now: number) => choices(act, list.map((r) => ({ v: r, label: `${r}°`, on: r === now })));
    const meter = (label: string) => `<div><small>${label}</small><div class="bar"><i></i></div></div>`;
    return `${wheels.length > 1 ? choices('c-wheel', wheels.map((p) => ({ v: p.index, label: esc((classify(p) as { model: { name: string } }).model.name), on: p === w }))) : ''}
      <div class="meters" id="c-meters">${meter(L('Steering'))}${meter(L('Throttle'))}${meter(L('Brake'))}${meter(L('Clutch'))}</div>
      <div class="opts">
      ${row(esc(c.kind === 'wheel' ? c.model.name : w.id), btn(cal ? L('Calibrate again') : L('Calibrate wheel and pedals'), 'c-cal'), cal ? L('Calibrated') : L('Not calibrated: the pedals stay off until you do'))}
      ${row(L('Rotation of the wheel'), degrees('c-rot', ROTATIONS, rot), L('The range set on the wheel itself'))}
      ${row(L('Turn for full lock'), degrees('c-lock', LOCKS, s.wheelLockToLock), L('A road car needs about 720°'))}
      ${row(L('H-shifter'), onOff('c-hshift', s.hShifter), !s.hShifter ? L('Paddles or a sequential lever') : cal && Object.keys(cal.hShifter).length ? L('{n} gears known', { n: Object.keys(cal.hShifter).length }) : L('Calibrate again so the gears are known'))}
      </div>${this.ffbHtml()}`;
  }

  private ffbHtml(): string {
    const s = this.s(), f = this.ffb;
    const slider = (id: string, label: string, v: number) => row(label, `<div class="slide"><input id="${id}" type="range" aria-label="${label}" min="0" max="100" step="5" value="${Math.round(v * 100)}" /><b id="${id}-v">${Math.round(v * 100)}%</b></div>`);
    return `<h3>${L('Force feedback')}</h3><div class="opts">
      ${row(L('Connection'), ForceFeedback.available && !f.driver ? btn(L('Connect the wheel'), 'c-ffb') : '', esc(f.status))}
      ${row(L('Kind of wheel'), choices('c-ffbprof', ([['direct_drive', L('Direct drive')], ['belt', L('Belt')], ['gear', L('Gears')]] as const).map(([v, label]) => ({ v, label, on: s.ffbProfile === v }))))}
      ${slider('c-ffbs', L('Strength'), s.ffbStrength)}${slider('c-ffbm', L('Highest force'), s.ffbMax)}${slider('c-ffbd', L('Damping'), s.ffbDamper)}
      ${slider('c-ffbf', L('Friction'), s.ffbFriction)}${slider('c-ffbr', L('Road surface'), s.ffbRoadEffects)}
      ${f.driver ? row(L('Direction'), choices('c-ffbinv', [{ v: 0, label: L('Normal'), on: !s.ffbInvert }, { v: 1, label: L('Reversed'), on: s.ffbInvert }]) + btn(L('Push left'), 'c-ffbtest', { quiet: true }), L('The test must turn the wheel to the left')) : ''}</div>`;
  }

  /** Clicks on data-act="c-…" buttons. Returns true when handled. */
  click(act: string, v: string): boolean {
    const s = this.s();
    switch (act) {
      case 'c-layout': this.layout = v as PadFamily; break;
      case 'c-vib': s.padVibration = v === '1'; break;
      case 'c-vibtest': {
        const p = this.pads().find((x) => (x as RumblePad).vibrationActuator) as RumblePad | undefined;
        if (p) void p.vibrationActuator!.playEffect('dual-rumble', { startDelay: 0, duration: 400, weakMagnitude: 0.6, strongMagnitude: 0.8 }).catch(() => {});
        else this.note = 'No controller with vibration found (press a button on it first).';
        break;
      }
      case 'c-tilt':
        if (v === '1') {
          void this.input.enableTilt().then((ok) => {
            if (ok) { s.touchSteering = 'tilt'; this.note = ''; } else this.note = 'Motion sensors are blocked or missing: tilt steering is not available.';
            this.save(); this.rerender();
          });
          return true;
        }
        s.touchSteering = 'touch'; this.input.disableTilt(); break;
      case 'c-recentre': this.input.recentreTilt(); this.note = 'Tilt centre set.'; break;
      case 'c-haptics': s.haptics = v === '1'; if (s.haptics) navigator.vibrate?.(30); break;
      case 'c-wheel': this.wheelIndex = Number(v); break;
      case 'c-cal': {
        const w = this.wheelPad();
        if (!w) return true;
        this.cal = Calibration.forPad(w, s.hShifter, this.gears());
        this.input.suspended = true;
        this.note = '';
        break;
      }
      case 'c-next': if (this.cal && !this.cal.next()) this.note = 'Nothing detected yet for this step.'; else this.note = ''; this.finishIfDone(); break;
      case 'c-skip': this.cal?.skip(); this.finishIfDone(); break;
      case 'c-cancel': this.cal = null; this.input.suspended = false; this.note = 'Calibration cancelled.'; break;
      case 'c-rot': { const w = this.wheelPad(); if (w) { s.wheelRotation[deviceKey(w)] = Number(v); this.applyRange(); } break; }
      case 'c-lock': s.wheelLockToLock = Number(v); break;
      case 'c-hshift': s.hShifter = v === '1'; break;
      case 'c-ffb': void this.ffb.connect(true); return true;
      case 'c-ffbtest': this.ffb.testPulse(); return true;
      case 'c-ffbinv': s.ffbInvert = v === '1'; break;
      case 'c-ffbprof': {
        s.ffbProfile = v as 'direct_drive' | 'belt' | 'gear';
        if (v === 'direct_drive') { s.ffbStrength = 0.55; s.ffbMax = 0.75; s.ffbDamper = 0.18; s.ffbFriction = 0.12; s.ffbRoadEffects = 0.45; }
        else if (v === 'belt') { s.ffbStrength = 0.75; s.ffbMax = 0.9; s.ffbDamper = 0.35; s.ffbFriction = 0.25; s.ffbRoadEffects = 0.65; }
        else { s.ffbStrength = 0.9; s.ffbMax = 1.0; s.ffbDamper = 0.45; s.ffbFriction = 0.35; s.ffbRoadEffects = 0.85; }
        this.note = `✓ Applied ${v.replace('_', ' ')} FFB curve.`;
        break;
      }
      case 'c-rebind-key':
        this.input.listeningBind = { kind: 'key', action: v as BindAction, onDone: () => { this.note = `✓ Remapped ${v}.`; this.rerender(); } };
        this.note = `Press any key for "${v}" (Esc cancels)…`;
        break;
      case 'c-rebind-pad':
        this.input.listeningBind = { kind: 'pad', action: v as BindAction, onDone: () => { this.note = `✓ Remapped controller button for ${v}.`; this.rerender(); } };
        this.note = `Press any controller button for "${v}"…`;
        break;
      case 'c-reset': {
        Object.assign(s, defaultSettings());
        this.input.resetBinds();
        this.input.listeningBind = null;
        this.input.disableTilt();
        this.note = 'Controls & remappings reset to defaults.';
        break;
      }
      default: return false;
    }
    this.save();
    this.rerender();
    return true;
  }

  private finishIfDone() {
    if (!this.cal?.done) return;
    this.s().calibration[this.cal.key] = this.cal.result;
    this.save();
    this.note = '✓ Wheel calibrated.';
    this.cal = null;
    this.input.suspended = false;
  }

  /** Slider moved. */
  slide(t: HTMLInputElement) {
    const s = this.s(), v = Number(t.value) / 100;
    if (t.id === 'c-ffbs') s.ffbStrength = v;
    else if (t.id === 'c-ffbm') s.ffbMax = v;
    else if (t.id === 'c-ffbd') s.ffbDamper = v;
    else if (t.id === 'c-ffbf') s.ffbFriction = v;
    else if (t.id === 'c-ffbr') s.ffbRoadEffects = v;
    else return;
    const out = document.getElementById(`${t.id}-v`);
    if (out) out.textContent = `${t.value}%`;
    this.save();
  }

  /** Leaving the screen: stop a calibration or rebind in progress. */
  leave() { if (this.cal) { this.cal = null; this.input.suspended = false; } this.input.listeningBind = null; this.note = ''; }

  /** Every frame while the screen is up. */
  tick() {
    this.input.pollPadRebind();
    if (this.cal) {
      const before = this.cal.step;
      this.cal.sample();
      if (this.cal.step !== before) { this.note = ''; this.finishIfDone(); this.rerender(); return; }
      const el = document.getElementById('c-live');
      if (el && el.textContent !== this.cal.live) el.textContent = this.cal.live;
      return;
    }
    const m = document.getElementById('c-meters'), w = this.wheelPad();
    if (!m || !w) return;
    const cal = this.input.cal(w), bars = m.querySelectorAll<HTMLElement>('.bar i');
    const span = cal.steer.full - cal.steer.rest;
    const steer = Math.abs(span) < 1e-3 ? 0 : ((w.axes[cal.steer.index] ?? cal.steer.rest) - cal.steer.rest) / span;   // +1 full left
    const st = Math.max(-1, Math.min(1, steer));
    bars[0].style.left = `${50 - Math.max(0, st) * 50}%`;
    bars[0].style.width = `${Math.abs(st) * 50}%`;
    [cal.throttle, cal.brake, cal.clutch].forEach((a, i) => { bars[i + 1].style.width = `${Math.round(axisValue(w, a) * 100)}%`; });
  }
}
