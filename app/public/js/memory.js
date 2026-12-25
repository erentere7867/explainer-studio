// What the tutor knows about the student (#/memory), and the fields the first run shares with it.
import { country } from './catalog.js';
import { fill, h, icon, localDay, toast } from './dom.js';
import { go } from './main.js';
import { topBar } from './top.js';
import { addCourse, addPreference, dropCourse, dropPreference, friendly, saveProfile, setCourse, store } from './store.js';

const YEARS = {
  'high-school': country().years.map(([name, n]) => [n, name]),
  university: [[1, '1st year'], [2, '2nd year'], [3, '3rd year'], [4, '4th year +']],
};
const SUBS = { tr: 'Terms stay in English' };
export const profile = () => store.memory.profile;
export const attempt = async (f) => { try { await f(); return true; } catch (e) { const s = friendly(e); toast(s.charAt(0).toUpperCase() + s.slice(1), 4000); return false; } };

function choices(label, key, items, { clearable = false, onChange } = {}) {
  const box = h('div', { class: `opts n${items.length}`, role: 'group', 'aria-label': label });
  const draw = () => items.forEach(([v], i) => box.children[i].setAttribute('aria-pressed', String(profile()[key] === v)));
  fill(box, items.map(([v, text, sub]) => h('button', { class: 'opt', onclick: async () => {
    const next = clearable && profile()[key] === v ? (key === 'year' ? null : '') : v;
    if (await attempt(() => saveProfile({ [key]: next }))) { draw(); onChange?.(); }
  } }, text, sub ? h('small', {}, sub) : null)));
  draw();
  return h('div', { class: 'group' }, h('span', { class: 'group-label' }, label), box);
}
const fromSet = (set) => Object.entries(set).map(([v, text]) => [v, text, SUBS[v]]);

export function levelFields(changed = () => {}) {
  const year = h('div');
  const drawYear = () => fill(year, YEARS[profile().level] ? choices('Which year?', 'year', YEARS[profile().level], { clearable: true }) : null);
  drawYear();
  return [choices('Level', 'level', fromSet(store.memory.choices.levels), { clearable: true, onChange: () => { drawYear(); changed(); } }), year];
}

const TIMES = [[30, '30 min', 'Light'], [60, '1 hour', 'Steady'], [120, '2 hours', 'Serious'], [180, '3 hours', 'Exam season']];
/** How long a day, and which days. */
export function timeFields() {
  const days = h('div', { class: 'day-picks', role: 'group', 'aria-label': 'Study days' });
  const week = [1, 2, 3, 4, 5, 6, 0], off = (d) => profile().rest.includes(d), draw = () => week.forEach((d, i) => days.children[i].setAttribute('aria-pressed', String(!off(d))));
  fill(days, week.map((d) => {
    const date = new Date(2024, 0, 7 + d);
    return h('button', { 'aria-label': date.toLocaleDateString(undefined, { weekday: 'long' }), onclick: async () => {
      if (await attempt(() => saveProfile({ rest: off(d) ? profile().rest.filter((x) => x !== d) : [...profile().rest, d] }))) draw();
    } }, date.toLocaleDateString(undefined, { weekday: 'narrow' }));
  }));
  draw();
  return [choices('Time a day', 'minutes', TIMES), h('div', { class: 'group' }, h('span', { class: 'group-label' }, 'Which days?'), days)];
}

function fieldInput() {
  const input = h('input', { class: 'input', id: 'mem-major', maxlength: 80, autocomplete: 'off', placeholder: 'For example Medicine', value: profile().major, onchange: () => attempt(() => saveProfile({ major: input.value })) });
  return h('label', { class: 'field', for: 'mem-major' }, h('span', {}, profile().level === 'high-school' ? 'Track or focus' : 'Major or field'), input);
}

const languageField = () => choices('Your tutor answers in', 'language', fromSet(store.memory.choices.languages));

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
  const list = h('div', { class: 'list' });
  const draw = () => fill(list, store.memory.courses.length ? store.memory.courses.map((c) => h('div', { class: `row${dates ? ' dated' : ''}` },
    h('input', { class: 'row-name', value: c.name, maxlength: 80, autocomplete: 'off', 'aria-label': `Name of ${c.name}`,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.target.blur(); } },
      onchange: async (e) => { if (!e.target.value.trim() || !(await attempt(() => setCourse(c.id, { name: e.target.value })))) e.target.value = c.name; else draw(); } }),
    dates ? h('label', { class: 'row-date' }, h('span', {}, 'Exam'), h('input', { class: 'input tabular', type: 'date', min: localDay(), value: c.exam, 'aria-label': `Exam date for ${c.name}`,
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

export function memoryView(root) {
  const section = (title, note, ...body) => h('section', { class: 'mem-sec' }, h('div', { class: 'mem-head' }, h('h2', {}, title), h('p', {}, note)), h('div', { class: 'mem-body' }, body));
  const prefs = h('div', { class: 'list' }), courses = courseList({ dates: true, empty: 'No courses yet.', changed: () => drawPrefs() });
  const drawPrefs = () => fill(prefs, store.memory.preferences.length
    ? store.memory.preferences.map((p) => {
      const course = p.course && store.memory.courses.find((c) => c.id === p.course);
      return h('div', { class: 'row' }, h('span', { class: 'row-note' }, p.text, course ? h('small', { class: 'row-of' }, course.name) : null), removeBtn(p.text, async () => { if (await attempt(() => dropPreference(p.id))) drawPrefs(); }));
    })
    : h('div', { class: 'row none' }, 'Nothing yet. Your tutor adds a note when you tell it something that should change how it teaches you.'));
  drawPrefs();
  const about = h('div', {}, levelFields(), fieldInput());
  root.replaceChildren(
    topBar({ title: 'What your tutor knows', large: true, back: { to: '/', label: 'Home' } }),
    h('div', { class: 'scroll' }, h('main', { class: 'page wide mem' },
      h('header', {}, h('h1', {}, 'What your tutor knows'), h('p', { class: 'page-lead' }, 'Everything here is used to teach you. Change or remove any of it; it is saved as you go.')),
      section('About you', 'Sets the depth of explanations and where examples come from.', about),
      section('Your goal', 'Your tutor keeps it in mind.', choices('Goal', 'goal', fromSet(store.memory.choices.goals), { clearable: true })),
      section('Study time', 'Your days are planned to fit it.', timeFields()),
      section('Courses and exams', 'Use the names your school uses.', courseAdder(courses.draw), courses.list),
      section('Language', 'What your tutor and practice speak. Lessons are narrated in English.', languageField()),
      section('What it remembers', 'Notes from your conversation, and anything you want it to always keep in mind. Remove what is wrong.',
        addRow({ label: 'A request for your tutor', placeholder: 'Something your tutor should always do', button: 'Add', max: 200, add: async (t) => { await addPreference(t); drawPrefs(); } }), prefs),
      section('What it learned from your work', 'What you know and the slips you make come from your answers, lessons and checked work.',
        h('button', { class: 'btn secondary', onclick: () => go('/practice') }, 'See what you know')))));
  return null;
}
