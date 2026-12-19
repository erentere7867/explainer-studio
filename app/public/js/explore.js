// Live $0 touch-exploratory manipulatives mounted in a dedicated SVG layer above inkG/marksG.
// Reads data-fig JSON on compiled lesson SVGs and .mol canvases without mutating saved ink or the iframe DOM.
import { evalExpr } from '../../../engine/shared/expr.mjs';
import { h, icon, svg } from './dom.js';

const PALETTE = {
  blue: '#4cb4ff', orange: '#ff9a3d', green: '#3fe29b', purple: '#cf8cff',
  grey: '#a9a9a4', yellow: '#ffd84a', pink: '#ff6b98', ink: '#f4f4f1', muted: '#979dab',
};
const RGB = {
  blue: '76,180,255', orange: '255,154,61', green: '63,226,155', purple: '207,140,255',
  grey: '169,169,164', yellow: '255,216,74', pink: '255,107,152', ink: '244,244,241', muted: '151,157,171',
};
const col = (c, d = 'blue') => PALETTE[c] || PALETTE[d];
const tint = (c, a) => `rgba(${RGB[c] || RGB.blue},${a})`;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmtNum = (v) => {
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) < 1e-9) return '0';
  if (Math.abs(v) >= 1e4 || Math.abs(v) < 1e-2) return v.toExponential(2);
  return String(+v.toFixed(Math.abs(v) < 10 ? 2 : 1));
};
const fmtSigned = (v) => (Number.isFinite(v) ? (v > 0 ? `+${fmtNum(v)}` : fmtNum(v)) : '—');
const textWidth = (s, size, bold = false) => String(s ?? '').length * size * (bold ? 0.6 : 0.55);

const EXPLORE_LABELS = { graph: 'Graph', field: 'Vector field', number_line: 'Number line', bars: 'Bars', molecule: '3D model' };

function hasClampedBars(p) {
  if (!p || p.proportional || !Array.isArray(p.rows)) return false;
  const W = 620, min = 0.12 * W;
  const sums = p.rows.map((r) => (r.segments || []).reduce((a, s) => a + s.value, 0));
  const max = Math.max(...sums, 0);
  if (!(max > 0)) return false;
  return p.rows.some((r) => (r.segments || []).length > 1 && r.segments.some((s) => (s.value / max) * W < min));
}

function safeEval(expr, scope) {
  try {
    const v = evalExpr(expr, scope);
    return Number.isFinite(v) ? v : NaN;
  } catch {
    return NaN;
  }
}

function dataYAt(sorted, x) {
  if (!sorted?.length) return NaN;
  if (x <= sorted[0][0]) return sorted[0][1];
  if (x >= sorted.at(-1)[0]) return sorted.at(-1)[1];
  for (let i = 1; i < sorted.length; i++) {
    if (x <= sorted[i][0]) {
      const [x0, y0] = sorted[i - 1], [x1, y1] = sorted[i];
      return y0 + ((x - x0) / Math.max(1e-9, x1 - x0)) * (y1 - y0);
    }
  }
  return NaN;
}

function isShown(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  const cs = el.ownerDocument?.defaultView?.getComputedStyle(el);
  return !cs || (cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) >= 0.05);
}

/** Finds all explorable figures and 3D molecules currently visible in a scene element. */
export function findExplorables(scene) {
  if (!scene) return [];
  const items = [];
  for (const el of scene.querySelectorAll('.mol')) {
    const blk = el.closest('.blk');
    if (blk && !isShown(blk)) continue;
    items.push({ kind: 'molecule', label: '3D model', el, gEl: el });
  }
  for (const svgEl of scene.querySelectorAll('svg[data-fig]')) {
    const blk = svgEl.closest('.blk');
    if (blk && !isShown(blk)) continue;
    let parsed;
    try { parsed = JSON.parse(svgEl.getAttribute('data-fig')); } catch { continue; }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const topGroups = [...svgEl.children].filter((c) => c.tagName?.toLowerCase() === 'g');
    list.forEach((entry, idx) => {
      const kind = entry?.component;
      if (!entry?.params || !EXPLORE_LABELS[kind]) return;
      if (kind === 'bars' && !hasClampedBars(entry.params)) return;
      const gEl = (list.length > 1 && entry.id && svgEl.querySelector(`g[id$="${entry.id}"]`)) || topGroups[idx] || svgEl;
      items.push({ kind, id: entry.id || `${kind}-${idx}`, label: EXPLORE_LABELS[kind], params: entry.params, svgEl, gEl });
    });
  }
  return items;
}

