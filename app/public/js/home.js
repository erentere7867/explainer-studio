// Home Study Desk (#/) and Upload / Lecture Study Guide view (#/u/<id>).
import { courseGrid, editCourses, shortDate } from './courses.js';
import { ago, cleanOptText, cleanQText, fill, fmt, h, icon, menu, plural, rich, toast } from './dom.js';
import { go } from './main.js';
import { inlineReply } from './reply.js';
import { confirmSheet, openLibrary, qLabel, renamePrompt, sheet, typePicker } from './sheets.js';
import {
  LABEL, addExam, courseOf, friendly, getSetting, hrefOf, job as jobOf,
  loadOverview, moveJob, nounOf, removeJob, renameJob,
  setSetting, startLesson, startTopicLesson, store, subscribe, titleOf, whyFailed,
} from './store.js';
import { createToday } from './today.js';
import { topBar } from './top.js';

function statusChip(l) {
  if (l.status === 'done') return l.resume?.done ? h('span', { class: 'chip good' }, icon('check'), 'Watched') : null;
  if (l.status === 'failed') return h('span', { class: 'chip bad' }, 'Failed');
  return h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), l.status === 'queued' ? 'Waiting' : 'Building');
}

function installHint() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const ios = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let dismissed = false;
  try { dismissed = localStorage.getItem('es-install-hint') === 'no'; } catch {}
  if (standalone || !ios || dismissed) return null;
  const box = h('div', { class: 'install' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }),
    h('div', { class: 'grow' }, h('b', {}, 'Keep it on your Home Screen'), 'Tap ', icon('share', 'share'), ' Share, then “Add to Home Screen” for full-screen Apple Pencil study.'),
    h('button', { class: 'icon-btn', 'aria-label': 'Dismiss', onclick: () => { try { localStorage.setItem('es-install-hint', 'no'); } catch {} box.remove(); } }, icon('close')));
  return box;
}

export function homeView(root) {
  const body = h('main', { class: 'page home' });
  const acct = topBar({ title: h('div', { class: 'brand' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }), 'Explainer Studio') });
  root.replaceChildren(acct.bar, h('div', { class: 'scroll' }, body));

  let filter = '', tab = 'all', coursesKey = '', alive = true;
  const today = createToday();
  const coursesSec = h('section', { class: 'section', hidden: true });
  const find = h('input', { class: 'input search-sm', type: 'search', placeholder: 'Filter library…', 'aria-label': 'Filter library', oninput: (e) => { filter = e.target.value.toLowerCase(); drawLibrary(); } });
  const tabsEl = h('div', { class: 'seg lib-tabs', role: 'group', 'aria-label': 'Library filter' });
  const uploads = h('div', { class: 'uploads' }), empty = h('div', { class: 'empty' });
  const libHead = h('div', { class: 'section-head wrap' }), libTools = h('div', { class: 'lib-tools' }, tabsEl, find);
  const libSec = h('section', { class: 'section', hidden: true }, libHead, libTools, uploads, empty);

  fill(body, today.el, installHint(), coursesSec, libSec);

  const drawTabs = () => {
    const items = [['all', 'All'], ['lessons', 'Lessons'], ['notes', 'Notes and slides'], ['sets', 'Question sets']];
    fill(tabsEl, items.map(([k, label]) => h('button', { 'aria-pressed': String(tab === k), onclick: () => { tab = k; drawTabs(); drawLibrary(); } }, label)));
  };
  drawTabs();

  function drawCourses() {
    const key = JSON.stringify([store.memory?.courses, store.memory?.plans?.length, store.overview?.concepts?.length, store.overview?.due?.length, store.jobs.map((j) => [j.id, j.courseId, j.rev])]);
    if (key === coursesKey) return;
    coursesKey = key;
    coursesSec.hidden = !store.memory;
    if (!store.memory) return;
    fill(coursesSec, h('div', { class: 'section-head' }, h('h2', {}, 'Courses'),
      h('div', { class: 'head-actions' },
        store.memory.courses.length ? h('button', { class: 'btn quiet sm', onclick: () => go('/courses') }, 'View all') : null,
        h('button', { class: 'btn secondary sm', onclick: editCourses }, icon('plus'), store.memory.courses.length ? 'Edit' : 'Add course'))),
    courseGrid(store.overview));
  }

  const cardCache = new Map();
  function matchesTab(j) {
    if (tab === 'notes') return j.kind === 'notes';
    if (tab === 'lessons') return j.kind === 'topic' || Object.values(j.lessons || {}).some((l) => l.status !== 'failed');
    if (tab === 'sets') return j.kind !== 'topic' && j.kind !== 'notes';
    return true;
  }

  function drawLibrary() {
    const hasAny = store.jobs.length > 0;
    libSec.hidden = !hasAny;
    if (!hasAny) return;
    find.hidden = store.jobs.length <= 6;
    const list = store.jobs.filter((j) => matchesTab(j) && (!filter || `${titleOf(j)} ${j.name || ''} ${j.subject || ''} ${courseOf(j)?.name || ''}`.toLowerCase().includes(filter)));
    fill(libHead, h('h2', {}, 'Library'), h('span', { class: 'muted small tabular' }, `${list.length} of ${store.jobs.length}`));
    uploads.hidden = !list.length;
    empty.hidden = !!list.length;
    if (!list.length) {
      empty.replaceChildren(h('b', {}, 'No matching items'), 'Try switching tabs or clearing your filter.');
      uploads.replaceChildren();
      return;
    }
    const activeIds = new Set(store.jobs.map((j) => j.id));
    for (const id of cardCache.keys()) if (!activeIds.has(id)) cardCache.delete(id);
    uploads.replaceChildren(...list.map((j) => {
      const rev = `${j.rev || 0}:${j.opened || 0}:${courseOf(j)?.name || ''}`, hit = cardCache.get(j.id);
      if (hit && hit.rev === rev) return hit.el;
      const el = uploadCard(j);
      cardCache.set(j.id, { rev, el });
      return el;
    }));
  }

  const draw = () => { if (!alive) return; acct.sync(); today.draw(store.overview); drawCourses(); drawLibrary(); };
  draw();
  loadOverview().catch(() => {});
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) today.focus();
  const off = subscribe(draw);
  return () => { alive = false; off(); };
}

