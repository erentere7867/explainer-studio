// What the maker, the sketchers and the readers are told about a lesson. A brief: { topic, subject, notebook, lessons, needs },
// `zero` for the lessons of someone who starts from nothing, and for a lesson made out of another `source`, about one problem `question`, for one student's wish `request`.
import { formatOptions } from '../shared/text.mjs';

const oneLine = (s) => s.replace(/\s+/g, ' ');
const address = (l) => (l.id ? ` [lessons/${l.id}]` : ''), summary = (l) => (l.summary ? `${address(l)}: ${oneLine(l.summary)}` : '');

const WAITING = 'One student is waiting for this one: get each part right at once, and do not polish what already works.';

export const problemText = (q) => [
  q.text,
  q.options?.length && `Options: ${formatOptions(q.options)}`,
  q.constants && `Given on the sheet: ${q.constants}`,
  q.key && `The answer key says: ${q.key}`,
].filter(Boolean).join('\n');

const ZERO = `THE STUDENTS START FROM ZERO, on their own: no class, no teacher, no exam. They have never seen this field from the inside. They do not know its words or signs, nor why anyone does it, and nobody but you will tell them. This goes before anything else you are told about lessons:
- Begin with what the thing is and what it is good for, in everyday words, with something they have used or seen themselves. The first lesson of all says what the field is, what they will be able to do, and by which steps.
- Nothing stands on the stage before it was said in plain words what it is and why it is there: not a word of the field, a sign, a line of code, a quotation mark. Read a new line aloud as a sentence, then go through it piece by piece, once.
- One new thing at a time, each a smaller step than you would think. A thing they do not need today is not mentioned, also when it is true, interesting or a common mistake of people who are further.
- When it takes a tool, show what it is, where to get it for free, what its window looks like (draw it, simple and big) and the first thing to do in it, one click after the other. Say that the tutor beside the lesson helps when it looks different on their computer.
- There is no exam: where your instructions ask for exam questions, take something they do themselves right after the lesson instead, with the exact steps and what they should then see. The quiz asks what they understood, and nothing the lesson did not show.
- 5 to 8 minutes, in four to six parts.`;

export function briefText(b) {
  const lessons = (b.lessons || []).map((l) => (l.here ? `→ ${l.name} (this lesson)` : `- ${l.name}${summary(l)}`));
  return [
    `TOPIC: ${b.topic}`, b.subject && `SUBJECT: ${b.subject}`, b.zero && ZERO,
    b.notebook && `THE SUBJECT'S NOTEBOOK (what all its lessons share)\n${b.notebook}`,
    lessons.length && `THE LESSONS OF THE SUBJECT, in order. Before this one the student has seen those above it; what comes below is not known yet.${lessons.some((l) => l.includes(' [lessons/')) ? ' You can read the ones with an address; the others are not made yet.' : ''}\n${lessons.join('\n')}`,
    b.needs?.length && `WHAT IT BUILDS ON\n${b.needs.map((n) => `- ${n.name}${summary(n)}`).join('\n')}`,
    b.source && `THERE IS A LESSON ON THIS ALREADY, for ${b.source.subject}: lessons/${b.source.id}. Read it and make yours out of it, for the students of ${b.subject}: keep what explains well, leave out what they do not need, take their cases, notation and colours, and go only as deep as ${b.subject} asks. A short lesson is not a long one with pieces missing, so build it anew where that is better. The files of that lesson already stand in your folder.`,
    b.question && `THE LESSON IS ABOUT ONE PROBLEM a student has to solve. Teach them to see through it, so that they could solve the next one like it: what it asks, the idea that cracks it, the way there with a reason for every step, the answer and whether it makes sense, and how to recognise its kind. As long as it needs, usually 3 to 6 minutes. The situation in the problem is your picture: draw it as big as the stage allows, let it do what it does, and keep it there while you work beside it with \`working\`. The voice gives the thought behind a step and what a result means; it does not read out the numbers that stand on the stage. Go to the step where most students go wrong, and show why it is tempting and what it breaks.\n${problemText(b.question)}\nSolve it first, with \`python\`, and then once more another way: the lesson is worth nothing if its answer is wrong.${b.question.key ? ' If the key is wrong, say so in the lesson and show why.' : ''} When you finish, give the result as \`answer\`.\n${WAITING}`,
    b.request && `A STUDENT ASKED FOR THEIR OWN VERSION of the lesson in your folder: "${b.request}". Change it so that it is what they asked for, and leave the rest as it is. ${WAITING}`,
  ].filter(Boolean).join('\n\n');
}

/** For the readers: what the lesson is about, and what its students know before it. */
export const aboutText = (b) => (b.question ? `a problem, solved and explained. Solve it yourself before you read how the lesson does.\n${problemText(b.question)}` : b.topic);
export function knownText({ needs = [], lessons = [], zero, subject }) {
  const before = lessons.slice(0, Math.max(0, lessons.findIndex((l) => l.here))), names = [...new Set([...needs, ...before].map((l) => l.name))].join(', ');
  return zero ? `${names ? `only the lessons of "${subject}" before this one (${names})` : 'nothing at all'}. You never met this field before and are on your own with it: a word, a sign or a piece of code nobody explained means nothing to you, and there is no exam` : names;
}
