// Typed progress events from the engine to whoever runs it. The web server runs the engine's command line and keeps a
// lesson's state from these alone (never from log text): one line "@@event {json}" on stdout each, so they cannot be
// confused with a log line. Types and fields: docs/upgrade/PLAN.md, section 4.
export const EVENT_PREFIX = '@@event ';

const t0 = Date.now();
let sink = (line) => process.stdout.write(`${line}\n`);

/** Sends elsewhere (tests, an in-process runner): fn(line) gets each serialized event line. Returns the old sink. */
export function setEventSink(fn) {
  const old = sink;
  sink = fn;
  return old;
}

/** One event: { type, ...data, t: ms since the engine started }. */
export function emit(type, data = {}) {
  sink(`${EVENT_PREFIX}${JSON.stringify({ type, ...data, t: Date.now() - t0 })}`);
}

/** The event on a line of engine output, or null for an ordinary log line. */
export function parseEvent(line) {
  if (!line.startsWith(EVENT_PREFIX)) return null;
  try { return JSON.parse(line.slice(EVENT_PREFIX.length)); } catch { return null; }
}

/** Emits periodic heartbeat events while a long async operation (model thinking, retry, TTS cold start) is running. */
export async function withHeartbeat(fn, { intervalMs = 30_000, stage } = {}) {
  const timer = setInterval(() => emit('heartbeat', stage ? { stage } : {}), intervalMs);
  timer.unref?.();
  try { return await fn(); } finally { clearInterval(timer); }
}
