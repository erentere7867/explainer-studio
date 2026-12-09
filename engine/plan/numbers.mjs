import { spokenText } from '../shared/speech.mjs';
import { COMPONENTS, evalExpr, exprNames } from './components.mjs';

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

const SKIP_KEYS = new Set(['type', 'id', 'side', 'at', 'color', 'kind', 'surface', 'direction', 'expr']);
function boardStrings(b) {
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
      for (const x of b?.type === 'figure' ? (Array.isArray(b.items) ? b.items : []) : [b]) {
        if (typeof x?.type === 'string' && !invalidBlocks.has(x)) where.push([`show[${si}] (${x.type})`, boardStrings(x).flatMap((s) => numbersIn(s)), x.type === 'options']);
      }
    });
    for (const [what, nums, options] of where) for (const t of new Set(nums)) {
      checked++;
      const m = matchNumber(t, options ? values : traced);
      if (!m.ok) errors.push({ code: 'UNTRACED_NUMBER', path: `boards[${bi}].beats[${ki}] ${what}`, message: `${t} is not a computed value`, fix: untracedFix(m), number: t });
    }
  });
  return { errors, checked };
}

export function checkNumbers(plan) {
  const { values, errors } = knownValues(plan);
  let checked = 0;
  plan.boards.forEach((board, bi) => {
    const r = checkBoardNumbers(board, bi, values);
    errors.push(...r.errors); checked += r.checked;
  });
  return { errors, checked, values: values.length };
}
