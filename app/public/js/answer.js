// Verified answer card beside a question lesson, plus shared two-try $0 diagnostic state.
// Stays folded on try 1 wrong (showing a $0 slip diagnosis + trap hint without spoiling) and expands
// on try 2, correct, or Reveal. Syncs between the tutor sidebar and the pause action bar.
import { h, icon, rich } from './dom.js';
import { judgeDetail } from './judge.js';

const show = (v) => {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a && (a >= 1e6 || a < 1e-3)) { const [m, e] = v.toExponential(3).split('e'); return `${+m} × 10^${Number(e)}`; }
  return String(+v.toPrecision(4));
};

export const canCheckAnswer = (solved) => Boolean(solved && (solved.option || Number.isFinite(solved.value)));

export const answerKey = (solved) => (solved ? JSON.stringify([solved.option ?? null, solved.value ?? null, solved.unit || '', solved.idea || '', solved.trap || '']) : '');

export function diagHint(why, solved) {
  switch (why) {
    case 'unit': return solved?.unit ? `Right number — check the unit (${solved.unit}).` : 'Right number — check the unit.';
    case 'sign': return 'Sign is flipped — check positive versus negative.';
    case 'reciprocal': return 'That looks inverted — check which quantity goes on top.';
    case 'percent': return 'Off by a factor of 100 — check percent versus decimal.';
    case 'power of ten': return 'Off by a power of ten — check decimals or prefixes.';
    case 'intermediate': return 'That looks like an intermediate step — finish the final step.';
    default: return 'Not quite yet — check your setup and try once more.';
  }
}

const MAX_STATES = 24;
const EMPTY = { tries: 0, open: false, verdict: null, diag: null, lastTyped: '' };
const states = new Map();
const listeners = new Set();

function readState(key) {
  return (key && states.get(key)) || { ...EMPTY };
}

function writeState(key, next) {
  if (!key) return next;
  if (!states.has(key) && states.size >= MAX_STATES) states.delete(states.keys().next().value);
  states.set(key, next);
  for (const fn of listeners) fn(key, next);
  return next;
}

export const getAnswerState = (solved) => readState(answerKey(solved));

export function onAnswerChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Checks a student's reply at $0, advancing the two-try state; returns null when unreadable. */
export function submitAnswer(solved, typed) {
  if (!canCheckAnswer(solved)) return null;
  const text = String(typed ?? '').trim();
  const d = judgeDetail(text, solved);
  if (!d) return null;
  const key = answerKey(solved), prev = readState(key);
  const tries = prev.tries + 1;
  const open = d.correct || tries >= 2 || prev.open;
  return writeState(key, { tries, open, verdict: d.correct, diag: d, lastTyped: text });
}

export function revealAnswer(solved) {
  if (!canCheckAnswer(solved)) return null;
  const key = answerKey(solved), prev = readState(key);
  return writeState(key, { ...prev, open: true });
}

export function answerCard({ onPractice } = {}) {
  let solved = null, key = '', mounted = false;
  const el = h('section', { class: 'answer-card', hidden: true, 'aria-label': 'Verified answer' });
  const practice = () => (onPractice ? onPractice() : el.dispatchEvent(new CustomEvent('es:practice', { bubbles: true })));

  const unsub = onAnswerChange((k) => {
    if (mounted && !el.isConnected) { unsub(); return; }
    if (k === key) draw();
  });

  const draw = () => {
    if (el.isConnected) mounted = true;
    if (!canCheckAnswer(solved)) { el.hidden = true; return; }
    el.hidden = false;
    const st = readState(key);
    const result = [solved.option && `Option ${solved.option}`, Number.isFinite(solved.value) && `${show(solved.value)}${solved.unit ? ` ${solved.unit}` : ''}`].filter(Boolean).join(' · ');
    const head = h('div', { class: 'answer-head' }, h('span', { class: 'answer-badge' }, icon('check'), 'Checked by code'), h('b', {}, 'Answer'));

    if (!st.open) {
      const input = h('input', {
        class: 'input',
        value: st.lastTyped,
        placeholder: solved.option ? 'Letter or value' : 'Your value',
        'aria-label': 'Your answer',
        onkeydown: (e) => { if (e.key === 'Enter') check(); },
      });
      const check = () => {
        const next = submitAnswer(solved, input.value);
        if (!next) { input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
        if (!next.open) requestAnimationFrame(() => el.querySelector('input')?.focus());
      };
      const tryWrong = st.tries === 1 && st.verdict === false;
      el.replaceChildren(...[
        head,
        tryWrong
          ? h('p', { class: 'answer-diag', role: 'status' }, icon('close'), h('span', {}, diagHint(st.diag?.why, solved)))
          : h('p', { class: 'muted small' }, 'Try it first: type your answer to check it, or reveal it.'),
        tryWrong && solved.trap
          ? h('p', { class: 'answer-trap' }, h('b', {}, 'Watch out: '), rich(solved.trap))
          : null,
        h('div', { class: 'answer-try' }, input, h('button', { class: 'btn soft sm', onclick: check }, tryWrong ? 'Try again' : 'Check')),
        h('div', { class: 'answer-actions' },
          tryWrong ? h('span', { class: 'muted small' }, '1 try left before revealing') : null,
          h('button', { class: 'btn quiet sm answer-reveal', onclick: () => revealAnswer(solved) }, 'Reveal the answer')),
      ].filter(Boolean));
      return;
    }

    const parts = [
      head,
      st.verdict === true
        ? h('p', { class: 'answer-verdict good' }, icon('check'), 'Right. The lesson shows why it works.')
        : st.verdict === false
          ? h('p', { class: 'answer-verdict bad' }, icon('close'), st.diag?.why ? `Not quite — ${diagHint(st.diag.why, solved).replace(/\.$/, '')}.` : 'Not quite. Watch the steps below, then try a similar one.')
          : null,
      h('p', { class: 'answer-result' }, result),
    ];
    if (solved.idea) parts.push(h('p', { class: 'answer-idea' }, rich(solved.idea)));
    if (solved.steps?.length) parts.push(h('ol', { class: 'answer-steps' }, ...solved.steps.map((s) => h('li', {}, rich(s)))));
    if (solved.trap) parts.push(h('p', { class: 'answer-trap' }, h('b', {}, 'Watch out: '), rich(solved.trap)));
    parts.push(h('div', { class: 'answer-foot' },
      h('button', { class: 'btn soft sm', onclick: practice }, icon('quiz'), 'Practice a similar one')));
    el.replaceChildren(...parts.filter(Boolean));
  };

  return {
    el,
    set(next) {
      const nextKey = answerKey(next);
      if (nextKey === key && (next || null) === (solved || null)) return;
      if (nextKey === key && JSON.stringify(next || null) === JSON.stringify(solved)) return;
      solved = next ? JSON.parse(JSON.stringify(next)) : null;
      key = nextKey;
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
