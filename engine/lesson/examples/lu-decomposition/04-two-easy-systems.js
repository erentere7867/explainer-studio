part('Two easy systems instead of a hard one');

const top = math(tex`A\,x = b`, { size: 90, at: [960, 130] });
say('What did we win? Go back to the system.', { 'Go back': () => top.show() });
say('Write L U in place of A. Then U x is some vector. We do not know it yet, so give it a name: y.', {
  'Write L U': () => top.become(tex`\blue{L}\,\green{U}\,x = b`), 'U x is': () => together(() => { top.find('U').pulse(); top.find('x').pulse(); }), 'y.': () => top.become(tex`\blue{L}\,\orange{y} = b \qquad \green{U}\,x = \orange{y}`),
});
say('One hard system became two easy ones. Easy, because both are triangles.');

const L = matrix([[1, 0, 0], [2, 1, 0], [4, 3, 1]], { size: 66, color: 'blue', left: 130, cy: 430 }), y = matrix([['y_1'], ['y_2'], ['y_3']], { size: 60, cell: 84, color: 'orange', rightOf: L, gap: 20 }), e1 = math('=', { rightOf: y, gap: 24 }), b = matrix([[3], [7], [13]], { size: 66, color: 'purple', rightOf: e1, gap: 24 });
say('Start with L y equals b, and the right-hand side 3, 7, 13. This one is solved from the top down.', { 'L y equals': () => { together(() => { L.show(); y.show(); e1.show(); b.show(); }); }, 'from the top': () => { const a = arrow([90, 320], [90, 550], { color: 'yellow' }); a.show(); a.hide({ delay: 1 }); } });
const s1 = math('y_1 = 3', { size: 52, left: 130, top: 650 }), s2 = math(tex`2\cdot 3 + y_2 = 7 \;\Rightarrow\; y_2 = 1`, { size: 52, below: s1, gap: 26 }), s3 = math(tex`4\cdot 3 + 3\cdot 1 + y_3 = 13 \;\Rightarrow\; y_3 = -2`, { size: 52, below: s2, gap: 26 });
say('The first row says it outright: y 1 is 3.', { 'The first row': () => { focus(L.row(0), y.row(0), b.row(0), e1); s1.show(); y.put(0, 0, 3); } });
say('The second row: 2 times 3, plus y 2, is 7. So y 2 is 1.', { 'The second row': () => { focus(L.row(1), y.row(1), b.row(1), s2); s2.show(); }, 'So y 2': () => y.put(1, 0, 1) });
say('The third: 12 plus 3 plus y 3 is 13. That gives minus 2.', { 'The third': () => { focus(L.row(2), y.row(2), b.row(2), s3); s3.show(); }, 'That gives': () => { y.put(2, 0, -2); unfocus(); } });

const U = matrix([[2, 1, 1], [0, 1, 1], [0, 0, 2]], { size: 66, color: 'green', left: 1060, cy: 430 }), x = matrix([['x_1'], ['x_2'], ['x_3']], { size: 60, cell: 84, rightOf: U, gap: 20 }), e2 = math('=', { rightOf: x, gap: 24 }), y2 = matrix([[3], [1], [-2]], { size: 66, color: 'orange', rightOf: e2, gap: 24 });
say('Now carry y over to the second system, U x equals y. This triangle points the other way, so we start at the bottom.', {
  'carry y over': () => { const c = y.copy(); c.move({ at: y2 }, { dur: 1.2 }); together(() => { c.hide({ dur: 0.2 }); y2.show('now'); U.show(); x.show(); e2.show(); }); }, 'at the bottom': () => { const a = arrow([1010, 550], [1010, 320], { color: 'yellow' }); a.show(); a.hide({ delay: 1 }); },
});
const t1 = math(tex`2x_3 = -2 \;\Rightarrow\; x_3 = -1`, { size: 52, left: 1130, top: 650 }), t2 = math(tex`x_2 + (-1) = 1 \;\Rightarrow\; x_2 = 2`, { size: 52, below: t1, gap: 26 }), t3 = math(tex`2x_1 + 2 - 1 = 3 \;\Rightarrow\; x_1 = 1`, { size: 52, below: t2, gap: 26 });
say('2 times x 3 is minus 2, so x 3 is minus 1.', { '2 times': () => { focus(U.row(2), x.row(2), y2.row(2)); t1.show(); x.put(2, 0, -1); } });
say('x 2 minus 1 is 1, so x 2 is 2.', { 'x 2': () => { focus(U.row(1), x.row(1), y2.row(1), t2); t2.show(); x.put(1, 0, 2); } });
say('And 2 x 1, plus 2, minus 1, is 3. So x 1 is 1.', { 'And': () => { focus(U.row(0), x.row(0), y2.row(0), t3); t3.show(); x.put(0, 0, 1); unfocus(); } });
say('The answer is 1, 2, minus 1. And look at what we did not do: we never eliminated anything.', { 'The answer': () => x.frame('yellow') });
clear();
const days = [day('Monday', 300), day('Tuesday', 440), day('Wednesday', 580)];
say('So this is what the week looks like now. On Monday you pay for L and U, once.', { 'On Monday': () => { days[0].name.show(); days[0].onA.show('fade'); days[0].onB.show('fade'); } });
for (const d of days.slice(1)) d.onB.place({ left: 400 });
const same = text('L and U are still there', { font: 'hand', size: 60, color: 'blue', left: 520, cy: 545 });
say('And on Tuesday, and on every day after that, only the little purple piece is left.', { 'on Tuesday': () => { days[1].name.show(); days[1].onB.show('fade'); }, 'every day after': () => { days[2].name.show(); days[2].onB.show('fade'); same.show(); } });
wait(0.8);
