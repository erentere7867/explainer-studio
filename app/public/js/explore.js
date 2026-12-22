// Touching a drawing: values are read off a graph under the finger, a 3D model turns. It has a layer of its own above the
// student's ink, and changes nothing on the board.
import { h, icon, svg } from './dom.js';

const INK = '#f4f4f1';
const num = (v) => { const a = Math.abs(v); return a && (a >= 1e5 || a < 1e-2) ? v.toExponential(2) : String(+v.toPrecision(3)); };
const shown = (el) => {
  const r = el.getBoundingClientRect(), cs = el.ownerDocument.defaultView.getComputedStyle(el.closest('.blk') || el);
  return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && Number(cs.opacity) >= 0.05;
};

/** What can be touched on this board right now: graphs with a curve on them, and 3D models. */
export function findExplorables(scene) {
  if (!scene) return [];
  const graphs = [...scene.querySelectorAll('svg[data-frames]')].filter((el) => shown(el) && el.querySelector('[data-curve]'));
  return [...graphs.map((el) => ({ kind: 'graph', label: 'Graph', el })), ...[...scene.querySelectorAll('.mol')].filter(shown).map((el) => ({ kind: 'molecule', label: '3D model', el }))];
}

/** Values of a graph under the finger: a line at that x, a dot on each curve, and both numbers. */
function graph({ el }, layer, readout) {
  const frames = JSON.parse(el.dataset.frames), part = el.querySelector('.part');
  // The lesson's own page is 1920×1080, as this layer is: a point there is a point here.
  const out = (node, x, y) => new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
  const curves = [...el.querySelectorAll('[data-curve]')].map((path) => ({ color: getComputedStyle(path).stroke, pts: [...path.getAttribute('d').matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => out(path, +m[1], +m[2])) }));
  const name = (label) => (label || '').replace(/\s*\(.*\)$/, ''), unit = (label) => (/\(([^)]*)\)/.exec(label || '')?.[1] || '').replace(/\^\{?(-?\d)\}?/g, (_, d) => ({ 2: '²', 3: '³', '-1': '⁻¹', '-2': '⁻²' })[d] || `^${d}`);
  readout.textContent = 'Slide along the graph to read it';
  return (e) => {
    const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(layer.getScreenCTM().inverse()), here = at.matrixTransform(part.getScreenCTM().inverse());
    const frame = frames.filter((f) => f.axes).reduce((a, f) => (f.x <= here.x && (!a || f.x > a.x) ? f : a), null) || frames.find((f) => f.axes);
    const hits = curves.flatMap(({ pts, color }) => { for (let i = 1; i < pts.length; i++) { const [a, b] = [pts[i - 1], pts[i]]; if ((a.x <= at.x && at.x <= b.x) || (b.x <= at.x && at.x <= a.x)) return [{ y: a.y + ((b.y - a.y) * (at.x - a.x)) / (b.x - a.x || 1), color }]; } return []; });
    if (!hits.length) return;
    const value = (p) => { const q = new DOMPoint(p.x, p.y).matrixTransform(part.getScreenCTM().inverse()); return [(q.x - frame.x) / frame.kx, (frame.y - q.y) / frame.ky]; };
    const [xName, yName] = frame.axes, y0 = out(part, 0, frame.y).y, x = value({ x: at.x, y: 0 })[0], ys = hits.map((p) => value({ x: at.x, y: p.y })[1]);
    layer.replaceChildren(svg('path', { d: `M${at.x} ${y0} V${Math.min(...hits.map((p) => p.y))}`, stroke: INK, 'stroke-width': 2, 'stroke-dasharray': '8 8', 'stroke-opacity': 0.6 }),
      ...hits.map((p) => svg('circle', { cx: at.x, cy: p.y, r: 10, fill: p.color, stroke: '#000', 'stroke-width': 3 })));
    readout.textContent = `${name(xName) || 'x'} = ${num(x)} ${unit(xName)}   →   ${name(yName) || 'y'} = ${ys.map(num).join(' / ')} ${unit(yName)}`;
  };
}

function molecule(player, readout, controls) {
  let last = null;
  readout.textContent = 'Drag on the board to turn the model';
  controls.replaceChildren(h('button', { class: 'btn secondary sm', onclick: () => player()?.resetOrbit?.() }, icon('replay'), 'Reset view'));
  return (e, phase) => {
    if (phase === 'move' && last) player()?.orbitMolecule?.(e.clientX - last[0], e.clientY - last[1]);
    last = phase === 'up' ? null : [e.clientX, e.clientY];
  };
}

export function createExploreOverlay({ board, getPlayer, onExit }) {
  const layer = svg('svg', { class: 'explore-layer', viewBox: '0 0 1920 1080', preserveAspectRatio: 'xMidYMid meet', hidden: true });
  const switcher = h('div', { class: 'explore-switch', role: 'group', 'aria-label': 'What to touch' }), readout = h('div', { class: 'explore-readout tabular', role: 'status' }), controls = h('div', { class: 'explore-ctx' });
  const bar = h('div', { class: 'explore-bar', hidden: true, role: 'region', 'aria-label': 'Explore the drawing' }, h('div', { class: 'explore-top' }, switcher, readout, h('button', { class: 'btn primary sm', onclick: () => exit() }, 'Done')), controls);
  let active = false, items = [], touch = null, pointer = null;

  function choose(i) {
    const item = items[i];
    layer.replaceChildren(); controls.replaceChildren();
    switcher.hidden = items.length < 2;
    switcher.replaceChildren(...items.map((it, k) => h('button', { class: `btn sm ${k === i ? 'soft' : 'quiet'}`, 'aria-pressed': String(k === i), onclick: () => choose(k) }, it.label)));
    touch = item.kind === 'graph' ? graph(item, layer, readout) : molecule(getPlayer, readout, controls);
  }
  function enter(list) {
    if (!list?.length) return false;
    active = true; items = list;
    layer.removeAttribute('hidden'); bar.hidden = false;
    board.setExploring?.(true);
    choose(0);
    return true;
  }
  function exit({ notify = true } = {}) {
    if (!active) return;
    active = false; pointer = null; touch = null; items = [];
    layer.replaceChildren(); layer.setAttribute('hidden', ''); bar.hidden = true;
    board.setExploring?.(false);
    if (notify) onExit?.();
  }

  layer.addEventListener('pointerdown', (e) => {
    if (!active || pointer !== null) return;
    e.preventDefault(); pointer = e.pointerId;
    layer.setPointerCapture?.(e.pointerId);
    touch(e, 'down');
  });
  layer.addEventListener('pointermove', (e) => { if (pointer === e.pointerId) { e.preventDefault(); touch(e, 'move'); } });
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) layer.addEventListener(end, (e) => { if (pointer === e.pointerId) { pointer = null; touch?.(e, 'up'); } });

  return { layer, bar, enter, exit, isActive: () => active };
}
