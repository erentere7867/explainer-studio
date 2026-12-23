// The first run (#/welcome): what the app does, then a few short questions that end in the student's own first week.
// One thing a screen, big targets for a thumb, and every question can be passed. Each screen is its own address
// (?step=…), so the phone's back button goes one question back.
import { askBox } from './ask.js';
import { ask as askAgent } from './agent.js';
import { brand, calm, enter, fill, h, icon, plural } from './dom.js';
import { courseNamed, examSheet } from './exam-sheet.js';
import { go } from './main.js';
import { attempt, levelFields, profile, timeFields } from './memory.js';
import { canNotify, setNotifying } from './notify.js';
import { countdown, dayText, daysTo, examLabel, runStep } from './plan.js';
import { playRound } from './quiz.js';
import { upload } from './sheets.js';
import { addExam, addIdeas, apiJson, dropCourse, friendly, job as jobOf, loadMemory, loadStudy, moveJob, saveProfile, store, subscribe, titleOf } from './store.js';
import { WELCOME_BOARDS } from './welcome-boards.js';

const DEGREES = ['Medicine', 'Business', 'Economics', 'Computer science', 'Engineering', 'Psychology', 'Biology', 'Nursing', 'Maths'];
const SUBJECTS = ['Maths', 'Biology', 'Chemistry', 'Physics', 'Economics', 'Computer science', 'Statistics', 'Geography'];
const GOALS = { exam: ['clock', 'A plan that ends on exam day'], class: ['calendar', 'A little each week'], homework: ['pen', 'Step by step, when you are stuck'], learn: ['sparkle', 'Pick a topic and go'] };
const courses = () => store.memory.courses;
const TURN = 7000;
const row = (glyph, title, sub, onclick) => h('button', { class: 'onb-row', onclick }, icon(glyph), h('span', {}, h('b', {}, title), sub ? h('small', {}, sub) : null), icon('chevron'));

// ── The screens. Each returns { el, save?, stop? } and may change the foot through `foot({ next, off, run })`. ──────────

/** Draws a board the way the tutor does: each line is drawn in turn, and words and shapes come as the pen reaches them. */
function drawBoard(board) {
  if (calm()) return;
  const parts = [...board.querySelectorAll('path, text, circle, rect')], step = 2200 / parts.length;
  parts.forEach((el, i) => {
    const line = el.tagName === 'path' && !el.hasAttribute('stroke-dasharray') && el.getTotalLength(), dash = `${line} ${line}`;
    el.animate(line ? [{ strokeDasharray: dash, strokeDashoffset: line, opacity: 0 }, { opacity: 1, offset: 0.05 }, { strokeDasharray: dash, strokeDashoffset: 0, opacity: 1 }] : [{ opacity: 0 }, { opacity: 1 }],
      { duration: line ? Math.min(1400, 500 + line * 1.4) : 600, delay: 150 + i * step, easing: 'cubic-bezier(.4, 0, .3, 1)', fill: 'backwards' });
  });
}

function welcome({ foot }) {
  let i = -1;
  const board = h('div', { class: 'onb-board' }), field = h('b'), said = h('p'), dots = h('div', { class: 'onb-dots', 'aria-hidden': 'true' }, WELCOME_BOARDS.map(() => h('i')));
  const show = (n) => {
    i = n % WELCOME_BOARDS.length;
    const [name, words, drawing] = WELCOME_BOARDS[i];
    board.innerHTML = drawing;
    field.textContent = name; said.textContent = words;
    [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
    drawBoard(board);
  };
  let timer = 0;
  const wait = () => { clearTimeout(timer); if (!calm()) timer = setTimeout(turn, TURN); };
  const turn = () => {
    clearTimeout(timer);
    const parts = [field, board, said], next = () => { show(i + 1); if (!calm()) [field, said].forEach((x) => x.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600 })); wait(); };
    if (calm()) return next();
    timer = setTimeout(next, 300);
    parts.forEach((x) => x.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320 }));
  };
  show(0); wait();
  foot({ next: 'Get started' });
  return { el: h('div', { class: 'onb-hero' }, h('button', { class: 'onb-show', 'aria-label': 'Show another subject', onclick: turn }, field, board, said, dots),
    h('h1', { tabindex: -1 }, 'Whatever you’re studying, watch it click.'), h('p', { class: 'lead' }, 'Ask anything. A lesson draws itself on the board, and your tutor stays beside you.')), stop: () => clearTimeout(timer) };
}

