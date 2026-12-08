// Home (the library: continue where you left off, your lessons and question sets) and a question set's questions.
import { ago, cleanOptText, cleanQText, edgeFade, fill, fmt, h, icon, menu, rich, toast } from './dom.js';
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { courseGrid, editCourses, nextExam, plural, shortDate } from './courses.js';
import { go } from './main.js';
import { reviewHome, when } from './review.js';
import { openAccountSheet, openLibrary, openSettings, qLabel, sheet, typePicker } from './sheets.js';
import { LABEL, api, courseOf, currentSettings, friendly, getSetting, job as jobOf, moveJob, prefetch, recentLessons, removeJob, renameJob, setSetting, startLesson, store, subscribe, titleOf, hrefOf, nounOf } from './store.js';

const TRIES = ['Find the derivative of x² sin x', 'Why does a buffer resist a change in pH?', 'A 2 kg block slides down a 30° incline. Find its acceleration.'];

function accountPillText(acc) {
  if (!acc?.plan) return null;
  const detail = typeof acc.credits === 'number' ? `${acc.credits} left` : '';
  return { plan: acc.plan.name, detail };
}

function makeAccountPill() {
  const pill = h('button', { class: 'account-pill', type: 'button', hidden: true, 'aria-label': 'Account and plan', onclick: openAccountSheet });
  const sync = () => {
    const info = accountPillText(store.account);
    pill.hidden = !info;
    if (info) fill(pill, h('span', { class: 'plan-name' }, info.plan), info.detail ? h('span', { class: 'plan-usage tabular' }, info.detail) : null);
  };
  sync();
  return { pill, sync };
}

const topbar = (accountBtn, ...middle) => h('header', { class: 'topbar' }, ...middle, accountBtn,
  store.memory ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'What your tutor knows', title: 'What your tutor knows', onclick: () => go('/memory') }, icon('user')) : null,
  h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Settings', title: 'Settings', onclick: openSettings }, icon('settings')));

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

/** A page's top bar with a way back home: { bar, sync } (sync redraws the account pill). */
export function pageTop(title, ...extra) {
  const acct = makeAccountPill();
  return { sync: acct.sync, bar: topbar(acct.pill,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Home', onclick: () => go('/') }, icon('left')),
    h('div', { class: 'title' }, title), ...extra) };
}

/** Today: the lesson to go back to, what is due for review, and the next exam. Only what there is; each cell opens its place. */
function todayStrip(overview) {
  const cell = (label, big, text, path, extra = null) => h('button', { class: 'today-cell', type: 'button', onclick: () => go(path) },
    h('span', { class: 'label' }, label), extra, big == null ? null : h('span', { class: 'big mono' }, big), h('span', { class: 'text' }, text));
  const r = recentLessons().find((x) => x.lesson.status !== 'failed' && !x.lesson.resume?.done);
  const due = overview?.due?.length || 0, exam = nextExam();
  const l = r?.lesson, done = l?.status === 'done';
  const cells = [
    r ? cell(done ? 'Continue' : 'Being made', null,
      h('span', {}, h('b', {}, rich(cleanQText(r.question?.text?.split('\n')[0] || r.job.name))),
        h('small', { class: 'mono' }, done ? (l.resume?.t ? `${fmt(l.resume.t)} of ${fmt(l.seconds)}` : fmt(l.seconds)) : l.stage || 'Building')),
      `/l/${r.job.id}/${r.part}`,
      h('span', { class: 'shot' }, done ? h('img', { src: `/lesson/${r.job.id}/${r.part}/thumb/${l.boards?.[0]?.id || 's0'}.jpg`, alt: '', loading: 'lazy' }) : null, h('span', { class: 'play' }, icon('play')))) : null,
    due ? cell('Review', due, `${due === 1 ? 'idea is' : 'ideas are'} due today`, '/review')
      : overview?.concepts?.some((c) => c.lessons?.length) ? cell('Review', null, h('span', {}, h('b', {}, 'Nothing due'), h('small', {}, overview.next ? `Next review ${when(overview.next)}. Practise anyway` : 'Practise anyway')), '/review')
      : null,
    exam ? cell('Next exam', exam.days, `${exam.days === 1 ? 'day' : 'days'} to ${exam.course.name} · ${shortDate(exam.course.exam)}`, `/c/${exam.course.id}`) : null,
  ].filter(Boolean);
  // The exam alone is already on its course's row below.
  return cells.length > 1 || (cells.length && !exam) ? h('div', { class: 'today' }, cells) : null;
}

