// The garage's Interior section and the cockpit view settings as HTML. Every choice is data-act="ci" data-k=<Cabin key>, every
// view setting data-act="cv" data-k=<CockpitView key>; menu.ts stores them and main.ts shows them.
import { CABINS, CAGES, DASH_TOYS, FABRICS, GAUGE_NAMES, HANGERS, HARNESS, KNOBS, MIRROR_NAMES, PEDALS, PODS, SEAT_NAMES, SHIFTERS, TRIMS, VIEW_RANGES, WHEELS_ST, WRAPS, type Cabin, type CockpitView } from './cabin-data';
import { PART_COLOURS } from './custom-data';
import { btn, choices } from './ui/kit';
import { L } from './ui/text';

/** tabs with the camera inside: 'in:<yaw>,<pitch>' in degrees from the driver's eyes (yaw to the passenger's side is +) */
export const CABIN_TABS = [
  { id: 'i-cabin', label: 'Cabin', cam: 'in:18,-17' }, { id: 'i-wheel', label: 'Steering wheel', cam: 'in:0,-24' }, { id: 'i-gauges', label: 'Instruments', cam: 'in:4,-12' }, { id: 'i-seats', label: 'Seats and belts', cam: 'in:68,-34' },
  { id: 'i-controls', label: 'Gear lever and pedals', cam: 'in:32,-42' }, { id: 'i-extras', label: 'Cage and extras', cam: 'in:24,2' }, { id: 'i-view', label: 'Driving position', cam: 'in:0,-5' },
] as const;
const DARK = ['#0d0e10', '#1b1b1e', '#2a2a2f', '#4a4d55', '#e9e6df', '#d9c7a3', '#a8703a', '#7a5230', '#5a2f1c', '#7a1712', '#c0160f', '#ff6a00', '#e6c619', '#1f5d3a', '#14b8a6', '#1d3f8f', '#1d4ed8', '#4b2a7a', '#d946a8'];
const LIGHTS = ['', '#ff2d2d', '#ff7a1a', '#ffd23f', '#3ddc84', '#22d3ee', '#2a7dff', '#b14dff', '#ff4fb0', '#ffffff'];
const BRIGHT = ['', '#f2f3f5', '#ff3b22', '#ff8a1f', '#ffd23f', '#39ff9a', '#38bdf8', '#b98cff'];
type K = keyof Cabin;
const chips = (k: K, names: Record<string, string>, cur: string) => choices('ci', Object.entries(names).map(([v, n]) => ({ v, label: L(n), on: v === cur })), k);
const sw = (k: K, cur: string, list = DARK) => `<div class="sws">${list.map((c) => `<button type="button" class="sw${c ? '' : ' off'}${c === cur ? ' on' : ''}"${c ? ` style="background:${c}"` : ''} data-act="ci" data-k="${k}" data-v="${c}" aria-label="${c || L('As built')}"></button>`).join('')}<label class="sw custom" aria-label="${L('Any colour')}"><input type="color" data-ci="${k}" value="${cur || '#888888'}" /></label></div>`;
/** one group of the strip along the bottom of the garage */
const g = (title: string, body: string, small = '') => `<div class="grp"><h3>${title}${small ? ` <small>${small}</small>` : ''}</h3>${body}</div>`;

