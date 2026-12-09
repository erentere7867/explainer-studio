export const LETTERS = 'ABCDEFGH';
export const LEADING_Q_NUM = /^\s*(?:(?:Q(?:uestion)?|Problem)\s*#?\s*)?(\d{1,3})\s*(?:[.)\]:]|-(?=\s))\s*/i;
export const LEADING_OPT_LABEL = /^\s*(?:\(?[A-Ha-h]\)|[A-Ha-h][.):])\s*/;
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

export const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const escapeInlineJson = (value) => JSON.stringify(value)
  .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
  .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export function safeJsonParse(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}
