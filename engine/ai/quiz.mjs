// Practice questions written as programs. The model writes each question as a template with a program; everything a
// student sees (the givens, the answer, the choices, the worked steps) comes from running that program, an independent
// solve must reach the same answer before the question is shown, and the template is kept so later rounds with new
// numbers cost nothing and are checked the same way.
import { createHash, randomBytes } from 'node:crypto';
import { evalExpr, exprNames } from '../plan/components.mjs';
import { knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { diagnoseReply, near, parseReply } from '../shared/answer-check.mjs';
import { LETTERS, formatOptions } from '../shared/text.mjs';
import { inUnit } from '../shared/units.mjs';
import { leaked, workedNumbers } from './check.mjs';
import { atEffort, lineSplitter, parseJsonAnswer, stream } from './provider.mjs';
import { runPythonAsync } from './python.mjs';

export const QUESTION_SYSTEM = `You write practice questions for a STEM student as small programs: every number the student sees comes from running the program. Write JSON Lines, one question per line, nothing else:
{"text":"How many moles of water are in {{mass}} g of water? (H = 1.008, O = 16.00)","given":{"mass":[20,90,1]},"steps":["Molar mass of water: 2 × 1.008 + 16.00 = {{molar_mass}} g/mol.","Moles = {{mass}} g ÷ {{molar_mass}} g/mol = {{moles}} mol."],"python":"molar_mass = 2*1.008 + 16.00\\nmoles = mass / molar_mass\\nmistake('one_h', mass / (1.008 + 16.00), 'used one hydrogen atom in the molar mass')\\nmistake('flipped', molar_mass / mass, 'divided the molar mass by the mass')\\nmistake('molar_mass_only', molar_mass, 'gave the molar mass instead of the moles')\\nanswer(moles, unit='mol')","concepts":["molar mass","moles"]}
- text: the question as the student reads it, self-contained, with each quantity that varies written once as {{name}}. Constants and fixed data (atomic masses, g, c) are typed as digits. A value the program works out from them (a component, a converted unit) may be shown as {{name}} too. Math in $...$.
- given: each {{name}} as [lowest, highest, step], a realistic range where every combination makes sense (an actual yield below the theoretical one, a smaller mass of a reagent than of the sample…). Names are lower-case words, never Python keywords or built-ins (not yield, sum, min, lambda).
- steps: 2–4 short worked steps, written before the program, the last one reaching the answer. A {{name}} in a step is a given or a value the program assigns; any other number in a step is a constant from the text, written as the text has it (2 × 16.00 and 2 × 9.8, never 32.00 or 19.6). A small expression of them ({{n-1}}, {{a*x0+b}}) is worked out for you.
- python: the program that computes the steps, in their order: assign every {{name}} the steps use to a variable of that exact name. The givens already exist as variables; never assign to them. Everything in math is imported (sqrt, cos, pi…); import sympy or fractions if needed. Three mistake(name, value, says) for real student slips computed from the same givens ("says" finishes "That is what you get if you…"), and last answer(value, unit). fact(name, value, unit) gives a shown value a unit. No print, no comments.
- A question answered by a choice (which reagent is limiting, which expression is the derivative): add "options" (2–4 choices); the program gets them as the list "options" and decides in code, then answer(choice=options[k]); a mistake's value is then the option a slip leads to. Numeric questions have no "options": the app builds the choices from your mistakes.
- A symbolic result (a derivative, an integral) is best asked as its value at given numbers; as a choice question, compute it with sympy and pick the option equal to it.
- concepts: 1–3 lower-case concept names. One idea per question; no question that needs a figure.`;

const VERIFY_SYSTEM = `Solve the question independently, from first principles, with one short Python program. Reply with JSON {"python": "..."}.
In the program compute the answer and call answer(value, unit="...") for a numeric answer, or answer(choice="...") with the exact text of the right choice. If the question is impossible, ambiguous or self-contradictory as written (an actual yield above the theoretical one, missing data), call invalid("why") instead. Everything in math is imported; sympy and fractions may be imported. No print.`;

const MAX = { questions: 8, steps: 4, options: 4, given: 4 };
const POSITIVE = /^(?:[pnµμmckM]?(?:m|g|L|l|mol|s|Hz)|K|min|h|days?|years?|atoms?|molecules?|cm\^?[23]|m\^?[23]|dm\^?3|in|ft)$/;
const bare = (s) => String(s ?? '').toLowerCase().replace(/\$|\\[,;! ]|\\left|\\right|\s+/g, '');
const sameChoice = (option, choice) => choice != null && bare(option) === bare(choice);
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// A TeX command escaped twice in JSON ("\\\\cos") arrives as "\\cos", a line break in TeX: read it as meant.
const tex = (s, n) => clean(s, n).replace(/\\\\(?=[A-Za-z])/g, '\\');
const hash = (s) => createHash('sha256').update(s).digest('hex');

function rng(seed) {
  let a = Number.parseInt(hash(String(seed)).slice(0, 8), 16);
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A number as a student reads it: n significant figures, a power of ten when it is very large or small. */
export function sig(v, n = 3) {
  if (!Number.isFinite(v)) return '?';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) { const [m, e] = v.toExponential(n - 1).split('e'); return `${m} × 10^${Number(e)}`; }
  const whole = Math.floor(Math.log10(a)) + 1;
  return whole >= n ? String(Math.round(v / 10 ** (whole - n)) * 10 ** (whole - n)) : v.toFixed(n - whole);
}

/** The same, without trailing zeros: an answer or a worked value, not one of a row of aligned choices. */
export function plain(v, n = 4) {
  const s = sig(v, n), trimmed = s.replace(/(\.\d*?)0+(?=$|\s)/, '$1').replace(/\.(?=$|\s)/, '');
  const value = Number(trimmed.replace(' × 10^', 'e'));
  return Math.abs(value - v) <= 1e-9 * Math.abs(v) ? trimmed : s; // 75 stays 75; 1.9995 is 2.000, not 2
}

// ── reading the model's template ────────────────────────────────────────────────────────────────
const NAME = /^[a-z_][a-z0-9_]{0,30}$/i;
const PLACE = /\{\{([^{}:]*?)(?::(\d))?\}\}/g, NAMED = /^[A-Za-z_]\w*$/;
const RESERVED = new Set('false none true and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield sum min max abs round len range list dict set float int str print math fact mistake answer invalid'.split(' '));

/** A template line as the model wrote it, checked and cleaned, or the reason it cannot be used. */
export function readTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { why: 'not a JSON object' };
  const text = tex(raw.text, 1200), python = String(raw.python ?? '').trim();
  if (!text || !python) return { why: 'no text or no program' };
  const given = {};
  for (const [k, g] of Object.entries(raw.given && typeof raw.given === 'object' ? raw.given : {})) {
    const [lo, hi, step] = Array.isArray(g) ? g.map(Number) : [];
    if (!NAME.test(k) || RESERVED.has(k.toLowerCase())) return { why: `the given "${k}" is not a usable name (lower-case words, no Python keywords or built-ins)` };
    if (![lo, hi, step].every(Number.isFinite) || hi < lo || step <= 0 || (hi - lo) / step > 1e6) return { why: `the given "${k}" is not [lowest, highest, step]` };
    given[k] = [lo, hi, step];
  }
  if (Object.keys(given).length > MAX.given) return { why: 'too many givens' };
  const placed = [...text.matchAll(PLACE)].map((m) => m[1].trim()).filter((k) => NAMED.test(k));
  const missing = Object.keys(given).filter((k) => !placed.includes(k));
  if (missing.length) return { why: `the text does not show ${missing.join(', ')}` };
  const reassigned = Object.keys(given).find((k) => new RegExp(`^\\s*${k}\\s*(?:[-+*/]?=(?!=)|,[^=\\n]*=)`, 'm').test(python));
  if (reassigned) return { why: `the program assigns to the given "${reassigned}"` };
  if (/\bprint\s*\(|\binput\s*\(/.test(python)) return { why: 'the program prints or reads input' };
  const options = Array.isArray(raw.options) ? [...new Set(raw.options.map((o) => tex(o, 200)).filter(Boolean))] : [];
  if (options.length === 1 || options.length > MAX.options + 1) return { why: 'a choice question needs 2–4 choices' };
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).map((s) => tex(s, 300)).filter(Boolean).slice(0, MAX.steps);
  if (!steps.length) return { why: 'no worked steps' };
  const concepts = [...new Set((Array.isArray(raw.concepts) ? raw.concepts : []).map((c) => clean(c, 50).toLowerCase()).filter(Boolean))].slice(0, 3);
  const leak = [text, ...steps, ...options].map((s) => leaked(s)).find(Boolean);
  if (leak) return { why: `leaked reasoning ("${leak}")` };
  return { template: { v: 2, text, given, python, steps, options, concepts } };
}

// ── running it ──────────────────────────────────────────────────────────────────────────────────
const PRELUDE = `import math, math as _math
from math import *
_math_names = set(dir(_math))
def _exact(f):
    def g(x):
        v = f(x)
        r = round(v)
        return float(r) if abs(v - r) < 1e-12 else v
    return g
math.sin, math.cos, math.tan = _exact(math.sin), _exact(math.cos), _exact(math.tan)
_facts, _mistakes, _answer, _scope = {}, [], {}, vars
def _num(v):
    try:
        f = float(v)
        return f if _math.isfinite(f) else None
    except (TypeError, ValueError, OverflowError):
        return None
def _shown(v):
    try:
        import sympy as _sp
        if isinstance(v, _sp.Basic) and not v.is_number: return "$" + _sp.latex(v) + "$"
    except Exception:
        pass
    return None
def fact(name, value, unit=""):
    _facts[str(name)] = {"value": _num(value), "unit": str(unit), "shown": _shown(value)}
    return value
def mistake(name, value, says):
    _mistakes.append({"name": str(name), "value": _num(value), "choice": str(value) if _num(value) is None else None, "says": str(says)})
    return value
def invalid(why=""):
    _answer.update({"invalid": str(why) or "the question cannot be answered as written"})
def answer(value=None, unit="", choice=None, option=None):
    choice = choice if choice is not None else option
    _answer.update({"value": None if value is None else _num(value), "unit": str(unit), "choice": None if choice is None else str(choice)})
`;
// The program's own variables can be shown too (a step may name them): every top-level number it computed.
const EPILOGUE = `
_vars = {}
for _k, _v in list(_scope().items()):
    if _k.startswith("_") or callable(_v) or isinstance(_v, (bool, str, bytes, list, tuple, dict, set, type)) or _k in _math_names: continue
    _n, _s = _num(_v), _shown(_v)
    if _n is not None or _s: _vars[_k] = {"value": _n, "unit": "", "shown": _s}
import json as _json
print(_json.dumps({"facts": {**_vars, **_facts}, "mistakes": _mistakes, "answer": _answer}))
`;

/** The seed of a template's first variant: the same template always shows the same numbers first (replayable checks). */
export const templateSeed = (template) => hash(JSON.stringify(template)).slice(0, 16);

/** Values for the givens: a random draw on each given's grid (seeded, so a variant can be made again). */
export function drawGiven(given, seed) {
  const r = rng(seed), out = {};
  for (const [k, [lo, hi, step]] of Object.entries(given)) {
    const n = Math.floor((hi - lo) / step + 1e-9), places = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    out[k] = +(lo + Math.floor(r() * (n + 1)) * step).toFixed(Math.min(places + 2, 10));
  }
  return out;
}

async function run(template, values) {
  const choices = template.options?.length ? `options = ${JSON.stringify(template.options)}\n` : '';
  const code = `${PRELUDE}${choices}${Object.entries(values).map(([k, v]) => `${k} = ${v}\n`).join('')}${template.python}${EPILOGUE}`;
  const r = await runPythonAsync(code, { timeout: 15e3 });
  if (!r.ok) return { why: `the program failed: ${String(r.error).trim().split('\n').slice(-1)[0].slice(0, 200)}` };
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { why: 'the program printed something else' }; }
}

