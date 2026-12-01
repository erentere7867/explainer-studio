// Home (the library: continue where you left off, your uploads) and an upload's questions.
import { ago, fmt, h, icon, rich } from './dom.js';
import { go } from './main.js';
import { openLibrary, openNewQuestion, openSettings, qLabel, typePicker } from './sheets.js';
import { LABEL, LONG, getSetting, job as jobOf, recentLessons, setSetting, startLesson, store, subscribe } from './store.js';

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
  const draw = () => {
    const recent = recentLessons().filter((r) => r.lesson.status !== 'failed').slice(0, 10);
    const hour = new Date().getHours();
    body.replaceChildren(
      h('div', { class: 'hello' }, h('h1', {}, hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'),
        h('p', {}, recent.length ? 'Pick up where you left off, or bring a new question.' : 'Bring a question. You get a lesson that builds itself, step by step.')),
      installHint(),
      h('section', { class: 'start' },
        h('div', {}, h('h2', {}, 'New question'), h('p', {}, 'A photo, a scan, a PDF of an exam, or the text. The lesson starts within seconds.')),
        h('div', { class: 'ways' }, h('button', { class: 'btn primary', type: 'button', onclick: openNewQuestion }, icon('plus'), 'New question'))),
      recent.length ? h('section', { class: 'section' },
        h('div', { class: 'section-head' }, h('h2', {}, 'Continue')),
        h('div', { class: 'rail' }, recent.map(resumeCard))) : null,
      h('section', { class: 'section' },
        h('div', { class: 'section-head' }, h('h2', {}, 'Your uploads'), store.jobs.length ? h('span', { class: 'muted small' }, `${store.jobs.length}`) : null),
        store.jobs.length ? h('div', { class: 'uploads' }, store.jobs.map(uploadCard))
          : store.loaded ? h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'), 'Your uploads and lessons will be kept here.') : null),
    );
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
  const n = j.questions?.length || 0;
  return h('button', { class: 'upload', type: 'button', onclick: () => go(`/u/${j.id}`) },
    h('div', { class: 'cover' }, j.file ? h('img', { src: `/api/jobs/${j.id}/cover.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon('file')) }) : icon('text')),
    h('div', { class: 'info' }, h('b', {}, j.name || 'Question'),
      h('div', { class: 'line' },
        j.status === 'reading' ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Reading') :
          j.status === 'failed' ? h('span', { class: 'chip bad' }, 'Could not read') : h('span', {}, `${n} question${n === 1 ? '' : 's'}`),
        lessons.length ? h('span', {}, `· ${lessons.length} lesson${lessons.length === 1 ? '' : 's'}`) : null,
        building ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Building') : null,
        h('span', {}, `· ${ago(j.opened || j.created)}`))),
    icon('chevron', 'chev'));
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
    if (!j) { body.replaceChildren(store.loaded ? h('div', { class: 'empty' }, h('b', {}, 'Not found'), 'This upload is not in your library.') : null); return; }
    title.replaceChildren(h('b', {}, j.name || 'Question'), h('span', { class: 'sub' }, j.subject ? `${j.subject} · ${j.questions?.length || 0} questions` : ''));
    // A new upload has no lessons of its own yet: any lesson there is the one started for it (it may have started
    // before this page first saw the upload).
    seen ||= new Set(params.get('new') ? [] : Object.keys(j.lessons || {}));
    // A single question starts its lesson straight after reading: go there (only when this upload was just made).
    if (params.get('new') && j.questions?.length === 1) {
      const part = Object.keys(j.lessons || {}).find((p) => !seen.has(p));
      if (part) return go(`/l/${id}/${part}`, { replace: true });
    }
    if (j.status === 'reading' || j.status === 'queued') {
      body.replaceChildren(h('div', { class: 'card reading' }, h('b', {}, 'Reading the questions…'),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Listing every question in your upload. This takes a few seconds.'),
        h('div', { class: 'progress busy' }, h('i'))));
      return;
    }
    if (j.status === 'failed') { body.replaceChildren(h('div', { class: 'card reading' }, h('b', { class: 'error' }, 'Could not read this upload'), h('p', { class: 'muted' }, j.error))); return; }
    body.replaceChildren(h('div', { class: 'questions' }, (j.questions || []).map((q) => questionCard(j, q, opened))));
  };
  draw();
  return subscribe(draw);
}

function questionCard(j, q, opened) {
  let type = getSetting('explanation') || 'teach';
  const lessons = Object.entries(j.lessons || {}).filter(([, l]) => l.qid === q.id);
  const text = h('div', { class: `q-text ${opened.has(q.id) ? '' : 'clamp'}`, onclick: (e) => { e.currentTarget.classList.toggle('clamp'); opened.has(q.id) ? opened.delete(q.id) : opened.add(q.id); } }, rich(q.text),
    q.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(o)))) : null);
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Explanation' });
  const drawSeg = () => seg.replaceChildren(...Object.keys(LABEL).map((k) => h('button', { type: 'button', 'aria-pressed': String(type === k), title: LONG[k],
    onclick: () => { type = k; setSetting('explanation', k); drawSeg(); } }, LABEL[k])));
  drawSeg();
  const start = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    start.disabled = true;
    const existing = lessons.find(([, l]) => l.explanation === type && l.status !== 'failed');
    if (existing) return go(`/l/${j.id}/${existing[0]}`);
    try { go(`/l/${j.id}/${await startLesson(j.id, q.id, type)}`); } catch (e) { start.disabled = false; alert(e.message); }
  } }, icon('play'), 'Start');
  return h('article', { class: 'card q' },
    h('div', { class: 'q-top' }, h('span', { class: 'qn' }, qLabel(q.id)), text),
    lessons.length ? h('div', { class: 'made' }, lessons.map(([part, l]) => h('button', { type: 'button', onclick: () => go(`/l/${j.id}/${part}`) },
      icon(l.status === 'done' ? 'play' : 'clock'), LABEL[l.explanation],
      l.status === 'done' ? h('span', { class: 'muted' }, l.resume?.t && !l.resume.done ? `${fmt(l.resume.t)} / ${fmt(l.seconds)}` : fmt(l.seconds)) : statusChip(l)))) : null,
    h('div', { class: 'q-actions' }, seg, h('span', { class: 'grow' }), start));
}

export { typePicker };
