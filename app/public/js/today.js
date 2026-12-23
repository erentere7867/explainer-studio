// Home (#/): how long until the exam, the week, and today as a path: what is done, what is next, what follows.
// Everything shown comes from the student's own exams, courses and work.
import { ask as askAgent } from './agent.js';
import { cleanQText, enter, fill, h, icon, plural, rich, skel } from './dom.js';
import { go } from './main.js';
import { nextExam, runStep, stepRow, weekStrip } from './plan.js';
import { loadStudy, recentLessons, store, titleOf } from './store.js';

const STARTERS = ['Why does demand push prices up?', 'What happens when a nerve fires?', 'Solve x² − 4x + 3 = 0 step by step'];
const SHOWN = 4; // steps after the open one; the calendar has the rest
const sentence = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
const DONE = { watched: (d) => [`Watched ${d.name}`, ''], answer: (d) => [`Practised ${d.name}`, `${d.right} of ${d.n} right`] };

/** The lesson to go on with: the latest one left part way. */
function unfinished() {
  const r = recentLessons().find((x) => x.lesson.status === 'done' && !x.lesson.resume?.done && x.lesson.resume?.t > 3);
  if (!r) return null;
  const { job, part, lesson: l, question: q } = r, boards = Array.isArray(l.boards) ? l.boards : [], { t } = l.resume, dur = l.seconds || 0;
  const left = dur > t ? Math.max(1, Math.round((dur - t) / 60)) : 0, pic = boards[Math.max(0, boards.findLastIndex((b) => b.t <= t))]?.id;
  return { idea: l.ideas?.[0], title: cleanQText(q?.teach?.topic || q?.text?.split('\n')[0] || titleOf(job)), min: left && `${left} min left`, label: 'Continue',
    pic: pic && `/lesson/${job.id}/${part}/thumb/${pic}.jpg`, done: dur ? Math.min(100, (100 * t) / dur) : 0, run: () => go(`/l/${job.id}/${part}`) };
}
const fromStep = (s) => ({ title: s.title, why: s.why, min: `${s.minutes} min`, label: 'Start', run: () => runStep(s) });

