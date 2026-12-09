// Courses list (#/courses), home course rows, and single course view (#/c/<course>).
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { edgeFade, fill, h, icon, menu, plural, toast } from './dom.js';
import { resumeCard, uploadCard } from './home.js';
import { go } from './main.js';
import { coursesEditor } from './memory.js';
import { conceptChip } from './review.js';
import { confirmSheet, renamePrompt, sheet } from './sheets.js';
import { topBar } from './top.js';
import { courseOf, currentSettings, dropCourse, friendly, loadReviewOverview, recentLessons, setCourse, store, subscribe } from './store.js';

const examLabel = (e) => e?.title || { midterm: 'Midterm', final: 'Final', quiz: 'Quiz' }[e?.kind] || 'Exam';
export function daysTo(date) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || '');
  return m ? Math.round((new Date(+m[1], m[2] - 1, +m[3]) - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
}
export const shortDate = (date) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const longDate = (date) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
export const countdown = (d) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);
export const nextExam = () => (store.memory?.courses || []).map((course) => ({ course, days: daysTo(course.exam) })).filter((x) => x.days != null && x.days >= 0).sort((a, b) => a.days - b.days)[0] || null;

const inCourse = (id) => (j) => (id === 'none' ? !courseOf(j) : j.courseId === id);

export function courseStats(id, overview) {
  const jobs = store.jobs.filter(inCourse(id)), ids = new Set(jobs.map((j) => j.id));
  const match = (list) => (list || []).filter((c) => (c.jobs || c.lessons?.map((l) => l.job) || []).some((j) => ids.has(j)));
  const ideas = match(overview?.concepts), due = match(overview?.due);
  return {
    jobs, due, ideas,
    sets: jobs.filter((j) => j.kind !== 'topic' && (j.questions?.length || 0) > 1).length,
    lessons: jobs.reduce((n, j) => n + Object.values(j.lessons || {}).filter((l) => l.status !== 'failed').length, 0),
    secure: ideas.filter((c) => c.status === 'secure').length,
  };
}

function courseCard(c, overview) {
  const s = courseStats(c.id, overview), d = daysTo(c.exam);
  const weak = s.ideas.filter((x) => x.status !== 'secure').sort((a, b) => a.mastery - b.mastery)[0];
  return h('button', { class: 'course', onclick: () => go(`/c/${c.id}`) },
    h('span', { class: 'course-name' }, h('b', {}, c.name),
      h('span', { class: 'course-line' }, [s.lessons && plural(s.lessons, 'lesson'), s.sets && plural(s.sets, 'question set'), s.due.length && `${s.due.length} due for review`].filter(Boolean).join(' · ')
        || h('span', { class: 'course-start' }, 'Start with a topic'))),
    s.ideas.length ? h('span', { class: 'course-ideas' },
      h('span', { class: 'meter', role: 'img', 'aria-label': `${s.secure} of ${plural(s.ideas.length, 'idea')} secure` }, h('i', { style: { width: `${Math.round((100 * s.secure) / s.ideas.length)}%` } })),
      h('span', {}, weak ? `Practise: ${weak.concept}` : 'Every idea secure')) : h('span'),
    d == null ? h('span') : h('span', { class: `course-exam${d >= 0 && d <= 7 ? ' soon' : ''}` }, h('b', { class: 'tabular' }, shortDate(c.exam)), h('small', {}, d < 0 ? 'Exam passed' : `Exam ${countdown(d)}`)),
    icon('chevron'));
}

export function courseGrid(overview) {
  if (!store.memory) return null;
  const courses = store.memory.courses || [];
  if (!courses.length) {
    return h('button', { class: 'course add', onclick: editCourses },
      h('span', { class: 'course-name' }, h('b', {}, 'Add your courses'), h('span', { class: 'course-line' }, 'Each lesson is then filed under its course.')), icon('chevron'));
  }
  const loose = store.jobs.filter(inCourse('none')).length;
  return h('div', { class: 'courses' }, courses.map((c) => courseCard(c, overview)),
    loose ? h('button', { class: 'course', onclick: () => go('/c/none') },
      h('span', { class: 'course-name' }, h('b', {}, 'Not filed'), h('span', { class: 'course-line' }, plural(loose, 'item'))), h('span'), h('span'), icon('chevron')) : null);
}

