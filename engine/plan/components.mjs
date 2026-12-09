// Component library: parameterised drawings for lesson plans. A model (or an author) names a component and fills its
// parameters; it never writes SVG coordinates. Each component returns its size and an ordered list of named parts.
// Parts are drawn one after another while their beat is spoken, unless a "reveal" cue names a part: then that part
// waits for its phrase. Cue targets are written "<component id>.<part>".
//
// Every component has: doc (one line for the model), params (JSON Schema), example, render(params) -> { w, h, parts }.
// Colours are quantity-colour names from the plan's colour key; they map to the same CSS variables as text and TeX.

import { createLruCache } from '../shared/fs.mjs';
import { escapeHtml } from '../shared/text.mjs';

const COLOR_NAMES = ['blue', 'orange', 'green', 'purple', 'grey', 'yellow', 'pink', 'ink', 'muted'];
const VAR = { blue: 'var(--q-blue)', orange: 'var(--q-orange)', green: 'var(--q-green)', purple: 'var(--q-purple)',
  grey: 'var(--q-grey)', yellow: 'var(--yellow)', pink: 'var(--pink)', ink: 'var(--ink)', muted: 'var(--muted)' };
const RGB = { blue: '76,180,255', orange: '255,154,61', green: '63,226,155', purple: '207,140,255', grey: '169,169,164',
  yellow: '255,216,74', pink: '255,107,152', ink: '244,244,241', muted: '139,139,134' };
const col = (c, dflt = 'ink') => VAR[c] || VAR[dflt];
const tint = (c, a) => `rgba(${RGB[c] || RGB.ink},${a})`;
const esc = escapeHtml;
/** Rough width of a label in drawing units (Inter averages about 0.56 em per character). */
const textWidth = (s, size, bold = false) => String(s ?? '').length * size * (bold ? 0.6 : 0.55);
const r1 = (x) => Math.round(x * 10) / 10;

