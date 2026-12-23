// The plan as every screen shows it: exams and how far they are, and a step (learn, practise, review, mock exam, cheat sheet) with what
// starting it does. The steps themselves are worked out by the server (GET /api/study).
import { h, icon, localDay, toast } from './dom.js';
import { go } from './main.js';
import { askLesson, friendly, store } from './store.js';

const KIND = { lesson: 'Lesson', practice: 'Practice', review: 'Review', mock: 'Mock exam', sheet: 'Cheat sheet' };
export const examLabel = (e) => e?.title || { midterm: 'Midterm', final: 'Final', quiz: 'Quiz' }[e?.kind] || 'Exam';
export function daysTo(date) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || '');
  return m ? Math.round((new Date(+m[1], m[2] - 1, +m[3]) - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
}
export const dayText = (iso, opts = { day: 'numeric', month: 'short' }) => new Date(`${iso}T12:00`).toLocaleDateString(undefined, opts);
export const countdown = (d) => (d < 0 ? 'passed' : d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);
export const addDays = (iso, n) => { const d = new Date(`${iso}T12:00`); d.setDate(d.getDate() + n); return localDay(d); };

/** This week, a day a button that opens it in the calendar: today is filled, a day they studied is green, an exam is ringed. */
export function weekStrip() {
  const today = localDay(), monday = addDays(today, -((new Date().getDay() + 6) % 7)), planned = new Set((store.study?.days || []).filter((d) => d.steps.length).map((d) => d.date));
  const studied = new Set(store.study?.studied || []), exams = new Set((store.memory?.courses || []).flatMap((c) => c.exams.map((e) => e.date)));
  return h('nav', { class: 'week', 'aria-label': 'This week' }, Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => h('button', { class: `${d === today ? 'today' : studied.has(d) ? 'did' : ''}${exams.has(d) ? ' exam' : ''}${planned.has(d) ? ' planned' : ''}`,
    'aria-label': `${dayText(d, { weekday: 'long', day: 'numeric', month: 'long' })}${studied.has(d) ? ', studied' : ''}${exams.has(d) ? ', exam' : ''}`, onclick: () => go(`/calendar?day=${d}`) }, h('span', {}, dayText(d, { weekday: 'narrow' })), h('b', { class: 'tabular' }, Number(d.slice(8))))));
}

/** The nearest exam ahead across all courses. */
export function nextExam() {
  return (store.memory?.courses || []).flatMap((course) => (course.exams || []).map((exam) => ({ course, exam, days: daysTo(exam.date), label: examLabel(exam) })))
    .filter((x) => x.days >= 0).sort((a, b) => a.days - b.days)[0] || null;
}

/** Where practice on these ideas (or a course, or a mock exam) opens. */
export function practicePath({ ideas = [], course = '', mode = 'practice', count = 0, minutes = 0, title = '', topic = '' }) {
  const q = new URLSearchParams(Object.entries({ mode: mode === 'practice' ? '' : mode, ideas: ideas.join(','), course, count, minutes, title, topic }).filter(([, v]) => v));
  return `/practice?${q}`;
}

/** Opens a lesson; the first student to want it waits while it is made. False when it could not be asked for. */
const open = async (body) => { try { go(`/l/${(await askLesson(body)).id}`); return true; } catch (e) { toast(friendly(e)); return false; } };
/** The lesson on an idea (or `topic`: its name in any words), as this course teaches it. */
export const learn = ({ idea = null, topic = '', courseId = null }) => open({ idea, topic, courseId });
/** The lesson on a question of an upload. */
export const solve = (job, qid) => open({ job, qid });

export function runStep(s) {
  if (s.kind === 'lesson') return learn({ idea: s.ideas[0], courseId: s.course });
  if (s.kind === 'sheet') return go(`/cheat/course/${s.course}`);
  return go(practicePath({ ideas: s.kind === 'mock' ? [] : s.ideas, course: s.course, mode: { mock: 'exam', review: 'review' }[s.kind], title: { review: 'Review' }[s.kind] || (s.ideas.length > 1 ? s.title : ''), count: s.kind === 'practice' && s.minutes >= 20 ? 10 : 0 }));
}
/** A step as a row to tap. */
export const stepRow = (s, { next = false } = {}) => h('button', { class: `step k-${s.kind}${next ? ' next' : ''}`, onclick: (e) => { const b = e.currentTarget; b.disabled = true; Promise.resolve(runStep(s)).then(() => { b.disabled = false; }); } },
  h('span', { class: 'n', 'aria-hidden': 'true' }), h('span', { class: 'what' }, h('b', {}, s.title), h('small', {}, h('span', { class: 'kind' }, KIND[s.kind]), s.kind === 'lesson' && s.lesson && s.lesson.status !== 'ready' ? ', being made' : '', s.why && s.why !== 'not started' ? `, ${s.why}` : '')), h('span', { class: 'min tabular' }, `${s.minutes} min`));

/** An idea as a small button that opens what the app knows about it. */
export const ideaChip = (x, onclick) => h('button', { class: `concept ${x.status}`, title: `${x.name}: about ${Math.round(x.mastery * 100)}%`, onclick }, h('i', { class: `st ${x.status}`, 'aria-hidden': 'true' }), h('span', {}, x.name));
export const learnButton = (idea, name, courseId = null, cls = 'btn soft sm') => h('button', { class: cls, onclick: (e) => { const b = e.currentTarget; b.disabled = true; learn({ idea, courseId }).then(() => { b.disabled = false; }); } }, icon('play'), `Teach me ${name}`);