const fill = (s, values, facts, places) => s.replace(PLACE, (m, raw, n) => {
  const k = raw.trim() || 'answer'; // an empty {{}} is where the answer goes
  if (k in values) return String(values[k]);
  const f = facts[k];
  if (f) return f.shown ?? (f.value == null ? m : `${plain(f.value, n ? Number(n) : 4)}${places === 'text' && f.unit ? ` ${f.unit}` : ''}`);
  if (NAMED.test(k)) return m;
  // A small expression of givens and the program's numbers ({{n-1}}), worked out here.
  const scope = { ...Object.fromEntries(Object.entries(facts).filter(([, x]) => x.value != null).map(([key, x]) => [key, x.value])), ...values };
  const expr = k.replace(/\*\*/g, '^');
  try { const v = exprNames(expr).every((x) => x in scope) ? evalExpr(expr, scope) : NaN; return Number.isFinite(v) ? plain(v, n ? Number(n) : 4) : m; } catch { return m; }
});

/**
 * One question from a template and its givens: run, filled in and checked (no model call). The question carries
 * everything grading needs; null with a reason when it cannot be shown.
 */
export async function instantiate(template, { seed = randomBytes(4).toString('hex'), kind = 'mixed', index = 0 } = {}) {
  const values = drawGiven(template.given, seed), out = await run(template, values);
  if (out.why) return { why: out.why };
  const { facts: computed = {}, mistakes = [], answer = {} } = out, text = fill(template.text, values, computed, 'text');
  const facts = answer.value != null ? { ...computed, answer: { value: answer.value, unit: answer.unit || '', shown: null } } : computed;
  const steps = template.steps.map((s) => fill(s, values, facts, 'step'));
  const left = /\{\{[^{}]*\}\}/.exec([text, ...steps].join(' '));
  if (left) return { why: `${left[0]} is neither a given nor a fact` };
  // A worked step may type only numbers the question itself shows (constants); the rest come from the program.
  const known = knownValues({ facts: Object.fromEntries(Object.entries(facts).filter(([, f]) => f.value != null)), source: { text } }).values;
  const worked = workedNumbers(steps, known); // "3 · 2 + 7 = 13" written out in a step is arithmetic, checked here
  // Only digits the template itself types count: a filled value or a worked-out {{n-1}} is the program's.
  const typed = template.steps.flatMap((s) => numbersIn(s.replace(PLACE, ' @ '))).find((t) => !matchNumber(t, known).ok && !worked.has(t));
  if (typed) return { why: `a step types ${typed}, which the program did not compute` };
  const r = rng(`${seed}:options`), q = { id: randomBytes(4).toString('hex'), text, unit: clean(answer.unit, 20), concepts: template.concepts, givens: Object.keys(template.given || {}), facts, steps };
  if (template.options.length) {
    const k = template.options.findIndex((o) => sameChoice(o, answer.choice));
    if (k < 0) return { why: `the program chose "${clean(answer.choice, 60)}", which is not one of the choices` };
    const order = template.options.map((o, i) => ({ o, i, r: r() })).sort((a, b) => a.r - b.r);
    q.options = order.map((x) => x.o);
    q.answer = { option: LETTERS[order.findIndex((x) => x.i === k)], value: null, unit: '' };
    q.mistakes = mistakes.filter((m) => m.choice).map((m) => ({ ...m, option: LETTERS[q.options.findIndex((o) => sameChoice(o, m.choice))] }))
      .filter((m) => m.option && m.option !== q.answer.option);
  } else {
    if (answer.value == null) return { why: answer.choice ? 'a choice answer without choices' : 'the program gave no numeric answer' };
    q.answer = { option: null, value: answer.value, unit: q.unit };
    // A slip that flips the sign of a quantity that cannot be negative (a length, a mass, an amount…) is no choice at all.
    const signed = !POSITIVE.test(q.unit) || answer.value < 0;
    const distinct = (v, taken) => v != null && Number.isFinite(v) && (signed || v > 0) && taken.every((t) => !near(v, t, 0.03) && sig(v) !== sig(t));
    const wrong = [];
    for (const m of mistakes) if (wrong.length < 3 && distinct(m.value, [answer.value, ...wrong.map((x) => x.value)])) wrong.push(m);
    q.mistakes = wrong;
    const asMc = kind === 'mc' || (kind === 'mixed' && index % 2 === 0);
    if (asMc && wrong.length >= 2) {
      const opts = [{ v: answer.value, right: true }, ...wrong.map((m) => ({ v: m.value, m }))].map((x) => ({ ...x, r: r() })).sort((a, b) => a.r - b.r);
      q.options = opts.map((x) => `${sig(x.v)}${q.unit ? ` ${q.unit}` : ''}`);
      q.answer.option = LETTERS[opts.findIndex((x) => x.right)];
      q.mistakes = wrong.map((m) => ({ ...m, option: LETTERS[opts.findIndex((x) => x.m === m)] }));
    } else q.options = [];
  }
  const says = (m) => clean(m.says, 160).replace(/^(?:that is what you get )?if (?:you )?/i, '').replace(/[.\s]+$/, '');
  q.mistakes = q.mistakes.map((m) => ({ name: clean(m.name, 40), value: m.value ?? m.choice, says: says(m), ...(m.option && { option: m.option }) }))
    .filter((m) => m.says && !leaked(m.says) && !numbersIn(m.says).some((t) => !matchNumber(t, known).ok));
  q.explain = [...steps, `Answer: ${answerText(q)}.`].join('\n');
  return { question: q, values };
}