function goal({ next }) {
  return { el: h('div', { class: 'onb-list' }, Object.entries(store.memory.choices.goals).map(([k, label]) => h('button', { class: 'onb-row', 'aria-pressed': String(profile().goal === k),
    onclick: async () => { if (await attempt(() => saveProfile({ goal: k }))) next(); } }, icon(GOALS[k][0]), h('span', {}, h('b', {}, label), h('small', {}, GOALS[k][1])), profile().goal === k ? icon('check') : null))) };
}

function studying() {
  const what = h('div', { class: 'group' });
  const draw = () => (profile().level === 'high-school' ? subjects() : degree());
  // At school each subject is a course; one that already holds something is not dropped from here.
  function subjects() {
    const has = (name) => courses().find((c) => c.name.toLowerCase() === name.toLowerCase());
    const input = h('input', { class: 'input', maxlength: 80, autocomplete: 'off', placeholder: 'Add a subject', 'aria-label': 'Add a subject' });
    const picks = h('div', { class: 'onb-picks' }), sync = () => [...picks.children].forEach((b) => b.setAttribute('aria-pressed', String(!!has(b.textContent))));
    const toggle = (name) => attempt(async () => { const c = has(name); if (!c) await courseNamed(name); else if (!c.covers.length && !c.exams.length) await dropCourse(c.id); }).then(() => (SUBJECTS.includes(name) ? sync() : draw()));
    fill(what, h('form', { class: 'add-row', onsubmit: (e) => { e.preventDefault(); if (input.value.trim() && !has(input.value.trim())) toggle(input.value); } }, input, h('button', { class: 'btn secondary', type: 'submit' }, 'Add')),
      picks);
    fill(picks, [...new Set([...SUBJECTS, ...courses().map((c) => c.name)])].map((s) => h('button', { onclick: () => toggle(s) }, s, icon('check'))));
    sync();
  }
  function degree() {
    const own = profile().level === 'self', input = h('input', { class: 'input onb-big', id: 'onb-major', maxlength: 80, autocomplete: 'off', placeholder: own ? 'Anything at all' : 'Your degree', value: profile().major, onchange: () => attempt(() => saveProfile({ major: input.value })).then(sync) });
    const picks = h('div', { class: 'onb-picks' }, DEGREES.map((d) => h('button', { onclick: () => attempt(() => saveProfile({ major: d })).then(() => { input.value = d; sync(); }) }, d, icon('check'))));
    const sync = () => [...picks.children].forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === profile().major)));
    sync();
    fill(what, h('label', { class: 'field', for: 'onb-major' }, h('span', {}, own ? 'What do you want to learn?' : 'Your degree'), input),
      picks);
  }
  draw();
  return { el: [levelFields(draw), what] };
}

