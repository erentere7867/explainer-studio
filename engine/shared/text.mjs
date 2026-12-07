// Shared text, HTML/JSON escaping, and question-number cleanup helpers.
export const LETTERS = 'ABCDEFGH';
export const LEADING_Q_NUM = /^\s*(?:(?:Q(?:uestion)?|Problem)\s*#?\s*)?(\d{1,3})\s*(?:[.)\]:]|-(?=\s))\s*/i;
export const LEADING_OPT_LABEL = /^\s*(?:\(?[A-Ha-h]\)|[A-Ha-h][.):])\s*/;

// A dollar immediately before a price can't close an inline math span.
const BOARD_MATH = /(?<![\\$])(?:\$\$(?:\\[\s\S]|[^\\$])+?\$\$|\$(?![\s$])(?:\\[\s\S]|[^\\$])+?(?<!\s)\$(?![\d$]))/g;
export const mathSpans = (text) => text.matchAll(BOARD_MATH);

export function splitMath(text) {
  const parts = [];
  let end = 0;
  for (const m of mathSpans(text)) {
    parts.push(text.slice(end, m.index), m[0]);
    end = m.index + m[0].length;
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