export function uploadCard(j) {
  const lessons = Object.values(j.lessons || {}), building = lessons.some((l) => ['queued', 'running'].includes(l.status));
  const n = j.kind === 'notes' ? (j.topics?.length || 0) : (j.questions?.length || 0);
  const title = titleOf(j), shot = Object.entries(j.lessons || {}).find(([, l]) => l.status === 'done');
  const more = h('button', { class: 'icon-btn more', 'aria-label': `More for ${title}`, onclick: () => menu(more, [
    { label: 'Rename', icon: 'edit', onclick: () => renamePrompt({ title: 'Rename', label: 'Name', value: titleOf(j), onSave: (v) => renameJob(j.id, v) }) },
    ...(store.memory?.courses.length ? [{ label: 'Move to a course', icon: 'library', onclick: () => courseSheet(j) }] : []),
    { label: 'Remove', icon: 'trash', onclick: () => removeSheet(j, building) }], { label: nounOf(j) }) }, icon('more'));

  const kindTag = j.kind === 'notes' ? h('span', { class: 'chip accent' }, icon('notes'), 'Study guide')
    : j.kind === 'topic' ? h('span', { class: 'chip' }, 'Topic lesson') : null;
  const subParts = [
    courseOf(j)?.name || j.subject,
    j.kind === 'notes' ? plural(n, 'module') : j.kind === 'topic' ? null : plural(n, 'question'),
    lessons.length && j.kind !== 'topic' ? plural(lessons.length, 'lesson') : null,
    ago(j.opened || j.created),
  ].filter(Boolean).join(', ');

  return h('div', { class: 'upload-wrap' },
    h('button', { class: 'upload', onclick: () => go(hrefOf(j)) },
      shot ? h('div', { class: 'cover board' }, h('img', { src: `/lesson/${j.id}/${shot[0]}/thumb/${shot[1].boards?.[0]?.id || 's0'}.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon('play')) }))
        : h('div', { class: 'cover' }, j.file ? h('img', { src: `/api/jobs/${j.id}/cover.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon(j.kind === 'notes' ? 'notes' : 'file')) }) : icon(j.kind === 'notes' ? 'notes' : j.kind === 'topic' ? 'sparkle' : 'text')),
      h('div', { class: 'info' }, h('b', {}, rich(title)),
        h('div', { class: 'line' },
          j.status === 'reading' ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Reading')
            : j.status === 'failed' ? h('span', { class: 'chip bad' }, 'Could not read') : kindTag,
          building ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Building') : null,
          h('span', { class: 'facts' }, subParts)))),
    more);
}