export function homeView(root) {
  const body = h('main', { class: 'page home' });
  const acct = makeAccountPill();
  root.replaceChildren(
    topbar(acct.pill, h('div', { class: 'title' }, h('div', { class: 'brand' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }), 'Explainer Studio'))),
    h('div', { class: 'scroll' }, body));
  let filter = '', overview = null, topKey = null;
  const find = h('input', { class: 'input', type: 'search', placeholder: 'Find a lesson', 'aria-label': 'Find a lesson', oninput: (e) => { filter = e.target.value.toLowerCase(); drawUploads(); } });
  const uploads = h('div', { class: 'uploads' });
  const empty = h('div', { class: 'empty' });
  const findRow = h('div', { class: 'field', hidden: true }, find);
  const uploadsHead = h('span', { class: 'muted small tabular' });
  const today = h('section', { class: 'section', 'aria-label': 'Today' }), courses = h('section', { class: 'section' });
  const review = reviewHome({ card: false, onData: (d) => { overview = d; drawTop(); } }); // strengths, mistakes and what to do next (review.js)
  const ask = askBox({ placeholder: 'Ask anything, or name a topic to learn', onAsk: (t) => askAgent(t, currentSettings()) }), askText = ask.querySelector('textarea');
  // A new student has nothing to open yet: three questions to try, one tap each.
  const tries = h('div', { class: 'tries ask-tries', hidden: true }, TRIES.map((t) => h('button', { class: 'chip try', type: 'button',
    onclick: () => { ask.querySelector('.ask-file:not([hidden]) button')?.click(); askText.value = t; askText.dispatchEvent(new Event('input')); askText.focus(); } }, t)));
  // The way back into the conversation with the study agent, once there is one.
  const talk = h('button', { class: 'agent-resume', type: 'button', hidden: true, onclick: () => go('/a') }, icon('user'), h('span', {}, h('b', {}, 'Your study assistant'), h('small', {})), icon('chevron'));
  api('/api/agent/threads').then(({ threads }) => { if (!threads[0]) return; talk.querySelector('small').textContent = `Last talked ${ago(threads[0].at)} · continue the conversation`; talk.hidden = false; }).catch(() => {});
  const continueSec = h('section', { class: 'section', hidden: true });
  const uploadsSec = h('section', { class: 'section' },
    h('div', { class: 'section-head' }, h('h2', {}, 'Your lessons'), uploadsHead),
    findRow, uploads, empty);
  fill(body,
    h('div', { class: 'hello' }, h('h1', {}, 'What do you want to learn?')),
    ask, talk, tries,
    installHint(),
    today, courses, continueSec, review, uploadsSec);

  function drawTop() {
    const r = recentLessons().find((x) => x.lesson.status !== 'failed' && !x.lesson.resume?.done);
    const key = JSON.stringify([r && [r.job.id, r.part, r.lesson.status, r.lesson.stage, Math.round(r.lesson.resume?.t || 0)], overview?.due?.length, overview?.concepts?.length,
      store.memory?.courses, store.jobs.map((j) => [j.id, j.courseId, Object.keys(j.lessons || {}).length])]);
    if (key === topKey) return;
    topKey = key;
    const strip = todayStrip(overview);
    today.hidden = !strip;
    fill(today, strip);
    fill(courses, h('div', { class: 'section-head' }, h('h2', {}, 'Courses'),
      store.memory?.courses.length ? h('button', { class: 'link', type: 'button', onclick: editCourses }, 'Edit courses') : null), courseGrid(overview));
    courses.hidden = !store.memory;
  }

  const cardCache = new Map(); // jobId -> { rev, el }
  let lastRecentKey = null;
  const drawUploads = () => {
    const list = store.jobs.filter((j) => !filter || `${titleOf(j)} ${j.name || ''} ${j.subject || ''} ${courseOf(j)?.name || ''}`.toLowerCase().includes(filter));
    findRow.hidden = store.jobs.length <= 8;
    uploadsSec.hidden = store.loaded && !store.jobs.length;
    tries.hidden = !store.loaded || !!store.jobs.length;
    uploadsHead.textContent = store.jobs.length ? `${store.jobs.length}` : '';
    uploads.hidden = !list.length;
    empty.hidden = !!list.length || !store.loaded;
    if (!list.length) {
      empty.replaceChildren(...(store.jobs.length ? [h('b', {}, 'No match'), 'Try another word.'] : [h('b', {}, 'Nothing here yet'), 'Your lessons and questions will be kept here.']));
      uploads.replaceChildren();
      return;
    }
    const activeIds = new Set(store.jobs.map((j) => j.id));
    for (const id of cardCache.keys()) if (!activeIds.has(id)) cardCache.delete(id);
    const nodes = list.map((j) => {
      const rev = `${j.rev || 0}:${j.opened || 0}:${courseOf(j)?.name || ''}`;
      const hit = cardCache.get(j.id);
      if (hit && hit.rev === rev) return hit.el;
      const el = uploadCard(j);
      cardCache.set(j.id, { rev, el });
      return el;
    });
    uploads.replaceChildren(...nodes);
  };
  const draw = () => {
    acct.sync();
    drawTop();
    const recent = recentLessons().filter((r) => r.lesson.status !== 'failed').slice(0, 8);
    const recentKey = recent.map((r) => `${r.job.id}:${r.part}:${r.job.rev || 0}:${r.lesson.resume?.t || 0}`).join('|');
    if (recentKey !== lastRecentKey) {
      lastRecentKey = recentKey;
      continueSec.hidden = !recent.length;
      if (recent.length) {
        fill(continueSec, h('div', { class: 'section-head' }, h('h2', {}, 'Recent lessons')), edgeFade(h('div', { class: 'rail' }, recent.map(resumeCard))));
      } else continueSec.replaceChildren();
    }
    drawUploads();
  };
  draw();
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) askText.focus({ preventScroll: true });
  return subscribe(draw);
}

