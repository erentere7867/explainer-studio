# THE STAGE

A lesson is JavaScript. Each file in `parts/` is one part (a chapter), played in the order of the names: `01-….js`, `02-….js`. A file runs from top to bottom in a scope of its own, and so does time: **what is written lower happens later**. It is real code: write functions, loops, whatever helps. `shared.js`, if there is one, is put in front of every part (your helpers, the numbers and colours that come back; make things in functions there, or every part makes them again).

The stage is 1920 × 1080 pixels, black, x to the right and y **down**. Captions cover everything below y = 960: stay above it. It is watched on an iPad or a phone, so things are big: labels 40 px and more, nothing below 34, and what matters fills the stage, with air around it.

```js
part('Where the slope comes from');                // the title of the part, first thing in every file
const ax = axes({ x: [0, 4], y: [0, 9], width: 900, height: 700, left: 160, cy: 480 });
const f = ax.plot((x) => x * x), p = ax.dot(1, 1), q = ax.dot(3, 9, { color: 'orange' });
say('Here is a curve, and two points on it.', {    // the voice speaks; meanwhile:
  'a curve': () => { ax.show(); f.show(); },       //   at these words, this happens
  'two points': () => { p.show(); q.show(); },
});
const chord = (x) => ax.line([1, 1], [x, x * x], { color: 'orange', stroke: 5 }), c = chord(3);
c.show();                                          // between sentences: it is drawn in silence
say('Now let the second one slide towards the first.', () => over(3, (t) => {   // something that changes all the time
  const x = 3 - 1.99 * t; q.move({ at: ax.pt(x, x * x) }); c.become(chord(x));
}));
```

## Voice
`say(text, during)` speaks, and takes as long as it takes. `during` is a function (from the first word on) or `{ 'words of the sentence': () => … }`: tie what happens to the exact words that speak of it. The next line of code waits until both the voice and `during` are done. Whatever stands in `text` is heard: only what a teacher would say aloud, never a direction for the stage ("Pink."). Plain spoken words, no symbols or TeX: "x squared", "minus 3", "the integral of E". `[[v₀|v zero]]` when the caption should read differently from the voice. It follows your punctuation as a person reading aloud would: a comma or a full stop is a short pause, `…` a longer one.
`wait(seconds)` is silence: a moment to look, to think about a question you just asked.

## Making things
Nothing is visible until it is shown. Everything returns a thing you can place, show, move, point at.
- `text(str, {size: 42, color, bold, font: 'hand'|'mono', width, textAlign})`: `**bold**`, `$TeX$`, `{blue|coloured words}`, `\n`.
- `math(tex, {size: 60, color})`: write TeX as tex`\frac{a}{b}`, with its backslashes as they are; colours as `\blue{…}`.
- `line([x,y], [x,y], …)`, `arrow(a, b, {bend: 0.3, both, dashed})` between points or things (`bend` is a share of its length), `rect(w, h, {radius})`, `circle(r)`, `ellipse(rx, ry)`, `dot([x,y])`, `polygon(points)`, `curve(points)` smooth, `brace(thing, 'below', 'label')`, `shape(svgPath)` for any outline at all. They take `{color, fill, stroke: thickness, dashed, opacity, behind}`.
- `group(a, b, …)` handles several as one; `row([…], {gap})`, `column([…], {gap, align})` also line them up.
Colours: ink grey faint blue orange green purple yellow pink, or `'#rrggbb'`.

## Places
Any of these when you make a thing, or in `thing.move({…})`: `at: [cx, cy]` (its centre) or `at: otherThing`; `near: [x, y]` or `near: otherThing` for a name or a number that belongs to something: it finds a free spot beside it when it is shown, clear of words and lines; `left right top bottom cx cy` (pixels); `below above rightOf leftOf: thing` with `gap: 28` and `align` (`'left'|'center'|'right'`, or `'top'|'center'|'bottom'`; below and above line up left edges unless told otherwise); `inside: thing` or `inside: [left, top, right, bottom]`: in the middle of it, made smaller if it does not fit; `dx dy` to nudge. Things know their size, measured for real: `t.left t.right t.top t.bottom t.cx t.cy t.width t.height`. 

Do not work out coordinates in your head: it takes long and comes out wrong. Give each part of the picture its region of the stage. **What stands beside or under something else goes with it into a `row` or a `column`**, or `below` or `rightOf` it: then nothing can lie on anything, and each is still shown by itself, when it is spoken of. A place in numbers is for one thing alone in its region.
What fits: a 2 × 2 matrix with its label is 310 wide and 190 high (3 × 3: 400 by 290), a formula 35 a symbol and 80 high (160 with a fraction or a matrix in it), text 18 a letter, a line of `working` with its reason 150 high. So half the stage holds two matrices side by side, or five lines one under the other. Then run it: you are told what touches, which way it would be free, what is too small and what falls off, and `watch` shows you the rest.
```js
const left = [80, 90, 940, 900], right = [1020, 90, 1840, 900];
const names = column([text('what goes in'), text('what comes out')], { gap: 60, inside: left });
const S = matrix([[2, 1], [1, 2]], { label: 'S' }), P = matrix([[1, 1], [1, -1]], { label: 'P' }), given = row([S, P], { gap: 60, left: 1060, top: 100 });
const w = working({ inside: [1060, given.bottom + 60, 1840, 930] });   // S.show(), P.show() and w.add(…) at their words
```
Give the picture the room it needs: half the stage, or all of it. A calculation beside it goes into `working`.
What is made later lies on top of what was made before it: words on a shape are made after the shape, or the shape gets `behind: true`.

