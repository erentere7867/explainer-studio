// Today (#/ top): what to study today and why, built only from the student's own exams, study plans, idea mastery,
// reviews and lessons. Nothing here is invented: a card without data to stand on is left out.
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { courseStats, daysTo, launchPlanStep } from './courses.js';
import { cleanQText, fill, h, icon, plural, rich, svg, toast } from './dom.js';
import { go } from './main.js';
import { openConceptSheet } from './sheets.js';
import { courseOf, currentSettings, friendly, generateCoursePlan, recentLessons, store, titleOf } from './store.js';

const EXAM = { midterm: 'Midterm', final: 'Final', quiz: 'Quiz', exam: 'Exam' };
const KIND = { lesson: 'Lesson', drill: 'Drill', mock: 'Mock exam', review: 'Review', notes: 'Cheat sheet' };
const ORDER = { shaky: 0, learning: 1, new: 2, secure: 3 };
// Rough minutes per step, from what the step is: a topic lesson runs about 7, a practice round is four questions,
// reviewing takes about 45 seconds an idea, a mock exam about half an hour.
const minutesOf = (kind, n = 0) => (kind === 'review' ? Math.max(3, Math.round(n * 0.75)) : { lesson: 7, drill: 6, mock: 30, notes: 5 }[kind] || 6);
const STARTERS = [
  { label: 'Teach me a topic from zero', prompt: 'Teach me integration by parts from zero' },
  { label: 'Solve a problem step by step', prompt: 'A 2 kg block slides down a 30° frictionless incline. Find its acceleration and speed after 3 s.' },
  { label: 'Test me with a quick diagnostic', run: () => go('/review?mode=diagnostic') },
];

export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00`); d.setDate(d.getDate() + n); return localDay(d); };
const dayName = (iso, weekday = 'short') => new Date(`${iso}T12:00`).toLocaleDateString(undefined, { weekday, day: 'numeric', month: 'short' });
const weekday = (iso) => new Date(`${iso}T12:00`).toLocaleDateString(undefined, { weekday: 'short' });
const byMastery = (a, b) => a.mastery - b.mastery;
const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function greeting() {
  const hr = new Date().getHours(), name = store.account?.user?.name;
  const first = name && name.toLowerCase() !== 'owner' ? `, ${name.split(/\s+/)[0]}` : '';
  return `${hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'}${first}`;
}

/** The nearest exam ahead across all courses, with its label (a title, else its kind). */
function examAhead() {
  let best = null;
  for (const course of store.memory?.courses || []) {
    for (const exam of course.exams || []) {
      const days = daysTo(exam.date);
      if (days != null && days >= 0 && (!best || days < best.days)) best = { course, exam, days, label: exam.title || EXAM[exam.kind] || 'Exam' };
    }
  }
  return best;
}

/** The ideas to plan around: the exam course's own when it has any, else everything the student is tracking. */
function ideasFor(overview, exam) {
  const own = exam ? courseStats(exam.course.id, overview).ideas : [];
  return own.length ? { ideas: own, course: exam.course } : { ideas: overview?.concepts || [], course: null };
}
const shakiest = (ideas) => ideas.filter((c) => c.status === 'shaky').sort(byMastery)[0] || ideas.filter((c) => c.status === 'learning').sort(byMastery)[0] || null;

/** Up to three steps: what the course plans have for today (and missed days), due reviews, then the recommended
 *  next move and a short check on the shakiest idea. */
