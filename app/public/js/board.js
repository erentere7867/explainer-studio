// What lies over a lesson's picture, in its own 1920×1080: the student's ink, the loop to ask about something, the tutor's marks
// and drawings, and what of the picture the tutor is told or shown.
import { h, icon, popover, svg } from './dom.js';
import { valueAt } from '/engine/stage/timeline.mjs';
import { drawing } from './drawing.js';
import { HIGHLIGHTER, INK, bboxOf, inside, isLoop, shapeOf, smoothPoints, strokeOpacity, strokePath, strokeRadius, touching } from './ink.js';
import { splitStroke, sweepTouchesPath } from './ink-erase.js';
import { getSetting, setSetting } from './store.js';

const TUTOR = '#e08cff', GOOD = '#4fd6a6', BAD = '#ff7aa8';
const fmtBox = (b) => `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}×${Math.round(b.h)}`;
const around = (boxes) => { const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y)); return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }; };
/** How strongly something shows: its own opacity and that of all it lies in. */
function shows(el, root) { let o = 1; for (let e = el; e && e !== root; e = e.parentNode) { if (e.getAttribute('visibility') === 'hidden') return 0; o *= Number(e.getAttribute('opacity') ?? 1); } return o; }

const overlap = (a, b) => (Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));

function describe(targets, strokes, info) {
  const lines = [`SCREEN: part ${info.part + 1} "${info.title}" at ${info.time} (id [kind] x,y w×h: content)`];
  for (const [id, t] of targets) if (t.text || t.kind !== 'shape') lines.push(`- ${id} [${t.kind}] ${fmtBox(t.box)}${t.text ? `: ${t.text}` : ''}`);
  if (strokes.length) {
    lines.push("The student's ink (id shape x,y w×h, over what):");
    for (const s of strokes) {
      const b = bboxOf(s.pts), over = [...targets].filter(([, t]) => overlap(b, t.box) > 0.15).map(([id]) => id);
      lines.push(`- ink:${s.n} ${shapeOf(s)} ${fmtBox(b)}${over.length ? ` over ${over.join(', ')}` : ''}`);
    }
  }
  return lines.join('\n');
}

const bare = (s) => s.replace(/[\s{}$_^*\\\u200b]/g, '');
/** Where words or a symbol stand on the stage ("Q_enc", "half the radius"), or null. A single letter has to stand alone. */
function wordsOn(targets, said) {
  const [, id, rest] = /^([\w.]+):(.+)$/.exec(said) || [], within = targets.get(id);
  let want = within ? rest : said;
  if (/\\[A-Za-z]/.test(want) && window.katex) { const el = h('span'); window.katex.render(want.replace(/^\$+|\$+$/g, ''), el, { throwOnError: false, output: 'html' }); want = el.textContent; }
  const query = bare(want);
  if (!query) return null;
  for (const t of within ? [within] : targets.values()) {
    const chars = t.words.flatMap((w) => [...bare(w.s)].map((c) => [c, w])), flat = chars.map((c) => c[0]).join(''), letter = (c) => c && /\p{L}/u.test(c[0]);
    for (let at = flat.indexOf(query); at >= 0; at = flat.indexOf(query, at + 1)) {
      const hit = chars.slice(at, at + query.length), first = hit[0], last = hit.at(-1), before = chars[at - 1], after = chars[at + query.length];
      if (query.length < 3 && ((letter(first) && letter(before) && before[1] === first[1]) || (letter(last) && letter(after) && after[1] === last[1]))) continue; // "E" is the symbol, not a letter of "Enclosed"
      return around([...new Set(hit.map((c) => c[1].box))]);
    }
  }
  return null;
}