// ── the independent check ───────────────────────────────────────────────────────────────────────
/** Does an independent solve (a fresh program from the question's words alone) reach the same answer? It reasons (low
 * effort): without reasoning it repeats the writer's slips (a volume left in litres beside R in J/(mol·K) agreed 3 times in 10;
 * with low reasoning 0 in 10), and a wrong key is the worst thing a student can be shown. */
export async function crossCheck(q, { llm, signal, log = () => {} }) {
  const choice = q.options.length && q.answer.value == null;
  const content = `${q.text}${choice ? `\nChoices: ${formatOptions(q.options)}` : q.unit ? `\n(Give the answer in ${q.unit}.)` : ''}`;
  const r = await stream(atEffort(llm, 'low'), { stage: 'verify', system: VERIFY_SYSTEM, messages: [{ role: 'user', content }], json: true, maxTokens: 4096, signal, log });
  let ans;
  try {
    const out = await run({ python: String(parseJsonAnswer(r.text).python || '') }, {});
    if (out.why) return { ok: false, why: `the check could not run (${out.why})`, usage: r.usage };
    ans = out.answer || {};
    if (ans.invalid) return { ok: false, why: `an independent solve found the question unsound (${clean(ans.invalid, 100)})`, usage: r.usage };
  } catch (e) { return { ok: false, why: `the check could not be read (${e.message.slice(0, 80)})`, usage: r.usage }; }
  if (choice) {
    const picked = q.options.findIndex((o) => sameChoice(o, ans.choice));
    return { ok: LETTERS[picked] === q.answer.option, why: `an independent solve chose ${picked < 0 ? `"${clean(ans.choice, 40)}"` : LETTERS[picked]}`, usage: r.usage };
  }
  const v = ans.value == null ? null : (ans.unit && q.unit ? inUnit({ value: ans.value, unit: ans.unit }, q.unit) : null) ?? ans.value;
  return { ok: v != null && near(v, q.answer.value, 0.01), why: `an independent solve got ${v == null ? 'no number' : sig(v, 4)}`, usage: r.usage };
}

