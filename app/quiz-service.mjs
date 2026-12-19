// Practice, Quiz me and review rounds: checked templates from the question bank first ($0), then new questions written
// as programs and cross-checked (engine/ai/quiz.mjs); every new template goes into the bank. Grading is by code.
import { dollars } from '../engine/ai/prices.mjs';
import { answerText, checkReply, drawFromBank, instantiate, lessonRequest, plain, publicQuestion, questionValues, sig, topicRequest, writeRound } from '../engine/ai/quiz.mjs';
import { vetEvents } from '../engine/ai/tutor.mjs';

const totalHints = (q) => {
  const n = Array.isArray(q?.steps) ? q.steps.length : 0;
  return n > 1 ? n - 1 : n === 1 ? 1 : 0;
};
export const hintsLeft = (q) => Math.max(0, totalHints(q) - (q?.hintsUsed || 0));

/** Client-safe view of a question: never leaks steps, facts, mistakes, template, or templateId. */
export const clientQuestion = (q) => ({
  ...publicQuestion(q),
  hintsLeft: hintsLeft(q),
  hasTwin: Boolean(q?.templateId),
});

function maskAnswer(step, q) {
  let s = String(step || '');
  if (q.answer?.value != null) {
    const v = Number(q.answer.value);
    const exp = Number.isFinite(v) ? v.toExponential() : '';
    const forms = [...new Set([
      plain(q.answer.value), sig(q.answer.value), sig(q.answer.value, 4), String(q.answer.value),
      ...(exp ? [exp, exp.replace(/\.?0+e/, 'e'), exp.replace('e+', 'e'), exp.replace(/\.?0+e\+/, 'e')] : []),
    ])].filter(Boolean).sort((a, b) => b.length - a.length);
    for (const f of forms) {
      const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(`(?<![\\d.])${esc}(?![\\d.])`, 'g'), '___');
    }
  }
  if (q.answer?.option && Array.isArray(q.options)) {
    const opt = q.options['ABCDEFGH'.indexOf(q.answer.option)];
    if (opt) s = s.replace(new RegExp(String(opt).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '___');
  }
  const eq = s.lastIndexOf('=');
  if (eq >= 0) {
    const rhs = s.slice(eq + 1);
    const masked = rhs.replace(/[-−+]?\d+(?:[.,]\d+)?(?:\s*(?:[eE]|(?:[×x*]|\\times|\\cdot)\s*10\^?)\s*\{?[-−+]?\d+\}?)?/, '___');
    if (masked !== rhs) s = `${s.slice(0, eq + 1)}${masked}`;
  }
  return s;
}

export async function generateQuizSet({ db, userId, jobId = null, part = null, sourceKey, concepts = [], plan = null, solved = null, topic = '', course = '', summary = '',
  formulas = [], llm, level = 2, bankLevel = level, language = null, n = 3, min = n, partialBank = false, asked = [], focus = [], learner = '', kind = 'mixed', stage = 'quiz', limit = 10,
  signal, beforeGenerate = null, log = console.log, onQuestion = () => {} }) {
  const banked = await drawFromBank(db, { userId, jobId, part, sourceKey, concepts, level: bankLevel, language, n, min: partialBank ? 1 : min, asked, limit, kind, uniqueTemplates: true })
    .catch((e) => { log(`${stage}: the bank failed: ${e.message}`); return null; });
  const questions = banked?.questions ? [...banked.questions] : [];
  if (questions.length >= min) {
    for (const q of questions) await onQuestion(q);
    return { questions, fromBank: true, usage: { cost: 0 }, ms: banked.ms, rejected: [] };
  }
  if (beforeGenerate) await beforeGenerate();
  for (const q of questions) await onQuestion(q);
  const want = partialBank ? n - questions.length : n, avoid = [...asked, ...questions.map((q) => q.text)];
  const request = plan ? lessonRequest({ plan, solved, level, asked: avoid, focus, learner }) : topicRequest({ topic, course, concepts, summary, formulas, level, asked: avoid, learner });
  const putTpl = (tpl) => db?.putQuestionTemplate?.({ sourceKey, concepts: tpl.concepts?.length ? tpl.concepts : concepts, level, kind: tpl.kind, ...(language != null && { language }), template: tpl }) || null;
  const savedIds = new Map();
  const saveSpare = (tpl) => {
    if (!tpl || savedIds.has(tpl)) return;
    try { const id = putTpl(tpl); if (id) savedIds.set(tpl, id); }
    catch (e) { log(`${stage}: saving spare template failed: ${e.message}`); }
  };
  const handleQuestion = async (q, tpl) => {
    if (tpl) {
      const id = putTpl(tpl);
      if (id) { q.templateId = id; savedIds.set(tpl, id); }
    }
    await onQuestion(q);
  };
  const r = await writeRound({ request, llm, n: want, kind, stage, signal, log, onQuestion: handleQuestion, onSpare: saveSpare });
  // Persist any extra cross-checked templates generated beyond n so paid verified work is never wasted.
  for (const tpl of r.templates) saveSpare(tpl);
  db?.recordUsage?.({ userId, kind: stage, jobId, part, model: llm, usage: r.usage, fromCache: 0, ms: r.ms });
  r.spareDone?.then((extra) => { if (extra) db?.recordUsage?.({ userId, kind: `${stage}_spare`, jobId, part, model: llm, usage: extra, fromCache: 0, ms: 0 }); })?.catch(() => {});
  const all = [...questions, ...r.questions], u = r.usage;
  log(`${stage} ${sourceKey} level ${level}: ${all.length} of ${n} (${questions.length} from the bank), ${r.calls} calls, ${u.input ?? 0} in (${u.cached ?? 0} cached), ${u.output ?? 0} out, ${(r.ms / 1000).toFixed(1)} s, ${dollars(u.cost)}`);
  return all.length ? { questions: all, fromBank: false, usage: u, ms: r.ms, rejected: r.rejected, spareDone: r.spareDone } : null;
}

