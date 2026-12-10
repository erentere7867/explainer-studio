// Unified quiz/review/practice generation ($0.00 question bank -> shortfall-only LLM fallback -> template save) and grading.
import { dollars } from '../engine/ai/prices.mjs';
import { answerText, checkReply, drawFromBank, makeRound, makeTopicRound, questionValues } from '../engine/ai/quiz.mjs';
import { vetEvents } from '../engine/ai/tutor.mjs';

export async function generateQuizSet({ db, userId, jobId = null, part = null, sourceKey, concepts = [], plan = null, solved = null, topic = '', course = '', summary = '', formulas = [],
  llm, level = 2, bankLevel = level, n = 3, min = n, partialBank = false, asked = [], focus = [], stage = 'quiz', limit = 10, log = console.log }) {
  const banked = await drawFromBank(db, { userId, jobId, part, sourceKey, concepts, level: bankLevel, n, min: partialBank ? 1 : min, asked, limit }).catch(() => null);
  const questions = banked?.questions ? [...banked.questions] : [];
  if (questions.length >= (partialBank ? n : min)) {
    return { questions, fromBank: true, usage: { cost: 0 }, ms: banked.ms, dropped: 0, mistakes: 0, proposed: 0 };
  }
  const need = partialBank ? n - questions.length : n;
  const avoid = [...asked, ...questions.map((q) => q.text)];
  const r = plan
    ? await makeRound({ plan, solved, llm, level, n: need, asked: avoid, focus, stage, log })
    : await makeTopicRound({ topic, course, concepts, summary, formulas, level, n: need, asked: avoid, stage, llm, log });
  for (const tpl of r.templates || []) db?.putQuestionTemplate?.({ sourceKey, concepts, level, kind: tpl.kind || 'mc', template: tpl });
  if (r.usage) db?.recordUsage?.({ userId, kind: stage, jobId, part, model: llm, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
  const all = [...questions, ...(r.questions || [])];
  if (!all.length) return null;
  const u = r.usage || {};
  log(`${stage} ${sourceKey} level ${level}: ${all.length} kept (${questions.length} bank), ${r.dropped} dropped; ${u.input ?? '?'} in (${u.cached ?? 0} cached), ${u.output ?? '?'} out, ${(r.ms / 1000).toFixed(1)} s, ${dollars(u.cost)}`);
  return { ...r, questions: all, fromBank: false };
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
