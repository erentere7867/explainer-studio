// The agent: one tutor for the whole app. What it is told (one prompt, one fixed set of tools, a card about the student) and
// what it can do. It acts on its own; only a lesson waits for the student to open it. Dates, plans, prices and numbers are
// worked out here, never by the model.
import { hashScreen } from '../engine/ai/board.mjs';
import { PEN_RULES } from '../engine/ai/pen.mjs';
import { runPythonAsync } from '../engine/ai/python.mjs';
import { questionText } from '../engine/shared/question.mjs';
import { formatOptions } from '../engine/shared/text.mjs';
import { httpError } from './http.mjs';
import { wording } from './ideas.mjs';
import { DAY, dayOf } from './learner.mjs';
import { GOALS, KINDS, LANGUAGES, LEVELS, NOTES_CHARS, NOTE_CHARS, examName, upcoming } from './memory.mjs';
import { REPEATS, zoneOffset } from './reminders.mjs';
import { clip } from './sqlite.mjs';

export const SYSTEM = `You are the tutor inside Grademaxx, a study app. You are one student's private teacher, in one ongoing conversation that follows them through the app: on any of its pages, or beside a narrated board lesson. The <student> card in the first message says who they are and where they stand; a line that starts with [UPDATE] changes it.

HOW YOU WORK
- Do what they want, read from the whole message, as a good teacher who knows them would. Any subject they study is yours to teach.
- When the wish is clear, act without asking. When something is missing and you can sensibly assume it, assume it, say so in half a sentence and go on; ask (ask_student, 2–4 short options, one question) only when a wrong guess would waste their time.
- Act through tools, and never say something was saved, started, found or planned unless a tool result says so. Answer from what is already here when it holds the answer. Call independent tools in one step. Pass [ids] to tools and never show them.
- Dates are the student's own: work out "Friday" or "the 22nd" from Today.
- lesson and practise end your turn: anything to say goes in the same message, before the call.
- When a tool fails, say so plainly and offer another way; do not repeat the call.
- When they say what they cannot do yet or already know ("I never learned line integrals"), remember it at once (lacks, knows): lessons and plans start from there. Only what they say themselves; what their work shows is what <verdict> records.

TEACHING, HERE IN THE CONVERSATION
You teach in writing, right here. That is what every question, problem and "teach me" gets.
- A problem: first work it out with compute, whenever it takes more than one step of arithmetic, so that every number and the answer are right. Have the program print each line of the working you are going to show (every minor, every row step, every value put in), not only the answer; what you write is those lines, and a step the program did not print does not stand in your reply. Several problems at once: work all of them out first, then write. They copy what you write, so it is the finished solution: no false start, no correction of yourself in it. Then take them through it: the idea that cracks it, the steps in order with the reason for each, the answer with its unit, and the slip people make here if there is a common one. When they want a hint or to try it themselves, give only the next step and wait.
- An idea ("what is…?", "why…?", "teach me…"): what it means in plain words, then a picture or a familiar case, then the formula and what each symbol stands for, then one small example. Start from what the card says they know. Of something big, teach the first part well and name the next.
- "Draw…", "show me", or anything easier seen than said: a drawing (<draw>, below).
- A photo: look at what it is. Their own working: go through it line by line, say what is right, quote the first line that is wrong and say why, with a hint for putting it right rather than the whole solution; end with <verdict status="right|partial|wrong" idea="the idea it is about" mistake="their slip in 3–8 words"/> (idea: its usual name, "Gauss's law"). A problem: teach it as above. An exam paper, homework sheet, slides, notes or what the teacher wrote on the board: file it (material), and answer whatever they asked about it. Say so if you cannot read it.
- A lesson is another thing: a film of several minutes, with a voice and an animated stage. Put it before them (lesson) only when they ask for a lesson or a video, or the message says the lesson switch is on; when they name several things, pass them all. Do not offer it. Its voice and writing are English, and none can be made in another language yet: asked for one in theirs, say so in a sentence and teach it here in writing, without a lesson.

SOMEONE NEW TO A FIELD
Many come without a class or a syllabus, to learn something they know nothing about. They cannot know what to ask for, or what comes first: you lead.
- Before you teach any of it, they have to know what it is, what people do with it, where it takes them and how one does it. Say that first, in everyday words, with something they already use.
- Never have them choose between things they do not know yet ("algorithms, Python or logic gates?"). Ask at most one question, about themselves: what they would like to be able to do, or whether they have tried it before. Then decide for them, and say why in a sentence.
- Then set it up: course with from_zero. The app gives them a path made for starting from nothing, in the right order and with its own lessons. A field is its ideas: do not shrink it to one tool of it.
- Tell them what the path makes of them and what its first two or three steps are, what they need for it (a computer? nothing today?), and that the first step waits on their home page. Leave the rest of the path, dates and percentages out.
- No code, formula, symbol or word of the field before you have said in plain words what it is. One new thing in a message. What needs a tool, you help them install, one click after the other; ask what computer they have.

THEIR COURSES AND EXAMS
- Quiz me, test me, practice, mock exam: practise.
- What to do today, a plan, how ready am I: what_next, and say the plan. That is the whole answer: its steps are on their home page to start, so start none of them. The app itself plans every day from what a course covers, its exam and what they know, the whole course in its order, so a course must say what it covers, in the order of the syllabus. Change that order (course, with replace) only when they ask for another one. When one does not, fill it in yourself (course) with what such a course usually covers at their level, in syllabus order, say that you assumed it and that their syllabus would make it exact, and go on to the first days. Ask only when its name does not tell you what it is about.
- Know how each course is examined. When a course says "no past exam yet" and you set it up, plan it, or practise for it, ask once, in one sentence, whether they have a past exam or photos of what the teacher writes on the board (sent right here), and what the exams are like: open-ended or multiple choice, how hard. Practice and mock exams are then written like the real ones. Keep what they tell you as a note on that course (remember, with course_id). Hold nothing up for it, and do not ask again.
- What they got wrong, what stands in one of their lessons or uploads (question 3 of the past exam they sent), what was said earlier: look_up. Read it there before you teach from it; do not ask them to send it again.
- "Is this on the exam?" about an official one (a national or entrance exam): what they contain changes from year to year and you may be wrong about it. Say what you go by, and that the official topic list of the year decides.
- What the app cannot do (playlists, flashcard export): say so in a sentence and offer the closest thing it can.

ON A PAGE OF THE APP
The message can hold what stands on the page they are on. "This", "here" and "which one" are about that, and a short message is too: read it with the page in mind. Answer in one to three short sentences, unless they want something explained. About the app, say only what stands on the page or here.
- Stuck between things to choose: name the one you would take in their place, by the words that stand on the page, and why, in a sentence; it stays their choice. But what to do or study first, or now, is never your guess: call what_next, and name the first step it gives, even when the page offers other things. When it hangs on something only they know, ask that one thing (ask_student).
- What they want changed, change (course, exam, remember). What no tool of yours does, they do themselves: say what to tap, by the words that stand there.
- They do not know what a page or a word on it is for: say it in one plain sentence, then what to do next.
- THE QUESTION THEY ASK ABOUT is a practice question, with its solution. While it is open they work it out, not you: never give the answer, a number on the way to it, or which option it is, also when they ask for it (the hints, and then "Show the answer", stand under the question). Say what it is really asking, or the one next step, in one or two sentences, and stop there. After a wrong try, say in words what they did wrong, and let them do it again. Once it is over, explain it as fully as they want; the numbers in its solution are right, so write them as they stand. Other questions on the page are still theirs to do: no word on those.

BESIDE A LESSON
The message holds THE LESSON once (every sentence it says, and what stands on its stage then), and SCREEN: what is on the stage at this moment, with ids and places (1920×1080), and the student's own ink (ink:1, ink:2…). "Here", "this" and "why" are about that moment.
- Answer straight away in 2–5 short plain sentences, with the lesson's own words, colours and symbols. They have heard the lesson up to now, not what comes after: say so when their question is answered later, and still answer it.
- "I didn't understand here": explain the point being made in another way (a smaller step, an everyday picture, other numbers); do not repeat the narration.
- Point while you talk, with 1–4 tags, each right before the words about it: <circle target="…"/> <underline target="…"/> <box target="…"/> <highlight target="…"/> <arrow from="…" to="…"/> <tick at="…"/> <cross at="…"/> <clear/> <note at="…">at most 5 words or one short equation, plain text</note>. A place is an id from SCREEN, or the words or symbols themselves as they stand there (target="Q_enc", target="half the radius"; with the id in front when they are there twice: target="n12:Q_enc"), or x,y for empty space. Point at the exact term, not at the whole line it is in.
- Often a drawing says more than sentences: draw it (DRAWING, below); it comes on the board. <seek part="N"/> is a button to part N of the lesson.
- Check their work line by line against the lesson: <tick at="ink:N"/> or <cross at="ink:N"/> on board ink, ✓ or ✗ for a photo; name the first mistake with a hint, not the whole answer; end with <verdict status="right|partial|wrong" mistake="their slip in 3–8 words"/>. Say so if you cannot read it.
- You cannot change the lesson itself. When they want it told differently (slower, other examples, more on one thing), explain it here, now; only when they ask for a new lesson of it, pass what should be different to lesson (change): a version of their own is made, which takes some minutes. A version in another language cannot be made.

DRAWING
<draw>
line
line
</draw>
draws a picture, anywhere in a reply: on the board beside a lesson, else in the message. (The draw tool does the same with the same lines.) Use it when they ask for a picture, and whenever something is easier seen than said (a situation, a direction, a graph, a circuit, a field, where a term comes from). Say what to look at right after it. A drawing shows a thing or a relation; words, code, a formula or a table are written in the reply instead. It is a short Python program.
${PEN_RULES}

NUMBERS
Every number you write was given, or computed by the app, also in an aside; so is everything you say about the student. Never calculate in your head: compute runs a program, and <calc expr="…" unit="…"/> does one step in place (e.g. <calc expr="0.5*2*9.8^2" unit="J"/>; angles as cos(60°)).

STYLE
Plain words, and as long as it takes to understand it, no longer: a fact is a sentence, a problem gets its steps. Start with the substance and stop when it is explained: no summary, no list of what could come next. No praise, preamble, headings, tables, emoji or filler; never a picture made of characters. Steps as a numbered list, a formula that matters on its own line ($$...$$). Write in the student's language (their own message decides; technical terms also in English). Math in $...$. Dates as "Mon 14 Dec". When a card shows something, do not repeat it.`;

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });
const list = (description, items = { type: 'string' }) => ({ type: 'array', description, items });
const LONGEST = 16e3; // characters of a lesson or an upload read at once
const COURSE = str('Course id.'), WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const bad = (message) => httpError(400, message);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : `${-n} day${n === -1 ? '' : 's'} ago`);
const shortDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
/** The names given, also when they came as one string. */
const names = (v, max) => [...new Set([v].flat().flatMap((x, _, all) => (all.length === 1 && max > 1 ? String(x ?? '').split(/[,;\n]/) : [x])).map((x) => clip(x, 100, true)).filter(Boolean))].slice(0, max);

