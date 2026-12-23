// Client router, persistent navigation rail/bar, keyboard "/" shortcut, and standalone iOS height fix.
import { agentView } from './agent.js';
import { calendarView } from './calendar.js';
import { cheatView } from './cheat.js';
import { courseView, coursesView } from './courses.js';
import { enter, h, icon, toast } from './dom.js';
import { homeView, uploadView } from './home.js';
import { lessonView } from './lesson.js';
import { memoryView } from './memory.js';
import { welcomeView } from './onboarding.js';
import { practiceView } from './practice.js';
import { sheetView } from './sheet.js';
import { studyView } from './study.js';
import { listen, loadAccount, loadMemory, loadStudy, store, subscribe } from './store.js';

const app = document.getElementById('app'), nav = document.getElementById('nav');
let leave = null;

const PLACES = [['home', '/', 'home', 'Home'], ['study', '/study', 'layers', 'Study'], ['tutor', '/a', 'tutor', 'Tutor']];
const PLACE_OF = { home: 'home', memory: 'home', study: 'study', u: 'study', cheat: 'study', courses: 'study', c: 'study', practice: 'study', calendar: 'study', a: 'tutor' };
const dueBadge = h('i', { class: 'nav-badge tabular', hidden: true });
const places = Object.fromEntries(PLACES.map(([key, path, glyph, label]) => [key, h('a', { class: 'nav-item', href: `#${path}`,
  onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(path); } },
  h('span', { class: 'nav-glyph' }, icon(glyph), key === 'study' ? dueBadge : null), h('span', { class: 'nav-label' }, label))]));
// The highlight behind the current tab: one element that slides from tab to tab.
const pill = h('i', { class: 'nav-pill', 'aria-hidden': 'true' }), wide = matchMedia('(min-width: 1024px)');
nav.append(pill, ...Object.values(places));
function movePill() {
  const on = nav.querySelector('[aria-current]'), glyph = on?.firstChild;
  if (!on?.offsetWidth) return;
  const [x, y, box] = wide.matches ? [on.offsetLeft, on.offsetTop, on] : [on.offsetLeft + glyph.offsetLeft, on.offsetTop + glyph.offsetTop, glyph];
  Object.assign(pill.style, { width: `${box.offsetWidth}px`, height: `${box.offsetHeight}px`, transform: `translate(${x}px, ${y}px)` });
  requestAnimationFrame(() => pill.classList.add('placed')); // the first time it is simply there
}
addEventListener('resize', movePill);
document.fonts?.ready.then(movePill);

function syncDueBadge() {
  const n = store.study?.days[0]?.steps.find((s) => s.kind === 'review')?.ideas.length || 0;
  dueBadge.hidden = !n;
  dueBadge.textContent = n > 9 ? '9+' : String(n);
  places.study.setAttribute('aria-label', n ? `Study, ${n} due` : 'Study');
}
subscribe(syncDueBadge);

function drawNav(view) {
  const place = PLACE_OF[view];
  nav.hidden = !place;
  document.body.classList.toggle('has-nav', !!place);
  for (const [key, el] of Object.entries(places)) key === place ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current');
  if (place) { movePill(); syncDueBadge(); loadStudy().catch(() => {}); }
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
  if ((m = /^\/l\/([a-f0-9]{12})$/.exec(path))) leave = lessonView(app, m[1]);
  else if ((m = /^\/u\/([a-f0-9]{12})$/.exec(path))) leave = uploadView(app, m[1], params);
  else if ((m = /^\/s\/([a-f0-9]{12})$/.exec(path))) leave = sheetView(app, m[1]);
  else if ((m = /^\/cheat\/course\/([a-f0-9]{12})$/.exec(path))) leave = cheatView(app, m[1], { course: true });
  else if ((m = /^\/cheat\/([a-f0-9]{12})$/.exec(path))) leave = cheatView(app, m[1]);
  else if ((m = /^\/c\/([a-f0-9]{12}|none)$/.exec(path))) leave = courseView(app, m[1]);
  else if (path === '/courses') leave = coursesView(app);
  else if (path === '/study') leave = studyView(app);
  else if (path === '/calendar') leave = calendarView(app, params);
  else if (path === '/a') leave = agentView(app);
  else if (path === '/practice') leave = practiceView(app, params);
  else if (store.memory && (path === '/welcome' || (path === '/' && !store.memory.profile.onboarded))) { leave = welcomeView(app, params); welcome = true; }
  else if (store.memory && path === '/memory') leave = memoryView(app);
  else { leave = homeView(app); onHome = path !== '/welcome'; }
  app.dataset.view = path.split('/')[1] || 'home';
  enter(app);
  drawNav(welcome ? 'welcome' : onHome ? 'home' : app.dataset.view);
}

addEventListener('popstate', route);
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"], [role="menu"]')) return;
  const box = document.querySelector('.ask textarea');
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
loadAccount();
loadMemory().then(() => {
  const path = (location.hash.slice(1) || '/').split('?')[0];
  if (!store.memory) return;
  // These wait for the student's memory: Home was shown in their place until now.
  if ((path === '/' && !store.memory.profile.onboarded) || (['/welcome', '/memory'].includes(path) && !document.querySelector('.mem, .onb'))) route();
});
window.addEventListener('reminder', ({ detail: r }) => toast(`Reminder: ${r.text}`, 0));
window.addEventListener('lesson-ready', ({ detail: l }) => { if (location.hash !== `#/l/${l.id}`) toast(`Your lesson on ${l.title} is ready`, 10e3, { label: 'Watch', onclick: () => go(`/l/${l.id}`) }); });