// ── a round ─────────────────────────────────────────────────────────────────────────────────────
const LEVELS = { 1: 'level 1 of 3: the same method with new numbers', 2: 'level 2 of 3: one extra step or a changed unknown', 3: 'level 3 of 3: a new situation or the method in reverse' };

function addUsage(total, u) {
  for (const k of ['input', 'cached', 'output', 'thinking']) total[k] = (total[k] || 0) + (u?.[k] || 0);
  total.cost = total.cost === null || u?.cost == null ? null : (total.cost || 0) + u.cost;
  return total;
}

/**
 * Writes n questions for a request, as they stream: each template is run, filled, screened and cross-checked before
 * onQuestion sees it. Shortfalls (rejected templates) are asked for once more. Returns the questions, the templates
 * that passed (for the bank), the usage of every call, and why each rejected template failed.
 */
export async function writeRound({ request, llm, n = 3, kind = 'mixed', stage = 'quiz', signal, log = () => {}, onQuestion = () => {}, onSpare = () => {} }) {
  const questions = [], templates = [], rejected = [], usage = {}, t0 = Date.now();
  const background = [];
  let calls = 0, index = 0, emitted = 0, order = Promise.resolve();
  // Reading and running a template (Python, milliseconds) happens in stream order; the cross-checks (model calls) run
  // side by side, started in that order.
  const prepare = async (raw) => {
    const read = readTemplate(raw);
    if (read.why) return { why: read.why };
    const seed = templateSeed(read.template), made = await instantiate(read.template, { seed, kind, index: index++ });
    if (made.why) return { why: made.why };
    // The answer must move with the givens, or the template is a fixed answer dressed as a question.
    if (Object.keys(read.template.given).length && made.question.answer.value != null) {
      const other = await instantiate(read.template, { seed: `${seed}:again`, kind: 'open' });
      if (other.question && near(other.question.answer.value, made.question.answer.value, 1e-9)) return { why: 'the answer does not depend on the givens' };
    }
    return { template: read.template, question: made.question };
  };
  // A template refused for something fixable goes back once with the exact initial user message so the prefix stays cached.
  const repair = async (raw, why, firstContent) => {
    const r = await stream(llm, { stage: `${stage}-repair`, system: QUESTION_SYSTEM, signal, log, maxTokens: 1500, messages: [{ role: 'user', content: firstContent },
      { role: 'assistant', content: JSON.stringify(raw) }, { role: 'user', content: `That question cannot be used: ${why}. Write it again as one corrected JSON line.` }] });
    calls++; addUsage(usage, r.usage);
    const fixed = r.text.split('\n').map((l) => l.trim()).find((l) => l.startsWith('{') && l.endsWith('}'));
    return fixed ? parseJsonAnswer(fixed) : null;
  };
  const take = (raw, firstContent, repaired = false) => {
    if (signal?.aborted) return Promise.resolve();
    const ready = order.then(() => (signal?.aborted ? { why: 'aborted' } : prepare(raw)));
    order = ready.catch(() => {});
    return ready.then(async (p) => {
      if (signal?.aborted) return;
      if (p.why) {
        if (repaired || questions.length >= n) return void rejected.push(p.why);
        const again = await repair(raw, p.why, firstContent).catch((e) => { if (e.needResponse) throw e; return null; });
        return again ? take(again, firstContent, true) : void rejected.push(p.why);
      }
      const check = await crossCheck(p.question, { llm, signal, log });
      calls++; addUsage(usage, check.usage);
      if (!check.ok) return void rejected.push(check.why);
      const saved = { ...p.template, kind: p.question.options.length ? 'mc' : 'open', unit: p.question.unit };
      templates.push(saved);
      if (questions.length >= n) { await onSpare(saved, p.question); return; }
      questions.push(p.question);
      await onQuestion(p.question, saved);
      emitted++;
    });
  };
  for (let attempt = 1; attempt <= 2 && questions.length < n && !signal?.aborted; attempt++) {
    const spare = attempt === 1 && n > 1 ? 1 : 0;
    const want = n - questions.length + spare, split = lineSplitter(), pending = [];
    const content = `${request}\n\nWrite ${want} question${want === 1 ? '' : 's'}.${attempt > 1 && rejected.length ? ` Earlier ones were refused: ${[...new Set(rejected)].slice(-4).join('; ')}.` : ''}`;
    let notifyFull;
    const full = new Promise((resolve) => { notifyFull = resolve; });
    const track = (promise) => {
      const wrapped = promise.then(() => { if (emitted >= n) notifyFull(); });
      wrapped.catch(() => {});
      pending.push(wrapped);
    };
    // A whole record with a bad escape is repaired; a record cut short is never completed with invented text.
    const line = (l) => {
      const t = l.trim().replace(/,$/, '');
      if (!t.startsWith('{')) return;
      if (!t.endsWith('}')) return void rejected.push('a line cut short');
      try { track(take(parseJsonAnswer(t), content)); } catch { rejected.push('a line that is not JSON'); }
    };
    let r;
    try { r = await stream(llm, { stage, system: QUESTION_SYSTEM, messages: [{ role: 'user', content }], maxTokens: 1200 + 700 * want, signal, log }, (d) => split.push(d).forEach(line)); }
    catch (e) { if (signal?.aborted || attempt === 1 || e.needResponse) throw e; log(`${stage}: asking for the rest failed: ${e.message}`); break; }
    split.end().forEach(line);
    calls++; addUsage(usage, r.usage);
    // Resolve as soon as n verified questions pass and finish onQuestion; let any spare finish in background for the bank.
    if (pending.length) {
      const all = Promise.allSettled(pending);
      if (emitted < n) {
        await Promise.race([all, full]);
      }
      if (questions.length >= n && emitted >= n) {
        background.push(all.catch(() => {}));
      } else {
        const settled = await all;
        const need = settled.find((s) => s.status === 'rejected' && s.reason?.needResponse);
        if (need) throw need.reason;
      }
    }
  }
  const baseUsage = { ...usage };
  const spareDone = background.length ? Promise.allSettled(background).then(() => {
    const extra = {
      input: (usage.input || 0) - (baseUsage.input || 0),
      cached: (usage.cached || 0) - (baseUsage.cached || 0),
      output: (usage.output || 0) - (baseUsage.output || 0),
      thinking: (usage.thinking || 0) - (baseUsage.thinking || 0),
      cost: usage.cost === null || baseUsage.cost === null ? null : (usage.cost || 0) - (baseUsage.cost || 0),
    };
    return (extra.input || extra.cached || extra.output || extra.thinking || extra.cost) ? extra : null;
  }) : Promise.resolve(null);
  if (rejected.length) log(`${stage}: ${questions.length} of ${n} kept; refused: ${rejected.join('; ')}`);
  return { questions, templates, usage: baseUsage, calls, rejected, ms: Date.now() - t0, spareDone };
}

