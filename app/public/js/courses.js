// Courses: the list (#/courses) and one course (#/c/<id>): its exams, what it covers and where the student stands on each
// idea, the days ahead, and everything filed under it.
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { fill, h, icon, menu, plural, toast } from './dom.js';
import { uploadCard } from './home.js';
import { go } from './main.js';
import { coursesEditor } from './memory.js';
import { countdown, dayText, daysTo, examLabel, practicePath, stepRow } from './plan.js';
import { slipList } from './practice.js';
import { confirmSheet, openIdea, renamePrompt, sheet } from './sheets.js';
import { STATUS, addExam, addIdeas, courseOf, dropCourse, dropIdea, friendly, ideaOf, loadStudy, removeExam, setCourse, store, subscribe } from './store.js';
import { topBar } from './top.js';

const jobsIn = (id) => store.jobs.filter((j) => (id === 'none' ? !courseOf(j) : j.courseId === id));
const attempt = async (f, said) => { try { await f(); if (said) toast(said); return true; } catch (e) { toast(friendly(e)); return false; } };

export function editCourses() { const close = sheet({ title: 'Your courses', body: coursesEditor(), foot: [h('button', { class: 'btn primary', onclick: () => close() }, 'Done')] }); }

function courseCard(c) {
  const ready = store.study?.ready[c.id], n = jobsIn(c.id).length, next = c.exams.find((e) => daysTo(e.date) >= 0), d = next && daysTo(next.date);
  return h('button', { class: 'course', onclick: () => go(`/c/${c.id}`) }, h('span', { class: 'course-name' }, h('b', {}, c.name), h('span', { class: 'course-line' }, [c.covers.length && plural(c.covers.length, 'idea'), n && plural(n, 'item')].filter(Boolean).join(', ') || h('span', { class: 'course-start' }, 'Add what it covers'))),
    ready == null ? null : h('span', { class: 'course-ideas' }, h('span', { class: 'meter', role: 'img', 'aria-label': `${ready}% ready` }, h('i', { style: { width: `${ready}%` } })), h('span', {}, `About ${ready}% ready`)),
    next ? h('span', { class: `course-exam${d <= 7 ? ' soon' : ''}` }, h('b', { class: 'tabular' }, `${examLabel(next)} ${dayText(next.date)}`), h('small', {}, countdown(d))) : null, icon('chevron'));
}
export function courseGrid() {
  if (!store.memory) return null;
  const { courses } = store.memory, loose = jobsIn('none').length;
  if (!courses.length) return h('button', { class: 'course add', onclick: editCourses }, h('span', { class: 'course-name' }, h('b', {}, 'Add your courses'), h('span', { class: 'course-line' }, 'With what a course covers and when its exam is, every day gets its plan.')), icon('chevron'));
  return h('div', { class: 'courses' }, courses.map(courseCard), loose ? h('button', { class: 'course', onclick: () => go('/c/none') }, h('span', { class: 'course-name' }, h('b', {}, 'No course'), h('span', { class: 'course-line' }, plural(loose, 'item'))), icon('chevron')) : null);
}

export function coursesView(root) {
  const list = h('div'), top = topBar({ title: 'Courses' });
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, h('main', { class: 'page courses-page' }, h('div', { class: 'hello split' }, h('h1', {}, 'Courses'), h('button', { class: 'btn secondary', onclick: editCourses }, icon('plus'), 'Add or edit')), list)));
  const draw = () => { top.sync(); fill(list, courseGrid()); };
  draw();
  loadStudy().catch(() => {});
  return subscribe(draw);
}

