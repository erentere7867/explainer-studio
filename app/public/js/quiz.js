// Quiz cards shared by the tutor panel and daily review: server-checked answers, two tries, named computed mistakes.
import { fill, h, icon, scribble } from './dom.js';
import { inlineReply, renderReply } from './reply.js';
import { friendly } from './store.js';

const L = 'ABCDEFGH';
const HINTS = { unit: 'The number is right: check the unit.', 'power of ten': 'Right digits, wrong power of ten: check a unit conversion.',
  'not an option': 'That is not one of the options.', unreadable: 'Write a number (with its unit) or a letter.' };

export function quizCard({ q, label, answer, onDone, onDetour, scroll = () => {} }) {
  const feedback = h('div', { class: 'quiz-feedback', 'aria-live': 'polite' });
  const reveal = h('button', { class: 'linkish', onclick: () => reply('', true) }, 'Show the answer');
  const input = h('input', { class: 'input', inputmode: 'decimal', autocomplete: 'off', placeholder: q.unit ? `Your answer in ${q.unit}` : 'Your answer', 'aria-label': 'Your answer',
    onkeydown: (e) => { if (e.key === 'Enter' && input.value.trim()) reply(input.value.trim()); } });
  const options = q.options.map((o, k) => h('button', { class: 'opt', onclick: () => reply(L[k]) }, h('b', {}, L[k]), h('span', {}, ...inlineReply(o))));
  const el = h('div', { class: 'quiz-card' },
    h('div', { class: 'quiz-n' }, label),
    h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])),
    options.length ? h('div', { class: 'quiz-opts' }, options)
      : h('div', { class: 'quiz-input' }, input, h('button', { class: 'btn primary sm', onclick: () => input.value.trim() && reply(input.value.trim()) }, 'Check')),
    feedback, reveal);
  let done = false, busy = false;
  async function reply(text, show = false) {
    if (done || busy) return;
    busy = true;
    try {
      const r = await answer(text, show);
      el.classList.toggle('right', r.correct);
      if (!r.correct) options[L.indexOf(text)]?.classList.add('wrong');
      fill(feedback, h('b', { class: r.correct ? 'good' : 'bad' }, r.correct ? scribble('tick') : null, r.correct ? 'Correct.' : r.done ? 'Not this time.' : 'Not quite.'),
        r.mistake ? null : ` ${HINTS[r.why] || (r.done ? '' : 'Try once more.')}`);
      if (r.mistake) feedback.append(h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, 'That is what you get if ', ...inlineReply(r.mistake), '.', r.done ? '' : ' Try once more.')));
      if (!r.done) return;
      done = true;
      el.querySelectorAll('button.opt, .quiz-input input, .quiz-input button').forEach((b) => { b.disabled = true; });
      options[L.indexOf(/^([A-H])\)/.exec(r.answer)?.[1])]?.classList.add('correct');
      reveal.remove();
      feedback.append(h('div', { class: 'quiz-answer' }, 'Answer: ', h('b', {}, ...inlineReply(r.answer))), h('div', { class: 'msg-body' }, ...renderReply(r.explain)));
      if (!r.correct && onDetour) feedback.append(h('button', { class: 'btn soft sm offer', onclick: (e) => { e.currentTarget.disabled = true; onDetour(q.text); } }, icon('sparkle'), 'Show me this step on the board'));
      onDone?.(r, el);
    } catch (e) { feedback.replaceChildren(friendly(e)); } finally { busy = false; }
    scroll();
  }
  return el;
}
