// Quiz me: new questions of the same type, whose answers are computed by code before the student sees them. One model
// call writes a round (3 questions): each comes with a Python program that records its facts and its answer, as the
// solver's does; the harness runs every program, and a question whose program fails, or whose computed answer is not
// one of its options, is dropped. The student's reply is checked against the computed answer (a number with a
// tolerance and its unit, or an option), so a quiz never marks a correct answer wrong.
import { randomBytes } from 'node:crypto';
import { knownValues } from '../plan/numbers.mjs';
import { verifyAnswer } from './pipeline.mjs';
import { wrapSolver } from './prompts.mjs';
import { complete, parseJsonAnswer } from './provider.mjs';
import { runPython } from './python.mjs';

export const QUIZ_SYSTEM = `You write practice questions for a student who has just studied one exam question with a tutor. The
questions test the same idea and recipe with new numbers or a new situation, from the student's level up.

Return one JSON object: { "questions": [ { "text": "...", "options": ["...", ...] or [], "unit": "unit of a numeric answer, or empty",
  "python": "...", "explain": "how to solve it in 2–4 short sentences" } ] }

Rules
- Exactly the number of questions asked for, each self-contained (all the data it needs is in its text).
- Multiple choice (4 options, without letters) or open numeric (options []), as the request says.
- python: a program that computes the answer. Two helpers exist: fact(name, value, unit="", means="") records a number
  and returns it; answer(value=None, option=None, unit="") records the answer. Call fact() for every given value and
  every intermediate result your "explain" mentions. For multiple choice, compute the value, then pick the option whose
  value is closest and call answer(value, option="B"). For open questions call answer(value, unit="..."). Do not print.
  Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy.
- explain: every number in it must be one of your facts or from the question text.
- Distractors in options should be the results of the typical mistakes (wrong sign, missed conversion, wrong formula).
- Write formulas plainly in text (H2O, kJ/mol, 10^-3); maths may use $...$ TeX.`;

