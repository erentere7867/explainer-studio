// Courses list (#/courses), home course rows, and Course Command Center (#/c/<course>).
import { ask as askAgent } from './agent.js';
import { askBox } from './ask.js';
import { fill, h, icon, menu, plural, radarList, toast } from './dom.js';
import { launchTopicGap, uploadCard } from './home.js';
import { go } from './main.js';
import { coursesEditor } from './memory.js';
import { conceptChip } from './review.js';
import { confirmSheet, renamePrompt, sheet } from './sheets.js';
import {
  addExam, addPlanItem, courseOf, currentSettings, dropCourse, friendly, generateCoursePlan,
  loadReviewOverview, removeExam, removePlanItem, setCourse, store, subscribe, updatePlanItem,
} from './store.js';
import { topBar } from './top.js';

const examLabel = (e) => e?.title || { midterm: 'Midterm', final: 'Final', quiz: 'Quiz' }[e?.kind] || 'Exam';
export function daysTo(date) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || '');
  return m ? Math.round((new Date(+m[1], m[2] - 1, +m[3]) - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
}
export const shortDate = (date) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const longDate = (date) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
export const countdown = (d) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);
export const nextExam = () => (store.memory?.courses || []).map((course) => ({ course, days: daysTo(course.exam) })).filter((x) => x.days != null && x.days >= 0).sort((a, b) => a.days - b.days)[0] || null;

const inCourse = (id) => (j) => (id === 'none' ? !courseOf(j) : j.courseId === id);

export function courseStats(id, overview) {
  const jobs = store.jobs.filter(inCourse(id)), ids = new Set(jobs.map((j) => j.id));
  const match = (list) => (list || []).filter((c) => (id !== 'none' && (c.courses || []).includes(id))
    || (c.jobs || c.lessons?.map((l) => l.job) || []).some((j) => ids.has(j)));
  const ideas = match(overview?.concepts), due = match(overview?.due);
  const conceptSet = new Set(ideas.map((c) => c.concept));
  const radar = (overview?.mistakeRadar || []).filter((m) => conceptSet.size && (m.concepts || []).some((c) => conceptSet.has(c)));
  const plan = (store.memory?.plans || []).filter((p) => p.courseId === id);
  return {
    jobs, due, ideas, radar, plan,
    notes: jobs.filter((j) => j.kind === 'notes').length,
    sets: jobs.filter((j) => j.kind !== 'topic' && j.kind !== 'notes' && (j.questions?.length || 0) > 1).length,
    lessons: jobs.reduce((n, j) => n + Object.values(j.lessons || {}).filter((l) => l.status !== 'failed').length, 0),
    secure: ideas.filter((c) => c.status === 'secure').length,
  };
}

function courseCard(c, overview) {
  const s = courseStats(c.id, overview), d = daysTo(c.exam);
  const weak = s.ideas.filter((x) => x.status !== 'secure').sort((a, b) => a.mastery - b.mastery)[0];
  const openPlan = s.plan.filter((p) => !p.done).length;
  const line = [
    s.lessons && plural(s.lessons, 'lesson'),
    s.notes && plural(s.notes, 'study guide'),
    s.due.length && `${s.due.length} due`,
    openPlan && `${openPlan} plan ${openPlan === 1 ? 'step' : 'steps'}`,
  ].filter(Boolean).join(', ');

  return h('button', { class: 'course', onclick: () => go(`/c/${c.id}`) },
    h('span', { class: 'course-name' }, h('b', {}, c.name),
      h('span', { class: 'course-line' }, line || h('span', { class: 'course-start' }, 'Open workspace'))),
    s.ideas.length ? h('span', { class: 'course-ideas' },
      h('span', { class: 'meter', role: 'img', 'aria-label': `${s.secure} of ${plural(s.ideas.length, 'idea')} secure` }, h('i', { style: { width: `${Math.round((100 * s.secure) / s.ideas.length)}%` } })),
      h('span', {}, weak ? `Focus: ${weak.concept}` : 'All tracked ideas secure')) : h('span'),
    d == null ? h('span') : h('span', { class: `course-exam${d >= 0 && d <= 7 ? ' soon' : ''}` }, h('b', { class: 'tabular' }, shortDate(c.exam)), h('small', {}, d < 0 ? 'Passed' : countdown(d))),
    icon('chevron'));
}

