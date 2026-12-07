// Quiz cards, in the tutor panel and in the daily review. Questions arrive without their answers; each reply is checked
// by the server against the answer its program computed (a number within 2% and its unit, or an option). Two tries,
// then the answer. A wrong reply that is what a computed mistake gives is told which mistake that is.
import { fill, h, icon, scribble } from './dom.js';
import { friendly } from './store.js';
import { renderReply } from './reply.js';

const L = 'ABCDEFGH';
const inline = (text) => { const [p] = renderReply([{ text }]); return p ? [...p.childNodes] : [text]; };
const HINTS = { unit: 'The number is right: check the unit.', 'power of ten': 'Right digits, wrong power of ten: check a unit conversion.',
  'not an option': 'That is not one of the options.', unreadable: 'Write a number (with its unit) or a letter.' };

/**
 * One question: q { id, text, options, unit }; label: its heading; answer(reply, reveal): the server's verdict
 * { correct, why, mistake, done, answer, explain }; onDone(verdict, card): once it is done; onDetour(text): show the
 * step on the board (only where there is a board); scroll(): keep the newest in view.
 */
export function quizCard({ q, label, answer, onDone, onDetour, scroll = () => {} }) {
  const feedback = h('div', { class: 'quiz-feedback', 'aria-live': 'polite' });
  const reveal = h('button', { class: 'linkish', type: 'button', onclick: () => reply('', true) }, 'Show the answer');
  const input = h('input', { class: 'input', inputmode: 'decimal', autocomplete: 'off', placeholder: q.unit ? `Your answer in ${q.unit}` : 'Your answer', 'aria-label': 'Your answer',
    onkeydown: (e) => { if (e.key === 'Enter' && input.value.trim()) reply(input.value.trim()); } });
  const options = q.options.map((o, k) => h('button', { class: 'opt', type: 'button', onclick: () => reply(L[k]) }, h('b', {}, L[k]), h('span', {}, ...inline(o))));
  const el = h('div', { class: 'quiz-card' },
    h('div', { class: 'quiz-n' }, label),
    h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])),
    options.length ? h('div', { class: 'quiz-opts' }, options)
      : h('div', { class: 'quiz-input' }, input, h('button', { class: 'btn primary sm', type: 'button', onclick: () => input.value.trim() && reply(input.value.trim()) }, 'Check')),
    feedback, reveal);
  let done = false, busy = false;
  async function reply(text, show = false) {
    if (done || busy) return;
    busy = true;
    try {
      const r = await answer(text, show);
      el.classList.toggle('right', r.correct);
      if (!r.correct) options[L.indexOf(text)]?.classList.add('wrong'); // the pick stays marked after the second try
      fill(feedback, h('b', { class: r.correct ? 'good' : 'bad' }, r.correct ? scribble('tick') : null, r.correct ? 'Correct.' : r.done ? 'Not this time.' : 'Not quite.'),
        r.mistake ? null : ` ${HINTS[r.why] || (r.done ? '' : 'Try once more.')}`);
      // The mistake the reply comes from, computed by the question's own program.
      if (r.mistake) feedback.append(h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, 'That is what you get if ', ...inline(r.mistake), '.', r.done ? '' : ' Try once more.')));
      if (!r.done) return;
      done = true;
      el.querySelectorAll('button.opt, .quiz-input input, .quiz-input button').forEach((b) => { b.disabled = true; });
      options[L.indexOf(/^([A-H])\)/.exec(r.answer)?.[1])]?.classList.add('correct');
      reveal.remove();
      feedback.append(h('div', { class: 'quiz-answer' }, 'Answer: ', h('b', {}, ...inline(r.answer))), h('div', { class: 'msg-body' }, ...renderReply(r.explain)));
      if (!r.correct && onDetour) feedback.append(h('button', { class: 'btn soft sm offer', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; onDetour(q.text); } }, icon('sparkle'), 'Show me this step on the board'));
      onDone?.(r, el);
    } catch (e) { feedback.replaceChildren(friendly(e)); } finally { busy = false; }
    scroll();
  }
  return el;
}