function nowCard(x) {
  const why = x.why && x.why !== 'not started' ? h('p', {}, sentence(x.why)) : null;
  const start = h('button', { class: 'btn primary block', onclick: () => { start.disabled = true; Promise.resolve(x.run()).finally(() => { start.disabled = false; }); } }, icon('play'), x.label);
  return h('li', { class: 'path-item now' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('div', { class: 'path-body' },
    h('div', { class: 'path-line' }, h('b', {}, rich(x.title)), h('span', { class: 'tabular' }, x.min)),
    !x.pic && !why ? start : h('div', { class: 'card path-card' }, x.pic ? h('button', { class: 'pic', 'aria-label': `${x.label} ${x.title}`, onclick: x.run }, h('img', { src: x.pic, alt: '', onerror: (e) => { e.target.closest('.path-card').classList.add('bare'); e.target.parentElement.remove(); } }), h('i', { style: { width: `${x.done}%` } })) : null,
      h('div', { class: 'path-go' }, why, start))));
}

function path(steps) {
  const open = unfinished(), rest = steps.filter((s) => !(open && s.kind === 'lesson' && s.ideas[0] === open.idea)), now = open || (rest.length ? fromStep(rest.shift()) : null);
  const done = (store.study?.done || []).slice(-2).map((d) => DONE[d.kind](d));
  if (!now && !done.length) return null;
  return h('ol', { class: 'path' },
    done.map(([title, note]) => h('li', { class: 'path-item done' }, h('span', { class: 'dot', 'aria-hidden': 'true' }, icon('check')), h('div', { class: 'path-body path-line' }, h('b', {}, title), h('span', { class: 'tabular' }, note || 'Done')))),
    now && nowCard(now), rest.slice(0, SHOWN).map((s) => h('li', { class: 'path-item' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('div', { class: 'path-body' }, stepRow(s)))),
    rest.length > SHOWN ? h('li', { class: 'path-item' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('button', { class: 'linkish', onclick: () => go('/calendar') }, `${rest.length - SHOWN} more today`)) : null);
}

/** No plan yet: the one thing that would give the student one. */
function planStart(exam) {
  const course = exam?.course || store.memory?.courses[0];
  if (!course) {
    return h('div', { class: 'starts' }, STARTERS.map((q) => h('button', { class: 'start-row', onclick: () => askAgent(q) }, h('span', {}, q), icon('chevron'))),
      h('button', { class: 'start-row', onclick: () => go('/welcome?at=material') }, h('span', {}, h('b', {}, 'Add your syllabus'), h('small', {}, 'Get a plan up to your exam')), icon('upload')));
  }
  if (course.covers.length) {
    const ahead = store.study.days.find((d) => d.steps.length)?.steps[0];
    return h('div', { class: 'rest-day' }, h('p', {}, store.memory.profile.rest.includes(new Date().getDay()) ? 'It’s your day off.' : 'You’re done for today.', ahead ? ` Next up: ${ahead.title}.` : ''),
      ahead ? h('button', { class: 'btn secondary', onclick: () => runStep(ahead) }, icon('play'), 'Study anyway') : null);
  }
  return h('section', { class: 'card plan-start' }, h('h2', {}, `What does ${course.name} cover?`), h('p', {}, 'Add its topics to get a short plan for each day.'),
    h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', onclick: () => askAgent(`Plan my days for ${course.name}`, course.id) }, icon('sparkle'), 'Let your tutor plan it'), h('button', { class: 'btn secondary', onclick: () => go(`/c/${course.id}`) }, 'Type its topics')));
}

function headline(exam, steps) {
  const ready = exam && store.study?.ready[exam.course.id], name = exam && `${exam.course.name} ${exam.label.toLowerCase()}`;
  if (!exam) {
    const min = steps.reduce((n, s) => n + s.minutes, 0);
    return [h('h1', {}, store.jobs.length || store.memory?.courses.length ? 'Today' : 'Ask your first question'), min ? h('p', { class: 'muted' }, `${plural(steps.length, 'step')}, ${min} min`) : null];
  }
  return [h('h1', { class: 'countdown' }, exam.days ? h('b', { class: 'tabular' }, String(exam.days)) : null, h('span', {}, h('small', {}, exam.days ? `${exam.days === 1 ? 'day' : 'days'} to your` : 'Today is your'), h('span', { class: 'exam-name' }, name))),
    !ready ? null : h('div', { class: 'ready' }, h('div', { class: 'meter', role: 'img', 'aria-label': `${ready}% ready` }, h('i', { style: { width: `${ready}%` } })), h('span', {}, `About ${ready}% ready`))];
}

export function createToday() {
  const head = h('header', { class: 'today-head' }), week = h('div'), plan = h('div', { class: 'today-plan' }), el = h('section', { class: 'today', 'aria-label': 'Today' }, head, week, plan);
  let key = '', drawn = false;
  const load = () => {
    fill(plan, skel(120), skel(64), skel(64));
    loadStudy().then(draw).catch(() => { if (!store.study) fill(plan, h('div', { class: 'rest-day' }, h('p', {}, 'Your plan didn’t load.'), h('button', { class: 'btn secondary', onclick: load }, 'Try again'))); });
  };
  if (!store.study) load();
  function draw() {
    if (!store.memory || !store.study || !store.loaded) return;
    const lesson = recentLessons().find((x) => x.lesson.status === 'done')?.lesson, k = JSON.stringify([new Date().toDateString(), store.memory, store.study, store.jobs.length, lesson?.resume]);
    if (k === key) return;
    key = k;
    const exam = nextExam(), steps = store.study.days[0]?.steps || [];
    fill(head, headline(exam, steps));
    fill(week, exam || store.memory.courses.length ? weekStrip() : null);
    fill(plan, path(steps) || planStart(exam));
    if (!drawn) enter(el);
    drawn = true;
  }
  return { el, draw };
}
