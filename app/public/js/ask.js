// The one box for talking to the tutor, on every page: words, and behind the plus a photo, a file, and turning what is asked
// into a narrated lesson. A photo goes to the tutor, who sees what it is; other files, and what a lesson is made from, are read first.
import { autoGrow, h, icon, menu, workPhoto } from './dom.js';
import { sendFile } from './sheets.js';
import { friendly } from './store.js';

/** The send button: while an answer comes in, it is what stops it. */
export function sendFace(button, answering, label) {
  if (button.dataset.face !== (button.dataset.face = answering ? 'stop' : 'send')) button.replaceChildren(icon(button.dataset.face));
  button.setAttribute('aria-label', answering ? 'Stop' : label);
}

const FILE = /^(image\/|application\/pdf$|text\/)/;

/** `send({ message, lesson, picture })` hands it to the tutor; false means it was not taken, and the box keeps it. `stop()` ends the answer under way. */
export function askBox({ courseId = () => null, placeholder = 'Ask anything', send, stop }) {
  let file = null, lesson = false, busy = false, answering = false;
  const text = h('textarea', { rows: 1, 'aria-label': 'Your message', oninput: () => { autoGrow(text, 220); sync(); } });
  const err = h('p', { class: 'error small', role: 'alert', hidden: true });
  const fail = (m) => { err.textContent = m; err.hidden = !m; };
  const held = (what) => h('div', { class: 'ask-file', hidden: true }, what), drop = (label, onclick) => h('button', { class: 'icon-btn', 'aria-label': label, onclick }, icon('close'));
  const picked = held(), asLesson = held([icon('play'), h('span', {}, 'As a lesson'), drop('Just answer it', () => setLesson(false))]);
  const setLesson = (on) => { lesson = on; asLesson.hidden = !on; text.focus({ preventScroll: true }); sync(); };
  const choose = (f) => {
    if (f && !FILE.test(f.type) && !/\.(txt|md|heic)$/i.test(f.name)) return fail('Use a photo, a scan, a PDF or a text file.');
    file = f; fail(''); picked.hidden = !f;
    if (f) picked.replaceChildren(f.type.startsWith('image/') ? h('img', { src: URL.createObjectURL(f), alt: '', onload: (e) => URL.revokeObjectURL(e.target.src) }) : icon('pdf'), h('span', {}, f.name), drop('Remove the file', () => { choose(null); text.focus(); }));
    sync();
  };
  const pick = (attrs) => h('input', { type: 'file', hidden: true, ...attrs, onchange: (e) => { if (e.target.files[0]) choose(e.target.files[0]); e.target.value = ''; } });
  const input = pick({ accept: 'image/*,application/pdf,.txt,.md' }), camera = pick({ accept: 'image/*', capture: 'environment' });
  const add = h('button', { class: 'icon-btn', 'aria-label': 'Add a photo or a file, or make it a lesson', 'aria-haspopup': 'menu', onclick: () => menu(add, [
    { icon: 'file', label: 'Photo or file', hint: 'Slides, a syllabus, a past exam', onclick: () => input.click() },
    ...(matchMedia('(pointer: coarse)').matches ? [{ icon: 'camera', label: 'Take a photo', onclick: () => camera.click() }] : []),
    { icon: 'play', label: 'Make it a lesson', hint: 'Drawn and narrated, about ten minutes', on: lesson, radio: true, onclick: () => setLesson(!lesson) }], { label: 'Add' }) }, icon('plus'));
  const go = h('button', { class: 'icon-btn send', type: 'submit', onclick: (e) => { if (answering) { e.preventDefault(); stop(); } } });
  function sync() {
    go.disabled = !answering && (busy || (!file && !text.value.trim()));
    sendFace(go, answering, lesson ? 'Make the lesson' : 'Ask');
    text.placeholder = lesson ? 'A topic, or a whole problem' : file ? 'What do you want to know about it?' : placeholder;
  }

  const el = h('form', { class: 'ask', onsubmit: async (e) => {
    e.preventDefault();
    const message = text.value.trim(), f = file;
    if (busy || answering || (!f && !message)) return;
    busy = true; sync(); fail('');
    try {
      if (f && (lesson || !f.type.startsWith('image/'))) await sendFile(f, { note: message, lesson, courseId: courseId() });
      else {
        const picture = f && await workPhoto(f);
        text.value = ''; choose(null); autoGrow(text, 220);
        if (await send({ message, lesson, picture }) === false) { text.value = message; choose(f); autoGrow(text, 220); }
      }
    } catch (x) { fail(friendly(x)); } finally { busy = false; sync(); }
  } }, picked, asLesson, h('div', { class: 'ask-row' }, add, text, go), input, camera, err);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); el.requestSubmit(); } });
  text.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f) { e.preventDefault(); choose(f); } });
  ['dragenter', 'dragover'].forEach((ev) => el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.remove('over'); }));
  el.addEventListener('drop', (e) => { if (e.dataTransfer.files[0]) choose(e.dataTransfer.files[0]); });
  sync();
  return { el, text, lock: (on) => { answering = on; sync(); } };
}
