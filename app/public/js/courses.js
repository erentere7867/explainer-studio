// Courses: the list (#/courses) and one course (#/c/<id>): its exams, what it covers, in the order it is taught, with where the
// student stands and when each topic is up, and everything filed under it.
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { examSheet } from './exam-sheet.js';
import { fill, h, icon, item, menu, plural, toast } from './dom.js';
import { lessonCard, uploadCard } from './home.js';
import { go } from './main.js';
import { coursesEditor } from './memory.js';
import { countdown, dayText, daysTo, examLabel, practicePath } from './plan.js';
import { slipList } from './practice.js';
import { confirmSheet, openIdea, renamePrompt, sheet } from './sheets.js';
import { STATUS, addIdeas, colourOf, courseOf, courseOfLesson, dropCourse, friendly, ideaOf, loadStudy, setCourse, store, subscribe } from './store.js';
import { topBar } from './top.js';

const jobsIn = (id) => store.jobs.filter((j) => (id === 'none' ? !courseOf(j) : j.courseId === id));
/** The student's lessons of a course; one on a problem stands with its upload. */
const lessonsIn = (id) => store.lessons.filter((l) => !l.job && (courseOfLesson(l)?.id || 'none') === id);
const attempt = async (f, said) => { try { await f(); if (said) toast(said); return true; } catch (e) { toast(friendly(e)); return false; } };
export const pie = (ready) => h('i', { class: 'pie', 'aria-hidden': 'true', style: { '--p': ready || 0 } });

const stepsDone = (c) => c.covers.filter((x) => (ideaOf(x.id)?.status || 'new') !== 'new').length;
const stepsText = (c) => `${stepsDone(c)} of ${plural(c.covers.length, 'step')} done`;
/** How far a course is, in percent: ready for its exam, or along its path from zero. */
export const readyOf = (c) => (c.path ? Math.round((100 * stepsDone(c)) / c.covers.length) : store.study?.ready[c.id]);

export function editCourses() { const close = sheet({ title: 'Your courses', body: coursesEditor(), foot: [h('button', { class: 'btn primary', onclick: () => close() }, 'Done')] }); }

function courseRow(c) {
  const ready = readyOf(c), next = c.exams.find((e) => daysTo(e.date) >= 0);
  return item({ lead: pie(ready), cls: colourOf(c.id), title: c.name, sub: [next && `${examLabel(next)} ${countdown(daysTo(next.date))}`, c.path ? stepsText(c) : c.covers.length ? plural(c.covers.length, 'topic') : 'Add what it covers'].filter(Boolean).join(', '),
    end: ready == null || c.path ? icon('chevron') : h('span', { class: 'end tabular', 'aria-label': `about ${ready}% ready` }, `${ready}%`), onclick: () => go(`/c/${c.id}`) });
}
export function courseList() {
  if (!store.memory) return null;
  const { courses } = store.memory, loose = jobsIn('none').length + lessonsIn('none').length;
  if (!courses.length) return h('div', { class: 'empty' }, 'Add a course and its exam date, and every day until then gets a plan.', h('button', { class: 'btn primary', onclick: editCourses }, 'Add a course'));
  return h('div', { class: 'list' }, courses.map(courseRow), loose ? item({ lead: h('i', { class: 'pie none' }), title: 'No course', sub: plural(loose, 'item'), end: icon('chevron'), onclick: () => go('/c/none') }) : null);
}

export function coursesView(root) {
  const list = h('div'), top = topBar({ title: 'Courses', large: true, back: { to: '/study', label: 'Study' }, actions: [h('button', { class: 'btn quiet sm', onclick: editCourses }, 'Add or edit')] });
  root.replaceChildren(top, h('div', { class: 'scroll' }, h('main', { class: 'page' }, h('h1', {}, 'Courses'), list)));
  const draw = () => { fill(list, courseList()); };
  draw();
  loadStudy().catch(() => {});
  return subscribe(draw);
}

/** What the course covers: each topic with where the student stands on it. A tap opens it; new ones are typed as a list. */
function coversSection(c) {
  const input = h('input', { class: 'input', placeholder: 'Add topics, separated by commas', 'aria-label': 'Topics to add', maxlength: 1000 }), add = h('button', { class: 'btn secondary', type: 'submit' }, 'Add');
  const form = h('form', { class: 'add-row', onsubmit: async (e) => { e.preventDefault(); if (!input.value.trim()) return input.focus(); const names = input.value; input.value = ''; add.disabled = true; if (!await attempt(() => addIdeas(c.id, names))) input.value = names; add.disabled = false; } }, input, add);
  // The whole course is planned: what is not learned yet says the day it is up.
  const today = store.study?.days[0]?.date, day = new Map((store.study?.days || []).toReversed().flatMap((d) => d.steps.filter((x) => x.kind === 'lesson' && x.course === c.id).map((x) => [x.ideas[0], d.date])));
  const when = (id, s) => (day.has(id) ? day.get(id) === today ? 'Today' : dayText(day.get(id), { weekday: 'short', day: 'numeric', month: 'short' }) : s?.tries ? `${s.right} of ${s.tries} right` : STATUS[s?.status || 'new']);
  return h('section', { class: 'section course-topics' }, h('div', { class: 'section-head' }, h('h2', {}, c.path ? 'Your path' : 'Topics'), c.covers.length ? c.path ? null : h('button', { class: 'link', onclick: () => go('/welcome?step=seen') }, 'Say how far you are') : h('button', { class: 'link', onclick: () => askAgent(`List what ${c.name} usually covers and plan my days for it`, c.id) }, 'Ask your tutor to list them')),
    c.covers.length ? h('div', { class: 'list topics' }, c.covers.map((x) => { const s = ideaOf(x.id); return item({ lead: h('i', { class: `st ${s?.status || 'new'}`, title: STATUS[s?.status || 'new'] }), title: x.name, end: when(x.id, s), onclick: () => openIdea(x.id, c.id) }); }))
      : h('p', { class: 'muted' }, 'List its topics in the order they are taught, or send your syllabus or slides below. Your days are planned from this.'), c.path ? null : form);
}

