// Sheets over the page (settings, help, account, an idea, confirm, rename) and the library drawer.
import { cleanQText, fill, h, icon, rich, scaleImageToCanvas, skel, toast } from './dom.js';
import { go } from './main.js';
import { canNotify, notifying, setNotifying } from './notify.js';
import { dayText, learnButton, practicePath } from './plan.js';
import { LABEL, LONG, STATUS, api, choosePlan, currentSettings, deleteAccount, fetchMetrics, friendly, getSetting, appStore, ideaOf, inApp, loadAccount, loadStudy, logout, look, manageSubscription, restorePurchases, refresh, saveName, savePassword, setLook, setSetting, setTheme, store, theme, titleOf } from './store.js';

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
const HINTS = { voice: 'Who narrates your next lessons.', tone: 'How the narrator sounds.' };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const rowText = (label, hint) => h('span', { class: 'set-text' }, h('b', {}, label), hint ? h('small', {}, hint) : null);

const toggleRow = (label, hint, on, onChange) => h('label', { class: 'set-row' }, rowText(label, hint), h('input', { type: 'checkbox', role: 'switch', class: 'toggle', checked: on, onchange: (e) => onChange(e.target.checked) }));
const choiceRow = (s) => h('div', { class: 'set-row' }, rowText(s.label, HINTS[s.key]), h('span', { class: 'set-ctl' }, h('select', { class: 'input', 'aria-label': s.label, onchange: (e) => setSetting(s.key, e.target.value) },
  Object.entries(s.choices).map(([k, c]) => h('option', { value: k, selected: k === getSetting(s.key) }, c.hint ? `${c.label} · ${c.hint}` : cap(c.label))))));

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
      section('Narration', h('p', { class: 'set-note' }, 'For the next lesson you make. The lesson you are watching keeps its own.'), h('div', { class: 'set-list' }, store.settings.filter((s) => s.group === 'Voice').map(choiceRow))),
      section('Writing', h('div', { class: 'set-list' }, toggleRow('Write with Apple Pencil only', 'Fingers scroll and tap; only the Pencil writes.', !!getSetting('pencilOnly'), (on) => { setSetting('pencilOnly', on); onPencilOnlyChange?.(on); }))),
      section('Reminders', h('div', { class: 'set-list' }, notificationRow())),
      section('Help', h('div', { class: 'set-list' },
        link('How it works', 'Pauses, writing, circling to ask, the study sheet', () => { close(); openHelp(); }),
        link('Keyboard keys', 'For the lesson player', () => { close(); const done = sheet({ title: 'Keyboard keys', body: keyList(), foot: h('button', { class: 'btn primary', onclick: () => done() }, 'Done') }); })))),
    foot: [h('span', { class: 'grow' }, h('button', { class: 'btn quiet sm', onclick: logout }, icon('logout'), 'Sign out')), h('button', { class: 'btn primary', onclick: () => close() }, 'Done')],
  });
}

const SHORTCUTS = [['Space', 'Play or pause'], ['← →', 'Back or forward 5 seconds'], ['[  ]', 'Slower or faster'], ['N  P', 'Next or previous board'],
  ['C', 'Subtitles on or off'], ['W', 'Write on the board'], ['T', 'Show or hide the tutor'], ['F', 'Full screen'], ['?', 'This list']];
export const keyList = () => h('dl', { class: 'keys' }, SHORTCUTS.flatMap(([k, d]) => [h('dt', {}, ...k.split('  ').map((x) => h('kbd', {}, x))), h('dd', {}, d)]));

