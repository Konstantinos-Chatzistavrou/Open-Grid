// The market: one car fills the view, the others wait in a strip under it. Cars for sale, auction lots and your own cars
// to sell share that layout; mods are a plain list.
import type { Menu } from '../menu';
import { AUCTION_MARKET_FEE, DEALER_SPREAD, MOD_OVERPAY_RATE, appraiseCarForSale, gradeFromFloat, marketEntryOf, renderPriceSparklineSvg, trendPctOf } from '../auctionMarket';
import { brandOfCar, stockEngineOfCar } from '../brands';
import { fmt } from '../career';
import { statsOf } from '../garage';
import { conditionOf } from '../maintenance';
import { MOD_CATALOG } from '../modHub';
import { levelOf } from '../progression';
import { ENGINE_SWAPS, engineOf } from '../streetTuning';
import { carPicture } from './backdrop';
import { me } from './home';
import { btn, choices, esc, fact, frame, row, tabs, verdict } from './kit';
import { L } from './text';

interface Item { id: string; car: string; name: string; line: string; tag?: string; price: string; body: string; act: string }

const trendText = (pct: number) => `<span class="${pct >= 0 ? 'gain' : 'dim'}">${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)} % ${L('this week')}</span>`;
const figures = (m: Menu, id: string) => {
  const st = statsOf(m.physics[id]);
  return `<div class="facts">${fact(L('Power'), `${Math.round(st.power)} kW`)}${fact(L('Weight'), `${Math.round(st.mass)} kg`)}${fact(L('Grip'), `${st.grip.toFixed(2)} g`)}${fact(L('Top speed'), `${Math.round(st.vmax)} km/h`)}</div>`;
};
const missing = (m: Menu, price: number) => L('{n} missing', { n: fmt(price - m.career.credits) });

function forSale(m: Menu): Item[] {
  const w = m.career, testing = w.kind === 'sp' && m.sp.testingMode;
  return m.cars.map((c) => {
    const e = marketEntryOf(m.market, c.id), own = w.ownsSellable(c.id), can = testing || w.credits >= e.price;
    return { id: c.id, car: c.id, name: c.name, line: `${esc(brandOfCar(c.id).fullName)}, ${esc(stockEngineOfCar(c.id).label)}`, tag: own ? L('In your garage') : '', price: testing ? L('Free') : fmt(e.price),
      body: `<p class="about">${esc(c.tag)}</p>${figures(m, c.id)}${own ? '' : `<div class="price"><b>${testing ? L('Free') : fmt(e.price)}</b>${trendText(trendPctOf(e))}${renderPriceSparklineSvg(e.history, 148, 38)}</div>`}`,
      act: own ? (c.id === m.sel.car ? `<p class="wait good">${L('You are driving this car')}</p>` : btn(L('Drive this car'), 'shop-drive', { v: c.id, main: true }))
        : btn(can ? L('Buy') : missing(m, e.price), 'buy-market-car', { v: c.id, main: true, off: !can }) };
  });
}

function lots(m: Menu): Item[] {
  const w = m.career, testing = w.kind === 'sp' && m.sp.testingMode;
  return m.currentLiveLots().map((lot) => {
    const sold = m.market.boughtDynamicLots.includes(lot.id), can = testing || w.credits >= lot.priceCr, g = gradeFromFloat(lot.floatVal);
    return { id: lot.id, car: lot.carId, name: m.cars.find((c) => c.id === lot.carId)?.name ?? lot.carId, line: esc(lot.title.split(' · ')[1] ?? lot.rarityLabel), tag: sold ? L('Yours') : '', price: testing ? L('Free') : fmt(lot.priceCr),
      body: `<p class="about">${esc(lot.subtitle)}</p><div class="facts">${fact(L('Condition'), esc(L(g.label)))}${fact(L('Driven'), `${lot.mileageKm.toLocaleString('en-US')} km`)}${fact(L('Engine'), `${lot.startHealth} %`)}${fact(L('Damage'), `${Math.round(lot.startDamage * 100)} %`)}</div>
        <p class="about">${lot.tags.map(esc).join(', ')}</p><div class="price"><b>${testing ? L('Free') : fmt(lot.priceCr)}</b><span class="gain">${L('{n} % under the market price', { n: lot.discountPct })}</span></div>`,
      act: sold ? `<p class="wait good">${L('You won this lot')}</p>` : btn(can ? L('Buy now') : missing(m, lot.priceCr), 'buy-live-lot', { v: lot.id, main: true, off: !can }) };
  });
}

