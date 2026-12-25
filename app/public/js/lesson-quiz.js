// The questions after a lesson: one at a time, each answered at once with the reason and the way back to the moment that explains it.
import { fill, h, icon, plural } from './dom.js';
import { inlineReply } from './reply.js';
import { apiJson, loadStudy } from './store.js';

const L = 'ABCDEFGH';

export function lessonQuiz({ id, quiz, next, partTitle, onSee, onClose, practise, onNext }) {
  const el = h('div', { class: 'recap' }), missed = [];
  let at = 0;
  function ask() {
    const q = quiz[at], note = h('div', { class: 'recap-why', 'aria-live': 'polite' });
    const options = q.options.map((o, i) => h('button', { class: 'opt', onclick: () => answer(i) }, h('b', {}, L[i]), h('span', {}, ...inlineReply(o))));
    function answer(i) {
      const right = i === q.answer;
      apiJson(`/api/lessons/${id}/quiz`, 'POST', { q: at, option: i }).catch(() => {}); // the plan learns from it; nothing here waits for that
      if (!right) missed.push(q);
      options.forEach((b, k) => { b.disabled = true; b.classList.toggle('correct', k === q.answer); b.classList.toggle('wrong', k === i && !right); });
      fill(note, h('p', {}, h('b', { class: right ? 'good' : 'bad' }, right ? 'Yes. ' : 'Not quite. '), ...inlineReply(q.why)),
        h('div', { class: 'row-actions' }, right ? null : h('button', { class: 'btn quiet sm', onclick: () => onSee(q.part) }, icon('replay'), `Watch it again: ${partTitle(q.part)}`),
          h('button', { class: 'btn primary sm', onclick: () => { at++; if (at < quiz.length) ask(); else over(); } }, at + 1 < quiz.length ? 'Next question' : 'How did I do?')));
      note.querySelector('.primary').focus();
    }
    fill(el, h('div', { class: 'recap-head' }, h('span', {}, `${at + 1} of ${quiz.length}`), h('button', { class: 'icon-btn', 'aria-label': 'Close the quiz', onclick: onClose }, icon('close'))),
      h('h3', {}, ...inlineReply(q.question)), h('div', { class: 'quiz-opts' }, options), note);
    el.parentElement?.scrollTo(0, 0);
  }
  function over() {
    loadStudy({ force: true }).catch(() => {});
    const right = quiz.length - missed.length, parts = [...new Set(missed.map((q) => q.part))];
    fill(el, h('h3', {}, right === quiz.length ? 'You understood it' : `${right} of ${quiz.length} right`),
      h('p', {}, right === quiz.length ? 'All of it, the traps too. Solving a few makes it stay.' : `${plural(parts.length, 'part')} worth another look:`),
      parts.length ? h('div', { class: 'row-actions' }, parts.map((p, i) => h('button', { class: `btn ${i ? 'secondary' : 'primary'}`, onclick: () => onSee(p) }, icon('replay'), partTitle(p)))) : null,
      h('div', { class: 'row-actions' }, practise ? h('button', { class: `btn ${missed.length ? 'secondary' : 'primary'}`, onclick: practise }, 'Practise it') : null, onNext ? h('button', { class: 'btn secondary next', onclick: onNext }, h('span', {}, `Next: ${next.name}`), icon('chevron')) : null, h('button', { class: 'btn quiet', onclick: onClose }, 'Close')));
  }
  ask();
  return el;
}
