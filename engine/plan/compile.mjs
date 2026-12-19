import { B, Box, Code, H, List, M, Mol, Note, Opts, S, Svg, T, Table, dim, hl, pause, pick, show, strike } from '../dsl.mjs';
import { LETTERS } from '../shared/text.mjs';
import { composeFigure } from './components.mjs';
import { defaultBoardLayout } from './schema.mjs';
import { formatReport, validatePlan } from './validate.mjs';

const COLUMN = { wide: { L: 1776 }, split: { L: 916, R: 796 }, half: { L: 856, R: 856 }, model: { L: 770, R: 942 } };
const MAX_SCALE = 1.5, MAX_HEIGHT = { wide: 560, R: 660 };
const CUE_OPS = { highlight: hl, reveal: show, dim, pick, strike };

export function compilePlan(plan, options) {
  const report = validatePlan(plan, options);
  if (!report.ok) throw new Error(`invalid lesson plan:\n${formatReport(report)}`);
  return { part: { label: plan.label, topic: plan.topic, scenes: plan.boards.map((b, i) => compileBoard(b, i, report.held)) }, report };
}

export function compileBoard(board, bi, held = new Set(), p = `p${bi}_`) {
  const layout = board.layout ?? defaultBoardLayout(board);
  held = new Set([...held].filter((h) => h.startsWith(`${bi}:`)).map((h) => h.slice(String(bi).length + 1)));
  const options = new Map();
  let optId = null;
  const ns = (s) => s.replace(/\{([a-z]*)#([\w-]+)\|/g, `{$1#${p}$2|`);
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
        case 'box': items.push(Box(b.kind, ns(b.title || ''), ns(b.text), o)); break;
        case 'table': items.push(Table(b.rows.map((r) => r.map(ns)), o)); break;
        case 'options': options.set(b.id, b.items.length); optId ||= o.id; items.push(Opts(b.items.map(ns), { ...o, cols: b.cols })); break;
        case 'molecule': { const { type, id, side, at, ...spec } = b; items.push(Mol(spec, o)); break; }
        default: {
          let parts = (b.type === 'figure' ? b.items : [b]).map(({ type, id, side, at, ...params }) => ({ component: type, id, params }));
          const fit = (f) => Math.min(MAX_SCALE, col / f.w, (o.to === 'R' ? MAX_HEIGHT.R : MAX_HEIGHT.wide) / f.h);
          let fig = composeFigure(parts, held, p), scale = fit(fig);
          if (b.type === 'diagram' && scale < 1 && b.direction !== 'cycle') {
            const turnedParts = [{ ...parts[0], params: { ...parts[0].params, direction: b.direction === 'down' ? 'right' : 'down' } }];
            const turned = composeFigure(turnedParts, held, p);
            if (fit(turned) > scale) { parts = turnedParts; fig = turned; scale = fit(turned); }
          }
          items.push(Svg(fig.w, fig.h, fig.inner, { ...o, scale, fig: b.type === 'figure' ? parts : parts[0] }));
        }
      }
    }
    for (const c of beat.cues || []) {
      const opt = { at: c.at, hold: c.hold === 'forever' ? Infinity : c.hold };
      if (CUE_OPS[c.do]) items.push(CUE_OPS[c.do](target(c.target), opt));
      else if (c.do === 'answer') {
        const [head, letter] = c.target.split('.');
        items.push(pick(target(c.target), opt));
        for (let k = 0; k < options.get(head); k++) if (LETTERS[k] !== letter) items.push(strike(`${p}${head}-${LETTERS[k]}`, opt));
      }
    }
    if (beat.pause) items.push(pause(beat.pause));
    return B(beat.say, ...items);
  });
  const scene = S(board.title, layout, ...beats);
  if (board.role) scene.role = board.role;
  if (optId) scene.optId = optId;
  return scene;
}
