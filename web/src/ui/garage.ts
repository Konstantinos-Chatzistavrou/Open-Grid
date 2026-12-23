// The garage: the car fills the screen. Along the bottom the categories, above them the parts of the open one; the
// figures stand beside the car and show what the part under the pointer would change. On a phone the parts are a list
// at the side (landscape) or under the car (portrait).
import type { Menu } from '../menu';
import { CABIN_TABS, cabinTab, viewPanel } from '../cabin-menu';
import { brandOfCar, stockEngineOfCar } from '../brands';
import { applyMods, customOf, modsOf, partEffect, statsOf } from '../garage';
import { conditionOf, repairCostOf } from '../maintenance';
import { STARTER_CAR } from '../progression';
import { ACCENT_SWATCHES, AVATAR_PRESETS, EYE_COLORS, HAIR_COLORS, SKIN_TONES, SUIT_SWATCHES, VISOR_TINTS, type DriverAvatarProfile } from '../scene/garage/avatarCustomizer';
import { ENGINE_SWAPS, TURBOS, engineOf, serviceScheduleOf, type SwapId, type TurboId } from '../streetTuning';
import { carPicture } from './backdrop';
import { TAB_HTML } from './garageTabs';
import { me } from './home';
import { btn, choices, esc, fact, tabs } from './kit';
import { careerRow } from './market';
import { L } from './text';

export type GaragePillar = 'rides' | 'style' | 'cabin' | 'perf' | 'driver';
/** One zone of the car each; `cam` swings the camera onto it (azimuth, elevation, distance, or "in:" for the cabin). */
export const GTABS: { id: string; pillar: GaragePillar; label: string; cam: string }[] = [
  { id: 'paint', pillar: 'style', label: 'Paint', cam: '0.8,0.17,6.4' },
  { id: 'wraps', pillar: 'style', label: 'Livery', cam: '1.15,0.18,6.5' },
  { id: 'front', pillar: 'style', label: 'Front', cam: '0.28,0.10,5.2' },
  { id: 'hood', pillar: 'style', label: 'Bonnet', cam: '0.35,0.28,5.0' },
  { id: 'bodykit', pillar: 'style', label: 'Sides', cam: '1.38,0.10,5.4' },
  { id: 'doors', pillar: 'style', label: 'Doors', cam: '1.40,0.14,5.8' },
  { id: 'topside', pillar: 'style', label: 'Roof', cam: '2.55,0.42,6.0' },
  { id: 'wing', pillar: 'style', label: 'Wing', cam: '2.45,0.24,5.6' },
  { id: 'rear', pillar: 'style', label: 'Rear', cam: '2.92,0.12,5.2' },
  { id: 'wheels', pillar: 'style', label: 'Wheels', cam: '1.42,0.05,4.1' },
  { id: 'lights', pillar: 'style', label: 'Lights', cam: '0.35,0.10,5.6' },
  { id: 'exhaust', pillar: 'style', label: 'Exhaust and glass', cam: '2.95,0.08,4.6' },
  ...CABIN_TABS.map((t) => ({ ...t, pillar: 'cabin' as const })),
  { id: 'swaps', pillar: 'perf', label: 'Engine', cam: '0.58,0.23,6.0' },
  { id: 'boost', pillar: 'perf', label: 'Turbo', cam: '0.25,0.22,4.6' },
  { id: 'perf', pillar: 'perf', label: 'Upgrades', cam: '0.85,0.17,6.3' },
  { id: 'stance', pillar: 'perf', label: 'Suspension', cam: '1.45,0.04,4.8' },
  { id: 'care', pillar: 'perf', label: 'Service', cam: '0.58,0.20,5.6' },
  { id: 'driver', pillar: 'driver', label: 'Clothes', cam: '1.45,0.16,4.2' },
];
export const GARAGE_CAMS: { label: string; v: string }[] = [
  { label: 'Turning', v: 'orbit' }, { label: 'Three quarters', v: '0.8,0.17,6.5' }, { label: 'Front', v: '0,0.12,5.8' }, { label: 'Side', v: '1.57,0.08,6.2' },
  { label: 'Rear', v: '3.14,0.13,5.4' }, { label: 'Low', v: '1.35,0.03,4.8' }, { label: 'Above', v: '0.9,0.55,6.8' },
];