function stepsFor(overview, focus) {
  const today = localDay(), courses = store.memory?.courses || [], steps = [];
  const planned = (store.memory?.plans || []).filter((p) => !p.done && p.targetDate && p.targetDate <= today)
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate) || (a.sortOrder || 0) - (b.sortOrder || 0));
  for (const p of planned) {
    const course = courses.find((c) => c.id === p.courseId);
    if (course) steps.push({ kind: KIND[p.kind] ? p.kind : 'lesson', title: p.title, sub: p.targetDate < today ? `from ${dayName(p.targetDate)}` : course.name, minutes: minutesOf(p.kind), course, run: () => launchPlanStep(p, course) });
  }
  const due = overview?.due || [];
  if (due.length && !steps.some((s) => s.kind === 'review' && !s.course)) {
    steps.push({ kind: 'review', title: `Review ${plural(due.length, 'idea')}`, sub: due.slice(0, 3).map((d) => d.concept).join(', '), minutes: minutesOf('review', due.length), run: () => go('/review') });
  }
  const topRadar = (overview?.mistakeRadar || [])[0];
  if (topRadar && topRadar.count >= 2 && (topRadar.weight ?? topRadar.count) >= 1.5 && !steps.some((s) => s.title.includes(topRadar.category))) {
    steps.push({ kind: 'drill', title: `Fix slip: ${topRadar.category}`, sub: topRadar.example || `${topRadar.count} recurring slips`, minutes: minutesOf('drill'), run: () => go(`/review?mistake=${encodeURIComponent(topRadar.category)}`) });
  }
  const rec = overview?.recommendedNext, route = String(rec?.route || '').replace(/^#/, '');
  if (rec && route && route !== '/review' && !/^Continue /.test(rec.title) && !steps.some((s) => s.title === rec.title)) {
    const kind = /^\/(l|u)\//.test(route) ? 'lesson' : 'drill';
    steps.push({ kind, title: rec.title, sub: rec.subtitle || '', minutes: minutesOf(kind), run: () => go(route) });
  }
  if (focus && !steps.some((s) => s.kind === 'drill' && s.title.includes(focus.concept))) {
    steps.push({ kind: 'drill', title: `Check yourself on ${focus.concept}`, sub: 'Four quick questions', minutes: minutesOf('drill'), run: () => go(`/review?concept=${encodeURIComponent(focus.concept)}`) });
  }
  return steps.slice(0, 3);
}

function headline(exam, focus, steps) {
  const bits = [];
  if (exam && exam.days <= 60) {
    const what = `${exam.course.name} ${exam.label.toLowerCase()}`;
    bits.push(exam.days === 0 ? `${sentence(what)} today.` : exam.days === 1 ? `${sentence(what)} tomorrow.` : `${sentence(what)} in ${exam.days} days.`);
  }
  if (focus) bits.push(`Today: ${focus.concept}, your shakiest idea.`);
  else if (steps.length) bits.push(`${['One step', 'Two steps', 'Three steps'][steps.length - 1]} for today.`);
  return bits.join(' ') || `${greeting()}.`;
}

function whyLine(exam, focus, steps, overview) {
  const reasons = [], due = overview?.due?.length || 0, fromPlan = steps.filter((s) => s.course);
  if (focus) reasons.push(`${focus.concept} is at ${Math.round(focus.mastery * 100)}% mastery`);
  if (due) reasons.push(`${plural(due, 'idea')} ${due === 1 ? 'is' : 'are'} due for review`);
  if (fromPlan.length && reasons.length < 2) reasons.push(`your ${fromPlan[0].course.name} plan has ${plural(fromPlan.length, 'step')} for today`);
  if (!reasons.length && exam) reasons.push(`${exam.course.name} is ${plural(exam.days, 'day')} away`);
  if (!steps.length || !reasons.length) return null;
  const minutes = steps.reduce((n, s) => n + s.minutes, 0);
  return h('p', { class: 'why' },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, icon('sparkle')), handArrow(),
    h('span', {}, h('b', {}, 'Why this plan: '), `${sentence(reasons.join(', and '))}. ${plural(steps.length, 'step')}, about ${minutes} minutes.`));
}