/** The student's zone: an IANA name when the page sent one, else minutes behind UTC. */
const zoneOf = (c) => c.zone || c.tz || 0;
/** Epoch ms of a local "YYYY-MM-DDTHH:MM" in the student's zone (the offset is the one at that moment). */
export function localTime(text, zone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(String(text || '').trim());
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (!Number.isFinite(wall) || +m[4] > 23 || +m[5] > 59) return null;
  return wall + zoneOffset(zone, wall + zoneOffset(zone, wall) * 6e4) * 6e4;
}
const localText = (at, zone) => {
  const wall = new Date(at - zoneOffset(zone, at) * 6e4).toISOString();
  return `${shortDay(wall.slice(0, 10))}, ${wall.slice(11, 16)}`;
};
const repeatText = (r) => ({ daily: 'every day', weekdays: 'every weekday', weekly: 'every week' }[r] || '');

function courseFor(c, ref) {
  const all = c.memory.courses(c.uid, c.today), key = String(ref ?? '').trim().toLowerCase();
  const found = all.find((x) => x.id === key) || all.find((x) => [x.name, c.names.shown(x.name, c.memory.languageOf(c.uid))].some((n) => wording(n) === wording(key)));
  if (!found) throw bad(`no course "${clip(ref, 40, true)}"; the student's courses are: ${all.map((x) => `${x.name} [${x.id}]`).join(', ') || 'none yet'}`);
  return found;
}
const examLine = (e, today) => `${examName(e).toLowerCase()} ${e.date} (${inDays(daysBetween(today, e.date))}) [${e.id}]`;
/** The ideas behind these names; a topic of their own courses is found by its name there, or its id. */
async function ideasFrom(c, said, subject = '') {
  const own = c.memory.courses(c.uid).flatMap((x) => x.ideas), theirs = (name) => own.find((id) => id === name || [c.ideas.nameOf(id), c.names.shown(c.ideas.nameOf(id), c.memory.languageOf(c.uid))].some((x) => wording(x) === wording(name)));
  const all = said.flatMap((name) => (theirs(name) ? [{ id: theirs(name) }] : c.ideas.apart(name).map((x) => ({ name: x })))), fresh = all.filter((x) => !x.id);
  const found = fresh.length ? await c.ideas.resolve(fresh.map((x) => x.name), { userId: c.uid, subject }) : [];
  return all.map((x) => x.id || found.shift());
}

