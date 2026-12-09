// Modal sheets (settings, help, new question, account, concept detail, confirm/rename) and the library drawer.
import { cleanQText, fill, h, icon, rich, toast } from './dom.js';
import { go } from './main.js';
import { LABEL, LONG, api, currentSettings, fetchConceptDetail, friendly, getSetting, loadAccount, logout, refresh, setSetting, setTheme, store, switchPlan, theme, titleOf } from './store.js';

const layer = () => document.getElementById('layer');

export function sheet({ title, body, foot, label }) {
  const prev = document.activeElement;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', esc); prev?.focus?.(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'scrim', onclick: close }),
    h('section', { class: 'sheet', tabindex: -1, role: 'dialog', 'aria-modal': 'true', 'aria-label': label || title },
      h('header', { class: 'sheet-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('div', { class: 'sheet-body' }, body),
      foot ? h('footer', { class: 'sheet-foot' }, foot) : null));
  layer().append(wrap);
  document.addEventListener('keydown', esc);
  setTimeout(() => wrap.querySelector('.sheet')?.focus({ preventScroll: true }), 50);
  return close;
}

export function confirmSheet({ title, message, cancel = 'Keep it', confirm = 'Remove', disabled = false, onConfirm }) {
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const goBtn = h('button', { class: 'btn primary', disabled, onclick: async () => {
    goBtn.disabled = true;
    try { await onConfirm(); close(); } catch (e) { err.textContent = friendly(e); err.hidden = false; goBtn.disabled = false; }
  } }, confirm);
  const close = sheet({ title, body: [h('p', { style: { margin: 0 } }, message), err], foot: [h('button', { class: 'btn quiet', onclick: () => close() }, cancel), goBtn] });
}

export function renamePrompt({ title, label, value, onSave }) {
  const input = h('input', { class: 'input', type: 'text', value, maxlength: 80, 'aria-label': label });
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const save = async () => { try { await onSave(input.value); close(); } catch (e) { err.textContent = friendly(e); err.hidden = false; } };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const close = sheet({ title, body: [label ? h('label', { class: 'field' }, h('span', {}, label), input) : input, err],
    foot: [h('button', { class: 'btn quiet', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save')] });
  setTimeout(() => { input.focus(); input.select(); }, 80);
}

// Settings
function control(s, onChange) {
  const v = getSetting(s.key) ?? s.default;
  if (s.type === 'boolean') {
    return h('label', { class: 'switch' }, h('span', {}, s.label),
      h('input', { type: 'checkbox', role: 'switch', checked: !!v, onchange: (e) => { setSetting(s.key, e.target.checked); onChange?.(e.target.checked); } }));
  }
  if (s.type === 'number') {
    const out = h('output', {}, `${v}×`);
    return h('label', { class: 'range-row' }, h('span', { class: 'top' }, h('span', {}, s.label), out),
      h('input', { type: 'range', 'aria-label': s.label, min: s.min, max: s.max, step: s.step, value: v,
        oninput: (e) => { out.textContent = `${e.target.value}×`; setSetting(s.key, Number(e.target.value)); } }),
      s.hint ? h('small', { class: 'muted small' }, s.hint) : null);
  }
  if (s.key === 'gaps') {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': s.label }), hint = h('small', { class: 'muted small' }, s.choices[v]?.hint || '');
    const draw = () => fill(seg, Object.entries(s.choices).map(([k, c]) => h('button', { 'aria-pressed': String(getSetting(s.key) === k),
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
  } }, Object.entries(s.choices).map(([k, c]) => h('option', { value: k, selected: k === v }, s.key === 'voice' && c.hint ? `${c.label} — ${c.hint}` : c.label[0].toUpperCase() + c.label.slice(1))),
  s.allowText ? h('option', { value: '__custom', selected: custom }, 'Custom…') : null);
  return h('label', { class: 'field' }, h('span', {}, s.label), sel, text, s.key === 'voice' || s.key === 'tone' ? null : hint);
}

export function openSettings({ onPencilOnlyChange } = {}) {
  const by = (keys) => keys.map((k) => store.settings.find((s) => s.key === k)).filter(Boolean).map((s) => control(s));
  const themeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Appearance' });
  const drawTheme = () => fill(themeSeg, [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([k, label]) =>
    h('button', { 'aria-pressed': String(theme() === k), onclick: () => { setTheme(k); drawTheme(); } }, label)));
  drawTheme();
  const close = sheet({
    title: 'Settings',
    body: [
      h('div', { class: 'group' }, h('h3', {}, 'Voice'), h('div', { class: 'rows' }, by(['voice', 'tone', 'speed', 'gaps']))),
      h('div', { class: 'group' }, h('h3', {}, 'Lesson'), h('div', { class: 'rows' }, by(['subtitles', 'pauses', 'pauseLength', 'recap']))),
      h('div', { class: 'group' }, h('h3', {}, 'Board'), h('div', { class: 'rows' }, control({ key: 'pencilOnly', type: 'boolean', label: 'Write with Apple Pencil only' }, onPencilOnlyChange))),
      h('div', { class: 'group' }, h('h3', {}, 'Appearance'), h('div', { class: 'rows' }, h('div', { class: 'field' }, themeSeg))),
      h('button', { class: 'btn secondary', onclick: () => { close(); openHelp(); } }, icon('help'), 'How it works'),
      h('p', { class: 'muted small', style: { margin: 0 } }, 'Voice and lesson settings apply to the next lesson you make. Playback speed and subtitles of the lesson you are watching are in its controls.'),
    ],
    foot: [h('form', { method: 'post', action: '/logout', class: 'grow' }, h('button', { class: 'btn quiet sm', type: 'submit' }, icon('logout'), 'Sign out')),
      h('button', { class: 'btn primary', onclick: () => close() }, 'Done')],
  });
}

export const SHORTCUTS = [['Space', 'Play or pause'], ['← →', 'Back or forward 5 seconds'], ['[  ]', 'Slower or faster'], ['N  P', 'Next or previous board'],
  ['C', 'Subtitles on or off'], ['W', 'Write on the board'], ['T', 'Show or hide the tutor'], ['F', 'Full screen'], ['?', 'This list']];
export const keyList = () => h('dl', { class: 'keys' }, SHORTCUTS.flatMap(([k, d]) => [h('dt', {}, ...k.split('  ').map((x) => h('kbd', {}, x))), h('dd', {}, d)]));

export function openHelp() {
  const items = [
    ['Pause and try', 'The lesson stops for you to predict or work a step. Continue when you are ready.'],
    ['Write on the board', 'The Apple Pencil always writes. With a finger, turn on Write in the controls. Colours, highlighter, eraser and undo appear while you write.'],
    ['Circle to ask', 'Draw a loop around anything on the board, with the Pencil or after tapping Circle to ask, and the tutor answers about just that.'],
    ['Check my work', 'Write your working on the board, then ask the tutor to check it. It marks what is right and what is not.'],
    ['Another way, Slower, Quiz me', 'Ask the tutor for a new board after this one, this board again more slowly, or practice questions. Your original lesson is always kept; Versions switches added boards on or off.'],
    ['Study sheet', 'The boards you wrote on or asked about, with the tutor’s explanations, to print or save as a PDF.'],
    ['Numbers', 'A green underline means the number was computed by code. A dotted amber one could not be checked: check it yourself.'],
  ];
  const close = sheet({ title: 'How it works',
    body: [h('ul', { class: 'help-list' }, items.map(([t, s]) => h('li', {}, h('b', {}, t), h('span', {}, s)))), h('div', { class: 'group' }, h('h3', {}, 'Keys'), keyList())],
    foot: h('button', { class: 'btn primary', onclick: () => close() }, 'Done') });
}

// New question & upload helpers
export function typePicker(value, onChange) {
  const box = h('div', { class: 'types', role: 'radiogroup', 'aria-label': 'Explanation' });
  const draw = () => fill(box, Object.entries(store.styles).map(([k, s]) => h('button', {
    class: 'type', role: 'radio', 'aria-pressed': String(value === k), 'aria-checked': String(value === k),
    onclick: () => { value = k; onChange(k); draw(); },
  }, h('b', {}, LONG[k] || s.name), h('span', {}, `${s.minutes[0]}–${s.minutes[1]} min`))));
  draw();
  return box;
}

export async function sendQuestion({ file = null, text = '', explanation, courseId = null, onSent = null }) {
  setSetting('explanation', explanation);
  const form = new FormData();
  if (file) form.append('file', await compressUploadImage(file)); else form.append('text', text);
  form.append('settings', JSON.stringify({ ...currentSettings(), explanation }));
  if (courseId != null) form.append('course', courseId);
  const { id } = await api('/api/jobs', { method: 'POST', body: form });
  onSent?.();
  await refresh();
  go(`/u/${id}?new=1`);
}

async function compressUploadImage(file, maxSide = 1600, quality = 0.85) {
  if (!file || !String(file.type || '').startsWith('image/') || file.size <= 400 * 1024) return file;
  try {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
      const w = img.naturalWidth || img.width, hh = img.naturalHeight || img.height;
      if (!w || !hh) return file;
      const scale = Math.min(1, maxSide / Math.max(w, hh));
      if (scale === 1 && file.type === 'image/jpeg') return file;
      const canvas = h('canvas', { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(hh * scale)) });
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], String(file.name || 'upload.jpg').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
    } finally { URL.revokeObjectURL(url); }
  } catch { return file; }
}

export function openNewQuestion() {
  let file = null, explanation = getSetting('explanation') || 'teach';
  const input = h('input', { type: 'file', accept: 'image/*,application/pdf,.txt,.md', hidden: true, onchange: (e) => e.target.files[0] && choose(e.target.files[0]) });
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: (e) => e.target.files[0] && choose(e.target.files[0]) });
  const dropText = h('div', { class: 'file' }, h('div', {}, h('b', {}, 'Choose a photo, scan or PDF'), h('div', { class: 'muted small' }, 'or drop it here · up to 20 MB')));
  const drop = h('div', { class: 'drop', role: 'button', tabindex: 0, onclick: () => input.click(), onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && input.click() }, icon('upload'), dropText);
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => e.dataTransfer.files[0] && choose(e.dataTransfer.files[0]));
  const text = h('textarea', { class: 'input', rows: 4, placeholder: 'Paste the question, its options and any data given with it' });
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const choose = (f) => { file = f; fill(dropText, h('div', { class: 'cover' }, icon(f.type === 'application/pdf' ? 'pdf' : 'file')), h('div', {}, h('b', {}, f.name), h('div', { class: 'muted small' }, `${(f.size / 1024 / 1024).toFixed(1)} MB · tap to change`))); };
  const goBtn = h('button', { class: 'btn primary', onclick: submit }, 'Read the questions');
  async function submit() {
    err.hidden = true;
    const t = text.value.trim();
    if (!file && !t) { err.textContent = 'Add a file or paste the question first.'; err.hidden = false; return; }
    goBtn.disabled = true; goBtn.textContent = 'Uploading…';
    try { await sendQuestion({ file, text: t, explanation, onSent: () => close() }); }
    catch (e) { err.textContent = friendly(e); err.hidden = false; goBtn.disabled = false; goBtn.textContent = 'Read the questions'; }
  }
  const close = sheet({
    title: 'New question',
    body: [h('div', { class: 'field' }, h('span', {}, 'How should it be explained?'), typePicker(explanation, (k) => { explanation = k; })), drop, input, camera,
      h('button', { class: 'btn secondary', onclick: () => camera.click() }, icon('camera'), 'Take a photo'), h('div', { class: 'or' }, 'or paste it'), text, err],
    foot: [h('span', { class: 'muted small grow' }, 'One question starts at once; with several, you pick.'), goBtn],
  });
}

// Library drawer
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
      tree.append(h('button', { class: current.job === j.id && current.part === part ? 'now' : '', onclick: () => nav(`/l/${j.id}/${part}`) },
        h('span', { class: 'qn' }, qLabel(l.qid, q)), h('span', { class: 'grow' }, rich(cleanQText(q?.text?.split('\n')[0] || ''))), h('span', { class: 'chip' }, LABEL[l.explanation])));
    }
    if ((j.questions || []).length > 1 || !lessons.length) {
      tree.append(h('button', { onclick: () => nav(`/u/${j.id}`) }, icon('layers'),
        h('span', { class: 'grow' }, j.kind === 'topic' ? 'Lesson page' : `All ${j.questions?.length || ''} questions`), icon('chevron')));
    }
  }
  const scrim = h('div', { class: 'scrim', onclick: close });
  const drawer = h('aside', { class: 'drawer', role: 'dialog', 'aria-label': 'Library' },
    h('header', { class: 'drawer-head' }, h('b', {}, 'Library'),
      h('button', { class: 'btn soft sm', onclick: () => { close(); openNewQuestion(); } }, icon('plus'), 'New'),
      h('button', { class: 'icon-btn', 'aria-label': 'Home', onclick: () => nav('/') }, icon('home')),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))), tree);
  layer().append(scrim, drawer);
  document.addEventListener('keydown', esc);
  drawer.querySelector('.now')?.scrollIntoView({ block: 'center' });
}

