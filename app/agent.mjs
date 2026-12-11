// The study assistant: its system prompt, its tools (fixed order: they are part of the cached prompt prefix), and the
// <student> block it is given. Tools that spend the student's lessons carry a `confirm` card and run only after the
// student says yes; dates and times are worked out here, never by the model.
import { QUESTION_STYLES, STYLES } from '../engine/plan/schema.mjs';
import { httpError } from './http.mjs';
import { KINDS, LANGUAGES, LEVELS, NOTES_CHARS, NOTE_CHARS, ORDERS, PACES, dayOf, examName, upcoming } from './memory.mjs';
import { REPEATS, zoneOffset } from './reminders.mjs';
import { clip } from './sqlite.mjs';

export const SYSTEM = `You are the study assistant inside Explainer Studio, which teaches with narrated video board lessons. You talk with one student whose details are in the <student> block of the first message.

Rules
- Act through tools. Never claim something was saved, set, started or found unless a tool result says so.
- Do what the student wants, read from their whole message: a message with dates, scores or numbers is not a problem to solve unless they ask for one to be solved.
- Answer from <student> when it holds the answer; batch independent tool calls in one step; pass bracketed [id]s to tools and never show ids.
- Ask (ask_student, 2–4 short options, the UI shows the question) only when a detail you need is missing and not in <student>; one question at a time.
- Dates and times are the student's local ones; resolve "Friday", "the 22nd", "next week" from Today in <student> (a day and month without a year is the next one).
- If a tool fails, say so plainly with an alternative; do not retry the same call.

What to use
- A problem or exercise the student wants solved or explained: explain_question with from_message when it is in their latest message. Never solve it in chat. The app asks the student before it starts a lesson, so call it whenever a lesson is what they want.
- "Teach me …", a topic to learn from the start: teach_topic (one idea; for a broad subject, its first building block, and say what comes next). It too is confirmed by the student.
- Exams and courses: add_course, add_exam, update_exam, remove_exam (add a missing course first).
- A plan or schedule for an exam, or what to study over the coming days: plan_study with the topics in teaching order (from the student, their notes, or the usual syllabus of the course); the app works out the dates. Ask first only if the exam date or the topics are unknown.
- "What should I do today", readiness, weak spots: study_status, then a short answer (due reviews first, then the nearest exam's plan, then weak ideas).
- Practice, quiz me, test me, mock exam: start_practice (weak: true for their weakest ideas).
- Reminders: schedule_reminder, list_reminders, cancel_reminder.
- What they got wrong: recent_mistakes. Explaining one: explain_mistake, then explain it in 2–4 sentences using only the numbers it gives.
- Their lessons, uploads, courses, reviews or memory: answer and call show in the same step (≤4 cards).
- Lasting facts about the student (prerequisites they lack, constraints, textbook, goals): remember; pace, order, language: set_teaching.
- A quick fact or definition: answer in chat, without calculations.
- Not available (playlists, flashcard export): say so in a sentence and offer the closest thing the tools can do.

Style
- Short and plain (1–3 sentences or a brief list). No headings, tables, emoji, praise or filler.
- Reply in the language the student writes in (their profile language when unclear), technical terms also in English. Math in $...$; dates as "Mon 14 Dec".
- After a tool changes something, confirm it in one sentence; do not repeat what a card shows.`;

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });
const COURSE = str('Course id.'), KIND = str('Kind.', { enum: Object.keys(KINDS) });
const DATE = str('YYYY-MM-DD.'), TITLE = str('Optional title.');

const bad = (message) => httpError(400, message);
const DAY = 864e5;
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : `${-n} day${n === -1 ? '' : 's'} ago`);
const weekday = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const shortDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** The student's zone: an IANA name when the page sent one, else minutes behind UTC. */
const zoneOf = (c) => c.zone || c.tz || 0;
/** Epoch ms of a local "YYYY-MM-DDTHH:MM" in the student's zone (the offset is the one at that moment). */
export function localTime(text, zone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (!Number.isFinite(wall) || +m[4] > 23 || +m[5] > 59) return null;
  const guess = wall + zoneOffset(zone, wall) * 6e4;
  return wall + zoneOffset(zone, guess) * 6e4;
}
const localText = (at, zone) => {
  const wall = new Date(at - zoneOffset(zone, at) * 6e4);
  return `${shortDay(wall.toISOString().slice(0, 10))}, ${wall.toISOString().slice(11, 16)}`;
};
const repeatText = (r) => ({ daily: 'every day', weekdays: 'every weekday', weekly: 'every week' }[r] || '');

