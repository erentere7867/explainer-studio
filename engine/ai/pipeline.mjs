// Question -> verified lesson plan, one question at a time:
//   1. solve: the model analyses the question and writes Python; the harness runs it and keeps the printed facts
//   2. verify: the computed answer must match an option and the answer key (if any); otherwise stop
//   3. plan: the model writes the lesson plan from the analysis and the facts
//   4. validate: template, sync, voice, TeX, colours, numbers traced to facts; what the harness cannot fix itself
//      (engine/plan/fix.mjs) goes back to the model (repair)
// Every prompt, response, token count and timing is written to out/<lesson>/<id>/ai/ so changes can be measured.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalize, renameFields, settleBoard, speakSymbols } from '../plan/fix.mjs';
import { formatReport, lessonContext, validatePlan } from '../plan/validate.mjs';
import { dollars, totals } from './prices.mjs';
import { complete, countTokens, filesFor, parseJsonAnswer } from './provider.mjs';
import { BOARDS_PATCH, REPAIR, RUN_PYTHON, SOLVER_SYSTEM, SOLVER_TOOLS, plannerPrompt, plannerSystem, practiceProblem, solverPrompt, wrapSolver } from './prompts.mjs';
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

/** Output caps per stage, thinking included (a call that hits one is asked again with twice the room). A cap costs
 * nothing unless used: it only stops a runaway answer. DeepSeek at high effort can think past 8k on a hard question. */
export const MAX_TOKENS = { extract: 8192, solver: 16384, planner: { quick: 4096, explain: 8192, teach: 16384 } };
/** Reasoning per stage, for model specs without their own "#effort". Solving thinks hard: a wrong answer is the worst
 * failure, the answer key that would catch one is often missing, and solving is a small part of the cost (about
 * $0.003 a question with DeepSeek). Writing the lesson thinks little: thinking was three quarters of its output, and the
 * board checks and repairs catch what low effort misses. A quick lesson is written without thinking: measured on six
 * questions, every lesson came through, at half the cost, its first board 4 s after solving instead of 19 s. Longer
 * types keep low effort: without it a teach lesson once left out its answer board. A board's repair thinks as its
 * lesson's writer does. */
export const EFFORT = { solver: 'high', planner: { quick: 'none', explain: 'low', teach: 'low' } };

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

/**
 * files: the original upload ({ mimeType, data (base64), path }), sent to the solver so it reads the question from the
 * source itself (and corrects the copy it was given); the lesson writer works from the corrected text and the facts.
 */
/** The key a solution is shared under across uploads and students: the question alone (spacing ignored), not who asked
 * it, from which photo, or with which model. */
export function solutionKey(q, constants) {
  const norm = (x) => String(x || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([norm(q.text), (q.options || []).map(norm), norm(constants)])).digest('hex').slice(0, 24);
}

/**
 * sharedDir: solutions shared by every upload (solutionKey), so the same question from another student is not solved
 * again. One that disagrees with this upload's answer key is not used.
 */
/**
 * One run_python call: the program's result and what the solver is told (printed lines, facts, answer, the option it
 * matches, and anything the later checks would refuse). The answer key is never shown.
 */
export function runTool(q, code) {
  const run = runPython(wrapSolver(code));
  if (!run.ok) return { text: `the program failed:\n${String(run.error).slice(0, 2000)}` };
  const lines = run.stdout.trim().split('\n');
  let out;
  try { out = JSON.parse(lines.pop()); } catch { return { text: 'the program printed no result (do not print after the last line)' }; }
  const names = Object.keys(out.facts || {});
  const facts = Object.entries(out.facts || {}).map(([k, f]) => `${k} = ${typeof f.value === 'number' ? +f.value.toPrecision(8) : JSON.stringify(f.value)}${f.unit ? ` ${f.unit}` : ''}`);
  const check = verifyAnswer({ options: q.options }, out.answer);
  // What the harness would refuse later, said now, while the program is in front of the solver.
  const missing = [!names.length && 'no facts recorded: call fact() for every number the lesson shows',
    !names.some((n) => /^twin_?answer/i.test(n)) && 'no twin_answer fact: solve the twin problem too and record its answer'].filter(Boolean);
  return { run, ok: !check.problem && !missing.length, text: [lines.length ? `printed:\n${lines.join('\n').slice(0, 1500)}` : '',
    `facts (${facts.length}):\n${facts.join('\n').slice(0, 4000)}`, `answer: ${JSON.stringify(out.answer)}`,
    check.problem ? `check: ${check.problem}` : check.option ? `check: matches option ${check.option}. Wrong options are built from common mistakes, so a match ` +
      'does not show the method is right: make sure the program computes exactly the quantity the question asks for.' : 'check: an open question: the value is the answer',
    ...missing.map((m) => `missing: ${m}`)].filter(Boolean).join('\n\n') };
}
export const toolResult = (q, code) => runTool(q, code).text;