/** A drawing's label is plain text: board markup a writer put in it ({blue|...}, **...**) is dropped, its words kept. */
const plain = (s) => String(s).replace(/\{[a-z]+\|([^{}]*)\}/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1');
function text(x, y, s, { size = 24, color = 'ink', weight = 400, anchor = 'middle', fill } = {}) {
  if (s === undefined || s === null || s === '') return '';
  return `<text class="f" x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}" font-size="${size}"` +
    `${weight !== 400 ? ` font-weight="${weight}"` : ''} fill="${fill || col(color)}">${esc(plain(s))}</text>`;
}
/** Straight arrow from (x1,y1) to (x2,y2), head at the end, drawn as one stroke. */
function arrow(x1, y1, x2, y2, color, width = 5, head = 16) {
  const a = Math.atan2(y2 - y1, x2 - x1), s = 0.5;
  const hx1 = x2 - head * Math.cos(a - s), hy1 = y2 - head * Math.sin(a - s);
  const hx2 = x2 - head * Math.cos(a + s), hy2 = y2 - head * Math.sin(a + s);
  return `<path class="d" d="M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)} M${r1(hx1)} ${r1(hy1)} L${r1(x2)} ${r1(y2)} L${r1(hx2)} ${r1(hy2)}"` +
    ` fill="none" stroke="${col(color)}" stroke-width="${width}"/>`;
}
/** Wavy arrow (heat, light, sound) from (x1,y1) to (x2,y2). */
function wavy(x1, y1, x2, y2, color, width = 5) {
  const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const body = Math.max(0, len - 18), waves = Math.max(1, Math.round(body / 40));
  let d = `M${r1(x1)} ${r1(y1)}`;
  for (let i = 1; i <= 48; i++) {
    const t = (i / 48) * body, o = 10 * Math.sin((t / body) * waves * 2 * Math.PI);
    d += ` L${r1(x1 + ux * t - uy * o)} ${r1(y1 + uy * t + ux * o)}`;
  }
  d += ` L${r1(x2)} ${r1(y2)}`;
  const a = Math.atan2(uy, ux), h = 16;
  d += ` M${r1(x2 - h * Math.cos(a - 0.6))} ${r1(y2 - h * Math.sin(a - 0.6))} L${r1(x2)} ${r1(y2)} L${r1(x2 - h * Math.cos(a + 0.6))} ${r1(y2 - h * Math.sin(a + 0.6))}`;
  return `<path class="d" d="${d}" fill="none" stroke="${col(color)}" stroke-width="${width}"/>`;
}
/** Labels that may cross strokes (free drawings) get a board-coloured edge, so they stay readable. */
const haloed = (parts) => parts.map(([n, svg]) => [n, svg.replaceAll('<text class="f"', '<text class="f halo"')]);
const g = (inner, dx = 0, dy = 0) => (dx || dy ? `<g transform="translate(${r1(dx)} ${r1(dy)})">${inner}</g>` : inner);

// Parameter-schema shorthands.
const str = { type: 'string', minLength: 1 };
const num = { type: 'number' };
const color = { enum: COLOR_NAMES };
const id = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' };
const obj = (properties, required = [], extra = {}) => ({ type: 'object', properties, required, additionalProperties: false, ...extra });
const labelled = obj({ label: str, note: str, color });

/** Title and subtitle under a drawing, centred on cx. */
function captions(p, cx, y) {
  const parts = [];
  if (p.title) parts.push(['title', text(cx, y, p.title, { size: 28, weight: 700 })]);
  if (p.subtitle) parts.push(['subtitle', text(cx, y + 34, p.subtitle, { size: 24, color: 'yellow' })]);
  return parts;
}
const captionWidth = (p) => Math.max(textWidth(p.title, 28, true), textWidth(p.subtitle, 24));
const captionHeight = (p) => (p.subtitle ? 84 : p.title ? 50 : 10);

export const COMPONENTS = {
  calorimeter: {
    doc: 'Bomb calorimeter: a sealed steel bomb in water with a thermometer. Parts: bath, bomb, thermometer, rise, title, subtitle.',
    params: obj({ liquid: str, rise: labelled, title: str, subtitle: str }),
    example: { liquid: 'water', rise: { label: '+18 °C', color: 'blue' }, title: 'Bomb calorimeter', subtitle: 'sealed and rigid: volume can’t change' },
    render(p) {
      const base = 400, w = Math.max(base, captionWidth(p) + 20), dx = (w - base) / 2, rc = p.rise?.color || 'blue';
      const parts = [
        ['bath', g(`<rect class="d" x="40" y="120" width="320" height="260" rx="16" fill="${tint('blue', 0.12)}" stroke="${col('blue')}" stroke-width="5"/>` +
          text(60, 368, p.liquid ?? 'water', { size: 22, color: 'blue', anchor: 'start' }), dx)],
        ['bomb', g(`<rect class="d" x="125" y="190" width="150" height="150" rx="22" fill="#2a3348" stroke="${col('ink')}" stroke-width="10"/>` +
          `<g class="f" fill="${col('ink')}"><circle cx="150" cy="200" r="6"/><circle cx="200" cy="200" r="6"/><circle cx="250" cy="200" r="6"/></g>` +
          `<path class="f" d="M200 318 q-20 -28 0 -58 q20 30 0 58z" fill="${col('orange')}"/>`, dx)],
        ['thermometer', g(`<g class="d"><line x1="320" y1="40" x2="320" y2="300" stroke="${col('ink')}" stroke-width="8"/>` +
          `<circle cx="320" cy="316" r="15" fill="${col(rc)}" stroke="${col(rc)}"/></g>`, dx)],
      ];
      if (p.rise) parts.push(['rise', g(`<line class="d" x1="320" y1="300" x2="320" y2="140" stroke="${col(rc)}" stroke-width="8"/>` +
        text(304, 118, p.rise.label, { size: 30, weight: 800, color: rc, anchor: 'end' }), dx)]);
      parts.push(...captions(p, w / 2, 420));
      return { w, h: 380 + captionHeight(p), parts };
    },
  },

  piston: {
    doc: 'Cylinder with a sliding piston (gas at constant pressure). Parts: cylinder, pressure (arrows pushing down + label), heat (wavy arrow out or in), expansion (new volume slab above the piston + label), distance (arrow d beside it), area (label on the piston), title, subtitle.',
    params: obj({ gas_color: color, fill: { type: 'number', minimum: 0.2, maximum: 0.8 },
      pressure: obj({ label: str, color }), heat: obj({ label: str, note: str, color, direction: { enum: ['out', 'in'] } }),
      expansion: obj({ label: str, color }), distance: obj({ label: str, color }), area: obj({ label: str, color }),
      title: str, subtitle: str }),
    example: { pressure: { label: 'air presses: 1 atm, constant', color: 'grey' }, heat: { label: '72.16 kJ', note: 'heat out', color: 'orange' },
      expansion: { label: 'ΔV = ?', color: 'purple' }, title: 'Cylinder with a piston', subtitle: 'lid can slide up and down' },
    render(p) {
      const L = 20, R = L + 280, top = 50, bottom = 370, gas = p.gas_color || 'orange';
      const gasTop = Math.round(bottom - 4 - (p.fill ?? 0.45) * 316), pistonY = gasTop - 18;
      const slabTop = pistonY - 54, newY = slabTop - 18;
      const right = Math.max(p.heat ? Math.max(textWidth(p.heat.label, 22), textWidth(p.heat.note, 22)) + 90 : 0,
        p.distance ? 80 + textWidth(p.distance.label, 30, true) : 0, 30);
      const base = R + right, w = Math.max(base, captionWidth(p) + 20, textWidth(p.pressure?.label, 24) + 20);
      const dx = (w - base) / 2, cx = (L + R) / 2;
      const parts = [['cylinder', g(`<g class="d"><path d="M${L} ${top} V${bottom} H${R} V${top}" fill="none" stroke="${col('ink')}" stroke-width="8"/>` +
        `<rect x="${L + 4}" y="${gasTop}" width="272" height="${bottom - 4 - gasTop}" fill="${tint(gas, 0.16)}" stroke="none"/>` +
        `<rect x="${L + 4}" y="${pistonY}" width="272" height="18" fill="#8a94a8" stroke="#8a94a8"/></g>`, dx)]];
      if (p.pressure) {
        const c = p.pressure.color || 'grey', y2 = (p.expansion ? slabTop : pistonY) - 10;
        parts.push(['pressure', g([cx - 80, cx, cx + 80].map((x) => arrow(x, top + 10, x, Math.min(y2, top + 90), c)).join('') +
          text(cx, top - 18, p.pressure.label, { size: 24, color: c }), dx)]);
      }
      if (p.heat) {
        const c = p.heat.color || 'orange', y = bottom - 70, out = p.heat.direction !== 'in';
        parts.push(['heat', g((out ? wavy(R + 6, y, R + 70, y, c) : wavy(R + 76, y, R + 10, y, c)) +
          text(R + 10, y + 52, p.heat.label, { size: 22, color: c, anchor: 'start' }) +
          text(R + 10, y + 78, p.heat.note, { size: 22, color: c, anchor: 'start' }), dx)]);
      }
      if (p.expansion) {
        const c = p.expansion.color || 'purple';
        parts.push(['expansion', g(`<g class="f"><rect x="${L + 4}" y="${slabTop}" width="272" height="54" fill="${tint(c, 0.35)}"/>` +
          `<rect x="${L + 4}" y="${newY}" width="272" height="18" fill="none" stroke="${col('ink')}" stroke-width="3" stroke-dasharray="10 7"/></g>` +
          text(cx, slabTop + 36, p.expansion.label, { size: 26, weight: 800, color: c }), dx)]);
      }
      if (p.distance) {
        const c = p.distance.color || 'purple';
        parts.push(['distance', g(arrow(R + 40, pistonY + 8, R + 40, newY + 12, c) +
          text(R + 58, (pistonY + newY) / 2 + 12, p.distance.label, { size: 30, weight: 800, color: c, anchor: 'start' }), dx)]);
      }
      if (p.area) parts.push(['area', g(text(cx, pistonY + 64, p.area.label, { size: 26, weight: 700, color: p.area.color || 'yellow' }), dx)]);
      parts.push(...captions(p, w / 2, bottom + 50));
      return { w, h: bottom + captionHeight(p), parts };
    },
  },

  energy_flow: {
    doc: 'A system (box of molecules) with energy or matter flowing out of or into it: heat as a wavy arrow, work as a straight arrow pushing a block, matter as a plain arrow. At most one flow per side. Parts: system, then each flow by its id.',
    params: obj({ system: obj({ label: str, color }, ['label']),
      flows: { type: 'array', minItems: 1, maxItems: 2, items: obj({ id, kind: { enum: ['heat', 'work', 'matter'] },
        side: { enum: ['left', 'right'] }, direction: { enum: ['out', 'in'] }, label: str, note: str, color }, ['id', 'kind', 'side', 'label']) } },
    ['system', 'flows']),
    example: { system: { label: 'chemicals: energy U stored inside', color: 'blue' },
      flows: [{ id: 'heat', kind: 'heat', side: 'left', label: 'heat', note: 'warms things up', color: 'orange' },
        { id: 'work', kind: 'work', side: 'right', label: 'work', note: 'pushes something', color: 'green' }] },
    render(p) {
      const sc = p.system.color || 'blue';
      const side = (s) => p.flows.find((f) => f.side === s);
      const need = (f) => (f ? Math.max(150 + (f.kind === 'work' ? 70 : 0), textWidth(f.label, 30, true) + 14, textWidth(f.note, 23) + 14) + 30 : 20);
      const leftW = need(side('left')), rightW = need(side('right'));
      const bx = leftW, bw = 220, by = 110, bh = 150, cy = by + bh / 2;
      const w0 = leftW + bw + rightW, w = Math.max(w0, textWidth(p.system.label, 26) + 20), dx = (w - w0) / 2;
      const parts = [['system', g(`<rect class="d" x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="22" fill="${tint(sc, 0.12)}" stroke="${col(sc)}" stroke-width="5"/>` +
        `<g class="f" fill="${col('ink')}" stroke="${col('muted')}" stroke-width="3">` +
        `<circle cx="${bx + 60}" cy="${by + 50}" r="14"/><circle cx="${bx + 100}" cy="${by + 50}" r="14"/><line x1="${bx + 74}" y1="${by + 50}" x2="${bx + 86}" y2="${by + 50}"/>` +
        `<circle cx="${bx + 130}" cy="${by + 105}" r="14"/><circle cx="${bx + 170}" cy="${by + 95}" r="14"/><line x1="${bx + 144}" y1="${by + 102}" x2="${bx + 156}" y2="${by + 98}"/>` +
        `<circle cx="${bx + 50}" cy="${by + 112}" r="14"/></g>` + text(w0 / 2, by + bh + 36, p.system.label, { size: 26, color: sc }), dx)]];
      for (const f of p.flows) {
        const c = f.color || { heat: 'orange', work: 'green', matter: 'ink' }[f.kind];
        const left = f.side === 'left', out = f.direction !== 'in';
        const edge = left ? bx - 4 : bx + bw + 4, far = left ? edge - 140 : edge + 130;
        const [x1, x2] = out ? [edge, far] : [far, edge];
        let shape = f.kind === 'heat' ? wavy(x1, cy, x2, cy, c) : arrow(x1, cy, x2, cy, c, 6);
        if (f.kind === 'work') {
          const bxx = left ? far - 64 : far + 4;
          shape += `<rect class="d" x="${bxx}" y="${cy - 35}" width="60" height="70" rx="6" fill="#59606f" stroke="${col('ink')}" stroke-width="3"/>`;
        }
        // Labels centre on the arrow but never reach back over the box.
        const away = (wd) => (left ? Math.min((edge + far) / 2, edge - 14 - wd / 2) : Math.max((edge + far) / 2, edge + 14 + wd / 2));
        parts.push([f.id, g(shape + text(away(textWidth(f.label, 30, true)), cy - 34, f.label, { size: 30, weight: 800, color: c }) +
          text(away(textWidth(f.note, 23)), cy + 62, f.note, { size: 23, color: 'muted' }), dx)]);
      }
      return { w, h: by + bh + 50, parts };
    },
  },

  bars: {
    doc: 'Horizontal bars made of coloured segments, to compare amounts (energy budgets, masses, percentages). Optional bracket for a total over the longest bar and a dashed guide at its end. Parts: row0, row1... (label and segments without an id), each segment with an id, total, guide.',
    params: obj({ rows: { type: 'array', minItems: 1, maxItems: 5, items: obj({ label: str,
      segments: { type: 'array', minItems: 1, maxItems: 5, items: obj({ id, value: { type: 'number', exclusiveMinimum: 0 }, label: str, color }, ['value']) } }, ['label', 'segments']) },
    total: obj({ label: str, color }), guide: { type: 'boolean' }, proportional: { type: 'boolean' } }, ['rows']),
    example: { rows: [{ label: 'Bomb', segments: [{ value: 74.16, label: 'heat 74.16 kJ', color: 'orange' }] },
      { label: 'Cylinder', segments: [{ value: 72.16, label: 'heat 72.16 kJ', color: 'orange' }, { id: 'work', value: 2, label: 'work 2.00 kJ', color: 'green' }] }],
    total: { label: 'total energy lost: 74.16 kJ', color: 'blue' }, guide: true },
    shownNumbers: (p) => (p.rows || []).flatMap((r) => (r.segments || []).map((s) => s.value)),
    render(p) {
      const labelW = Math.max(...p.rows.map((r) => textWidth(r.label, 28, true))) + 40, W = 620, top = p.total ? 60 : 10, pitch = 120;
      const sums = p.rows.map((r) => r.segments.reduce((a, s) => a + s.value, 0)), max = Math.max(...sums);
      // Small segments are drawn at least 12% wide (unless proportional: true) and the rest of the row shrinks, so
      // each row keeps its true total length while a 2 kJ sliver stays visible and labelled.
      const widths = p.rows.map((r, i) => {
        const target = (sums[i] / max) * W;
        let ws = r.segments.map((s) => (s.value / max) * W);
        if (!p.proportional && r.segments.length > 1) {
          const min = 0.12 * W, small = ws.map((x) => x < min);
          const fixed = small.reduce((a, s, k) => a + (s ? min : 0), 0), big = ws.reduce((a, x, k) => a + (small[k] ? 0 : x), 0);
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
            (fits ? text(x + sw / 2, y + 37, s.label, { size: 26, weight: 800, fill: '#000' })
              : text(x + sw / 2, y + 92, s.label, { size: 25, weight: 800, color: c }));
          if (!fits && s.label) below = Math.max(below, i);
          if (s.id) parts.push([s.id, svg]); else rowSvg += svg;
          x += sw;
        });
        parts.splice(parts.length - r.segments.filter((s) => s.id).length, 0, [`row${i}`, rowSvg]);
      });
      if (p.total) {
        const c = p.total.color || 'blue';
        parts.push(['total', `<path class="d" d="M${labelW} 46 V30 H${labelW + W} V46" fill="none" stroke="${col(c)}" stroke-width="5"/>` +
          text(labelW + W / 2, 22, p.total.label, { size: 25, weight: 700, color: c })]);
      }
      const h = top + (p.rows.length - 1) * pitch + (below === p.rows.length - 1 ? 104 : 64);
      if (p.guide) parts.push(['guide', `<line class="d" x1="${labelW + W}" y1="40" x2="${labelW + W}" y2="${top + (p.rows.length - 1) * pitch + 70}" stroke="${col(p.total?.color || 'blue')}" stroke-width="3" stroke-dasharray="8 6"/>`]);
      return { w: labelW + W + 20, h, parts };
    },
  },

  scales: {
    doc: 'Two or three parallel measuring scales with the same step size but different zeros (°C and K, or any offset conversion), with a bracket showing a span. Parts: scale0, scale1..., span, caption.',
    params: obj({ scales: { type: 'array', minItems: 2, maxItems: 3, items: obj({ unit: str, start: num, per_step: num }, ['unit', 'start']) },
      steps: { type: 'integer', minimum: 4, maximum: 40 }, label_every: { type: 'integer', minimum: 1 },
      span: obj({ from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 }, label: str, color }, ['from', 'to']), caption: str },
    ['scales', 'steps']),
    example: { scales: [{ unit: '°C', start: 0 }, { unit: 'K', start: 273 }], steps: 20, label_every: 10,
      span: { from: 0, to: 18, label: '18 steps', color: 'blue' }, caption: 'same step size, different zero' },
    shownNumbers: (p) => [...(p.scales || []).flatMap((x) => [x.start, x.per_step]), ...(p.span ? [p.span.from, p.span.to] : [])].filter((x) => x !== undefined),
    render(p) {
      const n = p.steps, every = p.label_every || Math.max(1, Math.round(n / 4)), pitch = 340 / n, y = (i) => 400 - i * pitch;
      const fmt = (s, i) => `${+(s.start + i * (s.per_step ?? 1)).toFixed(4)} ${s.unit}`;
      const lw = Math.max(...p.scales.flatMap((s) => [0, n].map((i) => textWidth(fmt(s, i), 24))));
      const x0 = lw + 30, gap = 260, xs = p.scales.map((_, k) => x0 + k * gap);
      const parts = p.scales.map((s, k) => {
        const x = xs[k], leftLabels = k === 0;
        let svg = `<g class="d"><line x1="${x}" y1="400" x2="${x}" y2="60" stroke="${col('ink')}" stroke-width="4"/>`;
        for (let i = 0; i <= n; i++) svg += `<line x1="${x}" y1="${r1(y(i))}" x2="${x + (i % every ? 22 : 40)}" y2="${r1(y(i))}" stroke="${col('muted')}" stroke-width="3"/>`;
        svg += '</g>';
        for (let i = 0; i <= n; i += every) svg += text(leftLabels ? x - 16 : x + 60, y(i) + 8, fmt(s, i), { size: 24, anchor: leftLabels ? 'end' : 'start' });
        return [`scale${k}`, svg];
      });
      if (p.span) {
        const c = p.span.color || 'blue', a = y(p.span.from), b = y(p.span.to), l = xs[0] + 70, r = xs[1] - 30;
        parts.push(['span', `<path class="d" d="M${l} ${r1(a)} H${l + 20} V${r1(b)} H${l}" fill="none" stroke="${col(c)}" stroke-width="5"/>` +
          `<path class="d" d="M${r} ${r1(a)} H${r - 20} V${r1(b)} H${r}" fill="none" stroke="${col(c)}" stroke-width="5"/>` +
          text((l + r) / 2, (a + b) / 2 + 10, p.span.label, { size: 25, weight: 800, color: c })]);
      }
      const w = xs.at(-1) + 70 + lw + 10;
      if (p.caption) parts.push(['caption', text(w / 2, 450, p.caption, { size: 25, color: 'yellow' })]);
      return { w: Math.max(w, textWidth(p.caption, 25) + 20), h: p.caption ? 466 : 416, parts };
    },
  },

  unit_cube: {
    doc: 'A big cube divided into n small cubes along each edge, to show unit conversions of volume (1 m³ = 1000 L) or counting in 3D. Parts: cube, edge, row, layer, stack (each with its label), caption.',
    params: obj({ n: { type: 'integer', minimum: 2, maximum: 12 }, edge: str, row: str, layer: str, stack: str, caption: str, color }, ['n']),
    example: { n: 10, edge: '1 m', row: '10 litre cubes in a row', layer: '10 × 10 = 100 in a layer', stack: '× 10 layers = 1000 L',
      caption: '1 L = a 10 cm cube (a milk carton)', color: 'purple' },
    render(p) {
      const c = p.color || 'purple', S = 300, s = S / p.n, x0 = 20, y0 = 90, lx = x0 + S + 100;
      const grid = Array.from({ length: p.n + 1 }, (_, i) => `<line x1="${r1(x0 + i * s)}" y1="${y0}" x2="${r1(x0 + i * s)}" y2="${y0 + S}"/><line x1="${x0}" y1="${r1(y0 + i * s)}" x2="${x0 + S}" y2="${r1(y0 + i * s)}"/>`).join('');
      const parts = [['cube', `<g class="d"><rect x="${x0}" y="${y0}" width="${S}" height="${S}" fill="${tint(c, 0.08)}" stroke="${col('ink')}" stroke-width="4"/>` +
        `<path d="M${x0} ${y0} L${x0 + 80} ${y0 - 70} H${x0 + S + 80} V${y0 + S - 70} L${x0 + S} ${y0 + S} M${x0 + S} ${y0} L${x0 + S + 80} ${y0 - 70}" fill="none" stroke="${col('ink')}" stroke-width="4"/></g>`]];
      if (p.edge) parts.push(['edge', text(x0 + S / 2, y0 + S + 40, p.edge, { size: 26, weight: 700 })]);
      if (p.row) parts.push(['row', `<rect class="f" x="${x0}" y="${r1(y0 + S - s)}" width="${S}" height="${r1(s)}" fill="${tint(c, 0.55)}"/>` + text(lx, y0 + S - s / 2 + 9, p.row, { size: 25, color: c, anchor: 'start' })]);
      if (p.layer) parts.push(['layer', `<g class="f"><rect x="${x0}" y="${y0}" width="${S}" height="${S}" fill="${tint(c, 0.3)}"/><g stroke="rgba(255,255,255,.35)" stroke-width="1.5">${grid}</g></g>` +
        text(lx, y0 + S / 2, p.layer, { size: 25, color: c, anchor: 'start' })]);
      if (p.stack) parts.push(['stack', text(lx, y0 + S / 2 + 44, p.stack, { size: 25, color: c, anchor: 'start' })]);
      if (p.caption) parts.push(['caption', text(x0 + S / 2 + 40, y0 + S + 84, p.caption, { size: 24, color: 'muted' })]);
      const w = Math.max(lx + Math.max(...[p.row, p.layer, p.stack].map((t) => textWidth(t, 25))), x0 + S / 2 + 40 + textWidth(p.caption, 24) / 2) + 10;
      return { w, h: y0 + S + (p.caption ? 100 : 56), parts };
    },
  },

  number_line: {
    doc: 'A number line with ticks, marked points, shaded intervals and hops (arcs from one value to another, e.g. "+3"). Parts: line, then each point, interval and hop by its id.',
    params: obj({ min: num, max: num, step: { type: 'number', exclusiveMinimum: 0 }, label_every: { type: 'integer', minimum: 1 },
      points: { type: 'array', items: obj({ id, value: num, label: str, color, open: { type: 'boolean' } }, ['id', 'value']) },
      intervals: { type: 'array', items: obj({ id, from: num, to: num, label: str, color }, ['id', 'from', 'to']) },
      hops: { type: 'array', items: obj({ id, from: num, to: num, label: str, color }, ['id', 'from', 'to']) } }, ['min', 'max', 'step']),
    example: { min: -5, max: 5, step: 1, points: [{ id: 'a', value: -2, label: 'start', color: 'blue' }],
      hops: [{ id: 'h', from: -2, to: 3, label: '+5', color: 'green' }] },
    shownNumbers: (p) => [...(p.points || []).map((x) => x.value), ...(p.intervals || []).flatMap((x) => [x.from, x.to]), ...(p.hops || []).flatMap((x) => [x.from, x.to])],
    render(p) {
      // 700 units wide: at 1.1–1.5 px per unit its labels stay 28–40 px in a split column or a wide board.
      const W = 700, x0 = 40, X = (v) => x0 + ((v - p.min) / (p.max - p.min)) * W, y = 160, n = Math.round((p.max - p.min) / p.step);
      const every = p.label_every || Math.max(1, Math.ceil(n / 8));
      let line = `<g class="d"><line x1="${x0 - 20}" y1="${y}" x2="${x0 + W + 20}" y2="${y}" stroke="${col('ink')}" stroke-width="4"/>`;
      let labels = '';
      for (let i = 0; i <= n; i++) {
        const v = +(p.min + i * p.step).toFixed(6), x = X(v);
        line += `<line x1="${r1(x)}" y1="${y - (i % every ? 8 : 14)}" x2="${r1(x)}" y2="${y + (i % every ? 8 : 14)}" stroke="${col('muted')}" stroke-width="3"/>`;
        if (i % every === 0) labels += text(x, y + 46, v, { size: 24, color: 'muted' });
      }
      // Labels under the line go in the first row where they do not touch a label already placed (points close
      // together, like an average next to an isotope mass, would otherwise print on top of each other).
      const rows = [];
      const place = (x, label, size) => { // -> [label centre kept inside the drawing, baseline]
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
        const c = h.color || 'green', a = X(h.from), b = X(h.to), m = (a + b) / 2, rise = Math.min(110, 30 + Math.abs(b - a) / 3);
        const dir = Math.sign(b - a) || 1;
        parts.push([h.id, `<path class="d" d="M${r1(a)} ${y - 18} Q${r1(m)} ${r1(y - 18 - 2 * rise)} ${r1(b)} ${y - 18} M${r1(b - dir * 14)} ${y - 34} L${r1(b)} ${y - 18} L${r1(b - dir * 2)} ${y - 38}" fill="none" stroke="${col(c)}" stroke-width="5"/>` +
          text(m, y - 28 - rise, h.label, { size: 26, weight: 800, color: c })]);
      }
      for (const pt of p.points || []) {
        const c = pt.color || 'yellow', cx = X(pt.value), [lx, ly] = place(cx, pt.label, 24);
        // A thin leader from the point to a label pushed into a lower row.
        const leader = ly > y + 86 ? `<line class="f" x1="${r1(cx)}" y1="${y + 14}" x2="${r1(cx)}" y2="${ly - 24}" stroke="${col(c)}" stroke-width="2" stroke-dasharray="4 4"/>` : '';
        parts.push([pt.id, `<circle class="f" cx="${r1(cx)}" cy="${y}" r="12" fill="${pt.open ? 'var(--bg)' : col(c)}" stroke="${col(c)}" stroke-width="4"/>` +
          leader + text(lx, ly, pt.label, { size: 24, color: c, weight: 700 })]);
      }
      return { w: W + 80, h: y + 104 + Math.max(0, rows.length - 1) * 36, parts };
    },
  },

  graph: {
    doc: 'Axes with function curves (expressions in x, e.g. "2*x^2 - 3", "sin(x)", "exp(-x/2)", or data points), optional shaded area or Riemann rectangles under a curve, and marked points with dashed guides to the axes. Parts: axes, shade (if shade), then each curve and point by its id.',
    params: obj({ x: { type: 'array', items: num, minItems: 2, maxItems: 2 }, y: { type: 'array', items: num, minItems: 2, maxItems: 2 },
      x_label: str, y_label: str,
      curves: { type: 'array', items: obj({ id, expr: str, data: { type: 'array', items: { type: 'array', items: num, minItems: 2, maxItems: 2 } }, label: str, color, dashed: { type: 'boolean' } }, ['id']) },
      points: { type: 'array', items: obj({ id, x: num, y: num, label: str, color, guides: { type: 'boolean' } }, ['id', 'x', 'y']) },
      shade: obj({ from: num, to: num, curve: str, rectangles: { type: 'integer', minimum: 1, maximum: 40 }, color, label: str }, ['from', 'to']) }, ['x', 'y']),
    example: { x: [-1, 4], y: [-4, 6], x_label: 'x', y_label: 'y', curves: [{ id: 'f', expr: 'x^2 - 2*x - 3', label: 'y = x² − 2x − 3', color: 'blue' }],
      points: [{ id: 'root', x: 3, y: 0, label: 'root x = 3', color: 'yellow' }] },
    check: (p) => {
      const errs = [];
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
      let axes = `<g class="d"><line x1="${L}" y1="${r1(Y(ax))}" x2="${L + W + 10}" y2="${r1(Y(ax))}" stroke="${col('ink')}" stroke-width="3"/>` +
        `<line x1="${r1(X(ay))}" y1="${T + H}" x2="${r1(X(ay))}" y2="${T - 10}" stroke="${col('ink')}" stroke-width="3"/></g>`;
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
          if (sorted?.length) {
            if (x <= sorted[0][0]) return sorted[0][1];
            if (x >= sorted.at(-1)[0]) return sorted.at(-1)[1];
            for (let i = 1; i < sorted.length; i++) {
              if (x <= sorted[i][0]) {
                const [x0, y0] = sorted[i - 1], [x1, y1] = sorted[i];
                return y0 + ((x - x0) / Math.max(1e-9, x1 - x0)) * (y1 - y0);
              }
            }
          }
          return ax;
        };
        let shadeSvg = '';
        if (p.shade.rectangles) {
          const n = p.shade.rectangles, step = (f1 - f0) / n;
          for (let i = 0; i < n; i++) {
            const rx0 = f0 + i * step, rx1 = rx0 + step, yv = clampY(yAt((rx0 + rx1) / 2));
            const pyTop = Math.min(Y(yv), Y(ax)), pyH = Math.abs(Y(yv) - Y(ax));
            shadeSvg += `<rect class="f" x="${r1(X(rx0))}" y="${r1(pyTop)}" width="${r1(Math.max(1, X(rx1) - X(rx0)))}" height="${r1(pyH)}" fill="${tint(sc, 0.28)}" stroke="${col(sc)}" stroke-width="2"/>`;
          }
        } else {
          let d = `M${r1(X(f0))} ${r1(Y(ax))}`;
          for (let i = 0; i <= 80; i++) { const x = f0 + ((f1 - f0) * i) / 80; d += ` L${r1(X(x))} ${r1(Y(clampY(yAt(x))))}`; }
          d += ` L${r1(X(f1))} ${r1(Y(ax))} Z`;
          shadeSvg += `<path class="f" d="${d}" fill="${tint(sc, 0.25)}" stroke="none"/>`;
        }
        if (p.shade.label) {
          const xm = (f0 + f1) / 2, ym = (ax + clampY(yAt(xm))) / 2;
          shadeSvg += text(X(xm), Y(ym) + 8, p.shade.label, { size: 22, weight: 700, color: sc });
        }
        parts.push(['shade', shadeSvg]);
      }
      for (const c of p.curves || []) {
        const color = c.color || 'blue', pts = c.data || Array.from({ length: 241 }, (_, i) => { const x = xa + ((xb - xa) * i) / 240; return [x, evalExpr(c.expr, x)]; });
        let d = '', pen = false, last = null;
        for (const [x, y] of pts) {
          const ok = Number.isFinite(y) && y >= ya - (yb - ya) * 0.02 && y <= yb + (yb - ya) * 0.02;
          if (ok) { d += `${pen ? 'L' : 'M'}${r1(X(x))} ${r1(Y(y))} `; last = [x, y]; }
          pen = ok;
        }
        parts.push([c.id, `<path class="d" d="${d.trim()}" fill="none" stroke="${col(color)}" stroke-width="5"${c.dashed ? ' stroke-dasharray="12 8"' : ''}/>` +
          (last ? text(Math.min(X(last[0]), L + W - 10), Math.max(T + 20, Y(last[1]) - 14), c.label, { size: 24, color, weight: 700, anchor: 'end' }) : '')]);
      }
      for (const pt of p.points || []) {
        const c = pt.color || 'yellow', px = X(pt.x), py = Y(pt.y);
        parts.push([pt.id, (pt.guides ? `<path class="d" d="M${r1(px)} ${r1(Y(ax))} V${r1(py)} H${r1(X(ay))}" fill="none" stroke="${col(c)}" stroke-width="2.5" stroke-dasharray="7 6"/>` : '') +
          `<circle class="f" cx="${r1(px)}" cy="${r1(py)}" r="10" fill="${col(c)}"/>` + text(px + 14, py - 16, pt.label, { size: 24, color: c, weight: 700, anchor: 'start' })]);
      }
      return { w: L + W + 40 + textWidth(p.x_label, 24, true), h: T + H + 50, parts };
    },
  },

  orbital_boxes: {
    doc: 'Orbital box diagram: one box per orbital (s 1, p 3, d 5, f 7), filled with up and down arrows by Hund’s rule. Parts: one per subshell, by its id.',
    params: obj({ subshells: { type: 'array', minItems: 1, maxItems: 8, items: obj({ id, label: { type: 'string', pattern: '^[1-7][spdf]$' },
      electrons: { type: 'integer', minimum: 0, maximum: 14 }, color }, ['id', 'label', 'electrons']) } }, ['subshells']),
    example: { subshells: [{ id: 's1', label: '1s', electrons: 2 }, { id: 's2', label: '2s', electrons: 2 }, { id: 'p2', label: '2p', electrons: 4, color: 'orange' }] },
    render(p) {
      const B = 60, gap = 46;
      let x = 10;
      const parts = p.subshells.map((s) => {
        const n = { s: 1, p: 3, d: 5, f: 7 }[s.label[1]], c = s.color || 'blue', e = Math.min(s.electrons, 2 * n);
        let svg = '';
        for (let i = 0; i < n; i++) {
          const bx = x + i * B;
          svg += `<rect class="d" x="${bx}" y="20" width="${B}" height="${B}" fill="none" stroke="${col('ink')}" stroke-width="3"/>`;
          if (e > i) svg += arrow(bx + 22, 70, bx + 22, 30, c, 4, 10);
          if (e > n + i) svg += arrow(bx + 38, 30, bx + 38, 70, c, 4, 10);
        }
        svg += text(x + (n * B) / 2, 116, s.label, { size: 28, weight: 700, color: c });
        x += n * B + gap;
        return [s.id, svg];
      });
      return { w: x - gap + 20, h: 130, parts };
    },
  },

  forces: {
    doc: 'Free-body diagram: a block on a flat surface, on an incline or hanging free, with force arrows from its centre (angle in degrees: 0 = right, 90 = up; length scales with magnitude). Parts: surface, body, then each force by its id.',
    params: obj({ surface: { enum: ['none', 'flat', 'incline'] }, incline_deg: { type: 'number', minimum: 5, maximum: 60 }, body: str,
      forces: { type: 'array', minItems: 1, maxItems: 6, items: obj({ id, angle: num, magnitude: { type: 'number', exclusiveMinimum: 0 }, label: str, color }, ['id', 'angle', 'label']) } }, ['forces']),
    example: { surface: 'incline', incline_deg: 30, body: 'm', forces: [{ id: 'W', angle: -90, magnitude: 1, label: 'weight mg', color: 'orange' },
      { id: 'N', angle: 60, magnitude: 0.87, label: 'normal N', color: 'blue' }, { id: 'f', angle: 30, magnitude: 0.5, label: 'friction', color: 'green' }] },
    shownNumbers: (p) => (p.forces || []).map((x) => x.magnitude).filter((x) => x !== undefined),
    render(p) {
      const cx = 380, cy = 270, a = p.surface === 'incline' ? (p.incline_deg || 30) : 0, max = Math.max(...p.forces.map((f) => f.magnitude ?? 1));
      const parts = [];
      if (p.surface === 'flat') parts.push(['surface', `<line class="d" x1="${cx - 260}" y1="${cy + 46}" x2="${cx + 260}" y2="${cy + 46}" stroke="${col('muted')}" stroke-width="5"/>`]);
      if (p.surface === 'incline') {
        // The slope passes under the middle of the block's (rotated) base.
        const t = (a * Math.PI) / 180, len = 560, px = cx + 45 * Math.sin(t), py = cy + 45 * Math.cos(t);
        const sx = px - (len / 2) * Math.cos(t), sy = py + (len / 2) * Math.sin(t), tx = px + (len / 2) * Math.cos(t), ty = py - (len / 2) * Math.sin(t);
        parts.push(['surface', `<path class="d" d="M${r1(sx)} ${r1(sy)} L${r1(tx)} ${r1(ty)} L${r1(tx)} ${r1(sy)} Z" fill="${tint('muted', 0.12)}" stroke="${col('muted')}" stroke-width="4"/>`]);
      }
      parts.push(['body', `<g transform="rotate(${-a} ${cx} ${cy})"><rect class="d" x="${cx - 60}" y="${cy - 45}" width="120" height="90" rx="8" fill="#3a4358" stroke="${col('ink')}" stroke-width="4"/></g>` +
        text(cx, cy + 10, p.body, { size: 28, weight: 700 })]);
      for (const f of p.forces) {
        // Arrows start at the block's edge, so the body's label stays readable.
        const t = (f.angle * Math.PI) / 180, rel = ((f.angle - a) * Math.PI) / 180;
        const r0 = Math.min(60 / Math.max(1e-6, Math.abs(Math.cos(rel))), 45 / Math.max(1e-6, Math.abs(Math.sin(rel))));
        const L = 60 + 120 * ((f.magnitude ?? 1) / max), c = f.color || 'yellow';
        const x0 = cx + r0 * Math.cos(t), y0 = cy - r0 * Math.sin(t), ex = cx + (r0 + L) * Math.cos(t), ey = cy - (r0 + L) * Math.sin(t);
        const lx = cx + (r0 + L + 22) * Math.cos(t), ly = cy - (r0 + L + 22) * Math.sin(t) + 9;
        parts.push([f.id, arrow(x0, y0, ex, ey, c, 6) + text(lx, ly, f.label, { size: 25, weight: 700, color: c, anchor: Math.cos(t) > 0.3 ? 'start' : Math.cos(t) < -0.3 ? 'end' : 'middle' })]);
      }
      return { w: 760, h: 560, parts };
    },
  },
  energy_levels: {
    doc: 'Energy-level diagram of a one-electron atom or ion (H, He⁺, Li²⁺): levels n = 1… as lines spaced like −1/n² (or evenly), and transitions as arrows (down = emission, up = absorption) with a label each. Parts: levels, then each transition by its id, caption.',
    params: obj({ top: { type: 'integer', minimum: 2, maximum: 7 }, spacing: { enum: ['bohr', 'even'] }, species: str,
      energies: { type: 'array', items: str, maxItems: 7 },
      transitions: { type: 'array', minItems: 1, maxItems: 4, items: obj({ id, from: { type: 'integer', minimum: 1, maximum: 7 }, to: { type: 'integer', minimum: 1, maximum: 7 }, label: str, color }, ['id', 'from', 'to']) },
      caption: str }, ['top', 'transitions']),
    example: { top: 6, species: 'He⁺', transitions: [{ id: 'emit', from: 5, to: 2, label: 'photon: λ = ?', color: 'purple' }], caption: 'down a level = a photon out' },
    check: (p) => p.transitions.filter((t) => t.from > p.top || t.to > p.top || t.from === t.to).map((t) => ({ message: `transition ${t.id}: levels must be different and at most top (${p.top})` })),
    render(p) {
      const H = 460, y0 = 60, xL = 150, xR = 560;
      // Levels crowd together towards the top as in a real atom (spaced like 1/n, gentler than 1/n² so they stay apart).
      const y = (n) => (p.spacing === 'even' ? y0 + H - ((n - 1) / (p.top - 1)) * H : y0 + H * (1 / n - 1 / p.top) / (1 - 1 / p.top));
      let lv = '', lastLabel = Infinity;
      for (let n = 1; n <= p.top; n++) {
        lv += `<line class="d" x1="${xL}" y1="${r1(y(n))}" x2="${xR}" y2="${r1(y(n))}" stroke="${col('ink')}" stroke-width="${n === 1 ? 5 : 3}"/>`;
        if (lastLabel - y(n) >= 26) { lv += text(xL - 16, y(n) + 8, `n = ${n}`, { size: 24, anchor: 'end', color: 'muted' }); lastLabel = y(n); }
        if (p.energies?.[n - 1]) lv += text(xR + 14, y(n) + 8, p.energies[n - 1], { size: 22, anchor: 'start', color: 'muted' });
      }
      lv += text(xL - 16, y0 - 22, 'energy ↑', { size: 22, anchor: 'end', color: 'muted' });
      if (p.species) lv += text((xL + xR) / 2, y0 - 22, p.species, { size: 28, weight: 700 });
      const parts = [['levels', lv]];
      p.transitions.forEach((t, i) => {
        const x = xL + 90 + i * 100, c = t.color || 'purple', a = y(t.from), b = y(t.to), down = t.from > t.to;
        let svg = arrow(x, a + (down ? 4 : -4), x, b + (down ? -6 : 6), c, 6, 18);
        if (down) svg += wavy(x + 12, b - 16, x + 120, b - 60, c, 4);
        if (t.label) svg += down ? text(x + 128, b - 66, t.label, { size: 24, weight: 700, color: c, anchor: 'start' }) : text(x + 22, (a + b) / 2 + 8, t.label, { size: 24, weight: 700, color: c, anchor: 'start' });
        parts.push([t.id, svg]);
      });
      if (p.caption) parts.push(['caption', text((xL + xR) / 2, y0 + H + 52, p.caption, { size: 24, color: 'yellow' })]);
      return { w: xR + 180 + Math.max(0, ...p.transitions.map((t) => textWidth(t.label, 24, true) - 60)), h: y0 + H + (p.caption ? 70 : 24), parts };
    },
  },

  periodic_snippet: {
    doc: 'A window of the periodic table: the cells of some elements at their group and period, with trend arrows along its edges (atomic radius, ionisation energy...). Parts: cells, then el_<Symbol> for each element (to highlight one), then each trend by its id.',
    params: obj({ elements: { type: 'array', minItems: 1, maxItems: 24, items: obj({ symbol: { type: 'string', pattern: '^[A-Z][a-z]?$' }, group: { type: 'integer', minimum: 1, maximum: 18 },
      period: { type: 'integer', minimum: 1, maximum: 7 }, note: str, color }, ['symbol', 'group', 'period']) },
      trends: { type: 'array', maxItems: 3, items: obj({ id, direction: { enum: ['right', 'left', 'up', 'down'] }, label: str, color }, ['id', 'direction', 'label']) } }, ['elements']),
    example: { elements: [{ symbol: 'Be', group: 2, period: 2 }, { symbol: 'Mg', group: 2, period: 3 }, { symbol: 'Ca', group: 2, period: 4, color: 'orange', note: 'lowest IE' },
      { symbol: 'Si', group: 14, period: 3 }, { symbol: 'S', group: 16, period: 3 }],
    trends: [{ id: 'across', direction: 'right', label: 'ionisation energy rises', color: 'blue' }, { id: 'down', direction: 'down', label: 'ionisation energy falls', color: 'orange' }] },
    render(p) {
      // Only the groups used, in order (a gap mark where groups are skipped), so the window stays compact.
      const groups = [...new Set(p.elements.map((e) => e.group))].sort((a, b) => a - b);
      const periods = [...new Set(p.elements.map((e) => e.period))].sort((a, b) => a - b);
      const pmin = periods[0], pmax = periods.at(-1), C = 104, x0 = 70, y0 = 70;
      const gx = new Map(); let x = x0;
      groups.forEach((g, i) => { if (i && g > groups[i - 1] + 1) x += 34; gx.set(g, x); x += C; });
      const yOf = (per) => y0 + (per - pmin) * C;
      let cells = '';
      for (const [g, gxv] of gx) cells += text(gxv + C / 2, y0 - 16, `${g}`, { size: 20, color: 'muted' });
      for (let per = pmin; per <= pmax; per++) cells += text(x0 - 16, yOf(per) + C / 2 + 7, `${per}`, { size: 20, color: 'muted', anchor: 'end' });
      for (const [g, gxv] of gx) for (let per = pmin; per <= pmax; per++) cells += `<rect class="d" x="${gxv + 3}" y="${yOf(per) + 3}" width="${C - 6}" height="${C - 6}" rx="8" fill="none" stroke="${tint('muted', 0.35)}" stroke-width="2"/>`;
      const parts = [['cells', cells]];
      for (const e of p.elements) {
        const ex = gx.get(e.group), ey = yOf(e.period), c = e.color || 'blue';
        parts.push([`el_${e.symbol}`, `<rect class="f" x="${ex + 3}" y="${ey + 3}" width="${C - 6}" height="${C - 6}" rx="8" fill="${tint(c, 0.22)}" stroke="${col(c)}" stroke-width="3"/>` +
          text(ex + C / 2, ey + C / 2 + 13, e.symbol, { size: 38, weight: 800, color: c }) + (e.note ? text(ex + C / 2, ey + C + 26, e.note, { size: 20, color: c }) : '')]);
      }
      const W = x, Hh = yOf(pmax) + C;
      const noteRoom = p.elements.some((e) => e.note && e.period === pmax) ? 34 : 0;
      for (const t of p.trends || []) {
        const c = t.color || 'yellow';
        const svg = t.direction === 'right' || t.direction === 'left'
          ? (t.direction === 'right' ? arrow(x0, Hh + noteRoom + 34, W, Hh + noteRoom + 34, c, 5) : arrow(W, Hh + noteRoom + 34, x0, Hh + noteRoom + 34, c, 5)) + text((x0 + W) / 2, Hh + noteRoom + 74, t.label, { size: 24, weight: 700, color: c })
          : (t.direction === 'down' ? arrow(W + 34, y0, W + 34, Hh, c, 5) : arrow(W + 34, Hh, W + 34, y0, c, 5)) + text(W + 52, (y0 + Hh) / 2 + 8, t.label, { size: 24, weight: 700, color: c, anchor: 'start' });
        parts.push([t.id, svg]);
      }
      const vLabel = Math.max(0, ...(p.trends || []).filter((t) => t.direction === 'up' || t.direction === 'down').map((t) => textWidth(t.label, 24, true) + 60));
      const hRoom = (p.trends || []).some((t) => t.direction === 'right' || t.direction === 'left') ? 90 : 10;
      return { w: Math.max(W + vLabel + 20, x0 + Math.max(0, ...(p.trends || []).map((t) => textWidth(t.label, 24, true))) + 20), h: Hh + noteRoom + hRoom, parts };
    },
  },

  two_bulbs: {
    doc: 'Two gas bulbs joined by a valve (closed, or open with the gases mixing): each bulb with its gas, volume and pressure, and dots for its amount. Parts: bulb0, bulb1, valve, then mix (the open, mixed state) if mixed is given, caption.',
    params: obj({ bulbs: { type: 'array', minItems: 2, maxItems: 2, items: obj({ gas: str, volume: str, pressure: str, dots: { type: 'integer', minimum: 0, maximum: 40 }, color }, ['gas']) },
      valve: { enum: ['closed', 'open'] }, mixed: obj({ label: str, dots: { type: 'integer', minimum: 0, maximum: 60 }, color }), caption: str }, ['bulbs']),
    example: { bulbs: [{ gas: 'NO', volume: '4.00 L', pressure: '0.500 atm', dots: 8, color: 'blue' }, { gas: 'O₂', volume: '2.00 L', pressure: '1.00 atm', dots: 8, color: 'orange' }],
      valve: 'closed', mixed: { label: 'after: NO₂ + leftover O₂ in 6.00 L', dots: 12, color: 'green' }, caption: 'open the valve: one big container' },
    render(p) {
      const R = [130, 100], cx = [180, 560], cy = 210;
      const dotsIn = (x, y, r, n, c, seed) => { let s = seed * 9301 + 49297, out = ''; const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
        for (let i = 0; i < n; i++) { const a = rnd() * 2 * Math.PI, d = Math.sqrt(rnd()) * (r - 20); out += `<circle cx="${r1(x + d * Math.cos(a))}" cy="${r1(y + d * Math.sin(a))}" r="7" fill="${col(c)}"/>`; } return out; };
      const parts = p.bulbs.map((b, k) => {
        const c = b.color || (k ? 'orange' : 'blue');
        return [`bulb${k}`, `<circle class="d" cx="${cx[k]}" cy="${cy}" r="${R[k]}" fill="${tint(c, 0.08)}" stroke="${col('ink')}" stroke-width="4"/>` +
          `<g class="f">${dotsIn(cx[k], cy, R[k], b.dots ?? 8, c, k + 1)}</g>` +
          text(cx[k], cy + R[k] + 40, b.gas, { size: 30, weight: 800, color: c }) +
          text(cx[k], cy + R[k] + 72, [b.volume, b.pressure].filter(Boolean).join(' · '), { size: 24, color: c })];
      });
      const open = p.valve === 'open', vx = (cx[0] + R[0] + cx[1] - R[1]) / 2;
      parts.push(['valve', `<g class="d"><line x1="${cx[0] + R[0]}" y1="${cy}" x2="${cx[1] - R[1]}" y2="${cy}" stroke="${col('ink')}" stroke-width="12"/>` +
        `<line x1="${cx[0] + R[0]}" y1="${cy}" x2="${cx[1] - R[1]}" y2="${cy}" stroke="#000" stroke-width="5"/></g>` +
        `<rect class="f" x="${vx - 16}" y="${cy - 30}" width="32" height="60" rx="6" fill="${open ? tint('green', 0.5) : tint('pink', 0.5)}" stroke="${col('ink')}" stroke-width="3"/>` +
        text(vx, cy - 44, open ? 'valve open' : 'valve closed', { size: 22, color: 'muted' })]);
      let h = cy + 130 + 100;
      if (p.mixed) {
        const c = p.mixed.color || 'green';
        parts.push(['mix', `<g class="f" opacity=".95">${dotsIn(cx[0], cy, R[0], Math.round((p.mixed.dots ?? 12) * 0.6), c, 7)}${dotsIn(cx[1], cy, R[1], Math.round((p.mixed.dots ?? 12) * 0.4), c, 8)}</g>` +
          (p.mixed.label ? text((cx[0] + cx[1]) / 2, h + 10, p.mixed.label, { size: 25, weight: 700, color: c }) : '')]);
        h += 30;
      }
      if (p.caption) { parts.push(['caption', text((cx[0] + cx[1]) / 2, h + 36, p.caption, { size: 24, color: 'yellow' })]); h += 50; }
      return { w: 720, h: h + 10, parts };
    },
  },

  gas_over_water: {
    doc: 'Gas collected over water: a flask producing gas, a tube into an upside-down cylinder in a water trough, and a stacked bar showing that the pressure inside is the gas plus water vapour (it equals the barometric pressure when the levels match). Parts: flask, trough, cylinder, bubbles, bar_gas, bar_water, total, caption.',
    params: obj({ gas: str, gas_label: str, water_label: str, total_label: str, volume: str, color, caption: str }, ['gas']),
    example: { gas: 'O₂', gas_label: 'O₂: 725.4 mmHg', water_label: 'water vapour: 23.8 mmHg', total_label: 'barometer: 749.2 mmHg', volume: '395 mL', color: 'blue',
      caption: 'the cylinder holds gas AND water vapour' },
    render(p) {
      const c = p.color || 'blue', parts = [];
      parts.push(['flask', `<path class="d" d="M60 300 L60 250 L40 330 Q30 380 90 380 L150 380 Q210 380 200 330 L180 250 L180 300" fill="none" stroke="${col('ink')}" stroke-width="4"/>` +
        `<path class="d" d="M90 250 L90 210 L150 210 L150 250 M120 210 L120 150 L320 150 L320 335 L380 335" fill="none" stroke="${col('ink')}" stroke-width="5"/>`]);
      parts.push(['trough', `<path class="d" d="M240 260 L240 400 L520 400 L520 260" fill="none" stroke="${col('ink')}" stroke-width="5"/>` +
        `<rect class="f" x="243" y="300" width="274" height="97" fill="${tint('blue', 0.18)}"/>`]);
      parts.push(['cylinder', `<path class="d" d="M350 360 L350 80 Q350 66 364 66 L436 66 Q450 66 450 80 L450 360" fill="none" stroke="${col('ink')}" stroke-width="5"/>` +
        `<rect class="f" x="353" y="300" width="94" height="60" fill="${tint('blue', 0.3)}"/>` + (p.volume ? text(470, 120, p.volume, { size: 24, color: c, anchor: 'start' }) : '')]);
      let bub = '';
      for (let i = 0; i < 9; i++) bub += `<circle cx="${r1(380 + (i % 3) * 20)}" cy="${r1(100 + Math.floor(i / 3) * 60 + (i % 2) * 18)}" r="${7 + (i % 3) * 2}" fill="${tint(c, 0.75)}"/>`;
      bub += `<circle cx="335" cy="285" r="7" fill="${tint(c, 0.75)}"/><circle cx="342" cy="262" r="6" fill="${tint(c, 0.75)}"/>`;
      parts.push(['bubbles', `<g class="f">${bub}</g>` + text(400, 40, p.gas, { size: 30, weight: 800, color: c })]);
      // The pressure bar: gas + water vapour = total.
      const bx = 620, bw = 70, top = 80, bot = 380, split = top + (bot - top) * 0.15;
      parts.push(['bar_gas', `<rect class="f" x="${bx}" y="${r1(split)}" width="${bw}" height="${r1(bot - split)}" fill="${tint(c, 0.55)}" stroke="${col(c)}" stroke-width="3"/>` +
        text(bx + bw + 16, (split + bot) / 2 + 8, p.gas_label || p.gas, { size: 24, weight: 700, color: c, anchor: 'start' })]);
      parts.push(['bar_water', `<rect class="f" x="${bx}" y="${top}" width="${bw}" height="${r1(split - top)}" fill="${tint('grey', 0.55)}" stroke="${col('grey')}" stroke-width="3"/>` +
        text(bx + bw + 16, (top + split) / 2 + 8, p.water_label || 'water vapour', { size: 24, color: 'grey', anchor: 'start' })]);
      const lw = Math.max(textWidth(p.gas_label || p.gas, 24, true), textWidth(p.water_label || 'water vapour', 24), textWidth(p.total_label, 24, true));
      if (p.total_label) parts.push(['total', `<path class="d" d="M${bx - 14} ${top} H${bx - 26} V${bot} H${bx - 14}" fill="none" stroke="${col('yellow')}" stroke-width="4"/>` +
        text(bx + bw / 2, top - 22, p.total_label, { size: 24, weight: 700, color: 'yellow' })]);
      if (p.caption) parts.push(['caption', text(360, 450, p.caption, { size: 24, color: 'yellow' })]);
      return { w: Math.max(bx + bw + 30 + lw, bx + bw / 2 + textWidth(p.total_label, 24, true) / 2 + 10), h: p.caption ? 470 : 420, parts };
    },
  },

  manometer: {
    doc: 'A manometer: a gas bulb joined to a U-tube of mercury (open to the air, or closed), the two mercury levels and the height difference between them. Parts: bulb, tube, mercury, levels (the difference h), labels, caption.',
    params: obj({ end: { enum: ['open', 'closed'] }, higher: { enum: ['gas side', 'open side'] }, gas: str, h_label: str, gas_label: str, air_label: str, color, caption: str }, ['end', 'higher']),
    example: { end: 'open', higher: 'open side', gas: 'H₂', h_label: 'h = 95 mm', gas_label: 'P(gas) = P(air) + h', air_label: 'P(air)', color: 'blue', caption: 'mercury is pushed toward the lower pressure' },
    render(p) {
      const c = p.color || 'blue', parts = [], lx = 300, rx = 420, base = 420, d = 70;
      const yGas = p.higher === 'gas side' ? 220 - d / 2 : 220 + d / 2, yOpen = p.higher === 'gas side' ? 220 + d / 2 : 220 - d / 2;
      parts.push(['bulb', `<circle class="d" cx="140" cy="150" r="90" fill="${tint(c, 0.1)}" stroke="${col('ink')}" stroke-width="4"/>` +
        `<path class="d" d="M228 150 H${lx}" stroke="${col('ink')}" stroke-width="10" fill="none"/>` + (p.gas ? text(140, 160, p.gas, { size: 32, weight: 800, color: c }) : '')]);
      parts.push(['tube', `<path class="d" d="M${lx - 16} 140 V${base} Q${lx - 16} ${base + 40} ${(lx + rx) / 2} ${base + 40} Q${rx + 16} ${base + 40} ${rx + 16} ${base} V${p.end === 'closed' ? 60 : 40}` +
        `${p.end === 'closed' ? ` H${rx - 16} V${base} ` : ''} M${lx + 16} 160 V${base} Q${lx + 16} ${base + 8} ${(lx + rx) / 2} ${base + 8} Q${rx - 16} ${base + 8} ${rx - 16} ${base} V40" fill="none" stroke="${col('ink')}" stroke-width="4"/>`]);
      parts.push(['mercury', `<path class="f" d="M${lx - 14} ${yGas} V${base} Q${lx - 14} ${base + 38} ${(lx + rx) / 2} ${base + 38} Q${rx + 14} ${base + 38} ${rx + 14} ${base} V${yOpen} H${rx - 14} V${base} Q${rx - 14} ${base + 10} ${(lx + rx) / 2} ${base + 10} Q${lx + 14} ${base + 10} ${lx + 14} ${base} V${yGas} Z" fill="${tint('grey', 0.85)}"/>` +
        text((lx + rx) / 2, base + 76, 'mercury', { size: 22, color: 'grey' })]);
      const top = Math.min(yGas, yOpen), bot = Math.max(yGas, yOpen), ax = rx + 70;
      parts.push(['levels', `<path class="d" d="M${lx - 30} ${yGas} H${ax + 10} M${rx + 24} ${yOpen} H${ax + 10}" stroke="${col('yellow')}" stroke-width="2" stroke-dasharray="6 6" fill="none"/>` +
        arrow(ax, bot, ax, top + 2, 'yellow', 4, 12) + arrow(ax, top, ax, bot - 2, 'yellow', 4, 12) +
        (p.h_label ? text(ax + 16, (top + bot) / 2 + 8, p.h_label, { size: 25, weight: 700, color: 'yellow', anchor: 'start' }) : '')]);
      const labels = (p.gas_label ? text(140, 280, p.gas_label, { size: 24, weight: 700, color: c }) : '') +
        (p.end === 'open' && p.air_label ? text(rx, 26, p.air_label, { size: 24, color: 'muted' }) + arrow(rx, 34, rx, 70, 'muted', 3, 10) : '') +
        (p.end === 'closed' ? text(rx, 40, 'vacuum', { size: 22, color: 'muted' }) : '');
      if (labels) parts.push(['labels', labels]);
      if (p.caption) parts.push(['caption', text(300, base + 120, p.caption, { size: 24, color: 'yellow' })]);
      return { w: Math.max(ax + 30 + textWidth(p.h_label, 25, true), textWidth(p.caption, 24) + 20), h: base + (p.caption ? 140 : 90), parts };
    },
  },

  mole_map: {
    doc: 'A road map for a stoichiometry chain: boxes for the quantities (mass of A, moles of A, moles of B, volume...) joined by arrows labelled with the conversion (÷ molar mass, × mole ratio, ÷ concentration). Parts: box0, box1... and step1, step2... (the arrow into each box), caption.',
    params: obj({ boxes: { type: 'array', minItems: 2, maxItems: 5, items: obj({ label: str, value: str, color }, ['label']) },
      steps: { type: 'array', minItems: 1, maxItems: 4, items: str }, caption: str }, ['boxes', 'steps']),
    example: { boxes: [{ label: 'mass CaCO₃', value: '2.5 g', color: 'blue' }, { label: 'mol CaCO₃', value: '0.025 mol', color: 'blue' }, { label: 'mol K₂CO₃', value: '0.025 mol', color: 'orange' }, { label: 'M of K₂CO₃', value: '0.25 M', color: 'green' }],
      steps: ['÷ 100.09 g/mol', '× 1 (1 : 1)', '÷ 0.100 L'], caption: 'every arrow is one unit conversion' },
    check: (p) => (p.steps.length !== p.boxes.length - 1 ? [{ message: `${p.boxes.length} boxes need ${p.boxes.length - 1} steps (one per arrow)` }] : []),
    render(p) {
      const bw = Math.max(200, ...p.boxes.map((b) => Math.max(textWidth(b.label, 24, true), textWidth(b.value, 30, true)) + 40));
      const gap = Math.max(150, ...p.steps.map((s) => textWidth(s, 24, true) + 30)), bh = 120, y = 60;
      const parts = [];
      p.boxes.forEach((b, i) => {
        const x = 10 + i * (bw + gap), c = b.color || 'blue';
        if (i) {
          const ax = x - gap + 10;
          parts.push([`step${i}`, arrow(ax, y + bh / 2, x - 10, y + bh / 2, 'yellow', 5) + text(ax + (gap - 20) / 2, y + bh / 2 - 18, p.steps[i - 1] || '', { size: 24, weight: 700, color: 'yellow' })]);
        }
        parts.push([`box${i}`, `<rect class="d" x="${x}" y="${y}" width="${r1(bw)}" height="${bh}" rx="14" fill="${tint(c, 0.12)}" stroke="${col(c)}" stroke-width="4"/>` +
          text(x + bw / 2, y + 44, b.label, { size: 24, color: c }) + (b.value ? text(x + bw / 2, y + 90, b.value, { size: 30, weight: 800 }) : '')]);
      });
      const W = 20 + p.boxes.length * bw + (p.boxes.length - 1) * gap;
      if (p.caption) parts.push(['caption', text(W / 2, y + bh + 56, p.caption, { size: 24, color: 'yellow' })]);
      return { w: W, h: y + bh + (p.caption ? 74 : 20), parts };
    },
  },

  reaction_profile: {
    doc: 'Reaction energy profile: energy against reaction progress, from the reactants over the activation hump to the products, with the activation energy and ΔH marked (and an optional lower hump for a catalyst). Heights are relative numbers (reactants 0). Parts: axes, curve, reactants, products, ea, dh, catalyst, caption.',
    params: obj({ reactants: str, products: str, dh: num, ea: { type: 'number', exclusiveMinimum: 0 }, ea_label: str, dh_label: str,
      catalyst_ea: { type: 'number', exclusiveMinimum: 0 }, color, caption: str }, ['dh', 'ea']),
    example: { reactants: 'A + B', products: 'C', dh: -40, ea: 60, ea_label: 'Eₐ', dh_label: 'ΔH < 0 (exothermic)', catalyst_ea: 30, color: 'orange', caption: 'a catalyst lowers the hump, not ΔH' },
    shownNumbers: (p) => [p.dh, p.ea, p.catalyst_ea].filter((x) => x !== undefined),
    render(p) {
      const c = p.color || 'orange', X0 = 90, X1 = 700, Ytop = 60, Ybot = 420;
      const hi = Math.max(p.ea, p.dh, 0), lo = Math.min(0, p.dh), span = Math.max(1e-9, hi - lo);
      const Y = (e) => Ybot - 40 - ((e - lo) / span) * (Ybot - Ytop - 80);
      // A smooth step from the reactants' level to the products', plus a hump whose top is Ea above the reactants.
      const step = (t) => { const u = Math.max(0, Math.min(1, (t - 0.3) / 0.4)); return u * u * (3 - 2 * u); };
      const curve = (ea) => { let d = ''; for (let i = 0; i <= 60; i++) { const t = i / 60, base = p.dh * step(t);
        const hump = Math.exp(-(((t - 0.5) / 0.12) ** 2)) * (ea - p.dh / 2); d += `${i ? 'L' : 'M'}${r1(X0 + 20 + t * (X1 - X0 - 40))} ${r1(Y(base + hump))} `; } return d; };
      const parts = [['axes', `<path class="d" d="M${X0} ${Ytop} V${Ybot} H${X1}" fill="none" stroke="${col('ink')}" stroke-width="4"/>` +
        text(X0 - 14, Ytop + 10, 'energy', { size: 22, color: 'muted', anchor: 'end' }) + text(X1, Ybot + 34, 'reaction progress →', { size: 22, color: 'muted', anchor: 'end' })]];
      parts.push(['curve', `<path class="d" d="${curve(p.ea)}" fill="none" stroke="${col(c)}" stroke-width="5"/>`]);
      parts.push(['reactants', `<line class="d" x1="${X0 + 20}" y1="${r1(Y(0))}" x2="${X0 + 150}" y2="${r1(Y(0))}" stroke="${col('ink')}" stroke-width="3"/>` + (p.reactants ? text(X0 + 85, Y(0) - 14, p.reactants, { size: 24, weight: 700 }) : '')]);
      parts.push(['products', `<line class="d" x1="${X1 - 150}" y1="${r1(Y(p.dh))}" x2="${X1 - 20}" y2="${r1(Y(p.dh))}" stroke="${col('ink')}" stroke-width="3"/>` + (p.products ? text(X1 - 85, Y(p.dh) + (p.dh < 0 ? 34 : -14), p.products, { size: 24, weight: 700 }) : '')]);
      const xm = (X0 + X1) / 2, peakY = Y(p.ea);
      parts.push(['ea', arrow(xm - 70, Y(0), xm - 70, peakY + 4, 'yellow', 4, 12) + `<line x1="${xm - 110}" y1="${r1(Y(0))}" x2="${xm - 30}" y2="${r1(Y(0))}" stroke="${col('yellow')}" stroke-width="2" stroke-dasharray="6 6"/>` +
        text(xm - 86, (Y(0) + peakY) / 2 + 8, p.ea_label || 'Eₐ', { size: 26, weight: 700, color: 'yellow', anchor: 'end' })]);
      parts.push(['dh', `<line x1="${X0 + 150}" y1="${r1(Y(0))}" x2="${X1 - 60}" y2="${r1(Y(0))}" stroke="${col('muted')}" stroke-width="2" stroke-dasharray="6 6"/>` +
        arrow(X1 - 60, Y(0), X1 - 60, Y(p.dh) + (p.dh < 0 ? -4 : 4), 'pink', 4, 12) + text(X1 - 44, (Y(0) + Y(p.dh)) / 2 + 8, p.dh_label || 'ΔH', { size: 24, weight: 700, color: 'pink', anchor: 'start' })]);
      if (p.catalyst_ea) parts.push(['catalyst', `<path class="d" d="${curve(p.catalyst_ea)}" fill="none" stroke="${col('green')}" stroke-width="4" stroke-dasharray="12 8"/>` +
        text(xm + 70, Y(p.catalyst_ea) + 10, 'with catalyst', { size: 22, color: 'green', anchor: 'start' })]);
      if (p.caption) parts.push(['caption', text((X0 + X1) / 2, Ybot + 76, p.caption, { size: 24, color: 'yellow' })]);
      return { w: X1 + Math.max(40, textWidth(p.dh_label || 'ΔH', 24, true) - 20), h: Ybot + (p.caption ? 96 : 50), parts };
    },
  },

  titration_curve: {
    doc: 'Titration curve: pH against volume of titrant for a strong or weak acid titrated with a strong base (or a base with a strong acid), computed from the concentrations, with the equivalence point and (weak) the half-equivalence point (pH = pKa) marked. Parts: axes, curve, equivalence, half, buffer, caption.',
    params: obj({ kind: { enum: ['strong acid', 'weak acid', 'strong base', 'weak base'] }, analyte_conc: { type: 'number', exclusiveMinimum: 0 }, analyte_ml: { type: 'number', exclusiveMinimum: 0 },
      titrant_conc: { type: 'number', exclusiveMinimum: 0 }, pka: num, eq_label: str, half_label: str, color, caption: str },
    ['kind', 'analyte_conc', 'analyte_ml', 'titrant_conc']),
    example: { kind: 'weak acid', analyte_conc: 0.1, analyte_ml: 25, titrant_conc: 0.1, pka: 4.76, eq_label: 'equivalence', half_label: 'pH = pKa', color: 'purple', caption: 'the buffer region is flat' },
    check: (p) => (/weak/.test(p.kind) && p.pka === undefined ? [{ message: 'a weak acid or base needs pka' }] : []),
    // The numbers it is drawn from are shown (as the curve and its axis), so they must trace like any label.
    shownNumbers: (p) => [p.analyte_conc, p.analyte_ml, p.titrant_conc, p.pka].filter((x) => x !== undefined),
    render(p) {
      const c = p.color || 'purple', X0 = 90, X1 = 680, Ytop = 40, Ybot = 400, Kw = 1e-14;
      const acid = /acid/.test(p.kind), weak = /weak/.test(p.kind), Ka = weak ? 10 ** -p.pka : null;
      const n0 = p.analyte_conc * p.analyte_ml / 1000, veq = (n0 / p.titrant_conc) * 1000, vmax = veq * 2;
      // pH from a charge balance, solved by bisection on [H+] (exact for both strong and weak cases).
      const pH = (v) => {
        const V = (p.analyte_ml + v) / 1000, A = n0 / V, T = p.titrant_conc * (v / 1000) / V;
        let lo = -1, hi = 15;
        for (let i = 0; i < 54; i++) {
          const m = (lo + hi) / 2, H = 10 ** -m, OH = Kw / H;
          // charge balance: acid  H⁺ + Na⁺ = OH⁻ + A⁻;  base  H⁺ + BH⁺ = OH⁻ + Cl⁻
          const f = acid ? H + T - OH - (weak ? A * Ka / (Ka + H) : A) : H + (weak ? A * (H / (H + Kw / Ka)) : A) - OH - T;
          if (f > 0) lo = m; else hi = m; // f grows with [H+]: too much positive charge means the pH is higher
        }
        return (lo + hi) / 2;
      };
      const X = (v) => X0 + (v / vmax) * (X1 - X0), Y = (ph) => Ybot - (ph / 14) * (Ybot - Ytop);
      let d = '';
      for (let i = 0; i <= 120; i++) { const v = (i / 120) * vmax; d += `${i ? 'L' : 'M'}${r1(X(v))} ${r1(Y(Math.max(0, Math.min(14, pH(v)))))} `; }
      let ticks = '';
      for (let ph = 0; ph <= 14; ph += 2) ticks += `<line x1="${X0 - 8}" y1="${r1(Y(ph))}" x2="${X0}" y2="${r1(Y(ph))}" stroke="${col('muted')}" stroke-width="2"/>` + text(X0 - 14, Y(ph) + 7, `${ph}`, { size: 20, color: 'muted', anchor: 'end' });
      for (const v of [0, veq / 2, veq, veq * 1.5, vmax]) ticks += text(X(v), Ybot + 28, `${+v.toPrecision(3)}`, { size: 20, color: 'muted' });
      const parts = [['axes', `<path class="d" d="M${X0} ${Ytop} V${Ybot} H${X1}" fill="none" stroke="${col('ink')}" stroke-width="4"/>${ticks}` +
        text(X0 - 14, Ytop - 14, 'pH', { size: 22, color: 'muted', anchor: 'end' }) + text(X1, Ybot + 60, `volume of titrant (mL)`, { size: 22, color: 'muted', anchor: 'end' })]];
      parts.push(['curve', `<path class="d" d="${d}" fill="none" stroke="${col(c)}" stroke-width="5"/>`]);
      const pe = pH(veq);
      parts.push(['equivalence', `<circle class="f" cx="${r1(X(veq))}" cy="${r1(Y(pe))}" r="10" fill="${col('yellow')}"/>` +
        `<line class="d" x1="${r1(X(veq))}" y1="${r1(Y(pe))}" x2="${r1(X(veq))}" y2="${Ybot}" stroke="${col('yellow')}" stroke-width="2" stroke-dasharray="6 6"/>` +
        text(X(veq) + 16, Y(pe) + 8, p.eq_label || 'equivalence', { size: 24, weight: 700, color: 'yellow', anchor: 'start' })]);
      if (weak) {
        const ph = pH(veq / 2);
        parts.push(['half', `<circle class="f" cx="${r1(X(veq / 2))}" cy="${r1(Y(ph))}" r="9" fill="${col('green')}"/>` +
          text(X(veq / 2), Y(ph) + (acid ? -22 : 36), p.half_label || 'pH = pKa', { size: 24, weight: 700, color: 'green' })]);
        parts.push(['buffer', `<rect class="f" x="${r1(X(veq * 0.1))}" y="${Ytop}" width="${r1(X(veq * 0.9) - X(veq * 0.1))}" height="${Ybot - Ytop}" fill="${tint('green', 0.07)}"/>` +
          text(X(veq / 2), Ytop + 28, 'buffer region', { size: 20, color: 'green' })]);
      }
      if (p.caption) parts.push(['caption', text((X0 + X1) / 2, Ybot + 100, p.caption, { size: 24, color: 'yellow' })]);
      return { w: X1 + 40, h: Ybot + (p.caption ? 120 : 76), parts };
    },
  },

  vectors: {
    doc: '2D vector diagram: arrows from the origin or a tail point (dx, dy), optional dashed x/y components and axes. Parts: axes (if axes), each vector by its id, caption.',
    params: obj({
      vectors: { type: 'array', minItems: 1, maxItems: 6, items: obj({
        id, dx: num, dy: num, from: { type: 'array', items: num, minItems: 2, maxItems: 2 },
        label: str, color, components: { type: 'boolean' },
      }, ['id', 'dx', 'dy', 'label']) },
      axes: { type: 'boolean' },
      caption: str,
    }, ['vectors']),
    example: {
      axes: true,
      vectors: [
        { id: 'v', dx: 4, dy: 3, label: 'v = 5 m/s', color: 'blue', components: true },
        { id: 'u', dx: 4, dy: 0, label: 'vₓ = 4', color: 'orange' },
      ],
      caption: 'vector resolved into x and y components',
    },
    shownNumbers: (p) => (p.vectors || []).flatMap((v) => [v.dx, v.dy, ...(v.from || [])]),
    render(p) {
      const xs = [0], ys = [0];
      for (const v of p.vectors) {
        const [x0, y0] = v.from || [0, 0];
        xs.push(x0, x0 + v.dx);
        ys.push(y0, y0 + v.dy);
      }
      const xMin = Math.min(...xs), xMax = Math.max(...xs), yMin = Math.min(...ys), yMax = Math.max(...ys);
      const spanX = Math.max(1, xMax - xMin), spanY = Math.max(1, yMax - yMin);
      const padX = spanX * 0.2, padY = spanY * 0.2;
      const xa = xMin - padX, xb = xMax + padX, ya = yMin - padY, yb = yMax + padY;
      const L = 60, T = 40, W = 540, H = 360;
      const X = (x) => L + ((x - xa) / (xb - xa)) * W;
      const Y = (y) => T + H - ((y - ya) / (yb - ya)) * H;
      const parts = [];
      if (p.axes) {
        const ox = X(Math.min(Math.max(0, xa), xb)), oy = Y(Math.min(Math.max(0, ya), yb));
        parts.push(['axes', `<g class="d"><line x1="${L - 20}" y1="${r1(oy)}" x2="${L + W + 20}" y2="${r1(oy)}" stroke="${col('muted')}" stroke-width="2.5"/>` +
          `<line x1="${r1(ox)}" y1="${T + H + 15}" x2="${r1(ox)}" y2="${T - 15}" stroke="${col('muted')}" stroke-width="2.5"/></g>` +
          text(L + W + 28, oy + 8, 'x', { size: 22, color: 'muted', anchor: 'start' }) +
          text(ox, T - 22, 'y', { size: 22, color: 'muted' })]);
      }
      let maxRight = L + W + 60;
      for (const v of p.vectors) {
        const [fx, fy] = v.from || [0, 0], c = v.color || 'blue';
        const x1 = X(fx), y1 = Y(fy), x2 = X(fx + v.dx), y2 = Y(fy + v.dy);
        let svg = '';
        if (v.components) {
          svg += `<path class="d" d="M${r1(x1)} ${r1(y1)} H${r1(x2)} V${r1(y2)}" fill="none" stroke="${col(c)}" stroke-width="2.5" stroke-dasharray="8 6" opacity="0.7"/>`;
        }
        svg += arrow(x1, y1, x2, y2, c, 5, 16);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const anchor = v.dx >= 0 ? 'start' : 'end';
        const lx = x2 + (v.dx >= 0 ? 12 : -12), ly = y2 + (v.dy >= 0 ? -10 : 26);
        svg += text(lx, ly, v.label, { size: 24, weight: 700, color: c, anchor });
        if (v.dx >= 0) maxRight = Math.max(maxRight, lx + textWidth(v.label, 24, true) + 20);
        else if (Math.abs(v.dx) < 1e-6 && Math.abs(v.dy) < 1e-6) svg += text(mx, my - 12, v.label, { size: 24, weight: 700, color: c });
        parts.push([v.id, svg]);
      }
      const w = Math.max(maxRight, textWidth(p.caption, 24) + 40);
      if (p.caption) parts.push(['caption', text(w / 2, T + H + 56, p.caption, { size: 24, color: 'yellow' })]);
      return { w, h: T + H + (p.caption ? 76 : 36), parts };
    },
  },

  circuit: {
    doc: 'DC circuit diagram: optional source, elements (resistor, capacitor, lamp, switch) on main or parallel branch, and optional current arrow. Parts: wires, source (if source), each element by its id, current (if current), caption.',
    params: obj({
      source: obj({ label: str, color }, ['label']),
      elements: { type: 'array', minItems: 1, maxItems: 6, items: obj({
        id, kind: { enum: ['resistor', 'capacitor', 'lamp', 'switch'] },
        label: str, value: str, branch: { enum: ['main', 'parallel'] }, color,
      }, ['id', 'kind', 'label']) },
      current: obj({ label: str, color }, ['label']),
      caption: str,
    }, ['elements']),
    example: {
      source: { label: '12 V', color: 'blue' },
      elements: [
        { id: 'R1', kind: 'resistor', label: 'R₁', value: '4 Ω', color: 'orange' },
        { id: 'R2', kind: 'resistor', label: 'R₂', value: '6 Ω', branch: 'parallel', color: 'green' },
        { id: 'sw', kind: 'switch', label: 'S', color: 'yellow' },
      ],
      current: { label: 'I = ?', color: 'purple' },
      caption: 'series and parallel branches',
    },
    render(p) {
      const mainEls = p.elements.filter((e) => e.branch !== 'parallel');
      const parEls = p.elements.filter((e) => e.branch === 'parallel');
      const xL = 120, yTop = 90;
      const topSlots = Math.max(1, mainEls.length);
      const W = Math.max(460, topSlots * 170 + 80), xR = xL + W;
      const rungGap = 115;
      const yBot = yTop + (parEls.length ? (parEls.length + 1) * rungGap : 210);
      const parL = xL + 90, parR = xR - 90;
      let wires = `<path class="d" d="M${xL} ${yTop} H${xR} V${yBot} H${xL} Z" fill="none" stroke="${col('ink')}" stroke-width="4"/>`;
      if (parEls.length) {
        const yLast = yTop + parEls.length * rungGap;
        wires += `<path class="d" d="M${parL} ${yTop} V${yLast} M${parR} ${yTop} V${yLast}" fill="none" stroke="${col('muted')}" stroke-width="3.5"/>`;
        for (let i = 0; i < parEls.length; i++) {
          const yp = yTop + (i + 1) * rungGap;
          wires += `<line class="d" x1="${parL}" y1="${yp}" x2="${parR}" y2="${yp}" stroke="${col('ink')}" stroke-width="4"/>`;
          wires += `<circle class="f" cx="${parL}" cy="${yTop}" r="5" fill="${col('ink')}"/><circle class="f" cx="${parR}" cy="${yTop}" r="5" fill="${col('ink')}"/>`;
        }
      }
      const parts = [['wires', wires]];
      if (p.source) {
        const sc = p.source.color || 'blue', sy = (yTop + yBot) / 2;
        parts.push(['source', `<rect class="f" x="${xL - 30}" y="${sy - 24}" width="60" height="48" fill="#000" stroke="none"/>` +
          `<g class="d"><line x1="${xL - 26}" y1="${sy - 10}" x2="${xL + 26}" y2="${sy - 10}" stroke="${col(sc)}" stroke-width="5"/>` +
          `<line x1="${xL - 14}" y1="${sy + 10}" x2="${xL + 14}" y2="${sy + 10}" stroke="${col(sc)}" stroke-width="7"/></g>` +
          text(xL - 36, sy - 16, '+', { size: 22, weight: 700, color: sc, anchor: 'end' }) +
          text(xL - 36, sy + 8, p.source.label, { size: 24, weight: 700, color: sc, anchor: 'end' })]);
      }
      const drawEl = (el, cx, cy) => {
        const c = el.color || 'orange';
        let sym = `<rect class="f" x="${cx - 46}" y="${cy - 26}" width="92" height="52" fill="#000" stroke="none"/>`;
        if (el.kind === 'resistor') {
          sym += `<path class="d" d="M${cx - 46} ${cy} L${cx - 36} ${cy} L${cx - 28} ${cy - 16} L${cx - 14} ${cy + 16} L${cx} ${cy - 16} L${cx + 14} ${cy + 16} L${cx + 28} ${cy - 16} L${cx + 36} ${cy} L${cx + 46} ${cy}" fill="none" stroke="${col(c)}" stroke-width="4.5"/>`;
        } else if (el.kind === 'capacitor') {
          sym += `<g class="d"><line x1="${cx - 46}" y1="${cy}" x2="${cx - 8}" y2="${cy}" stroke="${col('ink')}" stroke-width="4"/>` +
            `<line x1="${cx + 8}" y1="${cy}" x2="${cx + 46}" y2="${cy}" stroke="${col('ink')}" stroke-width="4"/>` +
            `<line x1="${cx - 8}" y1="${cy - 22}" x2="${cx - 8}" y2="${cy + 22}" stroke="${col(c)}" stroke-width="5"/>` +
            `<line x1="${cx + 8}" y1="${cy - 22}" x2="${cx + 8}" y2="${cy + 22}" stroke="${col(c)}" stroke-width="5"/></g>`;
        } else if (el.kind === 'lamp') {
          sym += `<g class="d"><circle cx="${cx}" cy="${cy}" r="22" fill="#000" stroke="${col(c)}" stroke-width="4"/>` +
            `<line x1="${cx - 14}" y1="${cy - 14}" x2="${cx + 14}" y2="${cy + 14}" stroke="${col(c)}" stroke-width="3.5"/>` +
            `<line x1="${cx - 14}" y1="${cy + 14}" x2="${cx + 14}" y2="${cy - 14}" stroke="${col(c)}" stroke-width="3.5"/></g>`;
        } else if (el.kind === 'switch') {
          sym += `<g class="d"><circle cx="${cx - 28}" cy="${cy}" r="5" fill="${col(c)}" stroke="${col(c)}" stroke-width="2"/>` +
            `<circle cx="${cx + 28}" cy="${cy}" r="5" fill="${col(c)}" stroke="${col(c)}" stroke-width="2"/>` +
            `<line x1="${cx - 24}" y1="${cy - 2}" x2="${cx + 22}" y2="${cy - 22}" stroke="${col(c)}" stroke-width="4.5"/></g>`;
        }
        sym += text(cx, cy - 32, el.label, { size: 23, weight: 700, color: c });
        if (el.value) sym += text(cx, cy + 44, el.value, { size: 22, color: c });
        parts.push([el.id, sym]);
      };
      mainEls.forEach((el, i) => {
        const cx = xL + ((i + 1) * W) / (mainEls.length + 1);
        drawEl(el, cx, yTop);
      });
      parEls.forEach((el, i) => {
        const cx = (parL + parR) / 2, yp = yTop + (i + 1) * rungGap;
        drawEl(el, cx, yp);
      });
      if (p.current) {
        const cc = p.current.color || 'purple', cx = (xL + xR) / 2;
        parts.push(['current', arrow(cx + 45, yBot + 24, cx - 45, yBot + 24, cc, 4.5, 14) +
          text(cx, yBot + 56, p.current.label, { size: 24, weight: 700, color: cc })]);
      }
      const totalW = Math.max(xR + 50, textWidth(p.caption, 24) + 40);
      const capY = yBot + (p.current ? 96 : 52);
      if (p.caption) parts.push(['caption', text(totalW / 2, capY, p.caption, { size: 24, color: 'yellow' })]);
      return { w: totalW, h: capY + (p.caption ? 24 : 0), parts };
    },
  },

  triangle: {
    doc: 'Geometry or trigonometry triangle from side lengths [a, b, c] or labels {a, b, c}, optional right-angle marker, angles {A, B, C}, and altitude. Parts: shape, labels, angles (if angles), altitude (if altitude), caption.',
    params: obj({
      sides: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 3, maxItems: 3 },
      labels: obj({ a: str, b: str, c: str }),
      right: { type: 'boolean' },
      angles: obj({ A: str, B: str, C: str }),
      altitude: obj({ label: str, color }, ['label']),
      color,
      caption: str,
    }),
    example: {
      sides: [3, 4, 5],
      labels: { a: '3', b: '4', c: '5' },
      right: true,
      angles: { A: 'θ', C: '90°' },
      color: 'blue',
      caption: '3-4-5 right triangle',
    },
    check: (p) => {
      if (p.sides) {
        const [a, b, c] = p.sides;
        if (a + b <= c || a + c <= b || b + c <= a) return [{ message: `sides [${a}, ${b}, ${c}] do not satisfy the triangle inequality` }];
      }
      return [];
    },
    shownNumbers: (p) => p.sides || [],
    render(p) {
      const colMain = p.color || 'blue';
      const [a, b, c] = p.sides || (p.right ? [3, 4, 5] : [5, 5, 6]);
      // Place A at bottom-left, B at bottom-right along base c, and C above using law of cosines.
      const xC = (b * b + c * c - a * a) / (2 * c);
      const yC = Math.sqrt(Math.max(1e-6, b * b - xC * xC));
      const minX = Math.min(0, xC), maxX = Math.max(c, xC), spanX = maxX - minX;
      const maxW = 460, maxH = 290, scale = Math.min(maxW / spanX, maxH / yC);
      const padL = 90, padT = 50, baseY = padT + yC * scale;
      const Ax = padL + (0 - minX) * scale, Ay = baseY;
      const Bx = padL + (c - minX) * scale, By = baseY;
      const Cx = padL + (xC - minX) * scale, Cy = baseY - yC * scale;
      let shapeSvg = `<polygon class="d" points="${r1(Ax)},${r1(Ay)} ${r1(Bx)},${r1(By)} ${r1(Cx)},${r1(Cy)}" fill="${tint(colMain, 0.14)}" stroke="${col(colMain)}" stroke-width="5"/>`;
      if (p.right) {
        // Pick the vertex closest to 90° (default C).
        const dot = (P, Q, R) => (Q[0] - P[0]) * (R[0] - P[0]) + (Q[1] - P[1]) * (R[1] - P[1]);
        const len = (P, Q) => Math.hypot(Q[0] - P[0], Q[1] - P[1]);
        const A = [Ax, Ay], B = [Bx, By], C = [Cx, Cy];
        const cosA = Math.abs(dot(A, B, C) / (len(A, B) * len(A, C)));
        const cosB = Math.abs(dot(B, A, C) / (len(B, A) * len(B, C)));
        const cosC = Math.abs(dot(C, A, B) / (len(C, A) * len(C, B)));
        const [V, P1, P2] = cosA <= cosB && cosA <= cosC ? [A, B, C] : cosB <= cosC ? [B, A, C] : [C, A, B];
        const r = 22;
        const u1x = ((P1[0] - V[0]) / len(V, P1)) * r, u1y = ((P1[1] - V[1]) / len(V, P1)) * r;
        const u2x = ((P2[0] - V[0]) / len(V, P2)) * r, u2y = ((P2[1] - V[1]) / len(V, P2)) * r;
        shapeSvg += `<path class="d" d="M${r1(V[0] + u1x)} ${r1(V[1] + u1y)} L${r1(V[0] + u1x + u2x)} ${r1(V[1] + u1y + u2y)} L${r1(V[0] + u2x)} ${r1(V[1] + u2y)}" fill="none" stroke="${col('yellow')}" stroke-width="3.5"/>`;
      }
      const parts = [['shape', shapeSvg]];
      const lblA = p.labels?.a ?? (p.sides ? String(a) : '');
      const lblB = p.labels?.b ?? (p.sides ? String(b) : '');
      const lblC = p.labels?.c ?? (p.sides ? String(c) : '');
      // Side a opposite A (BC, right), side b opposite B (AC, left), side c opposite C (AB, bottom).
      let lblSvg = '';
      if (lblA) lblSvg += text((Bx + Cx) / 2 + 24, (By + Cy) / 2, lblA, { size: 25, weight: 700, color: colMain, anchor: 'start' });
      if (lblB) lblSvg += text((Ax + Cx) / 2 - 24, (Ay + Cy) / 2, lblB, { size: 25, weight: 700, color: colMain, anchor: 'end' });
      if (lblC) lblSvg += text((Ax + Bx) / 2, Ay + 36, lblC, { size: 25, weight: 700, color: colMain });
      parts.push(['labels', lblSvg]);
      if (p.angles) {
        let angSvg = '';
        if (p.angles.A) angSvg += text(Ax + 38, Ay - 14, p.angles.A, { size: 22, weight: 700, color: 'yellow', anchor: 'start' });
        if (p.angles.B) angSvg += text(Bx - 38, By - 14, p.angles.B, { size: 22, weight: 700, color: 'yellow', anchor: 'end' });
        if (p.angles.C) angSvg += text(Cx, Cy + 44, p.angles.C, { size: 22, weight: 700, color: 'yellow' });
        if (angSvg) parts.push(['angles', angSvg]);
      }
      if (p.altitude) {
        const ac = p.altitude.color || 'green';
        parts.push(['altitude', `<line class="d" x1="${r1(Cx)}" y1="${r1(Cy)}" x2="${r1(Cx)}" y2="${r1(Ay)}" stroke="${col(ac)}" stroke-width="3.5" stroke-dasharray="8 6"/>` +
          text(Cx + 12, (Cy + Ay) / 2 + 8, p.altitude.label, { size: 24, weight: 700, color: ac, anchor: 'start' })]);
      }
      const w = Math.max(padL + spanX * scale + 110 + textWidth(lblA, 25, true), textWidth(p.caption, 24) + 40);
      if (p.caption) parts.push(['caption', text(w / 2, baseY + 82, p.caption, { size: 24, color: 'yellow' })]);
      return { w, h: baseY + (p.caption ? 104 : 56), parts };
    },
  },

  sketch: {
    doc: 'A free drawing on a coordinate window (x to the right, y up, equal scale), for anything no other component draws: geometry, a path, a setup, a curve with a tangent. Shapes, in the order they are drawn: point {at}, segment/arrow {from,to}, circle {at,r}, arc {at,r,start,end in degrees}, angle {at,start,end} (a small arc marking an angle), rect {from,to} (opposite corners), polygon {points}, curve {expr in x, domain} or {points}, brace {from,to} (a measured length), label {at}. Keep coordinates inside the window. Parts: axes (if axes), then each shape by its id, caption.',
    params: obj({ x: { type: 'array', items: num, minItems: 2, maxItems: 2 }, y: { type: 'array', items: num, minItems: 2, maxItems: 2 },
      axes: { type: 'boolean' }, x_label: str, y_label: str,
      shapes: { type: 'array', minItems: 1, maxItems: 24, items: obj({ id, kind: { enum: ['point', 'segment', 'arrow', 'circle', 'arc', 'angle', 'rect', 'polygon', 'curve', 'brace', 'label'] },
        at: { type: 'array', items: num, minItems: 2, maxItems: 2 }, from: { type: 'array', items: num, minItems: 2, maxItems: 2 }, to: { type: 'array', items: num, minItems: 2, maxItems: 2 },
        r: { type: 'number', exclusiveMinimum: 0 }, start: num, end: num, points: { type: 'array', minItems: 2, maxItems: 60, items: { type: 'array', items: num, minItems: 2, maxItems: 2 } },
        expr: str, domain: { type: 'array', items: num, minItems: 2, maxItems: 2 }, label: str, color, dashed: { type: 'boolean' }, fill: { type: 'boolean' },
        label_side: { enum: ['above', 'below', 'left', 'right'] } }, ['id', 'kind']) },
      caption: str }, ['x', 'y', 'shapes']),
    example: { x: [0, 6], y: [0, 4], shapes: [
      { id: 'path', kind: 'curve', expr: '0.5 + 0.3*x^2 - 0.03*x^3', domain: [0.5, 5.5], color: 'blue', label: 'path C' },
      { id: 'step', kind: 'arrow', from: [2, 1.46], to: [3.2, 2.59], color: 'orange', label: 'step dr' },
      { id: 'F', kind: 'arrow', from: [2, 1.46], to: [4.2, 1.46], color: 'green', label: 'force F' },
      { id: 'th', kind: 'angle', at: [2, 1.46], start: 0, end: 43, r: 0.9, label: 'θ', color: 'yellow' }],
      caption: 'only the part of F along the step counts' },
    check: (p) => {
      const errs = [], need = { point: ['at'], segment: ['from', 'to'], arrow: ['from', 'to'], circle: ['at', 'r'], arc: ['at', 'r', 'start', 'end'], angle: ['at', 'start', 'end'],
        rect: ['from', 'to'], polygon: ['points'], brace: ['from', 'to'], label: ['at', 'label'] };
      if (!(p.x[1] > p.x[0]) || !(p.y[1] > p.y[0])) errs.push({ message: 'x and y are [min, max] with max greater than min' });
      const seen = new Set();
      for (const s of p.shapes) {
        if (seen.has(s.id)) errs.push({ message: `two shapes have the id "${s.id}"` });
        seen.add(s.id);
        if (['axes', 'caption'].includes(s.id)) errs.push({ message: `a shape cannot have the id "${s.id}"` });
        const miss = (need[s.kind] || []).filter((k) => s[k] === undefined);
        if (miss.length) errs.push({ message: `shape "${s.id}" (${s.kind}) needs ${miss.join(', ')}` });
        if (s.kind === 'curve') {
          if (!s.expr && !s.points) errs.push({ message: `curve "${s.id}" needs expr (in x) or points` });
          if (s.expr) { try { evalExpr(s.expr, 1); } catch (e) { errs.push({ message: `curve "${s.id}": ${e.message}`, fix: 'use x, numbers, + - * / ^ and sin cos tan exp ln log sqrt abs' }); } }
        }
        const pad = 0.05 * Math.max(p.x[1] - p.x[0], p.y[1] - p.y[0]);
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
      // A label sits beside its shape: off the given point by `side`, never over the stroke.
      const tag = (s, x, y, side = s.label_side || 'above', gap = 16) => {
        const c = s.color || 'ink', o = { size: 24, weight: 700, color: c };
        if (side === 'below') return text(x, y + gap + 20, s.label, o);
        if (side === 'left') return text(x - gap, y + 8, s.label, { ...o, anchor: 'end' });
        if (side === 'right') return text(x + gap, y + 8, s.label, { ...o, anchor: 'start' });
        return text(x, y - gap, s.label, o);
      };
      const stroke = (s, w = 5) => `fill="none" stroke="${col(s.color)}" stroke-width="${w}"${s.dashed ? ' stroke-dasharray="12 9"' : ''}`;
      const polar = (c, r, deg) => [X(c[0]) + r * Math.cos((deg * Math.PI) / 180), Y(c[1]) - r * Math.sin((deg * Math.PI) / 180)];
      const arcPath = (c, r, a0, a1) => {
        const n = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 6));
        return Array.from({ length: n + 1 }, (_, i) => { const [x, y] = polar(c, r, a0 + ((a1 - a0) * i) / n); return `${i ? 'L' : 'M'}${r1(x)} ${r1(y)}`; }).join(' ');
      };
      for (const s of p.shapes) {
        let svg = '';
        if (s.kind === 'point') svg = `<circle class="f" cx="${r1(X(s.at[0]))}" cy="${r1(Y(s.at[1]))}" r="9" fill="${col(s.color)}"/>` + tag(s, X(s.at[0]), Y(s.at[1]));
        else if (s.kind === 'label') svg = text(X(s.at[0]), Y(s.at[1]) + 8, s.label, { size: 26, weight: 700, color: s.color || 'ink' });
        else if (s.kind === 'segment' || s.kind === 'arrow' || s.kind === 'brace') {
          const [x1, y1, x2, y2] = [X(s.from[0]), Y(s.from[1]), X(s.to[0]), Y(s.to[1])], len = Math.hypot(x2 - x1, y2 - y1) || 1;
          const nx = (y2 - y1) / len, ny = -(x2 - x1) / len; // the normal, to the left of the direction of travel on screen
          if (s.kind === 'arrow' && !s.dashed) svg = arrow(x1, y1, x2, y2, s.color);
          else if (s.kind === 'brace') svg = `<path class="d" d="M${r1(x1 + nx * 10)} ${r1(y1 + ny * 10)} L${r1(x1 - nx * 10)} ${r1(y1 - ny * 10)} M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)} M${r1(x2 + nx * 10)} ${r1(y2 + ny * 10)} L${r1(x2 - nx * 10)} ${r1(y2 - ny * 10)}" fill="none" stroke="${col(s.color, 'muted')}" stroke-width="3"/>`;
          else svg = `<path class="d" d="M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)}" ${stroke(s)}/>` + (s.kind === 'arrow' ? arrow(x2 - (x2 - x1) / len, y2 - (y2 - y1) / len, x2, y2, s.color) : '');
          const up = ny <= 0 ? 1 : -1; // put the label on the upper side of the stroke
          const side = s.label_side, mx = (x1 + x2) / 2, my = (y1 + y2) / 2, ux = (x2 - x1) / len, uy = (y2 - y1) / len;
          const o = { size: 24, weight: 700, color: s.color || (s.kind === 'brace' ? 'muted' : 'ink') };
          if (side) svg += tag(s, mx, my, side, 18);
          else if (s.kind === 'arrow') svg += text(x2 + ux * 14, y2 + uy * 22 + 8, s.label, { ...o, anchor: ux > 0.4 ? 'start' : ux < -0.4 ? 'end' : 'middle' }); // an arrow is named at its tip
          else svg += text(mx + up * nx * 26, my + up * ny * 26 + 8, s.label, o);
        } else if (s.kind === 'circle') {
          svg = `<circle class="d" cx="${r1(X(s.at[0]))}" cy="${r1(Y(s.at[1]))}" r="${r1(s.r * k)}" ${stroke(s)}${s.fill ? ` style="fill:${tint(s.color, 0.18)}"` : ''}/>` + tag(s, X(s.at[0]), Y(s.at[1]) - s.r * k);
        } else if (s.kind === 'arc' || s.kind === 'angle') {
          const r = s.kind === 'angle' ? (s.r ? s.r * k : 54) : s.r * k, mid = polar(s.at, r + 26, (s.start + s.end) / 2);
          svg = `<path class="d" d="${arcPath(s.at, r, s.start, s.end)}" ${stroke(s, s.kind === 'angle' ? 3.5 : 5)}/>` + text(mid[0], mid[1] + 8, s.label, { size: 24, weight: 700, color: s.color || 'ink' });
        } else if (s.kind === 'rect') {
          const x0 = Math.min(X(s.from[0]), X(s.to[0])), y0 = Math.min(Y(s.from[1]), Y(s.to[1])), w = Math.abs(X(s.to[0]) - X(s.from[0])), h = Math.abs(Y(s.to[1]) - Y(s.from[1]));
          svg = `<rect class="d" x="${r1(x0)}" y="${r1(y0)}" width="${r1(w)}" height="${r1(h)}" rx="4" ${stroke(s)}${s.fill ? ` style="fill:${tint(s.color, 0.18)}"` : ''}/>` + tag(s, x0 + w / 2, y0);
        } else if (s.kind === 'polygon') {
          const top = s.points.reduce((a, b) => (b[1] > a[1] ? b : a));
          svg = `<path class="d" d="M${s.points.map(P).join(' L')} Z" stroke-linejoin="round" ${stroke(s)}${s.fill ? ` style="fill:${tint(s.color, 0.18)}"` : ''}/>` + tag(s, X(top[0]), Y(top[1]));
        } else if (s.kind === 'curve') {
          const [d0, d1] = s.domain || [xa, xb];
          const pts = s.points || Array.from({ length: 121 }, (_, i) => { const x = d0 + ((d1 - d0) * i) / 120; return [x, evalExpr(s.expr, x)]; });
          let d = '', pen = false, last = null;
          for (const q of pts) {
            const ok = Number.isFinite(q[1]) && q[1] >= ya - 1e-9 && q[1] <= yb + 1e-9;
            if (ok) { d += `${pen ? 'L' : 'M'}${P(q)} `; last = q; }
            pen = ok;
          }
          svg = `<path class="d" d="${d.trim()}" stroke-linejoin="round" ${stroke(s)}/>` + (last ? tag(s, X(last[0]), Y(last[1]), s.label_side || 'above') : '');
        }
        parts.push([s.id, svg]);
      }
      if (p.caption) parts.push(['caption', text(L + W / 2, T + H + 44, p.caption, { size: 24, color: 'yellow' })]);
      return { w: Math.max(L + W + 50 + textWidth(p.axes ? p.x_label : '', 24), textWidth(p.caption, 24) + 20), h: T + H + (p.caption ? 60 : 20), parts: haloed(parts) };
    },
  },

  diagram: {
    doc: 'Boxes joined by arrows: a process, a chain of cause and effect, how ideas depend on each other, a cycle. The engine places the boxes: "right" or "down" lays them out in the order the arrows give, "cycle" puts them round a circle. Parts: each node by its id, then each arrow as "<from>_<to>", caption.',
    params: obj({ direction: { enum: ['right', 'down', 'cycle'] },
      nodes: { type: 'array', minItems: 2, maxItems: 8, items: obj({ id, label: str, note: str, color }, ['id', 'label']) },
      arrows: { type: 'array', maxItems: 12, items: obj({ from: id, to: id, label: str, color, dashed: { type: 'boolean' } }, ['from', 'to']) },
      caption: str }, ['nodes']),
    example: { direction: 'right', nodes: [{ id: 'q', label: 'charge', note: 'the source', color: 'blue' }, { id: 'E', label: 'electric field', color: 'orange' }, { id: 'F', label: 'force', note: 'on another charge', color: 'green' }],
      arrows: [{ from: 'q', to: 'E', label: 'creates' }, { from: 'E', to: 'F', label: 'pushes' }], caption: 'a field is the middle step' },
    check: (p) => {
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
      const size = (n) => ({ w: Math.max(170, textWidth(n.label, 26, true) + 48, textWidth(n.note, 20) + 40), h: n.note ? 84 : 60 });
      const box = Object.fromEntries(nodes.map((n) => [n.id, { ...size(n) }]));
      const maxW = Math.max(...nodes.map((n) => box[n.id].w)), maxH = Math.max(...nodes.map((n) => box[n.id].h));
      const gapOf = (a, b) => Math.max(90, ...arrows.filter((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a)).map((e) => textWidth(e.label, 20) + 50));
      let w = 0, h = 0;
      if (dir === 'cycle') {
        const n = nodes.length, R = Math.max(170, (n * (maxW + 60)) / (2 * Math.PI));
        nodes.forEach((nd, i) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; Object.assign(box[nd.id], { cx: R + maxW / 2 + R * Math.cos(a), cy: R + maxH / 2 + R * Math.sin(a) }); });
        w = 2 * R + maxW; h = 2 * R + maxH;
      } else {
        // Layers: a node goes one layer after the last node pointing at it (arrows that point back are ignored for layout).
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
          ids.forEach((i, k) => {
            const off = (k + (across - ids.length) / 2) * ((dir === 'right' ? maxH : maxW) + 40) + (dir === 'right' ? maxH : maxW) / 2;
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
      // An arrow runs between the two boxes' borders, along the line joining their centres.
      const edge = (b, tx, ty) => { const dx = tx - b.cx, dy = ty - b.cy, t = Math.min((b.w / 2 + 8) / (Math.abs(dx) || 1e-9), (b.h / 2 + 8) / (Math.abs(dy) || 1e-9)); return [b.cx + dx * t, b.cy + dy * t]; };
      for (const e of arrows) {
        const a = box[e.from], b = box[e.to]; if (!a || !b) continue;
        const [x1, y1] = edge(a, b.cx, b.cy), [x2, y2] = edge(b, a.cx, a.cy), c = e.color || 'muted';
        const line = e.dashed ? `<path class="d" d="M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)}" fill="none" stroke="${col(c)}" stroke-width="3.5" stroke-dasharray="10 8"/>` + arrow(x2 - (x2 - x1) * 0.01, y2 - (y2 - y1) * 0.01, x2, y2, c, 3.5, 14)
          : arrow(x1, y1, x2, y2, c, 3.5, 14);
        // Its label sits off the line, on the side its normal points to.
        const len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = (y2 - y1) / len, ny = -(x2 - x1) / len, sgn = ny > 0 ? -1 : 1, ox = sgn * nx, oy = sgn * ny;
        parts.push([`${e.from}_${e.to}`, line + text((x1 + x2) / 2 + ox * 16, (y1 + y2) / 2 + oy * 14 + (Math.abs(ox) > 0.3 ? 7 : 0), e.label,
          { size: 20, color: c === 'muted' ? 'ink' : c, anchor: ox > 0.3 ? 'start' : ox < -0.3 ? 'end' : 'middle' })]);
      }
      if (p.caption) parts.push(['caption', text(w / 2, h + 44, p.caption, { size: 24, color: 'yellow' })]);
      return { w: Math.max(w, textWidth(p.caption, 24) + 20), h: h + (p.caption ? 60 : 10), parts: haloed(parts) };
    },
  },

  field: {
    doc: 'A vector field drawn as a grid of arrows from two expressions in x and y (fx, fy), e.g. fx "-y", fy "x" for a rotation or fx "x", fy "y" for a source. Optional closed loop (a circle, with its direction of travel) for circulation and curl, a box for flux and divergence, and marked points. Arrow lengths show relative strength. Parts: axes, arrows, loop, box, each point by its id, caption.',
    params: obj({ x: { type: 'array', items: num, minItems: 2, maxItems: 2 }, y: { type: 'array', items: num, minItems: 2, maxItems: 2 }, fx: str, fy: str,
      density: { type: 'integer', minimum: 4, maximum: 12 }, color,
      loop: obj({ at: { type: 'array', items: num, minItems: 2, maxItems: 2 }, r: { type: 'number', exclusiveMinimum: 0 }, label: str, color }, ['at', 'r']),
      box: obj({ from: { type: 'array', items: num, minItems: 2, maxItems: 2 }, to: { type: 'array', items: num, minItems: 2, maxItems: 2 }, label: str, color }, ['from', 'to']),
      points: { type: 'array', maxItems: 4, items: obj({ id, x: num, y: num, label: str, color }, ['id', 'x', 'y']) },
      caption: str }, ['x', 'y', 'fx', 'fy']),
    example: { x: [-3, 3], y: [-2, 2], fx: '-y', fy: 'x', color: 'blue', loop: { at: [0, 0], r: 1.4, label: 'walk round this loop', color: 'orange' }, caption: 'the arrows push you along the whole loop: curl' },
    check: (p) => {
      const errs = [];
      if (!(p.x[1] > p.x[0]) || !(p.y[1] > p.y[0])) errs.push({ message: 'x and y are [min, max] with max greater than min' });
      for (const k of ['fx', 'fy']) { try { evalExpr(p[k], { x: 1, y: 1 }); } catch (e) { errs.push({ message: `${k}: ${e.message}`, fix: 'use x, y, numbers, + - * / ^ and sin cos tan exp ln log sqrt abs' }); } }
      return errs;
    },
    render(p) {
      const [xa, xb] = p.x, [ya, yb] = p.y, k = Math.min(660 / (xb - xa), 460 / (yb - ya)), L = 30, T = 30;
      const W = (xb - xa) * k, H = (yb - ya) * k, X = (v) => L + (v - xa) * k, Y = (v) => T + H - (v - ya) * k;
      const nx = p.density || 9, cell = W / nx, ny = Math.max(2, Math.round(H / cell)), c = p.color || 'blue';
      const ox = Math.min(Math.max(0, xa), xb), oy = Math.min(Math.max(0, ya), yb);
      const parts = [['axes', `<g class="d"><line x1="${L}" y1="${r1(Y(oy))}" x2="${r1(L + W)}" y2="${r1(Y(oy))}" stroke="${col('muted')}" stroke-width="2"/>` +
        `<line x1="${r1(X(ox))}" y1="${T}" x2="${r1(X(ox))}" y2="${r1(T + H)}" stroke="${col('muted')}" stroke-width="2"/></g>`]];
      const vecs = [];
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const x = xa + ((i + 0.5) * (xb - xa)) / nx, y = ya + ((j + 0.5) * (yb - ya)) / ny;
        const u = evalExpr(p.fx, { x, y }), v = evalExpr(p.fy, { x, y });
        if (Number.isFinite(u) && Number.isFinite(v)) vecs.push([x, y, u, v, Math.hypot(u, v)]);
      }
      const big = Math.max(1e-9, ...vecs.map((q) => q[4]));
      // Lengths go with the square root of the strength, so weak arrows stay readable beside strong ones.
      parts.push(['arrows', vecs.filter((q) => q[4] > big * 1e-3).map(([x, y, u, v, m]) => {
        const len = cell * 0.82 * Math.sqrt(m / big), dx = (u / m) * len, dy = -(v / m) * len;
        return arrow(X(x) - dx / 2, Y(y) - dy / 2, X(x) + dx / 2, Y(y) + dy / 2, c, 3, Math.min(11, len * 0.4));
      }).join('')]);
      if (p.loop) {
        const lc = p.loop.color || 'orange', cx = X(p.loop.at[0]), cy = Y(p.loop.at[1]), r = p.loop.r * k;
        parts.push(['loop', `<circle class="d" cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(r)}" fill="none" stroke="${col(lc)}" stroke-width="5"/>` +
          arrow(cx + 1, cy - r, cx - 1, cy - r, lc, 5, 18) + text(cx, cy + r + 34, p.loop.label, { size: 24, weight: 700, color: lc })]); // counter-clockwise
      }
      if (p.box) {
        const bc = p.box.color || 'green', x0 = Math.min(X(p.box.from[0]), X(p.box.to[0])), y0 = Math.min(Y(p.box.from[1]), Y(p.box.to[1]));
        const w = Math.abs(X(p.box.to[0]) - X(p.box.from[0])), h = Math.abs(Y(p.box.to[1]) - Y(p.box.from[1]));
        parts.push(['box', `<rect class="d" x="${r1(x0)}" y="${r1(y0)}" width="${r1(w)}" height="${r1(h)}" fill="none" stroke="${col(bc)}" stroke-width="5"/>` + text(x0 + w / 2, y0 - 16, p.box.label, { size: 24, weight: 700, color: bc })]);
      }
      for (const pt of p.points || []) parts.push([pt.id, `<circle class="f" cx="${r1(X(pt.x))}" cy="${r1(Y(pt.y))}" r="9" fill="${col(pt.color, 'yellow')}"/>` +
        text(X(pt.x) + 14, Y(pt.y) - 14, pt.label, { size: 24, weight: 700, color: pt.color || 'yellow', anchor: 'start' })]);
      if (p.caption) parts.push(['caption', text(L + W / 2, T + H + 44, p.caption, { size: 24, color: 'yellow' })]);
      return { w: Math.max(L + W + 30, textWidth(p.caption, 24) + 20), h: T + H + (p.caption ? 60 : 20), parts: haloed(parts) };
    },
  },
};

