// The words of the app in the student's language. The English text is the key: t`Go on with ${n} courses` looks up
// "Go on with {0} courses" in words-<language>.js, and stays English when it is not there.
let words = {}, code = 'en';

export const language = () => code;
/** The locale dates are written in: the device's own for English, else the language's. */
export const locale = () => (code === 'en' ? undefined : code);
export async function setLanguage(next) {
  if (next === code) return;
  words = next === 'en' ? {} : (await import(`/js/words-${next}.js`)).default;
  code = next;
  document.documentElement.lang = next;
}

const upper = (s) => s.charAt(0).toLocaleUpperCase(code) + s.slice(1);
/** A tag for a template, or a function for one plain text. */
export function t(text, ...values) {
  const key = typeof text === 'string' ? text : text.reduce((all, part, i) => `${all}{${i - 1}}${part}`), said = words[key] ?? key, out = said.replace(/\{(\d)\}/g, (_, i) => values[i]);
  return said.startsWith('{') && said !== key ? upper(out) : out; // a name that begins the sentence in this language
}
/** A name inside a sentence: "electrical engineering", but AI, IB and Turkish literature as they are. */
export const low = (s) => (/^\p{Lu}\p{Ll}/u.test(s) && !/^(Turkish|English|German|French|Spanish|Latin|Roman|Türk|İngiliz|Alman|Fransız)/.test(s) ? s.charAt(0).toLocaleLowerCase(code) + s.slice(1) : s);
export const capital = upper;

/** A text to be found by: without case, accents and marks, so "ozdeger" finds "Özdeğerler". */
export const plain = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/g, 'i').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** How many letters are wrong, missing or too many between two words, or 9 when it is plainly another one. */
function slips(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
}
/** How well a name answers what was typed: 0 begins with it, 1 a word of it does, 2 it is in it, 3 with a slip or two, null not at all. */
export function matches(typed, name) {
  const q = plain(typed), n = plain(name);
  if (!q) return null;
  if (n.startsWith(q)) return 0;
  if (` ${n}`.includes(` ${q}`)) return 1;
  if (n.includes(q)) return 2;
  const words = n.split(' '), parts = q.split(' ');
  // "lin alg", "dif denk": each word a beginning, and longer ones may have a slip in them.
  return parts.every((p) => words.some((w) => w.startsWith(p) || (p.length > 3 && slips(p, w.slice(0, p.length)) <= (p.length > 6 ? 2 : 1)))) ? 3 : null;
}
