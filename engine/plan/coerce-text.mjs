import { fullSchema } from './schema.mjs';

const { definitions, properties } = fullSchema();

/** Shapes the writer often gives in another form with the same meaning, put into the schema's form: a code block's
 * text as one string, a sketch angle given by a point on each arm. */
const COLOR_NAMES = { red: 'pink', gray: 'grey', white: 'ink', black: 'ink', violet: 'purple', magenta: 'pink', cyan: 'blue', teal: 'green' };

function coerceShapes(board, fixes) {
  const deg = (at, p) => (Math.atan2(p[1] - at[1], p[0] - at[0]) * 180) / Math.PI;
  const pair = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
  const recolor = (o, path) => {
    if (Array.isArray(o)) return o.forEach((v) => recolor(v, path));
    if (!o || typeof o !== 'object') return;
    if (typeof o.color === 'string' && Object.hasOwn(COLOR_NAMES, o.color.toLowerCase())) {
      fixes.push(`${path}: colour "${o.color}" -> "${COLOR_NAMES[o.color.toLowerCase()]}"`);
      o.color = COLOR_NAMES[o.color.toLowerCase()];
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') recolor(v, path);
  };
  const visit = (blk, path) => {
    if (!blk || typeof blk !== 'object') return;
    if (blk.type !== 'code') recolor(blk, path);
    const codeKey = blk.type === 'code' && blk.lines === undefined
      && ['code', 'text'].find((k) => typeof blk[k] === 'string' || (Array.isArray(blk[k]) && blk[k].every((l) => typeof l === 'string')));
    if (codeKey) {
      blk.lines = Array.isArray(blk[codeKey]) ? blk[codeKey] : blk[codeKey].replace(/\n+$/, '').split('\n');
      delete blk[codeKey];
      fixes.push(`${path}: code given as "${codeKey}" put in "lines"`);
    }
    if (typeof blk.tex === 'string' && /\\text\{[^{}]*·/.test(blk.tex)) { // KaTeX has no "·" inside \text
      let tex = blk.tex, was;
      do { was = tex; tex = tex.replace(/\\text\{([^{}]*?)\s*·\s*([^{}]*)\}/, '\\text{$1}\\cdot\\text{$2}'); } while (tex !== was);
      blk.tex = tex;
      fixes.push(`${path}: "·" inside \\text written as \\cdot`);
    }
    if (typeof blk.tex === 'string' && /\\text\{[a-z]+\|/.test(blk.tex)) {
      const tex = blk.tex.replace(/\\text\{(blue|orange|green|purple|grey|yellow|pink)\|([^{}|]*)\}/g, '\\$1{\\text{$2}}');
      if (tex !== blk.tex) { blk.tex = tex; fixes.push(`${path}: {colour|...} inside TeX written as a colour macro`); }
    }
    if (blk.type === 'sketch' && Array.isArray(blk.shapes)) for (const s of blk.shapes) {
      if (['rect', 'segment', 'arrow', 'brace'].includes(s?.kind) && s.from === undefined && s.to === undefined
          && Array.isArray(s.points) && s.points.length === 2 && s.points.every(pair)) {
        [s.from, s.to] = s.points;
        delete s.points;
        fixes.push(`${path}: ${s.kind} "${s.id}" given by two points put as from and to`);
      }
      if (s?.kind === 'rect' && s.from === undefined && pair(s.at) && pair(s.to)) {
        s.from = s.at;
        delete s.at;
        fixes.push(`${path}: rect "${s.id}" given by at and to put as from and to`);
      }
      if (s?.kind !== 'angle' || s.start !== undefined || s.end !== undefined || !pair(s.at) || !pair(s.from) || !pair(s.to)) continue;
      let a = deg(s.at, s.from), b = deg(s.at, s.to);
      if ((((b - a) % 360) + 360) % 360 > 180) [a, b] = [b, a]; // the smaller angle between the two arms
      if (b < a) b += 360;
      s.start = Math.round(a * 10) / 10; s.end = Math.round(b * 10) / 10;
      delete s.from; delete s.to;
      fixes.push(`${path}: angle "${s.id}" given by its arms put as start and end`);
    }
    if (blk.type === 'sketch' && Array.isArray(blk.shapes) && pair(blk.x) && pair(blk.y)) {
      // A point drawn outside the window: the window grows to hold it.
      const pts = blk.shapes.flatMap((s) => [s?.at, s?.from, s?.to, ...(Array.isArray(s?.points) ? s.points : [])]).filter(pair);
      const was = JSON.stringify([blk.x, blk.y]);
      for (const [px, py] of pts) {
        blk.x = [Math.min(blk.x[0], Math.floor(px)), Math.max(blk.x[1], Math.ceil(px))];
        blk.y = [Math.min(blk.y[0], Math.floor(py)), Math.max(blk.y[1], Math.ceil(py))];
      }
      if (JSON.stringify([blk.x, blk.y]) !== was) fixes.push(`${path}: sketch window widened to hold every point`);
    }
    if (blk.type === 'figure' && Array.isArray(blk.items)) blk.items.forEach((it, i) => visit(it, `${path}.items[${i}]`));
  };
  if (Array.isArray(board?.beats)) board.beats.forEach((beat, k) => {
    if (Array.isArray(beat?.cues) && beat.cues.some((c) => c && typeof c === 'object' && c.target == null)) {
      beat.cues = beat.cues.filter((c) => !(c && typeof c === 'object' && c.target == null));
      fixes.push(`board.beats[${k}]: cue with no target dropped`);
    }
    if (Array.isArray(beat?.show)) beat.show.forEach((blk, i) => visit(blk, `board.beats[${k}].show[${i}]`));
  });
}

export function coerceBoardText(board) {
  const fixes = [];
  coerceShapes(board, fixes);
  function visit(value, schema, path) {
    if (!schema) return value;
    if (value && typeof value === 'object' && value.type === 'code') return value; // code is shown as written
    if (schema.anyOf && value && typeof value === 'object' &&
        typeof value.type === 'string' && Object.hasOwn(definitions, value.type)) {
      schema = definitions[value.type];
    }
    if (schema.type === 'string' && typeof value === 'number' && Number.isFinite(value)) {
      fixes.push(`${path}: converted number to string`);
      return Object.is(value, -0) ? '-0' : String(value);
    }
    if (typeof value === 'string' && /&nbsp;|\u00a0/.test(value)) {
      fixes.push(`${path}: non-breaking spaces made plain`);
      return value.replace(/&nbsp;|\u00a0/g, ' ');
    }
    if (Array.isArray(value) && schema.items) {
      value.forEach((item, i) => {
        value[i] = visit(item, Array.isArray(schema.items) ? schema.items[i] : schema.items, `${path}[${i}]`);
      });
    } else if (value && typeof value === 'object' && schema.properties) {
      for (const key of Object.keys(value)) if (Object.hasOwn(schema.properties, key)) {
        value[key] = visit(value[key], schema.properties[key], `${path}.${key}`);
      }
    }
    return value;
  }
  visit(board, properties.boards.items, 'board');
  return fixes;
}
