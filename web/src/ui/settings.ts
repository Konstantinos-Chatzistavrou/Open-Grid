// Settings: the sections at the left, one page of rows at the right. Controls is the same frame around controls-menu.ts.
import type { Menu } from '../menu';
import type { ColorblindMode, UiScale } from '../accessibility';
import { PRESET_INFO, type Preset } from '../assists';
import { viewPanel } from '../cabin-menu';
import { LANGS, getLang } from '../i18n';
import { btn, choices, esc, frame, onOff, row, section, tabs } from './kit';
import { account } from './profile';
import { RULES, rivals } from './race';
import { L } from './text';

export type SettingsTab = 'picture' | 'sound' | 'driving' | 'access' | 'account' | 'about';
const page = (...sections: string[]) => sections.join('');
const opts = (...rows: string[]) => `<div class="opts">${rows.join('')}</div>`;

const CAMERAS: [string, string][] = [['chase', 'Behind'], ['far', 'Far'], ['cinematic', 'Film'], ['drift', 'Drift'], ['free', 'Free'], ['hood', 'Bonnet'], ['cockpit', 'Cockpit'], ['bumper', 'Bumper'], ['orbit', 'Around']];

function picture(m: Menu) {
  const racing = m.settingsFrom === 'pause';
  const q = (['auto', 'max', 'ultra', 'high', 'medium', 'low', 'potato'] as const).map((k) => ({ v: k, label: L({ auto: 'Automatic', max: 'Maximum', ultra: 'Ultra', high: 'High', medium: 'Medium', low: 'Low', potato: 'Lowest' }[k]), on: m.gfx === k }));
  return page(opts(
    racing ? row(L('Quality'), `<span class="fixed">${L('Change it from the home screen')}</span>`) : row(L('Quality'), choices('gfx', q), esc(m.gfxNote) || L('Automatic measures this device once')),
    row(L('Frame rate limit'), choices('fps-cap', (['auto', '30', '60', '120', 'unlimited'] as const).map((k) => ({ v: k, label: k === 'auto' ? L('Automatic') : k === 'unlimited' ? L('None') : k, on: m.fpsCap === k }))), L('A lower limit saves battery and heat; driving stays just as exact')),
    racing ? '' : row(L('Measure this device'), btn(L('Start'), 'bench'), L('Drives a fixed route in every quality and recommends one')),
    row(L('Camera'), choices('cam-mode', CAMERAS.map(([v, label]) => ({ v, label: L(label), on: m.camMode === v }))), L('Drag to look around while driving; C changes the camera')),
    row(L('Rear mirror'), onOff('mirror', m.mirror), L('Off saves a few frames a second'))),
  section(L('Cockpit'), viewPanel(m.cockpitView)));
}
const sound = (m: Menu) => opts(
  row(L('Engine sound'), choices('audio-engine', [{ v: 'real_samples', label: L('Recorded'), on: m.audioEngineMode === 'real_samples' }, { v: 'engine_sim', label: L('Simulated'), on: m.audioEngineMode === 'engine_sim' }]), m.audioEngineMode === 'real_samples' ? L('Recordings of real cars') : L('Calculated from the engine, its intake and its exhaust')),
  row(L('Music'), onOff('music', m.musicOn), L('Follows your speed and the police')),
  row(L('Spotter'), onOff('spotter', m.spotterOn), L('A voice that tells you who is beside you, and the flags')),
  row(L('Car radio'), btn(L('Next station'), 'radio-next'), esc(m.radioLabel)));

