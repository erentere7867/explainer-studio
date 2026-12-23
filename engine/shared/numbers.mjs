// The numbers in a text: finding them, telling whether something known gives them, and whether the sums written there are true.
import { evalExpr } from './expr.mjs';

const ROUND_OK = (t) => t.replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length <= 1;
const place = (t) => (t.includes('.') ? t.split('.')[1].length : -(/0*$/.exec(t)[0].length));

export function numbersIn(text) {
  let s = String(text).replace(/−/g, '-')
    .replace(/\\ce\{(?:[^{}]|\{[^{}]*\})*\}/g, ' ').replace(/\\(?:frac|tfrac|dfrac)/g, ' ');
  const sci = (_, m, e) => `${m}e${e}`;
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:\\times|\\cdot|×|x)\s*10\s*\^\s*\{?\s*([-+]?\d+)\s*\}?/g, sci)
    .replace(/(\d+(?:\.\d+)?)e([-+]?\d+)/g, sci).replace(/\\(?:times|cdot)(?![A-Za-z])/g, '×');
  s = s.replace(/(?:10|e)\s*\^\s*\{?\s*[-+]?\d+\s*\}?/g, ' ').replace(/[\^_]\{?[-+]?\d+\}?/g, ' ')
    .replace(/(\d)(?:\\[,;:! ]|\{,\}|[  ])\s*(?=\d{3}(?!\d))/g, '$1')
    .replace(/(\d{1,3}) (\d{3})(?![\d.])/g, '$1$2').replace(/([A-Za-z)\]\]])\d+/g, '$1 ');
  return [...s.matchAll(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/g)].map((m) => {
    const t = m[0];
    if (!t.startsWith('-')) return t;
    const before = s.slice(0, m.index);
    return before === '' || /\s$/.test(before) || /[=(:,;+\-×*/^[{|]$/.test(before) ? t : t.slice(1);
  });
}

const UNIT_CONSTANTS = [
  [/°\s*C|\bK\b|\b[Cc]elsius\b|\b[Kk]elvin\b/, [273.15, 273]],
  [/\b(?:atm|mmHg|torr|kPa|Pa)\b/i, [760, 101.325, 101325]],
  [/\b(?:min|minutes?|hours?|hrs?|seconds?)\b/i, [60, 3600, 24]],
  [/°(?!\s*[CF]\b)|\b(?:deg|rad|triangle|circle)\b/i, [90, 180, 360]],
  [/\bSTP\b|molar volume/i, [22.4, 22.414]],
  [/%|\bpercent\b|\bppm\b|\bppb\b/i, [100, 1000, 1e6, 1e9]],
];
/** The values a question starts from: its computed facts, the numbers in its text, and the constants its units bring. */
export function knownValues(facts, text) {
  const values = [...Object.entries(facts).map(([name, f]) => ({ name, value: f.value })), ...numbersIn(text).map((t) => ({ name: 'question', value: Number(t) }))], units = [text, ...Object.values(facts).map((f) => f.unit || '')].join(' ');
  for (const [re, nums] of UNIT_CONSTANTS) if (re.test(units)) values.push(...nums.map((value) => ({ name: 'conversion', value })));
  return values;
}

export function matchNumber(t, values) {
  const n = Number(t), sci = t.split('e'), exact = sci.length === 2;
  const tol = (exact ? 0.5 * 10 ** (-place(sci[0]) + +sci[1]) : 0.5 * 10 ** -place(t)) * 1.0001;
  let best = null;
  for (const v of values) {
    if ((v.value < 0) !== (n < 0)) continue;
    const a = Math.abs(v.value);
    if (!a || !Number.isFinite(a)) continue;
    const m = Math.abs(n), k0 = exact ? 0 : Math.round(Math.log10(m / a));
    for (const k of exact ? [0] : [k0 - 1, k0, k0 + 1]) {
      const w = a * 10 ** k;
      if (Math.abs(m - w) <= tol + 1e-12 * w) return { ok: true, by: v };
    }
    const w = a * 10 ** k0, rel = Math.abs(m - w) / m;
    if (!best || rel < best.rel) best = { rel, v, w };
  }
  if (n === 0 || (Number.isInteger(n) && n >= 0 && n <= 12) || ROUND_OK(t)) return { ok: true };
  return { ok: false, nearest: best };
}

// ── Arithmetic a text works out itself ─────────────────────────────────────────────────────────────
// "u = 3 · 2 + 7 = 13" or "Moles = 54 g ÷ 18.02 g/mol = 2.997 mol": a number after "=" is right when the expression
// before it, made of known numbers, evaluates to it. Units are dropped only from products and quotients (a sum with
// units could add grams to kilograms); anything unreadable is simply not verified.
const FN = /\b(?:sqrt|sin|cos|tan|ln|log|exp|pi)\b/;
function asExpr(s) {
  let x = String(s).replace(/\\left|\\right|\\[,;!:]|~|\\quad|\$/g, '').replace(/−/g, '-')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, (m) => `^(${[...m].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c) < 0 ? '-' : '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).join('')})`);
  for (let k = 0; k < 4; k++) x = x.replace(/\\sqrt\{([^{}]*)\}/g, 'sqrt($1)').replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '(($1)/($2))'); // innermost first
  x = x.replace(/\\(?:times|cdot)|×|·/g, '*').replace(/÷|\\div/g, '/')
    .replace(/(\d)\s*(?:°|\^\{?\\circ\}?)/g, '$1*pi/180').replace(/\\pi\b/g, 'pi').replace(/\\(sin|cos|tan|ln|log|exp)\b/g, '$1')
    .replace(/\\text\{[^{}]*\}|\\mathrm\{[^{}]*\}/g, ' u ').replace(/[{}]/g, (c) => (c === '{' ? '(' : ')'));
  const words = x.match(/[A-Za-zµμΩ%]+/g)?.filter((w) => !FN.test(w)) || [];
  x = x.replace(/[A-Za-zµμΩ%]+(?:\s*\/\s*[A-Za-zµμ]+)*(?:\^\(?-?\d+\)?)?/g, (w) => (FN.test(w) ? w : ' '));
  x = x.replace(/\s+/g, '').replace(/(\d|\))(?=[a-z(])/g, '$1*').replace(/\)\(/g, ')*(').replace(/^[*/]+|[*/]+$/g, '');
  if (!x || !/\d/.test(x) || /[^0-9.+\-*/^()a-z]/.test(x) || (words.length && /\d\s*[+-]|[+-]\s*\(?\d/.test(x.replace(/^-/, '')))) return null;
  return x;
}
const exactly = (t, v) => {
  const [m, e = '0'] = t.split('e'), decimals = (m.split('.')[1] || '').length;
  return Math.abs(v - Number(t)) <= 0.5 * 10 ** (Number(e) - decimals) * 1.0001 + 1e-12 * Math.abs(v);
};

/** The numbers in these texts that their own written arithmetic, from known values, gives. */
export function workedNumbers(texts, values) {
  const known = [...values], ok = new Set();
  const learn = (t) => { ok.add(t); known.push({ name: 'worked', value: Number(t) }); };
  for (const text of texts) {
    for (const seg of String(text || '').split(/(?<!\\)\$+/)) {
      const parts = seg.split(/=|≈|\\approx/);
      for (let i = 1; i < parts.length; i++) {
        const lhs = asExpr(parts[i - 1]), rhs = numbersIn(parts[i]);
        if (!lhs || !rhs.length || !numbersIn(parts[i - 1]).every((t) => matchNumber(t, known).ok)) continue;
        let v;
        try { v = evalExpr(lhs, {}); } catch { continue; }
        if (!Number.isFinite(v)) continue;
        if (rhs.length === 1 && exactly(rhs[0], v)) { learn(rhs[0]); continue; }
        const other = asExpr(parts[i]);
        try { if (other && Math.abs(evalExpr(other, {}) - v) <= 1e-9 * Math.max(1, Math.abs(v))) rhs.forEach(learn); } catch {}
      }
    }
  }
  return ok;
}

// An expression of nothing but numbers, or null: a symbol or a unit in it could stand for anything.
const NOT_NAMES = /\\(?:cdot|times|div|[dt]?frac|sqrt|pi|left|right|quad)(?![A-Za-z])|\\[,;:! ]/g;
const plainSum = (s) => { const bare = s.replace(NOT_NAMES, ' '); return /[A-Za-z°%\\]/.test(bare) ? null : asExpr(s); };
const valueOf = (expr) => { try { const v = evalExpr(expr, {}); return Number.isFinite(v) ? v : null; } catch { return null; } };

/** Written arithmetic that is false ("4\\cdot 4\\pi \\approx 25.13"), each as a fix: { find, replace }. Rounding passes, and so does a
 *  power of ten (a unit changed on the way). */
export function wrongSums(texts) {
  const out = [];
  for (const text of texts) for (const seg of String(text || '').split(/(?<!\\)\$+/)) {
    const parts = seg.split(/(=|≈|\\approx(?![A-Za-z]))/);
    for (let i = 2; i < parts.length; i += 2) {
      const left = plainSum(parts[i - 2]), [, shown] = /^\s*(\d+(?:\.\d+)?)(?!\.?\d|\s*(?:\\(?!text|mathrm|q?quad|[,;:! ])|[-+*/^×·÷(]))/.exec(parts[i]) || [];
      const v = left && /[-+*/^(]/.test(left.replace(/^-/, '')) ? valueOf(left) : null, w = Number(shown);
      if (v == null || !shown || !w || !v || exactly(shown, v)) continue;
      const r = Math.abs(v / w), digits = shown.replace(/^0\.0*|\./g, '').replace(/0+$/, '').length;
      if (Math.abs(r / 10 ** Math.round(Math.log10(r)) - 1) <= (digits > 2 ? 0.02 : digits > 1 || parts[i - 1] === '=' ? 0.06 : 0.15)) continue;
      out.push({ find: (parts[i - 2] + parts[i - 1] + parts[i].slice(0, parts[i].indexOf(shown) + shown.length)).trim(), replace: (parts[i - 2] + parts[i - 1] + parts[i].slice(0, parts[i].indexOf(shown))).trim() + ` ${+v.toPrecision(4)}` });
    }
  }
  return out;
}
