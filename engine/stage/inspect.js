// Runs in the studio's page: finds what a student could not read, and lays moments of a lesson out as one picture.
import { stageOf } from './player.js';

const FLOOR = 965, SMALL = 33, ROOM = 0.6, SMALLEST = 400, svgOf = (host) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); host.append(s); return s; };
const quote = (s, n = 34) => { const t = s.replace(/\s+/g, ' ').trim(); return `"${t.length > n ? `${t.slice(0, n)}…` : t}"`; };
const around = (boxes) => ({ left: Math.min(...boxes.map((b) => b.left)), right: Math.max(...boxes.map((b) => b.right)), top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)) });
const meet = (a, b) => ({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });

const pen = document.createElement('canvas').getContext('2d');
/** Where the ink of a piece of writing is on the page: its box as the browser gives it has the height of the whole font. */
function inkOf(e) {
  const at = (k) => e.getAttribute(k), m = e.getScreenCTM(), x = Number(at('x')), y = Number(at('y'));
  pen.font = `${at('font-style') || ''} ${at('font-weight') || 400} ${at('font-size')}px ${at('font-family')}`;
  const i = pen.measureText(e.textContent), shift = at('text-anchor') === 'middle' ? i.width / 2 : 0, box = [x - shift - i.actualBoundingBoxLeft, y - i.actualBoundingBoxAscent, x - shift + i.actualBoundingBoxRight, y + i.actualBoundingBoxDescent];
  return { s: e.textContent, left: m.e + m.a * box[0], top: m.f + m.d * box[1], right: m.e + m.a * box[2], bottom: m.f + m.d * box[3] };
}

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
    const long = e.getTotalLength(), n = Math.ceil((long * Math.hypot(m.a, m.b)) / 8);
    known.set(key, Array.from({ length: n + 1 }, (_, i) => { const p = e.getPointAtLength((long * i) / (n || 1)); return [m.a * p.x + m.c * p.y + m.e, m.b * p.x + m.d * p.y + m.f]; }));
  }
  return known.get(key);
}
/** A filled shape that lies over the middle of these words. */
function coverOf({ g, boxes }) {
  const b = boxes[boxes.length >> 1], stack = document.elementsFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
  return stack.slice(0, Math.max(0, stack.findIndex((e) => g.contains(e)))).some((e) => e.tagName === 'path' && ![null, 'none'].includes(e.getAttribute('fill')) && seen(e, e.ownerSVGElement) > 0.6);
}
const idsOf = (n) => [n.id, ...[...(n.k || []), ...(n.g || [])].flatMap(idsOf)];

/** The problems of a lesson, each once, at the first moment it is seen: [{ t, what }]. Looked at when a sentence has brought all it brings.
 *  `roomy`: the parts that leave much of the stage empty from beginning to end: [{ part, across, from, to }]. */
