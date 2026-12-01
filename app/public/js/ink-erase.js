function slab(p, d, min, max) {
  if (!d) return p >= min && p <= max ? [0, 1] : [1, 0];
  const a = (min - p) / d, b = (max - p) / d;
  return [Math.min(a, b), Math.max(a, b)];
}

// The swept eraser is a rectangle with a circle at either end.
function cutter([x, y], [ex, ey], radius, widthAt) {
  const vx = ex - x, vy = ey - y, length = Math.hypot(vx, vy);
  const left = Math.min(x, ex), right = Math.max(x, ex);
  const top = Math.min(y, ey), bottom = Math.max(y, ey);
  return ([ax, ay, ap], [bx, by, bp]) => {
    const r = radius + (widthAt?.(ap) ?? 0), end = radius + (widthAt?.(bp) ?? 0), dr = end - r;
    const max = Math.max(r, end);
    if (Math.max(ax, bx) < left - max || Math.min(ax, bx) > right + max || Math.max(ay, by) < top - max || Math.min(ay, by) > bottom + max) return null;
    const dx = bx - ax, dy = by - ay;
    let lo = 1, hi = 0;
    function add(a, b) {
      a = Math.max(0, a);
      b = Math.min(1, b);
      if (a < b) { lo = Math.min(lo, a); hi = Math.max(hi, b); }
    }
    function circle(cx, cy) {
      const px = ax - cx, py = ay - cy;
      const a = dx * dx + dy * dy - dr * dr, b = px * dx + py * dy - r * dr, c = px * px + py * py - r * r;
      if (!a) { add(...slab(c, 2 * b, -Infinity, 0)); return; }
      const det = b * b - a * c;
      if (det <= 0) { if (a < 0) add(0, 1); return; }
      const root = Math.sqrt(det), u = (-b - root) / a, v = (-b + root) / a;
      if (a > 0) add(u, v);
      else { add(0, v); add(u, 1); }
    }
    circle(x, y);
    if (length) {
      circle(ex, ey);
      const ux = vx / length, uy = vy / length, px = ax - x, py = ay - y;
      const [a, b] = slab(px * ux + py * uy, dx * ux + dy * uy, 0, length);
      const normal = py * ux - px * uy, dn = dy * ux - dx * uy;
      const [c, d] = slab(normal - r, dn - dr, -Infinity, 0);
      const [e, f] = slab(-normal - r, -dn - dr, -Infinity, 0);
      add(Math.max(a, c, e), Math.min(b, d, f));
    }
    return lo < hi ? [lo, hi] : null;
  };
}

export function sweepTouchesPath(path, from, to, radius) {
  if (path.isPointInFill({ x: from[0], y: from[1] }) || path.isPointInFill({ x: to[0], y: to[1] })) return true;
  const hit = cutter(from, to, radius);
  const length = path.getTotalLength();
  let a = path.getPointAtLength(0);
  for (let d = 2; d < length + 2; d += 2) {
    const b = path.getPointAtLength(Math.min(d, length));
    if (hit([a.x, a.y], [b.x, b.y])) return true;
    a = b;
  }
  return false;
}

/** Return the pieces left by a swept eraser, or null if the stroke was untouched. */
export function splitStroke(pts, from, to, radius, widthAt, centerline = pts) {
  const cut = cutter(from, to, radius, widthAt);
  const parts = [];
  let start = 0, head = pts[0];
  const last = pts.length - 1;
  function keep(end, tail) {
    if (start < end) parts.push([head, ...pts.slice(Math.floor(start) + 1, Math.ceil(end)), tail]);
  }
  if (centerline.length === 1) return cut(centerline[0], centerline[0]) ? [] : null;
  for (let i = 1; i < centerline.length; i++) {
    const a = centerline[i - 1], b = centerline[i], hit = cut(a, b);
    if (!hit) continue;
    const first = a[3] ?? i - 1, end = i === centerline.length - 1 ? last : b[3] ?? i;
    const [lo, hi] = hit, at = (t) => a.slice(0, 3).map((v, j) => v + (b[j] - v) * t);
    keep(first + (end - first) * lo, at(lo));
    start = first + (end - first) * hi;
    head = at(hi);
  }
  if (!start) return null;
  keep(last, pts[last]);
  return parts;
}
