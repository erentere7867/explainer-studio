// Today (#/ top): the steps for today and why, the exam they lead to, the lesson to go on with and the ideas behind it all.
// Everything shown comes from the student's own exams, courses and work; a card with nothing to stand on is left out.
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { cleanQText, fill, h, icon, localDay, plural, rich, svg } from './dom.js';
import { go } from './main.js';
import { addDays, countdown, dayText, ideaChip, learn, nextExam, practicePath, runStep, stepRow } from './plan.js';
import { openIdea } from './sheets.js';
import { COUNTED, courseOf, recentLessons, store, titleOf } from './store.js';

const ORDER = ['weak', 'learning', 'fading', 'new', 'secure'];
const STARTERS = [
  { label: 'Teach me integration by parts', run: () => askAgent('Teach me integration by parts') },
  { label: 'Solve a problem step by step', prompt: 'A 2 kg block slides down a 30° frictionless incline. Find its acceleration and its speed after 3 s.' },
  { label: 'Test me on something', run: () => go('/practice') },
];
const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function greeting() {
  const hr = new Date().getHours(), name = store.account?.user?.name;
  return `${hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'}${name && name.toLowerCase() !== 'owner' ? `, ${name.split(/\s+/)[0]}` : ''}.`;
}
// Board's tutor points at its plan with a hand-drawn arrow; the other looks hide it.
function handArrow() {
  const s = svg('svg', { viewBox: '0 0 34 26', class: 'arrow', 'aria-hidden': 'true' });
  s.innerHTML = '<path d="M4 2c0 11 7 17 24 17M22 13l7 6-8 4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>';
  return s;
}

