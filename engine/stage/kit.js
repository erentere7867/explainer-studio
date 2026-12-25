// Things with parts of their own, made from author.js: matrices, axes, space, tables, code and circuit parts. A lesson can do
// without any of them; they save it from working out places, and what they compute is right.
import { core } from './author.js';
import { projector } from './space.mjs';

const { only, began, Thing, step, together, color, num, round, placed, pointOf, union, boxOf, written, shape, arrow, dot, pathOf, ellipsePath, group, W, FLOOR } = core;
const home = { at: [W / 2, FLOOR / 2] };
/** A line or an area of a graph ends where the graph does. */
const cut = (t) => { t.attrs.cut = 1; return t; };
/** Draws `t`, made in the parent's own coordinates, inside it. It is shown on its own. */
const lodge = (parent, t, { tip, ...extra } = {}) => { t.parent = parent; parent.guests.push(t); if (tip) t.attrs.tip = 1; return Object.assign(t, extra); };
/** The same outline in small steps, so that it can bend. */
const fine = (pts, closed) => [...pts, ...(closed ? [pts[0]] : [])].flatMap((p, i, all) => (i ? Array.from({ length: 12 }, (_, k) => p.map((v, j) => all[i - 1][j] + ((v - all[i - 1][j]) * (k + 1)) / 12)) : [p]));
const inside = (kind, list, said) => { const t = new Thing('g', {}, { kind, said }); list.forEach((k) => t.add(k)); t.base = union(list.map((k) => k.box)); return t; };

// ── Exact numbers ─────────────────────────────────────────────────────────────────────────────
const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a));
const exact = (n, d = 1) => { const g = gcd(n, d) * Math.sign(d) || 1; return { n: n / g, d: d / g }; };
/** 3, "-7/2" or 0.25 as a fraction; null for anything with letters in it. */
function fraction(v) {
  const s = String(v?.d ? `${v.n}/${v.d}` : v).replace(/\s|−/g, (c) => (c === '−' ? '-' : '')), t = /^(-?)\\[td]?frac\{(-?\d+)\}\{(\d+)\}$/.exec(s), m = t ? [0, `${t[1]}${t[2]}`, t[3]] : /^(-?\d*\.?\d+)(?:\/(\d*\.?\d+))?$/.exec(s);
  if (!m) return null;
  const k = 10 ** Math.max(...[m[1], m[2] || ''].map((x) => (x.split('.')[1] || '').length));
  return exact(Math.round(Number(m[1]) * k), Math.round(Number(m[2] || 1) * k));
}
const asTex = (v) => { const q = fraction(v); return q ? (q.d === 1 ? String(q.n) : `${q.n < 0 ? '-' : ''}\\tfrac{${Math.abs(q.n)}}{${q.d}}`) : String(v); };

