// Those who look at a lesson before a student does. Its plan is read by a teacher before a line of it is made: what is wrong with the
// teaching stands there already, and costs nothing to change. Then come checkers, who recompute it, some parts each, and the quiz; critics, one for every part,
// who look at it as a picture and as teaching; and a student, who watches the whole. They work side by side, in sessions of their own,
// because whoever wrote something reads past their own mistakes.
import { work } from '../ai/agent.mjs';
import { parseJsonAnswer, stream } from '../ai/provider.mjs';
import { LEGEND } from './transcript.mjs';
import { PYTHON } from './workshop.mjs';

const SHARE = 3; // parts for one checker: for one alone it thinks as long as for three
/** A checker who does not think reads what should stand there instead of what does. A critic who writes down what is in every picture sees as much without. */
const EFFORT = { plan: 'none', check: 'low', critic: 'none', student: 'low' };
const ROOM = 16384; // tokens a reader has for one step: what it has not found by then costs more time than it is worth
const list = (x) => (Array.isArray(x) ? x.filter((y) => y && typeof y === 'object') : []), words = (text) => ({ type: 'text', text });
const paragraphs = (...x) => x.filter(Boolean).join('\n\n');
/** The letters and numbers of words and formulas, the same whether they are copied from the picture (λ → 2) or from the TeX (\lambda \to 2). */
const bare = (s) => String(s).normalize('NFKC').replace(/\\+(?:begin|end)\{\w+\}|\\+[a-z]+/gi, '').replace(/[−–—]/g, '-').replace(/\p{Script=Greek}|[^\p{L}\p{N}=+-]/gu, '').replace(/-+/g, '-').toLowerCase();
/** Whether a finding is about something that stands in the lesson: now and then a reader remembers a formula wrong, and finds fault with that.
 *  An equation may stand there in pieces ("A =", a matrix, "= S"): then it is made of whole ones. */
export function isThere(quote, lesson) {
  const all = bare(lesson), pieces = new Set(lesson.split('\n').filter((l) => /^ +[+~-] /.test(l)).flatMap((l) => l.replace(/^ +[+~-] /, '').split(/ ┃ | → /)).map(bare).filter(Boolean)), known = new Map([['', true]]);
  const made = (s) => { if (!known.has(s)) known.set(s, [...pieces].some((p) => s.startsWith(p) && made(s.slice(p.length)))); return known.get(s); };
  return String(quote ?? '').split(/…|\.\.\./).map(bare).filter((x) => x.length > 3).every((x) => all.includes(x) || made(x));
}
const seconds = (at) => { const [, m, s] = /(\d+):(\d\d)/.exec(at) || []; return m ? 60 * m + Number(s) : null; };

