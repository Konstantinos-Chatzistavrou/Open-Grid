// The parts of the garage, one function per tab. Every heading and what follows it becomes one group (garage.ts).
import type { Menu } from '../menu';
import { fmt } from '../career';
import type { AvatarGear } from '../carMeet';
import { FINISHES, LOOK_PRESETS, MODS, MOD_KEYS, SWATCHES, applyMods, customOf, modsOf, paintOf, statsOf, type Finish } from '../garage';
import { stockEngineOfCar } from '../brands';
import { conditionOf, repairCostOf } from '../maintenance';
import { levelOf } from '../progression';
import { AERO_FINISHES, CANARDS, DIFFUSERS, DOORS, FENDERS, FRONT_BUMPERS, GLOW_COLOURS, HEAD_TINTS, HINGES, HOODS, LIVERIES, PART_COLOURS, REAR_BUMPERS, REAR_RIMS, RIM_FINISHES, RIMS, ROOFS, SKIRTS, SPLITTERS, TIPS, TRUNKS, TYRES, WINGS, type Custom } from '../scene/custom';
import { SKINS, helmetSvg } from '../scene/driver';
import { ENGINE_SWAPS, MAJOR_SERVICE_KM, MANIFOLDS, MINOR_SERVICE_KM, NOS_MAX_LITERS, NOS_PRICE_PER_LITER_XP, OIL_INTERVAL_KM, TURBOS, engineOf, serviceScheduleOf, stanceOf } from '../streetTuning';
import { btn, choices, esc, verdict } from './kit';
import { L } from './text';

const h = (title: string, side = '') => `<h3>${title}${side ? `<small>${side}</small>` : ''}</h3>`;
type Names = Record<string, string>;
/** one part to fit: a click fits it, the figures beside the car show what it changes while it has the pointer or focus */
const pick = (k: keyof Custom, list: { v: string | number | boolean; label: string; on: boolean }[]) => choices('cu', list.map((x) => ({ v: String(x.v), label: esc(L(x.label)), on: x.on })), k);
const names = (k: keyof Custom, of: Names, cur: string, ids = Object.keys(of)) => pick(k, ids.map((id) => ({ v: id, label: of[id], on: cur === id })));
const swatches = (k: keyof Custom, cur: string, list = PART_COLOURS) => `<div class="sws">${list.map((c) => `<button type="button" class="sw ${c ? '' : 'off'} ${c === cur ? 'on' : ''}"${c ? ` style="background:${c}"` : ''} data-act="cu" data-k="${k}" data-v="${c}" aria-label="${c || L('Off')}"></button>`).join('')}</div>`;

/** names of parts made of a panel of the car itself: only where this car has that panel */
function panels(m: Menu, k: keyof Custom, of: Names, cur: string) {
  const ids = Object.keys(of).filter((id) => id === 'stock' || m.fits(id));
  return ids.length < 2 ? `<p class="dim">${L('This car has no separate panel here')}</p>` : names(k, of, cur, ids);
}