function mine(m: Menu): Item[] {
  const w = m.career;
  return m.cars.filter((c) => w.ownsSellable(c.id)).map((c) => {
    const eng = engineOf(m.nr, c.id), ap = appraiseCarForSale(m.market, c.id, conditionOf(m.maint, c.id), eng, m.sel.mods[c.id] ?? { engine: 0, tyres: 0, weight: 0, aero: 0 });
    const line = (name: string, v: string) => `<div class="sum"><span>${name}</span><b>${v}</b></div>`;
    return { id: c.id, car: c.id, name: c.name, line: `${esc(eng.swap === 'stock' ? stockEngineOfCar(c.id).label : ENGINE_SWAPS[eng.swap].label)}, ${Math.round(eng.mileageKm).toLocaleString('en-US')} km`, tag: c.id === m.sel.car ? L('You drive it') : '', price: fmt(ap.netPayout),
      body: `<div class="sums">${line(L('Market price'), fmt(ap.liveMarketPrice))}${line(L('Its condition: {c}', { c: L(ap.floatGrade.label) }), fmt(ap.conditionAdjusted))}
        ${line(L('Parts and engine (+{n} %)', { n: Math.round(MOD_OVERPAY_RATE * 100) }), `+${fmt(ap.modOverpay)}`)}${line(L('Dealer pays {n} %', { n: Math.round(DEALER_SPREAD * 100) }), fmt(ap.dealerBid))}
        ${line(L('Fee ({n} %)', { n: Math.round(AUCTION_MARKET_FEE * 100) }), `−${fmt(ap.marketFee)}`)}</div><div class="price"><b>${fmt(ap.netPayout)}</b>${trendText(ap.trendPct)}</div>`,
      act: ap.cooldownSec > 0 ? `<p class="wait">${L('The price recovers in {n} s', { n: ap.cooldownSec })}</p>${btn(L('Sell'), 'sell-car', { v: c.id, main: true })}` : btn(L('Sell'), 'sell-car', { v: c.id, main: true }) };
  });
}

/** the single player / online switch of the market and the garage */
export const careerRow = (m: Menu) => choices('career', [{ v: 'sp', label: L('Single player, level {n}', { n: levelOf(m.sp.xp).level }), on: m.sel.career === 'sp' }, { v: 'mp', label: L('Online, level {n}', { n: levelOf(m.mp.xp).level }), on: m.sel.career === 'mp' }]);

const items = (m: Menu) => (m.shopTab === 'lots' ? lots(m) : m.shopTab === 'sell' ? mine(m) : forSale(m));

export function market(m: Menu) {
  const t = m.shopTab;
  const bar = tabs('stab', [{ v: 'market', label: L('For sale') }, { v: 'lots', label: L('Auction') }, { v: 'sell', label: L('Sell') }, { v: 'mods', label: L('Mods') }], t);
  const head = { name: 'market', title: L('Market'), back: { act: 'home' }, side: me(m), tabs: bar };
  if (t === 'mods') return frame({ ...head, cls: 'plain', foot: btn(L('Garage'), 'garage-open'),
    body: `<div class="opts" data-scroll="mods">${MOD_CATALOG.map((x) => { const on = m.modHub.subscribed.includes(x.id); return row(esc(x.title), btn(on ? L('Remove') : L('Get it'), 'mod-sub', { v: x.id }), `${esc(x.blurb)} ${L('By {who}', { who: esc(x.author) })}.${on ? ` <span class="good">${L('Installed')}</span>` : ''}`); }).join('')}</div>` });
  const list = items(m), cur = list.find((i) => i.id === m.shopPick) ?? list.find((i) => i.car === m.sel.car) ?? list[0];
  m.shopPick = cur?.id ?? '';
  const loaner = t === 'sell' && m.career.isUsingLoaner(m.cars.map((c) => c.id)) ? `<p class="pnote">${L('You have sold every car. The standard Vela GT is on loan to you until you buy one.')}</p>` : '';
  const strip = `<ul class="strip" data-scroll="market-${t}">${list.map((i) => `<li><button type="button" class="thumb ${i === cur ? 'on' : ''}" data-act="shop-pick" data-v="${esc(i.id)}"><img src="${carPicture(i.car, true)}" alt="" loading="lazy" /><b>${esc(i.name)}</b><small>${i.tag || i.price}</small></button></li>`).join('')}</ul>`;
  return frame({ ...head, foot: `${t === 'lots' ? btn(L('Other lots'), 'refresh-lots') : ''}${cur?.act ?? ''}`,
    body: `<div class="car-card">${careerRow(m)}${cur ? `<div class="car-text"><h2>${esc(cur.name)}</h2><p class="car-line">${cur.line}${cur.tag ? `. <span class="good">${cur.tag}</span>` : ''}</p>${cur.body}</div>` : loaner || `<p>${L('Nothing here yet')}</p>`}${verdict(m.shopNote)}</div>${strip}` });
}
/** the car whose picture fills the screen */
export const marketCar = (m: Menu) => items(m).find((i) => i.id === m.shopPick)?.car ?? m.sel.car;