export function quizPrompt({ plan, solved, level, n = 3, kind = 'mixed', asked = [] }) {
  return `THE QUESTION THE STUDENT STUDIED:
${plan.source?.text || ''}
${plan.source?.options?.length ? `Options: ${plan.source.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : ''}
${plan.source?.constants ? `Data given: ${plan.source.constants}` : ''}
How it is solved: ${solved ? `${solved.big_idea}. Steps: ${(solved.steps || []).join(' / ')}. Trap: ${solved.trap}` : plan.key_sentence}
${solved?.twin ? `A twin problem used in the lesson: ${solved.twin}` : ''}
${asked.length ? `Questions already asked (do not repeat them): ${asked.map((t) => `"${t.slice(0, 120)}"`).join('; ')}` : ''}

Write ${n} questions. Level ${level} of 3 (1: same recipe, new numbers; 2: one extra step or a changed unknown; 3: the
idea in a new situation or reversed). Format: ${kind === 'mc' ? 'multiple choice' : kind === 'open' ? 'open numeric' : 'a mix of multiple choice and open numeric'}.`;
}

const L = 'ABCDEFGH';

/** Runs each question's program and keeps the questions whose answers are computed and consistent. */
export function verifyQuestions(raw) {
  const kept = [], dropped = [];
  for (const q of raw) {
    const options = Array.isArray(q.options) ? q.options.map(String).slice(0, 6) : [];
    if (!q.text || !q.python) { dropped.push({ q, why: 'missing text or program' }); continue; }
    const run = runPython(wrapSolver(q.python), { timeout: 15e3 });
    if (!run.ok) { dropped.push({ q, why: run.error }); continue; }
    let out;
    try { out = JSON.parse(run.stdout.trim().split('\n').pop()); } catch { dropped.push({ q, why: 'no output' }); continue; }
    const v = verifyAnswer({ options }, out.answer);
    if (v.problem) { dropped.push({ q, why: v.problem }); continue; }
    if (options.length && v.value == null && !out.answer.option) { dropped.push({ q, why: 'no option chosen' }); continue; }
    kept.push({ id: randomBytes(4).toString('hex'), text: String(q.text).slice(0, 1200), options, unit: String(q.unit || out.answer.unit || '').slice(0, 20),
      explain: String(q.explain || '').slice(0, 800), facts: out.facts, answer: { option: v.option, value: v.value ?? null, unit: v.unit || out.answer.unit || q.unit || '' } });
  }
  return { kept, dropped };
}

/** One round: the model writes, the code computes, failures are dropped. */
export async function makeRound({ plan, solved, llm, level = 1, n = 3, asked = [], log = console.log }) {
  const r = await complete(llm, { stage: 'quiz', system: QUIZ_SYSTEM, messages: [{ role: 'user', content: quizPrompt({ plan, solved, level, n, asked }) }],
    json: true, maxTokens: 12000, log, wait: 10 * 60e3 });
  const { questions = [] } = parseJsonAnswer(r.text);
  const { kept, dropped } = verifyQuestions(questions.slice(0, 5));
  if (dropped.length) log(`quiz: dropped ${dropped.length}: ${dropped.map((d) => d.why.split('\n')[0]).join('; ')}`);
  return { questions: kept, usage: r.usage, ms: r.ms, dropped: dropped.length };
}

const UNIT = (u) => String(u || '').toLowerCase().replace(/\s+/g, '').replace(/litres?|liters?/, 'l').replace(/^\^?°/, '').replace(/[·*]/g, '');

/** Reads the student's reply: an option letter, or a number with an optional unit ("19.7 L", "1.97e1", "19,7"). */
export function parseReply(s) {
  const t = String(s || '').trim();
  const opt = /^\(?([A-Ha-h])\)?[.)]?$/.exec(t);
  if (opt) return { option: opt[1].toUpperCase() };
  const m = /^([-−+]?\d+(?:[.,]\d+)?)(?:\s*(?:[eE]|[×x*]\s*10\^?)\s*([-−+]?\d+))?\s*(.*)$/.exec(t);
  if (!m) return null;
  const value = Number(m[1].replace(',', '.').replace('−', '-')) * 10 ** Number((m[2] || '0').replace('−', '-'));
  return Number.isFinite(value) ? { value, unit: m[3].trim() } : null;
}

/** Marks a reply against the computed answer: { correct, why } (why: 'unit' when only the unit is off). */
export function checkReply(q, reply, { tol = 0.02 } = {}) {
  const r = parseReply(reply);
  if (!r) return { correct: false, why: 'unreadable' };
  if (q.options.length) {
    if (r.option) return { correct: r.option === q.answer.option, given: r.option };
    // A number given for a multiple-choice question: the option it matches.
    const k = q.options.findIndex((o) => { const p = parseReply(o); return p?.value != null && Math.abs(p.value - r.value) <= tol * Math.max(Math.abs(p.value), 1e-12); });
    return k >= 0 ? { correct: L[k] === q.answer.option, given: L[k] } : { correct: false, why: 'not an option' };
  }
  if (r.value == null || q.answer.value == null) return { correct: false, why: 'unreadable' };
  const close = Math.abs(r.value - q.answer.value) <= tol * Math.max(Math.abs(q.answer.value), 1e-12);
  if (close && r.unit && q.unit && UNIT(r.unit) !== UNIT(q.unit)) return { correct: false, why: 'unit' };
  // The right digits at the wrong power of ten: a conversion slip worth naming.
  const ratio = r.value / q.answer.value, p10 = Math.round(Math.log10(Math.abs(ratio)));
  if (!close && p10 && Math.abs(ratio / 10 ** p10 - 1) <= tol) return { correct: false, why: 'power of ten' };
  return { correct: close };
}

/** The values a question's explanation may show: its facts and its own numbers. */
export const questionValues = (q) => knownValues({ facts: q.facts, source: { text: q.text, options: q.options } }).values;

/** What the student is sent: never the answer or the program's facts. */
export const publicQuestion = ({ id, text, options, unit }) => ({ id, text, options, unit });
