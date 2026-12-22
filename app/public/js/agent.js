// The tutor's own page (#/a): the whole conversation.
import { askBox } from './ask.js';
import { createChat } from './chat.js';
import { h, icon, menu } from './dom.js';
import { go } from './main.js';
import { nextExam } from './plan.js';
import { confirmSheet } from './sheets.js';
import { api, store } from './store.js';
import { topBar } from './top.js';

let first = null;
/** Opens the conversation and sends this at once. `extra`: what an ask box adds, { lesson, picture }. */
export function ask(message, course = null, extra = {}) { first = { message, course, ...extra }; go('/a'); }

function starters() {
  const exam = nextExam(), course = exam?.course || store.memory?.courses?.[0];
  return course ? [`Plan my days for ${course.name}`, 'What should I do today?', `Quiz me on ${course.name}`, 'Explain what I got wrong last time']
    : ['Teach me integration by parts', 'Quiz me on stoichiometry', 'Add my courses and exam dates', 'What should I study first?'];
}

export function agentView(root) {
  let course = first?.course || null, busy = false;
  const more = h('button', { class: 'icon-btn', 'aria-label': 'Conversation', onclick: () => menu(more, [{ label: 'Clear the conversation', icon: 'trash', onclick: () => confirmSheet({
    title: 'Clear the conversation?', message: 'The messages are deleted. What your tutor knows about you, your courses, exams and lessons stay.', confirm: 'Clear it',
    onConfirm: async () => { await api('/api/agent', { method: 'DELETE' }); go('/a', { replace: true }); } }) }], { label: 'Conversation' }) }, icon('more'));
  const top = topBar({ title: 'Tutor', actions: [more] }), log = h('div', { class: 'agent-log', role: 'log', 'aria-live': 'polite' });
  const say = ({ message, lesson = null, picture = null }) => chat.say(message, { ...(lesson && { lesson }), ...(picture && { image: picture.base64, source: 'photo' }) }, { photo: picture?.url });
  const box = askBox({ cls: 'slim', courseId: () => course, send: say });
  const scroll = h('div', { class: 'scroll agent-scroll' }, h('main', { class: 'page agent-page' }, log));
  root.replaceChildren(top.bar, scroll, h('div', { class: 'agent-foot' }, box.el));
  const welcome = h('div', { class: 'agent-welcome' }, h('div', { class: 'avatar big' }, icon('sparkle')), h('h1', {}, 'Your tutor'),
    h('p', { class: 'muted' }, 'It teaches, quizzes, plans your days to an exam and remembers what you tell it. The same conversation goes on beside every lesson.'),
    h('div', { class: 'welcome-grid' }, starters().map((p) => h('button', { class: 'welcome-chip', onclick: () => say({ message: p }) }, h('span', {}, p), icon('chevron')))));
  const chat = createChat({ log, scroller: scroll, place: () => (course ? { course } : {}), onBusy: (on) => { busy = on; box.lock(on); if (!on && matchMedia('(pointer: fine)').matches) box.text.focus(); },
    onStart: () => welcome.remove(), onEmpty: () => { if (!first) log.append(welcome); } });
  chat.load().then(() => { if (first && !busy) { const it = first; first = null; say(it); } });
  return () => chat.stop();
}