export function courseView(root, id) {
  const own = id !== 'none', body = h('main', { class: 'page' }), title = h('b'), found = () => (own ? store.memory?.courses.find((x) => x.id === id) : { name: 'No course', exams: [], covers: [] });
  const more = h('button', { class: 'icon-btn', 'aria-label': 'More for this course', onclick: () => {
    const c = found(), n = jobsIn(id).length;
    if (c) menu(more, [{ label: 'Rename', icon: 'edit', onclick: () => renamePrompt({ title: 'Rename course', label: '', value: c.name, onSave: (name) => setCourse(id, { name }) }) },
      { label: 'Remove course', icon: 'trash', onclick: () => confirmSheet({ title: `Remove ${c.name}?`, message: n ? `What is filed under it (${n}) is kept, without a course.` : 'Nothing is filed under it.', onConfirm: async () => { await dropCourse(id); go('/courses', { replace: true }); } }) }], { label: 'Course' });
  } }, icon('more'));
  const top = topBar({ title, large: true, back: { to: '/study', label: 'Study' }, actions: own ? [more] : [] }), { el: ask } = askBox({ courseId: () => id, placeholder: 'Ask about this course', send: ({ message, ...extra }) => askAgent(message, id, extra) });
  root.replaceChildren(top, h('div', { class: 'scroll' }, body), own ? h('div', { class: 'agent-foot' }, ask) : '');
  const door = (glyph, label, path) => h('button', { onclick: () => go(path) }, icon(glyph), label);
  const examRow = (c, e) => item({ lead: 'calendar', title: examLabel(e), sub: `${dayText(e.date, { weekday: 'long', day: 'numeric', month: 'long' })}, ${countdown(daysTo(e.date))}`, end: icon('chevron'),
    onclick: () => examSheet({ course: c, exam: e }) });
  let drawn = '';
  const draw = () => {
    const c = found(), jobs = jobsIn(id), lessons = lessonsIn(id), s = store.study;
    if (!c) return fill(body, store.memory ? h('div', { class: 'empty' }, h('b', {}, 'Course not found'), 'It may have been removed.') : null);
    const ready = readyOf(c), next = c.exams.find((e) => daysTo(e.date) >= 0), slips = (s?.slips || []).filter((x) => c.covers.some((k) => k.id === x.idea));
    const key = JSON.stringify([c, slips, ready, s?.ideas.length, s?.days[0], jobs.map((j) => [j.id, j.rev]), lessons]);
    if (key === drawn || body.querySelector('input:focus')?.value) return;
    drawn = key;
    title.textContent = c.name;
    body.className = `page course ${colourOf(id)}`;
    fill(body, h('header', { class: 'course-head' }, h('h1', {}, c.name), ready == null && !next ? null : h('p', { class: 'course-facts' }, ready == null ? null : h('span', {}, pie(ready), c.path ? stepsText(c) : `About ${ready}% ready`), next ? h('span', { class: 'soon' }, `${examLabel(next)} ${countdown(daysTo(next.date))}`) : null)),
      own && c.covers.length ? h('div', { class: 'trio' }, door('quiz', 'Practise', practicePath({ course: id })), c.path ? null : door('clock', 'Mock exam', practicePath({ course: id, mode: 'exam' })), door('notes', 'Cheat sheet', `/cheat/course/${id}`)) : null,
      own ? coversSection(c) : null,
      slips.length ? h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Mistakes you keep making')), slipList(slips)) : null,
      own && !c.path ? h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Exams'), h('button', { class: 'link', onclick: () => examSheet({ course: c }) }, 'Add an exam')), c.exams.length ? h('div', { class: 'list' }, c.exams.map((e) => examRow(c, e))) : h('p', { class: 'muted' }, 'With a date, your days are planned up to it.')) : null,
      jobs.length + lessons.length ? h('section', { class: 'section course-lessons' }, h('div', { class: 'section-head' }, h('h2', {}, 'Lessons and material')), h('div', { class: 'uploads' }, lessons.map(lessonCard), jobs.map(uploadCard))) : null);
  };
  draw();
  loadStudy().catch(() => {});
  return subscribe(draw);
}
