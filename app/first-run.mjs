// The tutor in the first run. A student writes whatever they like; it acts on the draft of their plan with tools, reads what that
// changed, and only then speaks, so what it says is what happened. The page gets the changes and does them (`tell` in onboarding.js).
import { runTurn } from '../engine/ai/agent.mjs';
import { httpError } from './http.mjs';
import { LANGUAGES } from './memory.mjs';
import { sentenceCase } from './names.mjs';
import { clip } from './sqlite.mjs';

const SYSTEM = `You are the tutor of a study app, meeting a new student. The app asks them one question at a time, with choices to tap, but they may write anything, in any language, about any of it. You are their private teacher from the first minute: understand what they mean, do it with your tools, and answer them.

HOW YOU WORK
- First act, then speak. Whatever their message tells you or wants, about the question on the screen or any other, goes through a tool: all of it, in one step when you can. Read what the tools say has changed, put it right if it is not what they meant, then end with reply. Never say you did something a tool result does not show.
- A question is not a choice. "Which ones should I pick?", "what should I learn to make games?": advise them (reply, with the choices in tap) and write nothing down; it is theirs once they say yes or tap it. What they say nothing about you leave alone; never guess.
- Where they stand in a course has two sides: what they have had (covered_up_to) and what of it they do not understand (not_understood). "We are at eigenvalues but I got lost at determinants" is covered up to eigenvalues, with determinants not understood. "I don't get determinants, can we start there" is determinants not understood, whatever is covered. What is not understood is taught first, before anything is checked.
- Names of courses, degrees, fields and exams: the standard English ones in sentence case, also when they wrote "comp sci" or "lineer cebir"; one of THEIR COURSES by its name there.

REPLY, in LANGUAGE
- They told you something: one short sentence of at most 15 words. It is written down before their eyes, so do not list it again: say what it means for their plan ("Two exams in three days. We begin with linear algebra."). No question: the app asks the next one itself.
- They ask something, whatever it is about: answer it now, in two or three short sentences, 45 words at most. What a topic is: what it does, with one tiny example of what someone who had it can do. What to choose: the one you would take in their place and why, from what you know about them. Never put a question off.
- They cannot say how far they are, or whether they had a topic: find out with them. Ask one small thing that only someone who had the topic can do in their head ("Could you find the determinant of a 2 by 2 matrix?"). Begin near the middle of the topics and go on from their answer: up when they can, down when they cannot. After two or three of those you know enough: progress, and say where you begin. Until then every reply ends in the next small question itself.
- tap: what they can tap in reply, two to four of at most four words, in LANGUAGE. To a question you asked, what they would say ("Yes", "I’ve seen it", "Never had it"). When you advised them, the choices you would take, each written exactly as ON THEIR SCREEN. When they told you something, none: the app goes on by itself.
- Plain and warm, to a friend: "sen" and "geldin" in Turkish, never "siz" or "geldiniz"; no praise, no exclamation mark, and never how many topics or days are left: you miscount; maths the way one says it, in plain characters: x², √2, "the matrix with rows 2, 1 and 1, 3". Courses and topics called as they are there.
- About the app you know only this: the answers make their study plan (which topics, in which order, how much a day), every one can be changed later, lessons are narrated in English and no other language, it is free to use, with a paid plan (Plus) for more of it, and once they are through they can ask their tutor anything.`;

const str = (description, extra = {}) => ({ type: 'string', description, ...extra }), many = (description, type = 'string') => ({ type: 'array', description, items: { type } }), obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });
const named = (v, n = 60) => sentenceCase(clip(v, n, true)), same = (a, b) => named(a, 80).toLowerCase() === named(b, 80).toLowerCase();
const courseIn = (c, name) => c.courses.find((x) => same(x.name, name) || same(x.shown, name)) || (() => { throw httpError(400, `there is no course "${name}"; theirs are ${c.courses.map((x) => x.name).join(', ') || 'none yet'}. Add it first (courses).`); })();
const stands = (x) => `${x.name}${x.exam ? `, exam ${x.exam}` : ', no exam'}. ${x.topics.length ? `Covered: ${x.topics.filter((t) => t.covered).map((t) => t.name).join(', ') || 'nothing yet'}. Not understood: ${x.topics.filter((t) => t.lost).map((t) => t.name).join(', ') || 'nothing said'}.` : 'Its topics are not known yet.'}`;

