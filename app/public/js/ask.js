// The ask box: where everything starts. On the home page what is typed goes to the study agent (agent.js); a file, or
// anything on a course's page, is a question: type or paste it, or attach a photo, a scan or a PDF (the button, a drop or a
// paste); it is read at once and opens as a question set. How a question is explained is chosen only where a question is
// sent: with words for the agent there is no picker (the agent uses the student's usual way, or the one they ask for). On a course's page it is filed under that course.
import { h, icon, menu } from './dom.js';
import { sendQuestion } from './sheets.js';
import { LONG, friendly, getSetting, store } from './store.js';

const FILE = /^(image\/|application\/pdf$|text\/)/;

export function askBox({ courseId = null, placeholder = 'Type or paste a question', onAsk = null } = {}) {
  let file = null, explanation = getSetting('explanation') || 'teach', busy = false;
  const text = h('textarea', { rows: 1, placeholder, 'aria-label': onAsk ? 'Your message' : 'Your question', oninput: () => { grow(); sync(); } });
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 220)}px`; };
  const picked = h('div', { class: 'ask-file', hidden: true });
  const err = h('p', { class: 'error small', role: 'alert', hidden: true });
  const choose = (f) => {
    if (!f) return;
    if (!FILE.test(f.type) && !/\.(txt|md)$/i.test(f.name)) { fail('That file cannot be read. Use a photo, a scan, a PDF or text.'); return; }
    file = f;
    err.hidden = true;
    picked.hidden = false;
    picked.replaceChildren(icon(f.type === 'application/pdf' ? 'pdf' : 'file'), h('span', {}, f.name), h('small', { class: 'mono' }, `${(f.size / 1024 / 1024).toFixed(1)} MB`),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove the file', onclick: () => { file = null; picked.hidden = true; sync(); text.focus(); } }, icon('close')));
    sync();
  };
  const fail = (m) => { err.textContent = m; err.hidden = false; };
  const pick = (attrs) => h('input', { type: 'file', hidden: true, ...attrs, onchange: (e) => { choose(e.target.files[0]); e.target.value = ''; } });
  const input = pick({ accept: 'image/*,application/pdf,.txt,.md' }), camera = pick({ accept: 'image/*', capture: 'environment' });
  const kind = h('button', { class: 'ask-kind', type: 'button', 'aria-haspopup': 'menu', onclick: () => menu(kind,
    Object.entries(store.styles).map(([k, s]) => ({ label: LONG[k] || s.name, hint: `${s.minutes[0]}–${s.minutes[1]} min`, radio: true, on: k === explanation,
      onclick: () => { explanation = k; drawKind(); } })), { label: 'How it is explained' }) });
  const drawKind = () => kind.replaceChildren(h('span', {}, LONG[explanation] || explanation), icon('chevron'));
  drawKind();
  const send = h('button', { class: 'btn primary ask-send', type: 'submit', 'aria-label': onAsk ? 'Send' : 'Explain it' }, h('span', {}, onAsk ? 'Ask' : 'Explain it'), icon('send'));
  const sync = () => { send.disabled = busy || (!file && !text.value.trim()); kind.hidden = !!onAsk && !file; send.firstChild.textContent = onAsk && !file ? 'Ask' : 'Explain it'; };
  const box = h('form', { class: 'ask', onsubmit: async (e) => {
    e.preventDefault();
    const t = text.value.trim();
    if (busy || (!file && !t)) return;
    busy = true; err.hidden = true; box.classList.add('busy'); sync();
    // Words alone go to the study agent (where there is one); a file is read as a question, as before.
    if (onAsk && !file) { onAsk(t, {}); return; }
    try { await sendQuestion({ file, text: t, explanation, courseId }); } catch (x) { fail(friendly(x)); busy = false; box.classList.remove('busy'); sync(); }
  } },
    text, picked,
    h('div', { class: 'ask-tools' },
      h('button', { class: 'ask-tool', type: 'button', onclick: () => input.click() }, icon('upload'), h('span', {}, 'Photo or PDF')),
      h('button', { class: 'ask-tool cam', type: 'button', 'aria-label': 'Take a photo', onclick: () => camera.click() }, icon('camera')),
      kind, send),
    input, camera, err);
  // Enter sends where there is a keyboard to hold Shift on; on a touch keyboard it is a new line.
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); box.requestSubmit(); } });
  text.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f) { e.preventDefault(); choose(f); } });
  ['dragenter', 'dragover'].forEach((ev) => box.addEventListener(ev, (e) => { e.preventDefault(); box.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => box.addEventListener(ev, (e) => { e.preventDefault(); box.classList.remove('over'); }));
  box.addEventListener('drop', (e) => choose(e.dataTransfer.files[0]));
  sync();
  return box;
}
