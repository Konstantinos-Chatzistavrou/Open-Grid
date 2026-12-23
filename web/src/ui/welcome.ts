// The first page on a new device (go on as a guest, or log in), then the name.
import type { Menu } from '../menu';
import { USERNAME_MAX, USERNAME_MIN, usernameError } from '../username';
import { WORDMARK } from './home';
import { btn } from './kit';
import { authNote, authStep, nameField, recoveryCard, signIn } from './profile';
import { L } from './text';

const gate = (name: string, title: string, body: string, foot: string) => `<div class="scr scr-gate ${name}"><header class="scr-head">${WORDMARK}</header><main class="scr-body"><div class="gate-col"><h1>${title}</h1>${body}<div class="acts gate-acts">${foot}</div></div></main></div>`;

export function welcome(m: Menu) {
  const off = m.authBusy;
  // a brand-new account first has to see its recovery codes: they are shown only once
  if (m.recoveryCodes.length) return gate('gate-card', L('Your account is ready'), recoveryCard(m), btn(L('Continue'), 'gate-continue', { main: true }));
  const second = m.authNeeds2fa || m.authForgotOpen;
  return gate('gate-card', L('Welcome'), second ? `${authStep(m)}${authNote(m)}` : `<p>${L('Real cities, street by street. Drive at once: an account is only for keeping your progress on other devices.')}</p>
    <div class="acts">${btn(L('Drive as a guest'), 'gate-guest', { main: true, off })}</div>
    ${m.cloud.available ? `<h2>${L('Or log in')}</h2>${signIn(m, false)}` : `<p class="dim">${L('Accounts need the online service, which cannot be reached right now. Everything else works without it.')}</p>`}${authNote(m)}`, '');
}

export function pickName(m: Menu) {
  const draft = m.unameDraft ?? (usernameError(m.sel.name) ? '' : m.sel.name);
  return gate('pick-card', L('What is your name?'), `<p>${L('Friends add you by it, and everybody sees it in a race.')}${m.cloud.available ? ` ${L('Nobody else can take it.')}` : ''}</p>
    ${nameField(m, draft)}<p class="dim">${L('{a} to {b} letters, digits, dots, dashes or underscores', { a: USERNAME_MIN, b: USERNAME_MAX })}</p>`, btn(L('Continue'), 'uname-save', { main: true, off: m.unameBusy }));
}