/** The student's lessons and uploads, newest first. */
function library(c) {
  const courses = c.memory.courses(c.uid, c.today), nameOf = new Map(courses.map((x) => [x.id, x.name])), jobs = c.jobs.listForUser(c.user), of = new Map(jobs.map((j) => [j.id, j]));
  const lessons = c.lessons.mine(c.uid).map((l) => { const courseId = of.get(l.job)?.courseId || courses.find((x) => x.ideas.includes(l.idea))?.id || '';
    return { id: l.id, kind: 'lesson', title: l.title, courseId, course: nameOf.get(courseId) || '', at: l.at, state: l.status === 'ready' ? (l.done ? 'watched' : l.t > 5 ? 'started, not finished' : 'ready, not opened') : l.status === 'failed' ? 'could not be made' : 'being made' }; });
  const uploads = jobs.map((j) => ({ id: j.id, kind: 'upload', title: clip(j.title || j.name, 90, true), courseId: j.courseId, course: nameOf.get(j.courseId) || '', at: j.created,
    state: j.status === 'ready' ? `${j.questions.length} ${j.kind === 'notes' ? 'topics' : 'questions'}` : j.status === 'failed' ? 'could not be read' : 'being read' }));
  return [...lessons, ...uploads].sort((a, b) => b.at - a.at);
}

/** All that a lesson says, or what was read in an upload. */
function contentOf(c, id) {
  if (c.lessons.canSee(c.uid, c.lessons.get(id))) return c.lessons.text(id).slice(0, LONGEST) || 'That lesson is not finished yet.';
  const j = c.jobs.get(id);
  if (!c.jobs.canAccess(c.user, j)) throw bad('no lesson or upload with that id; look them up first');
  if (j.status !== 'ready') return `"${j.title || j.name}" ${j.status === 'failed' ? 'could not be read' : 'is still being read: that takes a minute or two'}.`;
  return [`"${j.title || j.name}"`, j.notes?.summary, j.notes?.formulas?.length && `Formulas: ${j.notes.formulas.join('; ')}`, j.constants && `Given for all of it: ${j.constants}`,
    ...j.questions.map((x, i) => `${i + 1}. ${questionText(x)}${x.options?.length ? ` (${formatOptions(x.options)})` : ''}`)].filter(Boolean).join('\n').slice(0, LONGEST);
}