const tool = (label: string, act: string, on = false, extra = '') => `<button type="button" class="${on ? 'on' : ''}" data-act="${act}"${extra}>${label}</button>`;
const REV = (cls = '') => `<button type="button" class="g-rev-btn ${cls}" data-hold="g-rev">${L('Hold to rev')}</button>`;
const showUi = () => `<button type="button" class="g-show-ui-fab" data-act="g-hide-ui">${L('Show the menu')}</button>`;

/** What one can do with the car in the room, behind one button: camera, engine, lift, crane, walk, friends, radio. */
function tools(m: Menu) {
  const cam = GARAGE_CAMS[m.garageCamIdx % GARAGE_CAMS.length], rep = repairCostOf(conditionOf(m.maint, m.sel.car), m.maint.insured);
  const watching = m.party ? Math.max(0, m.party.members.length - 1) : 0;
  return `<div class="g-tools" ${m.garageToolsOpen ? '' : 'hidden'}>
    ${tool(`${L('Camera')}<small>${L(cam.label)}</small>`, 'g-cam-cycle')}${tool(L('Only the car'), 'g-hide-ui')}
    ${m.nr.walkableGarage ? tool(L('Walk around'), 'g-walk', m.garageWalkActive) : ''}
    ${tool(`<span class="lbl">${m.garageEngineOn ? L('Engine off') : L('Engine on')}</span>`, 'g-ignition', m.garageEngineOn, ' id="g-ign-btn"')}${REV()}
    ${tool(`${L('Engine sound')}<small>${m.audioEngineMode === 'real_samples' ? L('Recorded') : L('Simulated')}</small>`, 'audio-engine-toggle')}
    ${tool(L('Test bench'), 'g-dyno')}${tool(m.garageLiftActive ? L('Lower the car') : L('Lift the car'), 'g-lift', m.garageLiftActive)}${tool(m.garageCraneActive ? L('Park the crane') : L('Engine crane'), 'g-crane', m.garageCraneActive)}
    ${rep.pct > 0 ? tool(L('Repair {n} % damage', { n: rep.pct }), 'repair-car') : ''}
    ${tool(m.party ? `${L('Party {code}', { code: esc(m.party.code) })}<small>${L('{n} watching', { n: watching })}</small>` : L('Invite friends to watch'), 'g-invite')}${m.party ? tool(L('Voice'), 'voice-toggle', m.voiceOn) : ''}
    ${tool(`${L('Radio')}<small>${esc(m.radioLabel)}</small>`, 'radio-next')}
  </div>`;
}

