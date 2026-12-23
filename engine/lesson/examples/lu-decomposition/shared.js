// L is blue and U is green in the whole course; a number on its way from one to the other is yellow.
const numbers = [[2, 1, 1], [4, 3, 3], [8, 7, 9]];

/** What a day costs, drawn to scale for 100 unknowns: (n³ − n)/3 multiplications on A against n² on b. */
const n = 100, long = 1150, short = (long * n ** 2) / ((n ** 3 - n) / 3);
function day(name, top) {
  const onA = rect(long, 74, { left: 400, top, fill: 'grey', stroke: 0, radius: 8 }), onB = rect(short, 74, { rightOf: onA, gap: 6, fill: 'purple', stroke: 0, radius: 8 });
  return { name: text(name, { size: 38, color: 'grey', leftOf: onA, gap: 36 }), onA, onB };
}
const name = (tex, thing, color) => math(tex, { size: 64, color, above: thing, align: 'center', gap: 34 });
