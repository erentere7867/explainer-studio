// What the student told the app about themselves (app/memory.mjs): the first-run questions (#/welcome) and the page
// where all of it can be read and changed later (#/memory). Every answer is saved as it is given.
import { fill, h, icon, toast } from './dom.js';
import { go } from './main.js';
import { addCourse, addPreference, dropCourse, dropPreference, friendly, saveProfile, setCourse, store } from './store.js';

const YEARS = {
  'high-school': [[9, 'Grade 9'], [10, 'Grade 10'], [11, 'Grade 11'], [12, 'Grade 12']],
  university: [[1, '1st year'], [2, '2nd year'], [3, '3rd year'], [4, '4th year +']],
};
const SUBS = { slower: 'Every step shown', faster: 'Skip the obvious', examples: 'Then the rule', theory: 'Then examples', tr: 'Terms stay in English' };
const FIELDS = ['Mechanical engineering', 'Medicine', 'Computer science', 'Economics'];
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const day = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const profile = () => store.memory.profile;
/** Runs a change; a failure is said, and true comes back only when it worked. */
const attempt = async (f) => { try { await f(); return true; } catch (e) { const said = friendly(e); toast(said.charAt(0).toUpperCase() + said.slice(1), 4000); return false; } };

/** A choice of a few, one tap each: `items` are [value, label, sub]; tapping the chosen one again clears it when `clearable`. */
function choices(label, key, items, { clearable = false, onChange } = {}) {
  const box = h('div', { class: `opts n${items.length}`, role: 'group', 'aria-label': label });
  const draw = () => fill(box, items.map(([v, text, sub]) => h('button', { class: 'opt', type: 'button', 'aria-pressed': String(profile()[key] === v),
    onclick: async () => {
      const next = clearable && profile()[key] === v ? (key === 'year' ? null : '') : v;
      if (await attempt(() => saveProfile({ [key]: next }))) { draw(); onChange?.(); }
    } }, text, sub ? h('small', {}, sub) : null)));
  draw();
  return h('div', { class: 'group' }, h('span', { class: 'group-label' }, label), box);
}
const fromSet = (set) => Object.entries(set).map(([v, text]) => [v, text, SUBS[v]]);

function levelFields() {
  const year = h('div', {});
  const drawYear = () => fill(year, YEARS[profile().level] ? choices('Which year?', 'year', YEARS[profile().level], { clearable: true }) : null);
  drawYear();
  return [choices('Level', 'level', fromSet(store.memory.choices.levels), { clearable: true, onChange: drawYear }), year];
}
function fieldInput() {
  const input = h('input', { class: 'input', id: 'mem-major', maxlength: 80, autocomplete: 'off', placeholder: 'Mechanical engineering', value: profile().major,
    onchange: () => attempt(() => saveProfile({ major: input.value })) });
  return h('label', { class: 'field', for: 'mem-major' }, h('span', {}, profile().level === 'high-school' ? 'Track or focus' : 'Major or field'), input);
}
const teachingFields = () => [
  choices('Pace', 'pace', fromSet(store.memory.choices.paces)),
  choices('Order', 'order', fromSet(store.memory.choices.orders), { clearable: true }),
  choices('Tutor language', 'language', fromSet(store.memory.choices.languages)),
];