// Board's tutor points at its plan with a hand-drawn arrow; the other looks hide it.
function handArrow() {
  const s = svg('svg', { viewBox: '0 0 34 26', class: 'arrow', 'aria-hidden': 'true' });
  s.innerHTML = '<path d="M4 2c0 11 7 17 24 17M22 13l7 6-8 4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>';
  return s;
}

function planCard(steps, exam, rebuild) {
  if (steps.length) {
    const total = steps.reduce((n, s) => n + s.minutes, 0), course = steps.find((s) => s.course)?.course || exam?.course;
    return h('section', { class: 'card plan-card', 'aria-labelledby': 'today-plan' },
      h('div', { class: 'card-head' }, h('h2', { class: 'kicker', id: 'today-plan' }, 'Today’s plan'), h('span', { class: 'tabular' }, `${plural(steps.length, 'step')}, ${total} min`)),
      h('ol', { class: 'today-steps' }, steps.map((s, i) => h('li', {}, h('button', { class: `step k-${s.kind}${i ? '' : ' next'}`, onclick: s.run },
        h('span', { class: 'n', 'aria-hidden': 'true' }),
        h('span', { class: 'what' }, h('b', {}, s.title), h('small', {}, h('span', { class: 'kind' }, KIND[s.kind]), s.sub ? `, ${s.sub}` : '')),
        h('span', { class: 'min tabular' }, `${s.minutes} min`))))),
      h('div', { class: 'plan-foot' },
        h('button', { class: 'btn primary', onclick: steps[0].run }, icon('play'), `Start today’s plan (${total} min)`),
        course ? h('button', { class: 'btn secondary', onclick: () => go(`/c/${course.id}`) }, 'Change the plan') : null));
  }
  if (!exam) return null;
  const { course, label } = exam, hasPlan = (store.memory?.plans || []).some((p) => p.courseId === course.id && !p.done);
  const build = h('button', { class: 'btn primary', onclick: async () => {
    build.disabled = true;
    try { await generateCoursePlan(course.id); toast(`Planned your days to the ${course.name} ${label.toLowerCase()}.`); rebuild(); }
    catch (e) { toast(friendly(e)); build.disabled = false; }
  } }, icon('sparkle'), 'Plan my days');
  return h('section', { class: 'card plan-start', 'aria-labelledby': 'today-plan' },
    h('h2', { class: 'kicker', id: 'today-plan' }, 'Today’s plan'),
    h('p', {}, hasPlan ? `Nothing from your ${course.name} plan is due today. Review, practise, or learn something new below.`
      : `Plan your days to the ${course.name} ${label.toLowerCase()}: lessons for what is new, drills for what is shaky, and a mock exam near the end.`),
    h('div', { class: 'row-btns' }, hasPlan ? h('button', { class: 'btn secondary', onclick: () => go(`/c/${course.id}`) }, 'See the plan') : build));
}

