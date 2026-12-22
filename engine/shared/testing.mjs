import { compileBoard } from '../plan/compile.mjs';
import { formatReport, validatePlan } from '../plan/validate.mjs';

// What the self-tests share. The runner: every test runs, each failure says where, and the process fails if any did.
export function runner() {
  let n = 0, failed = 0;
  return {
    async test(name, fn) {
      n++;
      try { await fn(); console.log(`ok ${n} ${name}`); }
      catch (e) { failed++; process.exitCode = 1; console.error(`FAILED ${n} ${name}\n${String(e.stack || e).split('\n').slice(0, 24).join('\n')}\n`); }
    },
    done: () => console.log(failed ? `${failed} of ${n} FAILED` : `${n} passed`),
  };
}

/** A whole plan compiled at once, or the reason it cannot be. */
export function compilePlan(plan, options) {
  const report = validatePlan(plan, options);
  if (!report.ok) throw new Error(`invalid lesson plan:\n${formatReport(report)}`);
  return { part: { label: plan.label, topic: plan.topic, scenes: plan.boards.map((b, i) => compileBoard(b, i, report.held)) }, report };
}
