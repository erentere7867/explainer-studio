// Study (#/study): everything to study in one place: the week, practice, the courses and the library.
import { courseGrid, editCourses } from './courses.js';
import { fill, h, icon, plural } from './dom.js';
import { uploadCard } from './home.js';
import { go } from './main.js';
import { runStep, weekStrip } from './plan.js';
import { courseOf, loadStudy, store, subscribe, titleOf } from './store.js';
import { topBar } from './top.js';

const TABS = { all: ['All', () => true], lessons: ['Lessons', (j) => j.kind === 'topic' || Object.values(j.lessons || {}).some((l) => l.status !== 'failed')],
  notes: ['Notes and slides', (j) => j.kind === 'notes'], sets: ['Questions', (j) => j.kind !== 'topic' && j.kind !== 'notes'] };

/** Today's step to practise now: a review first; what still waits for its lesson is not offered yet. */
export function practiceNow() {
  const steps = store.study?.days[0]?.steps || [], taught = (s) => !steps.some((x) => x.kind === 'lesson' && s.ideas.includes(x.ideas[0]));
  return steps.find((s) => s.kind === 'review') || steps.find((s) => s.kind === 'practice' && taught(s));
}

function practiseCard() {
  const next = practiceNow();
  return h('section', { class: 'card practise-now' }, h('div', { class: 'grow' }, h('h2', {}, next ? 'Practise now' : 'Practice'), h('p', {}, next ? `${next.kind === 'review' ? `${plural(next.ideas.length, 'topic')} to review` : next.title}, ${next.minutes} min` : 'Pick a topic or take a mock exam')),
    next ? h('button', { class: 'btn quiet', onclick: () => go('/practice') }, 'More') : null, h('button', { class: 'btn primary', onclick: () => (next ? runStep(next) : go('/practice')) }, next ? 'Start' : 'Open'));
}

function library() {
  let tab = 'all', filter = '';
  const cards = new Map(), head = h('div', { class: 'section-head' }), tabs = h('div', { class: 'seg lib-tabs', role: 'group', 'aria-label': 'Library filter' }), uploads = h('div', { class: 'uploads' }), empty = h('div', { class: 'empty' }, h('b', {}, 'No matching items'), 'Try another tab or clear the search.');
  const find = h('input', { class: 'input search-sm', type: 'search', placeholder: 'Search the library…', 'aria-label': 'Search the library', oninput: () => { filter = find.value.toLowerCase(); draw(); } });
  const el = h('section', { class: 'section' }, head, h('div', { class: 'lib-tools' }, tabs, find), uploads, empty);
  const card = (j) => {
    const rev = `${j.rev || 0}:${j.opened || 0}:${courseOf(j)?.name || ''}`, hit = cards.get(j.id);
    if (hit?.rev !== rev) cards.set(j.id, { rev, el: uploadCard(j) });
    return cards.get(j.id).el;
  };
  function draw() {
    el.hidden = !store.jobs.length;
    find.hidden = store.jobs.length <= 6;
    const list = store.jobs.filter((j) => TABS[tab][1](j) && `${titleOf(j)} ${j.name || ''} ${j.subject || ''} ${courseOf(j)?.name || ''}`.toLowerCase().includes(filter));
    fill(head, h('h2', {}, 'Library'), h('span', { class: 'muted small tabular' }, `${list.length} of ${store.jobs.length}`));
    fill(tabs, Object.entries(TABS).map(([k, [label]]) => h('button', { 'aria-pressed': String(tab === k), onclick: () => { tab = k; draw(); } }, label)));
    empty.hidden = !!list.length;
    fill(uploads, list.map(card));
  }
  return { el, draw };
}

export function studyView(root) {
  const top = topBar({ title: 'Study' }), week = h('div'), practise = h('div'), courses = h('section', { class: 'section' }), lib = library();
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, h('main', { class: 'page study-page' }, h('h1', {}, 'Study'), week, practise, courses, lib.el)));
  let key = '';
  const draw = () => {
    top.sync(); lib.draw();
    const k = JSON.stringify([store.memory?.courses, store.study, store.jobs.map((j) => j.courseId)]);
    if (k === key || !store.memory) return;
    key = k;
    fill(week, weekStrip());
    fill(practise, practiseCard());
    fill(courses, h('div', { class: 'section-head' }, h('h2', {}, 'Courses'), store.memory.courses.length ? h('button', { class: 'btn secondary sm', onclick: editCourses }, icon('plus'), 'Add or edit') : null), courseGrid());
  };
  draw();
  loadStudy().catch(() => {});
  return subscribe(draw);
}
