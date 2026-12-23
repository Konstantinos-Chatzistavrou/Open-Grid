// The race page: the route on the street grid of the city, the rules as rows, one "Start race". The week's events, the
// driving school and split screen are its other pages.
import type { Menu } from '../menu';
import { AI_DIFFICULTY_PRESETS, difficultyProfile } from '../aiPlanner';
import { ACADEMY_LESSONS, WEEKLY_CALENDAR, todayCalendarEvent } from '../careerEvents';
import { INSURANCE_PREMIUM_CR, INSURANCE_PREMIUM_XP, conditionOf, repairCostOf } from '../maintenance';
import { checkSplitScreen } from '../splitScreen';
import { btn, choices, esc, frame, onOff, row, tabs } from './kit';
import { L } from './text';

export const RULES = {
  realism: () => L('No resets: a wreck, a rollover or 30 s stuck ends your race, and you watch the rest'),
  respawn: () => L('R puts you back on the road, repaired, at any time'),
};
export const TIMES: [number, string][] = [[-1, 'As it is now'], [7, 'Morning'], [13, 'Day'], [18.6, 'Evening'], [22.5, 'Night']];

/** How strong the rivals are: named steps and the exact figure (also in Settings). */
export function rivals(m: Menu) {
  const sel = m.sel, pct = Math.max(60, Math.min(110, Math.round(sel.aiDiff || 88))), dp = difficultyProfile(pct);
  const steps = AI_DIFFICULTY_PRESETS.filter((p) => p.id !== 'adaptive');
  const cur = sel.aiAdaptive ? 'adaptive' : steps.reduce((b, p) => (Math.abs(p.pct - pct) < Math.abs(b.pct - pct) ? p : b), steps[0]).id;
  return row(L('Rivals'), choices('ai-preset', AI_DIFFICULTY_PRESETS.map((p) => ({ v: p.id, label: esc(L(p.label)), on: p.id === cur }))), sel.aiAdaptive ? L('They follow your pace') : '')
    + row(L('Exact strength'), `<label class="slide"><input id="ai-diff-slider" type="range" min="60" max="110" step="2" value="${pct}" aria-label="${L('Exact strength')}" /><output id="ai-diff-val">${pct} %</output></label>`, `<span id="ai-diff-desc">${rivalFigures(dp)}</span>`);
}
export const rivalFigures = (dp: ReturnType<typeof difficultyProfile>) => L('Uses {g} % of the grip, reacts in {r} ms', { g: Math.round(dp.gripUtil * 100), r: Math.round(dp.reactionSec * 1000) });
export const insurance = (m: Menu) => row(L('Insurance'), onOff('insure', m.maint.insured), m.maint.insured ? L('{x} XP a race; repairs and towing cost half', { x: INSURANCE_PREMIUM_XP, c: INSURANCE_PREMIUM_CR }) : L('You pay repairs and towing in full'));

function rules(m: Menu) {
  const sel = m.sel, cs = m.hooks.cities?.(), city = cs?.list.find((c) => c.id === cs.current);
  const dmg = repairCostOf(conditionOf(m.maint, sel.car), m.maint.insured);
  const sel2 = (act: string, a: string, b: string, first: boolean) => choices(act, [{ v: '1', label: a, on: first }, { v: '0', label: b, on: !first }]);
  return `<div class="opts" data-scroll="race">
    ${cs ? row(L('City'), m.party ? esc(city?.name ?? '') : btn(`${esc(city?.name ?? '')}<i class="more"></i>`, 'cities-open', { cls: 'pick' })) : ''}
    ${row(L('Laps'), choices('laps', [1, 3, 5, 10].map((n) => ({ v: n, label: String(n), on: sel.laps === n }))))}
    ${rivals(m)}
    ${row(L('Kind of race'), choices('sanctioned', [{ v: '0', label: L('Street race'), on: !m.sanctionedMode }, { v: '1', label: L('Closed circuit'), on: m.sanctionedMode }]), m.sanctionedMode ? L('By day, no traffic, no police') : L('At night, on open streets'))}
    ${m.sanctionedMode ? '' : row(L('Police'), city?.mandatoryCops ? `<span class="fixed">${L('Always')}</span>` : onOff('copmode', sel.copMode), city?.mandatoryCops ? L('The centre of this city is always patrolled') : sel.copMode ? L('Half as much again for winning; being caught costs you') : '')}
    ${row(L('Weather'), choices('race-weather', [{ v: 'auto', label: L('Any'), on: sel.weather === 'auto' }, { v: 'dry', label: L('Dry'), on: sel.weather === 'dry' }, { v: 'rain', label: L('Rain'), on: sel.weather === 'rain' }]))}
    ${m.sanctionedMode ? '' : row(L('Time of day'), choices('race-hour', TIMES.map(([h, label]) => ({ v: h, label: L(label), on: sel.hour === h }))))}
    ${row(L('Cars'), choices('spec-class', [{ v: '0', label: L('As built'), on: !m.specClass }, { v: '1', label: L('All equal'), on: m.specClass }]), m.specClass ? L('Everybody drives the standard car') : '')}
    ${row(L('After a crash'), sel2('realism', L('Out'), L('Carry on'), sel.realism), sel.realism ? RULES.realism() : RULES.respawn())}
    ${insurance(m)}
    ${dmg.pct > 0 ? row(L('Damage'), btn(L('Repair for {n} XP', { n: dmg.xp }), 'repair-car'), L('The car is {n} % damaged', { n: dmg.pct })) : ''}
  </div>`;
}

