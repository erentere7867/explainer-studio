const EVENT_PREFIX = '@@event ';
const t0 = Date.now();
let sink = (line) => process.stdout.write(`${line}\n`);

export function setEventSink(fn) {
  const old = sink;
  sink = fn;
  return old;
}

export const emit = (type, data = {}) => sink(`${EVENT_PREFIX}${JSON.stringify({ type, ...data, t: Date.now() - t0 })}`);

export function parseEvent(line) {
  if (!line.startsWith(EVENT_PREFIX)) return null;
  try { return JSON.parse(line.slice(EVENT_PREFIX.length)); } catch { return null; }
}

export async function withHeartbeat(fn, { intervalMs = 30_000, stage } = {}) {
  const timer = setInterval(() => emit('heartbeat', stage ? { stage } : {}), intervalMs);
  timer.unref?.();
  try { return await fn(); } finally { clearInterval(timer); }
}