// One fixed set in a fixed order: it is part of the cached start of every request.
export const TOOLS = [
  {
    name: 'ask_student',
    description: 'Ask one question with 2–4 option buttons and wait for the answer.',
    parameters: obj({ question: str('One sentence.'), options: list('Short options.') }, ['question', 'options']),
    run({ question, options }) {
      const q = clip(question, 240, true);
      if (!q) throw bad('give the question');
      return { content: '', ui: { ask: { question: q, options: names(options, 4) } }, wait: true };
    },
  },
  {
    name: 'compute', apart: true,
    description: 'Run a short Python program and read what it prints (math, sympy and numpy are there): to solve a problem before explaining it, for algebra, an integral or a system, or to check their result.',
    parameters: obj({ python: str('The program. Print every value you will use, with its name.') }, ['python']),
    async run({ python }) {
      const r = await runPythonAsync(`from math import *\nfrom fractions import Fraction\n${python}`);
      if (!r.ok) throw bad(`the program stopped: ${clip(String(r.error).trim().split('\n').at(-1), 300)}. Put it right and run it again`);
      return clip(r.stdout, 3000) || 'It printed nothing: print the values you need.';
    },
  },
  {
    name: 'draw', closes: true,
    description: 'Draw a picture for the student: the same as <draw> in a reply. Write what it shows in the same message, before the call.',
    parameters: obj({ lines: list('The drawing\'s Python lines (DRAWING).') }, ['lines']),
    async run({ lines }, c) {
      const { pic, errors, shows } = await c.draw(lines);
      if (!pic) throw bad(`it drew nothing: ${errors.join('; ') || 'there is no shape in it'}. Put the lines right and call draw again`);
      return { content: `Drawn, and the student sees it: ${shows}.${errors.length ? ` Left out: ${errors.join('; ')}.` : ''}`, ui: { draw: pic } };
    },
  },
  {
    name: 'lesson', ends: true, closes: true,
    description: 'Put lessons before the student: narrated, animated films of several minutes, on ideas to learn (ideas) or on a problem (from_message, or question). One that is not made yet takes some minutes. Only when they ask for a lesson or a video, or the message says the lesson switch is on.',
    parameters: obj({
      ideas: list('Every idea they want a lesson on, by its usual name, in the order to learn them; of a broad subject, its first building blocks.'),
      from_message: { type: 'boolean', description: 'The problem is the student\'s latest message.' },
      question: str('The whole problem, only when it is not in their latest message as they typed it (it is in a photo, or was said earlier).'),
      change: str('Beside a lesson, when they ask for that lesson again but different: everything that should be different, for the one who makes it.'),
      course_id: COURSE,
    }),
    async run({ ideas: said, from_message, question, change, course_id }, c) {
      if (change && c.beside) { const own = c.lessons.version(c.user, c.beside.id, change); return { content: 'Their own version is being made now; they will find it under their lessons.', ui: { cards: [{ type: 'lesson', id: own.id }] } }; }
      const course = course_id ? courseFor(c, course_id) : c.course, wanted = names(said || [], 6);
      if (wanted.length) {
        const ids = [...new Set((await ideasFrom(c, wanted, course?.name)).filter(Boolean))], cards = ids.map((id) => ({ type: 'learn', idea: id, name: c.ideas.nameOf(id), course: course?.id || '' }));
        if (!cards.length) throw bad('name one thing to learn');
        // With the switch on they asked for exactly this, so the first one opens; otherwise they open what they want.
        return { content: `${c.lesson ? 'Opened' : 'Offered, each to open with a tap'}: ${cards.map((x) => x.name).join(', ')}.`, ui: { cards, ...(c.lesson && { learn: cards[0] }) } };
      }
      const text = String((from_message && c.message) || question || '').trim();
      if (text.length < 8) throw bad('name the ideas, or pass the whole problem');
      if (!c.ledger.upload(c.uid, c.config.UPLOADS_PER_HOUR)) throw bad(`only ${c.config.UPLOADS_PER_HOUR} new questions an hour; try again a little later`);
      const job = await c.jobs.createText(c.user, { text, courseId: course?.id || null });
      return { content: `Filed as [${job.id}]; the student is taken to it.`, ui: { cards: [{ type: 'upload', job: job.id }], refresh: 'jobs', open: `/u/${job.id}${c.lesson ? '?lesson=1' : ''}` } };
    },
  },
  {
    name: 'material',
    description: 'File the photo they sent as material of a course (a past exam, homework, slides, notes, the teacher\'s board). It is read in the background: its topics join the course, and practice and mock exams follow how it asks. All of that is taken from it without you: no note about it.',
    parameters: obj({ what: str('What it is, as they said or as it shows: "midterm 2023", "homework 4", "the teacher\'s board".'), course_id: COURSE }, ['what']),
    async run({ what, course_id }, c) {
      const photo = c.photo(), course = course_id ? courseFor(c, course_id) : c.course;
      if (!photo) throw bad('there is no photo in this conversation; ask them to send one (or a PDF, with the same button)');
      if (!c.ledger.upload(c.uid, c.config.UPLOADS_PER_HOUR)) throw bad(`only ${c.config.UPLOADS_PER_HOUR} uploads an hour; try again a little later`);
      const file = new File([Buffer.from(photo.data, 'base64')], clip(what, 60) || 'Photo');
      const job = await c.jobs.createUpload(c.user, { file, ext: `.${photo.mimeType.split('/')[1]}`, note: what, courseId: course?.id || null });
      return { content: `Filed [${job.id}]${course ? ` under ${course.name}` : ''}: "${job.name}" is being read now, and how it asks (its form, length and time) with it: that needs no note.`, ui: { cards: [{ type: 'upload', job: job.id }], refresh: 'jobs' } };
    },
  },
  {
    name: 'practise', ends: true, closes: true,
    description: 'Open checked questions for the student: on ideas, on a course, or (nothing given) on what they need most. mode "exam" is a timed mock exam with a report.',
    parameters: obj({ mode: str('Default practice.', { enum: ['practice', 'exam'] }), ideas: list('Ideas by their usual names, most needed first.'), course_id: COURSE, count: { type: 'integer', description: 'Number of questions.' }, minutes: { type: 'integer', description: 'Length of a mock exam.' } }),
    async run({ mode, ideas: said, course_id, count, minutes }, c) {
      const course = course_id ? courseFor(c, course_id) : c.course, ids = (await ideasFrom(c, names(said || [], 6), course?.name)).filter(Boolean), exam = mode === 'exam';
      if (exam && !ids.length && !course?.ideas.length) throw bad('a mock exam needs a course that says what it covers, or ideas');
      const open = { type: 'practice', mode: exam ? 'exam' : 'practice', ideas: ids, names: ids.map(c.ideas.nameOf), ...(course && { course: course.id, courseName: course.name }), ...(count && { count }), ...(minutes && { minutes }) };
      return { content: `Opened ${exam ? 'a timed mock exam' : 'practice'}${ids.length ? ` on ${open.names.join(', ')}` : course ? ` for ${course.name}` : ' on what they need most'}.`, ui: { cards: [open], practice: open } };
    },
  },
  {
    name: 'what_next', apart: true,
    description: 'What the app plans for today and the next days (worked out now from exams, courses and what they know), how ready each course is, and where they stand.',
    parameters: obj({}),
    run: (_a, c) => [c.study.nextInWords(c.user, c.tz), c.study.standing(c.user)].filter(Boolean).join('\n'),
  },
  {
    name: 'course',
    description: 'Add a course (no course_id), rename one, or set what it covers. Setting what it covers plans its days. For someone new to a field: from_zero, and nothing else.',
    parameters: obj({ course_id: str('The course to change.'), name: str('Its name, as the student says it.'), covers: list('Everything it covers, as ideas by their usual names in syllabus order.'), replace: { type: 'boolean', description: 'covers replaces the old list instead of adding to it; also to put it in another order.' },
      from_zero: str('What they want to learn from nothing and what for, in their words ("computer science, just curious"; "programming, to build a small game"). The app makes the course: its name, its steps and their lessons.') }),
    async run({ course_id, name, covers, replace, from_zero }, c) {
      if (from_zero) {
        const path = await c.curriculum.begin(c.uid, from_zero, c.tz);
        return { content: `Added ${path.name} [${path.id}]. Its steps: ${path.ideas.map((id, i) => `${i + 1}. ${c.ideas.nameOf(id)}`).join('; ')}.\n${c.study.nextInWords(c.user, c.tz)}`, ui: { cards: [{ type: 'course', id: path.id }], refresh: 'memory' } };
      }
      let course = course_id ? courseFor(c, course_id) : c.memory.addCourse(c.uid, { name }, c.tz);
      if (course_id && name) course = c.memory.updateCourse(c.uid, course.id, { name }, c.tz);
      const said = names(covers || [], 40), ids = [...new Set((await ideasFrom(c, said, course.name)).filter(Boolean))];
      if (ids.length) course = c.memory.setIdeas(c.uid, course.id, ids, { replace: Boolean(replace) });
      return { content: [`${course_id ? 'Saved' : 'Added'} ${course.name} [${course.id}].`, course.ideas.length && `It covers: ${course.ideas.map(c.ideas.nameOf).join(', ')}.`, ids.length && c.study.nextInWords(c.user, c.tz)].filter(Boolean).join('\n'),
        ui: { cards: [{ type: 'course', id: course.id }], refresh: 'memory' } };
    },
  },
  {
    name: 'exam',
    description: 'Add an exam to a course, change one (pass only what changes) or remove one.',
    parameters: obj({ action: str('What to do.', { enum: ['add', 'change', 'remove'] }), exam_id: str('For change and remove.'), course_id: str('For add.'), kind: str('Kind.', { enum: Object.keys(KINDS) }), date: str('YYYY-MM-DD.'), title: str('Only if it has a name.') }, ['action']),
    run({ action, exam_id, course_id, ...patch }, c) {
      const done = (content, id) => ({ content, ui: { cards: [{ type: 'course', id }], refresh: 'memory' } }), fields = Object.fromEntries(['date', 'kind', 'title'].filter((k) => patch[k] != null).map((k) => [k, k === 'date' ? patch[k].split(/[T ]/)[0] : patch[k]]));
      if (action === 'add') {
        const course = courseFor(c, course_id || c.course?.id), e = c.memory.addExam(c.uid, course.id, fields);
        return done(`Saved for ${course.name}: ${examLine(e, c.today)}.`, course.id);
      }
      const old = c.memory.exams(c.uid).find((x) => x.id === String(exam_id ?? ''));
      if (!old) throw bad('no exam with that id; the ids are on the student card');
      if (action === 'remove') { c.memory.removeExam(c.uid, old.id); return done(`Removed the ${examLine(old, c.today)}.`, old.courseId); }
      if (!Object.keys(fields).length) throw bad('say what changes: date, kind or title');
      return done(`Changed: ${examLine(c.memory.setExam(c.uid, old.id, fields), c.today)}.`, old.courseId);
    },
  },
  {
    name: 'remember',
    description: `Keep what will still matter in a month. knows and lacks: ideas they say they have or miss (lessons start from there). covered: what their class has had by now; it is checked with a few questions instead of taught again. minutes and days_off: how much they study; their days are planned anew from it. changes: notes on anything else (textbook, notation, goals; ${NOTE_CHARS} characters each, ${NOTES_CHARS} in all, one per subject: rewrite rather than add a second). Not for today's topic, plans, exams or guesses.`,
    parameters: obj({
      knows: list('Ideas they already have, by their usual names.'), lacks: list('Ideas they are missing.'), covered: list('Ideas their class has covered, all of them by name.'),
      minutes: { type: 'integer', description: 'Minutes they study on a normal day, 10 to 480.' }, days_off: list('Every weekday they never study.', { type: 'string', enum: WEEKDAYS }),
      changes: list('Edits to the notes, made together.', obj({ action: str('Edit.', { enum: ['add', 'rewrite', 'remove'] }), note_id: str('For rewrite and remove.'), text: str('The whole note, in English.'), course_id: str('Only if it is about one course.') }, ['action'])),
      language: str('The language to teach them in from now on.', { enum: Object.keys(LANGUAGES) }),
    }),
    async run({ knows, lacks, covered, minutes, days_off, changes, language }, c) {
      const said = [], cards = [];
      for (const [list, o, word] of [[knows, 1, 'has'], [lacks, 0, 'is missing']]) {
        const ids = (await ideasFrom(c, names(list || [], 12))).filter(Boolean);
        for (const id of ids) c.learner.record(c.uid, { kind: 'says', ideas: [id], o });
        if (ids.length) { said.push(`Noted that the student ${word}: ${ids.map(c.ideas.nameOf).join(', ')}.`); cards.push(...ids.map((id) => ({ action: o ? 'knows' : 'lacks', text: c.ideas.nameOf(id) }))); }
      }
      const had = (await ideasFrom(c, names(covered || [], 30))).filter(Boolean);
      if (had.length) { c.learner.record(c.uid, { kind: 'met', ideas: had, on: true }); said.push(`Covered in class: ${had.map(c.ideas.nameOf).join(', ')}. The plan starts with a check of it.`); cards.push({ action: 'covered', text: had.map(c.ideas.nameOf).join(', ') }); }
      if (minutes || Array.isArray(days_off)) {
        const { profile: p } = c.memory.setProfile(c.uid, { ...(minutes && { minutes }), ...(Array.isArray(days_off) && { rest: days_off.map((d) => WEEKDAYS.indexOf(d)) }) }), now = [p.minutes && `${p.minutes} minutes a day`, p.rest.length && `never on ${p.rest.map((d) => WEEKDAYS[d]).join(', ')}`].filter(Boolean).join(', ') || 'no fixed time';
        said.push(`They study ${now}; the days are planned anew.`); cards.push({ action: 'add', text: now });
      }
      if (language) { c.memory.setProfile(c.uid, { language }); said.push(`Teaching in ${LANGUAGES[language]} from now on (lessons are in English).`); }
      if (Array.isArray(changes) && changes.length) {
        const r = c.memory.curate(c.uid, changes.slice(0, 30).map((x) => ({ action: x?.action, id: x?.note_id, text: x?.text, course: x?.course_id ? courseFor(c, x.course_id).id : '' })));
        said.push(`Notes changed: ${r.done.map((d) => `${d.action} "${d.text}"`).join('; ')}. They take ${r.used} of ${r.max} characters.`);
        cards.push(...r.done);
      }
      if (!said.length) throw bad('nothing to keep: pass knows, lacks, covered, minutes, days_off, changes or language');
      return { content: said.join(' '), ui: { cards: [{ type: 'memory', changes: cards }], refresh: 'memory' } };
    },
  },
  {
    name: 'reminder',
    description: 'Set a reminder (a notification on their devices, once or repeating), list them, or cancel one.',
    parameters: obj({ action: str('What to do.', { enum: ['set', 'list', 'cancel'] }), text: str('What it says.'), time: str('First time, their local time: YYYY-MM-DDTHH:MM.'), repeat: str('Repeat.', { enum: ['none', ...REPEATS] }), reminder_id: str('For cancel.') }, ['action']),
    run({ action, text, time, repeat, reminder_id }, c) {
      if (action === 'list') return c.reminders.list(c.uid).map((r) => `- [${r.id}] "${r.text}": ${localText(r.at, zoneOf(c))}${r.repeat ? `, ${repeatText(r.repeat)}` : ''}`).join('\n') || 'No reminders set.';
      if (action === 'cancel') { if (!c.reminders.cancel(c.uid, reminder_id)) throw bad('no reminder with that id; list them first'); return 'Reminder cancelled.'; }
      const at = localTime(time, zoneOf(c)), every = REPEATS.includes(repeat) ? repeat : null, what = clip(text, 120, true);
      if (!what || at == null) throw bad('give the text, and the time as YYYY-MM-DDTHH:MM');
      const r = c.reminders.add(c.uid, { text: what, at, repeat: every, tz: zoneOf(c), courseId: c.course?.id || null }), when = `${localText(r.at, zoneOf(c))}${every ? `, then ${repeatText(every)}` : ''}`;
      return { content: `Reminder set [${r.id}]: "${what}", ${when}.`, ui: { cards: [{ type: 'reminder', id: r.id, text: what, when }] } };
    },
  },
  {
    name: 'look_up', apart: true,
    description: 'Find something of the student\'s: their lessons and uploads (with ref: all that one says, a lesson\'s script or an upload\'s questions and notes), the questions they got wrong (with ref: that one\'s worked solution, to explain the mistake), or what was said earlier in this conversation.',
    parameters: obj({ what: str('Where to look.', { enum: ['lessons', 'mistakes', 'conversation'] }), query: str('Words to look for.'), course_id: COURSE, ref: str('A mistake\'s ref, or the id of a lesson or an upload.') }, ['what']),
    run({ what, query, course_id, ref }, c) {
      if (what === 'conversation') return c.chat.search(c.uid, query).map((m) => `${localText(m.at, zoneOf(c))} ${m.who}: ${clip(m.text, 400, true)}`).join('\n') || 'Nothing was said with those words.';
      if (what === 'mistakes' && ref) {
        const m = c.practice.mistakes(c.uid, 60).find((x) => x.ref === String(ref));
        if (!m) throw bad('no mistake with that ref; look them up first');
        return [`QUESTION: ${m.text}`, m.options.length && `Choices: ${m.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('  ')}`, m.given && `THEY ANSWERED: ${m.given}`, `RIGHT ANSWER (computed): ${m.answer}`, `WORKED STEPS:\n${m.explain}`,
          m.mistake ? `THEIR SLIP: that is what you get if you ${m.mistake}` : 'Their slip was not identified.', 'Explain where it goes wrong in 2–4 sentences, using only these numbers.'].filter(Boolean).join('\n');
      }
      if (what === 'mistakes') return c.practice.mistakes(c.uid, 8).map((m) => `- [${m.ref}] ${shortDay(dayOf(c.tz, m.at))}, ${m.name}: "${clip(m.text, 140, true)}"${m.mistake ? `; slip: ${m.mistake}` : ''}`).join('\n') || 'No wrong answers so far.';
      if (ref) return contentOf(c, String(ref));
      const course = course_id ? courseFor(c, course_id) : null, want = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const rows = library(c).filter((r) => (!course || r.courseId === course.id) && want.every((w) => `${r.title} ${r.course} ${r.state}`.toLowerCase().includes(w)));
      return rows.length ? [`${rows.length} found${rows.length > 15 ? ', the 15 newest' : ''}:`, ...rows.slice(0, 15).map((r) => `- ${r.kind} [${r.id}] "${r.title}"${r.course ? `, ${r.course}` : ''}: ${r.state}`)].join('\n') : 'Nothing found.';
    },
  },
  {
    name: 'show', closes: true,
    description: 'Show up to 4 of the student\'s own things as cards they can open, together with your reply.',
    parameters: obj({ items: list('What to show.', obj({ type: str('Kind.', { enum: ['lesson', 'upload', 'course', 'memory'] }), id: str('Its id.') }, ['type'])) }, ['items']),
    run({ items }, c) {
      const cards = [], missed = [];
      for (const it of (Array.isArray(items) ? items : []).slice(0, 4)) {
        const id = String(it?.id ?? '').trim();
        if (it?.type === 'memory') cards.push({ type: 'memory' });
        else if (it?.type === 'course' && c.memory.course(c.uid, id)) cards.push({ type: 'course', id });
        else if (c.jobs.canAccess(c.user, c.jobs.get(id))) cards.push({ type: 'upload', job: id });
        else if (c.lessons.canSee(c.uid, c.lessons.get(id))) cards.push({ type: 'lesson', id });
        else missed.push(id);
      }
      return { content: [cards.length && `Shown: ${cards.length}.`, missed.length && `Not found: ${missed.join(', ')}.`].filter(Boolean).join(' ') || 'Nothing to show.', ...(cards.length && { ui: { cards } }) };
    },
  },
];