// ── Matrix ────────────────────────────────────────────────────────────────────────────────────
class Matrix extends Thing {
  constructor(rows, { size = 58, color: c = 'ink', augmented = 0, bars = false, spread = 1, cell = 0, label = null }) {
    super('g', {}, { kind: 'matrix' });
    if (!Array.isArray(rows?.[0]) || rows.some((r) => r.length !== rows[0].length)) throw new Error('matrix() needs rows of the same length: [[1, 2], [3, 4]]');
    Object.assign(this, { size, spread, cell, augmented, bars, label, pace: 0.9 });
    this.cells = rows.map((r) => r.map((v) => { const t = written('math', asTex(v), { size, color: c, at: [0, 0] }); t.value = v; return this.add(t); }));
    this.sides = ['l', 'r', ...(augmented ? ['bar'] : [])].map(() => { const t = shape('M 0 0 L 0 1 L 0 2 L 0 3', { color: bars ? c : c === 'ink' ? 'grey' : c, stroke: 4 }); t.attrs.rail = 1; return this.add(t); });
    this.extra = { ...(bars && { bars: 1 }), ...(label != null && { label: String(label) }) };
    if (label != null) this.tag = this.add(written('math', `${label} =`, { size, color: c, at: [0, 0] }));
    this.fit((t, x, y) => { t.p.x += x - t.cx; t.p.y += y - t.cy; t.start = { ...t.p }; }, (t, d) => { t.attrs.d = d; });
  }
  /** Where every entry and bracket goes, for entries as wide as they are now. */
  fit(put, bracket) {
    const { size, cells } = this, high = Math.max(size * 1.45, ...cells.flat().map((t) => t.base.bottom - t.base.top + size * 0.5)), space = size * 0.85 * this.spread;
    const wide = cells[0].map((_, j) => Math.max(size * 0.55, this.cell, ...cells.map((r) => r[j].base.right - r[j].base.left)));
    let x = 0;
    const at = wide.map((w, j) => { const m = x + w / 2; x += w + space * (this.augmented && j === this.augmented - 1 ? 1.7 : 1); return m; });
    const W0 = x - space, top = -high / 2, bottom = high * (cells.length - 0.5), pad = size * 0.42, lip = this.bars ? 0 : size * 0.2;
    const shiftX = this.origin == null ? 0 : this.origin - W0 / 2; this.origin ??= W0 / 2;
    cells.forEach((r, i) => r.forEach((t, j) => put(t, at[j] + shiftX, i * high)));
    const side = (X, l) => `M ${round(X + l)} ${round(top)} L ${round(X)} ${round(top)} L ${round(X)} ${round(bottom)} L ${round(X + l)} ${round(bottom)}`;
    bracket(this.sides[0], side(shiftX - pad, lip)); bracket(this.sides[1], side(shiftX + W0 + pad, -lip));
    if (this.augmented) { const X = shiftX + (at[this.augmented - 1] + wide[this.augmented - 1] / 2 + at[this.augmented] - wide[this.augmented] / 2) / 2; bracket(this.sides[2], side(X, 0)); }
    const named = this.tag ? this.tag.base.right - this.tag.base.left : 0, left = shiftX - pad - (named && named + size * 0.3);
    if (named) put(this.tag, left + named / 2, (top + bottom) / 2);
    this.base = { left: left - 2, right: shiftX + W0 + pad + 2, top: top - 2, bottom: bottom + 2 };
    this.high = high; this.said = `${named ? `${this.label} = ` : ''}[${cells.map((r) => r.map((t) => String(t.value?.d > 1 ? `${t.value.n}/${t.value.d}` : t.value?.n ?? t.value)).join(' ')).join('; ')}]`;
  }
  at(i, j) { const t = this.cells[i]?.[j]; if (!t) throw new Error(`at(${i}, ${j}): rows are 0 to ${this.cells.length - 1}, columns 0 to ${this.cells[0].length - 1}`); return t; }
  row(i) { this.at(i, 0); return group(this.cells[i]); }
  col(j) { this.at(0, j); return group(this.cells.map((r) => r[j])); }
  /** The entries as they are now, as text ("3", "-7/2"). */
  get values() { return this.cells.map((r) => r.map((t) => { const q = fraction(t.value); return q ? (q.d === 1 ? String(q.n) : `${q.n}/${q.d}`) : String(t.value); })); }
  /** Changes entries: put(1, 0, 5), or put([[i, j, value], …]) at once. The columns make room. */
  put(i, j, value, opts) {
    const list = Array.isArray(i) ? i : [[i, j, value]], o = Array.isArray(i) ? j : opts;
    step(o, 0.9, (x) => together(() => {
      for (const [a, b, v] of list) { const t = this.at(a, b); t.value = v; t.become(asTex(v), { dur: x.dur, delay: x.delay }); }
      this.settleIn(x);
    }));
    return this;
  }
  settleIn(o) {
    this.opening ??= this.said; // what it said before the first change
    this.fit((t, x, y) => {
      const dx = x - t.p.x - (t.base.left + t.base.right) / 2, dy = y - t.pivot[1] - t.p.y;
      if (Math.abs(dx) > 0.5) t.go('x', t.p.x + dx, o);
      if (Math.abs(dy) > 0.5) t.go('y', t.p.y + dy, o);
    }, (t, d) => t.go('d', d, o));
    this.go('said', this.said, { ...o, dur: 0 });
  }
  /** Row `to` gets `k` times row `from` added to it, worked out exactly: a copy of the row goes over and joins it. */
  addRow(to, k, from, { color: c = 'yellow', dur = 2 } = {}) {
    const sum = this.cells[to].map((t, j) => {
      const [a, b, q] = [t.value, this.at(from, j).value, k].map(fraction);
      if (!a || !b || !q) throw new Error('addRow() works out numbers; for letters write the new entries with put()');
      return exact(a.n * b.d * q.d + q.n * b.n * a.d, a.d * b.d * q.d);
    });
    const q = fraction(k), ghost = this.row(from).copy();
    together(() => { ghost.pieces.forEach((g, j) => { const b = fraction(this.at(from, j).value); g.become(asTex(exact(b.n * q.n, b.d * q.d)), { dur: dur * 0.35 }); }); ghost.set({ color: c }, { dur: dur * 0.35 }); });
    const [, y] = [0, this.at(to, 0).cy - this.at(from, 0).cy];
    ghost.move({ dy: y }, { dur: dur * 0.35 });
    together(() => { ghost.hide({ dur: dur * 0.15 }); this.put(sum.map((v, j) => [to, j, v]), { dur: dur * 0.3 }); });
    return this;
  }
  scaleRow(i, k, opts) { const q = fraction(k); return this.put(this.cells[i].map((t, j) => { const a = fraction(t.value); if (!a || !q) throw new Error('scaleRow() works out numbers'); return [i, j, exact(a.n * q.n, a.d * q.d)]; }), opts); }
  /** Covers the row and the column of an entry. What is left over comes back as a group; uncover() brings the rest back. */
  cover(i, j, { color: c = 'blue' } = {}) {
    this.at(i, j); this.uncover({ dur: 0.2 });
    const rest = this.cells.flatMap((r, a) => (a === i ? [] : r.filter((_, b) => b !== j))), gone = this.cells.flatMap((r, a) => r.filter((_, b) => (a === i) !== (b === j)));
    this.covered = { gone, marks: null }; const marks = [];
    together(() => { group(gone).set({ opacity: 0.16 }); marks.push(this.cells[i][j].mark('yellow', { opacity: 0.32 }), ...rest.map((t) => t.mark(c, { opacity: 0.32 }))); });
    this.covered.marks = marks; return group(rest);
  }
  uncover(opts) { if (this.covered) { const { gone, marks } = this.covered; this.covered = null; together(() => { group(gone).set({ opacity: 1 }, opts); group(marks).hide(opts); }); } return this; }
  swapRows(i, j, opts) {
    this.at(i, 0); this.at(j, 0); [this.cells[i], this.cells[j]] = [this.cells[j], this.cells[i]];
    step(opts, 1, (o) => this.settleIn(o));
    return this;
  }
}
const matrix = (rows, { name, ...o } = {}) => { only(o, 'matrix()', 'size, color, augmented, bars, spread, cell, label'); const m = new Matrix(rows, o); m.name = name ?? o.label; return m.place(placed(o) ? o : home); };

