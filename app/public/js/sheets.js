// Sheets (a centred card on iPad, a bottom sheet on a phone) and the library drawer.
import { $, h, icon, toast } from './dom.js';
import { LABEL, LONG, api, currentSettings, friendly, getSetting, job as jobOf, refresh, setSetting, setTheme, store, theme, titleOf } from './store.js';
import { go } from './main.js';

const layer = () => document.getElementById('layer');

/** Opens a sheet; returns close(). Escape, the scrim and the close button close it. */
export function sheet({ title, body, foot, label }) {
  const close = () => { wrap.remove(); document.removeEventListener('keydown', esc); prev?.focus?.(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const prev = document.activeElement;
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'scrim', onclick: () => close() }),
    h('section', { class: 'sheet', tabindex: -1, role: 'dialog', 'aria-modal': 'true', 'aria-label': label || title },
      h('header', { class: 'sheet-head' }, h('h2', {}, title),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close'))),
      h('div', { class: 'sheet-body' }, body),
      foot ? h('footer', { class: 'sheet-foot' }, foot) : null));
  layer().append(wrap);
  document.addEventListener('keydown', esc);
  // Focus the sheet, not a field in it: on an iPad a focused field would bring up the keyboard.
  setTimeout(() => wrap.querySelector('.sheet')?.focus({ preventScroll: true }), 50);
  return close;
}

// ── settings ──────────────────────────────────────────────────────────────────────────────────────────────────
function control(s, onChange) {
  const v = getSetting(s.key) ?? s.default;
  if (s.type === 'boolean') {
    return h('label', { class: 'switch' }, h('span', {}, s.label),
      h('input', { type: 'checkbox', role: 'switch', checked: !!v, onchange: (e) => {
        setSetting(s.key, e.target.checked);
        onChange?.(e.target.checked);
      } }));
  }
  if (s.type === 'number') {
    const out = h('output', {}, `${v}×`);
    return h('label', { class: 'range-row' }, h('span', { class: 'top' }, h('span', {}, s.label), out),
      h('input', { type: 'range', 'aria-label': s.label, min: s.min, max: s.max, step: s.step, value: v,
        oninput: (e) => { out.textContent = `${e.target.value}×`; setSetting(s.key, Number(e.target.value)); } }),
      s.hint ? h('small', { class: 'muted small' }, s.hint) : null);
  }
  if (s.key === 'gaps') {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': s.label });
    const hint = h('small', { class: 'muted small' }, s.choices[v]?.hint || '');
    const draw = () => seg.replaceChildren(...Object.entries(s.choices).map(([k, c]) => h('button', { type: 'button', 'aria-pressed': String(getSetting(s.key) === k),
      onclick: () => { setSetting(s.key, k); hint.textContent = c.hint || ''; draw(); } }, c.label)));
    draw();
    return h('div', { class: 'field' }, h('span', {}, s.label), seg, hint);
  }
  const custom = s.allowText && !(v in s.choices);
  const text = s.allowText ? h('input', { class: 'input', type: 'text', value: custom ? v : '', placeholder: 'Describe the tone, e.g. relaxed older student',
    hidden: !custom, maxlength: 200, oninput: (e) => setSetting(s.key, e.target.value) }) : null;
  const hint = h('small', {}, s.choices[v]?.hint || (custom ? s.hint : '') || '');
  const sel = h('select', { class: 'input', onchange: (e) => {
    if (e.target.value === '__custom') { text.hidden = false; text.focus(); setSetting(s.key, text.value || 'warm'); hint.textContent = s.hint || ''; }
    else { if (text) text.hidden = true; setSetting(s.key, e.target.value); hint.textContent = s.choices[e.target.value]?.hint || ''; }
  } }, Object.entries(s.choices).map(([k, c]) => h('option', { value: k, selected: k === v },
    s.key === 'voice' && c.hint ? `${c.label} — ${c.hint}` : c.label[0].toUpperCase() + c.label.slice(1))),
  s.allowText ? h('option', { value: '__custom', selected: custom }, 'Custom…') : null);
  return h('label', { class: 'field' }, h('span', {}, s.label), sel, text, s.key === 'voice' ? null : hint);
}

