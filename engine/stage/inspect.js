// Runs in the studio's page: finds what a student could not read, and lays moments of a lesson out as one picture.
import { stageOf } from './player.js';

const FLOOR = 965, SMALL = 33, ROOM = 0.6, svgOf = (host) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); host.append(s); return s; };
const quote = (s, n = 34) => { const t = s.replace(/\s+/g, ' ').trim(); return `"${t.length > n ? `${t.slice(0, n)}…` : t}"`; };
const around = (boxes) => ({ left: Math.min(...boxes.map((b) => b.left)), right: Math.max(...boxes.map((b) => b.right)), top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)) });
const meet = (a, b) => ({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });

const pen = document.createElement('canvas').getContext('2d');
/** Where the ink of a piece of writing is on the page: its box as the browser gives it has the height of the whole font. */
function inkOf(e) {
  const at = (k) => e.getAttribute(k), m = e.getScreenCTM(), x = Number(at('x')), y = Number(at('y'));
  pen.font = `${at('font-style') || ''} ${at('font-weight') || 400} ${at('font-size')}px ${at('font-family')}`;
  const i = pen.measureText(e.textContent), box = [x - i.actualBoundingBoxLeft, y - i.actualBoundingBoxAscent, x + i.actualBoundingBoxRight, y + i.actualBoundingBoxDescent];
  return { s: e.textContent, left: m.e + m.a * box[0], top: m.f + m.d * box[1], right: m.e + m.a * box[2], bottom: m.f + m.d * box[3] };
}

/** The problems of a lesson, each once, at the first moment it is seen: [{ t, what }]. Looked at when a sentence has brought all it brings.
 *  `roomy`: the parts that leave much of the stage empty from beginning to end: [{ part, across, from, to }]. */
export function inspect(lesson) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:1920px;height:1080px'; document.body.append(host);
  const svg = svgOf(host); svg.setAttribute('width', 1920); svg.setAttribute('height', 1080);
  const stage = stageOf(svg, lesson), found = new Map(), note = (key, t, what) => { if (!found.has(key)) found.set(key, { t, what }); };
  const used = lesson.parts.map(() => []); // the boxes of all that stands in a part
  for (const { rest: t, part } of lesson.says) {
    stage.show(t);
    for (const { el, thing } of stage.things()) { const r = el.getBoundingClientRect(); if (thing.role !== 'mark' && r.width) used[part].push(r); }
    // Words are looked at in the pieces they were written in: a formula, a label, an entry of a matrix.
    const pieces = new Map();
    for (const e of svg.querySelectorAll('text')) {
      let faint = 1; for (let n = e; n !== svg; n = n.parentNode) faint *= Number(n.getAttribute('opacity') ?? 1) * (n.getAttribute('visibility') === 'hidden' ? 0 : 1);
      if (faint < 0.3) continue;
      const g = e.parentNode.closest('[data-id]') || e, quiet = Boolean(e.closest('[data-quiet]')), k = Number(e.getAttribute('font-size')), scale = e.getScreenCTM().a, b = inkOf(e), p = pieces.get(g);
      if (!p) pieces.set(g, { g, quiet, ...b, words: [e.textContent], size: k * scale, boxes: [b] });
      else { Object.assign(p, around([p, b]), { size: Math.max(p.size, k * scale) }); p.words.push(e.textContent); p.boxes.push(b); }
    }
    const list = [...pieces.values()].map((p) => ({ ...p, said: quote(p.words.join(p.words.every((w) => [...w].length === 1) ? '' : ' ')), top0: p.g.dataset.id }));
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
      // A line through words: seen by touching the words at a few places and asking what else is there.
      const hit = new Map();
      for (const b of p.boxes.slice(0, 12)) for (const fy of [0.35, 0.65]) for (const fx of [0.2, 0.5, 0.8]) for (const e of document.elementsFromPoint(b.left + (b.right - b.left) * fx, b.top + (b.bottom - b.top) * fy)) {
        if (e.tagName !== 'path' || e.getAttribute('pointer-events') !== 'stroke' || e.getAttribute('stroke') === 'none' || p.g.contains(e)) continue;
        hit.set(e, (hit.get(e) || 0) + 1);
      }
      for (const [e, n] of hit) {
        const id = e.closest('[data-id]').dataset.id, thing = lesson.things.find((x) => JSON.stringify(x).includes(`"id":"${id}"`));
        if (n >= 2 && thing?.role !== 'mark' && Number(e.getAttribute('opacity') ?? 1) > 0.35) note(`line ${p.said}`, t, `a line runs through ${p.said}`);
      }
    });
  }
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
