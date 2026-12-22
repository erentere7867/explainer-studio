// A cheat sheet (#/cheat/<upload>, #/cheat/course/<course>): idea by idea, the one sentence and the formulas that matter,
// your own slips, and nothing that is only true for one worked problem. Made to be printed.
import { fill, h, icon, rich, skel, toast } from './dom.js';
import { go } from './main.js';
import { countdown, dayText, daysTo } from './plan.js';
import { inlineReply } from './reply.js';
import { qLabel } from './sheets.js';
import { STATUS, fetchCheat, friendly } from './store.js';
import { topBar } from './top.js';

const math = (t) => (/[$*]/.test(t) ? inlineReply(t) : rich(t));
const list = (items, cls = 'cheat-formulas') => h('ul', { class: cls }, items.map((t) => h('li', { class: 'msg-body' }, ...math(t))));

function markdown(d) {
  const part = (title, items) => (items.length ? [`## ${title}`, '', ...items.map((x) => `- ${x}`), ''] : []);
  return [`# ${d.title}`, '', ...d.ideas.flatMap((x) => [`## ${x.name}`, '', ...(x.key ? [x.key, ''] : []), ...x.formulas.map((f) => `- ${f}`), ...x.slips.map((s) => `- Watch out: you ${s}`), '']),
    ...part('More formulas', d.formulas), ...part('Constants', d.constants), ...part('Watch out for', d.traps), ...part('Answers', d.questions.filter((q) => q.option || q.answer).map((q) => `${qLabel(q.qid, q)}: ${[q.option, q.answer].filter(Boolean).join(') ')}`))].join('\n');
}

export function cheatView(root, id, { course = false } = {}) {
  const body = h('main', { class: 'page cheat-page' }), home = course ? `/c/${id}` : `/u/${id}`;
  let data = null, alive = true;
  const copy = h('button', { class: 'btn secondary sm', onclick: async () => { try { await navigator.clipboard.writeText(markdown(data)); toast('Copied as text.'); } catch { toast('Could not copy it here.'); } } }, icon('notes'), h('span', {}, 'Copy'));
  root.replaceChildren(topBar({ title: 'Cheat sheet', back: { to: home, label: 'Back' }, actions: [copy, h('button', { class: 'btn primary sm', onclick: () => print() }, icon('print'), h('span', {}, 'Print or PDF'))] }).bar, h('div', { class: 'scroll' }, body));
  fill(body, skel(84), skel(220));

  function draw(d) {
    data = d;
    const full = d.ideas.filter((x) => x.key || x.formulas.length || x.slips.length), empty = d.ideas.filter((x) => !full.includes(x)), days = daysTo(d.exam);
    const card = (title, ...kids) => h('section', { class: 'card cheat-card' }, h('h2', {}, title), ...kids);
    fill(body, h('header', {}, h('h1', {}, d.title), h('p', { class: 'byline' }, [d.subject !== d.title && d.subject, days >= 0 && days != null && `Exam ${dayText(d.exam)}, ${countdown(days)}`, d.ready != null && `about ${d.ready}% ready`].filter(Boolean).join(' · '))),
      full.length || d.formulas.length || d.questions.length ? null : h('div', { class: 'empty' }, h('b', {}, 'Nothing to put on it yet'), course ? 'It fills up from the lessons, slides and practice of this course.' : 'Make a lesson on one of the questions first.', h('div', { class: 'go' }, h('button', { class: 'btn primary sm', onclick: () => go(home) }, 'Back'))),
      h('div', { class: 'cheat-grid' }, full.map((x) => card([h('span', {}, x.name), h('i', { class: `st ${x.status}`, title: STATUS[x.status] }), x.lesson ? h('button', { class: 'icon-btn cheat-jump', 'aria-label': `Lesson on ${x.name}`, onclick: () => go(`/l/${x.lesson.job}/${x.lesson.part}`) }, icon('play')) : null],
        x.key ? h('p', { class: 'msg-body' }, ...math(x.key)) : null, x.formulas.length ? list(x.formulas) : null, x.slips.length ? h('div', { class: 'cheat-trap' }, icon('help'), h('div', {}, x.slips.map((s) => h('div', {}, `You ${s}`)))) : null)),
      d.formulas.length ? card('More formulas', list(d.formulas)) : null, d.constants.length ? card('Constants', list(d.constants)) : null, d.traps.length ? card('Watch out for', list(d.traps)) : null,
      d.questions.length ? card('Answers', h('ul', { class: 'cheat-formulas' }, d.questions.filter((q) => q.option || q.answer).map((q) => h('li', {}, h('button', { class: 'linkish', onclick: () => go(`/l/${q.job}/${q.part}`) }, qLabel(q.qid, q)), ' ', q.option ? h('b', {}, `${q.option}) `) : null, ...math(q.answer))))) : null),
      empty.length && course ? h('p', { class: 'muted small' }, `Nothing yet on: ${empty.map((x) => x.name).join(', ')}.`) : null);
  }
  fetchCheat(id, course).then((d) => { if (alive) draw(d); }).catch((e) => { if (alive) fill(body, h('div', { class: 'empty' }, h('b', {}, 'The cheat sheet did not load'), friendly(e))); });
  return () => { alive = false; };
}
