// Quiz cards shared by the tutor panel and daily review: server-checked answers, progressive hints, named computed mistakes, and $0 twins.
import { fill, h, icon, scribble } from './dom.js';
import { inlineReply, renderReply } from './reply.js';
import { friendly } from './store.js';

const L = 'ABCDEFGH';
const HINTS = {
  unit: 'The number is right: check the unit.',
  'power of ten': 'Right digits, wrong power of ten: check a unit conversion.',
  sign: 'Right size, wrong sign: check the direction or whether it is negative.',
  reciprocal: 'That is the reciprocal (1 ÷ answer): check which quantity goes on top.',
  percent: 'Off by a factor of 100: check percent vs decimal.',
  intermediate: (fact) => `You stopped one step early${fact ? ` (at ${fact.replace(/_/g, ' ')})` : ''}: finish the last step.`,
  'not an option': 'That is not one of the options.',
  unreadable: 'Write a number (with its unit) or a letter.',
};
const hintText = (why, fact) => (typeof HINTS[why] === 'function' ? HINTS[why](fact) : HINTS[why]);

export function quizCard({ q, label, answer, onHint, onDone, onDetour, onTwin, scroll = () => {} }) {
  const feedback = h('div', { class: 'quiz-feedback', 'aria-live': 'polite' });
  const hintsBox = h('div', { class: 'quiz-hints', hidden: true });
  const hintTotal = q.hintsLeft || 0;
  let hintsLeft = hintTotal, hintsShown = 0, done = false, busy = false;
  const actionBtn = h('button', { class: 'linkish', onclick: () => (onHint && hintsLeft > 0 ? askHint() : reply('', true)) });
  const syncAction = () => {
    actionBtn.textContent = onHint && hintsLeft > 0 ? `Hint (${hintsShown + 1}/${hintTotal})` : 'Show answer';
  };
  syncAction();

  const input = h('input', { class: 'input', inputmode: 'decimal', autocomplete: 'off', placeholder: q.unit ? `Your answer in ${q.unit}` : 'Your answer', 'aria-label': 'Your answer',
    onkeydown: (e) => { if (e.key === 'Enter' && input.value.trim()) reply(input.value.trim()); } });
  const options = q.options.map((o, k) => h('button', { class: 'opt', onclick: () => reply(L[k]) }, h('b', {}, L[k]), h('span', {}, ...inlineReply(o))));
  const el = h('div', { class: 'quiz-card' },
    h('div', { class: 'quiz-n' }, label),
    h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])),
    options.length ? h('div', { class: 'quiz-opts' }, options)
      : h('div', { class: 'quiz-input' }, input, h('button', { class: 'btn primary sm', onclick: () => input.value.trim() && reply(input.value.trim()) }, 'Check')),
    hintsBox, feedback, actionBtn);

  async function askHint() {
    if (done || busy || !onHint || hintsLeft <= 0) return;
    busy = true;
    try {
      const r = await onHint();
      if (r.hint) {
        hintsShown++;
        hintsBox.hidden = false;
        hintsBox.append(h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, h('b', {}, `Hint ${hintsShown}: `), ...inlineReply(r.hint))));
      }
      hintsLeft = r.hintsLeft ?? Math.max(0, hintsLeft - 1);
      syncAction();
    } catch (e) { feedback.replaceChildren(friendly(e)); } finally { busy = false; }
    scroll();
  }

  async function reply(text, show = false) {
    if (done || busy) return;
    busy = true;
    try {
      const r = await answer(text, show);
      el.classList.toggle('right', r.correct);
      if (!r.correct) options[L.indexOf(text)]?.classList.add('wrong');
      fill(feedback, h('b', { class: r.correct ? 'good' : 'bad' }, r.correct ? scribble('tick') : null, r.correct ? 'Correct.' : r.done ? 'Not this time.' : 'Not quite.'),
        r.mistake ? null : ` ${hintText(r.why, r.fact) || (r.done ? '' : 'Try once more.')}`);
      if (r.mistake) feedback.append(h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, 'That is what you get if ', ...inlineReply(r.mistake), '.', r.done ? '' : ' Try once more.')));
      if (!r.done) return;
      done = true;
      el.querySelectorAll('button.opt, .quiz-input input, .quiz-input button').forEach((b) => { b.disabled = true; });
      options[L.indexOf(/^([A-H])\)/.exec(r.answer)?.[1])]?.classList.add('correct');
      actionBtn.remove();
      feedback.append(h('div', { class: 'quiz-answer' }, 'Answer: ', h('b', {}, ...inlineReply(r.answer))), h('div', { class: 'msg-body' }, ...renderReply(r.explain)));
      if ((!r.correct || hintsShown > 0) && q.hasTwin && onTwin) {
        feedback.append(h('button', { class: 'btn primary sm offer', onclick: (e) => { e.currentTarget.disabled = true; onTwin(q, el); } }, icon('replay'), 'Try similar (new numbers)'));
      }
      if (!r.correct && onDetour) {
        feedback.append(h('button', { class: 'btn soft sm offer', onclick: (e) => { e.currentTarget.disabled = true; onDetour(q.text); } }, icon('sparkle'), 'Show me this step on the board'));
      }
      onDone?.(r, el);
    } catch (e) { feedback.replaceChildren(friendly(e)); } finally { busy = false; }
    scroll();
  }
  return el;
}
