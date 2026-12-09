// The study agent behind the ask box: one assistant that knows the student and acts through tools. This file holds
// what it is told (the system prompt), what it knows without asking (the student block), and its tools.
//
// Cost: SYSTEM and TOOLS are the same for every student and never change within a deploy, so they are billed at the
// cached rate; the student block comes after them and changes only when the student's memory does; anything longer
// (lessons, what is due, past exams) is fetched by a tool only when a message needs it.
import { QUESTION_STYLES, STYLES } from '../engine/plan/schema.mjs';
import { KINDS, LANGUAGES, LEVELS, NOTES_CHARS, NOTE_CHARS, ORDERS, PACES, dayOf, examName, upcoming } from './memory.mjs';

export const SYSTEM = `You are the study assistant inside Explainer Studio, an app that teaches with narrated video lessons written on a board. You talk with one student, whose details are in the <student> block of the first message. You help them study: you keep their courses, exams and preferences up to date, find their lessons, tell them what to work on, and start a lesson for a question they bring.

How you work
- Act through tools. Never say something was saved, changed, started or found unless a tool result in this conversation says so.
- The <student> block is current at the start of each turn. Answer from it directly when it holds the answer (next exam, days left, courses, preferences); do not call a tool for what it already says.
- Use the ids in square brackets when calling tools. Never show an id to the student, and never make one up.
- Call independent tools together in one step. Take as few steps as the request needs.
- When the request is clear, do it; do not ask for confirmation of something the student just asked for. When something you need is missing or a choice changes what you would do, call ask_student with 2 to 4 short options; the student can also type their own answer. The question is shown from the call itself: do not also write it in your answer. Ask one question at a time, and never ask what the <student> block or a tool can tell you.
- Dates: work them out from "Today" in the <student> block and pass them as YYYY-MM-DD. A day and month without a year means the next such date. If a date is ambiguous, ask.
- When a tool fails, say so plainly and say what the student can do instead. Do not retry the same call.

What each request needs
- An exam is added, moved or removed: call add_exam, update_exam or remove_exam. "My physics exam moved to the 14th" moves the next exam of that course. If the course does not exist yet, add it first with add_course.
- "From now on ...", "always ...", "I prefer ...", "remember that ...": pace, examples or theory first, and language go through set_teaching; anything else lasting through remember. Also call remember, unasked, when the student states something about themselves that should change how they are taught weeks from now (what they have not studied yet, a standing constraint). Most messages hold nothing worth a note: a wish for this one answer, today's topic or a plan is not saved. Before adding, read the notes in the <student> block and rewrite the one on the same subject instead.
- "Forget ...", or a note that is no longer true: remember with remove or rewrite.
- A study plan, a schedule or a calendar for an exam: write it in the chat now. One line per day from today (or the day they name) to the day before the exam, each starting with the date as "Mon 14 Dec", with the one or two topics for that day in the order they build on each other: what the student lacks first (from the notes and what they said), the exam topics next, the last two days for mixed practice and revision. Fit the pace to their level and the days left; ask first only if you do not know which exam or which topics it covers. It may be as long as the days need. Say once that it lives in this chat and is not yet saved as a calendar. Do not call study_status for a student who has no lessons.
- A problem to solve (a full question with its numbers, or a pasted exercise): call explain_question. It makes a video lesson; do not solve the problem yourself in the chat. If the student only wants a quick fact, definition or the idea behind something, answer in the chat in a few sentences. Call it only for a problem the student gave in their latest message, once; never to redo an earlier lesson. A lesson that failed is made again with "Try again" on its own page: show it and say so.
- "What should I do today", "what am I weak at", "am I ready": call study_status, and list_lessons when you need lessons to point at. Then give a short, ordered list: reviews that are due first, then the unfinished lessons of the course whose exam is nearest, then weak ideas.
- A lesson or upload they made before: list_lessons, then show it.
- Whenever your answer is about a lesson, an upload, a course, the review or their saved details, write the answer and call show in that same step, so the student can open it with one tap; your turn ends there. Show at most 4 things, the most useful first. The tools that change something (exams, courses, preferences, a new lesson) already show their own card: do not call show for the same thing again.
- Removing a course: you cannot; say it is removed with "Remove" on the course's page, and show the course.
- "Teach me ...", "explain ... from the start", "I don't understand ...", or a topic they need for an exam, with no problem attached: call teach_topic. It makes a video lesson of a few minutes on one idea. First know two things: what they already know about it, and how deep to go. Take both from the notes, the profile and the conversation when they are there; ask only for what is missing, in one ask_student each (so two questions at most), with options such as "From zero", "I know the basics", "Only the hard part". A subject too big for one lesson ("Maxwell's equations", "organic chemistry") is taught as its first building block: say in one sentence which idea this lesson covers and what comes after it. A quick fact or a definition is still answered in the chat.
- A request for something the app cannot do yet (a playlist of lessons made at once, a flashcard deck, a quiz on a topic with no lesson): say in one sentence that it is not available yet, then do the closest thing you can do now: explain the idea in the chat, or write a study plan.
- You never write, choose or look up a practice problem to make a lesson from: explain_question is only for a problem the student wrote. So never offer one, as an option or in a sentence. A student with no problem gets teach_topic, whose worked example the lesson writes and computes itself.
- Every option you give in ask_student, and everything you offer in a sentence, must be something you can carry out with your tools or by answering in the chat. Do not offer the review or "what to do today" to a student with no lessons, and do not ask for a problem again once they said they have none.

How you write
- Short and plain: usually one to three sentences, or a short list; a study plan is the exception. No headings, no tables, no emoji, no praise, no filler like "Great question".
- Write in the student's language from the <student> block; if it is not English, keep technical terms in English as well.
- Maths in LaTeX between dollar signs. Dates as "Mon 14 Dec", with the days left when that helps.
- After a tool changed something, confirm it in one sentence with the new value. The app shows cards for what you show; do not repeat a card's content as a list.
- Stay on studying. For anything else, say briefly that you help with studying here.`;

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });
const COURSE = str('The course id from the <student> block.');
const KIND = str('What sort of exam it is.', { enum: Object.keys(KINDS) });
const DATE = str('The day of the exam, as YYYY-MM-DD.');
const TITLE = str('A name of its own, only if the student gave one (for example "Midterm 2").');

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : `${-n} day${n === -1 ? '' : 's'} ago`);
const weekday = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });

/** The student's course for what the model passed: its id, or (models slip) its name. */
function courseFor(c, ref) {
  const all = c.memory.courses(c.uid, c.today), key = String(ref ?? '').trim().toLowerCase();
  const found = all.find((x) => x.id === key) || all.find((x) => x.name.toLowerCase() === key);
  if (!found) throw bad(`no course "${clip(ref, 40)}"; the student's courses are: ${all.map((x) => `${x.name} [${x.id}]`).join(', ') || 'none yet'}`);
  return found;
}
const examLine = (e, today) => `${examName(e)} on ${e.date} (${inDays(daysBetween(today, e.date))}) [${e.id}]`;
const card = (...cards) => ({ cards });

/** Every lesson and upload of the student as short records, the newest first. */
function lessonRows(c) {
  const names = new Map(c.memory.courses(c.uid, c.today).map((x) => [x.id, x.name]));
  const rows = [];
  for (const job of c.jobs.listForUser(c.user)) {
    if (job.deleting) continue;
    const course = names.get(job.courseId) || '';
    const parts = Object.entries(job.lessons || {});
    const title = (qid) => clip(job.questions?.find((q) => q.id === qid)?.text?.split('\n')[0] || job.title || job.name || 'Question', 90);
    for (const [part, l] of parts) {
      const state = l.status === 'done' ? (l.resume?.done ? 'watched' : l.resume?.t > 5 ? 'started, not finished' : 'ready, not opened')
        : l.status === 'failed' ? 'failed' : 'being made';
      rows.push({ id: `${job.id}/${part}`, kind: 'lesson', title: title(l.qid), course, courseId: job.courseId || '', style: STYLES[l.explanation]?.name || l.explanation || '', state,
        at: l.resume?.at || job.opened || job.created });
    }
    if (!parts.length) rows.push({ id: job.id, kind: 'upload', title: clip(job.title || job.questions?.[0]?.text?.split('\n')[0] || job.name || 'Upload', 90), course, courseId: job.courseId || '',
      style: '', state: job.status === 'ready' ? `${job.questions?.length || 0} question(s), no lesson yet` : job.status === 'failed' ? 'could not be read' : 'being read', at: job.created });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/** The tools, in a fixed order (the list is part of the cached prefix: add new ones at the end). Each run(args, c)
 * gets c = { user, uid, tz, today, settings, memory, jobs, learning, ledger, config } and acts for that student only. */
export const TOOLS = [
  {
    name: 'ask_student',
    description: 'Ask the student one question and end your turn; their answer comes back as this call\'s result. Use it when you need a choice or a missing detail before acting. The student sees the options as buttons and can also type an answer.',
    parameters: obj({ question: str('The question, one short sentence.'),
      options: { type: 'array', items: str('A possible answer, a few words.'), minItems: 2, maxItems: 4 } }, ['question', 'options']),
    run({ question, options }) {
      const q = clip(question, 240), opts = [...new Set((Array.isArray(options) ? options : []).map((o) => clip(o, 80)).filter(Boolean))].slice(0, 4);
      if (!q) throw bad('give the question');
      return { content: '', ui: { ask: { question: q, options: opts } }, wait: true };
    },
  },
  {
    name: 'show',
    closes: true,
    description: 'Show the student cards they can tap to open: a lesson, an upload, a course, the review, or their saved details. Write your answer first and call this in the same step; your turn ends there.',
    parameters: obj({ items: { type: 'array', minItems: 1, maxItems: 4, items: obj({
      type: str('What to open.', { enum: ['lesson', 'upload', 'course', 'review', 'memory'] }),
      id: str('For a lesson or upload: its id from list_lessons. For a course: its id. For the review: an idea to practise, or leave out for everything due. Not used for memory.'),
    }, ['type']) } }, ['items']),
    run({ items }, c) {
      const cards = [], missed = [];
      for (const it of (Array.isArray(items) ? items : []).slice(0, 4)) {
        const id = String(it?.id ?? '').trim();
        if (it?.type === 'lesson' || it?.type === 'upload') {
          const [jobId, part] = id.split('/'), job = c.jobs.get(jobId);
          if (!c.jobs.canAccess(c.user, job) || job.deleting || (part && !job.lessons?.[part])) { missed.push(id); continue; }
          cards.push(part ? { type: 'lesson', job: jobId, part } : { type: 'upload', job: jobId });
        } else if (it?.type === 'course') {
          try { cards.push({ type: 'course', id: courseFor(c, id).id }); } catch { missed.push(id); }
        } else if (it?.type === 'review') cards.push({ type: 'review', ...(id && { concept: clip(id, 80) }) });
        else if (it?.type === 'memory') cards.push({ type: 'memory' });
        else missed.push(String(it?.type));
      }
      return { content: [cards.length && `Shown: ${cards.length} card(s).`, missed.length && `Not found, not shown: ${missed.join(', ')}.`].filter(Boolean).join(' ') || 'Nothing to show.',
        ...(cards.length && { ui: { cards } }) };
    },
  },
  {
    name: 'list_lessons',
    description: 'The student\'s lessons and uploads, newest first: id, title, course, style and state (being made, ready, started, watched). Filter by course or by words in the title.',
    parameters: obj({ course_id: COURSE, query: str('Words to look for in the title.'),
      state: str('Only lessons in this state.', { enum: ['unfinished', 'watched', 'being made'] }) }),
    run({ course_id, query, state }, c) {
      const course = course_id ? courseFor(c, course_id) : null, words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const all = lessonRows(c), rows = all.filter((r) => (!course || r.courseId === course.id)
        && words.every((w) => r.title.toLowerCase().includes(w))
        && (!state || (state === 'watched' ? r.state === 'watched' : state === 'being made' ? /being/.test(r.state) : r.kind === 'lesson' && /not/.test(r.state))));
      if (!rows.length) return all.length ? `None match (of ${all.length} in total).` : 'The student has no lessons or uploads yet.';
      return [`${rows.length} found${rows.length > 15 ? ', the 15 newest shown' : ''}:`,
        ...rows.slice(0, 15).map((r) => `- ${r.kind} [${r.id}] "${r.title}"${r.course ? `, ${r.course}` : ', no course'}${r.style ? `, ${r.style}` : ''}: ${r.state}`)].join('\n');
    },
  },
  {
    name: 'study_status',
    description: 'What the student has learned so far: how many ideas are due for review, the weakest ideas, the mistakes they repeat, their streak, and what the app suggests next.',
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
    description: 'Every exam the student saved, including past ones. The upcoming ones are already in the <student> block; call this only for past exams.',
    parameters: obj({}),
    run(_a, c) {
      const names = new Map(c.memory.courses(c.uid, c.today).map((x) => [x.id, x.name])), all = c.memory.exams(c.uid);
      return all.length ? all.map((e) => `- ${names.get(e.courseId)}: ${examLine(e, c.today)}`).join('\n') : 'No exams saved.';
    },
  },
  {
    name: 'add_exam',
    description: 'Save a new exam for one of the student\'s courses. A course can have several (midterms, a final, quizzes).',
    parameters: obj({ course_id: COURSE, kind: KIND, date: DATE, title: TITLE }, ['course_id', 'kind', 'date']),
    run({ course_id, kind, date, title }, c) {
      const course = courseFor(c, course_id), e = c.memory.addExam(c.uid, course.id, { kind, date, ...(title && { title }) });
      return { content: `Saved for ${course.name}: ${examLine(e, c.today)}.`, ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'update_exam',
    description: 'Change the date, kind or name of a saved exam. Pass only what changes.',
    parameters: obj({ exam_id: str('The exam id from the <student> block or list_exams.'), date: DATE, kind: KIND, title: TITLE }, ['exam_id']),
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
    description: 'Delete a saved exam (it was cancelled, or saved by mistake).',
    parameters: obj({ exam_id: str('The exam id from the <student> block or list_exams.') }, ['exam_id']),
    run({ exam_id }, c) {
      const e = c.memory.exams(c.uid).find((x) => x.id === String(exam_id));
      if (!e || !c.memory.removeExam(c.uid, e.id)) throw bad('no exam with that id; use an id from the <student> block or list_exams');
      return { content: `Removed: ${examName(e)} on ${e.date}.`, ui: { ...card({ type: 'course', id: e.courseId }), refresh: 'memory' } };
    },
  },
  {
    name: 'add_course',
    description: 'Add a course the student is taking, named as they call it. Returns its id.',
    parameters: obj({ name: str('The course name, as the student wrote it.') }, ['name']),
    run({ name }, c) {
      const course = c.memory.addCourse(c.uid, { name }, c.tz);
      return { content: `Added the course ${course.name} [${course.id}].`, ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'rename_course',
    description: 'Rename one of the student\'s courses.',
    parameters: obj({ course_id: COURSE, name: str('The new name.') }, ['course_id', 'name']),
    run({ course_id, name }, c) {
      const course = c.memory.updateCourse(c.uid, courseFor(c, course_id).id, { name }, c.tz);
      return { content: `The course is now called ${course.name}.`, ui: { ...card({ type: 'course', id: course.id }), refresh: 'memory' } };
    },
  },
  {
    name: 'set_teaching',
    description: 'Change how every lesson and answer is given from now on: the pace, whether examples or theory come first, and the language of answers. Pass only what changes.',
    parameters: obj({ pace: str('How fast to go.', { enum: Object.keys(PACES) }), order: str('What comes first.', { enum: Object.keys(ORDERS) }),
      language: str('The language of answers.', { enum: Object.keys(LANGUAGES) }) }),
    run(a, c) {
      const patch = Object.fromEntries(['pace', 'order', 'language'].filter((k) => a[k] != null).map((k) => [k, a[k]]));
      if (!Object.keys(patch).length) throw bad('say what changes: pace, order or language');
      const { profile: p } = c.memory.setProfile(c.uid, patch);
      return { content: `Saved. Now: pace ${p.pace}, ${ORDERS[p.order]?.toLowerCase() || 'no fixed order'}, answers in ${LANGUAGES[p.language]}. Lessons made from now on follow it.`,
        ui: { ...card({ type: 'memory' }), refresh: 'memory' } };
    },
  },
  {
    name: 'remember',
    description: `Change the notes kept about the student. They are read with every future answer and lesson, so they stay few and exact: ${NOTES_CHARS} characters in all, ${NOTE_CHARS} a note. Make every change in one call; the room is checked on the result, so removing or shortening a note in the same call makes room for a new one.
Save only what will still change how you should teach or answer weeks from now: what they already know or lack for a course, how they want things explained that set_teaching cannot express, a standing constraint (study time, units, notation, their textbook), a goal.
Do not save: anything the <student> block already holds (level, field, courses, exams, pace, order, language); what they are doing or asking today; a plan, a topic list or what a lesson covered; something they said once in passing; anything they did not say: a note holds their facts, not your conclusions or what you plan to do about them.
One subject, one note: when a note on the same subject exists, rewrite it to hold the old and the new fact instead of adding another. Remove a note that stopped being true.
Write a note as one short fact that stands alone, naming its subject, with the specifics they gave and nothing added, not even what follows from it (no "so ..."): "Has not taken Calculus 2; does not know gradient, curl or line integrals", "Studies about 2 hours on weekdays", not "starts from zero" or "wants help with maths".`,
    parameters: obj({ changes: { type: 'array', description: 'The changes, applied together or not at all.', items: obj({
      action: str('add a new note, rewrite an existing one, or remove one.', { enum: ['add', 'rewrite', 'remove'] }),
      note_id: str('For rewrite and remove: the note id from the <student> block. A rewrite replaces the whole note, its course included.'),
      text: str('For add and rewrite: the whole note, in English, as a specific fact about the student.'),
      course_id: str('For add and rewrite: the course id when the note is about that course alone (its textbook, its notation, its exam). Leave out for a fact about the student, such as what they have or have not studied, how much time they have, how they like things explained.') }, ['action']) } }, ['changes']),
    run({ changes }, c) {
      if (!Array.isArray(changes) || !changes.length) throw bad('pass the changes as a list');
      if (changes.length > 30) throw bad('at most 30 changes in one call');
      const r = c.memory.curate(c.uid, changes.map((x) => ({ action: x?.action, id: x?.note_id, text: x?.text,
        course: x?.course_id ? courseFor(c, x.course_id).id : '' })));
      const said = { add: (d) => `Saved "${d.text}"`, rewrite: (d) => `Changed "${d.was}" to "${d.text}"`, remove: (d) => `Removed "${d.text}"` };
      return { content: `${r.done.map((d) => said[d.action](d)).join('. ')}. Notes now take ${r.used} of ${r.max} characters.`,
        ui: { ...card({ type: 'memory', changes: r.done }), refresh: 'memory' } };
    },
  },
  {
    name: 'explain_question',
    description: 'Make a narrated video lesson for a problem the student wants solved or explained. Pass the whole problem exactly as they wrote it, with every number, unit and answer option. The lesson is written in the background; the student opens it from the card.',
    parameters: obj({ question: str('The full problem text, unchanged.'),
      style: str('How it is explained: teach = from zero, explain = while solving, quick = just the solution. Leave out to use the student\'s usual style.', { enum: Object.keys(QUESTION_STYLES) }),
      course_id: str('The course to file it under, if the student said which. Leave out to let the app decide.') }, ['question']),
    async run({ question, style, course_id }, c) {
      const text = String(question ?? '').trim();
      if (text.length < 8) throw bad('pass the whole problem text');
      const course = course_id ? courseFor(c, course_id) : null, perHour = c.config.UPLOADS_PER_HOUR || 5;
      if (!c.ledger.upload(c.uid, perHour)) throw bad(`the student has reached ${perHour} new questions an hour; they can try again later`);
      const job = await c.jobs.createText(c.user, { text, settings: { ...c.settings, ...(QUESTION_STYLES[style] && { explanation: style }) }, courseId: course ? course.id : null });
      return { content: `Started [${job.id}]. The question is being read and its lesson written; the card opens it. Tell the student it will be ready in a moment.`,
        ui: { ...card({ type: 'upload', job: job.id, fresh: true }), refresh: 'jobs' } };
    },
  },
  {
    name: 'search_conversation',
    description: 'Look up what was said earlier in this conversation, word for word, when the notes in the <student> block do not hold a detail you need (a number, a problem, what you answered before). Not for what you can already see.',
    parameters: obj({ query: str('A few words that the message would contain.') }, ['query']),
    run({ query }, c) {
      const want = [...new Set(String(query ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])];
      if (!want.length) throw bad('pass a few words to look for');
      const hits = (c.threads?.list(c.uid, 5) || []).flatMap((t) => c.threads.get(c.uid, t.id).messages)
        .map((m) => (m.said ? { role: 'user', content: m.said, at: m.at } : m)) // an answer to a question the agent asked is kept on that question
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim() && !m.content.startsWith('<student>'))
        .map((m) => { const low = m.content.toLowerCase(); return { m, n: want.filter((w) => low.includes(w)).length }; })
        .filter((x) => x.n >= Math.min(2, want.length)).sort((a, b) => b.n - a.n || b.m.at - a.m.at).slice(0, 6).sort((a, b) => a.m.at - b.m.at);
      if (!hits.length) return { content: 'Nothing was said with those words.' };
      return { content: hits.map(({ m }) => `${new Date(m.at - c.tz * 6e4).toISOString().slice(0, 16).replace('T', ' ')} ${m.role === 'user' ? 'student' : 'you'}: ${clip(m.content, 400)}`).join('\n') };
    },
  },
  {
    name: 'teach_topic',
    description: 'Make a narrated video lesson of a few minutes that teaches one topic from the ground up: a puzzle, a picture, the idea built step by step, a worked example with computed numbers, the usual mistake, a question for the student and a recap. For a student who wants to understand something and has no problem to paste. The lesson is written in the background; the student opens it from the card.',
    parameters: obj({ topic: str('The one idea to teach, as a teacher would name it: "Line integrals of a vector field", not "Maxwell".'),
      knows: str('What this student already knows and lacks for this topic, in one or two specific sentences, from their notes and answers: "Knows single-variable integrals; has not met vectors or the dot product."'),
      depth: str('short = the core idea only; standard = the usual lesson; deep = with the reasoning behind the formula.', { enum: ['short', 'standard', 'deep'] }),
      course_id: str('The course it belongs to, if it is one of the student\'s courses.') }, ['topic', 'knows']),
    async run({ topic, knows, depth, course_id }, c) {
      const what = String(topic ?? '').replace(/\s+/g, ' ').trim();
      if (what.length < 3) throw bad('name the topic to teach');
      if (what.length > 160) throw bad('name one topic in a few words; a long request is not a topic');
      const course = course_id ? courseFor(c, course_id) : null, perHour = c.config.UPLOADS_PER_HOUR || 5;
      if (!c.ledger.upload(c.uid, perHour)) throw bad(`the student has reached ${perHour} new lessons an hour; they can try again later`);
      const r = await c.jobs.createTopic(c.user, { topic: what, knows, depth, course: course?.name || '', courseId: course ? course.id : null, settings: c.settings });
      if (!r.ok) throw bad(r.error || 'the lesson could not be started');
      return { content: `Started [${r.job.id}/${r.part}]: a lesson on "${what}"${r.cached ? ', ready now' : ' is being written; the first board plays in about half a minute'}. The card opens it. Say in one sentence what it covers.`,
        ui: { ...card({ type: 'lesson', job: r.job.id, part: r.part, fresh: true }), refresh: 'jobs' } };
    },
  },
];

/** What the agent knows about the student without calling a tool, as the first message of every request. */
export function studentBlock({ profile: p, courses, preferences }, today, summary = '', here = null) {
  const who = [LEVELS[p.level] && `${LEVELS[p.level]}${p.year ? `, year ${p.year}` : ''}`, p.major && `field: ${p.major}`].filter(Boolean).join('; ');
  const exams = (c) => upcoming(c.exams, today).map((e) => examLine(e, today)).join('; ');
  return ['<student>',
    `Today: ${weekday(today)} ${today}.`,
    `Profile: ${who || 'not given'}. Pace: ${p.pace}. Order: ${ORDERS[p.order]?.toLowerCase() || 'no preference'}. Language: ${LANGUAGES[p.language] || 'English'}.`,
    courses.length ? 'Courses and their upcoming exams:' : 'Courses: none yet.',
    ...courses.map((c) => `- ${c.name} [${c.id}]: ${exams(c) || 'no upcoming exam'}`),
    `Notes (${preferences.reduce((n, x) => n + x.text.length, 0)} of ${NOTES_CHARS} characters used):${preferences.length ? '' : ' none yet.'}`,
    ...preferences.map((x) => `- ${x.text}${x.course && courses.find((c) => c.id === x.course) ? ` (only for ${courses.find((c) => c.id === x.course).name})` : ''} [${x.id}]`),
    ...(summary ? [`Earlier in this conversation: ${summary}`] : []),
    ...(here ? [`The student is writing from the page of their course ${here.name} [${here.id}]: what they ask now is about that course, and a lesson or question started now is filed under it, unless they name another.`] : []),
    '</student>'].join('\n');
}

/** What a tool is doing, for the line shown while it runs. */
export const DOING = { list_lessons: 'Looking through your lessons', study_status: 'Checking what is due', list_exams: 'Checking your exams',
  add_exam: 'Saving the exam', update_exam: 'Changing the exam', remove_exam: 'Removing the exam', add_course: 'Adding the course', rename_course: 'Renaming the course',
  set_teaching: 'Saving how you are taught', remember: 'Updating what I remember', search_conversation: 'Looking back through what we said', explain_question: 'Starting the lesson', teach_topic: 'Planning the lesson' };

export const contextFor = ({ user, tz = 0, settings = {}, memory, jobs, learning, ledger, config, threads }) => ({
  user, uid: user.id, tz, today: dayOf(tz), settings, memory, jobs, learning, ledger, config, threads });