export function editCourses() {
  const close = sheet({ title: 'Your courses', body: coursesEditor(), foot: [h('button', { class: 'btn primary', onclick: () => close() }, 'Done')] });
}

const renameCourse = (c) => renamePrompt({ title: 'Rename course', label: '', value: c.name, onSave: (name) => setCourse(c.id, { name }) });
const removeCourse = (c, uploads) => {
  const notes = store.memory.preferences.filter((x) => x.course === c.id).length;
  confirmSheet({
    title: `Remove ${c.name}?`,
    message: [uploads ? `Its lessons and questions (${uploads}) are kept, under no course.` : 'Nothing is filed under it.',
      notes && `${notes === 1 ? 'The note' : `The ${notes} notes`} your tutor keeps for this course alone ${notes === 1 ? 'is' : 'are'} removed with it.`].filter(Boolean).join(' '),
    onConfirm: async () => { await dropCourse(c.id); go('/', { replace: true }); toast('Course removed.'); },
  });
};

export function coursesView(root) {
  const body = h('main', { class: 'page courses-page' }), list = h('div'), top = topBar({ title: 'Courses' });
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));
  let overview = null;
  fill(body, h('div', { class: 'hello split' }, h('div', {}, h('h1', {}, 'Courses'), h('p', {}, 'Each lesson and question set is filed under its course.')),
    h('button', { class: 'btn secondary', onclick: editCourses }, icon('edit'), 'Edit courses')), list);
  const draw = () => { top.sync(); fill(list, courseGrid(overview)); };
  draw();
  loadReviewOverview().then((d) => { overview = d; draw(); }).catch(() => {});
  return subscribe(draw);
}