function avatar(m: Menu) {
  if (!m.garageAvatarDrawerOpen) return '';
  const p = m.avatarProfile;
  const set = (k: keyof DriverAvatarProfile, list: [string, string][]) => choices('g-av-set', list.map(([v, label]) => ({ v, label: L(label), on: String(p[k]) === v })), k);
  const sw = (k: keyof DriverAvatarProfile, colours: (string | { name: string; hex: string })[]) => `<div class="sws">${colours.map((c) => { const v = typeof c === 'string' ? c : c.hex; return `<button type="button" class="sw ${String(p[k]).toLowerCase() === v.toLowerCase() ? 'on' : ''}" data-act="g-av-set" data-k="${k}" data-v="${v}" aria-label="${typeof c === 'string' ? c : esc(c.name)}" style="background:${v}"></button>`; }).join('')}</div>`;
  const grp = (title: string, body: string) => `<div class="grp"><h3>${title}</h3>${body}</div>`;
  return `<aside class="g-av-drawer" aria-label="${L('Your driver')}"><header><h2>${L('Your driver')}</h2>${btn(L('Done'), 'g-av-open')}</header><div class="g-av-body" data-scroll="avatar">
    ${grp(L('Ready-made'), choices('g-av-preset', AVATAR_PRESETS.map((x) => ({ v: x.id, label: esc(x.name), on: p.presetId === x.id }))))}
    ${grp(L('Helmet'), set('helmetMode', [['closed', 'Closed'], ['visor_up', 'Visor up'], ['off', 'Off']]))}
    ${p.helmetMode !== 'off' ? grp(L('Helmet finish'), set('helmetFinish', [['gloss', 'Gloss'], ['carbon', 'Carbon'], ['matte', 'Matte']]) + (p.helmetFinish !== 'carbon' ? sw('helmetColor', SUIT_SWATCHES) : '')) + grp(L('Visor'), sw('visorTint', VISOR_TINTS)) : ''}
    ${p.helmetMode !== 'closed' ? grp(L('Skin and eyes'), sw('skinTone', SKIN_TONES) + sw('eyeColor', EYE_COLORS)) : ''}
    ${p.helmetMode === 'off' ? grp(L('Hair'), set('hairStyle', [['fade', 'Fade'], ['slick', 'Slick'], ['crew', 'Crew'], ['wavy', 'Wavy'], ['ponytail', 'Ponytail'], ['bald', 'Bald']]) + sw('hairColor', HAIR_COLORS)) : ''}
    ${grp(L('Suit'), sw('suitColor', SUIT_SWATCHES))}${grp(L('Stripes'), sw('accentColor', ACCENT_SWATCHES))}${grp(L('Gloves'), sw('glovesColor', SUIT_SWATCHES))}${grp(L('Boots'), sw('bootsColor', SUIT_SWATCHES))}
    ${grp(L('Build'), set('build', [['lean', 'Lean'], ['athletic', 'Athletic'], ['broad', 'Broad']]))}
    ${grp(L('Neck support'), choices('g-av-set', [{ v: '1', label: L('On'), on: p.hansDevice }, { v: '0', label: L('Off'), on: !p.hansDevice }], 'hansDevice'))}
    ${grp(L('Number on the back'), `<label class="field code"><input id="g-av-num" type="text" maxlength="2" aria-label="${L('Number on the back')}" value="${esc(p.driverNumber.replace(/[^0-9A-Z]/gi, '').slice(0, 2))}" /></label>`)}
  </div></aside>`;
}

/** Walking around the car: a joystick for the thumb, and what the hands can do. */
function walk(m: Menu) {
  if (!m.garageWalkActive) return '';
  const cp = m.garageCarParts, part = (id: keyof typeof cp, label: string) => `<button type="button" class="${cp[id] ? 'on' : ''}" data-act="g-car-part" data-v="${id}">${label}</button>`;
  return `<div class="g-walk-hud ${m.garageWalkSeated ? 'seated' : ''}">
    ${!m.garageWalkSeated && !m.garageAvatarDrawerOpen ? `<div id="g-walk-joy" class="g-walk-joy" data-walk-joy="1" aria-label="${L('Walk')}"><div id="g-walk-knob" class="g-walk-knob"></div></div>` : ''}
    <div class="g-walk-tools">
      ${tool(m.garageWalkSeated ? L('Get out') : L('Get in'), 'g-car-enter', m.garageWalkSeated)}${part('doorL', L('Left door'))}${part('doorR', L('Right door'))}${part('hood', L('Bonnet'))}${part('trunk', L('Boot'))}${part('lights', L('Lights'))}${REV()}
      ${tool(L('Your driver'), 'g-av-open', m.garageAvatarDrawerOpen)}
      ${m.garageWalkSeated ? '' : `${tool(m.garageWalkCrouchOn ? L('Stand up') : L('Crouch'), 'g-walk-crouch', m.garageWalkCrouchOn)}${tool(L('Wave'), 'g-walk-gesture', false, ' data-v="wave"')}${tool(L('Look closely'), 'g-walk-gesture', false, ' data-v="inspect"')}`}
      ${tool(L('Stop walking'), 'g-walk')}
    </div>${avatar(m)}</div>`;
}

