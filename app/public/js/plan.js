// The plan as every screen shows it: exams and how far they are, and a step (learn, practise, review, mock exam, cheat sheet) with what
// starting it does. The steps themselves are worked out by the server (GET /api/study).
import { fmt, h, icon, item, localDay, toast } from './dom.js';
import { locale } from './i18n.js';
import { go } from './main.js';
import { EXAM, askLesson, colourOf, friendly, ideaOf, pref, store } from './store.js';

export const examLabel = (e) => e?.title || { midterm: 'Midterm', final: 'Final', quiz: 'Quiz' }[e?.kind] || 'Exam';
export function daysTo(date) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || '');
  return m ? Math.round((new Date(+m[1], m[2] - 1, +m[3]) - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
}
export const dayText = (iso, opts = { day: 'numeric', month: 'short' }) => new Date(`${iso}T12:00`).toLocaleDateString(locale(), opts);
export const countdown = (d) => (d < 0 ? 'passed' : d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);
export const addDays = (iso, n) => { const d = new Date(`${iso}T12:00`); d.setDate(d.getDate() + n); return localDay(d); };

/** This week, a day a button that opens it in the calendar: today is filled; under a day, a bar is an exam in its course's
 * colour, a white dot a day they studied, a grey one a day with something planned. */
export function weekStrip() {
  const today = localDay(), monday = addDays(today, -((new Date().getDay() + 6) % 7)), planned = new Set((store.study?.days || []).filter((d) => d.steps.length).map((d) => d.date));
  const studied = new Set(store.study?.studied || []), exams = new Map((store.memory?.courses || []).flatMap((c) => c.exams.map((e) => [e.date, c.id])));
  return h('nav', { class: 'week', 'aria-label': 'This week' }, Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => h('button', { class: d === today ? 'today' : null,
    'aria-label': `${dayText(d, { weekday: 'long', day: 'numeric', month: 'long' })}${studied.has(d) ? ', studied' : ''}${exams.has(d) ? ', exam' : ''}`, onclick: () => go(`/calendar?day=${d}`) },
  h('span', {}, dayText(d, { weekday: 'narrow' })), h('b', { class: 'tabular' }, Number(d.slice(8))),
  h('span', { class: `marks ${colourOf(exams.get(d))}` }, exams.has(d) ? h('i', { class: 'mark m-exam' }) : studied.has(d) ? h('i', { class: 'mark m-did' }) : planned.has(d) && d !== today ? h('i', { class: 'mark' }) : null))));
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
  return go(practicePath({ ideas: s.kind === 'mock' ? [] : s.ideas, course: s.course, mode: s.check ? 'check' : { mock: 'exam', review: 'review' }[s.kind], title: { review: 'Review' }[s.kind] || (s.check || s.ideas.length > 1 ? s.title : ''), count: s.check ? Math.max(4, s.ideas.length) : s.kind === 'practice' && s.minutes >= 20 ? 10 : 0 }));
}

/** Learning an idea and practising it right after is one thing to do: the two steps become one that names both. */
export function pairs(steps) {
  const out = [];
  for (const s of steps) {
    const last = out.at(-1);
    if (s.kind === 'practice' && s.ideas.length === 1 && last?.kind === 'lesson' && last.ideas[0] === s.ideas[0]) out[out.length - 1] = { ...last, minutes: last.minutes + s.minutes, then: true };
    else out.push(s);
  }
  return out;
}
/** What a step is about, and what it asks of the student. */
export const stepName = (s) => (['lesson', 'practice'].includes(s.kind) && s.ideas.length === 1 && ideaOf(s.ideas[0])?.name) || s.title;
export function stepHow(s) {
  if (s.kind === 'lesson') return `Lesson${s.lesson && s.lesson.status !== 'ready' ? ', being made now' : s.then ? ', then practice' : ''}`;
  return s.kind === 'practice' && s.ideas.length === 1 ? 'Practice' : `${s.why.charAt(0).toUpperCase()}${s.why.slice(1)}`;
}
const run = (s) => (e) => { const b = e.currentTarget; b.disabled = true; Promise.resolve(runStep(s)).then(() => { b.disabled = false; }); };
/** A step as a row to tap. */
export const stepRow = (s, { lead } = {}) => item({ lead, title: stepName(s), sub: stepHow(s), end: `${s.minutes} min`, onclick: run(s) });

export const learnButton = (idea, name, courseId = null, cls = 'btn secondary sm') => h('button', { class: cls, onclick: (e) => { const b = e.currentTarget; b.disabled = true; learn({ idea, courseId }).then(() => { b.disabled = false; }); } }, icon('play'), `Teach me ${name}`);
/** Slips in the student's own words, with practice on the idea behind each. */
export const slipList = (slips) => h('div', { class: 'list' }, slips.map((s) => item({ title: `You ${s.says}`, sub: `${s.name}${s.count > 1 ? `, ${s.count} times` : ''}`, end: h('button', { class: 'btn secondary sm', onclick: () => go(practicePath({ ideas: [s.idea] })) }, 'Practise') })));

// The mock exam under way, with its answers and its clock, stays on this device: leaving the page does not lose it.
export const examTime = (x) => Math.max(0, x.r.seconds - Math.floor((Date.now() - x.t0) / 1000)), answeredIn = (x) => x.r.questions.filter((q) => x.answers[q.id]?.trim()).length;
export function examLeft() {
  const x = pref(EXAM, null), uid = store.account?.user.id;
  return x && uid && x.user === uid && (examTime(x) || answeredIn(x)) ? x : null;
}
export const examRow = (x) => item({ lead: 'clock', title: 'Go on with your mock exam', sub: `${x.r.title}, ${fmt(examTime(x))} left`, end: icon('chevron'), onclick: () => go(practicePath({ mode: 'exam', course: x.want.course, ideas: x.want.ideas })) });
