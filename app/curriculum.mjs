// What there is to learn, for a student who has not told us: the courses people like them take, what a course covers, and the
// way into a field from zero. Each is asked of a model once and kept for everybody who comes after.
import { httpError } from './http.mjs';
import { wording } from './ideas.mjs';
import { LANGUAGES } from './memory.mjs';
import { clip } from './sqlite.mjs';

const USUAL = `You know what students take at schools and universities all over the world. You are given a country and a degree or a school year. For each key, list the 6 to 8 courses most students there take, the ones nearly everyone has first.
Name them as students do, in sentence case and always in English, also when the keys are in another language ("Linear algebra", "Programming in C", "Turkish literature"). A course in two halves stands there once, without its number: "Calculus", not "Calculus I" and "Calculus II". Real courses of that place and year: no electives few people take, no internships, projects or physical education, nothing invented.
Reply with one JSON object that has exactly the keys you are given: {"key": ["course", …], …}.`;

const OUTLINE = `You plan what a course covers, for a study app that teaches one topic in one lesson of ten minutes. List the topics of the course you are given, in the order it is usually taught, what its exams ask about: 8 to 14 of them, also when the course is broad. Only an entrance exam with several subjects may have up to 24.
A topic is what one lesson can teach, by its usual English name in 1 to 5 words ("Systems of linear equations", "Matrix multiplication"): never a whole chapter, never two topics in one.
Reply with one JSON object: {"topics": ["…"]}. When it is no course or exam, {"topics": []}.`;

const LOOK = `Someone wants to learn a field they know nothing about. Before the first lesson they read two short texts, in the language you are given, that show them what the field is.
- "seen": at most 30 words. Said to them, with "you": one thing they have used or seen themselves in which this field is at work, and what is surprising about it. Concrete, in everyday words, none of the field's own: "Your phone finds the shortest way home. Nobody drew that way: someone wrote exact steps for finding it.".
- "is": one sentence of at most 16 words that starts with the field's name: "Computer science is about finding exact steps that always work."
Reply with one JSON object: {"seen": "…", "is": "…"}.`;

const PATH = `You plan how someone new to a field starts on it, in a study app: short narrated lessons of 5 to 8 minutes, practice after each, and a tutor to ask. The learner is alone with it: no class, no teacher, no exam, and none of the field's words mean anything to them yet.

Think first of the best introduction to this field there is: a great university's first course for people without any background, the book everyone recommends. What does it begin with, and why? Plan by it.
- A field is its ideas, not one tool of it: "computer science" is not "Python", "statistics" is not "Excel". For a whole field, teach the ideas in the order such a course has them, and take the tool that shows how the thing really works over one that hides it (for computer science: C first, Python later). When what they want is to make or do something, take the shortest honest way there instead (for a first game or a small program: Python).
- Step 1 is "What computer science is", with the field's own name: what people do with it, where the learner has already met it, and what they will be able to do at the end. Steps 2 and 3 take the field's first ideas from everyday things, with nothing to install, to memorise or to calculate: "Find the steps in everyday tasks: algorithms".
- When the field is done with a tool, a step of its own gets it and uses it for the first time, just before it is needed and no later than step 5: the free one that people in the field really use. The title has the name they will see on their screen, not the kind of thing it is: "Get VS Code and run your first C program", not "Install a compiler".
- Every other step is one small thing they could not do or explain before. It stands on the steps before it and on nothing else. The first ones are the smallest. What a first course leaves for its last weeks, or for the next course, is left out.
- 9 to 12 steps in 3 or 4 parts. The very last step, with nothing after it, is something whole they make or work out with all of it.
- A title says what they will do or find out, in at most 50 characters, as you would say it to a friend who knows nothing of it. Where the step teaches one of the field's own words, that word stands in it: "Make it remember: variables", "Why a wire gets hot: resistance". No slogans, nothing that is only understood afterwards.
- A part's name says in 2 to 5 plain words what they do in it: "See what it is", "Write your first programs", "Make something of your own".

You are given the paths there are. When one of them is what this person wants, take it: reply {"take": "its name, copied exactly"}. A path that only touches it is not what they want.
Otherwise reply {"name": "the field or the aim, in 1 to 4 words, unlike the names there are", "parts": [{"name": "…", "steps": ["title", …]}, …]}.
When it is nothing one can learn, reply {}.
Reply with one JSON object.`;

const texts = (v, max, chars) => [...new Set((Array.isArray(v) ? v : []).map((x) => clip(x, chars, true)).filter(Boolean))].slice(0, max);

