// The one box for talking to the tutor, on every page: words, a photo, a file, and a switch that turns what is asked into
// a narrated lesson. A photo goes to the tutor, who sees what it is; other files, and what a lesson is made from, are read first.
import { autoGrow, h, icon, menu, workPhoto } from './dom.js';
import { sendFile } from './sheets.js';
import { LONG, friendly, getSetting, setSetting, store } from './store.js';

const FILE = /^(image\/|application\/pdf$|text\/)/;

/** `send({ message, lesson, picture })` hands it to the tutor; false means it was not taken, and the box keeps it. */
export function askBox({ courseId = () => null, placeholder = 'Ask anything, or add a photo…', send, cls = '' }) {
  let file = null, lesson = false, style = getSetting('explanation') || 'teach', busy = false;
  const text = h('textarea', { rows: 1, 'aria-label': 'Your message', oninput: () => { autoGrow(text, 220); sync(); } });
  const picked = h('div', { class: 'ask-file', hidden: true }), err = h('p', { class: 'error small', role: 'alert', hidden: true });
  const fail = (m) => { err.textContent = m; err.hidden = !m; };
  const choose = (f) => {
    if (f && !FILE.test(f.type) && !/\.(txt|md|heic)$/i.test(f.name)) return fail('Use a photo, a scan, a PDF or a text file.');
    file = f; fail(''); picked.hidden = !f;
    if (f) picked.replaceChildren(f.type.startsWith('image/') ? h('img', { src: URL.createObjectURL(f), alt: '', onload: (e) => URL.revokeObjectURL(e.target.src) }) : icon('pdf'), h('span', {}, f.name),
      h('button', { class: 'icon-btn', 'aria-label': 'Remove the file', onclick: () => { choose(null); text.focus(); } }, icon('close')));
    sync();
  };
  const pick = (attrs) => h('input', { type: 'file', hidden: true, ...attrs, onchange: (e) => { if (e.target.files[0]) choose(e.target.files[0]); e.target.value = ''; } });
  const input = pick({ accept: 'image/*,application/pdf,.txt,.md' }), camera = pick({ accept: 'image/*', capture: 'environment' });

  const toggle = h('button', { class: 'ask-lesson', title: 'Get a narrated board lesson instead of a written answer', onclick: () => setLesson(!lesson) }, icon('play'), h('span', {}, 'Lesson'));
  const how = h('button', { class: 'ask-how', 'aria-haspopup': 'menu', onclick: () => menu(how, Object.entries(store.styles).map(([k, s]) => ({ label: LONG[k] || s.name, hint: `${s.minutes[0]}–${s.minutes[1]} min`, radio: true, on: k === style,
    onclick: () => { style = k; setSetting('explanation', k); setLesson(true); } })), { label: 'How the lesson explains a problem' }) }, h('span'), icon('chevron'));
  const go = h('button', { class: 'btn primary ask-send', type: 'submit' }, h('span'), icon('send'));
  function setLesson(on) { lesson = on; text.focus({ preventScroll: true }); sync(); }
  function sync() {
    const label = lesson ? 'Make lesson' : 'Ask';
    go.disabled = busy || (!file && !text.value.trim());
    go.firstChild.textContent = label; go.setAttribute('aria-label', label);
    text.placeholder = lesson ? 'What should the lesson teach? A topic or a whole problem…' : file ? 'What is it, or what do you want to know?' : placeholder;
    toggle.setAttribute('aria-pressed', String(lesson));
    how.firstChild.textContent = lesson ? LONG[style] : '';
    how.setAttribute('aria-label', `How the lesson explains: ${LONG[style]}`);
  }

  const el = h('form', { class: `ask ${cls}`.trim(), onsubmit: async (e) => {
    e.preventDefault();
    const message = text.value.trim(), f = file;
    if (busy || (!f && !message)) return;
    lock(true); fail('');
    try {
      if (f && (lesson || !f.type.startsWith('image/'))) await sendFile(f, { note: message, lesson, explanation: style, courseId: courseId() });
      else {
        const picture = f && await workPhoto(f);
        text.value = ''; choose(null); autoGrow(text, 220);
        if (await send({ message, lesson: lesson ? style : null, picture }) === false) { text.value = message; choose(f); autoGrow(text, 220); }
      }
    } catch (x) { fail(friendly(x)); } finally { lock(false); }
  } }, text, picked,
  h('div', { class: 'ask-tools' },
    h('button', { class: 'ask-tool', 'aria-label': 'Add a photo, slides or an exam', onclick: () => input.click() }, icon('upload'), h('span', {}, 'Photo or file')),
    h('button', { class: 'ask-tool cam', 'aria-label': 'Take a photo', onclick: () => camera.click() }, icon('camera')),
    h('div', { class: 'ask-make', role: 'group', 'aria-label': 'Make a lesson' }, toggle, how), go),
  input, camera, err);
  const lock = (on) => { busy = on; sync(); };
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); el.requestSubmit(); } });
  text.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f) { e.preventDefault(); choose(f); } });
  ['dragenter', 'dragover'].forEach((ev) => el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.remove('over'); }));
  el.addEventListener('drop', (e) => { if (e.dataTransfer.files[0]) choose(e.dataTransfer.files[0]); });
  sync();
  return { el, text, lock };
}
