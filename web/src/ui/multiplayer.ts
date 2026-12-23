// Multiplayer: race online, championships, hot laps, teams, friends; and the page of the party you are in.
import type { Menu } from '../menu';
import type { OfficialSeriesEvent } from '../cloud';
import { formatLap } from '../hud';
import { FREE_ROAM_MAX_PLAYERS, RACE_MAX_PLAYERS } from '../party';
import { PARTY_BONUS_MUL } from '../retention';
import { helmetSvg, skinOf } from '../scene/driver';
import { btn, choices, esc, frame, onOff, row, section, tabs, verdict, wait } from './kit';
import { field, friends } from './profile';
import { RULES, insurance } from './race';
import { L } from './text';

const hex = (n: number) => '#' + (n >>> 0 & 0xffffff).toString(16).padStart(6, '0');
const SERIES = [
  ['rookie_sprint', 'Rookie sprint', 'R', 3, 12], ['gt3_championship', 'GT3 championship', 'D', 5, 16], ['hypercar_pro', 'Hypercar series', 'C', 6, 16], ['endurance_special', 'Endurance', 'B', 10, 20],
] as const;
/** the timetable before the server has answered */
const OFFLINE = SERIES.map(([id, title, minLicense, laps, maxPerSplit], i) => ({ id, title, subtitle: '', minLicense, laps, maxPerSplit, intervalMin: 20, startsInSec: 600 * (i + 1), registrants: 0, eligible: i === 0, eventKey: '', myEntry: null })) as unknown as OfficialSeriesEvent[];
const place = (i: number, name: string, about: string, value: string) => `<li><i>${i + 1}</i><b>${name}</b><small>${about}</small><em>${value}</em></li>`;

function online(m: Menu) {
  const busy = m.partyBusy, mp = m.mp.profile;
  const races = (m.officialEvents.length ? m.officialEvents : OFFLINE).map((ev) => {
    const reg = ev.myEntry?.status === 'registered' || ev.myEntry?.status === 'seeded', known = SERIES.find((s) => s[0] === ev.id);
    const act = reg && ev.eventKey ? btn(L('Enter'), 'official-join', { v: ev.eventKey, main: true }) : ev.eligible ? btn(reg ? L('Entered') : L('Take part'), 'official-reg', { v: ev.id, off: !m.cloud.available || reg }) : `<span class="fixed">${L('From class {c}', { c: esc(ev.minLicense) })}</span>`;
    return row(esc(known ? L(known[1]) : ev.title), act, `${L('{n} laps, starts in {t} min', { n: ev.laps, t: Math.max(1, Math.ceil((ev.startsInSec || 60) / 60)) })}${ev.registrants ? `, ${L('{n} entered', { n: ev.registrants })}` : ''}`);
  }).join('');
  return `<div class="two"><div>
      ${section(L('Race now'), `<p>${L('Against the next players who are ready.')}</p>${btn(L('Find a race'), 'pmatch', { main: true, off: busy })}`)}
      ${section(L('Make a party'), `<p>${L('Your own room: invite friends with a link or a code. Everybody earns {n} % more.', { n: Math.round((PARTY_BONUS_MUL - 1) * 100) })}</p>${btn(L('Make a party'), 'pcreate', { off: busy })}`)}
      ${section(L('Join with a code'), `<div class="form line">${field('joincode', L('Code'), m.joinCode, { max: 10, cls: 'code' })}${btn(L('Join'), 'pjoin', { off: busy })}</div>`)}
      ${busy ? wait(L('Connecting')) : verdictOfParty(m)}
    </div><div>${section(L('Races at fixed times'), `<div class="opts">${races}</div>${verdict(m.officialNote)}`, m.cloud.available ? '' : L('offline'))}
      <p class="dim">${L('Licence class {c}, driver rating {d}, safety rating {s}. {j} jokers left.', { c: esc(mp?.license ?? 'R'), d: Math.round(mp?.dr ?? 1500), s: (mp?.sr ?? 2.5).toFixed(2), j: mp?.jokersLeft ?? 2 })}</p>
      ${mp?.badSport ? `<p class="pnote bad">${L('You are kept apart from other players for a while because of unfair driving.')}</p>` : ''}${m.cloud.available ? btn(L('Look again'), 'official-refresh', { quiet: true }) : ''}</div></div>`;
}
const verdictOfParty = (m: Menu) => verdict(/^Copied/.test(m.partyNote) ? `✓${m.partyNote}` : m.partyNote);

