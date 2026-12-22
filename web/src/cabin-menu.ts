// The garage's Interior section and the cockpit view settings as HTML. Every choice is data-act="ci" data-k=<Cabin key>, every
// view setting data-act="cv" data-k=<CockpitView key>; menu.ts stores them and main.ts shows them.
import { CABINS, CAGES, DASH_TOYS, FABRICS, GAUGE_NAMES, HANGERS, HARNESS, KNOBS, MIRROR_NAMES, PEDALS, PODS, SEAT_NAMES, SHIFTERS, TRIMS, VIEW_RANGES, WHEELS_ST, WRAPS, type Cabin, type CockpitView } from './cabin-data';
import { PART_COLOURS } from './custom-data';

/** tabs with the camera inside: 'in:<yaw>,<pitch>' in degrees from the driver's eyes (yaw to the passenger's side is +) */
export const CABIN_TABS = [
  { id: 'i-cabin', label: 'Cabin & Trim', cam: 'in:18,-17' }, { id: 'i-wheel', label: 'Steering Wheel', cam: 'in:0,-24' }, { id: 'i-gauges', label: 'Instruments', cam: 'in:4,-12' }, { id: 'i-seats', label: 'Seats & Belts', cam: 'in:68,-34' },
  { id: 'i-controls', label: 'Shifter & Pedals', cam: 'in:32,-42' }, { id: 'i-extras', label: 'Cage & Extras', cam: 'in:24,2' }, { id: 'i-view', label: 'Driving Position', cam: 'in:0,-5' },
] as const;
const DARK = ['#0d0e10', '#1b1b1e', '#2a2a2f', '#4a4d55', '#e9e6df', '#d9c7a3', '#a8703a', '#7a5230', '#5a2f1c', '#7a1712', '#c0160f', '#ff6a00', '#e6c619', '#1f5d3a', '#14b8a6', '#1d3f8f', '#1d4ed8', '#4b2a7a', '#d946a8'];
const LIGHTS = ['', '#ff2d2d', '#ff7a1a', '#ffd23f', '#3ddc84', '#22d3ee', '#2a7dff', '#b14dff', '#ff4fb0', '#ffffff'];
const BRIGHT = ['', '#f2f3f5', '#ff3b22', '#ff8a1f', '#ffd23f', '#39ff9a', '#38bdf8', '#b98cff'];
type K = keyof Cabin;
const chips = (k: K, names: Record<string, string>, cur: string) => `<div class="chips">${Object.entries(names).map(([id, n]) => `<button class="chip ${id === cur ? 'on' : ''}" data-act="ci" data-k="${k}" data-v="${id}">${n}</button>`).join('')}</div>`;
const sw = (k: K, cur: string, list = DARK) => `<div class="sws">${list.map((c) => c ? `<button class="sw ${c === cur ? 'on' : ''}" style="background:${c}" data-act="ci" data-k="${k}" data-v="${c}" aria-label="${c}"></button>` : `<button class="sw off ${cur === '' ? 'on' : ''}" data-act="ci" data-k="${k}" data-v="" aria-label="As built">✕</button>`).join('')}<label class="sw custom" title="Any colour"><input type="color" data-ci="${k}" value="${cur || '#888888'}" /></label></div>`;
const h = (t: string, small = '') => `<h3>${t}${small ? ` <small class="dim">${small}</small>` : ''}</h3>`;

