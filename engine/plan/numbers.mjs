// Every number a student sees or hears must be traceable: to the question itself, to a value the solver's code
// computed (plan.facts), or to a derived expression over those values (plan.derived). A number that is none of these
// was typed by the model, and a typed number is how wrong answers get into lessons.
import { COMPONENTS, evalExpr, exprNames } from './components.mjs';

const ROUND_OK = (t) => { // one significant digit (20, 100, 0.5, 3000): estimates and everyday comparisons
  const digits = t.replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
  return digits.length <= 1;
};
const decimals = (t) => (t.includes('.') ? t.split('.')[1].length : 0);

/** Numbers written in a piece of text, as strings (so their shown precision is known). Scientific notation stays one
 * token in e-form ("1.986e-25"), sign included: both are part of the value and matched exactly, never as notation. */
export function numbersIn(text, { spoken = false } = {}) {
  let s = String(text).replace(/−/g, '-');
  s = s.replace(/\{[a-z]*#[\w-]+\|/g, '{|'); // highlight ids
  s = s.replace(/\\ce\{(?:[^{}]|\{[^{}]*\})*\}/g, ' '); // chemical equations: subscripts and coefficients
  s = s.replace(/\\(?:frac|tfrac|dfrac)/g, ' ');
  // Scientific notation is a value, not notation: "1.986 \\times 10^{-25}", "1.986e-25" and the spoken form all
  // become the single token 1.986e-25 before any stripping, so a wrong written exponent is a wrong number.
  const sci = (_, m, e) => `${m}e${e}`;
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:\\times|\\cdot|×|x)\s*10\s*\^\s*\{?\s*([-+]?\d+)\s*\}?/g, sci);
  s = s.replace(/(\d+(?:\.\d+)?)e([-+]?\d+)/g, sci);
  s = s.replace(/\\(?:times|cdot)(?![A-Za-z])/g, '×');
  if (spoken) {
    s = s.replace(/(\d+(?:\.\d+)?)\s+times\s+(?:10|ten)\s+to\s+the\s+(?:power\s+of\s+)?(?:(minus|negative|plus)\s+)?(\d+)(?:st|nd|rd|th)?(?:\s+power)?/gi,
      (_, m, sign, e) => `${m}e${!sign || sign === 'plus' ? '' : '-'}${e}`);
    s = s.replace(/\b(?:10|ten) to the (?:power of )?(?:(?:minus|negative|plus) )?\d+(?:st|nd|rd|th)?(?: power)?/gi, ' ');
    // "negative x" is unary; "minus x" is unary unless it follows a number/variable or precedes "over" ("five minus two", "minus 1 over 2x").
    s = s.replace(/negative\s+(\d)/gi, '-$1');
    s = s.replace(/\bminus\s+(\d+(?:\.\d+)?)/gi, (m, num, offset) => {
      const before = s.slice(0, offset).trimEnd().toLowerCase();
      const after = s.slice(offset + m.length).trimStart().toLowerCase();
      if (/^over\b/.test(after)) return m;
      if (/(?:\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|squared|cubed|prime|pi|x|y|z|t|u|v|n))$/.test(before)) return m;
      return `-${num}`;
    });
    s = s.replace(/(\d+) (?:million) (\d+) thousand (\d+)/gi, (_, a, b, c) => String(a * 1e6 + b * 1e3 + +c));
    s = s.replace(/(\d+) thousand (\d+)/gi, (_, a, b) => String(a * 1000 + +b));
    s = s.replace(/(\d+(?:\.\d+)?) thousand/gi, (_, a) => String(a * 1000));
    s = s.replace(/(\d+(?:\.\d+)?) million/gi, (_, a) => String(a * 1e6));
  }
  s = s.replace(/(?:10|e)\s*\^\s*\{?\s*[-+]?\d+\s*\}?/g, ' '); // powers of ten with no mantissa: notation
  s = s.replace(/[\^_]\{?[-+]?\d+\}?/g, ' '); // other superscripts and subscripts (units like m^3, K^{-1})
  s = s.replace(/(\d)(?:\\[,;:! ]|\{,\}|[  ])\s*(?=\d{3}(?!\d))/g, '$1'); // thousands separators
  s = s.replace(/(\d{1,3}) (\d{3})(?![\d.])/g, '$1$2');
  s = s.replace(/([A-Za-z)\]\]])\d+/g, '$1 '); // digits glued to letters: formulas (CO2, C4H10), ids, 1st
  // A sign counts when it is glued to the digits after whitespace, an operator or an opening bracket — so
  // "x = -2" and "is -2" yield -2 but "x-2" and "5-2" keep 2 positive (binary subtraction is not a sign).
  return [...s.matchAll(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/g)].map((m) => {
    const t = m[0];
    if (!t.startsWith('-')) return t;
    const before = s.slice(0, m.index);
    return before === '' || /\s$/.test(before) || /[=(:,;+\-×*/^[{|]$/.test(before) ? t : t.slice(1);
  });
}

/**
 * Evaluates derived entries ({ name, expr, unit }) in order, each over the scope so far, into `scope` and `values`.
 * Returns the errors, each at `at(i, d)`.
 */
export function addDerived(list, scope, values, at) {
  const errors = [];
  for (const [i, d] of (list || []).entries()) {
    const path = at(i, d);
    const unknown = exprNames(d.expr).filter((n) => !(n in scope));
    if (unknown.length) { errors.push({ path, message: `uses unknown name(s): ${unknown.join(', ')}`, fix: `use names from facts or earlier derived entries: ${Object.keys(scope).join(', ')}` }); continue; }
    try {
      const v = evalExpr(d.expr, scope);
      if (!Number.isFinite(v)) throw new Error('not a finite number');
      scope[d.name] = v; values.push({ name: d.name, value: v, unit: d.unit });
    } catch (e) { errors.push({ path, message: e.message }); }
  }
  return errors;
}

/** Every derived entry of a lesson: its own, then each board's, in board order (holes in a lesson being written skipped). */
export const derivedEntries = (plan) => [...(plan.derived || []), ...(plan.boards || []).flatMap((b) => b?.derived || [])];

const UNIT_CONSTANTS = [
  [/°\s*C|\bK\b|\b(?:celsius|kelvin)\b/i, [273.15, 273]],
  [/\b(?:atm|mmHg|torr|kPa|Pa)\b/i, [760, 101.325, 101325]],
  [/\b(?:min|minutes?|hours?|hrs?|seconds?)\b/i, [60, 3600, 24]],
  [/°(?!\s*[CF]\b)|\b(?:deg|rad|triangle|circle)\b/i, [90, 180, 360]],
  [/\bSTP\b|molar volume/i, [22.4, 22.414]],
  [/%|\bpercent\b|\bppm\b|\bppb\b/i, [100, 1000, 1e6, 1e9]],
];
// Make \bK\b case-sensitive so lowercase "k" never triggers Kelvin constants.
const KELVIN_RE = /°\s*C|\bK\b|\b[Cc]elsius\b|\b[Kk]elvin\b/;

/**
 * Values the plan may show: facts, computed solver locals, derived values (the lesson's and its boards'), and every
 * number in the problems the student is given: the question (plus unit-gated definitional conversion constants).
 * Errors are the lesson's own derived entries'; a board's are reported with that board (validateBoard), which may be
 * repaired on its own, so here a broken board entry is only left out.
 */
export function knownValues(plan) {
  const scope = {}, values = [];
  for (const [name, f] of Object.entries(plan.facts || {})) {
    if (typeof f.value !== 'number') continue; // a text result (a formula) has no number to trace
    scope[name] = f.value; values.push({ name, value: f.value, unit: f.unit });
  }
  for (const [name, v] of Object.entries(plan.computed || {})) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (!(name in scope)) scope[name] = v;
    values.push({ name, value: v, computed: true });
  }
  const errors = addDerived(plan.derived, scope, values, (i, d) => `derived[${i}] (${d.name})`);
  for (const b of plan.boards || []) addDerived(b?.derived, scope, values, () => '');
  const src = plan.source || {};
  for (const t of numbersIn([src.text || '', src.constants || ''].join(' '))) values.push({ name: 'question', value: Number(t), source: true });
  for (const t of numbersIn((src.options || []).join(' '))) values.push({ name: 'question option', value: Number(t), source: true, option: true });
  const unitText = [src.text || '', src.constants || '', ...Object.values(plan.facts || {}).map((f) => f?.unit || '')].join(' ');
  for (const [idx, [re, nums]] of UNIT_CONSTANTS.entries()) {
    if ((idx === 0 ? KELVIN_RE : re).test(unitText)) {
      for (const c of nums) values.push({ name: 'conversion', value: c, source: true });
    }
  }
  return { values, errors, scope };
}

/** The place of a written number's last digit: 2 for "4.12", 0 for "273", -1 for "740" (an integer's trailing zeros
 * are rounding: 737.7 is written 740 at two significant digits, as 0.7377 is written 0.74). */
const place = (t) => (t.includes('.') ? decimals(t) : -(/0*$/.exec(t)[0].length));

/** Is the written number t one of the known values, at the precision it is written with (any power of ten)? */
export function matchNumber(t, values) {
  const n = Number(t);
  // A number written in e-notation pinned its own magnitude: it matches at face value only, never rescaled —
  // unit-prefix scaling (2.5 mmol for 0.0025 mol) is for bare numbers, which carry no exponent of their own.
  const sci = t.split('e');
  const exact = sci.length === 2;
  const tol = (exact ? 0.5 * 10 ** (-place(sci[0]) + +sci[1]) : 0.5 * 10 ** -place(t)) * 1.0001;
  let best = null;
  for (const v of values) {
    if ((v.value < 0) !== (n < 0)) continue; // signs are part of the value: -2 kJ is not 2 kJ
    const a = Math.abs(v.value);
    if (!a || !Number.isFinite(a)) continue;
    // Any power of ten: the exponent is notation (1.986475 written with "× 10^{-25}" is hc = 1.9864748e-25). The power
    // that brings the value nearest the written number, and its neighbours; a fixed range of powers (±12) once missed
    // every physical constant (Planck, Avogadro, Rydberg) and refused correct boards.
    const m = Math.abs(n);
    const k0 = exact ? 0 : Math.round(Math.log10(m / a));
    for (const k of exact ? [0] : [k0 - 1, k0, k0 + 1]) {
      const w = a * 10 ** k;
      if (Math.abs(m - w) <= tol + 1e-12 * w) return { ok: true, by: v };
    }
    // Nearest candidate at the same order of magnitude, for the error message.
    const k = k0, w = a * 10 ** k, rel = Math.abs(m - w) / m;
    if (!best || rel < best.rel) best = { rel, v, w };
  }
  // Small integers and round numbers are free (counts, coefficients, estimates) — but only unsigned: a written
  // negative number is never trivially right. (Positive smalls stay free even against negative facts: "2" is
  // inherently ambiguous with counts; a negative written number never is.) A real match is reported first.
  if (n === 0 || (Number.isInteger(n) && n >= 0 && n <= 12) || ROUND_OK(t)) return { ok: true };
  return { ok: false, nearest: best };
}

/** A known value as the shortest decimal it is (float noise dropped: 0.1 * 3 is "0.3"). */
const plain = (w) => String(+w.toPrecision(12));

/**
 * The verified spelling of a written number that is not a known value but is one of them written carelessly, or null:
 * written with more digits than the value has ("0.27847" for a value of exactly 0.2785: the extra digits were made up,
 * so they go), or rounded wrongly in its last digit ("24.2017" for 24.20178: it becomes "24.2018"). Only numbers with
 * four or more significant digits, and only when exactly one known value is that close, so no other number can be
 * meant; the value itself never changes, only how many of its digits are shown.
 */
export function snapNumber(t, values) {
  const n = Number(t), sig = t.replace('.', '').replace(/^0+/, '').length;
  if (!n || sig < 4 || matchNumber(t, values).ok) return null;
  const ulp = 10 ** -place(t);
  const found = new Set();
  for (const v of values) {
    const a = Math.abs(v.value);
    if (!a || !Number.isFinite(a)) continue;
    const k = Math.round(Math.log10(n / a)), w = a * 10 ** k, shown = plain(w);
    if (decimals(shown) < decimals(t) && Number(n.toFixed(decimals(shown))) === Number(shown)) found.add(shown); // extra digits
    else if (Math.abs(n - w) <= 2 * ulp) found.add(Math.abs(n - w) <= ulp * 1.0001 ? w.toFixed(Math.max(0, place(t))) : '?'); // last digit
  }
  return found.size === 1 && !found.has('?') ? [...found][0] : null;
}

/** Texts of a block that are drawn on the board (labels of components included). */
function boardStrings(b) {
  const out = [];
  const walk = (x, key) => {
    if (typeof x === 'string') { if (!['type', 'id', 'side', 'at', 'color', 'kind', 'surface', 'direction', 'expr'].includes(key)) out.push(x); }
    else if (Array.isArray(x)) x.forEach((y) => walk(y, key));
    else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, k);
  };
  walk(b);
  // Numeric component parameters the drawing quantitatively encodes (axis ticks themselves are generated, not typed).
  if (COMPONENTS[b.type]?.shownNumbers) out.push(...COMPONENTS[b.type].shownNumbers(b).map(String));
  return out;
}

