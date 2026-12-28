// Study (#/study): everything to study in one place: practice, the exam, the calendar, the courses and the library.
import { courseList, editCourses } from './courses.js';
import { fill, h, icon, item, plural } from './dom.js';
import { lessonCard, uploadCard } from './home.js';
import { go } from './main.js';
import { countdown, nextExam, practicePath, stepName } from './plan.js';
import { courseOf, courseOfLesson, loadStudy, store, subscribe, titleOf } from './store.js';
import { topBar } from './top.js';

const TABS = { all: ['All', () => true], lessons: ['Lessons', (x) => x.lesson], notes: ['Notes and slides', (x) => x.job?.kind === 'notes'], sets: ['Questions', (x) => x.job && x.job.kind !== 'notes'] };

/** Today's step to practise now: a review first; what still waits for its lesson is not offered yet. */
export function practiceNow() {
  const steps = store.study?.days[0]?.steps || [], taught = (s) => !steps.some((x) => x.kind === 'lesson' && s.ideas.includes(x.ideas[0]));
  return steps.find((s) => s.kind === 'review') || steps.find((s) => s.kind === 'practice' && taught(s));
}

function doors() {
  const next = practiceNow(), exam = nextExam(), mock = exam?.course.covers.length ? exam.course : store.memory.courses.find((c) => c.covers.length), more = () => icon('chevron');
  return h('div', { class: 'list' }, item({ lead: 'quiz', title: 'Practice', sub: next ? next.kind === 'review' ? `${plural(next.ideas.length, 'topic')} to review` : `Next: ${stepName(next)}` : 'Any topic, with new questions every time', end: more(), onclick: () => go('/practice') }),
    mock ? item({ lead: 'clock', title: 'Mock exam', sub: `${mock.name}${exam?.course === mock ? `, the real one is ${countdown(exam.days)}` : ''}`, end: more(), onclick: () => go(practicePath({ mode: 'exam', course: mock.id })) }) : null,
    item({ lead: 'calendar', title: 'Calendar', sub: exam ? `${exam.label} ${countdown(exam.days)}` : 'Your plan, exams and reminders', end: more(), onclick: () => go('/calendar') }));
}

function library() {
  let tab = 'all', filter = '';
  const cards = new Map(), head = h('div', { class: 'section-head' }), tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Library filter' }), uploads = h('div', { class: 'uploads' }), empty = h('div', { class: 'empty' });
  const find = h('input', { class: 'input', type: 'search', placeholder: 'Search', 'aria-label': 'Search the library', oninput: () => { filter = find.value.toLowerCase(); draw(); } });
  const el = h('section', { class: 'section library' }, head, h('div', { class: 'lib-tools' }, find, tabs), uploads, empty);
  const card = (x) => {
    const rev = JSON.stringify(x), hit = cards.get(x.id);
    if (hit?.rev !== rev) cards.set(x.id, { rev, el: x.lesson ? lessonCard(x.lesson) : uploadCard(x.job) });
    return cards.get(x.id).el;
  };
  function draw() {
    const all = [...store.lessons.map((l) => ({ id: l.id, at: l.at || 0, lesson: l, words: l.title, course: courseOfLesson(l)?.name || l.subject || '' })), ...store.jobs.map((j) => ({ id: j.id, at: j.created, job: j, words: `${titleOf(j)} ${j.name || ''} ${j.subject || ''}`, course: courseOf(j)?.name || '' }))].sort((a, b) => b.at - a.at);
    el.classList.toggle('on-ipad', !all.length); // on a phone the rest of the page says it
    find.hidden = tabs.hidden = all.length <= 8;
    const list = all.filter((x) => TABS[tab][1](x) && `${x.words} ${x.course}`.toLowerCase().includes(filter));
    fill(head, h('h2', { class: 'on-phone' }, 'Library'), list.length < all.length ? h('span', { class: 'muted tabular' }, `${list.length} of ${all.length}`) : null);
    fill(tabs, Object.entries(TABS).map(([k, [label]]) => h('button', { 'aria-pressed': String(tab === k), onclick: () => { tab = k; draw(); } }, label)));
    empty.hidden = !!list.length;
    fill(empty, all.length ? [h('b', {}, 'No matching items'), 'Try another tab or clear the search.']
      : [h('b', {}, 'Nothing here yet'), 'Lessons you open and files you send in are kept here.', h('button', { class: 'btn secondary', onclick: () => go('/courses') }, store.memory?.courses.length ? 'Open your courses' : 'Add your courses')]);
    fill(uploads, list.map(card));
  }
  return { el, draw };
}

export function studyView(root) {
  const top = topBar({ title: h('b', {}, h('span', { class: 'on-phone' }, 'Study'), h('span', { class: 'on-ipad' }, 'Library')), large: true }), first = h('div', { class: 'on-phone' }), courses = h('section', { class: 'section on-phone' }), lib = library();
  root.replaceChildren(top, h('div', { class: 'scroll' }, h('main', { class: 'page' }, h('h1', {}, h('span', { class: 'on-phone' }, 'Study'), h('span', { class: 'on-ipad' }, 'Library')), first, courses, lib.el)));
  let key = '';
  const draw = () => {
    lib.draw();
    const k = JSON.stringify([store.memory?.courses, store.study, store.jobs.map((j) => j.courseId)]);
    if (k === key || !store.memory) return;
    key = k;
    fill(first, doors());
    fill(courses, h('div', { class: 'section-head' }, h('h2', {}, 'Courses'), store.memory.courses.length ? h('button', { class: 'link', onclick: editCourses }, 'Add or edit') : null), courseList());
  };
  draw();
  loadStudy().catch(() => {});
  return subscribe(draw);
}
