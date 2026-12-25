// Home (#/): today and the ask box. And one upload (#/u/<id>): its questions, or the guide its notes became.
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { ago, brand, cleanOptText, cleanQText, fill, h, icon, item, menu, plural, rich, toast } from './dom.js';
import { go } from './main.js';
import { dayText, learn, practicePath, solve } from './plan.js';
import { inlineReply } from './reply.js';
import { confirmSheet, openIdea, openLibrary, qLabel, renamePrompt, sheet } from './sheets.js';
import {
  addExam, colourOf, courseOf, courseOfLesson, friendly, ideaOf, job as jobOf, lessonsFor, loadStudy, moveJob, nounOf, removeJob, removeLesson, renameJob, store, subscribe, titleOf, whyFailed,
} from './store.js';
import { createToday } from './today.js';
import { topBar } from './top.js';

function statusChip(l) {
  if (l.status === 'ready') return l.done ? h('span', { class: 'chip good' }, icon('check'), 'Watched') : null;
  if (l.status === 'failed') return h('span', { class: 'chip bad' }, 'Could not be made');
  return h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), l.status === 'waiting' ? 'Waiting' : 'Being made');
}

function installHint() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const ios = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let dismissed = false;
  try { dismissed = localStorage.getItem('es-install-hint') === 'no'; } catch {}
  if (standalone || !ios || dismissed) return null;
  const box = h('div', { class: 'install' }, h('img', { src: '/icons/apple-touch-icon.png', alt: '' }),
    h('div', { class: 'grow' }, h('b', {}, 'Keep it on your Home Screen'), 'Tap ', icon('share', 'share'), ' Share, then “Add to Home Screen”. It opens full screen, with the Pencil.'),
    h('button', { class: 'icon-btn', 'aria-label': 'Dismiss', onclick: () => { try { localStorage.setItem('es-install-hint', 'no'); } catch {} box.remove(); } }, icon('close')));
  return box;
}

export function homeView(root) {
  const top = topBar({ title: brand() }), today = createToday(), { el: ask, text } = askBox({ send: ({ message, ...extra }) => askAgent(message, null, extra) });
  const recent = h('section', { class: 'home-lessons on-ipad' });
  root.replaceChildren(top, h('div', { class: 'scroll' }, h('main', { class: 'page home' }, today.el, recent, installHint())), h('div', { class: 'agent-foot' }, ask));
  let shown = '';
  const draw = () => {
    today.draw();
    const lessons = store.lessons.filter((l) => l.status === 'ready').slice(0, 3), key = JSON.stringify([lessons, store.memory?.courses]);
    if (key === shown) return;
    shown = key;
    fill(recent, lessons.length ? h('h2', {}, 'Your lessons') : null, h('div', { class: 'uploads' }, lessons.map(lessonCard)));
  };
  draw();
  loadStudy().catch(() => {});
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) text.focus({ preventScroll: true });
  return subscribe(draw);
}

const card = ({ path, cover, title, chips, facts, more, course }) => h('div', { class: `upload-wrap ${colourOf(course?.id)}` }, h('button', { class: 'upload', onclick: () => go(path) }, cover,
  h('div', { class: 'info' }, h('b', {}, rich(title)), h('div', { class: 'line' }, chips, h('span', {}, facts.filter(Boolean).join(', '))))), more);
const moreButton = (title, items, label) => { const b = h('button', { class: 'icon-btn more', 'aria-label': `More for ${title}`, onclick: () => menu(b, items, { label }) }, icon('more')); return b; };

/** Something the student sent in. */
export function uploadCard(j) {
  const n = j.questions?.length || 0, title = titleOf(j), glyph = j.kind === 'notes' ? 'notes' : j.file ? 'file' : 'text', made = lessonsFor(j.id).length;
  return card({ path: `/u/${j.id}`, title, course: courseOf(j), cover: h('div', { class: 'cover' }, j.file ? h('img', { src: `/api/jobs/${j.id}/cover.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon(glyph)) }) : icon(glyph)),
    chips: j.status === 'reading' ? h('span', { class: 'chip accent' }, h('i', { class: 'dot pulse' }), 'Reading') : j.status === 'failed' ? h('span', { class: 'chip bad' }, 'Could not read') : null,
    facts: [n ? plural(n, j.kind === 'notes' ? 'topic' : 'question') : null, made ? plural(made, 'lesson') : null, ago(j.created)],
    more: moreButton(title, [{ label: 'Rename', icon: 'edit', onclick: () => renamePrompt({ title: 'Rename', label: 'Name', value: title, onSave: (v) => renameJob(j.id, v) }) },
      ...(store.memory?.courses.length ? [{ label: 'Move to a course', icon: 'library', onclick: () => courseSheet(j) }] : []),
      { label: 'Remove', icon: 'trash', onclick: () => confirmSheet({ title: `Remove this ${nounOf(j)}?`, message: `“${title}” will be deleted. Its lessons and what you learned from it stay.`, onConfirm: async () => { await removeJob(j.id); toast('Removed.'); } }) }], nounOf(j)) });
}
/** A lesson the student opened. */
export function lessonCard(l) {
  return card({ path: `/l/${l.id}`, title: l.title, course: courseOfLesson(l), cover: l.status === 'ready' ? h('div', { class: 'cover board' }, h('img', { src: `/lesson/${l.id}/cover.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon('play')) }), l.t > 5 && !l.done ? h('i', { class: 'seen-bar', style: { width: `${Math.min(100, (100 * l.t) / l.dur)}%` } }) : null) : h('div', { class: 'cover' }, icon(l.status === 'failed' ? 'help' : 'clock')),
    chips: statusChip(l), facts: [l.dur ? `${Math.max(1, Math.round(l.dur / 60))} min` : null, l.of ? 'your own version' : null],
    more: moreButton(l.title, [{ label: 'Remove', icon: 'trash', onclick: () => confirmSheet({ title: 'Remove this lesson?', message: `“${l.title}” leaves your library${l.job || l.of ? ' for good' : '; you can open it again from its topic'}. What you learned from it stays.`, onConfirm: async () => { await removeLesson(l.id); toast('Removed.'); } }) }], 'Lesson') });
}

