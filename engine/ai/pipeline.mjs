// Question -> verified lesson plan, one question at a time:
//   1–2. solve and verify (solve.mjs): the model writes Python, the harness runs it and keeps the facts; the computed
//      answer must match an option, two solves must agree or a stronger one decide, and the key (if any) must agree
//   3. plan: the model writes the lesson plan from the analysis and the facts
//   4. validate: template, sync, voice, TeX, colours, numbers traced to facts; what the harness cannot fix itself
//      (engine/plan/fix.mjs) goes back to the model (repair)
// Every prompt, response, token count and timing is written to out/<lesson>/<id>/ai/ so changes can be measured.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalize, renameFields, settleBoard, speakSymbols } from '../plan/fix.mjs';
import { formatReport, lessonContext, validatePlan } from '../plan/validate.mjs';
import { dollars, totals } from './prices.mjs';
import { complete, countTokens, parseJsonAnswer } from './provider.mjs';
import { BOARD_SYSTEM, REPAIR, SOLVER_SYSTEM, boardRepairPrompt, plannerPrompt, plannerSystem, practiceProblem, solverPrompt } from './prompts.mjs';
import { needsTwin, solve } from './solve.mjs';

// The solver's checks live in solve.mjs; the app and the quiz import them from here.
export { optionValue, solutionKey, toolResult, verifyAnswer } from './solve.mjs';

/** Output caps per stage, thinking included (a call that hits one is asked again with twice the room). A cap costs
 * nothing unless used: it only stops a runaway answer. The solver's and the reader's are in solve.mjs and extract.mjs. */
export const MAX_TOKENS = { planner: { quick: 4096, explain: 8192, teach: 16384 }, board: 4096 };
/** Reasoning per stage, for model specs without their own "#effort" (the solver's, per role, is SOLVER_EFFORT in
 * solve.mjs; the reader's READ_EFFORT in extract.mjs). Writing the lesson does not think, for every type: with thinking,
 * DeepSeek's first teach board came after 50–85 s (16k thinking tokens); without it, after 3–7 s. What the thinking
 * bought (the lesson's structure) now comes from the harness: the outline in the prompt (lessonOutline), its own fixes
 * to each board (fix.mjs), small repairs of one board, and the boards it writes itself when one is missing. Repairs and
 * those boards do not think either. */
export const EFFORT = { planner: { quick: 'none', explain: 'none', teach: 'none' } };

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

/**
 * files: the original upload ({ mimeType, data (base64), path }), sent to the solver so it reads the question from the
 * source itself (and corrects the copy it was given); the lesson writer works from the corrected text and the facts.
 * cacheDir / sharedDir: solutions kept for this upload and shared by every upload (solve.mjs). needTwin: solve a twin
 * problem (by default when the lesson type and settings have a "your turn" board). solverMode: "agree" or "single".
 */
