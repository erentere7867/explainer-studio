// The verified answer card beside a question lesson. It appears the moment the solver's code has the answer, stays
// folded until the student has had a go ("Try it first"), checks a typed answer against the computed value for free,
// and then shows the key idea, the steps and the usual trap.
import { h, icon, rich } from './dom.js';
import { judge } from './judge.js';

const show = (v) => {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a && (a >= 1e6 || a < 1e-3)) { const [m, e] = v.toExponential(3).split('e'); return `${+m} × 10^${Number(e)}`; }
  return String(+v.toPrecision(4));
};

export function answerCard() {
  let solved = null, open = false, verdict = null;
  const el = h('section', { class: 'answer-card', hidden: true, 'aria-label': 'Verified answer' });
  const draw = () => {
    if (!solved || (!solved.option && !Number.isFinite(solved.value))) { el.hidden = true; return; }
    el.hidden = false;
    const result = [solved.option && `Option ${solved.option}`, Number.isFinite(solved.value) && `${show(solved.value)}${solved.unit ? ` ${solved.unit}` : ''}`].filter(Boolean).join(' · ');
    const input = h('input', { class: 'input', placeholder: solved.option ? 'Letter or value' : 'Your value', 'aria-label': 'Your answer',
      onkeydown: (e) => { if (e.key === 'Enter') check(); } });
    const check = () => {
      const r = judge(input.value, solved);
      if (r === null) { input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
      verdict = r; open = true; draw();
    };
    const head = h('div', { class: 'answer-head' }, h('span', { class: 'answer-badge' }, icon('check'), 'Checked by code'), h('b', {}, 'Answer'));
    if (!open) {
      el.replaceChildren(head,
        h('p', { class: 'muted small' }, 'Try it first: type your answer to check it, or reveal it.'),
        h('div', { class: 'answer-try' }, input, h('button', { class: 'btn soft sm', onclick: check }, 'Check')),
        h('button', { class: 'btn quiet sm answer-reveal', onclick: () => { open = true; draw(); } }, 'Reveal the answer'));
      return;
    }
    const parts = [head,
      verdict === true ? h('p', { class: 'answer-verdict good' }, icon('check'), 'Right. The lesson shows why it works.')
        : verdict === false ? h('p', { class: 'answer-verdict bad' }, icon('close'), 'Not quite. Watch the steps below, then try a similar one.') : null,
      h('p', { class: 'answer-result' }, result)];
    if (solved.idea) parts.push(h('p', { class: 'answer-idea' }, rich(solved.idea)));
    if (solved.steps?.length) parts.push(h('ol', { class: 'answer-steps' }, ...solved.steps.map((s) => h('li', {}, rich(s)))));
    if (solved.trap) parts.push(h('p', { class: 'answer-trap' }, h('b', {}, 'Watch out: '), rich(solved.trap)));
    el.replaceChildren(...parts.filter(Boolean));
  };
  return {
    el,
    set(next) {
      const key = JSON.stringify(next || null);
      if (key === JSON.stringify(solved)) return;
      solved = next ? JSON.parse(key) : null;
      draw();
    },
  };
}

/** What a topic lesson sets out to do: its goal, and what to learn after it. */
export function goalCard() {
  let design = null;
  const el = h('section', { class: 'answer-card goal-card', hidden: true, 'aria-label': 'This lesson' });
  return {
    el,
    set(next) {
      const key = JSON.stringify(next || null);
      if (key === JSON.stringify(design)) return;
      design = next ? JSON.parse(key) : null;
      if (!design?.goal) { el.hidden = true; return; }
      el.hidden = false;
      el.replaceChildren(h('div', { class: 'answer-head' }, h('b', {}, 'This lesson')),
        h('p', { class: 'answer-idea' }, rich(design.goal)),
        design.next ? h('p', { class: 'muted small' }, h('b', {}, 'Next: '), rich(design.next)) : null);
    },
  };
}