function courseSheet(j) {
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const move = async (courseId) => {
    try { await moveJob(j.id, courseId); close(); toast(courseId ? `Moved to ${courseOf(jobOf(j.id))?.name}.` : 'Not filed under a course.'); }
    catch (e) { err.textContent = friendly(e); err.hidden = false; }
  };
  const row = (id, name) => {
    const on = (courseOf(j)?.id || '') === id;
    return item({ title: name, end: on ? icon('check') : null, 'aria-pressed': String(on), onclick: () => (on && (id || j.courseId === '') ? close() : move(id)) });
  };
  const close = sheet({ title: 'Move to a course', body: [h('div', { class: 'list picks' }, store.memory.courses.map((c) => row(c.id, c.name)), row('', 'No course')), err] });
}

function courseChip(j) {
  if (!store.memory?.courses.length) return null;
  const c = courseOf(j);
  return h('button', { class: 'linkish filed', 'aria-label': c ? `Filed under ${c.name}. Change` : 'File under a course', onclick: () => courseSheet(j) },
    icon('library'), c ? c.name : 'File under a course');
}

// Notes, slides or a syllabus: what they cover, topic by topic, with a lesson and practice for each.
function renderNotesGuide(j) {
  const n = j.notes || {}, topics = j.questions || [], course = courseOf(j), exams = (n.exams || []).filter((e) => e.date);
  const block = (title, ...kids) => h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, title)), ...kids);
  const examRow = (e) => {
    const btn = h('button', { class: 'btn secondary sm', disabled: !course, onclick: async () => { btn.disabled = true; try { await addExam(course.id, { kind: e.kind, title: e.title, date: e.date }); btn.textContent = 'Added'; } catch (err) { btn.disabled = false; toast(friendly(err)); } } }, course ? `Add to ${course.name}` : 'File it under a course first');
    return h('div', { class: 'detected-exam' }, h('div', {}, h('b', {}, e.title || e.kind), h('span', { class: 'muted' }, `, ${dayText(e.date)}`)), btn);
  };
  const topicRow = (t) => {
    const idea = t.ideas[0], s = ideaOf(idea), l = store.lessons.find((x) => x.idea === idea && !x.job && !x.of);
    const watch = h('button', { class: 'btn secondary sm', onclick: async () => { watch.disabled = true; await learn({ idea, courseId: j.courseId || null }); watch.disabled = false; } }, icon('play'), 'Lesson');
    return h('article', { class: 'module' }, h('div', {}, h('b', {}, rich(t.title || t.text || t.topic)), t.summary ? h('p', {}, rich(t.summary)) : null),
      h('div', { class: 'module-actions' }, h('button', { class: 'linkish', onclick: () => openIdea(idea, j.courseId || null) }, h('i', { class: `st ${s?.status || 'new'}` }), h('span', {}, rich(t.topic))), l ? statusChip(l) : null, h('button', { class: 'btn quiet sm', onclick: () => go(practicePath({ ideas: [idea], course: j.courseId || '' })) }, 'Practise'), watch));
  };
  return [h('header', { class: 'guide-head' }, h('h1', {}, rich(titleOf(j))), n.summary ? h('p', {}, rich(n.summary)) : null,
    h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', onclick: () => go(practicePath({ ideas: topics.slice(0, 6).map((t) => t.ideas[0]), title: titleOf(j) })) }, 'Quiz me on this'), h('button', { class: 'btn secondary', onclick: () => go(`/cheat/${j.id}`) }, 'Cheat sheet'))),
  exams.length ? block('Exam dates in it', h('div', { class: 'list' }, exams.map(examRow))) : null,
  block('Topics', h('div', { class: 'list' }, topics.map(topicRow))),
  h('div', { class: 'guide-cols' }, n.formulas?.length ? block('Formulas', h('ul', { class: 'cheat-formulas' }, n.formulas.map((f) => h('li', { class: 'msg-body' }, ...inlineReply(f))))) : null, n.traps?.length ? block('Watch out for', h('ul', { class: 'guide-traps' }, n.traps.map((t) => h('li', {}, ...inlineReply(t))))) : null)];
}