/** What a lesson's practice is about: its question, how it was solved, and the lesson's own program as a model. */
export function lessonRequest({ plan, solved, level = 1, asked = [], focus = [], learner = '' }) {
  const src = plan.source || {};
  return [
    `PRACTISE THE METHOD OF THIS ${plan.style === 'topic' ? 'LESSON' : 'QUESTION'}:`,
    clean(src.text || plan.topic, 1500), src.options?.length ? `Options: ${formatOptions(src.options)}` : '', src.constants ? `Data given: ${clean(src.constants, 600)}` : '',
    solved?.big_idea ? `How it is solved: ${solved.big_idea}. Steps: ${(solved.steps || []).join(' / ')}. Trap: ${solved.trap || ''}` : plan.key_sentence ? `Key idea: ${plan.key_sentence}` : '',
    solved?.python ? `The lesson's program (adapt it):\n${String(solved.python).slice(0, 1500)}` : '',
    focus.length ? `Test whether these stuck (spaced review): ${focus.join(', ')}.` : '',
    asked.length ? `Already asked (do not repeat): ${asked.slice(-8).map((t) => `"${clean(t, 100)}"`).join('; ')}` : '',
    learner ? `THE STUDENT: ${clean(learner, 600)}` : '',
    `Difficulty: ${LEVELS[level] || LEVELS[1]}.`,
  ].filter(Boolean).join('\n');
}

