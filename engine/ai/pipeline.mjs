// Question -> verified lesson plan, one question at a time:
//   1. solve: the model analyses the question and writes Python; the harness runs it and keeps the printed facts
//   2. verify: the computed answer must match an option and the answer key (if any); otherwise stop
//   3. plan: the model writes the lesson plan from the analysis and the facts
//   4. validate: template, sync, voice, TeX, colours, numbers traced to facts; errors go back to the model (repair)
//   5. last resort: harmless problems (a cue phrase that is not in the narration) are fixed by the harness
// Every prompt, response, token count and timing is written to out/<lesson>/<id>/ai/ so changes can be measured.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { QUANTITY_COLORS } from '../plan/schema.mjs';
import { formatReport, shownText, validatePlan } from '../plan/validate.mjs';
import { complete, countTokens, filesFor, parseJsonAnswer } from './provider.mjs';
import { BOARDS_PATCH, REPAIR, SOLVER_SYSTEM, plannerPrompt, plannerSystem, solverPrompt, wrapSolver } from './prompts.mjs';
import { runPython } from './python.mjs';

/** Numeric value of an option such as "86.9084 amu", "3.1 × 10^3 L", "36.4%"; null if it is not a number. */
export function optionValue(s) {
  const m = String(s).replace(/−/g, '-').match(/^\s*(-?\d+(?:\.\d+)?)(?:\s*[×x*]\s*10\^?\s*\(?(-?\d+)\)?)?/);
  return m ? Number(m[1]) * 10 ** Number(m[2] || 0) : null;
}

/** Checks the solver's answer against the options and the key. Returns { option, value, problem? }. */
export function verifyAnswer(q, ans) {
  const L = 'ABCDEFGH';
  if (!ans || (!ans.option && ans.value == null)) return { problem: 'the program did not call answer()' };
  // An open question (no options): the computed value is the answer.
  if (!q.options?.length) return ans.value != null ? { option: null, value: ans.value, unit: ans.unit } : { problem: 'an open question needs answer(value)' };
  const vals = (q.options || []).map(optionValue);
  let option = ans.option;
  if (ans.value != null && vals.length && vals.every((v) => v !== null)) {
    const rel = vals.map((v) => Math.abs(ans.value - v) / Math.max(Math.abs(v), 1e-12));
    const k = rel.indexOf(Math.min(...rel));
    if (rel[k] > 0.015) return { problem: `the computed answer ${ans.value} is more than 1.5% away from every option (closest ${L[k]}) ${q.options[k]}` };
    if (option && option !== L[k]) return { problem: `the program picked ${option}, but the closest option to ${ans.value} is ${L[k]}` };
    option = L[k];
  }
  if (!option || !L.slice(0, (q.options || []).length || 8).includes(option)) return { problem: `no valid option chosen (${option})` };
  return { option, value: ans.value, unit: ans.unit };
}

const ELEMENT_NAMES = Object.fromEntries(('H hydrogen,He helium,Li lithium,Be beryllium,B boron,C carbon,N nitrogen,O oxygen,' +
  'F fluorine,Ne neon,Na sodium,Mg magnesium,Al aluminium,Si silicon,P phosphorus,S sulfur,Cl chlorine,Ar argon,K potassium,' +
  'Ca calcium,Sc scandium,Ti titanium,V vanadium,Cr chromium,Mn manganese,Fe iron,Co cobalt,Ni nickel,Cu copper,Zn zinc,' +
  'Ga gallium,Ge germanium,As arsenic,Se selenium,Br bromine,Kr krypton,Rb rubidium,Sr strontium,Y yttrium,Zr zirconium,' +
  'Nb niobium,Mo molybdenum,Tc technetium,Ru ruthenium,Rh rhodium,Pd palladium,Ag silver,Cd cadmium,In indium,Sn tin,' +
  'Sb antimony,Te tellurium,I iodine,Xe xenon,Cs caesium,Ba barium,La lanthanum,Ce cerium,Nd neodymium,Eu europium,' +
  'Gd gadolinium,W tungsten,Pt platinum,Au gold,Hg mercury,Tl thallium,Pb lead,Bi bismuth,Po polonium,Rn radon,Ra radium,' +
  'Th thorium,U uranium,Pu plutonium').split(',').map((x) => x.split(' ')));

