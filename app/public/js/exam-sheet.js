// Adding or changing an exam: what kind, which course, when. Used by the first run and by a course's page.
import { fill, h, localDay } from './dom.js';
import { attempt } from './memory.js';
import { confirmSheet, sheet } from './sheets.js';
import { addCourse, addExam, editExam, removeExam, store } from './store.js';

/** The course with this name: the student's own when there is one, else a new one. */
export const courseNamed = async (name) => store.memory.courses.find((c) => c.name.toLowerCase() === name.trim().toLowerCase()) || addCourse(name.trim());

/** `course` fixes which course it is for; without one the student names it. `exam` is the one to change. */
export function examSheet({ course = null, exam = null, saved = () => {} } = {}) {
  let kind = exam?.kind || 'midterm';
  const kinds = h('div', { class: 'opts n4 kinds', role: 'group', 'aria-label': 'Kind' });
  const draw = () => fill(kinds, ['quiz', 'midterm', 'final', 'exam'].map((k) => h('button', { class: 'opt', 'aria-pressed': String(k === kind), onclick: () => { kind = k; draw(); } }, k === 'exam' ? 'Other' : store.memory.choices.kinds[k])));
  draw();
  const input = (attrs) => h('input', { class: 'input', autocomplete: 'off', ...attrs }), field = (label, el) => h('label', { class: 'field' }, h('span', {}, label), el);
  const known = h('datalist', { id: 'exam-courses' }, store.memory.courses.map((c) => h('option', { value: c.name })));
  const name = input({ maxlength: 80, placeholder: 'For example Biochemistry', list: 'exam-courses', value: store.memory.courses.length === 1 ? store.memory.courses[0].name : '' });
  const date = input({ type: 'date', min: localDay(), value: exam?.date || '' }), title = input({ maxlength: 60, placeholder: 'Only if it has one', value: exam?.title || '' });
  const save = async () => {
    if (!course && !name.value.trim()) return name.focus();
    if (!date.value) return date.focus();
    const fields = { kind, title: title.value.trim(), date: date.value };
    if (await attempt(async () => (exam ? editExam(exam.id, fields) : addExam((course || await courseNamed(name.value)).id, fields)))) { close(); saved(); }
  };
  const remove = () => { close(); confirmSheet({ title: 'Remove this exam?', message: 'Your plan stops counting down to it.', onConfirm: async () => { await removeExam(exam.id); saved(); } }); };
  const close = sheet({ title: exam ? 'Change exam' : 'Add an exam', body: [kinds, course ? null : field('Course', h('div', {}, name, known)), field('Date', date), field('Name', title)],
    foot: [exam ? h('button', { class: 'btn quiet', onclick: remove }, 'Remove') : null, h('button', { class: 'btn primary', onclick: save }, exam ? 'Save' : 'Add exam')] });
}
