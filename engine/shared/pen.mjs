// Draws what the pen (engine/ai/pen.py) worked out: shapes in the drawing's own units become SVG, at one scale, with axes and
// with every label where it covers neither a line nor another label. Used by the engine for boards and by the page for the
// tutor's drawings, so both look the same.
import { escapeHtml } from './text.mjs';

const VAR = { blue: 'var(--q-blue)', orange: 'var(--q-orange)', green: 'var(--q-green)', purple: 'var(--q-purple)', grey: 'var(--q-grey)', yellow: 'var(--yellow)', pink: 'var(--pink)', ink: 'var(--ink)', muted: 'var(--muted)' };
const RGB = { blue: '76,180,255', orange: '255,154,61', green: '63,226,155', purple: '207,140,255', grey: '169,169,164', yellow: '255,216,74', pink: '255,107,152', ink: '244,244,241', muted: '139,139,134' };
const col = (c) => VAR[c] || VAR.ink, r1 = (x) => Math.round(x * 10) / 10;
const GAP = 70, MARGIN = { w: 70, h: 80 }, SIZE = 34, SMALL = 26, LINE = 4.5, HEAD = 17;

// ── Labels ────────────────────────────────────────────────────────────────────────────────────
const WIDTHS = { m: 0.88, w: 0.8, M: 0.9, W: 1, i: 0.27, l: 0.27, j: 0.27, I: 0.28, f: 0.36, t: 0.37, r: 0.39, ' ': 0.28, '.': 0.28, ',': 0.28, ':': 0.28, "'": 0.22, '(': 0.36, ')': 0.36, '|': 0.28, '-': 0.45 };
const width = (s, size) => [...s].reduce((a, c) => a + (WIDTHS[c] ?? (/[A-Z]/.test(c) ? 0.7 : /\d/.test(c) ? 0.63 : 0.58)), 0) * size;
const SYMBOL = /^[A-Za-zα-ωΑ-Ωϕϑϵℓ]$/u;

const UNIT = /^[msgAVWJNCKTFHLΩ]$/;
const WORDS = new Set(['no', 'up', 'in', 'on', 'at', 'of', 'to', 'by', 'or', 'is', 'go', 'ac', 'dc', 'ln', 'ok', 'cm', 'mm', 'km', 'nm', 'kg', 'ms', 'ns', 'hz', 'ev', 'nc']);
/** A label as runs of text: symbols lean (v, E, dr, ωt), units and words stand, _ and ^ lower and raise. */
export function labelRuns(label) {
  const src = String(label).replace(/\*\*/g, '^').replace(/([_^])\(([^()]*)\)/g, '$1{$2}'), runs = [], put = (t, o = {}) => { if (t) runs.push({ t, ...o }); };
  const words = src.match(/\p{L}{3,}/gu)?.length || 0, short = /^\p{L}{2}(?:[_^=\s]|$)/u.test(src) && !WORDS.has(src.slice(0, 2).toLowerCase());
  // A unit follows a number ("20 m/s", "5m") or stands in brackets after a name ("v (m/s)").
  const unitAt = (i, t) => /\d\s[^\s,;=<>()]*$/.test(src.slice(0, i)) || (UNIT.test(t) && /\d$/.test(src.slice(0, i))) || (/\s\([^)]*$/.test(src.slice(0, i)) && /^[^(]*\)/.test(src.slice(i)) && !/[<>=]/.test(src.slice(src.lastIndexOf('(', i), src.indexOf(')', i))));
  for (const m of src.matchAll(/([_^])(\{[^{}]*\}|[A-Za-z0-9α-ωΑ-Ω+\-−′*]+)|(\p{L}+)|([^_^\p{L}]+|[_^])/gu)) {
    const inner = m[2]?.replace(/[{}]/g, '');
    if (m[1]) put(inner, { shift: m[1] === '_' ? 1 : -1, math: /^\p{L}$/u.test(inner) });
    else if (m[3]) {
      const n = [...m[3]].length, symbol = (n === 1 && SYMBOL.test(m[3]) && !(m[3] === 'a' && words)) || /^(?:[dΔ∂∇δ]\p{L}|[α-ω][a-z])$/u.test(m[3]) || (n === 2 && short && m.index === 0);
      put(m[3], { math: symbol && !unitAt(m.index, m[3]) });
    } else put(m[4]);
  }
  return runs;
}
function measure(label, size, most = 300) {
  const lines = [], runs = labelRuns(label), total = runs.reduce((a, r) => a + width(r.t, r.shift ? size * 0.7 : size), 0);
  if (total > most && /\s/.test(label) && !/=/.test(label)) { // a long label goes on two lines, broken at the space nearest its middle
    const s = String(label), mid = s.length / 2, cut = [...s.matchAll(/\s/g)].map((m) => m.index).reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
    if (!/\$/.test(s)) lines.push(labelRuns(s.slice(0, cut)), labelRuns(s.slice(cut + 1)));
  }
  if (!lines.length) lines.push(runs);
  return { lines, w: Math.max(...lines.map((l) => l.reduce((a, r) => a + width(r.t, r.shift ? size * 0.7 : size), 0))), h: size * (0.86 + (lines.length - 1) * 1.15) };
}
function drawLabel(m, box, color, size, weight = 600) {
  return m.lines.map((runs, i) => {
    let shift = 0;
    const spans = runs.map((r) => {
      const to = (r.shift || 0) * size * 0.24, dy = to - shift; shift = to;
      const at = `${dy ? ` dy="${r1(dy)}"` : ''}${r.shift ? ` font-size="${r1(size * 0.7)}"` : ''}${r.math ? ' class="sym"' : ''}`;
      return at ? `<tspan${at}>${escapeHtml(r.t)}</tspan>` : escapeHtml(r.t);
    }).join('');
    return `<text class="f halo" x="${r1(box.x + box.w / 2)}" y="${r1(box.y + size * (0.8 + i * 1.15))}" text-anchor="middle" font-size="${size}" font-weight="${weight}" fill="${col(color === 'muted' ? 'grey' : color)}">${spans}</text>`;
  }).join('');
}