export function qLabel(qid, q = null) {
  if (q?.teach) return 'Lesson';
  if (Number.isInteger(q?.number) && q.number > 0 && q.number < 1000) return `Q${q.number}`;
  const m = /^(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.):]\s+/i.exec(String(q?.text || '').trim());
  return m && Number(m[1]) > 0 && Number(m[1]) < 1000 ? `Q${Number(m[1])}` : `Q${Number(String(qid).replace(/\D/g, '')) || qid}`;
}

// Account & concept sheets
function formatDue(ms) {
  if (!ms) return 'Not scheduled yet';
  const d = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  return d <= 0 ? 'Due today' : d === 1 ? 'Due tomorrow' : d < 7 ? `Due in ${d} days` : `Due ${new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

const usageMeter = (label, used, limit, unlimited = false) => {
  const pct = unlimited ? 100 : (limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0);
  return h('div', { class: `usage-bar ${!unlimited && limit > 0 && used >= limit ? 'full' : ''}` },
    h('div', { class: 'usage-head' }, h('span', {}, label), h('b', { class: 'tabular' }, unlimited ? `${used ?? 0} used · Unlimited` : `${used ?? 0} / ${limit ?? 0}`)),
    h('div', { class: 'meter' }, h('i', { style: { width: `${pct}%` } })));
};

const skel = (px) => h('div', { class: 'skeleton', style: { height: `${px}px`, borderRadius: 'var(--r-md)' } });

export function openAccountSheet() {
  const wrapBody = h('div', { class: 'account-sheet' }), err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  let busyPlan = null;
  const draw = () => {
    const acc = store.account;
    if (!acc) return fill(wrapBody, skel(72), skel(140));
    const planId = (acc.plan?.id || 'free').toLowerCase(), isOwner = planId === 'owner' || acc.user?.role === 'owner';
    const u = acc.usage || {}, plans = Array.isArray(acc.plans) ? acc.plans : [];
    const avg = (arr) => (arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1) : null);
    const liveMetrics = (store.jobs || []).flatMap((j) => Object.values(j.lessons || {}))
      .map((l) => ({ first: l.end?.firstBoard ?? l.timeline?.['first board'] ?? null, stall: l.end?.stall ?? l.timeline?.['mid-lesson stall'] ?? null }))
      .filter((m) => m.stall != null || m.first != null);
    const avgFirst = avg(liveMetrics.map((m) => m.first).filter((x) => typeof x === 'number'));
    const avgStall = avg(liveMetrics.map((m) => m.stall).filter((x) => typeof x === 'number'));
    fill(wrapBody,
      h('div', { class: 'account-head card' },
        h('div', { class: 'account-id' }, h('b', {}, acc.user?.email || (isOwner ? 'Owner' : 'Student')), h('span', { class: 'muted small' }, isOwner ? 'Workspace owner · Full access' : 'Signed in')),
        h('span', { class: `chip ${isOwner || planId === 'pro' ? 'good' : 'accent'}` }, acc.plan?.name || 'Free')),
      h('div', { class: 'group' }, h('h3', {}, 'Usage & Savings'), h('div', { class: 'usage-list' },
        usageMeter('Monthly Lessons', u.lessonsMonth ?? 0, acc.plan?.monthlyLessons ?? null, isOwner || acc.plan?.monthlyLessons == null),
        usageMeter('Daily Tutor Turns', u.tutorDay ?? 0, acc.plan?.dailyTutorTurns ?? null, isOwner || acc.plan?.dailyTutorTurns == null),
        liveMetrics.length ? h('div', { class: 'savings-stat' }, h('span', { class: 'savings-badge' }, icon('clock'), 'Playback smoothness'),
          h('b', { class: 'tabular' }, [avgFirst != null && `avg ${avgFirst}s first board`, avgStall != null && `${avgStall}s wait`].filter(Boolean).join(' · '))) : null,
        h('div', { class: 'savings-stat' }, h('span', { class: 'savings-badge' }, icon('sparkle'), 'Smart Cache + Question Bank'),
          h('b', { class: 'tabular' }, `$${Number(u.savedUsd || 0).toFixed(2)} est. saved`, h('small', { class: 'muted' }, ` (${u.lessonsCachedMonth ?? 0} cached · ${u.bankHitsMonth ?? 0} banked)`))))),
      !isOwner && plans.length ? h('div', { class: 'group' }, h('h3', {}, 'Plan'), h('div', { class: 'plan-grid' }, plans.map((p) => {
        const active = planId === p.id;
        return h('div', { class: `plan-card ${active ? 'active' : ''}` },
          h('div', { class: 'plan-top' }, h('b', {}, p.name), p.price ? h('span', { class: 'muted small tabular' }, p.price) : null),
          h('ul', { class: 'plan-features' }, (p.features || []).slice(0, 3).map((f) => h('li', {}, f))),
          acc.canSwitchPlan ? h('button', { class: `btn sm block ${active ? 'quiet' : 'primary'}`, disabled: active || busyPlan !== null, onclick: async () => {
            err.hidden = true; busyPlan = p.id; draw();
            try { await switchPlan(p.id); toast(`Switched to ${p.name}.`); } catch (e) { err.textContent = friendly(e); err.hidden = false; } finally { busyPlan = null; draw(); }
          } }, busyPlan === p.id ? 'Switching…' : active ? 'Current plan' : `Switch to ${p.name}`) : (active ? h('span', { class: 'chip good' }, 'Current plan') : null));
      }))) : null, err);
  };
  const close = sheet({ title: 'Account & Plan', body: wrapBody,
    foot: [h('button', { class: 'btn quiet sm grow', onclick: logout }, icon('logout'), 'Sign out'), h('button', { class: 'btn primary', onclick: () => close() }, 'Done')] });
  draw();
  if (!store.account) loadAccount().then(draw);
  return close;
}

const CONCEPT_STATUS = { secure: 'Secure', learning: 'Learning', shaky: 'Shaky', new: 'New' };
const CONCEPT_TONE = { secure: 'good', learning: 'accent', shaky: 'warn', new: '' };

export function openConceptSheet(name) {
  const wrapBody = h('div', { class: 'concept-sheet' });
  let closeSheet = () => {};
  fill(wrapBody, skel(64), skel(110));
  closeSheet = sheet({ title: name, body: wrapBody,
    foot: [h('button', { class: 'btn quiet', onclick: () => closeSheet() }, 'Close'),
      h('button', { class: 'btn primary', onclick: () => { closeSheet(); go(`/review?concept=${encodeURIComponent(name)}`); } }, icon('quiz'), 'Drill this concept')] });
  fetchConceptDetail(name).then((d) => {
    const pct = Math.round(Math.max(0, Math.min(1, Number(d?.mastery ?? 0))) * 100);
    const status = d?.status || (pct >= 80 ? 'secure' : pct >= 45 ? 'learning' : 'shaky');
    const mistakes = d?.mistakes || d?.recentMistakes || [], lessons = d?.lessons || d?.sources || [];
    fill(wrapBody,
      h('div', { class: `concept-summary card ${status}` },
        h('div', { class: 'concept-top' }, h('div', { class: 'concept-stat' }, h('span', { class: 'muted small' }, 'Mastery estimate'), h('b', { class: 'tabular' }, `${pct}%`)),
          h('span', { class: `chip ${CONCEPT_TONE[status] || ''}` }, CONCEPT_STATUS[status] || status)),
        h('div', { class: 'meter' }, h('i', { style: { width: `${pct}%` } })),
        h('div', { class: 'concept-due small muted' }, icon('clock'), ' ', formatDue(d?.due))),
      mistakes.length ? h('div', { class: 'group' }, h('h3', {}, 'Recent computed mistakes'),
        h('ul', { class: 'concept-mistakes' }, mistakes.slice(0, 5).map((m) => h('li', {}, icon('help'),
          h('span', {}, typeof m === 'string' ? m : (m.mistake || m.category || m.text || ''), typeof m === 'object' && m.count > 1 ? h('b', { class: 'muted' }, ` (${m.count}×)`) : null))))) : null,
      lessons.length ? h('div', { class: 'group' }, h('h3', {}, 'Source lessons'),
        h('div', { class: 'concept-sources' }, lessons.map((l) => h('button', { class: 'concept-source', onclick: () => { closeSheet(); go(`/l/${l.job}/${l.part}`); } },
          l.qid ? h('span', { class: 'qn' }, qLabel(l.qid)) : null, h('span', { class: 'grow' }, l.title || 'Open lesson'),
          l.explanation ? h('span', { class: 'chip' }, LABEL[l.explanation] || l.explanation) : null, icon('chevron'))))) : null);
  }).catch((e) => fill(wrapBody, h('div', { class: 'empty' }, h('b', {}, 'Could not load concept details'), friendly(e))));
  return closeSheet;
}