/** What a loop holds: each thing at least half inside it, or, of a big thing, the words of it that are. */
function enclosed(targets, poly) {
  const mid = (b) => [b.x + b.w / 2, b.y + b.h / 2], out = [];
  for (const [id, t] of targets) {
    if (!t.words.length) { if (inside(mid(t.box), poly)) out.push({ id, text: t.text }); continue; }
    const inn = t.words.filter((w) => inside(mid(w.box), poly));
    if (inn.length) out.push({ id, text: inn.length > t.words.length / 2 ? t.text : inn.map((w) => w.s).join(t.kind === 'text' ? ' ' : ''), share: inn.length / t.words.length });
  }
  return out.some((x) => x.share >= 0.5 || x.share === undefined) ? out.filter((x) => x.share >= 0.5 || x.share === undefined) : out;
}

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
    return [stroke(path([[b.x - p + j(), b.y - p + j()], [b.x + b.w + p + j(), b.y - p + j()], [b.x + b.w + p + j(), b.y + b.h + p + j()], [b.x - p + j(), b.y + b.h + p + j()], [b.x - p + j(), b.y - p + 4]]), TUTOR, 5, 0.6)];
  },
  highlight(b) {
    const el = svg('rect', { x: b.x - 6, y: b.y - 4, width: b.w + 12, height: b.h + 8, rx: 6, fill: HIGHLIGHTER, 'fill-opacity': 0.26, class: 'sweep' });
    el.style.transformOrigin = `${b.x}px ${b.y}px`;
    return [el];
  },
  tick(b) { const x = b.point ? b.x : b.x + b.w + 22, y = b.point ? b.y : b.y + b.h / 2; return [stroke(`M${x - 18},${y} L${x - 4},${y + 16} L${x + 24},${y - 22}`, GOOD, 8, 0.35)]; },
  cross(b) { const x = b.point ? b.x : b.x + b.w + 24, y = b.point ? b.y : b.y + b.h / 2; return [stroke(`M${x - 18},${y - 18} L${x + 18},${y + 18}`, BAD, 8, 0.2), stroke(`M${x + 18},${y - 18} L${x - 18},${y + 18}`, BAD, 8, 0.2, 0.18)]; },
};

function arrowMark(a, b) {
  const ca = [a.x + a.w / 2, a.y + a.h / 2], cb = [b.x + b.w / 2, b.y + b.h / 2];
  const edge = (c, o, bx) => {
    if (bx.point) return c;
    const dx = o[0] - c[0], dy = o[1] - c[1], t = Math.min(bx.w / 2 / Math.max(1, Math.abs(dx)), bx.h / 2 / Math.max(1, Math.abs(dy))) + 0.04;
    return [c[0] + dx * t, c[1] + dy * t];
  };
  const p0 = edge(ca, cb, a), p1 = edge(cb, ca, b), mx = (p0[0] + p1[0]) / 2 - (p1[1] - p0[1]) * 0.18, my = (p0[1] + p1[1]) / 2 + (p1[0] - p0[0]) * 0.18;
  const ang = Math.atan2(p1[1] - my, p1[0] - mx), head = [ang - 0.45, ang + 0.45].map((t) => [p1[0] - 26 * Math.cos(t), p1[1] - 26 * Math.sin(t)]);
  return [stroke(`M${p0[0]},${p0[1]} Q${mx},${my} ${p1[0]},${p1[1]}`, TUTOR, 5, 0.55), stroke(`M${head[0][0]},${head[0][1]} L${p1[0]},${p1[1]} L${head[1][0]},${head[1][1]}`, TUTOR, 5, 0.2, 0.5)];
}

