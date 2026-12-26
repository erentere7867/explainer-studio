// Runs in the studio's page: finds what a student could not read, and lays moments of a lesson out as one picture.
import { stageOf } from './player.js';
import { nodesOf, valueAt } from './timeline.mjs';

const FLOOR = 965, SMALL = 33, ROOM = 0.6, SMALLEST = 400, svgOf = (host) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); host.append(s); return s; };
const quote = (s, n = 34) => { const t = s.replace(/\s+/g, ' ').trim(); return `"${t.length > n ? `${t.slice(0, n)}…` : t}"`; };
const around = (boxes) => ({ left: Math.min(...boxes.map((b) => b.left)), right: Math.max(...boxes.map((b) => b.right)), top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)) });
const meet = (a, b) => ({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });
const none = (b) => b.left > b.right || b.top > b.bottom;
const grown = (b, k) => ({ left: b.left - k, right: b.right + k, top: b.top - k, bottom: b.bottom + k });
const holds = (b, [x, y]) => x > b.left && x < b.right && y > b.top && y < b.bottom;

const pen = document.createElement('canvas').getContext('2d');
/** Where the ink of a piece of writing is on the page: its box as the browser gives it has the height of the whole font. */
function inkOf(e) {
  const at = (k) => e.getAttribute(k), m = e.getScreenCTM(), x = Number(at('x')), y = Number(at('y'));
  pen.font = `${at('font-style') || ''} ${at('font-weight') || 400} ${at('font-size')}px ${at('font-family')}`;
  const i = pen.measureText(e.textContent), shift = at('text-anchor') === 'middle' ? i.width / 2 : 0, box = [x - shift - i.actualBoundingBoxLeft, y - i.actualBoundingBoxAscent, x - shift + i.actualBoundingBoxRight, y + i.actualBoundingBoxDescent];
  return { s: e.textContent, ...placed(m, box) };
}
/** [left, top, right, bottom] of a drawing, on the page. */
const placed = (m, [l, t, r, b]) => ({ left: m.e + m.a * l, top: m.f + m.d * t, right: m.e + m.a * r, bottom: m.f + m.d * b });
/** The frame of the graph whose edge cuts this line off, on the page. */
function edgeOf(e) { const g = e.closest('[data-edge]'); return g && placed(g.getScreenCTM(), [0, 0, ...g.dataset.edge.split(' ').map(Number)]); }