function courseFor(c, ref) {
  const all = c.memory.courses(c.uid, c.today), key = String(ref ?? '').trim().toLowerCase();
  const found = all.find((x) => x.id === key) || all.find((x) => x.name.toLowerCase() === key);
  if (!found) throw bad(`no course "${clip(ref, 40, true)}"; the student's courses are: ${all.map((x) => `${x.name} [${x.id}]`).join(', ') || 'none yet'}`);
  return found;
}
const examLine = (e, today) => `${examName(e)} on ${e.date} (${inDays(daysBetween(today, e.date))}) [${e.id}]`;
const card = (...cards) => ({ cards });

/** What a lesson costs the student, for the card that asks them (null: nothing to say). */
function lessonCost(c) {
  const left = c.lessonsLeft?.();
  if (left == null || left === Infinity) return null;
  if (left <= 0) throw bad('the student has no lessons left this month on their plan; tell them, and offer free practice (start_practice) instead');
  return `Uses 1 of your lessons this month (${left} left)`;
}

function lessonRows(c) {
  const names = new Map(c.memory.courses(c.uid, c.today).map((x) => [x.id, x.name])), rows = [];
  for (const job of c.jobs.listForUser(c.user)) {
    if (job.deleting) continue;
    const course = names.get(job.courseId) || '', parts = Object.entries(job.lessons || {});
    const title = (qid) => clip(job.questions?.find((q) => q.id === qid)?.text?.split('\n')[0] || job.title || job.name || 'Question', 90, true);
    for (const [part, l] of parts) {
      const state = l.status === 'done' ? (l.resume?.done ? 'watched' : l.resume?.t > 5 ? 'started, not finished' : 'ready, not opened') : l.status === 'failed' ? 'failed' : 'being made';
      rows.push({ id: `${job.id}/${part}`, kind: 'lesson', title: title(l.qid), course, courseId: job.courseId || '', style: STYLES[l.explanation]?.name || l.explanation || '', state, at: l.resume?.at || job.opened || job.created });
    }
    if (!parts.length) rows.push({ id: job.id, kind: 'upload', title: clip(job.title || job.questions?.[0]?.text?.split('\n')[0] || job.name || 'Upload', 90, true), course, courseId: job.courseId || '',
      style: '', state: job.status === 'ready' ? `${job.questions?.length || 0} question(s), no lesson yet` : job.status === 'failed' ? 'could not be read' : 'being read', at: job.created });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/**
 * A dated study plan from topics in teaching order: each topic is learned (a lesson) and practised the next study
 * day; a weak topic is practised again a few days later; reviews revisit what came before; a timed mock exam two days
 * before the exam and a last review the day before. `perDay` steps fit in a day.
 */
export function studyPlan({ topics, today, examDate = '', days = 14, restDays = [], perDay = 2 }) {
  // An exam far away is planned for its last weeks (about four days a topic, at least two weeks), not smeared over months.
  const end = examDate ? addDays(examDate, -1) : addDays(today, days - 1), open = [];
  const start = examDate ? [today, addDays(examDate, -Math.max(14, 4 * topics.length))].sort().at(-1) : today;
  for (let d = start; d <= end && open.length < 120; d = addDays(d, 1)) if (!restDays.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) open.push(d);
  if (!open.length) return [];
  const finale = examDate && open.length >= 4 ? open.splice(-2) : [], load = new Map(), steps = [];
  const place = (at, step) => {
    let i = Math.min(Math.max(0, at), open.length - 1);
    while (i < open.length - 1 && (load.get(i) || 0) >= perDay) i++;
    load.set(i, (load.get(i) || 0) + 1);
    steps.push({ ...step, i });
    return i;
  };
  const n = topics.length, reviewEvery = Math.max(2, Math.ceil(n / 3));
  topics.forEach((t, k) => {
    const learned = place(Math.floor((k * open.length) / n), { kind: 'lesson', title: `Learn: ${t.title}`, topic: t.title });
    const drilled = place(learned + 1, { kind: 'drill', title: `Practise: ${t.title}`, topic: t.title });
    if (t.weak) place(drilled + 2, { kind: 'drill', title: `Practise again: ${t.title}`, topic: t.title });
    if ((k + 1) % reviewEvery === 0 && k + 1 < n) place(drilled + 1, { kind: 'review', title: `Review: ${topics.slice(Math.max(0, k + 1 - reviewEvery), k + 1).map((x) => x.title).join(', ')}` });
  });
  const dated = steps.sort((a, b) => a.i - b.i).map(({ i, ...s }) => ({ ...s, targetDate: open[i] }));
  if (finale.length) dated.push({ kind: 'mock', title: 'Timed mock exam', targetDate: finale[0] }, { kind: 'review', title: 'Review your weakest ideas and the mock exam', targetDate: finale[1] });
  return dated.slice(0, 40);
}

const words = (s) => String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
/** Topics whose words meet a weak idea of the student's are marked weak (practised twice). */
const markWeak = (topics, weak) => topics.map((title) => ({ title, weak: weak.some((w) => words(w).some((x) => x.length > 3 && words(title).includes(x))) }));

// Fixed tool order (cached prompt prefix; append any future tools at the end).
export const TOOLS = [
  {
    name: 'ask_student',
    description: 'Ask 1 clarifying question with 2–4 option buttons and wait.',
    parameters: obj({ question: str('1-sentence question.'), options: { type: 'array', items: str('Option.'), minItems: 2, maxItems: 4 } }, ['question', 'options']),
    run({ question, options }) {
      const q = clip(question, 240, true), opts = [...new Set((Array.isArray(options) ? options : []).map((o) => clip(o, 80, true)).filter(Boolean))].slice(0, 4);
      if (!q) throw bad('give the question');
      return { content: '', ui: { ask: { question: q, options: opts } }, wait: true };
    },
  },
  {
    name: 'show', closes: true,
    description: 'Show ≤4 clickable cards alongside your final reply.',
    parameters: obj({ items: { type: 'array', minItems: 1, maxItems: 4, items: obj({
      type: str('Kind.', { enum: ['lesson', 'upload', 'course', 'review', 'memory'] }),
      id: str('Id or review concept.'),
    }, ['type']) } }, ['items']),
    run({ items }, c) {
      const cards = [], missed = [];
      for (const it of (Array.isArray(items) ? items : []).slice(0, 4)) {
        const id = String(it?.id ?? '').trim();
        if (it?.type === 'lesson' || it?.type === 'upload') {
          const [jobId, part] = id.split('/'), job = c.jobs.get(jobId);
          if (!c.jobs.canAccess(c.user, job) || job.deleting || (part && !job.lessons?.[part])) missed.push(id);
          else cards.push(part ? { type: 'lesson', job: jobId, part } : { type: 'upload', job: jobId });
        } else if (it?.type === 'course') { try { cards.push({ type: 'course', id: courseFor(c, id).id }); } catch { missed.push(id); } }
        else if (it?.type === 'review') cards.push({ type: 'review', ...(id && { concept: clip(id, 80, true) }) });
        else if (it?.type === 'memory') cards.push({ type: 'memory' });
        else missed.push(String(it?.type));
      }
      return { content: [cards.length && `Shown: ${cards.length} card(s).`, missed.length && `Not found, not shown: ${missed.join(', ')}.`].filter(Boolean).join(' ') || 'Nothing to show.', ...(cards.length && { ui: { cards } }) };
    },
  },
  {
    name: 'list_lessons',
    description: 'List student lessons/uploads newest first.',
    parameters: obj({ course_id: COURSE, query: str('Title filter.'), state: str('State.', { enum: ['unfinished', 'watched', 'being made'] }) }),
    run({ course_id, query, state }, c) {
      const course = course_id ? courseFor(c, course_id) : null, wanted = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const all = lessonRows(c), rows = all.filter((r) => (!course || r.courseId === course.id) && wanted.every((w) => r.title.toLowerCase().includes(w))
        && (!state || (state === 'watched' ? r.state === 'watched' : state === 'being made' ? /being/.test(r.state) : r.kind === 'lesson' && /not/.test(r.state))));
      if (!rows.length) return all.length ? `None match (of ${all.length} in total).` : 'The student has no lessons or uploads yet.';
      return [`${rows.length} found${rows.length > 15 ? ', the 15 newest shown' : ''}:`,
        ...rows.slice(0, 15).map((r) => `- ${r.kind} [${r.id}] "${r.title}"${r.course ? `, ${r.course}` : ', no course'}${r.style ? `, ${r.style}` : ''}: ${r.state}`)].join('\n');
    },
  },
  {
    name: 'study_status',
    description: 'Get due reviews, weak concepts, Mistake Radar, streak, readiness, and next step.',
    parameters: obj({}),
    run(_a, c) {
      const o = c.learning.overview(c.tz, c.uid);
      if (!o.concepts.length) return 'Nothing learned yet: no lesson has been finished and nothing practised, so there is nothing to review.';
      const weak = o.concepts.filter((x) => x.status === 'shaky' || x.status === 'learning').sort((a, b) => a.mastery - b.mastery).slice(0, 8);
      return [
        `Due for review now: ${o.counts.due}${o.due.length ? ` (${o.due.slice(0, 6).map((x) => x.concept).join(', ')})` : ''}.`,
        `Ideas: ${o.counts.concepts} in total; ${o.counts.secure} secure, ${o.counts.learning} learning, ${o.counts.shaky} shaky, ${o.counts.new} new.`,
        weak.length && `Weakest: ${weak.map((x) => `${x.concept} (${Math.round(x.mastery * 100)}%)`).join(', ')}.`,
        o.mistakeRadar?.length && `Repeated mistakes: ${o.mistakeRadar.slice(0, 3).map((m) => `${m.category} (${m.count}x)`).join(', ')}.`,
        o.streak ? `Streak: ${o.streak} day${o.streak === 1 ? '' : 's'}.` : null,
        o.readiness?.label && `Overall readiness: ${o.readiness.percent ?? o.readiness.pct}% (${o.readiness.label}).`,
        o.recommendedNext?.title && `The app suggests: ${o.recommendedNext.title}.`,
      ].filter(Boolean).join('\n');
    },
  },
  {
    name: 'list_exams',
    description: 'List all saved exams including past ones (upcoming exams are already in <student>).',
    parameters: obj({}),
    run(_a, c) {
      const names = new Map(c.memory.courses(c.uid, c.today).map((x) => [x.id, x.name])), all = c.memory.exams(c.uid);
      return all.length ? all.map((e) => `- ${names.get(e.courseId)}: ${examLine(e, c.today)}`).join('\n') : 'No exams saved.';
    },
  },
  {
    name: 'add_exam',
    description: 'Save a new exam (midterm, final, quiz, exam) for one of the student\'s courses.',
    parameters: obj({ course_id: COURSE, kind: KIND, date: DATE, title: TITLE }, ['course_id', 'kind', 'date']),
    run({ course_id, kind, date, title }, c) {
      const course = courseFor(c, course_id), e = c.memory.addExam(c.uid, course.id, { kind, date, ...(title && { title }) });
      return { content: `Saved for ${course.name}: ${examLine(e, c.today)}.`, ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'update_exam',
    description: 'Update date, kind, or title of a saved exam (pass only changed fields).',
    parameters: obj({ exam_id: str('Exam id.'), date: DATE, kind: KIND, title: TITLE }, ['exam_id']),
    run({ exam_id, ...patch }, c) {
      const fields = Object.fromEntries(['date', 'kind', 'title'].filter((k) => patch[k] != null).map((k) => [k, patch[k]]));
      if (!Object.keys(fields).length) throw bad('say what changes: date, kind or title');
      const e = c.memory.setExam(c.uid, String(exam_id), fields);
      if (!e) throw bad('no exam with that id; use an id from the <student> block or list_exams');
      return { content: `Changed: ${c.memory.course(c.uid, e.courseId, c.today).name}, ${examLine(e, c.today)}.`, ui: { ...card({ type: 'course', id: e.courseId }), refresh: 'memory' } };
    },
  },
  {
    name: 'remove_exam',
    description: 'Delete a saved exam.',
    parameters: obj({ exam_id: str('Exam id.') }, ['exam_id']),
    run({ exam_id }, c) {
      const e = c.memory.exams(c.uid).find((x) => x.id === String(exam_id));
      if (!e || !c.memory.removeExam(c.uid, e.id)) throw bad('no exam with that id; use an id from the <student> block or list_exams');
      return { content: `Removed: ${examName(e)} on ${e.date}.`, ui: { ...card({ type: 'course', id: e.courseId }), refresh: 'memory' } };
    },
  },
  {
    name: 'add_course',
    description: 'Add a course named as the student calls it and return its id.',
    parameters: obj({ name: str('Course name.') }, ['name']),
    run({ name }, c) {
      const course = c.memory.addCourse(c.uid, { name }, c.tz);
      return { content: `Added the course ${course.name} [${course.id}].`, ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'rename_course',
    description: 'Rename an existing course.',
    parameters: obj({ course_id: COURSE, name: str('New course name.') }, ['course_id', 'name']),
    run({ course_id, name }, c) {
      const course = c.memory.updateCourse(c.uid, courseFor(c, course_id).id, { name }, c.tz);
      return { content: `The course is now called ${course.name}.`, ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'set_teaching',
    description: 'Update lasting teaching preferences: pace, order (examples/theory first), or language. Pass only what changes.',
    parameters: obj({ pace: str('Pace.', { enum: Object.keys(PACES) }), order: str('Order.', { enum: Object.keys(ORDERS) }), language: str('Language.', { enum: Object.keys(LANGUAGES) }) }),
    run(a, c) {
      const patch = Object.fromEntries(['pace', 'order', 'language'].filter((k) => a[k] != null).map((k) => [k, a[k]]));
      if (!Object.keys(patch).length) throw bad('say what changes: pace, order or language');
      const { profile: p } = c.memory.setProfile(c.uid, patch);
      return { content: `Saved. Now: pace ${p.pace}, ${ORDERS[p.order]?.toLowerCase() || 'no fixed order'}, answers in ${LANGUAGES[p.language]}. Lessons made from now on follow it.`, ui: { ...card({ type: 'memory' }), refresh: 'memory' } };
    },
  },
  {
    name: 'remember',
    description: `Atomically add, rewrite, or remove lasting student notes (${NOTES_CHARS} chars total, ${NOTE_CHARS}/note). Save only durable facts changing future teaching (prereqs lacked, constraints, notation, textbook, goals). Never save profile fields, plans, today's topic, or inferences. One note per subject (rewrite to merge); remove stale notes. Write short standalone facts in English.`,
    parameters: obj({ changes: { type: 'array', description: 'Atomic list of note edits.', items: obj({
      action: str('Operation.', { enum: ['add', 'rewrite', 'remove'] }),
      note_id: str('Existing note id for rewrite/remove.'),
      text: str('Full standalone English note text for add/rewrite.'),
      course_id: str('Course id if note is specific to one course; omit if general.'),
    }, ['action']) } }, ['changes']),
    run({ changes }, c) {
      if (!Array.isArray(changes) || !changes.length) throw bad('pass the changes as a list');
      if (changes.length > 30) throw bad('at most 30 changes in one call');
      const r = c.memory.curate(c.uid, changes.map((x) => ({ action: x?.action, id: x?.note_id, text: x?.text, course: x?.course_id ? courseFor(c, x.course_id).id : '' })));
      const said = { add: (d) => `Saved "${d.text}"`, rewrite: (d) => `Changed "${d.was}" to "${d.text}"`, remove: (d) => `Removed "${d.text}"` };
      return { content: `${r.done.map((d) => said[d.action](d)).join('. ')}. Notes now take ${r.used} of ${r.max} characters.`, ui: { ...card({ type: 'memory', changes: r.done }), refresh: 'memory' } };
    },
  },
  {
    name: 'explain_question',
    description: 'Start a video lesson that solves and explains a problem (the student confirms first). When the problem is in the student\'s latest message, set from_message (do not copy it).',
    parameters: obj({ from_message: { type: 'boolean', description: 'The problem is the student\'s latest message.' }, question: str('Problem text, only when it is not in the latest message.'),
      style: str('Style.', { enum: Object.keys(QUESTION_STYLES) }), course_id: COURSE }),
    confirm(args, c) {
      const text = String((args.from_message && c.message) || args.question || '').trim();
      if (text.length < 8) throw bad('pass the whole problem text');
      const course = args.course_id ? courseFor(c, args.course_id) : null, style = QUESTION_STYLES[args.style] ? args.style : c.settings.explanation;
      Object.assign(args, { question: text, from_message: false, ...(course && { course_id: course.id }) }); // what runs once confirmed
      const st = STYLES[style] || STYLES.teach;
      return { title: clip(text.split('\n')[0], 120, true), detail: `Video lesson · ${st.name} · as long as the problem needs · the answer is checked by code`,
        cost: lessonCost(c), yes: 'Start the lesson', no: 'Not now' };
    },
    async run({ question, style, course_id }, c) {
      const text = String(question || '').trim();
      if (text.length < 8) throw bad('pass the whole problem text');
      const course = course_id ? courseFor(c, course_id) : null, perHour = c.config.UPLOADS_PER_HOUR || 5;
      if (!c.ledger.upload(c.uid, perHour)) throw bad(`New lessons are limited to ${perHour} an hour. Try again a little later.`);
      const job = await c.jobs.createText(c.user, { text, settings: { ...c.settings, ...(QUESTION_STYLES[style] && { explanation: style }) }, courseId: course ? course.id : null });
      return { content: `Started [${job.id}]. The question is being read and its lesson written; the card opens it.`, ui: { ...card({ type: 'upload', job: job.id, fresh: true }), refresh: 'jobs', open: `/u/${job.id}?new=1` } };
    },
  },
  {
    name: 'search_conversation',
    description: 'Search earlier messages in recent threads for verbatim details not in <student> notes.',
    parameters: obj({ query: str('Keywords to search for.') }, ['query']),
    run({ query }, c) {
      const want = [...new Set(String(query ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])];
      if (!want.length) throw bad('pass a few words to look for');
      const hits = (c.threads?.list(c.uid, 5) || []).flatMap((t) => c.threads.get(c.uid, t.id).messages)
        .map((m) => (m.said ? { role: 'user', content: m.said, at: m.at } : m))
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim() && !m.content.startsWith('<student>'))
        .map((m) => { const low = m.content.toLowerCase(); return { m, n: want.filter((w) => low.includes(w)).length }; })
        .filter((x) => x.n >= Math.min(2, want.length)).sort((a, b) => b.n - a.n || b.m.at - a.m.at).slice(0, 6).sort((a, b) => a.m.at - b.m.at);
      return { content: hits.length ? hits.map(({ m }) => `${new Date(m.at - c.tz * 6e4).toISOString().slice(0, 16).replace('T', ' ')} ${m.role === 'user' ? 'student' : 'you'}: ${clip(m.content, 400, true)}`).join('\n') : 'Nothing was said with those words.' };
    },
  },
  {
    name: 'teach_topic',
    description: 'Start a video lesson teaching one topic from scratch (the student confirms first).',
    parameters: obj({
      topic: str('One specific topic.'),
      knows: str('1–2 sentences on prior knowledge.'),
      depth: str('Depth.', { enum: ['short', 'standard', 'deep'] }),
      course_id: COURSE,
    }, ['topic', 'knows']),
    confirm(args, c) {
      const what = clip(args.topic, 1000);
      if (what.length < 3) throw bad('name the topic to teach');
      if (what.length > 160) throw bad('name one topic in a few words; a long request is not a topic');
      if (args.course_id) args.course_id = courseFor(c, args.course_id).id;
      const st = STYLES.topic;
      return { title: what, detail: `Video lesson · ${args.depth === 'short' ? 'short' : args.depth === 'deep' ? 'in depth' : 'standard'} · about ${st.minutes[0]}–${st.minutes[1]} min${args.knows ? ` · starts from: ${clip(args.knows, 100, true)}` : ''}`,
        cost: lessonCost(c), yes: 'Start the lesson', no: 'Not now' };
    },
    async run({ topic, knows, depth, course_id }, c) {
      const what = clip(topic, 1000);
      if (what.length < 3) throw bad('name the topic to teach');
      if (what.length > 160) throw bad('name one topic in a few words; a long request is not a topic');
      const course = course_id ? courseFor(c, course_id) : null, perHour = c.config.UPLOADS_PER_HOUR || 5;
      if (!c.ledger.upload(c.uid, perHour)) throw bad(`New lessons are limited to ${perHour} an hour. Try again a little later.`);
      const r = await c.jobs.createTopic(c.user, { topic: what, knows, depth, course: course?.name || '', courseId: course ? course.id : null, settings: c.settings });
      if (!r.ok) throw bad(r.error || 'the lesson could not be started');
      return { content: `Started [${r.job.id}/${r.part}]: a lesson on "${what}"${r.cached ? ', ready now' : ''}. The card opens it.`,
        ui: { ...card({ type: 'lesson', job: r.job.id, part: r.part, fresh: true }), refresh: 'jobs', open: `/l/${r.job.id}/${r.part}` } };
    },
  },
  {
    name: 'plan_study',
    description: 'Save a dated study plan on a course: give its topics in teaching order; the app spaces lessons, practice, reviews and a timed mock exam up to the exam (it computes the dates). Keeps steps already done.',
    parameters: obj({
      course_id: COURSE,
      topics: { type: 'array', minItems: 1, maxItems: 12, items: str('A topic, in a few words.') },
      exam_id: str('The exam it prepares for (default: the course\'s next exam).'),
      minutes_per_day: { type: 'integer', description: 'Study time a day (default 45).' },
      rest_days: { type: 'array', items: str('A weekday with no study.', { enum: WEEKDAYS }) },
    }, ['course_id', 'topics']),
    run({ course_id, topics, exam_id, minutes_per_day, rest_days }, c) {
      const course = courseFor(c, course_id), list = [...new Set((Array.isArray(topics) ? topics : []).map((t) => clip(t, 100, true)).filter(Boolean))].slice(0, 12);
      if (!list.length) throw bad('give the topics to plan, in teaching order');
      const exams = upcoming(course.exams || [], c.today), exam = exam_id ? exams.find((e) => e.id === String(exam_id)) : exams[0];
      if (exam_id && !exam) throw bad('no upcoming exam with that id on this course');
      const weak = (c.learning?.overview(c.tz, c.uid)?.concepts || []).filter((x) => x.status === 'shaky' || x.status === 'learning').map((x) => x.concept);
      const perDay = Math.max(1, Math.min(4, Math.round((Number(minutes_per_day) || 45) / 25)));
      const steps = studyPlan({ topics: markWeak(list, weak), today: c.today, examDate: exam?.date || '', restDays: (Array.isArray(rest_days) ? rest_days : []).map((d) => WEEKDAYS.indexOf(String(d).toLowerCase())).filter((d) => d >= 0), perDay });
      if (!steps.length) throw bad('there is no study day left before that exam');
      const saved = c.memory.replacePlan(c.uid, course.id, steps, { keepDone: true });
      const first = steps.slice(0, 3).map((s) => `${shortDay(s.targetDate)}: ${s.title}`).join('; ');
      return { content: `Saved ${steps.length} dated steps to ${course.name} (${saved.length} in its plan now), ${shortDay(steps[0].targetDate)} to ${shortDay(steps.at(-1).targetDate)}${exam ? `, before the ${examName(exam).toLowerCase()} on ${shortDay(exam.date)}` : ''}. First: ${first}.`,
        ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'start_practice',
    description: 'Open instant checked practice: a diagnostic or drill on a topic or course, the student\'s weakest ideas (weak: true), or a timed mock exam.',
    parameters: obj({
      mode: str('Mode.', { enum: ['diagnostic', 'drill', 'exam'] }),
      topic: str('Topic.'),
      course_id: COURSE,
      weak: { type: 'boolean', description: 'Practise the student\'s weakest ideas.' },
    }, ['mode']),
    run({ mode, topic, course_id, weak }, c) {
      if (weak) {
        const ideas = (c.learning?.overview(c.tz, c.uid)?.concepts || []).filter((x) => x.status === 'shaky' || x.status === 'learning').sort((a, b) => a.mastery - b.mastery).slice(0, 3).map((x) => x.concept);
        if (!ideas.length) throw bad('no weak ideas yet: nothing has been practised or learned; offer a diagnostic on a topic instead');
        return { content: `Opened practice on the weakest ideas: ${ideas.join(', ')}.`, ui: card({ type: 'review', concepts: ideas, label: 'Your weakest ideas' }) };
      }
      const course = course_id ? courseFor(c, course_id) : null;
      const cleanTopic = clip(topic || '', 120);
      if (!course && !cleanTopic) throw bad('give a topic or a course_id');
      return {
        content: `Opened a checked ${mode === 'exam' ? 'timed mock exam' : 'diagnostic practice'} card for ${cleanTopic || course.name}.`,
        ui: { ...card({ type: 'practice', mode, ...(cleanTopic && { topic: cleanTopic }), ...(course && { courseId: course.id, courseName: course.name }) }) },
      };
    },
  },
  {
    name: 'schedule_reminder',
    description: 'Set a study reminder: a notification at a local date and time, once or repeating.',
    parameters: obj({
      text: str('What to do, as the reminder says it (≤120 characters).'),
      time: str('First time, the student\'s local time: YYYY-MM-DDTHH:MM.'),
      repeat: str('Repeat.', { enum: ['none', ...REPEATS] }),
      course_id: COURSE,
    }, ['text', 'time']),
    run({ text, time, repeat, course_id }, c) {
      if (!c.reminders) throw bad('reminders are not available here');
      const at = localTime(time, zoneOf(c)), every = REPEATS.includes(repeat) ? repeat : null;
      if (at == null) throw bad('give the time as YYYY-MM-DDTHH:MM in the student\'s local time');
      const course = course_id ? courseFor(c, course_id) : null;
      const r = c.reminders.add(c.uid, { text, at, repeat: every, tz: zoneOf(c), courseId: course?.id || null });
      const when = `${localText(r.at, zoneOf(c))}${every ? `, then ${repeatText(every)}` : ''}`;
      return { content: `Reminder set [${r.id}]: "${clip(text, 120, true)}", ${when}.`, ui: card({ type: 'reminder', id: r.id, text: clip(text, 120, true), when }) };
    },
  },
  {
    name: 'list_reminders',
    description: 'List the student\'s reminders, soonest first.',
    parameters: obj({}),
    run(_a, c) {
      const all = c.reminders?.list(c.uid) || [];
      return all.length ? all.map((r) => `- [${r.id}] "${r.text}": next ${localText(r.at, zoneOf(c))}${r.repeat ? `, ${repeatText(r.repeat)}` : ''}`).join('\n') : 'No reminders set.';
    },
  },
  {
    name: 'cancel_reminder',
    description: 'Cancel a reminder.',
    parameters: obj({ reminder_id: str('Reminder id.') }, ['reminder_id']),
    run({ reminder_id }, c) {
      if (!c.reminders?.cancel(c.uid, String(reminder_id))) throw bad('no reminder with that id; use list_reminders');
      return 'Reminder cancelled.';
    },
  },
  {
    name: 'recent_mistakes',
    description: 'List questions the student recently got wrong in practice, reviews and quizzes, newest first.',
    parameters: obj({ limit: { type: 'integer', description: 'How many (default 6).' } }),
    run({ limit }, c) {
      const list = c.learning?.mistakes?.(c.uid, Math.max(1, Math.min(12, Number(limit) || 6))) || [];
      if (!list.length) return 'No wrong answers recorded yet.';
      return list.map((m) => `- [${m.ref}] ${shortDay(dayOf(c.tz, m.at))}: "${clip(m.text, 140, true)}"${m.slip ? `; their slip: ${m.slip}` : ''}${m.concepts?.length ? ` (${m.concepts.join(', ')})` : ''}`).join('\n');
    },
  },
  {
    name: 'explain_mistake',
    description: 'Get the checked worked solution of a question the student got wrong (ref from recent_mistakes), to explain their mistake.',
    parameters: obj({ ref: str('The mistake\'s ref.') }, ['ref']),
    run({ ref }, c) {
      const m = c.learning?.mistake?.(c.uid, String(ref || ''));
      if (!m) throw bad('no question with that ref; use recent_mistakes');
      return {
        content: [`QUESTION: ${m.text}`, m.options?.length ? `Choices: ${m.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('  ')}` : '',
          `RIGHT ANSWER (computed by code): ${m.answer}`, `WORKED STEPS:\n${m.steps}`, m.slip ? `THEIR SLIP: that is what you get if you ${m.slip}` : 'Their slip was not identified.',
          'Explain where it goes wrong in 2–4 sentences, using only these numbers, and offer practice on it.'].filter(Boolean).join('\n'),
        ui: card({ type: 'review', ...(m.concepts?.[0] && { concept: m.concepts[0] }) }),
      };
    },
  },
];

/** The <student> block: who they are, their courses and exams, notes, and a coarse view of where they stand. */
export function studentBlock({ profile: p, courses, preferences }, today, summary = '', here = null, standing = null) {
  const who = [LEVELS[p.level] && `${LEVELS[p.level]}${p.year ? `, year ${p.year}` : ''}`, p.major && `field: ${p.major}`].filter(Boolean).join('; ');
  const exams = (c) => upcoming(c.exams, today).map((e) => examLine(e, today)).join('; ');
  return [
    '<student>',
    `Today: ${weekday(today)} ${today}.`,
    `Profile: ${who || 'not given'}. Pace: ${p.pace}. Order: ${ORDERS[p.order]?.toLowerCase() || 'no preference'}. Language: ${LANGUAGES[p.language] || 'English'}.`,
    courses.length ? 'Courses and their upcoming exams:' : 'Courses: none yet.',
    ...courses.map((c) => `- ${c.name} [${c.id}]: ${exams(c) || 'no upcoming exam'}`),
    `Notes (${preferences.reduce((n, x) => n + x.text.length, 0)} of ${NOTES_CHARS} characters used):${preferences.length ? '' : ' none yet.'}`,
    ...preferences.map((x) => `- ${x.text}${x.course && courses.find((c) => c.id === x.course) ? ` (only for ${courses.find((c) => c.id === x.course).name})` : ''} [${x.id}]`),
    ...(standing ? [standing] : []),
    ...(summary ? [`Earlier in this conversation: ${summary}`] : []),
    ...(here ? [`The student is writing from the page of their course ${here.name} [${here.id}]: what they ask now is about that course, and a lesson or question started now is filed under it, unless they name another.`] : []),
    '</student>',
  ].join('\n');
}

/** Where the student stands, coarsely (names, not percentages, so it changes rarely and the cached prefix holds). */
export function standingLine(overview, reminders = []) {
  const weak = (overview?.concepts || []).filter((x) => x.status === 'shaky').map((x) => x.concept).slice(0, 4);
  const parts = [weak.length && `shaky ideas: ${weak.join(', ')}`, overview?.counts?.due && `${overview.counts.due} idea(s) due for review`,
    reminders.length && `${reminders.length} reminder(s) set`].filter(Boolean);
  return parts.length ? `Where they stand: ${parts.join('; ')}.` : null;
}

export const DOING = {
  list_lessons: 'Looking through your lessons', study_status: 'Checking what is due', list_exams: 'Checking your exams',
  add_exam: 'Saving the exam', update_exam: 'Changing the exam', remove_exam: 'Removing the exam', add_course: 'Adding the course',
  rename_course: 'Renaming the course', set_teaching: 'Saving how you are taught', remember: 'Updating what I remember',
  search_conversation: 'Looking back through what we said', explain_question: 'Preparing the lesson', teach_topic: 'Planning the lesson',
  plan_study: 'Working out your study plan', start_practice: 'Preparing checked practice', schedule_reminder: 'Setting the reminder',
  list_reminders: 'Checking your reminders', cancel_reminder: 'Cancelling the reminder', recent_mistakes: 'Looking at what you got wrong',
  explain_mistake: 'Working through that question',
};

export const contextFor = ({ user, tz = 0, zone = '', settings = {}, memory, jobs, learning, ledger, config, threads, reminders = null, lessonsLeft = null, message = '' }) => ({
  user, uid: user.id, tz, zone, today: dayOf(zone ? zoneOffset(zone, Date.now()) : tz), settings, memory, jobs, learning, ledger, config, threads, reminders, lessonsLeft, message,
});