const champs = (m: Menu) => `${choices('champ-series', SERIES.map(([id, title]) => ({ v: id, label: L(title), on: m.champSeries === id })))}
  ${m.champStandings.length ? `<ol class="table">${m.champStandings.map((s, i) => place(i, esc(s.name), `${L('class {c}', { c: esc(s.license) })}, ${L('{n} wins', { n: s.wins })}`, L('{n} points', { n: s.points }))).join('')}</ol>`
    : `<p>${m.cloud.available ? L('No points yet this season. The first one could be yours: enter a race.') : L('The table needs the online service, which cannot be reached right now.')}</p>`}`;
const hotlaps = (m: Menu) => (m.hotlapEntries.length ? `<ol class="table">${m.hotlapEntries.map((e, i) => place(i, esc(e.username), esc(m.cars.find((c) => c.id === e.car)?.name ?? e.car), formatLap(e.lap_ms / 1000))).join('')}</ol>`
  : `<p>${m.cloud.available ? L('No laps here yet. Drive a clean lap and it is sent in by itself.') : L('The table needs the online service, which cannot be reached right now.')}</p>`);
function teams(m: Menu) {
  const off = !m.cloud.available;
  return `<div class="two"><div>${section(L('Your teams'), `<div class="form line">${field('team-name', L('Team name'), m.teamNameDraft, { max: 32 })}${field('team-tag', L('Short'), m.teamTagDraft, { max: 5, cls: 'code' })}${btn(L('Create'), 'team-create', { off })}</div>
      <ul class="members">${m.myTeams.map((t) => `<li class="member"><div class="mtext"><b>${esc(t.name)}</b><small>${esc(t.tag)}, ${esc(t.role)}</small></div></li>`).join('') || `<li>${L('You are not in a team yet.')}</li>`}</ul>`)}</div>
    <div>${section(L('Leagues'), `<ul class="members">${m.publicLeagues.map((g) => `<li class="member"><div class="mtext"><b>${esc(g.name)}</b><small>${esc(g.description || g.code)}, ${g.member_count} / ${g.max_drivers}</small></div>${btn(L('Join'), 'league-quickjoin', { v: g.code })}</li>`).join('') || `<li>${L('No open leagues yet.')}</li>`}</ul>
      <h3>${L('Join a private league')}</h3><div class="form line">${field('lg-jcode', L('Code'), m.leagueJoinCode, { max: 10, cls: 'code' })}${field('lg-jpass', L('Password'), m.leagueJoinPass, { type: 'password', max: 40 })}${btn(L('Join'), 'league-join', { off })}</div>
      <h3>${L('Make a league')}</h3><div class="form">${field('lg-name', L('Name'), m.leagueNameDraft, { max: 40 })}${field('lg-desc', L('Rules in one line'), m.leagueDescDraft, { max: 80 })}${field('lg-pass', L('Password (leave empty for everybody)'), m.leaguePassDraft, { type: 'password', max: 40 })}${btn(L('Create'), 'league-create', { off })}</div>${verdict(m.officialNote)}`)}</div></div>`;
}

