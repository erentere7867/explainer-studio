// Practice questions: a card that is checked by the server, and a round of them that plays anywhere (the practice page, a
// lesson's side). A wrong answer names the slip behind it when the question knows it; hints come one step at a time.
import { fill, h, icon, plural, scribble, toast } from './dom.js';
import { slipText } from './judge.js';
import { inlineReply, renderReply } from './reply.js';
import { STATUS, apiJson, friendly, ideaOf, loadStudy, staleStudy, streamJson } from './store.js';

const L = 'ABCDEFGH', TONE = { secure: 'good', fading: 'accent', learning: 'accent', weak: 'warn', new: '' };
const typing = () => h('span', { class: 'typing' }, h('i'), h('i'), h('i'));
export const choices = (q, onPick) => q.options.map((o, k) => h('button', { class: 'opt', onclick: () => onPick(L[k], k) }, h('b', {}, L[k]), h('span', {}, ...inlineReply(o))));

/** What to type: of several parts, the last one's number is the one that is checked. */
export function answerIn(q) {
  const part = [...q.text.matchAll(/(?:^|[\s.])\(([b-h])\)/g)].at(-1)?.[1];
  return `Your answer${part ? ` to (${part})` : ''}${q.unit ? ` in ${q.unit}` : ''}`;
}

/** How knowing an idea moved with this answer. */
function moved(m, name) {
  const bar = h('i', { style: { width: `${Math.round(m.before * 100)}%` } });
  requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = `${Math.round(m.after * 100)}%`; }));
  return h('div', { class: `mastery-move ${m.status}` }, h('span', { class: 'name' }, name), h('span', { class: 'meter', role: 'img', 'aria-label': `now about ${Math.round(m.after * 10) * 10}%` }, bar),
    h('span', { class: `chip ${TONE[m.status]}` }, STATUS[m.status]));
}

/** `ask(body)` sends to the server; `tutor(asks, el)` opens the tutor on it; `after(result, { el, hinted })` gives the buttons shown once a question is over. */
function quizCard({ q, label, ask, tutor, onDone = () => {}, after = () => [], scroll = () => {} }) {
  const feedback = h('div', { class: 'quiz-feedback', 'aria-live': 'polite' }), hints = h('div', { class: 'quiz-hints' });
  let left = q.hints, shown = 0, busy = false, asks = ['Where do I start?', 'What is it asking for?', 'What do I need to know for this?'];
  const send = async (body) => {
    if (busy) return;
    busy = true;
    try { show(await ask(body), body); } catch (e) { fill(feedback, friendly(e)); } finally { busy = false; }
    scroll(body.hint ? hints : feedback, 'nearest');
  };
  const help = h('button', { class: 'linkish', onclick: () => send(left ? { hint: true } : { reveal: true }) });
  const drawHelp = () => { help.textContent = left ? `Hint${shown ? ` ${shown + 1}` : ''}` : 'Show the answer'; };
  drawHelp();
  const reply = () => input.value.trim() && send({ reply: input.value.trim() });
  const input = h('input', { class: 'input', autocomplete: 'off', placeholder: answerIn(q), 'aria-label': 'Your answer', onkeydown: (e) => { if (e.key === 'Enter') reply(); } });
  const options = choices(q, (letter) => send({ reply: letter }));
  const el = h('article', { class: 'quiz-card' }, h('div', { class: 'quiz-n' }, label), h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])),
    options.length ? h('div', { class: 'quiz-opts' }, options) : h('div', { class: 'quiz-input' }, input, h('button', { class: 'btn primary sm', onclick: reply }, 'Check')), hints, feedback, h('div', { class: 'quiz-help' }, help, h('button', { class: 'linkish', onclick: () => tutor(asks, el) }, 'Ask the tutor')));

  function show(r, { reply: given }) {
    if (r.hint) { shown++; hints.append(h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, ...inlineReply(r.hint)))); }
    if (r.hints != null) { left = r.hints; return drawHelp(); }
    if (!r.correct) options[L.indexOf(given)]?.classList.add('wrong');
    el.classList.toggle('right', r.correct);
    const why = r.correct ? '' : slipText({ ...r, unit: q.unit });
    fill(feedback, h('b', { class: r.correct ? 'good' : 'bad' }, r.correct ? scribble('tick') : null, r.correct ? 'Correct.' : r.done ? 'Not this time.' : 'Not quite.'), why && !r.mistake ? ` ${why}` : '',
      r.mistake ? h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, ...inlineReply(why))) : null, !r.done && !why ? ' Try once more.' : '');
    if (!r.done) return;
    el.querySelectorAll('button.opt, .quiz-input input, .quiz-input button').forEach((b) => { b.disabled = true; });
    options[L.indexOf(r.answer[0])]?.classList.add('correct');
    help.remove();
    asks = [r.correct ? 'Is there a shorter way?' : 'Why was I wrong?', 'Go through it step by step', 'When would I use this?'];
    feedback.append(h('div', { class: 'msg-body quiz-steps' }, ...renderReply([{ text: r.explain }])), r.mastery ? moved(r.mastery, ideaOf(r.mastery.idea)?.name || q.ideaName || '') : '',
      h('div', { class: 'offers' }, after(r, { el, hinted: shown > 0 })));
    onDone(r);
  }
  // One they come back to is as they left it.
  for (const hint of q.told || []) show({ hint, hints: q.hints }, {});
  if (q.done) { input.value = q.done.given; show({ ...q.done, done: true }, { reply: q.done.given }); }
  else if (q.tried) { input.value = q.tried.given; show({ correct: false, mistake: q.tried.mistake }, { reply: q.tried.given }); }
  return el;
}