export function createReviewer({ model, prompts, topic, known, record = () => {}, log = () => {} }) {
  const about = `THE LESSON: ${topic}\nKnown before it: ${known || 'nothing in particular'}`, sessions = new Map();

  /** What a reader finds, as a list. Its session goes on from review to review: it knows what it saw and said before. */
  async function read(role, key, first, again) {
    const messages = sessions.get(key) || [];
    messages.push({ role: 'user', content: messages.length ? again : first });
    sessions.set(key, messages);
    for (let tries = 1; ; tries++) {
      const r = await work({ model, system: prompts[role], messages, tools: role === 'check' ? [PYTHON] : [], stage: role, effort: EFFORT[role], room: ROOM, log });
      record(role, r);
      try { return list(parseJsonAnswer(r.text).found); } catch (e) {
        if (tries > 2) throw e;
        messages.push({ role: 'user', content: 'Give your result as the one JSON object described, and nothing else.' });
      }
    }
  }
  async function watch({ text, pictures }) {
    const content = [words(`${about}\n\nEvery sentence the voice says. ${LEGEND}\n\n${text}\n\nThe stage at the end of every sentence, in order:`), ...pictures];
    const r = await stream(model, { stage: 'student', system: prompts.student, effort: EFFORT.student, messages: [{ role: 'user', content }], log });
    record('student', r);
    return parseJsonAnswer(r.text);
  }

  const studentSays = (s) => [
    `THE STUDENT, afterwards, in their own words: "${s.understood}"`,
    s.stuck && `What they still could not explain: ${s.stuck}`,
    list(s.notes).length && `Where it lost them:\n${list(s.notes).map((n) => `- Part ${n.part}, at "${n.at}": ${n.what}`).join('\n')}`,
    s.keep && `What worked: ${s.keep}`,
  ].filter(Boolean).join('\n');
  const real = (found, there) => found.filter((x) => isThere(x.quote, there) || log(`not in the lesson, let go: "${x.quote}": ${x.problem}`));
  const line = (x) => `- ${x.at ? `${x.at}, ` : ''}"${x.quote}": ${x.problem}${x.better ? ` → ${x.better}` : ''}`;
  /** Findings under the part they are about. */
  const byPart = (found) => Object.entries(Object.groupBy(found, (x) => x.part)).map(([part, own]) => `${part === 'quiz' ? 'The quiz' : `Part ${part}`}:\n${own.map(line).join('\n')}`).join('\n');

  /**
   * `text`: all the lesson says; `parts`: those to go through, [{ n, from (seconds), text, film }]; `quiz`: when it is to be checked; `whole`:
   * { text, pictures }, when a student is to watch; `reply`: what the maker answers to what was said before; `closed`: the parts whose critic
   * has said enough. Resolves with { report, wrong: what has to be put right, by the number of its part (or 'quiz') }.
   */
  async function review({ text, parts, quiz, whole, reply, closed = [] }) {
    const lesson = `${about}\n\nALL IT SAYS, for you to know what comes before and after. ${LEGEND}\n\n${text}`, there = `${text}\n${quiz || ''}`;
    const answered = reply && `THE MAKER SAYS about what was reported: ${reply}\nWhere that is so, let it go.`;
    const kept = (found, partOf) => real(found, there).map((x) => ({ ...x, part: partOf(x) }));
    /** One reader going through these parts. */
    async function through(role, own) {
      const which = `${own.length > 1 ? 'PARTS' : 'PART'} ${own.map((p) => p.n).join(' AND ')}`, films = own.flatMap((p) => [words(`Part ${p.n}, as it looks while it is told:`), ...p.film]);
      const found = await read(role, `${role} ${Math.ceil(own[0].n / (role === 'check' ? SHARE : 1))}`,
        [words(`${lesson}\n\n${which} ${own.length > 1 ? 'ARE' : 'IS'} YOURS; the rest is gone through by others.`), ...films],
        [words(paragraphs(`${which} AS IT IS NOW`, ...own.map((p) => p.text), answered)), ...films, words('Look at what you reported: is it put right? Then whether the change broke something. Reply in the same form with that alone, and nothing you let pass before.')]);
      return kept(found, (x) => (own.findLast((p) => p.from <= (seconds(x.at) ?? 0) + 1) || own[0]).n).map((x) => ({ ...x, must: role === 'check' || Boolean(x.must) }));
    }
    const ofQuiz = async () => kept(await read('check', 'quiz',
      [words(`${lesson}\n\nTHE QUIZ AFTER IT IS YOURS; the lesson is gone through by others. "answer" is the index of the option marked right, from 0:\n${quiz}`)],
      [words(paragraphs(`The quiz as it is now:\n${quiz}`, answered, 'Reply in the same form with what is wrong as it stands now.'))]), () => 'quiz').map((x) => ({ ...x, must: true }));
    const [student, ...found] = await Promise.all([
      whole && watch(whole).catch((e) => { log(`the student's notes could not be read: ${e.message}`); return null; }),
      ...Object.values(Object.groupBy(parts, (p) => Math.ceil(p.n / SHARE))).map((own) => through('check', own)),
      ...parts.filter((p) => !closed.includes(p.n)).map((p) => through('critic', [p])),
      ...(quiz ? [ofQuiz()] : []),
    ]);
    const { true: must = [], false: may = [] } = Object.groupBy(found.flat(), (x) => x.must);
    return {
      wrong: Object.fromEntries(Object.entries(Object.groupBy(must, (x) => x.part)).map(([part, own]) => [part, byPart(own)])),
      report: paragraphs(must.length ? `TO BE PUT RIGHT\n${byPart(must)}` : 'Nothing is false, and nothing keeps a student from following.', may.length && `WHAT WOULD MAKE IT BETTER\n${byPart(may)}`, student && studentSays(student)),
    };
  }
  /** What a teacher says about the plan, or '' when they would teach it like that. */
  async function plan(notes) {
    return (await read('plan', 'plan', `${about}\n\nTHE PLAN:\n${notes}`, `The plan as it is now:\n${notes}\n\nLook at what you reported: is it done? Reply in the same form with what is still missing of that, and nothing you let pass before.`)).map(line).join('\n');
  }
  return { review, plan };
}