/** Safe narration fixes the harness always applies: isotope symbols are spoken as words ("Rb-85" -> "rubidium 85"). */
export function speakSymbols(plan) {
  const fixes = [];
  for (const b of plan.boards || []) for (const beat of b.beats || []) {
    // Only outside [[shown|spoken]] pairs, which are already spelled out.
    beat.say = beat.say.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
      : part.replace(/\b([A-Z][a-z]?)-(\d{1,3})\b/g, (m, el, n) => {
        if (!ELEMENT_NAMES[el]) return m;
        fixes.push(m);
        return `[[${m}|${ELEMENT_NAMES[el]} ${n}]]`;
      }))).join('');
  }
  return fixes;
}

/** Output caps per stage (a call that hits one is asked again with twice the room). */
export const MAX_TOKENS = { extract: 8192, solver: 8192, planner: { quick: 4096, explain: 8192, teach: 16384 } };
/** Reasoning per stage, for model specs without their own "#effort": solving thinks hard, so does a full lesson. */
export const EFFORT = { solver: 'high', planner: { quick: 'low', explain: 'low', teach: 'high' } };

const SPOKEN_SYMBOL = /(-?\d[\d.,]*)\s*°\s*C\b|°\s*C\b|[Δ∆]|×/g;
const spokenSymbol = (m, n) => `[[${m}|${n ? `${n} degrees Celsius` : /C$/.test(m) ? 'degrees Celsius' : m === '×' ? 'times' : 'delta '}]]`;
const STAGE_DIRECTION = /^\s*(?:\([^)]{1,40}\)|\[[^\]|]{1,40}\]|\*[^*]{1,40}\*)\s*[:,-]?\s*/;

/**
 * Deterministic fixes made before every check, so the model is never asked to fix them: symbols the voice would
 * misread (°C, Δ, ×) given a spoken form ([[°C|degrees Celsius]]: subtitles and "at" cues keep the symbol), a leading stage direction ("(pause)", "[warmly]") dropped from the narration,
 * a quantity colour used on the boards but missing from the colour key declared with the first phrase it marks.
 * Spoken text inside [[shown|spoken]] is left alone. Returns the list of changes.
 */
