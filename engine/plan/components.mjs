import { createLruCache } from '../shared/fs.mjs';
import { escapeHtml } from '../shared/text.mjs';

const COLOR_NAMES = ['blue', 'orange', 'green', 'purple', 'grey', 'yellow', 'pink', 'ink', 'muted'];
const VAR = { blue: 'var(--q-blue)', orange: 'var(--q-orange)', green: 'var(--q-green)', purple: 'var(--q-purple)',
  grey: 'var(--q-grey)', yellow: 'var(--yellow)', pink: 'var(--pink)', ink: 'var(--ink)', muted: 'var(--muted)' };
const RGB = { blue: '76,180,255', orange: '255,154,61', green: '63,226,155', purple: '207,140,255', grey: '169,169,164',
  yellow: '255,216,74', pink: '255,107,152', ink: '244,244,241', muted: '139,139,134' };
const col = (c, d = 'ink') => VAR[c] || VAR[d];
const tint = (c, a) => `rgba(${RGB[c] || RGB.ink},${a})`;
const textWidth = (s, size, bold = false) => String(s ?? '').length * size * (bold ? 0.6 : 0.55);
const r1 = (x) => Math.round(x * 10) / 10;
const plain = (s) => String(s).replace(/\{[a-z]+\|([^{}]*)\}/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1');

function text(x, y, s, { size = 24, color = 'ink', weight = 400, anchor = 'middle', fill } = {}) {
  if (s === undefined || s === null || s === '') return '';
  return `<text class="f" x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}" font-size="${size}"` +
    `${weight !== 400 ? ` font-weight="${weight}"` : ''} fill="${fill || col(color)}">${escapeHtml(plain(s))}</text>`;
}
const ln = (x1, y1, x2, y2, c, w = 4, ex = '') => `<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" stroke="${col(c)}" stroke-width="${w}"${ex}/>`;
const svgPath = (d, c, w = 5, ex = '') => `<path class="d" d="${d}" fill="none" stroke="${col(c)}" stroke-width="${w}"${ex}/>`;
const cap = (parts, p, cx, y) => { if (p.caption) parts.push(['caption', text(cx, y, p.caption, { size: 24, color: 'yellow' })]); };

function arrow(x1, y1, x2, y2, color, width = 5, head = 16) {
  const a = Math.atan2(y2 - y1, x2 - x1), s = 0.5;
  return svgPath(`M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)} M${r1(x2 - head * Math.cos(a - s))} ${r1(y2 - head * Math.sin(a - s))} L${r1(x2)} ${r1(y2)} L${r1(x2 - head * Math.cos(a + s))} ${r1(y2 - head * Math.sin(a + s))}`, color, width);
}

const haloed = (parts) => parts.map(([n, svg]) => [n, svg.replaceAll('<text class="f"', '<text class="f halo"')]);
function sampleCurve(pts, X, Y, lo, hi) {
  let d = '', pen = false, last = null;
  for (const [x, y] of pts) {
    const ok = Number.isFinite(y) && y >= lo && y <= hi;
    if (ok) { d += `${pen ? 'L' : 'M'}${r1(X(x))} ${r1(Y(y))} `; last = [x, y]; }
    pen = ok;
  }
  return { d: d.trim(), last };
}

const str = { type: 'string', minLength: 1 };
const num = { type: 'number' };
const pos = { type: 'number', exclusiveMinimum: 0 };
const bool = { type: 'boolean' };
const color = { enum: COLOR_NAMES };
const id = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' };
const int = (minimum, maximum) => ({ type: 'integer', ...(minimum != null && { minimum }), ...(maximum != null && { maximum }) });
const arr = (items, minItems, maxItems) => ({ type: 'array', items, ...(minItems != null && { minItems }), ...(maxItems != null && { maxItems }) });
const pair = arr(num, 2, 2);
const obj = (properties, required, extra) => ({ type: 'object', properties, ...(required?.length ? { required } : {}), additionalProperties: false, ...extra });
const lbl = obj({ label: str, color });

export const COMPONENTS = {
  bars: {
    doc: 'Horizontal bars made of coloured segments, to compare amounts (energy budgets, masses, percentages). Optional bracket for a total over the longest bar and a dashed guide at its end. Parts: row0, row1... (label and segments without an id), each segment with an id, total, guide.',
    params: obj({ rows: arr(obj({ label: str, segments: arr(obj({ id, value: pos, label: str, color }, ['value']), 1, 5) }, ['label', 'segments']), 1, 5),
      total: lbl, guide: bool, proportional: bool }, ['rows']),
    example: { rows: [{ label: 'Bomb', segments: [{ value: 74.16, label: 'heat 74.16 kJ', color: 'orange' }] },
      { label: 'Cylinder', segments: [{ value: 72.16, label: 'heat 72.16 kJ', color: 'orange' }, { id: 'work', value: 2, label: 'work 2.00 kJ', color: 'green' }] }],
    total: { label: 'total energy lost: 74.16 kJ', color: 'blue' }, guide: true },
    shownNumbers: (p) => (p.rows || []).flatMap((r) => (r.segments || []).map((s) => s.value)),
    render(p) {
      const labelW = Math.max(...p.rows.map((r) => textWidth(r.label, 28, true))) + 40, W = 620, top = p.total ? 60 : 10, pitch = 120;
      const sums = p.rows.map((r) => r.segments.reduce((a, s) => a + s.value, 0)), max = Math.max(...sums);
      const widths = p.rows.map((r, i) => {
        const target = (sums[i] / max) * W;
        let ws = r.segments.map((s) => (s.value / max) * W);
        if (!p.proportional && r.segments.length > 1) {
          const min = 0.12 * W, small = ws.map((x) => x < min);
          const fixed = small.reduce((a, s) => a + (s ? min : 0), 0), big = ws.reduce((a, x, k) => a + (small[k] ? 0 : x), 0);
          ws = ws.map((x, k) => (small[k] ? min : (x * (target - fixed)) / big));
        }
        return ws;
      });
      const parts = [];
      let below = 0;
      p.rows.forEach((r, i) => {
        const y = top + i * pitch;
        let x = labelW, rowSvg = text(0, y + 36, r.label, { size: 28, weight: 700, anchor: 'start' });
        r.segments.forEach((s, k) => {
          const sw = widths[i][k], c = s.color || 'blue', fits = textWidth(s.label, 26, true) < sw - 16;
          const svg = `<rect class="d" x="${r1(x)}" y="${y}" width="${r1(sw)}" height="54" rx="8" fill="${col(c)}" stroke="${col(c)}"/>` +
            (fits ? text(x + sw / 2, y + 37, s.label, { size: 26, weight: 800, fill: '#000' }) : text(x + sw / 2, y + 92, s.label, { size: 25, weight: 800, color: c }));
          if (!fits && s.label) below = Math.max(below, i);
          if (s.id) parts.push([s.id, svg]); else rowSvg += svg;
          x += sw;
        });
        parts.splice(parts.length - r.segments.filter((s) => s.id).length, 0, [`row${i}`, rowSvg]);
      });
      if (p.total) {
        const c = p.total.color || 'blue';
        parts.push(['total', svgPath(`M${labelW} 46 V30 H${labelW + W} V46`, c, 5) + text(labelW + W / 2, 22, p.total.label, { size: 25, weight: 700, color: c })]);
      }
      const h = top + (p.rows.length - 1) * pitch + (below === p.rows.length - 1 ? 104 : 64);
      if (p.guide) parts.push(['guide', ln(labelW + W, 40, labelW + W, top + (p.rows.length - 1) * pitch + 70, p.total?.color || 'blue', 3, ' class="d" stroke-dasharray="8 6"')]);
      return { w: labelW + W + 20, h, parts };
    },
  },

  number_line: {
    doc: 'A number line with ticks, marked points, shaded intervals and hops (arcs from one value to another, e.g. "+3"). Parts: line, then each point, interval and hop by its id.',
    params: obj({ min: num, max: num, step: pos, label_every: int(1),
      points: arr(obj({ id, value: num, label: str, color, open: bool }, ['id', 'value'])),
      intervals: arr(obj({ id, from: num, to: num, label: str, color }, ['id', 'from', 'to'])),
      hops: arr(obj({ id, from: num, to: num, label: str, color }, ['id', 'from', 'to'])) }, ['min', 'max', 'step']),
    example: { min: -5, max: 5, step: 1, points: [{ id: 'a', value: -2, label: 'start', color: 'blue' }],
      hops: [{ id: 'h', from: -2, to: 3, label: '+5', color: 'green' }] },
    check(p) {
      const errs = [], ticks = (p.max - p.min) / p.step;
      if (!(p.max > p.min)) errs.push({ message: 'max must be greater than min' });
      else if (ticks > 40) errs.push({ message: `${Math.round(ticks)} ticks are too many to read`, fix: `use a step of at least ${+((p.max - p.min) / 40).toPrecision(2)} (or narrow min–max)` });
      const out = [...(p.points || []).map((x) => x.value), ...(p.intervals || []).flatMap((x) => [x.from, x.to]), ...(p.hops || []).flatMap((x) => [x.from, x.to])].filter((v) => v < p.min || v > p.max);
      if (out.length) errs.push({ message: `values outside min–max: ${out.join(', ')}`, fix: 'widen min–max so every marked value is on the line' });
      return errs;
    },
    shownNumbers: (p) => [...(p.points || []).map((x) => x.value), ...(p.intervals || []).flatMap((x) => [x.from, x.to]), ...(p.hops || []).flatMap((x) => [x.from, x.to])],
    render(p) {
      const W = 700, x0 = 40, X = (v) => x0 + ((v - p.min) / (p.max - p.min)) * W, y = 160, n = Math.round((p.max - p.min) / p.step);
      const every = p.label_every || Math.max(1, Math.ceil(n / 8));
      let line = `<g class="d">${ln(x0 - 20, y, x0 + W + 20, y, 'ink', 4)}`, labels = '';
      for (let i = 0; i <= n; i++) {
        const v = +(p.min + i * p.step).toFixed(6), x = X(v), r = i % every ? 8 : 14;
        line += ln(x, y - r, x, y + r, 'muted', 3);
        if (i % every === 0) labels += text(x, y + 46, v, { size: 24, color: 'muted' });
      }
      const rows = [];
      const place = (x, label, size) => {
        const half = textWidth(label, size, true) / 2 + 10, cx = Math.min(Math.max(x, half - 10), W + 70 - half);
        let r = 0;
        while ((rows[r] || []).some(([a, b]) => cx + half > a && cx - half < b)) r++;
        (rows[r] ||= []).push([cx - half, cx + half]);
        return [cx, y + 86 + r * 36];
      };
      const parts = [['line', line + '</g>' + labels]];
      for (const it of p.intervals || []) {
        const c = it.color || 'blue', cx = (X(it.from) + X(it.to)) / 2;
        parts.push([it.id, `<rect class="f" x="${r1(Math.min(X(it.from), X(it.to)))}" y="${y - 10}" width="${r1(Math.abs(X(it.to) - X(it.from)))}" height="20" rx="10" fill="${tint(c, 0.55)}"/>` +
          text(...place(cx, it.label, 24), it.label, { size: 24, color: c, weight: 700 })]);
      }
      for (const h of p.hops || []) {
        const c = h.color || 'green', a = X(h.from), b = X(h.to), m = (a + b) / 2, rise = Math.min(110, 30 + Math.abs(b - a) / 3), dir = Math.sign(b - a) || 1;
        parts.push([h.id, svgPath(`M${r1(a)} ${y - 18} Q${r1(m)} ${r1(y - 18 - 2 * rise)} ${r1(b)} ${y - 18} M${r1(b - dir * 14)} ${y - 34} L${r1(b)} ${y - 18} L${r1(b - dir * 2)} ${y - 38}`, c) +
          text(m, y - 28 - rise, h.label, { size: 26, weight: 800, color: c })]);
      }
      for (const pt of p.points || []) {
        const c = pt.color || 'yellow', cx = X(pt.value), [lx, ly] = place(cx, pt.label, 24);
        const leader = ly > y + 86 ? ln(cx, y + 14, cx, ly - 24, c, 2, ' class="f" stroke-dasharray="4 4"') : '';
        parts.push([pt.id, `<circle class="f" cx="${r1(cx)}" cy="${y}" r="12" fill="${pt.open ? 'var(--bg)' : col(c)}" stroke="${col(c)}" stroke-width="4"/>${leader}` +
          text(lx, ly, pt.label, { size: 24, color: c, weight: 700 })]);
      }
      return { w: W + 80, h: y + 104 + Math.max(0, rows.length - 1) * 36, parts };
    },
  },

  graph: {
    doc: 'Axes with function curves (expressions in x, e.g. "2*x^2 - 3", "sin(x)", "exp(-x/2)", or data points), optional shaded area or Riemann rectangles under a curve, and marked points with dashed guides to the axes. Parts: axes, shade (if shade), then each curve and point by its id.',
    params: obj({ x: pair, y: pair, x_label: str, y_label: str,
      curves: arr(obj({ id, expr: str, data: arr(pair), label: str, color, dashed: bool }, ['id'])),
      points: arr(obj({ id, x: num, y: num, label: str, color, guides: bool }, ['id', 'x', 'y'])),
      shade: obj({ from: num, to: num, curve: str, rectangles: int(1, 40), color, label: str }, ['from', 'to']) }, ['x', 'y']),
    example: { x: [-1, 4], y: [-4, 6], x_label: 'x', y_label: 'y', curves: [{ id: 'f', expr: 'x^2 - 2*x - 3', label: 'y = x² − 2x − 3', color: 'blue' }],
      points: [{ id: 'root', x: 3, y: 0, label: 'root x = 3', color: 'yellow' }] },
    check(p) {
      const errs = [];
      if (!(p.x[1] > p.x[0]) || !(p.y[1] > p.y[0])) errs.push({ message: 'x and y ranges must be [low, high]' });
      for (const c of p.curves || []) {
        if (!c.expr && !c.data) errs.push({ message: `curve "${c.id}" needs expr or data` });
        if (c.expr) {
          try { parseExpr(c.expr); } catch (e) { errs.push({ message: e.message }); }
          const other = exprNames(c.expr).filter((n) => n !== 'x');
          if (other.length) errs.push({ message: `curve "${c.id}" uses ${other.join(', ')}; a curve is a function of x only`, fix: 'write the numbers into the expression' });
        }
      }
      if (p.shade) {
        if (!(p.shade.to > p.shade.from)) errs.push({ message: 'shade.to must be greater than shade.from' });
        if (p.shade.curve && !(p.curves || []).some((c) => c.id === p.shade.curve)) errs.push({ message: `shade references unknown curve "${p.shade.curve}"` });
      }
      return errs;
    },
    shownNumbers: (p) => [...(p.points || []).flatMap((x) => [x.x, x.y]), ...(p.curves || []).flatMap((x) => (x.data || []).flat()), ...(p.shade ? [p.shade.from, p.shade.to] : [])],
    render(p) {
      const W = 680, H = 420, L = 70, T = 30, [xa, xb] = p.x, [ya, yb] = p.y;
      const X = (v) => L + ((v - xa) / (xb - xa)) * W, Y = (v) => T + H - ((v - ya) / (yb - ya)) * H;
      const tickStep = (a, b) => { const raw = (b - a) / 6, e = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 5, 10].map((m) => m * e).find((s) => s >= raw); };
      const ax = Math.min(Math.max(0, ya), yb), ay = Math.min(Math.max(0, xa), xb);
      let axes = `<g class="d">${ln(L, Y(ax), L + W + 10, Y(ax), 'ink', 3)}${ln(X(ay), T + H, X(ay), T - 10, 'ink', 3)}</g>`;
      const sx = tickStep(xa, xb), sy = tickStep(ya, yb);
      for (let v = Math.ceil(xa / sx) * sx; v <= xb + 1e-9; v += sx) if (Math.abs(v - ay) > 1e-9 && v > xa + 1e-9) axes += text(X(v), Y(ax) + 30, +v.toFixed(6), { size: 20, color: 'muted' });
      for (let v = Math.ceil(ya / sy) * sy; v <= yb + 1e-9; v += sy) if (Math.abs(v - ax) > 1e-9) axes += text(X(ay) - 10, Y(v) + 7, +v.toFixed(6), { size: 20, color: 'muted', anchor: 'end' });
      axes += text(L + W + 18, Y(ax) + 8, p.x_label, { size: 24, anchor: 'start', weight: 700 }) + text(X(ay) + 12, T + 6, p.y_label, { size: 24, anchor: 'start', weight: 700 });
      const parts = [['axes', axes]];
      if (p.shade) {
        const tc = p.shade.curve ? (p.curves || []).find((c) => c.id === p.shade.curve) : (p.curves || [])[0];
        const sc = p.shade.color || tc?.color || 'blue';
        const f0 = Math.max(xa, Math.min(p.shade.from, p.shade.to)), f1 = Math.min(xb, Math.max(p.shade.from, p.shade.to));
        const clampY = (v) => Math.min(yb, Math.max(ya, Number.isFinite(v) ? v : ax));
        const sorted = tc?.data ? [...tc.data].sort((a, b) => a[0] - b[0]) : null;
        const yAt = (x) => {
          if (tc?.expr) return evalExpr(tc.expr, x);
          if (!sorted?.length) return ax;
          if (x <= sorted[0][0]) return sorted[0][1];
          if (x >= sorted.at(-1)[0]) return sorted.at(-1)[1];
          for (let i = 1; i < sorted.length; i++) if (x <= sorted[i][0]) {
            const [x0, y0] = sorted[i - 1], [x1, y1] = sorted[i];
            return y0 + ((x - x0) / Math.max(1e-9, x1 - x0)) * (y1 - y0);
          }
          return ax;
        };
        let shadeSvg = '';
        if (p.shade.rectangles) {
          const n = p.shade.rectangles, step = (f1 - f0) / n;
          for (let i = 0; i < n; i++) {
            const rx0 = f0 + i * step, rx1 = rx0 + step, yv = clampY(yAt((rx0 + rx1) / 2));
            shadeSvg += `<rect class="f" x="${r1(X(rx0))}" y="${r1(Math.min(Y(yv), Y(ax)))}" width="${r1(Math.max(1, X(rx1) - X(rx0)))}" height="${r1(Math.abs(Y(yv) - Y(ax)))}" fill="${tint(sc, 0.28)}" stroke="${col(sc)}" stroke-width="2"/>`;
          }
        } else {
          let d = `M${r1(X(f0))} ${r1(Y(ax))}`;
          for (let i = 0; i <= 80; i++) { const x = f0 + ((f1 - f0) * i) / 80; d += ` L${r1(X(x))} ${r1(Y(clampY(yAt(x))))}`; }
          shadeSvg += `<path class="f" d="${d} L${r1(X(f1))} ${r1(Y(ax))} Z" fill="${tint(sc, 0.25)}" stroke="none"/>`;
        }
        if (p.shade.label) { const xm = (f0 + f1) / 2; shadeSvg += text(X(xm), Y((ax + clampY(yAt(xm))) / 2) + 8, p.shade.label, { size: 22, weight: 700, color: sc }); }
        parts.push(['shade', shadeSvg]);
      }
      for (const c of p.curves || []) {
        const clr = c.color || 'blue', pts = c.data || Array.from({ length: 241 }, (_, i) => { const x = xa + ((xb - xa) * i) / 240; return [x, evalExpr(c.expr, x)]; });
        const { d, last } = sampleCurve(pts, X, Y, ya - (yb - ya) * 0.02, yb + (yb - ya) * 0.02);
        parts.push([c.id, svgPath(d, clr, 5, c.dashed ? ' stroke-dasharray="12 8"' : '') +
          (last ? text(Math.min(X(last[0]), L + W - 10), Math.max(T + 20, Y(last[1]) - 14), c.label, { size: 24, color: clr, weight: 700, anchor: 'end' }) : '')]);
      }
      for (const pt of p.points || []) {
        const c = pt.color || 'yellow', px = X(pt.x), py = Y(pt.y);
        parts.push([pt.id, (pt.guides ? svgPath(`M${r1(px)} ${r1(Y(ax))} V${r1(py)} H${r1(X(ay))}`, c, 2.5, ' stroke-dasharray="7 6"') : '') +
          `<circle class="f" cx="${r1(px)}" cy="${r1(py)}" r="10" fill="${col(c)}"/>` + text(px + 14, py - 16, pt.label, { size: 24, color: c, weight: 700, anchor: 'start' })]);
      }
      return { w: L + W + 40 + textWidth(p.x_label, 24, true), h: T + H + 50, parts };
    },
  },

  sketch: {
    doc: 'A free drawing on a coordinate window (x to the right, y up, equal scale) for spatial setups, forces, geometry, apparatus, circuits, paths, and tangents. Shapes: point {at}, segment/arrow {from,to}, circle {at,r}, arc {at,r,start,end in degrees}, angle {at,start,end}, rect {from,to}, polygon {points}, curve {expr in x, domain} or {points}, brace {from,to}, label {at}. Keep coordinates inside the window. Parts: axes (if axes), then each shape by its id, caption.',
    params: obj({ x: pair, y: pair, axes: bool, x_label: str, y_label: str,
      shapes: arr(obj({ id, kind: { enum: ['point', 'segment', 'arrow', 'circle', 'arc', 'angle', 'rect', 'polygon', 'curve', 'brace', 'label'] },
        at: pair, from: pair, to: pair, r: pos, start: num, end: num, points: arr(pair, 2, 60), expr: str, domain: pair,
        label: str, color, dashed: bool, fill: bool, label_side: { enum: ['above', 'below', 'left', 'right'] } }, ['id', 'kind']), 1, 24),
      caption: str }, ['x', 'y', 'shapes']),
    example: { x: [0, 6], y: [0, 4], shapes: [
      { id: 'path', kind: 'curve', expr: '0.5 + 0.3*x^2 - 0.03*x^3', domain: [0.5, 5.5], color: 'blue', label: 'path C' },
      { id: 'step', kind: 'arrow', from: [2, 1.46], to: [3.2, 2.59], color: 'orange', label: 'step dr' },
      { id: 'F', kind: 'arrow', from: [2, 1.46], to: [4.2, 1.46], color: 'green', label: 'force F' },
      { id: 'th', kind: 'angle', at: [2, 1.46], start: 0, end: 43, r: 0.9, label: 'θ', color: 'yellow' }],
      caption: 'only the part of F along the step counts' },
    check(p) {
      const errs = [], seen = new Set();
      const need = { point: ['at'], segment: ['from', 'to'], arrow: ['from', 'to'], circle: ['at', 'r'], arc: ['at', 'r', 'start', 'end'], angle: ['at', 'start', 'end'], rect: ['from', 'to'], polygon: ['points'], brace: ['from', 'to'], label: ['at', 'label'] };
      if (!(p.x[1] > p.x[0]) || !(p.y[1] > p.y[0])) errs.push({ message: 'x and y are [min, max] with max greater than min' });
      const pad = 0.05 * Math.max(p.x[1] - p.x[0], p.y[1] - p.y[0]);
      for (const s of p.shapes) {
        if (seen.has(s.id)) errs.push({ message: `two shapes have the id "${s.id}"` });
        seen.add(s.id);
        if (['axes', 'caption'].includes(s.id)) errs.push({ message: `a shape cannot have the id "${s.id}"` });
        const miss = (need[s.kind] || []).filter((k) => s[k] === undefined);
        if (miss.length) errs.push({ message: `shape "${s.id}" (${s.kind}) needs ${miss.join(', ')}` });
        if (s.kind === 'curve') {
          if (!s.expr && !s.points) errs.push({ message: `curve "${s.id}" needs expr (in x) or points` });
          if (s.expr) try { evalExpr(s.expr, 1); } catch (e) { errs.push({ message: `curve "${s.id}": ${e.message}`, fix: 'use x, numbers, + - * / ^ and sin cos tan exp ln log sqrt abs' }); }
        }
        for (const q of [s.at, s.from, s.to, ...(s.points || [])].filter(Boolean)) {
          if (q[0] < p.x[0] - pad || q[0] > p.x[1] + pad || q[1] < p.y[0] - pad || q[1] > p.y[1] + pad) {
            errs.push({ message: `shape "${s.id}" has the point (${q[0]}, ${q[1]}) outside the window x ${p.x.join('..')}, y ${p.y.join('..')}`, fix: 'move it inside, or widen x and y' });
            break;
          }
        }
      }
      return errs;
    },
    render(p) {
      const [xa, xb] = p.x, [ya, yb] = p.y, k = Math.min(660 / (xb - xa), 460 / (yb - ya)), L = 50, T = 40;
      const W = (xb - xa) * k, H = (yb - ya) * k, X = (v) => L + (v - xa) * k, Y = (v) => T + H - (v - ya) * k;
      const P = ([x, y]) => `${r1(X(x))} ${r1(Y(y))}`, parts = [];
      if (p.axes) {
        const ox = Math.min(Math.max(0, xa), xb), oy = Math.min(Math.max(0, ya), yb);
        parts.push(['axes', arrow(L - 10, Y(oy), L + W + 16, Y(oy), 'muted', 3, 12) + arrow(X(ox), T + H + 10, X(ox), T - 16, 'muted', 3, 12) +
          text(L + W + 26, Y(oy) + 8, p.x_label, { size: 24, anchor: 'start', color: 'muted' }) + text(X(ox) + 14, T - 12, p.y_label, { size: 24, anchor: 'start', color: 'muted' })]);
      }
      const tag = (s, x, y, side = s.label_side || 'above', gap = 16) => {
        const o = { size: 24, weight: 700, color: s.color || 'ink' };
        return side === 'below' ? text(x, y + gap + 20, s.label, o)
          : side === 'left' ? text(x - gap, y + 8, s.label, { ...o, anchor: 'end' })
            : side === 'right' ? text(x + gap, y + 8, s.label, { ...o, anchor: 'start' }) : text(x, y - gap, s.label, o);
      };
      const stroke = (s, w = 5) => `fill="none" stroke="${col(s.color)}" stroke-width="${w}"${s.dashed ? ' stroke-dasharray="12 9"' : ''}${s.fill ? ` style="fill:${tint(s.color, 0.18)}"` : ''}`;
      const polar = (c, r, deg) => [X(c[0]) + r * Math.cos((deg * Math.PI) / 180), Y(c[1]) - r * Math.sin((deg * Math.PI) / 180)];
      const arcPath = (c, r, a0, a1) => {
        const n = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 6));
        return Array.from({ length: n + 1 }, (_, i) => { const [x, y] = polar(c, r, a0 + ((a1 - a0) * i) / n); return `${i ? 'L' : 'M'}${r1(x)} ${r1(y)}`; }).join(' ');
      };
      for (const s of p.shapes) {
        let svg = '';
        if (s.kind === 'point') svg = `<circle class="f" cx="${r1(X(s.at[0]))}" cy="${r1(Y(s.at[1]))}" r="9" fill="${col(s.color)}"/>${tag(s, X(s.at[0]), Y(s.at[1]))}`;
        else if (s.kind === 'label') svg = text(X(s.at[0]), Y(s.at[1]) + 8, s.label, { size: 26, weight: 700, color: s.color || 'ink' });
        else if (['segment', 'arrow', 'brace'].includes(s.kind)) {
          const [x1, y1, x2, y2] = [X(s.from[0]), Y(s.from[1]), X(s.to[0]), Y(s.to[1])], len = Math.hypot(x2 - x1, y2 - y1) || 1;
          const nx = (y2 - y1) / len, ny = -(x2 - x1) / len, ux = (x2 - x1) / len, uy = (y2 - y1) / len, mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          if (s.kind === 'arrow' && !s.dashed) svg = arrow(x1, y1, x2, y2, s.color);
          else if (s.kind === 'brace') svg = svgPath(`M${r1(x1 + nx * 10)} ${r1(y1 + ny * 10)} L${r1(x1 - nx * 10)} ${r1(y1 - ny * 10)} M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)} M${r1(x2 + nx * 10)} ${r1(y2 + ny * 10)} L${r1(x2 - nx * 10)} ${r1(y2 - ny * 10)}`, s.color || 'muted', 3);
          else svg = `<path class="d" d="M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)}" ${stroke(s)}/>${s.kind === 'arrow' ? arrow(x2 - ux, y2 - uy, x2, y2, s.color) : ''}`;
          const up = ny <= 0 ? 1 : -1, o = { size: 24, weight: 700, color: s.color || (s.kind === 'brace' ? 'muted' : 'ink') };
          svg += s.label_side ? tag(s, mx, my, s.label_side, 18)
            : s.kind === 'arrow' ? text(x2 + ux * 14, y2 + uy * 22 + 8, s.label, { ...o, anchor: ux > 0.4 ? 'start' : ux < -0.4 ? 'end' : 'middle' })
              : text(mx + up * nx * 26, my + up * ny * 26 + 8, s.label, o);
        } else if (s.kind === 'circle') svg = `<circle class="d" cx="${r1(X(s.at[0]))}" cy="${r1(Y(s.at[1]))}" r="${r1(s.r * k)}" ${stroke(s)}/>${tag(s, X(s.at[0]), Y(s.at[1]) - s.r * k)}`;
        else if (s.kind === 'arc' || s.kind === 'angle') {
          const r = s.kind === 'angle' ? (s.r ? s.r * k : 54) : s.r * k, mid = polar(s.at, r + 26, (s.start + s.end) / 2);
          svg = `<path class="d" d="${arcPath(s.at, r, s.start, s.end)}" ${stroke(s, s.kind === 'angle' ? 3.5 : 5)}/>${text(mid[0], mid[1] + 8, s.label, { size: 24, weight: 700, color: s.color || 'ink' })}`;
        } else if (s.kind === 'rect') {
          const x0 = Math.min(X(s.from[0]), X(s.to[0])), y0 = Math.min(Y(s.from[1]), Y(s.to[1])), w = Math.abs(X(s.to[0]) - X(s.from[0])), h = Math.abs(Y(s.to[1]) - Y(s.from[1]));
          svg = `<rect class="d" x="${r1(x0)}" y="${r1(y0)}" width="${r1(w)}" height="${r1(h)}" rx="4" ${stroke(s)}/>${tag(s, x0 + w / 2, y0)}`;
        } else if (s.kind === 'polygon') {
          const top = s.points.reduce((a, b) => (b[1] > a[1] ? b : a));
          svg = `<path class="d" d="M${s.points.map(P).join(' L')} Z" stroke-linejoin="round" ${stroke(s)}/>${tag(s, X(top[0]), Y(top[1]))}`;
        } else if (s.kind === 'curve') {
          const [d0, d1] = s.domain || [xa, xb];
          const pts = s.points || Array.from({ length: 121 }, (_, i) => { const x = d0 + ((d1 - d0) * i) / 120; return [x, evalExpr(s.expr, x)]; });
          const { d, last } = sampleCurve(pts, X, Y, ya - 1e-9, yb + 1e-9);
          svg = `<path class="d" d="${d}" stroke-linejoin="round" ${stroke(s)}/>${last ? tag(s, X(last[0]), Y(last[1]), s.label_side || 'above') : ''}`;
        }
        parts.push([s.id, svg]);
      }
      cap(parts, p, L + W / 2, T + H + 44);
      return { w: Math.max(L + W + 50 + textWidth(p.axes ? p.x_label : '', 24), textWidth(p.caption, 24) + 20), h: T + H + (p.caption ? 60 : 20), parts: haloed(parts) };
    },
  },

  diagram: {
    doc: 'Boxes joined by arrows: a process, a chain of cause and effect, how ideas depend on each other, a cycle. "right" or "down" lays them out in arrow order, "cycle" puts them round a circle. Parts: each node by its id, then each arrow as "<from>_<to>", caption.',
    params: obj({ direction: { enum: ['right', 'down', 'cycle'] },
      nodes: arr(obj({ id, label: str, note: str, color }, ['id', 'label']), 2, 8),
      arrows: arr(obj({ from: id, to: id, label: str, color, dashed: bool }, ['from', 'to']), null, 12), caption: str }, ['nodes']),
    example: { direction: 'right', nodes: [{ id: 'q', label: 'charge', note: 'the source', color: 'blue' }, { id: 'E', label: 'electric field', color: 'orange' }, { id: 'F', label: 'force', note: 'on another charge', color: 'green' }],
      arrows: [{ from: 'q', to: 'E', label: 'creates' }, { from: 'E', to: 'F', label: 'pushes' }], caption: 'a field is the middle step' },
    check(p) {
      const ids = new Set(p.nodes.map((n) => n.id)), errs = [];
      if (ids.size !== p.nodes.length) errs.push({ message: 'two nodes have the same id' });
      for (const a of p.arrows || []) {
        for (const end of [a.from, a.to]) if (!ids.has(end)) errs.push({ message: `an arrow names the node "${end}", which is not in nodes`, fix: `use one of: ${[...ids].join(', ')}` });
        if (a.from === a.to) errs.push({ message: `an arrow goes from "${a.from}" to itself` });
      }
      return errs;
    },
    render(p) {
      const dir = p.direction || 'right', nodes = p.nodes, arrows = (p.arrows || []).filter((a) => a.from !== a.to);
      const box = Object.fromEntries(nodes.map((n) => [n.id, { w: Math.max(170, textWidth(n.label, 26, true) + 48, textWidth(n.note, 20) + 40), h: n.note ? 84 : 60 }]));
      const maxW = Math.max(...nodes.map((n) => box[n.id].w)), maxH = Math.max(...nodes.map((n) => box[n.id].h));
      const gapOf = (a, b) => Math.max(90, ...arrows.filter((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a)).map((e) => textWidth(e.label, 20) + 50));
      let w = 0, h = 0;
      if (dir === 'cycle') {
        const n = nodes.length, R = Math.max(170, (n * (maxW + 60)) / (2 * Math.PI));
        nodes.forEach((nd, i) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; Object.assign(box[nd.id], { cx: R + maxW / 2 + R * Math.cos(a), cy: R + maxH / 2 + R * Math.sin(a) }); });
        w = 2 * R + maxW; h = 2 * R + maxH;
      } else {
        const order = new Map(nodes.map((n, i) => [n.id, i])), layer = Object.fromEntries(nodes.map((n) => [n.id, 0]));
        for (let pass = 0; pass < nodes.length; pass++) for (const e of arrows) if (order.get(e.from) < order.get(e.to)) layer[e.to] = Math.max(layer[e.to], layer[e.from] + 1);
        if (!arrows.length) nodes.forEach((n, i) => { layer[n.id] = i; });
        const layers = [];
        for (const n of nodes) (layers[layer[n.id]] ||= []).push(n.id);
        const dense = layers.filter(Boolean), across = Math.max(...dense.map((l) => l.length));
        let along = 0;
        dense.forEach((ids, li) => {
          const thick = dir === 'right' ? Math.max(...ids.map((i) => box[i].w)) : maxH;
          if (li) along += Math.max(...ids.flatMap((b) => dense[li - 1].map((a) => (dir === 'right' ? gapOf(a, b) : 44 + (arrows.some((e) => e.label) ? 26 : 0)))));
          const step = (dir === 'right' ? maxH : maxW) + 40;
          ids.forEach((i, k) => {
            const off = (k + (across - ids.length) / 2) * step + (step - 40) / 2;
            Object.assign(box[i], dir === 'right' ? { cx: along + thick / 2, cy: off } : { cx: off, cy: along + thick / 2 });
          });
          along += thick;
        });
        const span = across * ((dir === 'right' ? maxH : maxW) + 40) - 40;
        [w, h] = dir === 'right' ? [along, span] : [span, along];
      }
      const parts = nodes.map((n) => {
        const b = box[n.id], c = n.color || 'ink';
        return [n.id, `<rect class="d" x="${r1(b.cx - b.w / 2)}" y="${r1(b.cy - b.h / 2)}" width="${r1(b.w)}" height="${b.h}" rx="14" fill="none" stroke="${col(c)}" stroke-width="3.5"/>` +
          text(b.cx, b.cy + (n.note ? -6 : 9), n.label, { size: 26, weight: 700, color: c }) + text(b.cx, b.cy + 24, n.note, { size: 20, color: 'muted' })];
      });
      const edge = (b, tx, ty) => { const dx = tx - b.cx, dy = ty - b.cy, t = Math.min((b.w / 2 + 8) / (Math.abs(dx) || 1e-9), (b.h / 2 + 8) / (Math.abs(dy) || 1e-9)); return [b.cx + dx * t, b.cy + dy * t]; };
      for (const e of arrows) {
        const a = box[e.from], b = box[e.to]; if (!a || !b) continue;
        const [x1, y1] = edge(a, b.cx, b.cy), [x2, y2] = edge(b, a.cx, a.cy), c = e.color || 'muted';
        const line = e.dashed ? svgPath(`M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)}`, c, 3.5, ' stroke-dasharray="10 8"') + arrow(x2 - (x2 - x1) * 0.01, y2 - (y2 - y1) * 0.01, x2, y2, c, 3.5, 14) : arrow(x1, y1, x2, y2, c, 3.5, 14);
        const len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = (y2 - y1) / len, ny = -(x2 - x1) / len, sgn = ny > 0 ? -1 : 1, ox = sgn * nx, oy = sgn * ny;
        parts.push([`${e.from}_${e.to}`, line + text((x1 + x2) / 2 + ox * 16, (y1 + y2) / 2 + oy * 14 + (Math.abs(ox) > 0.3 ? 7 : 0), e.label, { size: 20, color: c === 'muted' ? 'ink' : c, anchor: ox > 0.3 ? 'start' : ox < -0.3 ? 'end' : 'middle' })]);
      }
      cap(parts, p, w / 2, h + 44);
      return { w: Math.max(w, textWidth(p.caption, 24) + 20), h: h + (p.caption ? 60 : 10), parts: haloed(parts) };
    },
  },

  field: {
    doc: 'A vector field drawn as a grid of arrows from two expressions in x and y (fx, fy), e.g. fx "-y", fy "x" for rotation or fx "x", fy "y" for a source. Optional closed loop, box, and marked points. Parts: axes, arrows, loop, box, each point by its id, caption.',
    params: obj({ x: pair, y: pair, fx: str, fy: str, density: int(4, 12), color,
      loop: obj({ at: pair, r: pos, label: str, color }, ['at', 'r']),
      box: obj({ from: pair, to: pair, label: str, color }, ['from', 'to']),
      points: arr(obj({ id, x: num, y: num, label: str, color }, ['id', 'x', 'y']), null, 4), caption: str }, ['x', 'y', 'fx', 'fy']),
    example: { x: [-3, 3], y: [-2, 2], fx: '-y', fy: 'x', color: 'blue', loop: { at: [0, 0], r: 1.4, label: 'walk round this loop', color: 'orange' }, caption: 'the arrows push you along the whole loop: curl' },
    check(p) {
      const errs = [];
      if (!(p.x[1] > p.x[0]) || !(p.y[1] > p.y[0])) errs.push({ message: 'x and y are [min, max] with max greater than min' });
      for (const k of ['fx', 'fy']) try { evalExpr(p[k], { x: 1, y: 1 }); } catch (e) { errs.push({ message: `${k}: ${e.message}`, fix: 'use x, y, numbers, + - * / ^ and sin cos tan exp ln log sqrt abs' }); }
      return errs;
    },
    render(p) {
      const [xa, xb] = p.x, [ya, yb] = p.y, k = Math.min(660 / (xb - xa), 460 / (yb - ya)), L = 30, T = 30;
      const W = (xb - xa) * k, H = (yb - ya) * k, X = (v) => L + (v - xa) * k, Y = (v) => T + H - (v - ya) * k;
      const nx = p.density || 9, cell = W / nx, ny = Math.max(2, Math.round(H / cell)), c = p.color || 'blue';
      const ox = Math.min(Math.max(0, xa), xb), oy = Math.min(Math.max(0, ya), yb);
      const parts = [['axes', `<g class="d">${ln(L, Y(oy), L + W, Y(oy), 'muted', 2)}${ln(X(ox), T, X(ox), T + H, 'muted', 2)}</g>`]];
      const vecs = [];
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const x = xa + ((i + 0.5) * (xb - xa)) / nx, y = ya + ((j + 0.5) * (yb - ya)) / ny;
        const u = evalExpr(p.fx, { x, y }), v = evalExpr(p.fy, { x, y });
        if (Number.isFinite(u) && Number.isFinite(v)) vecs.push([x, y, u, v, Math.hypot(u, v)]);
      }
      const big = Math.max(1e-9, ...vecs.map((q) => q[4]));
      parts.push(['arrows', vecs.filter((q) => q[4] > big * 1e-3).map(([x, y, u, v, m]) => {
        const len = cell * 0.82 * Math.sqrt(m / big), dx = (u / m) * len, dy = -(v / m) * len;
        return arrow(X(x) - dx / 2, Y(y) - dy / 2, X(x) + dx / 2, Y(y) + dy / 2, c, 3, Math.min(11, len * 0.4));
      }).join('')]);
      if (p.loop) {
        const lc = p.loop.color || 'orange', cx = X(p.loop.at[0]), cy = Y(p.loop.at[1]), r = p.loop.r * k;
        parts.push(['loop', `<circle class="d" cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(r)}" fill="none" stroke="${col(lc)}" stroke-width="5"/>${arrow(cx + 1, cy - r, cx - 1, cy - r, lc, 5, 18)}${text(cx, cy + r + 34, p.loop.label, { size: 24, weight: 700, color: lc })}`]);
      }
      if (p.box) {
        const bc = p.box.color || 'green', x0 = Math.min(X(p.box.from[0]), X(p.box.to[0])), y0 = Math.min(Y(p.box.from[1]), Y(p.box.to[1]));
        const w = Math.abs(X(p.box.to[0]) - X(p.box.from[0])), h = Math.abs(Y(p.box.to[1]) - Y(p.box.from[1]));
        parts.push(['box', `<rect class="d" x="${r1(x0)}" y="${r1(y0)}" width="${r1(w)}" height="${r1(h)}" fill="none" stroke="${col(bc)}" stroke-width="5"/>${text(x0 + w / 2, y0 - 16, p.box.label, { size: 24, weight: 700, color: bc })}`]);
      }
      for (const pt of p.points || []) parts.push([pt.id, `<circle class="f" cx="${r1(X(pt.x))}" cy="${r1(Y(pt.y))}" r="9" fill="${col(pt.color, 'yellow')}"/>${text(X(pt.x) + 14, Y(pt.y) - 14, pt.label, { size: 24, weight: 700, color: pt.color || 'yellow', anchor: 'start' })}`]);
      cap(parts, p, L + W / 2, T + H + 44);
      return { w: Math.max(L + W + 30, textWidth(p.caption, 24) + 20), h: T + H + (p.caption ? 60 : 20), parts: haloed(parts) };
    },
  },
};