/** A line to type and a button: `add(text)` is tried, and the line is emptied when it worked. */
function addRow({ label, placeholder, button, max, add }) {
  const input = h('input', { class: 'input', maxlength: max, autocomplete: 'off', placeholder, 'aria-label': label });
  return h('form', { class: 'add-row', onsubmit: async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return input.focus();
    if (await attempt(() => add(input.value))) { input.value = ''; input.focus(); }
  } }, input, h('button', { class: 'btn secondary', type: 'submit' }, button));
}
const removeBtn = (what, onclick) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove ${what}`, onclick }, icon('close'));

/** The student's courses: `dates` shows each one's exam date to set, `empty` is said when there are none. */
function courseList({ dates = false, remove = true, empty, changed }) {
  const list = h('div', { class: 'rows' });
  const draw = () => fill(list, store.memory.courses.length ? store.memory.courses.map((c) => h('div', { class: `row${dates ? ' dated' : ''}` },
    h('input', { class: 'row-name', value: c.name, maxlength: 80, autocomplete: 'off', 'aria-label': `Name of ${c.name}`,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.target.blur(); } },
      onchange: async (e) => { if (!e.target.value.trim() || !(await attempt(() => setCourse(c.id, { name: e.target.value })))) e.target.value = c.name; else draw(); } }),
    dates ? h('label', { class: 'row-date' }, h('span', {}, 'Exam'), h('input', { class: 'input tabular', type: 'date', min: today(), value: c.exam, 'aria-label': `Exam date for ${c.name}`,
      onchange: async (e) => {
        if (!(await attempt(() => setCourse(c.id, { exam: e.target.value })))) e.target.value = c.exam;
        // Moved past another exam of the course: that one is next now, and is what the field shows and changes.
        else if ((store.memory.courses.find((x) => x.id === c.id)?.exam || '') !== e.target.value) draw();
      } })) : null,
    remove ? removeBtn(c.name, async () => { if (await attempt(() => dropCourse(c.id))) { draw(); changed?.(); } }) : null))
    : h('div', { class: 'row none' }, empty));
  draw();
  return { list, draw };
}
function courseAdder(draw) {
  return addRow({ label: 'Course name', placeholder: 'Course name, for example Thermodynamics', button: 'Add course', max: 80,
    add: async (name) => { await addCourse(name); draw(); } });
}

/** The courses to add, rename, date and remove: used where they are edited outside this page too. */
export function coursesEditor() { const c = courseList({ dates: true, empty: 'No courses yet.' }); return [courseAdder(c.draw), c.list]; }

// ── first run ────────────────────────────────────────────────────────────────────────────────────────────────────
const STEPS = [
  { title: 'Where are you in your studies?', lead: 'Sets how deep explanations go and which field the examples come from.',
    body: () => {
      const field = fieldInput(), input = field.querySelector('input');
      return [levelFields(), field, h('div', { class: 'tries' }, FIELDS.map((f) => h('button', { class: 'chip try', type: 'button',
        onclick: () => { input.value = f; attempt(() => saveProfile({ major: f })); } }, f)))];
    } },
  { title: 'Which courses are you taking?', lead: 'Name them the way your school does. Add an exam date if you know it.',
    body: () => { const c = courseList({ dates: true, empty: 'No courses yet. You can add them later.' }); return [courseAdder(c.draw), c.list]; } },
  { title: 'How do you like to be taught?', lead: 'You can change this at any time.', body: teachingFields },
];

export function welcomeView(root) {
  let step = 0, busy = false;
  const dots = h('span', { class: 'steps', role: 'img' });
  const main = h('div', { class: 'onb-step' }), foot = h('div', { class: 'onb-foot' });
  const finish = async () => {
    if (busy) return;
    busy = true;
    if (await attempt(() => saveProfile({ onboarded: true }))) go('/', { replace: true });
    busy = false;
  };
  // A field still being typed in saves on leaving it; the step waits for that.
  const forward = () => { document.activeElement?.blur?.(); return step === STEPS.length - 1 ? finish() : show(step + 1); };
  const show = (n) => {
    step = n;
    const s = STEPS[step], last = step === STEPS.length - 1;
    dots.setAttribute('aria-label', `Step ${step + 1} of ${STEPS.length}`);
    fill(dots, STEPS.map((_, i) => h('i', { class: i <= step ? 'on' : '' })));
    fill(main, h('h1', { tabindex: -1 }, s.title), h('p', { class: 'lead' }, s.lead), s.body());
    fill(foot, step ? h('button', { class: 'btn quiet', type: 'button', onclick: () => show(step - 1) }, 'Back') : null,
      h('button', { class: 'btn primary', type: 'button', onclick: forward }, last ? 'Start' : 'Continue', icon('chevron')));
    main.classList.remove('in');
    void main.offsetWidth; // restarts the entrance
    main.classList.add('in');
    main.closest('.scroll')?.scrollTo(0, 0);
    main.querySelector('h1').focus({ preventScroll: true });
  };
  // Enter goes on, except in a line that still has something to add and on a button, where it does that instead.
  main.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT' || e.target.type === 'date') return;
    if (e.target.closest('.add-row') && e.target.value.trim()) return;
    e.preventDefault();
    forward();
  });
  root.replaceChildren(
    h('header', { class: 'topbar onb-bar' },
      h('div', { class: 'title' }, h('div', { class: 'brand' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }), 'Explainer Studio')),
      dots, h('button', { class: 'btn quiet sm', type: 'button', onclick: finish }, 'Skip')),
    h('div', { class: 'scroll' }, h('main', { class: 'page onb' }, main)),
    foot);
  show(0);
  return null;
}

// ── the memory page ──────────────────────────────────────────────────────────────────────────────────────────────
export function memoryView(root) {
  const section = (title, note, ...body) => h('section', { class: 'mem-sec' }, h('div', { class: 'mem-head' }, h('h2', {}, title), h('p', {}, note)), h('div', { class: 'mem-body' }, body));
  const prefs = h('div', { class: 'rows' });
  const courses = courseList({ dates: true, empty: 'No courses yet.', changed: () => drawPrefs() }); // a removed course takes its own notes with it
  const drawPrefs = () => fill(prefs, store.memory.preferences.length
    ? store.memory.preferences.map((p) => h('div', { class: 'row' }, h('span', { class: 'row-note' }, p.text, p.course && store.memory.courses.find((c) => c.id === p.course) ? h('small', { class: 'row-of' }, store.memory.courses.find((c) => c.id === p.course).name) : null), removeBtn(p.text, async () => { if (await attempt(() => dropPreference(p.id))) drawPrefs(); })))
    : h('div', { class: 'row none' }, 'Nothing yet. Your tutor adds a note when you tell it something that should change how it teaches you.'));
  drawPrefs();
  const about = h('div', {});
  const drawAbout = () => fill(about, levelFields(), fieldInput());
  drawAbout();
  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back', onclick: () => go('/') }, icon('left')),
      h('div', { class: 'title' }, h('b', {}, 'What your tutor knows'))),
    h('div', { class: 'scroll' }, h('main', { class: 'page mem' },
      h('div', { class: 'hello' }, h('h1', {}, 'What your tutor knows'), h('p', {}, 'Everything here is used to teach you. Change or remove any of it; it is saved as you go.')),
      section('About you', 'Sets the depth of explanations and where examples come from.', about),
      section('Courses and exams', 'Named the way your school names them, with the exam dates you know.', courseAdder(courses.draw), courses.list),
      section('How you are taught', 'Pace and order shape every new lesson. The language is the one your tutor answers in.', teachingFields()),
      section('What it remembers', 'Notes your tutor keeps from what you told it, and your own standing requests. Remove any that is wrong.',
        addRow({ label: 'A request for your tutor', placeholder: 'Something your tutor should always do', button: 'Add', max: 200, add: async (t) => { await addPreference(t); drawPrefs(); } }), prefs),
      section('What it learned from your work', 'Weak and strong concepts come from your quizzes and reviews, not from this page.',
        h('button', { class: 'btn secondary', type: 'button', onclick: () => go('/review') }, 'Open your review', icon('chevron'))))));
  return null;
}