// ── Axes ──────────────────────────────────────────────────────────────────────────────────────
const nice = (span, n) => { const raw = span / n, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p; return p * (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10); };
const steps = (a, b, by) => { const out = []; for (let i = Math.ceil(a / by - 1e-9); i * by <= b + by * 1e-9; i++) out.push(Number((i * by).toPrecision(12))); return out; };
class Axes extends Thing {
  constructor({ x = [-5, 5], y = [-5, 5], width = 780, height = 640, equal = false, ticks = true, labels = ['x', 'y'], size = 28 }) {
    super('g', {}, { kind: 'axes' });
    if (x[1] <= x[0] || y[1] <= y[0]) throw new Error('axes() needs x: [from, to] and y: [from, to]');
    if (equal) { const k = Math.min(width / (x[1] - x[0]), height / (y[1] - y[0])); width = k * (x[1] - x[0]); height = k * (y[1] - y[0]); }
    Object.assign(this, { x, y, w: width, h: height, pace: 0.9, how: 'write' });
    const px = this.px.bind(this), ox = Math.max(x[0], Math.min(x[1], 0)), oy = Math.max(y[0], Math.min(y[1], 0)), list = [], put = (t) => { list.push(t); return t; };
    put(arrow(px(x[0], oy), px(x[1], oy), { color: 'grey', stroke: 3, pad: 0 })); put(arrow(px(ox, y[0]), px(ox, y[1]), { color: 'grey', stroke: 3, pad: 0 }));
    if (ticks) for (const [k, [a, b], n] of [[0, x, width / 110], [1, y, height / 90]]) for (const v of steps(a, b, typeof ticks === 'number' ? ticks : Math.max(nice(b - a, n), b - a >= 3 ? 1 : 0))) {
      if (Math.abs(v - (k ? oy : ox)) < 1e-9 || v > b - (b - a) * 0.04) continue;
      const q = k ? px(ox, v) : px(v, oy), d = k ? `M ${q[0] - 7} ${q[1]} L ${q[0] + 7} ${q[1]}` : `M ${q[0]} ${q[1] - 7} L ${q[0]} ${q[1] + 7}`;
      put(shape(d, { color: 'grey', stroke: 2.5 })); put(written('math', String(v), { size, color: 'grey', at: k ? [q[0] - 14 - String(v).length * size * 0.28, q[1]] : [q[0], q[1] + 12 + size * 0.5] }));
    }
    const [end, tip] = [px(x[1], oy), px(ox, y[1])], big = size * 1.25;
    if (labels?.[0]) put(written('math', labels[0], { size: big, color: 'grey', left: end[0] + 14, cy: end[1] }));
    if (labels?.[1]) put(written('math', labels[1], { size: big, color: 'grey', cx: tip[0], bottom: tip[1] - 10 }));
    this.base = union(list.map((k) => k.box)); list.forEach((k) => { k.attrs.quiet = 1; this.add(k); }); this.said = `axes ${labels?.[0] || 'x'} ${x.join('…')}, ${labels?.[1] || 'y'} ${y.join('…')}`;
    this.extra = { axes: { x, y, w: width, h: height, ...(ticks && { numbers: 1 }) } }; this.attrs.frame = [round(width), round(height)];
  }
  px(x, y) { return [round(((num(x, 'x') - this.x[0]) / (this.x[1] - this.x[0])) * this.w), round((1 - (num(y, 'y') - this.y[0]) / (this.y[1] - this.y[0])) * this.h)]; }
  /** The point (x, y) of the graph, on the stage. */
  pt(x, y) { return this.out(this.px(...(Array.isArray(x) ? x : [x, y]))); }
  /** The graph of a function; it stops where the function leaves the axes. */
  plot(f, { from = this.x[0], to = this.x[1], color: c = 'blue', stroke = 6, ...o } = {}) {
    const runs = [[]], n = 240, tall = this.y[1] - this.y[0];
    for (let i = 0; i <= n; i++) {
      const x = from + ((to - from) * i) / n, y = f(x), last = runs.at(-1);
      const ok = Number.isFinite(y) && y <= this.y[1] + tall * 0.02 && y >= this.y[0] - tall * 0.02, jump = last.length && Math.abs(y - last.at(-1)[1]) > tall * 0.8;
      if (ok && !jump) last.push([x, y]); else if (last.length) runs.push(ok ? [[x, y]] : []);
    }
    const parts = runs.filter((r) => r.length > 1);
    if (!parts.length) throw new Error(`plot(): the function is nowhere inside y from ${this.y[0]} to ${this.y[1]}`);
    return lodge(this, cut(shape(parts.map((r) => pathOf(r.map((p) => this.px(...p)))).join(' '), { color: c, stroke, kind: 'graph', ...o })), { data: parts.length === 1 ? parts[0] : null });
  }
  line(a, b, { color: c = 'ink', ...o } = {}) { return this.drawn([a, b], { color: c, ...o }); }
  polygon(pts, { color: c = 'blue', fill = c, opacity = 0.35, stroke = 0, ...o } = {}) { return this.drawn(pts, { color: c, fill, opacity, stroke, ...o }, true); }
  drawn(pts, o, closed = false) { return lodge(this, cut(shape(pathOf(pts.map((p) => this.px(...p)), closed), o)), { data: pts, closed }); }
  curve(f, [a, b], { color: c = 'blue', stroke = 6, ...o } = {}) {
    const pts = Array.from({ length: 121 }, (_, i) => f(a + ((b - a) * i) / 120));
    return lodge(this, cut(shape(pathOf(pts.map((p) => this.px(...p))), { color: c, stroke, kind: 'graph', ...o })), { data: pts });
  }
  /** What lies between a function and the axis, or between two functions. */
  area(f, { from = this.x[0], to = this.x[1], under = () => 0, color: c = 'blue', opacity = 0.3, ...o } = {}) {
    const xs = Array.from({ length: 81 }, (_, i) => from + ((to - from) * i) / 80), pts = [...xs.map((x) => [x, f(x)]), ...xs.toReversed().map((x) => [x, under(x)])];
    const t = this.drawn(pts, { fill: c, stroke: 0, opacity, behind: true, ...o }, true);
    t.how = 'fade'; return t;
  }
  arrow(a, b, { color: c = 'orange', stroke = 7, ...o } = {}) { return lodge(this, arrow(this.px(...a), this.px(...b), { color: c, stroke, pad: 0, ...o }), { data: [a, b], tip: true }); }
  /** A vector [x, y] from the origin, or from a point. */
  vector(v, { from = [0, 0], ...o } = {}) { return this.arrow(from, [from[0] + v[0], from[1] + v[1]], o); }
  dot(x, y, { color: c = 'yellow', r = 11, ...o } = {}) { return lodge(this, dot(this.px(x, y), { color: c, r, ...o }), { data: [[x, y]], tip: true }); }
  /** Words or TeX ($…$) beside a point of the graph, where there is room when it is shown; or always on one side: right, left, above, below, center. */
  label(str, [x, y], { side = null, size = 36, gap = 16, color: c = 'ink', ...o } = {}) {
    const [a, b] = this.px(x, y);
    if (!side) { const t = lodge(this, written('text', str, { size, color: c, ...o, at: [a, b] }), { spot: [x, y] }); t.near = { at: () => this.pt(x, y) }; return t; }
    const p = { right: { left: a + gap, cy: b }, left: { right: a - gap, cy: b }, above: { cx: a, bottom: b - gap }, below: { cx: a, top: b + gap }, center: { at: [a, b] } }[side];
    if (!p) throw new Error('label(): side is right, left, above, below or center');
    return lodge(this, written('text', str, { size, color: c, ...o, ...p }), { spot: [x, y] });
  }
  /** Small arrows showing a field (x, y) → [u, v]. */
  field(f, { step: by = null, color: c = 'blue', scale = null, max = null } = {}) {
    const s = by || nice(this.x[1] - this.x[0], 9), spots = steps(this.x[0] + s / 2, this.x[1], s).flatMap((x) => steps(this.y[0] + s / 2, this.y[1], s).map((y) => [x, y, ...f(x, y)]));
    const pts = spots.filter((p) => p.every(Number.isFinite) && Math.hypot(p[2], p[3]) > 1e-9), big = max || Math.max(...pts.map((p) => Math.hypot(p[2], p[3]))), k = scale || (0.85 * s) / big;
    return group(pts.map(([x, y, u, v]) => { const n = Math.min(1, big / Math.hypot(u, v)); return this.arrow([x, y], [x + u * k * n, y + v * k * n], { color: c, stroke: 4, opacity: 0.45 + 0.55 * Math.min(1, Math.hypot(u, v) / big) }); }));
  }
  /** The lines of the grid, as things of their own: transform() bends them. They go on beyond the edge, where they are not seen,
   *  so that the plane is still full of them when it has shrunk or turned. */
  grid({ step: by = null, color: c = 'faint', stroke = 2 } = {}) {
    const s = by || nice(this.x[1] - this.x[0], 10), wide = ([a, b]) => [a - (b - a) / 2, b + (b - a) / 2], [x0, x1] = wide(this.x), [y0, y1] = wide(this.y);
    const list = [...steps(x0, x1, s).map((x) => [[x, y0], [x, y1]]), ...steps(y0, y1, s).map((y) => [[x0, y], [x1, y]])].map((ends) => this.drawn(ends, { color: c, stroke, behind: true }));
    list.forEach((t) => { t.attrs.quiet = 1; });
    return group(list);
  }
  /** Moves everything drawn in the axes by a matrix [[a, b], [c, d]] or a function (x, y) → [x, y]: the plane bends as you watch.
   *  One transform follows on another, and inside over() each moment starts from where things stood when that began; `fresh` starts
   *  from where each thing was drawn, whatever happened since. */
  transform(m, { fresh = false, ...opts } = {}) {
    const f = typeof m === 'function' ? m : (x, y) => [m[0][0] * x + m[0][1] * y, m[1][0] * x + m[1][1] * y];
    step(opts, 2, (o) => { for (const t of this.guests) {
      if (t.data) {
        t.first ||= t.data;
        if (typeof m === 'function' && t.attrs.cut && t.data.length < 12) {
          [t.first, t.data] = [t.first, t.data].map((pts) => fine(pts, t.closed));
          if (o.dur) t.go('d', pathOf(t.data.map((p) => this.px(...p)), t.closed), { ...o, dur: 0 });
        }
        t.data = (fresh ? t.first : began(t, t.data)).map((p) => f(...p)); const px = t.data.map((p) => this.px(...p));
        if (t.kind === 'dot') { t.go('x', px[0][0] - t.pivot[0], o); t.go('y', px[0][1] - t.pivot[1], o); } else if (t.type === 'a') t.go('pts', px, o); else t.go('d', pathOf(px, t.closed), o);
        if (t.kind !== 'dot') { const xs = px.map((p) => p[0]), ys = px.map((p) => p[1]); t.base = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }; }
      } else if (t.spot) { t.first ||= t.spot; const a = this.px(...t.spot), b = this.px(...(t.spot = f(...(fresh ? t.first : began(t, t.spot))))); t.go('x', t.p.x + b[0] - a[0], o); t.go('y', t.p.y + b[1] - a[1], o); }
    } });
    return this;
  }
}
const axes = ({ name, ...o } = {}) => { only(o, 'axes()', 'x, y, width, height, equal, ticks, labels, size'); const t = new Axes(o); t.name = name; return t.place(placed(o) ? o : home); };