function material({ foot, next, session }) {
  const el = h('div', { class: 'onb-list' });
  let screen = session.upload ? 'file' : 'pick', drawn = '';
  const pickFile = (attrs) => h('input', { type: 'file', hidden: true, ...attrs, onchange: async (e) => {
    const f = e.target.files[0];
    if (f && await attempt(async () => { session.upload = await upload(f); })) { screen = 'file'; draw(true); }
  } });
  const file = pickFile({ accept: 'image/*,application/pdf,.txt,.md' }), camera = pickFile({ accept: 'image/*', capture: 'environment' });
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
  const again = () => { session.upload = null; screen = 'pick'; draw(true); };

  function pick() {
    foot({ next: courses().some((c) => c.covers.length) ? 'Continue' : 'I don’t have one' });
    fill(el, row('file', 'Choose a file', 'A PDF, a photo or text', () => file.click()), row('camera', 'Take a photo', 'Of a syllabus or your notes', () => camera.click()), row('pen', 'Type your topics', 'Even a rough list helps', () => { screen = 'type'; draw(true); }), file, camera);
  }
  function type() {
    const name = h('input', { class: 'input', maxlength: 80, autocomplete: 'off', placeholder: 'For example Physiology', value: courses()[0]?.name || '' }), topics = h('textarea', { class: 'input', rows: 5, maxlength: 1000, placeholder: 'Cell membranes, nerve signals, muscle contraction' });
    foot({ next: 'Add topics', run: async () => {
      if (!name.value.trim() || !topics.value.trim()) return (name.value.trim() ? topics : name).focus();
      if (await attempt(async () => addIdeas((await courseNamed(name.value)).id, topics.value))) next();
    } });
    fill(el, field('Course', name), field('Topics, separated by commas', topics), h('button', { class: 'btn quiet', onclick: again }, 'Back to files'));
  }
  function read() {
    const j = jobOf(session.upload), exams = (j?.notes?.exams || []).filter((e) => daysTo(e.date) >= 0), items = j?.questions || [];
    if (!j || ['reading', 'queued'].includes(j.status)) {
      foot({ next: 'Continue', off: true });
      return fill(el, h('div', { class: 'card reading', role: 'status' }, h('b', {}, 'Reading it…'), h('p', { class: 'muted' }, 'Looking for topics and exam dates.'), h('div', { class: 'progress busy' }, h('i'))));
    }
    if (j.status === 'failed' || !items.length) {
      foot({ next: 'Go on without it' });
      return fill(el, h('div', { class: 'card reading' }, h('b', {}, 'We couldn’t read this one'), h('p', { class: 'muted' }, 'Try a clearer photo, or type your topics instead.')), h('button', { class: 'btn secondary', onclick: again }, 'Try another'));
    }
    const notes = j.kind === 'notes', name = h('input', { class: 'input', maxlength: 80, autocomplete: 'off', value: courses().length === 1 ? courses()[0].name : j.subject ? j.subject.charAt(0).toUpperCase() + j.subject.slice(1) : titleOf(j) });
    foot({ next: 'Looks right', run: async () => {
      if (!name.value.trim()) return name.focus();
      const ok = await attempt(async () => {
        const course = await courseNamed(name.value), has = new Set(course.exams.map((e) => e.date));
        await moveJob(j.id, course.id);
        for (const e of exams) if (!has.has(e.date)) await addExam(course.id, { kind: e.kind, title: e.title, date: e.date });
        await loadMemory();
      });
      if (ok) { session.found = exams.length; session.upload = null; next(); }
    } });
    fill(el, field('Course', name), h('div', { class: 'card onb-found' }, h('b', { class: 'good' }, [plural(items.length, notes ? 'topic' : 'question'), exams.length && plural(exams.length, 'exam')].filter(Boolean).join(' and '), ' found'),
      exams.map((e) => h('div', {}, icon('calendar'), h('span', {}, examLabel(e)), h('small', {}, dayText(e.date, { day: 'numeric', month: 'long' })))),
      notes ? items.slice(0, 6).map((t) => h('div', {}, icon('notes'), h('span', {}, t.title || t.teach.topic))) : null, items.length > 6 && notes ? h('small', {}, `and ${items.length - 6} more`) : null),
    h('button', { class: 'btn quiet', onclick: again }, 'Use another file'));
  }
  // Redrawn when the reading moves on, never while the student types.
  const draw = (force = false) => {
    const j = jobOf(session.upload), k = `${screen}:${j?.status}:${j?.questions?.length || 0}`;
    if (!force && k === drawn) return;
    drawn = k;
    ({ pick, type, file: read })[screen]();
  };
  draw();
  return { el, stop: subscribe(() => screen === 'file' && draw()) };
}