function mapCoords(gEl, overlay) {
  const gCtm = gEl?.getScreenCTM?.(), oCtm = overlay?.getScreenCTM?.();
  if (!gCtm || !oCtm) return null;
  const oInv = oCtm.inverse(), gInv = gCtm.inverse();
  // Inside the 1920×1080 lesson iframe, getScreenCTM() already yields overlay viewBox coordinates.
  const sameDoc = gEl.ownerDocument === overlay.ownerDocument;
  const toOverlay = (x, y) => {
    const p = new DOMPoint(x, y).matrixTransform(gCtm);
    const q = sameDoc ? p.matrixTransform(oInv) : p;
    return [q.x, q.y];
  };
  return {
    toOverlay,
    toLocal: (cx, cy) => {
      const p = new DOMPoint(cx, cy);
      const q = (sameDoc ? p : p.matrixTransform(oInv)).matrixTransform(gInv);
      return [q.x, q.y];
    },
    scale: () => {
      const [ax, ay] = toOverlay(0, 0);
      const [bx, by] = toOverlay(100, 0);
      return Math.hypot(bx - ax, by - ay) / 100 || 1;
    },
  };
}

function drawBadge(group, x, y, text, color = '#f4f4f1') {
  const padX = 12, fs = 22, w = Math.max(72, text.length * 12.2 + padX * 2), hh = 34;
  const bx = clamp(x, 12, 1908 - w), by = clamp(y, 12, 1068 - hh);
  group.append(
    svg('rect', { x: bx, y: by, width: w, height: hh, rx: 10, fill: 'rgba(11,12,15,0.9)', stroke: color, 'stroke-width': 2 }),
    Object.assign(svg('text', { x: bx + w / 2, y: by + 24, 'text-anchor': 'middle', 'font-size': fs, 'font-weight': 700, fill: color }), { textContent: text }),
  );
}

