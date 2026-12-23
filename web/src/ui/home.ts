// Home: the player's car, and one list. Drive goes straight to the street of the city shown next to it.
import type { Menu } from '../menu';
import { fmt, fmtXp } from '../career';
import { todayCalendarEvent } from '../careerEvents';
import { levelOf } from '../progression';
import { cityPicture } from './backdrop';
import { btn, esc, prompts } from './kit';
import { L } from './text';

export const WORDMARK = '<div class="wordmark">OPEN <span>GRID</span></div>';

/** name, level and money at the top right of the screens that spend or earn it */
export function me(m: Menu) {
  const w = m.career, req = m.identity.friends.incoming.length;
  return `<button type="button" class="me" data-act="profile-open"><b>${esc(m.identity.name)}</b><span>${L('Level {n}', { n: levelOf(w.xp).level })}${req ? ` · ${L('{n} friend requests', { n: req })}` : ''}</span></button>
    <span class="money">${m.sp.testingMode && w.kind === 'sp' ? L('Everything free') : w.kind === 'mp' && !m.mp.ready ? '' : fmt(w.credits)}</span>`;
}

export function home(m: Menu) {
  const cs = m.hooks.cities?.(), city = cs?.list.find((c) => c.id === m.homeCity) ?? cs?.list.find((c) => c.id === cs.current);
  const off = m.tuning;
  const entry = (label: string, act: string, about: string, wide = false) =>
    `<li${wide ? ' class="wide"' : ''}><button type="button" class="entry" data-act="${act}"${off ? ' disabled' : ''}><b>${label}</b><small>${about}</small></button></li>`;
  const step = (d: number) => `<button type="button" class="step" data-act="home-city" data-v="${d}" aria-label="${d < 0 ? L('Previous city') : L('Next city')}"${off ? ' disabled' : ''}><svg viewBox="0 0 12 20" aria-hidden="true"><path d="${d < 0 ? 'M10 2 2 10l8 8' : 'm2 2 8 8-8 8'}" fill="none" stroke="currentColor" stroke-width="2.4"/></svg></button>`;
  const drive = `<li class="drive" data-lr="home-city"${city ? ` style="--pic:url('${cityPicture(city.id, true)}')"` : ''}><button type="button" class="entry primary" data-act="home-drive" data-v="${city?.id ?? ''}"${off ? ' disabled' : ''}><b>${L('Drive')}</b><em>${city ? L('in {city}', { city: esc(city.name) }) : ''}</em></button>${cs && !m.party ? `<span class="steps">${step(-1)}${step(1)}</span>` : ''}</li>`;
  const ev = todayCalendarEvent();
  const invite = m.invite && !m.party ? `<div class="msg"><p>${m.inviteKind === 'garage' ? L('You are invited to a friend’s garage: {code}', { code: esc(m.invite) }) : L('You are invited to the party {code}', { code: esc(m.invite) })}</p>${btn(L('Join'), 'invite', { off })}${btn(L('Not now'), 'noinvite', { quiet: true })}</div>` : '';
  const last = m.sp.last ?? m.mp.last;
  const earned = last && (last.xp || last.cr) ? `<div class="msg"><p><b class="gain">+${fmtXp(last.xp)}${last.cr ? `, +${fmt(last.cr)}` : ''}</b> ${esc(last.reason)}${last.levelUp ? `. ${L('Level {n} reached', { n: last.levelUp })}` : ''}</p></div>` : '';
  const heat = m.heat > 0 ? `<div class="msg"><p>${L('The police are looking for you: level {n} of 5', { n: m.heat })}</p>${m.layLowCost >= 0 ? btn(L('Lie low for {n} XP', { n: m.layLowCost }), 'laylow', { off: m.sp.xp < m.layLowCost }) : ''}</div>` : '';
  return `<div class="scr scr-home">
    <header class="scr-head">${WORDMARK}<div class="scr-side">${me(m)}</div></header>
    ${m.tuning ? `<div class="msg"><p><i class="spin" aria-hidden="true"></i>${L('Measuring this device once to choose the picture quality')}</p></div>` : `${invite}${heat}${earned}`}
    <main class="scr-body"><ul class="entries">
      ${drive}
      ${entry(L('Cities'), 'cities-open', L('{n} real cities, street by street', { n: cs?.list.length ?? 18 }))}
      ${entry(L('Race'), 'play', L('Laps against five rivals, with police or without'))}
      ${entry(L('Multiplayer'), 'lobby', m.party ? L('You are in the party {code}', { code: esc(m.party.code) }) : L('Race online or drive with friends'))}
      ${entry(L('Garage'), 'garage-open', `${esc(m.car().name)}: ${L('paint, parts and tuning')}`)}
      ${entry(L('Market'), 'shop-open', L('Buy and sell cars'))}
      ${entry(L('Career'), 'profile-open', L('Level, licence, friends and account'))}
      ${entry(L('Settings'), 'settings-open', L('Picture, sound, controls and driving help'), true)}
    </ul></main>
    <footer class="scr-foot">${prompts([['← →', 'LR', L('Other city')]])}<button type="button" class="week" data-act="cal-go" data-v="${ev.dayIdx}"${off ? ' disabled' : ''}><small>${L('Today')}</small> ${esc(L(ev.title))} <b class="gain">+${ev.bonusXp.toLocaleString('en-US')} XP</b></button></footer>
  </div>`;
}