export function resumeCard({ job, part, lesson: l, question: q }) {
  const done = l.status === 'done';
  const pct = done && l.seconds ? Math.min(100, (100 * (l.resume?.t || 0)) / l.seconds) : l.progress || 0;
  const first = l.boards?.[0]?.id || 's0';
  return h('button', { class: 'resume', type: 'button', onclick: () => go(`/l/${job.id}/${part}`) },
    h('div', { class: 'shot' },
      done ? h('img', { src: `/lesson/${job.id}/${part}/thumb/${first}.jpg`, alt: '', loading: 'lazy' }) : h('div', { class: 'skeleton', style: { position: 'absolute', inset: 0, opacity: 0.12 } }),
      h('div', { class: 'progress' }, h('i', { style: { width: `${pct}%` } })),
      h('span', { class: 'play' }, icon('play'))),
    h('div', { class: 'meta' },
      h('b', {}, `${qLabel(l.qid, q)} · `, rich(cleanQText(q?.text?.split('\n')[0] || job.name))),
      h('span', {}, done ? `${LABEL[l.explanation]} · ${l.resume?.t ? `${fmt(l.resume.t)} of ${fmt(l.seconds)}` : fmt(l.seconds)}` : `${LABEL[l.explanation]} · ${l.stage || 'Building'}`)));
}

