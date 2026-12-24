// First column orange, second column blue, the area yellow. The picture stands on the left, the writing on the right.
const RIGHT = [1060, 100, 1850, 920];
const plane = (x, y, w, h, o = {}) => axes({ x, y, width: w, height: h, left: 110, cy: 490, ticks: 1, ...o });
const shapeOf = (ax, u, v) => ax.polygon([[0, 0], u, [u[0] + v[0], u[1] + v[1]], v], { fill: 'yellow', color: 'yellow', opacity: 0.45 });
