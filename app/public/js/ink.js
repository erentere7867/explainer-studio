// The student's ink: strokes in board coordinates (1920×1080), drawn as smooth, pressure-sensitive outlines with
// perfect-freehand. A stroke is { n, tool: 'pen' | 'hl', color, w, pen, pts: [[x, y, pressure], …] }; n numbers it
// on its board, so the tutor can point at it (ink:3).
import { getStroke } from '/node_modules/perfect-freehand/dist/esm/index.mjs';

export const INK = ['#ffffff', '#ffd166', '#5ab8ff', '#ff7aa8'];
export const HIGHLIGHTER = '#ffd166';

export function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
const length = (pts) => pts.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : a), 0);

/** A stroke that ends near where it started and encloses an area: a loop around something. */
export function isLoop(pts) {
  if (pts.length < 8) return false;
  const b = bboxOf(pts);
  const gap = Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]);
  return b.w > 50 && b.h > 30 && length(pts) > 180 && gap < Math.max(60, Math.hypot(b.w, b.h) * 0.28);
}

/** Point in polygon (even-odd rule). */
export function inside([x, y], poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** What a stroke looks like, in a word or two, for the tutor. */
export function shapeOf(s) {
  if (s.tool === 'hl') return 'highlight';
  if (isLoop(s.pts)) return 'loop';
  const b = bboxOf(s.pts);
  if (b.w < 18 && b.h < 18) return 'dot';
  const straight = Math.hypot(s.pts[0][0] - s.pts.at(-1)[0], s.pts[0][1] - s.pts.at(-1)[1]);
  if (straight > length(s.pts) * 0.85) return b.h < b.w * 0.25 ? 'line under or through' : b.w < b.h * 0.25 ? 'vertical line' : 'straight line';
  return 'writing';
}

const strokeSize = (s) => s.w * (s.tool === 'hl' ? 1 : 2.2);
const thinning = (s) => s.tool === 'hl' ? 0 : 0.62;
export const strokeRadius = (s, pressure = 0.5) => strokeSize(s) * (0.5 + thinning(s) * (pressure - 0.5));

/** The stroke's outline as an SVG path: pressure from the Pencil, simulated for a finger or the mouse. */
export function strokePath(s) {
  const hl = s.tool === 'hl';
  let pts = s.pts;
  if (s.pen && !hl && pts.length === 2) {
    const [start, end] = pts;
    // Perfect Freehand's two-point interpolation only preserves x and y.
    pts = [start, ...[0.25, 0.5, 0.75].map((t) => start.map((v, i) => v + (end[i] - v) * t)), end];
  }
  const outline = getStroke(pts, { size: strokeSize(s), thinning: thinning(s), smoothing: 0.5, streamline: 0.45, simulatePressure: !s.pen && !hl, last: true });
  if (!outline.length) return '';
  const f = (v) => v.toFixed(1);
  let d = `M${f(outline[0][0])} ${f(outline[0][1])} Q`;
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i], [x1, y1] = outline[(i + 1) % outline.length];
    d += ` ${f(x0)} ${f(y0)} ${f((x0 + x1) / 2)} ${f((y0 + y1) / 2)}`;
  }
  return `${d} Z`;
}
export const strokeOpacity = (s) => (s.tool === 'hl' ? 0.32 : 0.95);

let hitContext;
export function touchesOutline(s, [x, y], [ex, ey], radius) {
  const ctx = hitContext ??= document.createElement('canvas').getContext('2d');
  ctx.lineWidth = 2 * radius;
  ctx.lineJoin = 'round';
  const outline = new Path2D(strokePath(s));
  const dx = ex - x, dy = ey - y, steps = Math.ceil(2 * Math.hypot(dx, dy) / radius);
  for (let i = 0; i <= steps; i++) {
    const t = steps ? i / steps : 0, px = x + dx * t, py = y + dy * t;
    if (ctx.isPointInPath(outline, px, py) || ctx.isPointInStroke(outline, px, py)) return true;
  }
  return false;
}

/** The strokes that touch a point (within r board units): what the eraser removes. */
export const touching = (strokes, [x, y], r = 22) => strokes.filter((s) => {
  const radius = r + strokeRadius(s);
  return s.pts.some(([bx, by], i) => {
    const [ax, ay] = s.pts[i ? i - 1 : i];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy) < radius;
  });
});