// ── Lines ─────────────────────────────────────────────────────────────────────────────────────
const dOf = (p, closed) => `M${p.map(([x, y]) => `${r1(x)} ${r1(y)}`).join(' L')}${closed ? ' Z' : ''}`;
/** A line's length up to each of its points. */
const along = (p) => p.reduce((a, q, i) => (a.push(i ? a[i - 1] + Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) : 0), a), []);
function at(p, t) {
  const len = along(p), want = t * len.at(-1);
  let i = Math.max(1, len.findIndex((x) => x >= want)); if (i < 1) i = p.length - 1;
  const f = (want - len[i - 1]) / (len[i] - len[i - 1] || 1), [a, b] = [p[i - 1], p[i]], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return { x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f, ux: (b[0] - a[0]) / L, uy: (b[1] - a[1]) / L, i };
}
const headAt = (x, y, ux, uy, c, size) => `<path class="f" d="M${r1(x)} ${r1(y)} L${r1(x - ux * size - uy * size * 0.42)} ${r1(y - uy * size + ux * size * 0.42)} L${r1(x - ux * size * 0.78)} ${r1(y - uy * size * 0.78)} L${r1(x - ux * size + uy * size * 0.42)} ${r1(y - uy * size - ux * size * 0.42)} Z" fill="${col(c)}"/>`;
/** Cuts `by` off the end of a line, so an arrow's shaft does not show past its head. */
function shorten(p, by) {
  const len = along(p), L = len.at(-1);
  if (L <= by) return p;
  const e = at(p, (L - by) / L);
  return [...p.slice(0, e.i), [e.x, e.y]];
}

