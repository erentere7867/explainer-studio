import { spokenText } from '../shared/speech.mjs';
import { evalExpr, exprNames } from '../shared/expr.mjs';
import { COMPONENTS } from './components.mjs';

const ROUND_OK = (t) => t.replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length <= 1;
const place = (t) => (t.includes('.') ? t.split('.')[1].length : -(/0*$/.exec(t)[0].length));

export function numbersIn(text, { spoken = false } = {}) {
  let s = String(text).replace(/−/g, '-').replace(/\{[a-z]*#[\w-]+\|/g, '{|')
    .replace(/\\ce\{(?:[^{}]|\{[^{}]*\})*\}/g, ' ').replace(/\\(?:frac|tfrac|dfrac)/g, ' ');
  const sci = (_, m, e) => `${m}e${e}`;
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:\\times|\\cdot|×|x)\s*10\s*\^\s*\{?\s*([-+]?\d+)\s*\}?/g, sci)
    .replace(/(\d+(?:\.\d+)?)e([-+]?\d+)/g, sci).replace(/\\(?:times|cdot)(?![A-Za-z])/g, '×');
  if (spoken) {
    s = s.replace(/(\d+(?:\.\d+)?)\s+times\s+(?:10|ten)\s+to\s+the\s+(?:power\s+of\s+)?(?:(minus|negative|plus)\s+)?(\d+)(?:st|nd|rd|th)?(?:\s+power)?/gi,
      (_, m, sign, e) => `${m}e${!sign || sign === 'plus' ? '' : '-'}${e}`)
      .replace(/\b(?:10|ten) to the (?:power of )?(?:(?:minus|negative|plus) )?\d+(?:st|nd|rd|th)?(?: power)?/gi, ' ')
      .replace(/negative\s+(\d)/gi, '-$1')
      .replace(/\bminus\s+(\d+(?:\.\d+)?)/gi, (m, num, offset) => {
        const before = s.slice(0, offset).trimEnd().toLowerCase(), after = s.slice(offset + m.length).trimStart().toLowerCase();
        if (/^over\b/.test(after) || /(?:\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|squared|cubed|prime|pi|x|y|z|t|u|v|n))$/.test(before)) return m;
        return `-${num}`;
      })
      .replace(/(\d+) (?:million) (\d+) thousand (\d+)/gi, (_, a, b, c) => String(a * 1e6 + b * 1e3 + +c))
      .replace(/(\d+) thousand (\d+)/gi, (_, a, b) => String(a * 1000 + +b))
      .replace(/(\d+(?:\.\d+)?) thousand/gi, (_, a) => String(a * 1000))
      .replace(/(\d+(?:\.\d+)?) million/gi, (_, a) => String(a * 1e6));
  }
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

export function addDerived(list, scope, values, at) {
  const errors = [];
  if (!Array.isArray(list)) return errors;
  for (const [i, d] of list.entries()) {
    if (typeof d?.expr !== 'string' || typeof d.name !== 'string') continue;
    const path = at(i, d), unknown = exprNames(d.expr).filter((n) => !(n in scope));
    if (unknown.length) {
      errors.push({ path, message: `uses unknown name(s): ${unknown.join(', ')}`, fix: `use names from facts or earlier derived entries: ${Object.keys(scope).join(', ')}` });
      continue;
    }
    try {
      const v = evalExpr(d.expr, scope);
      if (!Number.isFinite(v)) throw new Error('not a finite number');
      scope[d.name] = v;
      values.push({ name: d.name, value: v, unit: d.unit });
    } catch (e) { errors.push({ path, message: e.message }); }
  }
  return errors;
}

export const derivedEntries = (plan) => [...(plan.derived || []), ...(plan.boards || []).flatMap((b) => b?.derived || [])];

export function buildScope(plan, boardsLimit = null) {
  const scope = {}, values = [];
  for (const [name, f] of Object.entries(plan.facts || {})) {
    if (typeof f?.value === 'number' && Number.isFinite(f.value)) { scope[name] = f.value; values.push({ name, value: f.value, unit: f.unit }); }
  }
  for (const [name, v] of Object.entries(plan.computed || {})) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (!(name in scope)) scope[name] = v;
    values.push({ name, value: v, computed: true });
  }
  const errors = addDerived(plan.derived, scope, values, (i, d) => `derived[${i}] (${d.name})`);
  const boards = Array.isArray(plan.boards) ? (boardsLimit == null ? plan.boards : plan.boards.slice(0, boardsLimit)) : [];
  for (const b of boards) addDerived(b?.derived, scope, values, () => '');
  return { scope, values, errors };
}

