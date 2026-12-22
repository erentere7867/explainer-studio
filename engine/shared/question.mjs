// Pure question primitives: cleanup, normalization, option parsing, text equality, and OCR-tolerant fingerprinting.
import { createHash } from 'node:crypto';
import { SUB, SUP } from './speech.mjs';
import { LEADING_Q_NUM, stripOptionLabel } from './text.mjs';
import { isKnownUnit, unitKey } from './units.mjs';

const fold = (s) => String(s ?? '').normalize('NFKC').replace(/[−–—‐]/g, '-');
const NUMBER = /\d+(?:[.,]\d+)*/g;
const words = (s, most) => String(s).replace(/\s+/g, ' ').trim().split(' ').slice(0, most).join(' ');

export function questionNumberOf(q) {
  if (Number.isInteger(q?.number) && q.number > 0 && q.number < 1000) return q.number;
  const m = LEADING_Q_NUM.exec(String(q?.text || '').trim());
  return m && Number(m[1]) > 0 && Number(m[1]) < 1000 ? Number(m[1]) : Number(String(q?.id || '').replace(/\D/g, '')) || 1;
}

export function cleanQuestionText(text) {
  const s = String(text || '').trim(), m = LEADING_Q_NUM.exec(s);
  return (m ? s.slice(m[0].length).trim() : '') || s;
}

export function readingFields(text, raw = {}) {
  const out = {};
  const spoken = typeof raw.spoken === 'string'
    ? raw.spoken.replace(/^(?:question\s+\w+[.:]?\s*|\d{1,3}\s*[.):]\s+)/i, '').replace(/\s+/g, ' ').trim() : '';
  const known = new Set(text.normalize('NFKC').match(NUMBER) || []);
  if (spoken && spoken.length <= 3 * text.length + 200 && (spoken.match(NUMBER) || []).every((n) => known.has(n))) {
    out.spoken = spoken;
  }
  if (typeof raw.topic === 'string' && raw.topic.trim() && raw.topic.length <= 80) out.topic = words(raw.topic, 12);
  const concepts = [...new Set((Array.isArray(raw.concepts) ? raw.concepts : []).filter((c) => typeof c === 'string')
    .map((c) => c.toLowerCase().replace(/\s+/g, ' ').replace(/^[\s.,;:]+|[\s.,;:]+$/g, '')).filter((c) => c && c.length <= 40 && c.split(' ').length <= 5))].slice(0, 5);
  if (concepts.length) out.concepts = concepts;
  return out;
}

const asText = (v) => (v == null ? '' : Array.isArray(v) ? v.map(asText).join('\n') : typeof v === 'object' ? asText(v.text ?? v.value ?? v.question ?? Object.values(v).at(-1)) : String(v));
/** The words of a question under any of the names a reader gives them, with its parts below them. */
export const questionText = (raw) => [raw?.text ?? raw?.question ?? raw?.prompt ?? raw?.statement ?? raw?.stem, raw?.parts ?? raw?.subquestions ?? raw?.sub_questions].map(asText).filter(Boolean).join('\n').trim();
/** Choices given as a list, as {"A": "…"}, as objects or in one string. */
export const choices = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : String(v ?? '').split(/\n|(?<=\s)(?=\(?[A-H][).]\s)/)).map((x) => stripOptionLabel(asText(x))).filter(Boolean);

export function normalizeQuestion(raw, index) {
  let qtext = questionText(raw);
  if (!qtext) return null;
  let number = Number.isInteger(raw?.number) && raw.number > 0 && raw.number < 1000 ? raw.number : null;
  const lead = LEADING_Q_NUM.exec(qtext);
  if (lead) {
    if (!number && Number(lead[1]) > 0 && Number(lead[1]) < 1000) number = Number(lead[1]);
    qtext = qtext.slice(lead[0].length).trim() || qtext;
  }
  return {
    id: `q${String(index + 1).padStart(2, '0')}`, ...(number && { number }), text: qtext,
    options: choices(raw.options ?? raw.choices),
    key: /^\W*([A-H])(?:\W|$)/i.exec(raw.key ?? '')?.[1].toUpperCase() ?? null,
    ...readingFields(qtext, raw),
  };
}

// Options read from a photo often come as LaTeX ($95.8\ \mathrm{g}$, $3.1 \times 10^{3}$ L): read them as plain text.
export const plainMath = (s) => String(s).replace(/\$/g, '').replace(/\\(?:mathrm|text|textrm|rm)\{([^{}]*)\}/g, '$1').replace(/\\times/g, '×')
  .replace(/\\cdot/g, '·').replace(/\^\{([^{}]*)\}/g, '^$1').replace(/\^\\circ/g, '°').replace(/\\%/g, '%').replace(/\\mu\s*/g, 'µ')
  .replace(/\\[,;:! ]|~/g, ' ').replace(/\s+/g, ' ').trim();