function stroke(prim, part, p, sink, curve = false) {
  const c = part.color, w = LINE * (part.w || 1) * (prim.w || 1), dash = part.dash || prim.dash, faint = part.faint ? ' stroke-opacity="0.4"' : '';
  const fill = part.fill && prim.closed ? `rgba(${RGB[part.fill] || RGB.ink},${part.kind === 'area' ? 0.26 : 0.16})` : 'none';
  const line = prim.bare && prim.closed ? 'none' : col(c), size = HEAD * Math.max(0.75, Math.min(1.25, w / LINE)) * (along(p).at(-1) < 46 ? 0.7 : 1);
  let body = p, heads = '';
  const how = prim.arrow || part.arrow;
  if (how && !prim.closed) {
    const end = at(p, 1), start = at(p, 0);
    if (how === 'mid') { const m = at(p, 0.55); heads = headAt(m.x + m.ux * size * 0.5, m.y + m.uy * size * 0.5, m.ux, m.uy, c, size * 1.15); }
    else {
      if (how !== 'start') { heads += headAt(end.x, end.y, end.ux, end.uy, c, size); body = shorten(body, size * 0.7); }
      if (how === 'both' || how === 'start') { heads += headAt(start.x, start.y, -start.ux, -start.uy, c, size); body = shorten([...body].reverse(), size * 0.7).reverse(); }
    }
  }
  // A line drawn as it is said runs along its length; a dashed one fades in, or its dashes would be lost.
  const cls = dash || prim.bare ? 'f' : 'd';
  sink.push(`<path class="${cls}" d="${dOf(body, prim.closed)}" fill="${fill === 'none' ? 'none' : fill}"${cls === 'd' && fill !== 'none' ? ` style="fill:${fill}"` : ''} stroke="${line}" stroke-width="${r1(w)}" stroke-linejoin="round" stroke-linecap="round"${curve ? ' data-curve=""' : ''}${dash ? ` stroke-dasharray="${r1(w * 2.4)} ${r1(w * 2.4)}"` : ''}${faint}/>${faint ? heads.replaceAll(' fill=', ' fill-opacity="0.4" fill=') : heads}`);
}

const nice = (span, n) => { const raw = span / n, p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999); };
const numeral = (v, step) => {
  if (Math.abs(v) < step * 1e-6) return '0';
  const a = Math.max(Math.abs(v), step);
  if (a >= 1e5 || a < 1e-3) { const e = Math.floor(Math.log10(Math.abs(v)) + 1e-9); return `${+(v / 10 ** e).toPrecision(3)}×10^{${e}}`.replace(/^1×/, '').replace(/^-1×/, '−'); }
  return String(+v.toFixed(Math.max(0, 2 - Math.floor(Math.log10(step))))).replace('-', '−');
};