export async function generate({ q, constants, llm, solverLlm = llm, fallbackLlm = process.env.SOLVER_FALLBACK || null, solverTools = process.env.APP_SOLVER_TOOLS !== '0', solverMode, style = 'teach', options = {}, learner = null, needTwin = needsTwin(style, options), files = [], cacheDir, sharedDir = null, solveOnly = false, maxRepairs = 2, outDir, dry = false, log = console.log }) {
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
      const first = r;
      r = mergeUsage(await complete(model, { stage, system, messages, json: true, log, ...opts, maxTokens: opts.maxTokens * 2 }), first);
      if (capped(r.finish)) throw new Error(`${q.id}: ${stage} capped twice, not using a cut answer`);
    }
    writeFileSync(join(ai, `${stage}-${n}.txt`), r.text);
    calls.push({ stage, n, model, ...r.usage, ms: r.ms, finish: r.finish });
    log(`${q.id}: ${stage} call ${n}: ${r.usage.input ?? '?'} in (${r.usage.cached ?? 0} cached), ${r.usage.output ?? '?'} out, ${r.usage.thinking ?? 0} thinking, ${(r.ms / 1000).toFixed(0)} s, ${dollars(r.usage.cost)}`);
    return r.text;
  };
  const summary = { id: q.id, style, options, llm, solverLlm, calls, started: new Date().toISOString() };
  const save = () => writeFileSync(join(ai, 'summary.json'), JSON.stringify(summary, null, 1));

  if (dry) {
    const sys = plannerSystem(style);
    const tokens = { solver: await countTokens(solverLlm, { system: SOLVER_SYSTEM, messages: [{ role: 'user', content: solverPrompt(q, constants, { attached: files.length > 0, twin: needTwin }), files }] }),
      planner_without_facts: await countTokens(llm, { system: sys, messages: [{ role: 'user', content: q.text }] }) };
    writeFileSync(join(ai, 'planner-system.txt'), sys);
    return { dry: true, tokens };
  }

  // 1–2. Solve with code and verify. A solution is kept per question (cacheDir), so another explanation type for the
  // same question, or a retry, only writes a new lesson.
  const sol = await solve({ q, constants, files, llm: solverLlm, fallbackLlm, tools: solverTools, mode: solverMode, needTwin, cacheDir, sharedDir, outDir, log })
    .catch((e) => { if (e.solve) { calls.push(...e.solve.calls); Object.assign(summary, e.solve.summary); save(); } throw e; });
  calls.push(...sol.calls);
  Object.assign(summary, sol.summary);
  save();
  const { solved, run, verified } = sol;
  q = sol.q;

  if (solveOnly) {
    summary.finished = new Date().toISOString();
    summary.totals = totals(calls);
    save();
    return { summary, verified, q, solved, facts: run.facts, answer: run.answer, calls };
  }

  // 3–4. Plan, validate, repair.
  const system = plannerSystem(style);
  // learner: the student's profile, in this prompt only (the plan, shared by students, never keeps it).
  const pm = [{ role: 'user', content: plannerPrompt(q, solved, run.facts, verified, style, learner ? { ...options, learner } : options) }];
  let plan, report;
  const plannerOpts = { maxTokens: MAX_TOKENS.planner[style] || 8192, effort: EFFORT.planner[style] || 'low' };
  const check = (p) => {
    const spoken = speakSymbols(p);
    if (spoken.length) log(`${q.id}: spoke ${spoken.length} isotope symbol(s) as words`);
    p.style = style; // the type the student chose, whatever the model wrote
    p.options = options;
    if (q.concepts?.length) p.concepts = q.concepts; // the reader's, when it named them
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
    // A plan whose errors are all inside a few boards: each of them is repaired on its own (one small call per board,
    // as in a streamed lesson), not the whole plan.
    const only = attempt > 0 && plan?.boards && errorBoards(report);
    let text, patched = false;
    if (only) {
      const next = structuredClone(plan);
      for (const bi of only) {
        const errors = report.errors.filter((e) => new RegExp(`^boards\\[${bi}\\](?!\\d)`).test(e.path));
        const answer = await call('board-repair', llm, BOARD_SYSTEM, [{ role: 'user', content: boardRepairPrompt(next, bi, formatReport({ errors, warnings: [] }), { style, options }) }],
          { maxTokens: MAX_TOKENS.board, effort: 'none' });
        try {
          const board = parseJsonAnswer(answer);
          if (Array.isArray(board?.beats)) next.boards[bi] = { ...board, role: next.boards[bi].role }; // fixed, not another kind of board
        } catch (e) { log(`${q.id}: the repair of board ${bi + 1} was not JSON: ${e.message}`); }
      }
      summary.patches = [...(summary.patches || []), { boards: only }];
      log(`${q.id}: boards ${only.map((i) => i + 1).join(', ')} repaired on their own`);
      plan = next; report = check(next); lastText = JSON.stringify(next); patched = true;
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