/** `stage()`: the lesson's picture (engine/stage/player.js). `onTurn`: a finger turns something in space. */
export function createBoard({ host, stage, onTap, onPinch, onTurn, onLoop, onInk }) {
  const layer = svg('svg', { class: 'board-layer', viewBox: '0 0 1920 1080', preserveAspectRatio: 'xMidYMid meet' });
  const inkG = svg('g'), marksG = svg('g'), liveG = svg('g');
  layer.append(inkG, marksG, liveG);
  let boardId = null, ink = {}, tool = 'pen', color = getSetting('penColor') || INK[0], hlColor = getSetting('hlColor') || HIGHLIGHTER;
  let writing = false, armed = false, precise = getSetting('eraserMode') === 'precise', pencilOnly = false;
  const undo = [], listeners = new Set(), fingers = new Map(), preHydrate = new Map();
  let cur = null, down = null, pinching = false, offerAnchor, hydrated = false;

  /** A place of the page in the picture's own 1920×1080. */
  function boxOn(el) {
    const r = el.getBoundingClientRect(), inv = layer.getScreenCTM().inverse(), a = new DOMPoint(r.left, r.top).matrixTransform(inv), b = new DOMPoint(r.right, r.bottom).matrixTransform(inv);
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  }
  /** What stands on the stage now: id → { el, kind, text, box, words: [{ s, box }] }. */
  function targets() {
    const s = stage?.();
    if (typeof s?.targets === 'function') return s.targets();
    const out = new Map(), t = s?.t ?? 0;
    for (const { thing, el } of s?.things() || []) {
      if (thing.role === 'mark' || shows(el, s.svg) < 0.15) continue;
      const words = [...(el.tagName === 'text' ? [el] : el.querySelectorAll('text'))].filter((x) => shows(x, s.svg) >= 0.15).map((x) => ({ s: x.textContent, box: boxOn(x) })), box = words.length && ['text', 'math'].includes(thing.kind) ? around(words.map((w) => w.box)) : boxOn(el);
      if (box.w < 1 && box.h < 1) continue;
      out.set(thing.id, { el, kind: thing.kind, text: valueAt(thing.said || '', thing.tr?.said || [], t).replace(/\s+/g, ' ').slice(0, 220), box, words });
    }
    return out;
  }
  const strokes = () => ink[boardId] || [];
  const toBoardWith = (e, inv) => { const p = inv ? new DOMPoint(e.clientX, e.clientY).matrixTransform(inv) : { x: 0, y: 0 }; return [Math.round(p.x), Math.round(p.y)]; };
  const changed = () => listeners.forEach((f) => f());
  const asStroke = (c) => ({ tool: c.kind === 'hl' ? 'hl' : 'pen', color: c.kind === 'hl' ? hlColor : color, w: c.width, pen: c.pen, pts: c.pts });

  // A stroke's points are never changed once it is on the board: an edit makes a new array, so its drawn path stays true.
  // Kept for the part on screen only: a path takes about 10 KB.
  let drawnInk = new WeakMap();
  function pathOf(s) {
    if (!drawnInk.has(s.pts)) drawnInk.set(s.pts, svg('path', { d: strokePath(s), fill: s.color, 'fill-opacity': strokeOpacity(s) }));
    return drawnInk.get(s.pts);
  }
  function drawInk(list = strokes()) {
    const paths = list.map(pathOf), keep = new Set(paths);
    for (const el of [...inkG.children]) if (!keep.has(el)) el.remove();
    let at = inkG.firstChild;
    for (const el of paths) if (el === at) at = at.nextSibling; else inkG.insertBefore(el, at);
  }
  function setStrokes(list) {
    undo.push([boardId, strokes()]);
    if (undo.length > 50) undo.shift();
    if (!hydrated && boardId != null) preHydrate.set(boardId, list);
    ink[boardId] = list;
    drawInk();
    onInk?.(boardId, list);
  }

  function pinch(start) {
    if (fingers.size !== 2) return;
    const [a, b] = fingers.values();
    onPinch((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), start || cur?.pen);
  }
  function endFinger(id) { if (!fingers.delete(id) || !pinching) return false; if (!fingers.size) pinching = false; else pinch(true); return true; }
  function discardStroke() { if (cur?.raf) cancelAnimationFrame(cur.raf); if (cur?.kind === 'eraser') drawInk(); cur = null; liveG.replaceChildren(); }
  const renderLive = (c) => c && c.el.setAttribute('d', c.kind === 'loop' ? path(c.pts) : strokePath(asStroke(c)));

  /** Something in space under this point: a finger turns it. */
  const spaceAt = (e) => { const p = toBoardWith(e, layer.getScreenCTM()?.inverse()); return [...targets().values()].find((t) => t.kind === 'space' && p[0] > t.box.x && p[0] < t.box.x + t.box.w && p[1] > t.box.y && p[1] < t.box.y + t.box.h)?.el; };

  layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, e);
      if (fingers.size > 1) { pinching = true; down = null; if (cur && !cur.pen) discardStroke(); pinch(true); }
      if (pinching) return;
    }
    const pen = e.pointerType === 'pen';
    if (cur && (cur.pen || !pen)) return;
    if (boardId == null || !(pen || armed || (!pencilOnly && writing))) {
      if (!pen && e.isPrimary) { down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), space: spaceAt(e) }; if (down.space) layer.setPointerCapture(e.pointerId); }
      return;
    }
    e.preventDefault();
    layer.setPointerCapture(e.pointerId);
    if (cur) discardStroke();
    down = null;
    const kind = armed ? 'loop' : tool, invCtm = layer.getScreenCTM()?.inverse() || null;
    cur = { id: e.pointerId, kind, pen, invCtm, raf: 0, pts: [[...toBoardWith(e, invCtm), pen ? e.pressure || 0.5 : 0.5]], el: svg('path') };
    if (kind === 'eraser') {
      Object.assign(cur, { erased: new Map(), precise, geometry: precise ? new WeakMap() : null, radius: 22 * (getSetting('eraserSize') ?? 1) });
      return erase(0);
    }
    cur.width = kind === 'hl' ? 26 * (getSetting('hlSize') ?? 1) : 3.2 * (getSetting('penSize') ?? 1);
    if (kind === 'loop') cur.el.setAttribute('class', 'lasso');
    else { const s = asStroke(cur); cur.el.setAttribute('fill', s.color); cur.el.setAttribute('fill-opacity', strokeOpacity(s)); }
    liveG.replaceChildren(cur.el);
  });

  layer.addEventListener('pointermove', (e) => {
    if (fingers.has(e.pointerId)) { fingers.set(e.pointerId, e); if (pinching) return pinch(false); }
    if (down?.id === e.pointerId && down.space) {
      if (!down.turning && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 10) return;
      if (!down.turning) onTurn?.();
      stage().turn(down.space, down.turning ? (down.lx - e.clientX) * 0.4 : 0, down.turning ? (e.clientY - down.ly) * 0.4 : 0);
      return void Object.assign(down, { turning: true, lx: e.clientX, ly: e.clientY });
    }
    if (cur?.id !== e.pointerId) return;
    const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [], start = cur.pts.length;
    for (const x of evs.length ? evs : [e]) cur.pts.push([...toBoardWith(x, cur.invCtm), cur.pen ? x.pressure || 0.5 : 0.5]);
    if (cur.kind === 'eraser') erase(start);
    else if (!cur.raf) { const active = cur; active.raf = requestAnimationFrame(() => { active.raf = 0; if (cur === active) renderLive(active); }); }
  });

  layer.addEventListener('pointerup', (e) => {
    if (endFinger(e.pointerId)) return;
    const c = cur;
    if (!c) {
      if (down?.id !== e.pointerId) return;
      const { x, y, t, turning } = down; down = null;
      if (!turning && Math.hypot(e.clientX - x, e.clientY - y) < 12 && Date.now() - t < 500) onTap?.();
      return;
    }
    if (c.id !== e.pointerId) return;
    if (c.raf) { cancelAnimationFrame(c.raf); c.raf = 0; }
    if (c.precise) {
      const p = toBoardWith(e, c.invCtm), last = c.pts.at(-1);
      if (p[0] !== last[0] || p[1] !== last[1]) erase(c.pts.push(p) - 1);
    }
    cur = null;
    if (c.kind === 'eraser') return finishErase(c.erased);
    if (c.kind === 'loop') {
      renderLive(c); c.el.classList.add('fade'); setTimeout(() => c.el.remove(), 2500);
      armed = false; layer.classList.remove('armed'); changed();
      return onLoop?.(c.pts.length > 4 ? enclosed(targets(), c.pts) : [], c.pts, false);
    }
    liveG.replaceChildren();
    if (c.pts.length < 2) c.pts.push([c.pts[0][0] + 1, c.pts[0][1], c.pts[0][2]]);
    setStrokes([...strokes(), { ...asStroke(c), n: strokes().reduce((a, x) => Math.max(a, x.n), 0) + 1 }]);
    if (c.kind === 'pen' && isLoop(c.pts)) {
      const items = enclosed(targets(), c.pts);
      if (items.length) onLoop?.(items, c.pts, true);
    }
  });

  const cancel = (e) => { if (endFinger(e.pointerId)) return; if (down?.id === e.pointerId) down = null; if (cur?.id === e.pointerId) discardStroke(); };
  layer.addEventListener('pointercancel', cancel);
  layer.addEventListener('lostpointercapture', cancel);

  function afterErase(erased, commit) {
    const list = strokes();
    let n = commit ? list.reduce((a, s) => Math.max(a, s.n), 0) : 0;
    return list.flatMap((s) => erased.get(s)?.map((pts, i) => ({ ...s, pts, n: commit && i ? ++n : s.n })) ?? [s]);
  }
  function erase(start) {
    const { erased, geometry, pts, radius, precise: isPrecise } = cur;
    let dirty = false;
    if (isPrecise) {
      for (const s of strokes()) {
        const pressure = s.pen && s.tool === 'pen', r = radius + (pressure ? 0 : strokeRadius(s)), widthAt = pressure ? (p) => strokeRadius(s, p) : undefined;
        for (let i = start; i < pts.length; i++) {
          const parts = erased.get(s) ?? [s.pts], to = pts[i], from = pts[i - 1] ?? to;
          const remaining = parts.flatMap((part) => {
            if (!pressure) return splitStroke(part, from, to, r) ?? [part];
            let shape = geometry.get(part);
            if (!shape) { const st = { ...s, pts: part }; shape = { stroke: st, centerline: part.length > 1 ? smoothPoints(st) : part }; geometry.set(part, shape); }
            const pieces = splitStroke(part, from, to, r, widthAt, shape.centerline);
            if (!pieces) return [part];
            shape.path ??= svg('path', { d: strokePath(shape.stroke) });
            return sweepTouchesPath(shape.path, from, to, radius) ? pieces : [part];
          });
          if (remaining.length !== parts.length || remaining.some((p, k) => p !== parts[k])) { erased.set(s, remaining); dirty = true; }
        }
      }
    } else for (const s of touching(strokes(), pts.at(-1), radius)) if (!erased.has(s)) { erased.set(s, []); dirty = true; }
    if (dirty) drawInk(afterErase(erased, false));
  }
  const finishErase = (erased) => { if (strokes().some((s) => erased.has(s))) setStrokes(afterErase(erased, true)); };

  function resolve(ref, T) {
    const r = String(ref || '').trim(), xy = /^(\d{1,4})\s*,\s*(\d{1,4})$/.exec(r);
    if (xy) return { x: +xy[1], y: +xy[2], w: 0, h: 0, point: true };
    const n = /^ink:(\d+)$/.exec(r);
    if (n) { const s = strokes().find((x) => x.n === +n[1]); return s ? bboxOf(s.pts) : null; }
    const part = drawn && [...drawn.el.querySelectorAll('[data-part]')].find((g) => r === g.dataset.part);
    if (part) return boxOn(part);
    const t = !drawn && T.get(r);
    return t ? t.box : wordsOn(T, r);
  }

  /** The tutor's drawing: where the stage has room, else over a side of it. */
  let drawn = null;
  function draw({ panels }) {
    const T = [...targets().values()], right = Math.max(0, ...T.map((t) => t.box.x + t.box.w)), low = Math.max(110, ...T.map((t) => t.box.y + t.box.h));
    const area = right < 1080 ? { x: Math.max(1000, right + 40), y: 90, w: 1890 - Math.max(1000, right + 40), h: 860 } : low < 560 ? { x: 60, y: low + 24, w: 1800, h: 950 - low } : { x: 980, y: 90, w: 910, h: 860 };
    drawn?.g.remove();
    const el = drawing({ panels }, { w: area.w - 60, h: area.h - 60 }), k = Math.min(1.25, (area.w - 60) / el.size.w, (area.h - 60) / el.size.h), w = el.size.w * k, hh = el.size.h * k;
    for (const [name, v] of Object.entries({ x: area.x + (area.w - w) / 2, y: area.y + (area.h - hh) / 2, width: w, height: hh })) el.setAttribute(name, v);
    const g = svg('g', { class: 'mark tutor-drawing' });
    g.append(svg('rect', { x: area.x, y: area.y, width: area.w, height: area.h, rx: 22 }), el);
    marksG.append(g);
    drawn = { g, el };
    return true;
  }

  function note(at, body) {
    const size = 46, pad = 12, hh = size * 1.3;
    const t = svg('text', { class: 'note', fill: TUTOR, 'font-size': size }), bg = svg('rect', { rx: 12, fill: '#000', 'fill-opacity': 0.72 }), g = svg('g', { class: 'note-in' });
    t.textContent = body; g.append(bg, t); marksG.append(g);
    const w = t.getComputedTextLength() + 2 * pad;
    const [x, y] = at.point ? [at.x, at.y] : at.x + at.w + 30 + w < 1900 ? [at.x + at.w + 30, at.y + Math.max(0, at.h / 2 - hh / 2)]
      : at.y + at.h + 20 + hh < 1060 ? [at.x, at.y + at.h + 20] : [at.x, Math.max(80, at.y - hh - 16)];
    const left = Math.min(x, 1910 - w);
    for (const [k, v] of Object.entries({ x: left, y: y + 2, width: w, height: hh })) bg.setAttribute(k, v);
    t.setAttribute('x', left + pad); t.setAttribute('y', y + size);
    return g;
  }

  function clearMarks() {
    drawn = null;
    for (const g of marksG.children) g.classList.add('fade');
    setTimeout(() => marksG.querySelectorAll('.fade').forEach((g) => g.remove()), 400);
  }

  function mark(tag) {
    if (boardId == null) return false;
    if (tag.name === 'clear') { clearMarks(); return true; }
    if (tag.name === 'draw') return draw(tag);
    const T = targets();
    let g;
    if (tag.name === 'note') { const at = resolve(tag.attrs.at, T); if (!at || !tag.body) return false; g = note(at, tag.body); }
    else {
      let els;
      if (tag.name === 'arrow') { const a = resolve(tag.attrs.from, T), b = resolve(tag.attrs.to, T); if (!a || !b) return false; els = arrowMark(a, b); }
      else {
        const b = resolve(tag.attrs.target ?? tag.attrs.at, T);
        if (!b || !SHAPES[tag.name]) return false;
        let seed = Math.floor(Math.random() * 2 ** 31) + 1;
        els = SHAPES[tag.name](b, () => ((seed = (seed * 16807) % 2147483647) / 2147483647));
      }
      g = svg('g'); g.append(...els); marksG.append(g);
    }
    g.classList.add('mark');
    return true;
  }

  /** Paints the stage as it is now: the words and shapes themselves, so nothing has to be loaded. */
  function paint(g, to) {
    const { svg: film } = stage(), base = film.getScreenCTM().inverse();
    for (const el of film.querySelectorAll('text, path:not(clipPath path)')) {
      const o = shows(el, film); if (o < 0.03) continue;
      g.setTransform(to.multiply(base.multiply(el.getScreenCTM()))); g.globalAlpha = o;
      const fill = el.getAttribute('fill'), line = el.getAttribute('stroke');
      if (el.tagName === 'text') { g.font = `${el.getAttribute('font-style') || ''} ${el.getAttribute('font-weight') || 400} ${el.getAttribute('font-size')}px ${JSON.stringify(el.getAttribute('font-family'))}`; g.fillStyle = fill; g.fillText(el.textContent, el.getAttribute('x'), el.getAttribute('y')); continue; }
      const p = new Path2D(el.getAttribute('d'));
      if (fill && fill !== 'none') { g.fillStyle = fill.startsWith('url(') ? `#${/ball-(\w+)/.exec(fill)?.[1] || '888888'}` : fill; g.fill(p); }
      if (line && line !== 'none') { g.strokeStyle = line; g.lineWidth = Number(el.getAttribute('stroke-width')) || 1; g.lineCap = g.lineJoin = 'round'; g.stroke(p); }
    }
    g.globalAlpha = 1;
  }
  async function picture(region, loop = null, max = 768) {
    const pad = 60;
    let x = Math.max(0, region.x - pad), y = Math.max(0, region.y - pad);
    let w = Math.min(1920 - x, region.w + 2 * pad), hh = Math.min(1080 - y, region.h + 2 * pad);
    if (w < 480) { x = Math.max(0, Math.min(1440, x - (480 - w) / 2)); w = 480; }
    if (hh < 270) { y = Math.max(0, Math.min(810, y - (270 - hh) / 2)); hh = 270; }
    const s = Math.min(1, max / Math.max(w, hh)), c = h('canvas', { width: Math.round(w * s), height: Math.round(hh * s) }), g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    if (typeof stage()?.snapshot === 'function') {
      const img = await stage().snapshot();
      if (img) g.drawImage(img, -x * s, -y * s, 1920 * s, 1080 * s);
    } else paint(g, new DOMMatrix([s, 0, 0, s, -x * s, -y * s]));
    g.setTransform(s, 0, 0, s, -x * s, -y * s);
    for (const st of strokes()) { g.globalAlpha = strokeOpacity(st); g.fillStyle = st.color; g.fill(new Path2D(strokePath(st))); }
    if (loop) { g.globalAlpha = 1; g.strokeStyle = TUTOR; g.lineWidth = 5; g.setLineDash([14, 10]); g.stroke(new Path2D(path(loop))); }
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
  }

  function positionOffer() {
    const el = host.querySelector('.loop-offer'), matrix = el && layer.getScreenCTM();
    if (!matrix) return;
    const p = offerAnchor.matrixTransform(matrix), { left, top } = host.getBoundingClientRect();
    el.style.left = `${Math.max(0, Math.min(p.x - left, host.clientWidth - el.offsetWidth))}px`;
    el.style.top = `${Math.max(0, Math.min(p.y - top, host.clientHeight - el.offsetHeight))}px`;
  }

  function offer(poly, onAsk) {
    host.querySelector('.loop-offer')?.remove();
    const b = bboxOf(poly);
    offerAnchor = new DOMPoint(b.x, b.y + b.h + 14);
    const el = h('button', { class: 'loop-offer btn primary sm', onclick: () => { el.remove(); onAsk(); } }, icon('tutor'), 'Ask about this');
    host.append(el); positionOffer();
    setTimeout(() => el.remove(), 6000);
  }

  return {
    layer,
    setBoard(id) {
      if (id === boardId) return;
      if (cur?.kind === 'eraser') { finishErase(cur.erased); cur = null; }
      boardId = id; drawnInk = new WeakMap(); drawInk(); marksG.replaceChildren(); drawn = null; liveG.replaceChildren();
    },
    setInk(all) {
      hydrated = true;
      const merged = { ...(all || {}) };
      for (const [id, local] of preHydrate) {
        const server = Array.isArray(merged[id]) ? merged[id] : [];
        let nextN = server.reduce((a, x) => Math.max(a, x.n || 0), 0);
        const combined = [...server, ...local.map((s) => ({ ...s, n: ++nextN }))];
        merged[id] = combined;
        if (server.length) onInk?.(id, combined);
      }
      preHydrate.clear();
      ink = merged;
      drawInk();
    },
    get state() { return { tool, color, hlColor, writing, armed, precise }; },
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },
    setTool(t) { tool = t; if (armed) this.arm(false); changed(); },
    setColor(c) { color = c; setSetting('penColor', c); changed(); },
    setHlColor(c) { hlColor = c; setSetting('hlColor', c); changed(); },
    setPrecise(on) { precise = on; setSetting('eraserMode', on ? 'precise' : 'stroke'); changed(); },
    scale: () => layer.getScreenCTM()?.a || 0.5,
    setWriting(on) { writing = on; layer.classList.toggle('writing', on); changed(); },
    setPencilOnly(on) { pencilOnly = on; },
    arm(on = true) { armed = on; layer.classList.toggle('armed', on); changed(); },
    undo() {
      const i = undo.findLastIndex(([b]) => b === boardId);
      if (i < 0) return;
      const [[, before]] = undo.splice(i, 1);
      if (!hydrated && boardId != null) preHydrate.set(boardId, before);
      ink[boardId] = before; drawInk(); onInk?.(boardId, before);
    },
    inkBox: () => (strokes().length ? bboxOf(strokes().flatMap((s) => s.pts)) : null),
    describe: (info) => describe(targets(), strokes(), info),
    mark, clearMarks, picture, offer, positionOffer,
  };
}