/** The numbers of one board, checked against the known values. */
export function checkBoardNumbers(board, bi, values) {
  const errors = [];
  let checked = 0;
  const traced = values.filter((v) => !v.option); // answer distractors are evidence inside their options block only
  const say = (s) => s.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$2');
  board.beats.forEach((beat, ki) => {
    const where = [['narration', numbersIn(say(beat.say), { spoken: true }), false]];
    (beat.show || []).forEach((b, si) => {
      const blocks = b.type === 'figure' ? b.items : [b];
      for (const x of blocks) {
        where.push([`show[${si}] (${x.type})`, boardStrings(x).flatMap((s) => numbersIn(s)), x.type === 'options']);
      }
    });
    for (const [what, nums, options] of where) {
      for (const t of new Set(nums)) {
        checked++;
        const m = matchNumber(t, options ? values : traced);
        if (m.ok) continue;
        errors.push({ code: 'UNTRACED_NUMBER', path: `boards[${bi}].beats[${ki}] ${what}`, message: `${t} is not a computed value`, fix: untracedFix(m), number: t });
      }
    }
  });
  return { errors, checked };
}

const untracedFix = (m) => {
  const near = m.nearest && m.nearest.rel < 0.2
    ? `the nearest known value is ${m.nearest.v.name} = ${+m.nearest.v.value.toPrecision(7)}${m.nearest.v.unit ? ` ${m.nearest.v.unit}` : ''}; `
    : '';
  return `${near}write a value from facts at its precision, or add {"name", "expr", "unit"} computing it from facts to this board's "derived"`;
};

export function checkNumbers(plan) {
  const { values, errors } = knownValues(plan);
  let checked = 0;
  plan.boards.forEach((board, bi) => {
    const r = checkBoardNumbers(board, bi, values);
    errors.push(...r.errors);
    checked += r.checked;
  });
  return { errors, checked, values: values.length };
}