function setupGraph(item, rootG, controlsEl, readoutEl, overlay) {
  const p = item.params, W = 680, H = 420, L = 70, T = 30;
  const [xa, xb] = p.x, [ya, yb] = p.y;
  const ax = clamp(0, ya, yb), ay = clamp(0, xa, xb);
  const X = (v) => L + ((v - xa) / (xb - xa)) * W;
  const Y = (v) => T + H - ((v - ya) / (yb - ya)) * H;
  const curves = (p.curves || []).map((c) => ({
    ...c,
    sorted: c.data ? [...c.data].sort((a, b) => a[0] - b[0]) : null,
  }));
  const defaultCurveIdx = Math.max(0, curves.findIndex((c) => p.shade?.curve && c.id === p.shade.curve));
  let curveIdx = defaultCurveIdx;
  let probeX = p.shade ? (p.shade.from + p.shade.to) / 2 : (xa + xb) / 2;
  let rectCount = p.shade?.rectangles || 0;

  const yAt = (c, x) => {
    if (!c) return NaN;
    if (c.expr) return safeEval(c.expr, x);
    return dataYAt(c.sorted, x);
  };

  const render = () => {
    const m = mapCoords(item.gEl, overlay);
    if (!m) return;
    const g = svg('g');
    const c = curves[curveIdx];
    const k = m.scale();

    // Optional live Riemann rectangle preview in the overlay (does not mutate the iframe).
    let riemannNote = '';
    if (p.shade?.rectangles && c) {
      const f0 = Math.max(xa, Math.min(p.shade.from, p.shade.to));
      const f1 = Math.min(xb, Math.max(p.shade.from, p.shade.to));
      const step = (f1 - f0) / Math.max(1, rectCount);
      const sc = p.shade.color || c.color || 'blue';
      const [bx0, by0] = m.toOverlay(X(f0) - 2, T - 4);
      const [bx1, by1] = m.toOverlay(X(f1) + 2, T + H + 4);
      g.append(svg('rect', { x: bx0, y: by0, width: Math.max(0, bx1 - bx0), height: Math.max(0, by1 - by0), fill: '#000', 'fill-opacity': 0.88 }));
      let sum = 0;
      for (let i = 0; i < rectCount; i++) {
        const rx0 = f0 + i * step, rx1 = rx0 + step, rawY = yAt(c, (rx0 + rx1) / 2);
        const yv = Number.isFinite(rawY) ? clamp(rawY, ya, yb) : ax;
        if (Number.isFinite(rawY)) sum += rawY * step;
        const [ox0, oyTop] = m.toOverlay(X(rx0), Math.min(Y(yv), Y(ax)));
        const [ox1, oyBot] = m.toOverlay(X(rx1), Math.max(Y(yv), Y(ax)));
        g.append(svg('rect', {
          x: ox0, y: oyTop, width: Math.max(1, ox1 - ox0), height: Math.max(1, oyBot - oyTop),
          fill: tint(sc, 0.34), stroke: col(sc), 'stroke-width': Math.max(1.5, 2 * k),
        }));
      }
      // Redraw horizontal axis line and curve over the replaced rectangles.
      const [ax0, ay0] = m.toOverlay(X(f0) - 4, Y(ax));
      const [ax1] = m.toOverlay(X(f1) + 4, Y(ax));
      g.append(svg('line', { x1: ax0, y1: ay0, x2: ax1, y2: ay0, stroke: PALETTE.ink, 'stroke-width': Math.max(2, 3 * k) }));
      let d = '', pen = false;
      for (let i = 0; i <= 100; i++) {
        const xv = f0 + ((f1 - f0) * i) / 100, yv = yAt(c, xv);
        if (Number.isFinite(yv) && yv >= ya - (yb - ya) * 0.05 && yv <= yb + (yb - ya) * 0.05) {
          const [ox, oy] = m.toOverlay(X(xv), Y(yv));
          d += `${pen ? 'L' : 'M'}${ox.toFixed(1)},${oy.toFixed(1)} `;
          pen = true;
        } else pen = false;
      }
      if (d) g.append(svg('path', { d, fill: 'none', stroke: col(c.color), 'stroke-width': Math.max(3, 5 * k), 'stroke-linecap': 'round' }));
      riemannNote = ` · n=${rectCount}, sum ≈ ${fmtNum(sum)}`;
    }

    // Live crosshair, axis guides, dot, and local tangent slope.
    const yv = yAt(c, probeX);
    const hStep = Math.max(1e-5, (xb - xa) / 1000);
    const slope = c ? (yAt(c, probeX + hStep) - yAt(c, probeX - hStep)) / (2 * hStep) : NaN;
    const [gx0, gyTop] = m.toOverlay(L, T), [gx1, gyBot] = m.toOverlay(L + W, T + H);
    const [px, pyAxis] = m.toOverlay(X(probeX), Y(ax));
    g.append(svg('line', { x1: px, y1: gyTop, x2: px, y2: gyBot, stroke: 'rgba(124,195,238,0.45)', 'stroke-width': 2, 'stroke-dasharray': '8 6' }));

    if (Number.isFinite(yv) && yv >= ya && yv <= yb) {
      const [, py] = m.toOverlay(X(probeX), Y(yv));
      const [oxAxis] = m.toOverlay(X(ay), Y(yv));
      g.append(
        svg('line', { x1: oxAxis, y1: py, x2: px, y2: py, stroke: PALETTE.yellow, 'stroke-width': 2.5, 'stroke-dasharray': '8 6' }),
        svg('line', { x1: px, y1: pyAxis, x2: px, y2: py, stroke: PALETTE.yellow, 'stroke-width': 2.5, 'stroke-dasharray': '8 6' }),
      );
      if (Number.isFinite(slope)) {
        const dx = (xb - xa) * 0.12;
        const [tx0, ty0] = m.toOverlay(X(probeX - dx), Y(clamp(yv - slope * dx, ya - (yb - ya) * 0.1, yb + (yb - ya) * 0.1)));
        const [tx1, ty1] = m.toOverlay(X(probeX + dx), Y(clamp(yv + slope * dx, ya - (yb - ya) * 0.1, yb + (yb - ya) * 0.1)));
        g.append(svg('line', { x1: tx0, y1: ty0, x2: tx1, y2: ty1, stroke: PALETTE.green, 'stroke-width': 4, 'stroke-linecap': 'round' }));
      }
      g.append(svg('circle', { cx: px, cy: py, r: 10, fill: PALETTE.yellow, stroke: '#000', 'stroke-width': 3 }));
      drawBadge(g, px + 16, py - 48, `(${fmtNum(probeX)}, ${fmtNum(yv)})`, PALETTE.yellow);
    } else if (!c) {
      drawBadge(g, clamp(px + 14, gx0, gx1 - 120), pyAxis - 48, `x = ${fmtNum(probeX)}`, PALETTE.yellow);
    }

    rootG.replaceChildren(g);
    readoutEl.textContent = c
      ? `(${fmtNum(probeX)}, ${fmtNum(yv)})${Number.isFinite(slope) ? ` · slope ≈ ${fmtNum(slope)}` : ''}${riemannNote}`
      : `x = ${fmtNum(probeX)} · drag across the graph`;
  };

  // Extra controls: curve picker (if multiple) and Riemann slider (if shaded rectangles).
  const extras = [];
  if (curves.length > 1) {
    const picker = h('div', { class: 'explore-curves', role: 'group', 'aria-label': 'Curve to trace' });
    const drawPicker = () => picker.replaceChildren(...curves.map((c, i) => h('button', {
      class: `btn sm ${i === curveIdx ? 'soft' : 'quiet'}`,
      'aria-pressed': String(i === curveIdx),
      onclick: () => { curveIdx = i; drawPicker(); render(); },
    }, c.id)));
    drawPicker();
    extras.push(picker);
  }
  if (p.shade?.rectangles) {
    const out = h('span', { class: 'tabular small' }, `n = ${rectCount}`);
    const slider = h('input', {
      type: 'range', min: 1, max: 40, step: 1, value: rectCount,
      'aria-label': 'Number of Riemann rectangles',
      oninput: (e) => { rectCount = Number(e.target.value); out.textContent = `n = ${rectCount}`; render(); },
    });
    extras.push(h('label', { class: 'explore-slider' }, h('span', { class: 'small muted' }, 'Rectangles'), slider, out));
  }
  controlsEl.replaceChildren(...extras);

  return {
    hint: 'Drag across the graph to trace values and slope.',
    render,
    onPointer(e) {
      const m = mapCoords(item.gEl, overlay);
      if (!m) return;
      const [lx] = m.toLocal(e.clientX, e.clientY);
      probeX = clamp(xa + ((lx - L) / W) * (xb - xa), xa, xb);
      render();
    },
  };
}

