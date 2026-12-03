// Home (the library: continue where you left off, your uploads) and an upload's questions.
import { ago, edgeFade, fill, fmt, h, icon, menu, rich, toast } from './dom.js';
import { go } from './main.js';
import { reviewHome } from './review.js';
import { openLibrary, openNewQuestion, openSettings, qLabel, sheet, typePicker } from './sheets.js';
import { LABEL, friendly, getSetting, job as jobOf, prefetch, recentLessons, removeJob, renameJob, setSetting, startLesson, store, subscribe, titleOf } from './store.js';

const topbar = (...middle) => h('header', { class: 'topbar' }, ...middle,
  h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Settings', onclick: openSettings }, icon('settings')));

function statusChip(l) {
  if (l.status === 'done') return l.resume?.done ? h('span', { class: 'chip good' }, icon('check'), 'Watched') : null;
  if (l.status === 'failed') return h('span', { class: 'chip bad' }, 'Failed');
  return h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), l.status === 'queued' ? 'Waiting' : 'Building');
}

// Since iPadOS 26 every Home Screen site opens as a web app, but Safari never offers it: a short hint, once.
function installHint() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const ios = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let dismissed = false;
  try { dismissed = localStorage.getItem('es-install-hint') === 'no'; } catch {}
  if (standalone || !ios || dismissed) return null;
  const box = h('div', { class: 'install' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }),
    h('div', { class: 'grow' }, h('b', {}, 'Keep it on your Home Screen'), 'Tap ', icon('share', 'share'), ' Share, then “Add to Home Screen”. It opens full screen, like an app.'),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss', onclick: () => { try { localStorage.setItem('es-install-hint', 'no'); } catch {} box.remove(); } }, icon('close')));
  return box;
}

export function homeView(root) {
  const body = h('main', { class: 'page' });
  root.replaceChildren(
    topbar(h('div', { class: 'title' }, h('div', { class: 'brand' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }), 'Explainer Studio'))),
    h('div', { class: 'scroll' }, body));
  let filter = '';
  const find = h('input', { class: 'input', type: 'search', placeholder: 'Find an upload', 'aria-label': 'Find an upload', oninput: (e) => { filter = e.target.value.toLowerCase(); drawUploads(); } });
  const uploads = h('div', { class: 'uploads' });
  const empty = h('div', { class: 'empty' });
  const findRow = h('div', { class: 'field', hidden: true }, find);
  const uploadsHead = h('span', { class: 'muted small' });
  const review = reviewHome(); // the daily review and the strengths strip (review.js), kept across redraws
  const drawUploads = () => {
    const list = store.jobs.filter((j) => !filter || `${titleOf(j)} ${j.name || ''} ${j.subject || ''}`.toLowerCase().includes(filter));
    findRow.hidden = store.jobs.length <= 8;
    uploadsHead.textContent = store.jobs.length ? `${store.jobs.length}` : '';
    uploads.hidden = !list.length;
    empty.hidden = !!list.length || !store.loaded;
    if (!list.length) empty.replaceChildren(...(store.jobs.length ? [h('b', {}, 'No match'), 'Try another word.'] : [h('b', {}, 'Nothing here yet'), 'Your uploads and lessons will be kept here.']));
    fill(uploads, list.map(uploadCard));
  };
  const draw = () => {
    const recent = recentLessons().filter((r) => r.lesson.status !== 'failed').slice(0, 10);
    const hour = new Date().getHours();
    const rail = recent.length ? edgeFade(h('div', { class: 'rail' }, recent.map(resumeCard))) : null;
    fill(body,
      h('div', { class: 'hello' }, h('h1', {}, hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'),
        recent.length ? null : h('p', {}, 'Bring a question. You get a lesson that builds itself, step by step.')),
      installHint(),
      h('button', { class: 'start', type: 'button', onclick: openNewQuestion },
        h('span', { class: 'plus' }, icon('plus')), h('span', {}, h('b', {}, 'New question'), h('span', { class: 'sub' }, 'Photo, scan, PDF or text')), icon('chevron')),
      review,
      rail ? h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Continue')), rail) : null,
      h('section', { class: 'section' },
        h('div', { class: 'section-head' }, h('h2', {}, 'Your uploads'), uploadsHead),
        findRow, uploads, empty));
    drawUploads();
  };
  draw();
  return subscribe(draw);
}

