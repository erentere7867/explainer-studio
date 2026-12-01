// The layer over the lesson board (1920×1080 board coordinates, scaled with it): the student's ink (Apple Pencil
// first, with perfect-freehand), circle-to-ask, and the tutor's marks (circles, underlines, arrows, ticks, notes),
// drawn by hand-made SVG paths that animate in as the tutor's words arrive. It also reads what is on the board for
// the tutor (screen()), and makes a small picture of the board with the ink when a turn needs one (picture()).
import { getStroke } from '/node_modules/perfect-freehand/dist/esm/index.mjs';
import { h, icon } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
export const INK = ['#ffffff', '#ffd166', '#5ab8ff', '#ff7aa8', '#4fd6a6'];
const TUTOR = '#e08cff', GOOD = '#4fd6a6', BAD = '#ff7aa8';

/** perfect-freehand's outline as an SVG path. */
export function strokePath(s) {
  const hl = s.tool === 'hl';
  const outline = getStroke(s.pts, { size: s.w * (hl ? 1 : 2.2), thinning: hl ? 0 : 0.62, smoothing: 0.5, streamline: 0.45,
    simulatePressure: !s.pen && !hl, last: true });
  if (!outline.length) return '';
  const d = outline.reduce((acc, [x0, y0], i, a) => { const [x1, y1] = a[(i + 1) % a.length]; acc.push(x0.toFixed(1), y0.toFixed(1), ((x0 + x1) / 2).toFixed(1), ((y0 + y1) / 2).toFixed(1)); return acc; },
    ['M', ...outline[0].map((v) => v.toFixed(1)), 'Q']);
  return `${d.join(' ')} Z`;
}
export const bboxOf = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};
const pathLength = (pts) => pts.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
/** A stroke that ends near where it started and encloses something: a loop around a thing on the board. */
export function isLoop(pts) {
  if (pts.length < 8) return false;
  const b = bboxOf(pts), len = pathLength(pts), diag = Math.hypot(b.w, b.h);
  const gap = Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]);
  return len > 180 && b.w > 50 && b.h > 30 && gap < Math.max(60, diag * 0.28);
}
export function inside([x, y], poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
/** How a stroke looks, in a few words, for the tutor. */
export function shapeOf(s) {
  const b = bboxOf(s.pts);
  if (s.tool === 'hl') return 'highlight';
  if (isLoop(s.pts)) return 'loop';
  if (b.w < 18 && b.h < 18) return 'dot';
  const len = pathLength(s.pts), straight = Math.hypot(s.pts[0][0] - s.pts.at(-1)[0], s.pts[0][1] - s.pts.at(-1)[1]);
  if (straight > len * 0.85) return b.h < b.w * 0.25 ? 'line (underline?)' : b.w < b.h * 0.25 ? 'vertical line' : 'straight line';
  return 'writing';
}
const rnd = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

export function createBoard({ screen: host, getFrame, onTap, onLoop, onChange }) {
  const layer = svg('svg', { class: 'board-layer', viewBox: '0 0 1920 1080', preserveAspectRatio: 'xMidYMid meet' });
  const inkG = svg('g', { class: 'ink' }), marksG = svg('g', { class: 'marks' }), liveG = svg('g');
  layer.append(inkG, marksG, liveG);
  host.append(layer);

  let boardId = null; // the scene on screen (s0, s1, ...)
  let strokes = {}; // board id -> strokes
  let tool = 'pen', color = INK[0], drawMode = false, fingerDraw = false;
  const history = []; // undo: [board, strokes before]

  // ── coordinates ──────────────────────────────────────────────────────────────────────────────────────────
  const toBoard = (e) => {
    const m = layer.getScreenCTM();
    if (!m) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return [Math.round(p.x), Math.round(p.y)];
  };
  const doc = () => getFrame()?.contentDocument;
  const sceneEl = () => (boardId && doc()?.getElementById(boardId)) || null;

  // ── ink ──────────────────────────────────────────────────────────────────────────────────────────────────
  const list = () => (strokes[boardId] ||= []);
  const nextN = () => list().reduce((a, s) => Math.max(a, s.n), 0) + 1;
  function drawInk() {
    inkG.replaceChildren(...list().map((s) => svg('path', { d: strokePath(s), fill: s.color, 'fill-opacity': s.tool === 'hl' ? 0.32 : 0.95, 'data-n': s.n })));
  }
  let save = null;
  const changed = () => { clearTimeout(save); const b = boardId; save = setTimeout(() => onChange?.(b, strokes[b] || []), 700); };

  let cur = null, down = null;
  layer.addEventListener('pointerdown', (e) => {
    const pen = e.pointerType === 'pen';
    const draw = pen || drawMode || (fingerDraw && e.pointerType === 'touch');
    down = { x: e.clientX, y: e.clientY, t: Date.now(), draw };
    if (!draw || !boardId) return;
    e.preventDefault();
    layer.setPointerCapture(e.pointerId);
    const t = tool === 'lasso' ? 'lasso' : tool;
    cur = { tool: t, pen, color: t === 'hl' ? '#ffd166' : color, w: t === 'hl' ? 26 : 3.2, pts: [[...toBoard(e), pen ? e.pressure || 0.5 : 0.5]], el: svg('path', {}) };
    if (t === 'eraser') { erase(cur.pts[0]); return; }
    liveG.replaceChildren(cur.el);
  });
  layer.addEventListener('pointermove', (e) => {
    if (!cur) return;
    // Safari may not coalesce Pencil events; where it does, take every sample.
    const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const x of evs.length ? evs : [e]) cur.pts.push([...toBoard(x), cur.pen ? x.pressure || 0.5 : 0.5]);
    if (cur.tool === 'eraser') { erase(cur.pts.at(-1)); return; }
    if (cur.tool === 'lasso') cur.el.setAttribute('d', `M${cur.pts.map((p) => `${p[0]},${p[1]}`).join('L')}`), cur.el.setAttribute('class', 'lasso');
    else { cur.el.setAttribute('d', strokePath(cur)); cur.el.setAttribute('fill', cur.color); cur.el.setAttribute('fill-opacity', cur.tool === 'hl' ? 0.32 : 0.95); }
  });
  const finish = (e) => {
    const was = down;
    down = null;
    if (!cur) {
      // A tap with a finger or the mouse (not drawing): play or pause, as on the lesson page itself.
      if (was && !was.draw && Math.hypot(e.clientX - was.x, e.clientY - was.y) < 12 && Date.now() - was.t < 500) onTap?.();
      return;
    }
    const s = cur;
    cur = null;
    liveG.replaceChildren();
    if (s.tool === 'eraser') { changed(); return; }
    if (s.pts.length < 2 && s.tool !== 'pen') return;
    if (s.tool === 'lasso') { onLoop?.(s.pts, about(s.pts), null); setTool('pen'); return; }
    const stroke = { n: nextN(), tool: s.tool, color: s.color, w: s.w, pen: s.pen, t: Date.now(), pts: s.pts };
    history.push([boardId, list().slice()]);
    list().push(stroke);
    drawInk();
    changed();
    // A loop drawn around something: offer to ask about it.
    if (s.tool === 'pen' && isLoop(s.pts)) onLoop?.(s.pts, about(s.pts), stroke);
  };
  layer.addEventListener('pointerup', finish);
  layer.addEventListener('pointercancel', () => { cur = null; down = null; liveG.replaceChildren(); });
  function erase([x, y]) {
    const before = list().length;
    const keep = list().filter((s) => !s.pts.some((p) => Math.hypot(p[0] - x, p[1] - y) < 22));
    if (keep.length !== before) { history.push([boardId, list().slice()]); strokes[boardId] = keep; drawInk(); }
  }
  function setTool(t) { tool = t; layer.dataset.tool = t; }

  // ── what is on the board (for the tutor) ─────────────────────────────────────────────────────────────────
  const short = (id) => id.replace(/^p\d+_/, '').replace('-', '.');
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const cs = e.ownerDocument.defaultView.getComputedStyle(e); if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return false; if (e.classList.contains('scene')) break; }
    return true; };
  const texOf = (el) => el.querySelector('annotation[encoding="application/x-tex"]')?.textContent || '';
  const textOf = (el) => {
    const c = el.cloneNode(true);
    c.querySelectorAll('.box-t, p, li, td, th, .opt-l, h2').forEach((e) => e.append(' '));
    c.querySelectorAll('.katex').forEach((k) => k.replaceWith(`$${texOf(k)}$`));
    return c.textContent.replace(/\s+/g, ' ').trim();
  };
  const kindOf = (el) => (el.matches('.rev-wipe') ? 'equation' : el.matches('.rev-draw') ? 'drawing' : el.matches('.rev-mol') ? '3D molecule'
    : el.querySelector('.opts') ? 'options' : el.querySelector('table') ? 'table' : el.querySelector('h2') ? 'heading' : el.querySelector('.box') ? `box` : el.querySelector('ul') ? 'list' : el.querySelector('.note') ? 'note' : 'text');
  /** The visible things on the current board: id -> { el, kind, text, box }. */
  function targets() {
    const out = new Map(), scene = sceneEl();
    if (!scene) return out;
    for (const el of scene.querySelectorAll('.blk[id]')) {
      if (!visible(el)) continue;
      const kind = kindOf(el);
      out.set(short(el.id), { el, kind, text: kind === 'equation' ? `$${texOf(el)}$` : kind === 'drawing' ? '' : textOf(el).slice(0, 220), box: box(el) });
      for (const sub of el.querySelectorAll('.seg[id], .opt[id], svg [id]')) {
        if (!visible(sub)) continue;
        const k = sub.matches('.seg') ? 'phrase' : sub.matches('.opt') ? 'option' : 'part';
        out.set(short(sub.id), { el: sub, kind: k, text: textOf(sub).slice(0, 120), box: box(sub), parent: short(el.id) });
      }
    }
    return out;
  }
  /** The screen as text for the tutor: where, what is said, what is visible, the student's ink. */
  function describe(info) {
    const T = targets();
    const lines = [`SCREEN: board ${info.index + 1} of ${info.count}${info.building ? '+ (still being written)' : ''} "${info.title}", at ${info.time} of ${info.total}, ${info.playing ? 'playing' : 'paused'}`];
    if (info.said) lines.push(`Being said: "${info.said}"`);
    lines.push('On the board (id [kind] x,y w×h: content):');
    for (const [id, t] of T) {
      if (t.kind === 'part' && !t.text) continue;
      lines.push(`${t.parent ? '   ' : ''}- ${id} [${t.kind}] ${t.box.x},${t.box.y} ${t.box.w}×${t.box.h}${t.text ? `: ${t.text}` : ''}`);
    }
    const ink = list();
    if (ink.length) {
      lines.push('Student ink on this board:');
      for (const s of ink) {
        const b = bboxOf(s.pts);
        const over = [...T].filter(([, t]) => !t.parent && overlap(b, t.box) > 0.15).map(([id]) => id);
        lines.push(`- ink:${s.n} ${shapeOf(s)} ${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}×${Math.round(b.h)}${over.length ? ` over ${over.join(', ')}` : ''}`);
      }
    }
    return lines.join('\n');
  }
  const overlap = (a, b) => {
    const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), hh = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return (w * hh) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
  };
  /** What a loop encloses: the visible things whose middle (or most of whose corners) are inside it. */
  function about(poly) {
    const out = [];
    for (const [id, t] of targets()) {
      const { x, y, w, h: hh } = t.box;
      const pts = [[x + w / 2, y + hh / 2], [x + 4, y + 4], [x + w - 4, y + 4], [x + 4, y + hh - 4], [x + w - 4, y + hh - 4]];
      const n = pts.filter((p) => inside(p, poly)).length;
      if (inside(pts[0], poly) || n >= 3) out.push({ id, kind: t.kind, text: t.text, parent: t.parent });
    }
    // A thing inside a block that is wholly inside: keep only the block.
    const ids = new Set(out.map((x) => x.id));
    return out.filter((x) => !x.parent || !ids.has(x.parent));
  }

  /** A small picture (JPEG, base64) of a region of the board with the ink on it: the board check's picture of the
   * finished board, or the dark board where there is none yet. */
  async function picture(region, max = 768) {
    const pad = 60;
    let { x, y, w, h: hh } = region || { x: 0, y: 0, w: 1920, h: 1080 };
    x = Math.max(0, x - pad); y = Math.max(0, y - pad); w = Math.min(1920 - x, w + 2 * pad); hh = Math.min(1080 - y, hh + 2 * pad);
    if (w < 480) { x = Math.max(0, Math.min(1920 - 480, x - (480 - w) / 2)); w = 480; }
    if (hh < 270) { y = Math.max(0, Math.min(1080 - 270, y - (270 - hh) / 2)); hh = 270; }
    const s = Math.min(1, max / Math.max(w, hh));
    const c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(hh * s);
    const g = c.getContext('2d');
    g.fillStyle = '#0d1322'; g.fillRect(0, 0, c.width, c.height);
    const src = pictureUrl?.(boardId);
    if (src) {
      try {
        const img = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });
        g.drawImage(img, x, y, w, hh, 0, 0, c.width, c.height);
      } catch {}
    }
    g.setTransform(s, 0, 0, s, -x * s, -y * s);
    for (const st of list()) { g.globalAlpha = st.tool === 'hl' ? 0.32 : 0.95; g.fillStyle = st.color; g.fill(new Path2D(strokePath(st))); }
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
  }
  let pictureUrl = null;

  // ── the tutor's marks ────────────────────────────────────────────────────────────────────────────────────
  /** Where a mark points: an id on the board, a stroke of ink (ink:N) or board coordinates (x,y). */
  function resolve(ref) {
    if (!ref) return null;
    const xy = /^\s*(\d{1,4})\s*,\s*(\d{1,4})\s*$/.exec(ref);
    if (xy) return { x: +xy[1], y: +xy[2], w: 0, h: 0, point: true };
    const ink = /^ink:(\d+)$/.exec(ref.trim());
    if (ink) { const s = list().find((x) => x.n === +ink[1]); return s ? bboxOf(s.pts) : null; }
    const t = targets().get(ref.trim()) || targets().get(ref.trim().replace(/^p\d+_/, ''));
    return t ? box(t.el) : null;
  }
  const animate = (el, dur = 0.6, delay = 0) => {
    el.classList.add('draw');
    const len = el.getTotalLength?.() || 600;
    el.style.strokeDasharray = `${len} ${len}`;
    el.style.strokeDashoffset = len;
    el.style.animation = `mark-draw ${dur}s ${delay}s cubic-bezier(.3,.6,.3,1) forwards`;
    return el;
  };
  const roughPath = (pts) => `M${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' L')}`;
  const SHAPES = {
    circle(b, r) {
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2, rx = b.w / 2 + 18, ry = b.h / 2 + 16;
      const pts = [], start = -2.2 + r() * 0.3;
      for (let a = 0; a <= Math.PI * 2.15; a += 0.08) { const k = 1 + (r() - 0.5) * 0.04; pts.push([cx + Math.cos(start + a) * rx * k, cy + Math.sin(start + a) * ry * k]); }
      return [animate(svg('path', { d: roughPath(pts), stroke: TUTOR, 'stroke-width': 5, fill: 'none' }), 0.7)];
    },
    underline(b, r) {
      const y = b.y + b.h + 8, pts = [];
      for (let x = b.x - 6; x <= b.x + b.w + 6; x += 14) pts.push([x, y + (r() - 0.5) * 3 + (x - b.x) * 0.01]);
      return [animate(svg('path', { d: roughPath(pts), stroke: TUTOR, 'stroke-width': 6, fill: 'none' }), 0.45)];
    },
    box(b, r) {
      const p = 12, j = () => (r() - 0.5) * 5;
      const pts = [[b.x - p + j(), b.y - p + j()], [b.x + b.w + p + j(), b.y - p + j()], [b.x + b.w + p + j(), b.y + b.h + p + j()], [b.x - p + j(), b.y + b.h + p + j()], [b.x - p + j(), b.y - p + 4]];
      return [animate(svg('path', { d: roughPath(pts), stroke: TUTOR, 'stroke-width': 5, fill: 'none', 'stroke-linejoin': 'round' }), 0.6)];
    },
    highlight(b) {
      const el = svg('rect', { x: b.x - 6, y: b.y - 4, width: b.w + 12, height: b.h + 8, rx: 6, fill: '#ffd166', 'fill-opacity': 0.26, class: 'hl-sweep' });
      el.style.transformOrigin = `${b.x}px ${b.y}px`;
      return [el];
    },
    tick(b) {
      const x = b.point ? b.x : b.x + b.w + 22, y = b.point ? b.y : b.y + b.h / 2;
      return [animate(svg('path', { d: `M${x - 18},${y} L${x - 4},${y + 16} L${x + 24},${y - 22}`, stroke: GOOD, 'stroke-width': 8, fill: 'none', 'stroke-linejoin': 'round' }), 0.35)];
    },
    cross(b) {
      const x = b.point ? b.x : b.x + b.w + 24, y = b.point ? b.y : b.y + b.h / 2;
      return [animate(svg('path', { d: `M${x - 18},${y - 18} L${x + 18},${y + 18}`, stroke: BAD, 'stroke-width': 8, fill: 'none' }), 0.2),
        animate(svg('path', { d: `M${x + 18},${y - 18} L${x - 18},${y + 18}`, stroke: BAD, 'stroke-width': 8, fill: 'none' }), 0.2, 0.18)];
    },
  };
  // Where a note goes next to a box: to the right if there is room, else below, else above.
  function noteSpot(b, w, hh) {
    if (b.point) return [b.x, b.y];
    if (b.x + b.w + 30 + w < 1900) return [b.x + b.w + 30, b.y + Math.max(0, b.h / 2 - hh / 2)];
    if (b.y + b.h + 20 + hh < 1060) return [b.x, b.y + b.h + 20];
    return [b.x, Math.max(80, b.y - hh - 16)];
  }
  /** Draws one validated tag from the tutor. Returns false when its target is not on the board (nothing drawn). */
  function mark(tag) {
    if (!boardId) return false;
    if (tag.name === 'clear') { clearMarks(); return true; }
    const r = rnd(Math.floor(Math.random() * 1e6) + 1);
    let els = [];
    if (tag.name === 'arrow') {
      const a = resolve(tag.attrs.from), b = resolve(tag.attrs.to);
      if (!a || !b) return false;
      const ac = [a.x + a.w / 2, a.y + a.h / 2], bc = [b.x + b.w / 2, b.y + b.h / 2];
      // Start and end at the edges of the boxes, not their middles.
      const edge = (c, o, bx) => { if (bx.point) return c; const dx = o[0] - c[0], dy = o[1] - c[1]; const t = Math.min(bx.w / 2 / Math.max(1, Math.abs(dx)), bx.h / 2 / Math.max(1, Math.abs(dy))) + 0.04; return [c[0] + dx * t, c[1] + dy * t]; };
      const p0 = edge(ac, bc, a), p1 = edge(bc, ac, b);
      const mx = (p0[0] + p1[0]) / 2 - (p1[1] - p0[1]) * 0.18, my = (p0[1] + p1[1]) / 2 + (p1[0] - p0[0]) * 0.18;
      const ang = Math.atan2(p1[1] - my, p1[0] - mx), hl = 26;
      els = [animate(svg('path', { d: `M${p0[0]},${p0[1]} Q${mx},${my} ${p1[0]},${p1[1]}`, stroke: TUTOR, 'stroke-width': 5, fill: 'none' }), 0.55),
        animate(svg('path', { d: `M${p1[0] - hl * Math.cos(ang - 0.45)},${p1[1] - hl * Math.sin(ang - 0.45)} L${p1[0]},${p1[1]} L${p1[0] - hl * Math.cos(ang + 0.45)},${p1[1] - hl * Math.sin(ang + 0.45)}`,
          stroke: TUTOR, 'stroke-width': 5, fill: 'none', 'stroke-linejoin': 'round' }), 0.2, 0.5)];
    } else if (tag.name === 'note') {
      const b = resolve(tag.attrs.at);
      if (!b || !tag.body) return false;
      const size = 46, w = Math.min(900, tag.body.length * size * 0.5 + 24), hh = size * 1.3;
      const [x, y] = noteSpot(b, w, hh);
      const t = svg('text', { x: x + 12, y: y + size, class: 'note', fill: TUTOR, 'font-size': size });
      t.textContent = tag.body;
      els = [svg('rect', { x, y: y + 2, width: w, height: hh, rx: 12, fill: '#0d1322', 'fill-opacity': 0.72, class: 'note-bg' }), t];
    } else {
      const b = resolve(tag.attrs.target ?? tag.attrs.at);
      if (!b || !SHAPES[tag.name]) return false;
      els = SHAPES[tag.name](b, r);
    }
    const g = svg('g', { class: `mark mark-${tag.name}` });
    g.append(...els);
    marksG.append(g);
    return true;
  }
  function clearMarks() {
    for (const g of marksG.children) g.classList.add('fade');
    setTimeout(() => [...marksG.querySelectorAll('.fade')].forEach((g) => g.remove()), 400);
  }

  return {
    layer,
    /** The scene on screen changed: show its ink; the tutor's marks belong to the board they were made on. */
    setBoard(id) { if (id === boardId) return; boardId = id; drawInk(); marksG.replaceChildren(); liveG.replaceChildren(); },
    get board() { return boardId; },
    setStrokes(all) { strokes = all || {}; drawInk(); },
    setTool, get tool() { return tool; },
    setColor(c) { color = c; if (tool === 'eraser' || tool === 'lasso') setTool('pen'); },
    get color() { return color; },
    setDrawMode(on) { drawMode = on; layer.classList.toggle('drawing', on); },
    get drawMode() { return drawMode; },
    setFingerDraw(on) { fingerDraw = on; },
    undo() { const last = history.pop(); if (!last) return; strokes[last[0]] = last[1]; if (last[0] === boardId) drawInk(); changed(); },
    clearInk() { if (!list().length) return; history.push([boardId, list().slice()]); strokes[boardId] = []; drawInk(); changed(); },
    hasInk: () => list().length > 0,
    inkBox: () => (list().length ? bboxOf(list().flatMap((s) => s.pts)) : null),
    strokes: () => strokes,
    mark, clearMarks, screen: describe, about, targets, picture,
    setPictureUrl(f) { pictureUrl = f; },
    /** Paths for the study sheet. */
    inkPaths: (id) => (strokes[id] || []).map((s) => ({ d: strokePath(s), color: s.color, opacity: s.tool === 'hl' ? 0.32 : 0.95 })),
  };
}