function setupField(item, rootG, controlsEl, readoutEl, overlay) {
  const p = item.params;
  const [xa, xb] = p.x, [ya, yb] = p.y;
  const k = Math.min(660 / (xb - xa), 460 / (yb - ya)), L = 30, T = 30;
  const W = (xb - xa) * k, H = (yb - ya) * k;
  const X = (v) => L + (v - xa) * k, Y = (v) => T + H - (v - ya) * k;
  const useBox = Boolean(p.box && !p.loop);
  let probe = p.loop ? { x: p.loop.at[0], y: p.loop.at[1] }
    : p.box ? { x: (p.box.from[0] + p.box.to[0]) / 2, y: (p.box.from[1] + p.box.to[1]) / 2 }
      : { x: (xa + xb) / 2, y: (ya + yb) / 2 };
  const radius = p.loop?.r || Math.min(xb - xa, yb - ya) * 0.16;
  const hStep = Math.max(1e-4, Math.min(xb - xa, yb - ya) / 200);

  const render = () => {
    const m = mapCoords(item.gEl, overlay);
    if (!m) return;
    const sc = m.scale();
    const fx = safeEval(p.fx, probe), fy = safeEval(p.fy, probe);
    const mag = Math.hypot(fx, fy);
    const dFxDx = (safeEval(p.fx, { x: probe.x + hStep, y: probe.y }) - safeEval(p.fx, { x: probe.x - hStep, y: probe.y })) / (2 * hStep);
    const dFyDy = (safeEval(p.fy, { x: probe.x, y: probe.y + hStep }) - safeEval(p.fy, { x: probe.x, y: probe.y - hStep })) / (2 * hStep);
    const dFyDx = (safeEval(p.fy, { x: probe.x + hStep, y: probe.y }) - safeEval(p.fy, { x: probe.x - hStep, y: probe.y })) / (2 * hStep);
    const dFxDy = (safeEval(p.fx, { x: probe.x, y: probe.y + hStep }) - safeEval(p.fx, { x: probe.x, y: probe.y - hStep })) / (2 * hStep);
    const div = dFxDx + dFyDy, curl = dFyDx - dFxDy;

    const [cx, cy] = m.toOverlay(X(probe.x), Y(probe.y));
    const rPx = Math.max(36, radius * k * sc);
    const g = svg('g');

    // Probe outline (circle or box).
    if (useBox) {
      g.append(svg('rect', { x: cx - rPx, y: cy - rPx, width: rPx * 2, height: rPx * 2, rx: 10, fill: 'rgba(63,226,155,0.1)', stroke: PALETTE.green, 'stroke-width': 4 }));
    } else {
      g.append(svg('circle', { cx, cy, r: rPx, fill: 'rgba(255,154,61,0.1)', stroke: PALETTE.orange, 'stroke-width': 4 }));
    }

    // Visual cue for curl (rotation arrow arc around probe).
    if (Number.isFinite(curl) && Math.abs(curl) > 0.05) {
      const ccw = curl > 0;
      const a0 = -Math.PI * 0.7, a1 = -Math.PI * 0.15;
      const rArc = rPx + 14;
      const x0 = cx + rArc * Math.cos(a0), y0 = cy + rArc * Math.sin(a0);
      const x1 = cx + rArc * Math.cos(a1), y1 = cy + rArc * Math.sin(a1);
      g.append(svg('path', { d: `M${x0.toFixed(1)},${y0.toFixed(1)} A${rArc.toFixed(1)},${rArc.toFixed(1)} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)}`, fill: 'none', stroke: PALETTE.orange, 'stroke-width': 4, 'stroke-linecap': 'round' }));
      const tipX = ccw ? x0 : x1, tipY = ccw ? y0 : y1;
      const dir = ccw ? a0 - Math.PI / 2 : a1 + Math.PI / 2;
      g.append(svg('path', {
        d: `M${(tipX - 11 * Math.cos(dir - 0.5)).toFixed(1)},${(tipY - 11 * Math.sin(dir - 0.5)).toFixed(1)} L${tipX.toFixed(1)},${tipY.toFixed(1)} L${(tipX - 11 * Math.cos(dir + 0.5)).toFixed(1)},${(tipY - 11 * Math.sin(dir + 0.5)).toFixed(1)}`,
        fill: 'none', stroke: PALETTE.orange, 'stroke-width': 4, 'stroke-linecap': 'round',
      }));
    }

    // Visual cue for divergence (outward source / inward sink ticks).
    if (Number.isFinite(div) && Math.abs(div) > 0.05) {
      const out = div > 0, dc = out ? PALETTE.green : PALETTE.pink;
      for (const ang of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        const ra = out ? rPx - 6 : rPx + 18, rb = out ? rPx + 18 : rPx - 6;
        g.append(svg('line', {
          x1: cx + ra * Math.cos(ang), y1: cy + ra * Math.sin(ang),
          x2: cx + rb * Math.cos(ang), y2: cy + rb * Math.sin(ang),
          stroke: dc, 'stroke-width': 3.5, 'stroke-linecap': 'round',
        }));
      }
    }

    // Local vector arrow at center of probe.
    if (Number.isFinite(mag) && mag > 1e-4) {
      const len = Math.min(rPx * 0.85, Math.max(24, mag * 20));
      const ex = cx + (fx / mag) * len, ey = cy - (fy / mag) * len;
      const a = Math.atan2(ey - cy, ex - cx);
      g.append(svg('path', {
        d: `M${cx.toFixed(1)},${cy.toFixed(1)} L${ex.toFixed(1)},${ey.toFixed(1)} M${(ex - 12 * Math.cos(a - 0.5)).toFixed(1)},${(ey - 12 * Math.sin(a - 0.5)).toFixed(1)} L${ex.toFixed(1)},${ey.toFixed(1)} L${(ex - 12 * Math.cos(a + 0.5)).toFixed(1)},${(ey - 12 * Math.sin(a + 0.5)).toFixed(1)}`,
        fill: 'none', stroke: PALETTE.yellow, 'stroke-width': 4, 'stroke-linecap': 'round',
      }));
    }
    g.append(svg('circle', { cx, cy, r: 7, fill: PALETTE.yellow, stroke: '#000', 'stroke-width': 2.5 }));
    drawBadge(g, cx + rPx + 16, cy - 22, `|F|=${fmtNum(mag)}`, PALETTE.yellow);

    rootG.replaceChildren(g);
    const spin = Math.abs(curl) <= 0.05 ? 'no spin' : curl > 0 ? 'CCW spin' : 'CW spin';
    const flux = Math.abs(div) <= 0.05 ? 'zero flux' : div > 0 ? 'source' : 'sink';
    readoutEl.textContent = `(${fmtNum(probe.x)}, ${fmtNum(probe.y)}) · |F| = ${fmtNum(mag)} · curl ${fmtSigned(curl)} (${spin}) · div ${fmtSigned(div)} (${flux})`;
  };

  controlsEl.replaceChildren();
  return {
    hint: 'Drag the probe across the field to inspect magnitude, curl, and flux.',
    render,
    onPointer(e) {
      const m = mapCoords(item.gEl, overlay);
      if (!m) return;
      const [lx, ly] = m.toLocal(e.clientX, e.clientY);
      probe = { x: clamp(xa + (lx - L) / k, xa, xb), y: clamp(yb - (ly - T) / k, ya, yb) };
      render();
    },
  };
}