// ── Space ─────────────────────────────────────────────────────────────────────────────────────
const three = (p, what = 'a point in space') => { if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) throw new Error(`${what} is [x, y, z], not ${JSON.stringify(p)}`); return p; };
const minus = (a, b) => a.map((v, i) => v - b[i]), plus = (a, b, k = 1) => a.map((v, i) => v + b[i] * k), size3 = (v) => Math.hypot(...v), unit3 = (v) => v.map((x) => x / (size3(v) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix = (c, k) => `#${[1, 3, 5].map((i) => Math.round(Math.min(255, parseInt(color(c).slice(i, i + 2), 16) * k)).toString(16).padStart(2, '0')).join('')}`;
class Space extends Thing {
  constructor({ az = 30, el = 22, unit = 130, size = 2.6, at = home.at }) {
    super('s', { at: pointOf(at), unit }, { kind: 'space', said: 'a view in space' });
    Object.assign(this.p, { az, el }); this.start = { ...this.p }; this.reach = size; this.pace = 0.01;
    const [x, y] = this.attrs.at, r = size * unit; this.base = { left: x - r, right: x + r, top: y - r, bottom: y + r };
    this.show('now');
  }
  get see() { return projector({ az: this.p.az, el: this.p.el, ...this.attrs }); }
  /** The point (x, y, z), on the stage as it is seen now. */
  pt(...p) { return this.out(this.see(three(p.flat()))); }
  solid(t, q3, extra = {}) {
    t.attrs = { ...t.attrs, q3: q3.map((p) => three(p).map((v) => round(v, 1000))), ...extra };
    delete t.attrs.d; delete t.attrs.pts;
    const b = boxOf(q3.map(this.see));
    t.base = { left: b.left - 4, right: b.right + 4, top: b.top - 4, bottom: b.bottom + 4 };
    return lodge(this, t);
  }
  line(...a) { const o = Array.isArray(a.at(-1)) ? {} : a.pop(), pts = a.length === 1 ? a[0] : a; return this.solid(shape('M 0 0 L 1 1', o), pts, o.closed ? { closed: 1 } : {}); }
  curve(f, [a, b], { color: c = 'blue', stroke = 6, steps: n = 90, ...o } = {}) { return this.line(Array.from({ length: n + 1 }, (_, i) => f(a + ((b - a) * i) / n)), { color: c, stroke, ...o }); }
  arrow(a, b, { color: c = 'orange', stroke = 7, ...o } = {}) { return this.solid(arrow([0, 0], [100, 0], { color: c, stroke, ...o }), [a, b]); }
  vector(v, { from = [0, 0, 0], ...o } = {}) { return this.arrow(from, plus(from, three(v, 'a vector')), o); }
  polygon(pts, { color: c = 'blue', opacity = 0.35, stroke = 0, ...o } = {}) { const t = this.solid(shape('M 0 0 L 1 1', { fill: c, color: c, stroke, opacity, ...o }), pts, { closed: 1 }); t.how = 'fade'; return t; }
  /** A flat piece through a point, across a normal. */
  plane({ point = [0, 0, 0], normal = [0, 0, 1], size: s = 1.6, ...o } = {}) {
    const n = unit3(normal), u = unit3(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)), v = cross(n, u);
    return this.polygon([[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => plus(plus(point, u, a * s), v, b * s)), { stroke: 3, ...o });
  }
  /** A surface (u, v) → [x, y, z], in shaded tiles. */
  surface(f, { u = [0, 1], v = [0, 1], tiles = [16, 16], color: c = 'blue', opacity = 0.75 } = {}) {
    const [n, m] = tiles, at = (i, j) => three(f(u[0] + ((u[1] - u[0]) * i) / n, v[0] + ((v[1] - v[0]) * j) / m)), list = [];
    if (n * m > 900) throw new Error('surface(): at most 900 tiles');
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
      const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)], face = unit3(cross(minus(q[2], q[0]), minus(q[3], q[1])));
      const shade = mix(c, 0.55 + 0.45 * Math.abs(face[0] * 0.35 + face[1] * 0.25 + face[2] * 0.9)); // lit from above
      list.push(this.polygon(q, { fill: shade, color: shade, stroke: 1, opacity }));
    }
    return group(list);
  }
  pinned(t, p, extra = {}) { t.attrs = { ...t.attrs, pin: three(p), ...extra }; return lodge(this, t); }
  /** A ball. wire: only its outline, equator and a meridian, for a surface you look into. */
  sphere(p = [0, 0, 0], r = 1, { color: c = 'blue', opacity = null, wire = false, ...o } = {}) {
    const R = r * this.attrs.unit, ring = (f) => this.curve((a) => plus(p, f(Math.cos(a) * r, Math.sin(a) * r)), [0, 2 * Math.PI], { color: c, stroke: 2.5, steps: 48, opacity: 0.55 });
    const ball = this.pinned(shape(ellipsePath(0, 0, R, R), wire ? { color: c, fill: c, stroke: 3.5, opacity: 1, ...o } : { fill: c, stroke: 0, ...o }), p, wire ? {} : { ball: 1 });
    ball.how = 'fade'; if (opacity != null) { ball.p.o = opacity; ball.start.o = opacity; }
    if (!wire) return ball;
    ball.p.f = ball.start.f = mix(c, 0.35); ball.p.o = ball.start.o = opacity ?? 0.4;
    return group(ball, ring((a, b) => [a, b, 0]), ring((a, b) => [a, 0, b]));
  }
  dot(p, { color: c = 'yellow', r = 10, ...o } = {}) { return this.pinned(dot([0, 0], { color: c, r, ...o }), p); }
  /** Words or TeX ($…$) at a point; it always faces the student. */
  label(str, p, { side = 'right', size = 38, gap = 14, color: c = 'ink', ...o } = {}) {
    const w = { right: { left: gap, cy: 0 }, left: { right: -gap, cy: 0 }, above: { cx: 0, bottom: -gap }, below: { cx: 0, top: gap }, center: { at: [0, 0] } }[side];
    if (!w) throw new Error('label(): side is right, left, above, below or center');
    return this.pinned(written('text', str, { size, color: c, ...o, ...w }), p, { front: 1 });
  }
  axes({ length = this.reach * 0.9, labels = ['x', 'y', 'z'], color: c = 'grey' } = {}) {
    const along = (k, far) => [0, 1, 2].map((i) => (i === k ? far : 0));
    return group([0, 1, 2].flatMap((k) => [this.arrow([0, 0, 0], along(k, length), { color: c, stroke: 4 }), labels?.[k] && this.label(`$${labels[k]}$`, along(k, length * 1.1), { side: 'center', color: c })]));
  }
  /** Small arrows of a field [x, y, z] → [u, v, w] at these points. */
  field(f, points, { color: c = 'blue', scale = 1, ...o } = {}) { return group(points.map((p) => this.arrow(p, plus(p, f(p), scale), { color: c, stroke: 5, ...o }))); }
  /** Turns the view: { az: around, el: above }, in degrees. */
  turn({ az = this.p.az, el = this.p.el }, opts) { step(opts, 2, (o) => { this.go('az', num(az, 'az'), o); this.go('el', num(el, 'el'), o); }); return this; }
}
const space = ({ name, ...o } = {}) => { only(o, 'space()', 'az, el, unit, size'); const t = new Space(o); t.name = name; return t; };

