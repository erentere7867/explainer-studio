// First-run onboarding (#/welcome) and student memory editor (#/memory).
import { fill, h, icon, toast } from './dom.js';
import { go } from './main.js';
import { topBar } from './top.js';
import { askBox } from './ask.js';
import { addCourse, addPreference, dropCourse, dropPreference, friendly, saveName, saveProfile, setCourse, store } from './store.js';

const YEARS = {
  'high-school': [[9, 'Grade 9'], [10, 'Grade 10'], [11, 'Grade 11'], [12, 'Grade 12']],
  university: [[1, '1st year'], [2, '2nd year'], [3, '3rd year'], [4, '4th year +']],
};
const SUBS = { slower: 'Every step shown', faster: 'Skip the obvious', examples: 'Then the rule', theory: 'Then examples', tr: 'Terms stay in English' };
const FIELDS = ['Mechanical engineering', 'Medicine', 'Computer science', 'Economics'];
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const profile = () => store.memory.profile;
const attempt = async (f) => { try { await f(); return true; } catch (e) { const s = friendly(e); toast(s.charAt(0).toUpperCase() + s.slice(1), 4000); return false; } };

function choices(label, key, items, { clearable = false, onChange } = {}) {
  const box = h('div', { class: `opts n${items.length}`, role: 'group', 'aria-label': label });
  const draw = () => fill(box, items.map(([v, text, sub]) => h('button', { class: 'opt', 'aria-pressed': String(profile()[key] === v), onclick: async () => {
    const next = clearable && profile()[key] === v ? (key === 'year' ? null : '') : v;
    if (await attempt(() => saveProfile({ [key]: next }))) { draw(); onChange?.(); }
  } }, text, sub ? h('small', {}, sub) : null)));
  draw();
  return h('div', { class: 'group' }, h('span', { class: 'group-label' }, label), box);
}
const fromSet = (set) => Object.entries(set).map(([v, text]) => [v, text, SUBS[v]]);

function levelFields() {
  const year = h('div');
  const drawYear = () => fill(year, YEARS[profile().level] ? choices('Which year?', 'year', YEARS[profile().level], { clearable: true }) : null);
  drawYear();
  return [choices('Level', 'level', fromSet(store.memory.choices.levels), { clearable: true, onChange: drawYear }), year];
}

function fieldInput() {
  const input = h('input', { class: 'input', id: 'mem-major', maxlength: 80, autocomplete: 'off', placeholder: 'Mechanical engineering', value: profile().major, onchange: () => attempt(() => saveProfile({ major: input.value })) });
  return h('label', { class: 'field', for: 'mem-major' }, h('span', {}, profile().level === 'high-school' ? 'Track or focus' : 'Major or field'), input);
}

const teachingFields = () => [
  choices('Pace', 'pace', fromSet(store.memory.choices.paces)),
  choices('Order', 'order', fromSet(store.memory.choices.orders), { clearable: true }),
  choices('Tutor language', 'language', fromSet(store.memory.choices.languages)),
];

function addRow({ label, placeholder, button, max, add }) {
  const input = h('input', { class: 'input', maxlength: max, autocomplete: 'off', placeholder, 'aria-label': label });
  return h('form', { class: 'add-row', onsubmit: async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return input.focus();
    if (await attempt(() => add(input.value))) { input.value = ''; input.focus(); }
  } }, input, h('button', { class: 'btn secondary', type: 'submit' }, button));
}
const removeBtn = (what, onclick) => h('button', { class: 'icon-btn', 'aria-label': `Remove ${what}`, onclick }, icon('close'));

