// Career, friends and account: the three pages behind the player's name. The account forms are shared with the welcome page.
import type { Menu } from '../menu';
import { fmt, fmtXp } from '../career';
import type { Friend, OAuthProvider } from '../cloud';
import { agoText } from '../identity';
import { levelOf } from '../progression';
import { renderQrSvg } from '../qrSvg';
import { PLATE_MAX, USERNAME_MAX } from '../username';
import { btn, esc, fact, frame, note, row, section, tabs, verdict } from './kit';
import { L } from './text';
import { BRAND_ICON, BRAND_NAME } from './brandIcons';

export const field = (id: string, label: string, value: string, o: { type?: string; max?: number; auto?: string; mode?: string; cls?: string } = {}) =>
  `<label class="field ${o.cls ?? ''}"><span>${label}</span><input id="${id}" type="${o.type ?? 'text'}"${o.max ? ` maxlength="${o.max}"` : ''} value="${esc(value)}" autocomplete="${o.auto ?? 'off'}"${o.mode ? ` inputmode="${o.mode}"` : ''} spellcheck="false" autocapitalize="off" /></label>`;

export function nameField(m: Menu, draft: string) {
  const bad = m.unameNote && !m.unameNote.startsWith('✓');
  return `<div class="form line">${field('uname', L('Name'), draft, { max: USERNAME_MAX, auto: 'nickname' })}${m.screen === 'profile' ? btn(L('Save'), 'uname-save', { off: m.unameBusy }) : ''}</div>
    <p class="pnote ${bad ? 'bad' : ''}" id="uname-note" role="status">${m.unameBusy ? '<i class="spin"></i>' : ''}${esc(m.unameNote)}</p>`;
}

// ---- account forms (welcome page and Account) ---------------------------------------------------------------------------
export const recoveryCard = (m: Menu) => (m.recoveryCodes.length ? `<div class="step"><h3>${L('Save these codes now: they are shown only once')}</h3><p>${L('Each one opens your account once if you lose your password or your authenticator.')}</p>
  <ul class="codes">${m.recoveryCodes.map((c) => `<li><code>${esc(c)}</code></li>`).join('')}</ul><div class="acts">${btn(L('Copy'), 'auth-copy-codes')}${btn(L('Done'), 'auth-dismiss-codes', { quiet: true })}</div></div>` : '');
export function authStep(m: Menu) {
  const off = m.authBusy;
  if (m.authNeeds2fa) return `<div class="step"><h3>${L('Two-factor code')}</h3><div class="form">${field('auth-totp', L('6-digit or backup code'), m.authTotp, { max: 16, mode: 'numeric', auto: 'one-time-code' })}</div>
    <div class="acts">${btn(L('Log in'), 'auth-login', { main: true, off })}${btn(L('Cancel'), 'auth-2fa-login-cancel', { quiet: true, off })}</div></div>`;
  if (m.authForgotOpen) return `<div class="step"><h3>${L('New password')}</h3><p>${L('Get a code by email, or use one of your saved recovery codes.')}</p><div class="form">
    <div class="form line">${field('auth-reset-email', L('Email address'), m.authResetEmail, { type: 'email', auto: 'email' })}${btn(L('Send code'), 'auth-forgot-send', { off })}</div>
    ${field('auth-reset-code', L('Code'), m.authResetCode, { auto: 'one-time-code' })}${field('auth-reset-pass', L('New password (8 characters or more)'), m.authResetPass, { type: 'password', auto: 'new-password' })}</div>
    <div class="acts">${btn(L('Change and log in'), 'auth-reset-submit', { main: true, off })}${btn(L('Cancel'), 'auth-forgot-toggle', { quiet: true, off })}</div></div>`;
  return '';
}
/** `main`: is logging in the main action of the page (it is not where one can also go on as a guest) */
export function signIn(m: Menu, main: boolean) {
  const off = m.authBusy;
  const other = (['google', 'github', 'discord'] as OAuthProvider[]).filter((p) => m.oauthProviders[p]);
  return authStep(m) || `<div class="form">${field('auth-email', L('Email address'), m.authEmail, { type: 'email', auto: 'email' })}${field('auth-pass', L('Password (8 characters or more)'), m.authPass, { type: 'password', auto: 'current-password' })}</div>
    <div class="acts">${btn(L('Log in'), 'auth-login', { main, off })}${btn(L('Create account'), 'auth-register', { off })}${btn(L('Forgot the password?'), 'auth-forgot-toggle', { quiet: true, off })}</div>
    ${other.length ? `<div class="acts with">${other.map((p) => btn(`${BRAND_ICON[p]}<span>${BRAND_NAME[p]}</span>`, 'auth-oauth', { v: p, off, title: L('Continue with {name}', { name: BRAND_NAME[p] }), cls: 'with-icon' })).join('')}</div>` : ''}`;
}
export const authNote = (m: Menu) => {
  const plain = /^(Enter the 6-digit|Signed out)/.test(m.authNote) || m.authBusy;
  return plain ? note(`${m.authBusy ? '<i class="spin"></i>' : ''}${esc(m.authNote)}`) : verdict(m.authNote);
};

