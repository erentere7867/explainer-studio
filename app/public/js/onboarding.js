// The first run (#/welcome): the tutor asks one question at a time, and each answer decides the next. What it learns is written
// on the board above the question (beside it on an iPad), and the plan draws itself there: a line a course, a dot an exam. Anything
// can also be written: a name is searched as it is typed, and what is no name the tutor understands (app/first-run.mjs) and does.
import { ask as askAgent } from './agent.js';
import { COURSES, FIELDS, MAJORS, MORE_FIELDS, TARGETS, country } from './catalog.js';
import { calm, fill, h, icon, localDay, menu, workPhoto } from './dom.js';
import { LOOKS } from './first-looks.js';
import { capital, language, low, matches, setLanguage, t } from './i18n.js';
import { go } from './main.js';
import { dayText, daysTo, learn, pairs, runStep, stepName } from './plan.js';
import { attempt, upload } from './sheets.js';
import { addCourse, addExam, apiJson, colourOf, dropCourse, editExam, friendly, ideaOf, job as jobOf, loadMemory, loadStudy, moveJob, removeExam, saveProfile, setMet, store, subscribe } from './store.js';
import { drawBoard } from './welcome-boards.js';

const SPRING = 'cubic-bezier(.16, 1, .3, 1)', SHOWN = 6; // courses drawn on the board
const wait = (ms) => new Promise((done) => setTimeout(done, calm() ? 0 : ms));
const where = country(), same = (a, b) => a.toLowerCase() === b.toLowerCase();

// What degrees, courses and fields are called in the student's language: { english: shown }. Everything is kept in English.
let names = {}, namesIn = 'en';
const name = (en) => names[en] || en;
const setup = (what, body) => apiJson(`/api/setup/${what}`, 'POST', { country: where.name, lang: language(), tz: new Date().getTimezoneOffset(), ...body }).then((r) => { Object.assign(names, r.names); return r; });

// ── What is asked, and what the tutor says to each answer. Written beforehand: it is there at once and costs nothing. ─────
const GOAL = { learn: ['Learn something new', 'You want to learn something new.', 'Then we start from zero, step by step.'], exam: ['Pass my exams', 'You want to pass your exams.', 'Then we count back from exam day.'], homework: ['Get help with homework', 'You want to get your homework done.', 'Then let’s get it done.'], top: ['Be the top student', 'You want to be the top student.', 'Then we do every topic, with harder questions.'] };
const SCHOOL = { 'high-school': ['High school', 'You’re in high school', 'Then I stay close to your school.'], university: ['University', 'You’re at university', 'That tells me how deep to go.'], self: ['On my own', 'You study on your own', 'Then I’m your teacher for all of it.'] };
const YEAR = { 1: ['1st year', 'The year all the others stand on.'], 2: ['2nd year', 'Now it gets specific.'], 3: ['3rd year', 'You know how exams go by now.'], 4: ['4th year or later', 'Nearly there.'] };
const WHY = { understand: ['To understand it', 'to understand it', 'Then we begin with the ideas.'], make: ['To make something', 'to make something', 'Then we get to making things soon.'], later: ['To study it later', 'to study it later', 'Then we go the way a first course goes.'], work: ['To use it at work', 'to use it at work', 'Then we begin with what you can use.'] };
const MAJOR = { 'Electrical engineering': 'Circuits, fields and a lot of maths.', 'Computer science': 'Programs, and the maths behind them.', Medicine: 'A lot to remember. We repeat it at the right moment.', Economics: 'Graphs, and what they say about people.', Psychology: 'How people work, and how to test it.' };
const aDay = (min) => (min % 60 ? t`${min} minutes a day` : min === 60 ? t`1 hour a day` : t`${min / 60} hours a day`);
const gradeName = (n) => t(where.years.find((x) => x[1] === n)?.[0] || `Year ${n}`), hasTracks = (a) => a.grade >= where.from;
const QUESTION = { goal: 'What brings you here?', school: 'Where do you study?', major: 'What do you study?', year: 'Which year are you in?', grade: 'Which grade are you in?', track: 'Which track are you on?', target: 'What are you preparing for?', field: 'What do you want to learn?', why: 'What do you want it for?', exams: 'Any exams coming up?', seen: 'How far are you?', minutes: 'How much can you study?', homework: 'Where is your homework?' };
const questionOf = (key) => (key === 'courses' ? (run.a.school === 'high-school' ? t`Which subjects do you take?` : t`Which courses do you take?`) : t(QUESTION[key]));
/** What can be chosen: [value, text]. */
const pairsOf = (o) => () => Object.entries(o).map(([k, v]) => [k, t(v[0])]), listOf = (list) => () => list.map((x) => [x, name(x)]);
const CHOICES = { goal: pairsOf(GOAL), school: pairsOf(SCHOOL), major: listOf(MAJORS.slice(0, 5)), year: () => Object.entries(YEAR).map(([k, v]) => [Number(k), t(v[0])]), grade: () => where.years.map(([text, n]) => [n, t(text)]), track: () => where.tracks.map((x) => [x, t(x)]), target: () => where.exams.map((x) => [x, x]), field: listOf(FIELDS), why: pairsOf(WHY), minutes: () => [30, 60, 120, 180].map((n) => [n, aDay(n)]) };
/** The questions that anything can answer: what the box says, what typing searches, and what it is for the server. */
const OPEN = { major: ['Type your major', MAJORS], field: ['Type anything', [...FIELDS, ...MORE_FIELDS]], target: ['Type your exam', TARGETS], courses: ['Type a course', COURSES] }, KIND = { major: 'major', field: 'field', target: 'target', courses: 'course' };
const HINT = { exams: 'Or write: physics is on 12 January', seen: 'Or write: we’re at Newton’s laws', plan: 'Change something: add chemistry' };