function examCard(exam, rebuild) {
  const courses = store.memory?.courses || [];
  if (!exam) {
    return courses.length ? h('section', { class: 'card exam-card', 'aria-labelledby': 'today-exam' },
      h('div', { class: 'card-head' }, h('h2', { class: 'kicker', id: 'today-exam' }, 'Next exam')),
      h('p', { class: 'note' }, 'Add an exam date and your days get planned around it.'),
      h('button', { class: 'btn secondary sm', onclick: () => go(`/c/${courses[0].id}`) }, icon('plus'), 'Add an exam date')) : null;
  }
  const { course, days, label } = exam, today = localDay(), shown = Math.min(days, 9);
  const plan = (store.memory?.plans || []).filter((p) => p.courseId === course.id && !p.done && p.targetDate && p.targetDate >= today);
  const per = Array.from({ length: shown + 1 }, (_, i) => { const d = addDays(today, i); return { d, n: plan.filter((p) => p.targetDate === d).length }; });
  const most = Math.max(1, ...per.map((x) => x.n));
  const build = h('button', { class: 'btn secondary sm', onclick: async () => {
    build.disabled = true;
    try { await generateCoursePlan(course.id); rebuild(); } catch (e) { toast(friendly(e)); build.disabled = false; }
  } }, icon('sparkle'), 'Plan my days');
  return h('section', { class: 'card exam-card', 'aria-labelledby': 'today-exam' },
    h('div', { class: 'card-head' }, h('h2', { class: 'kicker', id: 'today-exam' }, `${course.name} ${label.toLowerCase()}`), h('span', {}, dayName(exam.exam.date))),
    h('p', { class: 'count', 'aria-label': `${plural(days, 'day')} to the ${label.toLowerCase()}` }, h('b', { 'aria-hidden': 'true' }, String(days)), h('span', { 'aria-hidden': 'true' }, days === 0 ? 'days: it is today' : days === 1 ? 'day to go' : 'days to go')),
    h('ol', { class: 'days', 'aria-label': 'Planned steps per day' }, per.map(({ d, n }, i) => h('li', {
      class: i === 0 ? 'now' : i === days ? 'exam-day' : null, style: { '--n': (n / most).toFixed(2) },
      'aria-label': `${i === 0 ? 'Today' : dayName(d)}${i === days ? ', exam' : `: ${plural(n, 'step')}`}` },
    h('i'), h('span', {}, weekday(d)), h('small', {}, Number(d.slice(8)))))),
    plan.length ? h('p', { class: 'note' }, days > shown ? `${plural(plan.length, 'step')} planned; the exam is on ${dayName(exam.exam.date)}.` : `${plural(plan.length, 'step')} planned before the ${label.toLowerCase()}.`) : build);
}

function mapCard({ ideas, course }) {
  if (!ideas.length) return null;
  const counts = {};
  for (const c of ideas) counts[c.status] = (counts[c.status] || 0) + 1;
  const shown = [...ideas].sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || byMastery(a, b)).slice(0, 14);
  return h('section', { class: 'card map-card', 'aria-labelledby': 'today-map' },
    h('div', { class: 'card-head' }, h('h2', { class: 'kicker', id: 'today-map' }, course ? `Your map of ${course.name}` : 'Your map'),
      h('button', { class: 'link', onclick: () => go(course ? `/c/${course.id}` : '/review') }, course ? 'Open course' : 'Practice')),
    h('p', { class: 'legend' }, ['secure', 'learning', 'shaky', 'new'].filter((s) => counts[s]).map((s) => h('span', {}, h('i', { class: `st ${s}` }), `${counts[s]} ${s}`))),
    h('div', { class: 'concepts' }, shown.map((c) => h('button', { class: `concept ${c.status}`, title: `${c.concept}: about ${Math.round(c.mastery * 100)}%`, onclick: () => openConceptSheet(c.concept) },
      h('i', { class: `st ${c.status}`, 'aria-hidden': 'true' }), h('span', {}, c.concept)))),
    ideas.length > shown.length ? h('p', { class: 'note muted small', style: { margin: 0 } }, `and ${ideas.length - shown.length} more`) : null);
}