export function courseGrid(overview) {
  if (!store.memory) return null;
  const courses = store.memory.courses || [];
  if (!courses.length) {
    return h('button', { class: 'course add', onclick: editCourses },
      h('span', { class: 'course-name' }, h('b', {}, 'Add your courses'), h('span', { class: 'course-line' }, 'Track exam dates, upload lecture slides, build countdown study plans, and take timed mock exams.')), icon('chevron'));
  }
  const loose = store.jobs.filter(inCourse('none')).length;
  return h('div', { class: 'courses' }, courses.map((c) => courseCard(c, overview)),
    loose ? h('button', { class: 'course', onclick: () => go('/c/none') },
      h('span', { class: 'course-name' }, h('b', {}, 'Unfiled'), h('span', { class: 'course-line' }, plural(loose, 'item'))), h('span'), h('span'), icon('chevron')) : null);
}

export function editCourses() {
  const close = sheet({ title: 'Your courses', body: coursesEditor(), foot: [h('button', { class: 'btn primary', onclick: () => close() }, 'Done')] });
}

function openAddExamSheet(course) {
  const kindSel = h('select', { class: 'input' },
    [['midterm', 'Midterm'], ['final', 'Final'], ['quiz', 'Quiz'], ['exam', 'Exam']].map(([v, l]) => h('option', { value: v }, l)));
  const titleIn = h('input', { class: 'input', maxlength: 60, placeholder: 'Optional title, e.g. Midterm 1' });
  const dateIn = h('input', { class: 'input tabular', type: 'date', required: true });
  const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
  const save = async () => {
    err.hidden = true;
    if (!dateIn.value) { err.textContent = 'Choose an exam date.'; err.hidden = false; return; }
    try { await addExam(course.id, { kind: kindSel.value, title: titleIn.value.trim(), date: dateIn.value }); close(); toast('Exam saved.'); }
    catch (e) { err.textContent = friendly(e); err.hidden = false; }
  };
  const close = sheet({
    title: `Add an exam to ${course.name}`,
    body: [
      h('label', { class: 'field' }, h('span', {}, 'Type'), kindSel),
      h('label', { class: 'field' }, h('span', {}, 'Label'), titleIn),
      h('label', { class: 'field' }, h('span', {}, 'Date'), dateIn),
      err,
    ],
    foot: [h('button', { class: 'btn quiet', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save exam')],
  });
}

const renameCourse = (c) => renamePrompt({ title: 'Rename course', label: '', value: c.name, onSave: (name) => setCourse(c.id, { name }) });
const removeCourse = (c, uploads) => {
  const notes = store.memory.preferences.filter((x) => x.course === c.id).length;
  confirmSheet({
    title: `Remove ${c.name}?`,
    message: [uploads ? `Its lessons and uploads (${uploads}) are kept as unfiled.` : 'Nothing is filed under it.',
      notes && `${notes === 1 ? 'Its course note is' : `Its ${notes} course notes are`} removed with it.`].filter(Boolean).join(' '),
    onConfirm: async () => { await dropCourse(c.id); go('/', { replace: true }); toast('Course removed.'); },
  });
};

export function coursesView(root) {
  const body = h('main', { class: 'page courses-page' }), list = h('div'), top = topBar({ title: 'Courses' });
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));
  let overview = null;
  fill(body, h('div', { class: 'hello split' },
    h('div', {}, h('h1', {}, 'Courses'), h('p', {}, 'Each course keeps its slides, a study plan counting down to the exam, a living cheat sheet and mock exams.')),
    h('button', { class: 'btn secondary', onclick: editCourses }, icon('plus'), 'Manage courses')), list);
  const draw = () => { top.sync(); fill(list, courseGrid(overview)); };
  draw();
  loadReviewOverview().then((d) => { overview = d; draw(); }).catch(() => {});
  return subscribe(draw);
}

/** Opens what a study-plan step asks for: its lesson, a drill, a mock exam, the cheat sheet, or a new topic lesson. */
export async function launchPlanStep(it, course) {
  if (it.jobId && it.part) return go(`/l/${it.jobId}/${it.part}`);
  if (it.kind === 'mock') return go(`/review?mode=exam&course=${course.id}`);
  if (it.kind === 'notes') return go(`/cheat/course/${course.id}`);
  if (it.kind === 'review') return go(it.concept ? `/review?concept=${encodeURIComponent(it.concept)}&course=${encodeURIComponent(course.id)}&label=${encodeURIComponent(course.name)}` : '/review');
  if (it.kind === 'drill') {
    if (it.concept) return go(`/review?concept=${encodeURIComponent(it.concept)}&course=${encodeURIComponent(course.id)}&label=${encodeURIComponent(course.name)}`);
    return go(`/review?mode=diagnostic&course=${course.id}${it.topic ? `&topic=${encodeURIComponent(it.topic)}` : ''}`);
  }
  if (it.jobId) return go(`/u/${it.jobId}`);
  if (it.topic) {
    try { await launchTopicGap({ topic: it.topic, courseId: course.id }); }
    catch (e) { toast(friendly(e)); }
    return;
  }
  go(`/review?mode=diagnostic&course=${course.id}`);
}

const PLAN_BADGE = { lesson: 'Lesson', drill: 'Drill', mock: 'Mock Exam', review: 'Review', notes: 'Cheat Sheet' };

function planSection(course, s) {
  const sec = h('section', { class: 'section plan-sec' });
  let building = false;
  const openCount = s.plan.filter((p) => !p.done).length, doneCount = s.plan.length - openCount;
  const genBtn = h('button', {
    class: 'btn secondary sm',
    onclick: async () => {
      if (building) return;
      building = true; genBtn.disabled = true; genBtn.textContent = 'Building…';
      try { await generateCoursePlan(course.id); toast('Exam study plan updated.'); }
      catch (e) { toast(friendly(e)); }
      finally { building = false; }
    },
  }, icon('sparkle'), s.plan.length ? 'Refresh plan' : 'Build study plan');

  const addIn = h('input', { class: 'input plan-input', placeholder: 'Add a study step (e.g. Drill integration by parts)…', maxlength: 140 });
  const addForm = h('form', {
    class: 'plan-add',
    onsubmit: async (e) => {
      e.preventDefault();
      const title = addIn.value.trim();
      if (!title) return addIn.focus();
      addIn.disabled = true;
      try { await addPlanItem(course.id, { title, kind: /mock|exam/i.test(title) ? 'mock' : /drill|quiz|pract/i.test(title) ? 'drill' : 'lesson', topic: title }); addIn.value = ''; }
      catch (err) { toast(friendly(err)); }
      finally { addIn.disabled = false; addIn.focus(); }
    },
  }, addIn, h('button', { class: 'btn secondary sm', type: 'submit' }, icon('plus'), 'Add'));

  const todayIso = new Date().toISOString().slice(0, 10);
  const rows = s.plan.length ? h('div', { class: 'plan-list card' }, s.plan.map((it) => {
    const overdue = !it.done && it.targetDate && it.targetDate < todayIso;
    const isToday = it.targetDate === todayIso;
    return h('div', { class: `plan-row${it.done ? ' done' : ''}` },
      h('button', {
        class: `plan-check${it.done ? ' on' : ''}`, 'aria-label': it.done ? 'Mark incomplete' : 'Mark complete', 'aria-pressed': String(it.done),
        onclick: async () => { try { await updatePlanItem(it.id, { done: !it.done }); } catch (e) { toast(friendly(e)); } },
      }, it.done ? icon('check') : null),
      h('div', { class: 'plan-copy' },
        h('span', { class: 'plan-title' }, it.title),
        h('div', { class: 'plan-meta' },
          h('span', { class: `chip ${it.kind === 'mock' ? 'accent' : ''}` }, PLAN_BADGE[it.kind] || 'Step'),
          it.targetDate ? h('span', { class: `plan-date small tabular${overdue ? ' bad' : isToday ? ' accent' : ''}` }, isToday ? 'Today' : shortDate(it.targetDate)) : null)),
      !it.done ? h('button', { class: 'btn soft sm', onclick: () => launchPlanStep(it, course) }, 'Start', icon('chevron')) : null,
      h('button', { class: 'icon-btn plan-del', 'aria-label': 'Remove step', onclick: async () => { try { await removePlanItem(it.id); } catch (e) { toast(friendly(e)); } } }, icon('close')));
  })) : h('div', { class: 'plan-empty card' },
    h('div', {}, h('b', {}, 'No study plan yet'), h('p', { class: 'muted small', style: { margin: '4px 0 0' } }, 'A day-by-day plan to the exam, built from your shaky ideas, recurring mistakes and lecture modules. It costs nothing to make.')),
    genBtn);

  fill(sec,
    h('div', { class: 'section-head' },
      h('div', { class: 'stack-inline' }, h('h2', {}, 'Study plan'), s.plan.length ? h('span', { class: 'muted small tabular' }, `${doneCount}/${s.plan.length} done`) : null),
      s.plan.length ? genBtn : null),
    rows, addForm);
  return sec;
}

export function courseView(root, id) {
  const body = h('main', { class: 'page course-page' }), title = h('div', { class: 'stack' });
  let overview = null, drawn = '';
  const named = store.memory?.courses.find((x) => x.id === id)?.name;
  const ask = askBox({ courseId: id === 'none' ? null : id, placeholder: named ? `Ask about ${named}, name a topic, or drop lecture slides / exam PDF…` : 'Ask anything or drop study material…',
    onAsk: (t) => askAgent(t, currentSettings(), id === 'none' ? null : id) });
  const head = h('header', { class: 'course-hero' });
  const planSlot = h('div'), radarSec = h('section', { class: 'section', hidden: true });
  const ideasSec = h('section', { class: 'section', hidden: true }), matSec = h('section', { class: 'section' });

  const more = h('button', { class: 'icon-btn', 'aria-label': 'More for this course', onclick: () => {
    const c = store.memory?.courses.find((x) => x.id === id);
    if (c) menu(more, [
      { label: 'Add exam date', icon: 'clock', onclick: () => openAddExamSheet(c) },
      { label: 'Rename', icon: 'edit', onclick: () => renameCourse(c) },
      { label: 'Remove course', icon: 'trash', onclick: () => removeCourse(c, store.jobs.filter(inCourse(id)).length) },
    ], { label: 'Course' });
  } }, icon('more'));
  const top = topBar({ title, back: { to: '/courses', label: 'All courses' }, actions: id === 'none' ? [] : [more] });
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));

  const draw = () => {
    top.sync();
    const c = id === 'none' ? { name: 'Unfiled' } : store.memory?.courses.find((x) => x.id === id);
    if (!c) { fill(body, store.memory ? h('div', { class: 'empty' }, h('b', {}, 'Course not found'), 'It may have been removed.') : null); return; }
    const s = courseStats(id, overview);
    const exams = c.exams || [];
    const pct = s.ideas.length ? Math.round((100 * s.secure) / s.ideas.length) : null;
    fill(title, h('b', {}, c.name));

    const key = JSON.stringify([c.name, exams, s.plan, s.ideas.length, s.secure, s.due.length, s.radar.length, s.jobs.map((j) => [j.id, j.rev])]);
    if (key === drawn) return;
    drawn = key;

    const examChips = id === 'none' ? null : h('div', { class: 'exam-chips' },
      exams.map((e) => {
        const d = daysTo(e.date), soon = d != null && d >= 0 && d <= 7;
        return h('span', { class: `exam-pill${soon ? ' soon' : ''}` },
          h('b', {}, examLabel(e)), h('span', {}, ` ${longDate(e.date)}`),
          d != null && d >= 0 ? h('small', { class: 'tabular' }, `, ${countdown(d)}`) : h('small', {}, ', passed'),
          h('button', { class: 'exam-x', 'aria-label': `Remove ${examLabel(e)}`, onclick: async () => { try { await removeExam(e.id); toast('Exam removed.'); } catch (err) { toast(friendly(err)); } } }, icon('close')));
      }),
      h('button', { class: 'exam-add-btn', onclick: () => openAddExamSheet(c) }, icon('plus'), exams.length ? 'Add exam' : 'Add exam date'));

    const actionBar = id === 'none' ? null : h('div', { class: 'course-actions' },
      h('button', { class: 'btn primary sm', onclick: () => go(`/review?mode=exam&course=${c.id}`) }, icon('quiz'), 'Timed mock exam'),
      h('button', { class: 'btn secondary sm', onclick: () => go(`/cheat/course/${c.id}`) }, icon('notes'), 'Living cheat sheet'),
      s.due.length
        ? h('button', { class: 'btn soft sm', onclick: () => go(`/review?${s.due.map((x) => `concept=${encodeURIComponent(x.concept)}`).join('&')}&course=${encodeURIComponent(c.id)}&label=${encodeURIComponent(c.name)}`) }, icon('replay'), `Drill ${s.due.length} due`)
        : h('button', { class: 'btn secondary sm', onclick: () => go(`/review?mode=diagnostic&course=${c.id}`) }, icon('sparkle'), 'Quick diagnostic'));

    fill(head,
      h('div', { class: 'course-hero-top' },
        h('div', {},
          h('h1', {}, c.name),
          h('p', { class: 'muted small' }, id === 'none' ? 'Items not assigned to a course yet.'
            : [plural(s.lessons, 'lesson'), s.notes && plural(s.notes, 'study guide'), pct != null && `${pct}% ideas secure (${s.secure}/${s.ideas.length})`].filter(Boolean).join(', ') || 'Upload lecture slides, paste problems, or run a diagnostic to begin.')),
        pct != null ? h('div', { class: 'course-ring' }, h('b', { class: 'tabular' }, `${pct}%`), h('span', {}, 'secured')) : null),
      examChips,
      actionBar);

    if (!body.firstChild) fill(body, head, id === 'none' ? null : ask, planSlot, radarSec, ideasSec, matSec);
    fill(planSlot, id === 'none' ? null : planSection(c, s));

    radarSec.hidden = !s.radar.length;
    if (s.radar.length) {
      fill(radarSec, h('div', { class: 'section-head' }, h('h2', {}, 'Mistake Radar'), h('span', { class: 'muted small' }, 'Recurring slips in this course')),
        radarList(s.radar.slice(0, 3), { card: true, onDrill: (m) => go(`/review?mistake=${encodeURIComponent(m.category)}`) }));
    }

    ideasSec.hidden = !s.ideas.length;
    if (s.ideas.length) {
      fill(ideasSec, h('div', { class: 'section-head' }, h('h2', {}, 'Concept mastery'),
        s.due.length ? h('span', { class: 'chip accent' }, `${s.due.length} due today`) : null),
      h('div', { class: 'chips-row' }, [...s.ideas].sort((a, b) => a.mastery - b.mastery).map(conceptChip)));
    }

    fill(matSec, h('div', { class: 'section-head' }, h('h2', {}, 'Materials and lessons'),
      s.jobs.length ? h('span', { class: 'muted small tabular' }, plural(s.jobs.length, 'item')) : null),
    s.jobs.length ? h('div', { class: 'uploads' }, s.jobs.map(uploadCard))
      : h('div', { class: 'empty' }, h('b', {}, 'No materials yet'), id === 'none' ? 'Unfiled lessons and uploads appear here.' : 'Drop lecture slides, a syllabus or photos of past exams in the box above, or run a quick diagnostic to find your gaps first.'));
  };

  draw();
  loadReviewOverview().then((d) => { overview = d; drawn = ''; draw(); }).catch(() => {});
  return subscribe(draw);
}