function setupNumberLine(item, rootG, controlsEl, readoutEl, overlay) {
  const p = item.params, W = 700, x0 = 40, y = 160;
  const X = (v) => x0 + ((v - p.min) / (p.max - p.min)) * W;
  let value = p.points?.[0]?.value ?? (p.min + p.max) / 2;

  const render = () => {
    const m = mapCoords(item.gEl, overlay);
    if (!m) return;
    const [px, py] = m.toOverlay(X(value), y);
    const [, pyTop] = m.toOverlay(X(value), y - 64);
    const g = svg('g');
    g.append(
      svg('line', { x1: px, y1: pyTop, x2: px, y2: py + 44, stroke: PALETTE.yellow, 'stroke-width': 3.5, 'stroke-dasharray': '8 6' }),
      svg('circle', { cx: px, cy: py, r: 14, fill: PALETTE.yellow, stroke: '#000', 'stroke-width': 3 }),
    );
    drawBadge(g, px - 58, pyTop - 42, fmtNum(value), PALETTE.yellow);
    rootG.replaceChildren(g);

    const parts = [`x = ${fmtNum(value)}`];
    for (const pt of (p.points || []).slice(0, 2)) {
      parts.push(`Δ from ${pt.label || pt.id} (${fmtNum(pt.value)}): ${fmtSigned(value - pt.value)}`);
    }
    const hop = (p.hops || []).find((hp) => {
      const lo = Math.min(hp.from, hp.to), hi = Math.max(hp.from, hp.to);
      return value >= lo && value <= hi;
    });
    if (hop) parts.push(`inside hop ${hop.label || hop.id} (${fmtNum(hop.from)} → ${fmtNum(hop.to)})`);
    readoutEl.textContent = parts.join(' · ');
  };

  controlsEl.replaceChildren();
  return {
    hint: 'Scrub along the number line to read values and deltas.',
    render,
    onPointer(e) {
      const m = mapCoords(item.gEl, overlay);
      if (!m) return;
      const [lx] = m.toLocal(e.clientX, e.clientY);
      value = clamp(p.min + ((lx - x0) / W) * (p.max - p.min), p.min, p.max);
      render();
    },
  };
}