export function uploadCard(j) {
  const lessons = Object.values(j.lessons || {});
  const building = lessons.some((l) => ['queued', 'running'].includes(l.status));
  const n = j.questions?.length || 0, title = titleOf(j);
  const more = h('button', { class: 'icon-btn more', type: 'button', 'aria-label': `More for ${title}`, onclick: () => menu(more, [
    { label: 'Rename', icon: 'edit', onclick: () => renameSheet(j) },
    ...(store.memory?.courses.length ? [{ label: 'Move to a course', icon: 'library', onclick: () => courseSheet(j) }] : []),
    { label: 'Remove', icon: 'trash', onclick: () => removeSheet(j, building) }], { label: nounOf(j) === 'lesson' ? 'Lesson' : 'Question set' }) }, icon('more'));
  return h('div', { class: 'upload-wrap' },
    h('button', { class: 'upload', type: 'button', onclick: () => go(hrefOf(j)) },
      h('div', { class: 'cover' }, j.file ? h('img', { src: `/api/jobs/${j.id}/cover.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon('file')) }) : icon('text')),
      h('div', { class: 'info' }, h('b', {}, rich(title)),
        h('div', { class: 'line' },
          j.status === 'reading' ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Reading') :
            j.status === 'failed' ? h('span', { class: 'chip bad' }, 'Could not read') : h('span', {}, [courseOf(j)?.name || j.subject, j.kind === 'topic' ? 'Topic lesson' : plural(n, 'question')].filter(Boolean).join(' · ')),
          lessons.length && j.kind !== 'topic' ? h('span', {}, `· ${plural(lessons.length, 'lesson')}`) : null,
          building ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Building') : null,
          h('span', {}, `· ${ago(j.opened || j.created)}`)))),
    more);
}

/** Where an upload is filed: the student's courses, the one it is under marked, and "no course". */
function courseSheet(j) {
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const move = async (courseId) => {
    try { await moveJob(j.id, courseId); close(); toast(courseId ? `Moved to ${courseOf(jobOf(j.id))?.name}.` : 'Not filed under a course.'); } catch (e) { err.textContent = friendly(e); err.hidden = false; }
  };
  const row = (id, name) => {
    const on = (courseOf(j)?.id || '') === id;
    return h('button', { class: `pick${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: () => (on && (id || j.courseId === '') ? close() : move(id)) }, h('span', {}, name), on ? icon('check') : null);
  };
  const close = sheet({ title: 'Move to a course', body: [h('div', { class: 'picks' }, store.memory.courses.map((c) => row(c.id, c.name)), row('', 'No course')), err] });
}
/** On the upload's page: the course it is filed under, one tap from changing it. Nothing for a student without courses. */
function courseChip(j) {
  if (!store.memory?.courses.length) return null;
  const c = courseOf(j);
  return h('button', { class: 'chip filed', type: 'button', 'aria-label': c ? `Filed under ${c.name}. Change` : 'File under a course', onclick: () => courseSheet(j) },
    icon('library'), h('span', {}, c ? c.name : 'File under a course'), j.filed === 'auto' && c ? h('small', {}, 'filed for you') : null);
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
  const close = sheet({ title: `Remove this ${nounOf(j)}?`,
    body: [h('p', { style: { margin: 0 } }, building ? 'A lesson is still being made for it. Remove it once that is done.'
      : `“${titleOf(j)}” and its ${n} lesson${n === 1 ? '' : 's'}, your writing on the boards, your tutor conversations and learning history for it will be deleted. Aggregate usage totals remain. This cannot be undone.`), err],
    foot: [h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Keep it'), go_] });
}

const hasLessonsOrSolved = (j) => Boolean(
  Object.values(j.lessons || {}).some((l) => l.status === 'done') ||
  (j.questions || []).some((q) => q.solved || q.summary || q.answer)
);

// ── an upload: its questions, each with the three explanation types ───────────────────────────────────────────
export function uploadView(root, id, params) {
  const body = h('main', { class: 'page' });
  const title = h('div', { class: 'stack' });
  const acct = makeAccountPill();
  root.replaceChildren(
    topbar(acct.pill,
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Home', onclick: () => go('/') }, icon('left')),
      h('div', { class: 'title' }, title),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Library', title: 'Library', onclick: () => openLibrary({}) }, icon('library'))),
    h('div', { class: 'scroll' }, body));
  const opened = new Set();
  let seen = null; // lessons already there when the page opened: a new one (auto-started) opens by itself
  const draw = () => {
    acct.sync();
    const j = jobOf(id);
    if (!j) { fill(body, store.loaded ? h('div', { class: 'empty' }, h('b', {}, 'Not found'), 'This is not in your library.') : null); return; }
    fill(title, h('b', {}, rich(titleOf(j))), h('span', { class: 'sub' }, [courseOf(j)?.name || j.subject, j.kind === 'topic' ? 'Topic lesson' : j.questions?.length ? plural(j.questions.length, 'question') : null].filter(Boolean).join(' · ')));
    // A new upload has no lessons of its own yet: any lesson there is the one started for it (it may have started
    // before this page first saw the upload).
    seen ||= new Set(params.get('new') ? [] : Object.keys(j.lessons || {}));
    // A single question starts its lesson straight after reading: go there (only when this upload was just made).
    if (j.status !== 'reading' && j.status !== 'queued' && params.get('new') && j.questions?.length === 1) {
      const part = Object.keys(j.lessons || {}).find((p) => !seen.has(p));
      if (part) return go(`/l/${id}/${part}`, { replace: true });
    }
    const reading = j.status === 'reading' || j.status === 'queued';
    const hasQ = (j.questions?.length || 0) > 0;
    // A topic is its lesson: this page shows only while there is none to open (it failed, or was never started).
    if (j.kind === 'topic' && hrefOf(j) !== `/u/${id}`) return go(hrefOf(j), { replace: true });
    if (reading && !hasQ) {
      fill(body, h('div', { class: 'card reading' }, h('b', {}, j.kind === 'topic' ? 'Preparing your lesson…' : 'Reading the questions…'),
        h('p', { class: 'muted', style: { margin: 0 } }, j.kind === 'topic' ? 'This takes a few seconds.' : 'Listing every question in your photo or file. This takes a few seconds.'),
        h('div', { class: 'progress busy' }, h('i'))));
      return;
    }
    if (j.status === 'failed' && !hasQ) { fill(body, h('div', { class: 'card reading' }, h('b', { class: 'error' }, j.kind === 'topic' ? 'This lesson could not be prepared' : 'Could not read this'), h('p', { class: 'muted' }, j.error))); return; }
    const filed = j.status === 'ready' ? courseChip(j) : null;
    const actions = hasLessonsOrSolved(j) ? h('div', { class: 'upload-actions' },
      h('span', { class: 'muted small' }, 'Formulas, verified answers & common traps'),
      h('button', { class: 'btn soft sm', type: 'button', onclick: () => go(`/cheat/${j.id}`) }, icon('notes'), 'Exam Cheat Sheet')) : null;
    const streamBanner = reading ? h('div', { class: 'card reading-banner', role: 'status' },
      h('i', { class: 'dot pulse' }),
      h('span', {}, 'Reading more questions…'),
      h('div', { class: 'progress busy' }, h('i'))) : null;
    fill(body, filed, actions, h('div', { class: 'questions' }, (j.questions || []).map((q) => questionCard(j, q, opened)), streamBanner));
  };
  draw();
  return subscribe(draw);
}

function questionCard(j, q, opened) {
  let type = q.teach ? 'topic' : getSetting('explanation') || 'teach'; // a topic has one way of being taught
  const lessons = Object.entries(j.lessons || {}).filter(([, l]) => l.qid === q.id);
  const triggerPrefetch = () => {
    if (!q.teach && !lessons.some(([, l]) => l.status !== 'failed') && !j.prefetch?.[q.id]) prefetch(j.id, q.id);
  };
  const text = h('div', {
    class: `q-text ${opened.has(q.id) ? '' : 'clamp'}`,
    onclick: (e) => {
      e.currentTarget.classList.toggle('clamp');
      if (opened.has(q.id)) opened.delete(q.id);
      else { opened.add(q.id); triggerPrefetch(); }
    },
  }, q.teach ? [h('b', {}, q.teach.topic), q.teach.knows ? h('div', { class: 'muted small' }, `Starting from: ${q.teach.knows}`) : null] : rich(cleanQText(q.text)),
  q.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(cleanOptText(o))))) : null);
  const exists = () => lessons.find(([, l]) => l.explanation === type && l.status !== 'failed');
  const failed = () => lessons.some(([, l]) => l.explanation === type && l.status === 'failed');
  const note = h('span', { class: 'failed-note small grow', role: 'status', hidden: true }, 'This lesson could not be made.');
  const picker = h('div', {});
  const drawPicker = () => !q.teach && picker.replaceChildren(typePicker(type, (k) => { type = k; setSetting('explanation', k); drawStart(); triggerPrefetch(); }));
  const err = h('span', { class: 'error small', role: 'alert', hidden: true });
  const start = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    const have = exists();
    if (have) return go(`/l/${j.id}/${have[0]}`);
    start.disabled = true;
    err.hidden = true;
    try { go(`/l/${j.id}/${await startLesson(j.id, q.id, type)}`); } catch (e) { start.disabled = false; err.textContent = friendly(e); err.hidden = false; start.lastChild.textContent = 'Try again'; }
  } }, icon('play'), h('span', {}, 'Start'));
  const drawStart = () => { start.lastChild.textContent = exists() ? 'Open' : failed() ? 'Try again' : 'Start'; note.hidden = !!exists() || !failed(); };
  drawPicker();
  drawStart();
  const made = lessons.filter(([, l]) => l.status !== 'failed'); // a failed one is said beside the button that tries it again
  return h('article', { class: 'card q' },
    h('div', { class: 'q-top' }, h('span', { class: 'qn' }, qLabel(q.id, q)), text),
    made.length ? h('div', { class: 'made' }, made.map(([part, l]) => h('button', { type: 'button', onclick: () => go(`/l/${j.id}/${part}`) },
      icon(l.status === 'done' ? 'play' : 'clock'), LABEL[l.explanation],
      l.status === 'done' ? h('span', { class: 'muted' }, l.resume?.t && !l.resume.done ? `${fmt(l.resume.t)} / ${fmt(l.seconds)}` : fmt(l.seconds)) : statusChip(l)))) : null,
    h('div', { class: 'q-actions' }, picker, h('div', { class: 'go' }, note, err, start)));
}
