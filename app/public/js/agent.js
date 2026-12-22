// The tutor's own page (#/a): the whole conversation, with a composer that also takes files.
import { createChat } from './chat.js';
import { autoGrow, h, icon, menu, toast } from './dom.js';
import { go } from './main.js';
import { nextExam } from './plan.js';
import { confirmSheet, sendQuestion } from './sheets.js';
import { api, friendly, getSetting, store } from './store.js';
import { topBar } from './top.js';

let first = null;
/** Opens the conversation and sends this at once (from the ask box at home or on a course page). */
export function ask(message, course = null) { first = { message, course }; go('/a'); }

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
  const file = h('input', { type: 'file', accept: 'image/*,application/pdf,.txt,.md', hidden: true, onchange: async () => {
    const f = file.files[0]; file.value = '';
    if (f) { toast(`Reading ${f.name}…`); try { await sendQuestion({ file: f, explanation: getSetting('explanation') || 'teach', courseId: course }); } catch (e) { toast(friendly(e)); } }
  } });
  const text = h('textarea', { rows: 1, placeholder: 'Ask anything, paste a problem, or say what you need…', 'aria-label': 'Your message', oninput: () => { autoGrow(text, 160); sync(); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); form.requestSubmit(); } } });
  const send = h('button', { class: 'btn primary agent-send', type: 'submit', 'aria-label': 'Send' }, icon('send')), sync = () => { send.disabled = busy || !text.value.trim(); };
  const say = async (t) => { text.value = ''; autoGrow(text, 160); sync(); if (!await chat.say(t)) { text.value = t; autoGrow(text, 160); sync(); } };
  const form = h('form', { class: 'agent-form', onsubmit: (e) => { e.preventDefault(); if (!busy && text.value.trim()) say(text.value.trim()); } }, file,
    h('button', { class: 'icon-btn', 'aria-label': 'Send slides, an exam or a photo', title: 'Slides, an exam or a photo', onclick: () => file.click() }, icon('upload')), text, send);
  const scroll = h('div', { class: 'scroll agent-scroll' }, h('main', { class: 'page agent-page' }, log));
  root.replaceChildren(top.bar, scroll, h('div', { class: 'agent-foot' }, form));
  const welcome = h('div', { class: 'agent-welcome' }, h('div', { class: 'avatar big' }, icon('sparkle')), h('h1', {}, 'Your tutor'),
    h('p', { class: 'muted' }, 'It teaches, quizzes, plans your days to an exam and remembers what you tell it. The same conversation goes on beside every lesson.'),
    h('div', { class: 'welcome-grid' }, starters().map((p) => h('button', { class: 'welcome-chip', onclick: () => say(p) }, h('span', {}, p), icon('chevron')))));
  const chat = createChat({ log, scroller: scroll, place: () => (course ? { course } : {}), onBusy: (on) => { busy = on; form.classList.toggle('busy', on); sync(); if (!on && matchMedia('(pointer: fine)').matches) text.focus(); },
    onStart: () => welcome.remove(), onEmpty: () => { if (!first) log.append(welcome); } });
  sync();
  chat.load().then(() => { if (first && !busy) { const { message } = first; first = null; say(message); } });
  return () => chat.stop();
}
