// What to say about a wrong answer.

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
