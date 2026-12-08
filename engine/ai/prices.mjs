// What each call costs, in US dollars, so every stage, lesson and tutor turn can be measured against the budget.
// Prices are per million tokens: input (a cache miss), cached (a cache hit), output (thinking is billed as output).
// They change; check the providers' own pricing pages and update this table (figures as reported in December 2026).
// OpenRouter reports what each call cost (usage.cost), which wins over this table.

/** One price row: the spec (provider:model) it applies to and its rates; `until` / `then` for a scheduled change. */
export const PRICES = [
  // DeepSeek's own API: peak hours cost twice as much (weekdays 01:00–04:00 and 06:00–10:00 UTC).
  { match: /^deepseek:deepseek-(v4\.1-)?flash/, input: 0.15, cached: 0.003, output: 0.60, peak: 2 },
  { match: /^opencode:deepseek-v4\.1-flash/, input: 0.15, cached: 0.003, output: 0.60, peak: 2 },
  { match: /^gemini:gemini-4-hydrogen/, input: 1.50, cached: 0.075, output: 7.50 },
  { match: /^gemini:gemini-3\.8-flash(?!-lite)/, input: 0.75, cached: 0.075, output: 3.75,
    until: '2027-01-01', then: { input: 1.50, cached: 0.15, output: 7.50 } },
];

/** Narration. Gemini TTS bills audio at 25 tokens a second; the Libra worker bills GPU time on Modal. */
export const TTS_PRICES = {
  'gemini-3.8-flash-lite-tts': { audioPerM: 6, textPerM: 0.5, until: '2027-01-01', then: { audioPerM: 12, textPerM: 1 } },
  'gemini-3.8-flash-tts': { audioPerM: 9, textPerM: 1, until: '2027-01-01', then: { audioPerM: 18, textPerM: 2 } },
};
/** Modal's L4 price per hour (check modal.com/pricing); MODAL_L4_PER_HOUR overrides. */
export const gpuPerHour = () => Number(process.env.MODAL_L4_PER_HOUR || 0.80);

/** DeepSeek's peak window: weekdays 01:00–04:00 and 06:00–10:00 UTC. */
export function isPeak(at = new Date()) {
  const d = at.getUTCDay(), h = at.getUTCHours();
  return d >= 1 && d <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
}

const dated = (row, at) => (row.until && at >= new Date(`${row.until}T00:00:00Z`) ? { ...row, ...row.then } : row);

/** The rates for a model spec at a given time, or null when the table has no row for it. */
export function priceOf(spec, at = new Date()) {
  const base = String(spec).split('#')[0];
  const row = PRICES.find((p) => p.match.test(base));
  if (!row) return null;
  const r = dated(row, at), k = row.peak && isPeak(at) ? row.peak : 1;
  return { input: r.input * k, cached: r.cached * k, output: r.output * k };
}

/** Dollars for one call's usage ({ input, cached, output, thinking } in tokens, input including the cached part). */
export function costOf(spec, usage, at = new Date()) {
  if (!usage) return null;
  if (typeof usage.cost === 'number') return usage.cost; // reported by the provider (OpenRouter)
  const p = priceOf(spec, at);
  if (!p) return null;
  const cached = usage.cached || 0, fresh = Math.max(0, (usage.input || 0) - cached);
  // Some APIs count thinking inside the output tokens, others apart; `thinking` is added only where it is apart.
  const out = (usage.output || 0) + (usage.thinkingApart ? usage.thinking || 0 : 0);
  return (fresh * p.input + cached * p.cached + out * p.output) / 1e6;
}

/** Dollars for narration: seconds of audio from Gemini TTS, or GPU milliseconds on the Libra worker. */
export function ttsCostOf(model, { seconds = 0, chars = 0, gpuMs = 0 } = {}, at = new Date()) {
  if (/^kokoro/i.test(model || '')) return 0; // this machine's own CPU
  if (/^libra/i.test(model || '')) return (gpuMs / 3.6e6) * gpuPerHour();
  const row = TTS_PRICES[model];
  if (!row) return null;
  const r = dated(row, at);
  return (seconds * 25 * r.audioPerM + (chars / 4) * r.textPerM) / 1e6;
}

/** Sums the token counts and dollars of a list of calls (a missing price leaves cost null: unknown, not free). */
export function totals(calls) {
  const t = { input: 0, cached: 0, output: 0, thinking: 0, ms: 0, cost: 0 };
  for (const c of calls) {
    for (const k of ['input', 'cached', 'output', 'thinking', 'ms']) t[k] += c[k] || 0;
    t.cost = t.cost === null || c.cost == null ? null : t.cost + c.cost;
  }
  if (t.cost !== null) t.cost = +t.cost.toFixed(5);
  return t;
}

export const dollars = (x) => (x == null ? '$?' : x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`);