/** One panel: its frame, its parts, and how its units lie on the page (for whoever draws on top of it). */
function drawPanel(panel, FRAME) {
  let [x0, x1, y0, y1] = panel.box;
  const ax = panel.axes, spanX = x1 - x0, spanY = y1 - y0;
  if (ax && !panel.equal) { // a graph fills its frame, with a little air where nobody fixed the limits
    const pad = (span, zero) => (zero ? 0 : 0.05 * span);
    if (!panel.exact[0]) x0 -= pad(spanX, x0 === 0); if (!panel.exact[1]) x1 += 0.05 * spanX;
    if (!panel.exact[2]) y0 -= pad(spanY, y0 === 0); if (!panel.exact[3]) y1 += 0.08 * spanY;
  }
  const one = Math.min(FRAME.w / (x1 - x0), FRAME.h / (y1 - y0)), kx = panel.equal ? one : Math.min(FRAME.w, FRAME.h * 1.8) / (x1 - x0), ky = panel.equal ? one : Math.min(FRAME.h, FRAME.w * 0.8) / (y1 - y0);
  const W = (x1 - x0) * kx, H = (y1 - y0) * ky, X = (v) => (v - x0) * kx, Y = (v) => H - (v - y0) * ky, on = ([x, y]) => [X(x), Y(y)];
  const parts = [], ink = new Map(), CELL = 12, seen = { x0: 0, y0: 0, x1: W, y1: H };
  const see = (x, y) => { seen.x0 = Math.min(seen.x0, x); seen.y0 = Math.min(seen.y0, y); seen.x1 = Math.max(seen.x1, x); seen.y1 = Math.max(seen.y1, y); };
  const mark = (x, y, weight = 1) => { const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`; ink.set(k, Math.max(ink.get(k) || 0, weight)); };
  const trace = (p, closed, weight = 1) => { const q = closed ? [...p, p[0]] : p; for (let i = 1; i < q.length; i++) { const n = Math.max(1, Math.ceil(Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]) / (CELL * 0.7))); for (let j = 0; j <= n; j++) mark(q[i - 1][0] + ((q[i][0] - q[i - 1][0]) * j) / n, q[i - 1][1] + ((q[i][1] - q[i - 1][1]) * j) / n, weight); } };
  const taken = [], labels = [];
  const clip = (p) => p.filter(([x, y]) => x > -FRAME.w && x < W + FRAME.w && y > -FRAME.h && y < H + FRAME.h);

  if (ax) {
    const oy = Math.min(Math.max(0, y0), y1), ox = Math.min(Math.max(0, x0), x1), sink = [], AX = `stroke="var(--muted)" stroke-width="2.5" stroke-linecap="round"`;
    const ticks = (own, lo, hi, n) => own || Array.from({ length: 40 }, (_, i) => Math.ceil(lo / nice(hi - lo, n) - 1e-9) * nice(hi - lo, n) + i * nice(hi - lo, n)).filter((v) => v <= hi + 1e-9 * (hi - lo)).map((v) => [v, null]);
    const xt = ticks(ax.xt, x0, x1, panel.equal ? Math.max(3, W / 130) : 6), yt = ticks(ax.yt, y0, y1, panel.equal ? Math.max(3, H / 110) : 5);
    if (ax.grid || !panel.equal) for (const [v] of yt) if (Y(v) < H - 1 || oy > y0) sink.push(`<path class="f" d="M0 ${r1(Y(v))} H${r1(W)}" stroke="var(--ink)" stroke-opacity="0.08" stroke-width="2"/>`);
    if (ax.grid) for (const [v] of xt) sink.push(`<path class="f" d="M${r1(X(v))} 0 V${r1(H)}" stroke="var(--ink)" stroke-opacity="0.08" stroke-width="2"/>`);
    sink.push(`<path class="d" d="M${r1(oy === 0 && ox > x0 ? 0 : X(ox))} ${r1(Y(oy))} H${r1(W + 16)}" fill="none" ${AX}/>`, headAt(W + 26, Y(oy), 1, 0, 'muted', 15), `<path class="d" d="M${r1(X(ox))} ${r1(ox === 0 && oy > y0 ? H : Y(oy))} V-16" fill="none" ${AX}/>`, headAt(X(ox), -26, 0, -1, 'muted', 15));
    trace([[0, Y(oy)], [W + 20, Y(oy)]], false, 0.8); trace([[X(ox), H], [X(ox), -20]], false, 0.8);
    const number = (v, step, own) => own ?? numeral(v, step);
    const num = (label, x, y, anchor) => {
      const m = measure(label, SMALL), box = { x: anchor === 'end' ? x - m.w : x - m.w / 2, y: y - m.h / 2, w: m.w, h: m.h };
      sink.push(drawLabel(m, box, 'muted', SMALL, 500)); taken.push(box); see(box.x, box.y); see(box.x + box.w, box.y + box.h);
    };
    const stepX = xt.length > 1 ? Math.abs(xt[1][0] - xt[0][0]) : 1, stepY = yt.length > 1 ? Math.abs(yt[1][0] - yt[0][0]) : 1;
    for (const [v, own] of xt) if (own != null || !(v === 0 && ox === 0 && oy === 0 && (x0 < 0 || y0 < 0))) { sink.push(`<path class="f" d="M${r1(X(v))} ${r1(Y(oy) - 6)} v12" ${AX}/>`); num(number(v, stepX, own), X(v), Y(oy) + 26); }
    for (const [v, own] of yt) if (own != null || v !== oy || y0 > 0) { sink.push(`<path class="f" d="M${r1(X(ox) - 6)} ${r1(Y(v))} h12" ${AX}/>`); num(number(v, stepY, own), X(ox) - 16, Y(v), 'end'); }
    for (const [name, x, y, dir] of [[ax.x, W + 26, Y(oy), 'x'], [ax.y, X(ox), -30, 'y']]) if (name) {
      const m = measure(name, 27), short = m.w < 90;
      const box = dir === 'x' ? (short ? { x: x + 14, y: y - m.h / 2 } : { x: Math.max(0, W + 20 - m.w), y: Y(oy) + (xt.length ? 50 : 18) }) : { x: short && ox > x0 ? x + 18 : Math.max(x - (short ? m.w / 2 : 40), seen.x0), y: y - m.h - 8 };
      Object.assign(box, { w: m.w, h: m.h }); taken.push(box); see(box.x, box.y); see(box.x + box.w, box.y + box.h);
      sink.push(drawLabel(m, box, 'ink', 27, 600));
    }
    parts.push(['axes', sink.join('')]);
  }

  for (const s of panel.shapes) {
    const sink = [], hints = [];
    for (const d of s.draw) {
      if (d.k === 'path') {
        const p = clip(d.pts.map(on));
        if (p.length < 2) continue;
        if (!(d.hidden && !s.fill)) stroke(d, s, p, sink, Boolean(ax && d.smooth));
        if (d.hidden) continue;
        if (!(d.bare && s.kind !== 'area')) trace(p, d.closed, s.kind === 'area' ? 0.3 : 1);
        for (const [x, y] of p) see(x, y);
        if (!d.bare || s.kind === 'area') hints.push({ kind: d.closed ? 'shape' : s.arrow === 'end' ? 'arrow' : 'line', p });
      } else if (d.k === 'circle') {
        const [x, y] = on(d.c), r = d.r * kx, fill = s.fill ? `rgba(${RGB[s.fill] || RGB.ink},0.16)` : 'none', dash = s.dash ? ` stroke-dasharray="${LINE * 2.4} ${LINE * 2.4}"` : '';
        sink.push(`<circle class="${s.dash ? 'f' : 'd'}" cx="${r1(x)}" cy="${r1(y)}" r="${r1(r)}" fill="none"${s.fill ? ` style="fill:${fill}"` : ''} stroke="${col(s.color)}" stroke-width="${r1(LINE * (s.w || 1))}"${dash}${s.faint ? ' stroke-opacity="0.4"' : ''}/>`);
        const round = Array.from({ length: 49 }, (_, i) => [x + r * Math.cos((i * Math.PI) / 24), y - r * Math.sin((i * Math.PI) / 24)]);
        trace(round, true); see(x - r, y - r); see(x + r, y + r); hints.push({ kind: 'shape', p: round, c: [x, y] });
      } else if (d.k === 'level') {
        const p = d.axis === 0 ? [[X(d.v), 0], [X(d.v), H]] : [[0, Y(d.v)], [W, Y(d.v)]];
        stroke({}, { ...s, w: 0.6 }, p, sink); trace(p, false, 0.6); hints.push({ kind: 'line', p: d.axis === 0 ? [...p].reverse() : p });
      } else if (d.k === 'dot') {
        const [x, y] = on(d.p), r = d.small ? 5 : 9;
        sink.push(`<circle class="f" cx="${r1(x)}" cy="${r1(y)}" r="${r}" fill="${d.hollow ? 'var(--bg)' : col(s.color)}" stroke="${col(s.color)}" stroke-width="${d.hollow ? 4 : 0}"/>`);
        for (const a of [-6, 6]) for (const b of [-6, 6]) mark(x + a, y + b, 2);
        see(x - r, y - r); see(x + r, y + r); if (!d.small) hints.push({ kind: 'dot', p: [[x, y]] });
      } else if (d.k === 'into' || d.k === 'out') {
        const [x, y] = on(d.p), r = 14, h = r * 0.62;
        sink.push(`<circle class="d" cx="${r1(x)}" cy="${r1(y)}" r="${r}" fill="none" stroke="${col(s.color)}" stroke-width="3.5"/>${d.k === 'out' ? `<circle class="f" cx="${r1(x)}" cy="${r1(y)}" r="4.5" fill="${col(s.color)}"/>` : `<path class="f" d="M${r1(x - h)} ${r1(y - h)} L${r1(x + h)} ${r1(y + h)} M${r1(x - h)} ${r1(y + h)} L${r1(x + h)} ${r1(y - h)}" stroke="${col(s.color)}" stroke-width="3.5"/>`}`);
        for (const a of [-10, 0, 10]) for (const b of [-10, 0, 10]) mark(x + a, y + b, 2);
        see(x - r, y - r); see(x + r, y + r); if (!hints.length) hints.push({ kind: 'dot', p: [[x, y]], r });
      } else if (d.k === 'sign') {
        const [x, y] = on(d.p), m = measure(d.s, 28), box = { x: x - m.w / 2, y: y - m.h / 2, w: m.w, h: m.h };
        sink.push(drawLabel(m, box, s.color, 28)); taken.push(box);
      } else if (d.k === 'span') { hints.length = 0; hints.push({ kind: 'span', p: d.pts.map(on), half: d.half * ky }); break; } else if (d.k === 'text') hints.push({ kind: 'text', p: [on(d.p)] });
    }
    parts.push([s.id, sink]);
    if (s.label && hints.length) labels.push({ s, sink, hints });
  }

  // Labels last, the least free first: a free one can go around them.
  const inkIn = (b) => { let n = 0; for (let i = Math.floor((b.x - 3) / CELL); i <= Math.floor((b.x + b.w + 3) / CELL); i++) for (let j = Math.floor((b.y - 2) / CELL); j <= Math.floor((b.y + b.h + 2) / CELL); j++) n += ink.get(`${i},${j}`) || 0; return n; };
  const over = (a, b, pad = 5) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + pad) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + pad);
  const RANK = { text: 0, dot: 2, arrow: 3, line: 4, shape: 5 };
  labels.sort((a, b) => RANK[a.hints[0].kind] - RANK[b.hints[0].kind]);
  for (const { s, sink, hints } of labels) {
    const size = s.kind === 'dim' || s.kind === 'axis' ? 27 : SIZE, m = measure(s.label, size), spots = [];
    const near = (x, y, dx, dy, gap, cost) => { const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L; const reach = Math.min(Math.abs(dx) > 1e-6 ? m.w / 2 / Math.abs(dx) : 1e9, Math.abs(dy) > 1e-6 ? m.h / 2 / Math.abs(dy) : 1e9), k = gap + Math.min(reach, Math.hypot(m.w / 2 * dx, m.h / 2 * dy) + 4); spots.push({ x: x + dx * k - m.w / 2, y: y + dy * k - m.h / 2, dx, dy, cost }); };
    for (const { kind, p, c, half, r = 9 } of hints.slice(0, 4)) {
      if (kind === 'text') { spots.push({ x: p[0][0] - m.w / 2, y: p[0][1] - m.h / 2, dx: 0, dy: 0, cost: 0 }); for (let a = 0; a < 12; a++) for (const k of [26, 52]) spots.push({ x: p[0][0] - m.w / 2 + k * 1.4 * Math.cos(a * Math.PI / 6), y: p[0][1] - m.h / 2 + k * Math.sin(a * Math.PI / 6), dx: 0, dy: 0, cost: k * 0.12 }); }
      if (kind === 'dot') for (const [i, [dx, dy]] of [[0, -1], [1, -1], [-1, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [0, 1]].entries()) for (const g of [5, 24]) near(p[0][0], p[0][1], dx, dy, r + g, i * 0.25 + (g > 5 ? 3 : 0));
      if (kind === 'span') for (const [t, cost] of [[0.5, 0], [0.4, 1], [0.6, 1]]) { const q = at(p, t); for (const g of [1, -1]) near(q.x, q.y, g * q.uy, -g * q.ux, half + 10, cost + (g * -q.ux > 0 ? 0.3 : 0)); }
      if (kind === 'arrow' || kind === 'line') {
        const tip = at(p, 1), curved = p.length > 8;
        if (kind === 'arrow') { near(tip.x, tip.y, tip.ux, tip.uy, 9, 0); for (const g of [1, -1]) near(tip.x, tip.y, tip.ux - g * tip.uy, tip.uy + g * tip.ux, 10, 1.5); }
        else if (curved) near(tip.x, tip.y, tip.ux, tip.uy, 12, 1);
        for (const [t, cost] of s.t != null ? [[s.t, 0]] : curved ? [[0.92, 1.2], [0.75, 1.4], [0.5, 1.6], [0.3, 2], [0.12, 2.4]] : [[0.5, 0.5], [0.68, 1.4], [0.32, 1.6], [0.85, 2.4], [0.15, 2.6]]) {
          const q = at(p, t); for (const g of [1, -1]) for (const far of [11, 30, 60]) near(q.x, q.y, g * q.uy, -g * q.ux, far, cost + (far - 11) * 0.12 + (g * -q.ux > 0 ? 0.3 : 0));
        }
      }
      if (kind === 'shape') {
        const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]), l = Math.min(...xs), rr = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys), [cx, cy] = c || [(l + rr) / 2, (t + b) / 2];
        if (m.w + 16 < (rr - l) * (c ? 0.8 : 0.94) && m.h + 12 < b - t) { spots.push({ x: cx - m.w / 2, y: cy - m.h / 2, dx: 0, dy: 0, cost: s.kind === 'area' || !c ? 0 : 2.5 }); if (c) for (const g of [-1, 1]) spots.push({ x: cx - m.w / 2, y: cy + g * (b - t) * 0.27 - m.h / 2, dx: 0, dy: 0, cost: 3 }); }
        for (let k = 0; k < 16; k++) for (const gap of [12, 34, 60]) { // round it, the top first
          const a = (k * Math.PI) / 8, dx = Math.sin(a), dy = -Math.cos(a), cost = 1 + (1 - Math.cos(a)) * 0.5 + (dx < 0 ? 0.2 : 0) + (gap - 12) * 0.09;
          if (c) near(cx + (dx * (rr - l)) / 2, cy + (dy * (b - t)) / 2, dx, dy, gap, cost); else { const out = Math.max(...p.map((q) => q[0] * dx + q[1] * dy)), edge = p.filter((q) => q[0] * dx + q[1] * dy > out - 1), mid = (i) => (Math.min(...edge.map((q) => q[i])) + Math.max(...edge.map((q) => q[i]))) / 2; near(mid(0), mid(1), dx, dy, gap, cost); }
        }
      }
    }
    let best = null;
    for (const q of spots) {
      const box = { ...q, w: m.w, h: m.h };
      let cost = q.cost + (hints[0].kind === 'text' ? 0.25 : 3.2) * inkIn(box) + 0.05 * taken.reduce((a, b) => a + over(box, b), 0);
      if (s.side) { const [sx, sy] = s.side; cost += sx || sy ? 4 * (1 - (q.dx * sx - q.dy * sy) / Math.hypot(sx, sy)) : Math.hypot(q.dx, q.dy) * 5; }
      cost += 0.03 * (Math.max(0, -70 - box.x) + Math.max(0, box.x + box.w - W - 70) + Math.max(0, -50 - box.y) + Math.max(0, box.y + box.h - H - 60));
      if (!best || cost < best.cost) best = { ...box, cost };
    }
    taken.push(best); see(best.x, best.y); see(best.x + best.w, best.y + best.h);
    sink.push(drawLabel(m, best, s.color, size));
  }
  if (panel.title) {
    const m = measure(panel.title, 28, 620), box = { x: (seen.x0 + seen.x1) / 2 - m.w / 2, y: seen.y0 - m.h - 20, w: m.w, h: m.h };
    parts.unshift(['title', drawLabel(m, box, 'ink', 28, 700)]); see(box.x, box.y); see(box.x + box.w, box.y);
  }
  const pad = 8, left = seen.x0 - pad, top = seen.y0 - pad;
  return { w: seen.x1 - left + pad, h: seen.y1 - top + pad, left, top, parts: parts.map(([id, svg]) => [id, [svg].flat().join('')]), frame: { x: -left - x0 * kx, y: -top + H + y0 * ky, kx, ky }, ...(ax && { axes: [ax.x, ax.y] }) };
}

/**
 * The whole drawing for a space of this size: its size, its parts as [id, svg], and each panel's frame, where a point (a, b)
 * of the panel lies at (x + a·kx, y − b·ky); with axes, their names. Panels stand side by side or on top of each other, whichever draws them larger;
 * labels keep one size.
 */
export function drawPen({ panels = [] }, room = { w: 796, h: 640 }) {
  const n = Math.max(1, panels.length), row = { w: (room.w - GAP * (n - 1)) / n - MARGIN.w, h: room.h - MARGIN.h }, stack = { w: room.w - MARGIN.w, h: (room.h - GAP * (n - 1)) / n - MARGIN.h };
  const reach = (f) => Math.min(...panels.map(({ box: [x0, x1, y0, y1], equal }) => (equal ? Math.min(f.w / (x1 - x0), f.h / (y1 - y0)) * Math.max(x1 - x0, y1 - y0) : Math.min(f.w, f.h * 1.3))));
  const down = n > 1 && reach(stack) > reach(row), made = panels.map((p) => drawPanel(p, down ? stack : row));
  const w = Math.max(1, ...made.map((m) => m.w)), h = Math.max(1, ...made.map((m) => m.h)), parts = [], frames = [], ids = new Set();
  let at = 0;
  for (const m of made) {
    const x = down ? (w - m.w) / 2 : at, y = down ? at : (h - m.h) / 2;
    for (const [id, svg] of m.parts) { let name = id, k = 2; while (ids.has(name)) name = `${id}${k++}`; ids.add(name); parts.push([name, `<g transform="translate(${r1(x - m.left)} ${r1(y - m.top)})">${svg}</g>`]); }
    frames.push({ x: r1(x + m.frame.x), y: r1(y + m.frame.y), kx: +m.frame.kx.toPrecision(7), ky: +m.frame.ky.toPrecision(7), ...(m.axes && { axes: m.axes }) });
    at += (down ? m.h : m.w) + GAP * (down ? 0.4 : 1);
  }
  at -= GAP * (down ? 0.4 : 1);
  return { w: Math.ceil(down ? w : at), h: Math.ceil(down ? at : h), parts, frames };
}
