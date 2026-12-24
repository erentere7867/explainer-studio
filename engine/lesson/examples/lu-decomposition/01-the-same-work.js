part('The same work, again and again');

const A = matrix(numbers, { size: 76, left: 480, cy: 210 });
const x = matrix([['x_1'], ['x_2'], ['x_3']], { size: 60, rightOf: A, gap: 26, color: 'grey' });
const eq = math('=', { size: 76, rightOf: x, gap: 34 });
const b = matrix([[3], [7], [13]], { size: 76, rightOf: eq, gap: 34, color: 'purple' });

say('Three equations, three unknowns. You know what to do with it: elimination, then back substitution, and the answer falls out.', {
  '': () => { A.show(); together(() => { x.show(); eq.show(); b.show(); }); },
  'the answer': () => x.pulse(),
});

const days = [day('Monday', 470), day('Tuesday', 590), day('Wednesday', 710)];
const bring = (d) => { d.name.show(); d.onA.show('fade'); d.onB.show('fade'); };

say('In real life the matrix is a bridge, and the right-hand side is today\'s traffic on it. So on Monday you do the work once: elimination on A, and a little bit for b.', {
  'the matrix': () => A.mark('ink'), 'the right-hand side': () => b.mark('purple'), 'on Monday': () => days[0].name.show(),
  'elimination on A': () => days[0].onA.show('fade'), 'a little bit': () => days[0].onB.show('fade'),
});
const costs = [text('333,300 multiplications', { size: 34, color: 'black', inside: days[0].onA }), text('10,000', { size: 34, color: 'purple', rightOf: days[0].onB, gap: 18 })];
say('That is to scale. With 100 unknowns, the steps on A take 333 thousand multiplications. The right-hand side takes 10 thousand.', { 'the steps on A': () => costs[0].show(), 'The right-hand side': () => costs[1].show() });
say('On Tuesday the bridge is the same, but the traffic has changed. So you start again from the beginning. And on Wednesday, again.', {
  'the traffic': () => { b.put([[0, 0, 1], [1, 0, 0], [2, 0, 4]]); b.pulse({ color: 'purple' }); }, 'start again': () => bring(days[1]), 'on Wednesday': () => { together(() => { b.put([[0, 0, 5], [1, 0, 2], [2, 0, 8]]); bring(days[2]); }); },
});
say('Now look at what decides the steps. How many times do I take row 1 off row 2? You look at the 4 and at the 2. The right-hand side has no say in it.', {
  'what decides': () => focus(A), 'the 4': () => A.at(1, 0).pulse(), 'at the 2': () => A.at(0, 0).pulse(), 'has no say': () => unfocus(),
});
say('So these three grey blocks are the same work, down to the last multiplication. Because A never changed.', { 'three grey blocks': () => cascade(days.map((d) => d.onA), (t) => t.pulse({ color: 'ink' }), 0.25) });
say('Here is the question of this lesson. Can we do the grey block once, write down what we did, and never do it again?', { 'once': () => together(() => { days[1].onA.set({ opacity: 0.12 }); days[2].onA.set({ opacity: 0.12 }); }) });
wait(1);
