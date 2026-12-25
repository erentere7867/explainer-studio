// The way into a field for someone who starts from zero, with no class or syllabus to say what comes first. A path is a
// short list of steps, each an idea of its own with its own lesson. It is written once, and everyone who wants the same gets it.
import { complete, parseJsonAnswer } from '../engine/ai/provider.mjs';
import { httpError } from './http.mjs';
import { clip } from './sqlite.mjs';

const SYSTEM = `You plan how someone new to a field starts on it, in a study app: short narrated lessons of 5 to 8 minutes, practice after each, and a tutor to ask. The learner is alone with it: no class, no teacher, no exam, and none of the field's words mean anything to them yet.

Think first of the best introduction to this field there is: a great university's first course for people without any background, the book everyone recommends. What does it begin with, and why? Plan by it.
- A field is its ideas, not one tool of it: "computer science" is not "Python", "statistics" is not "Excel". For a whole field, teach the ideas in the order such a course has them, and take the tool that shows how the thing really works over one that hides it (for computer science: C first, Python later). When what they want is to make or do something, take the shortest honest way there instead (for a first game or a small program: Python).
- Step 1 is what the field is: what people do with it, where the learner has already met it, and what they will be able to do at the end of this path. Nothing to install or to memorise.
- When the field is done with a tool, a step of its own gets it and uses it for the first time, just before it is needed: the free one that people in the field really use, named in the title ("Get VS Code and run your first program").
- Every other step is one small thing they could not do or explain before. It stands on the steps before it and on nothing else. The first ones are the smallest.
- 8 to 14 steps. The last one is something whole they make or work out with all of it.
- A title says what they will do or find out, in at most 50 characters, as you would say it to a friend who knows nothing of it. Where the step teaches one of the field's own words, that word stands in it: "Make it remember: variables", "Why a wire gets hot: resistance". No slogans, nothing that is only understood afterwards.

You are given the paths there are. When one of them is what this person wants, take it: reply {"take": "its name, copied exactly"}. A path that only touches it is not what they want.
Otherwise reply {"name": "the field or the aim, in 1 to 4 words, unlike the names there are", "steps": ["title", …]}.
When it is nothing one can learn, reply {}.
Reply with one JSON object.`;

export function createPaths({ llm, ideas, memory, onUsage = () => {} }) {
  return {
    /** Gives the student a course that starts from zero. `want`: what they want to learn and what for, in their words. */
    async begin(uid, want, tz = 0) {
      const have = ideas.paths(), there = have.map((name) => `${name}: ${ideas.path(name).map(ideas.nameOf).join('; ')}`).join('\n');
      const r = await complete(llm, { stage: 'path', system: SYSTEM, json: true, effort: 'high', maxTokens: 8000,
        messages: [{ role: 'user', content: `THE PATHS THERE ARE\n${there || 'none yet'}\n\nTHE LEARNER SAYS: ${clip(want, 400)}` }] });
      onUsage({ userId: uid, kind: 'path', model: llm, usage: r.usage, ms: r.ms });
      const { take, name, steps } = parseJsonAnswer(r.text), path = have.find((x) => x === take) || (clip(name, 30) && Array.isArray(steps) && steps.length > 2 && ideas.addPath(name, steps));
      if (!path) throw httpError(400, 'Say in other words what you want to learn.');
      const course = memory.courses(uid).find((c) => c.name === path) || memory.addCourse(uid, { name: path }, tz);
      return memory.setIdeas(uid, course.id, ideas.path(path), { replace: true });
    },
  };
}