/** The figures beside the car; with a part under the pointer (or in focus) the change it would make. */
export function liveStats(m: Menu) {
  const parts = customOf(m.sel), st = statsOf(applyMods(m.physics[m.sel.car], modsOf(m.sel)));
  const sum = (c: typeof parts) => [c.wing, c.splitter, c.diffuser, c.skirt, c.frontB, c.rearB, c.hood, c.fenders, c.rims, c.tyres, c.tips, c.doors, c.trunk, c.roof, c.canards]
    .map((id) => partEffect(id)).reduce((a, x) => ({ df: a.df + x.df, drag: a.drag + x.drag, kg: a.kg + x.kg }), { df: 0, drag: 0, kg: 0 });
  const calc = (e: ReturnType<typeof sum>) => { const mass = st.mass + e.kg, drag = Math.max(0.2, st.drag + e.drag); return { mass, vmax: st.vmax * Math.cbrt(st.drag / drag), df: st.downforce + e.df, accel: st.accel * (mass / st.mass) }; };
  const now = calc(sum(parts)), then = m.hover ? calc(sum({ ...parts, [m.hover.k]: m.hover.v } as typeof parts)) : null;
  const diff = (k: keyof typeof now, digits: number, less = false) => {
    const d = then ? then[k] - now[k] : 0;
    return Math.abs(d) < (digits ? 0.5 / 10 ** digits : 0.5) ? '' : `<em class="${(less ? d < 0 : d > 0) ? 'good' : 'worse'}">${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(digits)}</em>`;
  };
  return fact(L('Power'), `${Math.round(st.power)} kW`) + fact(L('0 to 100 km/h'), `${now.accel.toFixed(1)} s`, diff('accel', 1, true)) + fact(L('Top speed'), `${Math.round(now.vmax)} km/h`, diff('vmax', 0))
    + fact(L('Weight'), `${Math.round(now.mass)} kg`, diff('mass', 0, true)) + fact(L('Downforce'), now.df.toFixed(2), diff('df', 2));
}

const PILLARS: [GaragePillar, string][] = [['rides', 'Cars'], ['style', 'Body'], ['cabin', 'Interior'], ['perf', 'Technology'], ['driver', 'Driver']];

function rides(m: Menu) {
  const w = m.career, cls = (id: string) => { const p = statsOf(m.physics[id]).power; return p > 420 ? 'S' : p > 330 ? 'A' : 'B'; };
  const list = m.cars.filter((c) => w.owns(c.id) && (m.carFilter === 'all' || (m.carFilter === 'fav' ? m.favCars.includes(c.id) : cls(c.id) === m.carFilter)))
    .sort((a, b) => m.carSort === 'power' ? statsOf(m.physics[b.id]).power - statsOf(m.physics[a.id]).power : m.carSort === 'weight' ? statsOf(m.physics[a.id]).mass - statsOf(m.physics[b.id]).mass : a.name.localeCompare(b.name));
  const loan = w.isUsingLoaner(m.cars.map((c) => c.id)), fav = m.favCars.includes(m.sel.car);
  return `<div class="g-sort">${careerRow(m)}${choices('gfilter', [{ v: 'all', label: L('All'), on: m.carFilter === 'all' }, { v: 'fav', label: L('Favourites'), on: m.carFilter === 'fav' }, ...(['S', 'A', 'B'] as const).map((v) => ({ v, label: L('Class {c}', { c: v }), on: m.carFilter === v }))])}
      ${choices('gsort', ([['name', 'By name'], ['power', 'By power'], ['weight', 'By weight']] as const).map(([v, label]) => ({ v, label: L(label), on: m.carSort === v })))}
      <div class="acts">${btn(fav ? L('Not a favourite') : L('Mark as favourite'), 'fav-car', { v: m.sel.car, quiet: true })}${btn(L('Sell'), 'auction-sell-open', { quiet: true })}${btn(L('Market'), 'shop-open')}</div></div>
    <ul class="strip" data-scroll="g-cars">${list.map((c) => `<li><button type="button" class="thumb car ${c.id === m.sel.car ? 'on' : ''}" data-act="car" data-v="${c.id}"><img src="${carPicture(c.id, true)}" alt="" loading="lazy" /><b>${esc(c.name)}</b><small>${loan && c.id === STARTER_CAR ? L('on loan') : `${Math.round(statsOf(m.physics[c.id]).power)} kW, ${Math.round(statsOf(m.physics[c.id]).mass)} kg`}</small></button></li>`).join('') || `<li>${L('No car like that')}</li>`}</ul>`;
}
/** every heading with what belongs to it is one group of the strip */
const groups = (html: string) => html.split(/(?=<h3)/).filter((g) => g.trim()).map((g) => `<div class="grp">${g}</div>`).join('');