function courseSheet(j) {
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const move = async (courseId) => {
    try { await moveJob(j.id, courseId); close(); toast(courseId ? `Moved to ${courseOf(jobOf(j.id))?.name}.` : 'Not filed under a course.'); }
    catch (e) { err.textContent = friendly(e); err.hidden = false; }
  };
  const row = (id, name) => {
    const on = (courseOf(j)?.id || '') === id;
    return h('button', { class: `pick${on ? ' on' : ''}`, 'aria-pressed': String(on), onclick: () => (on && (id || j.courseId === '') ? close() : move(id)) }, h('span', {}, name), on ? icon('check') : null);
  };
  const close = sheet({ title: 'Move to a course', body: [h('div', { class: 'picks' }, store.memory.courses.map((c) => row(c.id, c.name)), row('', 'No course')), err] });
}

function courseChip(j) {
  if (!store.memory?.courses.length) return null;
  const c = courseOf(j);
  return h('button', { class: 'chip filed', 'aria-label': c ? `Filed under ${c.name}. Change` : 'File under a course', onclick: () => courseSheet(j) },
    icon('library'), h('span', {}, c ? c.name : 'File under a course'), j.filed === 'auto' && c ? h('small', {}, 'filed') : null);
}

const removeSheet = (j, building) => {
  const n = Object.keys(j.lessons || {}).length;
  confirmSheet({
    title: `Remove this ${nounOf(j)}?`,
    disabled: building,
    message: building ? 'A lesson is still being made for it. Remove it once that is done.'
      : `“${titleOf(j)}” and its ${plural(n, 'lesson')}, board ink, tutor chats, and learning history for it will be deleted.`,
    onConfirm: async () => { await removeJob(j.id); toast('Removed.'); },
  });
};

const hasLessonsOrSolved = (j) => Boolean(Object.values(j.lessons || {}).some((l) => l.status === 'done') || (j.questions || []).some((q) => q.solved || q.summary || q.answer));

// Structured Lecture Notes / Slides / Syllabus Breakdown view
function renderNotesGuide(j) {
  const n = j.notes || {}, topics = j.topics || j.questions || [], course = courseOf(j);
  const exams = (n.exams || []).filter((e) => e.date);
  const examCard = exams.length ? h('section', { class: 'card guide-block' },
    h('div', { class: 'guide-head' }, icon('clock'), h('h2', {}, 'Exam dates detected in syllabus')),
    h('div', { class: 'detected-exams' }, exams.map((e) => {
      const btn = h('button', {
        class: 'btn secondary sm',
        disabled: !course,
        title: course ? `Add to ${course.name}` : 'File under a course first',
        onclick: async () => {
          btn.disabled = true;
          try { await addExam(course.id, { kind: e.kind, title: e.title, date: e.date }); btn.textContent = 'Added'; toast(`Saved ${e.title || e.kind} to ${course.name}.`); }
          catch (err) { btn.disabled = false; toast(friendly(err)); }
        },
      }, icon('plus'), course ? `Add to ${course.name}` : 'File to a course first');
      return h('div', { class: 'detected-exam' },
        h('div', {}, h('b', {}, e.title || e.kind), h('span', { class: 'muted small' }, `, ${shortDate(e.date)}`)),
        btn);
    }))) : null;

  const insights = (n.formulas?.length || n.traps?.length) ? h('div', { class: 'guide-cols' },
    n.formulas?.length ? h('section', { class: 'card guide-block' },
      h('div', { class: 'guide-head' }, icon('layers'), h('h2', {}, 'Key formulas')),
      h('ul', { class: 'cheat-formulas' }, n.formulas.map((f) => h('li', { class: 'msg-body' }, ...inlineReply(f))))) : null,
    n.traps?.length ? h('section', { class: 'card guide-block' },
      h('div', { class: 'guide-head' }, icon('help'), h('h2', {}, 'Watch out for')),
      h('ul', { class: 'guide-traps' }, n.traps.map((t) => h('li', {}, ...inlineReply(t))))) : null) : null;

  const topicCards = topics.map((t, i) => {
    const lessons = Object.entries(j.lessons || {}).filter(([, l]) => l.qid === t.id && l.status !== 'failed');
    const existing = lessons[0];
    const watchBtn = h('button', {
      class: 'btn primary sm',
      onclick: async () => {
        if (existing) return go(`/l/${j.id}/${existing[0]}`);
        watchBtn.disabled = true; watchBtn.textContent = 'Starting…';
        try { go(`/l/${j.id}/${await startLesson(j.id, t.id, 'topic')}`); }
        catch (e) { watchBtn.disabled = false; watchBtn.textContent = 'Watch lesson'; toast(friendly(e)); }
      },
    }, icon('play'), existing ? (existing[1].status === 'done' ? 'Open lesson' : 'Opening…') : 'Watch board lesson');
    const drillBtn = h('button', {
      class: 'btn secondary sm',
      onclick: () => go(`/review?mode=diagnostic&topic=${encodeURIComponent(t.title)}${j.courseId ? `&course=${j.courseId}` : ''}`),
    }, icon('quiz'), 'Quick drill');
    return h('article', { class: 'card module-card' },
      h('div', { class: 'module-top' },
        h('span', { class: 'qn' }, `${i + 1}`),
        h('div', { class: 'module-copy' },
          h('b', {}, rich(t.title || t.teach?.topic || '')),
          t.summary ? h('p', { class: 'muted small' }, rich(t.summary)) : null,
          t.concepts?.length ? h('div', { class: 'module-tags' }, t.concepts.map((c) => h('span', { class: 'chip' }, c))) : null)),
      h('div', { class: 'module-actions' }, existing ? statusChip(existing[1]) : null, drillBtn, watchBtn));
  });

  return [
    h('section', { class: 'card guide-hero' },
      h('div', { class: 'guide-hero-top' },
        h('div', { class: 'guide-hero-copy' },
          h('h1', {}, rich(titleOf(j))),
          h('p', { class: 'byline' }, j.subject ? `Study guide for ${j.subject}` : 'Study guide'),
          n.summary ? h('p', { class: 'muted' }, rich(n.summary)) : null),
        h('div', { class: 'guide-hero-cta' },
          h('button', { class: 'btn primary', onclick: () => go(`/review?mode=diagnostic&job=${j.id}${j.courseId ? `&course=${j.courseId}` : ''}`) }, icon('quiz'), 'Quiz me on this'),
          course ? h('button', { class: 'btn secondary', onclick: () => go(`/cheat/course/${course.id}`) }, icon('notes'), 'Course cheat sheet') : null))),
    examCard,
    insights,
    h('section', { class: 'section' },
      h('div', { class: 'section-head' }, h('h2', {}, 'Micro-lesson modules'), h('span', { class: 'muted small' }, `${plural(topics.length, 'module')} · Watch any or drill first`)),
      h('div', { class: 'modules-list' }, topicCards)),
  ];
}