function courseList({ dates = false, empty, changed }) {
  const list = h('div', { class: 'rows' });
  const draw = () => fill(list, store.memory.courses.length ? store.memory.courses.map((c) => h('div', { class: `row${dates ? ' dated' : ''}` },
    h('input', { class: 'row-name', value: c.name, maxlength: 80, autocomplete: 'off', 'aria-label': `Name of ${c.name}`,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.target.blur(); } },
      onchange: async (e) => { if (!e.target.value.trim() || !(await attempt(() => setCourse(c.id, { name: e.target.value })))) e.target.value = c.name; else draw(); } }),
    dates ? h('label', { class: 'row-date' }, h('span', {}, 'Exam'), h('input', { class: 'input tabular', type: 'date', min: today(), value: c.exam, 'aria-label': `Exam date for ${c.name}`,
      onchange: async (e) => {
        if (!(await attempt(() => setCourse(c.id, { exam: e.target.value })))) e.target.value = c.exam;
        else if ((store.memory.courses.find((x) => x.id === c.id)?.exam || '') !== e.target.value) draw();
      } })) : null,
    removeBtn(c.name, async () => { if (await attempt(() => dropCourse(c.id))) { draw(); changed?.(); } }))) : h('div', { class: 'row none' }, empty));
  draw();
  return { list, draw };
}
const courseAdder = (draw) => addRow({ label: 'Course name', placeholder: 'Course name, for example Thermodynamics', button: 'Add course', max: 80, add: async (name) => { await addCourse(name); draw(); } });
export function coursesEditor() { const c = courseList({ dates: true, empty: 'No courses yet.' }); return [courseAdder(c.draw), c.list]; }

// First run: one short question per screen, big targets for a thumb, nothing that cannot be skipped, and it ends on the
// student's first question so the app shows what it does inside the first minute. Teaching style is left at its defaults
// (the tutor language follows the phone); it lives on the memory page.
const STEPS = [
  { key: 'name', title: 'What should your tutor call you?', lead: 'Just a first name is fine.', body: (next) => {
    const input = h('input', { class: 'input onb-big', id: 'onb-name', maxlength: 60, autocomplete: 'given-name', autocapitalize: 'words', enterkeyhint: 'next',
      value: store.account?.user?.name || '', placeholder: 'Your name' });
    input.setAttribute('aria-label', 'Your name');
    return { el: input,
      save: () => (input.value.trim() && input.value.trim() !== store.account?.user?.name ? saveName(input.value.trim()) : null), focus: input, next };
  } },
  { key: 'level', title: 'Where are you studying?', lead: 'So explanations go to the right depth.', body: (next) => ({
    el: h('div', { class: 'onb-cards' }, Object.entries(store.memory.choices.levels).map(([v, text]) => h('button', { class: 'opt onb-card', 'aria-pressed': String(profile().level === v),
      onclick: async () => { if (await attempt(() => saveProfile({ level: v, year: null }))) next(); } }, text))),
  }) },
  { key: 'field', title: 'What are you studying?', lead: 'Examples come from your field.', skip: () => profile().level === 'self', body: () => {
    const field = fieldInput(), input = field.querySelector('input');
    return { el: [YEARS[profile().level] ? choices('Year', 'year', YEARS[profile().level], { clearable: true }) : null, field,
      h('div', { class: 'tries' }, FIELDS.map((f) => h('button', { class: 'chip try', onclick: () => { input.value = f; attempt(() => saveProfile({ major: f })); } }, f)))],
      save: () => (input.value !== profile().major ? saveProfile({ major: input.value }) : null) };
  } },
  { key: 'courses', title: 'Any courses with exams coming up?', lead: 'Add them now or later. An exam date lets your tutor plan the weeks before it.', body: () => {
    const c = courseList({ dates: true, empty: 'None yet.' }); return { el: [courseAdder(c.draw), c.list] };
  } },
  { key: 'ask', title: 'Ask your first question', lead: 'Paste a problem, name a topic, or take a photo of your homework.', last: true, body: () => ({
    el: [askBox({ placeholder: 'For example: why does ice float on water?' }), h('button', { class: 'btn quiet onb-later', onclick: () => go('/', { replace: true }) }, 'Look around first')],
  }) },
];

