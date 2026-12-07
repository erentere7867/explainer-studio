// The layer over the lesson board, in board coordinates (1920×1080, scaled with the board):
//   - the student's ink: the Pencil always writes; a finger or the mouse writes when writing is on, and otherwise a
//     tap plays or pauses; pen, highlighter, eraser and undo; strokes are kept per board (onInk saves them);
//   - circle to ask: a loop written around something offers to ask about it; "Circle to ask" arms one loop that is
//     not kept as ink;
//   - the tutor's marks: circles, underlines, boxes, highlights, arrows, ticks, crosses and notes, drawn as hand-made
//     SVG paths that animate in as the tutor's words arrive;
//   - what is on the board, as text for the tutor (describe), and a small picture of a region (picture).
// The lesson page is same-origin, so its elements are read directly; their positions are already in board
// coordinates, because the page itself is 1920×1080 and only scaled from outside.
import { h, icon, popover } from './dom.js';
import { HIGHLIGHTER, INK, bboxOf, inside, isLoop, shapeOf, smoothPoints, strokeOpacity, strokePath, strokeRadius, touching } from './ink.js';
import { splitStroke, sweepTouchesPath } from './ink-erase.js';
import { getSetting, setSetting } from './store.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const TUTOR = '#e08cff', GOOD = '#4fd6a6', BAD = '#ff7aa8';

// ── what is on the board ───────────────────────────────────────────────────────────────────────────────────────
/** Board ids are prefixed per board (p4_signed, p4_cyl-heat; x2_0_ on an added board); the tutor sees them short
 * (signed, cyl.heat). */
const shortId = (id) => id.replace(/^(?:p\d+|x\d+_\d+)_/, '').replace('-', '.');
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
function boardTargets(scene) {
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

const overlap = (a, b) => {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), hh = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (w * hh) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
};
const fmtBox = (b) => `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}×${Math.round(b.h)}`;

/** The screen as text for the tutor: where the student is, what is said, what is visible, and their ink. */
function describe(targets, strokes, info) {
  const lines = [`SCREEN: board ${info.index + 1} of ${info.count}${info.building ? '+ (more being written)' : ''} "${info.title}", at ${info.time} of ${info.total}, ${info.playing ? 'playing' : 'paused'}`];
  if (info.said) lines.push(`Being said: "${info.said}"`);
  lines.push('On the board (id [kind] x,y w×h: content):');
  for (const [id, t] of targets) {
    if (t.kind === 'part' && !t.text) continue; // an unlabelled piece of a drawing tells the tutor nothing
    lines.push(`${t.parent ? '   ' : ''}- ${id} [${t.kind}] ${fmtBox(t.box)}${t.text ? `: ${t.text}` : ''}`);
  }
  if (strokes.length) {
    lines.push("The student's ink (id shape x,y w×h, over what):");
    for (const s of strokes) {
      const b = bboxOf(s.pts);
      const over = [...targets].filter(([, t]) => !t.parent && overlap(b, t.box) > 0.15).map(([id]) => id);
      lines.push(`- ink:${s.n} ${shapeOf(s)} ${fmtBox(b)}${over.length ? ` over ${over.join(', ')}` : ''}`);
    }
  }
  return lines.join('\n');
}

/** The boxes of what can actually be seen of an element: its lines of text (formulas included, glyph by glyph run)
 * and its pictures. A block's own box is no use here: blocks are as wide as their column, however short their text. */
function inkRects(el) {
  const doc = el.ownerDocument, view = doc.defaultView, out = [], shown = new Map();
  const seen = (e) => { // an element with text that has not been revealed yet does not count
    if (!shown.has(e)) {
      const cs = view.getComputedStyle(e);
      shown.set(e, cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) >= 0.05 && (e === el || !e.parentElement || seen(e.parentElement)));
    }
    return shown.get(e);
  };
  const walk = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (!t.textContent.trim() || !t.parentElement || t.parentElement.closest('annotation, .katex-mathml') || !seen(t.parentElement)) continue;
    range.selectNodeContents(t);
    for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) out.push(r);
  }
  for (const pic of el.querySelectorAll('img, canvas, svg:not(svg svg)')) {
    if (pic.closest('.katex') || !seen(pic)) continue;
    const r = pic.getBoundingClientRect();
    if (r.width > 1 && r.height > 1) out.push(r);
  }
  return out;
}

