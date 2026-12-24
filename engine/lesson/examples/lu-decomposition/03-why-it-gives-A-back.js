part('Why L times U gives A back');
const { L, U } = kept;

together(() => { L.move({ cx: 420, cy: 400 }); U.move({ cx: 1060, cy: 400 }); });
const is = math('=', { size: 88, rightOf: U, gap: 40 }), A = matrix(numbers, { size: 88, rightOf: is, gap: 40 });
say('The claim is this: multiply the notebook by what is left over, and you get back the matrix we started from.', {
  'multiply the notebook': () => L.pulse(), 'what is left over': () => U.pulse(), 'you get back': () => { is.show(); A.show(); },
});

say('To see why, follow one row. The last one.', { 'one row': () => focus(L.row(2), U.row(2), A.row(2), is) });

const down = math(tex`\text{row 3 of } A \;-\; 4\,u_1 \;-\; 3\,u_2 \;=\; u_3`, { size: 60, at: [960, 720] });
say('What happened to row 3? We took off 4 times the first row, then 3 times the second, and what was left became the last row of U.', {
  '4 times the first': () => { unfocus(); focus(A.row(2), U.row(0)); }, '3 times the second': () => focus(U.row(1)),
  'what was left': () => { focus(U.row(2)); down.show(); },
});
say('And notice which rows we took off: the first and second row of U. When row 2 was used, it had already been cleaned up.', { 'which rows': () => together(() => { down.find('u_1').pulse(); down.find('u_2').pulse(); }), 'already been cleaned': () => U.row(1).pulse() });
say('Now say the same sentence backwards. Put back what was taken off.', { 'Put back': () => down.become(tex`\text{row 3 of } A \;=\; \blue{4}\,u_1 \;+\; \blue{3}\,u_2 \;+\; \blue{1}\,u_3`, { dur: 1.6 }) });
say('4 of the first, 3 of the second, 1 of the third. And there it stands, in the last row of L.', {
  '4 of': () => down.find('4').pulse(), '3 of': () => down.find('3', 2).pulse(), '1 of': () => down.find('1', 2).pulse(),
  'there it stands': () => { focus(L.row(2)); L.row(2).pulse(); },
});
say('That is all matrix multiplication does here. Each row of L is a recipe: how much to take of every row of U.', { 'a recipe': () => { unfocus(); L.row(2).mark('blue'); } });

// The recipe, carried out in front of the student.
const line = (k, i) => row([math(String(k), { size: 60, color: 'blue' }), math(tex`\cdot`), matrix([U.values[i].map(Number)], { size: 60, color: 'green' })], { gap: 14 });
const sum = row([line(4, 0), math('+'), line(3, 1), math('+'), line(1, 2)], { gap: 30, at: [960, 840] });
say('Let us check it with the numbers. 4 times 2, 1, 1. Plus 3 times 0, 1, 1. Plus 0, 0, 2.', {
  '4 times': () => { down.move({ cy: 690 }, { dur: 0.4 }); sum.pieces[0].show(); }, 'Plus 3 times': () => { sum.pieces[1].show(); sum.pieces[2].show(); }, 'Plus 0, 0': () => { sum.pieces[3].show(); sum.pieces[4].show(); },
});
const total = matrix([[8, 7, 9]], { size: 72, at: [960, 840] });
say('That makes 8, 7, 9. Row 3 of A, exactly.', { '8, 7, 9': () => { together(() => { sum.hide(); total.show({ delay: 0.2 }); }); }, 'Row 3 of A': () => { A.row(2).mark('yellow'); } });

say('Row 2 is a shorter recipe: 2 of the first row, plus itself. And row 1 is only itself, because we never touched it.', {
  'Row 2': () => { total.hide(); down.hide(); focus(L.row(1), A.row(1), U.row(0), U.row(1)); }, 'row 1': () => { unfocus(); focus(L.row(0), A.row(0), U.row(0)); },
});
say('That also explains the shape. The ones on the diagonal say that every row contains itself once. The zeros above say that no row ever used a row below it.', {
  'The ones': () => { unfocus(); cascade([0, 1, 2], (i) => L.at(i, i).pulse(), 0.2); }, 'The zeros': () => cascade([L.at(0, 1), L.at(0, 2), L.at(1, 2)], (t) => t.pulse(), 0.2),
});
const law = math(tex`A = \blue{L}\,\green{U}`, { size: 110, at: [960, 790] });
say('So A equals L times U. Not a new trick: elimination, with its history written down.', { 'A equals': () => law.show(), 'its history': () => law.find('L').pulse() });
wait(0.8);