export function inspect(lesson) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:1920px;height:1080px'; document.body.append(host);
  const svg = svgOf(host); svg.setAttribute('width', 1920); svg.setAttribute('height', 1080);
  const stage = stageOf(svg, lesson), found = new Map(), note = (key, t, what) => { if (!found.has(key)) found.set(key, { t, what }); };
  const used = lesson.parts.map(() => []); // the boxes of all that stands in a part
  const marks = new Set(lesson.things.filter((x) => x.role === 'mark').flatMap(idsOf)), traced = new Map();
  for (const { rest: t, part } of lesson.says) {
    stage.show(t);
    for (const { el, thing } of stage.things()) { const r = el.getBoundingClientRect(); if (thing.role !== 'mark' && r.width) used[part].push(r); }
    for (const e of svg.querySelectorAll('path')) { const r = e.getBoundingClientRect(); if ((r.right < 0 || r.left > 1920 || r.bottom < 0 || r.top > 1080) && (r.width || r.height) && seen(e, svg) > 0.05) note('away', t, `something is drawn outside the stage, at x ${Math.round(r.left)}, y ${Math.round(r.top)}, where nobody sees it (the functions of axes take numbers of the graph, not pixels)`); }
    // Words are looked at in the pieces they were written in: a formula, a label, an entry of a matrix.
    const pieces = new Map();
    for (const e of svg.querySelectorAll('text')) {
      if (seen(e, svg) < 0.3) continue;
      const g = e.parentNode.closest('[data-id]') || e, quiet = Boolean(e.closest('[data-quiet]')), k = Number(e.getAttribute('font-size')), scale = e.getScreenCTM().a, b = inkOf(e), p = pieces.get(g);
      if (!p) pieces.set(g, { g, quiet, ...b, words: [e.textContent], size: k * scale, boxes: [b] });
      else { Object.assign(p, around([p, b]), { size: Math.max(p.size, k * scale) }); p.words.push(e.textContent); p.boxes.push(b); }
    }
    const list = [...pieces.values()].map((p) => ({ ...p, said: quote(p.words.join(p.words.every((w) => [...w].length === 1) ? '' : ' ')), top0: p.g.dataset.id }));
    const lines = [...svg.querySelectorAll('path[stroke]:not([stroke="none"])')].filter((e) => !marks.has(e.closest('[data-id]').dataset.id) && seen(e, svg) * bright(e.getAttribute('stroke')) * Math.min(1, Number(e.getAttribute('stroke-width')) / 3) > 0.35).map((e) => ({ e, r: e.getBoundingClientRect() }));
    list.forEach((p, i) => {
      if (p.left < 16 || p.right > 1904 || p.top < 16) note(`out ${p.said}`, t, `${p.said} runs off the stage (x ${Math.round(p.left)} to ${Math.round(p.right)}, y ${Math.round(p.top)} to ${Math.round(p.bottom)})`);
      else if (p.bottom > FLOOR) note(`low ${p.said}`, t, `${p.said} stands where the captions are (its bottom is at y ${Math.round(p.bottom)}; keep above 960)`);
      if (p.size < SMALL && !p.quiet) note(`small ${p.said}`, t, `${p.said} is too small to read on a phone or iPad (${Math.round(p.size)} px; at least 34)`);
      for (const q of list.slice(i + 1)) {
        if (p.quiet && q.quiet) continue;
        // (a copy lying exactly on its original is about to go somewhere)
        const touch = (a, b) => { const m = meet(a, b); return m.right - m.left > 3 && m.bottom - m.top > -4 && !(a.s === b.s && Math.abs(a.left - b.left) + Math.abs(a.top - b.top) < 6); };
        if (p.boxes.some((a) => q.boxes.some((b) => touch(a, b)))) note(`on ${p.said} ${q.said}`, t, `${p.said} and ${q.said} touch or lie on top of each other`);
      }
      if (p.quiet) return; // the numbers along an axis: graphs run over them
      const cover = coverOf(p);
      if (cover) note(`under ${p.said}`, t, `${p.said} is hidden behind a shape that was made after it: make the words later, or the shape with behind: true`);
      // (a line may brush the edge of a word: its middle is what counts)
      const core = p.boxes.map((b) => { const h = (b.bottom - b.top) * 0.12; return { left: b.left + 3, right: b.right - 3, top: b.top + h, bottom: b.bottom - h }; });
      for (const { e, r } of lines) {
        const m = meet(p, r);
        if (m.left > m.right || m.top > m.bottom || p.g.contains(e)) continue;
        const at = trace(e, traced).find(([x, y]) => core.some((b) => x > b.left && x < b.right && y > b.top && y < b.bottom));
        if (at) note(`line ${p.said}`, t, `a line runs through ${p.said}, at x ${Math.round(at[0])}, y ${Math.round(at[1])}`);
      }
    });
  }
  for (const x of lesson.things) if (x.kind === 'axes' && x.axes && (x.axes.w < SMALLEST || x.axes.h < SMALLEST)) note(`graph ${x.id}`, x.b + 0.1, `a graph is only ${Math.round(x.axes.w)} by ${Math.round(x.axes.h)} px, a stamp on a phone: give it at least ${SMALLEST} each way, and choose ranges that go no further than the drawing (with equal: true a long range on one side makes the other thin)`);
  host.remove();
  const roomy = used.flatMap((boxes, part) => {
    if (!boxes.length) return [];
    const u = around(boxes), sides = [{ part, across: true, from: Math.max(0, u.left), to: Math.min(1920, u.right), all: 1920 }, { part, across: false, from: Math.max(0, u.top), to: Math.min(960, u.bottom), all: 960 }];
    return sides.filter((s) => s.to - s.from < s.all * ROOM).map(({ all, ...s }) => ({ ...s, from: Math.round(s.from), to: Math.round(s.to) }));
  });
  return { problems: [...found.values()], roomy };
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
