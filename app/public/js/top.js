// The top bar: the way back, the title, what the page can do, and the student's account.
import { fill, h, icon } from './dom.js';
import { go } from './main.js';
import { openAccountSheet } from './sheets.js';
import { store, subscribe } from './store.js';

/** The student's initial, the way it stands for them everywhere. */
export const initial = () => { const { name, email } = store.account?.user || {}; return h('span', { class: 'initial' }, String(name || email || '').trim().charAt(0).toUpperCase() || icon('user')); };

/** `large`: the page shows this title itself, so the bar only takes it over once that has scrolled away. */
export const topBar = ({ title, back = null, actions = [], large = false }) => h('header', { class: `topbar${large ? ' large' : ''}` },
  back ? h('button', { class: `icon-btn${['/', '/study'].includes(back.to) ? ' on-phone' : ''}`, 'aria-label': back.label, title: back.label, onclick: () => go(back.to) }, icon('left')) : null,
  h('div', { class: 'title' }, typeof title === 'string' ? h('b', {}, title) : title), ...actions,
  h('button', { class: 'icon-btn account-btn on-phone', 'aria-label': 'Your account and settings', onclick: openAccountSheet }, initial()));
// The account can arrive after the page.
subscribe(() => { const b = document.querySelector('.account-btn'); if (b) fill(b, initial()); });
