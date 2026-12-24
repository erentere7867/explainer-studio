part('The sign that catches people');

const A = matrix([[1, 2, -1], [2, 1, 4], [-3, 0, 2]], { size: 80, cx: 1330, cy: 400 }), L = matrix([[1, 0, 0], [tex`\cdot`, 1, 0], [tex`\cdot`, tex`\cdot`, 1]], { size: 80, cx: 560, cy: 400, color: 'blue' });
say('One more, with a trap in it. Watch the signs.', { 'One more': () => together(() => { A.show(); L.show(); }) });
say('Under the 1 stands a 2. I take off 2 times row 1, and write down 2. Nothing new.', { 'a 2.': () => A.at(1, 0).pulse(), 'I take off': () => A.addRow(1, -2, 0), 'write down': () => L.put(1, 0, 2) });
say('Now the minus 3. On paper, everybody does the same thing here: add 3 times row 1. That is right, and the zero appears.', { 'minus 3': () => A.at(2, 0).pulse(), 'add 3 times': () => A.addRow(2, 3, 0) });
const wrong = L.at(2, 0);
say('And then they write a 3 in L. Because 3 is what they had in mind.', { 'write a 3': () => { L.put(2, 0, 3); wrong.set({ color: 'pink' }); } });
const test = math(tex`\text{row 3 of } L \text{ makes row 3 of } A:\quad \pink{3}\cdot 1 + \ldots = 3`, { size: 50, at: [960, 730] });
say('Test it. The first number in row 3 of A has to come out as minus 3. This recipe gives plus 3.', { 'Test it': () => test.show(), 'plus 3': () => test.find('3', -1).pulse({ color: 'pink' }) });
say('L does not hold what you added. It holds what was taken off, the number you put back to rebuild A. Adding 3 times is taking off minus 3 times.', {
  'what was taken off': () => test.become(tex`\text{added } 3\,r_1 \;=\; \text{took off } \blue{-3}\,r_1`, { dur: 1.2 }), 'minus 3 times': () => { L.put(2, 0, -3); wrong.set({ color: 'blue' }); wrong.pulse(); },
});
say('There is an easy way to never get this wrong. Do not think of adding or subtracting at all: divide the entry by its pivot. Minus 3, divided by 1. That number goes into L, with its own sign.', {
  'divide the entry': () => test.become(tex`\blue{\ell} = \dfrac{\text{the entry you clear}}{\text{its pivot}}`, { dur: 1.2 }), 'Minus 3, divided': () => wrong.pulse(),
});
say('Try it on the last one. 6 divided by minus 3 is minus 2. So minus 2 goes into L, and row 3 becomes 0, 0, 11.', {
  '6 divided': () => together(() => { A.at(2, 1).pulse(); A.at(1, 1).pulse(); }), 'goes into L': () => L.put(2, 1, -2), 'row 3 becomes': () => A.addRow(2, 2, 1),
});
say('And there are L and U.', { L: () => { name('L', L, 'blue').show(); }, 'U.': () => { together(() => { A.set({ color: 'green' }); name('U', A, 'green').show(); }); } });
wait(0.8);
