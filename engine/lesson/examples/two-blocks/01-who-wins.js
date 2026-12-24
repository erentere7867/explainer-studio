part('Which side wins?');

const { a, b, string, ground, go } = situation();
say('A 2 kilogram block lies on a smooth slope. A string goes from it over a pulley, down to a 3 kilogram block that hangs in the air.', {
  'A 2 kilogram': () => { group(ground).show('fade'); a.show('pop'); }, 'A string': () => cascade(string, (x) => x.show(), 0.5), 'a 3 kilogram': () => b.show('pop'),
});
const asked = column([math(tex`a = \;?`, { size: 96 }), math(tex`\green{T} = \;?`, { size: 96 })], { gap: 60, inside: RIGHT });
say('Somebody lets go. How fast do they speed up, and how hard does the string pull while they do?', {
  'lets go': () => over(1.3, (t) => go(160 * t * t)), 'How fast': () => asked.pieces[0].show(), 'how hard': () => asked.pieces[1].show(),
});
say('Before any formula: which way does it go, and why that way? Go back to the start and look at what pulls.', { 'Go back': () => { asked.hide(); over(0.8, (t) => go(160 * (1 - t))); } });

const N = 9, heavy = arrow([b.cx, b.bottom], [b.cx, b.bottom + 29.4 * N], { color: 'orange', stroke: 10 }), n1 = text('29.4 N', { size: 48, color: 'orange', rightOf: heavy, gap: 22 });
say('On the right, gravity has the whole 3 kilograms: 3 times 9.8. That is 29.4 newtons, straight down.', { 'gravity has': () => heavy.show(), 'That is': () => n1.show() });

const low = [a.cx, a.cy + 34], edge = [a.cx - up[0] * 74, a.cy - up[1] * 74];
const weight = arrow(low, [low[0], low[1] + 19.6 * N], { color: 'ink', stroke: 7 }), back = arrow(edge, [edge[0] - up[0] * 9.8 * N, edge[1] - up[1] * 9.8 * N], { color: 'blue', stroke: 10 });
const n2 = text('9.8 N', { size: 48, color: 'blue', at: [back.left - 10, back.top - 50] });
say('On the left it is not that simple. The 2 kilograms weigh 19.6. But that points into the slope, and the slope carries most of it.', { 'weigh 19.6': () => weight.show(), 'the slope carries': () => ground[0].pulse() });
say('Only what points along the slope can pull on the string. That share is the sine of the angle, and for 30 degrees it is one half. So 9.8 newtons.', {
  'along the slope': () => { weight.set({ opacity: 0.3 }); back.show(); }, 'one half': () => ground[3].pulse(), 'So 9.8': () => n2.show(),
});
const versus = math(tex`\orange{29.4} \;>\; \blue{9.8}`, { size: 100, inside: RIGHT });
say('29.4 against 9.8. The hanging block wins, and drags the other one up the slope.', {
  '29.4 against': () => { n1.hide(); versus.show(); }, 'drags the other': () => { group(heavy, weight, back, n2).hide(); over(1.6, (t) => go(160 * t * t)); },
});
keep({ a, b, string, ground });
