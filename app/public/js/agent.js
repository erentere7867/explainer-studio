// The tutor's own page (#/a): the whole conversation.
import { askBox } from './ask.js';
import { createChat } from './chat.js';
import { fill, h, icon, item, menu } from './dom.js';
import { here } from './help.js';
import { go } from './main.js';
import { nextExam } from './plan.js';
import { confirmSheet } from './sheets.js';
import { api, store, subscribe } from './store.js';
import { topBar } from './top.js';

let first = null;
/** Opens the conversation and sends this at once, with the page it was asked on. `extra`: what an ask box adds, { lesson, picture }. */
export function ask(message, course = null, extra = {}) { first = { message, course, from: here(), ...extra }; go('/a'); }

function starters() {
  const exam = nextExam(), course = exam?.course || store.memory?.courses?.[0], field = store.memory?.profile.major;
  if (course?.path) return ['What should I do today?', `What will I be able to do after ${course.name}?`, 'Explain my next step in simple words', 'Help me set up what I need'];
  return course ? [`Plan my days for ${course.name}`, 'What should I do today?', `Quiz me on ${course.name}`, 'Explain what I got wrong last time']
    : [...(field ? [`What should I learn first in ${field}?`, `Quiz me on ${field}`] : ['Why does demand push prices up?', 'Quiz me on the human heart']), 'Add my courses and exam dates', 'Help me with my homework'];
}

export function agentView(root) {
  let course = first?.course || null, from = null, busy = false;
  const more = h('button', { class: 'icon-btn', 'aria-label': 'Conversation', onclick: () => menu(more, [{ label: 'Clear the conversation', icon: 'trash', onclick: () => confirmSheet({
    title: 'Clear the conversation?', message: 'The messages are deleted. What your tutor knows about you, your courses, exams and lessons stay.', confirm: 'Clear it',
    onConfirm: async () => { await api('/api/agent', { method: 'DELETE' }); go('/a', { replace: true }); } }) }], { label: 'Conversation' }) }, icon('more'));
  const top = topBar({ title: 'Tutor', actions: [more] }), log = h('div', { class: 'agent-log', role: 'log', 'aria-live': 'polite' });
  const say = ({ message, lesson = false, picture = null }) => chat.say(message, { ...(lesson && { lesson }), ...(picture && { image: picture.base64, source: 'photo' }) }, { photo: picture?.url });
  const box = askBox({ courseId: () => course, send: say, stop: () => chat.halt() });
  const scroll = h('div', { class: 'scroll' }, h('main', { class: 'page agent-page' }, log));
  root.replaceChildren(top, scroll, h('div', { class: 'agent-foot' }, box.el));
  // The account and the courses can arrive after the page.
  const list = h('div', { class: 'list' });
  let shown = '';
  const draw = () => {
    const asks = starters();
    
    if (shown === (shown = asks.join())) return;
    fill(list, asks.map((p) => item({ title: p, end: icon('chevron'), onclick: () => say({ message: p }) })));
  };
  draw();
  const welcome = h('div', { class: 'agent-welcome' }, h('h1', {}, 'Ask your tutor'),
    h('p', { class: 'page-lead' }, 'It explains, quizzes you and plans for your exams, and it remembers what you tell it.'), list);
  const chat = createChat({ log, scroller: scroll, place: () => ({ ...(course && { course }), ...from }), onBusy: (on) => { busy = on; box.lock(on); sendFirst(); if (!busy && matchMedia('(pointer: fine)').matches) box.text.focus(); },
    onStart: () => welcome.remove(), onEmpty: () => { if (!first) log.append(welcome); } });
  /** What was asked on the page before, once no other answer is under way here. */
  function sendFirst() { if (!first || busy) return; const it = first; first = null; from = it.from; say(it); from = null; }
  chat.load().then(sendFirst);
  const off = subscribe(draw);
  return () => { off(); chat.stop(); };
}