// Normalize LaTeX/Unicode formatting differences (subscripts, spacing, wrappers) without masking real math/number edits.
const normQuestion = (s) => fold(plainMath(s))
  .replace(/\\(?:left|right|quad|qquad)(?![A-Za-z])/g, '')
  .replace(/\\ce\{([^{}]*)\}/g, '$1')
  .replace(/\{\s*\(/g, '(').replace(/\)\s*\}/g, ')')
  .replace(/\\(?=(?:sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|ln|log|exp|sqrt)\b)/g, '')
  .replace(/[₀-₉]/g, (c) => String(SUB.indexOf(c)))
  .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => `^${[...m].map((c) => SUP.indexOf(c)).join('')}`)
  .replace(/_\{([^{}]*)\}|_([A-Za-z0-9])/g, '$1$2')
  .replace(/\*\*/g, '^')
  .replace(/(?<=[A-Za-z0-9)])\s*\*\s*(?=[A-Za-z(])|(?<=[A-Za-z)])\s*\*\s*(?=[0-9])/g, '')
  .replace(/\s+/g, '');

export const sameQuestionText = (a, b) => normQuestion(a) === normQuestion(b);

const NUM_CORE = /^(?:[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+,\d+|\d+[.,]\d+|\d+|\.\d+)/;
const SCI_RE = /^\s*(?:[eE]|[×x*·]\s*10\^?)\s*\(?([+-]?\d+)\)?/;
const SYM_SEP = /^\s*(?:[·*×]\s*)?/;

const parseNum = (raw) => {
  const hasComma = raw.includes(','), hasDot = raw.includes('.');
  if (hasComma && hasDot) {
    return raw.lastIndexOf(',') < raw.lastIndexOf('.')
      ? Number(raw.replace(/,/g, ''))
      : Number(raw.replace(/\./g, '').replace(',', '.'));
  }
  if (hasComma) {
    return /^[1-9]\d{0,2}(?:,\d{3})+$/.test(raw) ? Number(raw.replace(/,/g, '')) : Number(raw.replace(',', '.'));
  }
  return Number(raw);
};

const skipWs = (s, i) => { while (i < s.length && /\s/.test(s[i])) i++; return i; };

function readGroup(s, i, open, close) {
  if (s[i] !== open) return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === open) depth++;
    else if (s[j] === close && --depth === 0) return { content: s.slice(i + 1, j), end: j + 1 };
  }
  return null;
}

function readSymAtom(s, i) {
  if (/^\\pi(?![A-Za-z])/.test(s.slice(i))) return { value: Math.PI, end: i + 3 };
  if (s[i] === 'π') return { value: Math.PI, end: i + 1 };
  const sq = /^\\sqrt(?![A-Za-z])|^√/.exec(s.slice(i));
  if (!sq) return null;
  const j = skipWs(s, i + sq[0].length);
  let inner = null, end = j;
  if (s[j] === '{') { const g = readGroup(s, j, '{', '}'); if (!g) return null; inner = parseExactValue(g.content); end = g.end; }
  else if (s[j] === '(') { const g = readGroup(s, j, '(', ')'); if (!g) return null; inner = parseExactValue(g.content); end = g.end; }
  else { const m = NUM_CORE.exec(s.slice(j)); if (!m) return null; inner = parseNum(m[0]); end = j + m[0].length; }
  if (inner == null || inner < 0) return null;
  const v = Math.sqrt(inner);
  return Number.isFinite(v) ? { value: v, end } : null;
}

function consumeSymTail(s, i, value) {
  while (i < s.length) {
    const sep = SYM_SEP.exec(s.slice(i))[0];
    const atom = readSymAtom(s, i + sep.length);
    if (!atom) break;
    value *= atom.value;
    i = atom.end;
  }
  return { value, end: i };
}

function parseMonomial(s, start, { allowSci = true } = {}) {
  let i = skipWs(s, start), sign = 1;
  if (s[i] === '+' || s[i] === '-') { sign = s[i] === '-' ? -1 : 1; i = skipWs(s, i + 1); }
  let value = null, hasSci = false;
  const numMatch = NUM_CORE.exec(s.slice(i));
  if (numMatch) {
    value = parseNum(numMatch[0]);
    i += numMatch[0].length;
    if (allowSci) {
      const sci = SCI_RE.exec(s.slice(i));
      if (sci) { value *= 10 ** Number(sci[1]); i += sci[0].length; hasSci = true; }
    }
    if (!Number.isFinite(value)) return null;
  } else {
    const atom = readSymAtom(s, i);
    if (!atom) return null;
    value = atom.value;
    i = atom.end;
  }
  const tail = consumeSymTail(s, i, value);
  const out = sign * tail.value;
  return Number.isFinite(out) ? { value: out, end: tail.end, hasSci } : null;
}