function setupBars(item, rootG, controlsEl, readoutEl, overlay) {
  const p = item.params;
  const labelW = Math.max(...p.rows.map((r) => textWidth(r.label, 28, true))) + 40;
  const W = 620, top = p.total ? 60 : 10, pitch = 120;
  const sums = p.rows.map((r) => r.segments.reduce((a, s) => a + s.value, 0)), max = Math.max(...sums);
  let trueScale = false;

  const render = () => {
    const m = mapCoords(item.gEl, overlay);
    if (!m) return;
    const g = svg('g');
    if (trueScale) {
      const [bx0, by0] = m.toOverlay(labelW - 4, top - 6);
      const [bx1, by1] = m.toOverlay(labelW + W + 10, top + (p.rows.length - 1) * pitch + 114);
      g.append(svg('rect', { x: bx0, y: by0, width: Math.max(0, bx1 - bx0), height: Math.max(0, by1 - by0), fill: '#000', 'fill-opacity': 0.94 }));
      p.rows.forEach((r, i) => {
        const y = top + i * pitch;
        let x = labelW;
        r.segments.forEach((s) => {
          const sw = Math.max(2, (s.value / max) * W);
          const [ox0, oy0] = m.toOverlay(x, y);
          const [ox1, oy1] = m.toOverlay(x + sw, y + 54);
          g.append(svg('rect', { x: ox0, y: oy0, width: Math.max(2, ox1 - ox0), height: Math.max(4, oy1 - oy0), rx: 6, fill: col(s.color) }));
          x += sw;
        });
        const pct = ((sums[i] / max) * 100).toFixed(1);
        const [lx, ly] = m.toOverlay(labelW + (sums[i] / max) * W + 12, y + 36);
        g.append(Object.assign(svg('text', { x: lx, y: ly, 'font-size': 22, 'font-weight': 700, fill: PALETTE.ink }), { textContent: `${pct}%` }));
      });
      if (p.guide) {
        const [gx, gy0] = m.toOverlay(labelW + W, 40), [, gy1] = m.toOverlay(labelW + W, top + (p.rows.length - 1) * pitch + 70);
        g.append(svg('line', { x1: gx, y1: gy0, x2: gx, y2: gy1, stroke: col(p.total?.color || 'blue'), 'stroke-width': 3, 'stroke-dasharray': '8 6' }));
      }
      drawBadge(g, bx1 - 160, by0 - 38, 'True scale', PALETTE.green);
    }
    rootG.replaceChildren(g);
    const summary = p.rows.map((r, i) => `${r.label}: ${r.segments.map((s) => `${s.label || fmtNum(s.value)} (${((s.value / sums[i]) * 100).toFixed(1)}%)`).join(', ')}`).join(' · ');
    readoutEl.textContent = trueScale ? `True proportional widths · ${summary}` : `Clamped for readability · tap True scale to compare`;
  };

  const toggle = h('button', {
    class: 'btn soft sm',
    'aria-pressed': 'false',
    onclick: () => {
      trueScale = !trueScale;
      toggle.setAttribute('aria-pressed', String(trueScale));
      toggle.textContent = trueScale ? 'Show clamped' : 'True scale';
      toggle.classList.toggle('primary', trueScale);
      toggle.classList.toggle('soft', !trueScale);
      render();
    },
  }, 'True scale');
  controlsEl.replaceChildren(toggle);

  return { hint: 'Toggle True scale to compare exact bar proportions.', render, onPointer: () => {} };
}