/** Builds a fresh numeric twin ($0.00 LLM, ~50 ms Python) from q.templateId with adaptive MC/open scaffolding. */
export async function makeTwin(db, q, { kind } = {}) {
  if (kind != null && !['mc', 'open'].includes(kind)) return null;
  if (!q?.templateId || !db?.getQuestionTemplate) return null;
  const entry = db.getQuestionTemplate(q.templateId);
  if (!entry?.template || entry.template.v !== 2 || typeof entry.template.python !== 'string' || !entry.template.python.trim()) return null;
  let targetKind = ['mc', 'open'].includes(kind) ? kind : null;
  if (!targetKind) {
    const wasMc = q.options?.length > 0;
    const hasFixedOpts = entry.template.options?.length > 0;
    const wasWrong = (q.result?.correct ?? q.final?.correct) === false;
    if (hasFixedOpts) targetKind = 'mc';
    else if (wasMc && wasWrong) targetKind = 'open';
    else if (!wasMc && (q.tries || 0) >= 2 && wasWrong) targetKind = 'mc';
    else targetKind = wasMc ? 'mc' : 'open';
  }
  const maxAttempts = Object.keys(entry.template.given || {}).length === 0 ? 1 : 4;
  let twin = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let made;
    try { made = await instantiate(entry.template, { kind: targetKind, index: 0 }); }
    catch { continue; }
    if (!made?.question) continue;
    twin = made.question;
    if (made.question.text !== q.text) break;
  }
  if (!twin) return null;
  db.bumpTemplateUse?.(entry.id);
  twin.templateId = entry.id;
  if (q.concepts?.length && !twin.concepts?.length) twin.concepts = q.concepts;
  if (q.job != null) twin.job = q.job;
  if (q.part != null) twin.part = q.part;
  return twin;
}

export function gradeQuizAnswer(q, body) {
  if (body.hint && !body.reveal) {
    const left = hintsLeft(q);
    if (left <= 0) return { result: null, done: false, reveal: false, isHint: true, reply: { hint: null, hintsLeft: 0, done: false } };
    const steps = Array.isArray(q.steps) ? q.steps : [];
    const idx = q.hintsUsed || 0;
    q.hintsUsed = idx + 1;
    const raw = steps.length === 1 ? maskAnswer(steps[idx], q) : steps[idx];
    const hint = vetEvents([{ type: 'text', text: raw }], { scope: {}, values: questionValues(q) }).map((e) => e.text || '').join('').trim() || raw;
    return {
      result: null, done: false, reveal: false, isHint: true,
      reply: { hint, hintsUsed: q.hintsUsed, hintsLeft: hintsLeft(q), done: false },
    };
  }
  const reveal = !!body.reveal;
  if (!reveal) q.tries = (q.tries || 0) + 1;
  const result = reveal ? { correct: false } : checkReply(q, String(body.reply || '').slice(0, 60));
  if (result.mistake) q.mistake = result.mistake.says;
  const done = result.correct || reveal || q.tries >= 2;
  const reply = {
    correct: result.correct, why: result.why || null, ...(result.fact && { fact: result.fact }),
    mistake: result.mistake?.says || null, done,
    ...(done && { answer: answerText(q), explain: vetEvents([{ type: 'text', text: q.explain }], { scope: {}, values: questionValues(q) }) }),
  };
  return { result, done, reveal, isHint: false, reply };
}
