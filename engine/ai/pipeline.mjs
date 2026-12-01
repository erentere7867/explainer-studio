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
import { formatReport, shownText, validatePlan } from '../plan/validate.mjs';
import { complete, countTokens, filesFor, parseJsonAnswer } from './provider.mjs';
import { REPAIR, SOLVER_SYSTEM, plannerPrompt, plannerSystem, solverPrompt, wrapSolver } from './prompts.mjs';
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
export async function generate({ q, constants, llm, solverLlm = llm, style = 'teach', options = {}, files = [], cacheDir, solveOnly = false, maxRepairs = 2, outDir, dry = false, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const calls = [];
  const call = async (stage, model, system, messages, opts = {}) => {
    const n = calls.filter((c) => c.stage === stage).length + 1;
    writeFileSync(join(ai, `${stage}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    log(`${q.id}: ${stage} call ${n} (${model})...`);
    const r = await complete(model, { stage, system, messages, json: true, log, ...opts });
    writeFileSync(join(ai, `${stage}-${n}.txt`), r.text);
    calls.push({ stage, n, model, ...r.usage, ms: r.ms, finish: r.finish });
    log(`${q.id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(0)} s`);
    return r.text;
  };
  const summary = { id: q.id, style, options, llm, solverLlm, calls, started: new Date().toISOString() };
  const save = () => writeFileSync(join(ai, 'summary.json'), JSON.stringify(summary, null, 1));

  if (dry) {
    const sys = plannerSystem(style, options);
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
  const msgs = [{ role: 'user', content: solverPrompt(q, constants, { attached: attach.length > 0 }), files: attach }];
  for (let attempt = 1; attempt <= 2 && !solved; attempt++) {
    const text = await call('solver', solverLlm, SOLVER_SYSTEM, msgs);
    let problem = null;
    try {
      solved = parseJsonAnswer(text);
      for (const k of ['asked', 'big_idea', 'steps', 'twin', 'python']) if (!solved[k]) throw new Error(`missing "${k}"`);
      // The solver read the original: its version of the question wins over the quick copy.
      const fixed = solved.question;
      if (attach.length && fixed?.text && (fixed.text.trim() !== q.text.trim() || JSON.stringify(fixed.options || []) !== JSON.stringify(q.options || []))) {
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
    } catch (e) { problem = `your answer could not be used: ${e.message}`; }
    summary.solver = { attempt, problem, answer: run?.answer, facts: run?.facts && Object.keys(run.facts).length };
    save();
    if (!problem) break;
    solved = null; // the attempt failed: ask again
    log(`${q.id}: solver problem: ${problem}`);
    if (attempt === 2) throw new Error(`${q.id}: the solver failed twice: ${problem}`);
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
  const system = plannerSystem(style, options);
  const pm = [{ role: 'user', content: plannerPrompt(q, solved, run.facts, verified, style, options) }];
  let plan, report;
  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    const text = await call('planner', llm, system, pm, { maxTokens: 65536 });
    try {
      plan = parseJsonAnswer(text);
      const spoken = speakSymbols(plan);
      if (spoken.length) log(`${q.id}: spoke ${spoken.length} isotope symbol(s) as words`);
      plan.style = style; // the type the student chose, whatever the model wrote
      plan.options = options;
      plan.source = { text: q.text, options: q.options || [], constants: constants || '' };
      plan.facts = run.facts;
      report = validatePlan(plan);
      if (verified.option && plan.answer?.option && plan.answer.option !== verified.option) {
        report.errors.push({ path: 'answer', message: `the verified answer is ${verified.option}, not ${plan.answer.option}` });
        report.ok = false;
      }
    } catch (e) {
      report = { ok: false, errors: [{ path: '(plan)', message: `not valid JSON: ${e.message}` }], warnings: [] };
    }
    summary.planner = { attempt, errors: report.errors.length, warnings: report.warnings.length, stats: report.stats };
    writeFileSync(join(ai, `planner-${attempt + 1}.report.txt`), formatReport(report));
    save();
    log(`${q.id}: plan attempt ${attempt + 1}: ${report.errors.length} errors, ${report.warnings.length} warnings`);
    if (report.ok || attempt === maxRepairs) break;
    pm.push({ role: 'assistant', content: text }, { role: 'user', content: REPAIR(formatReport(report)) });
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