const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log10, sqrt: Math.sqrt, abs: Math.abs };
const compiled = createLruCache(512);
export const evalExpr = (src, scope) => compiled.getOrSet(src, () => parseExpr(src))(typeof scope === 'number' ? { x: scope } : scope);
export const exprNames = (src) => [...new Set((src.match(/[a-z_][a-z0-9_]*/gi) || []).filter((t) => !FN[t] && t !== 'pi' && t !== 'e'))];

export function parseExpr(src) {
  const toks = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|[a-z_][a-z0-9_]*|[-+*/^()]/gi);
  if (!toks || toks.join('') !== src.replace(/\s+/g, '')) throw new Error(`cannot read expression "${src}"`);
  let i = 0;
  const peek = () => toks[i], next = () => toks[i++];
  const primary = () => {
    const t = next();
    if (t === undefined) throw new Error(`expression "${src}" ends early`);
    if (t === '(') { const e = sum(); if (next() !== ')') throw new Error(`missing ) in "${src}"`); return e; }
    if (t === '-') { const e = power(); return (s) => -e(s); }
    if (/^\d/.test(t)) { const v = Number(t); return () => v; }
    if (t === 'pi') return () => Math.PI;
    if (t === 'e') return () => Math.E;
    if (FN[t]) { if (next() !== '(') throw new Error(`${t} needs ( in "${src}"`); const e = sum(); if (next() !== ')') throw new Error(`missing ) in "${src}"`); return (s) => FN[t](e(s)); }
    if (/^[a-z_]/i.test(t)) return (s) => { if (!(t in s)) throw new Error(`unknown name "${t}" in "${src}"`); return s[t]; };
    throw new Error(`unexpected "${t}" in "${src}"`);
  };
  const power = () => { const b = primary(); if (peek() === '^') { next(); const ex = power(); return (s) => b(s) ** ex(s); } return b; };
  const product = () => {
    let a = power();
    while (peek() === '*' || peek() === '/' || (peek() && /^[\d(a-z_]/i.test(peek()))) {
      const op = /^[*/]$/.test(peek()) ? next() : '*', b = power(), l = a;
      a = op === '*' ? (s) => l(s) * b(s) : (s) => l(s) / b(s);
    }
    return a;
  };
  const sum = () => {
    let a = product();
    while (peek() === '+' || peek() === '-') { const op = next(), b = product(), l = a; a = op === '+' ? (s) => l(s) + b(s) : (s) => l(s) - b(s); }
    return a;
  };
  const e = sum();
  if (i !== toks.length) throw new Error(`unexpected "${toks[i]}" in "${src}"`);
  return e;
}

const renderCache = createLruCache(256);
const renderComponent = (component, params) => renderCache.getOrSet(`${component}:${JSON.stringify(params || {})}`, () => COMPONENTS[component].render(params || {}));

export function composeFigure(items, held, prefix = '') {
  const rendered = items.map((it) => ({ it, r: renderComponent(it.component, it.params) }));
  const gap = 80, H = Math.max(...rendered.map(({ r }) => r.h));
  let x = 0, inner = '';
  for (const { it, r } of rendered) {
    const body = r.parts.map(([name, svg]) => `<g id="${prefix}${it.id}-${name}" class="part${held.has(`${it.id}.${name}`) ? ' later' : ''}">${svg}</g>`).join('');
    inner += `<g${items.length > 1 && it.id ? ` id="${prefix}${it.id}"` : ''} transform="translate(${r1(x)} ${r1(H - r.h)})">${body}</g>`;
    x += r.w + gap;
  }
  return { w: Math.ceil(x - gap), h: Math.ceil(H), inner };
}

export const partNames = (component, params) => renderComponent(component, params).parts.map(([n]) => n);