function addExamSheet(course) {
  const kind = h('select', { class: 'input' }, Object.entries(store.memory.choices.kinds).map(([v, l]) => h('option', { value: v }, l))), title = h('input', { class: 'input', maxlength: 60, placeholder: 'Only if it has a name' }), date = h('input', { class: 'input tabular', type: 'date' });
  const save = async () => { if (!date.value) return date.focus(); if (await attempt(() => addExam(course.id, { kind: kind.value, title: title.value.trim(), date: date.value }), 'Exam saved.')) close(); };
  const field = (label, el) => h('label', { class: 'field' }, h('span', {}, label), el);
  const close = sheet({ title: `An exam in ${course.name}`, body: [field('Date', date), field('Kind', kind), field('Name', title)], foot: [h('button', { class: 'btn quiet', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save')] });
}

/** What the course covers: each idea with where the student stands. A tap opens it; new ones are typed as a list. */
function coversSection(c) {
  const input = h('input', { class: 'input', placeholder: 'Topics, separated by commas', 'aria-label': 'Topics to add', maxlength: 1000 }), add = h('button', { class: 'btn secondary', type: 'submit' }, icon('plus'), 'Add');
  const form = h('form', { class: 'add-row', onsubmit: async (e) => { e.preventDefault(); if (!input.value.trim()) return input.focus(); const names = input.value; input.value = ''; add.disabled = true; if (!await attempt(() => addIdeas(c.id, names))) input.value = names; add.disabled = false; } }, input, add);
  const rows = c.covers.map((x) => {
    const s = ideaOf(x.id), more = h('button', { class: 'icon-btn', 'aria-label': `More for ${x.name}`, onclick: () => menu(more, [{ label: 'Practise', icon: 'quiz', onclick: () => go(practicePath({ ideas: [x.id], course: c.id })) }, { label: 'Not in this course', icon: 'close', onclick: () => attempt(() => dropIdea(c.id, x.id)) }], { label: x.name }) }, icon('more'));
    return h('div', { class: 'cover-row' }, h('button', { class: 'cover-open', onclick: () => openIdea(x.id, c.id) }, h('i', { class: `st ${s?.status || 'new'}`, 'aria-hidden': 'true' }), h('b', {}, x.name), h('span', { class: 'muted small' }, s?.tries ? `${s.right} of ${s.tries} right` : STATUS[s?.status || 'new'])), more);
  });
  return h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'What it covers'), c.covers.length ? null : h('button', { class: 'btn soft sm', onclick: () => askAgent(`List what ${c.name} usually covers and plan my days for it`, c.id) }, icon('sparkle'), 'Ask your tutor')),
    c.covers.length ? h('div', { class: 'card cover-list' }, rows) : h('p', { class: 'muted' }, 'List its topics, in the order they are taught, or send your syllabus or slides above. Your days are planned from this.'), form);
}

export function courseView(root, id) {
  const own = id !== 'none', body = h('main', { class: 'page course-page' }), title = h('b'), more = h('button', { class: 'icon-btn', 'aria-label': 'More for this course', onclick: () => {
    const c = store.memory?.courses.find((x) => x.id === id), n = jobsIn(id).length;
    if (c) menu(more, [{ label: 'Rename', icon: 'edit', onclick: () => renamePrompt({ title: 'Rename course', label: '', value: c.name, onSave: (name) => setCourse(id, { name }) }) },
      { label: 'Remove course', icon: 'trash', onclick: () => confirmSheet({ title: `Remove ${c.name}?`, message: n ? `What is filed under it (${n}) is kept, without a course.` : 'Nothing is filed under it.', onConfirm: async () => { await dropCourse(id); go('/courses', { replace: true }); } }) }], { label: 'Course' });
  } }, icon('more'));
  const top = topBar({ title, back: { to: '/courses', label: 'All courses' }, actions: own ? [more] : [] }), { el: ask } = askBox({ courseId: () => (own ? id : null), placeholder: 'Ask about this course, or send its slides, syllabus or a past exam…', send: ({ message, ...extra }) => askAgent(message, own ? id : null, extra) });
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));
  let drawn = '';
  const slot = h('div'), rest = h('div');
  const draw = () => {
    top.sync();
    const c = own ? store.memory?.courses.find((x) => x.id === id) : { name: 'No course', exams: [], covers: [] }, jobs = jobsIn(id), s = store.study;
    if (!c) return fill(body, store.memory ? h('div', { class: 'empty' }, h('b', {}, 'Course not found'), 'It may have been removed.') : null);
    const ready = s?.ready[id], days = (s?.days || []).map((d) => ({ ...d, steps: d.steps.filter((x) => x.course === id) })).filter((d) => d.steps.length).slice(0, 5), slips = (s?.slips || []).filter((x) => c.covers.some((k) => k.id === x.idea));
    const key = JSON.stringify([c, days, slips, ready, s?.ideas.length, jobs.map((j) => [j.id, j.rev])]);
    if (key === drawn || rest.querySelector('input:focus')?.value) return;
    drawn = key;
    title.textContent = c.name;
    fill(slot, h('header', { class: 'course-hero' }, h('div', { class: 'course-hero-top' }, h('h1', {}, c.name), ready == null ? null : h('div', { class: 'course-ring' }, h('b', { class: 'tabular' }, `${ready}%`), h('span', {}, 'ready'))),
      own ? h('div', { class: 'exam-chips' }, c.exams.map((e) => h('span', { class: `exam-pill${daysTo(e.date) >= 0 && daysTo(e.date) <= 7 ? ' soon' : ''}` }, h('b', {}, examLabel(e)), h('span', {}, ` ${dayText(e.date, { weekday: 'short', day: 'numeric', month: 'short' })}, ${countdown(daysTo(e.date))}`),
        h('button', { class: 'exam-x', 'aria-label': `Remove ${examLabel(e)}`, onclick: () => attempt(() => removeExam(e.id)) }, icon('close')))), h('button', { class: 'exam-add-btn', onclick: () => addExamSheet(c) }, icon('plus'), 'Add an exam')) : null,
      own && c.covers.length ? h('div', { class: 'course-actions' }, h('button', { class: 'btn primary sm', onclick: () => go(practicePath({ course: id })) }, icon('quiz'), 'Practise'), h('button', { class: 'btn secondary sm', onclick: () => go(practicePath({ course: id, mode: 'exam' })) }, icon('clock'), 'Mock exam'), h('button', { class: 'btn secondary sm', onclick: () => go(`/cheat/course/${id}`) }, icon('notes'), 'Cheat sheet')) : null));
    if (!body.contains(slot)) fill(body, slot, own ? ask : null, rest);
    fill(rest, days.length ? h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'The days ahead'), h('button', { class: 'link', onclick: () => go('/calendar') }, 'Calendar')),
      days.map((d, i) => h('div', { class: 'card day-card' }, h('h3', {}, d.date === s.days[0].date ? 'Today' : dayText(d.date, { weekday: 'long', day: 'numeric', month: 'short' })), h('ol', { class: 'today-steps' }, d.steps.map((x, k) => h('li', {}, stepRow(x, { next: !i && !k }))))))) : null,
    own ? coversSection(c) : null, slips.length ? h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Slips you keep making')), slipList(slips)) : null,
    h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Lessons and material')), jobs.length ? h('div', { class: 'uploads' }, jobs.map(uploadCard)) : h('div', { class: 'empty' }, own ? 'What you make or send in for this course is kept here.' : 'Everything is filed under a course.')));
  };
  draw();
  loadStudy().catch(() => {});
  return subscribe(draw);
}
