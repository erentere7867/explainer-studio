// Quiz cards, in the tutor panel and in the daily review. Questions arrive without their answers; each reply is checked
// by the server against the answer its program computed (a number within 2% and its unit, or an option). Two tries,
// then the answer. A wrong reply that is what a computed mistake gives is told which mistake that is.
import { fill, h, icon, scribble } from './dom.js';
import { friendly } from './store.js';
import { renderReply } from './tutor.js';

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

/** chat: where cards go; url: the tutor's endpoint; scroll(): keep the newest in view; onDetour(text): show it on the board. */
export function createQuiz({ chat, url, scroll, onDetour }) {
  let busy = false;
  const post = async (path, body) => {
    const r = await fetch(`${url}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'The quiz could not be made just now.');
    return j;
  };

  async function start() {
    if (busy) return;
    busy = true;
    chat.querySelector('.tutor-empty')?.remove();
    const note = h('div', { class: 'msg system' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i')), ' Writing questions and computing their answers…');
    chat.append(note);
    scroll();
    try {
      const r = await post('quiz', {});
      note.replaceChildren(icon('quiz'), ` Quiz · level ${r.level} of 3 · answers computed by code`);
      let left = r.questions.length, right = 0;
      const finished = ({ correct }) => {
        right += correct ? 1 : 0;
        if (--left) return;
        const all = right === r.questions.length;
        chat.append(h('div', { class: `quiz-end ${all ? 'all' : ''}` }, h('b', { class: 'score' }, h('span', {}, `${right} of ${r.questions.length} right`), all ? scribble('ring') : null),
          h('button', { class: 'btn soft sm', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; start(); } }, icon('quiz'), right >= 2 ? 'Harder questions' : 'More questions')));
        scroll();
      };
      r.questions.forEach((q, i) => chat.append(quizCard({ q, label: `Question ${i + 1} of ${r.questions.length}`, scroll, onDetour, onDone: finished,
        answer: (reply, reveal) => post('quiz/answer', { round: r.round, id: q.id, reply, reveal }) })));
    } catch (e) { note.replaceChildren(friendly(e)); }
    busy = false;
    scroll();
  }
  return { start };
}
