// Shared quiz/review generation (question bank -> LLM fallback -> template save) and reply grading.
import { dollars } from '../engine/ai/prices.mjs';
import { answerText, checkReply, drawFromBank, makeRound, questionValues } from '../engine/ai/quiz.mjs';
import { vetEvents } from '../engine/ai/tutor.mjs';

export async function generateQuizSet({ db, userId, jobId, part, sourceKey, concepts, plan, solved, llm, level, n, min = n, asked = [], focus = [], stage = 'quiz', limit = 10, log = console.log }) {
  const banked = await drawFromBank(db, { userId, jobId, part, sourceKey, concepts, level, n, min, asked, limit }).catch(() => null);
  if (banked) return { questions: banked.questions, fromBank: true, usage: { cost: 0 }, ms: banked.ms, dropped: 0, mistakes: 0, proposed: 0 };
  const r = await makeRound({ plan, solved, llm, level, n, asked, focus, stage, log });
  if (!r.questions.length) return null;
  for (const tpl of r.templates || []) db?.putQuestionTemplate?.({ sourceKey, concepts, level, kind: tpl.kind || 'mc', template: tpl });
  db?.recordUsage?.({ userId, kind: stage, jobId, part, model: llm, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
  const u = r.usage || {};
  log(`${stage} ${sourceKey} level ${level}: ${r.questions.length} kept, ${r.dropped} dropped; ${u.input ?? '?'} in (${u.cached ?? 0} cached), ${u.output ?? '?'} out, ${u.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(1)} s, ${dollars(u.cost)}`);
  return { ...r, fromBank: false };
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
