/** Where a point in space stands on the page, and how near it is. The camera is given by its angle around (az) and above (el). */
export function projector({ az, el, at: [cx, cy], unit }) {
  const a = (az * Math.PI) / 180, b = (el * Math.PI) / 180, [sa, ca, sb, cb] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b)];
  const see = ([x, y, z]) => [cx + unit * (y * ca - x * sa), cy - unit * (z * cb - (x * ca + y * sa) * sb)];
  see.depth = ([x, y, z]) => (x * ca + y * sa) * cb + z * sb;
  return see;
}
