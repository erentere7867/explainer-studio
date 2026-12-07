// Courses: the cards on the home screen and a course's own page (#/c/<course>, or #/c/none for what is not filed):
// its exam date, a box to ask in it, its lessons, its uploads and the ideas met in them.
import { askBox } from './ask.js';
import { edgeFade, fill, h, icon, toast } from './dom.js';
import { pageTop, resumeCard, uploadCard } from './home.js';
import { go } from './main.js';
import { conceptChip } from './review.js';
import { courseOf, friendly, loadReviewOverview, recentLessons, setCourse, store, subscribe } from './store.js';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** Whole days from today to a 'YYYY-MM-DD' date (negative once it has passed), or null. */
export function daysTo(date) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || '');
  return m ? Math.round((new Date(+m[1], m[2] - 1, +m[3]) - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
}
export const shortDate = (date) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
export const countdown = (d) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);
/** The course with the nearest exam still ahead: { course, days } or null. */
export function nextExam() {
  return (store.memory?.courses || []).map((course) => ({ course, days: daysTo(course.exam) }))
    .filter((x) => x.days != null && x.days >= 0).sort((a, b) => a.days - b.days)[0] || null;
}
const inCourse = (id) => (j) => (id === 'none' ? !courseOf(j) : j.courseId === id);
/** What a course holds: its uploads, lessons, and the ideas (from the review overview) met in those lessons. */
export function courseStats(id, overview) {
  const jobs = store.jobs.filter(inCourse(id)), ids = new Set(jobs.map((j) => j.id));
  const ideas = (overview?.concepts || []).filter((c) => (c.jobs || c.lessons?.map((l) => l.job) || []).some((j) => ids.has(j)));
  return { jobs, lessons: jobs.reduce((n, j) => n + Object.values(j.lessons || {}).filter((l) => l.status !== 'failed').length, 0), ideas, secure: ideas.filter((c) => c.status === 'secure').length };
}

function courseCard(c, overview) {
  const s = courseStats(c.id, overview), d = daysTo(c.exam);
  const weak = s.ideas.filter((x) => x.status !== 'secure').sort((a, b) => a.mastery - b.mastery)[0];
  return h('button', { class: 'course', type: 'button', onclick: () => go(`/c/${c.id}`) },
    h('span', { class: 'course-exam mono' }, d == null ? 'No exam date' : d < 0 ? `Exam was ${shortDate(c.exam)}` : `Exam ${countdown(d)}`),
    h('b', {}, c.name),
    h('span', { class: 'course-line' }, s.jobs.length ? `${plural(s.jobs.length, 'upload')} · ${plural(s.lessons, 'lesson')}` : 'Nothing filed here yet'),
    s.ideas.length ? h('span', { class: 'course-ideas' },
      h('span', { class: 'meter', role: 'img', 'aria-label': `${s.secure} of ${plural(s.ideas.length, 'idea')} secure` }, h('i', { style: { width: `${Math.round((100 * s.secure) / s.ideas.length)}%` } })),
      h('span', {}, weak ? `Practise: ${weak.concept}` : 'Every idea secure')) : null);
}

/** The home screen's courses: a card each, one for what is not filed, or the way to add courses when there are none. */
export function courseGrid(overview) {
  const courses = store.memory?.courses || [];
  if (!store.memory) return null;
  if (!courses.length) {
    return h('button', { class: 'course add', type: 'button', onclick: () => go('/memory') },
      h('b', {}, 'Add your courses'), h('span', { class: 'course-line' }, 'Type them as your timetable names them. Each upload is then filed under its course for you.'), icon('chevron'));
  }
  const loose = store.jobs.filter(inCourse('none')).length;
  return h('div', { class: 'courses' }, courses.map((c) => courseCard(c, overview)),
    loose ? h('button', { class: 'course loose', type: 'button', onclick: () => go('/c/none') },
      h('span', { class: 'course-exam mono' }, 'Not filed'), h('b', {}, plural(loose, 'upload')), h('span', { class: 'course-line' }, 'Open to move them into a course.')) : null);
}

export function courseView(root, id) {
  const body = h('main', { class: 'page course-page' });
  const title = h('div', { class: 'stack' });
  const top = pageTop(title);
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));
  let overview = null, drawn = '';
  const ask = askBox({ courseId: id === 'none' ? null : id, placeholder: 'A question from this course' });
  const head = h('header', { class: 'course-head' }), lessons = h('section', { class: 'section', hidden: true }), uploads = h('section', { class: 'section' }), ideas = h('section', { class: 'section', hidden: true });
  const date = h('input', { class: 'input mono', type: 'date', 'aria-label': 'Exam date', onchange: async () => {
    try { await setCourse(id, { exam: date.value }); toast(date.value ? 'Exam date saved.' : 'Exam date removed.'); } catch (e) { toast(friendly(e)); }
  } });
  const draw = () => {
    top.sync();
    const c = id === 'none' ? { name: 'Not filed' } : store.memory?.courses.find((x) => x.id === id);
    if (!c) { fill(body, store.memory ? h('div', { class: 'empty' }, h('b', {}, 'No such course'), 'It may have been removed.') : null); return; }
    const s = courseStats(id, overview), d = daysTo(c.exam);
    fill(title, h('b', {}, c.name));
    if (document.activeElement !== date) date.value = c.exam || '';
    const editing = document.activeElement === date;
    fill(head,
      h('h1', {}, c.name),
      h('p', { class: 'muted' }, id === 'none' ? 'Uploads that fit none of your courses. Open one to move it.'
        : [plural(s.jobs.length, 'upload'), plural(s.lessons, 'lesson'), s.ideas.length ? `${s.secure} of ${plural(s.ideas.length, 'idea')} secure` : null].filter(Boolean).join(' · ')),
      id === 'none' ? null : h('label', { class: 'exam-row' }, h('span', {}, 'Exam'), date,
        d == null ? null : h('b', { class: 'mono' }, d < 0 ? 'passed' : countdown(d))));
    if (editing) date.focus(); // redrawing the header takes the date field out and puts it back
    if (!body.firstChild) fill(body, head, id === 'none' ? null : ask, lessons, ideas, uploads);
    const recent = recentLessons().filter((r) => inCourse(id)(r.job) && r.lesson.status !== 'failed');
    const key = `${recent.map((r) => `${r.job.id}:${r.part}:${r.job.rev || 0}:${r.lesson.resume?.t || 0}`).join('|')}#${s.jobs.map((j) => `${j.id}:${j.rev || 0}`).join('|')}#${s.ideas.length}`;
    if (key === drawn) return;
    drawn = key;
    lessons.hidden = !recent.length;
    fill(lessons, h('div', { class: 'section-head' }, h('h2', {}, 'Lessons'), h('span', { class: 'muted small mono' }, recent.length)), edgeFade(h('div', { class: 'rail' }, recent.map(resumeCard))));
    ideas.hidden = !s.ideas.length;
    fill(ideas, h('div', { class: 'section-head' }, h('h2', {}, 'Ideas in this course')),
      h('div', { class: 'chips-row wrap' }, [...s.ideas].sort((a, b) => a.mastery - b.mastery).map(conceptChip)));
    fill(uploads, h('div', { class: 'section-head' }, h('h2', {}, 'Uploads'), h('span', { class: 'muted small mono' }, s.jobs.length || '')),
      s.jobs.length ? h('div', { class: 'uploads' }, s.jobs.map(uploadCard))
        : h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'), 'Ask a question above, or move an upload here from its menu.'));
  };
  draw();
  loadReviewOverview().then((d) => { overview = d; drawn = ''; draw(); }).catch(() => {});
  return subscribe(draw);
}