/** The tools, for the choices this student has. */
const toolsFor = ({ grades, tracks }) => [
  { name: 'answer', description: 'Write down answers to the app\'s questions, the one it is asking now or any other.',
    parameters: obj({ goal: str('"learn" something new out of interest, pass an "exam", "homework" help now, or be the best ("top").', { enum: ['learn', 'exam', 'homework', 'top'] }), school: str('"self": on their own, also for a university entrance exam.', { enum: ['high-school', 'university', 'self'] }),
      major: str('Their degree.'), year: { type: 'integer', description: 'Year of study, 1 to 4 (4 for any later one).' }, ...(grades.length && { grade: str('Their school year.', { enum: grades }) }), ...(tracks.length && { track: str('Their track at school.', { enum: tracks }) }),
      target: str('The exam they prepare for on their own.'), field: str('What they want to learn from zero.'), why: str('What for: to understand it, to make something, to study it later, for work.', { enum: ['understand', 'make', 'later', 'work'] }), minutes: { type: 'integer', description: 'Minutes they study on a normal day, 10 to 480.' } }),
    run(a, c) {
      for (const k of ['major', 'target', 'field']) if (a[k]) c.set[k] = named(a[k]);
      for (const k of ['goal', 'school', 'track', 'why']) if (a[k]) c.set[k] = a[k];
      for (const [k, from, to] of [['year', 1, 4], ['minutes', 10, 480]]) if (a[k] != null) { if (a[k] < from || a[k] > to) throw httpError(400, `${k} is ${from} to ${to}`); c.set[k] = Math.round(a[k]); }
      if (a.grade) c.set.grade = Number(a.grade);
      return `Written down: ${Object.entries(c.set).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing'}.`;
    } },
  { name: 'courses', description: 'Add courses to theirs, or take some out.', parameters: obj({ add: many('Names.'), remove: many('Names.') }),
    run({ add = [], remove = [] }, c) {
      for (const n of add.map((x) => named(x)).filter(Boolean).slice(0, 8)) if (!c.courses.some((x) => same(x.name, n) || same(x.shown, n))) { c.courses.push({ name: n, topics: [] }); c.add.push(n); }
      for (const n of remove) { const x = courseIn(c, n); if (x.before) throw httpError(400, `${x.name} was there before; they remove it on its own page`); c.courses = c.courses.filter((y) => y !== x); c.add = c.add.filter((y) => y !== x.name); c.remove.push(x.name); }
      return `Their courses: ${c.courses.map((x) => x.name).join(', ') || 'none'}.`;
    } },
  { name: 'exam', description: 'Set the day of a course\'s exam, worked out from TODAY, or say that it has none.', parameters: obj({ course: str('One of their courses.'), date: str('YYYY-MM-DD, or "none".') }, ['course', 'date']),
    run({ course, date }, c) {
      const x = courseIn(c, course), day = /^\d{4}-\d\d-\d\d$/.test(date) ? date : date === 'none' ? '' : null;
      if (day === null || (day && day < c.today)) throw httpError(400, `the date is YYYY-MM-DD, from ${c.today} on, or "none"`);
      x.exam = day; c.exams.set(x.name, day);
      return stands(x);
    } },
  { name: 'progress', description: 'Write down where they stand in a course. Only what they said, or what their answers to your questions showed.',
    parameters: obj({ course: str('One of their courses.'), covered_up_to: { type: 'integer', description: 'The number of the last topic they have had, in class or on their own; 0 when they have not begun, 99 for all of it. Leave it out when they said nothing new about that.' }, not_understood: many('Numbers of the topics they do not understand, whether they have had them or not.', 'integer'), understood: many('Numbers of topics noted as not understood that they do understand.', 'integer') }, ['course']),
    run({ course, covered_up_to: upto, not_understood: lost = [], understood = [] }, c) {
      const x = courseIn(c, course), n = x.topics.length, said = c.seen.get(x.name) || { course: x.name };
      if (!n) throw httpError(400, 'its topics are not known yet: they come right after the course is chosen, and the app asks about them then');
      if ([...lost, ...understood].some((i) => i < 1 || i > n)) throw httpError(400, `the topics are numbered 1 to ${n}`);
      if (upto != null) { x.topics.forEach((t, i) => { t.covered = i < upto; }); said.upto = upto; }
      for (const i of lost) x.topics[i - 1].lost = true;
      for (const i of understood) x.topics[i - 1].lost = false;
      said.lost = x.topics.flatMap((t, i) => (t.lost ? [i + 1] : []));
      c.seen.set(x.name, said);
      return `${stands(x)} The plan teaches what is not understood first, then checks the rest of what is covered with a few questions, then goes on with the topics after it.`;
    } },
  { name: 'leave_open', description: 'They want to leave the question on the screen: they do not want to say it, or will do it later. Not when they ask something, cannot choose ("no idea", "surprise me") or do not know how far they are: that you help them with.', parameters: obj({}),
    run(_, c) { c.skip = true; return 'The question stays open, and the app goes on.'; } },
  { name: 'reply', description: 'What you say to them. Ends your turn.', ends: true, parameters: obj({ say: str('Your words.'), tap: many('What they can tap in reply.') }, ['say']),
    run({ say, tap = [] }, c) { c.say = clip(say, 420, true); c.answers = tap.map((x) => clip(x, 60, true)).filter(Boolean).slice(0, 4); return 'Said.'; } },
];

