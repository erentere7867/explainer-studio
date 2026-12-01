// Quiz cards in the tutor panel. The questions come without their answers; each reply is checked by the server
// against the answer its program computed (a number within 2% and its unit, or an option).
import { h, icon } from './dom.js';
import { renderReply } from './tutor.js';

const inl = (t) => { const [p] = renderReply([{ type: 'text', text: t }]); return p ? [...p.childNodes] : [t]; };

export function createQuiz({ chat, jobId, part, onDetour, scroll }) {
  let busy = false;
  const post = (path, body) => fetch(`/api/tutor/${jobId}/${part}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'the quiz could not be made'); return j; });

  async function start() {
    if (busy) return;
    busy = true;
    const note = h('div', { class: 'msg system' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i')), ' Writing questions and computing their answers…');
    chat.querySelector('.tutor-empty')?.remove();
    chat.append(note); scroll();
    try {
      const r = await post('quiz', {});
      note.replaceChildren(icon('quiz'), ` Quiz · level ${r.level} of 3 · answers computed by code`);
      let left = r.questions.length, right = 0;
      r.questions.forEach((q, i) => chat.append(card(r.round, q, i, r.questions.length, (ok) => {
        right += ok ? 1 : 0;
        if (--left === 0) chat.append(h('div', { class: 'quiz-end' }, h('b', {}, `${right} of ${r.questions.length} right.`),
          h('button', { class: 'btn soft sm', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; start(); } }, icon('quiz'), right >= 2 ? 'Harder questions' : 'More questions')));
        scroll();
      })));
    } catch (e) { note.replaceChildren(e.message); }
    finally { busy = false; scroll(); }
  }

  function card(round, q, i, n, onDone) {
    const feedback = h('div', { class: 'quiz-feedback' });
    let finished = false;
    const answer = async (reply, reveal = false) => {
      if (finished) return;
      try {
        const r = await post('quiz/answer', { round, id: q.id, reply, reveal });
        el.classList.toggle('right', r.correct);
        const hint = { unit: 'The number is right: check the unit.', 'power of ten': 'Right digits, wrong power of ten: check a unit conversion.',
          'not an option': 'That is not one of the options.', unreadable: 'Write a number (and its unit) or a letter.' }[r.why];
        feedback.replaceChildren(h('b', { class: r.correct ? 'good' : 'bad' }, r.correct ? 'Correct.' : r.done ? 'Not this time.' : 'Not quite.'),
          hint ? ` ${hint}` : r.done ? '' : ' Try once more.');
        if (r.done) {
          finished = true;
          feedback.append(h('div', { class: 'quiz-answer' }, 'Answer: ', h('b', {}, r.answer)), h('div', { class: 'msg-body' }, ...renderReply(r.explain)));
          if (!r.correct) feedback.append(h('button', { class: 'btn soft sm offer', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; onDetour(q.text); } }, icon('sparkle'), 'Show me this step on the board'));
          el.querySelectorAll('button.opt, .quiz-input input, .quiz-input button').forEach((b) => { b.disabled = true; });
          const right = /^([A-H])\)/.exec(r.answer)?.[1];
          if (right) el.querySelectorAll('button.opt')['ABCDEFGH'.indexOf(right)]?.classList.add('correct');
          reveal.remove();
          onDone(r.correct);
        }
        scroll();
      } catch (e) { feedback.replaceChildren(e.message); }
    };
    const input = h('input', { class: 'input', inputmode: 'decimal', placeholder: q.unit ? `Your answer in ${q.unit}` : 'Your answer', 'aria-label': 'Your answer',
      onkeydown: (e) => { if (e.key === 'Enter' && input.value.trim()) answer(input.value.trim()); } });
    const reveal = h('button', { class: 'linkish', type: 'button', onclick: () => answer('', true) }, 'Show the answer');
    const el = h('div', { class: 'quiz-card' },
      h('div', { class: 'quiz-n' }, `Question ${i + 1} of ${n}`),
      h('div', { class: 'msg-body' }, ...renderReply([{ type: 'text', text: q.text }])),
      q.options.length
        ? h('div', { class: 'quiz-opts' }, q.options.map((o, k) => h('button', { class: 'opt', type: 'button', onclick: () => answer('ABCDEFGH'[k]) },
          h('b', {}, 'ABCDEFGH'[k]), h('span', {}, ...inl(o)))))
        : h('div', { class: 'quiz-input' }, input, h('button', { class: 'btn primary sm', type: 'button', onclick: () => input.value.trim() && answer(input.value.trim()) }, 'Check')),
      feedback,
      reveal);
    return el;
  }
  return { start };
}
