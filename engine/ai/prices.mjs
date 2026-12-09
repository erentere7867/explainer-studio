// Per-million-token USD pricing for LLM and TTS calls (OpenRouter's usage.cost wins when present).
const PRICES = [
  { match: /^(?:deepseek:deepseek-(?:v4\.1-)?|opencode:deepseek-v4\.1-)flash/, input: 0.15, cached: 0.003, output: 0.60, peak: 2 },
  { match: /^gemini:gemini-4-hydrogen/, input: 1.50, cached: 0.075, output: 7.50 },
  { match: /^gemini:gemini-3\.8-flash(?!-lite)/, input: 0.75, cached: 0.075, output: 3.75, until: '2027-01-01', then: { input: 1.50, cached: 0.15, output: 7.50 } },
];

const TTS_PRICES = {
  'gemini-3.8-flash-lite-tts': { audioPerM: 6, textPerM: 0.5, until: '2027-01-01', then: { audioPerM: 12, textPerM: 1 } },
  'gemini-3.8-flash-tts': { audioPerM: 9, textPerM: 1, until: '2027-01-01', then: { audioPerM: 18, textPerM: 2 } },
};
const gpuPerHour = () => Number(process.env.MODAL_L4_PER_HOUR || 0.80);
const dated = (row, at) => (row.until && at >= new Date(`${row.until}T00:00:00Z`) ? { ...row, ...row.then } : row);

/** DeepSeek peak hours: weekdays 01:00–04:00 and 06:00–10:00 UTC. */
export function isPeak(at = new Date()) {
  const d = at.getUTCDay(), h = at.getUTCHours();
  return d >= 1 && d <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
}

export function priceOf(spec, at = new Date()) {
  const row = PRICES.find((p) => p.match.test(String(spec).split('#')[0]));
  if (!row) return null;
  const r = dated(row, at), k = row.peak && isPeak(at) ? row.peak : 1;
  return { input: r.input * k, cached: r.cached * k, output: r.output * k };
}

export function costOf(spec, usage, at = new Date()) {
  if (!usage) return null;
  if (typeof usage.cost === 'number') return usage.cost;
  const p = priceOf(spec, at);
  if (!p) return null;
  const cached = usage.cached || 0, fresh = Math.max(0, (usage.input || 0) - cached);
  const out = (usage.output || 0) + (usage.thinkingApart ? usage.thinking || 0 : 0);
  return (fresh * p.input + cached * p.cached + out * p.output) / 1e6;
}

export function ttsCostOf(model, { seconds = 0, chars = 0, gpuMs = 0 } = {}, at = new Date()) {
  if (/^kokoro/i.test(model || '')) return 0;
  if (/^libra/i.test(model || '')) return (gpuMs / 3.6e6) * gpuPerHour();
  const row = TTS_PRICES[model];
  if (!row) return null;
  const r = dated(row, at);
  return (seconds * 25 * r.audioPerM + (chars / 4) * r.textPerM) / 1e6;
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

export const dollars = (x) => (x == null ? '$?' : x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`);