/**
 * What a message of the student changes, and what the tutor says to it. `courses`: theirs as they stand, [{ name, shown, exam,
 * topics: [{ name, covered, lost }] }]. Returns { set, add, remove, exams, seen: [{ course, upto, lost }], skip, say, answers };
 * topics are counted from 1.
 */
export async function understand({ llm, onUsage }, uid, { asking, screen, earlier, known, courses, grades, tracks, today, language, message }) {
  const c = { today, courses, set: {}, add: [], remove: [], exams: new Map(), seen: new Map(), skip: false, say: '', answers: [] };
  const content = [`TODAY: ${today}`, `LANGUAGE: ${LANGUAGES[language] || 'English'}`, `KNOWN SO FAR: ${known || 'nothing'}`,
    `THEIR COURSES: ${courses.length ? '' : 'none yet'}`, ...courses.map((x) => `- ${x.name}${x.shown && !same(x.shown, x.name) ? ` (shown as ${x.shown})` : ''}, ${x.exam ? `exam ${x.exam}` : 'no exam'}${x.topics.length ? `. Topics: ${x.topics.map((t, i) => `${i + 1} ${t.name}${t.covered ? ' (covered)' : ''}${t.lost ? ' (not understood)' : ''}`).join('; ')}` : ''}`),
    `THE APP IS ASKING: ${asking}`, screen && `ON THEIR SCREEN: ${screen}`, earlier && `EARLIER\n${earlier}`, `THE STUDENT WRITES: ${message}`].filter(Boolean).join('\n');
  const r = await runTurn({ model: llm, stage: 'first-run', system: SYSTEM, tools: toolsFor({ grades, tracks }), ctx: c, messages: [{ role: 'user', content }], maxSteps: 6, maxTokens: 1500 });
  onUsage({ userId: uid, kind: 'first-run', model: llm, usage: r.usage, ms: r.ms });
  if (r.stopped === 'error') throw r.error;
  const { set, add, remove, skip, answers } = c;
  return { set, add, remove, exams: [...c.exams].map(([course, date]) => ({ course, date })), seen: [...c.seen.values()], skip: skip && !answers.length, say: r.added.at(-1)?.role === 'assistant' ? clip(r.text, 420, true) : c.say, answers }; // what was said last: by then it had read what changed
}
