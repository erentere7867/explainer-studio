// The layer over the lesson board, in board coordinates (1920×1080, scaled with the board):
//   - circle to ask: a loop drawn around something on the board (with the Pencil at any time, with a finger or the
//     mouse after "Circle to ask") selects what is inside it;
//   - the tutor's marks: circles, underlines, boxes, highlights, arrows, ticks, crosses and notes, drawn as hand-made
//     SVG paths that animate in as the tutor's words arrive;
//   - what is on the board, as text for the tutor (describe), and a small picture of a region (picture).
// The lesson page is same-origin, so its elements are read directly; their positions are already in board
// coordinates, because the page itself is 1920×1080 and only scaled from outside.
import { h } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const TUTOR = '#e08cff', GOOD = '#4fd6a6', BAD = '#ff7aa8', HIGHLIGHT = '#ffd166';

// ── geometry ───────────────────────────────────────────────────────────────────────────────────────────────────
export function bboxOf(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
/** A stroke that ends near where it started and encloses an area: a loop around something. */
export function isLoop(pts) {
  if (pts.length < 8) return false;
  const b = bboxOf(pts);
  const gap = Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]);
  return b.w > 50 && b.h > 30 && gap < Math.max(60, Math.hypot(b.w, b.h) * 0.28);
}
/** Point in polygon (even-odd rule). */
export function inside([x, y], poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// ── what is on the board ───────────────────────────────────────────────────────────────────────────────────────
/** Board ids are prefixed per board (p4_signed, p4_cyl-heat); the tutor sees them short (signed, cyl.heat). */
const shortId = (id) => id.replace(/^p\d+_/, '').replace('-', '.');
const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
function visible(el) {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  const view = el.ownerDocument.defaultView;
  for (let e = el; e; e = e.parentElement) {
    const cs = view.getComputedStyle(e);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return false;
    if (e.classList.contains('scene')) return true;
  }
  return true;
}
const texOf = (el) => el.querySelector('annotation[encoding="application/x-tex"]')?.textContent || '';
/** An element's text, with its formulas as $TeX$ (what the tutor can read and quote). */
function textOf(el) {
  const c = el.cloneNode(true);
  c.querySelectorAll('.box-t, p, li, td, th, .opt-l, h2, text').forEach((e) => e.append(' '));
  c.querySelectorAll('.katex').forEach((k) => k.replaceWith(`$${texOf(k)}$`));
  return c.textContent.replace(/\s+/g, ' ').trim();
}
const kindOf = (el) => (el.matches('.rev-wipe') ? 'equation' : el.matches('.rev-draw') ? 'drawing' : el.matches('.rev-mol') ? '3D model'
  : el.querySelector('.opts') ? 'options' : el.querySelector('table') ? 'table' : el.querySelector('h2') ? 'heading'
    : el.querySelector('.box') ? 'box' : el.querySelector('ul') ? 'list' : el.querySelector('.note') ? 'note' : 'text');

/** The visible things on a board: short id -> { el, kind, text, box, parent }. Blocks first, then their parts. */
export function boardTargets(scene) {
  const out = new Map();
  if (!scene) return out;
  for (const el of scene.querySelectorAll('.blk[id]')) {
    if (!visible(el)) continue;
    const kind = kindOf(el), id = shortId(el.id);
    out.set(id, { el, kind, box: rect(el), text: kind === 'equation' ? `$${texOf(el)}$` : kind === 'drawing' ? '' : textOf(el).slice(0, 220) });
    for (const sub of el.querySelectorAll('.seg[id], .opt[id], svg [id]')) {
      if (!visible(sub)) continue;
      const k = sub.matches('.seg') ? 'phrase' : sub.matches('.opt') ? 'option' : 'part';
      out.set(shortId(sub.id), { el: sub, kind: k, box: rect(sub), text: textOf(sub).slice(0, 120), parent: id });
    }
  }
  return out;
}

/** The screen as text for the tutor: where the student is, what is being said, and what is visible, with places. */
export function describe(targets, info) {
  const lines = [`SCREEN: board ${info.index + 1} of ${info.count}${info.building ? '+ (more being written)' : ''} "${info.title}", at ${info.time} of ${info.total}, ${info.playing ? 'playing' : 'paused'}`];
  if (info.said) lines.push(`Being said: "${info.said}"`);
  lines.push('On the board (id [kind] x,y w×h: content):');
  for (const [id, t] of targets) {
    if (t.kind === 'part' && !t.text) continue; // an unlabelled piece of a drawing tells the tutor nothing
    lines.push(`${t.parent ? '   ' : ''}- ${id} [${t.kind}] ${t.box.x},${t.box.y} ${t.box.w}×${t.box.h}${t.text ? `: ${t.text}` : ''}`);
  }
  return lines.join('\n');
}

/** What a loop encloses: the things whose middle, or three of whose corners, are inside it (a part only when its
 * block is not wholly inside too). */
export function enclosed(targets, poly) {
  const out = [];
  for (const [id, t] of targets) {
    const { x, y, w, h: hh } = t.box;
    const mid = [x + w / 2, y + hh / 2];
    const corners = [[x + 4, y + 4], [x + w - 4, y + 4], [x + 4, y + hh - 4], [x + w - 4, y + hh - 4]];
    if (inside(mid, poly) || corners.filter((p) => inside(p, poly)).length >= 3) out.push({ id, text: t.text, parent: t.parent });
  }
  const ids = new Set(out.map((x) => x.id));
  return out.filter((x) => !x.parent || !ids.has(x.parent));
}

// ── the tutor's marks ──────────────────────────────────────────────────────────────────────────────────────────
// Each shape returns SVG elements for a box { x, y, w, h } (point: true for bare coordinates); r() is a seeded jitter
// that gives the strokes a hand-drawn wobble. Strokes draw themselves in (pathLength 1, a dash animation).
const path = (pts) => `M${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' L')}`;
const stroke = (d, color, width, dur = 0.5, delay = 0) => {
  const el = svg('path', { d, stroke: color, 'stroke-width': width, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', pathLength: 1, class: 'draw' });
  el.style.animation = `mark-draw ${dur}s ${delay}s cubic-bezier(.3,.6,.3,1) forwards`;
  return el;
};
const SHAPES = {
  circle(b, r) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, rx = b.w / 2 + 18, ry = b.h / 2 + 16, start = -2.2 + r() * 0.3, pts = [];
    for (let a = 0; a <= Math.PI * 2.15; a += 0.08) { const k = 1 + (r() - 0.5) * 0.04; pts.push([cx + Math.cos(start + a) * rx * k, cy + Math.sin(start + a) * ry * k]); }
    return [stroke(path(pts), TUTOR, 5, 0.7)];
  },
  underline(b, r) {
    const pts = [];
    for (let x = b.x - 6; x <= b.x + b.w + 6; x += 14) pts.push([x, b.y + b.h + 8 + (r() - 0.5) * 3]);
    return [stroke(path(pts), TUTOR, 6, 0.45)];
  },
  box(b, r) {
    const p = 12, j = () => (r() - 0.5) * 5;
    return [stroke(path([[b.x - p + j(), b.y - p + j()], [b.x + b.w + p + j(), b.y - p + j()], [b.x + b.w + p + j(), b.y + b.h + p + j()],
      [b.x - p + j(), b.y + b.h + p + j()], [b.x - p + j(), b.y - p + 4]]), TUTOR, 5, 0.6)];
  },
  highlight(b) {
    const el = svg('rect', { x: b.x - 6, y: b.y - 4, width: b.w + 12, height: b.h + 8, rx: 6, fill: HIGHLIGHT, 'fill-opacity': 0.26, class: 'sweep' });
    el.style.transformOrigin = `${b.x}px ${b.y}px`;
    return [el];
  },
  tick(b) {
    const x = b.point ? b.x : b.x + b.w + 22, y = b.point ? b.y : b.y + b.h / 2;
    return [stroke(`M${x - 18},${y} L${x - 4},${y + 16} L${x + 24},${y - 22}`, GOOD, 8, 0.35)];
  },
  cross(b) {
    const x = b.point ? b.x : b.x + b.w + 24, y = b.point ? b.y : b.y + b.h / 2;
    return [stroke(`M${x - 18},${y - 18} L${x + 18},${y + 18}`, BAD, 8, 0.2), stroke(`M${x + 18},${y - 18} L${x - 18},${y + 18}`, BAD, 8, 0.2, 0.18)];
  },
};
/** An arrow between two boxes, from edge to edge, slightly curved, its head drawn after the shaft. */
function arrowMark(a, b) {
  const ca = [a.x + a.w / 2, a.y + a.h / 2], cb = [b.x + b.w / 2, b.y + b.h / 2];
  const edge = (c, o, bx) => {
    if (bx.point) return c;
    const dx = o[0] - c[0], dy = o[1] - c[1];
    const t = Math.min(bx.w / 2 / Math.max(1, Math.abs(dx)), bx.h / 2 / Math.max(1, Math.abs(dy))) + 0.04;
    return [c[0] + dx * t, c[1] + dy * t];
  };
  const p0 = edge(ca, cb, a), p1 = edge(cb, ca, b);
  const mx = (p0[0] + p1[0]) / 2 - (p1[1] - p0[1]) * 0.18, my = (p0[1] + p1[1]) / 2 + (p1[0] - p0[0]) * 0.18;
  const ang = Math.atan2(p1[1] - my, p1[0] - mx), hl = 26;
  const head = [ang - 0.45, ang + 0.45].map((t) => [p1[0] - hl * Math.cos(t), p1[1] - hl * Math.sin(t)]);
  return [stroke(`M${p0[0]},${p0[1]} Q${mx},${my} ${p1[0]},${p1[1]}`, TUTOR, 5, 0.55),
    stroke(`M${head[0][0]},${head[0][1]} L${p1[0]},${p1[1]} L${head[1][0]},${head[1][1]}`, TUTOR, 5, 0.2, 0.5)];
}

export function createBoard({ host, getFrame, onTap, onCircle, pictureUrl }) {
  const layer = svg('svg', { class: 'board-layer', viewBox: '0 0 1920 1080', preserveAspectRatio: 'xMidYMid meet' });
  const marksG = svg('g'), loopG = svg('g');
  layer.append(marksG, loopG);
  host.append(layer);
  let boardId = null, armed = false;

  const sceneEl = () => (boardId && getFrame()?.contentDocument?.getElementById(boardId)) || null;
  const targets = () => boardTargets(sceneEl());
  const toBoard = (e) => {
    const m = layer.getScreenCTM();
    const p = m ? new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()) : { x: 0, y: 0 };
    return [Math.round(p.x), Math.round(p.y)];
  };

  // ── circle to ask ───────────────────────────────────────────────────────────────────────────────────────────
  let loop = null, down = null;
  layer.addEventListener('pointerdown', (e) => {
    const draw = e.pointerType === 'pen' || armed;
    down = { x: e.clientX, y: e.clientY, t: Date.now() };
    if (!draw || !boardId) return;
    e.preventDefault();
    layer.setPointerCapture(e.pointerId);
    loop = { pts: [toBoard(e)], el: svg('path', { class: 'lasso' }) };
    loopG.replaceChildren(loop.el);
  });
  layer.addEventListener('pointermove', (e) => {
    if (!loop) return;
    // Safari may not coalesce Pencil events; where it does, every sample is used.
    const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const x of evs.length ? evs : [e]) loop.pts.push(toBoard(x));
    loop.el.setAttribute('d', path(loop.pts));
  });
  layer.addEventListener('pointerup', (e) => {
    const was = down, l = loop;
    down = null; loop = null;
    if (!l) {
      // A tap with a finger or the mouse: play or pause, as on the lesson page itself.
      if (was && Math.hypot(e.clientX - was.x, e.clientY - was.y) < 12 && Date.now() - was.t < 500) onTap?.();
      return;
    }
    l.el.classList.add('fade');
    setTimeout(() => l.el.remove(), 2500);
    armed = false;
    layer.classList.remove('armed');
    onCircle?.(isLoop(l.pts) ? enclosed(targets(), l.pts) : [], l.pts);
  });
  layer.addEventListener('pointercancel', () => { loop = null; down = null; loopG.replaceChildren(); });

  // ── marks ───────────────────────────────────────────────────────────────────────────────────────────────────
  /** Where a mark points: an id on the board, or board coordinates "x,y". */
  function resolve(ref, T) {
    const xy = /^\s*(\d{1,4})\s*,\s*(\d{1,4})\s*$/.exec(ref || '');
    if (xy) return { x: +xy[1], y: +xy[2], w: 0, h: 0, point: true };
    const t = T.get(String(ref).trim());
    return t ? rect(t.el) : null;
  }
  /** A short handwritten note, measured in place and put beside its target: right, else below, else above. */
  function note(at, body) {
    const size = 46, pad = 12, hh = size * 1.3;
    const t = svg('text', { class: 'note', fill: TUTOR, 'font-size': size });
    t.textContent = body;
    const bg = svg('rect', { rx: 12, fill: '#0d1322', 'fill-opacity': 0.72 });
    const g = svg('g');
    g.append(bg, t);
    marksG.append(g);
    const w = t.getComputedTextLength() + 2 * pad;
    const [x, y] = at.point ? [at.x, at.y] : at.x + at.w + 30 + w < 1900 ? [at.x + at.w + 30, at.y + Math.max(0, at.h / 2 - hh / 2)]
      : at.y + at.h + 20 + hh < 1060 ? [at.x, at.y + at.h + 20] : [at.x, Math.max(80, at.y - hh - 16)];
    const left = Math.min(x, 1910 - w);
    for (const [k, v] of Object.entries({ x: left, y: y + 2, width: w, height: hh })) bg.setAttribute(k, v);
    t.setAttribute('x', left + pad);
    t.setAttribute('y', y + size);
    return g;
  }
  /** Draws one checked tag from the tutor; returns false (drawing nothing) when its target is not on this board. */
  function mark(tag) {
    if (!boardId) return false;
    if (tag.name === 'clear') { clearMarks(); return true; }
    const T = targets();
    let g;
    if (tag.name === 'note') {
      const at = resolve(tag.attrs.at, T);
      if (!at || !tag.body) return false;
      g = note(at, tag.body);
      g.classList.add('note-in');
    } else {
      let els;
      if (tag.name === 'arrow') {
        const a = resolve(tag.attrs.from, T), b = resolve(tag.attrs.to, T);
        if (!a || !b) return false;
        els = arrowMark(a, b);
      } else {
        const b = resolve(tag.attrs.target ?? tag.attrs.at, T);
        if (!b || !SHAPES[tag.name]) return false;
        let seed = Math.floor(Math.random() * 2 ** 31) + 1;
        els = SHAPES[tag.name](b, () => ((seed = (seed * 16807) % 2147483647) / 2147483647));
      }
      g = svg('g');
      g.append(...els);
      marksG.append(g);
    }
    g.classList.add('mark');
    return true;
  }
  function clearMarks() {
    for (const g of marksG.children) g.classList.add('fade');
    setTimeout(() => marksG.querySelectorAll('.fade').forEach((g) => g.remove()), 400);
  }

  /** A small picture (JPEG, base64) of a region of the finished board with the loop drawn on it, at most `max` px. */
  async function picture(poly, max = 768) {
    const b = bboxOf(poly), pad = 60;
    let x = Math.max(0, b.x - pad), y = Math.max(0, b.y - pad);
    let w = Math.min(1920 - x, b.w + 2 * pad), hh = Math.min(1080 - y, b.h + 2 * pad);
    if (w < 480) { x = Math.max(0, Math.min(1440, x - (480 - w) / 2)); w = 480; }
    if (hh < 270) { y = Math.max(0, Math.min(810, y - (270 - hh) / 2)); hh = 270; }
    const s = Math.min(1, max / Math.max(w, hh));
    const c = h('canvas', { width: Math.round(w * s), height: Math.round(hh * s) });
    const g = c.getContext('2d');
    g.fillStyle = '#0d1322';
    g.fillRect(0, 0, c.width, c.height);
    const src = pictureUrl?.(boardId);
    if (src) {
      const img = await new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
      if (img) g.drawImage(img, x, y, w, hh, 0, 0, c.width, c.height);
    }
    g.setTransform(s, 0, 0, s, -x * s, -y * s);
    g.strokeStyle = TUTOR; g.lineWidth = 5; g.setLineDash([14, 10]);
    g.stroke(new Path2D(path(poly)));
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
  }

  return {
    layer,
    /** The board on screen changed: the tutor's marks belong to the board they were made on. */
    setBoard(id) { if (id !== boardId) { boardId = id; marksG.replaceChildren(); } },
    /** The next stroke with a finger or the mouse is a loop (the Pencil always draws one). */
    arm(on = true) { armed = on; layer.classList.toggle('armed', on); },
    describe: (info) => describe(targets(), info),
    mark, clearMarks, picture,
  };
}
