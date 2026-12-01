// Component library: parameterised drawings for lesson plans. A model (or an author) names a component and fills its
// parameters; it never writes SVG coordinates. Each component returns its size and an ordered list of named parts.
// Parts are drawn one after another while their beat is spoken, unless a "reveal" cue names a part: then that part
// waits for its phrase. Cue targets are written "<component id>.<part>".
//
// Every component has: doc (one line for the model), params (JSON Schema), example, render(params) -> { w, h, parts }.
// Colours are quantity-colour names from the plan's colour key; they map to the same CSS variables as text and TeX.

const COLOR_NAMES = ['blue', 'orange', 'green', 'purple', 'grey', 'yellow', 'pink', 'ink', 'muted'];
const VAR = { blue: 'var(--q-blue)', orange: 'var(--q-orange)', green: 'var(--q-green)', purple: 'var(--q-purple)',
  grey: 'var(--q-grey)', yellow: 'var(--yellow)', pink: 'var(--pink)', ink: 'var(--ink)', muted: 'var(--muted)' };
const RGB = { blue: '90,184,255', orange: '255,138,76', green: '79,214,166', purple: '224,140,255', grey: '168,179,199',
  yellow: '255,209,102', pink: '255,122,168', ink: '234,240,248', muted: '147,161,184' };
const col = (c, dflt = 'ink') => VAR[c] || VAR[dflt];
const tint = (c, a) => `rgba(${RGB[c] || RGB.ink},${a})`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Rough width of a label in drawing units (Inter averages about 0.56 em per character). */
export const textWidth = (s, size, bold = false) => String(s ?? '').length * size * (bold ? 0.6 : 0.55);
const r1 = (x) => Math.round(x * 10) / 10;

function text(x, y, s, { size = 24, color = 'ink', weight = 400, anchor = 'middle', fill } = {}) {
  if (s === undefined || s === null || s === '') return '';
  return `<text class="f" x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}" font-size="${size}"` +
    `${weight !== 400 ? ` font-weight="${weight}"` : ''} fill="${fill || col(color)}">${esc(s)}</text>`;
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
            (fits ? text(x + sw / 2, y + 37, s.label, { size: 26, weight: 800, fill: '#0d1322' })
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
    doc: 'Axes with function curves (expressions in x, e.g. "2*x^2 - 3", "sin(x)", "exp(-x/2)", or data points) and marked points with dashed guides to the axes. Parts: axes, then each curve and point by its id.',
    params: obj({ x: { type: 'array', items: num, minItems: 2, maxItems: 2 }, y: { type: 'array', items: num, minItems: 2, maxItems: 2 },
      x_label: str, y_label: str,
      curves: { type: 'array', items: obj({ id, expr: str, data: { type: 'array', items: { type: 'array', items: num, minItems: 2, maxItems: 2 } }, label: str, color, dashed: { type: 'boolean' } }, ['id']) },
      points: { type: 'array', items: obj({ id, x: num, y: num, label: str, color, guides: { type: 'boolean' } }, ['id', 'x', 'y']) } }, ['x', 'y']),
    example: { x: [-1, 4], y: [-4, 6], x_label: 'x', y_label: 'y', curves: [{ id: 'f', expr: 'x^2 - 2*x - 3', label: 'y = x² − 2x − 3', color: 'blue' }],
      points: [{ id: 'root', x: 3, y: 0, label: 'root x = 3', color: 'yellow' }] },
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
};

// A small, safe expression evaluator (no eval): numbers, variables, + - * / ^, parentheses, pi, e and common
// functions. Graph curves use the variable x; lesson plans use it for derived numbers over computed facts.
const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log10, sqrt: Math.sqrt, abs: Math.abs };
const compiled = new Map();
/** Evaluates expr with x (a number) or a scope object of named values. */
export function evalExpr(src, scope) {
  if (!compiled.has(src)) compiled.set(src, parseExpr(src));
  return compiled.get(src)(typeof scope === 'number' ? { x: scope } : scope);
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

/**
 * Lays out one or more components side by side (bottom-aligned) as one SVG. `held` is the set of part targets
 * ("cyl.heat") that wait for a reveal cue. Returns { w, h, inner } with each part wrapped in <g id="<prefix><id>-<part>">.
 */
export function composeFigure(items, held, prefix = '') {
  const rendered = items.map((it) => ({ it, r: COMPONENTS[it.component].render(it.params || {}) }));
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
export const partNames = (component, params) => COMPONENTS[component].render(params || {}).parts.map(([n]) => n);