export function welcomeView(root) {
  let step = 0, busy = false, current = null;
  const dots = h('span', { class: 'steps', role: 'img' }), main = h('div', { class: 'onb-step' }), foot = h('div', { class: 'onb-foot' });
  const visible = () => STEPS.filter((s) => !s.skip?.());
  const done = () => attempt(() => saveProfile({ onboarded: true }));
  const forward = async () => {
    if (busy) return;
    busy = true; document.activeElement?.blur?.();
    const ok = await attempt(async () => { await current?.save?.(); });
    busy = false;
    if (ok) show(step + 1);
  };
  const show = async (n) => {
    const steps = visible();
    step = Math.max(0, Math.min(n, steps.length - 1));
    const s = steps[step];
    if (s.last) await done(); // reaching the end counts, so a first question or "Look around first" both land on home
    dots.setAttribute('aria-label', `Step ${step + 1} of ${steps.length}`);
    fill(dots, steps.map((_, i) => h('i', { class: i <= step ? 'on' : '' })));
    current = s.body(forward);
    fill(main, h('h1', { tabindex: -1 }, s.title), h('p', { class: 'lead' }, s.lead), current.el);
    fill(foot, step ? h('button', { class: 'btn quiet', onclick: () => show(step - 1) }, 'Back') : h('span'),
      s.last || s.key === 'level' ? null : h('button', { class: 'btn primary', onclick: forward }, 'Continue', icon('chevron')));
    foot.hidden = s.last;
    main.classList.remove('in'); void main.offsetWidth; main.classList.add('in');
    main.closest('.scroll')?.scrollTo(0, 0);
    (current.focus || main.querySelector('h1')).focus({ preventScroll: true });
  };
  main.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT' || e.target.type === 'date') return;
    if (e.target.closest('.add-row') && e.target.value.trim()) return;
    e.preventDefault(); forward();
  });
  const skipAll = async () => { if (await done()) go('/', { replace: true }); };
  root.replaceChildren(
    h('header', { class: 'topbar onb-bar' }, h('div', { class: 'title' }, h('div', { class: 'brand' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }), 'Explainer Studio')), dots, h('button', { class: 'btn quiet sm', onclick: skipAll }, 'Skip')),
    h('div', { class: 'scroll' }, h('main', { class: 'page onb' }, main)), foot);
  // The tutor answers in the phone's language when the app speaks it; the student can change it later.
  const lang = (navigator.language || '').slice(0, 2);
  if (!profile().onboarded && lang !== profile().language && store.memory.choices.languages[lang]) saveProfile({ language: lang }).catch(() => {});
  show(0);
  return null;
}

export function memoryView(root) {
  const section = (title, note, ...body) => h('section', { class: 'mem-sec' }, h('div', { class: 'mem-head' }, h('h2', {}, title), h('p', {}, note)), h('div', { class: 'mem-body' }, body));
  const prefs = h('div', { class: 'rows' }), courses = courseList({ dates: true, empty: 'No courses yet.', changed: () => drawPrefs() });
  const drawPrefs = () => fill(prefs, store.memory.preferences.length
    ? store.memory.preferences.map((p) => {
      const course = p.course && store.memory.courses.find((c) => c.id === p.course);
      return h('div', { class: 'row' }, h('span', { class: 'row-note' }, p.text, course ? h('small', { class: 'row-of' }, course.name) : null), removeBtn(p.text, async () => { if (await attempt(() => dropPreference(p.id))) drawPrefs(); }));
    })
    : h('div', { class: 'row none' }, 'Nothing yet. Your tutor adds a note when you tell it something that should change how it teaches you.'));
  drawPrefs();
  const about = h('div', {}, levelFields(), fieldInput());
  root.replaceChildren(
    topBar({ title: 'What your tutor knows', back: { to: '/', label: 'Home' } }).bar,
    h('div', { class: 'scroll' }, h('main', { class: 'page mem' },
      h('div', { class: 'hello' }, h('h1', {}, 'What your tutor knows'), h('p', {}, 'Everything here is used to teach you. Change or remove any of it; it is saved as you go.')),
      section('About you', 'Sets the depth of explanations and where examples come from.', about),
      section('Courses and exams', 'Named the way your school names them, with the exam dates you know.', courseAdder(courses.draw), courses.list),
      section('How you are taught', 'Pace and order shape every new lesson. The language is the one your tutor answers in.', teachingFields()),
      section('What it remembers', 'Notes your tutor keeps from what you told it, and your own standing requests. Remove any that is wrong.',
        addRow({ label: 'A request for your tutor', placeholder: 'Something your tutor should always do', button: 'Add', max: 200, add: async (t) => { await addPreference(t); drawPrefs(); } }), prefs),
      section('What it learned from your work', 'Weak and strong concepts come from your quizzes and reviews, not from this page.',
        h('button', { class: 'btn secondary', onclick: () => go('/review') }, 'Open your review', icon('chevron'))))));
  return null;
}
