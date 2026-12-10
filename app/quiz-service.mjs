// Practice, Quiz me and review rounds: checked templates from the question bank first ($0), then new questions written
// as programs and cross-checked (engine/ai/quiz.mjs); every new template goes into the bank. Grading is by code.
import { dollars } from '../engine/ai/prices.mjs';
import { answerText, checkReply, drawFromBank, lessonRequest, questionValues, topicRequest, writeRound } from '../engine/ai/quiz.mjs';
import { vetEvents } from '../engine/ai/tutor.mjs';

export async function generateQuizSet({ db, userId, jobId = null, part = null, sourceKey, concepts = [], plan = null, solved = null, topic = '', course = '', summary = '',
  formulas = [], llm, level = 2, bankLevel = level, n = 3, min = n, partialBank = false, asked = [], focus = [], learner = '', kind = 'mixed', stage = 'quiz', limit = 10,
  log = console.log, onQuestion = () => {} }) {
  const banked = await drawFromBank(db, { userId, jobId, part, sourceKey, concepts, level: bankLevel, n, min: partialBank ? 1 : min, asked, limit, kind })
    .catch((e) => { log(`${stage}: the bank failed: ${e.message}`); return null; });
  const questions = banked?.questions ? [...banked.questions] : [];
  for (const q of questions) await onQuestion(q);
  if (questions.length >= (partialBank ? n : min)) return { questions, fromBank: true, usage: { cost: 0 }, ms: banked.ms, rejected: [] };
  const want = partialBank ? n - questions.length : n, avoid = [...asked, ...questions.map((q) => q.text)];
  const request = plan ? lessonRequest({ plan, solved, level, asked: avoid, focus, learner }) : topicRequest({ topic, course, concepts, summary, formulas, level, asked: avoid, learner });
  const r = await writeRound({ request, llm, n: want, kind, stage, log, onQuestion });
  for (const tpl of r.templates) db?.putQuestionTemplate?.({ sourceKey, concepts: tpl.concepts.length ? tpl.concepts : concepts, level, kind: tpl.kind, template: tpl });
  db?.recordUsage?.({ userId, kind: stage, jobId, part, model: llm, usage: r.usage, fromCache: 0, ms: r.ms });
  const all = [...questions, ...r.questions], u = r.usage;
  log(`${stage} ${sourceKey} level ${level}: ${all.length} of ${n} (${questions.length} from the bank), ${r.calls} calls, ${u.input ?? 0} in (${u.cached ?? 0} cached), ${u.output ?? 0} out, ${(r.ms / 1000).toFixed(1)} s, ${dollars(u.cost)}`);
  return all.length ? { questions: all, fromBank: false, usage: u, ms: r.ms, rejected: r.rejected } : null;
}

export function gradeQuizAnswer(q, body) {
  const reveal = !!body.reveal;
  if (!reveal) q.tries = (q.tries || 0) + 1;
  const result = reveal ? { correct: false } : checkReply(q, String(body.reply || '').slice(0, 60));
  if (result.mistake) q.mistake = result.mistake.says;
  const done = result.correct || reveal || q.tries >= 2;
  const reply = {
    correct: result.correct, why: result.why || null, mistake: result.mistake?.says || null, done,
    ...(done && { answer: answerText(q), explain: vetEvents([{ type: 'text', text: q.explain }], { scope: {}, values: questionValues(q) }) }),
  };
  return { result, done, reveal, reply };
}