/**
 * Starts a round (POST /api/practice) and plays it into `into`: each question is there as soon as it is ready, and a
 * round they left is gone on with. `offers` are
 * extra buttons after a wrong answer; `tutor({ question, asks, at })` opens the tutor on a question; `onEnd({ right, of, missed })` comes when all are answered.
 */
export function playRound({ into, body, tutor, offers = () => [], onEnd = () => {}, scroll = () => {}, alive = () => true }) {
  const note = h('p', { class: 'muted small quiz-note', role: 'status' }, typing(), ' Choosing the questions…'), missed = new Set();
  let round = null, count = 0, answered = 0, right = 0, closed = false;
  into.append(note);
  const over = () => { if (closed && count && answered === count) { loadStudy({ force: true }).catch(() => {}); onEnd({ right, of: count, missed: [...missed] }); } };
  const describe = (problem = '') => fill(note, closed ? null : typing(), problem ? [`${problem} `, count ? null : h('button', { class: 'btn secondary sm', onclick: start }, 'Try again')] : closed ? `${plural(count, 'question')}. Two tries each.` : ` ${count ? 'Next one coming up…' : 'Creating your questions…'}`);
  const again = (q, el) => h('button', { class: 'btn secondary sm', onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { const { question } = await apiJson('/api/practice/again', 'POST', { round, id: q.id }); el.after(card(question, 'The same, with new numbers')); scroll(el.nextElementSibling, 'start'); } catch (x) { toast(friendly(x)); }
  } }, icon('replay'), 'Same, new numbers');
  const card = (q, label, onDone) => quizCard({ q, label, scroll, onDone, tutor: (asks, at) => tutor({ question: { round, id: q.id }, asks, at }), ask: (b) => apiJson('/api/practice/answer', 'POST', { round, id: q.id, ...b }).then((r) => { if (r.done) staleStudy(); return r; }),
    after: (r, { el, hinted }) => [q.once || (r.correct && !hinted) ? null : again(q, el), ...(r.correct ? [] : offers(q, r))] });
  // It starts at its first question; the others come in under it.
  const add = (q) => { into.append(card(q, `Question ${++count}`, (r) => { answered++; if (r.correct) right++; else missed.add(q.idea); over(); })); if (count === 1) scroll(into.lastElementChild, 'start'); };
  const start = () => { closed = false; describe(); return streamJson('/api/practice', body, (e) => {
    if (!alive()) return;
    if (e.type === 'question') { round = e.round; add(e.question); describe(); }
    else if (e.type === 'done') { closed = true; describe(); over(); }
    else if (e.type === 'error') { closed = true; describe(e.error); over(); }
  }).catch((e) => { closed = true; describe(friendly(e)); over(); }); };
  return { done: start() };
}
