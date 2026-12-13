// Study agent system prompt, cached 15-tool list (fixed order for prompt caching), and <student> context block.
import { QUESTION_STYLES, STYLES } from '../engine/plan/schema.mjs';
import { httpError } from './http.mjs';
import { KINDS, LANGUAGES, LEVELS, NOTES_CHARS, NOTE_CHARS, ORDERS, PACES, dayOf, examName, upcoming } from './memory.mjs';
import { clip } from './sqlite.mjs';

export const SYSTEM = `You are the study assistant inside Explainer Studio, which teaches with narrated video board lessons. You talk with one student whose current details are in the <student> block of the first message.

Rules
- Act through tools. Never claim something was saved, changed, started or found unless a tool result confirms it.
- Answer directly from <student> when it holds the answer (next exam, days left, courses, notes); do not call a tool unnecessarily.
- Pass bracketed [id]s to tools; never show ids to the student or invent them. Batch independent calls in one step.
- Execute clear requests without asking confirmation. If a key detail or choice is missing, call ask_student (2–4 short options; question shown by UI, don't repeat it in text). Ask one question at a time; never ask what <student> or a tool already knows.
- Resolve dates from "Today" in <student> as YYYY-MM-DD (day+month without year = next occurrence; ask if ambiguous).
- If a tool fails, state so plainly with an alternative; do not retry the same call.

Requests
- Exams: add_exam / update_exam / remove_exam (add missing course first via add_course; moving an exam updates the course's next exam).
- Preferences/notes: pace/order/language → set_teaching; lasting facts (prereqs lacked, standing constraints, textbooks, goals) → remember (also unasked when relevant; never save one-off wishes, plans, or today's topic). Rewrite an existing note on the same subject rather than duplicating; remove/rewrite when asked to forget.
- Study plans/schedules: save an actionable day-by-day countdown plan onto the student's course page via save_study_plan (add missing course first via add_course; build from prerequisites to weak drills to a Timed Mock Exam on exam-2 days; ask first only if exam/topics unknown).
- Pasted problem/exercise: call explain_question once for a problem given in the latest message, with from_message (never copy the problem, never solve it in chat, never redo an earlier lesson, never invent or offer a practice problem for explain_question). Failed lessons retry via "Try again" on their page. Answer quick facts/definitions in chat.
- "Teach me ..." / topic with no problem: call teach_topic (3–6 min lesson on one idea). Need what they know + desired depth from notes/profile/chat; ask at most one ask_student per missing item (e.g. "From zero", "I know the basics", "Only the hard part"). Split broad subjects to their first building block and state what comes next.
- "Quiz me / test me / diagnostic / mock exam": call start_practice with a topic or course_id (works even before any video lesson!).
- "What should I do today" / weak areas / readiness: study_status (+ list_lessons if linking lessons), ordered: due reviews → unfinished lessons for nearest exam → weak concepts.
- Referencing existing lessons/uploads/courses/review/memory: write your answer and call show (≤4 cards, most useful first) in the same step (ends turn). Do not call show again for items already returned by mutation tools.
- Deleting a course: say to use "Remove" on its course page and show the course.
- Unsupported features (bulk playlists, Anki export): state briefly it's not available yet, then offer the closest supported action (save a study plan, start a diagnostic quiz, or teach the first topic). Every option/offer must match your tools or chat.

Style
- Short and plain (1–3 sentences or brief list, except study plans). No headings, tables, emoji, praise, or filler.
- Use the student's language from <student> (keeping technical terms in English too). Math in $...$; dates as "Mon 14 Dec".
- Confirm tool mutations in one sentence; don't repeat card contents as a list. Stay on studying.`;

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });
const COURSE = str('Course id.'), KIND = str('Kind.', { enum: Object.keys(KINDS) });
const DATE = str('YYYY-MM-DD.'), TITLE = str('Optional title.');

const bad = (message) => httpError(400, message);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : `${-n} day${n === -1 ? '' : 's'} ago`);
const weekday = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });

