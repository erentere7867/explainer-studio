// Modal sheets (settings, help, new question, account, concept detail, confirm/rename) and the library drawer.
import { cleanQText, fill, h, icon, rich, scaleImageToCanvas, skel, toast } from './dom.js';
import { go } from './main.js';
import { canNotify, notifying, setNotifying } from './notify.js';
import { LABEL, LONG, api, choosePlan, currentSettings, deleteAccount, fetchConceptDetail, fetchDevMetrics, friendly, getSetting, appStore, inApp, loadAccount, loadOverview, logout, look, manageSubscription, restorePurchases, refresh, saveName, savePassword, setLook, setSetting, setTheme, store, theme, titleOf } from './store.js';

const layer = () => document.getElementById('layer');
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function sheet({ title, body, foot, label, cls = '' }) {
  const prev = document.activeElement;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  const onKey = (e) => {
    if (e.key === 'Escape') return close();
    if (e.key !== 'Tab') return;
    const dialog = wrap.querySelector('.sheet');
    const items = [...(dialog?.querySelectorAll(FOCUSABLE) || [])].filter((el) => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); dialog?.focus?.(); return; }
    const first = items[0], last = items[items.length - 1], cur = document.activeElement;
    if (e.shiftKey && (cur === first || cur === dialog || !dialog.contains(cur))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (cur === last || !dialog.contains(cur))) { e.preventDefault(); first.focus(); }
  };
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'scrim', onclick: close }),
    h('section', { class: `sheet ${cls}`.trim(), tabindex: -1, role: 'dialog', 'aria-modal': 'true', 'aria-label': label || title },
      h('header', { class: 'sheet-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('div', { class: 'sheet-body' }, body),
      foot ? h('footer', { class: 'sheet-foot' }, foot) : null));
  layer().append(wrap);
  document.addEventListener('keydown', onKey);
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

// Settings: one row per choice (what it is, then its control), grouped by what it changes.
const LOOK_INFO = [['studio', 'Studio', 'Calm and familiar. Light or dark.'], ['board', 'Board', 'Black, like your lesson boards.'], ['lab', 'Lab', 'Grid paper and numbers.']];
const HINTS = {
  voice: 'Who narrates your next lessons.', tone: 'How the narrator sounds.',
  pauses: 'The lesson stops so you can predict or try a step.', pauseLength: '1× waits as long as the lesson suggests.',
  recap: 'A few quick questions after the last board.', pencilOnly: 'Fingers scroll and tap; only the Pencil writes.',
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const rowText = (label, hint) => h('span', { class: 'set-text' }, h('b', {}, label), hint ? h('small', {}, hint) : null);

function control(s, onChange) {
  const v = getSetting(s.key) ?? s.default;
  if (s.type === 'boolean') {
    return h('label', { class: 'set-row' }, rowText(s.label, HINTS[s.key]),
      h('input', { type: 'checkbox', role: 'switch', class: 'toggle', checked: !!v, onchange: (e) => { setSetting(s.key, e.target.checked); onChange?.(e.target.checked); } }));
  }
  if (s.type === 'number') {
    const out = h('output', { class: 'tabular' }, `${v}×`);
    return h('div', { class: 'set-row stack' }, h('span', { class: 'set-text' }, h('span', { class: 'set-line' }, h('b', {}, s.label), out), HINTS[s.key] ? h('small', {}, HINTS[s.key]) : null),
      h('input', { type: 'range', 'aria-label': s.label, min: s.min, max: s.max, step: s.step, value: v,
        oninput: (e) => { out.textContent = `${e.target.value}×`; setSetting(s.key, Number(e.target.value)); } }));
  }
  if (s.key === 'gaps') {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': s.label }), hint = h('small', {}, cap(s.choices[v]?.hint || ''));
    const draw = () => fill(seg, Object.entries(s.choices).map(([k, c]) => h('button', { 'aria-pressed': String(getSetting(s.key) === k),
      onclick: () => { setSetting(s.key, k); hint.textContent = cap(c.hint || ''); draw(); } }, cap(c.label))));
    draw();
    return h('div', { class: 'set-row' }, h('span', { class: 'set-text' }, h('b', {}, s.label), hint), seg);
  }
  const custom = s.allowText && !(v in s.choices);
  const text = s.allowText ? h('input', { class: 'input', type: 'text', value: custom ? v : '', placeholder: 'Describe the tone, e.g. relaxed older student',
    'aria-label': `Your own ${s.label.toLowerCase()}`, hidden: !custom, maxlength: 200, oninput: (e) => setSetting(s.key, e.target.value) }) : null;
  const sel = h('select', { class: 'input', 'aria-label': s.label, onchange: (e) => {
    if (e.target.value === '__custom') { text.hidden = false; text.focus(); setSetting(s.key, text.value || 'warm'); }
    else { if (text) text.hidden = true; setSetting(s.key, e.target.value); }
  } }, Object.entries(s.choices).map(([k, c]) => h('option', { value: k, selected: k === v }, s.key === 'voice' && c.hint ? `${c.label} · ${c.hint}` : cap(c.label))),
  s.allowText ? h('option', { value: '__custom', selected: custom }, 'Your own…') : null);
  return h('div', { class: 'set-row' }, rowText(s.label, HINTS[s.key]), h('span', { class: 'set-ctl' }, sel, text));
}

function lookPicker(onPick) {
  const box = h('div', { class: 'looks', role: 'radiogroup', 'aria-label': 'Style' });
  const draw = () => fill(box, LOOK_INFO.map(([id, name, line]) => h('button', { class: `look ${id}`, role: 'radio', 'aria-checked': String(look() === id),
    onclick: () => { setLook(id); draw(); onPick(); } },
  h('span', { class: 'look-pic', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('b')),
  h('span', { class: 'look-name' }, name, look() === id ? icon('check') : null), h('small', {}, line))));
  draw();
  return box;
}

// Study reminders as notifications on this device: the switch shows what the device really does.
function notificationRow() {
  const hint = h('small', {}, canNotify() ? 'Study reminders arrive even when the app is closed.' : 'On iPad and iPhone, add the app to the Home Screen first.');
  const input = h('input', { type: 'checkbox', role: 'switch', class: 'toggle', disabled: !canNotify(), onchange: async () => {
    input.disabled = true;
    const why = await setNotifying(input.checked).catch((e) => e.message);
    if (why) { input.checked = !input.checked; hint.textContent = why; }
    input.disabled = false;
  } });
  notifying().then((on) => { input.checked = on; });
  return h('label', { class: 'set-row' }, h('span', { class: 'set-text' }, h('b', {}, 'Notifications on this device'), hint), input);
}

export function openSettings({ onPencilOnlyChange } = {}) {
  const by = (keys) => keys.map((k) => store.settings.find((s) => s.key === k)).filter(Boolean).map((s) => control(s));
  const themeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Brightness' });
  const drawTheme = () => fill(themeSeg, [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']].map(([k, label]) =>
    h('button', { 'aria-pressed': String(theme() === k), onclick: () => { setTheme(k); drawTheme(); } }, label)));
  drawTheme();
  const themeRow = h('div', { class: 'set-row' }, rowText('Brightness', 'Studio comes light or dark.'), themeSeg);
  const darkNote = h('p', { class: 'set-note' }, 'Board and Lab are always dark. Lessons look the same in every style.');
  const syncLook = () => { const studio = look() === 'studio'; themeRow.hidden = !studio; darkNote.hidden = studio; };
  syncLook();
  const section = (title, ...kids) => h('section', { class: 'set-sec' }, h('h3', {}, title), ...kids);
  const link = (label, hint, onclick) => h('button', { class: 'set-row link', onclick }, rowText(label, hint), icon('chevron'));
  const close = sheet({
    title: 'Settings', cls: 'wide',
    body: h('div', { class: 'settings' },
      section('Style', lookPicker(syncLook), h('div', { class: 'set-list' }, themeRow), darkNote),
      section('Narration', h('p', { class: 'set-note' }, 'For the next lesson you make. The lesson you are watching keeps its own.'), h('div', { class: 'set-list' }, by(['voice', 'tone', 'speed', 'gaps']))),
      section('Lessons', h('div', { class: 'set-list' }, by(['subtitles', 'pauses', 'pauseLength', 'recap']))),
      section('Writing', h('div', { class: 'set-list' }, control({ key: 'pencilOnly', type: 'boolean', label: 'Write with Apple Pencil only' }, onPencilOnlyChange))),
      section('Reminders', h('div', { class: 'set-list' }, notificationRow())),
      section('Help', h('div', { class: 'set-list' },
        link('How it works', 'Pauses, writing, circling to ask, the study sheet', () => { close(); openHelp(); }),
        link('Keyboard keys', 'For the lesson player', () => { close(); const done = sheet({ title: 'Keyboard keys', body: keyList(), foot: h('button', { class: 'btn primary', onclick: () => done() }, 'Done') }); })))),
    foot: [h('span', { class: 'grow' }, h('button', { class: 'btn quiet sm', onclick: logout }, icon('logout'), 'Sign out')), h('button', { class: 'btn primary', onclick: () => close() }, 'Done')],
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
    ['Numbers', 'A green underline means the number was verified. A dotted amber one could not be checked: check it yourself.'],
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
    const scaled = await scaleImageToCanvas(file, maxSide, { fillBg: '#fff' });
    if (!scaled || (scaled.scale === 1 && file.type === 'image/jpeg')) return file;
    const blob = await new Promise((res) => scaled.canvas.toBlob(res, 'image/jpeg', quality));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], String(file.name || 'upload.jpg').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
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

// What the plan allows this month and how much of it is used, so a limit never comes as a surprise.
const SOLD_BY = { apple: 'the App Store', google: 'Google Play', paddle: 'your account on the Explainer Studio website' };
// Who sells plans here: the phone's store inside the apps (the stores require it), Paddle on the web.
function planActions({ plan, plans = [], checkout, subscription, storeKeys = {} }) {
  const seller = inApp ? (storeKeys[appStore === 'apple' ? 'ios' : 'android'] ? appStore : null) : checkout;
  const act = (label, fn, cls = 'btn primary sm') => h('button', { class: cls, onclick: async ({ currentTarget: btn }) => {
    btn.disabled = true;
    try { await fn(); } catch (err) { toast(friendly(err)); } finally { btn.disabled = false; }
  } }, label);
  const pick = (p) => act(`${plan.id === 'free' ? 'Get' : 'Switch to'} ${p.name}`, async () => {
    const r = await choosePlan(p.id);
    if (r === 'changed' || r === 'bought') toast(`You're on ${p.name} now. It shows here in a moment.`);
  }, p.id === 'pro' || plan.id !== 'free' ? 'btn secondary sm' : 'btn primary sm');
  if (subscription && subscription.provider !== seller) return h('p', { class: 'muted small' }, `Change or cancel this plan in ${SOLD_BY[subscription.provider] || 'the store where you subscribed'}.`);
  if (!seller) return null;
  const others = plans.filter((p) => p.id !== 'free' && p.id !== plan.id);
  return h('div', { class: 'row-actions' }, others.map(pick),
    subscription ? act('Manage subscription', manageSubscription, 'btn quiet sm') : null,
    inApp ? act('Restore purchases', async () => { await restorePurchases(); toast('Purchases restored. Your plan shows here in a moment.'); }, 'btn quiet sm') : null);
}

function planCard(acc) {
  const { plan, usage = {}, planUntil } = acc;
  const row = (label, used, max) => h('div', { class: 'plan-use' },
    h('span', {}, label), h('span', { class: 'muted small tabular' }, `${used} of ${max}`),
    h('span', { class: 'meter' }, h('i', { style: { width: `${Math.min(100, Math.round((used / max) * 100))}%` } })));
  const until = planUntil ? new Date(planUntil).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : '';
  return h('div', { class: 'group' }, h('h3', {}, `${plan.name} plan`),
    until ? h('p', { class: 'muted small', style: { margin: 0 } }, `Paid until ${until}`) : null,
    row('Lessons this month', usage.lessonsMonth || 0, plan.monthlyLessons),
    row('Tutor turns today', usage.tutorDay || 0, plan.dailyTutorTurns),
    row('Videos this month', usage.videosMonth || 0, plan.monthlyVideos),
    planActions(acc));
}

function passwordSheet({ hasPassword, onSaved }) {
  const cur = hasPassword ? h('input', { class: 'input', type: 'password', autocomplete: 'current-password', maxlength: 128, placeholder: 'Current password' }) : null;
  const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: 8, maxlength: 128, placeholder: 'At least 8 characters' });
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const saveBtn = h('button', { class: 'btn primary', onclick: save }, hasPassword ? 'Change password' : 'Set password');
  async function save() {
    err.hidden = true;
    saveBtn.disabled = true;
    try {
      await savePassword({ ...(cur && { currentPassword: cur.value }), newPassword: next.value });
      close();
      toast('Password saved.');
      onSaved?.();
    } catch (e) { err.textContent = friendly(e); err.hidden = false; saveBtn.disabled = false; }
  }
  for (const el of [cur, next].filter(Boolean)) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const close = sheet({
    title: hasPassword ? 'Change password' : 'Set a password',
    body: [
      cur ? h('label', { class: 'field' }, h('span', {}, 'Current password'), cur) : null,
      h('label', { class: 'field' }, h('span', {}, 'New password'), next),
      err,
    ],
    foot: [h('button', { class: 'btn quiet', onclick: () => close() }, 'Cancel'), saveBtn],
  });
  setTimeout(() => (cur || next).focus(), 80);
}

export function openAccountSheet() {
  const wrapBody = h('div', { class: 'account-sheet' });
  let overview = store.overview, devMetrics = null;
  const draw = () => {
    const acc = store.account;
    if (!acc) return fill(wrapBody, skel(72), skel(120));
    const isOwner = (acc.plan?.id || '').toLowerCase() === 'owner' || acc.user?.role === 'owner';
    const counts = overview?.counts || {}, streak = overview?.streak || 0;
    const totalLessons = (store.jobs || []).reduce((n, j) => n + Object.values(j.lessons || {}).filter((l) => l.status === 'done').length, 0);
    const stat = (val, label) => h('div', { class: 'stat-tile' }, h('b', { class: 'tabular' }, val), h('span', {}, label));
    const devBox = isOwner ? h('details', { class: 'dev-disclosure' },
      h('summary', {}, 'Harness & cache telemetry (30d)'),
      devMetrics ? h('div', { class: 'dev-metrics' },
        h('div', { class: 'dev-kpis' },
          stat(`${devMetrics.promptCachePct ?? 0}%`, 'KV cache hit'),
          stat(`$${Number(devMetrics.totalUsd || 0).toFixed(4)}`, 'API spend'),
          stat(`${devMetrics.bank?.uses ?? 0}`, '$0 bank hits'),
          stat(`${devMetrics.lessonCache?.lessons ?? 0}`, 'Cached lessons')),
        devMetrics.stages?.length ? h('div', { class: 'dev-stages' }, devMetrics.stages.map((s) =>
          h('div', { class: 'dev-stage-row' },
            h('span', { class: 'mono' }, s.kind),
            h('span', { class: 'muted small tabular' }, `${s.calls}× · ${s.promptCachePct}% cached · ${Math.round(s.avgMs / 100) / 10}s`),
            h('b', { class: 'mono small' }, `$${Number(s.usd || 0).toFixed(4)}`)))) : null)
        : h('p', { class: 'muted small' }, 'Loading telemetry…')) : null;
    fill(wrapBody,
      h('div', { class: 'account-head card' },
        h('div', { class: 'account-id' },
          h('b', {}, acc.user?.name || acc.user?.email || 'Student',
            h('button', { class: 'icon-btn', 'aria-label': 'Change your name', onclick: () => renamePrompt({ title: 'Your name', label: 'What should the tutor call you?', value: acc.user?.name || '', onSave: async (v) => { await saveName(v); draw(); } }) }, icon('edit'))),
          h('span', { class: 'muted small' }, acc.user?.email || 'Signed in')),
        h('button', { class: 'btn secondary sm', onclick: () => { close(); go('/memory'); } }, 'Study profile')),
      isOwner ? null : planCard(acc),
      h('div', { class: 'group' }, h('h3', {}, 'Your study progress'),
        h('div', { class: 'stats-grid' },
          stat(streak ? `${streak}d` : '0d', 'Study streak'),
          stat(String(counts.secure || 0), 'Ideas secured'),
          stat(String(totalLessons), 'Lessons built'),
          stat(String(overview?.mistakeRadar?.length || 0), 'Slip patterns'))),
      h('div', { class: 'group' }, h('h3', {}, 'Sign-in'),
        h('p', { class: 'muted small', style: { margin: 0 } }, acc.user?.hasPassword ? 'Password set. You can also sign in with a one-time code.' : 'No password set yet. Add one to sign in without a one-time code.'),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn secondary sm', onclick: () => passwordSheet({ hasPassword: !!acc.user?.hasPassword, onSaved: draw }) }, acc.user?.hasPassword ? 'Change password' : 'Set password'))),
      h('div', { class: 'group' }, h('h3', {}, 'Your data'),
        h('div', { class: 'row-actions' },
          h('a', { class: 'btn secondary sm', href: '/api/account/export', download: 'explainer-studio-data.json' }, 'Download my data'),
          isOwner ? null : h('button', { class: 'btn quiet sm danger', onclick: () => confirmSheet({
            title: 'Delete your account?', confirm: 'Delete account', cancel: 'Keep it', onConfirm: deleteAccount,
            message: 'This removes your lessons, notes, courses and progress for good. A paid plan is not cancelled by this, so cancel it first.' }) }, 'Delete account'))),
      devBox);
  };
  const close = sheet({ title: 'Profile and progress', body: wrapBody,
    foot: [h('button', { class: 'btn quiet sm grow', onclick: logout }, icon('logout'), 'Sign out'), h('button', { class: 'btn primary', onclick: () => close() }, 'Done')] });
  draw();
  if (!store.account) loadAccount().then(() => { if (wrapBody.isConnected) draw(); });
  loadOverview().then((d) => { overview = d; if (wrapBody.isConnected) draw(); }).catch(() => {});
  if (store.account?.user?.role === 'owner' || store.account?.plan?.id === 'owner') {
    fetchDevMetrics(30).then((m) => { devMetrics = m; if (wrapBody.isConnected) draw(); }).catch(() => {});
  }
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
    if (!wrapBody.isConnected) return;
    const pct = Math.round(Math.max(0, Math.min(1, Number(d?.mastery ?? 0))) * 100);
    const status = d?.status || (pct >= 80 ? 'secure' : pct >= 45 ? 'learning' : 'shaky');
    const mistakes = d?.mistakes || d?.recentMistakes || [], lessons = d?.lessons || d?.sources || [];
    fill(wrapBody,
      h('div', { class: `concept-summary card ${status}` },
        h('div', { class: 'concept-top' }, h('div', { class: 'concept-stat' }, h('span', { class: 'muted small' }, 'Mastery estimate'), h('b', { class: 'tabular' }, `${pct}%`)),
          h('span', { class: `chip ${CONCEPT_TONE[status] || ''}` }, CONCEPT_STATUS[status] || status)),
        h('div', { class: 'meter' }, h('i', { style: { width: `${pct}%` } })),
        h('div', { class: 'concept-due small muted' }, icon('clock'), ' ', formatDue(d?.due))),
      mistakes.length ? h('div', { class: 'group' }, h('h3', {}, 'Recent mistakes'),
        h('ul', { class: 'concept-mistakes' }, mistakes.slice(0, 5).map((m) => h('li', {}, icon('help'),
          h('span', {}, typeof m === 'string' ? m : (m.mistake || m.category || m.text || ''), typeof m === 'object' && m.count > 1 ? h('b', { class: 'muted' }, ` (${m.count}×)`) : null))))) : null,
      lessons.length ? h('div', { class: 'group' }, h('h3', {}, 'Source lessons'),
        h('div', { class: 'concept-sources' }, lessons.map((l) => h('button', { class: 'concept-source', onclick: () => { closeSheet(); go(`/l/${l.job}/${l.part}`); } },
          l.qid ? h('span', { class: 'qn' }, qLabel(l.qid)) : null, h('span', { class: 'grow' }, l.title || 'Open lesson'),
          l.explanation ? h('span', { class: 'chip' }, LABEL[l.explanation] || l.explanation) : null, icon('chevron'))))) : null);
  }).catch((e) => fill(wrapBody, h('div', { class: 'empty' }, h('b', {}, 'Could not load concept details'), friendly(e))));
  return closeSheet;
}
