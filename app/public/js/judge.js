// Checks a student's typed answer against the verified one, with no model call (shared by the page and the tests).
import { diagnoseReply, parseReply } from '../../../engine/shared/answer-check.mjs';

/** Reads a typed answer: an option letter, or a number with an optional power of ten. */
export function readAnswer(text) {
  const r = parseReply(text, { loose: true });
  if (!r) return null;
  return r.option ? { option: r.option } : { value: r.value };
}

/** Detailed diagnosis for a typed answer against the verified one: { correct, why, value, unit } (or null when unreadable). */
export function judgeDetail(typed, solved) {
  if (!solved) return null;
  const q = { options: [], unit: solved.unit || '', answer: { option: solved.option ?? null, value: solved.value ?? null, unit: solved.unit || '' } };
  const d = diagnoseReply(q, typed, { tol: 0.01, loose: true });
  if (d.why === 'unreadable') return null;
  return { correct: d.correct, why: d.why || null, value: d.value ?? null, unit: d.unit ?? '' };
}

/** true / false when the typed answer is the same option or a value within 1 % of the verified one; null when it cannot be compared. */
export function judge(typed, solved) {
  const d = judgeDetail(typed, solved);
  return d ? d.correct : null;
}