export function cabinTab(id: string, c: Cabin): string {
  switch (id) {
    case 'i-cabin': return g(L('Cabin'), chips('cabin', CABINS, c.cabin)) + g(L('Cabin colour'), sw('dashColor', c.dashColor, ['', ...DARK])) + g(L('Trim'), chips('trim', TRIMS, c.trim)) + g(L('Trim colour'), sw('trimColor', c.trimColor, ['#ffffff', ...DARK]))
      + g(L('Carpet'), sw('carpet', c.carpet)) + g(L('Roof lining'), sw('lining', c.lining)) + g(L('Light strips'), sw('ambient', c.ambient, LIGHTS)) + g(L('Stars in the roof'), choices('ci', [{ v: 'false', label: L('Off'), on: !c.stars }, { v: 'true', label: L('On'), on: !!c.stars }], 'stars'));
    case 'i-wheel': return g(L('Steering wheel'), chips('wheel', WHEELS_ST, c.wheel)) + g(L('Size'), `<input type="range" data-ci="wheelSize" aria-label="${L('Size')}" min="0.88" max="1.12" step="0.02" value="${c.wheelSize}" />`, `${Math.round(c.wheelSize * 100)} %`)
      + g(L('Grip'), chips('wrap', WRAPS, c.wrap)) + g(L('Grip colour'), sw('wrapColor', c.wrapColor)) + g(L('Stitching'), sw('stitch', c.stitch, ['', ...PART_COLOURS])) + g(L('Centre mark'), sw('mark', c.mark, ['', ...PART_COLOURS]));
    case 'i-gauges': return g(L('Instruments'), chips('gauges', GAUGE_NAMES, c.gauges)) + g(L('Display colour'), sw('gaugeColor', c.gaugeColor, BRIGHT)) + g(L('Extra gauges'), chips('pods', PODS, c.pods));
    case 'i-seats': return g(L('Seats'), chips('seats', SEAT_NAMES, c.seats)) + g(L('Sides'), chips('seatMat', FABRICS, c.seatMat)) + g(L('Colour'), sw('seatColor', c.seatColor)) + g(L('Middle'), chips('insertMat', FABRICS, c.insertMat)) + g(L('Colour'), sw('insertColor', c.insertColor))
      + g(L('Belts'), chips('harness', HARNESS, c.harness)) + (c.harness === 'none' ? '' : g(L('Colour'), sw('harnessColor', c.harnessColor, PART_COLOURS)));
    case 'i-controls': return g(L('Gear lever'), chips('shifter', SHIFTERS, c.shifter)) + g(L('Knob'), chips('knob', KNOBS, c.knob)) + g(L('Colour'), sw('knobColor', c.knobColor)) + g(L('Pedals'), chips('pedals', PEDALS, c.pedals));
    case 'i-extras': return g(L('Roll cage'), chips('cage', CAGES, c.cage)) + (c.cage === 'none' ? '' : g(L('Colour'), sw('cageColor', c.cageColor, PART_COLOURS))) + g(L('Inner mirror'), chips('mirror', MIRROR_NAMES, c.mirror)) + g(L('On the mirror'), chips('hanger', HANGERS, c.hanger))
      + g(L('On the dashboard'), chips('toy', DASH_TOYS, c.toy)) + g(L('Start over'), btn(L('Interior as built'), 'ci-reset'));
    default: return '';
  }
}

/** seat, eyes and what is drawn in the cockpit view: made for people who play with a steering wheel */
export function viewPanel(v: CockpitView): string {
  const line = (label: string, text: string, control: string) => `<div class="cv-row"><span>${label} <small>${text}</small></span>${control}</div>`;
  const r = (k: keyof typeof VIEW_RANGES, label: string, step: number, text: string) => line(label, text, `<input type="range" data-cv="${k}" aria-label="${label}" min="${VIEW_RANGES[k][0]}" max="${VIEW_RANGES[k][1]}" step="${step}" value="${v[k]}" />`);
  const on = (k: keyof CockpitView, label: string, a: string, b: string) => line(label, '', choices('cv', [{ v: 'true', label: a, on: !!v[k] }, { v: 'false', label: b, on: !v[k] }], k));
  const cm = (x: number) => `${x > 0 ? '+' : ''}${Math.round(x * 100)} cm`, pc = (x: number) => `${Math.round(x * 100)} %`;
  return g(L('Seat'), r('seatZ', L('Forward and back'), 0.01, cm(v.seatZ)) + r('seatY', L('Height'), 0.01, cm(v.seatY)) + r('seatX', L('Sideways'), 0.01, cm(v.seatX)) + r('tilt', L('Look up and down'), 1, `${v.tilt}°`))
    + g(L('View'), r('fov', L('Field of view'), 1, `${v.fov}°`) + r('look', L('Look into corners'), 0.05, pc(v.look)) + r('motion', L('Head movement'), 0.05, pc(v.motion)) + r('horizon', L('Hold the horizon'), 0.05, pc(v.horizon)))
    + g(L('Your steering wheel'), on('wheel', L('Wheel in the car'), L('Shown'), L('Hidden')) + on('arms', L('Arms'), L('Shown'), L('Hidden')) + line(L('Turns with'), '', choices('cv', ([[0, L('My wheel')], [360, '360°'], [540, '540°'], [900, '900°']] as const).map(([d, label]) => ({ v: d, label, on: v.wheelRange === d })), 'wheelRange')))
    + g(L('Display'), on('hud', L('Dials on the screen'), L('Shown'), L('Only in the car')) + on('mph', L('Speed in'), 'mph', 'km/h') + btn(L('Standard position'), 'cv-reset'));
}