export function cabinTab(id: string, c: Cabin): string {
  switch (id) {
    case 'i-cabin': return `${h('Cabin', 'a whole new interior, fitted to this body')}${chips('cabin', CABINS, c.cabin)}
      ${h('Factory Cabin Colour', '✕ = as built')}${sw('dashColor', c.dashColor, ['', ...DARK])}
      ${h('Trim')}${chips('trim', TRIMS, c.trim)}${h('Trim Colour')}${sw('trimColor', c.trimColor, ['#ffffff', ...DARK])}
      ${h('Carpet')}${sw('carpet', c.carpet)}${h('Headliner')}${sw('lining', c.lining)}
      ${h('Ambient Light')}${sw('ambient', c.ambient, LIGHTS)}
      ${h('Starlight Roof')}<div class="chips"><button class="chip ${c.stars ? '' : 'on'}" data-act="ci" data-k="stars" data-v="false">Off</button><button class="chip ${c.stars ? 'on' : ''}" data-act="ci" data-k="stars" data-v="true">On</button></div>`;
    case 'i-wheel': return `${h('Steering Wheel')}${chips('wheel', WHEELS_ST, c.wheel)}
      ${h('Size', `${Math.round(c.wheelSize * 100)} %`)}<input type="range" data-ci="wheelSize" min="0.88" max="1.12" step="0.02" value="${c.wheelSize}" style="width:100%" />
      ${h('Grip')}${chips('wrap', WRAPS, c.wrap)}${sw('wrapColor', c.wrapColor)}
      ${h('Stitching', '✕ = grey')}${sw('stitch', c.stitch, ['', ...PART_COLOURS])}${h('Centre Mark')}${sw('mark', c.mark, ['', ...PART_COLOURS])}`;
    case 'i-gauges': return `${h('Instrument Cluster', 'live: driven by the engine')}${chips('gauges', GAUGE_NAMES, c.gauges)}${h('Display Colour', '✕ = standard')}${sw('gaugeColor', c.gaugeColor, BRIGHT)}${h('Extra Gauges')}${chips('pods', PODS, c.pods)}`;
    case 'i-seats': return `${h('Seats')}${chips('seats', SEAT_NAMES, c.seats)}${h('Bolsters')}${chips('seatMat', FABRICS, c.seatMat)}${sw('seatColor', c.seatColor)}
      ${h('Centre Panels')}${chips('insertMat', FABRICS, c.insertMat)}${sw('insertColor', c.insertColor)}${h('Belts')}${chips('harness', HARNESS, c.harness)}${c.harness === 'none' ? '' : sw('harnessColor', c.harnessColor, PART_COLOURS)}`;
    case 'i-controls': return `${h('Gear Lever', 'moves with your gearbox')}${chips('shifter', SHIFTERS, c.shifter)}${h('Knob')}${chips('knob', KNOBS, c.knob)}${sw('knobColor', c.knobColor)}${h('Pedals')}${chips('pedals', PEDALS, c.pedals)}`;
    case 'i-extras': return `${h('Roll Cage')}${chips('cage', CAGES, c.cage)}${c.cage === 'none' ? '' : sw('cageColor', c.cageColor, PART_COLOURS)}${h('Inner Mirror', 'live rear view')}${chips('mirror', MIRROR_NAMES, c.mirror)}${h('On the Mirror')}${chips('hanger', HANGERS, c.hanger)}${h('On the Dash')}${chips('toy', DASH_TOYS, c.toy)}
      <h3>Start Over</h3><div class="chips"><button class="chip" data-act="ci-reset">Factory interior</button></div>`;
    default: return '';
  }
}

/** seat, eyes and what is drawn in the cockpit view: made for people who play with a steering wheel */
export function viewPanel(v: CockpitView): string {
  const line = (label: string, text: string, control: string, hint = '') => `<div class="cv-row" title="${hint}"><span>${label}</span><b>${text}</b>${control}</div>`;
  const r = (k: keyof typeof VIEW_RANGES, label: string, step: number, text: string, hint = '') => line(label, text, `<input type="range" data-cv="${k}" aria-label="${label}" min="${VIEW_RANGES[k][0]}" max="${VIEW_RANGES[k][1]}" step="${step}" value="${v[k]}" />`, hint);
  const on = (k: keyof CockpitView, label: string, a: string, b: string) => line(label, '', `<div class="chips"><button class="chip ${v[k] ? 'on' : ''}" data-act="cv" data-k="${k}" data-v="true">${a}</button><button class="chip ${v[k] ? '' : 'on'}" data-act="cv" data-k="${k}" data-v="false">${b}</button></div>`);
  const cm = (x: number) => `${x > 0 ? '+' : ''}${Math.round(x * 100)} cm`, pc = (x: number) => `${Math.round(x * 100)} %`;
  return `${h('Seat')}${r('seatZ', 'Forward / back', 0.01, cm(v.seatZ))}${r('seatY', 'Height', 0.01, cm(v.seatY))}${r('seatX', 'Sideways', 0.01, cm(v.seatX))}${r('tilt', 'Look up / down', 1, `${v.tilt}°`)}
    ${h('View', 'vertical angle: smaller = life-size on a near screen')}${r('fov', 'Field of view', 1, `${v.fov}°`)}${r('look', 'Look into corners', 0.05, pc(v.look))}${r('motion', 'Head movement', 0.05, pc(v.motion))}${r('horizon', 'Hold the horizon', 0.05, pc(v.horizon))}
    ${h('Your steering wheel')}${on('wheel', 'Wheel in the car', 'Shown', 'Hidden')}${on('arms', 'Arms', 'Shown', 'Hidden')}
    ${line('Turns with', '', `<div class="chips">${[[0, 'My wheel 1:1'], [360, '360°'], [540, '540°'], [900, '900°']].map(([d, n]) => `<button class="chip ${v.wheelRange === d ? 'on' : ''}" data-act="cv" data-k="wheelRange" data-v="${d}">${n}</button>`).join('')}</div>`)}
    ${h('Display')}${on('hud', 'On-screen dials', 'Shown', 'Cockpit only')}${on('mph', 'Speed in', 'mph', 'km/h')}
    <div class="chips" style="margin-top:10px"><button class="chip" data-act="cv-reset">Standard position</button></div>`;
}