function resumeCard() {
  const r = recentLessons().find((x) => x.lesson.status === 'done' && !x.lesson.resume?.done && x.lesson.resume?.t > 3);
  if (!r) return null;
  const { job, part, lesson: l, question: q } = r, boards = Array.isArray(l.boards) ? l.boards : [], t = l.resume.t, dur = l.seconds || 0;
  const at = boards.findLastIndex((b) => typeof b.t === 'number' && b.t <= t), left = dur > t ? Math.max(1, Math.round((dur - t) / 60)) : 0;
  const title = cleanQText(q?.teach?.topic || q?.text?.split('\n')[0] || titleOf(job)), pic = boards[Math.max(0, at)]?.id;
  return h('button', { class: 'card resume', 'aria-label': `Resume ${title}`, onclick: () => go(`/l/${job.id}/${part}`) },
    h('span', { class: 'pic' }, pic ? h('img', { src: `/lesson/${job.id}/${part}/thumb/${pic}.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null,
      dur ? h('i', { style: { width: `${Math.min(100, (100 * t) / dur)}%` } }) : null),
    h('span', { class: 'what' }, h('small', { class: 'kicker' }, courseOf(job)?.name ? `Continue in ${courseOf(job).name}` : 'Continue'), h('b', {}, rich(title)),
      h('small', {}, [at >= 0 && boards.length ? `Board ${at + 1} of ${boards.length}` : null, left ? `${left} min left` : null].filter(Boolean).join(', '))),
    h('span', { class: 'go', 'aria-hidden': 'true' }, icon('play')));
}

/** The Today block: its composer lives across redraws (what the student types is kept); the rest redraws only
 *  when the data under it changes. */
export function createToday() {
  const head = h('header', { class: 'today-head' }), planSlot = h('div', { class: 'plan-slot' });
  const ask = askBox({ onAsk: (t) => askAgent(t, currentSettings()) }), askText = ask.querySelector('textarea');
  const tries = h('div', { class: 'tries' });
  const side = h('aside', { class: 'today-side', 'aria-label': 'Lesson to resume, exam and ideas' });
  const el = h('section', { class: 'today', 'aria-label': 'Today' }, h('div', { class: 'today-main' }, head, planSlot, h('div', { class: 'today-ask' }, ask, tries)), side);
  let key = '', last = null;
  const prompt = (text) => { askText.value = text; askText.dispatchEvent(new Event('input')); askText.focus(); };

  function draw(overview = last) {
    last = overview;
    const lead = recentLessons().find((x) => x.lesson.status === 'done');
    const k = JSON.stringify([localDay(), store.loaded, store.account?.user?.name, store.memory?.courses, store.memory?.plans, overview?.due?.length,
      overview?.mistakeRadar?.map((m) => [m.category, m.weight]),
      overview?.concepts?.map((c) => [c.concept, c.status, c.mastery]), overview?.recommendedNext?.route, lead && [lead.job.id, lead.part, lead.lesson.resume]]);
    if (k === key) return;
    key = k;
    const exam = examAhead(), scope = ideasFor(overview, exam), focus = shakiest(scope.ideas), steps = stepsFor(overview, focus);
    const rebuild = () => { key = ''; draw(); };
    fill(head, h('p', { class: 'today-date' }, new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })),
      h('h1', {}, headline(exam, focus, steps)), whyLine(exam, focus, steps, overview));
    fill(planSlot, planCard(steps, exam, rebuild));
    const next = recentLessons().find((x) => x.lesson.explanation === 'topic' && x.lesson.design?.next)?.lesson.design.next;
    const topSlip = overview?.mistakeRadar?.[0];
    const chips = !store.jobs.length ? STARTERS : [
      focus && { label: `Quiz me on ${focus.concept}`, run: () => go(`/review?concept=${encodeURIComponent(focus.concept)}`) },
      topSlip && topSlip.count >= 2 && (topSlip.weight ?? topSlip.count) >= 1.5 && { label: `Drill: ${topSlip.category}`, run: () => go(`/review?mistake=${encodeURIComponent(topSlip.category)}`) },
      next && { label: `Teach me ${next}`, prompt: `Teach me ${next}` },
      { label: 'Test me with a quick diagnostic', run: () => go('/review?mode=diagnostic') }].filter(Boolean);
    fill(tries, store.loaded ? chips.map((c) => h('button', { class: 'chip try', onclick: () => (c.run ? c.run() : prompt(c.prompt)) }, c.label)) : null);
    const cards = [resumeCard(), examCard(exam, rebuild), mapCard(scope)].filter(Boolean);
    fill(side, cards);
    side.hidden = !cards.length;
    el.classList.toggle('solo', !cards.length);
  }
  return { el, draw, focus: () => askText.focus({ preventScroll: true }) };
}
