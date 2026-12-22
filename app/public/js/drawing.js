// A drawing by the tutor, as the page shows it: on the board beside a lesson, else in the message.
import { drawPen } from '../../../engine/shared/pen.mjs';
import { svg } from './dom.js';

/**
 * The drawing for a space of this size, as an <svg>. Its parts come one after another; of a drawing that was already there
 * only the new ones do (`fresh`).
 */
export function drawing({ panels, fresh = null }, room) {
  const { w, h, parts } = drawPen({ panels }, room), el = svg('svg', { class: 'pen', viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': panels.flatMap((p) => [p.title, ...p.shapes.map((s) => s.label)]).filter(Boolean).join(', ') || 'Drawing' });
  let n = 0;
  for (const [id, body] of parts) {
    const g = svg('g', { 'data-part': id });
    g.innerHTML = body; // made here from numbers and escaped labels
    if (!fresh || fresh.includes(id)) { g.classList.add('comes'); g.style.animationDelay = `${Math.min(2.4, 0.12 + n++ * (fresh ? 0.35 : 0.16))}s`; }
    el.append(g);
  }
  return Object.assign(el, { size: { w, h } });
}