/** What a topic's practice is about, and what the student needs from it. */
export function topicRequest({ topic = '', course = '', concepts = [], summary = '', formulas = [], level = 2, asked = [], learner = '' }) {
  return [
    `TOPIC: ${clean(topic, 200)}`, course ? `COURSE: ${clean(course, 100)}` : '', concepts.length ? `CONCEPTS: ${concepts.slice(0, 8).join(', ')}` : '',
    summary ? `CONTEXT: ${clean(summary, 600)}` : '', formulas.length ? `KEY FORMULAS: ${formulas.slice(0, 6).join(' ; ')}` : '',
    asked.length ? `Already asked (do not repeat): ${asked.slice(-8).map((t) => `"${clean(t, 100)}"`).join('; ')}` : '',
    learner ? `THE STUDENT: ${clean(learner, 600)}` : '',
    `Difficulty: ${LEVELS[level] || LEVELS[2]}. Spread the questions over the concepts.`,
  ].filter(Boolean).join('\n');
}

// ── answering ───────────────────────────────────────────────────────────────────────────────────
export { parseReply };

export function checkReply(q, reply, { tol = 0.02 } = {}) {
  const { value, unit, ...rest } = diagnoseReply(q, reply, { tol });
  return rest;
}

export const questionValues = (q) => knownValues({ facts: Object.fromEntries(Object.entries(q.facts || {}).filter(([, f]) => f?.value != null)), source: { text: q.text, options: q.options } }).values;
export const answerText = (q) => (q.answer.option ? `${q.answer.option}) ${q.options[LETTERS.indexOf(q.answer.option)]}` : `${plain(q.answer.value)}${q.unit ? ` ${q.unit}` : ''}`);
export const publicQuestion = ({ id, text, options, unit }) => ({ id, text, options, unit });