export function uploadView(root, id, params) {
  const body = h('main', { class: 'page' }), title = h('div', { class: 'stack' }), from = courseOf(jobOf(id));
  const acct = topBar({ title, back: from ? { to: `/c/${from.id}`, label: `Back to ${from.name}` } : { to: '/', label: 'Home' },
    actions: [h('button', { class: 'icon-btn', 'aria-label': 'Library', title: 'Library', onclick: () => openLibrary({}) }, icon('library'))] });
  root.replaceChildren(acct, h('div', { class: 'scroll' }, body));
  const opened = new Set();
  let starting = Boolean(params.get('lesson')); // sent in to become a lesson: it opens once it is read
  const draw = () => {
    
    const j = jobOf(id);
    if (!j) return fill(body, store.loaded ? h('div', { class: 'empty' }, h('b', {}, 'Not found'), 'This is not in your library.') : null);
    const kindSub = j.questions?.length ? plural(j.questions.length, j.kind === 'notes' ? 'topic' : 'question') : null;
    fill(title, h('b', {}, rich(titleOf(j))), h('span', { class: 'sub' }, [courseOf(j)?.name || j.subject, kindSub].filter(Boolean).join(', ')));
    if (starting && j.status === 'ready') { starting = false; if (j.kind !== 'notes' && j.questions.length === 1) solve(id, j.questions[0].id); }
    const reading = j.status === 'reading', hasQ = (j.questions?.length || 0) > 0;
    if (reading && !hasQ) {
      return fill(body, h('div', { class: 'reading' }, h('b', {}, 'Reading your material…'),
        h('p', { class: 'muted' }, 'Looking for questions, topics, formulas and exam dates.'),
        h('div', { class: 'progress busy' }, h('i'))));
    }
    if (j.status === 'failed' && !hasQ) {
      return fill(body, h('div', { class: 'reading' }, h('b', { class: 'error' }, 'Could not read this file'),
        h('p', { class: 'muted' }, j.error),
        h('div', {}, h('button', { class: 'btn secondary sm', onclick: () => go(from ? `/c/${from.id}` : '/') }, 'Back'))));
    }
    acct.classList.toggle('large', j.kind === 'notes');
    if (j.kind === 'notes') {
      const streamBanner = reading ? h('div', { class: 'reading-banner', role: 'status' }, h('span', {}, 'Reading more topics…'), h('div', { class: 'progress busy' }, h('i'))) : null;
      return fill(body, j.status === 'ready' ? courseChip(j) : null, ...renderNotesGuide(j), streamBanner);
    }
    const actions = lessonsFor(id).some((l) => l.status === 'ready') ? h('div', { class: 'upload-actions' }, h('button', { class: 'btn secondary sm', onclick: () => go(`/cheat/${j.id}`) }, 'Cheat sheet')) : null;
    const streamBanner = reading ? h('div', { class: 'reading-banner', role: 'status' }, h('span', {}, 'Reading more questions…'), h('div', { class: 'progress busy' }, h('i'))) : null;
    fill(body, j.status === 'ready' ? courseChip(j) : null, actions, h('div', { class: 'questions' }, (j.questions || []).map((q) => questionCard(j, q, opened)), streamBanner));
  };
  draw();
  return subscribe(draw);
}

function questionCard(j, q, opened) {
  const l = lessonsFor(j.id, q.id)[0];
  const text = h('div', {
    class: `q-text ${opened.has(q.id) ? '' : 'clamp'}`,
    onclick: (e) => { e.currentTarget.classList.toggle('clamp'); if (opened.has(q.id)) opened.delete(q.id); else opened.add(q.id); },
  }, rich(cleanQText(q.text)), q.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(cleanOptText(o))))) : null);
  const start = h('button', { class: 'btn secondary sm', onclick: async () => { start.disabled = true; await solve(j.id, q.id); start.disabled = false; } }, icon('play'), l?.status === 'failed' ? 'Try again' : 'Lesson');
  const guide = h('button', { class: 'btn secondary sm', onclick: () => askAgent([`${qLabel(q.id, q)} of “${titleOf(j)}”:`, q.text, (q.options || []).map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('\n'), j.constants && `Data: ${j.constants}`].filter(Boolean).join('\n').slice(0, 3900), j.courseId || null) }, icon('tutor'), 'Explain it');
  return h('article', { class: 'q' }, h('div', { class: 'q-top' }, h('span', { class: 'qn' }, qLabel(q.id, q)), text),
    h('div', { class: 'q-actions' }, l?.status === 'failed' ? h('span', { class: 'failed-note small grow', role: 'status' }, `This lesson could not be made. ${whyFailed(l.error)}`) : l ? h('span', { class: 'grow' }, statusChip(l)) : null, guide, start));
}