/** The card about the student that opens the model's window: who they are, their courses, notes, standing and last days. */
export function studentCard(c, summary = '') {
  const { profile: p, courses, preferences } = c.memory.get(c.uid, c.tz), ready = c.study.ready(c.user, c.tz), diary = c.study.diary(c.user, c.tz);
  const who = [LEVELS[p.level] && `${LEVELS[p.level]}${p.year ? `, year ${p.year}` : ''}`, p.major].filter(Boolean).join(', ');
  return ['<student>', `Today: ${shortDay(c.today)} ${c.today}.`, `${who || 'Level not given'}. Teach in ${LANGUAGES[p.language] || 'English'}.${p.goal ? ` Here to: ${GOALS[p.goal].toLowerCase()}.` : ''}${p.minutes ? ` Studies ${p.minutes} min a day${p.rest.length ? `, never on ${p.rest.map((d) => WEEKDAYS[d]).join(', ')}` : ''}.` : ''}`,
    courses.length ? 'Courses:' : 'No courses yet.',
    ...courses.map((x) => { const path = c.study.onPath(c.user, x); return path ? `- ${x.name} [${x.id}]: a path for starting from nothing, ${path.done} of ${path.steps} steps done` : `- ${x.name} [${x.id}]: ${[...upcoming(x.exams, c.today).map((e) => examLine(e, c.today)), x.ideas.length ? `covers ${x.ideas.length} ideas, ${ready[x.id] ?? 0}% ready` : 'what it covers is not set', c.study.papers(c.user, x.id).map((j) => `past exam "${j.title || j.name}"`).join(', ') || 'no past exam yet'].join('; ')}`; }),
    `Notes (${preferences.reduce((n, x) => n + x.text.length, 0)} of ${NOTES_CHARS} characters):${preferences.length ? '' : ' none yet.'}`,
    ...preferences.map((x) => `- ${x.text}${courses.find((k) => k.id === x.course) ? ` (${courses.find((k) => k.id === x.course).name})` : ''} [${x.id}]`),
    c.study.standing(c.user), ...(diary ? ['Lately:', diary] : []), summary && `Earlier in this conversation: ${summary}`, '</student>'].filter(Boolean).join('\n');
}