function openHelp() {
  const items = [
    ['Pause and try', 'The lesson stops for you to predict or work a step. Continue when you are ready.'],
    ['Write on the board', 'The Apple Pencil always writes. With a finger, turn on Write in the controls. Colours, highlighter, eraser and undo appear while you write.'],
    ['Circle to ask', 'Draw a loop around anything on the board, with the Pencil or after tapping Circle to ask, and the tutor answers about just that.'],
    ['Check my work', 'Write your working on the board, then ask the tutor to check it. It marks what is right and what is not.'],
    ['Slower, another example, Quiz me', 'This board again in smaller steps, another worked example, or a few questions. Your original lesson is always kept; Versions switches added boards on or off.'],
    ['Study sheet', 'The boards you wrote on or asked about, with the tutor’s explanations, to print or save as a PDF.'],
    ['Numbers', 'A dotted underline means the tutor is not sure of that number. Check it yourself.'],
  ];
  const close = sheet({ title: 'How it works',
    body: [h('ul', { class: 'help-list' }, items.map(([t, s]) => h('li', {}, h('b', {}, t), h('span', {}, s)))), h('div', { class: 'group' }, h('h3', {}, 'Keys'), keyList())],
    foot: h('button', { class: 'btn primary', onclick: () => close() }, 'Done') });
}

// Sending something in
export function typePicker(value, onChange) {
  const box = h('div', { class: 'types', role: 'radiogroup', 'aria-label': 'Explanation' });
  const draw = () => fill(box, Object.entries(store.styles).map(([k, s]) => h('button', {
    class: 'type', role: 'radio', 'aria-pressed': String(value === k), 'aria-checked': String(value === k),
    onclick: () => { value = k; onChange(k); draw(); },
  }, h('b', {}, LONG[k] || s.name), h('span', {}, `${s.minutes[0]}–${s.minutes[1]} min`))));
  draw();
  return box;
}

/** Sends a file to be read, and opens it. `note`: what they say it is; `lesson`: a single problem in it becomes a lesson at once. */
/** Sends a file in to be read; resolves with its id in the library. */
export async function upload(file, { note = '', lesson = false, explanation, courseId = null } = {}) {
  const form = new FormData();
  form.append('file', await compressUploadImage(file));
  form.append('settings', JSON.stringify({ ...currentSettings(), explanation }));
  if (note) form.append('text', note);
  if (lesson) form.append('lesson', '1');
  if (courseId) form.append('course', courseId);
  const { id } = await api('/api/jobs', { method: 'POST', body: form });
  await refresh();
  return id;
}
export const sendFile = async (file, options) => go(`/u/${await upload(file, options)}?new=1`);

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
  for (const j of store.jobs) {
    const lessons = Object.entries(j.lessons || {});
    if (!lessons.length && j.status !== 'ready') continue;
    tree.append(h('h4', { title: titleOf(j) }, titleOf(j)));
    for (const [part, l] of lessons) {
      const q = j.questions?.find((x) => x.id === l.qid);
      tree.append(h('button', { class: current.job === j.id && current.part === part ? 'now' : '', onclick: () => nav(`/l/${j.id}/${part}`) },
        h('span', { class: 'qn' }, qLabel(l.qid, q)), h('span', { class: 'grow' }, rich(cleanQText(q?.text?.split('\n')[0] || ''))), h('span', { class: 'chip' }, LABEL[l.explanation])));
    }
    if (j.kind !== 'topic' && ((j.questions || []).length > 1 || !lessons.length)) {
      tree.append(h('button', { onclick: () => nav(`/u/${j.id}`) }, icon('layers'),
        h('span', { class: 'grow' }, `All ${j.questions?.length || ''} ${j.kind === 'notes' ? 'topics' : 'questions'}`), icon('chevron')));
    }
  }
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
  if (q?.teach) return 'Lesson';
  if (Number.isInteger(q?.number) && q.number > 0 && q.number < 1000) return `Q${q.number}`;
  const m = /^(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.):]\s+/i.exec(String(q?.text || '').trim());
  return m && Number(m[1]) > 0 && Number(m[1]) < 1000 ? `Q${Number(m[1])}` : `Q${Number(String(qid).replace(/\D/g, '')) || qid}`;
}

