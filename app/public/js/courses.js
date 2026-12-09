// Courses: the cards on the home screen and a course's own page (#/c/<course>, or #/c/none for what is not filed):
// its exam date, a box to ask in it, its lessons, its uploads and the ideas met in them.
import { askBox } from './ask.js';
import { edgeFade, fill, h, icon, menu, toast } from './dom.js';
import { pageTop, resumeCard, uploadCard } from './home.js';
import { go } from './main.js';
import { coursesEditor } from './memory.js';
import { conceptChip } from './review.js';
import { sheet } from './sheets.js';
import { courseOf, dropCourse, friendly, loadReviewOverview, recentLessons, setCourse, store, subscribe } from './store.js';

const examLabel = (e) => e?.title || { midterm: 'Midterm', final: 'Final', quiz: 'Quiz' }[e?.kind] || 'Exam';
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** Whole days from today to a 'YYYY-MM-DD' date (negative once it has passed), or null. */
export function daysTo(date) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || '');
  return m ? Math.round((new Date(+m[1], m[2] - 1, +m[3]) - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
}
export const shortDate = (date) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const longDate = (date) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
export const countdown = (d) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);
/** The course with the nearest exam still ahead: { course, days } or null. */
export function nextExam() {
  return (store.memory?.courses || []).map((course) => ({ course, days: daysTo(course.exam) }))
    .filter((x) => x.days != null && x.days >= 0).sort((a, b) => a.days - b.days)[0] || null;
}
const inCourse = (id) => (j) => (id === 'none' ? !courseOf(j) : j.courseId === id);
/** What a course holds: its library entries, how many are question sets, lessons, and the ideas (from the review overview) met in those lessons. */
export function courseStats(id, overview) {
  const jobs = store.jobs.filter(inCourse(id)), ids = new Set(jobs.map((j) => j.id));
  const ideas = (overview?.concepts || []).filter((c) => (c.jobs || c.lessons?.map((l) => l.job) || []).some((j) => ids.has(j)));
  return { jobs, sets: jobs.filter((j) => j.kind !== 'topic' && (j.questions?.length || 0) > 1).length, lessons: jobs.reduce((n, j) => n + Object.values(j.lessons || {}).filter((l) => l.status !== 'failed').length, 0), ideas, secure: ideas.filter((c) => c.status === 'secure').length };
}

function courseCard(c, overview) {
  const s = courseStats(c.id, overview), d = daysTo(c.exam);
  const weak = s.ideas.filter((x) => x.status !== 'secure').sort((a, b) => a.mastery - b.mastery)[0];
  return h('button', { class: 'course', type: 'button', onclick: () => go(`/c/${c.id}`) },
    h('span', { class: 'course-name' }, h('b', {}, c.name),
      h('span', { class: 'course-line' }, [s.lessons && plural(s.lessons, 'lesson'), s.sets && plural(s.sets, 'question set')].filter(Boolean).join(' · ') || 'Nothing here yet')),
    s.ideas.length ? h('span', { class: 'course-ideas' },
      h('span', { class: 'meter', role: 'img', 'aria-label': `${s.secure} of ${plural(s.ideas.length, 'idea')} secure` }, h('i', { style: { width: `${Math.round((100 * s.secure) / s.ideas.length)}%` } })),
      h('span', {}, weak ? `Practise: ${weak.concept}` : 'Every idea secure')) : h('span', {}),
    d == null ? h('span', {}) : h('span', { class: `course-exam${d >= 0 && d <= 7 ? ' soon' : ''}` }, h('b', { class: 'tabular' }, shortDate(c.exam)), h('small', {}, d < 0 ? 'Exam passed' : `Exam ${countdown(d)}`)),
    icon('chevron'));
}

/** The home screen's courses: a row each, one for what is not filed, or the way to add courses when there are none. */
export function courseGrid(overview) {
  const courses = store.memory?.courses || [];
  if (!store.memory) return null;
  if (!courses.length) {
    return h('button', { class: 'course add', type: 'button', onclick: editCourses },
      h('span', { class: 'course-name' }, h('b', {}, 'Add your courses'), h('span', { class: 'course-line' }, 'Each lesson is then filed under its course.')), icon('chevron'));
  }
  const loose = store.jobs.filter(inCourse('none')).length;
  return h('div', { class: 'courses' }, courses.map((c) => courseCard(c, overview)),
    loose ? h('button', { class: 'course loose', type: 'button', onclick: () => go('/c/none') },
      h('span', { class: 'course-name' }, h('b', {}, 'Not filed'), h('span', { class: 'course-line' }, plural(loose, 'item'))), h('span', {}), h('span', {}), icon('chevron')) : null);
}

