// Code-verified practice quizzes, mistake diagnosis, and $0.00 parameterized question-bank templates.
import { randomBytes } from 'node:crypto';
import { knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { LETTERS, formatOptions } from '../shared/text.mjs';
import { inUnit, sameUnit } from '../shared/units.mjs';
import { completeWithCap, parseJsonAnswer } from './provider.mjs';
import { runPythonAsync } from './python.mjs';
import { verifyAnswer } from './solve.mjs';
import { wrapSolver } from './solver-prompts.mjs';

const QUIZ_SYSTEM = `Write self-contained STEM practice questions verified by Python, from the student's level up.
Return ONLY valid JSON: { "questions": [ { "text": "...", "options": ["...", ...] or [], "unit": "numeric answer unit or empty", "concepts": ["1-3 lower-case concept names"], "python": "...", "explain": "2–4 short sentences", "params": {...}, "text_tpl": "...", "explain_tpl": "..." } ] }

Rules:
- Exact count requested; MC = 4 options without letters, open = [].
- python: helpers fact(name, value, unit="", means=""), answer(value=None, option=None, unit=""), mistake(name, value, says). Call fact() for givens and intermediates in "explain". MC: compute value, pick closest option, call answer(value, option="B"). Open: answer(value, unit="..."). Do not print. Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy.
- Mistakes: compute 2–3 real student errors in the answer's unit via mistake("id", val, "completes 'That is what you get if …'") using only question numbers; use them as MC distractors.
- explain: only numbers from facts or question text. Plain formulas (H2O, kJ/mol, 10^-3); math in $...$.
- REQUIRED for every quantitative question: include reusable "params": { "<name>": { "min", "max", "decimals" } | { "choices": [...] } }, "text_tpl", "explain_tpl" with {name} placeholders, and python reading P["name"] (with concrete default "text", "options", "explain" too) so the question bank can generate unlimited fresh numbers at zero cost.`;

const quizPrompt = ({ plan, solved, level, n = 3, kind = 'mixed', asked = [], focus = [] }) => `THE QUESTION THE STUDENT STUDIED:
${plan.source?.text || ''}
${plan.source?.options?.length ? `Options: ${formatOptions(plan.source.options)}` : ''}
${plan.source?.constants ? `Data given: ${plan.source.constants}` : ''}
How it is solved: ${solved ? `${solved.big_idea}. Steps: ${(solved.steps || []).join(' / ')}. Trap: ${solved.trap}` : plan.key_sentence}
${asked.length ? `Questions already asked (do not repeat): ${asked.map((t) => `"${t.slice(0, 120)}"`).join('; ')}` : ''}
${focus.length ? `Spaced review (day+ after lesson): test whether these stuck: ${focus.join(', ')}.\n` : ''}
Write ${n} question${n === 1 ? '' : 's'}. Level ${level}/3 (1: same recipe, new numbers; 2: extra step or changed unknown; 3: new situation/reversed). Format: ${kind === 'mc' ? 'multiple choice' : kind === 'open' ? 'open numeric' : 'mix of multiple choice and open numeric'}.`;

const MISTAKE = `_mistakes = []
def mistake(name, value, says):
    try: v = float(value)
    except (TypeError, ValueError): v = str(value)
    _mistakes.append({"name": str(name), "value": v, "says": str(says)})
    return value
`;
const program = (code) => wrapSolver(`${MISTAKE}${code}\nimport json as _json\nprint(_json.dumps({"mistakes": _mistakes}))\n`);
const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(b), 1e-12);
const optionValue = (o) => parseReply(o)?.value ?? null;
const sameText = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function parseQuizStdout(stdout) {
  const lines = stdout.trim().split('\n');
  return { out: JSON.parse(lines.at(-1)), made: JSON.parse(lines.at(-2)).mistakes };
}

