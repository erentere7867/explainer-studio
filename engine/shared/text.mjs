export const LETTERS = 'ABCDEFGH';
export const LEADING_Q_NUM = /^\s*(?:(?:Q(?:uestion)?|Problem)\s*#?\s*)?(\d{1,3})\s*(?:[.)\]:]|-(?=\s))\s*/i;
const LEADING_OPT_LABEL = /^\s*(?:\(?[A-Ha-h]\)|[A-Ha-h][.):])\s*/;
export const formatOptions = (opts) => (opts || []).map((o, i) => `${LETTERS[i]}) ${o}`).join('   ');
export const stripOptionLabel = (o) => { const s = String(o ?? '').trim(); return s.replace(LEADING_OPT_LABEL, '').trim() || s; };

const PRICE_START = /^[ \t]*(?:\d|\.\d)/;
const PRICE_AMOUNT = /^[ \t]*(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)[ \t]*$/;

function unbalancedBraces(text) {
  let depth = 0;
  for (const [token] of text.matchAll(/\\[\s\S]|[{}]/g)) {
    if (token === '{') depth++;
    else if (token === '}' && --depth < 0) return true;
  }
  return depth !== 0;
}

function legacyPrice(text, dollars, i) {
  const start = dollars[i], end = dollars[i + 1], body = text.slice(start + 1, end);
  if (!PRICE_START.test(body)) return false;
  if (unbalancedBraces(body)) return true;
  const prose = /\b[A-Za-z]{2,}\b/.test(body) && !/[\\^_=]/.test(body);
  if (prose && PRICE_START.test(text.slice(end + 1))) return true;
  return (dollars.length - i) % 2 === 1 && /\s$/.test(body) && (prose || PRICE_AMOUNT.test(body));
}

export function* mathSpans(text) {
  const dollars = [...text.matchAll(/\\[\s\S]|\$/g)].filter((m) => m[0] === '$').map((m) => m.index);
  for (let i = 0; i + 1 < dollars.length; i++) {
    const start = dollars[i], next = dollars[i + 1];
    if (next === start + 1) {
      const close = dollars[i + 2];
      if (close > next + 1 && dollars[i + 3] === close + 1) { yield { start, end: close + 2 }; i += 3; }
      continue;
    }
    if (legacyPrice(text, dollars, i)) continue;
    yield { start, end: next + 1 };
    i++;
  }
}

export function splitMath(text) {
  const parts = [];
  let end = 0;
  for (const span of mathSpans(text)) { parts.push(text.slice(end, span.start), text.slice(span.start, span.end)); end = span.end; }
  parts.push(text.slice(end));
  return parts;
}

const MARK = /\\(?:blue|orange|green|purple|grey|yellow|pink)\{|\{(?:(?:blue|orange|green|purple|grey|yellow|pink|ink|muted)(?:#[\w-]+)?|#[\w-]+)\|/;
/** Board writing without its marks, whatever is nested in them: "{green|$\frac{a}{b}$}", "\blue{x}", "**key**", "==this==". */
export function unmarked(text) {
  let s = String(text ?? '');
  for (let m; (m = MARK.exec(s));) {
    let depth = 1, i = m.index + m[0].length;
    for (; i < s.length && depth; i++) depth += s[i] === '{' ? 1 : s[i] === '}' ? -1 : 0;
    s = s.slice(0, m.index) + s.slice(m.index + m[0].length, i - (depth ? 0 : 1)) + s.slice(i);
  }
  return s.replace(/(\*\*|==)([^*=]+)\1/g, '$2').trim();
}

export const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');


export function safeJsonParse(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

// A model correcting itself: never teaching, wherever it appears (narration included).
const SELF_CORRECTION = /<\/?think>|\bactually,?\s+no\b|\bno,?\s+wait\b|\bwait,?\s+(?:we (?:must|need|have)|i\b|that'?s (?:not|wrong)|this is (?:not|wrong))|\blet me (?:re-?check|recalculate|recompute|redo)\b|\blet'?s (?:re-?check|recalc\w*|recompute|double-check|redo)\b|\bi (?:made a mistake|was wrong|miscalculated)\b|\b(?:re-?check\w*|recalculat\w*|double-check\w*)\s*:|\bscratch that\b|\bon second thought\b/i;
// Second thoughts: a spoken "Wait, let's think" can be teaching, a written "Wait, check:" in an explanation is not.
const SECOND_THOUGHT = /\b(?:wait|hmm+|oops)[,.!—–-]*\s+(?:that'?s|that is|this is|it'?s|i|let|check|actually|so|we need|no)\b|\bactually,?\s+(?:wait|that'?s|it'?s|the (?:answer|correct)|i|if they)\b|(?:^|[.!?:;]\s+|\(\s*|\n\s*)(?:wait|hmm+|oops|actually)\b/i;

/** The first sign of leaked reasoning in a text (a few words of it), or null. Spoken narration is held only to
 * self-corrections; written text (explanations, chat) also to second thoughts. */
export function leaked(text, { spoken = false } = {}) {
  const s = String(text ?? ''), m = SELF_CORRECTION.exec(s) || (!spoken && SECOND_THOUGHT.exec(s));
  return m ? m[0].replace(/^[\s.!?:;(]+/, '').slice(0, 40) : null;
}

const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
export const SUP_MAP = { ...Object.fromEntries([...SUP].map((c, i) => [i, c])), '+': '⁺', '-': '⁻', '−': '⁻' };
export const SUP_REV = { ...Object.fromEntries([...SUP].map((c, i) => [c, String(i)])), '⁻': '-', '⁺': '+' };
/** Powers typed in plain text, as they are read: 10^-9 → 10⁻⁹, x^2 → x². */
export const raised = (s) => String(s).replace(/(?<=[\w)])\^\(?([-−+]?\d+)\)?/g, (_, p) => [...p].map((c) => SUP_MAP[c]).join(''));
