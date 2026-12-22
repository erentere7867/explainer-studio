// Engine event reducer for job lesson state and coalesced async persistence.
import { leaked } from '../engine/shared/text.mjs';

export const STEPS = {
  designing: ['Planning the lesson', 2], reading: ['Reading the question', 2], solving: ['Solving it with code', 10],
  writing: ['Writing the lesson', 30], recording: ['Recording the narration', 75], checking: ['Checking the boards', 92],
};
export const EXPECTED = { teach: 9, explain: 6, quick: 4, topic: 8 };
const round = (x) => +x.toFixed(6);
/** Model-written text a student may read: a line that shows the model's own reasoning is left out. */
export const readable = (t) => (typeof t === 'string' && t.trim() && !leaked(t) ? t : null);

export function applyEvent(l, e, now = Date.now()) {
  const at = +((now - (l.started ?? now)) / 1000).toFixed(1);
  const timeline = (l.timeline ||= {});
  const bump = (p) => { l.progress = Math.max(l.progress || 0, Math.min(99, Math.round(p))); };
  if (e.type === 'stage' && STEPS[e.stage]) {
    l.step = e.stage; l.stage = e.label || STEPS[e.stage][0]; timeline[e.stage] ??= at; bump(STEPS[e.stage][1]);
  } else if (e.type === 'board') {
    l.built = Math.max(l.built || 0, e.published || 0);
    if (e.total != null) l.total = e.total;
    if (l.built) timeline['first board'] ??= at;
    bump(30 + (60 * l.built) / (l.total || Math.max(EXPECTED[l.explanation] || EXPECTED.teach, l.built + 1)));
  } else if (e.type === 'solved') {
    const [asked, idea, trap, steps] = [readable(e.asked), readable(e.idea), readable(e.trap), (e.steps || []).filter(readable)];
    l.solved = { option: e.option ?? null, value: e.value ?? null, unit: e.unit ?? null, agreement: e.agreement ?? null, ...(e.exact && { exact: e.exact }), ...(e.key && { key: e.key }), ...(e.mistakes?.length && { mistakes: e.mistakes }),
      ...(asked && { asked }), ...(idea && { idea }), ...(trap && { trap }), ...(steps.length && { steps }) };
    timeline.solved ??= at; bump(25);
  } else if (e.type === 'designed') {
    l.design = { ...(e.title && { title: e.title }), ...(e.goal && { goal: e.goal }), ...(e.next && { next: e.next }) };
    timeline.designed ??= at; bump(15);
  } else if (e.type === 'cost') {
    const u = (l.usage ||= { calls: 0, input: 0, cached: 0, output: 0, thinking: 0, usd: 0, stages: {} });
    u.calls++;
    for (const k of ['input', 'cached', 'output', 'thinking']) u[k] += e[k] || 0;
    u.usd = round(u.usd + (e.usd || 0));
    u.stages[e.stage] = round((u.stages[e.stage] || 0) + (e.usd || 0));
  } else if (e.type === 'done') {
    l.end = { ok: true, boards: e.boards ?? null, seconds: e.seconds ?? null, usd: e.usd ?? null,
      ...(e.firstBoard != null && { firstBoard: e.firstBoard }), ...(e.stall != null && { stall: e.stall }) };
    timeline.done = at;
    if (e.stall != null) timeline['mid-lesson stall'] = e.stall;
  } else if (e.type === 'failed') {
    l.end = { ok: false, error: e.error || 'the lesson could not be made', published: e.published ?? null };
    if (e.published) l.built = Math.max(l.built || 0, e.published);
  }
  return l;
}

export function coalesce(write, delay = 300) {
  const timers = new Map(), busy = new Map();
  const run = (key) => {
    clearTimeout(timers.get(key)); timers.delete(key);
    const w = busy.get(key);
    if (w) { w.again = true; return w.done; }
    const job = { again: false };
    busy.set(key, job);
    job.done = Promise.resolve().then(() => write(key)).catch((e) => console.error(`save ${key}: ${e.message}`))
      .finally(() => { busy.delete(key); if (job.again) run(key); });
    return job.done;
  };
  return {
    save: (key, now = false) => (now ? run(key) : (!timers.has(key) && !busy.get(key)?.again && timers.set(key, setTimeout(run, delay, key)))),
    pending: () => [...new Set([...timers.keys(), ...busy.keys()])],
    cancel: (key) => { clearTimeout(timers.get(key)); timers.delete(key); const w = busy.get(key); if (w) w.again = false; },
    idle: async () => { while (timers.size || busy.size) await new Promise((r) => setTimeout(r, 10)); },
  };
}
