import { createLruCache } from '../shared/fs.mjs';
import { drawPen } from '../shared/pen.mjs';
import { escapeHtml, unmarked } from '../shared/text.mjs';

const COLOR_NAMES = ['blue', 'orange', 'green', 'purple', 'grey', 'yellow', 'pink', 'ink', 'muted'];
const VAR = { blue: 'var(--q-blue)', orange: 'var(--q-orange)', green: 'var(--q-green)', purple: 'var(--q-purple)',
  grey: 'var(--q-grey)', yellow: 'var(--yellow)', pink: 'var(--pink)', ink: 'var(--ink)', muted: 'var(--muted)' };
const col = (c, d = 'ink') => VAR[c] || VAR[d];
const textWidth = (s, size, bold = false) => String(s ?? '').length * size * (bold ? 0.6 : 0.55);
const r1 = (x) => Math.round(x * 10) / 10;

function text(x, y, s, { size = 24, color = 'ink', weight = 400, anchor = 'middle', fill } = {}) {
  if (s === undefined || s === null || s === '') return '';
  return `<text class="f" x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}" font-size="${size}"` +
    `${weight !== 400 ? ` font-weight="${weight}"` : ''} fill="${fill || col(color)}">${escapeHtml(unmarked(s))}</text>`;
}
const ln = (x1, y1, x2, y2, c, w = 4, ex = '') => `<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" stroke="${col(c)}" stroke-width="${w}"${ex}/>`;
const svgPath = (d, c, w = 5, ex = '') => `<path class="d" d="${d}" fill="none" stroke="${col(c)}" stroke-width="${w}"${ex}/>`;
const cap = (parts, p, cx, y) => { if (p.caption) parts.push(['caption', text(cx, y, p.caption, { size: 24, color: 'yellow' })]); };

function arrowPath(x1, y1, x2, y2, head = 16) {
  const a = Math.atan2(y2 - y1, x2 - x1), s = 0.5;
  return `M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)} M${r1(x2 - head * Math.cos(a - s))} ${r1(y2 - head * Math.sin(a - s))} L${r1(x2)} ${r1(y2)} L${r1(x2 - head * Math.cos(a + s))} ${r1(y2 - head * Math.sin(a + s))}`;
}
const arrow = (x1, y1, x2, y2, color, width = 5, head = 16) => svgPath(arrowPath(x1, y1, x2, y2, head), color, width);

const haloed = (parts) => parts.map(([n, svg]) => [n, svg.replaceAll('<text class="f"', '<text class="f halo"')]);
const str = { type: 'string', minLength: 1 };
const num = { type: 'number' };
const pos = { type: 'number', exclusiveMinimum: 0 };
const bool = { type: 'boolean' };
const color = { enum: COLOR_NAMES };
const id = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' };
const int = (minimum, maximum) => ({ type: 'integer', ...(minimum != null && { minimum }), ...(maximum != null && { maximum }) });
const arr = (items, minItems, maxItems) => ({ type: 'array', items, ...(minItems != null && { minItems }), ...(maxItems != null && { maxItems }) });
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
      let clamped = false;
      const widths = p.rows.map((r, i) => {
        const target = (sums[i] / max) * W;
        let ws = r.segments.map((s) => (s.value / max) * W);
        if (!p.proportional && r.segments.length > 1) {
          const min = 0.12 * W, small = ws.map((x) => x < min);
          if (small.some(Boolean)) {
            clamped = true;
            const fixed = small.reduce((a, s) => a + (s ? min : 0), 0), big = ws.reduce((a, x, k) => a + (small[k] ? 0 : x), 0);
            ws = ws.map((x, k) => (small[k] ? min : (x * (target - fixed)) / big));
          }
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
      let h = top + (p.rows.length - 1) * pitch + (below === p.rows.length - 1 ? 104 : 64);
      if (p.guide) parts.push(['guide', ln(labelW + W, 40, labelW + W, top + (p.rows.length - 1) * pitch + 70, p.total?.color || 'blue', 3, ' class="d" stroke-dasharray="8 6"')]);
      // Surface minimum-width clamping so students are not misled by distorted proportions.
      if (clamped) {
        parts.push(['scale_note', text(labelW + W - (p.guide ? 10 : 0), h + 16, 'Not to scale', { size: 18, color: 'muted', anchor: 'end' })]);
        h += 28;
      }
      return { w: labelW + W + 20, h, parts };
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

  drawing: {
    doc: 'A drawing by the pen (engine/ai/pen.py): its code, and the shapes the code came to.',
    params: obj({ code: arr(str, 1), panels: arr({ type: 'object' }) }, ['code']),
    texts: (p) => (p.panels || []).flatMap((x) => [x.title, x.axes?.x, x.axes?.y, ...(x.shapes || []).map((s) => s.label)]).filter(Boolean),
    render: drawPen,
  },
};

const renderCache = createLruCache(256);
const renderComponent = (component, params, room) => renderCache.getOrSet(`${component}:${JSON.stringify([params || {}, room])}`, () => COMPONENTS[component].render(params || {}, room));

/** A drawing as SVG: each part in a group of its own, those a cue reveals (`held`) hidden until then. */
export function composeDrawing(id, component, params, held, prefix = '', room = undefined) {
  const { w, h, parts, frames } = renderComponent(component, params, room);
  return { w: Math.ceil(w), h: Math.ceil(h), frames, inner: parts.map(([name, svg]) => `<g id="${prefix}${id}-${name}" class="part${held.has(`${id}.${name}`) ? ' later' : ''}">${svg}</g>`).join('') };
}

export const partNames = (component, params) => renderComponent(component, params).parts.map(([n]) => n);