const week = (m: Menu) => `<div class="opts" data-scroll="race">${WEEKLY_CALENDAR.map((ev) => {
  const today = ev.dayIdx === todayCalendarEvent().dayIdx;
  return row(`${esc(L(ev.day))}${today ? `, ${L('today')}` : ''}`, btn(L('Drive'), 'cal-go', { v: ev.dayIdx, main: today }), `${esc(L(ev.title))} · <span class="gain">+${ev.bonusXp.toLocaleString('en-US')} XP</span>`);
}).join('')}</div>`;

const school = (m: Menu) => `<div class="opts" data-scroll="race">${ACADEMY_LESSONS.map((l) => {
  const done = m.completedLessons.includes(l.id);
  return row(`${l.num}. ${esc(L(l.title))}`, btn(done ? L('Again') : L('Start'), 'ac-go', { v: l.id }), `${esc(L(l.goal))} · ${done ? `<span class="good">${L('Done')}</span>` : `<span class="gain">+${l.xpReward.toLocaleString('en-US')} XP</span>`}`);
}).join('')}</div>`;

function split(m: Menu) {
  const ss = checkSplitScreen();
  if (!m.cars.some((c) => c.id === m.splitP2Car)) m.splitP2Car = (m.cars.find((c) => c.id !== m.sel.car) ?? m.cars[0]).id;
  return `<div class="opts" data-scroll="race">
    ${row(L('Controllers'), `<span class="fixed">${ss.padsCount} / 2</span>`, esc(ss.reason))}
    ${row(L('Screen'), choices('split-layout', [{ v: 'horizontal', label: L('One above the other'), on: m.splitLayout === 'horizontal' }, { v: 'vertical', label: L('Side by side'), on: m.splitLayout === 'vertical' }]))}
    ${row(L('Second player’s car'), choices('split-p2car', m.cars.map((c) => ({ v: c.id, label: esc(c.name), on: c.id === m.splitP2Car }))), L('The first player drives the {car}', { car: esc(m.car().name) }))}
  </div>`;
}

export function race(m: Menu) {
  const t = m.raceTab, ss = t === 'split' && checkSplitScreen();
  const page = { race: rules, week, school, split }[t](m);
  const foot = ss ? btn(L('Free roam for two'), 'start-split-free', { off: !ss.eligible }) + btn(L('Race for two'), 'start-split-race', { main: true, off: !ss.eligible })
    : t === 'race' ? btn(L('Free roam'), 'start-free') + btn(L('Start race'), 'start-race', { main: true }) : '';
  return frame({ name: 'race', title: L('Race'), back: { act: 'home' },
    tabs: tabs('rtab', [{ v: 'race', label: L('Race') }, { v: 'week', label: L('This week') }, { v: 'school', label: L('Driving school') }, { v: 'split', label: L('Split screen') }], t),
    body: `${page}<aside class="route"><div class="route-grid"></div><p id="route-text"></p></aside>`, foot, cls: `on-${t}` });
}