function party(m: Menu) {
  const p = m.party!, host = p.isHost, cs = m.hooks.cities?.();
  const carName = (id: string) => m.cars.find((c) => c.id === id)?.name ?? '';
  const cityName = (id?: string) => cs?.list.find((c) => c.id === id)?.name ?? '';
  // one city for all: the leader's. Members keep their own until they switch with one press.
  const leaderCity = p.members.find((x) => x.host)?.city, wrong = !!cs && !!leaderCity && cs.current !== leaderCity;
  const spread = p.members.some((x) => x.city && leaderCity && x.city !== leaderCity);
  const city = cs?.list.find((c) => c.id === (leaderCity ?? cs.current)), always = !!city?.mandatoryCops;
  const people = p.members.map((x) => {
    const state = p.phase === 'loading' ? (x.ready ? L('on the grid') : L('loading')) : p.phase === 'driving' ? L('driving') : L('here');
    return `<li class="member"><span class="avatar">${helmetSvg(skinOf(x.skin), 40)}<i style="background:${hex(x.paint)}"></i></span><div class="mtext"><b>${esc(x.name)}</b><small>${[x.host ? L('leader') : '', x.id === p.selfId ? L('you') : '', esc(carName(x.car)), esc(cityName(x.city)), `<span class="${x.ready ? 'good' : ''}">${state}</span>`].filter(Boolean).join(', ')}</small></div>
      ${x.id !== p.selfId ? `<div class="acts">${btn(m.voiceMutedPeers.has(x.id) ? L('Hear') : L('Mute'), 'voice-mute', { v: x.id, quiet: true })}${btn(L('Block'), 'voice-block', { v: x.id, quiet: true })}</div>` : ''}</li>`;
  }).join('');
  const off = !host, lock = (list: { v: string | number; label: string; on: boolean }[]) => list.map((c) => ({ ...c, off }));
  const race = p.mode === 'race';
  const rules = `<div class="opts">${row(L('City'), host && p.phase === 'lobby' ? btn(`${esc(cityName(leaderCity ?? cs?.current))}<i class="more"></i>`, 'cities-open', { cls: 'pick' }) : `<span class="fixed">${esc(cityName(leaderCity))}</span>`)}
    ${row(L('Drive'), choices('pmode', lock([{ v: 'race', label: L('Race'), on: race }, { v: 'free', label: L('Free roam'), on: !race }])), L('Up to {n} players', { n: race ? RACE_MAX_PLAYERS : FREE_ROAM_MAX_PLAYERS }))}
    ${race ? `${row(L('Laps'), choices('plaps', lock([1, 3, 5, 10].map((n) => ({ v: n, label: String(n), on: p.laps === n })))))}
    ${row(L('Police'), always ? `<span class="fixed">${L('Always')}</span>` : choices('pcop', lock([{ v: '1', label: L('On'), on: p.copMode }, { v: '0', label: L('Off'), on: !p.copMode }])), always ? L('The centre of this city is always patrolled') : '')}
    ${row(L('After a crash'), choices('preal', lock([{ v: '1', label: L('Out'), on: p.realism }, { v: '0', label: L('Carry on'), on: !p.realism }])), p.realism ? RULES.realism() : RULES.respawn())}${insurance(m)}` : ''}
    ${row(L('Voice'), onOff('voice-toggle', m.voiceOn), esc(m.voiceOn ? m.voiceStatus : ''))}
    ${m.voiceOn ? row(L('Microphone'), choices('voice-mode', [{ v: 'ptt', label: L('While Z is held'), on: m.voiceMode === 'ptt' }, { v: 'open', label: L('Always open'), on: m.voiceMode === 'open' }])) : ''}</div>`;
  const action = p.phase === 'driving' ? (p.mode === 'free' ? btn(L('Drive along'), 'prejoin', { main: true }) : host ? btn(L('Everybody back here'), 'plobby', { main: true }) : wait(L('The party is racing. You can join the next one.')))
    : p.phase === 'loading' ? wait(L('Loading')) : wrong ? btn(L('Go to {city}', { city: esc(cityName(leaderCity)) }), 'city', { v: leaderCity!, main: true })
      : host && spread ? wait(L('Waiting until everybody is in {city}', { city: esc(cityName(leaderCity)) })) : host ? btn(race ? L('Start race') : L('Start free roam'), 'pstart', { main: true }) : wait(L('Waiting for the leader to start'));
  const live = p.liveGarage && p.liveGarage.hostId !== p.selfId ? `<div class="msg"><p>${L('{name} is working on the {car} in the garage', { name: esc(p.liveGarage.hostName), car: esc(carName(p.liveGarage.car)) })}</p>${btn(L('Go and look'), 'g-visit-join')}</div>` : '';
  return frame({ name: 'party', cls: 'plain', title: L('Party {code}', { code: `<span class="code">${esc(p.code)}</span>` }), back: { act: 'home' }, side: `<span>${L('{a} of {b} players', { a: p.members.length, b: p.maxMembers })}</span>`,
    body: `<div class="two" data-scroll="party"><div>${live}<div class="form line">${field('plink', L('Invite with this link'), p.link)}${btn(L('Copy'), 'pcopy')}${typeof navigator.share === 'function' ? btn(L('Share'), 'pshare') : ''}</div>${verdictOfParty(m)}<ul class="members">${people}</ul></div>
      <div>${host ? '' : `<p class="dim">${L('The leader chooses')}</p>`}${rules}</div></div>`,
    foot: `${btn(host ? L('Close the party') : L('Leave the party'), 'pleave')}${action}` });
}

export function multiplayer(m: Menu) {
  if (m.party) return party(m);
  const t = m.lobbyTab;
  return frame({ name: 'multiplayer', cls: 'plain', title: L('Multiplayer'), back: { act: 'home' },
    tabs: tabs('lobby-tab', [{ v: 'splits', label: L('Race online') }, { v: 'friends', label: L('Friends') }, { v: 'hotlaps', label: L('Hot laps') }, { v: 'champs', label: L('Championships') }, { v: 'leagues', label: L('Teams') }], t),
    body: `<div class="page" data-scroll="mp-${t}">${{ splits: online, champs, hotlaps, leagues: teams, friends }[t](m)}</div>` });
}
