// Client router, the way around the app (tabs or a sidebar), and what is listened to everywhere.
import { agentView } from './agent.js';
import { calendarView } from './calendar.js';
import { cheatView } from './cheat.js';
import { courseView, coursesView, editCourses, pie, readyOf } from './courses.js';
import { brand, enter, fill, h, icon, toast } from './dom.js';
import { homeView, uploadView } from './home.js';
import { setLanguage } from './i18n.js';
import { lessonView } from './lesson.js';
import { memoryView } from './memory.js';
import { welcomeView } from './onboarding.js';
import { helpFoot, leaveHelp } from './help.js';
import { practiceView } from './practice.js';
import { sheetView } from './sheet.js';
import { countdown, daysTo, examLabel } from './plan.js';
import { openPlus } from './plus.js';
import { openAccountSheet } from './sheets.js';
import { studyView } from './study.js';
import { colourOf, dropKept, listen, loadAccount, loadMemory, loadStudy, store, subscribe, useKept } from './store.js';
import { initial } from './top.js';

const app = document.getElementById('app'), nav = document.getElementById('nav');
let leave = null;

// The places of the app. A phone shows three of them as tabs at its foot; an iPad or a computer has a sidebar with all of
// them, the courses and the account. Both are this one element; css/app.css decides which it is, by the same query as here.
const roomy = matchMedia('(min-width: 744px) and (min-height: 600px)');
const PLACES = { home: ['/', 'home', 'Home'], tutor: ['/a', 'tutor', 'Tutor'], practice: ['/practice', 'quiz', 'Practice'], calendar: ['/calendar', 'calendar', 'Calendar'], study: ['/study', 'layers', [h('span', { class: 'on-phone' }, 'Study'), h('span', { class: 'on-ipad' }, 'Library')]] };
const PLACE_OF = { home: 'home', memory: 'account', study: 'study', u: 'study', cheat: 'study', courses: 'study', c: 'study', practice: 'practice', calendar: 'calendar', a: 'tutor' };
const link = (path, cls, ...kids) => h('a', { class: `nav-item ${cls}`, href: `#${path}`, onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(path); } }, ...kids);
const badge = () => h('i', { class: 'nav-badge tabular', hidden: true });
const places = Object.fromEntries(Object.entries(PLACES).map(([key, [path, glyph, label]]) => [key, link(path, `to-${key}`, h('span', { class: 'nav-glyph' }, icon(glyph), ['practice', 'study'].includes(key) ? badge() : null), h('span', { class: 'nav-label' }, label))]));
const courses = h('div', { class: 'side-courses' }), account = h('button', { class: 'nav-item side-account', onclick: openAccountSheet });
nav.append(h('a', { class: 'side-brand', href: '#/', 'aria-label': 'Home' }, brand()), ...Object.values(places), courses, account);

let view = '', drawnCourses = '';
function drawSide() {
  const due = store.study?.days[0]?.steps.find((s) => s.kind === 'review')?.ideas.length || 0, list = store.memory?.courses || [], user = store.account?.user;
  for (const el of nav.querySelectorAll('.nav-badge')) { el.hidden = !due; el.textContent = due > 9 ? '9+' : String(due); }
  fill(account, initial(), h('span', { class: 'nav-label' }, user?.name || 'Your account'));
  const key = JSON.stringify([list, list.map(readyOf)]);
  if (key !== drawnCourses) {
    drawnCourses = key;
    fill(courses, h('div', { class: 'side-head' }, 'Courses', h('button', { class: 'icon-btn', 'aria-label': 'Add or edit courses', onclick: editCourses }, icon('plus'))), list.map((c) => {
      const next = c.exams.find((e) => daysTo(e.date) >= 0);
      return link(`/c/${c.id}`, `to-course ${colourOf(c.id)}`, pie(readyOf(c)), h('span', { class: 'nav-label' }, c.name, next ? h('small', {}, `${examLabel(next)} ${countdown(daysTo(next.date))}`) : null));
    }));
  }
  markPlace();
}
/** Marks where we are. A tab stands for more than its own page: practice and the calendar are part of Study on a phone. */
function markPlace() {
  const place = PLACE_OF[view], on = roomy.matches ? places[place] : places[['practice', 'calendar'].includes(place) ? 'study' : place === 'account' ? 'home' : place], path = (location.hash.slice(1) || '/').split('?')[0], course = [...courses.querySelectorAll('a')].find((a) => a.hash === `#${path}`);
  for (const el of nav.querySelectorAll('.nav-item')) (roomy.matches && course ? el === course : el === on) ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current');
}
subscribe(drawSide);
roomy.addEventListener('change', markPlace);

function drawNav(to) {
  view = to;
  nav.hidden = !PLACE_OF[view];
  document.body.classList.toggle('has-nav', !nav.hidden);
  if (!nav.hidden) { drawSide(); loadStudy().catch(() => {}); }
}

export function go(path, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', `#${path}`);
  route();
}

function route() {
  try { show(); } catch (e) { if (!dropKept()) throw e; show(); }
}
function show() {
  const [path, query = ''] = (location.hash.slice(1) || '/').split('?'), params = new URLSearchParams(query);
  leave?.(); leave = null; leaveHelp();
  document.getElementById('layer').replaceChildren();
  document.querySelectorAll('.toast, .menu').forEach((x) => x.remove());
  document.querySelectorAll('.popover').forEach((x) => x.close?.());
  let m, welcome = false, onHome = false;
  useKept(path === '/');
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
  if (!welcome && !app.querySelector('.agent-foot')) app.append(helpFoot(app.dataset.view) || '');
  enter(app);
  drawNav(welcome ? 'welcome' : onHome ? 'home' : app.dataset.view);
}

addEventListener('popstate', route);
// Any page's scroll: the bar gets its line, and the page's large title once that has gone under it.
app.addEventListener('scroll', ({ target }) => {
  const bar = app.querySelector('.topbar'), h1 = target.classList.contains('scroll') && target.querySelector('h1');
  if (!bar || !target.classList.contains('scroll')) return;
  bar.classList.toggle('scrolled', target.scrollTop > 2);
  bar.classList.toggle('past', !h1 || h1.getBoundingClientRect().bottom < bar.getBoundingClientRect().bottom);
}, { capture: true, passive: true });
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
addEventListener('load', () => navigator.serviceWorker?.register('/sw.js').catch(() => {})); // opens the app from this device next time
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
route();
listen();
loadAccount();
loadMemory().then(async () => {
  const path = (location.hash.slice(1) || '/').split('?')[0];
  if (!store.memory) return;
  // In the student's language; whoever is new gets the phone's, when the app speaks it.
  const { profile, choices } = store.memory, phone = (navigator.language || '').slice(0, 2);
  await setLanguage(!profile.onboarded && choices.languages[phone] ? phone : profile.language).catch(() => {});
  // These wait for the student's memory: Home was shown in their place until now.
  if ((path === '/' && !store.memory.profile.onboarded) || (['/welcome', '/memory'].includes(path) && !document.querySelector('.mem, .onb'))) route();
});
window.addEventListener('reminder', ({ detail: r }) => toast(`Reminder: ${r.text}`, 0));
window.addEventListener('lesson-ready', ({ detail: l }) => { if (location.hash !== `#/l/${l.id}`) toast(`Your lesson on ${l.title} is ready`, 10e3, { label: 'Watch', onclick: () => go(`/l/${l.id}`) }); });
window.addEventListener('limit', ({ detail }) => openPlus(detail)); // a plan's limit was reached, wherever it was