export function normalize(plan) {
  const fixes = [];
  for (const [bi, b] of (plan.boards || []).entries()) for (const [ki, beat] of (b.beats || []).entries()) {
    if (typeof beat.say !== 'string') continue;
    const before = beat.say;
    let say = before.replace(STAGE_DIRECTION, '');
    say = say.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
      : part.replace(SPOKEN_SYMBOL, spokenSymbol))).join('').replace(/ {2,}/g, ' ');
    if (say !== before && say.trim()) { beat.say = say; fixes.push(`boards[${bi}].beats[${ki}] say: "${before.slice(0, 40)}" -> "${say.slice(0, 40)}"`); }
  }
  if (plan.boards) {
    plan.colors ||= {};
    const text = JSON.stringify(plan.boards);
    const used = new Map();
    for (const m of text.matchAll(/\{([a-z]+)(?:#[\w-]+)?\|([^}]*)\}/g)) if (!used.has(m[1])) used.set(m[1], m[2]);
    for (const m of text.matchAll(/\\\\(blue|orange|green|purple|grey)\{|"(?:color|gas_color)":"([a-z]+)"/g)) {
      const c = m[1] || m[2];
      if (!used.has(c)) used.set(c, c);
    }
    for (const [c, phrase] of used) {
      if (!QUANTITY_COLORS.includes(c) || plan.colors[c]) continue;
      plan.colors[c] = phrase.replace(/[$*=]/g, '').trim().slice(0, 60) || c;
      fixes.push(`colors.${c}: declared as "${plan.colors[c]}"`);
    }
  }
  return fixes;
}

/** The boards every error is in, when every error is inside a board (else null: the plan itself needs work). */
export function errorBoards(report) {
  const boards = new Set();
  for (const e of report.errors) {
    const m = /^boards\[(\d+)\]/.exec(e.path || '');
    if (!m) return null;
    boards.add(Number(m[1]));
  }
  return boards.size ? [...boards].sort((a, b) => a - b) : null;
}

/** Applies a board patch ({ boards: { "<index>": board }, colors? }) to a copy of the plan; null if it does not fit. */
export function applyBoardPatch(plan, patch, allowed) {
  if (!patch?.boards || typeof patch.boards !== 'object' || Array.isArray(patch.boards)) return null;
  const next = structuredClone(plan);
  for (const [k, board] of Object.entries(patch.boards)) {
    const i = Number(k);
    if (!allowed.includes(i) || !board || typeof board !== 'object' || !Array.isArray(board.beats) ||
      board.beats.some((b) => !b || typeof b !== 'object' || typeof b.say !== 'string')) return null;
    next.boards[i] = board;
  }
  if (patch.colors && typeof patch.colors === 'object') next.colors = { ...next.colors, ...patch.colors };
  return next;
}

/** Harmless problems the harness fixes itself once the model has had its chances. Returns the list of changes. */
export function autofix(plan) {
  const fixes = [];
  const loose = (s) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  plan.boards.forEach((b, bi) => b.beats.forEach((beat, ki) => {
    const said = shownText(beat.say), low = said.toLowerCase();
    const fixAt = (o, what) => {
      if (!o.at || low.includes(o.at.toLowerCase())) return;
      // The same words with different punctuation or case: use the narration's spelling.
      const words = loose(o.at).split(' '), toks = said.split(/\s+/);
      for (let i = 0; i + words.length <= toks.length; i++) {
        if (loose(toks.slice(i, i + words.length).join(' ')) === words.join(' ')) {
          fixes.push(`boards[${bi}].beats[${ki}] ${what}: at "${o.at}" -> "${toks.slice(i, i + words.length).join(' ')}"`);
          o.at = toks.slice(i, i + words.length).join(' ');
          return;
        }
      }
      fixes.push(`boards[${bi}].beats[${ki}] ${what}: at "${o.at}" not in the narration, now fires when the beat starts`);
      delete o.at;
    };
    (beat.show || []).forEach((blk, si) => fixAt(blk, `show[${si}]`));
    (beat.cues || []).forEach((c, ci) => fixAt(c, `cues[${ci}]`));
  }));
  return fixes;
}

/**
 * files: the original upload ({ mimeType, data (base64), path }), sent to the solver so it reads the question from the
 * source itself (and corrects the copy it was given); the lesson writer works from the corrected text and the facts.
 */
export async function generate({ q, constants, llm, solverLlm = llm, fallbackLlm = process.env.SOLVER_FALLBACK || null, style = 'teach', options = {}, files = [], cacheDir, solveOnly = false, maxRepairs = 2, outDir, dry = false, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const calls = [];
  const call = async (stage, model, system, messages, opts = {}) => {
    const n = calls.filter((c) => c.stage === stage).length + 1;
    writeFileSync(join(ai, `${stage}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    log(`${q.id}: ${stage} call ${n} (${model})...`);
    let r = await complete(model, { stage, system, messages, json: true, log, ...opts });
    if (r.finish && /length|max_tokens/i.test(r.finish) && opts.maxTokens) {
      log(`${q.id}: ${stage} call ${n} hit its ${opts.maxTokens}-token cap, asking again with ${opts.maxTokens * 2}`);
      r = await complete(model, { stage, system, messages, json: true, log, ...opts, maxTokens: opts.maxTokens * 2 });
    }
    writeFileSync(join(ai, `${stage}-${n}.txt`), r.text);
    calls.push({ stage, n, model, ...r.usage, ms: r.ms, finish: r.finish });
    log(`${q.id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(0)} s`);
    return r.text;
  };
  const summary = { id: q.id, style, options, llm, solverLlm, calls, started: new Date().toISOString() };
  const save = () => writeFileSync(join(ai, 'summary.json'), JSON.stringify(summary, null, 1));

  if (dry) {
    const sys = plannerSystem(style);
    const tokens = { solver: await countTokens(solverLlm, { system: SOLVER_SYSTEM, messages: [{ role: 'user', content: solverPrompt(q, constants, { attached: files.length > 0 }), files }] }),
      planner_without_facts: await countTokens(llm, { system: sys, messages: [{ role: 'user', content: q.text }] }) };
    writeFileSync(join(ai, 'planner-system.txt'), sys);
    return { dry: true, tokens };
  }

  // 1–2. Solve with code and verify (one repair). A solution is kept per question (cacheDir), so another explanation
  // type for the same question, or a retry, only writes a new lesson.
  let solved, run, verified;
  const key = createHash('sha1').update(JSON.stringify([q.text, q.options, constants, solverLlm, files.map((f) => [f.mimeType, f.data.length])])).digest('hex').slice(0, 12);
  const cacheFile = cacheDir && join(cacheDir, `${q.id}-${key}.json`);
  if (cacheFile && existsSync(cacheFile)) {
    const c = JSON.parse(readFileSync(cacheFile, 'utf8'));
    ({ solved, run, verified } = c);
    if (c.corrected) summary.corrected = c.corrected;
    q = c.q;
    summary.solver = { cached: true, answer: run.answer, facts: Object.keys(run.facts).length };
    log(`${q.id}: reusing the solution from before (no solver call)`);
  }
  const attach = filesFor(solverLlm, files);
  let sent = attach; // the files the current attempt's model got
  const msgs = [{ role: 'user', content: solverPrompt(q, constants, { attached: attach.length > 0 }), files: attach }];
  // Two tries with the solver; a stronger model (fallbackLlm, $SOLVER_FALLBACK) gets one fresh try after that.
  const tries = fallbackLlm && fallbackLlm !== solverLlm ? 3 : 2;
  for (let attempt = 1; attempt <= tries && !solved; attempt++) {
    const model = attempt === 3 ? fallbackLlm : solverLlm;
    if (attempt === 3) {
      // A fresh conversation, with the files prepared for the fallback model (a PDF may need to be page images).
      const files3 = filesFor(fallbackLlm, files);
      msgs.splice(0, msgs.length, { role: 'user', content: solverPrompt(q, constants, { attached: files3.length > 0 }), files: files3 });
      sent = files3;
      log(`${q.id}: escalating the solver to ${fallbackLlm}`);
    }
    const text = await call('solver', model, SOLVER_SYSTEM, msgs, { maxTokens: MAX_TOKENS.solver, effort: EFFORT.solver });
    let problem = null;
    try {
      solved = parseJsonAnswer(text);
      for (const k of ['asked', 'big_idea', 'steps', 'twin', 'python']) if (!solved[k]) throw new Error(`missing "${k}"`);
      // The solver read the original: its version of the question wins over the quick copy.
      const fixed = solved.question;
      if (sent.length && fixed?.text && (fixed.text.trim() !== q.text.trim() || JSON.stringify(fixed.options || []) !== JSON.stringify(q.options || []))) {
        summary.corrected = { before: { text: q.text, options: q.options }, after: { text: fixed.text, options: fixed.options || [] } };
        q = { ...q, text: fixed.text.trim(), options: Array.isArray(fixed.options) ? fixed.options.map(String) : q.options };
        log(`${q.id}: the solver corrected the question from the original`);
      }
      run = runPython(wrapSolver(solved.python));
      if (!run.ok) problem = `your Python failed:\n${run.error}`;
      else {
        const out = JSON.parse(run.stdout.trim().split('\n').pop());
        run.facts = out.facts; run.answer = out.answer;
        if (!Object.keys(run.facts).length) problem = 'your Python recorded no facts';
        else { verified = verifyAnswer(q, run.answer); problem = verified.problem ?? null; }
      }
      if (!problem && q.key && verified.option !== q.key && tries === 3 && attempt < 3) {
        // A disagreement with the answer key goes straight to the fallback (the key is never shown to a solver).
        log(`${q.id}: solver answered ${verified.option}, key says ${q.key}`);
        solved = null; attempt = 2;
        continue;
      }
    } catch (e) { problem = `your answer could not be used: ${e.message}`; }
    summary.solver = { attempt, model, problem, answer: run?.answer, facts: run?.facts && Object.keys(run.facts).length };
    save();
    if (!problem) break;
    solved = null; // the attempt failed: ask again
    log(`${q.id}: solver problem: ${problem}`);
    if (attempt === tries) throw new Error(`${q.id}: the solver failed ${tries === 3 ? 'twice, and so did the fallback' : 'twice'}: ${problem}`);
    msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `${problem}\nReturn the complete corrected JSON.` });
  }
  writeFileSync(join(ai, 'facts.json'), JSON.stringify({ facts: run.facts, answer: run.answer }, null, 1));
  summary.question = { id: q.id, text: q.text, options: q.options || [] };
  if (q.key && verified.option !== q.key) {
    // A wrong answer in a teaching video is the worst failure: stop here (a stronger model would be asked next).
    summary.verdict = `solver answered ${verified.option}, key says ${q.key}`;
    save();
    throw new Error(`${q.id}: ${summary.verdict}; no lesson written`);
  }
  if (cacheFile && !summary.solver.cached) {
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(cacheFile, JSON.stringify({ q, solved, run: { facts: run.facts, answer: run.answer }, verified, corrected: summary.corrected }));
  }
  log(`${q.id}: answer ${verified.option ?? ''}${verified.value != null ? ` (${+verified.value.toPrecision(7)})` : ''}${q.key ? ', matches the key' : ', no key to compare with'}; ${Object.keys(run.facts).length} facts`);

  if (solveOnly) {
    summary.finished = new Date().toISOString();
    summary.totals = calls.reduce((t, c) => ({ input: t.input + (c.input || 0), output: t.output + (c.output || 0), thinking: t.thinking + (c.thinking || 0), ms: t.ms + c.ms }), { input: 0, output: 0, thinking: 0, ms: 0 });
    save();
    return { summary, verified, q, solved, facts: run.facts, answer: run.answer, calls };
  }

  // 3–4. Plan, validate, repair.
  const system = plannerSystem(style);
  const pm = [{ role: 'user', content: plannerPrompt(q, solved, run.facts, verified, style, options) }];
  let plan, report;
  const plannerOpts = { maxTokens: MAX_TOKENS.planner[style] || 8192, effort: EFFORT.planner[style] || 'low' };
  const check = (p) => {
    const spoken = speakSymbols(p);
    if (spoken.length) log(`${q.id}: spoke ${spoken.length} isotope symbol(s) as words`);
    p.style = style; // the type the student chose, whatever the model wrote
    p.options = options;
    p.source = { text: q.text, options: q.options || [], constants: constants || '' };
    p.facts = run.facts;
    const fixed = normalize(p);
    if (fixed.length) { (summary.normalized ||= []).push(...fixed); log(`${q.id}: harness normalized ${fixed.length} item(s)`); }
    const r = validatePlan(p);
    if (verified.option && p.answer?.option && p.answer.option !== verified.option) {
      r.errors.push({ path: 'answer', message: `the verified answer is ${verified.option}, not ${p.answer.option}` });
      r.ok = false;
    }
    return r;
  };
  let lastText = null;
  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    // A plan whose errors are all inside a few boards gets those boards back, not a whole new plan.
    const only = attempt > 0 && plan?.boards && errorBoards(report);
    let text, patched = false;
    if (only) {
      const patchMsgs = [...pm, { role: 'assistant', content: lastText }, { role: 'user', content: BOARDS_PATCH(only, formatReport(report)) }];
      text = await call('planner', llm, system, patchMsgs, plannerOpts);
      let next = null, answer = null;
      try { answer = parseJsonAnswer(text); next = applyBoardPatch(plan, answer, only); } catch { next = null; }
      if (Array.isArray(answer?.boards)) {
        log(`${q.id}: the model returned the whole plan instead of a board patch`);
      } else if (next) {
        const r = check(next);
        summary.patches = [...(summary.patches || []), { boards: only, chars: text.length, planChars: lastText.length }];
        log(`${q.id}: board patch for ${only.join(', ')} (${text.length} chars vs ${lastText.length} for the plan)`);
        plan = next; report = r; lastText = JSON.stringify(next); patched = true;
      } else {
        pm.push({ role: 'assistant', content: lastText }, { role: 'user', content: REPAIR(formatReport(report)) });
        text = await call('planner', llm, system, pm, plannerOpts);
        only && log(`${q.id}: the board patch did not fit; the whole plan was written again`);
      }
    } else {
      if (attempt > 0) pm.push({ role: 'assistant', content: lastText }, { role: 'user', content: REPAIR(formatReport(report)) });
      text = await call('planner', llm, system, pm, plannerOpts);
    }
    if (!patched) {
      try {
        plan = parseJsonAnswer(text);
        report = check(plan);
      } catch (e) {
        report = { ok: false, errors: [{ path: '(plan)', message: `not valid JSON: ${e.message}` }], warnings: [] };
      }
      lastText = text;
    }
    summary.planner = { attempt, errors: report.errors.length, warnings: report.warnings.length, stats: report.stats };
    writeFileSync(join(ai, `planner-${attempt + 1}.report.txt`), formatReport(report));
    save();
    log(`${q.id}: plan attempt ${attempt + 1}: ${report.errors.length} errors, ${report.warnings.length} warnings`);
    if (report.ok || attempt === maxRepairs) break;
  }

  // 5. Last resort for harmless problems.
  if (!report.ok && plan?.boards) {
    summary.autofix = autofix(plan);
    if (summary.autofix.length) { report = validatePlan(plan); log(`${q.id}: harness fixed ${summary.autofix.length} cue phrase(s)`); }
  }
  summary.accepted = report.ok;
  summary.finished = new Date().toISOString();
  summary.totals = calls.reduce((t, c) => ({ input: t.input + (c.input || 0), cached: t.cached + (c.cached || 0), output: t.output + (c.output || 0), thinking: t.thinking + (c.thinking || 0), ms: t.ms + c.ms }), { input: 0, cached: 0, output: 0, thinking: 0, ms: 0 });
  save();
  return { plan, report, summary };
}