function parseTerm(s, start) {
  let i = skipWs(s, start), sign = 1;
  if (s[i] === '+' || s[i] === '-') { sign = s[i] === '-' ? -1 : 1; i = skipWs(s, i + 1); }
  const frac = /^\\(?:d|t)?frac(?![A-Za-z])/.exec(s.slice(i));
  if (frac) {
    const ng = readGroup(s, skipWs(s, i + frac[0].length), '{', '}');
    const dg = ng && readGroup(s, skipWs(s, ng.end), '{', '}');
    if (!ng || !dg) return null;
    const num = parseExactValue(ng.content), den = parseExactValue(dg.content);
    if (num == null || den == null || den === 0) return null;
    const val = sign * (num / den);
    if (!Number.isFinite(val)) return null;
    const tail = consumeSymTail(s, dg.end, val);
    return Number.isFinite(tail.value) ? tail : null;
  }
  const left = parseMonomial(s, i, { allowSci: true });
  if (!left) return null;
  let value = sign * left.value, end = left.end;
  if (!left.hasSci) {
    const slash = /^\s*\/\s*/.exec(s.slice(end));
    if (slash) {
      const right = parseMonomial(s, end + slash[0].length, { allowSci: false });
      if (!right || right.value === 0) return null;
      value /= right.value;
      end = right.end;
    }
  }
  return Number.isFinite(value) ? { value, end } : null;
}

function parseExactValue(s) {
  const term = parseTerm(s, 0);
  if (!term || skipWs(s, term.end) !== s.length) return null;
  return Number.isFinite(term.value) ? term.value : null;
}

const COUNT_NOUN = /^(?:molecules?|atoms?|ions?|electrons?|photons?|protons?|neutrons?|particles?|cycles?|waves?|beats?)$/i;

export function parseOptionQuantity(s) {
  const text = fold(plainMath(s)).replace(/\\(?:left|right)(?=[()[\]|.])/g, '').trim();
  if (!text) return null;
  const term = parseTerm(text, 0);
  if (!term || !Number.isFinite(term.value)) return null;
  const rawTail = text.slice(term.end), unit = rawTail.trim();
  if (unit && !isKnownUnit(unit) && !(/^\s/.test(rawTail) && COUNT_NOUN.test(unit))) return null;
  return { value: term.value, unit };
}

export const optionValue = (s) => parseOptionQuantity(s)?.value ?? null;

export function solutionKey(q, constants) {
  const n = (x) => String(x || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([n(q.text), (q.options || []).map(n), n(constants)])).digest('hex').slice(0, 24);
}

const QTY_TOKEN = /((?:(?<=^|[\s(=^,;:\[])-)?\d+(?:[.,]\d+)*)(?:(\s*)(°?[A-Za-zÅμµΩ%]+))?/g;

function scan(text) {
  const quantities = [], src = fold(text);
  const rest = src.replace(QTY_TOKEN, (match, n, space, word, offset) => {
    if (offset > 0 && /[A-Za-z]/.test(src[offset - 1])) return match;
    const unit = word && isKnownUnit(word) ? unitKey(word) : null;
    quantities.push(unit ? `${n} ${unit}` : n);
    return unit ? ' ' : ` ${space ?? ''}${word ?? ''}`;
  });
  return { quantities, rest };
}

const STOP = new Set('a an the of in on at to for and or is are was were be been being by with as that this these those it its from into than then there their what which who whom when where how do does did has have had will would can could should shall may might must if so such also each per'.split(' '));
const MEANING = new Set('not no none never except only all false true incorrect correct least most maximum minimum max min increase increases increased decrease decreases decreased higher lower greater smaller larger largest smallest strongest weakest stronger weaker more less fewer before after initial final first last total net average molar molal'.split(' '));
const wordsOf = (text) => (scan(text).rest.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !/^\d+$/.test(w) && !STOP.has(w));
const misread = (w) => w.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/[i1|]/g, 'l').replace(/0/g, 'o');

export function questionFingerprint(q, constants) {
  const options = (q.options || []).map((o) => { const x = scan(o); return `${x.quantities.join('|')}#${x.rest.replace(/[\s.,]+/g, '')}`; });
  const loose = createHash('sha256').update(JSON.stringify([scan(q.text).quantities, options, fold(constants).replace(/[\s.,;:]+/g, '')])).digest('hex').slice(0, 24);
  return { exact: solutionKey(q, constants), loose, words: wordsOf(q.text) };
}

function nearWords(a, b) {
  const same = (x, y) => x === y || misread(x) === misread(y);
  const W = b.length + 1, dp = new Uint16Array((a.length + 1) * W);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    dp[i * W + j] = same(a[i], b[j]) ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  }
  const onlyA = [], onlyB = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && same(a[i], b[j])) { i++; j++; }
    else if (j >= b.length || (i < a.length && dp[(i + 1) * W + j] >= dp[i * W + j + 1])) onlyA.push(a[i++]);
    else onlyB.push(b[j++]);
  }
  return a.length && b.length && dp[0] / Math.max(a.length, b.length) >= 0.85 && onlyA.length + onlyB.length <= 3
    && !(onlyA.length && onlyB.length) && ![...onlyA, ...onlyB].some((w) => MEANING.has(w));
}

export const sameQuestion = (x, y) => x.exact === y.exact || (x.loose === y.loose && nearWords(x.words, y.words));