export function garage(m: Menu) {
  const walking = m.garageWalkActive ? 'walking' : '', hid = m.garageHideUi ? 'ui-hidden' : '';
  if (m.visitingGarage) {
    const v = m.visitingGarage, say = (t: string, label: string) => btn(label, 'g-emote', { v: t });
    return `<div class="scr scr-garage visiting ${hid} ${walking}" data-pillar="rides"><header class="scr-head">${btn(L('Leave'), 'g-visit-leave', { back: true })}<h1>${esc(m.cars.find((c) => c.id === v.car)?.name ?? v.car)}</h1><div class="scr-side"><span>${L('In the garage of {name}', { name: esc(v.hostName) })}</span></div></header>
      <p class="car-line">${esc(brandOfCar(v.car).name)}, ${esc(ENGINE_SWAPS[v.swap as SwapId]?.label ?? stockEngineOfCar(v.car).label)}, ${esc(TURBOS[v.turbo as TurboId]?.label ?? L('no turbo'))}</p>
      <section class="g-dock"><ul class="feed">${m.garageFeed.slice(-4).reverse().map((t) => `<li>${esc(t)}</li>`).join('')}</ul><div class="acts">${say('Great build!', L('Great build'))}${say('Rev it!', L('Rev it'))}${say('Very clean!', L('Very clean'))}${say('Perfect!', L('Perfect'))}
        ${tool(L('Camera'), 'g-cam-cycle')}${tool(L('Walk around'), 'g-walk', m.garageWalkActive)}${tool(L('Voice'), 'voice-toggle', m.voiceOn)}${tool(L('Only the car'), 'g-hide-ui')}</div></section>${walk(m)}${showUi()}</div>`;
  }
  const sel = m.sel, pillar = m.garagePillar, sub = GTABS.filter((t) => t.pillar === pillar);
  if (sub[0] && !sub.some((t) => t.id === m.garageTab)) m.garageTab = sub[0].id;
  const eng = engineOf(m.nr, sel.car), sched = serviceScheduleOf(eng), due = sched.overallStatus === 'due';
  const panel = pillar === 'rides' ? rides(m) : `<div class="g-parts" data-scroll="g-${m.garageTab}">${pillar === 'cabin' ? (m.garageTab === 'i-view' ? viewPanel(m.cockpitView) : cabinTab(m.garageTab, customOf(sel).cabin)) : groups(TAB_HTML[m.garageTab]?.(m) ?? '')}</div>`;
  return `<div class="scr scr-garage ${hid} ${walking}" data-pillar="${pillar}">
    <header class="scr-head">${btn(`<svg viewBox="0 0 12 20" aria-hidden="true"><path d="M10 2 2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.4"/></svg><span>${L('Back')}</span>`, 'home', { back: true })}
      <h1>${esc(m.car().name)}</h1><div class="scr-side">${me(m)}</div></header>
    <p class="car-line">${esc(brandOfCar(sel.car).name)}, ${esc(eng.swap === 'stock' ? stockEngineOfCar(sel.car).label : ENGINE_SWAPS[eng.swap].label)}, ${Math.round(sched.engineKm).toLocaleString('en-US')} km${due ? ` <button type="button" class="g-maint-strip" data-act="g-open-service">${L('Service is due')}</button>` : ''}</p>
    <section class="g-live" id="g-live">${liveStats(m)}</section>
    <div class="g-top-actions"><button type="button" class="${m.garageToolsOpen ? 'on' : ''}" data-act="g-tools" aria-expanded="${m.garageToolsOpen}">${L('In the garage')}</button>${btn(L('Race'), 'play', { main: true })}</div>${tools(m)}
    <section class="g-dock">${panel}${sub.length > 1 ? tabs('gtab', sub.map((t) => ({ v: t.id, label: L(t.label) })), m.garageTab, 'sub') : ''}${tabs('gpillar', PILLARS.map(([v, label]) => ({ v, label: L(label) })), pillar, 'main')}</section>
    ${walk(m)}${showUi()}</div>`;
}
