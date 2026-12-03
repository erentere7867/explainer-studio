// What the server keeps about a lesson being made, from the engine's events alone (engine/events.mjs; the types are in
// docs/upgrade/PLAN.md, section 4), and job files written without holding up a request.
import { renameSync, writeFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';

/** What the student sees at each stage, and where the progress bar is when it starts. */
export const STEPS = { reading: ['Reading the question', 2], solving: ['Solving it with code', 10], writing: ['Writing the lesson', 30],
  recording: ['Recording the narration', 75], checking: ['Checking the boards', 92] };
/** Boards a lesson of each type usually has: the progress bar's guess until the writer says how many there will be. */
const EXPECTED = { teach: 9, explain: 6, quick: 4 };
const round = (x) => +x.toFixed(6);

/**
 * Applies one event to a lesson record: step (the stage) and stage (its label), progress (never backwards, below 100:
 * the server says when a lesson is ready, once the engine has exited well), built and total boards, the answer, usage (calls, tokens and
 * dollars, summed over the cost events, with dollars per stage), a timeline in seconds since the lesson started, and
 * end: how the engine said it ended ({ ok, boards, seconds, usd } or { ok: false, error, published }).
 */
export function applyEvent(l, e, now = Date.now()) {
  const at = +((now - (l.started ?? now)) / 1000).toFixed(1);
  const timeline = (l.timeline ||= {});
  const bump = (p) => { l.progress = Math.max(l.progress || 0, Math.min(99, Math.round(p))); };
  if (e.type === 'stage' && STEPS[e.stage]) {
    l.step = e.stage;
    l.stage = e.label || STEPS[e.stage][0];
    timeline[e.stage] ??= at;
    bump(STEPS[e.stage][1]);
  } else if (e.type === 'board') {
    l.built = Math.max(l.built || 0, e.published || 0);
    if (e.total != null) l.total = e.total;
    if (l.built) timeline['first board'] ??= at;
    bump(30 + (60 * l.built) / (l.total || Math.max(EXPECTED[l.explanation] || EXPECTED.teach, l.built + 1)));
  } else if (e.type === 'solved') {
    l.solved = { option: e.option ?? null, value: e.value ?? null, unit: e.unit ?? null, agreement: e.agreement ?? null };
    timeline.solved ??= at;
    bump(25);
  } else if (e.type === 'cost') {
    const u = (l.usage ||= { calls: 0, input: 0, cached: 0, output: 0, thinking: 0, usd: 0, stages: {} });
    u.calls++;
    for (const k of ['input', 'cached', 'output', 'thinking']) u[k] += e[k] || 0;
    u.usd = round(u.usd + (e.usd || 0));
    u.stages[e.stage] = round((u.stages[e.stage] || 0) + (e.usd || 0));
  } else if (e.type === 'done') {
    // Not 100: the command may be one step of several (generate, then check), and the server says when it is ready;
    // the timeline keeps the last step's end.
    l.end = { ok: true, boards: e.boards ?? null, seconds: e.seconds ?? null, usd: e.usd ?? null };
    timeline.done = at;
  } else if (e.type === 'failed') {
    l.end = { ok: false, error: e.error || 'the lesson could not be made', published: e.published ?? null };
    if (e.published) l.built = Math.max(l.built || 0, e.published);
  }
  return l;
}

let tmpN = 0;
// A temp name of its own per write (process and count), so two writes of one file never share a temp file.
const tmpOf = (file) => `${file}.${process.pid}.${++tmpN}.tmp`;
/** Writes a file so a reader, or a crash halfway, never sees half of it: a temp file renamed over the old one. */
export async function writeAtomic(file, text) {
  const tmp = tmpOf(file);
  await writeFile(tmp, text);
  await rename(tmp, file);
}
export function writeAtomicSync(file, text) {
  const tmp = tmpOf(file);
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/**
 * Coalesced writes: save(key) asks for write(key) within `delay` ms, however often it is asked meanwhile; save(key,
 * true) writes now. Writes of one key never overlap, and a change made during a write is written once more after it,
 * so the last state always lands. write() serializes the state as it is when it runs.
 */
export function coalesce(write, delay = 300) {
  const timers = new Map(), busy = new Map();
  const run = (key) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    const w = busy.get(key);
    if (w) { w.again = true; return w.done; }
    const job = { again: false };
    busy.set(key, job);
    job.done = Promise.resolve().then(() => write(key)).catch((e) => console.error(`save ${key}: ${e.message}`))
      .finally(() => { busy.delete(key); if (job.again) run(key); });
    return job.done;
  };
  return {
    save(key, now = false) {
      if (now) return run(key);
      if (!timers.has(key) && !busy.get(key)?.again) timers.set(key, setTimeout(run, delay, key));
    },
    /** Keys with a write asked for or under way (written synchronously on shutdown). */
    pending: () => [...new Set([...timers.keys(), ...busy.keys()])],
    cancel(key) { clearTimeout(timers.get(key)); timers.delete(key); const w = busy.get(key); if (w) w.again = false; },
    /** Resolves once nothing is waiting to be written. */
    async idle() { while (timers.size || busy.size) await new Promise((r) => setTimeout(r, 10)); },
  };
}