export function vetMistakes(list, q, { tol = 0.02, refused = [] } = {}) {
  const values = questionValues(q), ok = [];
  for (const m of Array.isArray(list) ? list : []) {
    const says = String(m?.says || '').trim().replace(/^(?:that is what you get )?if\s+/i, '').replace(/[.\s]+$/, '');
    let why = null, option = null;
    if (!says || says.length > 160) why = 'no text, or too long';
    else if (numbersIn(says).some((t) => !matchNumber(t, values).ok)) why = 'a number not in the question';
    else if (typeof m.value === 'number') {
      if (!Number.isFinite(m.value)) why = 'not a number';
      else if (q.answer.value != null && near(m.value, q.answer.value, tol)) why = 'gives the right answer';
      else if (q.options.length) {
        const k = q.options.findIndex((o) => optionValue(o) != null && near(optionValue(o), m.value, tol));
        if (k < 0) why = 'no option gives it';
        else if (LETTERS[k] === q.answer.option) why = 'gives the right option';
        else option = LETTERS[k];
      }
    } else {
      const k = q.options.findIndex((o) => sameText(o, m.value));
      if (k < 0 || LETTERS[k] === q.answer.option) why = 'no wrong option says it';
      else option = LETTERS[k];
    }
    if (why) refused.push(`${m?.name} (${why})`);
    else ok.push({ name: String(m.name || '').slice(0, 40), value: m.value, says, ...(option && { option }) });
  }
  const clash = (a, b) => (a.option ? a.option === b.option : typeof b.value === 'number' && near(a.value, b.value, tol));
  return ok.filter((m) => { const twin = ok.some((x) => x !== m && clash(m, x)); if (twin) refused.push(`${m.name} (the same result as another)`); return !twin; });
}

