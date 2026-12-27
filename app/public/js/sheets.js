// Sheets over the page (settings, help, account, an idea, confirm, rename) and the library drawer.
import { calm, fill, h, icon, item, rich, scaleImageToCanvas, skel, toast } from './dom.js';
import { go } from './main.js';
import { canNotify, notifying, setNotifying } from './notify.js';
import { dayText, learnButton, practicePath } from './plan.js';
import { planPart } from './plus.js';
import { STATUS, api, colourOf, deleteAccount, dropIdea, friendly, getSetting, ideaOf, loadAccount, loadStudy, logout, refresh, saveName, savePassword, sendPasswordCode, setSetting, setTheme, store, theme, titleOf } from './store.js';
import { initial } from './top.js';

const layer = () => document.getElementById('layer');
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function sheet({ title, body, foot, label, cls = '', modal = true, onClose = () => {} }) {
  const prev = document.activeElement;
  const close = () => {
    if (wrap.inert) return;
    wrap.inert = true; wrap.classList.add('closing'); setTimeout(() => wrap.remove(), calm() ? 0 : 220);
    document.removeEventListener('keydown', onKey); prev?.focus?.(); onClose(); };
  const onKey = (e) => {
    if (e.key === 'Escape') return close();
    if (e.key !== 'Tab' || !modal) return;
    const dialog = wrap.querySelector('.sheet');
    const items = [...(dialog?.querySelectorAll(FOCUSABLE) || [])].filter((el) => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); dialog?.focus?.(); return; }
    const first = items[0], last = items[items.length - 1], cur = document.activeElement;
    if (e.shiftKey && (cur === first || cur === dialog || !dialog.contains(cur))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (cur === last || !dialog.contains(cur))) { e.preventDefault(); first.focus(); }
  };
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'scrim', onclick: close }),
    h('section', { class: `sheet ${cls}`.trim(), tabindex: -1, role: 'dialog', 'aria-modal': String(modal), 'aria-label': label || title },
      h('header', { class: 'sheet-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('div', { class: 'sheet-body' }, body),
      foot ? h('footer', { class: 'sheet-foot' }, foot) : null));
  layer().append(wrap);
  document.addEventListener('keydown', onKey);
  setTimeout(() => wrap.querySelector('.sheet')?.focus({ preventScroll: true }), 50);
  return close;
}

/** Does what a tap asked for; what went wrong is said in a line at the foot. Whether it worked. */
export const attempt = async (f) => { try { await f(); return true; } catch (e) { const s = friendly(e); toast(s.charAt(0).toUpperCase() + s.slice(1), 4000); return false; } };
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
const rowText = (label, hint) => h('span', { class: 'set-text' }, h('b', {}, label), hint ? h('small', {}, hint) : null);

export const toggleRow = (label, hint, on, onChange) => h('label', { class: 'set-row' }, rowText(label, hint), h('input', { type: 'checkbox', role: 'switch', class: 'toggle', checked: on, onchange: (e) => onChange(e.target.checked) }));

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

const link = (title, sub, onclick) => item({ title, sub, end: icon('chevron'), onclick });
export function openSettings({ onPencilOnlyChange } = {}) {
  const themeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Brightness' });
  const drawTheme = () => fill(themeSeg, [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']].map(([k, label]) =>
    h('button', { 'aria-pressed': String(theme() === k), onclick: () => { setTheme(k); drawTheme(); } }, label)));
  drawTheme();
  const close = sheet({
    title: 'Settings',
    body: h('div', { class: 'list' }, h('div', { class: 'set-row' }, rowText('Brightness', 'Lessons are always on black.'), themeSeg),
      toggleRow('Write with Apple Pencil only', 'Fingers scroll and tap; only the Pencil writes.', !!getSetting('pencilOnly'), (on) => { setSetting('pencilOnly', on); onPencilOnlyChange?.(on); }),
      notificationRow(),
      link('How it works', 'Writing, circling to ask, the quiz, the study sheet', () => { close(); openHelp(); }),
      link('Redo the setup', 'Your goal, subjects, exams and study time. Nothing is deleted.', () => { close(); go('/welcome'); })),
    foot: h('button', { class: 'btn primary', onclick: () => close() }, 'Done'),
  });
}