// Account
// What the plan allows this month and how much of it is used, so a limit never comes as a surprise.
const SOLD_BY = { apple: 'the App Store', google: 'Google Play', paddle: 'your account on the Grademaxx website' };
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
    row('New lessons this month', usage.lessonsMonth || 0, plan.monthlyLessons),
    row('Messages to your tutor today', usage.turnsDay || 0, plan.dailyTurns),
    usage.sharedMonth ? h('p', { class: 'muted small', style: { margin: 0 } }, `${usage.sharedMonth} more were already made and cost you nothing.`) : null,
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
  let metrics = null;
  const draw = () => {
    const acc = store.account;
    if (!acc) return fill(wrapBody, skel(72), skel(120));
    const isOwner = (acc.plan?.id || '').toLowerCase() === 'owner' || acc.user?.role === 'owner';
    const study = store.study, lessons = store.jobs.reduce((n, j) => n + Object.values(j.lessons || {}).filter((l) => l.status === 'done').length, 0);
    const stat = (val, label) => h('div', { class: 'stat-tile' }, h('b', { class: 'tabular' }, val), h('span', {}, label));
    const devBox = isOwner && metrics ? h('details', { class: 'dev-disclosure' }, h('summary', {}, 'What the AI cost, last 30 days'), h('div', { class: 'dev-metrics' },
      h('div', { class: 'dev-kpis' }, stat(`$${metrics.usd.toFixed(3)}`, 'spent'), stat(String(metrics.lessons.made), 'lessons made'), stat(`${metrics.lessons.firstBoard ?? '–'} s`, 'to the first board'), stat(String(metrics.shared), 'lessons shared')),
      h('div', { class: 'dev-stages' }, metrics.stages.map((s) => h('div', { class: 'dev-stage-row' }, h('span', { class: 'mono' }, s.kind), h('span', { class: 'muted small tabular' }, `${s.calls}× · ${s.cachedPct}% cached · ${(s.ms / 1000).toFixed(1)} s`), h('b', { class: 'mono small' }, `$${s.usd.toFixed(4)}`)))))) : null;
    fill(wrapBody,
      h('div', { class: 'account-head card' },
        h('div', { class: 'account-id' },
          h('b', {}, acc.user?.name || acc.user?.email || 'Student',
            h('button', { class: 'icon-btn', 'aria-label': 'Change your name', onclick: () => renamePrompt({ title: 'Your name', label: 'What should the tutor call you?', value: acc.user?.name || '', onSave: async (v) => { await saveName(v); draw(); } }) }, icon('edit'))),
          h('span', { class: 'muted small' }, acc.user?.email || 'Signed in')),
        h('button', { class: 'btn secondary sm', onclick: () => { close(); go('/memory'); } }, 'What your tutor knows')),
      isOwner ? null : planCard(acc),
      h('div', { class: 'group' }, h('h3', {}, 'So far'),
        h('div', { class: 'stats-grid' },
          stat(String(study?.streak || 0), 'days in a row'),
          stat(String(study?.ideas.filter((x) => x.status === 'secure').length || 0), 'ideas secure'),
          stat(String(study?.ideas.reduce((n, x) => n + x.tries, 0) || 0), 'questions answered'),
          stat(String(lessons), 'lessons'))),
      h('div', { class: 'group' }, h('h3', {}, 'Sign-in'),
        h('p', { class: 'muted small', style: { margin: 0 } }, acc.user?.hasPassword ? 'Password set. You can also sign in with a one-time code.' : 'No password set yet. Add one to sign in without a one-time code.'),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn secondary sm', onclick: () => passwordSheet({ hasPassword: !!acc.user?.hasPassword, onSaved: draw }) }, acc.user?.hasPassword ? 'Change password' : 'Set password'))),
      h('div', { class: 'group' }, h('h3', {}, 'Your data'),
        h('div', { class: 'row-actions' },
          h('a', { class: 'btn secondary sm', href: '/api/account/export', download: 'grademaxx-data.json' }, 'Download my data'),
          isOwner ? null : h('button', { class: 'btn quiet sm danger', onclick: () => confirmSheet({
            title: 'Delete your account?', confirm: 'Delete account', cancel: 'Keep it', onConfirm: deleteAccount,
            message: 'This removes your lessons, notes, courses and progress for good. A paid plan is not cancelled by this, so cancel it first.' }) }, 'Delete account'))),
      devBox);
  };
  const close = sheet({ title: 'Your account', body: wrapBody,
    foot: [h('button', { class: 'btn quiet sm grow', onclick: logout }, icon('logout'), 'Sign out'), h('button', { class: 'btn primary', onclick: () => close() }, 'Done')] });
  draw();
  if (!store.account) loadAccount().then(() => { if (wrapBody.isConnected) draw(); });
  loadStudy().then(() => { if (wrapBody.isConnected) draw(); }).catch(() => {});
  if (store.account?.user?.role === 'owner' || store.account?.plan?.id === 'owner') {
    fetchMetrics(30).then((m) => { metrics = m; if (wrapBody.isConnected) draw(); }).catch(() => {});
  }
  return close;
}

