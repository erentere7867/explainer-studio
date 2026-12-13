// Shared top bar with optional back link, title, page actions, profile/memory, and settings.
import { fill, h, icon } from './dom.js';
import { go } from './main.js';
import { openAccountSheet, openSettings } from './sheets.js';
import { store } from './store.js';

export function topBar({ title, back = null, actions = [] } = {}) {
  const profileBtn = h('button', { class: 'icon-btn profile-btn', hidden: true, 'aria-label': 'Profile & progress', title: 'Profile & progress', onclick: openAccountSheet });
  const memFallback = store.memory ? h('button', { class: 'icon-btn', hidden: true, 'aria-label': 'Study profile & memory', title: 'Study profile & memory', onclick: () => go('/memory') }, icon('user')) : null;
  const sync = () => {
    const acc = store.account;
    const signedIn = !!acc?.user;
    profileBtn.hidden = !signedIn;
    if (memFallback) memFallback.hidden = signedIn;
    if (signedIn) {
      const initial = String(acc.user.name || acc.user.email || 'S').trim().charAt(0).toUpperCase() || 'S';
      fill(profileBtn, h('span', { class: 'avatar-initial' }, initial));
    }
  };
  sync();
  const bar = h('header', { class: 'topbar' },
    back ? h('button', { class: 'icon-btn', 'aria-label': back.label || 'Back', title: back.label || 'Back', onclick: () => go(back.to) }, icon('left')) : null,
    h('div', { class: 'title' }, typeof title === 'string' ? h('b', {}, title) : title),
    ...actions,
    memFallback,
    profileBtn,
    h('button', { class: 'icon-btn', 'aria-label': 'Settings', title: 'Settings', onclick: () => openSettings() }, icon('settings')));
  return { bar, sync };
}