function resumeCard({ job, part, lesson: l, question: q }) {
  const done = l.status === 'done';
  const pct = done && l.seconds ? Math.min(100, (100 * (l.resume?.t || 0)) / l.seconds) : l.progress || 0;
  const first = l.boards?.[0]?.id || 's0';
  return h('button', { class: 'resume', type: 'button', onclick: () => go(`/l/${job.id}/${part}`) },
    h('div', { class: 'shot' },
      done ? h('img', { src: `/lesson/${job.id}/${part}/thumb/${first}.jpg`, alt: '', loading: 'lazy' }) : h('div', { class: 'skeleton', style: { position: 'absolute', inset: 0, opacity: 0.12 } }),
      h('div', { class: 'progress' }, h('i', { style: { width: `${pct}%` } })),
      h('span', { class: 'play' }, icon('play'))),
    h('div', { class: 'meta' },
      h('b', {}, `${qLabel(l.qid)} · `, rich(q?.text?.split('\n')[0] || job.name)),
      h('span', {}, done ? `${LABEL[l.explanation]} · ${l.resume?.t ? `${fmt(l.resume.t)} of ${fmt(l.seconds)}` : fmt(l.seconds)}` : `${LABEL[l.explanation]} · ${l.stage || 'Building'}`)));
}

function uploadCard(j) {
  const lessons = Object.values(j.lessons || {});
  const building = lessons.some((l) => ['queued', 'running'].includes(l.status));
  const n = j.questions?.length || 0, title = titleOf(j);
  const more = h('button', { class: 'icon-btn more', type: 'button', 'aria-label': `More for ${title}`, onclick: () => menu(more, [
    { label: 'Rename', icon: 'edit', onclick: () => renameSheet(j) },
    { label: 'Remove', icon: 'trash', onclick: () => removeSheet(j, building) }], { label: 'Upload' }) }, icon('more'));
  return h('div', { class: 'upload-wrap' },
    h('button', { class: 'upload', type: 'button', onclick: () => go(`/u/${j.id}`) },
      h('div', { class: 'cover' }, j.file ? h('img', { src: `/api/jobs/${j.id}/cover.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon('file')) }) : icon('text')),
      h('div', { class: 'info' }, h('b', {}, title),
        h('div', { class: 'line' },
          j.status === 'reading' ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Reading') :
            j.status === 'failed' ? h('span', { class: 'chip bad' }, 'Could not read') : h('span', {}, [j.subject, `${n} question${n === 1 ? '' : 's'}`].filter(Boolean).join(' · ')),
          lessons.length ? h('span', {}, `· ${lessons.length} lesson${lessons.length === 1 ? '' : 's'}`) : null,
          building ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Building') : null,
          h('span', {}, `· ${ago(j.opened || j.created)}`)))),
    more);
}

function renameSheet(j) {
  const input = h('input', { class: 'input', type: 'text', value: titleOf(j), maxlength: 80, 'aria-label': 'Name' });
  const save = async () => {
    try { await renameJob(j.id, input.value); close(); } catch (e) { err.textContent = friendly(e); err.hidden = false; }
  };
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const close = sheet({ title: 'Rename', body: [h('label', { class: 'field' }, h('span', {}, 'Name'), input), err],
    foot: [h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save')] });
  setTimeout(() => { input.focus(); input.select(); }, 80);
}

function removeSheet(j, building) {
  const n = Object.keys(j.lessons || {}).length;
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const go_ = h('button', { class: 'btn primary', type: 'button', disabled: building, onclick: async () => {
    go_.disabled = true;
    try { await removeJob(j.id); close(); toast('Removed.'); } catch (e) { err.textContent = friendly(e); err.hidden = false; go_.disabled = false; }
  } }, 'Remove');
  const close = sheet({ title: 'Remove this upload?',
    body: [h('p', { style: { margin: 0 } }, building ? 'A lesson is still being made for it. Remove it once that is done.'
      : `“${titleOf(j)}” and its ${n} lesson${n === 1 ? '' : 's'}, your writing on the boards and your tutor conversations will be deleted. This cannot be undone.`), err],
    foot: [h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Keep it'), go_] });
}

// ── an upload: its questions, each with the three explanation types ───────────────────────────────────────────
export function uploadView(root, id, params) {
  const body = h('main', { class: 'page' });
  const title = h('div', { class: 'stack' });
  root.replaceChildren(
    topbar(h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Home', onclick: () => go('/') }, icon('left')),
      h('div', { class: 'title' }, title),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Library', onclick: () => openLibrary({}) }, icon('library'))),
    h('div', { class: 'scroll' }, body));
  const opened = new Set();
  let seen = null; // lessons already there when the page opened: a new one (auto-started) opens by itself
  const draw = () => {
    const j = jobOf(id);
    if (!j) { fill(body, store.loaded ? h('div', { class: 'empty' }, h('b', {}, 'Not found'), 'This upload is not in your library.') : null); return; }
    fill(title, h('b', {}, titleOf(j)), h('span', { class: 'sub' }, j.subject ? `${j.subject} · ${j.questions?.length || 0} questions` : ''));
    // A new upload has no lessons of its own yet: any lesson there is the one started for it (it may have started
    // before this page first saw the upload).
    seen ||= new Set(params.get('new') ? [] : Object.keys(j.lessons || {}));
    // A single question starts its lesson straight after reading: go there (only when this upload was just made).
    if (params.get('new') && j.questions?.length === 1) {
      const part = Object.keys(j.lessons || {}).find((p) => !seen.has(p));
      if (part) return go(`/l/${id}/${part}`, { replace: true });
    }
    if (j.status === 'reading' || j.status === 'queued') {
      fill(body, h('div', { class: 'card reading' }, h('b', {}, 'Reading the questions…'),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Listing every question in your upload. This takes a few seconds.'),
        h('div', { class: 'progress busy' }, h('i'))));
      return;
    }
    if (j.status === 'failed') { fill(body, h('div', { class: 'card reading' }, h('b', { class: 'error' }, 'Could not read this upload'), h('p', { class: 'muted' }, j.error))); return; }
    fill(body, h('div', { class: 'questions' }, (j.questions || []).map((q) => questionCard(j, q, opened))));
  };
  draw();
  return subscribe(draw);
}

function questionCard(j, q, opened) {
  let type = getSetting('explanation') || 'teach';
  const lessons = Object.entries(j.lessons || {}).filter(([, l]) => l.qid === q.id);
  const text = h('div', { class: `q-text ${opened.has(q.id) ? '' : 'clamp'}`, onclick: (e) => { e.currentTarget.classList.toggle('clamp'); opened.has(q.id) ? opened.delete(q.id) : opened.add(q.id); } }, rich(q.text),
    q.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(o)))) : null);
  const exists = () => lessons.find(([, l]) => l.explanation === type && l.status !== 'failed');
  const picker = h('div', {});
  const drawPicker = () => picker.replaceChildren(typePicker(type, (k) => { type = k; setSetting('explanation', k); drawStart(); }));
  const err = h('span', { class: 'error small', role: 'alert', hidden: true });
  const start = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    const have = exists();
    if (have) return go(`/l/${j.id}/${have[0]}`);
    start.disabled = true;
    err.hidden = true;
    try { go(`/l/${j.id}/${await startLesson(j.id, q.id, type)}`); } catch (e) { start.disabled = false; err.textContent = friendly(e); err.hidden = false; start.lastChild.textContent = 'Try again'; }
  } }, icon('play'), h('span', {}, 'Start'));
  const hint = h('span', { class: 'muted small grow' });
  const drawStart = () => { start.lastChild.textContent = exists() ? 'Open' : 'Start'; hint.textContent = exists() ? 'Already made: it opens at once.' : 'Starts playing within seconds; the rest is written while you watch.'; };
  drawPicker();
  drawStart();
  // Touching a question (reading it in full, choosing how to explain it) starts solving it on the server, so the lesson
  // that follows starts with its answer worked out. Not the start button itself: that lesson solves it at once.
  const ahead = (e) => { if (!e.target.closest('.go')) prefetch(j.id, q.id); };
  return h('article', { class: 'card q', onpointerdown: ahead, onfocusin: ahead },
    h('div', { class: 'q-top' }, h('span', { class: 'qn' }, qLabel(q.id)), text),
    lessons.length ? h('div', { class: 'made' }, lessons.map(([part, l]) => h('button', { type: 'button', onclick: () => go(`/l/${j.id}/${part}`) },
      icon(l.status === 'done' ? 'play' : 'clock'), LABEL[l.explanation],
      l.status === 'done' ? h('span', { class: 'muted' }, l.resume?.t && !l.resume.done ? `${fmt(l.resume.t)} / ${fmt(l.seconds)}` : fmt(l.seconds)) : statusChip(l)))) : null,
    h('div', { class: 'q-actions' }, picker, h('div', { class: 'go' }, hint, err, start)));
}

export { typePicker };