export function uploadView(root, id, params) {
  const body = h('main', { class: 'page' }), title = h('div', { class: 'stack' }), from = courseOf(jobOf(id));
  const acct = topBar({ title, back: from ? { to: `/c/${from.id}`, label: `Back to ${from.name}` } : { to: '/', label: 'Home' },
    actions: [h('button', { class: 'icon-btn', 'aria-label': 'Library', title: 'Library', onclick: () => openLibrary({}) }, icon('library'))] });
  root.replaceChildren(acct.bar, h('div', { class: 'scroll' }, body));
  const opened = new Set();
  let seen = null;
  const draw = () => {
    acct.sync();
    const j = jobOf(id);
    if (!j) return fill(body, store.loaded ? h('div', { class: 'empty' }, h('b', {}, 'Not found'), 'This is not in your library.') : null);
    const kindSub = j.kind === 'notes' ? plural(j.topics?.length || 0, 'module') : j.kind === 'topic' ? 'Topic lesson' : j.questions?.length ? plural(j.questions.length, 'question') : null;
    fill(title, h('b', {}, rich(titleOf(j))), h('span', { class: 'sub' }, [courseOf(j)?.name || j.subject, kindSub].filter(Boolean).join(', ')));
    seen ||= new Set(params.get('new') ? [] : Object.keys(j.lessons || {}));
    if (j.kind !== 'notes' && j.status !== 'reading' && j.status !== 'queued' && params.get('new') && j.questions?.length === 1) {
      const part = Object.keys(j.lessons || {}).find((p) => !seen.has(p));
      if (part) return go(`/l/${id}/${part}`, { replace: true });
    }
    const reading = j.status === 'reading' || j.status === 'queued', hasQ = (j.questions?.length || 0) > 0;
    if (reading && !hasQ) {
      return fill(body, h('div', { class: 'card reading' }, h('b', {}, j.kind === 'topic' ? 'Preparing your lesson…' : 'Reading your material…'),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Detecting questions, lecture modules, formulas, and exam dates.'),
        h('div', { class: 'progress busy' }, h('i'))));
    }
    if (j.status === 'failed' && !hasQ) {
      return fill(body, h('div', { class: 'card reading' }, h('b', { class: 'error' }, j.kind === 'topic' ? 'This lesson could not be prepared' : 'Could not read this file'),
        h('p', { class: 'muted' }, j.kind === 'topic' ? whyFailed(j.error) : j.error),
        h('div', {}, h('button', { class: 'btn secondary sm', onclick: () => go(from ? `/c/${from.id}` : '/') }, 'Back'))));
    }
    if (j.kind === 'notes') {
      const streamBanner = reading ? h('div', { class: 'card reading-banner', role: 'status' }, h('i', { class: 'dot pulse' }), h('span', {}, 'Extracting more modules…'), h('div', { class: 'progress busy' }, h('i'))) : null;
      return fill(body, j.status === 'ready' ? courseChip(j) : null, ...renderNotesGuide(j), streamBanner);
    }
    const actions = hasLessonsOrSolved(j) ? h('div', { class: 'upload-actions' },
      h('span', { class: 'muted small' }, 'Formulas, verified answers & common traps'),
      h('button', { class: 'btn soft sm', onclick: () => go(`/cheat/${j.id}`) }, icon('notes'), 'Exam cheat sheet')) : null;
    const streamBanner = reading ? h('div', { class: 'card reading-banner', role: 'status' }, h('i', { class: 'dot pulse' }), h('span', {}, 'Reading more questions…'), h('div', { class: 'progress busy' }, h('i'))) : null;
    fill(body, j.status === 'ready' ? courseChip(j) : null, actions, h('div', { class: 'questions' }, (j.questions || []).map((q) => questionCard(j, q, opened)), streamBanner));
  };
  draw();
  return subscribe(draw);
}