function paint(m: Menu) {
  const now = paintOf(m.sel, m.cars).toLowerCase();
  return `${h(L('Colour'))}<div class="sws">${SWATCHES.map((x) => `<button type="button" class="sw ${x === now ? 'on' : ''}" style="background:${x}" data-act="paint" data-v="${x}" aria-label="${x}"></button>`).join('')}<label class="sw custom" style="--c:${now}"><input id="custom" type="color" value="${now}" aria-label="${L('Any colour')}" /></label></div>
    ${h(L('Finish'))}${choices('finish', (Object.keys(FINISHES) as Finish[]).map((f) => ({ v: f, label: L(FINISHES[f].label), on: m.sel.finish === f })))}
    ${h(L('Whole looks'))}${choices('look', LOOK_PRESETS.map((p) => ({ v: p.id, label: esc(L(p.label)), on: false })))}`;
}
function wraps(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Pattern'))}${pick('livery', LIVERIES.map((l, i) => ({ v: i, label: l, on: c.livery === i })))}${c.livery ? `${h(L('Its colour'))}${swatches('liveryColor', c.liveryColor)}` : ''}`;
}
function front(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Front bumper'))}${panels(m, 'frontB', FRONT_BUMPERS, c.frontB)}${h(L('Splitter'), L('grip at the front'))}${names('splitter', SPLITTERS, c.splitter)}${h(L('Canards'), L('small wings on the bumper corners'))}${panels(m, 'canards', CANARDS, c.canards)}`;
}
const hood = (m: Menu) => `${h(L('Bonnet'))}${panels(m, 'hood', HOODS, customOf(m.sel).hood)}`;
function bodykit(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Wide arches'))}${names('fenders', FENDERS, c.fenders)}${h(L('Side skirts'))}${names('skirt', SKIRTS, c.skirt)}`;
}
function doors(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Doors'), L('both sides'))}${panels(m, 'doors', DOORS, c.doors)}${h(L('How they open'))}${names('hinge', HINGES, c.hinge)}`;
}
function topside(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Roof'))}${panels(m, 'roof', ROOFS, c.roof)}${h(L('Boot lid'))}${panels(m, 'trunk', TRUNKS, c.trunk)}`;
}
function wing(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Rear wing'), L('grip against top speed'))}${names('wing', WINGS, c.wing)}${h(L('Finish of the aero parts'))}${names('aero', AERO_FINISHES, c.aero)}`;
}
function rear(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Rear bumper'))}${panels(m, 'rearB', REAR_BUMPERS, c.rearB)}${h(L('Diffuser'), L('steady at high speed'))}${names('diffuser', DIFFUSERS, c.diffuser)}`;
}
function wheels(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Rims'), L('lighter ones start quicker'))}${names('rims', RIMS, c.rims)}${h(L('Rear rims'))}${names('rimsR', REAR_RIMS, c.rimsR)}${h(L('Rim colour'))}${swatches('rimColor', c.rimColor)}
    ${h(L('Rim finish'))}${names('rimFinish', RIM_FINISHES, c.rimFinish)}${h(L('Tyres'), L('looks only; grip is an upgrade'))}${names('tyres', TYRES, c.tyres)}${h(L('Brake calipers'))}${swatches('caliper', c.caliper)}`;
}
function lights(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Headlights'))}${names('headlights', HEAD_TINTS, c.headlights)}${h(L('Tail lights'))}${pick('smokedTails', [{ v: false, label: 'Clear', on: !c.smokedTails }, { v: true, label: 'Smoked', on: c.smokedTails }])}${h(L('Light under the car'))}${swatches('underglow', c.underglow, GLOW_COLOURS)}`;
}
function exhaust(m: Menu) {
  const c = customOf(m.sel);
  return `${h(L('Exhaust pipes'))}${names('tips', TIPS, c.tips)}${h(L('Exhaust finish'))}${names('exhaust', { chrome: 'Chrome', black: 'Black', titanium: 'Titanium' }, c.exhaust)}${h(L('Dark glass'))}${pick('tint', ['Light', 'Dark', 'Black'].map((l, i) => ({ v: i, label: l, on: c.tint === i })))}`;
}
function driver(m: Menu) {
  const w = m.career, gear = m.sel.avatarGear;
  const cards = SKINS.map((k) => {
    const r = w.req('skin', k.id), own = w.ownsSkin(k.id), can = own || (w.credits >= r.price && (w.kind === 'sp' || (m.mp.ready && levelOf(m.mp.xp).level >= r.mpLevel)));
    return `<button type="button" class="skin ${m.sel.skin === k.id ? 'on' : ''}" data-act="${own ? 'skin' : 'garage-buy-skin'}" data-v="${k.id}"${can ? '' : ' disabled'}>${helmetSvg(k, 46)}<b>${esc(k.name)}</b><small>${own ? '' : fmt(r.price)}</small></button>`;
  }).join('');
  const colours = (slot: keyof AvatarGear) => `<div class="sws">${PART_COLOURS.map((c) => `<button type="button" class="sw ${c === gear[slot] ? 'on' : ''}" style="background:${c}" data-act="gear" data-k="${slot}" data-v="${c}" aria-label="${c}"></button>`).join('')}</div>`;
  return `${h(L('Helmet and suit'))}${verdict(m.garageNote)}<div class="skins">${cards}</div>${h(L('Helmet colour'))}${colours('helmet')}${btn(L('Match the car'), 'gear-match', { quiet: true })}${h(L('Visor'))}${colours('accent')}${h(L('Suit'))}${colours('suit')}${h(L('Gloves and shoes'))}${colours('gloves')}`;
}
function stance(m: Menu) {
  const st = stanceOf(m.nr, m.sel.car);
  const pickN = (k: string, vals: number[], cur: number, text: (n: number) => string) => choices('nr-stance', vals.map((v) => ({ v, label: text(v), on: Math.abs(cur - v) < 0.05 })), k);
  return `${h(L('Front camber'))}${pickN('camberFront', [-7, -5, -3.5, -1.8, 0], st.camberFront, (v) => `${v}°`)}${h(L('Rear camber'))}${pickN('camberRear', [-7, -5, -3.5, -1.5, 0], st.camberRear, (v) => `${v}°`)}
    ${h(L('Ride height'))}${pickN('rideHeightMm', [-40, -25, -10, 0, 15], st.rideHeightMm, (v) => `${v > 0 ? '+' : ''}${v} mm`)}${h(L('Springs'))}${pickN('springMul', [0.75, 1, 1.25, 1.5], st.springMul, (v) => `${Math.round(v * 100)} %`)}`;
}
function swaps(m: Menu) {
  const eng = engineOf(m.nr, m.sel.car), stock = stockEngineOfCar(m.sel.car);
  return `${h(L('Engine'), L('a new one is lifted in by the crane'))}<div class="cards">${(Object.keys(ENGINE_SWAPS) as (keyof typeof ENGINE_SWAPS)[]).map((id) => {
    const s = ENGINE_SWAPS[id], on = eng.swap === id;
    return `<button type="button" class="card ${on ? 'on' : ''}" data-act="nr-swap" data-v="${id}"><b>${esc(id === 'stock' ? stock.label : s.label)}</b><small>${id === 'stock' ? L('The car’s own engine') : esc(s.arch)}</small>
      <span>${s.powerMul === 1 ? L('its own power') : L('{n} % more power', { n: Math.round((s.powerMul - 1) * 100) })}${s.massDeltaKg ? `, ${s.massDeltaKg > 0 ? '+' : '−'}${Math.abs(s.massDeltaKg)} kg` : ''}</span>${on ? `<em class="good">${L('Fitted')}</em>` : ''}</button>`;
  }).join('')}</div>`;
}
function boost(m: Menu) {
  const eng = engineOf(m.nr, m.sel.car);
  return `${h(L('Turbo'))}${choices('nr-turbo', (Object.keys(TURBOS) as (keyof typeof TURBOS)[]).map((id) => ({ v: id, label: `${esc(L(TURBOS[id].label))}${TURBOS[id].powerMul > 1 ? ` +${Math.round((TURBOS[id].powerMul - 1) * 100)} %` : ''}`, on: eng.turbo === id })))}
    ${h(L('Exhaust manifold'), L('flow, and flames when you lift'))}${choices('nr-man', (Object.keys(MANIFOLDS) as (keyof typeof MANIFOLDS)[]).map((id) => ({ v: id, label: esc(L(MANIFOLDS[id].label)), on: eng.manifold === id })))}`;
}
function care(m: Menu) {
  const eng = engineOf(m.nr, m.sel.car), s = serviceScheduleOf(eng), rep = repairCostOf(conditionOf(m.maint, m.sel.car), m.maint.insured);
  const free = m.sp.testingMode && m.sel.career === 'sp', price = (xp: number) => (free ? L('Free') : `${xp} XP`), km = (n: number) => Math.round(n).toLocaleString('en-US');
  const job = (name: string, act: string, every: number, left: number, state: string, xp: number) => `<div class="job"><b>${name}</b><small class="${state === 'due' ? 'warn' : ''}">${left <= 0 ? L('{n} km late', { n: km(-left) }) : L('in {n} km, every {e} km', { n: km(left), e: km(every) })}</small>${btn(price(xp), act)}</div>`;
  return `${h(L('Service'), L('engine {n} %, oil {o} %', { n: Math.round(eng.health), o: Math.round(s.oilPct) }))}<div class="jobs">
      ${job(L('Oil'), 'nr-oil', OIL_INTERVAL_KM, s.oilRemainingKm, s.oilStatus, 50)}${job(L('Plugs, filters, fluids'), 'nr-service', MINOR_SERVICE_KM, s.minorRemainingKm, s.minorStatus, 150)}${job(L('Engine overhaul'), 'nr-rebuild', MAJOR_SERVICE_KM, s.majorRemainingKm, s.majorStatus, 350)}
      <div class="job"><b>${L('Body')}</b><small class="${rep.pct ? 'warn' : ''}">${rep.pct ? L('{n} % damaged', { n: rep.pct }) : L('no damage')}</small>${rep.pct ? btn(price(rep.xp), 'repair-car') : ''}</div></div>
    ${h(L('Nitrous oxide'), `${eng.nosLiters.toFixed(1)} / ${NOS_MAX_LITERS} l`)}<div class="acts">${btn(`+5 l, ${price(5 * NOS_PRICE_PER_LITER_XP)}`, 'nr-nos', { v: 5 })}${btn(L('Fill the bottle'), 'nr-nos', { v: 15 })}</div>
    ${eng.tags.length ? `${h(L('This engine'))}<p class="dim">${eng.tags.map(esc).join(', ')}</p>` : ''}`;
}
function upgrades(m: Menu) {
  const sel = m.sel, w = m.career, mods = modsOf(sel);
  const base = statsOf(m.physics[sel.car] as never), now = statsOf(applyMods(m.physics[sel.car], mods));
  const gain = (a: string, b: string) => (a === b ? a : `<span class="dim">${a} →</span> ${b}`);
  return MOD_KEYS.map((k) => {
    const own = w.stage(sel.car, k), it = MODS[k];
    return h(L(it.label), esc(L(it.hint))) + `<div class="seg">${it.levels.map((name, i) => {
      if (i <= own) return `<button type="button" class="${i === mods[k] ? 'on' : ''}" data-act="mod" data-k="${k}" data-v="${i}">${esc(L(name))}</button>`;
      let price = 0;
      for (let s = own + 1; s <= i; s++) price += w.req('mod', k, s).price;
      const can = w.credits >= price && (w.kind === 'sp' || (m.mp.ready && levelOf(m.mp.xp).level >= w.req('mod', k, i).mpLevel));
      return `<button type="button" class="buy" data-act="garage-buy-mod" data-k="${k}" data-v="${i}"${can ? '' : ' disabled'}>${esc(L(name))}<small>${fmt(price)}</small></button>`;
    }).join('')}</div>`;
  }).join('') + `${h(L('With these parts'))}${verdict(m.garageNote)}<p class="dim">${L('Power')} ${gain(`${Math.round(base.power)}`, `${Math.round(now.power)} kW`)}, ${L('Grip')} ${gain(base.grip.toFixed(2), `${now.grip.toFixed(2)} g`)}, ${L('Weight')} ${gain(`${Math.round(base.mass)}`, `${Math.round(now.mass)} kg`)}</p>`;
}

export const TAB_HTML: Record<string, (m: Menu) => string> = { paint, wraps, front, hood, bodykit, doors, topside, wing, rear, wheels, lights, exhaust, driver, stance, swaps, boost, care, perf: upgrades };