const SHORTCUTS = [['Space', 'Play or pause'], ['← →', 'Back or forward 5 seconds'], 
  ['C', 'Subtitles on or off'], ['W', 'Write on the board'], ['T', 'Show or hide the tutor'], ['F', 'Full screen'], ['?', 'This list']];
export const keyList = () => h('dl', { class: 'keys' }, SHORTCUTS.flatMap(([k, d]) => [h('dt', {}, ...k.split('  ').map((x) => h('kbd', {}, x))), h('dd', {}, d)]));

function openHelp() {
  const items = [
    ['Write on the board', 'The Apple Pencil always writes. With a finger, turn on Write in the controls. Colours, highlighter, eraser and undo appear while you write.'],
    ['Circle to ask', 'Draw a loop around anything on the board, with the Pencil or after tapping Circle to ask, and the tutor answers about just that.'],
    ['Turn it', 'A picture in space turns under your finger.'],
    ['Check my work', 'Write your working on the board, then ask the tutor to check it. It marks what is right and what is not.'],
    ['Check yourself', 'After a lesson, a few questions show whether it clicked, and take you back to the moment that explains what did not.'],
    ['Your own version', 'Under More in the tutor: the same lesson, made again the way you want it.'],
    ['Study sheet', 'The parts you wrote on or asked about, with the tutor’s explanations, to print or save as a PDF.'],
  ];
  const close = sheet({ title: 'How it works',
    body: [h('ul', { class: 'help-list' }, items.map(([t, s]) => h('li', {}, h('b', {}, t), h('span', {}, s)))), h('div', { class: 'group' }, h('h3', {}, 'Keys'), keyList())],
    foot: h('button', { class: 'btn primary', onclick: () => close() }, 'Done') });
}

// Sending something in
/** Sends a file in to be read (`note`: what they say it is); resolves with its id in the library. */
export async function upload(file, { note = '', courseId = null } = {}) {
  const form = new FormData();
  form.append('file', await compressUploadImage(file));
  if (note) form.append('text', note);
  if (courseId) form.append('course', courseId);
  const { id } = await api('/api/jobs', { method: 'POST', body: form });
  await refresh();
  return id;
}
/** Sends it and opens it; with `lesson`, a single problem in it opens as a lesson. */
export const sendFile = async (file, { lesson, ...options }) => go(`/u/${await upload(file, options)}${lesson ? '?lesson=1' : ''}`);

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

// Library drawer
export function openLibrary(current = {}) {
  const close = () => { scrim.remove(); drawer.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const nav = (path) => { close(); go(path); };
  const tree = h('nav', { class: 'tree', 'aria-label': 'Library' });
  if (store.lessons.length) tree.append(h('h4', {}, 'Lessons'), ...store.lessons.map((l) => h('button', { class: current.lesson === l.id ? 'now' : '', onclick: () => nav(`/l/${l.id}`) }, icon(l.status === 'ready' ? 'play' : 'clock'), h('span', { class: 'grow' }, rich(l.title)), l.dur ? h('span', { class: 'chip' }, `${Math.max(1, Math.round(l.dur / 60))} min`) : null)));
  if (store.jobs.length) tree.append(h('h4', {}, 'What you sent in'), ...store.jobs.filter((j) => j.status === 'ready').map((j) => h('button', { onclick: () => nav(`/u/${j.id}`) }, icon(j.kind === 'notes' ? 'notes' : 'layers'), h('span', { class: 'grow' }, rich(titleOf(j))), icon('chevron'))));
  const scrim = h('div', { class: 'scrim', onclick: close });
  const drawer = h('aside', { class: 'drawer', role: 'dialog', 'aria-label': 'Library' },
    h('header', { class: 'drawer-head' }, h('b', {}, 'Library'),
      h('button', { class: 'icon-btn', 'aria-label': 'Home', onclick: () => nav('/') }, icon('home')),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))), tree);
  layer().append(scrim, drawer);
  document.addEventListener('keydown', esc);
  drawer.querySelector('.now')?.scrollIntoView({ block: 'center' });
}