/** Questions from the bank's checked templates (no model call). Only v2 templates: older ones could ignore their numbers. */
export async function drawFromBank(db, { userId, jobId, part, sourceKey, concepts, level, language = null, n, min = n, asked = [], limit = 10, kind = 'mixed', uniqueTemplates = false }) {
  if (!db?.findQuestionTemplates) return null;
  const t0 = Date.now(), tpls = db.findQuestionTemplates({ sourceKey, concepts, level, ...(language != null && { language }), limit }).filter((x) => x.template?.v === 2);
  if (!tpls.length) return null;
  const questions = [], seen = new Set(asked.map((t) => t.trim().toLowerCase()));
  if (uniqueTemplates) {
    const usedTpl = new Set();
    for (const entry of tpls) {
      if (questions.length >= n) break;
      if (usedTpl.has(entry.id)) continue;
      const retries = Object.keys(entry.template.given || {}).length ? 4 : 1;
      for (let attempt = 0; attempt < retries; attempt++) {
        const made = await instantiate(entry.template, { kind, index: questions.length });
        if (!made.question || seen.has(made.question.text.toLowerCase())) continue;
        made.question.templateId = entry.id;
        db.bumpTemplateUse(entry.id);
        usedTpl.add(entry.id);
        seen.add(made.question.text.toLowerCase());
        questions.push(made.question);
        break;
      }
    }
  } else {
    for (let i = 0; i < Math.max(tpls.length, n * 2) && questions.length < n; i++) {
      const entry = tpls[i % tpls.length], made = await instantiate(entry.template, { kind, index: questions.length });
      if (!made.question || seen.has(made.question.text.toLowerCase())) continue;
      made.question.templateId = entry.id;
      db.bumpTemplateUse(entry.id);
      seen.add(made.question.text.toLowerCase());
      questions.push(made.question);
    }
  }
  if (questions.length < min) return null;
  const ms = Date.now() - t0;
  db.recordUsage({ userId, kind: 'quiz_bank', jobId, part, model: 'question-bank', fromCache: 1, usd: 0, ms });
  return { questions, ms };
}