function setupMolecule(item, rootG, controlsEl, readoutEl, getPlayer) {
  let last = null;
  const resetBtn = h('button', {
    class: 'btn secondary sm',
    onclick: () => { getPlayer()?.resetOrbit?.(); readoutEl.textContent = 'View reset · drag to rotate the 3D model'; },
  }, icon('replay'), 'Reset view');
  controlsEl.replaceChildren(resetBtn);
  readoutEl.textContent = 'Drag anywhere on the board to rotate the 3D model';
  return {
    hint: 'Drag to orbit the 3D model.',
    render() { rootG.replaceChildren(); },
    onPointer(e, phase) {
      if (phase === 'down') { last = [e.clientX, e.clientY]; return; }
      if (phase === 'up' || !last) { last = null; return; }
      const dx = e.clientX - last[0], dy = e.clientY - last[1];
      last = [e.clientX, e.clientY];
      getPlayer()?.orbitMolecule?.(dx, dy);
    },
  };
}

/** Creates the separate Explore SVG overlay (mounted above board.layer) and its compact touch control bar. */
export function createExploreOverlay({ board, getPlayer, onExit }) {
  const layer = svg('svg', { class: 'explore-layer', viewBox: '0 0 1920 1080', preserveAspectRatio: 'xMidYMid meet', hidden: true });
  const rootG = svg('g');
  layer.append(rootG);

  const switcher = h('div', { class: 'explore-switch', role: 'group', 'aria-label': 'Interactive figure' });
  const readout = h('div', { class: 'explore-readout tabular', role: 'status' });
  const ctxControls = h('div', { class: 'explore-ctx' });
  const doneBtn = h('button', { class: 'btn primary sm', onclick: () => exit() }, 'Done');
  const bar = h('div', { class: 'explore-bar', hidden: true, role: 'region', 'aria-label': 'Explore interactive figure' },
    h('div', { class: 'explore-top' }, switcher, readout, doneBtn),
    ctxControls);

  let active = false, items = [], selected = 0, controller = null, pointerId = null;

  function mountItem(idx) {
    selected = clamp(idx, 0, Math.max(0, items.length - 1));
    rootG.replaceChildren();
    ctxControls.replaceChildren();
    const item = items[selected];
    if (!item) return;
    switcher.hidden = items.length <= 1;
    switcher.replaceChildren(...items.map((it, i) => h('button', {
      class: `btn sm ${i === selected ? 'soft' : 'quiet'}`,
      'aria-pressed': String(i === selected),
      onclick: () => mountItem(i),
    }, it.label)));
    if (item.kind === 'graph') controller = setupGraph(item, rootG, ctxControls, readout, layer);
    else if (item.kind === 'field') controller = setupField(item, rootG, ctxControls, readout, layer);
    else if (item.kind === 'number_line') controller = setupNumberLine(item, rootG, ctxControls, readout, layer);
    else if (item.kind === 'bars') controller = setupBars(item, rootG, ctxControls, readout, layer);
    else if (item.kind === 'molecule') controller = setupMolecule(item, rootG, ctxControls, readout, getPlayer);
    controller?.render?.();
  }

  function enter(list) {
    items = list || [];
    if (!items.length) return false;
    active = true;
    layer.removeAttribute('hidden');
    bar.hidden = false;
    board.setExploring?.(true);
    mountItem(0);
    return true;
  }

  function exit({ notify = true } = {}) {
    if (!active) return;
    active = false;
    pointerId = null;
    controller = null;
    items = [];
    rootG.replaceChildren();
    ctxControls.replaceChildren();
    layer.setAttribute('hidden', '');
    bar.hidden = true;
    board.setExploring?.(false);
    if (notify) onExit?.();
  }

  layer.addEventListener('pointerdown', (e) => {
    if (!active || !controller) return;
    if (pointerId !== null) { pointerId = null; controller.onPointer?.(e, 'up'); return; }
    e.preventDefault();
    pointerId = e.pointerId;
    layer.setPointerCapture?.(e.pointerId);
    controller.onPointer?.(e, 'down');
  });
  layer.addEventListener('pointermove', (e) => {
    if (!active || !controller || pointerId !== e.pointerId) return;
    e.preventDefault();
    controller.onPointer?.(e, 'move');
  });
  const endPointer = (e) => {
    if (pointerId !== e.pointerId) return;
    pointerId = null;
    controller?.onPointer?.(e, 'up');
  };
  layer.addEventListener('pointerup', endPointer);
  layer.addEventListener('pointercancel', endPointer);
  layer.addEventListener('lostpointercapture', endPointer);

  return {
    layer,
    bar,
    isActive: () => active,
    enter,
    exit,
    rerender: () => { if (active) controller?.render?.(); },
  };
}