// A small, safe expression evaluator (no eval): numbers, variables, + - * / ^, parentheses, pi, e and common
// functions. Graph curves use the variable x; lesson plans use it for derived numbers over computed facts.
const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log10, sqrt: Math.sqrt, abs: Math.abs };
const compiled = createLruCache(512);
/** Evaluates expr with x (a number) or a scope object of named values. */
export function evalExpr(src, scope) {
  const fn = compiled.getOrSet(src, () => parseExpr(src));
  return fn(typeof scope === 'number' ? { x: scope } : scope);
}
/** Names an expression uses (other than functions and constants). */
export function exprNames(src) {
  return [...new Set((src.match(/[a-z_][a-z0-9_]*/gi) || []).filter((t) => !FN[t] && t !== 'pi' && t !== 'e'))];
}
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
function renderComponent(component, params) {
  const p = params || {};
  const key = `${component}:${JSON.stringify(p)}`;
  return renderCache.getOrSet(key, () => COMPONENTS[component].render(p));
}

/**
 * Lays out one or more components side by side (bottom-aligned) as one SVG. `held` is the set of part targets
 * ("cyl.heat") that wait for a reveal cue. Returns { w, h, inner } with each part wrapped in <g id="<prefix><id>-<part>">.
 */
export function composeFigure(items, held, prefix = '') {
  const rendered = items.map((it) => ({ it, r: renderComponent(it.component, it.params) }));
  const gap = 80, H = Math.max(...rendered.map(({ r }) => r.h));
  let x = 0, inner = '';
  for (const { it, r } of rendered) {
    const body = r.parts.map(([name, svg]) => `<g id="${prefix}${it.id}-${name}" class="part${held.has(`${it.id}.${name}`) ? ' later' : ''}">${svg}</g>`).join('');
    inner += `<g transform="translate(${r1(x)} ${r1(H - r.h)})">${body}</g>`;
    x += r.w + gap;
  }
  return { w: Math.ceil(x - gap), h: Math.ceil(H), inner };
}

/** Part names a component instance has, for validating cue targets. */
export const partNames = (component, params) => renderComponent(component, params).parts.map(([n]) => n);