export function courseView(root, id) {
  const body = h('main', { class: 'page course-page' }), title = h('div', { class: 'stack' });
  let overview = null, drawn = '';
  const named = store.memory?.courses.find((x) => x.id === id)?.name;
  const ask = askBox({ courseId: id === 'none' ? null : id, placeholder: named ? `Ask about ${named}, or name a topic to learn` : 'Ask anything, or name a topic to learn',
    onAsk: (t) => askAgent(t, currentSettings(), id === 'none' ? null : id) });
  const head = h('header', { class: 'course-head' }), strip = h('section', { class: 'section', 'aria-label': 'This course now', hidden: true });
  const lessons = h('section', { class: 'section', hidden: true }), uploads = h('section', { class: 'section' });
  const ideas = h('section', { class: 'section', hidden: true }), due = h('section', { class: 'section', hidden: true });
  const date = h('input', { class: 'exam-pick', type: 'date', tabindex: -1, 'aria-hidden': 'true', onchange: async () => {
    try { await setCourse(id, { exam: date.value }); toast(date.value ? 'Exam date saved.' : 'Exam date removed.'); } catch (e) { toast(friendly(e)); }
  } });
  const pick = () => { try { date.showPicker(); } catch { date.classList.add('shown'); date.removeAttribute('tabindex'); date.removeAttribute('aria-hidden'); date.focus(); } };
  const more = h('button', { class: 'icon-btn', 'aria-label': 'More for this course', onclick: () => {
    const c = store.memory?.courses.find((x) => x.id === id);
    if (c) menu(more, [{ label: 'Rename', icon: 'edit', onclick: () => renameCourse(c) }, { label: 'Remove', icon: 'trash', onclick: () => removeCourse(c, store.jobs.filter(inCourse(id)).length) }], { label: 'Course' });
  } }, icon('more'));
  const top = topBar({ title, back: { to: '/courses', label: 'All courses' }, actions: id === 'none' ? [] : [more] });
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));

  const draw = () => {
    top.sync();
    const c = id === 'none' ? { name: 'Not filed' } : store.memory?.courses.find((x) => x.id === id);
    if (!c) { fill(body, store.memory ? h('div', { class: 'empty' }, h('b', {}, 'No such course'), 'It may have been removed.') : null); return; }
    const ahead = (c.exams || []).filter((e) => daysTo(e.date) >= 0), next = ahead[0] || (c.exams || []).find((e) => e.date === c.exam);
    const exam = next?.date || c.exam || '', s = courseStats(id, overview), d = daysTo(exam), editing = document.activeElement === date;
    fill(title, h('b', {}, c.name));
    if (!editing) date.value = exam;
    fill(head, h('h1', {}, c.name),
      h('p', { class: 'muted' }, id === 'none' ? 'Lessons and questions that fit none of your courses. Open one to move it.'
        : [s.lessons && plural(s.lessons, 'lesson'), s.sets && plural(s.sets, 'question set'), s.ideas.length ? `${s.secure} of ${plural(s.ideas.length, 'idea')} secure` : null].filter(Boolean).join(' · ')),
      id === 'none' ? null : h('div', { class: 'exam-row' },
        exam ? h('span', {}, `${examLabel(next)} `, h('b', {}, longDate(exam)), d < 0 ? ' · passed' : ` · ${countdown(d)}`) : null,
        h('span', { class: 'exam-change' }, h('button', { class: 'link', onclick: pick }, exam ? 'Change' : 'Add exam date'), date)));
    const later = ahead.slice(1);
    if (later.length) head.append(h('ul', { class: 'exam-later' }, later.map((e) => h('li', {}, `${examLabel(e)} `, h('b', {}, longDate(e.date)), ` · ${countdown(daysTo(e.date))}`))));
    if (editing) date.focus();
    if (!body.firstChild) fill(body, head, id === 'none' ? null : ask, strip, due, lessons, uploads, ideas);
    const recent = recentLessons().filter((r) => inCourse(id)(r.job) && r.lesson.status !== 'failed');
    const key = `${recent.map((r) => `${r.job.id}:${r.part}:${r.job.rev || 0}:${r.lesson.resume?.t || 0}`).join('|')}#${s.jobs.map((j) => `${j.id}:${j.rev || 0}`).join('|')}#${s.ideas.length}#${s.due.length}#${exam}`;
    if (key === drawn) return;
    drawn = key;
    const cell = (label, big, text, onclick) => h(onclick ? 'button' : 'div', { class: 'today-cell', ...(onclick && { onclick }) },
      h('span', { class: 'label' }, label), big == null ? null : h('span', { class: 'big mono' }, big), h('span', { class: 'text' }, text));
    const reviewDue = () => go(`/review?${s.due.map((x) => `concept=${encodeURIComponent(x.concept)}`).join('&')}&label=${encodeURIComponent(named || 'this course')}`);
    const cells = [
      exam && d >= 0 ? cell(`Next ${examLabel(next).toLowerCase()}`, d, `${d === 1 ? 'day' : 'days'} to go · ${shortDate(exam)}`) : null,
      s.due.length ? cell('Review', s.due.length, `${s.due.length === 1 ? 'idea is' : 'ideas are'} due today`, reviewDue) : null,
      s.ideas.length ? cell('Ideas', `${s.secure}/${s.ideas.length}`, 'secure so far') : null,
    ].filter(Boolean);
    strip.hidden = cells.length < 2;
    fill(strip, strip.hidden ? null : h('div', { class: 'today' }, cells));
    due.hidden = !s.due.length;
    fill(due, h('div', { class: 'section-head' }, h('h2', {}, 'Due for review'), h('button', { class: 'btn secondary sm', onclick: reviewDue }, icon('replay'), 'Start review')),
      h('div', { class: 'chips-row' }, s.due.map(conceptChip)));
    lessons.hidden = !recent.length;
    fill(lessons, h('div', { class: 'section-head' }, h('h2', {}, 'Lessons')), edgeFade(h('div', { class: 'rail' }, recent.map(resumeCard))));
    ideas.hidden = !s.ideas.length;
    fill(ideas, h('div', { class: 'section-head' }, h('h2', {}, 'Ideas in this course')),
      h('div', { class: 'chips-row' }, [...s.ideas].sort((a, b) => a.mastery - b.mastery).map(conceptChip)));
    const sets = s.jobs.filter((j) => j.kind !== 'topic' || !Object.values(j.lessons || {}).some((l) => l.status !== 'failed'));
    uploads.hidden = !!s.jobs.length && !sets.length;
    fill(uploads, h('div', { class: 'section-head' }, h('h2', {}, s.jobs.length ? 'Questions and question sets' : 'Start this course')),
      s.jobs.length ? h('div', { class: 'uploads' }, sets.map(uploadCard))
        : h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'), id === 'none' ? 'Lessons that fit none of your courses are kept here.' : 'Name a topic above to be taught it, or attach a photo or PDF of your questions.'));
  };
  draw();
  loadReviewOverview().then((d) => { overview = d; drawn = ''; draw(); }).catch(() => {});
  return subscribe(draw);
}