function planCard(steps, exam) {
  if (steps.length) {
    const total = steps.reduce((n, s) => n + s.minutes, 0);
    return h('section', { class: 'card plan-card', 'aria-labelledby': 'today-plan' },
      h('div', { class: 'card-head' }, h('h2', { class: 'kicker', id: 'today-plan' }, 'Today'), h('span', { class: 'tabular' }, `${plural(steps.length, 'step')}, ${total} min`)),
      h('ol', { class: 'today-steps' }, steps.map((s, i) => h('li', {}, stepRow(s, { next: !i })))),
      h('div', { class: 'plan-foot' }, h('button', { class: 'btn primary', onclick: () => runStep(steps[0]) }, icon('play'), 'Start'), h('button', { class: 'btn quiet', onclick: () => go('/calendar') }, 'The days ahead')));
  }
  const course = exam?.course || store.memory?.courses?.[0];
  if (!course || course.covers.length) return null;
  return h('section', { class: 'card plan-start' }, h('h2', { class: 'kicker' }, 'Plan your days'),
    h('p', {}, `What does ${course.name} cover? With its topics${exam ? '' : ' and an exam date'} here, every day gets its few steps: what to learn, what to practise, and what to review before you forget it.`),
    h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', onclick: () => askAgent(`Plan my days for ${course.name}`, course.id) }, icon('sparkle'), 'Let your tutor plan it'), h('button', { class: 'btn secondary', onclick: () => go(`/c/${course.id}`) }, 'Type its topics')));
}

function examCard(exam) {
  const courses = store.memory?.courses || [];
  if (!exam) return courses.length ? h('section', { class: 'card exam-card' }, h('h2', { class: 'kicker' }, 'Next exam'), h('p', { class: 'note' }, 'Add an exam date and your days are planned towards it.'),
    h('button', { class: 'btn secondary sm', onclick: () => go(`/c/${courses[0].id}`) }, icon('plus'), 'Add an exam date')) : null;
  const { course, days, label } = exam, ready = store.study?.ready[course.id], shown = Math.min(days, 9), today = localDay();
  const per = Array.from({ length: shown + 1 }, (_, i) => { const d = addDays(today, i); return { d, n: store.study?.days.find((x) => x.date === d)?.minutes || 0 }; }), most = Math.max(1, ...per.map((x) => x.n));
  const left = (store.study?.left || []).filter((x) => x.course === course.id);
  return h('section', { class: 'card exam-card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'kicker' }, `${course.name}, ${label.toLowerCase()}`), h('span', {}, dayText(exam.exam.date, { weekday: 'short', day: 'numeric', month: 'short' }))),
    h('p', { class: 'count' }, h('b', {}, String(days)), h('span', {}, days === 1 ? 'day to go' : days ? 'days to go' : 'days: it is today')),
    h('ol', { class: 'days', 'aria-label': 'Minutes planned a day' }, per.map(({ d, n }, i) => h('li', { class: i === 0 ? 'now' : i === days ? 'exam-day' : null, style: { '--n': (n / most).toFixed(2) }, 'aria-label': `${i ? dayText(d, { weekday: 'long' }) : 'Today'}: ${i === days ? 'the exam' : `${n} minutes`}` },
      h('i'), h('span', {}, dayText(d, { weekday: 'short' })), h('small', {}, Number(d.slice(8)))))),
    h('p', { class: 'note' }, ready == null ? 'Add what it covers on the course page to see how ready you are.' : `About ${ready}% ready.${left.length ? ` ${plural(left.length, 'topic')} will not fit before it; what earns most comes first.` : ''}`));
}

function mapCard(course) {
  const all = store.study?.ideas || [], own = course ? all.filter((x) => x.courses.includes(course.id)) : [], ideas = own.length ? own : all.filter((x) => x.status !== 'new');
  if (!ideas.length) return null;
  const count = (s) => ideas.filter((x) => x.status === s).length, shown = [...ideas].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.mastery - b.mastery).slice(0, 14);
  return h('section', { class: 'card map-card' }, h('div', { class: 'card-head' }, h('h2', { class: 'kicker' }, own.length ? course.name : 'What you know'), h('button', { class: 'link', onclick: () => go(own.length ? `/c/${course.id}` : '/practice') }, own.length ? 'Open course' : 'Practise')),
    h('p', { class: 'legend' }, ORDER.filter(count).map((s) => h('span', {}, h('i', { class: `st ${s}` }), `${count(s)} ${COUNTED[s]}`))),
    h('div', { class: 'concepts' }, shown.map((x) => ideaChip(x, () => openIdea(x.id)))), ideas.length > shown.length ? h('p', { class: 'note muted small' }, `and ${ideas.length - shown.length} more`) : null);
}

function resumeCard() {
  const r = recentLessons().find((x) => x.lesson.status === 'done' && !x.lesson.resume?.done && x.lesson.resume?.t > 3);
  if (!r) return null;
  const { job, part, lesson: l, question: q } = r, boards = Array.isArray(l.boards) ? l.boards : [], t = l.resume.t, dur = l.seconds || 0, at = boards.findLastIndex((b) => b.t <= t);
  const title = cleanQText(q?.text?.split('\n')[0] || titleOf(job)), pic = boards[Math.max(0, at)]?.id, left = dur > t ? Math.max(1, Math.round((dur - t) / 60)) : 0;
  return h('button', { class: 'card resume', 'aria-label': `Go on with ${title}`, onclick: () => go(`/l/${job.id}/${part}`) },
    h('span', { class: 'pic' }, pic ? h('img', { src: `/lesson/${job.id}/${part}/thumb/${pic}.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null, dur ? h('i', { style: { width: `${Math.min(100, (100 * t) / dur)}%` } }) : null),
    h('span', { class: 'what' }, h('small', { class: 'kicker' }, courseOf(job) ? `Go on in ${courseOf(job).name}` : 'Go on'), h('b', {}, rich(title)), h('small', {}, [at >= 0 && `Board ${at + 1} of ${boards.length}`, left && `${left} min left`].filter(Boolean).join(', '))),
    h('span', { class: 'go', 'aria-hidden': 'true' }, icon('play')));
}

/** The Today block: its composer lives across redraws (what the student types is kept); the rest redraws when the data under it changes. */
export function createToday() {
  const head = h('header', { class: 'today-head' }), plan = h('div', { class: 'plan-slot' }), tries = h('div', { class: 'tries' }), side = h('aside', { class: 'today-side', 'aria-label': 'Your lesson, exam and ideas' });
  const { el: ask, text } = askBox({ send: ({ message, ...extra }) => askAgent(message, null, extra) });
  const el = h('section', { class: 'today', 'aria-label': 'Today' }, h('div', { class: 'today-main' }, head, plan, h('div', { class: 'today-ask' }, ask, tries)), side);
  let key = '';
  function draw() {
    const s = store.study, lead = recentLessons().find((x) => x.lesson.status === 'done'), k = JSON.stringify([localDay(), store.loaded, store.account?.user?.name, store.memory?.courses, s, lead && [lead.job.id, lead.part, lead.lesson.resume]]);
    if (k === key) return;
    key = k;
    const exam = nextExam(), steps = s?.days[0]?.steps.slice(0, 4) || [], weak = s?.ideas.filter((x) => ['weak', 'learning'].includes(x.status)).sort((a, b) => a.mastery - b.mastery)[0], slip = s?.slips[0];
    fill(head, h('p', { class: 'today-date' }, [new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), s?.streak > 1 && `${s.streak} days in a row`].filter(Boolean).join(' · ')),
      h('h1', {}, exam && exam.days <= 60 ? `${sentence(`${exam.course.name} ${exam.label.toLowerCase()}`)} ${countdown(exam.days)}.` : greeting()),
      steps.length ? h('p', { class: 'why' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, icon('sparkle')), handArrow(), h('span', {}, slip ? `Lately you ${slip.says} (${slip.name}). ` : '', `First: ${steps[0].title} (${steps[0].why}).`)) : null);
    fill(plan, planCard(steps, exam));
    const next = recentLessons().find((x) => x.lesson.design?.next)?.lesson.design.next;
    const chips = !store.jobs.length ? STARTERS : [weak && { label: `Quiz me on ${weak.name}`, run: () => go(practicePath({ ideas: [weak.id] })) }, next && { label: `Lesson on ${next}`, run: () => learn({ topic: next }).catch(() => {}) }, { label: 'What should I do today?', run: () => askAgent('What should I do today?') }].filter(Boolean);
    fill(tries, store.loaded ? chips.map((c) => h('button', { class: 'chip try', onclick: () => { if (c.run) return c.run(); text.value = c.prompt; text.dispatchEvent(new Event('input')); text.focus(); } }, c.label)) : null);
    const cards = [resumeCard(), examCard(exam), mapCard(exam?.course)].filter(Boolean);
    fill(side, cards);
    side.hidden = !cards.length;
  }
  return { el, draw, focus: () => text.focus({ preventScroll: true }) };
}
