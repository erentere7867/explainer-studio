// Home (#/): how long until the exam, the week, and today as a path: what is done, what is next, what follows.
// Everything shown comes from the student's own exams, courses and work.
import { ask as askAgent } from './agent.js';
import { fill, h, icon, item, plural, rich, skel } from './dom.js';
import { go } from './main.js';
import { examLeft, examRow, nextExam, pairs, runStep, stepHow, stepName, stepRow, weekStrip } from './plan.js';
import { colourOf, courseOfLesson, homePart, loadStudy, store, unfinished } from './store.js';

const STARTERS = ['Why does demand push prices up?', 'What happens when a nerve fires?', 'Solve x² − 4x + 3 = 0 step by step'];
const SHOWN = 4; // steps after the open one; the calendar has the rest

function goOn() {
  const l = unfinished();
  return l ? { idea: l.idea, course: courseOfLesson(l)?.id, title: l.title, sub: 'Go on where you left off', min: `${Math.max(1, Math.round((l.dur - l.t) / 60))} min left`, label: 'Continue', pic: l.id, done: Math.min(100, (100 * l.t) / l.dur), run: () => go(`/l/${l.id}`) } : null;
}
/** The next step; a lesson that is ready shows its own picture and what it is good for. */
function fromStep(s) {
  const l = s.lesson, ready = l?.status === 'ready';
  return { course: s.course, title: stepName(s), sub: ready && l.goal ? `Afterwards you can ${l.goal.charAt(0).toLowerCase()}${l.goal.slice(1)}` : stepHow(s), min: `${s.minutes} min`, label: s.kind === 'lesson' ? 'Play' : 'Start', run: () => runStep(s), pic: ready && l.id };
}

const step = (cls, course, dot, ...body) => h('li', { class: `path-item ${cls} ${colourOf(course)}` }, h('span', { class: 'path-dot', 'aria-hidden': 'true' }, dot), h('div', {}, ...body));
function openStep(x) {
  const run = (e) => { const b = e.currentTarget; b.disabled = true; Promise.resolve(x.run()).finally(() => { b.disabled = false; }); };
  return step('now', x.course, null, item({ title: rich(x.title), sub: rich(x.sub), end: x.min }),
    x.pic ? h('button', { class: 'pic', 'aria-label': `${x.label}: ${x.title}`, onclick: run }, h('img', { src: `/lesson/${x.pic}/cover.jpg`, alt: '', onerror: (e) => e.target.remove() }), h('span', { class: 'go' }, icon('play'), x.label), x.done ? h('i', { style: { width: `${x.done}%` } }) : null)
      : h('button', { class: 'btn primary', onclick: run }, x.label));
}

function path(steps) {
  const open = goOn(), rest = pairs(steps.filter((s) => !(open && s.kind === 'lesson' && s.ideas[0] === open.idea))), now = open || (rest.length ? fromStep(rest.shift()) : null);
  const done = (store.study?.done || []).slice(-2);
  if (!now && !done.length) return null;
  return h('ol', { class: 'path' },
    done.map((d) => step('done', null, icon('check'), item({ title: d.name, end: d.kind === 'watched' ? 'Watched' : `${d.right} of ${d.n} right` }))),
    now && openStep(now), rest.slice(0, SHOWN).map((s) => step('', s.course, null, stepRow(s))),
    rest.length > SHOWN ? step('', null, null, h('button', { class: 'linkish', onclick: () => go('/calendar') }, `${rest.length - SHOWN} more today`)) : null);
}

/** No plan yet: the one thing that would give the student one. */
function planStart(exam) {
  const course = exam?.course || store.memory?.courses[0];
  if (!course) {
    return h('div', { class: 'list' }, STARTERS.map((q) => item({ title: q, end: icon('chevron'), onclick: () => askAgent(q) })),
      store.memory?.profile.goal === 'learn' ? item({ title: 'Choose something to learn', sub: 'And get a path that starts from zero', end: icon('chevron'), onclick: () => go('/welcome?step=field') })
        : item({ title: 'Add your syllabus', sub: 'And get a plan up to your exam', end: icon('chevron'), onclick: () => go('/welcome?step=courses') }));
  }
  if (course.covers.length) {
    const ahead = store.study.days.find((d) => d.steps.length)?.steps[0];
    return h('div', { class: 'rest-day' }, h('h2', {}, store.memory.profile.rest.includes(new Date().getDay()) ? 'It’s your day off' : 'You’re done for today'), ahead ? h('p', {}, `Next up is ${stepName(ahead)}.`) : null,
      ahead ? h('button', { class: 'btn secondary', onclick: () => runStep(ahead) }, 'Study anyway') : null);
  }
  return h('div', { class: 'rest-day' }, h('h2', {}, `What does ${course.name} cover?`), h('p', {}, 'Add its topics to get a short plan for each day.'),
    h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', onclick: () => askAgent(`Plan my days for ${course.name}`, course.id) }, 'Ask your tutor to plan it'), h('button', { class: 'btn secondary', onclick: () => go(`/c/${course.id}`) }, 'Type its topics')));
}

function headline(exam, steps) {
  if (!exam) {
    const min = steps.reduce((n, s) => n + s.minutes, 0);
    return [h('h1', {}, store.jobs.length || store.memory?.courses.length ? 'Today' : 'Ask your first question'), min ? h('p', { class: 'muted' }, `${plural(pairs(steps).length, 'thing')} to do, ${min} min`) : null];
  }
  const ready = store.study?.ready[exam.course.id], name = h('b', {}, `${exam.course.name} ${exam.label.toLowerCase()}`);
  return [h('h1', {}, exam.days > 1 ? `${exam.days} days` : exam.days ? 'Tomorrow' : 'Today'), h('p', {}, exam.days > 1 ? 'to your ' : '', name),
    ready ? h('div', { class: 'ready' }, h('span', { class: 'meter', role: 'img', 'aria-label': `${ready}% ready` }, h('i', { style: { width: `${ready}%` } })), h('span', {}, `About ${ready}% ready`)) : null];
}

export function createToday() {
  const head = h('header'), week = h('div', { class: 'home-week' }), plan = h('div', { class: 'home-plan' }), el = h('section', { 'aria-label': 'Today' }, head, week, plan);
  let key = '';
  const load = () => {
    head.className = 'home-head'; fill(head, skel(88)); fill(week, skel(72)); fill(plan, skel(180)); // each where it will stand, so nothing moves
    loadStudy().then(draw).catch(() => { if (!store.study) fill(plan, h('div', { class: 'rest-day' }, h('p', {}, 'Your plan didn’t load.'), h('button', { class: 'btn secondary', onclick: load }, 'Try again'))); });
  };
  if (!store.study) load();
  function draw() {
    if (!store.memory || !store.study || !store.loaded) return;
    const going = examLeft(), k = JSON.stringify([new Date().toDateString(), homePart(), going?.r.id]);
    if (k === key) return;
    key = k;
    const exam = nextExam(), steps = store.study.days[0]?.steps || [];
    head.className = `home-head ${colourOf(exam?.course.id)}`;
    fill(head, headline(exam, steps));
    fill(week, exam || store.memory.courses.length ? weekStrip() : null);
    fill(plan, going ? h('div', { class: 'list' }, examRow(going)) : null, path(steps) || planStart(exam));
  }
  return { el, draw };
}