/** Add, rename, date and remove courses without leaving the page. */
export function editCourses() {
  const close = sheet({ title: 'Your courses', body: coursesEditor(), foot: [h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Done')] });
}

function renameCourse(c) {
  const input = h('input', { class: 'input', type: 'text', value: c.name, maxlength: 80, 'aria-label': 'Course name' });
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const save = async () => { try { await setCourse(c.id, { name: input.value }); close(); } catch (e) { err.textContent = friendly(e); err.hidden = false; } };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const close = sheet({ title: 'Rename course', body: [input, err],
    foot: [h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save')] });
  setTimeout(() => { input.focus(); input.select(); }, 80);
}
function removeCourse(c, uploads) {
  const notes = store.memory.preferences.filter((x) => x.course === c.id).length;
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const close = sheet({ title: `Remove ${c.name}?`,
    body: [h('p', { style: { margin: 0 } }, [uploads ? `Its lessons and questions (${uploads}) are kept, under no course.` : 'Nothing is filed under it.',
      notes && `${notes === 1 ? 'The note' : `The ${notes} notes`} your tutor keeps for this course alone ${notes === 1 ? 'is' : 'are'} removed with it.`].filter(Boolean).join(' ')), err],
    foot: [h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Keep it'),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        try { await dropCourse(c.id); close(); go('/', { replace: true }); toast('Course removed.'); } catch (e) { err.textContent = friendly(e); err.hidden = false; }
      } }, 'Remove')] });
}

export function courseView(root, id) {
  const body = h('main', { class: 'page course-page' });
  const title = h('div', { class: 'stack' });
  const top = pageTop(title);
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));
  let overview = null, drawn = '';
  const ask = askBox({ courseId: id === 'none' ? null : id, placeholder: 'Type or paste a question from this course' });
  const head = h('header', { class: 'course-head' }), lessons = h('section', { class: 'section', hidden: true }), uploads = h('section', { class: 'section' }), ideas = h('section', { class: 'section', hidden: true });
  // The date is said in words; the browser's own field (its format differs by device) only opens to change it.
  const date = h('input', { class: 'exam-pick', type: 'date', tabindex: -1, 'aria-hidden': 'true', onchange: async () => {
    try { await setCourse(id, { exam: date.value }); toast(date.value ? 'Exam date saved.' : 'Exam date removed.'); } catch (e) { toast(friendly(e)); }
  } });
  const pick = () => { try { date.showPicker(); } catch { date.classList.add('shown'); date.removeAttribute('tabindex'); date.removeAttribute('aria-hidden'); date.focus(); } };
  const more = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'More for this course', onclick: () => {
    const c = store.memory?.courses.find((x) => x.id === id);
    if (c) menu(more, [{ label: 'Rename', icon: 'edit', onclick: () => renameCourse(c) }, { label: 'Remove', icon: 'trash', onclick: () => removeCourse(c, store.jobs.filter(inCourse(id)).length) }], { label: 'Course' });
  } }, icon('more'));
  const draw = () => {
    top.sync();
    const c = id === 'none' ? { name: 'Not filed' } : store.memory?.courses.find((x) => x.id === id);
    if (!c) { fill(body, store.memory ? h('div', { class: 'empty' }, h('b', {}, 'No such course'), 'It may have been removed.') : null); return; }
    // Upcoming by the student's own calendar day, which the server's list may be a day off from.
    const ahead = (c.exams || []).filter((e) => daysTo(e.date) >= 0), next = ahead[0] || (c.exams || []).find((e) => e.date === c.exam);
    const exam = next?.date || c.exam || '';
    const s = courseStats(id, overview), d = daysTo(exam);
    fill(title, h('b', {}, c.name));
    if (document.activeElement !== date) date.value = exam;
    const editing = document.activeElement === date;
    fill(head,
      h('div', { class: 'course-title' }, h('h1', {}, c.name), id === 'none' ? null : more),
      h('p', { class: 'muted' }, id === 'none' ? 'Lessons and questions that fit none of your courses. Open one to move it.'
        : [s.lessons && plural(s.lessons, 'lesson'), s.sets && plural(s.sets, 'question set'), s.ideas.length ? `${s.secure} of ${plural(s.ideas.length, 'idea')} secure` : null].filter(Boolean).join(' · ')),
      id === 'none' ? null : h('div', { class: 'exam-row' },
        exam ? h('span', {}, `${examLabel(next)} `, h('b', {}, longDate(exam)), d < 0 ? ' · passed' : ` · ${countdown(d)}`) : null,
        h('span', { class: 'exam-change' }, h('button', { class: 'link', type: 'button', onclick: pick }, exam ? 'Change' : 'Add exam date'), date)));
    // The exams after the next one (the study assistant adds and moves them).
    const later = ahead.slice(1);
    if (later.length) head.append(h('ul', { class: 'exam-later' }, later.map((e) => h('li', {}, `${examLabel(e)} `, h('b', {}, longDate(e.date)), ` · ${countdown(daysTo(e.date))}`))));
    if (editing) date.focus(); // redrawing the header takes the date field out and puts it back
    if (!body.firstChild) fill(body, head, id === 'none' ? null : ask, lessons, ideas, uploads);
    const recent = recentLessons().filter((r) => inCourse(id)(r.job) && r.lesson.status !== 'failed');
    const key = `${recent.map((r) => `${r.job.id}:${r.part}:${r.job.rev || 0}:${r.lesson.resume?.t || 0}`).join('|')}#${s.jobs.map((j) => `${j.id}:${j.rev || 0}`).join('|')}#${s.ideas.length}`;
    if (key === drawn) return;
    drawn = key;
    lessons.hidden = !recent.length;
    fill(lessons, h('div', { class: 'section-head' }, h('h2', {}, 'Lessons')), edgeFade(h('div', { class: 'rail' }, recent.map(resumeCard))));
    ideas.hidden = !s.ideas.length;
    fill(ideas, h('div', { class: 'section-head' }, h('h2', {}, 'Ideas in this course')),
      h('div', { class: 'chips-row wrap' }, [...s.ideas].sort((a, b) => a.mastery - b.mastery).map(conceptChip)));
    fill(uploads, h('div', { class: 'section-head' }, h('h2', {}, 'Everything in this course')),
      s.jobs.length ? h('div', { class: 'uploads' }, s.jobs.map(uploadCard))
        : h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'), 'Ask a question above, or move a lesson here from its menu.'));
  };
  draw();
  loadReviewOverview().then((d) => { overview = d; drawn = ''; draw(); }).catch(() => {});
  return subscribe(draw);
}
