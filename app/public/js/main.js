// Client router, persistent navigation rail/bar, keyboard "/" shortcut, and standalone iOS height fix.
import { agentView } from './agent.js';
import { calendarView } from './calendar.js';
import { cheatView } from './cheat.js';
import { courseView, coursesView } from './courses.js';
import { h, icon, toast } from './dom.js';
import { homeView, uploadView } from './home.js';
import { lessonView } from './lesson.js';
import { memoryView, welcomeView } from './memory.js';
import { reviewView } from './review.js';
import { sheetView } from './sheet.js';
import { listen, loadAccount, loadMemory, loadOverview, loadSettings, store, subscribe } from './store.js';

const app = document.getElementById('app'), nav = document.getElementById('nav');
let leave = null;

const PLACES = [['home', '/', 'home', 'Home'], ['courses', '/courses', 'layers', 'Courses'], ['review', '/review', 'quiz', 'Practice'], ['calendar', '/calendar', 'calendar', 'Calendar'], ['assistant', '/a', 'tutor', 'Assistant']];
const PLACE_OF = { home: 'home', u: 'home', s: 'home', cheat: 'courses', memory: 'home', courses: 'courses', c: 'courses', review: 'review', practice: 'review', calendar: 'calendar', a: 'assistant' };
const dueBadge = h('i', { class: 'nav-badge tabular', hidden: true });
const places = Object.fromEntries(PLACES.map(([key, path, glyph, label]) => [key, h('a', { class: 'nav-item', href: `#${path}`,
  onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(path); } },
  h('span', { class: 'nav-glyph' }, icon(glyph), key === 'review' ? dueBadge : null), h('span', { class: 'nav-label' }, label))]));
nav.append(...Object.values(places));

function syncDueBadge() {
  const n = store.overview?.due?.length || 0;
  dueBadge.hidden = !n;
  dueBadge.textContent = n > 9 ? '9+' : String(n);
  places.review.setAttribute('aria-label', n ? `Practice, ${n} due` : 'Practice');
}
subscribe(syncDueBadge);

function drawNav(view) {
  const place = PLACE_OF[view];
  nav.hidden = !place;
  document.body.classList.toggle('has-nav', !!place);
  for (const [key, el] of Object.entries(places)) key === place ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current');
  if (place) { syncDueBadge(); loadOverview().catch(() => {}); }
}

export function go(path, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', `#${path}`);
  route();
}

function route() {
  const [path, query = ''] = (location.hash.slice(1) || '/').split('?'), params = new URLSearchParams(query);
  leave?.(); leave = null;
  document.getElementById('layer').replaceChildren();
  document.querySelectorAll('.toast, .menu').forEach((x) => x.remove());
  document.querySelectorAll('.popover').forEach((x) => x.close?.());
  let m, welcome = false, onHome = false;
  if ((m = /^\/l\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(path))) leave = lessonView(app, m[1], m[2]);
  else if ((m = /^\/u\/([a-f0-9]{12})$/.exec(path))) leave = uploadView(app, m[1], params);
  else if ((m = /^\/s\/([a-f0-9]{12})\/([a-z0-9-]+)$/.exec(path))) leave = sheetView(app, m[1], m[2]);
  else if ((m = /^\/cheat\/course\/([a-f0-9]{12})$/.exec(path))) leave = cheatView(app, m[1], { kind: 'course' });
  else if ((m = /^\/cheat\/([a-f0-9]{12})$/.exec(path))) leave = cheatView(app, m[1]);
  else if ((m = /^\/c\/([a-f0-9]{12}|none)$/.exec(path))) leave = courseView(app, m[1]);
  else if (path === '/courses') leave = coursesView(app);
  else if (path === '/calendar') leave = calendarView(app);
  else if (/^\/a(\/[a-f0-9]{12}|\/new)?$/.test(path)) leave = agentView(app);
  else if (path === '/review' || path === '/practice') leave = reviewView(app, params);
  else if (store.memory && (path === '/welcome' || (path === '/' && !store.memory.profile.onboarded))) { leave = welcomeView(app); welcome = true; }
  else if (store.memory && path === '/memory') leave = memoryView(app);
  else { leave = homeView(app); onHome = path !== '/welcome'; }
  app.dataset.view = path.split('/')[1] || 'home';
  drawNav(welcome ? 'welcome' : onHome ? 'home' : app.dataset.view);
}

addEventListener('popstate', route);
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"], [role="menu"]')) return;
  const box = document.querySelector('.ask textarea, .agent-form textarea');
  if (box) { e.preventDefault(); box.focus(); }
});

function fitHomeScreenApp() {
  if (!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) return;
  const landscape = innerWidth > innerHeight;
  const tall = landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
  const wide = landscape ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  const short = tall - innerHeight, fix = short > 0 && short <= 64 && Math.abs(wide - innerWidth) < 2;
  app.style.bottom = fix ? 'auto' : '';
  app.style.height = fix ? `calc(${tall}px - var(--nav-pad, 0px))` : '';
  document.body.style.height = fix ? `${tall}px` : '';
}
fitHomeScreenApp();
addEventListener('resize', fitHomeScreenApp);
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
route();
listen();
loadSettings();
loadAccount();
loadMemory().then(() => {
  const path = (location.hash.slice(1) || '/').split('?')[0];
  if (!store.memory) return;
  if ((path === '/' && !store.memory.profile.onboarded) || ((path === '/welcome' || path === '/memory') && app.dataset.view !== 'welcome' && !document.querySelector('.mem'))) {
    route();
  }
});
window.addEventListener('reminder', ({ detail: r }) => toast(`Reminder: ${r.text}`, 0));
