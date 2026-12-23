// Before a lesson: where it starts and how it teaches. What the student did says most of it; what it does not say is asked, in
// two taps at most, and "Just start" passes both. Every answer is an event, and comes down to one of the three levels and one of
// the three styles, so whoever answers the same gets the same lesson.
import { complete, parseJsonAnswer } from '../engine/ai/provider.mjs';
import { QUESTION_STYLES } from '../engine/plan/schema.mjs';
import { LANGUAGES } from './memory.mjs';
import { clip, openSqlite } from './sqlite.mjs';

const SYSTEM = `A tutor is about to teach one idea, whose name the student sees, and asks one question first to find out whether they have learned it. Write that question.
- It has them use the idea on one small case, or say what follows from it. Someone who has learned it answers in ten seconds, in their head; someone who has not cannot tell from the name or from common sense, and sees that at once.
- Never ask what the idea is called, or which thing a description fits: its name is on the screen.
- Three short choices of the same kind and length: the right one, and two that a student who half remembers the idea would pick.
- Plain words, one or two short sentences, no trick, no picture, no calculation past one easy step. Maths in $...$.
Reply with one JSON object: {"question":"…","right":"…","wrong":["…","…"]}`;
/** What an answer to it means for the lesson. */
const LEVEL = { right: 'solid', wrong: 'basics', none: 'zero' };

export function openStart(dbArg, { llm, ideas, learner, memory, levelFor, onUsage = () => {}, log = console.log }) {
  const { db, q } = openSqlite(dbArg);
  db.exec('CREATE TABLE IF NOT EXISTS start_questions (idea TEXT NOT NULL, language TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (idea, language))');
  const st = { get: q('SELECT body FROM start_questions WHERE idea = ? AND language = ?'), put: q('INSERT OR REPLACE INTO start_questions (idea, language, body, at) VALUES (?, ?, ?, ?)') };

  /** The question for an idea, written once for every student: { text, options, right }. null when none could be written. */
  async function question(uid, idea) {
    const { language } = memory.get(uid).profile, kept = st.get.get(idea, language), { name, subject } = ideas.get(idea);
    if (kept) return JSON.parse(kept.body);
    try {
      const r = await complete(llm, { stage: 'start', system: SYSTEM, json: true, maxTokens: 300, effort: 'none', messages: [{ role: 'user', content: `IDEA: ${name}${subject ? ` (${subject})` : ''}\nLANGUAGE: ${LANGUAGES[language] || 'English'}` }] });
      onUsage({ userId: uid, kind: 'start', model: llm, usage: r.usage, ms: r.ms });
      const a = parseJsonAnswer(r.text), text = clip(a.question, 300), wrong = [a.wrong].flat().map((x) => clip(x, 120)).filter(Boolean).slice(0, 2), right = idea.charCodeAt(0) % (wrong.length + 1);
      if (!text || !clip(a.right, 120) || wrong.length < 2) throw new Error('not a question with three choices');
      const made = { text, options: wrong.toSpliced(right, 0, clip(a.right, 120)), right };
      st.put.run(idea, language, JSON.stringify(made), Date.now());
      return made;
    } catch (e) { log(`start: no question for ${name}: ${e.message.slice(0, 120)}`); return null; }
  }

  /**
   * What a lesson needs before it is made: { level, style }, or { ask: { level: { question, options }, style: true } } with what only
   * the student can say. `said`: { style, answer (the index of a choice, or "none": not learned yet), start (true: "Just start") }.
   * `idea` is null for a problem, which is taught by its style alone.
   */
  async function settle(uid, idea, said = {}) {
    const ask = {}, known = learner.style(uid), style = Object.hasOwn(QUESTION_STYLES, said.style ?? '') ? said.style : known;
    // Skipping the question of style is an answer too: it is not asked again.
    if (style !== known || (said.start && !known)) learner.record(uid, { kind: 'style', style: style || 'teach' });
    else if (!known) ask.style = true;
    let { level, sure } = idea ? levelFor(uid, idea) : { level: null, sure: true };
    if (!sure && !said.start) {
      const x = await question(uid, idea);
      if (x && said.answer != null) {
        level = LEVEL[said.answer === 'none' ? 'none' : Number(said.answer) === x.right ? 'right' : 'wrong'];
        learner.record(uid, { kind: 'level', ideas: [idea], level, question: x.text });
      } else if (x) ask.level = { question: x.text, options: x.options };
    }
    return Object.keys(ask).length ? { ask } : { level, style: learner.style(uid) };
  }
  return { settle };
}
