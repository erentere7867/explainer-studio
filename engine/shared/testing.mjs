// The self-tests' runner: every test runs, each failure says where, and the process fails if any did.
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