const UNIT_CONSTANTS = [
  [/°\s*C|\bK\b|\b[Cc]elsius\b|\b[Kk]elvin\b/, [273.15, 273]],
  [/\b(?:atm|mmHg|torr|kPa|Pa)\b/i, [760, 101.325, 101325]],
  [/\b(?:min|minutes?|hours?|hrs?|seconds?)\b/i, [60, 3600, 24]],
  [/°(?!\s*[CF]\b)|\b(?:deg|rad|triangle|circle)\b/i, [90, 180, 360]],
  [/\bSTP\b|molar volume/i, [22.4, 22.414]],
  [/%|\bpercent\b|\bppm\b|\bppb\b/i, [100, 1000, 1e6, 1e9]],
];

export function knownValues(plan) {
  const { scope, values, errors } = buildScope(plan);
  const src = plan.source || {};
  for (const t of numbersIn([src.text || '', src.constants || ''].join(' '))) values.push({ name: 'question', value: Number(t), source: true });
  if (Array.isArray(src.options)) for (const t of numbersIn(src.options.join(' '))) values.push({ name: 'question option', value: Number(t), source: true, option: true });
  const unitText = [src.text || '', src.constants || '', ...Object.values(plan.facts || {}).map((f) => f?.unit || '')].join(' ');
  for (const [re, nums] of UNIT_CONSTANTS) if (re.test(unitText)) for (const c of nums) values.push({ name: 'conversion', value: c, source: true });
  return { values, errors, scope };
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

export const SKIP_KEYS = new Set(['type', 'id', 'side', 'at', 'color', 'kind', 'surface', 'direction', 'expr']);
export function boardStrings(b) {
  if (b.type === 'drawing') return COMPONENTS.drawing.texts(b).filter((t) => numbersIn(t).some((n) => b.code.some((line) => line.includes(n)))); // the rest was worked out by its program
  const out = [];
  const walk = (x, key) => {
    if (typeof x === 'string') { if (!SKIP_KEYS.has(key)) out.push(x); }
    else if (Array.isArray(x)) x.forEach((y) => walk(y, key));
    else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, k);
  };
  walk(b);
  if (COMPONENTS[b.type]?.shownNumbers) out.push(...COMPONENTS[b.type].shownNumbers(b).map(String));
  return out;
}

const untracedFix = (m) => {
  const near = m.nearest && m.nearest.rel < 0.2
    ? `the nearest known value is ${m.nearest.v.name} = ${+m.nearest.v.value.toPrecision(7)}${m.nearest.v.unit ? ` ${m.nearest.v.unit}` : ''}; `
    : '';
  return `${near}write a value from facts at its precision, or add {"name", "expr", "unit"} computing it from facts to this board's "derived"`;
};

export function checkBoardNumbers(board, bi, values, invalidBlocks = new Set()) {
  const errors = [], traced = values.filter((v) => !v.option);
  let checked = 0;
  if (!Array.isArray(board?.beats)) return { errors, checked };
  board.beats.forEach((beat, ki) => {
    if (typeof beat?.say !== 'string') return;
    const where = [['narration', numbersIn(spokenText(beat.say), { spoken: true }), false]];
    (Array.isArray(beat.show) ? beat.show : []).forEach((b, si) => {
      if (typeof b?.type === 'string' && !invalidBlocks.has(b)) where.push([`show[${si}] (${b.type})`, boardStrings(b).flatMap((s) => numbersIn(s)), b.type === 'options']);
    });
    for (const [what, nums, options] of where) for (const t of new Set(nums)) {
      checked++;
      const m = matchNumber(t, options ? values : traced);
      if (!m.ok) errors.push({ code: 'UNTRACED_NUMBER', path: `boards[${bi}].beats[${ki}] ${what}`, message: `${t} is not a computed value`, fix: untracedFix(m), number: t });
    }
  });
  return { errors, checked };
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