// ── Tables, code, circuits ────────────────────────────────────────────────────────────────────
function table(rows, { size = 36, header = true, spread = 56, name, ...w } = {}) {
  only(w, 'table()', 'size, header, spread, name');
  const cells = rows.map((r, i) => r.map((s) => written('text', String(s), { size, bold: header && !i, color: header && !i ? 'grey' : 'ink', left: 0, top: 0 }))), n = Math.max(...rows.map((r) => r.length)), high = size * 1.75;
  let x = 0; const at = Array.from({ length: n }, (_, j) => { const from = x; x += Math.max(...cells.map((r) => r[j]?.width || 0)) + spread; return from; });
  cells.forEach((r, i) => r.forEach((t, j) => t.place({ left: at[j], cy: i * high })));
  const t = inside('table', [...cells[0], ...(header ? [shape(`M 0 ${high / 2} L ${x - spread} ${high / 2}`, { color: 'faint', stroke: 3 })] : []), ...cells.slice(1).flat()], rows.map((r) => r.join(' | ')).join('; '));
  Object.assign(t, { cells, name, pace: Math.min(1.8, 0.4 + rows.length * 0.2), at: (i, j) => cells[i][j], row: (i) => group(cells[i]), col: (j) => group(cells.map((r) => r[j]).filter(Boolean)) });
  return t.place(placed(w) ? w : home);
}
/** Program code; line(n) is one line of it, counted from 1. */
function code(src, { size = 34, name, color: c = 'ink', ...w } = {}) {
  only(w, 'code()', 'size, color, name');
  const lines = String(Array.isArray(src) ? src.join('\n') : src).replace(/^\n+|\s+$/g, '').split('\n'), list = lines.map((s, i) => (s.trim() ? written('text', s, { size, color: c, font: 'mono', plain: true, left: 0, cy: i * size * 1.55 }) : null));
  lines.forEach((s, i) => list[i]?.place({ left: (s.length - s.trimStart().length) * size * 0.6, cy: i * size * 1.55 }));
  const t = inside('code', list.filter(Boolean), lines.join('\n'));
  Object.assign(t, { name, pace: Math.min(2, 0.4 + lines.length * 0.15), line: (n) => { if (!list[n - 1]) throw new Error(`line(${n}): there are ${lines.length} lines`); return list[n - 1]; } });
  return t.place(placed(w) ? w : home);
}
/** A calculation that grows downwards in its region. add(tex, why): the next line, the reason for it small underneath; the lines
 *  before it step back, and the oldest leave when there is no more room. Returns the new line, a formula like any other. */