/** What a loop encloses. Each thing on the board scores the share of its visible content (by area) whose middle is
 * inside the loop: what is at least half inside is chosen; when nothing is, the blocks the loop touches at all (a
 * loop round one number in a sentence asks about that sentence). A part is left out when its block is chosen too. */
function enclosed(targets, poly) {
  const scored = [];
  for (const [id, t] of targets) {
    let all = 0, inn = 0;
    for (const r of inkRects(t.el)) {
      const a = r.width * r.height;
      all += a;
      if (inside([r.left + r.width / 2, r.top + r.height / 2], poly)) inn += a;
    }
    if (inn) scored.push({ id, text: t.text, parent: t.parent, share: inn / all });
  }
  let out = scored.filter((x) => x.share >= 0.5);
  if (!out.length) out = scored.filter((x) => !x.parent);
  const ids = new Set(out.map((x) => x.id));
  return out.filter((x) => !x.parent || !ids.has(x.parent)).map(({ id, text, parent }) => ({ id, text, parent }));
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
    const el = svg('rect', { x: b.x - 6, y: b.y - 4, width: b.w + 12, height: b.h + 8, rx: 6, fill: HIGHLIGHTER, 'fill-opacity': 0.26, class: 'sweep' });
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

/**
 * host: the board viewport; getFrame(): the lesson iframe; onTap(): a finger or mouse
 * tap that is not writing; onLoop(items, poly, kept): a loop around something (kept: it is ink the student wrote);
 * onInk(board, strokes): a board's ink changed (save it); pictureUrl(board): the finished board's picture, if any.
 */
export function createBoard({ host, getFrame, onTap, onPinch, onLoop, onInk, pictureUrl }) {
  const layer = svg('svg', { class: 'board-layer', viewBox: '0 0 1920 1080', preserveAspectRatio: 'xMidYMid meet' });
  const inkG = svg('g'), marksG = svg('g'), liveG = svg('g');
  layer.append(inkG, marksG, liveG);
  let boardId = null;
  let ink = {}; // board id -> strokes
  let tool = 'pen', color = getSetting('penColor') || INK[0], hlColor = getSetting('hlColor') || HIGHLIGHTER, writing = false, armed = false;
  let precise = getSetting('eraserMode') === 'precise';
  let pencilOnly = false;
  const undo = []; // [board id, its strokes before the change]
  const listeners = new Set(); // tool state, for the tool bar

  const sceneEl = () => (boardId && getFrame()?.contentDocument?.getElementById(boardId)) || null;
  let targetCache = null; // { boardId, scene, at, map }
  const invalidateTargets = () => { targetCache = null; };
  const targets = ({ fresh = false } = {}) => {
    const sc = sceneEl();
    const now = performance.now();
    if (!fresh && targetCache && targetCache.boardId === boardId && targetCache.scene === sc && now - targetCache.at < 300) {
      return targetCache.map;
    }
    const map = boardTargets(sc);
    targetCache = { boardId, scene: sc, at: now, map };
    return map;
  };
  const strokes = () => ink[boardId] || [];
  const toBoardWith = (e, inv) => {
    const p = inv ? new DOMPoint(e.clientX, e.clientY).matrixTransform(inv) : { x: 0, y: 0 };
    return [Math.round(p.x), Math.round(p.y)];
  };
  const toBoard = (e) => toBoardWith(e, cur?.invCtm || layer.getScreenCTM()?.inverse());
  const changed = () => listeners.forEach((f) => f());
  function drawInk(list = strokes()) {
    const paths = document.createDocumentFragment();
    for (const s of list) paths.append(svg('path', { d: strokePath(s), fill: s.color, 'fill-opacity': strokeOpacity(s) }));
    inkG.replaceChildren(paths);
  }
  const remember = () => { undo.push([boardId, strokes()]); if (undo.length > 50) undo.shift(); };
  function setStrokes(list) {
    remember();
    ink[boardId] = list;
    drawInk();
    onInk?.(boardId, list);
  }

  // ── pointer input ───────────────────────────────────────────────────────────────────────────────────────────
  // The Pencil always writes; a finger or the mouse writes only when writing is on (or a loop is armed), so a
  // finger can still play, pause and scrub.
  let cur = null, down = null;
  const fingers = new Map();
  let pinching = false;
  function pinch(start) {
    if (fingers.size !== 2) return;
    const [a, b] = fingers.values();
    onPinch((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2,
      Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), start || cur?.pen);
  }
  function endFinger(id) {
    if (!fingers.delete(id) || !pinching) return false;
    if (fingers.size === 0) pinching = false;
    else pinch(true);
    return true;
  }
  layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, e);
      if (fingers.size > 1) {
        pinching = true;
        down = null;
        if (cur && !cur.pen) discardStroke();
        pinch(true);
      }
      if (pinching) return;
    }
    const pen = e.pointerType === 'pen';
    if (cur && (cur.pen || !pen)) return;
    if (!boardId || !(pen || armed || (!pencilOnly && writing))) {
      if (!pen && e.isPrimary) down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() };
      return;
    }
    e.preventDefault();
    layer.setPointerCapture(e.pointerId);
    if (cur) discardStroke();
    down = null;
    const kind = armed ? 'loop' : tool;
    const invCtm = layer.getScreenCTM()?.inverse() || null;
    cur = { id: e.pointerId, kind, pen, invCtm, raf: 0, pts: [[...toBoardWith(e, invCtm), pen ? e.pressure || 0.5 : 0.5]], el: svg('path') };
    if (kind === 'eraser') {
      cur.erased = new Map();
      cur.precise = precise;
      if (precise) cur.geometry = new WeakMap();
      cur.radius = 22 * (getSetting('eraserSize') ?? 1);
      erase(0);
      return;
    }
    cur.width = kind === 'hl' ? 26 * (getSetting('hlSize') ?? 1) : 3.2 * (getSetting('penSize') ?? 1);
    if (kind === 'loop') cur.el.setAttribute('class', 'lasso');
    else {
      const s = asStroke(cur);
      cur.el.setAttribute('fill', s.color);
      cur.el.setAttribute('fill-opacity', strokeOpacity(s));
    }
    liveG.replaceChildren(cur.el);
  });
  const renderLiveStroke = (c) => {
    if (!c) return;
    if (c.kind === 'loop') c.el.setAttribute('d', path(c.pts));
    else c.el.setAttribute('d', strokePath(asStroke(c)));
  };
  layer.addEventListener('pointermove', (e) => {
    if (fingers.has(e.pointerId)) {
      fingers.set(e.pointerId, e);
      if (pinching) { pinch(false); return; }
    }
    if (cur?.id !== e.pointerId) return;
    // Safari may not coalesce Pencil events; where it does, every sample is used.
    const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    const start = cur.pts.length;
    const inv = cur.invCtm;
    for (const x of evs.length ? evs : [e]) cur.pts.push([...toBoardWith(x, inv), cur.pen ? x.pressure || 0.5 : 0.5]);
    if (cur.kind === 'eraser') erase(start);
    else if (!cur.raf) {
      const active = cur;
      active.raf = requestAnimationFrame(() => {
        active.raf = 0;
        if (cur === active) renderLiveStroke(active);
      });
    }
  });
  layer.addEventListener('pointerup', (e) => {
    if (endFinger(e.pointerId)) return;
    const c = cur;
    if (!c) {
      if (down?.id !== e.pointerId) return;
      const { x, y, t } = down;
      down = null;
      if (Math.hypot(e.clientX - x, e.clientY - y) < 12 && Date.now() - t < 500) onTap?.();
      return;
    }
    if (c.id !== e.pointerId) return;
    if (c.raf) { cancelAnimationFrame(c.raf); c.raf = 0; }
    if (c.precise) {
      const p = toBoardWith(e, c.invCtm), last = c.pts.at(-1);
      if (p[0] !== last[0] || p[1] !== last[1]) erase(c.pts.push(p) - 1);
    }
    cur = null;
    if (c.kind === 'eraser') { finishErase(c.erased); return; }
    if (c.kind === 'loop') {
      renderLiveStroke(c);
      c.el.classList.add('fade');
      setTimeout(() => c.el.remove(), 2500);
      armed = false;
      layer.classList.remove('armed');
      changed();
      // Asked for, so it need not close neatly: the loop is read as closed from its last point to its first.
      onLoop?.(c.pts.length > 4 ? enclosed(targets({ fresh: true }), c.pts) : [], c.pts, false);
      return;
    }
    liveG.replaceChildren();
    if (c.pts.length < 2) c.pts.push([c.pts[0][0] + 1, c.pts[0][1], c.pts[0][2]]); // a dot
    const s = { ...asStroke(c), n: strokes().reduce((a, x) => Math.max(a, x.n), 0) + 1 };
    setStrokes([...strokes(), s]);
    if (c.kind === 'pen' && isLoop(c.pts)) {
      const items = enclosed(targets({ fresh: true }), c.pts);
      if (items.length) onLoop?.(items, c.pts, true);
    }
  });
  function discardStroke() {
    if (cur?.raf) cancelAnimationFrame(cur.raf);
    if (cur?.kind === 'eraser') drawInk();
    cur = null;
    liveG.replaceChildren();
  }
  function cancel(e) {
    if (endFinger(e.pointerId)) return;
    if (down?.id === e.pointerId) down = null;
    if (cur?.id === e.pointerId) discardStroke();
  }
  layer.addEventListener('pointercancel', cancel);
  layer.addEventListener('lostpointercapture', cancel);
  const asStroke = (c) => ({ tool: c.kind === 'hl' ? 'hl' : 'pen', color: c.kind === 'hl' ? hlColor : color, w: c.width, pen: c.pen, pts: c.pts });
  function afterErase(erased, commit) {
    const list = strokes();
    let n = commit ? list.reduce((a, s) => Math.max(a, s.n), 0) : 0;
    return list.flatMap((s) => erased.get(s)?.map((pts, i) => ({ ...s, pts, n: commit && i ? ++n : s.n })) ?? [s]);
  }
  function erase(start) {
    const { erased, geometry, pts, radius, precise } = cur;
    let changed = false;
    if (precise) {
      for (const s of strokes()) {
        const pressure = s.pen && s.tool === 'pen';
        const r = radius + (pressure ? 0 : strokeRadius(s));
        const widthAt = pressure ? (p) => strokeRadius(s, p) : undefined;
        for (let i = start; i < pts.length; i++) {
          const parts = erased.get(s) ?? [s.pts];
          const to = pts[i], from = pts[i - 1] ?? to;
          const remaining = parts.flatMap((part) => {
            if (!pressure) return splitStroke(part, from, to, r) ?? [part];
            let shape = geometry.get(part);
            if (!shape) {
              const stroke = { ...s, pts: part };
              shape = { stroke, centerline: part.length > 1 ? smoothPoints(stroke) : part };
              geometry.set(part, shape);
            }
            const pieces = splitStroke(part, from, to, r, widthAt, shape.centerline);
            if (!pieces) return [part];
            shape.path ??= svg('path', { d: strokePath(shape.stroke) });
            return sweepTouchesPath(shape.path, from, to, radius) ? pieces : [part];
          });
          if (remaining.length !== parts.length || remaining.some((part, i) => part !== parts[i])) {
            erased.set(s, remaining);
            changed = true;
          }
        }
      }
    } else {
      for (const s of touching(strokes(), pts.at(-1), radius)) {
        if (!erased.has(s)) { erased.set(s, []); changed = true; }
      }
    }
    if (changed) drawInk(afterErase(erased, false));
  }
  function finishErase(erased) {
    if (strokes().some((s) => erased.has(s))) setStrokes(afterErase(erased, true));
  }

  // ── marks ───────────────────────────────────────────────────────────────────────────────────────────────────
  /** Where a mark points: an id on the board, a stroke of ink (ink:N), or board coordinates "x,y". */
  function resolve(ref, T) {
    const r = String(ref || '').trim();
    const xy = /^(\d{1,4})\s*,\s*(\d{1,4})$/.exec(r);
    if (xy) return { x: +xy[1], y: +xy[2], w: 0, h: 0, point: true };
    const n = /^ink:(\d+)$/.exec(r);
    if (n) { const s = strokes().find((x) => x.n === +n[1]); return s ? bboxOf(s.pts) : null; }
    const t = T.get(r);
    return t ? rect(t.el) : null;
  }
  /** A short handwritten note, measured in place and put beside its target: right, else below, else above. */
  function note(at, body) {
    const size = 46, pad = 12, hh = size * 1.3;
    const t = svg('text', { class: 'note', fill: TUTOR, 'font-size': size });
    t.textContent = body;
    const bg = svg('rect', { rx: 12, fill: '#0d1322', 'fill-opacity': 0.72 });
    const g = svg('g', { class: 'note-in' });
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

  /** A small picture (JPEG, base64, at most `max` px) of a region of the finished board, with the ink on it and an
   * optional loop. Without the board's picture (a lesson still being written) the ink is drawn on the dark board. */
  async function picture(region, loop = null, max = 768) {
    const pad = 60;
    let x = Math.max(0, region.x - pad), y = Math.max(0, region.y - pad);
    let w = Math.min(1920 - x, region.w + 2 * pad), hh = Math.min(1080 - y, region.h + 2 * pad);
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
    for (const st of strokes()) { g.globalAlpha = strokeOpacity(st); g.fillStyle = st.color; g.fill(new Path2D(strokePath(st))); }
    if (loop) { g.globalAlpha = 1; g.strokeStyle = TUTOR; g.lineWidth = 5; g.setLineDash([14, 10]); g.stroke(new Path2D(path(loop))); }
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
  }

  let offerAnchor;
  function positionOffer() {
    const el = host.querySelector('.loop-offer');
    if (!el) return;
    const matrix = layer.getScreenCTM();
    if (!matrix) return;
    const p = offerAnchor.matrixTransform(matrix), { left, top } = host.getBoundingClientRect();
    el.style.left = `${Math.max(0, Math.min(p.x - left, host.clientWidth - el.offsetWidth))}px`;
    el.style.top = `${Math.max(0, Math.min(p.y - top, host.clientHeight - el.offsetHeight))}px`;
  }
  /** "Ask about this" beside a loop the student wrote. */
  function offer(poly, onAsk) {
    host.querySelector('.loop-offer')?.remove();
    const b = bboxOf(poly);
    offerAnchor = new DOMPoint(b.x, b.y + b.h + 14);
    const el = h('button', { class: 'loop-offer btn primary sm', type: 'button',
      onclick: () => { el.remove(); onAsk(); } }, icon('tutor'), 'Ask about this');
    host.append(el);
    positionOffer();
    setTimeout(() => el.remove(), 6000);
  }

  return {
    layer,
    /** The board on screen changed: show its ink; the tutor's marks belong to the board they were made on. */
    setBoard(id) {
      if (id === boardId) return;
      if (cur?.kind === 'eraser') {
        finishErase(cur.erased);
        cur = null;
      }
      boardId = id;
      invalidateTargets();
      drawInk();
      marksG.replaceChildren();
      liveG.replaceChildren();
    },
    setInk(all) { ink = all || {}; drawInk(); },
    ink: () => ink,
    /** Tool state, for the tool bar. */
    get state() { return { tool, color, hlColor, writing, armed, precise }; },
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },
    setTool(t) { tool = t; if (armed) this.arm(false); changed(); },
    setColor(c) { color = c; setSetting('penColor', c); changed(); },
    setHlColor(c) { hlColor = c; setSetting('hlColor', c); changed(); },
    setPrecise(on) { precise = on; setSetting('eraserMode', on ? 'precise' : 'stroke'); changed(); },
    /** Board units to screen pixels, for previews of a tool's size. */
    scale: () => layer.getScreenCTM()?.a || 0.5,
    setWriting(on) { writing = on; layer.classList.toggle('writing', on); changed(); },
    setPencilOnly(on) { pencilOnly = on; },
    /** The next stroke is a loop to ask about, not ink. */
    arm(on = true) { armed = on; layer.classList.toggle('armed', on); changed(); },
    undo() {
      const i = undo.findLastIndex(([b]) => b === boardId);
      if (i < 0) return;
      const [[, before]] = undo.splice(i, 1);
      ink[boardId] = before;
      drawInk();
      onInk?.(boardId, before);
    },
    /** The box around this board's ink (for "check my work"), or null. */
    inkBox: () => (strokes().length ? bboxOf(strokes().flatMap((s) => s.pts)) : null),
    describe: (info) => describe(targets(), strokes(), info),
    mark, clearMarks, picture, offer, positionOffer,
  };
}

