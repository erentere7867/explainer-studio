part('Cut the string to see its pull');

const { a, b, string } = kept, x = 480;
say('That is lovely for the acceleration. But we were also asked for the pull in the string, and it just cancelled.', { 'the pull in the string': () => string.pulse() });
say('A force between two things only shows when you look at one of them alone. So cut the string, and keep the hanging block.', {
  'cut the string': () => string.hide(), 'keep the hanging': () => together(() => { a.hide(); b.set({ scale: 1.6 }, { dur: 1 }); b.move({ at: [x, 480] }, { dur: 1 }); }),
});
const N = 10, pull = (n, color) => arrow([x, b.top], [x, b.top - n * N], { color, stroke: 12 });
const fall = arrow([x, b.bottom], [x, b.bottom + 29.4 * N], { color: 'orange', stroke: 12 }), n1 = text('29.4 N', { size: 52, color: 'orange', rightOf: fall, gap: 26 }), T = pull(29.4, 'green'), name = math(tex`T`, { size: 76, color: 'green', rightOf: T, gap: 26 });
say('Down pulls its weight. Up pulls the string, with a force we call T.', { 'Down pulls': () => { fall.show(); n1.show(); }, 'Up pulls': () => { T.show(); name.show(); } });

say('It is tempting to say: the string holds the block, so it pulls with the whole 29.4. Then both arrows are the same.', { 'the whole 29.4': () => { T.set({ color: 'pink' }); name.become(tex`\pink{29.4\ ?}`); }, 'both arrows': () => together(() => { T.pulse(); fall.pulse(); }) });
say('But then nothing is left over, and the block hangs still. It does not: it speeds up, downwards. So the string has to pull less.', {
  'hangs still': () => b.pulse(), 'has to pull less': () => { together(() => { T.become(pull(17.64, 'green'), { dur: 1.4 }); T.set({ color: 'green' }, { dur: 1.4 }); }); name.become(tex`\green{T}`); },
});
const work = working({ inside: [960, 110, 1850, 910], size: 70 });
say('How much less? By exactly what its 3 kilograms need to reach 3.92.', { 'exactly what': () => work.add(tex`\orange{29.4} - \green{T} = 3 \cdot 3.92`, 'left over = mass × acceleration') });
say('That is 11.76. Take it from 29.4, and the string pulls with 17.6 newtons.', { 'the string pulls': () => work.add(tex`\green{T} = 29.4 - 11.76 = 17.6\ \text{N}`, 'less than the weight, or it could not fall').frame('green') });
say('The other block hangs on the same string, so it lets you check yourself. It is pulled up by T and back by 9.8, and has 2 kilograms to move.', { 'pulled up by T': () => work.add(tex`\green{T} - \blue{9.8} = 2 \cdot 3.92`, 'the 2 kg block, looked at alone') });
say('T comes out as 17.6 again. Two blocks, one string, one answer. If yours differ, a sign went wrong.', { '17.6 again': () => work.add(tex`\green{T} = 9.8 + 7.84 = 17.6\ \text{N}`).pulse() });
wait(0.6);
