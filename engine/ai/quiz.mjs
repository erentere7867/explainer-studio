// Quiz me: new questions of the same type, whose answers are computed by code before the student sees them. One model
// call writes a round (3 questions): each comes with a Python program that records its facts and its answer, as the
// solver's does, and what typical mistakes give (mistake(name, value, says)); the harness runs every program, and a
// question whose program fails, or whose computed answer is not one of its options, is dropped. The student's reply is
// checked against the computed answer (a number with a tolerance and its unit, or an option), so a quiz never marks a
// correct answer wrong; a wrong reply that is what a computed mistake gives is told which mistake that is ("That is
// what you get if the 25.0 mL is not converted to litres"), so the diagnosis is computed too, never guessed.
import { randomBytes } from 'node:crypto';
import { knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { verifyAnswer } from './pipeline.mjs';
import { wrapSolver } from './prompts.mjs';
import { complete, parseJsonAnswer } from './provider.mjs';
import { runPythonAsync } from './python.mjs';

const QUIZ_SYSTEM = `You write practice questions for a student who has studied one exam question with a tutor. The questions
test the same idea and recipe with new numbers or a new situation, from the student's level up.

Return one JSON object: { "questions": [ { "text": "...", "options": ["...", ...] or [], "unit": "unit of a numeric answer, or empty",
  "python": "...", "explain": "how to solve it in 2–4 short sentences" } ] }

Rules
- Exactly the number of questions asked for, each self-contained (all the data it needs is in its text).
- Multiple choice (4 options, without letters) or open numeric (options []), as the request says.
- python: a program that computes the answer. Three helpers exist: fact(name, value, unit="", means="") records a number
  and returns it; answer(value=None, option=None, unit="") records the answer; mistake(name, value, says) records what a
  typical mistake gives. Call fact() for every given value and every intermediate result your "explain" mentions. For
  multiple choice, compute the value, then pick the option whose value is closest and call answer(value, option="B").
  For open questions call answer(value, unit="..."). Do not print.
  Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy.
- Mistakes: for 2–3 mistakes students really make on the question (a unit not converted, a wrong sign, the wrong
  formula, a step left out), compute in the program the result the mistake gives, in the answer's unit, and record it:
  mistake("mL_not_L", n_wrong, "the 25.0 mL is not converted to litres"). The text completes "That is what you get
  if …"; its numbers come from the question text. In multiple choice the wrong options are these results, written
  like the right one.
- explain: every number in it must be one of your facts or from the question text.
- Write formulas plainly in text (H2O, kJ/mol, 10^-3); maths may use $...$ TeX.`;

function quizPrompt({ plan, solved, level, n = 3, kind = 'mixed', asked = [], focus = [] }) {
  return `THE QUESTION THE STUDENT STUDIED:
${plan.source?.text || ''}
${plan.source?.options?.length ? `Options: ${plan.source.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : ''}
${plan.source?.constants ? `Data given: ${plan.source.constants}` : ''}
How it is solved: ${solved ? `${solved.big_idea}. Steps: ${(solved.steps || []).join(' / ')}. Trap: ${solved.trap}` : plan.key_sentence}
${solved?.twin ? `A twin problem used in the lesson: ${solved.twin}` : ''}
${asked.length ? `Questions already asked (do not repeat them): ${asked.map((t) => `"${t.slice(0, 120)}"`).join('; ')}` : ''}
${focus.length ? `This is a spaced review, a day or more after the lesson: ask what shows whether these ideas stuck: ${focus.join(', ')}.\n` : ''}
Write ${n} question${n === 1 ? '' : 's'}. Level ${level} of 3 (1: same recipe, new numbers; 2: one extra step or a changed unknown; 3: the
idea in a new situation or reversed). Format: ${kind === 'mc' ? 'multiple choice' : kind === 'open' ? 'open numeric' : 'a mix of multiple choice and open numeric'}.`;
}

const L = 'ABCDEFGH';
// The quiz programs' third helper (fact() and answer() are the solver's, prompts.mjs), printed on a line of its own
// before the solver's last line.
const MISTAKE = `_mistakes = []
def mistake(name, value, says):
    try:
        v = float(value)
    except (TypeError, ValueError):
        v = str(value)
    _mistakes.append({"name": str(name), "value": v, "says": str(says)})
    return value
`;
const MISTAKES_OUT = `
import json as _json
print(_json.dumps({"mistakes": _mistakes}))
`;
const program = (code) => wrapSolver(MISTAKE + code + MISTAKES_OUT);

/** a within `tol` of b, relative to b (the marking's own rule). */
const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(b), 1e-12);
const optionValue = (o) => parseReply(o)?.value ?? null;
const sameText = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/**
 * The mistakes a question keeps: a computed result that is not the answer, said with numbers of the question only; in
 * multiple choice only those whose result is one of the wrong options, each tied to its option. Two mistakes with
 * the same result cannot tell the student which one they made: neither is named. `refused` collects why the others
 * were not kept (the prompt is tuned on it).
 */
export function vetMistakes(list, q, { tol = 0.02, refused = [] } = {}) {
  const values = questionValues(q), ok = [];
  const why = (m) => {
    const says = String(m?.says || '').trim().replace(/^(?:that is what you get )?if\s+/i, '').replace(/[.\s]+$/, '');
    if (!says || says.length > 160) return 'no text, or too long';
    if (numbersIn(says).some((t) => !matchNumber(t, values).ok)) return 'a number not in the question';
    let option = null;
    if (typeof m.value === 'number') {
      if (!Number.isFinite(m.value)) return 'not a number';
      if (q.answer.value != null && near(m.value, q.answer.value, tol)) return 'gives the right answer';
      if (q.options.length) {
        const k = q.options.findIndex((o) => optionValue(o) != null && near(optionValue(o), m.value, tol));
        if (k < 0) return 'no option gives it';
        if (L[k] === q.answer.option) return 'gives the right option';
        option = L[k];
      }
    } else {
      const k = q.options.findIndex((o) => sameText(o, m.value)); // a text result: an option written the same way
      if (k < 0 || L[k] === q.answer.option) return 'no wrong option says it';
      option = L[k];
    }
    ok.push({ name: String(m.name || '').slice(0, 40), value: m.value, says, ...(option && { option }) });
    return null;
  };
  for (const m of Array.isArray(list) ? list : []) { const w = why(m); if (w) refused.push(`${m?.name} (${w})`); }
  const clash = (a, b) => (a.option ? a.option === b.option : typeof b.value === 'number' && near(a.value, b.value, tol));
  return ok.filter((m) => { const twin = ok.some((x) => x !== m && clash(m, x)); if (twin) refused.push(`${m.name} (the same result as another)`); return !twin; });
}

/** Runs each question's program and keeps the questions whose answers are computed and consistent (proposed: how many
 * mistakes their programs computed; refused: the ones not kept, and why). */
export async function verifyQuestions(raw) {
  const kept = [], dropped = [], refused = [];
  let proposed = 0;
  const runs = await Promise.all(raw.map((q) => (q?.text && q?.python ? runPythonAsync(program(q.python), { timeout: 15e3 }) : null)));
  raw.forEach((q, i) => {
    const options = Array.isArray(q?.options) ? q.options.map(String).slice(0, 6) : [];
    const run = runs[i];
    if (!run) return dropped.push({ q, why: 'missing text or program' });
    if (!run.ok) return dropped.push({ q, why: run.error });
    let out, made;
    try {
      const lines = run.stdout.trim().split('\n');
      out = JSON.parse(lines.at(-1));
      made = JSON.parse(lines.at(-2)).mistakes;
    } catch { return dropped.push({ q, why: 'no output' }); }
    const v = verifyAnswer({ options }, out.answer);
    if (v.problem) return dropped.push({ q, why: v.problem });
    if (options.length && v.value == null && !out.answer.option) return dropped.push({ q, why: 'no option chosen' });
    if (q.unit && out.answer.unit && !sameUnit(q.unit, out.answer.unit)) return dropped.push({ q, why: `unit is ${q.unit}, the program computes ${out.answer.unit}` });
    const unit = String(out.answer.unit || q.unit || '').slice(0, 20);
    const kept1 = { id: randomBytes(4).toString('hex'), text: String(q.text).slice(0, 1200), options, unit,
      explain: String(q.explain || '').slice(0, 800), facts: out.facts, answer: { option: v.option, value: v.value ?? null, unit: v.unit || unit } };
    proposed += Array.isArray(made) ? made.length : 0;
    kept.push({ ...kept1, mistakes: vetMistakes(made, kept1, { refused }) });
  });
  return { kept, dropped, proposed, refused };
}

/** One round: the model writes, the code computes, failures are dropped. `stage` names the call (quiz, review); `focus`
 * names the ideas a review is about. */
export async function makeRound({ plan, solved, llm, level = 1, n = 3, kind = 'mixed', asked = [], focus = [], stage = 'quiz', log = console.log }) {
  const ask = (maxTokens) => complete(llm, { stage, system: QUIZ_SYSTEM, messages: [{ role: 'user', content: quizPrompt({ plan, solved, level, n, kind, asked, focus }) }],
    json: true, maxTokens, effort: 'low', log, wait: 10 * 60e3 });
  let r = await ask(16000);
  // A capped answer (on Gemini the cap is shared with the thinking, so a hard round can be mostly thought) is cut off
  // inside the JSON; the repair in parseJsonAnswer would close it silently, keeping questions whose programs are cut.
  // It is asked again with twice the room instead, and never parsed when still capped: a cut program that still runs
  // could compute a wrong answer, and verification cannot tell.
  const capped = (x) => x.finish && /length|max_tokens/i.test(x.finish);
  if (capped(r)) {
    log(`${stage}: hit its 16000-token cap${r.text ? '' : ' with no answer'} (the thinking used the room), asking again with 32000`);
    const first = r;
    r = await ask(32000);
    for (const k of ['input', 'output', 'thinking', 'cached', 'cost']) if (r.usage[k] != null || first.usage[k] != null) r.usage[k] = (r.usage[k] || 0) + (first.usage[k] || 0);
    r.ms += first.ms;
    if (capped(r)) throw new Error(`${stage}: capped twice, not using a cut answer`);
  }
  const { questions = [] } = parseJsonAnswer(r.text);
  const { kept, dropped, proposed, refused } = await verifyQuestions(questions.slice(0, 5));
  if (dropped.length) log(`${stage}: dropped ${dropped.length}: ${dropped.map((d) => d.why.split('\n')[0]).join('; ')}`);
  if (refused.length) log(`${stage}: mistakes not named: ${refused.join('; ')}`);
  return { questions: kept, usage: r.usage, ms: r.ms, dropped: dropped.length, mistakes: kept.reduce((a, q) => a + q.mistakes.length, 0), proposed };
}

// Units as students type them: spacing, "litre" and the degree sign do not matter; SI prefixes convert factor by
// factor, powers included ("1000 cm^3" is 0.001 m^3). Single letters keep their case (M molar, m metre).
const PREFIX = { G: 1e9, M: 1e6, k: 1e3, d: 1e-1, c: 1e-2, m: 1e-3, µ: 1e-6, μ: 1e-6, u: 1e-6, n: 1e-9, p: 1e-12 };
function unitFactors(u) {
  const s = String(u || '').normalize('NFKC').replace(/[−–]/g, '-').replace(/litres?|liters?/gi, 'L').replace(/^\^?°/, '')
    .replace(/[·*×]/g, ' ').replace(/\s*\/\s*/g, ' /').trim();
  const f = {};
  for (const tok of s.split(/\s+/).filter(Boolean)) {
    const m = /^(\/?)([A-Za-zµμ]+)(?:\^?(-?\d+))?$/.exec(tok);
    if (!m) return null;
    const name = m[2];
    f[name] = (f[name] || 0) + (m[1] ? -1 : 1) * Number(m[3] ?? 1);
  }
  return Object.fromEntries(Object.entries(f).filter(([, p]) => p));
}
const unitKey = (u) => {
  const f = unitFactors(u);
  return f && Object.keys(f).sort().map((k) => `${k}^${f[k]}`).join(' ');
};
const sameUnit = (a, b) => unitKey(a) === unitKey(b);
/** A reply's value in the question's unit, or null when it is written in another unit. */
function inUnit(r, unit) {
  const a = unitFactors(r.unit), b = unitFactors(unit);
  if (!a || !b) return null;
  if (!Object.keys(a).length || !Object.keys(b).length) return r.value; // a unitless reply is read in the question's unit
  if (unitKey(r.unit) === unitKey(unit)) return r.value;
  if (Object.keys(a).length !== Object.keys(b).length) return null;
  let factor = 1;
  const left = new Map(Object.entries(b));
  for (const [an, ap] of Object.entries(a)) {
    if (left.get(an) === ap) { left.delete(an); continue; }
    const found = [...left].find(([bn, bp]) => bp === ap && ((an.length === bn.length + 1 && an.slice(1) === bn) || (bn.length === an.length + 1 && bn.slice(1) === an)));
    if (!found) return null;
    const [bn] = found, prefixed = an.length > bn.length ? an : bn, base = an.length > bn.length ? bn : an, p = PREFIX[prefixed[0]];
    if (!p || prefixed.slice(1) !== base) return null;
    factor *= (an.length > bn.length ? p : 1 / p) ** ap;
    left.delete(bn);
  }
  return left.size ? null : r.value * factor;
}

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

/**
 * Marks a reply against the computed answer: { correct, why, given, mistake }. why: 'unit' when only the unit is off,
 * 'mistake' when the reply is what a computed mistake gives (mistake: { name, says }; compared in the question's unit,
 * so never for a reply in another unit), 'power of ten' for the right digits at the wrong power of ten.
 */
export function checkReply(q, reply, { tol = 0.02 } = {}) {
  const r = parseReply(reply);
  if (!r) return { correct: false, why: 'unreadable' };
  const named = (m) => (m ? { why: 'mistake', mistake: { name: m.name, says: m.says } } : {});
  if (q.options.length) {
    let given = r.option;
    if (!given) { // a number given for a multiple-choice question: the option it matches
      const k = q.options.findIndex((o) => optionValue(o) != null && near(r.value, optionValue(o), tol));
      if (k < 0) return { correct: false, why: 'not an option' };
      given = L[k];
    }
    const correct = given === q.answer.option;
    return { correct, given, ...(!correct && named(q.mistakes?.find((m) => m.option === given))) };
  }
  if (r.value == null || q.answer.value == null) return { correct: false, why: 'unreadable' };
  const v = inUnit(r, q.unit), ans = q.answer.value;
  if (v != null && near(v, ans, tol)) return { correct: true };
  if (near(r.value, ans, tol)) return { correct: false, why: 'unit' }; // the number is right, its unit is not
  if (v == null) return { correct: false };
  const m = q.mistakes?.find((x) => typeof x.value === 'number' && near(v, x.value, tol));
  if (m) return { correct: false, ...named(m) };
  // The right digits at the wrong power of ten: a conversion slip worth naming.
  const ratio = v / ans, p10 = Math.round(Math.log10(Math.abs(ratio)));
  if (p10 && Math.abs(ratio / 10 ** p10 - 1) <= tol) return { correct: false, why: 'power of ten' };
  return { correct: false };
}

/** The values a question's explanation may show: its facts and its own numbers. */
export const questionValues = (q) => knownValues({ facts: q.facts, source: { text: q.text, options: q.options } }).values;

/** The answer as the student is shown it once a question is done: "B) 0.0025 mol" or "0.0025 mol". */
export const answerText = (q) => (q.answer.option ? `${q.answer.option}) ${q.options[L.indexOf(q.answer.option)]}`
  : `${+Number(q.answer.value).toPrecision(4)}${q.unit ? ` ${q.unit}` : ''}`);

/** What the student is sent: never the answer, the program's facts or its mistakes. */
export const publicQuestion = ({ id, text, options, unit }) => ({ id, text, options, unit });