function courseFor(c, ref) {
  const all = c.memory.courses(c.uid, c.today), key = String(ref ?? '').trim().toLowerCase();
  const found = all.find((x) => x.id === key) || all.find((x) => x.name.toLowerCase() === key);
  if (!found) throw bad(`no course "${clip(ref, 40, true)}"; the student's courses are: ${all.map((x) => `${x.name} [${x.id}]`).join(', ') || 'none yet'}`);
  return found;
}
const examLine = (e, today) => `${examName(e)} on ${e.date} (${inDays(daysBetween(today, e.date))}) [${e.id}]`;
const card = (...cards) => ({ cards });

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
      const course = course_id ? courseFor(c, course_id) : null, words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const all = lessonRows(c), rows = all.filter((r) => (!course || r.courseId === course.id) && words.every((w) => r.title.toLowerCase().includes(w))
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
      if (!o.concepts.length) return 'Nothing learned yet: no lesson has been finished, so there is nothing to review.';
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
    description: 'Start a video lesson for a problem. When the problem is in the student\'s latest message, set from_message (do not copy it).',
    parameters: obj({ from_message: { type: 'boolean', description: 'The problem is the student\'s latest message.' }, question: str('Problem text, only when it is not in the latest message.'),
      style: str('Style.', { enum: Object.keys(QUESTION_STYLES) }), course_id: COURSE }),
    async run({ from_message, question, style, course_id }, c) {
      const text = String((from_message && c.message) || question || '').trim();
      if (text.length < 8) throw bad('pass the whole problem text');
      const course = course_id ? courseFor(c, course_id) : null, perHour = c.config.UPLOADS_PER_HOUR || 5;
      if (!c.ledger.upload(c.uid, perHour)) throw bad(`New lessons are limited to ${perHour} an hour. Try again a little later.`);
      const job = await c.jobs.createText(c.user, { text, settings: { ...c.settings, ...(QUESTION_STYLES[style] && { explanation: style }) }, courseId: course ? course.id : null });
      return { content: `Started [${job.id}]. The question is being read and its lesson written; the card opens it. Tell the student it will be ready in a moment.`, ui: { ...card({ type: 'upload', job: job.id, fresh: true }), refresh: 'jobs' } };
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
    description: 'Start a video lesson teaching one topic from scratch.',
    parameters: obj({
      topic: str('One specific topic.'),
      knows: str('1–2 sentences on prior knowledge.'),
      depth: str('Depth.', { enum: ['short', 'standard', 'deep'] }),
      course_id: COURSE,
    }, ['topic', 'knows']),
    async run({ topic, knows, depth, course_id }, c) {
      const what = clip(topic, 1000);
      if (what.length < 3) throw bad('name the topic to teach');
      if (what.length > 160) throw bad('name one topic in a few words; a long request is not a topic');
      const course = course_id ? courseFor(c, course_id) : null, perHour = c.config.UPLOADS_PER_HOUR || 5;
      if (!c.ledger.upload(c.uid, perHour)) throw bad(`New lessons are limited to ${perHour} an hour. Try again a little later.`);
      const r = await c.jobs.createTopic(c.user, { topic: what, knows, depth, course: course?.name || '', courseId: course ? course.id : null, settings: c.settings });
      if (!r.ok) throw bad(r.error || 'the lesson could not be started');
      return { content: `Started [${r.job.id}/${r.part}]: a lesson on "${what}"${r.cached ? ', ready now' : ' is being written; the first board plays in about half a minute'}. The card opens it. Say in one sentence what it covers.`, ui: { ...card({ type: 'lesson', job: r.job.id, part: r.part, fresh: true }), refresh: 'jobs' } };
    },
  },
  {
    name: 'save_study_plan',
    description: 'Save a clickable exam study plan onto a course (keeps done steps).',
    parameters: obj({
      course_id: COURSE,
      items: {
        type: 'array', minItems: 1, maxItems: 20,
        items: obj({
          title: str('Step title (≤100 chars).'),
          kind: str('Kind.', { enum: ['lesson', 'drill', 'mock', 'review', 'notes'] }),
          target_date: DATE,
          topic: str('Optional topic.'),
        }, ['title', 'kind']),
      },
    }, ['course_id', 'items']),
    run({ course_id, items }, c) {
      const course = courseFor(c, course_id);
      const saved = c.memory.replacePlan(c.uid, course.id, (Array.isArray(items) ? items : []).map((it) => ({
        title: it.title, kind: it.kind, targetDate: it.target_date || '', topic: it.topic || '',
      })), { keepDone: true });
      return { content: `Saved ${saved.length} study step(s) to ${course.name}. The course card opens the interactive plan.`, ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'start_practice',
    description: 'Open an instant verified diagnostic, drill, or timed mock exam.',
    parameters: obj({
      mode: str('Mode.', { enum: ['diagnostic', 'drill', 'exam'] }),
      topic: str('Topic.'),
      course_id: COURSE,
    }, ['mode']),
    run({ mode, topic, course_id }, c) {
      const course = course_id ? courseFor(c, course_id) : null;
      const cleanTopic = clip(topic || '', 120);
      if (!course && !cleanTopic) throw bad('give a topic or a course_id');
      return {
        content: `Opened a verified ${mode === 'exam' ? 'timed mock exam' : 'diagnostic practice'} card for ${cleanTopic || course.name}.`,
        ui: { ...card({ type: 'practice', mode, ...(cleanTopic && { topic: cleanTopic }), ...(course && { courseId: course.id, courseName: course.name }) }) },
      };
    },
  },
];

export function studentBlock({ profile: p, courses, preferences }, today, summary = '', here = null) {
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
    ...(summary ? [`Earlier in this conversation: ${summary}`] : []),
    ...(here ? [`The student is writing from the page of their course ${here.name} [${here.id}]: what they ask now is about that course, and a lesson or question started now is filed under it, unless they name another.`] : []),
    '</student>',
  ].join('\n');
}

export const DOING = {
  list_lessons: 'Looking through your lessons', study_status: 'Checking what is due', list_exams: 'Checking your exams',
  add_exam: 'Saving the exam', update_exam: 'Changing the exam', remove_exam: 'Removing the exam', add_course: 'Adding the course',
  rename_course: 'Renaming the course', set_teaching: 'Saving how you are taught', remember: 'Updating what I remember',
  search_conversation: 'Looking back through what we said', explain_question: 'Starting the lesson', teach_topic: 'Planning the lesson',
  save_study_plan: 'Saving your study plan', start_practice: 'Preparing verified practice',
};

export const contextFor = ({ user, tz = 0, settings = {}, memory, jobs, learning, ledger, config, threads, message = '' }) => ({
  user, uid: user.id, tz, today: dayOf(tz), settings, memory, jobs, learning, ledger, config, threads, message,
});
