// The two who look at a lesson before a student does: a checker, who recomputes it, and a student, who only watches. They work
// in sessions of their own, because whoever wrote something reads past their own mistakes. Both read well at low effort: at a
// higher one they found the same and cost twice as much.
import { work } from '../ai/agent.mjs';
import { parseJsonAnswer, stream } from '../ai/provider.mjs';
import { LEGEND } from './transcript.mjs';
import { PYTHON } from './workshop.mjs';

const list = (x) => (Array.isArray(x) ? x.filter((y) => y && typeof y === 'object') : []), words = (text) => ({ type: 'text', text });
const paragraphs = (...x) => x.filter(Boolean).join('\n\n');

export function createReviewer({ model, prompts, topic, known, record = () => {}, log = () => {} }) {
  const about = `THE LESSON: ${topic}\nKnown before it: ${known || 'nothing in particular'}`;
  const seen = ({ text, pictures }) => [words(`Every sentence the voice says. ${LEGEND}\n\n${text}\n\nThe stage at the end of every sentence, in order:`), ...pictures];
  const checking = []; // the checker's session goes on from review to review: it knows what it saw and said before

  async function check({ changed, quiz, names, reply }) {
    const again = checking.length > 0, news = names.length ? `The lesson was changed: part ${names.join(', ')}. The others are as you saw them (their times may have moved). Look at what is new or different.` : 'No part was changed.';
    const content = [words(again ? paragraphs(news, reply && `THE MAKER SAYS about what you reported: ${reply}\nIf that is so, let it go.`) : about)];
    if (names.length) content.push(...seen(changed));
    if (quiz) content.push(words(`THE QUIZ AFTER IT ("answer" is the index of the option marked right, from 0):\n${quiz}`));
    if (again) content.push(words('Reply with everything that is wrong as the lesson stands now, in the same form.'));
    checking.push({ role: 'user', content });
    for (let tries = 1; ; tries++) {
      const r = await work({ model, system: prompts.check, messages: checking, tools: [PYTHON], stage: 'check', effort: 'low', log });
      record('check', r);
      try { return list(parseJsonAnswer(r.text).wrong); } catch (e) {
        if (tries > 2) throw e;
        checking.push({ role: 'user', content: 'Give your result as the one JSON object described, and nothing else.' });
      }
    }
  }
  async function watch(whole) {
    const r = await stream(model, { stage: 'student', system: prompts.student, effort: 'low', messages: [{ role: 'user', content: [words(about), ...seen(whole)] }], log });
    record('student', r);
    return parseJsonAnswer(r.text);
  }

  const checkerSays = (wrong) => (!wrong.length ? 'THE CHECKER recomputed it and found nothing wrong.'
    : `THE CHECKER found ${wrong.length} thing${wrong.length > 1 ? 's' : ''} wrong:\n${wrong.map((w, i) => `${i + 1}. Part ${w.part}, "${w.quote}": ${w.problem}${w.right ? ` It should be: ${w.right}` : ''}`).join('\n')}`);
  const studentSays = (s) => [
    `THE STUDENT, afterwards, in their own words: "${s.understood}"`,
    s.stuck && `What they still could not explain: ${s.stuck}`,
    list(s.notes).length && `Where it lost them:\n${list(s.notes).map((n) => `- Part ${n.part}, at "${n.at}": ${n.what}`).join('\n')}`,
    s.keep && `What worked: ${s.keep}`,
  ].filter(Boolean).join('\n');

  /** `changed`: what the checker has not seen yet, { text, pictures } of the parts `names`; `whole`: all of it, when a student is to watch. */
  return async function review({ changed, whole, quiz, names, reply }) {
    const watching = whole && watch(whole).catch((e) => { log(`the student's notes could not be read: ${e.message}`); return null; });
    const [wrong, student] = await Promise.all([check({ changed, quiz, names, reply }), watching]);
    return { wrong: wrong.length > 0, report: paragraphs(checkerSays(wrong), student && studentSays(student)) };
  };
}