export function qLabel(qid, q = null) {
  if (Number.isInteger(q?.number) && q.number > 0 && q.number < 1000) return `Q${q.number}`;
  const m = /^(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.):]\s+/i.exec(String(q?.text || '').trim());
  return m && Number(m[1]) > 0 && Number(m[1]) < 1000 ? `Q${Number(m[1])}` : `Q${Number(String(qid).replace(/\D/g, '')) || qid}`;
}

// Account
function passwordSheet({ hasPassword, email, onSaved }) {
  let usingCode = false;
  const cur = hasPassword ? h('input', { class: 'input', type: 'password', autocomplete: 'current-password', maxlength: 128, placeholder: 'Current password' }) : null;
  const code = hasPassword ? h('input', { class: 'input tabular', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '6-digit code' }) : null;
  const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: 8, maxlength: 128, placeholder: 'At least 8 characters' });
  const curField = cur ? h('label', { class: 'field' }, h('span', {}, 'Current password'), cur) : null;
  const codeField = code ? h('label', { class: 'field', hidden: true }, h('span', {}, `Code sent to ${email}`), code) : null;
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const forgotBtn = hasPassword && email ? h('button', { class: 'linkish', type: 'button', onclick: async () => {
    err.hidden = true;
    forgotBtn.disabled = true;
    try {
      await sendPasswordCode(email);
      usingCode = true;
      curField.hidden = true;
      codeField.hidden = false;
      forgotBtn.textContent = 'Send a new code';
      code.focus();
    } catch (e) { err.textContent = friendly(e); err.hidden = false; }
    forgotBtn.disabled = false;
  } }, 'Forgot current password? Email a code') : null;
  const saveBtn = h('button', { class: 'btn primary', onclick: save }, hasPassword ? 'Change password' : 'Set password');
  async function save() {
    err.hidden = true;
    saveBtn.disabled = true;
    try {
      await savePassword({ ...(hasPassword && (usingCode ? { code: code.value.trim() } : { currentPassword: cur.value })), newPassword: next.value });
      close();
      toast('Password saved.');
      onSaved?.();
    } catch (e) { err.textContent = friendly(e); err.hidden = false; saveBtn.disabled = false; }
  }
  for (const el of [cur, code, next].filter(Boolean)) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const close = sheet({
    title: hasPassword ? 'Change password' : 'Set a password',
    body: [curField, codeField, h('label', { class: 'field' }, h('span', {}, 'New password'), next), forgotBtn, err],
    foot: [h('button', { class: 'btn quiet', onclick: () => close() }, 'Cancel'), saveBtn],
  });
  setTimeout(() => (cur || next).focus(), 80);
}

const dev = () => import('./dev.js');
export function openAccountSheet() {
  const box = h('div', { class: 'list account' });
  const away = (f) => () => { close(); f(); };
  const draw = () => {
    const acc = store.account;
    if (!acc) return fill(box, skel(72), skel(120));
    const isOwner = acc.plan.id === 'owner', study = store.study, stat = (n, label) => h('div', {}, h('b', { class: 'tabular' }, String(n || 0)), h('span', {}, label));
    fill(box,
      h('div', { class: 'who-row' }, initial(), h('div', {}, h('b', {}, acc.user.name || 'Student'), h('span', { class: 'muted small' }, acc.user.email)),
        h('button', { class: 'btn quiet sm', onclick: () => renamePrompt({ title: 'Your name', label: '', value: acc.user.name || '', onSave: async (v) => { await saveName(v); draw(); } }) }, 'Edit')),
      isOwner ? null : planPart(acc, () => close()),
      h('div', { class: 'group' }, h('h3', {}, 'So far'), h('div', { class: 'stats' }, stat(study?.streak, 'days in a row'), stat(store.lessons.filter((l) => l.done).length, 'lessons watched'),
        stat(study?.ideas.reduce((n, x) => n + x.tries, 0), 'questions answered'), stat(study?.ideas.filter((x) => x.status === 'secure').length, 'topics secure'))),
      h('div', { class: 'list links' }, isOwner ? link('Developer tools', 'The onboarding again, a new student, lessons ahead, costs', away(() => dev().then((m) => m.openDevTools()))) : acc.user.role === 'tester' ? link('Back to your own account', 'This one is deleted, with everything in it', () => dev().then((m) => m.comeBack())) : null, link('What your tutor knows', 'Your level, goal, courses and what it remembers', away(() => go('/memory'))), link('Settings', 'Brightness, Pencil, reminders, help', away(openSettings)),
        link(acc.user.hasPassword ? 'Change password' : 'Set a password', acc.user.hasPassword ? null : 'To sign in without a code by email', () => passwordSheet({ hasPassword: acc.user.hasPassword, email: acc.user.email, onSaved: draw })),
        h('a', { class: 'item', href: '/api/account/export', download: 'grademaxx-data.json' }, h('span', { class: 'what' }, h('b', {}, 'Download my data')))),
      h('div', { class: 'row-actions' }, h('button', { class: 'btn secondary sm', onclick: logout }, 'Sign out'), isOwner ? null : h('button', { class: 'btn quiet sm danger', onclick: () => {
        const elsewhere = { apple: 'the App Store', google: 'Google Play' }[acc.subscription?.provider];
        confirmSheet({ title: 'Delete your account?', confirm: 'Delete account', onConfirm: deleteAccount,
          message: `This removes your lessons, notes, courses and progress for good.${elsewhere ? ` It does not cancel Plus: you pay for it in ${elsewhere}, so cancel it there first.` : acc.subscription ? ' Plus is cancelled with it, and you are not charged again.' : ''}` });
      } }, 'Delete account')),
      h('p', { class: 'muted small' }, h('a', { href: '/terms', target: '_blank' }, 'Terms'), ' · ', h('a', { href: '/privacy', target: '_blank' }, 'Privacy')));
  };
  const close = sheet({ title: 'Your account', body: box });
  draw();
  const again = () => { if (box.isConnected) draw(); };
  loadAccount().then(again);
  loadStudy().then(again).catch(() => {});
}