// ── This run: the answers, and what is being worked out while the student goes on. ─────────────────────────────────────
let run = null;
const start = () => ({ a: {}, at: 'goal', skipped: new Set(), picked: new Map(), made: new Set(), say: '', answers: [], talk: [], usual: null, outlined: Promise.resolve(), path: null, look: null, saved: Promise.resolve() });
/** The questions this person gets, in order. */
function order() {
  const { a, skipped, picked } = run;
  if (a.goal === 'learn') return ['goal', 'field', 'why', 'minutes', 'look', 'path'];
  const about = { university: skipped.has('major') ? ['major'] : ['major', 'year'], 'high-school': hasTracks(a) || !a.grade ? ['grade', 'track'] : ['grade'], self: ['target'] }[a.school] || (skipped.has('school') ? [] : ['major', 'year']);
  return ['goal', 'school', ...about, ...(a.goal === 'homework' ? ['homework'] : [...(a.school === 'self' && !skipped.has('target') ? [] : ['courses']), ...(skipped.has('courses') && !picked.size ? [] : ['exams', 'seen']), 'minutes', 'plan'])];
}
/** The next question that is still open. */
const after = (key) => { const list = order(); return list.slice(list.indexOf(key) + 1).find((k) => !(k in CHOICES) || (run.a[k] == null && !run.skipped.has(k))); };
/** The answers a student gave before, for whoever comes back to one part of it. */
function known() {
  const p = store.memory.profile, a = { goal: p.goal && p.goal !== 'learn' ? p.goal : 'exam', school: p.level || 'university', minutes: p.minutes };
  return { ...a, ...(a.school === 'university' ? { major: p.major || null, year: p.year } : a.school === 'high-school' ? { grade: p.year, track: p.major || null } : { target: p.major || null }) };
}
const courses = () => store.memory.courses, named = (en) => courses().find((c) => same(c.en, en) || same(c.name, en));
const nextExam = (c) => c?.exams.filter((e) => daysTo(e.date) >= 0).sort((x, y) => x.date.localeCompare(y.date))[0] || null;
const mine = () => [...run.picked.keys()].map(named).filter(Boolean), byExam = () => [...courses()].sort((x, y) => (nextExam(x)?.date || '9').localeCompare(nextExam(y)?.date || '9'));
const covered = (c) => c.covers.filter((x) => { const s = ideaOf(x.id); return s && (s.met || s.tries || !['new', 'weak'].includes(s.status)); }).map((x) => x.id);
/** Saved in the background, one after the other. */
const save = (patch) => { run.saved = run.saved.then(() => attempt(() => saveProfile(patch))); return run.saved; };
const finish = () => save({ onboarded: true });

/** Takes an answer in. What the next questions need is asked for now, so that it is there when they come. */
function put(key, value) {
  const { a } = run;
  run.skipped.delete(key);
  if (key === 'school' && a.school !== value) for (const k of ['major', 'year', 'grade', 'track', 'target']) delete a[k];
  a[key] = value;
  if (key === 'grade' && !hasTracks(a)) delete a.track;
  if (key === 'goal') save({ goal: value, ...(value === 'learn' && { level: 'self' }) });
  if (key === 'school') save({ level: value });
  if (['major', 'track', 'target', 'field'].includes(key)) save({ major: value });
  if (['year', 'grade'].includes(key)) save({ year: value });
  if (key === 'minutes') save({ minutes: value });
  const usual = (body) => { run.usual = setup('usual', body).then((r) => r.courses).catch(() => null); };
  if (key === 'major') usual({ of: value, keys: ['1', '2', '3', '4'] });
  if (key === 'grade') usual({ school: true, of: where.years.find((x) => x[1] === value)?.[0] || `Year ${value}`, keys: hasTracks(a) ? where.tracks : ['everyone'] });
  if (key === 'target' && !run.picked.has(value)) run.picked = new Map([[value, {}]]);
  if (key === 'field') run.look = LOOKS[value] ? Promise.resolve(null) : setup('look', { of: value }).then((r) => r.look).catch(() => null);
}
const planPath = () => { const { field, why } = run.a; run.path = setup('path', { text: `${field}${why ? `. What for: ${WHY[why][0]}` : ''}` }).then(async (r) => { await loadMemory(); loadStudy({ force: true }).catch(() => {}); return r.course; }); run.path.catch(() => {}); };
/** The usual courses for the answers so far, most usual first. */
const suggested = async () => { const u = await run.usual, { a } = run; return u?.[a.school === 'high-school' ? (hasTracks(a) ? a.track : 'everyone') : String(a.year || 1)] || []; };

const setExam = (c, date) => { const exam = nextExam(c); return date ? (exam ? editExam(exam.id, { date }) : addExam(c.id, { kind: 'exam', title: '', date })) : exam && removeExam(exam.id); };
/** The topics up to this one: its number, or its name in any language. */
function upTo(c, last) {
  const at = typeof last === 'number' ? last : c.covers.findIndex((x) => [x.name, x.en].some((n) => matches(last, n) != null || matches(n, last) != null)) + 1;
  return c.covers.slice(0, at).map((x) => x.id);
}
/** Writes down where they stand in a course: the topics up to one are covered, these numbers are not understood. */
const stand = (c, { upto = null, lost = null }) => setMet(c.id, upto != null ? upTo(c, upto) : c.covers.map((x) => x.id).filter((x) => ideaOf(x)?.met), lost?.map((n) => c.covers[n - 1]?.id));
/** Brings the student's courses to what is chosen: makes them, files what was read under them, and has their topics worked out
 *  while the student goes on. */
async function makeCourses() {
  const gone = [...run.made].filter((id) => ![...run.picked.keys()].some((n) => named(n)?.id === id));
  for (const id of gone) { await dropCourse(id); run.made.delete(id); }
  let fresh = false;
  for (const [en, p] of run.picked) {
    if (!named(en)) { run.made.add((await addCourse(en)).id); fresh = true; }
    const id = named(en).id;
    if (p.job) { await moveJob(p.job, id); p.job = null; fresh = true; }
    for (const e of p.exams || []) if (!named(en).exams.some((x) => x.date === e.date)) await addExam(id, { kind: e.kind, title: !e.title || same(e.title, en) ? '' : e.title, date: e.date });
    p.exams = null;
    if (p.date != null) { await setExam(named(en), p.date); p.date = null; }
  }
  if (fresh) run.outlined = run.outlined.then(() => setup('outline')).catch(() => null).then(async () => { await loadMemory(); await loadStudy({ force: true }); }).catch(() => null);
  run.outlined = run.outlined.then(async () => { for (const [en, p] of run.picked) { const c = named(en); if ((p.upto != null || p.lost) && c?.covers.length) { await stand(c, p); p.upto = p.lost = null; } } }).catch(() => null);
}