export function createCurriculum({ kept, ideas, names, memory }) {
  const { ask, once } = kept;
  return {
    /** The usual courses, by year of study or by school track: { key: [names] }. `of`: a degree, or a school year. */
    usual(uid, { country, school, of, keys }) {
      return once(`usual|${country}|${wording(of)}|${keys.join('|')}`.toLowerCase(), async () => {
        const out = await ask(uid, 'usual-courses', USUAL, `COUNTRY: ${country}\n${school ? 'HIGH SCHOOL' : 'UNIVERSITY DEGREE'}: ${of}\nKEYS (${school ? 'the track' : 'the year of study'}): ${keys.join(', ')}`);
        const found = Object.fromEntries(keys.map((k) => [k, texts(out[k], 8, 60)]));
        return Object.values(found).some((x) => x.length) ? found : null;
      });
    },
    /** Says what every course of theirs without topics covers, so that it can be planned. */
    async outline(uid, country, lang = 'en') {
      const { courses, profile } = memory.get(uid), school = profile.level === 'high-school', who = { 'high-school': `high-school students in ${country}`, self: `people in ${country} who prepare for it on their own` }[profile.level] || 'university students';
      await Promise.all(courses.filter((c) => !c.ideas.length).map(async (c) => {
        const topics = await once(`outline|${profile.level === 'university' ? '' : country}|${school ? 'school' : ''}|${wording(c.name)}`.toLowerCase(), async () => {
          const names = texts((await ask(uid, 'outline', OUTLINE, `COURSE: ${c.name}\nTAKEN BY: ${who}`)).topics, 24, 60);
          return names.length ? names : null;
        });
        if (topics) memory.setIdeas(uid, c.id, [...new Set((await ideas.resolve(topics, { userId: uid, subject: c.name })).filter(Boolean))]);
      }));
      await this.name(uid, lang);
    },
    /** Has all their courses and topics named in their language. */
    async name(uid, lang) {
      await Promise.all(memory.courses(uid).map((c) => names.learn(uid, [c.name, ...c.ideas.map(ideas.nameOf)], lang, { about: c.name, ideaOf: new Map(c.ideas.filter((id) => !ideas.isStep(id)).map((id) => [ideas.nameOf(id), id])) })));
    },
    /** What a field is, before the first step of its path: { seen, is }. */
    look: (uid, field, lang = 'en') => once(`look|${wording(field)}${lang === 'en' ? '' : `|${lang}`}`, async () => {
      const a = await ask(uid, 'look', LOOK, `THE FIELD: ${field}\nWRITE IN: ${LANGUAGES[lang] || 'English'}`), seen = clip(a.seen, 260, true), is = clip(a.is, 160, true);
      return seen && is ? { seen, is } : null;
    }),
    /** Gives the student a course that starts from zero. `want`: what they want to learn and what for, in their words. */
    async begin(uid, want, tz = 0) {
      const name = await once(`path|${wording(want)}`, async () => {
        const have = ideas.paths(), there = have.map((x) => `${x}: ${ideas.path(x).map(ideas.nameOf).join('; ')}`).join('\n');
        const { take, name: called, parts } = await ask(uid, 'path', PATH, `THE PATHS THERE ARE\n${there || 'none yet'}\n\nTHE LEARNER SAYS: ${want}`, 'high');
        if (have.includes(take)) return take;
        const list = (Array.isArray(parts) ? parts : []).map((p) => ({ name: clip(p?.name, 40, true), steps: texts(p?.steps, 14, 60) })).filter((p) => p.name && p.steps.length), steps = list.flatMap((p) => p.steps);
        const field = clip(String(called ?? '').replace(/(\s+from zero)+$/i, ''), 30);
        if (!field || steps.length < 3) return null;
        const path = ideas.addPath(field, steps), ids = ideas.path(path);
        if (ids.length === steps.length) kept.put(`parts|${path}`, list.map((p) => ({ name: p.name, ideas: ids.splice(0, p.steps.length) })));
        return path;
      });
      if (!name) throw httpError(400, 'Say in other words what you want to learn.');
      const course = memory.courses(uid).find((c) => c.name === name) || memory.addCourse(uid, { name }, tz);
      return memory.setIdeas(uid, course.id, ideas.path(name), { replace: true });
    },
    /** The parts of a path: [{ name, ideas }]. */
    parts: (path) => kept.get(`parts|${path}`) || [],
  };
}