function security(m: Menu) {
  const mp = m.mp.profile!, off = m.authBusy;
  if (m.totpSetup) {
    let qr = '';
    try { qr = renderQrSvg(m.totpSetup.otpauthUri, 168); } catch { /* the key below works too */ }
    return `<div class="step"><h3>${L('Scan this with your authenticator app')}</h3><div class="qr-row">${qr ? `<div class="qr">${qr}</div>` : ''}<div><p>${L('Or type this key:')} <code>${esc(m.totpSetup.secret)}</code></p>
      <div class="form">${field('auth-2fa-verify', L('6-digit code'), m.totpVerifyCode, { max: 10, mode: 'numeric', auto: 'one-time-code' })}</div></div></div>
      <div class="acts">${btn(L('Turn on'), 'auth-2fa-enable', { main: true, off })}${btn(L('Cancel'), 'auth-2fa-cancel', { quiet: true, off })}</div></div>`;
  }
  if (m.totpDisableOpen) return `<div class="step"><h3>${L('Turn off two-factor login')}</h3><div class="form">${field('auth-2fa-disable-code', L('6-digit or backup code'), m.totpDisableCode, { max: 16, mode: 'numeric', auto: 'one-time-code' })}</div>
    <div class="acts">${btn(L('Turn off'), 'auth-2fa-disable-submit', { main: true, off })}${btn(L('Cancel'), 'auth-2fa-disable-toggle', { quiet: true, off })}</div></div>`;
  if (m.pwPanelOpen) return `<div class="step"><h3>${mp.hasPassword ? L('Change password') : L('Set a password')}</h3><div class="form">${mp.hasPassword ? field('auth-pw-cur', L('Present password'), m.pwCur, { type: 'password', auto: 'current-password' }) : ''}
    ${field('auth-pw-new', L('New password (8 characters or more)'), m.pwNew, { type: 'password', auto: 'new-password' })}</div><div class="acts">${btn(L('Save'), 'auth-pw-submit', { main: true, off })}${btn(L('Cancel'), 'auth-pw-toggle', { quiet: true, off })}</div></div>`;
  if (m.delPanelOpen) return `<div class="step"><h3>${L('Delete your account')}</h3><p>${L('This erases your online profile, cars, ratings, friends and login for good.')}</p><div class="form">${mp.hasPassword ? field('auth-del-pass', L('Present password'), m.delPass, { type: 'password', auto: 'current-password' }) : ''}
    ${field('auth-del-confirm', L('Type DELETE to confirm'), m.delConfirm)}</div><div class="acts">${btn(L('Delete for good'), 'auth-delete-submit', { main: true, off })}${btn(L('Cancel'), 'auth-delete-toggle', { quiet: true, off })}</div></div>`;
  return `<div class="opts">${row(L('Two-factor login'), mp.totpEnabled ? btn(L('Turn off'), 'auth-2fa-disable-toggle', { off }) : btn(L('Turn on'), 'auth-2fa-setup', { off }), mp.totpEnabled ? `<span class="good">${L('On')}</span>` : L('A code from your phone at every login'))}
    ${row(L('Password'), btn(mp.hasPassword ? L('Change') : L('Set'), 'auth-pw-toggle', { off }))}
    ${row(L('Recovery codes'), btn(L('Make new ones'), 'auth-recovery-regen', { off }), L('The old ones stop working'))}
    ${row(L('Delete account'), btn(L('Delete'), 'auth-delete-toggle', { off }))}</div>`;
}

