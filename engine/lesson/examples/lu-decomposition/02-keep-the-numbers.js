part('Eliminate, and write down what you used');

const A = matrix(numbers, { size: 88, cx: 1330, cy: 420 });
const L = matrix([[1, '', ''], ['', 1, ''], ['', '', 1]].map((r) => r.map((v) => v || tex`\cdot`)), { size: 88, cx: 560, cy: 420, color: 'blue' });
const work = math(tex`\tfrac{4}{2} = 2`, { size: 76, at: [945, 790] });
const note = text('what I used', { font: 'hand', size: 54, color: 'blue', above: L, align: 'center', gap: 40 });

const pivots = [];

/** Clears the entry (i, j) under its pivot, and sends the number it took into the notebook. */
function clearOut(i, j, k, words) {
  const from = A.values[i][j], pivot = A.values[j][j];
  work.become(tex`\tfrac{${from}}{${pivot}} = ${k}`);
  say(words.ask, { [words.cue]: () => together(() => { A.at(i, j).pulse(); A.at(j, j).pulse(); }), '': () => work.show() });
  say(words.act, { [words.go]: () => A.addRow(i, -k, j) });
  const used = work.find(String(k), -1).copy();
  say(words.keep, { [words.where]: () => { used.set({ color: 'yellow' }, { dur: 0.2 }); used.move({ at: L.at(i, j) }, { dur: 1 }); together(() => { used.hide({ dur: 0.15 }); L.put(i, j, k, { dur: 0.25 }); }); L.at(i, j).pulse(); } });
}

say('Same matrix. This time I keep a notebook beside it: ones on the diagonal, and an empty place wherever a zero is about to be made.', {
  'Same matrix': () => A.show(), 'a notebook': () => { together(() => { L.show(); note.show(); }); },
  'an empty place': () => cascade([L.at(1, 0), L.at(2, 0), L.at(2, 1)], (t) => t.pulse(), 0.25),
});
say('First pivot: this 2. Everything below it has to become zero.', { 'this 2': () => pivots.push(A.at(0, 0).mark('yellow')), 'below it': () => together(() => { A.at(1, 0).pulse(); A.at(2, 0).pulse(); }) });

clearOut(1, 0, 2, { ask: 'Start with the 4. How many times does the 2 go into it?', cue: 'the 4', act: 'Twice. So I subtract 2 times row 1 from row 2, and the 4 is gone.', go: 'subtract 2 times', keep: 'I used the number 2 to make a zero here. So the 2 goes into the notebook, in exactly that place.', where: 'the 2 goes' });
clearOut(2, 0, 4, { ask: 'Then the 8. 8 divided by 2 is 4.', cue: 'the 8', act: 'I subtract 4 times row 1 from row 3.', go: 'subtract 4 times', keep: 'And the 4 is written where the 8 used to be.', where: 'the 4 is written' });

say('Second pivot: this 1. Only one number is left below it.', { 'this 1': () => pivots.push(A.at(1, 1).mark('yellow')), 'Only one number': () => A.at(2, 1).pulse() });
clearOut(2, 1, 3, { ask: 'The 3 divided by the 1 is 3.', cue: 'The 3', act: 'So 3 times row 2 comes off row 3.', go: '3 times row 2', keep: 'And the 3 goes in the last empty place.', where: 'the 3 goes' });

say('On the right there is nothing left below the diagonal. That is the end of elimination, and we call it U, for upper triangular.', {
  'nothing left': () => cascade([A.at(1, 0), A.at(2, 0), A.at(2, 1)], (t) => t.pulse(), 0.2),
  'we call it U': () => { together(() => { work.hide(); group(pivots).hide(); A.set({ color: 'green' }); name('U', A, 'green').show(); }); },
});
const top = [L.at(0, 1), L.at(0, 2), L.at(1, 2)];
say('On the left, the places above the diagonal were never used. Nothing happened there, so they are zeros. That is L, lower triangular.', {
  'above the diagonal': () => L.put([[0, 1, 0], [0, 2, 0], [1, 2, 0]]),
  'That is L': () => { note.hide(); name('L', L, 'blue').show(); },
});
say('It was only a notebook: three numbers I happened to use. Now comes the part that feels like magic, until you look closely.');
keep({ L, U: A });
