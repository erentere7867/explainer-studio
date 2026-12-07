// Shared text, HTML/JSON escaping, and question-number cleanup helpers.
export const LETTERS = 'ABCDEFGH';
export const LEADING_Q_NUM = /^\s*(?:(?:Q(?:uestion)?|Problem)\s*#?\s*)?(\d{1,3})\s*(?:[.)\]:]|-(?=\s))\s*/i;
export const LEADING_OPT_LABEL = /^\s*(?:\(?[A-Ha-h]\)|[A-Ha-h][.):])\s*/;

const PRICE_START = /^[ \t]*(?:\d|\.\d)/;
const PRICE_AMOUNT = /^[ \t]*(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)[ \t]*$/;
const MATH_SYNTAX = /[\\^_+=*/<>×÷±−≤≥]/;

export function* mathSpans(text) {
  const dollars = [...text.matchAll(/\\[\s\S]|\$/g)].filter((m) => m[0] === '$').map((m) => m.index);
  for (let i = 0; i + 1 < dollars.length; i++) {
    const start = dollars[i], next = dollars[i + 1];
    if (next === start + 1) {
      const close = dollars[i + 2];
      if (close > next + 1 && dollars[i + 3] === close + 1) {
        yield { start, end: close + 2 };
        i += 3;
      }
      continue;
    }
    const body = text.slice(start + 1, next);
    if (PRICE_START.test(body)) {
      const after = text.slice(next + 1);
      const opensDisplay = dollars[i + 2] === next + 1 && dollars[i + 4] === dollars[i + 3] + 1;
      const opensInline = dollars[i + 2] !== undefined && /\s$/.test(body) && !PRICE_AMOUNT.test(body);
      if (PRICE_START.test(after) || (!MATH_SYNTAX.test(body) && (opensDisplay || opensInline))) continue;
    }
    yield { start, end: next + 1 };
    i++;
  }
}

export function splitMath(text) {
  const parts = [];
  let end = 0;
  for (const span of mathSpans(text)) {
    parts.push(text.slice(end, span.start), text.slice(span.start, span.end));
    end = span.end;
  }
  parts.push(text.slice(end));
  return parts;
}

export function questionNumberOf(text) {
  const m = LEADING_Q_NUM.exec(String(text || ''));
  const n = m ? Number(m[1]) : 0;
  return Number.isInteger(n) && n >= 1 && n <= 200 ? n : null;
}

export const cleanQuestionText = (text) => String(text || '').replace(LEADING_Q_NUM, '').trim();

export const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const escapeInlineJson = (value) => JSON.stringify(value)
  .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
  .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export function safeJsonParse(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}
