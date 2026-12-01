function slab(p, d, min, max) {
  if (!d) return p >= min && p <= max ? [0, 1] : [1, 0];
  const a = (min - p) / d, b = (max - p) / d;
  return [Math.min(a, b), Math.max(a, b)];
}

// The swept eraser is a rectangle with a circle at either end.
function cutter([x, y], [ex, ey], radius) {
  const vx = ex - x, vy = ey - y, length = Math.hypot(vx, vy), r2 = radius * radius;
  const left = Math.min(x, ex) - radius, right = Math.max(x, ex) + radius;
  const top = Math.min(y, ey) - radius, bottom = Math.max(y, ey) + radius;
  return ([ax, ay], [bx, by]) => {
    if (Math.max(ax, bx) < left || Math.min(ax, bx) > right || Math.max(ay, by) < top || Math.min(ay, by) > bottom) return null;
    const dx = bx - ax, dy = by - ay, d2 = dx * dx + dy * dy;
    let lo = 1, hi = 0;
    function add(a, b) {
      a = Math.max(0, a);
      b = Math.min(1, b);
      if (a < b) { lo = Math.min(lo, a); hi = Math.max(hi, b); }
    }
    function circle(cx, cy) {
      const px = ax - cx, py = ay - cy, c = px * px + py * py - r2;
      if (!d2) { if (c < 0) add(0, 1); return; }
      const dot = px * dx + py * dy, det = dot * dot - d2 * c;
      if (det > 0) { const root = Math.sqrt(det); add((-dot - root) / d2, (-dot + root) / d2); }
    }
    circle(x, y);
    if (length) {
      circle(ex, ey);
      const ux = vx / length, uy = vy / length, px = ax - x, py = ay - y;
      const [a, b] = slab(px * ux + py * uy, dx * ux + dy * uy, 0, length);
      const [c, d] = slab(py * ux - px * uy, dy * ux - dx * uy, -radius, radius);
      add(Math.max(a, c), Math.min(b, d));
    }
    return lo < hi ? [lo, hi] : null;
  };
}

/** Return the pieces left by a swept eraser, or null if the stroke was untouched. */
export function splitStroke(pts, from, to, radius) {
  const cut = cutter(from, to, radius);
  const parts = [];
  let piece = [pts[0]], changed = false;
  if (pts.length === 1) return cut(pts[0], pts[0]) ? [] : null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], hit = cut(a, b);
    if (!hit) { if (!piece.length) piece.push(a); piece.push(b); continue; }
    changed = true;
    const [lo, hi] = hit, at = (t) => a.map((v, j) => v + (b[j] - v) * t);
    if (lo > 0) { if (!piece.length) piece.push(a); piece.push(at(lo)); }
    if (piece.length > 1) parts.push(piece);
    piece = hi < 1 ? [at(hi), b] : [];
  }
  if (piece.length > 1) parts.push(piece);
  return changed ? parts : null;
}