/** How much a line of this colour stands out on black: the faint ones of a grid do not get in the way of words. */
const bright = (c) => { const m = /^#(..)(..)(..)$/.exec(c || ''); return m ? Math.min(1, (0.3 * parseInt(m[1], 16) + 0.59 * parseInt(m[2], 16) + 0.11 * parseInt(m[3], 16)) / 160) : 1; };
/** How clearly something is seen, from 0 to 1. */
function seen(e, svg) {
  let o = 1;
  for (let n = e; n !== svg; n = n.parentNode) o *= Number(n.getAttribute('opacity') ?? 1) * (n.getAttribute('visibility') === 'hidden' ? 0 : 1);
  return o;
}
/** The points a line goes through on the page, too close together for a word to slip between them. */
function trace(e, known) {
  const m = e.getScreenCTM(), key = [e.getAttribute('d'), m.a, m.b, m.c, m.d, m.e, m.f].join();
  if (!known.has(key)) {
    const long = e.getTotalLength(), n = Math.min(2000, Math.ceil((long * Math.hypot(m.a, m.b)) / 8));
    known.set(key, Array.from({ length: n + 1 }, (_, i) => { const p = e.getPointAtLength((long * i) / (n || 1)); return [m.a * p.x + m.c * p.y + m.e, m.b * p.x + m.d * p.y + m.f]; }));
  }
  return known.get(key);
}
/** A filled shape that lies over the middle of these words. */
function coverOf({ g, boxes }) {
  const b = boxes[boxes.length >> 1], stack = document.elementsFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
  return stack.slice(0, Math.max(0, stack.findIndex((e) => g.contains(e)))).some((e) => e.tagName === 'path' && ![null, 'none'].includes(e.getAttribute('fill')) && seen(e, e.ownerSVGElement) > 0.6);
}

/** What is wrong with a lesson for the eye, looked at when a sentence has brought all it brings.
 *  `problems`: [{ t, what }], each once, at the first moment it is seen. `remarks`: [{ part, what }], what is probably not meant to be so. */
export function inspect(lesson) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:1920px;height:1080px'; document.body.append(host);
  const svg = svgOf(host); svg.setAttribute('width', 1920); svg.setAttribute('height', 1080);
  const stage = stageOf(svg, lesson), found = new Map(), note = (key, t, what) => { if (!found.has(key)) found.set(key, { t, what }); }, traced = new Map();
  const things = new Map(lesson.things.map((x) => [x.id, x])), nodes = lesson.things.flatMap(nodesOf), marks = new Set(lesson.things.filter((x) => x.role === 'mark').flatMap(nodesOf).map((n) => n.id)), movable = new Set([...things.keys(), ...nodes.flatMap((n) => n.g || []).map((g) => g.id)]);
  const rails = nodes.filter((n) => n.rail || n.clip), sides = new Set(rails.map((n) => n.id)), tips = lesson.things.filter((x) => x.frame).flatMap((home) => nodesOf(home).filter((g) => g.tip).map((g) => ({ g, home }))), nameless = new Map(), used = lesson.parts.map(() => []);
  /** What this belongs to that can be put somewhere by itself: a formula, a whole matrix, a label in a graph. */
  const unitOf = (e) => { let g = e.closest('[data-id]'); while (!movable.has(g.dataset.id)) g = g.parentNode.closest('[data-id]'); return g; };
  for (const { rest: t, part } of lesson.says) {
    stage.show(t);
    const drawn = [...svg.querySelectorAll('path')].flatMap((e) => {
      const o = seen(e, svg), box = e.getBoundingClientRect(), edge = edgeOf(e);
      return o > 0.05 && (box.width || box.height) ? [{ e, o, box: edge ? meet(box, edge) : box, edge }] : [];
    });
    for (const { e, box, edge } of drawn) {
      if (e.closest('[data-quiet]')) continue;
      if (edge ? none(box) : none(meet(box, { left: 0, top: 0, right: 1920, bottom: 1080 }))) note('away', t, `something is drawn outside ${edge ? 'its axes' : 'the stage'}, where nobody sees it (the functions of axes take numbers of the graph, not pixels)`);
      else if (!marks.has(e.closest('[data-id]').dataset.id)) used[part].push(box);
      if (!edge && e.getAttribute('stroke-width') && ['none', null].includes(e.getAttribute('fill')) && (box.left < -20 || box.right > 1940 || box.top < -20 || box.bottom > 1100)) note(`beyond ${unitOf(e).dataset.id}`, t, `a line runs off the stage (x ${Math.round(box.left)} to ${Math.round(box.right)}, y ${Math.round(box.top)} to ${Math.round(box.bottom)})`);
    }
    for (const { g, home } of tips) {
      const e = stage.el(g.id), b = e && seen(e, svg) > 0.3 && e.getBoundingClientRect();
      if (b) { const f = grown(placed(stage.el(home.id).getScreenCTM(), [0, 0, ...home.frame]), 24); if (b.left < f.left || b.right > f.right || b.top < f.top || b.bottom > f.bottom) note(`tip ${home.id}`, t, `${g.t === 'a' ? 'an arrow' : 'a dot'} goes beyond its axes (x ${home.axes.x.join(' to ')}, y ${home.axes.y.join(' to ')}): give them a longer range, or it a smaller number`); }
    }
    // Words are looked at in the pieces they were written in: a formula, a label, an entry of a matrix.
    const pieces = new Map(), brackets = new Map(), bracket = (unit, box) => brackets.set(unit, [...(brackets.get(unit) || []), box]);
    for (const e of svg.querySelectorAll('text')) {
      if (seen(e, svg) < 0.3) continue;
      const g = e.parentNode.closest('[data-id]') || e, quiet = Boolean(e.closest('[data-quiet]')), k = Number(e.getAttribute('font-size')), scale = e.getScreenCTM().a, b = inkOf(e), p = pieces.get(g);
      if (!p) pieces.set(g, { g, quiet, unit: unitOf(e), ...b, words: [e.textContent], size: k * scale, boxes: [b] });
      else { Object.assign(p, around([p, b]), { size: Math.max(p.size, k * scale) }); p.words.push(e.textContent); p.boxes.push(b); }
      if (/^KaTeX_Size/.test(e.getAttribute('font-family')) && /^[[\](){}|]$/.test(e.textContent)) bracket(unitOf(e), b);
    }
    const list = [...pieces.values()].map((p) => ({ ...p, said: quote(p.words.join(p.words.every((w) => [...w].length === 1) ? '' : ' ')) }));
    used[part].push(...list);
    const lines = drawn.filter(({ e, o }) => e.getAttribute('stroke') && e.getAttribute('stroke') !== 'none' && ![marks, sides].some((s) => s.has(e.closest('[data-id]').dataset.id)) && o * bright(e.getAttribute('stroke')) * Math.min(1, Number(e.getAttribute('stroke-width')) / 3) > 0.35);
    const through = ({ e, edge }, box) => trace(e, traced).find((q) => holds(box, q) && (!edge || holds(edge, q)));
    // A matrix, by itself or in a formula, is one block from bracket to bracket: nothing else stands in there or runs into it.
    for (const n of rails) { const e = stage.el(n.id); if (e && seen(e, svg) > 0.3) bracket(unitOf(e), n.clip ? placed(e.getScreenCTM(), [n.clip[0], n.clip[1], n.clip[0] + n.clip[2], n.clip[1] + n.clip[3]]) : e.getBoundingClientRect()); }
    const bars = [...brackets].flatMap(([unit, boxes]) => {
      if (things.get(unit.dataset.id)?.kind === 'matrix') return [{ unit, box: around(boxes) }];
      boxes.sort((a, b) => a.left - b.left);
      return boxes.flatMap((b, i) => (i % 2 ? [] : [{ unit, box: around(boxes.slice(i, i + 2)) }]));
    });
    const saidOf = (unit) => { const x = things.get(unit.dataset.id); return x?.said ? quote(valueAt(x.said, x.tr?.said || [], t)) : list.find((p) => p.unit === unit)?.said || 'a bracket'; };
    /** The shortest way for this to where nothing is in its way, in words. */
    const way = (unit) => {
      const mine = around([...list.filter((p) => p.unit === unit).flatMap((p) => p.boxes), ...bars.filter((b) => b.unit === unit).map((b) => b.box)]);
      const there = [...list.filter((p) => p.unit !== unit).flatMap((p) => p.boxes), ...bars.filter((b) => b.unit !== unit).map((b) => b.box)], others = lines.filter(({ e }) => !unit.contains(e));
      for (let d = 10; d <= 200; d += 10) for (const [x, y, where] of [[0, -1, 'higher'], [0, 1, 'lower'], [1, 0, 'further right'], [-1, 0, 'further left']]) {
        const b = grown({ left: mine.left + d * x, right: mine.right + d * x, top: mine.top + d * y, bottom: mine.bottom + d * y }, 12);
        if (b.left > 8 && b.right < 1912 && b.top > 8 && b.bottom < 955 && there.every((o) => none(meet(b, o))) && !others.some((l) => !none(meet(b, l.box)) && through(l, b))) return `; ${saidOf(unit)} would be free ${d} px ${where}`;
      }
      return '';
    };
    const clash = (a, b) => { const [p, q] = [a.dataset.id, b.dataset.id].sort(); note(`on ${p} ${q} ${[saidOf(a), saidOf(b)].sort()}`, t, `${saidOf(a)} and ${saidOf(b)} touch or lie on top of each other${a === b ? '' : way(b) || way(a)}`); };
    bars.forEach(({ unit, box }, i) => {
      if (box.top < 8 || box.left < 8 || box.right > 1912 || box.bottom > FLOOR) note(`out ${unit.dataset.id}`, t, `the brackets of ${saidOf(unit)} are cut off at the edge (x ${Math.round(box.left)} to ${Math.round(box.right)}, y ${Math.round(box.top)} to ${Math.round(box.bottom)}; stay between x 20 and 1900, y 20 and 950)`);
      const near = (b) => { const m = meet(box, b), w = m.right - m.left, h = m.bottom - m.top; return (w > 0 && h > -8) || (h > 0 && w > -3); };
      for (const p of list) if (p.unit !== unit && !p.quiet && p.boxes.some(near)) clash(unit, p.unit);
      for (const b of bars.slice(i + 1)) if (b.unit !== unit && near(b.box)) clash(unit, b.unit);
    });
    list.forEach((p, i) => {
      if (p.left < 16 || p.right > 1904 || p.top < 16) note(`out ${p.said}`, t, `${p.said} runs off the stage (x ${Math.round(p.left)} to ${Math.round(p.right)}, y ${Math.round(p.top)} to ${Math.round(p.bottom)})`);
      else if (p.bottom > FLOOR) note(`low ${p.said}`, t, `${p.said} stands where the captions are (its bottom is at y ${Math.round(p.bottom)}; keep above 960)`);
      if (p.size < SMALL && !p.quiet) note(`small ${p.said}`, t, `${p.said} is too small to read on a phone or iPad (${Math.round(p.size)} px; at least 34)`);
      for (const q of list.slice(i + 1)) {
        if (p.quiet && q.quiet) continue;
        // (a copy lying exactly on its original is about to go somewhere)
        const touch = (a, b) => { const m = meet(a, b); return m.right - m.left > 3 && m.bottom - m.top > -4 && !(a.s === b.s && Math.abs(a.left - b.left) + Math.abs(a.top - b.top) < 6); };
        if (p.boxes.some((a) => q.boxes.some((b) => touch(a, b)))) note(`on ${p.said} ${q.said}`, t, `${p.said} and ${q.said} touch or lie on top of each other${p.unit === q.unit ? '' : (!q.quiet && way(q.unit)) || (!p.quiet && way(p.unit)) || ''}`);
      }
      if (p.quiet) return; // the numbers along an axis: graphs run over them
      const cover = coverOf(p);
      if (cover) note(`under ${p.said}`, t, `${p.said} is hidden behind a shape that was made after it: make the words later, or the shape with behind: true`);
      // (a line may brush the edge of a word: its middle is what counts)
      const core = p.boxes.map((b) => { const h = (b.bottom - b.top) * 0.12; return { left: b.left + 3, right: b.right - 3, top: b.top + h, bottom: b.bottom - h }; });
      if (lines.some((l) => !none(meet(p, l.box)) && !p.g.contains(l.e) && core.some((b) => through(l, b)))) note(`line ${p.said}`, t, `a line runs through ${p.said}, at x ${Math.round((p.left + p.right) / 2)}, y ${Math.round((p.top + p.bottom) / 2)}${way(p.unit)}`);
    });
    // A matrix nobody can call by a name: nothing beside it in its row, and no short word over or under it.
    for (const x of lesson.things) {
      if (x.kind !== 'matrix' || x.label || x.bars || nameless.get(x.id) === false || t < x.b || t >= x.e) continue;
      const own = bars.filter((b) => b.unit.dataset.id === x.id).map((b) => b.box); if (!own.length) continue;
      const b = around(own), y = (b.top + b.bottom) / 2, beside = (o) => o.top < y + 20 && o.bottom > y - 20 && o.right > b.left - 130 && o.left < b.right + 130, over = (p) => p.words.join('').length < 25 && p.right > b.left && p.left < b.right && p.bottom > b.top - 90 && p.top < b.bottom + 90;
      if (!bars.some((o) => o.unit.dataset.id !== x.id)) continue; // the only one there needs no name to be told apart
      const named = list.some((p) => p.unit.dataset.id !== x.id && !p.quiet && (beside(p) || over(p))) || bars.some((o) => o.unit.dataset.id !== x.id && beside(o.box));
      nameless.set(x.id, named ? false : nameless.get(x.id) || { part, said: quote(x.said) });
    }
  }
  host.remove();
  const partAt = (t) => Math.max(0, lesson.parts.findLastIndex((p) => t >= p.t - 0.01)), graphs = lesson.things.filter((x) => x.kind === 'axes');
  for (const x of graphs) if (x.axes.w < SMALLEST || x.axes.h < SMALLEST) note(`graph ${x.id}`, x.b + 0.1, `a graph is only ${Math.round(x.axes.w)} by ${Math.round(x.axes.h)} px, a stamp on a phone: give it at least ${SMALLEST} each way, and choose ranges that go no further than the drawing (with equal: true a long range on one side makes the other thin)`);
  const remarks = [
    ...used.flatMap((boxes, part) => {
      if (!boxes.length) return [];
      const u = around(boxes), sides = [['x', Math.max(0, u.left), Math.min(1920, u.right), 1920], ['y', Math.max(0, u.top), Math.min(960, u.bottom), 960]];
      return sides.filter(([, from, to, all]) => to - from < all * ROOM).map(([axis, from, to]) => ({ part, what: `it never leaves ${axis} ${Math.round(from)} to ${Math.round(to)}: the rest of the stage stays black all the time. On a phone, bigger is clearer.` }));
    }),
    ...[...nameless.values()].filter(Boolean).map(({ part, said }) => ({ part, what: `the matrix ${said} stands beside others without a name: \`label: 'A'\` writes "A =" in front of it.` })),
    ...graphs.filter((x) => !x.axes.numbers && x.g?.some((g) => g.tip || g.cut)).map((x) => ({ part: partAt(x.b), what: 'the axes have no numbers: nobody can check where a point is. Leave `ticks` on, unless the graph is only a sketch.' })),
  ];
  return { problems: [...found.values()].sort((a, b) => a.t - b.t), remarks: remarks.filter((r, i) => remarks.findIndex((q) => q.part === r.part && q.what === r.what) === i) };
}

/** Moments side by side, each under what was being said. Returns how big the picture is. */
export function sheet(lesson, moments, across, width) {
  document.querySelector('.sheet')?.remove();
  const box = document.createElement('div');
  box.className = 'sheet'; if (!moments[0].label) box.style.padding = 0; box.style.width = `${moments[0].label ? width - 16 : width}px`; box.style.gridTemplateColumns = `repeat(${across}, minmax(0, 1fr))`;
  for (const { t, label } of moments) { const f = document.createElement('figure'), c = document.createElement('figcaption'); if (label) { c.textContent = label; f.append(c); } box.append(f); stageOf(svgOf(f), lesson).show(t); }
  document.body.append(box);
  const r = box.getBoundingClientRect();
  return { width: Math.ceil(r.width), height: Math.ceil(r.height) };
}