const PEN_COLOURS = ['#ffffff', '#ffd166', '#ff8a4c', '#ff7aa8', '#e08cff', '#5ab8ff', '#4fd6a6', '#a8b3c7', '#ff5f57'];
const HL_COLOURS = ['#ffd166', '#4fd6a6', '#5ab8ff', '#ff7aa8', '#ff8a4c'];
const NAMES = { '#ffffff': 'white', '#ffd166': 'yellow', '#ff8a4c': 'orange', '#ff7aa8': 'pink', '#e08cff': 'purple', '#5ab8ff': 'blue', '#4fd6a6': 'green', '#a8b3c7': 'grey', '#ff5f57': 'red' };

export function createInkBar(board, { onCheck, onDone, onCircle }) {
  let closeOptions = null, optionsFor = null;
  const tool = (key, label, ic) => {
    const b = h('button', { class: 'icon-btn tool', 'aria-label': label, 'aria-haspopup': 'dialog', onclick: () => {
      if (optionsFor === key) return closeOptions?.();
      if (board.state.tool === key && !board.state.armed) openOptions(key, b);
      else { closeOptions?.(); board.setTool(key); }
    } }, icon(ic), h('i', { class: 'tool-dot' }));
    return b;
  };
  const pen = tool('pen', 'Pen', 'pen'), hl = tool('hl', 'Highlighter', 'marker'), eraser = tool('eraser', 'Eraser', 'eraser');
  const circle = h('button', { class: 'btn quiet sm', 'aria-pressed': 'false', onclick: onCircle }, icon('lasso'), 'Circle to ask');
  const el = h('div', { class: 'inkbar', role: 'toolbar', 'aria-label': 'Writing tools' }, pen, hl, eraser,
    h('button', { class: 'icon-btn', 'aria-label': 'Undo', title: 'Undo', onclick: () => board.undo() }, icon('undo')),
    h('span', { class: 'sep' }), circle,
    h('button', { class: 'btn soft sm', onclick: onCheck }, icon('check'), 'Check my work'),
    h('button', { class: 'btn quiet sm', onclick: () => { closeOptions?.(); onDone(); } }, 'Done'));

  const draw = () => {
    const { tool: t, color, hlColor, precise, armed } = board.state;
    for (const [key, b, name] of [['pen', pen, 'Pen'], ['hl', hl, 'Highlighter'], ['eraser', eraser, 'Eraser']]) {
      const on = t === key && !armed;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
      b.title = on ? `${name}: tap again for its options` : name;
    }
    pen.style.setProperty('--c', color); hl.style.setProperty('--c', hlColor);
    eraser.replaceChildren(icon(precise ? 'eraserPrecise' : 'eraser'), h('i', { class: 'tool-dot' }));
    circle.classList.toggle('soft', armed); circle.classList.toggle('quiet', !armed); circle.setAttribute('aria-pressed', String(armed));
  };
  board.onChange(draw); draw();

  function colours(list, current, set) {
    const row = h('div', { class: 'colours', role: 'radiogroup', 'aria-label': 'Colour' });
    const custom = h('input', { type: 'color', 'aria-label': 'Another colour', value: /^#[0-9a-f]{6}$/i.test(current) ? current : '#ffffff', oninput: (e) => { set(e.target.value); mark(e.target.value); } });
    const well = h('label', { class: 'swatch custom', title: 'Another colour' }, custom);
    const mark = (c) => {
      for (const b of row.querySelectorAll('button.swatch')) { const on = b.dataset.c === c; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
      const other = !list.includes(c);
      well.classList.toggle('on', other);
      well.style.setProperty('--c', other ? c : 'conic-gradient(#ff7aa8, #ffd166, #4fd6a6, #5ab8ff, #e08cff, #ff7aa8)');
    };
    row.append(...list.map((c) => h('button', { class: 'swatch', role: 'radio', 'data-c': c, 'aria-label': NAMES[c] || c, style: { '--c': c }, onclick: () => { set(c); mark(c); } })), well);
    mark(current);
    return row;
  }

  function size(key, { min, max, step }, preview) {
    const out = h('output'), pic = h('div', { class: 'size-preview', 'aria-hidden': 'true' });
    const show = (v) => { out.textContent = `${Math.round(v * 100)}%`; preview(pic, v); };
    const input = h('input', { type: 'range', min, max, step, value: getSetting(key) ?? 1, 'aria-label': 'Size', oninput: (e) => { setSetting(key, Number(e.target.value)); show(Number(e.target.value)); } });
    show(Number(input.value));
    return h('div', { class: 'size' }, h('div', { class: 'top' }, h('span', {}, 'Size'), out), pic, input);
  }

  const line = (colour, width, opacity = 1) => (pic) => {
    const s = svg('svg', { viewBox: '0 0 220 40' });
    s.append(svg('path', { d: 'M12 26 C 50 6, 80 34, 112 20 S 176 8, 208 22', fill: 'none', stroke: colour(), 'stroke-width': Math.max(1, width), 'stroke-linecap': 'round', 'stroke-opacity': opacity }));
    pic.replaceChildren(s);
  };

  function openOptions(key, anchor) {
    closeOptions?.();
    const st = board.state, k = board.scale();
    let body;
    if (key === 'pen' || key === 'hl') {
      const isPen = key === 'pen';
      let preview;
      body = [h('h3', {}, isPen ? 'Pen' : 'Highlighter'),
        colours(isPen ? PEN_COLOURS : HL_COLOURS, isPen ? st.color : st.hlColor, (c) => { isPen ? board.setColor(c) : board.setHlColor(c); preview(); }),
        size(isPen ? 'penSize' : 'hlSize', { min: 0.5, max: isPen ? 3 : 2, step: 0.25 }, (pic, v) => {
          preview = () => line(() => (isPen ? board.state.color : board.state.hlColor), (isPen ? 3.2 * 2.2 : 26) * v * k, isPen ? 1 : 0.32)(pic);
          preview();
        })];
    } else {
      const mode = h('div', { class: 'seg', role: 'group', 'aria-label': 'What the eraser takes' });
      const drawMode = () => mode.replaceChildren(...[[false, 'Whole stroke'], [true, 'Only what it touches']].map(([p, label]) =>
        h('button', { 'aria-pressed': String(board.state.precise === p), onclick: () => { board.setPrecise(p); drawMode(); } }, label)));
      drawMode();
      body = [h('h3', {}, 'Eraser'), mode, size('eraserSize', { min: 0.5, max: 3, step: 0.25 }, (pic, v) => {
        const r = Math.max(3, 22 * v * k);
        pic.replaceChildren(h('i', { class: 'eraser-dot', style: { width: `${2 * r}px`, height: `${2 * r}px` } }));
      })];
    }
    optionsFor = key; anchor.setAttribute('aria-expanded', 'true');
    const close = popover(anchor, body, { label: `${{ pen: 'Pen', hl: 'Highlighter', eraser: 'Eraser' }[key]} options`, onClose: () => {
      anchor.setAttribute('aria-expanded', 'false');
      if (closeOptions === close) { closeOptions = null; optionsFor = null; }
    } });
    closeOptions = close;
  }
  return el;
}
