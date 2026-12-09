// Shared ask/upload composer used on home and course pages.
import { autoGrow, h, icon, menu } from './dom.js';
import { sendQuestion } from './sheets.js';
import { LONG, friendly, getSetting, store } from './store.js';

const FILE = /^(image\/|application\/pdf$|text\/)/;

export function askBox({ courseId = null, placeholder = 'Type or paste a question', onAsk = null } = {}) {
  let file = null, explanation = getSetting('explanation') || 'teach', busy = false;
  const text = h('textarea', { rows: 1, placeholder, 'aria-label': onAsk ? 'Your message' : 'Your question', oninput: () => { autoGrow(text, 220); sync(); } });
  const picked = h('div', { class: 'ask-file', hidden: true });
  const err = h('p', { class: 'error small', role: 'alert', hidden: true });
  const fail = (m) => { err.textContent = m; err.hidden = false; };
  const choose = (f) => {
    if (!f) return;
    if (!FILE.test(f.type) && !/\.(txt|md)$/i.test(f.name)) return fail('That file cannot be read. Use a photo, a scan, a PDF or text.');
    file = f; err.hidden = true; picked.hidden = false;
    picked.replaceChildren(icon(f.type === 'application/pdf' ? 'pdf' : 'file'), h('span', {}, f.name), h('small', { class: 'mono' }, `${(f.size / 1024 / 1024).toFixed(1)} MB`),
      h('button', { class: 'icon-btn', 'aria-label': 'Remove the file', onclick: () => { file = null; picked.hidden = true; sync(); text.focus(); } }, icon('close')));
    sync();
  };
  const pick = (attrs) => h('input', { type: 'file', hidden: true, ...attrs, onchange: (e) => { choose(e.target.files[0]); e.target.value = ''; } });
  const input = pick({ accept: 'image/*,application/pdf,.txt,.md' }), camera = pick({ accept: 'image/*', capture: 'environment' });
  const kind = h('button', { class: 'ask-kind', 'aria-haspopup': 'menu', onclick: () => menu(kind,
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
    if (onAsk && !file) return onAsk(t, {});
    try { await sendQuestion({ file, text: t, explanation, courseId }); }
    catch (x) { fail(friendly(x)); busy = false; box.classList.remove('busy'); sync(); }
  } }, text, picked,
  h('div', { class: 'ask-tools' },
    h('button', { class: 'ask-tool', onclick: () => input.click() }, icon('upload'), h('span', {}, 'Photo or PDF')),
    h('button', { class: 'ask-tool cam', 'aria-label': 'Take a photo', onclick: () => camera.click() }, icon('camera')),
    kind, send),
  input, camera, err);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); box.requestSubmit(); } });
  text.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f) { e.preventDefault(); choose(f); } });
  ['dragenter', 'dragover'].forEach((ev) => box.addEventListener(ev, (e) => { e.preventDefault(); box.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => box.addEventListener(ev, (e) => { e.preventDefault(); box.classList.remove('over'); }));
  box.addEventListener('drop', (e) => choose(e.dataTransfer.files[0]));
  sync();
  return box;
}