function working({ inside: region, size = 64, gap = 44, ...w } = {}) {
  only(w, 'working()', 'size, gap');
  if (!Array.isArray(region)) throw new Error('working() needs its region: { inside: [left, top, right, bottom] }');
  const [left, top, right, bottom] = region, there = [];
  const add = (src, why = '', opts) => {
    const f = written('math', src, { size, left, top }), said = why && written('text', why, { size: 38, color: 'grey', width: right - left, left, top }), piece = said ? group(f, said) : f;
    f.shrinkInto({ left, right, top, bottom }); f.place({ left, top }); if (said) said.place({ left, top: f.bottom + 24 });
    const last = there.at(-1), gone = [];
    let y = last ? last.bottom + gap : top;
    while (there.length && y + piece.height > bottom) { const x = there.shift(); y = there.length ? y - (there[0].top - x.top) : top; gone.push(x); }
    together(() => { gone.forEach((x) => x.hide()); if (gone.length && there.length) group(there).move({ top }); last?.set({ opacity: 0.5 }); });
    piece.place({ left, top: y }); there.push(piece);
    f.show(opts); said?.show?.('fade');
    return f;
  };
  return { add, get lines() { return [...there]; } };
}
const PARTS = {
  resistor: () => ['M -1.5 0 L -1.25 .55 L -.75 -.55 L -.25 .55 L .25 -.55 L .75 .55 L 1.25 -.55 L 1.5 0', 1.5],
  capacitor: () => ['M -.28 -.95 L -.28 .95 M .28 -.95 L .28 .95', 0.28],
  battery: () => ['M -.24 -.5 L -.24 .5 M .24 -1 L .24 1', 0.24],
  inductor: () => [`M -1.6 0 ${[0, 1, 2, 3].map((i) => `C ${-1.6 + i * 0.8} -.95 ${-0.8 + i * 0.8} -.95 ${-0.8 + i * 0.8} 0`).join(' ')}`, 1.6],
  switch: () => ['M -.9 0 L .75 -.75', 0.9], diode: () => ['M -.6 .6 L -.6 -.6 L .6 0 Z M .6 .6 L .6 -.6', 0.6],
  lamp: () => [`${ellipsePath(0, 0, 0.8, 0.8)} M -.56 -.56 L .56 .56 M -.56 .56 L .56 -.56`, 0.8], source: () => [`${ellipsePath(0, 0, 0.8, 0.8)} M -.45 0 C -.25 -.5 -.1 -.4 0 0 C .1 .4 .25 .5 .45 0`, 0.8],
  spring: () => [`M -1.8 0 ${Array.from({ length: 9 }, (_, i) => `L ${-1.6 + i * 0.4} ${i % 2 ? 0.55 : -0.55}`).join(' ')} L 1.8 0`, 1.8],
};
/** A circuit part between two points, with its wires: resistor, capacitor, battery, inductor, switch, diode, lamp, source, spring. */
function component(kind, a, b, { size = 34, label = null, color: c = 'ink', stroke = 4, side = 1, ...o } = {}) {
  if (!PARTS[kind]) throw new Error(`component(): the kinds are ${Object.keys(PARTS).join(', ')}`);
  const [p, q] = [pointOf(a), pointOf(b)], L = Math.hypot(q[0] - p[0], q[1] - p[1]), u = [(q[0] - p[0]) / L, (q[1] - p[1]) / L], m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], [d, half] = PARTS[kind]();
  const at = (x, y) => [m[0] + u[0] * x * size - u[1] * y * size, m[1] + u[1] * x * size + u[0] * y * size], P = (v) => v.map((n) => round(n, 10)).join(' ');
  const body = d.replace(/(-?[\d.]+)[ ,](-?[\d.]+)/g, (_, x, y) => P(at(Number(x), Number(y))));
  const t = shape(`M ${P(p)} L ${P(at(-half, 0))} ${body} M ${P(at(half, 0))} L ${P(q)}`, { color: c, stroke, kind, ...o });
  if (label == null) return t;
  const l = written('text', label, { size: size * 1.05, color: c, at: at(0, 0) }), far = size * 1.15 + (Math.abs(u[0]) > 0.7 ? l.height / 2 : l.width / 2);
  l.place({ at: [m[0] + u[1] * far * side, m[1] - u[0] * far * side] });
  return group(t, l);
}

Object.assign(globalThis, { matrix, axes, space, table, code, component, working });
