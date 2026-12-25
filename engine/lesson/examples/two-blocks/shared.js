// The 2 kg block is blue, the 3 kg block orange, the string and its pull green. The arrows of forces are drawn to scale.
const RIGHT = [1190, 110, 1860, 900];
const block = (kg, color) => group(rect(140, 112, { radius: 10, fill: color, stroke: 0 }), text(`${kg} kg`, { size: 46, color: 'black', bold: true }));

// The slope, in pixels of the stage: along(s) is s pixels up it, and half a block above it.
const foot = [90, 870], up = [Math.cos(Math.PI / 6), -Math.sin(Math.PI / 6)], out = [-0.5, -0.866];
const along = (s, high = 58) => [foot[0] + up[0] * s + out[0] * high, foot[1] + up[1] * s + out[1] * high];
const wheel = along(1050, 10), R = 48, rim = wheel[0] + R;

/** The whole situation; go(d) puts it where it is after moving d pixels. */
function situation() {
  const top = [930, foot[1] - 840 * Math.tan(Math.PI / 6)], a = block(2, 'blue'), b = block(3, 'orange');
  const ground = [polygon([foot, top, [930, foot[1]]], { fill: 'panel', color: 'grey' }), line(top, wheel, { color: 'grey', stroke: 7 }), circle(R, { at: wheel, color: 'grey', stroke: 7 }), text('30°', { size: 44, color: 'grey', at: [310, 828] })];
  const rope = (d) => line(along(430 + d), along(1050), { color: 'green', stroke: 5 }), drop = (d) => line([rim, wheel[1]], [rim, 420 + d], { color: 'green', stroke: 5 }), string = [rope(0), drop(0)];
  a.pieces[0].set({ rotate: -30 });
  const go = (d) => { a.move({ at: along(370 + d) }); b.move({ at: [rim, 476 + d] }); string[0].become(rope(d)); string[1].become(drop(d)); };
  go(0);
  return { a, b, string, ground, go };
}
