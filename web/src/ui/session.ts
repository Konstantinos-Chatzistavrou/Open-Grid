// The two pages on top of a race: pause (the race stays visible at the right) and the result.
import { rank, type Menu, type ResultData, type Standing } from '../menu';
import { fmt, fmtXp } from '../career';
import { MODS, type ModKey } from '../garage';
import { formatLap } from '../hud';
import { skinOf } from '../scene/driver';
import { btn, esc, note, prompts, verdict, wait } from './kit';
import { WORDMARK } from './home';
import { L } from './text';

export function pause(m: Menu) {
  const p = m.party, online = !!p && p.phase !== 'lobby', free = m.sel.mode === 'free' || (online && p?.mode === 'free');
  const cs = m.hooks.cities?.(), city = cs?.list.find((c) => c.id === cs.current);
  const entry = (label: string, act: string, about = '', main = false) => `<li${main ? ' class="wide"' : ''}><button type="button" class="entry ${main ? 'primary' : ''}" data-act="${act}"><b>${label}</b><small>${about}</small></button></li>`;
  const list = online
    ? `${entry(L('Resume'), 'resume', '', true)}${entry(L('Settings'), 'settings-open')}${p!.isHost ? entry(L('End for everybody'), 'plobby', L('All go back to the party page')) : entry(L('Back to the party'), 'quit')}${entry(p!.isHost ? L('Close the party') : L('Leave the party'), 'pleave')}`
    : `${entry(L('Resume'), 'resume', '', true)}${cs ? entry(L('Map'), 'cities-open', L('Drive in another city; now {city}', { city: esc(city?.name ?? '') })) : ''}${entry(L('Restart'), 'restart', m.sel.mode === 'race' ? L('The race from the grid') : L('Back to the start'))}${entry(L('Settings'), 'settings-open')}${entry(L('Leave'), 'quit', L('To the home screen'))}`;
  const more = [btn(L('Photo'), 'photo-open'), btn(L('Replay'), 'replay-open'), free ? btn(L('Car meet'), 'carmeet-open') : '', btn(L('Save telemetry'), 'export-motec')];
  // on a phone the rarely used buttons of the race display live here (touch.ts keeps only what is needed to drive)
  const touch = m.touch ? [btn(L('Back on the road'), 't-reset'), btn(L('Camera'), 't-cam'), btn(m.assists.gearbox === 'auto' ? L('Shift myself') : L('Automatic gearbox'), 't-gear'), btn(L('Next station'), 'radio-next'), btn(L('Full screen'), 't-full')] : [];
  return `<div class="scr scr-pause"><header class="scr-head">${WORDMARK}<h1>${L('Paused')}</h1></header>${online ? `<div class="msg"><p>${L('The others keep driving')}</p></div>` : ''}
    <main class="scr-body"><ul class="entries">${list}</ul>${m.touch ? `<details class="rest"><summary>${L('More')}</summary><div class="tools">${touch.join('')}${more.join('')}</div></details>` : `<div class="tools">${more.join('')}</div>`}</main>
    <footer class="scr-foot">${prompts()}</footer></div>`;
}

export const ordinal = (n: number) => L(n % 100 > 10 && n % 100 < 14 ? '{n}th' : (['{n}th', '{n}st', '{n}nd', '{n}rd'][n % 10] ?? '{n}th'), { n });

export function results(m: Menu, r: ResultData) {
  const all = rank(r.standings), pos = all.findIndex((s) => s.you) + 1, first = all[0], my = all.find((s) => s.you), out = !!my?.dnf, p = m.party;
  const gap = (s: Standing) => {
    if (s.dnf) return L('Out');
    if (s === first) return s.fin >= 0 ? formatLap(s.fin) : '';
    if (s.fin >= 0 && first.fin >= 0) return `+${(s.fin - first.fin).toFixed(3)}`;
    const laps = Math.floor((first.d - s.d) / r.routeLength);
    return laps >= 1 ? L(laps > 1 ? '+{n} laps' : '+{n} lap', { n: laps }) : L('racing');
  };
  const table = all.length > 1 ? `<ol class="table order" data-scroll="results">${all.map((s, i) => `<li class="${s.you ? 'you' : ''}"><i>${i + 1}</i><b>${esc(s.name)}</b><small>${s.best > 0 ? formatLap(s.best) : ''}</small><em>${gap(s)}</em>${!s.you && !s.ai ? btn(L('Report'), 'report-open', { v: s.name, quiet: true }) : ''}</li>`).join('')}</ol>` : '';
  const report = m.reportTarget ? `<div class="msg"><p>${L('Report {name} for', { name: esc(m.reportTarget) })}</p>${btn(L('Hate on car or plate'), 'report-send', { k: 'hate_livery_plate', v: m.reportTarget })}${btn(L('Cheating'), 'report-send', { k: 'cheating', v: m.reportTarget })}${btn(L('Cancel'), 'report-cancel', { quiet: true })}</div>` : verdict(m.protestNote);
  const cost = [r.towFeeXp ? L('Towing cost {n} XP.', { n: r.towFeeXp }) : '', r.damagePct ? L('The car is {n} % damaged: repair it in the garage for {x} XP.', { n: r.damagePct, x: r.repairBillXp ?? 0 }) : ''].filter(Boolean).join(' ');
  const racing = all.some((s) => !s.you && s.fin < 0 && !s.dnf);
  const more = `${racing ? btn(L('Watch the others'), 'spectate') : ''}${r.online ? '' : btn(L('Replay'), 'replay-open')}${btn(L('Save telemetry'), 'export-motec')}${r.online ? btn(p?.isHost ? L('Close the party') : L('Leave the party'), 'pleave') : btn(L('Free roam'), 'return-freeroam') + btn(L('Home'), 'quit')}`;
  const act = r.online ? (p?.isHost ? btn(L('Everybody back to the party'), 'plobby', { main: true }) : wait(L('Waiting for the leader'))) : btn(L('Again'), 'restart') + btn(L('Next'), 'quit-modes', { main: true });
  return `<div class="scr scr-results results-card">
    <main class="scr-body"><section class="place"><h1>${out ? L('Out') : all.length > 1 ? ordinal(pos) : L('Finished')}</h1>
        <p class="time">${out ? `${my?.why ? `${esc(L(my.why))}. ` : ''}${L('{a} of {b} laps', { a: r.laps.length, b: r.laps_target })}` : `<b>${formatLap(r.total)}</b> ${L('best lap {t}', { t: formatLap(r.best) })}`}</p>
        ${reward(m, r, out)}${r.graduationTip ? note(esc(r.graduationTip)) : ''}${cost ? `<p class="warn">${cost}</p>` : ''}</section>
      <section class="order-side">${table}${r.laps.length ? `<p class="laps">${r.laps.map((t, i) => `<span>${L('Lap {n}', { n: i + 1 })} <b class="${t === r.best ? 'good' : ''}">${formatLap(t)}</b></span>`).join('')}</p>` : ''}${report}</section></main>
    <footer class="scr-foot"><div class="acts more-acts">${more}</div><div class="acts">${act}</div></footer></div>`;
}