export function welcomeView(root, params) {
  const step = params.get('step');
  if (!run || !step) run = start();
  if (step && run.at !== step) { if (!run.a.goal && step !== 'goal') run.a = step === 'field' ? { goal: 'learn' } : known(); if (order().includes(step)) run.at = step; }
  if (run.at !== 'goal' || store.memory.profile.onboarded) for (const c of courses()) if (![...run.picked.keys()].some((n) => named(n)?.id === c.id) && !c.path) run.picked.set(c.en, {});
  if (namesIn !== language()) { names = {}; namesIn = language(); }

  const redo = store.memory.profile.onboarded;
  let busy = false, alive = true, typed = '', asking = 0, open = null, ticks = null, stopReading = () => {};
  const line = h('i'), back = h('button', { class: 'icon-btn', 'aria-label': t`Back`, onclick: () => { if (busy) return; if (open) { open = null; return show(); } const list = order(); move(list[list.indexOf(run.at) - 1], { back: true }); } }, icon('left'));
  const tongue = h('button', { class: 'btn quiet sm', onclick: () => menu(tongue, Object.keys(store.memory.choices.languages).map((code) => ({ label: endonym(code), on: code === language(), radio: true, onclick: () => speakIn(code) })), { label: 'Language' }) });
  const note = h('div', { class: 'onb-note' }), rows = h('div', { class: 'onb-lines' }), board = h('section', { class: 'onb-board', 'aria-label': t`What your tutor knows so far` }, note, rows);
  const skip = h('button', { class: 'btn quiet sm', onclick: pass });
  const asked = h('div', { class: 'onb-q' }), foot = h('div', { class: 'onb-foot' }), room = h('div', { class: 'onb-room' }, board, h('section', { class: 'onb-ask' }, asked, foot));
  const view = h('div', { class: 'onb' }, h('header', { class: 'topbar onb-bar' }, back, tongue, h('div', { class: 'progress' }, line), skip), room);
  root.replaceChildren(view);

  // ── Its language ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const endonym = (code) => capital(new Intl.DisplayNames([code], { type: 'language' }).of(code));
  /** What the lists here are called in it, once; the names of the first questions are there before they are asked. */
  const learnNames = () => { if (language() !== 'en') setup('names').then(() => { if (alive && OPEN[run.at] && !typed) drawOptions(true); }).catch(() => {}); };
  async function speakIn(code) { await attempt(() => setLanguage(code)); names = {}; namesIn = code; save({ language: code }); learnNames(); show(); }

  // ── The board ────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Something the student chose goes to its place on the board from where they tapped it. */
  function fly(el, from) {
    if (calm() || !from) return;
    const to = el.getBoundingClientRect();
    el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 560, easing: SPRING });
  }
  const speak = (text, cls, from = 0, tag = 'p') => h(tag, { class: `onb-say ${cls}`, 'aria-label': text }, text.split(' ').flatMap((w, i) => [h('span', { 'aria-hidden': 'true', style: { '--i': from + i } }, w), ' ']));

  /** What the tutor says to them now, and what can be tapped in reply. */
  const says = (text, answers = []) => Object.assign(run, { say: text, answers });
  const talk = (words) => [speak(words, 'said'), run.answers.length ? h('div', { class: 'onb-answers', style: { '--late': words.split(' ').length } }, run.answers.map((x) => h('button', { class: 'btn secondary sm', onclick: () => { typed = x; send(); } }, x))) : null];

  /** What the tutor has understood, in parts that can be tapped to change them. */
  function sentences() {
    const { a } = run, out = [], add = (key, text) => out.push([key, text]), end = (more) => (more ? ',' : '.');
    if (a.goal === 'learn' && a.field) add('field', t`You want to learn ${low(name(a.field))}` + end(a.why));
    else if (a.goal) add('goal', t(GOAL[a.goal][1]));
    if (a.why) add('why', `${t(WHY[a.why][1])}.`);
    if (a.goal === 'learn') return out;
    if (a.school) add('school', t(SCHOOL[a.school][1]) + end(a.major || a.grade || a.target));
    if (a.major) add('major', t`in ${low(name(a.major))}` + end(a.year));
    if (a.year) add('year', `${t(YEAR[a.year][0])}.`);
    if (a.grade) add('grade', gradeName(a.grade) + end(a.track));
    if (a.track) add('track', `${t(a.track)}.`);
    if (a.target) add('target', `${t`for ${a.target}`}.`);
    return out;
  }
  function drawNote(from) {
    const { at, a } = run, had = new Set([...note.querySelectorAll('[data-key]')].map((el) => el.dataset.key));
    if (at === 'goal' && !a.goal) return fill(note, speak(t`Hi, I’m your tutor.`, 'hello', 0, 'h1'), speak(t`Tell me a little about you, and your plan draws itself here.`, 'lead', 8));
    if (at === 'plan') {
      const first = byExam()[0], exam = nextExam(first), days = exam && daysTo(exam.date);
      return fill(note, h('h1', { tabindex: -1 }, !exam ? t`Your first week` : days > 1 ? t`${days} days to ${low(first.name)}` : days ? t`${first.name} is tomorrow` : t`${first.name} is today`), h('p', { class: 'muted' }, [a.minutes ? `${aDay(a.minutes)}.` : null, a.goal === 'top' ? t`Harder questions.` : null, t`It changes as you learn.`].filter(Boolean).join(' ')));
    }
    if (at === 'path') return fill(note, h('h1', { tabindex: -1 }, t`Your path into ${low(name(a.field))}`), h('p', { class: 'muted' }, t`From zero, one step at a time.`));
    fill(note, sentences().map(([key, text]) => h('button', { class: 'onb-part', 'data-key': key, 'aria-label': t`${text} Change it`, onclick: () => !busy && move(key, { back: true }) }, text)));
    const fresh = [...note.children].filter((el) => !had.has(el.dataset.key));
    fresh.forEach((el, i) => (i === fresh.length - 1 ? fly(el, from) : null));
    if (at === 'look' && LOOKS[a.field]) { const d = h('div', { class: 'onb-drawing' }); d.innerHTML = LOOKS[a.field].drawing; for (const el of d.querySelectorAll('text')) el.textContent = t(el.textContent); note.append(d); drawBoard(d); }
  }

  /** The plan as it grows: a line for every course, as long as there is time until its exam. What is covered already is drawn
   *  full, the rest dashed by how much is studied. */
  const drawn = new Map();
  function drawLines() {
    const { at, a } = run, show = a.goal !== 'learn' && a.goal !== 'homework' && ['courses', 'exams', 'seen', 'minutes', 'plan'].includes(at), list = show ? [...run.picked.keys()].slice(0, SHOWN) : [];
    const far = Math.max(30, ...list.map((n) => { const e = nextExam(named(n)); return e ? daysTo(e.date) : 0; }));
    for (const [en, x] of drawn) if (!list.includes(en)) { x.row.remove(); drawn.delete(en); }
    list.forEach((en, i) => {
      let x = drawn.get(en);
      if (!x) {
        const label = h('span', { class: 'name' }), done = h('b'), stroke = h('i', { class: 'stroke' }, done), date = h('small', {}), dot = h('i', { class: 'dot', hidden: true });
        x = { label, done, stroke, date, dot, row: h('div', {}, label, h('span', { class: 'track' }, stroke, dot, date)) };
        drawn.set(en, x); rows.append(x.row);
      }
      const c = named(en), p = run.picked.get(en), day = nextExam(c)?.date || p.date || p.exams?.[0]?.date, exam = day && { date: day }, known = c?.covers.length ? covered(c).length / c.covers.length : 0;
      x.label.textContent = c?.name || name(en);
      x.row.className = `onb-line ${colourOf(c?.id) || `c${(i % 6) + 1}`}${exam ? ' dated' : ''}`;
      x.stroke.style.width = exam ? `${Math.max(6, Math.round((100 * daysTo(exam.date)) / far))}%` : '100%';
      x.stroke.dataset.pace = a.minutes ? String([180, 120, 60].find((n) => a.minutes >= n) || 30) : '';
      x.done.style.width = `${Math.round(100 * known)}%`;
      x.date.textContent = exam ? dayText(exam.date) : ''; x.dot.hidden = !exam;
    });
    rows.hidden = !list.length;
    rows.dataset.more = show && run.picked.size > SHOWN ? t`and ${run.picked.size - SHOWN} more` : '';
  }

  // ── The question ─────────────────────────────────────────────────────────────────────────────────────────────────────
  function said() {
    const { a, at } = run, list = order(), key = list[list.indexOf(at) - 1], n = run.picked.size, school = a.school === 'high-school';
    if (run.say) return run.say;
    if (key === 'goal') return t(GOAL[a.goal][2]);
    if (key === 'school' && a.school) return t(SCHOOL[a.school][2]);
    if (key === 'major' && a.major) return MAJOR[a.major] ? t(MAJOR[a.major]) : t`I’m looking up what ${low(name(a.major))} students usually take.`;
    if (key === 'year' && a.year) return t(YEAR[a.year][1]);
    if (key === 'grade' && a.grade) return hasTracks(a) && a.grade === where.from && where.from > 9 ? t`Now the tracks split.` : a.grade === where.years.at(-1)[1] ? t`The big year. We keep it calm.` : t`Early is the easiest time to start.`;
    if (key === 'track' && a.track) return a.track === 'My country’s own' ? t`Then I follow what your school asks for.` : t`Then I follow what ${t(a.track)} asks for.`;
    if (key === 'target' && a.target) return a.goal === 'homework' ? t`Then I know what it is for.` : t`One big day. That makes planning easy.`;
    if (key === 'courses' && n) return n === 1 ? (school ? t`One subject. It gets all our time.` : t`One course. It gets all our time.`) : school ? t`${n} subjects. We take them side by side.` : t`${n} courses. We take them side by side.`;
    if (key === 'exams') return t`You don’t have to begin at the beginning.`;
    if (key === 'seen') { const k = mine().reduce((sum, c) => sum + covered(c).length, 0); return k === 1 ? t`I check what stuck of that topic, and go on from there.` : k ? t`I check what stuck of those ${k} topics, and go on from there.` : t`Then we begin at the beginning.`; }
    if (key === 'field' && a.field) return a.field === 'Maths' ? t`We begin where it still makes sense to you.` : t`No need to know anything about it yet.`;
    if (key === 'why' && a.why) return t(WHY[a.why][2]);
    return '';
  }

  const option = (text, i, { on = null, end = null, onclick, cls = '' }) => h('button', { class: `onb-opt ${cls}`, style: { '--i': i }, 'aria-pressed': on == null ? null : String(on), onclick }, h('span', { class: 'grow' }, text), end, on && !end ? icon('check') : null);
  const list = h('div', { class: 'onb-opts' }), hint = h('p', { class: 'onb-hint', role: 'status' });
  const refill = (kids, settled) => { list.classList.toggle('settled', Boolean(settled)); fill(list, kids); };
  /** Down to the options, but never past what the tutor says. */
  const toEnd = () => { room.scrollTop = room.scrollHeight; asked.querySelector('.said')?.scrollIntoView({ block: 'nearest' }); };
  const big = (text, onclick) => h('button', { class: 'btn primary block', onclick }, text);

  /** One answer: it lights up, the others step back, and it goes to the board while the next question comes. */
  async function pick(key, value, from) {
    if (busy) return;
    busy = true;
    const text = (CHOICES[key]().find((x) => x[0] === value) || [0, name(String(value))])[1], el = [...list.children].find((x) => x.firstChild.textContent === text);
    el?.classList.add('picked'); list.classList.add('chosen');
    await wait(230);
    put(key, value);
    if (key === 'why') planPath();
    busy = false;
    if (alive) move(after(key), { from: from || el?.firstChild.getBoundingClientRect() });
  }
  /** Leaves the question open and goes on; from the first one and from the ends, to Home. */
  async function pass() {
    const { at } = run;
    if (busy) return;
    if (['goal', 'field', 'homework', 'path', 'plan'].includes(at)) { await finish(); return go('/', { replace: true }); } // Home opens for whoever is through
    run.skipped.add(at);
    if (at === 'why') planPath();
    if (at === 'courses' && run.picked.size) return goOn();
    open = null;
    move(after(at));
  }

  // ── Writing ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** The names that fit what is typed, best first: by their English name or the one in the student's language. */
  const fitting = (from) => [...new Set(from)].map((x) => [x, Math.min(...[x, name(x)].map((n) => matches(typed, n) ?? 9))]).filter(([, s]) => s < 9).sort((x, y) => x[1] - y[1]);
  let found = []; // what the server says is meant by it
  const pool = () => (run.at === 'courses' ? [...run.picked.keys(), ...(usual || []), ...COURSES] : OPEN[run.at][1]);
  function hits() {
    const fit = fitting(pool()), good = fit.filter(([, s]) => s < 3), list = [...new Set([...good.map((x) => x[0]), ...(found || []), ...fit.map((x) => x[0])])].slice(0, 5);
    return list.length ? list : found === null ? [] : [capital(typed.trim())];
  }
  /** Another language, a short form or a slip the lists do not have: the server knows what is meant (once for everybody). */
  function lookUp() {
    const text = typed.trim(), mine = ++asking;
    found = [];
    if (text.length < 3 || text.split(' ').length > 4 || fitting(pool()).some(([, s]) => s < 2)) return;
    found = null; // being looked up
    setTimeout(async () => {
      if (mine !== asking || !alive) return;
      const r = await setup('search', { kind: KIND[run.at], text }).catch(() => ({ found: [] }));
      if (mine !== asking || !alive) return;
      found = r.found; drawOptions(true);
    }, 320);
  }
  /** A name goes straight to where it belongs; anything else the tutor reads. */
  function send() {
    const text = typed.trim(), key = run.at;
    if (!text || busy) return;
    const choice = CHOICES[key]?.().find((x) => same(x[1], text)), best = OPEN[key] && text.split(' ').length < 4 && (hits().find((x) => same(name(x), text) || same(x, text)) || (fitting(pool())[0]?.[1] === 0 && fitting(pool())[0][0]));
    if (choice) return pick(key, choice[0], foot.getBoundingClientRect());
    if (best) return key === 'courses' ? toggle(best) : pick(key, best, foot.getBoundingClientRect());
    tell(text);
  }
  /** A course as the tutor reads it: its exam, and where they stand in its topics. */
  const drafted = (c) => ({ name: c.en, shown: c.name, exam: nextExam(c)?.date || '', before: !run.made.has(c.id), topics: c.covers.map((x) => ({ name: x.name, covered: covered(c).includes(x.id), lost: Boolean(ideaOf(x.id)?.lost) })) });
  async function tell(text) {
    const { a, at } = run, list = mine(), here = at === 'seen' && ticks && list.find((c) => c.id === ticks.course), dated = at === 'exams' && list.find((c) => c.id === open), path = at === 'path' && courses().find((c) => c.path), screen = [...asked.querySelectorAll('.onb-opt .grow')].map((x) => x.textContent).join('; ');
    busy = true; clearBox();
    const line = asked.querySelector('.said'), dots = h('p', { class: 'onb-say said onb-think', role: 'status', 'aria-label': t`One moment` }, h('i'), h('i'), h('i'));
    line ? line.replaceWith(dots) : asked.prepend(dots);
    asked.querySelector('.onb-answers')?.remove(); hint.textContent = '';
    if (here) await attempt(() => setMet(here.id, [...ticks.on])); // what they ticked before they wrote
    const about = [a.goal && `goal ${a.goal}`, a.school && `school ${a.school}`, a.major && `major ${a.major}`, a.year && `year ${a.year}`, a.grade && `grade ${a.grade}`, a.track && `track ${a.track}`, a.target && `target ${a.target}`, a.field && `field ${a.field}`, a.minutes && `minutes ${a.minutes}`].filter(Boolean).join('; ');
    const r = await setup('understand', { text, screen, earlier: run.talk.slice(-6).join('\n'), asking: `${at}: ${at === 'plan' ? 'the plan is on their screen' : here ? `How far are you in ${here.en}?` : dated ? `When is the exam in ${dated.en}?` : at === 'look' ? 'nothing; it shows what their field is about' : path ? 'nothing; the path is on their screen, and they may say which of its steps they know' : questionOf(at)}`, known: about, grades: where.years.map((x) => String(x[1])), keys: where.tracks,
      courses: path ? [drafted(path)] : [...run.picked.keys()].map((en) => (named(en) ? drafted(named(en)) : { name: en, shown: name(en), exam: run.picked.get(en).date || '' })) }).catch((e) => ({ error: friendly(e) }));
    if (!alive) return;
    busy = false;
    if (r.error || !r.say) { says(r.error || t`I didn’t get that. Could you say it another way?`); return show({ settled: true, speaks: true }); }
    run.talk.push(`STUDENT: ${text}`, `TUTOR: ${r.say}`);
    const set = { ...r.set };
    if (!set.school && !a.school) { const s = set.grade ? 'high-school' : set.major || set.year ? 'university' : set.target ? 'self' : null; if (s) set.school = s; }
    for (const key of ['goal', 'school', 'major', 'year', 'grade', 'track', 'target', 'field', 'why', 'minutes']) if (set[key] != null) put(key, set[key]);
    if (a.goal === 'learn' && (set.why || set.field) && a.field && a.why) planPath();
    const chosen = (en) => [...run.picked.keys()].find((x) => same(x, en) || same(name(x), en) || (named(x) && named(x) === named(en)));
    const course = (en) => { const had = chosen(en); if (!had) run.picked.set(en, {}); return run.picked.get(had || en); };
    for (const en of r.add) course(en);
    for (const en of r.remove) { const had = chosen(en); if (had && (!named(had) || run.made.has(named(had).id))) run.picked.delete(had); }
    for (const e of r.exams) course(e.course).date = e.date;
    for (const s of path ? [] : r.seen) Object.assign(course(s.course), { upto: s.upto, lost: s.lost });
    if (path && r.seen.length) await attempt(() => stand(path, r.seen[0]));
    if (dated && nextExam(dated)?.date !== r.exams[0]?.date) open = r.exams.length ? null : open;
    if (r.skip) run.skipped.add(at);
    const past = !order().includes('courses') || order().indexOf(run.at) > order().indexOf('courses');
    if (past && a.goal !== 'learn' && run.picked.size && (await attempt(makeCourses)) && r.seen.length) await run.outlined;
    if (!alive) return;
    const done = set[at] != null || r.skip, to = done ? after(at) : at;
    says(r.say, r.answers);
    if (to === at || !order().includes(at)) return show({ settled: true, speaks: true });
    move(to, { from: foot.getBoundingClientRect(), say: r.say });
  }
  function clearBox() { typed = ''; found = []; asking++; const input = foot.querySelector('.onb-box input'); if (input) input.value = ''; }
  function box(placeholder, more = null) {
    const input = h('input', { type: 'text', maxlength: 400, autocomplete: 'off', enterkeyhint: 'send', placeholder, 'aria-label': t`Your answer`, oninput: () => { typed = input.value; if (OPEN[run.at]) { lookUp(); drawOptions(true); } } });
    return h('div', { class: 'onb-box' }, h('form', { onsubmit: (e) => { e.preventDefault(); send(); } }, input, h('button', { class: 'icon-btn send', type: 'submit', 'aria-label': t`Send` }, icon('send'))), more);
  }

  /** The options of the question we are at. `settled`: they only changed, and do not come in again. */
  function drawOptions(settled = false) {
    const key = run.at;
    if (key === 'courses') return drawCourses(settled);
    if (key === 'exams') return drawExams(settled);
    if (key === 'seen') return drawSeen(settled);
    if (key === 'homework') return refill([option(t`On paper`, 0, { onclick: () => camera.click() }), option(t`In a file`, 1, { onclick: () => file.click() }), option(t`I’ll type it`, 2, { onclick: () => { finish(); go('/a', { replace: true }); document.querySelector('.ask textarea')?.focus(); } }), camera, file], settled);
    const list = typed.trim() && OPEN[key] ? hits().map((x) => [x, name(x)]) : CHOICES[key]();
    refill(list.map(([value, text], i) => option(text, i, { cls: value === run.a[key] ? 'now' : '', onclick: () => pick(key, value) })), settled);
  }

  // ── Courses: the usual ones, others by name, or read from a syllabus ──
  let usual = null; // null while they are being looked up
  function drawCourses(settled) {
    const picked = [...run.picked.keys()], n = picked.length, school = run.a.school === 'high-school', list = typed.trim() ? hits() : [...picked.filter((x) => !usual?.some((u) => same(u, x))), ...(usual || [])], has = (en) => picked.some((x) => same(x, en));
    refill([list.map((en, i) => option(named(en)?.name || name(en), i, { on: has(en), onclick: () => toggle(en) })), usual || typed.trim() ? null : [0, 1, 2, 3].map((i) => h('div', { class: 'onb-opt skeleton', style: { '--i': i } }))], settled);
    onward.textContent = !n ? t`Choose at least one` : school ? (n === 1 ? t`Go on with 1 subject` : t`Go on with ${n} subjects`) : n === 1 ? t`Go on with 1 course` : t`Go on with ${n} courses`; onward.disabled = !n;
    toEnd();
  }
  function toggle(en) {
    if (busy) return;
    const had = [...run.picked.keys()].find((x) => same(x, en)), old = named(en);
    if (had && old && !run.made.has(old.id)) { hint.textContent = t`${old.name} was there before. You can remove it on its own page.`; return; }
    if (had) run.picked.delete(had); else run.picked.set(en, {});
    clearBox(); drawCourses(true); drawLines();
  }
  async function goOn() {
    if (busy || !run.picked.size) return;
    busy = true; onward.disabled = true;
    const ok = await attempt(makeCourses);
    busy = false; onward.disabled = false;
    if (ok && alive) move('exams');
  }
  const onward = big('', goOn);
  /** Reads a syllabus, a timetable or a photo of one: its courses are chosen, and their topics and exam dates come with them. */
  async function read(f) {
    if (!f || busy) return;
    let id = null;
    if (!await attempt(async () => { busy = true; id = await upload(f, { note: 'my syllabus or timetable' }); })) { busy = false; return; }
    view.dataset.at = 'reading';
    fill(asked, h('h1', { tabindex: -1 }, t`Reading it`), speak(t`I look for your courses, their topics and the exam dates.`, 'lead'), h('div', { class: 'onb-sheet', 'aria-hidden': 'true' }, Array.from({ length: 8 }, (_, i) => h('i', { style: { '--i': i } })))); fill(foot);
    const done = await new Promise((ok) => { const look = () => { const j = jobOf(id); if (j && !['reading', 'queued'].includes(j.status)) ok(j); }; stopReading = subscribe(look); look(); });
    stopReading(); busy = false;
    if (!alive) return;
    const n = done.notes, list = done.status === 'ready' && n ? (n.courses?.length ? n.courses : [capital(done.subject || done.title || '')]).filter(Boolean) : [], coming = (n?.exams || []).filter((e) => daysTo(e.date) >= 0), topics = list.length === 1 ? done.questions.length : 0;
    const dates = coming.length === 1 ? t`1 exam date` : coming.length ? t`${coming.length} exam dates` : '';
    for (const en of list) run.picked.set([...run.picked.keys()].find((x) => same(x, en)) || en, { ...(list.length === 1 && { job: id }), exams: coming.filter((e) => (e.course ? same(e.course, en) : list.length === 1)) });
    says(!list.length ? t`I couldn’t find a course in it. Try a clearer photo, or pick them here.` : list.length === 1 ? t('I read {0}: {1}.', name(list[0]), [topics && (topics === 1 ? t`1 topic` : t`${topics} topics`), dates].filter(Boolean).join(', ')) : dates ? t`I read ${list.length} courses in it: ${dates}.` : t`I read ${list.length} courses in it.`);
    show();
  }
  const chosenFile = (f) => (e) => { const x = e.target.files[0]; e.target.value = ''; if (x) f(x); };
  const syllabus = h('input', { type: 'file', hidden: true, accept: 'image/*,application/pdf,.txt,.md', onchange: chosenFile(read) });

  // ── Exams: a course and its day ──
  function drawExams(settled) {
    const list = mine(), here = list.find((c) => c.id === open);
    if (here) return calendar(here);
    refill(list.map((c, i) => { const e = nextExam(c); return option(c.name, i, { on: Boolean(e), end: h('small', {}, e ? dayText(e.date, { day: 'numeric', month: 'long' }) : t`Add its date`), onclick: () => calendar(c) }); }), settled);
    fill(foot, box(t(HINT.exams)), big(list.some(nextExam) ? t`That’s all of them` : t`No exams yet`, () => move('seen')));
  }
  /** With only days left in this month, the next one is the likelier. */
  const likely = () => { const d = new Date(); return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7)); };
  function calendar(c, month = (nextExam(c)?.date || likely()).slice(0, 7)) {
    const exam = nextExam(c), today = localDay(), [y, m] = month.split('-').map(Number), blank = (new Date(y, m - 1, 1).getDay() + 6) % 7, days = new Date(y, m, 0).getDate(), other = (by) => localDay(new Date(y, m - 1 + by, 1)).slice(0, 7);
    const set = async (date) => { if (await attempt(() => setExam(c, date))) { open = null; show({ settled: true }); } };
    const taken = new Map(courses().flatMap((x) => (x.id === c.id ? [] : x.exams.map((e) => [e.date, colourOf(x.id)]))));
    open = c.id;
    fill(asked, talk(run.say || t`A rough date is fine.`), h('h1', { tabindex: -1 }, t`When is ${low(c.name)}?`), h('div', { class: 'onb-cal' },
      h('header', {}, h('button', { class: 'icon-btn', 'aria-label': t`The month before`, disabled: month <= today.slice(0, 7), onclick: () => calendar(c, other(-1)) }, icon('left')), h('b', {}, dayText(`${month}-01`, { month: 'long', year: 'numeric' })), h('button', { class: 'icon-btn', 'aria-label': t`The next month`, onclick: () => calendar(c, other(1)) }, icon('chevron'))),
      h('div', { class: 'grid' }, Array.from({ length: 7 }, (_, i) => h('span', {}, dayText(`2024-01-0${i + 1}`, { weekday: 'narrow' }))), Array.from({ length: blank }, () => h('i')), Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).map((d, i) => h('button', { class: `tabular ${taken.has(d) ? `taken ${taken.get(d)}` : ''}`, disabled: d < today, 'aria-pressed': String(exam?.date === d), 'aria-current': d === today ? 'date' : null, 'aria-label': dayText(d, { weekday: 'long', day: 'numeric', month: 'long' }), onclick: () => set(d) }, i + 1)))));
    fill(foot, box(t`Not sure? Ask me`), h('button', { class: 'btn quiet block', onclick: () => (exam ? set('') : (open = null, show({ settled: true }))) }, exam ? t`There is no exam` : t`I don’t know yet`));
  }

  // ── How far they are: a course, and the last topic their class has covered ──
  function drawSeen(settled) {
    const list = mine(), any = list.some((c) => covered(c).length), here = list.length === 1 ? list[0] : list.find((c) => c.id === open);
    if (here) return topics(here, settled);
    ticks = null;
    refill(list.map((c, i) => { const n = covered(c).length; return option(c.name, i, { on: n > 0, end: h('small', {}, !n ? t`From the start` : n === c.covers.length ? t`All of it` : t`${n} of ${c.covers.length} topics`), onclick: () => topics(c) }); }), settled);
    hint.textContent = t`Tap a course to say what you have covered.`;
    fill(foot, box(t(HINT.seen)), big(any ? t`That’s where I am` : t`I start from zero`, () => move(after('seen'))));
  }
  async function topics(c, settled = false) {
    const said = talk(run.say || t`You don’t have to begin at the beginning.`), head = h('h1', { tabindex: -1 }, t`How far are you in ${low(c.name)}?`), alone = mine().length === 1;
    open = alone ? null : c.id;
    const opts = h('div', { class: 'onb-opts' }, [0, 1, 2, 3, 4].map((i) => h('div', { class: 'onb-opt skeleton', style: { '--i': i } })));
    fill(asked, said, head, h('p', { class: 'onb-hint' }, t`Tap the last topic you covered. What comes before it is ticked too.`), opts); fill(foot);
    if (!c.covers.length) { await run.outlined; c = named(c.en); if (!alive || !c || !opts.isConnected) return; }
    const ordered = run.a.school !== 'self', on = new Set(covered(c)), fixed = new Set(c.covers.filter((x) => { const s = ideaOf(x.id); return s && !s.met && s.status !== 'new'; }).map((x) => x.id)), next = big('', async () => { if (busy) return; busy = true; await attempt(() => setMet(c.id, [...on])); busy = false; if (!alive) return; open = null; alone ? move(after('seen')) : show({ settled: true }); });
    ticks = { course: c.id, on };
    const draw = (settled) => {
      opts.classList.toggle('settled', settled);
      const top = opts.scrollTop;
      fill(opts, c.covers.map((x, i) => option(x.name, Math.min(i, 8), { on: on.has(x.id), end: ideaOf(x.id)?.lost ? h('small', {}, t`Not clear yet`) : null, onclick: () => { if (fixed.has(x.id)) return; if (on.has(x.id)) on.delete(x.id); else { if (ordered && !on.size) c.covers.slice(0, i).forEach((y) => on.add(y.id)); on.add(x.id); } draw(true); } })));
      opts.scrollTop = top;
      next.textContent = on.size ? (on.size === c.covers.length ? t`I’ve covered all of it` : on.size === 1 ? t`I’ve covered this one` : t`I’ve covered these ${on.size}`) : t`I start from zero`;
    };
    draw(settled);
    if (settled) [...opts.children].findLast((x) => x.ariaPressed === 'true')?.scrollIntoView({ block: 'nearest' });
    fill(foot, box(t`Not sure? Ask me`), c.covers.length ? next : big(t`I start from zero`, () => move(after('seen'))));
    toEnd();
  }

  // ── Homework: straight to it ──
  const sendOff = async (f) => { finish(); if (f.type.startsWith('image/')) return attempt(async () => askAgent(t`Help me with this homework.`, null, { picture: await workPhoto(f) })); return attempt(async () => { const id = await upload(f); go(`/u/${id}`, { replace: true }); }); };
  const camera = h('input', { type: 'file', hidden: true, accept: 'image/*', capture: 'environment', onchange: chosenFile(sendOff) }), file = h('input', { type: 'file', hidden: true, accept: 'image/*,application/pdf,.txt,.md', onchange: chosenFile(sendOff) });

  // ── The ends: what the field is, the path, the plan ──
  const loading = (text) => { const timer = setTimeout(() => fill(asked, speak(text, 'said'), h('div', { class: 'progress busy' }, h('i'))), 200); fill(asked); fill(foot); return () => clearTimeout(timer); };
  async function drawLook() {
    const { field } = run.a, ready = LOOKS[field] ? { seen: t(LOOKS[field].seen), is: t(LOOKS[field].is) } : null;
    if (!ready) fill(asked, h('div', { class: 'skeleton onb-wait' }));
    fill(foot);
    const x = ready || await run.look;
    if (!alive || run.at !== 'look') return;
    if (!x) return move('path');
    fill(asked, run.say ? talk(run.say) : null, speak(x.seen, 'seen'), h('h1', { class: 'is', tabindex: -1, style: { '--i': x.seen.split(' ').length } }, x.is));
    fill(foot, box(t`Not sure? Ask me`), big(t`Show me my path`, () => move('path')));
  }
  async function drawPath() {
    const there = loading(t`I’m planning what to learn first, and what comes after it.`);
    let id = null, why = '';
    try { id = await run.path; } catch (e) { why = friendly(e); }
    there();
    if (!alive || run.at !== 'path') return;
    const c = courses().find((x) => x.id === id);
    if (!c) { fill(asked, h('p', { class: 'onb-hint' }, why || t`The path could not be planned just now.`)); return fill(foot, big(t`Try again`, () => { planPath(); drawPath(); })); }
    await loadStudy().catch(() => {});
    const word = new Map(c.covers.map((x) => [x.id, x.name])), parts = c.path.length ? c.path : [{ name: t`Your steps`, ideas: c.covers.map((x) => x.id) }], on = new Set(covered(c)), begin = big('', () => learn({ idea: first().id, courseId: c.id }));
    const first = () => c.covers.find((x) => !on.has(x.id)) || c.covers[0];
    let n = 0, saving = null;
    const items = c.covers.length && parts.map((p) => h('section', { class: 'onb-steps', style: { '--i': n } }, h('h2', {}, p.name), h('ol', {}, p.ideas.filter((x) => word.has(x)).map((x) => h('li', { style: { '--i': n++ } }, h('button', { 'data-id': x, onclick: () => { on.has(x) ? on.delete(x) : on.add(x); mark(); clearTimeout(saving); saving = setTimeout(() => attempt(() => setMet(c.id, [...on])), 500); } }, word.get(x)))))));
    const mark = () => { for (const b of asked.querySelectorAll('[data-id]')) { b.setAttribute('aria-pressed', String(on.has(b.dataset.id))); b.classList.toggle('now', b.dataset.id === first().id); } begin.textContent = t`Start step ${c.covers.indexOf(first()) + 1}`; };
    fill(asked, run.say ? talk(run.say) : null, items);
    mark();
    fill(note.lastChild, t`${c.covers.length} steps, from zero. Tap one you know already.`);
    fill(foot, box(t`Not sure? Ask me`), begin);
    finish();
  }
  async function drawPlan(speaks) {
    const there = loading(t`I’m laying your topics out over the days.`);
    if ([...run.picked.keys()].some((n) => !named(n))) await attempt(makeCourses);
    await run.outlined; await run.saved;
    const s = await loadStudy({ force: true }).catch(() => null);
    there();
    if (!alive || run.at !== 'plan') return;
    drawNote(); drawLines();
    const days = (s?.days || []).filter((d) => d.steps.length).slice(0, 4), first = days[0] && pairs(days[0].steps)[0], spoken = speaks && run.say ? talk(run.say) : null;
    finish();
    if (!first) { fill(asked, spoken, h('p', { class: 'onb-hint' }, courses().length ? t`Your courses are saved. Tell your tutor what they cover, and your days are planned.` : t`Add a course whenever you like, and your days are planned from it.`)); return fill(foot, box(t(HINT.plan)), big(t`Go to Home`, () => go('/', { replace: true }))); }
    fill(asked, spoken, h('ol', { class: 'onb-days' }, days.map((d, i) => { const steps = pairs(d.steps), c = courses().find((x) => x.id === steps[0].course), names = [...new Set(steps.map((x) => courses().find((k) => k.id === x.course)?.name).filter(Boolean))], more = steps.length - 1;
      return h('li', { class: colourOf(c?.id), style: { '--i': i * 2 } }, h('span', {}, d.date === s.days[0].date ? t`Today` : dayText(d.date, { weekday: 'long' })), h('div', {}, h('b', {}, titleOf(steps[0])), h('small', {}, [...names, more > 0 && t`${steps.length} things to do`].filter(Boolean).join(', ')))); })));
    fill(foot, box(t(HINT.plan)), big(first.check ? t`Check what you know` : t`Start with ${low(titleOf(first))}`, () => runStep(first)));
  }
  const titleOf = (s) => { const text = stepName(s); return s.check || s.ideas.length > 1 || !s.ideas.length ? t(text) : text; };

  /** Draws the step we are at. `from`: where on the screen the answer was; `settled`: nothing comes in anew, but what is said (`speaks`). */
  function show({ from = null, settled = false, speaks = false } = {}) {
    const { at } = run, steps = order(), i = steps.indexOf(at), kind = ['look', 'path', 'plan', 'exams', 'courses', 'seen', 'homework'].includes(at) ? at : 'box';
    foot.classList.toggle('same', foot.dataset.kind === kind); foot.dataset.kind = kind; // the box to type in stays where it is
    clearBox(); hint.textContent = '';
    view.dataset.at = at; view.classList.toggle('still', settled); view.classList.toggle('speaks', speaks);
    line.style.width = `${Math.round((100 * (i + 1)) / (run.a.goal ? steps.length : 10))}%`;
    back.hidden = i <= 0; tongue.hidden = i > 0; tongue.textContent = endonym(language());
    skip.textContent = ['path', 'plan'].includes(at) ? t`Home` : redo && at === 'goal' ? t`Close` : t`Skip`;
    drawNote(from); drawLines();
    if (at === 'look') drawLook();
    else if (at === 'path') drawPath();
    else if (at === 'plan') drawPlan(speaks);
    else {
      const words = said(), late = at === 'goal' && !run.say && !run.a.goal ? 22 : Math.min(9, words.split(' ').length);
      asked.style.setProperty('--late', late);
      hint.textContent = { courses: t`The usual ones. Or send me your syllabus.`, exams: run.a.school === 'high-school' ? t`Tap a subject to add its date.` : t`Tap a course to add its date.` }[at] || '';
      fill(asked, words ? talk(words) : null, h(at === 'goal' && !run.a.goal ? 'h2' : 'h1', { class: 'onb-ask-it', tabindex: -1 }, questionOf(at)), hint, list);
      list.classList.remove('chosen');
      if (at === 'courses') {
        fill(foot, box(t(OPEN.courses[0]), h('button', { class: 'btn secondary', onclick: () => syllabus.click() }, icon('camera'), t`Syllabus`)), onward, syllabus);
        if (!settled) { usual = null; suggested().then((x) => { if (!alive || run.at !== 'courses') return; usual = x; if (view.dataset.at === 'courses') drawCourses(typed !== ''); }); }
        drawCourses(settled);
      } else { fill(foot, at === 'homework' ? null : box(OPEN[at] ? t(OPEN[at][0]) : t`Or say it, or ask me anything`)); drawOptions(settled); }
      if (at === 'exams' && [...run.picked.keys()].some((n) => !named(n))) attempt(makeCourses).then(() => { if (alive && run.at === 'exams' && !open) { drawExams(true); drawLines(); } });
    }
    toEnd();
    if (!settled) view.querySelector('[tabindex="-1"]')?.focus({ preventScroll: true });
  }
  async function move(to, { from = null, back: backwards = false, say = '' } = {}) {
    if (!to) return;
    if (!calm()) { busy = true; await asked.animate([{ opacity: 1 }, { opacity: 0, transform: `translateY(${backwards ? 6 : -6}px)` }], { duration: 130, easing: 'ease-in' }).finished.catch(() => {}); busy = false; }
    if (!alive) return;
    run.at = to; says(say); open = ticks = null;
    // Each question is its own address, so the phone's back button goes one question back.
    history[backwards ? 'replaceState' : 'pushState'](null, '', `#/welcome?step=${to}`);
    show({ from });
  }

  learnNames();
  show();
  if (!redo && language() !== store.memory.profile.language) save({ language: language() });
  return () => { alive = false; stopReading(); };
}