function driving(m: Menu) {
  const a = m.assists, three = (act: string, cur: string, list: [string, string][]) => choices(act, list.map(([v, label]) => ({ v, label: L(label), on: cur === v })));
  const P: Record<Preset, string> = { beginner: 'Beginner', intermediate: 'Intermediate', expert: 'Expert', custom: 'Own mix' };
  return page(opts(
    row(L('Help'), three('as-preset', a.preset, (Object.keys(P) as Preset[]).map((k) => [k, P[k]])), L(PRESET_INFO[a.preset])),
    row(L('Steering help'), three('as-sa', a.steeringAssist, [['off', 'Off'], ['sim', 'Light'], ['assisted', 'Strong']]), L('Keeps the front tyres gripping with keys, pad or touch. A steering wheel is never changed')),
    row(L('Braking help'), three('as-ba', a.brakingAssist, [['off', 'Off'], ['low', 'Late'], ['high', 'Always']]), L('Brakes for corners that you take too fast')),
    row(L('ABS'), three('as-abs', a.abs, [['off', 'Off'], ['weak', 'Weak'], ['default', 'On']]), L('Stops the wheels locking under braking')),
    row(L('Traction control'), choices('as-tc', [0, 1, 2, 3, 4, 5].map((n) => ({ v: n, label: n ? String(n) : L('Off'), on: a.tc === n }))), L('Cuts power when the driven wheels spin; 5 acts first')),
    row(L('Stability control'), onOff('as-esc', a.stability), L('Brakes single wheels to stop a spin')),
    row(L('Countersteer'), three('as-cs', a.countersteer, [['off', 'Off'], ['weak', 'Weak'], ['strong', 'Strong']]), L('Steers into a slide for you')),
    row(L('Gearbox'), three('as-gb', a.gearbox, [['auto', 'Automatic'], ['manual', 'Manual']]), L('Manual: Q and E, the shoulder buttons or paddles')),
    row(L('Clutch'), three('as-ac', a.autoClutch, [['perfect', 'Automatic'], ['off', 'My own pedal']]), L('Your own only with a wheel that has a clutch pedal')),
    row(L('Driving line'), three('as-line', a.line, [['off', 'Off'], ['braking', 'Braking points'], ['full', 'All of it']]), L('Blue: keep going. Yellow: lift. Red: brake'))),
  m.settingsFrom === 'pause' ? '' : section(L('Races'), opts(
    row(L('After a crash'), choices('realism', [{ v: '1', label: L('Out'), on: m.sel.realism }, { v: '0', label: L('Carry on'), on: !m.sel.realism }]), m.sel.realism ? RULES.realism() : RULES.respawn()), rivals(m))),
  m.settingsFrom === 'pause' ? '' : section(L('Try everything'), opts(
    row(L('Everything free'), onOff('toggle-testing', m.sp.testingMode), L('All cars, parts and engines without paying, for trying out')),
    row(L('Straight to'), `<div class="acts">${btn(L('Free roam'), 'start-test-free')}${btn(L('Garage'), 'start-test-garage')}</div>`, L('Turns it on and starts')))));
}
const access = (m: Menu) => opts(
  row(L('Language'), choices('lang', LANGS.map((l) => ({ v: l.code, label: l.native, on: getLang() === l.code })))),
  row(L('Colours'), choices('a11y-cb', ([['off', 'Standard'], ['protanopia', 'Red-blind'], ['deuteranopia', 'Green-blind'], ['tritanopia', 'Blue-blind']] as [ColorblindMode, string][]).map(([v, label]) => ({ v, label: L(label), on: m.a11y.colorblind === v }))), L('For the driving line and the map')),
  row(L('Size of the race display'), choices('a11y-scale', ([0.85, 1, 1.15, 1.3] as UiScale[]).map((v) => ({ v, label: `${Math.round(v * 100)} %`, on: m.a11y.uiScale === v })))),
  row(L('Walk in the garage'), onOff('nr-walk', m.nr.walkableGarage), L('Get out and walk around your car')));

const link = (name: string, href: string, about: string) => `<div class="opt"><div class="opt-name"><b>${name}</b><small>${about}</small></div><div class="opt-val"><a class="source-link" href="${href}" target="_blank" rel="noopener noreferrer">${L('Open')}</a></div></div>`;
const about = (m: Menu) => page(`<p>${L('Open Grid is a free racing simulator without advertising. Its source is open to everybody.')}</p>`, opts(
  link('Discord', 'https://discord.gg/RhKdTvAdf', L('Talk to other drivers and to us')), link('YouTube', 'https://youtube.com/@open_grid_motorsport', L('Films from the game')),
  link('GitHub', 'https://github.com/Konstantinos-Chatzistavrou/Open-Grid', L('Source, bugs and ideas')), link('Patreon', 'https://www.patreon.com/Open_Grid', L('Help to pay for the servers')),
  link(L('Privacy'), '/privacy.html', L('What we store and why')), link(L('Terms'), '/terms.html', L('The rules of the service')),
  link(L('Credits'), 'https://github.com/Konstantinos-Chatzistavrou/Open-Grid/blob/main/CREDITS.md', L('Maps © OpenStreetMap contributors; cars, sounds and fonts'))),
section(L('Telemetry'), opts(row('SimHub', choices('simhub', [{ v: '1', label: L('On'), on: m.simhubOn }, { v: '0', label: L('Off'), on: !m.simhubOn }]), L('Sends the car’s data to a dashboard on this computer')),
  row('MoTeC', btn(L('Save'), 'export-motec'), m.telemetrySamples ? L('{n} s recorded', { n: Math.round(m.telemetrySamples / 60) }) : L('Drive first, then save the laps for analysis')))));

const PAGES: [SettingsTab | 'controls', string][] = [['picture', 'Picture'], ['sound', 'Sound'], ['controls', 'Controls and wheel'], ['driving', 'Driving help'], ['access', 'Language and access'], ['account', 'Account'], ['about', 'About']];
const shell = (cur: string, back: string, body: string, foot = '') => frame({ name: 'settings', cls: 'plain settings-card', title: L('Settings'), back: { act: back }, tabs: tabs('settab', PAGES.map(([v, label]) => ({ v, label: L(label) })), cur, 'side'),
  body: `<div class="page" data-scroll="settings-${cur}">${body}</div>`, foot });

export const settings = (m: Menu) => shell(m.settingsTab, 'settings-back', { picture, sound, driving, access, account, about }[m.settingsTab](m));
export const controls = (m: Menu) => shell('controls', 'c-back', m.ctl?.html() ?? '', m.ctl?.cal ? '' : btn(L('Reset all controls'), 'c-reset'));