export function account(m: Menu) {
  const online = m.cloud.available, mp = m.mp.profile;
  const status = !online ? L('The name is saved on this device') : m.identity.claimed ? L('This name is reserved for you') : esc(m.identity.note) || L('Not confirmed by the online service yet');
  const login = !online ? `<p>${L('Accounts need the online service, which cannot be reached right now. Everything else works without it.')}</p>`
    : mp?.email ? `${row(L('Signed in'), btn(L('Sign out'), 'auth-logout', { off: m.authBusy }), esc(mp.email))}${recoveryCard(m)}` : `<p>${L('Keep your cars, level and friends on every device. Your progress so far comes along.')}</p>${signIn(m, true)}`;
  const saves = online ? section(L('Saved games'), `<div class="opts">${row(L('Save online now'), btn(L('Save'), 'cloud-sync'), m.mp.ready ? '' : esc(m.mp.note))}
      ${row(L('Recovery code'), btn(m.recoveryShown ? L('Hide') : L('Show'), 'recovery'), L('Opens this account on another device'))}</div>
      ${m.recoveryShown ? `<div class="form">${field('reccode', L('Your code'), m.cloud.recoveryCode || L('No account yet: open Multiplayer once'))}</div>` : ''}
      <div class="form line">${field('restore', L('Use an account by its code'), '')}${btn(L('Use'), 'restore')}</div>${verdict(m.settingsNote)}`) : '';
  return `${section(L('Your name'), `<p>${L('Friends add you by it. It stands in the standings, over your car and on your number plate (up to {n} characters).', { n: PLATE_MAX })}</p>${nameField(m, m.unameDraft ?? m.sel.name)}<p class="dim">${status}</p>`)}
    ${section(L('Login'), `${login}${authNote(m)}`)}${online && mp?.email ? section(L('Security'), security(m)) : ''}${saves}`;
}

// ---- career -----------------------------------------------------------------------------------------------------------------
function ladder(m: Menu, k: 'sp' | 'mp') {
  const c = k === 'sp' ? m.sp : m.mp, l = levelOf(c.xp), free = k === 'sp' && m.sp.testingMode;
  return `<div class="ladder ccard"><h2>${k === 'sp' ? L('Single player') : L('Online')}</h2><b class="lv-n">${L('Level {n}', { n: l.level })}</b>
    <div class="bar" role="img" aria-label="${l.need ? Math.round((l.into / l.need) * 100) : 100} %"><i style="width:${l.need ? Math.round((l.into / l.need) * 100) : 100}%"></i></div>
    <p>${free ? L('Everything is unlocked') : l.need ? L('{a} of {b} to level {n}', { a: fmtXp(l.into), b: fmtXp(l.need), n: l.level + 1 }) : L('Highest level')}</p>
    <p class="money">${free ? '' : k === 'sp' || m.mp.ready ? fmt(c.credits) : ''}</p>${k === 'mp' && !m.mp.ready ? `<p class="dim">${esc(m.mp.note || L('Not connected'))}</p>` : ''}</div>`;
}
export { ladder };
function career(m: Menu) {
  const mp = m.mp.profile, r = m.ret;
  return `<div class="ladders">${ladder(m, 'sp')}${ladder(m, 'mp')}</div>
    ${section(L('Licence'), `<div class="facts">${fact(L('Class'), esc(mp?.license ?? 'R'))}${fact(L('Driver rating'), `${Math.round(mp?.dr ?? 1500)}${mp?.drGrade ? ` (${esc(mp.drGrade)})` : ''}`)}${fact(L('Safety rating'), `${(mp?.sr ?? 2.5).toFixed(2)}`)}${fact(L('Driving school'), `${m.completedLessons.length} / 4`)}</div>`)}
    ${r.challenges.length ? section(L('Today'), `<ul class="todo">${r.challenges.map((c) => `<li class="${c.progress >= c.target ? 'done' : ''}"><span>${esc(L(c.title))}</span><b>${c.progress >= c.target ? L('Done') : `${Math.min(c.progress, c.target)} / ${c.target}`}</b></li>`).join('')}</ul>`) : ''}
    ${section(L('Season {y}', { y: r.seasonYear }), `<div class="opts">${row(L('Start the season again'), btn(L('Start again'), 'prestige'), L('Level and XP go back to the start for a permanent star; your cars stay. Stars so far: {n}', { n: r.prestige }))}</div>`)}`;
}