/** The writing tools, in place of the board strip while writing: pen, highlighter, eraser, undo, circle to ask, check,
 * done. A tool is chosen with one tap; a tap on the tool already chosen opens its options (colour, size, eraser mode). */
const PEN_COLOURS = ['#ffffff', '#ffd166', '#ff8a4c', '#ff7aa8', '#e08cff', '#5ab8ff', '#4fd6a6', '#a8b3c7', '#ff5f57'];
const HL_COLOURS = ['#ffd166', '#4fd6a6', '#5ab8ff', '#ff7aa8', '#ff8a4c'];
const NAMES = { '#ffffff': 'white', '#ffd166': 'yellow', '#ff8a4c': 'orange', '#ff7aa8': 'pink', '#e08cff': 'purple', '#5ab8ff': 'blue',
  '#4fd6a6': 'green', '#a8b3c7': 'grey', '#ff5f57': 'red' };

export function createInkBar(board, { onCheck, onDone, onCircle }) {
  let closeOptions = null, optionsFor = null;
  const tool = (key, label, ic) => {
    const b = h('button', { class: 'icon-btn tool', type: 'button', 'aria-label': label, 'aria-haspopup': 'dialog',
      onclick: () => {
        if (optionsFor === key) { closeOptions?.(); return; }
        if (board.state.tool === key && !board.state.armed) openOptions(key, b);
        else { closeOptions?.(); board.setTool(key); }
      } }, icon(ic), h('i', { class: 'tool-dot' }));
    return b;
  };
  const pen = tool('pen', 'Pen', 'pen'), hl = tool('hl', 'Highlighter', 'marker'), eraser = tool('eraser', 'Eraser', 'eraser');
  const circle = h('button', { class: 'btn quiet sm', type: 'button', 'aria-pressed': 'false', onclick: onCircle }, icon('lasso'), 'Circle to ask');
  const el = h('div', { class: 'inkbar', role: 'toolbar', 'aria-label': 'Writing tools' },
    pen, hl, eraser,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Undo', title: 'Undo', onclick: () => board.undo() }, icon('undo')),
    h('span', { class: 'sep' }),
    circle,
    h('button', { class: 'btn soft sm', type: 'button', onclick: onCheck }, icon('check'), 'Check my work'),
    h('button', { class: 'btn quiet sm', type: 'button', onclick: () => { closeOptions?.(); onDone(); } }, 'Done'));

  const draw = () => {
    const { tool: t, color, hlColor, precise, armed } = board.state;
    for (const [key, b, name] of [['pen', pen, 'Pen'], ['hl', hl, 'Highlighter'], ['eraser', eraser, 'Eraser']]) {
      const on = t === key && !armed;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? `${name}: tap again for its options` : name;
    }
    pen.style.setProperty('--c', color);
    hl.style.setProperty('--c', hlColor);
    eraser.replaceChildren(icon(precise ? 'eraserPrecise' : 'eraser'), h('i', { class: 'tool-dot' }));
    circle.classList.toggle('soft', armed);
    circle.classList.toggle('quiet', !armed);
    circle.setAttribute('aria-pressed', String(armed));
  };
  board.onChange(draw);
  draw();

  /** A row of colours and a well for any other colour. */
  function colours(list, current, set) {
    const row = h('div', { class: 'colours', role: 'radiogroup', 'aria-label': 'Colour' });
    const custom = h('input', { type: 'color', 'aria-label': 'Another colour', value: /^#[0-9a-f]{6}$/i.test(current) ? current : '#ffffff',
      oninput: (e) => { set(e.target.value); mark(e.target.value); } });
    const well = h('label', { class: 'swatch custom', title: 'Another colour' }, custom);
    const mark = (c) => {
      for (const b of row.querySelectorAll('button.swatch')) { const on = b.dataset.c === c; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
      const other = !list.includes(c);
      well.classList.toggle('on', other);
      well.style.setProperty('--c', other ? c : 'conic-gradient(#ff7aa8, #ffd166, #4fd6a6, #5ab8ff, #e08cff, #ff7aa8)');
    };
    row.append(...list.map((c) => h('button', { class: 'swatch', type: 'button', role: 'radio', 'data-c': c, 'aria-label': NAMES[c] || c, style: { '--c': c },
      onclick: () => { set(c); mark(c); } })), well);
    mark(current);
    return row;
  }
  /** A size slider with a preview at the board's real scale. */
  function size(key, { min, max, step }, preview) {
    const out = h('output', {});
    const pic = h('div', { class: 'size-preview', 'aria-hidden': 'true' });
    const show = (v) => { out.textContent = `${Math.round(v * 100)}%`; preview(pic, v); };
    const input = h('input', { type: 'range', min, max, step, value: getSetting(key) ?? 1, 'aria-label': 'Size',
      oninput: (e) => { setSetting(key, Number(e.target.value)); show(Number(e.target.value)); } });
    show(Number(input.value));
    return h('div', { class: 'size' }, h('div', { class: 'top' }, h('span', {}, 'Size'), out), pic, input);
  }
  const line = (colour, width, opacity = 1) => (pic) => {
    pic.innerHTML = '';
    const s = svg('svg', { viewBox: '0 0 220 40' });
    s.append(svg('path', { d: 'M12 26 C 50 6, 80 34, 112 20 S 176 8, 208 22', fill: 'none', stroke: colour(), 'stroke-width': Math.max(1, width), 'stroke-linecap': 'round', 'stroke-opacity': opacity }));
    pic.append(s);
  };

  function openOptions(key, anchor) {
    closeOptions?.();
    const st = board.state, k = board.scale();
    let body;
    if (key === 'pen') {
      let preview;
      body = [h('h3', {}, 'Pen'),
        colours(PEN_COLOURS, st.color, (c) => { board.setColor(c); preview(); }),
        size('penSize', { min: 0.5, max: 3, step: 0.25 }, (pic, v) => { preview = () => line(() => board.state.color, 3.2 * 2.2 * v * k)(pic); preview(); })];
    } else if (key === 'hl') {
      let preview;
      body = [h('h3', {}, 'Highlighter'),
        colours(HL_COLOURS, st.hlColor, (c) => { board.setHlColor(c); preview(); }),
        size('hlSize', { min: 0.5, max: 2, step: 0.25 }, (pic, v) => { preview = () => line(() => board.state.hlColor, 26 * v * k, 0.32)(pic); preview(); })];
    } else {
      const mode = h('div', { class: 'seg', role: 'group', 'aria-label': 'What the eraser takes' });
      const drawMode = () => mode.replaceChildren(...[[false, 'Whole stroke'], [true, 'Only what it touches']].map(([p, label]) =>
        h('button', { type: 'button', 'aria-pressed': String(board.state.precise === p), onclick: () => { board.setPrecise(p); drawMode(); } }, label)));
      drawMode();
      body = [h('h3', {}, 'Eraser'), mode,
        size('eraserSize', { min: 0.5, max: 3, step: 0.25 }, (pic, v) => {
          const r = Math.max(3, 22 * v * k);
          pic.innerHTML = '';
          pic.append(h('i', { class: 'eraser-dot', style: { width: `${2 * r}px`, height: `${2 * r}px` } }));
        })];
    }
    optionsFor = key;
    anchor.setAttribute('aria-expanded', 'true');
    const close = popover(anchor, body, { label: `${{ pen: 'Pen', hl: 'Highlighter', eraser: 'Eraser' }[key]} options`, onClose: () => {
      anchor.setAttribute('aria-expanded', 'false');
      if (closeOptions === close) { closeOptions = null; optionsFor = null; }
    } });
    closeOptions = close;
  }
  return el;
}