/** What the app knows about one idea: how well it is known, the slips made on it, its lessons, and the two things to do. */
export function openIdea(id, courseId = null) {
  const x = ideaOf(id) || { id, name: store.memory?.courses.flatMap((c) => c.covers).find((k) => k.id === id)?.name || 'Idea', status: 'new', mastery: 0, tries: 0, right: 0 }, slips = (store.study?.slips || []).filter((s) => s.idea === id);
  const lessons = store.jobs.flatMap((j) => Object.entries(j.lessons || {}).filter(([, l]) => l.ideas?.includes(id) && l.status !== 'failed').map(([part, l]) => ({ j, part, l, q: j.questions?.find((k) => k.id === l.qid) }))).slice(0, 5);
  const pct = Math.round(x.mastery * 100), away = (f) => () => { close(); f(); }, teach = learnButton(id, 'this', courseId, 'btn secondary');
  teach.addEventListener('click', () => close());
  const close = sheet({ title: x.name, body: h('div', { class: 'concept-sheet' },
    h('div', { class: `concept-summary card ${x.status}` }, h('div', { class: 'concept-top' }, h('b', {}, STATUS[x.status]), x.tries ? h('span', { class: 'muted small tabular' }, `${x.right} of ${x.tries} right`) : null), h('div', { class: 'meter' }, h('i', { style: { width: `${pct}%` } })),
      h('p', { class: 'muted small' }, x.due ? (x.due <= Date.now() ? 'Due for a review now.' : `Review it again on ${dayText(new Date(x.due).toISOString().slice(0, 10))}.`) : x.status === 'new' ? 'Not learned or practised here yet.' : 'Watched, not practised yet.')),
    slips.length ? h('div', { class: 'group' }, h('h3', {}, 'Slips'), h('ul', { class: 'concept-mistakes' }, slips.map((s) => h('li', {}, icon('help'), h('span', {}, `You ${s.says}`, s.count > 1 ? h('b', { class: 'muted' }, ` (${s.count} times)`) : null))))) : null,
    lessons.length ? h('div', { class: 'group' }, h('h3', {}, 'Lessons'), h('div', { class: 'concept-sources' }, lessons.map(({ j, part, l, q }) => h('button', { class: 'concept-source', onclick: away(() => go(`/l/${j.id}/${part}`)) }, h('span', { class: 'grow' }, rich(cleanQText(q?.text?.split('\n')[0] || titleOf(j)))), h('span', { class: 'chip' }, LABEL[l.explanation]), icon('chevron'))))) : null),
  foot: [teach, h('button', { class: 'btn primary', onclick: away(() => go(practicePath({ ideas: [id], course: courseId || '' }))) }, icon('quiz'), 'Practise it')] });
}