/** The ink tools, under the board: draw on/off (the Pencil always draws), colours, highlighter, eraser, ask, undo. */
export function inkBar(board, { onCheck, onAsk }) {
  const bar = h('div', { class: 'inkbar', role: 'toolbar', 'aria-label': 'Writing tools' });
  const draw = () => {
    const tool = board.tool, mode = board.drawMode;
    bar.replaceChildren(
      h('button', { class: `icon-btn ${mode ? 'on' : ''}`, type: 'button', 'aria-pressed': String(mode), title: 'Write with a finger or the mouse (the Pencil always writes)',
        'aria-label': 'Write on the board', onclick: () => { board.setDrawMode(!mode); draw(); } }, icon('pen')),
      h('span', { class: 'sep' }),
      ...INK.slice(0, 4).map((c) => h('button', { class: `swatch ${board.color === c && tool === 'pen' ? 'on' : ''}`, type: 'button', 'aria-label': `Ink colour ${c}`, style: { '--c': c },
        onclick: () => { board.setColor(c); board.setTool('pen'); draw(); } })),
      h('button', { class: `icon-btn ${tool === 'hl' ? 'on' : ''}`, type: 'button', 'aria-label': 'Highlighter', title: 'Highlighter', onclick: () => { board.setTool(tool === 'hl' ? 'pen' : 'hl'); draw(); } }, icon('marker')),
      h('button', { class: `icon-btn ${tool === 'eraser' ? 'on' : ''}`, type: 'button', 'aria-label': 'Eraser', title: 'Eraser', onclick: () => { board.setTool(tool === 'eraser' ? 'pen' : 'eraser'); draw(); } }, icon('eraser')),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Undo', title: 'Undo', onclick: () => board.undo() }, icon('undo')),
      h('span', { class: 'sep' }),
      h('button', { class: `icon-btn ${tool === 'lasso' ? 'on' : ''}`, type: 'button', 'aria-label': 'Circle something to ask about it', title: 'Circle to ask',
        onclick: () => { board.setTool(tool === 'lasso' ? 'pen' : 'lasso'); if (board.tool === 'lasso') { board.setDrawMode(true); onAsk?.(); } draw(); } }, icon('lasso')),
      h('button', { class: 'btn soft sm check', type: 'button', onclick: onCheck }, icon('check'), 'Check my work'),
    );
  };
  draw();
  return { el: bar, redraw: draw };
}
