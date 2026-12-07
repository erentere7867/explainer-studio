// Quiz me: new questions of the same type, whose answers are computed by code before the student sees them. One model
// call writes a round (3 questions): each comes with a Python program that records its facts and its answer, as the
// solver's does, and what typical mistakes give (mistake(name, value, says)); the harness runs every program, and a
// question whose program fails, or whose computed answer is not one of its options, is dropped. The student's reply is
// checked against the computed answer (a number with a tolerance and its unit, or an option), so a quiz never marks a
// correct answer wrong; a wrong reply that is what a computed mistake gives is told which mistake that is ("That is
// what you get if the 25.0 mL is not converted to litres"), so the diagnosis is computed too, never guessed.
import { randomBytes } from 'node:crypto';
import { knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { verifyAnswer } from './solve.mjs';
import { wrapSolver } from './prompts.mjs';
import { LETTERS } from '../shared/text.mjs';
import { inUnit, sameUnit, unitFactors, unitKey } from '../shared/units.mjs';
import { capHit, complete, mergeUsage, parseJsonAnswer } from './provider.mjs';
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
- Write formulas plainly in text (H2O, kJ/mol, 10^-3); maths may use $...$ TeX.
- Optional template (for quantitative questions, so fresh variations can be instantiated in code): you may also include
  "params": { "<name>": { "min": number, "max": number, "decimals": int } | { "choices": [val, ...] } },
  "text_tpl": "question text with {name} placeholders", and "explain_tpl": "explanation with {name} placeholders",
  where "python" reads P["name"] (P is pre-populated from params). Still always include concrete "text", "options",
  and "explain" matching the default/sample values.`;

function quizPrompt({ plan, solved, level, n = 3, kind = 'mixed', asked = [], focus = [] }) {
  return `THE QUESTION THE STUDENT STUDIED:
${plan.source?.text || ''}
${plan.source?.options?.length ? `Options: ${plan.source.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : ''}
${plan.source?.constants ? `Data given: ${plan.source.constants}` : ''}
How it is solved: ${solved ? `${solved.big_idea}. Steps: ${(solved.steps || []).join(' / ')}. Trap: ${solved.trap}` : plan.key_sentence}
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
  const kept = [], dropped = [], refused = [], templates = [];
  let proposed = 0;
  const prepped = raw.map((q) => {
    const specs = cleanParamSpecs(q?.params);
    const defaults = specs ? defaultParams(specs) : null;
    const rawText = q?.text || (specs && q?.text_tpl ? q.text_tpl : '');
    const text = defaults && /\{[A-Za-z_]\w*\}/.test(rawText) ? interpolate(rawText, defaults, specs) : rawText;
    const rawExplain = q?.explain || (specs && q?.explain_tpl ? q.explain_tpl : '');
    const explain = defaults && /\{[A-Za-z_]\w*\}/.test(rawExplain) ? interpolate(rawExplain, defaults, specs) : rawExplain;
    let py = q?.python || '';
    if (defaults && py && (/\bP\s*\[|\bP\.get\s*\(/.test(py)) && !/^\s*P\s*=/m.test(py)) {
      py = `P = ${JSON.stringify(defaults)}\n${py}`;
    }
    return { q, text, explain, py };
  });
  const runs = await Promise.all(prepped.map(({ text, py }) => (text && py ? runPythonAsync(program(py), { timeout: 15e3 }) : null)));
  prepped.forEach(({ q, text, explain }, i) => {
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
    if (q.unit && out.answer.unit && !sameUnit(q.unit, out.answer.unit)) return dropped.push({ q, why: `unit is ${q.unit}, the program computes ${out.answer.unit}` });
    const unit = String(out.answer.unit || q.unit || '').slice(0, 20);
    const kept1 = { id: randomBytes(4).toString('hex'), text: String(text).slice(0, 1200), options, unit,
      explain: String(explain).slice(0, 800), facts: out.facts, answer: { option: v.option, value: v.value ?? null, unit: v.unit || unit } };
    proposed += Array.isArray(made) ? made.length : 0;
    const verifiedQ = { ...kept1, mistakes: vetMistakes(made, kept1, { refused }) };
    kept.push(verifiedQ);
    const tpl = extractTemplate(q, verifiedQ);
    if (tpl) templates.push(tpl);
  });
  return { kept, dropped, proposed, refused, templates };
}

// ── parameterized procedural question templates ───────────────────────────────────────────────────────────────

function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
  let h = 2166136261;
  for (const ch of String(seed ?? 0)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function mulberry32(seed) {
  let a = hashSeed(seed);
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cleanParamSpecs(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
  const entries = Object.entries(params);
  if (!entries.length) return null;
  const clean = {};
  for (const [name, spec] of entries) {
    if (!/^[A-Za-z_]\w*$/.test(name) || !spec || typeof spec !== 'object') return null;
    if (Array.isArray(spec.choices)) {
      const choices = spec.choices.filter((c) => (typeof c === 'number' ? Number.isFinite(c) : typeof c === 'string' || typeof c === 'boolean'));
      if (!choices.length || choices.length !== spec.choices.length) return null;
      clean[name] = { choices };
    } else if (typeof spec.min === 'number' && Number.isFinite(spec.min) && typeof spec.max === 'number' && Number.isFinite(spec.max) && spec.max >= spec.min) {
      clean[name] = {
        min: spec.min,
        max: spec.max,
        ...(Number.isInteger(spec.decimals) ? { decimals: Math.max(0, Math.min(10, spec.decimals)) } : {}),
      };
    } else {
      return null;
    }
  }
  return clean;
}

function defaultParams(specs) {
  const out = {};
  for (const [name, spec] of Object.entries(specs)) {
    if (spec.choices) {
      out[name] = spec.choices[0];
    } else {
      const dec = spec.decimals ?? 2;
      out[name] = Number(((spec.min + spec.max) / 2).toFixed(dec));
    }
  }
  return out;
}

const formatParam = (val, spec) => (typeof val === 'number' && Number.isInteger(spec?.decimals) ? val.toFixed(spec.decimals) : String(val));

const interpolate = (str, values, specs = {}) => String(str || '').replace(/\{([A-Za-z_]\w*)\}/g,
  (m, k) => (Object.hasOwn(values, k) ? formatParam(values[k], specs[k]) : m));

function sampleParams(specs, defaults, rng, { avoidDefaults = true } = {}) {
  const out = {};
  const entries = Object.entries(specs);
  for (const [name, spec] of entries) {
    if (spec.choices) {
      const c = spec.choices;
      if (c.length === 1) { out[name] = c[0]; continue; }
      let pick = c[Math.floor(rng() * c.length)];
      if (avoidDefaults && pick === defaults[name] && c.length > 1) {
        const alt = c.filter((x) => x !== defaults[name]);
        pick = alt[Math.floor(rng() * alt.length)];
      }
      out[name] = pick;
    } else {
      const dec = spec.decimals ?? 2;
      const step = 10 ** -dec;
      let val = defaults[name];
      for (let t = 0; t < 5; t++) {
        const raw = spec.min + rng() * (spec.max - spec.min);
        val = Math.min(spec.max, Math.max(spec.min, Number(raw.toFixed(dec))));
        if (!avoidDefaults || val !== defaults[name] || spec.max - spec.min < step) break;
      }
      out[name] = val;
    }
  }
  // If every param still landed on defaults and at least one param has room to differ, nudge one.
  if (avoidDefaults && entries.every(([k]) => out[k] === defaults[k])) {
    for (const [name, spec] of entries) {
      if (spec.choices && spec.choices.length > 1) {
        const alt = spec.choices.filter((x) => x !== defaults[name]);
        out[name] = alt[Math.floor(rng() * alt.length)];
        break;
      }
      if (!spec.choices) {
        const dec = spec.decimals ?? 2;
        const step = 10 ** -dec;
        if (spec.max - spec.min >= step) {
          const up = Number((defaults[name] + step).toFixed(dec));
          const down = Number((defaults[name] - step).toFixed(dec));
          out[name] = up <= spec.max ? up : down >= spec.min ? down : out[name];
          if (out[name] !== defaults[name]) break;
        }
      }
    }
  }
  return out;
}

/** Extracts a serializable parameterized template from a raw LLM question + its verified output, or null. */
export function extractTemplate(rawQ, verifiedQ) {
  if (!rawQ || typeof rawQ !== 'object') return null;
  const specs = cleanParamSpecs(rawQ.params);
  if (!specs) return null;
  if (typeof rawQ.text_tpl !== 'string' || !rawQ.text_tpl.trim()) return null;
  if (typeof rawQ.python !== 'string' || !rawQ.python.trim()) return null;
  return {
    text_tpl: String(rawQ.text_tpl).slice(0, 1200),
    explain_tpl: String(rawQ.explain_tpl || rawQ.explain || verifiedQ?.explain || '').slice(0, 800),
    python: String(rawQ.python),
    params: specs,
    unit: String(verifiedQ?.unit ?? rawQ.unit ?? '').slice(0, 20),
    kind: verifiedQ?.options?.length ? 'mc' : 'open',
    sample_options: Array.isArray(rawQ.options) ? rawQ.options.map(String).slice(0, 6) : [],
  };
}

/**
 * Deterministically instantiates a new verified question from a parameterized template without calling an LLM.
 * Retries up to 4 additional seeds if the text matches `avoidTexts` or Python/verification fails; returns null if all fail.
 */
export async function instantiateTemplate(tpl, { seed = Date.now(), avoidTexts = [] } = {}) {
  if (!tpl || typeof tpl !== 'object') return null;
  const specs = cleanParamSpecs(tpl.params);
  if (!specs || typeof tpl.python !== 'string' || !tpl.python.trim()) return null;
  const textTpl = tpl.text_tpl || tpl.text;
  if (typeof textTpl !== 'string' || !textTpl.trim()) return null;
  const explainTpl = tpl.explain_tpl || tpl.explain || '';
  const defaults = defaultParams(specs);
  const baseSeed = hashSeed(seed);
  const avoid = Array.isArray(avoidTexts) ? avoidTexts : [];
  const isMc = tpl.kind ? tpl.kind === 'mc' : Boolean(tpl.options?.length || tpl.sample_options?.length);
  const refOpts = Array.isArray(tpl.sample_options) && tpl.sample_options.length ? tpl.sample_options
    : Array.isArray(tpl.options) ? tpl.options : [];
  const tplUnit = String(tpl.unit || '').trim();

  for (let attempt = 0; attempt <= 4; attempt++) {
    const attemptSeed = attempt === 0 ? baseSeed : (baseSeed + Math.imul(attempt, 0x9E3779B9)) >>> 0;
    const rng = mulberry32(attemptSeed);
    const sampled = sampleParams(specs, defaults, rng, { avoidDefaults: attempt === 0 });
    const text = interpolate(textTpl, sampled, specs).slice(0, 1200);
    if (avoid.some((t) => sameText(t, text))) continue;
    const explain = interpolate(explainTpl, sampled, specs).slice(0, 800);

    const py = `P = ${JSON.stringify(sampled)}\n${tpl.python}`;
    const run = await runPythonAsync(program(py), { timeout: 15e3 });
    if (!run.ok) continue;
    let out, made;
    try {
      const lines = run.stdout.trim().split('\n');
      out = JSON.parse(lines.at(-1));
      made = JSON.parse(lines.at(-2)).mistakes;
    } catch { continue; }

    if (tplUnit && out.answer?.unit && !sameUnit(tplUnit, out.answer.unit)) continue;
    const unit = String(out.answer?.unit || tplUnit || '').slice(0, 20);

    if (isMc) {
      const ansVal = out.answer?.value;
      if (typeof ansVal !== 'number' || !Number.isFinite(ansVal)) continue;
      const optUnit = refOpts.length ? (refOpts.map((o) => parseReply(o)?.unit).find(Boolean) || '') : unit;
      const fmtOpt = (val) => `${+Number(val).toPrecision(4)}${optUnit ? ` ${optUnit}` : ''}`;
      const ansText = fmtOpt(ansVal);
      const qVals = knownValues({ facts: out.facts, source: { text } }).values;
      const distinct = (val, chosen) => Number.isFinite(val) && !near(val, ansVal, 0.025) && fmtOpt(val) !== ansText
        && chosen.every((c) => !near(val, c, 0.025) && fmtOpt(val) !== fmtOpt(c));

      const numericMistakes = (Array.isArray(made) ? made : []).filter((m) => typeof m?.value === 'number' && Number.isFinite(m.value));
      // Prefer mistakes whose explanation only uses numbers present in the instantiated question text/facts.
      const cleanMistakes = numericMistakes.filter((m) => {
        const says = String(m.says || '').trim();
        return says && says.length <= 160 && !numbersIn(says).some((t) => !matchNumber(t, qVals).ok);
      });
      const distractors = [];
      for (const m of [...cleanMistakes, ...numericMistakes]) {
        if (distractors.length >= 3) break;
        if (distinct(m.value, distractors)) distractors.push(m.value);
      }
      if (distractors.length < 3) {
        const fallbacks = ansVal !== 0
          ? [...[10, 0.1, 2, 0.5, 100, 0.01, 1.5, 0.25, 4, 0.2, 3, -1, -2, -0.5].map((f) => ansVal * f), ansVal + 1, ansVal - 1, ansVal + 2]
          : [1, -1, 2, 0.5, 10, -10];
        for (const cand of fallbacks) {
          if (distractors.length >= 3) break;
          if (distinct(cand, distractors)) distractors.push(cand);
        }
      }
      if (distractors.length < 3) continue;

      const items = [{ text: ansText, isAns: true }, ...distractors.map((val) => ({ text: fmtOpt(val), isAns: false }))];
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
      const options = items.map((x) => x.text);
      const option = L[items.findIndex((x) => x.isAns)];
      const kept1 = { id: randomBytes(4).toString('hex'), text, options, unit, explain, facts: out.facts,
        answer: { option, value: ansVal, unit }, fromTemplate: true };
      return { ...kept1, mistakes: vetMistakes(made, kept1) };
    }

    const v = verifyAnswer({ options: [] }, out.answer);
    if (v.problem) continue;
    const kept1 = { id: randomBytes(4).toString('hex'), text, options: [], unit, explain, facts: out.facts,
      answer: { option: null, value: v.value ?? null, unit: v.unit || unit }, fromTemplate: true };
    return { ...kept1, mistakes: vetMistakes(made, kept1) };
  }
  return null;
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
  const capped = (x) => capHit(x.finish);
  if (capped(r)) {
    log(`${stage}: hit its 16000-token cap${r.text ? '' : ' with no answer'} (the thinking used the room), asking again with 32000`);
    const first = r;
    r = mergeUsage(await ask(32000), first);
    if (capped(r)) throw new Error(`${stage}: capped twice, not using a cut answer`);
  }
  const { questions = [] } = parseJsonAnswer(r.text);
  const { kept, dropped, proposed, refused, templates } = await verifyQuestions(questions.slice(0, 5));
  if (dropped.length) log(`${stage}: dropped ${dropped.length}: ${dropped.map((d) => d.why.split('\n')[0]).join('; ')}`);
  if (refused.length) log(`${stage}: mistakes not named: ${refused.join('; ')}`);
  return { questions: kept, templates, usage: r.usage, ms: r.ms, dropped: dropped.length, mistakes: kept.reduce((a, q) => a + q.mistakes.length, 0), proposed };
}

// Units as students type them (delegated to shared engine/shared/units.mjs: compound units with parentheses & °C/°F).
export { inUnit, sameUnit, unitFactors, unitKey };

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

/** Instantiates up to `n` fresh verified questions from `question_bank` ($0.00, <50 ms), recording bank usage if enough pass. */
export async function drawFromBank(db, { userId, jobId, part, sourceKey, concepts, level, n, min = n, asked = [], limit = 10 }) {
  if (!db?.findQuestionTemplates) return null;
  const t0 = Date.now(), tpls = db.findQuestionTemplates({ sourceKey, concepts, level, limit });
  if (!tpls.length) return null;
  const questions = [], avoid = [...asked], maxTries = Math.max(tpls.length, n * 2);
  for (let i = 0; i < maxTries && questions.length < n; i++) {
    const entry = tpls[i % tpls.length];
    const q = await instantiateTemplate(entry.template, { seed: Date.now() + i * 7919 + questions.length * 101, avoidTexts: avoid });
    if (!q) continue;
    db.bumpTemplateUse(entry.id);
    avoid.push(q.text);
    questions.push(q);
  }
  if (questions.length < min) return null;
  const ms = Date.now() - t0;
  db.recordUsage({ userId, kind: 'quiz_bank', jobId, part, model: 'question-bank', fromCache: 1, usd: 0, ms });
  return { questions, ms };
}
