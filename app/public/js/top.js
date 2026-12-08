// The one top bar of every page: a way back on a page under another, the page's name, what the page adds, then the
// plan, what the tutor knows and the settings. (A lesson has its own bar: it fills the screen.)
import { fill, h, icon } from './dom.js';
import { go } from './main.js';
import { openAccountSheet, openSettings } from './sheets.js';
import { store } from './store.js';

function accountPill() {
  const pill = h('button', { class: 'account-pill', type: 'button', hidden: true, 'aria-label': 'Account and plan', onclick: openAccountSheet });
  const sync = () => {
    const acc = store.account;
    pill.hidden = !acc?.plan;
    if (acc?.plan) fill(pill, h('span', { class: 'plan-name' }, acc.plan.name), typeof acc.credits === 'number' ? h('span', { class: 'plan-usage tabular' }, `${acc.credits} left`) : null);
  };
  sync();
  return { pill, sync };
}

/** { bar, sync }: `title` is a node or a string, `back` = { to, label } on a page under another, `actions` the page's own buttons. sync redraws the plan. */
export function topBar({ title, back = null, actions = [] } = {}) {
  const acct = accountPill();
  const bar = h('header', { class: 'topbar' },
    back ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': back.label || 'Back', title: back.label || 'Back', onclick: () => go(back.to) }, icon('left')) : null,
    h('div', { class: 'title' }, typeof title === 'string' ? h('b', {}, title) : title),
    ...actions, acct.pill,
    store.memory ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'What your tutor knows', title: 'What your tutor knows', onclick: () => go('/memory') }, icon('user')) : null,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Settings', title: 'Settings', onclick: () => openSettings() }, icon('settings')));
  return { bar, sync: acct.sync };
}
