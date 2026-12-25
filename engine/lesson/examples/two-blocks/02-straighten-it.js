part('Pull the string straight');

const { a, b } = kept, x1 = 640, x2 = 1230, y = 210;
say('Now the thing that makes this problem easy. The string does not stretch. When one block moves a metre, so does the other. Same speed, at every moment. Same acceleration.', {
  'The string': () => cascade(kept.string, (x) => x.pulse(), 0.3), 'When one block': () => a.pulse(), 'so does the other': () => b.pulse(),
});
const string = line([x1 + 70, y], [x2 - 70, y], { color: 'green', stroke: 6 });
say('So they are really one thing, which happens to be bent around a corner. Pull it straight.', {
  'bent around': () => kept.ground[2].pulse(),
  'Pull it straight': () => { together(() => { group(kept.ground, kept.string).hide(); a.pieces[0].set({ rotate: 0 }, { dur: 1.3 }); a.move({ at: [x1, y] }, { dur: 1.3 }); b.move({ at: [x2, y] }, { dur: 1.3 }); }); string.show(); },
});
const N = 12, fore = arrow([x2 + 110, y], [x2 + 110 + 29.4 * N, y], { color: 'orange', stroke: 10 }), rear = arrow([x1 - 110, y], [x1 - 110 - 9.8 * N, y], { color: 'blue', stroke: 10 });
const n1 = text('29.4 N', { size: 48, color: 'orange', above: fore, align: 'center', gap: 16 }), n2 = text('9.8 N', { size: 48, color: 'blue', above: rear, align: 'center', gap: 16 });
say('The slope and the pulley only led the string around. What is left is a little train, with one pull forward and one pull back.', { 'one pull forward': () => { fore.show(); n1.show(); }, 'one pull back': () => { rear.show(); n2.show(); } });

const work = working({ inside: [420, 390, 1700, 920], size: 80 });
say('29.4 forward, 9.8 back. 19.6 newtons are left to speed it up.', { '19.6 newtons': () => work.add(tex`\orange{29.4} - \blue{9.8} = 19.6\ \text{N}`, 'what is left over') });
say('And what do they have to speed up? Not only the block that falls. It has the other one in tow, so all 5 kilograms.', { 'the block that falls': () => b.pulse(), 'all 5 kilograms': () => group(a, b).frame('yellow', { pad: 24 }) });
say('Force is mass times acceleration, so we divide: 3.92 metres per second squared.', { 'we divide': () => work.add(tex`a = \frac{19.6\ \text{N}}{5\ \text{kg}} = 3.92\ \text{m/s}^2`, 'both blocks have to be moved') });
const pulls = [arrow([x2 - 74, y], [x2 - 230, y], { color: 'green', stroke: 10 }), arrow([x1 + 74, y], [x1 + 230, y], { color: 'green', stroke: 10 })];
say('Did you miss the string in that? It pulls the front block back exactly as hard as it pulls the rear one forward. Inside the train, it cancels.', { 'the front block back': () => pulls[0].show(), 'the rear one forward': () => pulls[1].show(), 'it cancels': () => group(pulls).hide() });
keep({ a, b, string });
