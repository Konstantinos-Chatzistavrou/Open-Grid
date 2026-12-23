// The city selector: the picture of the chosen city fills the screen, all names stand in one list, the street grid of the
// city draws itself. Moving the focus chooses; the main action (or the same name again) goes there.
import type { Menu } from '../menu';
import { cityPicture } from './backdrop';
import { btn, esc, frame } from './kit';
import { loadGrid } from './streetGrid';
import { L } from './text';

const list = (m: Menu) => m.hooks.cities?.().list ?? [];
/** only the leader chooses the city of a party */
const mayGo = (m: Menu) => !m.party || m.party.isHost;
const goLabel = (m: Menu, here: boolean) => m.citiesFrom === 'lobby' || m.citiesFrom === 'modes' ? L('Use this city') : here && m.citiesFrom !== 'title' ? L('Keep driving here') : L('Drive here');

function facts(m: Menu) {
  const c = list(m).find((x) => x.id === m.cityPick);
  if (!c) return '';
  return `<p class="city-place">${esc(c.district)}, ${esc(c.country)}</p>
    <ul class="city-facts"><li><b id="city-km">…</b> ${L('km of streets')}</li><li>${c.drive === 'left' ? L('Drive on the left') : L('Drive on the right')}</li><li>${c.mandatoryCops ? L('Police patrol always') : L('Police only if you want')}</li></ul>`;
}
const action = (m: Menu) => {
  const here = m.hooks.cities?.().current === m.cityPick;
  return mayGo(m) ? btn(goLabel(m, here), 'city', { v: m.cityPick, main: true }) : `<p class="wait">${L('The party leader chooses the city')}</p>`;
};

export function cities(m: Menu) {
  const cur = m.hooks.cities?.().current;
  const names = list(m).map((c) => `<li><button type="button" class="city-name ${c.id === m.cityPick ? 'on' : ''}" data-act="city-pick" data-v="${esc(c.id)}"><b>${esc(c.name)}</b>${c.id === cur ? `<small>${L('You are here')}</small>` : ''}</button></li>`).join('');
  return frame({ name: 'cities', title: L('Cities'), back: { act: 'cities-back', label: m.citiesFrom === 'none' ? L('Resume') : L('Back') },
    body: `<ul class="city-list" data-scroll="cities">${names}</ul><aside class="city-now"><div class="city-grid"></div><div id="city-facts">${facts(m)}</div></aside>`,
    foot: `<div id="city-go">${action(m)}</div>` });
}

/** After a render, and when another city gets the focus: everything that shows the chosen city, without a new render. */
export function showCity(m: Menu, scroll = true) {
  const root = m.view;
  root.querySelectorAll<HTMLElement>('.city-name').forEach((b) => b.classList.toggle('on', b.dataset.v === m.cityPick));
  if (scroll) root.querySelector('.city-name.on')?.scrollIntoView({ block: 'center' });
  const f = root.querySelector('#city-facts'), go = root.querySelector('#city-go');
  if (f) f.innerHTML = facts(m);
  if (go && (go.firstElementChild as HTMLElement | null)?.dataset.v !== m.cityPick) go.innerHTML = action(m);
  m.backdrop.set(cityPicture(m.cityPick), 'left');
  m.streets.showRoute = false;
  m.streets.place(root.querySelector('.city-grid'));
  void m.streets.show(m.cityPick);
  const id = m.cityPick;
  void loadGrid(id).then((g) => { const el = root.querySelector('#city-km'); if (el && g && id === m.cityPick) el.textContent = String(g.km); });
}