/** What the app knows about one idea: how well it is known, the slips made on it, its lessons, and the two things to do. */
export function openIdea(id, courseId = null) {
  const x = ideaOf(id) || { id, name: store.memory?.courses.flatMap((c) => c.covers).find((k) => k.id === id)?.name || 'Idea', status: 'new', tries: 0, right: 0 }, slips = (store.study?.slips || []).filter((s) => s.idea === id), fresh = x.status === 'new';
  const lessons = store.lessons.filter((l) => l.idea === id && l.status !== 'failed').slice(0, 5), course = store.memory?.courses.find((c) => c.id === courseId && c.covers.some((k) => k.id === id));
  const away = (f) => () => { close(); f(); }, teach = learnButton(id, 'this', courseId, fresh ? 'btn primary' : 'btn secondary'), practise = h('button', { class: fresh ? 'btn secondary' : 'btn primary', onclick: away(() => go(practicePath({ ideas: [id], course: courseId || '' }))) }, 'Practise it');
  teach.addEventListener('click', () => close());
  const close = sheet({ title: x.name, cls: colourOf(courseId), body: [
    h('div', { class: 'course-facts' }, h('span', {}, h('i', { class: `st ${x.status}` }), STATUS[x.status]), fresh ? null : h('span', { class: 'tabular muted' }, x.tries ? `${x.right} of ${x.tries} right` : 'Not practised yet'),
      x.due ? h('span', {}, x.due <= Date.now() ? 'Review it now' : `Review on ${dayText(new Date(x.due).toISOString().slice(0, 10))}`) : null),
    slips.length ? h('div', { class: 'group' }, h('h3', {}, 'Slips you make'), h('ul', { class: 'guide-traps' }, slips.map((s) => h('li', {}, `You ${s.says}${s.count > 1 ? ` (${s.count} times)` : ''}`)))) : null,
    lessons.length ? h('div', { class: 'group' }, h('h3', {}, 'Lessons'), h('div', { class: 'list' }, lessons.map((l) => item({ lead: 'play', title: rich(l.title), end: l.done ? 'Watched' : l.dur ? `${Math.max(1, Math.round(l.dur / 60))} min` : '', onclick: away(() => go(`/l/${l.id}`)) })))) : null,
    course ? h('button', { class: 'linkish', onclick: async () => { try { await dropIdea(courseId, id); close(); } catch (e) { toast(friendly(e)); } } }, `Remove from ${course.name}`) : null],
  foot: fresh ? [practise, teach] : [teach, practise] });
}
