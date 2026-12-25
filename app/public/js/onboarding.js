// The first run (#/welcome): the tutor asks one question at a time, and each answer decides the next. What it learns is written
// on the board above the question (beside it on an iPad), and the plan draws itself there: a line a course, a dot an exam.
import { ask as askAgent } from './agent.js';
import { COURSES, FIELDS, MAJORS, MORE_FIELDS, TARGETS, country } from './catalog.js';
import { brand, calm, fill, h, icon, localDay, plural, workPhoto } from './dom.js';
import { courseNamed } from './exam-sheet.js';
import { LOOKS } from './first-looks.js';
import { go } from './main.js';
import { attempt } from './memory.js';
import { dayText, daysTo, learn, pairs, runStep, stepName } from './plan.js';
import { upload } from './sheets.js';
import { addExam, apiJson, colourOf, dropCourse, editExam, friendly, job as jobOf, loadMemory, loadStudy, moveJob, removeExam, saveProfile, store, subscribe } from './store.js';
import { drawBoard } from './welcome-boards.js';

const SPRING = 'cubic-bezier(.16, 1, .3, 1)', SHOWN = 6; // courses drawn on the board
const wait = (ms) => new Promise((done) => setTimeout(done, calm() ? 0 : ms));
/** A name inside a sentence: "electrical engineering", but AI, IB and Turkish literature as they are. */
const low = (s) => (/^[A-Z][a-z]/.test(s) && !/^(Turkish|English|German|French|Spanish|Latin|Roman)\b/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const setup = (what, body) => apiJson(`/api/setup/${what}`, 'POST', { country: where.name, tz: new Date().getTimezoneOffset(), ...body });

// ── What is asked, and what the tutor says to each answer. Written beforehand: it is there at once and costs nothing. ─────
const where = country();
const GOAL = { learn: ['learn something new', 'Then we start from zero, step by step.'], exam: ['pass your exams', 'Then we count back from exam day.'], homework: ['get your homework done', 'Then let’s get it done.'], top: ['be the top student', 'Then we do every topic, with harder questions.'] };
const SCHOOL = { 'high-school': ['High school', 'You’re in high school', 'Then I stay close to your school.'], university: ['University', 'You’re at university', 'That tells me how deep to go.'], self: ['On my own', 'You study on your own', 'Then I’m your teacher for all of it.'] };
const YEAR = { '1st year': 'The year all the others stand on.', '2nd year': 'Now it gets specific.', '3rd year': 'You know how exams go by now.', '4th year or later': 'Nearly there.' };
const WHY = { 'To understand it': 'Then we begin with the ideas.', 'To make something': 'Then we get to making things soon.', 'To study it later': 'Then we go the way a first course goes.', 'To use it at work': 'Then we begin with what you can use.' };
const PACE = { '30 minutes a day': 30, '1 hour a day': 60, '2 hours a day': 120, '3 hours a day': 180 };
const MAJOR = { 'Electrical engineering': 'Circuits, fields and a lot of maths.', 'Computer science': 'Programs, and the maths behind them.', Medicine: 'A lot to remember. We repeat it at the right moment.', Economics: 'Graphs, and what they say about people.', Psychology: 'How people work, and how to test it.' };
const goals = () => Object.entries(store.memory.choices.goals), goalText = (a) => store.memory.choices.goals[a.goal];
const schools = Object.values(SCHOOL).map((x) => x[0]), years = where.years.map((x) => x[0]), hasTracks = (a) => where.years.find((x) => x[0] === a.grade)?.[1] >= where.from;

/** The questions this person gets, in order. */
function order(a) {
  if (a.goal === 'learn') return ['goal', 'field', 'why', 'pace', 'look', 'path'];
  const about = { university: ['major', 'year'], 'high-school': hasTracks(a) || !a.grade ? ['grade', 'track'] : ['grade'], self: ['target'] }[a.school] || ['major', 'year'];
  return ['goal', 'school', ...about, ...(a.goal === 'homework' ? ['homework'] : [...(a.school === 'self' ? [] : ['courses']), 'exams', 'pace', 'plan'])];
}

// ── This run: the answers, and what is being worked out while the student goes on. ─────────────────────────────────────
let run = null;
const start = () => ({ a: {}, at: 'goal', picked: new Map(), made: new Set(), found: '', usual: null, outlined: null, path: null, look: null, saved: Promise.resolve() });
/** The answers a student gave before, for whoever comes back to one part of it. */
function known() {
  const p = store.memory.profile, a = { goal: p.goal && p.goal !== 'learn' ? p.goal : 'exam', school: p.level || 'university' };
  if (a.school === 'university') Object.assign(a, { major: p.major, year: Object.keys(YEAR)[(p.year || 1) - 1] });
  else if (a.school === 'high-school') Object.assign(a, { grade: where.years.find((x) => x[1] === p.year)?.[0] || years[0], track: p.major });
  else a.target = p.major;
  return a;
}
const courses = () => store.memory.courses, named = (name) => courses().find((c) => c.name.toLowerCase() === name.toLowerCase());
const nextExam = (c) => c?.exams.filter((e) => daysTo(e.date) >= 0).sort((x, y) => x.date.localeCompare(y.date))[0] || null;
const byExam = () => [...courses()].sort((x, y) => (nextExam(x)?.date || '9').localeCompare(nextExam(y)?.date || '9'));
const noun = () => (run.a.school === 'high-school' ? 'subject' : 'course');
/** Saved in the background, one after the other. */
const save = (patch) => { run.saved = run.saved.then(() => attempt(() => saveProfile(patch))); return run.saved; };
const finish = () => save({ onboarded: true });

function answered(key) {
  const { a } = run;
  if (key === 'goal') save({ goal: a.goal, ...(a.goal === 'learn' && { level: 'self' }) });
  if (key === 'school') save({ level: a.school });
  if (key === 'major' || key === 'track' || key === 'target' || key === 'field') save({ major: a[key] });
  if (key === 'year') save({ year: Object.keys(YEAR).indexOf(a.year) + 1 });
  if (key === 'grade') save({ year: where.years.find((x) => x[0] === a.grade)[1] });
  if (key === 'pace') save({ minutes: PACE[a.pace] });
  // What the next questions need is asked for now, so that it is there when they come.
  const usual = (body) => { run.usual = setup('usual', body).then((r) => r.courses).catch(() => null); };
  if (key === 'major') usual({ of: a.major, keys: ['1', '2', '3', '4'] });
  if (key === 'grade') usual({ school: true, of: a.grade, keys: hasTracks(a) ? where.tracks : ['everyone'] });
  if (key === 'target') { run.picked = new Map([[a.target, {}]]); }
  if (key === 'field') run.look = LOOKS[a.field] ? Promise.resolve(LOOKS[a.field]) : setup('look', { of: a.field }).then((r) => r.look).catch(() => null);
  if (key === 'why') run.path = setup('path', { text: `${a.field}. What for: ${a.why}` }).then(async (r) => { await loadMemory(); loadStudy({ force: true }).catch(() => {}); return r.course; });
}
/** The usual courses for the answers so far, most usual first. */
const suggested = async () => { const u = await run.usual, { a } = run; return u?.[a.school === 'high-school' ? (hasTracks(a) ? a.track : 'everyone') : String(Object.keys(YEAR).indexOf(a.year) + 1)] || []; };

/** Makes the chosen courses, files what was read under them, and has their topics worked out while the student goes on. */
async function makeCourses() {
  for (const id of run.made) if (![...run.picked.keys()].some((n) => named(n)?.id === id)) { await dropCourse(id); run.made.delete(id); }
  for (const [name, { job, exams = [] }] of run.picked) {
    const old = named(name), course = old || await courseNamed(name);
    if (!old) run.made.add(course.id);
    if (job) await moveJob(job, course.id);
    for (const e of exams) if (!named(name).exams.some((x) => x.date === e.date)) await addExam(course.id, { kind: e.kind, title: e.title.toLowerCase() === name.toLowerCase() ? '' : e.title, date: e.date });
  }
  run.outlined = setup('outline').catch(() => null).then(async () => { await loadMemory(); return loadStudy({ force: true }); }).catch(() => null);
}

export function welcomeView(root, params) {
  const step = params.get('step');
  if (!run || !step) run = start();
  if (step && run.at !== step) { if (!run.a.goal && step !== 'goal') run.a = step === 'field' ? { goal: 'learn' } : known(); if (order(run.a).includes(step)) run.at = step; }
  for (const c of courses()) if (!run.picked.has(c.name) && !c.path) run.picked.set(c.name, {});

  const redo = store.memory.profile.onboarded;
  let busy = false, alive = true, typed = '', stopReading = () => {};
  const line = h('i'), back = h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: () => (busy ? null : move(order(run.a)[order(run.a).indexOf(run.at) - 1], { back: true })) }, icon('left'));
  const note = h('div', { class: 'onb-note' }), rows = h('div', { class: 'onb-lines' }), board = h('section', { class: 'onb-board', 'aria-label': 'What your tutor knows so far' }, note, rows);
  const leave = h('button', { class: 'btn quiet sm', onclick: async () => { await finish(); go('/', { replace: true }); } }); // Home opens for whoever is through
  const asked = h('div', { class: 'onb-q' }), foot = h('div', { class: 'onb-foot' }), room = h('div', { class: 'onb-room' }, board, h('section', { class: 'onb-ask' }, asked, foot));
  const view = h('div', { class: 'onb' }, h('header', { class: 'topbar onb-bar' }, back, h('div', { class: 'progress' }, line), leave), room);
  root.replaceChildren(view);

  // ── The board ────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Something the student chose goes to its place on the board from where they tapped it. */
  function fly(el, from) {
    if (calm() || !from) return;
    const to = el.getBoundingClientRect();
    el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 560, easing: SPRING });
  }
  const speak = (text, cls, from = 0, tag = 'p') => h(tag, { class: `onb-say ${cls}`, 'aria-label': text }, text.split(' ').flatMap((w, i) => [h('span', { 'aria-hidden': 'true', style: { '--i': from + i } }, w), ' ']));

  /** What the tutor has understood, in parts that can be tapped to change them. */
  function sentences() {
    const { a } = run, out = [], add = (key, text) => out.push([key, text]);
    if (a.goal === 'learn') add(a.field ? 'field' : 'goal', `You want to learn ${a.field ? low(a.field) : 'something new'}${a.why ? ',' : '.'}`);
    else if (a.goal) add('goal', `You want to ${GOAL[a.goal][0]}.`);
    if (a.why) add('why', `${low(a.why)}.`);
    if (a.school) add('school', `${SCHOOL[a.school][1]}${a.major || a.grade || a.target ? ',' : '.'}`);
    if (a.major) add('major', `in ${low(a.major)}${a.year ? ',' : '.'}`);
    if (a.year) add('year', `${a.year}.`);
    if (a.grade) add('grade', `${a.grade}${a.track ? ',' : '.'}`);
    if (a.track) add('track', `${a.track}.`);
    if (a.target) add('target', `for ${a.target}.`);
    return out;
  }
  function drawNote(from) {
    const { at, a } = run, had = new Set([...note.querySelectorAll('[data-key]')].map((el) => el.dataset.key));
    if (at === 'goal') return fill(note, speak('Hi, I’m your tutor.', 'hello', 0, 'h1'), speak('Tell me a little about you, and your plan draws itself here.', 'lead', 8));
    if (at === 'plan') {
      const first = byExam()[0], exam = nextExam(first), days = exam && daysTo(exam.date);
      return fill(note, h('h1', { tabindex: -1 }, !exam ? 'Your first week' : days ? `${plural(days, 'day')} to ${low(first.name)}` : `${first.name} is today`), h('p', { class: 'muted' }, `${a.pace || 'Your pace'}${a.goal === 'top' ? ', with harder questions' : ''}. It changes as you learn.`));
    }
    if (at === 'path') return fill(note, h('h1', { tabindex: -1 }, `Your path into ${low(a.field)}`), h('p', { class: 'muted' }, 'From zero, one step at a time.'));
    fill(note, sentences().map(([key, text]) => h('button', { class: 'onb-part', 'data-key': key, 'aria-label': `${text} Change it`, onclick: () => !busy && move(key, { back: true }) }, text)));
    const fresh = [...note.children].filter((el) => !had.has(el.dataset.key));
    fresh.forEach((el, i) => (i === fresh.length - 1 ? fly(el, from) : null));
    if (at === 'look' && LOOKS[a.field]) { const d = h('div', { class: 'onb-drawing' }); d.innerHTML = LOOKS[a.field].drawing; note.append(d); drawBoard(d); }
  }

  /** The plan as it grows: a line for every course, as long as there is time until its exam, dashed by how much is studied. */
  const drawn = new Map();
  function drawLines() {
    const { at, a } = run, show = a.goal !== 'learn' && a.goal !== 'homework' && ['courses', 'exams', 'pace', 'plan'].includes(at), names = show ? [...run.picked.keys()].slice(0, SHOWN) : [];
    const far = Math.max(30, ...names.map((n) => { const e = nextExam(named(n)); return e ? daysTo(e.date) : 0; }));
    for (const [name, x] of drawn) if (!names.includes(name)) { x.row.remove(); drawn.delete(name); }
    names.forEach((name, i) => {
      let x = drawn.get(name);
      if (!x) {
        const label = h('span', { class: 'name' }, name), stroke = h('i', { class: 'stroke' }), date = h('small', {}), dot = h('i', { class: 'dot', hidden: true });
        x = { stroke, date, dot, row: h('div', {}, label, h('span', { class: 'track' }, stroke, dot, date)) };
        drawn.set(name, x); rows.append(x.row);
      }
      const c = named(name), exam = nextExam(c);
      x.row.className = `onb-line ${colourOf(c?.id) || `c${(i % 6) + 1}`}${exam ? ' dated' : ''}`;
      x.stroke.style.width = exam ? `${Math.max(6, Math.round((100 * daysTo(exam.date)) / far))}%` : '100%';
      x.stroke.dataset.pace = a.pace ? PACE[a.pace] : '';
      x.date.textContent = exam ? dayText(exam.date) : ''; x.dot.hidden = !exam;
    });
    rows.hidden = !names.length;
    rows.dataset.more = show && run.picked.size > SHOWN ? `and ${run.picked.size - SHOWN} more` : '';
  }

  // ── The question ─────────────────────────────────────────────────────────────────────────────────────────────────────
  function said() {
    const { a, at } = run, list = order(a), key = list[list.indexOf(at) - 1], n = run.picked.size;
    if (key === 'goal') return GOAL[a.goal][1];
    if (key === 'school') return SCHOOL[a.school][2];
    if (key === 'major') return MAJOR[a.major] || `I’m looking up what ${low(a.major)} students usually take.`;
    if (key === 'year') return YEAR[a.year];
    if (key === 'grade') return hasTracks(a) && where.years.find((x) => x[0] === a.grade)[1] === where.from && where.from > 9 ? 'Now the tracks split.' : years.at(-1) === a.grade ? 'The big year. We keep it calm.' : 'Early is the easiest time to start.';
    if (key === 'track') return `Then I follow what ${a.track === 'My country’s own' ? 'your school' : a.track} asks for.`;
    if (key === 'target') return a.goal === 'homework' ? 'Then I know what it is for.' : 'One big day. That makes planning easy.';
    if (key === 'courses') return n === 1 ? `One ${noun()}. It gets all our time.` : `${n} ${noun()}s. We take them side by side.`;
    if (key === 'exams') { const first = byExam()[0]; return nextExam(first) && courses().length > 1 ? `${first.name} comes first, so we begin with it.` : nextExam(first) ? 'Good to know the day.' : 'Then we go calmly until there is one.'; }
    if (key === 'field') return a.field === 'Maths' ? 'We begin where it still makes sense to you.' : 'No need to know anything about it yet.';
    if (key === 'why') return WHY[a.why];
    return '';
  }
  const QUESTION = { goal: () => 'What brings you here?', school: () => 'Where do you study?', major: () => 'What do you study?', year: () => 'Which year are you in?', grade: () => 'Which grade are you in?', track: () => 'Which track are you on?', target: () => 'What are you preparing for?',
    field: () => 'What do you want to learn?', why: () => 'What do you want it for?', courses: () => `Which ${noun()}s do you take?`, exams: () => 'Any exams coming up?', pace: () => 'How much can you study?', homework: () => 'Where is your homework?' };
  /** What can be chosen, by its name; and for the open questions what typing searches. */
  const CHOICES = { goal: () => goals().map((x) => x[1]), school: () => schools, major: () => MAJORS.slice(0, 5), year: () => Object.keys(YEAR), grade: () => years, track: () => where.tracks, target: () => where.exams, field: () => FIELDS, why: () => Object.keys(WHY), pace: () => Object.keys(PACE) };
  const OPEN = { major: ['Type your major', MAJORS], field: ['Type anything', [...FIELDS, ...MORE_FIELDS]], target: ['Type your exam', TARGETS], courses: ['Type a course', COURSES] };
  const search = (from, find) => {
    const starts = from.filter((x) => x.toLowerCase().startsWith(find)), has = from.filter((x) => !starts.includes(x) && x.toLowerCase().includes(find)), list = [...new Set([...starts, ...has])].slice(0, 5);
    return starts.length ? list : [capital(typed.trim()), ...list.slice(0, 4)];
  };

  const option = (text, i, { on = null, end = null, onclick, cls = '' }) => h('button', { class: `onb-opt ${cls}`, style: { '--i': i }, 'aria-pressed': on == null ? null : String(on), onclick }, h('span', { class: 'grow' }, text), end, on && !end ? icon('check') : null);
  const list = h('div', { class: 'onb-opts' }), hint = h('p', { class: 'onb-hint', role: 'status' });
  const refill = (kids, settled) => { list.classList.toggle('settled', Boolean(settled)); fill(list, kids); };

  /** One answer: it lights up, the others step back, and it goes to the board while the next question comes. */
  async function pick(key, text, from) {
    if (busy) return;
    busy = true;
    const el = [...list.children].find((x) => x.textContent === text);
    el?.classList.add('picked'); list.classList.add('chosen');
    await wait(230);
    const { a } = run, value = key === 'goal' ? goals().find((x) => x[1] === text)[0] : key === 'school' ? Object.keys(SCHOOL).find((k) => SCHOOL[k][0] === text) : text, keep = order(a).slice(0, order(a).indexOf(key));
    // An answer that changes takes what hung on it along; the pace and the courses stay.
    if (a[key] !== value) run.a = { ...Object.fromEntries(Object.entries(a).filter(([k]) => keep.includes(k) || k === 'pace')), [key]: value };
    answered(key);
    busy = false;
    if (alive) move(order(run.a)[order(run.a).indexOf(key) + 1], { from: from || el?.firstChild.getBoundingClientRect() });
  }
  /** What was typed: a choice by its name, any words where anything can be meant, else what the tutor takes them to mean. */
  async function send() {
    const text = typed.trim(), key = run.at, names = [...list.children].map((x) => x.firstChild.textContent);
    if (!text || busy) return;
    if (key === 'courses') return toggle(names.find((x) => x.toLowerCase() === text.toLowerCase()) || names[0]);
    const hit = names.find((x) => x.toLowerCase() === text.toLowerCase()) || (OPEN[key] && names.find((x) => x.toLowerCase().startsWith(text.toLowerCase())));
    if (hit || OPEN[key]) return pick(key, hit || capital(text), foot.getBoundingClientRect());
    busy = true; hint.textContent = '…';
    const meant = await setup('match', { question: QUESTION[key](), options: CHOICES[key](), text }).then((r) => r.option).catch(() => '');
    busy = false;
    if (!alive) return;
    hint.textContent = meant ? '' : 'I didn’t get that. Which one is closest?';
    if (meant) pick(key, meant, foot.getBoundingClientRect());
  }
  function box({ placeholder, more = null }) {
    const input = h('input', { type: 'text', maxlength: 160, autocomplete: 'off', enterkeyhint: 'send', placeholder, 'aria-label': 'Your answer', oninput: () => { typed = input.value; if (OPEN[run.at]) drawOptions(true); } });
    return h('div', { class: 'onb-box' }, h('form', { onsubmit: (e) => { e.preventDefault(); send(); } }, input, h('button', { class: 'icon-btn send', type: 'submit', 'aria-label': 'Send' }, icon('send'))), more);
  }
  const big = (text, onclick) => h('button', { class: 'btn primary block', onclick }, text);

  /** The options of the question we are at. `settled`: they only changed, and do not come in again. */
  function drawOptions(settled = false) {
    const key = run.at, find = typed.trim().toLowerCase();
    if (key === 'courses') return drawCourses(settled);
    if (key === 'exams') return drawExams(settled);
    if (key === 'homework') return refill([option('On paper', 0, { onclick: () => camera.click() }), option('In a file', 1, { onclick: () => file.click() }), option('I’ll type it', 2, { onclick: () => { finish(); go('/a', { replace: true }); document.querySelector('.ask textarea')?.focus(); } }), camera, file], settled);
    const names = find && OPEN[key] ? search(OPEN[key][1], find) : CHOICES[key](), now = { goal: goalText(run.a), school: SCHOOL[run.a.school]?.[0] }[key] ?? run.a[key];
    refill(names.map((text, i) => option(text, i, { cls: text === now ? 'now' : '', onclick: () => pick(key, text) })), settled);
  }

  // ── Courses: the usual ones, others by name, or read from a syllabus ──
  let usual = null; // null while they are being looked up
  function drawCourses(settled) {
    const find = typed.trim().toLowerCase(), picked = [...run.picked.keys()], names = find ? search([...new Set([...picked, ...(usual || []), ...COURSES])], find) : [...picked.filter((x) => !usual?.includes(x)), ...(usual || [])];
    refill([names.map((text, i) => option(text, i, { on: run.picked.has(text), onclick: () => toggle(text) })), usual || find ? null : [0, 1, 2, 3].map((i) => h('div', { class: 'onb-opt skeleton', style: { '--i': i } }))], settled);
    goOn.textContent = picked.length ? `Go on with ${picked.length} ${noun()}${picked.length === 1 ? '' : 's'}` : 'Choose at least one'; goOn.disabled = !picked.length;
    room.scrollTop = room.scrollHeight;
  }
  function toggle(name) {
    if (busy) return;
    const had = [...run.picked.keys()].find((x) => x.toLowerCase() === name.toLowerCase()), old = named(name);
    if (had && old && !run.made.has(old.id)) { hint.textContent = `${old.name} was there before. You can remove it on its own page.`; return; }
    if (had) run.picked.delete(had); else run.picked.set(name, {});
    if (typed) { typed = ''; foot.querySelector('input').value = ''; }
    drawCourses(true); drawLines();
  }
  const goOn = h('button', { class: 'btn primary block', onclick: async () => {
    if (busy || !run.picked.size) return;
    busy = true; goOn.disabled = true;
    const ok = await attempt(makeCourses);
    busy = false; goOn.disabled = false;
    if (ok && alive) move('exams');
  } });
  /** Reads a syllabus, a timetable or a photo of one: its courses are chosen, and their topics and exam dates come with them. */
  async function read(f) {
    if (!f || busy) return;
    let id = null;
    if (!await attempt(async () => { busy = true; id = await upload(f, { note: 'my syllabus or timetable' }); })) { busy = false; return; }
    view.dataset.at = 'reading';
    fill(asked, h('h1', { tabindex: -1 }, 'Reading it'), speak('I look for your courses, their topics and the exam dates.', 'lead'), h('div', { class: 'onb-sheet', 'aria-hidden': 'true' }, Array.from({ length: 8 }, (_, i) => h('i', { style: { '--i': i } })))); fill(foot);
    const done = await new Promise((ok) => { const look = () => { const j = jobOf(id); if (j && !['reading', 'queued'].includes(j.status)) ok(j); }; stopReading = subscribe(look); look(); });
    stopReading(); busy = false;
    if (!alive) return;
    const n = done.notes, list = done.status === 'ready' && n ? (n.courses?.length ? n.courses : [capital(done.subject || done.title || '')]).filter(Boolean) : [], coming = (n?.exams || []).filter((e) => daysTo(e.date) >= 0);
    for (const name of list) run.picked.set([...run.picked.keys()].find((x) => x.toLowerCase() === name.toLowerCase()) || name, { ...(list.length === 1 && { job: id }), exams: coming.filter((e) => (e.course ? e.course.toLowerCase() === name.toLowerCase() : list.length === 1)) });
    run.found = !list.length ? 'I couldn’t find a course in it. Try a clearer photo, or pick them here.' : `I read ${list.length === 1 ? list[0] : plural(list.length, noun())}${coming.length ? ` and ${plural(coming.length, 'exam date')}` : ''}.${list.length === 1 && done.questions.length ? ` It has ${plural(done.questions.length, 'topic')}.` : ''}`;
    show();
  }
  const chosen = (f) => (e) => { const x = e.target.files[0]; e.target.value = ''; if (x) f(x); };
  const syllabus = h('input', { type: 'file', hidden: true, accept: 'image/*,application/pdf,.txt,.md', onchange: chosen(read) });

  // ── Exams: a course and its day ──
  function drawExams(settled) {
    const mine = [...run.picked.keys()].map(named).filter(Boolean);
    refill(mine.map((c, i) => { const e = nextExam(c); return option(c.name, i, { on: Boolean(e), end: h('small', {}, e ? dayText(e.date, { day: 'numeric', month: 'long' }) : 'Add its date'), onclick: () => calendar(c) }); }), settled);
    fill(foot, big(mine.some(nextExam) ? 'That’s all of them' : 'No exams yet', () => move('pace')));
  }
  /** With only days left in this month, the next one is the likelier. */
  const likely = () => { const d = new Date(); return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7)); };
  function calendar(c, month = (nextExam(c)?.date || likely()).slice(0, 7)) {
    const exam = nextExam(c), today = localDay(), [y, m] = month.split('-').map(Number), blank = (new Date(y, m - 1, 1).getDay() + 6) % 7, days = new Date(y, m, 0).getDate(), other = (by) => localDay(new Date(y, m - 1 + by, 1)).slice(0, 7);
    const set = async (f) => { if (await attempt(f)) { show({ settled: true }); } };
    const taken = new Map(courses().flatMap((x) => (x.id === c.id ? [] : x.exams.map((e) => [e.date, colourOf(x.id)]))));
    fill(asked, speak('A rough date is fine.', 'said'), h('h1', { tabindex: -1 }, `When is ${low(c.name)}?`), h('div', { class: 'onb-cal' },
      h('header', {}, h('button', { class: 'icon-btn', 'aria-label': 'The month before', disabled: month <= today.slice(0, 7), onclick: () => calendar(c, other(-1)) }, icon('left')), h('b', {}, dayText(`${month}-01`, { month: 'long', year: 'numeric' })), h('button', { class: 'icon-btn', 'aria-label': 'The next month', onclick: () => calendar(c, other(1)) }, icon('chevron'))),
      h('div', { class: 'grid' }, ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => h('span', {}, d)), Array.from({ length: blank }, () => h('i')), Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).map((d, i) => h('button', { class: `tabular ${taken.has(d) ? `taken ${taken.get(d)}` : ''}`, disabled: d < today, 'aria-pressed': String(exam?.date === d), 'aria-current': d === today ? 'date' : null, 'aria-label': dayText(d, { weekday: 'long', day: 'numeric', month: 'long' }),
        onclick: () => set(() => (exam ? editExam(exam.id, { date: d }) : addExam(c.id, { kind: 'exam', title: '', date: d }))) }, i + 1)))));
    fill(foot, h('button', { class: 'btn quiet block', onclick: () => (exam ? set(() => removeExam(exam.id)) : show({ settled: true })) }, exam ? 'There is no exam' : 'I don’t know yet'));
  }

  // ── Homework: straight to it ──
  const sendOff = async (f) => { finish(); if (f.type.startsWith('image/')) return attempt(async () => askAgent('Help me with this homework.', null, { picture: await workPhoto(f) })); return attempt(async () => { const id = await upload(f); go(`/u/${id}`, { replace: true }); }); };
  const camera = h('input', { type: 'file', hidden: true, accept: 'image/*', capture: 'environment', onchange: chosen(sendOff) }), file = h('input', { type: 'file', hidden: true, accept: 'image/*,application/pdf,.txt,.md', onchange: chosen(sendOff) });

  // ── The ends: what the field is, the path, the plan ──
  async function drawLook() {
    fill(asked, h('div', { class: 'skeleton onb-wait' })); fill(foot);
    const x = await run.look;
    if (!alive || run.at !== 'look') return;
    if (!x) return move('path');
    fill(asked, speak(x.seen, 'seen'), h('h1', { class: 'is', tabindex: -1, style: { '--i': x.seen.split(' ').length } }, x.is));
    fill(foot, big('Show me my path', () => move('path')));
  }
  async function drawPath() {
    const loading = setTimeout(() => fill(asked, speak('I’m planning what to learn first, and what comes after it.', 'said'), h('div', { class: 'progress busy' }, h('i'))), 200);
    fill(asked); fill(foot);
    let id = null, why = '';
    try { id = await run.path; } catch (e) { why = friendly(e); }
    clearTimeout(loading);
    if (!alive || run.at !== 'path') return;
    const c = courses().find((x) => x.id === id);
    if (!c) { fill(asked, h('p', { class: 'onb-hint' }, why || 'The path could not be planned just now.')); return fill(foot, big('Try again', () => { answered('why'); drawPath(); })); }
    const name = new Map(c.covers.map((x) => [x.id, x.name])), parts = c.path.length ? c.path : [{ name: 'Your steps', ideas: c.covers.map((x) => x.id) }];
    let n = 0;
    fill(asked, parts.map((p) => h('section', { class: 'onb-steps', style: { '--i': n } }, h('h2', {}, p.name), h('ol', {}, p.ideas.filter((x) => name.has(x)).map((x) => h('li', { class: n ? null : 'now', style: { '--i': n++ } }, name.get(x)))))));
    fill(note.lastChild, `${plural(c.covers.length, 'step')}, from zero.`);
    fill(foot, big('Start step 1', () => learn({ idea: c.covers[0].id, courseId: c.id })));
    finish();
  }
  async function drawPlan() {
    const loading = setTimeout(() => fill(asked, speak('I’m laying your topics out over the days.', 'said'), h('div', { class: 'progress busy' }, h('i'))), 200);
    fill(asked); fill(foot);
    if (run.a.school === 'self' && !run.outlined) await attempt(makeCourses);
    await run.outlined; await run.saved;
    const s = await loadStudy({ force: true }).catch(() => null);
    clearTimeout(loading);
    if (!alive || run.at !== 'plan') return;
    const days = (s?.days || []).filter((d) => d.steps.length).slice(0, 4), first = days[0] && pairs(days[0].steps)[0];
    finish();
    if (!first) { fill(asked, h('p', { class: 'onb-hint' }, 'Your courses are saved. Tell your tutor what they cover, and your days are planned.')); return fill(foot, big('Go to Home', () => go('/', { replace: true }))); }
    fill(asked, h('ol', { class: 'onb-days' }, days.map((d, i) => { const steps = pairs(d.steps), c = courses().find((x) => x.id === steps[0].course);
      return h('li', { class: colourOf(c?.id), style: { '--i': i * 2 } }, h('span', {}, d.date === s.days[0].date ? 'Today' : dayText(d.date, { weekday: 'long' })), h('div', {}, h('b', {}, stepName(steps[0])), h('small', {}, [c?.name, steps.length > 1 && `and ${steps.length - 1} more`].filter(Boolean).join(', ')))); })));
    fill(foot, big(`Start with ${low(stepName(first))}`, () => runStep(first)));
  }

  /** Draws the step we are at. `from`: where on the screen the answer was; `settled`: nothing comes in anew. */
  function show({ from = null, settled = false } = {}) {
    const { at } = run, steps = order(run.a), i = steps.indexOf(at), kind = ['look', 'path', 'plan', 'exams', 'courses', 'homework'].includes(at) ? at : 'box';
    foot.classList.toggle('same', foot.dataset.kind === kind); foot.dataset.kind = kind; // the box to type in stays where it is
    typed = ''; hint.textContent = '';
    view.dataset.at = at; view.classList.toggle('still', settled);
    line.style.width = `${Math.round((100 * (i + 1)) / (run.a.goal ? steps.length : 9))}%`;
    back.style.visibility = i > 0 ? '' : 'hidden';
    leave.textContent = ['path', 'plan'].includes(at) ? 'Home' : redo ? 'Close' : 'Skip';
    drawNote(from); drawLines();
    if (at === 'look') drawLook();
    else if (at === 'path') drawPath();
    else if (at === 'plan') drawPlan();
    else {
      const words = (at === 'courses' && run.found) || said(), late = at === 'goal' ? 22 : Math.min(9, words.split(' ').length);
      asked.style.setProperty('--late', late);
      hint.textContent = { courses: 'The usual ones. Or send me your syllabus.', exams: `Tap a ${noun()} to add its date.` }[at] || '';
      fill(asked, words ? speak(words, 'said') : null, h(at === 'goal' ? 'h2' : 'h1', { class: 'onb-ask-it', tabindex: -1 }, QUESTION[at]()), hint, list);
      list.classList.remove('chosen');
      if (at === 'courses') {
        usual = null; let there = false;
        suggested().then((x) => { there = true; if (alive && run.at === 'courses') { usual = x; if (view.dataset.at === 'courses') drawCourses(false); } });
        fill(foot, box({ placeholder: OPEN.courses[0], more: h('button', { class: 'btn secondary', onclick: () => syllabus.click() }, icon('camera'), 'Syllabus') }), goOn, syllabus);
        if (!there) drawOptions(settled);
      } else { fill(foot, at === 'homework' ? null : box({ placeholder: OPEN[at]?.[0] || 'Or say it in your own words' })); drawOptions(settled); }
      if (at === 'exams' && run.a.school === 'self' && !run.outlined) attempt(makeCourses).then(() => { if (alive && run.at === 'exams') { drawExams(true); drawLines(); } });
    }
    room.scrollTop = room.scrollHeight;
    if (!settled) view.querySelector('[tabindex="-1"]')?.focus({ preventScroll: true });
  }
  async function move(to, { from = null, back: backwards = false } = {}) {
    if (!to) return;
    if (to !== 'courses') run.found = '';
    if (!calm()) { busy = true; await asked.animate([{ opacity: 1 }, { opacity: 0, transform: `translateY(${backwards ? 6 : -6}px)` }], { duration: 130, easing: 'ease-in' }).finished.catch(() => {}); busy = false; }
    if (!alive) return;
    run.at = to;
    // Each question is its own address, so the phone's back button goes one question back.
    history[backwards ? 'replaceState' : 'pushState'](null, '', `#/welcome?step=${to}`);
    show({ from });
  }

  show();
  // The tutor answers in the phone's language when the app speaks it; the student can change it later.
  const lang = (navigator.language || '').slice(0, 2);
  if (!redo && lang !== store.memory.profile.language && store.memory.choices.languages[lang]) save({ language: lang });
  return () => { alive = false; stopReading(); };
}