/** What the solver writes for "python" when its final program is the one it ran last (so it is not written twice). */
const SAME_PROGRAM = /^\s*same as (the )?last run\.?\s*$/i;

/** The most programs the solver may run with the tool before it must answer. */
const TOOL_RUNS = 4;

export async function generate({ q, constants, llm, solverLlm = llm, fallbackLlm = process.env.SOLVER_FALLBACK || null, solverTools = process.env.APP_SOLVER_TOOLS !== '0', style = 'teach', options = {}, files = [], cacheDir, sharedDir = null, solveOnly = false, maxRepairs = 2, outDir, dry = false, log = console.log }) {
  const ai = join(outDir, 'ai');
  mkdirSync(ai, { recursive: true });
  const calls = [];
  const call = async (stage, model, system, messages, opts = {}) => {
    const n = calls.filter((c) => c.stage === stage).length + 1;
    writeFileSync(join(ai, `${stage}-${n}.prompt.txt`), `${system}\n\n${messages.map((m) => `--- ${m.role}\n${m.content}`).join('\n\n')}`);
    log(`${q.id}: ${stage} call ${n} (${model})...`);
    const capped = (finish) => finish && /length|max_tokens/i.test(finish) && opts.maxTokens;
    // A call that used its whole cap (often all of it thinking, so with no answer at all) is asked again with twice the room.
    let r = await complete(model, { stage, system, messages, json: true, log, ...opts }).catch((e) => { if (capped(e.finish)) return { finish: e.finish, empty: true }; throw e; });
    if (capped(r.finish)) {
      log(`${q.id}: ${stage} call ${n} hit its ${opts.maxTokens}-token cap${r.empty ? ' with no answer' : ''}, asking again with ${opts.maxTokens * 2}`);
      r = await complete(model, { stage, system, messages, json: true, log, ...opts, maxTokens: opts.maxTokens * 2 });
    }
    writeFileSync(join(ai, `${stage}-${n}.txt`), r.text);
    calls.push({ stage, n, model, ...r.usage, ms: r.ms, finish: r.finish });
    log(`${q.id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(0)} s, ${dollars(r.usage.cost)}`);
    return r.text;
  };
  // The solver with the run_python tool: it runs its program (up to TOOL_RUNS times) and sees the facts, the answer
  // and the option it matches before it replies with the usual JSON. Each round is one call in the summary.
  let lastRun = null; // the last program the solver ran with the tool, and its result
  const solveWithTools = async (model, msgs) => {
    const convo = [...msgs];
    for (let runs = 0; ;) {
      const n = calls.filter((c) => c.stage === 'solver').length + 1;
      log(`${q.id}: solver call ${n} (${model}, with run_python)...`);
      writeFileSync(join(ai, `solver-${n}.prompt.txt`), `${SOLVER_SYSTEM + SOLVER_TOOLS}\n\n${convo.map((m) => `--- ${m.role}\n${m.content || ''}${m.tool_calls ? `\n${JSON.stringify(m.tool_calls)}` : ''}`).join('\n\n')}`);
      // The tool stays offered throughout: told it may not call tools, DeepSeek writes the call as markup in its answer
      // instead. Runs past the limit are refused with a reason, and the model then answers.
      const r = await complete(model, { stage: 'solver', system: SOLVER_SYSTEM + SOLVER_TOOLS, messages: convo, json: true, log,
        tools: [RUN_PYTHON], maxTokens: MAX_TOKENS.solver, effort: EFFORT.solver });
      calls.push({ stage: 'solver', n, model, ...r.usage, ms: r.ms, finish: r.finish, toolCalls: r.toolCalls?.length || 0 });
      writeFileSync(join(ai, `solver-${n}.txt`), r.toolCalls?.length ? JSON.stringify({ tool_calls: r.toolCalls }, null, 1) : r.text);
      log(`${q.id}: solver call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(0)} s, ${dollars(r.usage.cost)}${r.toolCalls?.length ? `, ran ${r.toolCalls.length} program(s)` : ''}`);
      if (!r.toolCalls?.length) return r.text;
      if (runs >= TOOL_RUNS + 2) throw new Error(`the solver kept running programs after ${TOOL_RUNS} runs and was told to answer`);
      convo.push({ role: 'assistant', content: r.text || '', tool_calls: r.toolCalls, ...(r.reasoning && { reasoning_content: r.reasoning }) });
      for (const tc of r.toolCalls) {
        runs++;
        let code = '';
        try { code = JSON.parse(tc.function?.arguments || '{}').code || ''; } catch {}
        let result;
        if (runs > TOOL_RUNS) result = `not run: all ${TOOL_RUNS} runs are used. Reply now with the final JSON object.`;
        else if (!code) result = 'run_python needs {"code": "..."}';
        else {
          const t = runTool(q, code);
          if (t.run) lastRun = { code, run: t.run }; // the final answer may point at it instead of copying it
          result = t.text;
        }
        convo.push({ role: 'tool', tool_call_id: tc.id, content: result });
      }
    }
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
  const sharedFile = sharedDir && join(sharedDir, `${solutionKey(q, constants)}.json`);
  if (cacheFile && existsSync(cacheFile)) {
    const c = JSON.parse(readFileSync(cacheFile, 'utf8'));
    ({ solved, run, verified } = c);
    if (c.corrected) summary.corrected = c.corrected;
    q = c.q;
    summary.solver = { cached: true, answer: run.answer, facts: Object.keys(run.facts).length };
    log(`${q.id}: reusing the solution from before (no solver call)`);
  } else if (sharedFile && existsSync(sharedFile)) {
    const c = JSON.parse(readFileSync(sharedFile, 'utf8'));
    if (q.key && c.verified?.option && c.verified.option !== q.key) {
      log(`${q.id}: a shared solution answers ${c.verified.option}, this upload's key says ${q.key}; solving again`);
    } else {
      ({ solved, run, verified } = c);
      if (c.corrected) summary.corrected = c.corrected;
      q = { ...c.q, id: q.id, key: q.key };
      summary.solver = { cached: 'shared', answer: run.answer, facts: Object.keys(run.facts).length };
      log(`${q.id}: reusing a solution another upload of this question got (no solver call)`);
      if (cacheFile) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(cacheFile, JSON.stringify(c)); } // the tutor reads it here
    }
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
    const text = solverTools && !/^gemini:/.test(model) ? await solveWithTools(model, msgs)
      : await call('solver', model, SOLVER_SYSTEM, msgs, { maxTokens: MAX_TOKENS.solver, effort: EFFORT.solver });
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
      // A program the solver already ran with the tool is not run again (it is deterministic); "same as last run"
      // stands for it, so the solver does not write it twice.
      if (lastRun && (SAME_PROGRAM.test(String(solved.python)) || solved.python === lastRun.code)) {
        solved.python = lastRun.code;
        run = { ...lastRun.run };
      } else run = runPython(wrapSolver(solved.python));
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
  if (!summary.solver.cached) {
    const record = JSON.stringify({ q, solved, run: { facts: run.facts, answer: run.answer }, verified, corrected: summary.corrected });
    for (const [dir, file] of [[cacheDir, cacheFile], [sharedDir, sharedFile]]) if (file) { mkdirSync(dir, { recursive: true }); writeFileSync(file, record); }
  }
  log(`${q.id}: answer ${verified.option ?? ''}${verified.value != null ? ` (${+verified.value.toPrecision(7)})` : ''}${q.key ? ', matches the key' : ', no key to compare with'}; ${Object.keys(run.facts).length} facts`);

  if (solveOnly) {
    summary.finished = new Date().toISOString();
    summary.totals = totals(calls);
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
    const twin = practiceProblem(solved, style, options);
    p.source = { text: q.text, options: q.options || [], constants: constants || '', ...(twin && { twin }) };
    p.facts = run.facts;
    const fixed = normalize(p);
    if (fixed.length) { (summary.normalized ||= []).push(...fixed); log(`${q.id}: harness normalized ${fixed.length} item(s)`); }
    let r = validatePlan(p);
    const renamed = renameFields(p, r);
    if (renamed.length) { (summary.normalized ||= []).push(...renamed); log(`${q.id}: harness renamed ${renamed.length} field(s)`); r = validatePlan(p); }
    // What the check found that the harness can fix itself, board by board, before any repair call (as when streamed).
    if (!r.ok && Array.isArray(p.boards) && p.boards.every((b) => b && typeof b === 'object' && Array.isArray(b.beats))) {
      const ctx = lessonContext(p);
      const done = p.boards.flatMap((_, bi) => settleBoard(p, bi, ctx, verified).fixes);
      if (done.length) { (summary.fixed ||= []).push(...done); log(`${q.id}: harness fixed ${done.length} item(s) the check found`); r = validatePlan(p); }
    }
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

  summary.accepted = report.ok;
  summary.finished = new Date().toISOString();
  summary.totals = totals(calls);
  save();
  return { plan, report, summary };
}