## What things do
Each takes its time (last argument `{dur, delay, ease}`), and the next line waits for it.
- `show()` in the way that suits it, or `show('fade'|'pop'|'now')`; `hide()`; `clear()` empties the stage, `clear(a, b)` all but these. A part ends by clearing; `keep({ A, L, arrows })` at its end carries things over (lists too), as `kept.A`, `kept.arrows` in the next file.
- `move({…place})`, `set({color, fill, opacity, scale, rotate, width})`.
- `become(…)` turns a formula into another (`eq.become(tex`x = \pm 3`)`: symbols they share travel, the rest fades), or a line, arrow, graph or shape into another one (`v.become(ax.vector([0, 1]))`, `square.become(circle(200))`): the outline goes over smoothly.
- `find('x^2')` is a piece of a formula or text, itself a thing: colour it, `pulse()` it, copy it. `find('3', 2)`: the second one, `-1`: the last.
- `copy()` lies on the original, ready to travel: `eq.find('3').copy().move({ at: L.at(1, 0) })`.
- Pointing: `pulse()`, `mark(color)` highlighter, `frame(color)`, `circle(color)`, `underline(color)`, `strike()`: the last five are things too, hide them when they have done their work. `focus(a, b)` dims all the rest, `unfocus()`.
- Together: `together(() => { a.show(); b.move(…); })`; with several functions, each runs as its own sequence side by side. `cascade(things, (t) => t.show(), 0.12)` one after another. `over(seconds, (t) => …)` calls you with t from 0 to 1 and plays back whatever you set: make things before it, change them inside it. Say how things are at that moment, counted from where they stood when it began: `over(2, (t) => box.move({ dx: 300 * t }))` ends 300 px further. This is how anything can move.

## Things with parts
- `matrix([[1, 2], ['a', '-1/2']], {size, color, augmented: columns before the bar, bars: true for a determinant, cell: least column width, label: 'A'})` (`label` writes "A =" in front: do so whenever more than one matrix is about): `M.at(i, j)`, `M.row(i)`, `M.col(j)` (from 0); `M.put(i, j, value)` or `M.put([[i, j, v], …])`; `M.addRow(to, k, from)`, `M.scaleRow(i, k)`, `M.swapRows(i, j)` compute exactly and show it; `M.values`; `M.cover(i, j)` covers the row and the column of that entry, lights up what is left over and gives it to you, `M.uncover()` brings it all back. Light up any entries with `M.at(i, j).mark('green')`.
- `axes({x: [from, to], y: [from, to], width, height, equal, ticks: true|false|step, labels: ['x', 'y']})`: `ax.pt(x, y)` is that point on the stage; `ax.plot(f, {from, to})`, `ax.curve((t) => [x, y], [a, b])`, `ax.line(p, q)`, `ax.vector([x, y], {from})`, `ax.arrow(p, q)`, `ax.dot(x, y)`, `ax.polygon(points)`, `ax.area(f, {from, to, under: g})`, `ax.label('words or $x$', [x, y])` (finds a free spot beside that point when it is shown; `{side: 'above'}` if it has to be there), `ax.field((x, y) => [u, v])`, `ax.grid()`; `ax.transform([[a, b], [c, d]], {dur})` or a function (x, y) → [x, y] bends everything drawn in it while the axes stay. One transform follows on another; inside `over` give the matrix of that moment, counted from how things stood when it began: `over(3, (t) => ax.transform([[1 + t, t], [t, 1 + t]]))` goes smoothly to [[2, 1], [1, 2]]. `{fresh: true}` counts from how things were first drawn. All of these, the grid too, come hidden: show them. Lines, curves and areas end at the edge of the axes, and the grid goes on beyond it unseen, so that a plane that is bent or shrunk is still full of it. Arrows and dots do not: choose ranges that hold every place they reach. Leave the numbers (`ticks`) on wherever a place or a length matters.
- `space({at, unit: pixels per 1, az, el, size})` is a view in 3D, z up: `s.axes()`, `s.vector(v, {from})`, `s.arrow(p, q)`, `s.line(p, q, …)`, `s.curve((t) => [x, y, z], [a, b])`, `s.dot(p)`, `s.label(str, p, {side})`, `s.sphere(centre, r, {wire: true})`, `s.plane({point, normal, size})`, `s.polygon(points)`, `s.surface((u, v) => [x, y, z], {u: [a, b], v: [a, b]})`, `s.field((x, y, z) => [u, v, w], points)`; `s.turn({az, el}, {dur: 4})` turns it: turn it whenever depth matters.
- `working({inside: [left, top, right, bottom], size})` is a calculation that grows downwards: ``w.add(tex`E = \frac{\lambda}{2\pi\varepsilon r}`, 'the length cancels')`` writes the next line with its reason small under it, and gives you that formula to point at. The lines before it step back, and the oldest leave when there is no more room.
- `counter(5, {size, color, decimals})` is a number that counts: `n.to(8)`, or `n.to(value)` inside `over`, so that an area, a slope or a sum changes while its picture does.
- `table(rows)`, `code('…')` with `.line(n)`, `component('resistor', a, b, {label})` (also capacitor battery inductor switch diode lamp source spring).
These save work. They are not the limit: with `shape`, `over` and a few functions of your own you can draw and move anything.
