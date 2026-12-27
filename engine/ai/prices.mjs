// What model calls cost, in dollars per million tokens (a cost the provider reports wins).
const PRICES = [
  { match: /^deepseek:deepseek-(?:v4\.1-)?flash/, input: 0.15, cached: 0.003, output: 0.60, peak: 2 },
  { match: /^deepseek:deepseek-(?:chat|reasoner)/, input: 0.28, cached: 0.028, output: 0.42 },
];

/** DeepSeek peak hours: weekdays 01:00–04:00 and 06:00–10:00 UTC. */
export function isPeak(at = new Date()) {
  const d = at.getUTCDay(), h = at.getUTCHours();
  return d >= 1 && d <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
}

const rowOf = (spec) => PRICES.find((p) => p.match.test(String(spec).split('#')[0]));
/** Whether this model costs more now than at other hours. */
export const isDear = (spec, at = new Date()) => Boolean(rowOf(spec)?.peak) && isPeak(at);

export function priceOf(spec, at = new Date()) {
  const r = rowOf(spec), k = isDear(spec, at) ? r.peak : 1;
  if (!r) return null;
  return { input: r.input * k, cached: r.cached * k, output: r.output * k };
}

export function costOf(spec, usage, at = new Date()) {
  if (!usage) return null;
  if (typeof usage.cost === 'number') return usage.cost;
  const p = priceOf(spec, at);
  if (!p) return null;
  const cached = usage.cached || 0, fresh = Math.max(0, (usage.input || 0) - cached);
  return (fresh * p.input + cached * p.cached + (usage.output || 0) * p.output) / 1e6;
}

export function totals(calls) {
  const t = { input: 0, cached: 0, output: 0, thinking: 0, ms: 0, cost: 0 };
  for (const c of calls) {
    for (const k of ['input', 'cached', 'output', 'thinking', 'ms']) t[k] += c[k] || 0;
    t.cost = t.cost === null || c.cost == null ? null : t.cost + c.cost;
  }
  if (t.cost !== null) t.cost = +t.cost.toFixed(5);
  return t;
}