export function openSettings({ onPencilOnlyChange } = {}) {
  const by = (keys) => keys.map((k) => store.settings.find((s) => s.key === k)).filter(Boolean).map((s) => control(s));
  const themeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Appearance' });
  const drawTheme = () => themeSeg.replaceChildren(...[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([k, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(theme() === k), onclick: () => { setTheme(k); drawTheme(); } }, label)));
  drawTheme();
  const close = sheet({
    title: 'Settings',
    body: [
      h('div', { class: 'group' }, h('h3', {}, 'Voice'), h('div', { class: 'rows' }, by(['voice', 'tone', 'speed', 'gaps']))),
      h('div', { class: 'group' }, h('h3', {}, 'Lesson'), h('div', { class: 'rows' }, by(['subtitles', 'pauses', 'pauseLength', 'practice', 'recap']))),
      h('div', { class: 'group' }, h('h3', {}, 'Board'), h('div', { class: 'rows' },
        control({ key: 'pencilOnly', type: 'boolean', label: 'Write with Apple Pencil only' }, onPencilOnlyChange))),
      h('div', { class: 'group' }, h('h3', {}, 'Appearance'), h('div', { class: 'rows' }, h('div', { class: 'field' }, themeSeg))),
      h('button', { class: 'btn secondary', type: 'button', onclick: () => { close(); openHelp(); } }, icon('help'), 'How it works'),
      h('p', { class: 'muted small', style: { margin: 0 } }, 'Voice and lesson settings apply to the next lesson you make. Playback speed and subtitles of the lesson you are watching are in its controls.'),
    ],
    foot: [h('form', { method: 'post', action: '/logout', class: 'grow' }, h('button', { class: 'btn quiet sm', type: 'submit' }, icon('logout'), 'Sign out')),
      h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Done')],
  });
}

/** What the product can do that is not obvious at a glance, and the keys. */
export function openHelp() {
  const item = (title, text) => h('li', {}, h('b', {}, title), h('span', {}, text));
  const close = sheet({ title: 'How it works', body: [
    h('ul', { class: 'help-list' },
      item('Pause and try', 'The lesson stops for you to predict or work a step. Continue when you are ready.'),
      item('Write on the board', 'The Apple Pencil always writes. With a finger, turn on Write in the controls. Colours, highlighter, eraser and undo appear while you write.'),
      item('Circle to ask', 'Draw a loop around anything on the board, with the Pencil or after tapping Circle to ask, and the tutor answers about just that.'),
      item('Check my work', 'Write your working on the board, then ask the tutor to check it. It marks what is right and what is not.'),
      item('Another way, Slower, Quiz me', 'Ask the tutor for a new board after this one, this board again more slowly, or practice questions. Your original lesson is always kept; Versions switches added boards on or off.'),
      item('Study sheet', 'The boards you wrote on or asked about, with the tutor’s explanations, to print or save as a PDF.'),
      item('Numbers', 'A green underline means the number was computed by code. A dotted amber one could not be checked: check it yourself.')),
    h('div', { class: 'group' }, h('h3', {}, 'Keys'), keyList())],
    foot: h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Done') });
}
export const SHORTCUTS = [['Space', 'Play or pause'], ['← →', 'Back or forward 5 seconds'], ['[  ]', 'Slower or faster'], ['N  P', 'Next or previous board'],
  ['C', 'Subtitles on or off'], ['W', 'Write on the board'], ['T', 'Show or hide the tutor'], ['F', 'Full screen'], ['?', 'This list']];
export const keyList = () => h('dl', { class: 'keys' }, SHORTCUTS.flatMap(([k, d]) => [h('dt', {}, ...k.split('  ').map((x) => h('kbd', {}, x))), h('dd', {}, d)]));

// ── a new question ────────────────────────────────────────────────────────────────────────────────────────────
export function typePicker(value, onChange) {
  const box = h('div', { class: 'types', role: 'radiogroup', 'aria-label': 'Explanation' });
  const draw = () => box.replaceChildren(...Object.entries(store.styles).map(([k, s]) => h('button', {
    type: 'button', class: 'type', role: 'radio', 'aria-pressed': String(value === k), 'aria-checked': String(value === k),
    onclick: () => { value = k; onChange(k); draw(); },
  }, h('b', {}, LONG[k] || s.name), h('span', {}, `${s.minutes[0]}–${s.minutes[1]} min`))));
  draw();
  return box;
}

export function openNewQuestion() {
  let file = null, explanation = getSetting('explanation') || 'teach';
  const input = h('input', { type: 'file', accept: 'image/*,application/pdf,.txt,.md', hidden: true, onchange: (e) => e.target.files[0] && choose(e.target.files[0]) });
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: (e) => e.target.files[0] && choose(e.target.files[0]) });
  const dropText = h('div', { class: 'file' });
  const idle = () => dropText.replaceChildren(h('div', {}, h('b', {}, 'Choose a photo, scan or PDF'), h('div', { class: 'muted small' }, 'or drop it here · up to 20 MB')));
  idle();
  const drop = h('div', { class: 'drop', role: 'button', tabindex: 0, onclick: () => input.click(), onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && input.click() },
    icon('upload'), dropText);
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => e.dataTransfer.files[0] && choose(e.dataTransfer.files[0]));
  const text = h('textarea', { class: 'input', rows: 4, placeholder: 'Paste the question, its options and any data given with it' });
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  function choose(f) {
    file = f;
    dropText.replaceChildren(h('div', { class: 'cover' }, icon(f.type === 'application/pdf' ? 'pdf' : 'file')),
      h('div', {}, h('b', {}, f.name), h('div', { class: 'muted small' }, `${(f.size / 1024 / 1024).toFixed(1)} MB · tap to change`)));
  }
  const go_ = h('button', { class: 'btn primary', type: 'button', onclick: submit }, 'Read the questions');
  async function submit() {
    err.hidden = true;
    const t = text.value.trim();
    if (!file && !t) { err.textContent = 'Add a file or paste the question first.'; err.hidden = false; return; }
    setSetting('explanation', explanation);
    const form = new FormData();
    if (file) form.append('file', file); else form.append('text', t);
    form.append('settings', JSON.stringify({ ...currentSettings(), explanation }));
    go_.disabled = true;
    go_.textContent = 'Uploading…';
    try {
      const { id } = await api('/api/jobs', { method: 'POST', body: form });
      close();
      await refresh();
      go(`/u/${id}?new=1`);
    } catch (e) { err.textContent = friendly(e); err.hidden = false; go_.disabled = false; go_.textContent = 'Read the questions'; }
  }
  const close = sheet({
    title: 'New question',
    body: [
      h('div', { class: 'field' }, h('span', {}, 'How should it be explained?'), typePicker(explanation, (k) => { explanation = k; })),
      drop, input, camera,
      h('button', { class: 'btn secondary', type: 'button', onclick: () => camera.click() }, icon('camera'), 'Take a photo'),
      h('div', { class: 'or' }, 'or paste it'),
      text,
      err,
    ],
    foot: [h('span', { class: 'muted small grow' }, 'One question starts at once; with several, you pick.'), go_],
  });
}

