// Checks a student's typed answer against the verified one, with no model call (shared by the page and the tests).

const LETTER = /^\s*\(?([A-Ha-h])\)?\s*$/;
const NUMBER = /[-−+]?\d+(?:[.,]\d+)?(?:\s*(?:[eE]|[×x*]\s*10\^?)\s*\(?[-−+]?\d+\)?)?/;

/** Reads a typed answer: an option letter, or a number with an optional power of ten. */
export function readAnswer(text) {
  const t = String(text || '').trim();
  const letter = LETTER.exec(t);
  if (letter) return { option: letter[1].toUpperCase() };
  const m = NUMBER.exec(t.replace(/\s+(?=\d)/g, ''));
  if (!m) return null;
  const s = m[0].replace(/−/g, '-').replace(',', '.');
  const sci = /^([-+]?\d+(?:\.\d+)?)\s*(?:[eE]|[×x*]\s*10\^?)\s*\(?([-+]?\d+)\)?$/.exec(s);
  const value = sci ? Number(sci[1]) * 10 ** Number(sci[2]) : Number(s);
  return Number.isFinite(value) ? { value } : null;
}

/** true / false when the typed answer is the same option or a value within 1 % of the verified one; null when it cannot be compared. */
export function judge(typed, solved) {
  const a = readAnswer(typed);
  if (!a || !solved) return null;
  if (a.option) return solved.option ? a.option === solved.option : null;
  if (!Number.isFinite(solved.value)) return null;
  return Math.abs(a.value - solved.value) <= Math.max(0.01 * Math.abs(solved.value), 1e-12);
}
