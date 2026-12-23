part('When the pivot is zero');

const A = matrix([[1, 1, 2], [2, 2, 5], [4, 6, 8]], { size: 80, cx: 1330, cy: 400 }), L = matrix([[1, 0, 0], [tex`\cdot`, 1, 0], [tex`\cdot`, tex`\cdot`, 1]], { size: 80, cx: 560, cy: 400, color: 'blue' });
say('There is one way this can get stuck. Here is a matrix that looks harmless.', { 'Here is': () => together(() => { A.show(); L.show(); }) });
say('Clear the first column. 2 and 4 go into the notebook.', { 'Clear': () => { A.addRow(1, -2, 0, { dur: 1.4 }); A.addRow(2, -4, 0, { dur: 1.4 }); }, 'go into': () => L.put([[1, 0, 2], [2, 0, 4]]) });
let stuck;
say('The next pivot is a zero. How many zeros do you need to make a 2? No number works. We cannot go on.', { 'a zero': () => { stuck = A.at(1, 1).mark('pink'); }, 'make a 2': () => A.at(2, 1).pulse(), 'No number': () => A.at(1, 1).pulse({ color: 'pink' }) });
say('But the 2 below it would be a perfectly good pivot. So we swap the two rows. In the equations that changes nothing: it is only the order you write them in.', { 'the 2 below': () => A.at(2, 1).pulse(), 'swap the two rows': () => { stuck.hide(); A.swapRows(1, 2, { dur: 1.4 }); } });
say('The notebook has to follow. These numbers belong to their rows, so they change places too.', { 'change places': () => L.put([[1, 0, 4], [2, 0, 2]], { dur: 1 }) });
say('Below the new pivot there is already a zero, so its number is 0. Finished.', { 'already a zero': () => A.at(2, 1).pulse(), 'its number': () => L.put(2, 1, 0), 'Finished': () => { A.set({ color: 'green' }); } });
const P = matrix([[1, 0, 0], [0, 0, 1], [0, 1, 0]], { size: 60, color: 'orange', left: 330, cy: 780 }), law = math(tex`\orange{P}A = \blue{L}\,\green{U}`, { size: 90, rightOf: P, gap: 110 }), why = text('P: rows 2 and 3 swapped', { size: 36, color: 'orange', rightOf: law, gap: 90 });
say('We only have to remember the swap. That is the job of P, a matrix that puts the rows of A in the new order. So P A equals L U.', { 'the job of P': () => { P.show(); why.show(); }, 'P A equals': () => law.show() });
say('A computer always does this, even when the pivot is not zero: it swaps the largest number up, because dividing by a tiny one makes rounding errors grow.');

clear();
const end = math(tex`\orange{P}A = \blue{L}\,\green{U}`, { size: 170, at: [960, 330] }), l = text('the steps you took', { size: 48, color: 'blue', at: [760, 600] }), u = text('what was left', { size: 48, color: 'green', at: [1230, 600] });
say('So keep this. U is what elimination leaves behind. L is how you got there. Together they are A, its rows in an order that works. And with them, every new right-hand side is a few minutes of work.', {
  'keep this': () => end.show(),
  'U is': () => { const a = arrow(u, [end.find('U').cx, end.bottom + 10], { color: 'green', stroke: 5 }); together(() => { u.show(); a.show(); }); }, 'L is': () => { const a = arrow(l, [end.find('L').cx, end.bottom + 10], { color: 'blue', stroke: 5 }); together(() => { l.show(); a.show(); }); }, 'they are A': () => end.find('A').pulse(), 'its rows': () => end.find('P').pulse(),
});
wait(1.2);