// ── library drawer ────────────────────────────────────────────────────────────────────────────────────────────
export function openLibrary(current = {}) {
  const close = () => { scrim.remove(); drawer.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const nav = (path) => { close(); go(path); };
  const tree = h('nav', { class: 'tree', 'aria-label': 'Library' });
  for (const j of store.jobs) {
    const lessons = Object.entries(j.lessons || {});
    if (!lessons.length && j.status !== 'ready') continue;
    tree.append(h('h4', { title: titleOf(j) }, titleOf(j)));
    for (const [part, l] of lessons) {
      const q = j.questions?.find((x) => x.id === l.qid);
      tree.append(h('button', { type: 'button', class: current.job === j.id && current.part === part ? 'now' : '', onclick: () => nav(`/l/${j.id}/${part}`) },
        h('span', { class: 'qn' }, qLabel(l.qid)), h('span', { class: 'grow' }, q?.text?.split('\n')[0] || ''), h('span', { class: 'chip' }, LABEL[l.explanation])));
    }
    if ((j.questions || []).length > 1 || !lessons.length) {
      tree.append(h('button', { type: 'button', onclick: () => nav(`/u/${j.id}`) }, icon('layers'),
        h('span', { class: 'grow' }, `All ${j.questions?.length || ''} questions`), icon('chevron')));
    }
  }
  const scrim = h('div', { class: 'scrim', onclick: close });
  const drawer = h('aside', { class: 'drawer', role: 'dialog', 'aria-label': 'Library' },
    h('header', { class: 'drawer-head' }, h('b', {}, 'Library'),
      h('button', { class: 'btn soft sm', type: 'button', onclick: () => { close(); openNewQuestion(); } }, icon('plus'), 'New'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Home', onclick: () => nav('/') }, icon('home')),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close'))),
    tree);
  layer().append(scrim, drawer);
  document.addEventListener('keydown', esc);
  drawer.querySelector('.now')?.scrollIntoView({ block: 'center' });
}

export const qLabel = (qid) => `Q${Number(String(qid).replace(/\D/g, '')) || qid}`;
export { jobOf, toast, $ };
