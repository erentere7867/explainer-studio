// What a student writes in the first run, in their own words: which of its questions that answers, what it changes in their
// courses, and what the tutor says to it.
import { LANGUAGES } from './memory.mjs';
import { sentenceCase } from './names.mjs';
import { clip } from './sqlite.mjs';

const SYSTEM = `You are the tutor of a study app, meeting a new student. The app asks one question at a time, with choices to tap, but the student may write anything, in any language, about any of it. Work out everything their message tells you or wants, and do it.

Reply with one JSON object that always has all seven keys, in this order: {"set": {}, "add": [], "remove": [], "exams": [], "seen": [], "skip": false, "say": "…"}. Go through them one by one: what does the message tell for this one? What it says nothing about stays empty; never guess. A date, a course or a topic that you mention in "say" has to stand in its key.
- "set": answers to the app's questions, the one it is asking now or any other. The keys and what they take:
  goal: "learn" (something new, out of interest) | "exam" (pass exams) | "homework" (help with homework, now) | "top" (be the best)
  school: "high-school" | "university" | "self" (on their own, also for a university entrance exam)
  major: their degree · year: year of study, 1 to 4 (4 for any later one)
  grade: their school year, one of GRADES · track: one of TRACKS
  target: the exam they prepare for on their own · field: what they want to learn from zero
  why: "understand" | "make" (something) | "later" (to study it) | "work"
  minutes: how many minutes they study on a normal day
- "add", "remove": courses to add to theirs or take out. [names]
- "exams": [{"course": name, "date": "YYYY-MM-DD"}], worked out from TODAY; {"course": name, "date": ""} when there is none any more.
- "seen": what they have covered already, in class or on their own: [{"course": name, "upto": n}], n being the number that the last topic they have covered has in TOPICS (0 when they have not begun, 99 for all of it). "We finished eigenvalues", "up to eigenvalues" and "özdeğerlere kadar geldik" all mean the topic on eigenvalues is the last one covered. Without TOPICS for that course, give the topic's English name instead of a number.
- "skip": true only when they say that they do not know it, do not want to say it or will do it later; a question of theirs is no reason to skip.
- "say": always. One short sentence to them, in LANGUAGE, of at most 15 words; two when they asked something. What they told you is written down before their eyes, so do not list it again: say what it means for their plan, or what you changed ("Two exams in three days. We begin with linear algebra."). Plain and warm, to a friend: "sen" and "geldin" in Turkish, never "siz" or "geldiniz"; no praise, no exclamation mark, no question: the app asks the next one itself. It never says you did or noted something that does not stand in the other keys. About the app you know only this: the answers make their study plan (which topics, in which order, how much a day), every one can be changed later, lessons are narrated in English, and once they are through they can ask their tutor anything. When they ask something else, say that you can talk about it as soon as the plan is there.
Names of courses, degrees, fields and exams are the standard English ones in sentence case, also when they wrote "comp sci" or "lineer cebir"; one of THEIR COURSES by the name before its brackets. Only "say" is in their language, with the courses and topics called as they are there.`;

const course = (v) => text(String(v ?? '').replace(/\s*\(.*$/, ''), 80);
const text = (v, n) => sentenceCase(clip(v, n, true)), list = (v) => (Array.isArray(v) ? v : []);

export async function understand(kept, uid, { asking, known, courses, topics, grades, tracks, today, language, message }) {
  const r = await kept.ask(uid, 'first-run', SYSTEM, [`TODAY: ${today}`, `LANGUAGE: ${LANGUAGES[language] || 'English'}`, `GRADES: ${grades.join(', ')}`, `TRACKS: ${tracks.join(', ')}`, `KNOWN SO FAR: ${known || 'nothing'}`, `THEIR COURSES: ${courses || 'none yet'}`, topics && `TOPICS\n${topics}`,
    `THE APP IS ASKING: ${asking}`, `THE STUDENT WRITES: ${message}`].filter(Boolean).join('\n'), 'low');
  const set = r.set && typeof r.set === 'object' ? r.set : {}, day = /^\d{4}-\d{2}-\d{2}$/, one = (key, ...of) => (of.includes(set[key]) ? { [key]: set[key] } : {}), name = (key) => (text(set[key], 60) ? { [key]: text(set[key], 60) } : {}), whole = (key, from, to) => (set[key] != null && Number(set[key]) >= from && Number(set[key]) <= to ? { [key]: Math.round(Number(set[key])) } : {});
  return {
    set: { ...one('goal', 'learn', 'exam', 'homework', 'top'), ...one('school', 'high-school', 'university', 'self'), ...one('why', 'understand', 'make', 'later', 'work'), ...one('track', ...tracks), ...whole('year', 1, 4), ...whole('grade', 9, 13), ...whole('minutes', 10, 480), ...name('major'), ...name('target'), ...name('field') },
    add: list(r.add).map((x) => text(x, 60)).filter(Boolean).slice(0, 8), remove: list(r.remove).map(course).filter(Boolean).slice(0, 8),
    exams: list(r.exams).map((x) => ({ course: course(x?.course), date: day.test(x?.date) ? x.date : '' })).filter((x) => x.course).slice(0, 8),
    seen: list(r.seen).map((x) => ({ course: course(x?.course), upto: Number.isInteger(x?.upto) ? x.upto : text(x?.upto, 80) })).filter((x) => x.course && x.upto !== '').slice(0, 8),
    skip: r.skip === true, say: clip(r.say, 300, true),
  };
}