function exams({ foot, session }) {
  const el = h('div', { class: 'onb-list' });
  const draw = () => {
    const all = courses().flatMap((course) => course.exams.map((exam) => ({ course, exam, days: daysTo(exam.date) }))).filter((x) => x.days >= 0).sort((a, b) => a.days - b.days);
    foot({ next: all.length ? 'Continue' : 'No exams right now' });
    fill(el, session.found ? h('p', { class: 'muted' }, 'We found these in what you added.') : null, all.map(({ course, exam, days }) => h('button', { class: 'onb-row exam', 'aria-label': `Change ${examLabel(exam)}, ${course.name}`, onclick: () => examSheet({ course, exam, saved: draw }) },
      h('span', { class: 'date' }, h('b', { class: 'tabular' }, Number(exam.date.slice(8))), h('small', {}, dayText(exam.date, { month: 'short' }))), h('span', {}, h('b', {}, examLabel(exam)), h('small', {}, course.name), h('em', {}, countdown(days))), icon('pen'))),
    h('button', { class: 'btn secondary block onb-add', onclick: () => examSheet({ saved: draw }) }, icon('plus'), 'Add an exam'));
  };
  draw();
  return { el };
}

const time = () => ({ el: timeFields(), save: () => (profile().minutes ? null : saveProfile({ minutes: 60 })) });

function check({ session }) {
  const el = h('div', { class: 'review-cards' }), course = courses().find((c) => c.covers.length);
  let alive = true;
  if (!session.checked) { session.checked = true; playRound({ into: el, body: { course: course.id, count: 5 }, alive: () => alive }); }
  else el.append(h('p', { class: 'muted' }, 'You have done this one.'));
  return { el, stop: () => { alive = false; } };
}