// ---- friends ----------------------------------------------------------------------------------------------------------------
export function friends(m: Menu) {
  const id = m.identity, f = id.friends;
  if (!m.cloud.available) return `<p>${esc(id.friendsNote) || L('Friends need the online service, which cannot be reached right now.')}</p>`;
  const seen = (x: Friend) => (typeof x.seenAgo === 'number' ? L('Last seen {t}', { t: agoText(x.seenAgo + Math.max(0, Date.now() - id.friendsAt)) }) : L('Offline'));
  const who = (name: string, state: string, acts: string, on = false) => `<li class="member"><div class="mtext"><b>${esc(name)}</b><small class="${on ? 'good' : ''}">${state}</small></div><div class="acts">${acts}</div></li>`;
  return `<div class="form line">${field('fadd', L('Add a friend by name'), m.friendDraft, { max: USERNAME_MAX })}${btn(L('Add'), 'friend-add', { off: !id.claimed })}</div>${verdict(m.friendNote)}${id.friendsNote ? note(esc(id.friendsNote), 'bad') : ''}
    ${f.incoming.length ? section(L('Requests'), `<ul class="members">${f.incoming.map((u) => who(u, L('wants to be your friend'), btn(L('Accept'), 'friend-accept', { v: u }) + btn(L('Decline'), 'friend-remove', { v: u, quiet: true }))).join('')}</ul>`) : ''}
    ${section(L('Friends'), f.friends.length ? `<ul class="members">${f.friends.map((x) => who(x.username, `${x.online ? (x.party ? L('In the party {code}', { code: esc(x.party) }) : L('Online')) : seen(x)} · ${L('Level {n}', { n: x.level })}${x.license ? `, ${L('class {c}', { c: esc(x.license) })}` : ''}`,
      `${x.party && !m.party ? btn(L('Join'), 'friend-join', { v: x.party }) : ''}${btn(L('Remove'), 'friend-remove', { v: x.username, quiet: true })}`, x.online)).join('')}</ul>` : `<p>${L('No friends yet. Tell them your name, or add theirs above.')}</p>`, f.friends.length ? L('{n} online', { n: f.friends.filter((x) => x.online).length }) : '')}
    ${f.outgoing.length ? section(L('Sent'), `<ul class="members">${f.outgoing.map((u) => who(u, L('request sent'), btn(L('Take back'), 'friend-remove', { v: u, quiet: true }))).join('')}</ul>`) : ''}`;
}

export function profile(m: Menu) {
  const t = m.profileTab, req = m.identity.friends.incoming.length;
  return frame({ name: 'profile', cls: 'plain profile-card', title: esc(m.sel.name), back: { act: 'profile-back' },
    tabs: tabs('ptab', [{ v: 'career', label: L('Career') }, { v: 'friends', label: `${L('Friends')}${req ? ` (${req})` : ''}` }, { v: 'account', label: L('Account') }], t),
    body: `<div class="page" data-scroll="profile-${t}">${{ career, friends, account }[t](m)}</div>` });
}
