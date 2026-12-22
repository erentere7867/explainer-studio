// Checks a typed answer in the page, with no model call, and says what a wrong one looks like.
import { diagnoseReply } from '../../../engine/shared/answer-check.mjs';

const SAYS = {
  unit: (x) => `The number is right: check the unit${x.unit ? ` (${x.unit})` : ''}.`,
  sign: 'Right size, wrong sign: check the direction, or whether it is negative.',
  reciprocal: 'That is one over the answer: check which quantity goes on top.',
  percent: 'Off by a factor of 100: check percent and decimal.',
  'power of ten': 'Right digits, wrong power of ten: check a unit conversion.',
  intermediate: 'That is a step on the way: finish the last one.',
  'not an option': 'That is not one of the choices.',
  unreadable: 'Write a number (with its unit) or a letter.',
};
/** What to tell a student about a wrong answer: the slip that leads to it when the question knows it, else its shape. */
export function slipText({ why, mistake, unit = '' }) {
  if (mistake) return `That is what you get if you ${String(mistake).replace(/^(?:that is what you get )?(?:if )?(?:you )?/i, '').replace(/[.\s]+$/, '')}.`;
  const s = SAYS[why];
  return typeof s === 'function' ? s({ unit }) : s || '';
}

/** A typed answer against a lesson's checked one: { correct, why, mistake }, or null when it cannot be read. */
export function judge(typed, solved) {
  if (!solved) return null;
  const d = diagnoseReply({ options: [], unit: solved.unit || '', mistakes: solved.mistakes || [], answer: { option: solved.option ?? null, value: solved.value ?? null, unit: solved.unit || '' } }, typed, { tol: 0.01, loose: true });
  return d.why === 'unreadable' ? null : { correct: d.correct, why: d.why || null, mistake: d.mistake?.says || null };
}