export async function verifyQuestions(raw) {
  const kept = [], dropped = [], refused = [], templates = [];
  let proposed = 0;
  const prepped = raw.map((q) => {
    const specs = cleanParamSpecs(q?.params), defaults = specs ? defaultParams(specs) : null;
    const fill = (a, b) => { const s = a || (specs && b ? b : ''); return defaults && /\{[A-Za-z_]\w*\}/.test(s) ? interpolate(s, defaults, specs) : s; };
    let py = q?.python || '';
    if (defaults && py && /\bP\s*\[|\bP\.get\s*\(/.test(py) && !/^\s*P\s*=/m.test(py)) py = `P = ${JSON.stringify(defaults)}\n${py}`;
    return { q, text: fill(q?.text, q?.text_tpl), explain: fill(q?.explain, q?.explain_tpl), py };
  });
  const runs = await Promise.all(prepped.map(({ text, py }) => (text && py ? runPythonAsync(program(py), { timeout: 15e3 }) : null)));
  prepped.forEach(({ q, text, explain }, i) => {
    const options = Array.isArray(q?.options) ? q.options.map(String).slice(0, 6) : [], run = runs[i];
    if (!run) return dropped.push({ q, why: 'missing text or program' });
    if (!run.ok) return dropped.push({ q, why: run.error });
    let out, made;
    try { ({ out, made } = parseQuizStdout(run.stdout)); } catch { return dropped.push({ q, why: 'no output' }); }
    const v = verifyAnswer({ options }, out.answer);
    if (v.problem) return dropped.push({ q, why: v.problem });
    if (q.unit && out.answer.unit && !sameUnit(q.unit, out.answer.unit)) return dropped.push({ q, why: `unit is ${q.unit}, the program computes ${out.answer.unit}` });
    const unit = String(out.answer.unit || q.unit || '').slice(0, 20);
    const concepts = [...new Set((Array.isArray(q?.concepts) ? q.concepts : []).map((c) => String(c || '').toLowerCase().trim()).filter((c) => c && c.length <= 50))].slice(0, 4);
    const kept1 = { id: randomBytes(4).toString('hex'), text: String(text).slice(0, 1200), options, unit, ...(concepts.length && { concepts }),
      explain: String(explain).slice(0, 800), facts: out.facts, answer: { option: v.option, value: v.value ?? null, unit: v.unit || unit } };
    proposed += Array.isArray(made) ? made.length : 0;
    const verifiedQ = { ...kept1, mistakes: vetMistakes(made, kept1, { refused }) };
    kept.push(verifiedQ);
    const tpl = extractTemplate(q, verifiedQ);
    if (tpl) templates.push(tpl);
  });
  return { kept, dropped, proposed, refused, templates };
}

function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
  let h = 2166136261;
  for (const ch of String(seed ?? 0)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function mulberry32(seed) {
  let a = hashSeed(seed);
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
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
      clean[name] = { min: spec.min, max: spec.max, ...(Number.isInteger(spec.decimals) ? { decimals: Math.max(0, Math.min(10, spec.decimals)) } : {}) };
    } else return null;
  }
  return clean;
}

const defaultParams = (specs) => Object.fromEntries(Object.entries(specs).map(([k, s]) => [k, s.choices ? s.choices[0] : Number(((s.min + s.max) / 2).toFixed(s.decimals ?? 2))]));
const formatParam = (val, spec) => (typeof val === 'number' && Number.isInteger(spec?.decimals) ? val.toFixed(spec.decimals) : String(val));
const interpolate = (str, values, specs = {}) => String(str || '').replace(/\{([A-Za-z_]\w*)\}/g, (m, k) => (Object.hasOwn(values, k) ? formatParam(values[k], specs[k]) : m));

function sampleParams(specs, defaults, rng, { avoidDefaults = true } = {}) {
  const out = {}, entries = Object.entries(specs);
  for (const [name, spec] of entries) {
    if (spec.choices) {
      const alt = avoidDefaults && spec.choices.length > 1 ? spec.choices.filter((x) => x !== defaults[name]) : spec.choices;
      out[name] = alt[Math.floor(rng() * alt.length)];
    } else {
      const dec = spec.decimals ?? 2, step = 10 ** -dec;
      let val = defaults[name];
      for (let t = 0; t < 5; t++) {
        val = Math.min(spec.max, Math.max(spec.min, Number((spec.min + rng() * (spec.max - spec.min)).toFixed(dec))));
        if (!avoidDefaults || val !== defaults[name] || spec.max - spec.min < step) break;
      }
      out[name] = val;
    }
  }
  if (avoidDefaults && entries.every(([k]) => out[k] === defaults[k])) {
    for (const [name, spec] of entries) {
      if (spec.choices?.length > 1) { const alt = spec.choices.filter((x) => x !== defaults[name]); out[name] = alt[Math.floor(rng() * alt.length)]; break; }
      if (!spec.choices) {
        const dec = spec.decimals ?? 2, step = 10 ** -dec;
        const up = Number((defaults[name] + step).toFixed(dec)), down = Number((defaults[name] - step).toFixed(dec));
        out[name] = up <= spec.max ? up : down >= spec.min ? down : out[name];
        if (out[name] !== defaults[name]) break;
      }
    }
  }
  return out;
}

export function extractTemplate(rawQ, verifiedQ) {
  const specs = rawQ && typeof rawQ === 'object' ? cleanParamSpecs(rawQ.params) : null;
  if (!specs || typeof rawQ.text_tpl !== 'string' || !rawQ.text_tpl.trim() || typeof rawQ.python !== 'string' || !rawQ.python.trim()) return null;
  return {
    text_tpl: String(rawQ.text_tpl).slice(0, 1200),
    explain_tpl: String(rawQ.explain_tpl || rawQ.explain || verifiedQ?.explain || '').slice(0, 800),
    python: String(rawQ.python), params: specs, unit: String(verifiedQ?.unit ?? rawQ.unit ?? '').slice(0, 20),
    kind: verifiedQ?.options?.length ? 'mc' : 'open',
    sample_options: Array.isArray(rawQ.options) ? rawQ.options.map(String).slice(0, 6) : [],
  };
}

export async function instantiateTemplate(tpl, { seed = Date.now(), avoidTexts = [] } = {}) {
  const specs = tpl && typeof tpl === 'object' ? cleanParamSpecs(tpl.params) : null;
  const textTpl = tpl?.text_tpl || tpl?.text;
  if (!specs || typeof tpl.python !== 'string' || !tpl.python.trim() || typeof textTpl !== 'string' || !textTpl.trim()) return null;
  const explainTpl = tpl.explain_tpl || tpl.explain || '', defaults = defaultParams(specs), baseSeed = hashSeed(seed);
  const avoid = Array.isArray(avoidTexts) ? avoidTexts : [];
  const isMc = tpl.kind ? tpl.kind === 'mc' : Boolean(tpl.options?.length || tpl.sample_options?.length);
  const refOpts = (Array.isArray(tpl.sample_options) && tpl.sample_options.length ? tpl.sample_options : tpl.options) || [];
  const tplUnit = String(tpl.unit || '').trim();

  for (let attempt = 0; attempt <= 4; attempt++) {
    const rng = mulberry32(attempt === 0 ? baseSeed : (baseSeed + Math.imul(attempt, 0x9E3779B9)) >>> 0);
    const sampled = sampleParams(specs, defaults, rng, { avoidDefaults: attempt === 0 });
    const text = interpolate(textTpl, sampled, specs).slice(0, 1200);
    if (avoid.some((t) => sameText(t, text))) continue;
    const explain = interpolate(explainTpl, sampled, specs).slice(0, 800);
    const run = await runPythonAsync(program(`P = ${JSON.stringify(sampled)}\n${tpl.python}`), { timeout: 15e3 });
    if (!run.ok) continue;
    let out, made;
    try { ({ out, made } = parseQuizStdout(run.stdout)); } catch { continue; }
    if (tplUnit && out.answer?.unit && !sameUnit(tplUnit, out.answer.unit)) continue;
    const unit = String(out.answer?.unit || tplUnit || '').slice(0, 20);
    if (isMc) {
      const ansVal = out.answer?.value;
      if (typeof ansVal !== 'number' || !Number.isFinite(ansVal)) continue;
      const optUnit = refOpts.length ? (refOpts.map((o) => parseReply(o)?.unit).find(Boolean) || '') : unit;
      const fmtOpt = (val) => `${+Number(val).toPrecision(4)}${optUnit ? ` ${optUnit}` : ''}`, ansText = fmtOpt(ansVal);
      const qVals = knownValues({ facts: out.facts, source: { text } }).values;
      const distinct = (val, chosen) => Number.isFinite(val) && !near(val, ansVal, 0.025) && fmtOpt(val) !== ansText
        && chosen.every((c) => !near(val, c, 0.025) && fmtOpt(val) !== fmtOpt(c));
      const numericMistakes = (Array.isArray(made) ? made : []).filter((m) => typeof m?.value === 'number' && Number.isFinite(m.value));
      const cleanMistakes = numericMistakes.filter((m) => { const s = String(m.says || '').trim(); return s && s.length <= 160 && !numbersIn(s).some((t) => !matchNumber(t, qVals).ok); });
      const distractors = [];
      const fallbacks = ansVal !== 0
        ? [...[10, 0.1, 2, 0.5, 100, 0.01, 1.5, 0.25, 4, 0.2, 3, -1, -2, -0.5].map((f) => ansVal * f), ansVal + 1, ansVal - 1, ansVal + 2]
        : [1, -1, 2, 0.5, 10, -10];
      for (const val of [...cleanMistakes.map((m) => m.value), ...numericMistakes.map((m) => m.value), ...fallbacks]) {
        if (distractors.length >= 3) break;
        if (distinct(val, distractors)) distractors.push(val);
      }
      if (distractors.length < 3) continue;
      const items = [{ text: ansText, isAns: true }, ...distractors.map((val) => ({ text: fmtOpt(val), isAns: false }))];
      for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
      const kept1 = { id: randomBytes(4).toString('hex'), text, options: items.map((x) => x.text), unit, explain, facts: out.facts,
        answer: { option: LETTERS[items.findIndex((x) => x.isAns)], value: ansVal, unit }, fromTemplate: true };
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

async function runQuizPrompt(prompt, { llm, level = 1, n = 3, stage = 'quiz', log = console.log }) {
  const r = await completeWithCap(llm, { stage, system: QUIZ_SYSTEM, messages: [{ role: 'user', content: prompt }],
    json: true, maxTokens: Math.max(6144, n * 1500), effort: level >= 3 ? 'low' : 'none', log, wait: 10 * 60e3 }, { label: `${stage}:`, log });
  const { questions = [] } = parseJsonAnswer(r.text);
  const { kept, dropped, proposed, refused, templates } = await verifyQuestions(questions.slice(0, Math.max(5, n)));
  if (dropped.length) log(`${stage}: dropped ${dropped.length}: ${dropped.map((d) => d.why.split('\n')[0]).join('; ')}`);
  if (refused.length) log(`${stage}: mistakes not named: ${refused.join('; ')}`);
  return { questions: kept, templates, usage: r.usage, ms: r.ms, dropped: dropped.length, mistakes: kept.reduce((a, q) => a + q.mistakes.length, 0), proposed };
}

export const makeRound = ({ plan, solved, llm, level = 1, n = 3, kind = 'mixed', asked = [], focus = [], stage = 'quiz', log = console.log }) =>
  runQuizPrompt(quizPrompt({ plan, solved, level, n, kind, asked, focus }), { llm, level, n, stage, log });

export const makeTopicRound = ({ topic = '', course = '', concepts = [], summary = '', formulas = [], level = 2, n = 4, kind = 'mixed', asked = [], stage = 'practice', llm, log = console.log }) =>
  runQuizPrompt([
    topic && `TOPIC: ${String(topic).slice(0, 200)}`,
    course && `COURSE: ${String(course).slice(0, 100)}`,
    concepts.length && `TARGET CONCEPTS: ${concepts.slice(0, 8).join(', ')}`,
    summary && `CONTEXT: ${String(summary).slice(0, 600)}`,
    formulas.length && `KEY FORMULAS: ${formulas.slice(0, 6).join(' ; ')}`,
    asked.length && `Questions already asked (do not repeat): ${asked.slice(0, 8).map((t) => `"${t.slice(0, 100)}"`).join('; ')}`,
    `Write ${n} distinct, self-contained STEM question${n === 1 ? '' : 's'} spanning ${concepts.length > 1 ? 'these concepts' : 'this topic'}. Level ${level}/3 (1: foundational; 2: standard exam; 3: multi-step/synthesis). Format: ${kind === 'mc' ? 'multiple choice' : kind === 'open' ? 'open numeric' : 'mix of multiple choice and open numeric'}. Tag each with 1–3 lower-case "concepts" and include "params", "text_tpl", "explain_tpl" for every quantitative question.`,
  ].filter(Boolean).join('\n'), { llm, level, n, stage, log });

export function parseReply(s) {
  const t = String(s || '').trim();
  const opt = /^\(?([A-Ha-h])\)?[.)]?$/.exec(t);
  if (opt) return { option: opt[1].toUpperCase() };
  const m = /^([-−+]?\d+(?:[.,]\d+)?)(?:\s*(?:[eE]|[×x*]\s*10\^?)\s*([-−+]?\d+))?\s*(.*)$/.exec(t);
  if (!m) return null;
  const value = Number(m[1].replace(',', '.').replace('−', '-')) * 10 ** Number((m[2] || '0').replace('−', '-'));
  return Number.isFinite(value) ? { value, unit: m[3].trim() } : null;
}

export function checkReply(q, reply, { tol = 0.02 } = {}) {
  const r = parseReply(reply);
  if (!r) return { correct: false, why: 'unreadable' };
  const named = (m) => (m ? { why: 'mistake', mistake: { name: m.name, says: m.says } } : {});
  if (q.options.length) {
    let given = r.option;
    if (!given) {
      const k = q.options.findIndex((o) => optionValue(o) != null && near(r.value, optionValue(o), tol));
      if (k < 0) return { correct: false, why: 'not an option' };
      given = LETTERS[k];
    }
    const correct = given === q.answer.option;
    return { correct, given, ...(!correct && named(q.mistakes?.find((m) => m.option === given))) };
  }
  if (r.value == null || q.answer.value == null) return { correct: false, why: 'unreadable' };
  const v = inUnit(r, q.unit), ans = q.answer.value;
  if (v != null && near(v, ans, tol)) return { correct: true };
  if (near(r.value, ans, tol)) return { correct: false, why: 'unit' };
  if (v == null) return { correct: false };
  const m = q.mistakes?.find((x) => typeof x.value === 'number' && near(v, x.value, tol));
  if (m) return { correct: false, ...named(m) };
  const ratio = v / ans, p10 = Math.round(Math.log10(Math.abs(ratio)));
  return p10 && Math.abs(ratio / 10 ** p10 - 1) <= tol ? { correct: false, why: 'power of ten' } : { correct: false };
}

export const questionValues = (q) => knownValues({ facts: q.facts, source: { text: q.text, options: q.options } }).values;
export const answerText = (q) => (q.answer.option ? `${q.answer.option}) ${q.options[LETTERS.indexOf(q.answer.option)]}`
  : `${+Number(q.answer.value).toPrecision(4)}${q.unit ? ` ${q.unit}` : ''}`);
export const publicQuestion = ({ id, text, options, unit }) => ({ id, text, options, unit });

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
