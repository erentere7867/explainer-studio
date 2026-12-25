part('Is it believable, and what is the next one like?');

const ax = axes({ x: [0, 90], y: [0, 11], width: 840, height: 700, left: 150, cy: 500, ticks: false, labels: [tex`\text{slope}`, 'a'] });
const a = (deg) => ((3 - 2 * Math.sin((deg * Math.PI) / 180)) / 5) * 9.8, f = ax.plot(a, { from: 0, to: 90, color: 'yellow' }), p = ax.dot(30, a(30), { color: 'yellow', r: 16 });
const free = ax.line([0, 9.8], [90, 9.8], { color: 'grey', dashed: true }), n0 = text('free fall: 9.8', { size: 42, color: 'grey', above: free, align: 'right', gap: 12 }), ours = ax.label('ours: 3.92', [30, a(30)], { side: 'right', size: 42, gap: 30 });
say('Can 3.92 be right? A block that falls freely gets 9.8. Ours has to drag another one along, so it must be less. Good.', { 'falls freely': () => { ax.show(); free.show(); n0.show(); }, 'must be less': () => { p.show('pop'); ours.show(); } });
const spot = (deg, words, side) => { ax.dot(deg, a(deg), { color: 'ink', r: 12 }).show(); ax.label(words, [deg, a(deg)], { side, size: 42, gap: 30 }).show(); };
say('Now tilt the slope in your head. Lay it flat, and nothing pulls back any more: it is faster. Stand it upright, and the whole 2 kilograms pull back: slower, but still not zero, because 3 is more than 2.', {
  'tilt the slope': () => { ours.hide(); f.show(); }, 'it is faster': () => { over(1, (t) => p.move({ at: ax.pt(30 * (1 - t), a(30 * (1 - t))) })); spot(0, 'flat: 5.88', 'right'); },
  'Stand it upright': () => over(2, (t) => p.move({ at: ax.pt(90 * t, a(90 * t)) })), 'still not zero': () => spot(90, 'upright: 1.96', 'below'),
});
const pair = (y, words) => { const l = block(2, 'blue'), r = block(3, 'orange'); l.move({ at: [1330, y] }); r.move({ at: [1650, y] }); return { l, r, string: line([1400, y], [1580, y], { color: 'green', stroke: 6 }), words: text(words, { size: 42, at: [1490, y + 125] }) }; };
const whole = pair(250, 'look at all of it: how fast'), cut = pair(620, 'cut it: how hard it pulls');
say('You will meet this again: a car with a trailer, a lift with its counterweight, five crates on one rope. Whatever moves together is one thing, and that gives you the acceleration.', {
  'You will meet': () => together(() => { whole.l.show('pop'); whole.r.show('pop'); whole.string.show(); }), 'one thing': () => { group(whole.l, whole.r).frame('yellow', { pad: 22 }); whole.words.show(); },
});
say('Then cut it at the place where you want to know the force, and look at one side alone.', { 'Then cut it': () => together(() => { cut.l.show('fade'); cut.r.show('fade'); }), 'one side alone': () => { cut.l.set({ opacity: 0.3 }); cut.r.frame('yellow', { pad: 22 }); cut.words.show(); } });
wait(1.2);