function questionCard(j, q, opened) {
  let type = q.teach ? 'topic' : getSetting('explanation') || 'teach';
  const lessons = Object.entries(j.lessons || {}).filter(([, l]) => l.qid === q.id);
  const text = h('div', {
    class: `q-text ${opened.has(q.id) ? '' : 'clamp'}`,
    onclick: (e) => { e.currentTarget.classList.toggle('clamp'); if (opened.has(q.id)) opened.delete(q.id); else opened.add(q.id); },
  }, q.teach ? [h('b', {}, q.teach.topic), q.teach.knows ? h('div', { class: 'muted small' }, `Starting from: ${q.teach.knows}`) : null] : rich(cleanQText(q.text)),
  q.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(cleanOptText(o))))) : null);
  const exists = () => lessons.find(([, l]) => l.explanation === type && l.status !== 'failed');
  const failed = () => lessons.find(([, l]) => l.explanation === type && l.status === 'failed');
  const note = h('span', { class: 'failed-note small grow', role: 'status', hidden: true }), picker = h('div'), err = h('span', { class: 'error small', role: 'alert', hidden: true });
  const start = h('button', { class: 'btn primary', onclick: async () => {
    const have = exists();
    if (have) return go(`/l/${j.id}/${have[0]}`);
    start.disabled = true; err.hidden = true;
    try { go(`/l/${j.id}/${await startLesson(j.id, q.id, type)}`); }
    catch (e) { start.disabled = false; err.textContent = friendly(e); err.hidden = false; start.lastChild.textContent = 'Try again'; }
  } }, icon('play'), h('span', {}, 'Start'));
  const drawStart = () => {
    const fail = failed();
    start.lastChild.textContent = exists() ? 'Open' : fail ? 'Try again' : 'Start';
    note.hidden = !!exists() || !fail;
    if (!note.hidden) note.textContent = `This lesson could not be made. ${whyFailed(fail[1].error)}`;
  };
  if (!q.teach) picker.replaceChildren(typePicker(type, (k) => { type = k; setSetting('explanation', k); drawStart(); }));
  drawStart();
  const made = lessons.filter(([, l]) => l.status !== 'failed');
  return h('article', { class: 'card q' },
    h('div', { class: 'q-top' }, h('span', { class: 'qn' }, qLabel(q.id, q)), text),
    made.length ? h('div', { class: 'made' }, made.map(([part, l]) => h('button', { onclick: () => go(`/l/${j.id}/${part}`) },
      icon(l.status === 'done' ? 'play' : 'clock'), LABEL[l.explanation],
      l.status === 'done' ? h('span', { class: 'muted' }, l.resume?.t && !l.resume.done ? `${fmt(l.resume.t)} / ${fmt(l.seconds)}` : fmt(l.seconds)) : statusChip(l)))) : null,
    h('div', { class: 'q-actions' }, picker, h('div', { class: 'go' }, note, err, start)));
}

export async function launchTopicGap({ topic, knows = '', courseId = null }) {
  toast(`Starting verified lesson on “${topic}”…`);
  const { id, part } = await startTopicLesson({ topic, knows, depth: 'standard', courseId });
  go(`/l/${id}/${part}`);
}
