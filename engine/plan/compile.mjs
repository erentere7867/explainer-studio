// Compiles a validated lesson plan into the engine's scenes (engine/dsl.mjs), so a JSON plan builds, checks, previews
// and renders exactly like a hand-written lesson. Ids are namespaced per board (a board change wipes the screen, so
// cues only ever point at their own board) and drawings are sized to their column here, not by the model.
import { B, Box, Code, H, List, M, Mol, Note, Opts, S, Svg, T, Table, dim, hl, pause, pick, show, strike } from '../dsl.mjs';
import { COMPONENTS, composeFigure } from './components.mjs';
import { defaultBoardLayout } from './schema.mjs';
import { formatReport, validatePlan } from './validate.mjs';

// Usable width of a column in px at 1920×1080 (style.css: 72 px padding, 64 px gap, flex ratios per layout).
const COLUMN = { wide: { L: 1776 }, split: { L: 916, R: 796 }, half: { L: 856, R: 856 }, model: { L: 770, R: 942 } };
const MAX_SCALE = 1.5; // drawing units -> px; labels are drawn at 22–30 units, so 1.2–1.5 keeps them 30–40 px
const MAX_HEIGHT = { wide: 560, R: 660 };

export function compilePlan(plan, options) {
  const report = validatePlan(plan, options);
  if (!report.ok) throw new Error(`invalid lesson plan:\n${formatReport(report)}`);
  const scenes = plan.boards.map((board, bi) => compileBoard(board, bi, report.held));
  return { part: { label: plan.label, topic: plan.topic, scenes }, report };
}

/**
 * One validated board -> one scene. Ids get a prefix (p<bi>_ by default; a board added to a lesson later uses its
 * own); blocks without an id get one from their place (b<beat>_<n>), so a board compiled on its own (a streamed
 * lesson, a change) never collides with another. `held` holds "<bi>:<id>.<part>" entries for parts that wait for a
 * reveal cue.
 */
export function compileBoard(board, bi, held = new Set(), p = `p${bi}_`) {
  const layout = board.layout ?? defaultBoardLayout(board);
  held = new Set([...held].filter((h) => h.startsWith(`${bi}:`)).map((h) => h.slice(String(bi).length + 1)));
  const options = new Map();
  const ns = (s) => s.replace(/\{([a-z]*)#([\w-]+)\|/g, `{$1#${p}$2|`); // highlightable phrases get the board prefix
  const target = (t) => p + t.replace('.', '-');
  const beats = board.beats.map((beat, ki) => {
    const items = [];
    for (const [si, b] of (beat.show || []).entries()) {
      const o = { at: b.at, to: b.side === 'right' ? 'R' : 'L', id: p + (b.id || `b${ki}_${si}`) };
      const col = o.to === 'R' && COLUMN[layout].R ? COLUMN[layout].R : COLUMN[layout].L;
      switch (b.type) {
        case 'text': items.push(T(ns(b.text), o)); break;
        case 'heading': items.push(H(ns(b.text), o)); break;
        case 'note': items.push(Note(ns(b.text), o)); break;
        case 'math': items.push(M(b.tex, o)); break;
        case 'list': items.push(List(b.items.map(ns), o)); break;
        case 'code': items.push(Code(b.lines, o)); break;
        case 'box': items.push(Box(b.kind, ns(b.title), ns(b.text), o)); break;
        case 'table': items.push(Table(b.rows.map((r) => r.map(ns)), o)); break;
        case 'options':
          options.set(b.id, b.items.length);
          items.push(Opts(b.items.map(ns), { ...o, cols: b.cols })); break;
        case 'molecule': { const { type, id, side, at, ...spec } = b; items.push(Mol(spec, o)); break; }
        default: { // a component, or a figure of components
          const parts = (b.type === 'figure' ? b.items : [b]).map(({ type, id, side, at, ...params }) => ({ component: type, id, params }));
          const maxH = o.to === 'R' ? MAX_HEIGHT.R : MAX_HEIGHT.wide;
          const fit = (f) => Math.min(MAX_SCALE, col / f.w, maxH / f.h);
          let fig = composeFigure(parts, held, p), scale = fit(fig);
          // A chain of boxes too long for its column is laid out the other way when that keeps its labels readable.
          if (b.type === 'diagram' && scale < 1 && b.direction !== 'cycle') {
            const turned = composeFigure([{ ...parts[0], params: { ...parts[0].params, direction: b.direction === 'down' ? 'right' : 'down' } }], held, p);
            if (fit(turned) > scale) { fig = turned; scale = fit(turned); }
          }
          items.push(Svg(fig.w, fig.h, fig.inner, { ...o, scale }));
        }
      }
    }
    for (const c of beat.cues || []) {
      const opt = { at: c.at, hold: c.hold === 'forever' ? Infinity : c.hold };
      if (c.do === 'highlight') items.push(hl(target(c.target), opt));
      else if (c.do === 'reveal') items.push(show(target(c.target), opt));
      else if (c.do === 'dim') items.push(dim(target(c.target), opt));
      else if (c.do === 'pick') items.push(pick(target(c.target), opt));
      else if (c.do === 'strike') items.push(strike(target(c.target), opt));
      else if (c.do === 'answer') {
        const [head, letter] = c.target.split('.');
        items.push(pick(target(c.target), opt));
        for (let k = 0; k < options.get(head); k++) {
          const L = 'ABCDEFGH'[k];
          if (L !== letter) items.push(strike(`${p}${head}-${L}`, opt));
        }
      }
    }
    if (beat.pause) items.push(pause(beat.pause));
    return B(beat.say, ...items);
  });
  return S(board.title, layout, ...beats);
}

export { COMPONENTS };
