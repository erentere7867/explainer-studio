// Shared top bar with optional back link, title, page actions, plan pill, memory, and settings.
import { fill, h, icon } from './dom.js';
import { go } from './main.js';
import { openAccountSheet, openSettings } from './sheets.js';
import { store } from './store.js';

export function topBar({ title, back = null, actions = [] } = {}) {
  const pill = h('button', { class: 'account-pill', hidden: true, 'aria-label': 'Account and plan', onclick: openAccountSheet });
  const sync = () => {
    const acc = store.account;
    pill.hidden = !acc?.plan;
    if (acc?.plan) fill(pill, h('span', { class: 'plan-name' }, acc.plan.name), typeof acc.credits === 'number' ? h('span', { class: 'plan-usage tabular' }, `${acc.credits} left`) : null);
  };
  sync();
  const bar = h('header', { class: 'topbar' },
    back ? h('button', { class: 'icon-btn', 'aria-label': back.label || 'Back', title: back.label || 'Back', onclick: () => go(back.to) }, icon('left')) : null,
    h('div', { class: 'title' }, typeof title === 'string' ? h('b', {}, title) : title),
    ...actions, pill,
    store.memory ? h('button', { class: 'icon-btn', 'aria-label': 'What your tutor knows', title: 'What your tutor knows', onclick: () => go('/memory') }, icon('user')) : null,
    h('button', { class: 'icon-btn', 'aria-label': 'Settings', title: 'Settings', onclick: () => openSettings() }, icon('settings')));
  return { bar, sync };
}