function ready({ foot, leave }) {
  const el = h('div', { class: 'onb-list' }, h('div', { class: 'progress busy' }, h('i')));
  foot({ next: null });
  loadStudy({ force: true }).catch(() => null).then((s) => {
    const days = (s?.days || []).filter((d) => d.steps.length).slice(0, 5), first = days[0]?.steps[0];
    if (!first) {
      const open = courses()[0];
      return fill(el, askBox({ send: ({ message, ...extra }) => askAgent(message, null, extra) }).el, open ? row('calendar', `Plan ${open.name} with your tutor`, 'It asks what the course covers', () => askAgent(`Plan my days for ${open.name}`, open.id)) : null, h('button', { class: 'btn quiet', onclick: leave }, 'Look around first'));
    }
    fill(el, h('ol', { class: 'card onb-week' }, days.map((d, i) => h('li', { class: i ? null : 'now' }, h('span', {}, d.date === s.days[0].date ? 'Today' : dayText(d.date, { weekday: 'short' })), h('div', {}, h('b', {}, d.steps[0].title), h('small', {}, [d.steps.length > 1 && `and ${d.steps.length - 1} more`, `${d.minutes} min`].filter(Boolean).join(', ')))))),
      canNotify() ? reminder() : null, h('button', { class: 'btn quiet', onclick: leave }, 'Look around first'));
    foot({ next: 'Start studying', run: () => { leave(); return runStep(first); } });
  });
  return { el };
}
function reminder() {
  const at = h('input', { class: 'input', type: 'time', value: '18:00', 'aria-label': 'Reminder time' }), note = h('p', { class: 'muted small', hidden: true });
  const set = h('button', { class: 'btn secondary', onclick: async () => {
    set.disabled = true;
    const [hour, minute] = (at.value || '18:00').split(':').map(Number), when = new Date();
    when.setHours(hour, minute, 0, 0);
    let problem = null;
    try {
      problem = await setNotifying(true);
      if (!problem) await apiJson('/api/reminders', 'POST', { text: 'Time to study', at: when.getTime(), repeat: 'daily', tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
    } catch (e) { problem = friendly(e); }
    note.hidden = !problem; note.textContent = problem || '';
    if (problem) set.disabled = false; else { set.textContent = 'On'; at.disabled = true; }
  } }, 'Turn on');
  return h('div', { class: 'card onb-remind' }, icon('clock'), h('b', {}, 'Remind me at'), at, set, note);
}

const planned = () => courses().some((c) => c.covers.length);
const STEPS = [
  { key: 'welcome', make: welcome },
  { key: 'goal', title: 'What do you need most?', lead: 'You can change this later.', make: goal },
  { key: 'studying', title: 'What are you studying?', lead: 'Type anything. These are just quick picks.', make: studying },
  { key: 'material', title: 'Got a syllabus or slides?', lead: 'We’ll find your topics and exam dates, so you don’t have to type them.', make: material },
  { key: 'exams', title: 'Any exams coming up?', lead: 'Your plan counts down to them. A rough date is fine.', on: () => ['', 'exam', 'class'].includes(profile().goal), make: exams },
  { key: 'time', title: 'How much can you study?', lead: 'On a normal day. Your plan never goes over it.', make: time },
  { key: 'check', title: 'Let’s find your starting point', lead: 'A few questions. Guessing is fine.', on: planned, make: check },
  { key: 'ready', title: () => (planned() ? 'Your first week is ready' : 'You’re all set'), lead: () => (planned() ? 'It changes with you as you learn.' : 'Ask your first question, or plan a course.'), make: ready },
];

let session = null; // what this run has read and asked so far
export function welcomeView(root, params) {
  const single = params.get('at'), at = STEPS.find((s) => s.key === (single || params.get('step')) && (!s.on || s.on())) || STEPS[0];
  if (single || !session || at.key === 'welcome') session = { upload: null, found: 0, checked: false, at: 0, bar: 0 };
  let current = null, run = null, busy = false;
  const bar = h('i'), track = h('div', { class: 'progress' }, bar), logo = h('div', { class: 'title' }, brand()), main = h('div', { class: 'onb-step' }), back = h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: () => move(-1) }, icon('left')), skip = h('button', { class: 'btn quiet sm', onclick: () => (at.key === 'welcome' ? leave() : move(1)) }, at.key === 'welcome' ? 'Close' : 'Skip');
  const nextBtn = h('button', { class: 'btn primary block', onclick: press }), footer = h('div', { class: 'onb-foot' }, nextBtn);
  const shown = () => STEPS.filter((s) => !s.on || s.on());
  const leave = () => go('/', { replace: true });
  const foot = ({ next: label, off = false, run: f = null }) => { footer.hidden = !label; nextBtn.textContent = label || ''; nextBtn.disabled = off; run = f; };
  async function press() {
    if (busy) return;
    busy = true; nextBtn.disabled = true;
    document.activeElement?.blur?.(); // a field being typed in saves itself when it is left
    try { if (run) await run(); else if (await attempt(async () => { await current.save?.(); })) move(1); } finally { busy = false; nextBtn.disabled = false; }
  }
  function move(by) {
    const list = shown(), to = list[list.indexOf(at) + by];
    if (single || !to) return leave();
    go(`/welcome?step=${to.key}`, { replace: by < 0 });
  }
  async function show() {
    if (at.key === 'ready') await attempt(() => saveProfile({ onboarded: true })); // reaching the end counts, whatever is tapped there
    const list = shown(), i = list.indexOf(at), text = (x) => (typeof x === 'function' ? x() : x);
    const width = (100 * i) / (list.length - 1);
    bar.style.width = `${session.bar}%`; void bar.offsetWidth; bar.style.width = `${width}%`; // goes on from the last screen
    back.hidden = track.hidden = !i; logo.hidden = !!i; skip.hidden = at.key === 'ready' || (at.key === 'welcome' && !profile().onboarded); // whoever redoes the setup can turn back
    foot({ next: 'Continue' });
    current = at.make({ foot, next: () => move(1), leave, session });
    fill(main, at.title ? [h('h1', { tabindex: -1 }, text(at.title)), h('p', { class: 'lead' }, text(at.lead))] : null, current.el);
    enter(main, i < session.at ? 'in-back' : 'in');
    Object.assign(session, { at: i, bar: width });
    main.closest('.scroll')?.scrollTo(0, 0);
    main.querySelector('h1').focus({ preventScroll: true });
  }
  root.replaceChildren(h('header', { class: 'topbar onb-bar' }, back, logo, track, skip), h('div', { class: 'scroll' }, h('main', { class: 'page onb' }, main)), footer);
  // The tutor answers in the phone's language when the app speaks it; the student can change it later.
  const lang = (navigator.language || '').slice(0, 2);
  if (!profile().onboarded && lang !== profile().language && store.memory.choices.languages[lang]) saveProfile({ language: lang }).catch(() => {});
  show();
  return () => current?.stop?.();
}