const parts = (list: { label: string; xp: number }[] = []) => list.filter((x) => x.xp).map((x) => `${esc(L(x.label))} ${x.xp.toLocaleString('en-US')}`).join(', ');
/** What the race earned, as one sentence; online: the race room's verdict. */
function reward(m: Menu, r: ResultData, out: boolean) {
  if (r.online) {
    const x = m.rankedRes, y = x?.you;
    if (!x) return `<p class="earn">${m.mp.ready ? L('The result comes when every car is in.') : L('This race does not count: you are not connected.')}</p>`;
    const change = (name: string, a?: number, b?: number, d = 0) => (typeof a === 'number' && typeof b === 'number' ? `${name} ${a.toFixed(d)} → <b>${b.toFixed(d)}</b>` : '');
    const rating = [change(L('Driver rating'), y?.drBefore, y?.drAfter), change(L('Safety rating'), y?.srBefore, y?.srAfter, 2), typeof y?.incidentPoints === 'number' ? L('{n} incident points', { n: y.incidentPoints }) : ''].filter(Boolean).join(', ');
    const joker = !!x.raceId && (out || (y?.drDelta ?? 0) < 0) && (x.profile?.jokersLeft ?? m.mp.profile?.jokersLeft ?? 0) > 0;
    return `<p class="earn">${x.ranked ? L('Ranked race.') : L('This race does not count for the ranking.')} ${y && (y.xp || y.cr) ? L('You earned {what}.', { what: `<b class="gain">${fmtXp(y.xp)}</b>, <b class="gain">${fmt(y.cr)}</b>${y.champPts ? `, ${L('{n} points', { n: y.champPts })}` : ''}` }) : ''}</p>
      ${rating ? `<p>${rating}${y?.promoted ? `. <span class="good">${L('Up to class {c}', { c: esc(y.license ?? '') })}</span>` : y?.demoted ? `. ${L('Down to class {c}', { c: esc(y.license ?? '') })}` : ''}</p>` : ''}${y?.parts ? `<p class="dim">${parts(y.parts)}</p>` : ''}${(y?.notes ?? []).map((n) => `<p class="dim">${esc(n)}</p>`).join('')}
      ${joker ? btn(L('Use a joker: get the lost rating back ({n} left)', { n: x.profile?.jokersLeft ?? m.mp.profile?.jokersLeft ?? 0 }), 'use-joker', { v: x.raceId }) : ''}`;
  }
  const e = m.sp.last;
  if (!e || r.earned === undefined) return '';
  if (out || !e.xp) return `<p class="earn">${L('No XP: you did not finish.')}</p>`;
  const got = (e.unlocked ?? []).map((u) => { const [k, id, st] = u.split(':'); return k === 'car' ? m.cars.find((c) => c.id === id)?.name ?? id : k === 'skin' ? skinOf(id).name : `${MODS[id as ModKey].label}: ${MODS[id as ModKey].levels[Number(st)]}`; });
  return `<p class="earn">${L('You earned {what}.', { what: `<b class="gain">${fmtXp(e.xp)}</b>${e.cr ? `, <b class="gain">${fmt(e.cr)}</b>` : ''}` })}${e.levelUp ? ` ${L('Level {n} reached', { n: e.levelUp })}.` : ''}</p>${e.parts ? `<p class="dim">${parts(e.parts)}</p>` : ''}${got.length ? `<p>${L('Unlocked: {what}', { what: esc(got.join(', ')) })}</p>` : ''}`;
}