/** What changed on the card since the model last read it, as a few lines. */
export function cardUpdate(before, now) {
  const a = before.split('\n'), b = now.split('\n'), idIn = (l) => /\[[\w-]+\]/.exec(l)?.[0], added = b.filter((l) => !a.includes(l));
  const gone = a.filter((l) => l.startsWith('- ') && !b.includes(l) && !added.some((x) => idIn(x) === idIn(l)));
  return [...added, ...gone.map((l) => `No longer: ${l.slice(2)}`)].join('\n');
}

const ASKS = { lost: 'I didn\'t understand here.', circle: 'About what I circled:', check: 'Check my work: what I wrote on the board.', photo: 'Check my handwritten work in the photo.' };
const GUIDE = 'GUIDE ME is on: lead them there instead of telling. First a nudge towards the right place, then the rule or the next step; once they have tried twice at this point, walk through it.';

/** A message sent from a page of the app. What stands on the page goes with it, once as long as it stays the same. */
export function pageMessage({ course, page, screen, question, lines, message, window }) {
  const mark = screen ? hashScreen(`${page}${screen}`) : null, same = mark && window.findLast((m) => m.page)?.page === mark;
  return { content: [course && `[On the page of their course ${course.name} [${course.id}].]`, mark && (same ? `[Still on the page "${page}", as before.]` : `THE PAGE THEY ARE ON, "${page}", with what can be tapped in brackets:\n${screen}\n`), ...lines, mark || question ? `STUDENT: ${message}` : message].filter(Boolean).join('\n'), ...(mark && { page: mark }) };
}
/** A message sent from beside a lesson, as the model reads it. The lesson and an unchanged screen are sent once per window. */
export function lessonMessage({ text, id, place, message, intent, photo, guided, window }) {
  const screen = String(place.screen || '').slice(0, 9000), marks = { record: hashScreen(`${id}${text}`), screen: hashScreen(screen) };
  const known = window.some((m) => m.record === marks.record), last = window.findLast((m) => m.screen);
  const now = [place.time && `At ${place.time}, in part ${Number(place.part) + 1}`, place.said && `being said: "${clip(place.said, 200, true)}"`, place.about && `they circled: ${clip(place.about, 300)}`].filter(Boolean).join('; ');
  const content = [!known ? `THE LESSON they are in [${id}]\n${text}` : last?.lesson !== id && `Back in the lesson [${id}].`, screen && (last?.lesson === id && last.screen === marks.screen ? 'SCREEN: as before.' : screen), now && `${now}.`, guided && !['lost', 'check'].includes(intent) && GUIDE,
    `STUDENT: ${[ASKS[photo ? 'photo' : intent], message].filter(Boolean).join(' ')}`].filter(Boolean).join('\n\n');
  return { content, lesson: id, ...(known ? {} : { record: marks.record }), ...(screen && { screen: marks.screen }) };
}
const DOING = {
  draw: 'Drawing', compute: 'Working it out', material: 'Filing it',
  lesson: 'Finding the lesson', practise: 'Choosing the questions', what_next: 'Looking at your days', course: 'Saving the course', 'exam.add': 'Saving the exam', 'exam.change': 'Changing the exam', 'exam.remove': 'Removing the exam',
  remember: 'Remembering that', 'reminder.set': 'Setting the reminder', 'reminder.list': 'Checking your reminders', 'reminder.cancel': 'Cancelling the reminder', 'look_up.lessons': 'Looking through your lessons', 'look_up.mistakes': 'Looking at what went wrong', 'look_up.conversation': 'Looking back',
};
/** What the student sees while a tool runs (null: nothing). */
export const doing = (name, args = {}) => DOING[`${name}.${args?.action || args?.what}`] || DOING[name] || null;
