// Unified board canonicalization, cue recovery, and deterministic structural repair (single pipeline).
import { COLORS } from '../dsl.mjs';
import { SPOKEN_SYMBOL, STAGE_DIRECTION, VOICE_DIRECTION, mapSpoken, sayAloud, sayMarkup, speakFormulas, speakSymbols, spokenFormula, spokenSymbol } from '../shared/speech.mjs';
import { mathSpans, splitMath } from '../shared/text.mjs';
import { sameUnit } from '../shared/units.mjs';
import { COMPONENTS, evalExpr, exprNames, parseExpr } from './components.mjs';
import { SKIP_KEYS, addDerived, buildScope, matchNumber, numbersIn } from './numbers.mjs';
import { BLOCKS, CUES, QUANTITY_COLORS, effectiveStyle } from './schema.mjs';
import { COLUMN_LOAD, blockLoad, cueTargetIndex, isDerivedList, shownText, validateBoard } from './validate.mjs';

export { speakSymbols, spokenFormula };

const TEX_COLOURS = Object.keys(COLORS);
const BLOCK_TYPES = new Set([...Object.keys(BLOCKS), ...Object.keys(COMPONENTS)]);
const BOX_TITLES = { answer: 'Result', idea: 'Key idea', rule: 'In one line', warn: 'Watch out' };
const COLOR_ALIASES = { red: 'pink', gray: 'grey', white: 'ink', black: 'ink', violet: 'purple', magenta: 'pink', cyan: 'blue', teal: 'green' };
const CUE_ALIASES = {
  hl: 'highlight', foc: 'highlight', focus: 'highlight', pt: 'highlight', point: 'highlight',
  rev: 'reveal', sh: 'reveal', show: 'reveal',
  ans: 'answer',
  pk: 'pick',
  str: 'strike',
};
const BLOCK_SHORTHANDS = { text: ['text', 'text'], math: ['math', 'tex'], list: ['list', 'items'], code: ['code', 'lines'] };
const FIELD_NAMES = {
  el: ['element', 'elem', 'atom', 'symbol'],
  p: ['pos', 'position', 'xyz', 'coords'],
  color: ['colour'],
  rows: ['table', 'data', 'cells'],
  do: ['action', 'op', 'kind'],
  tex: ['latex', 'equation'],
  items: ['choices'],
  say: ['narration', 'script', 'speech'],
  show: ['blocks'],
  lines: ['code'],
};
const TEXT_KEYS = new Set(['say', 'title', 'text', 'tex', 'label', 'note', 'caption', 'x_label', 'y_label', 'unit', 'means', 'expr']);
const OPTION_CUES = new Set(['answer', 'pick', 'strike']);
const TEX_SYMBOL = /\\(?:times|div|cdot|pm|approx|to|rightarrow|Rightarrow|leftarrow|longrightarrow|rightleftharpoons|Delta|delta|leq|geq|neq|le|ge|ne|sim|propto|infty|circ|degree)(?![A-Za-z])/g;

const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const itemSlots = (b) => (Array.isArray(b.items) ? b.items.map((_, i) => [b.items, i]) : []);
const TEXT_FIELDS = {
  text: (b) => [[b, 'text']], heading: (b) => [[b, 'text']], note: (b) => [[b, 'text']], box: (b) => [[b, 'title'], [b, 'text']],
  list: itemSlots, options: itemSlots,
  table: (b) => (Array.isArray(b.rows) ? b.rows.flatMap((r) => (Array.isArray(r) ? r.map((_, i) => [r, i]) : [])) : []),
};

// ── Text, TeX, and inline calculation helpers ──────────────────────────────────────────────────

function closing(s, open) {
  for (let i = open, depth = 0; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

function eachString(x, fn, key) {
  if (typeof x === 'string' || typeof x === 'number') return fn(x, key);
  if (Array.isArray(x)) { x.forEach((y, i) => { const r = eachString(y, fn, key); if (r !== undefined) x[i] = r; }); return; }
  if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { if (SKIP_KEYS.has(k)) continue; const r = eachString(v, fn, k); if (r !== undefined) x[k] = r; }
}

export function chemInMaths(s) {
  return splitMath(s).map((part, i) => {
    if (i % 2) return part;
    let out = '', at = 0;
    for (let k = part.indexOf('\\ce{'); k >= 0; k = part.indexOf('\\ce{', at)) {
      const end = closing(part, k + 3);
      if (end < 0) break;
      out += `${part.slice(at, k)}$${part.slice(k, end)}$`;
      at = end;
    }
    return out + part.slice(at);
  }).join('');
}

export function texColours(tex) {
  let out = tex;
  for (let m; (m = /\{([a-z]+)(?:#[\w-]+)?\|/.exec(out)) && TEX_COLOURS.includes(m[1]);) {
    const end = closing(out, m.index);
    if (end < 0) break;
    out = `${out.slice(0, m.index)}\\${m[1]}{${out.slice(m.index + m[0].length, end - 1)}}${out.slice(end)}`;
  }
  return out;
}

export function boardTex(s) {
  let out = s.replace(/\\\((.+?)\\\)|\\\[(.+?)\\\]/g, (_, a, b) => `$${a ?? b}$`);
  const words = out.replace(/\\text\{[^}]*\}|\\[A-Za-z]+/g, ' ');
  if (!out.includes('$') && /\\[A-Za-z]+/.test(out) && /=|\\frac/.test(out) && !/\\ce\{|\{[a-z]+(?:#[\w-]+)?\|/.test(out) && !/[A-Za-z]{3,}\s+[A-Za-z]{3,}/.test(words)) return `$${out}$`;
  for (let i = 0; ;) {
    const re = /\\(blue|orange|green|purple|grey|yellow|pink)\{/g;
    re.lastIndex = i;
    const m = re.exec(out);
    if (!m) break;
    if ([...mathSpans(out)].some(({ start, end }) => m.index > start && m.index < end)) { i = m.index + m[0].length; continue; }
    const end = closing(out, m.index + m[0].length - 1);
    if (end < 0) break;
    out = `${out.slice(0, m.index)}{${m[1]}|${out.slice(m.index + m[0].length, end - 1)}}${out.slice(end)}`;
    i = m.index + m[1].length + 2;
  }
  return splitMath(out).map((part, i) => {
    if (i % 2) { const q = part.startsWith('$$') ? 2 : 1; return `${'$'.repeat(q)}${texColours(part.slice(q, -q))}${'$'.repeat(q)}`; }
    return part.replace(TEX_SYMBOL, (m) => `$${m}$`);
  }).join('');
}

function mathTex(tex) {
  let t = String(tex).trim();
  const dm = /^\$\$((?:\\[\s\S]|[^\\])*?)\$\$$/.exec(t) || /^\\\[([\s\S]*)\\\]$/.exec(t) || /^\\\(([\s\S]*)\\\)$/.exec(t);
  if (dm) t = dm[1].trim();
  else if (/^\$(?:\\[\s\S]|[^\\$])*\$$/.test(t)) t = t.slice(1, -1).trim();
  else {
    const wrapped = /^\$\s*(\\[A-Za-z]+(?:\\[\s\S]|[^\\$])*?)(?:\$\s+([A-Za-z]+(?:[ -][A-Za-z]+)*))?$/.exec(t);
    if (wrapped) t = wrapped[1].trim() + (wrapped[2] ? `\\ \\text{${wrapped[2]}}` : '');
  }
  return texColours(t);
}

function formatCalcValue(val, sf, { spoken = false, inMath = false } = {}) {
  const rounded = Number(val.toPrecision(sf));
  if (rounded === 0) return '0';
  const abs = Math.abs(rounded);
  if (abs >= 1e6 || abs < 1e-3) {
    const [manRaw, expRaw] = rounded.toExponential().split('e');
    const exp = Number(expRaw), neg = rounded < 0, man = neg ? manRaw.slice(1) : manRaw;
    if (spoken) return `${neg ? 'minus ' : ''}${man} times 10 to the ${exp < 0 ? `minus ${-exp}` : exp}`;
    return `${neg ? '-' : ''}${man}${inMath ? ` \\times 10^{${exp}}` : ` × 10^${exp}`}`;
  }
  return String(rounded);
}

const evalInto = (list, scope) => {
  for (const d of Array.isArray(list) ? list : []) {
    if (d?.name && typeof d.expr === 'string') try { const v = evalExpr(d.expr, scope); if (Number.isFinite(v)) scope[d.name] = v; } catch {}
  }
};

export function resolveInlineCalc(board, scope = {}) {
  const fixes = [];
  if (!board || typeof board !== 'object' || (board.derived !== undefined && !Array.isArray(board.derived))) return fixes;
  evalInto(board.derived, scope);
  const added = new Map();
  let nextIdx = 0;
  const ensureDerived = (expr, val) => {
    if (added.has(expr)) return added.get(expr);
    while (`_c${nextIdx}` in scope) nextIdx++;
    const name = `_c${nextIdx++}`;
    (board.derived ||= []).push({ name, expr });
    scope[name] = val; added.set(expr, name);
    return name;
  };
  const replaceCalc = (s, { timing = false, ...format }) => {
    if (typeof s !== 'string' || !s.includes('{{')) return s;
    return s.replace(/\{\{([^}:]+?)(?::(\d+))?\}\}/g, (full, rawExpr, sfStr) => {
      const expr = rawExpr.trim(), sf = sfStr >= 1 && sfStr <= 10 ? Number(sfStr) : 4; // ":0" (no decimals) is not a precision: the default
      if (!expr) return full;
      let val;
      try { val = evalExpr(expr, scope); if (!Number.isFinite(val)) return full; } catch { return full; }
      if (!timing) ensureDerived(expr, val);
      const out = formatCalcValue(val, sf, format);
      fixes.push(`{{${rawExpr}${sfStr !== undefined ? `:${sfStr}` : ''}}} -> ${out}`);
      return out;
    });
  };
  const resolveBlock = (blk) => {
    if (!blk || typeof blk !== 'object' || blk.type === 'code') return;
    if (blk.type === 'math' && typeof blk.tex === 'string') blk.tex = replaceCalc(blk.tex, { inMath: true });
    else if (blk.type === 'figure' && Array.isArray(blk.items)) blk.items.forEach(resolveBlock);
    else eachString(blk, (x) => (typeof x === 'string' && x.includes('{{') ? splitMath(x).map((p, i) => replaceCalc(p, { inMath: i % 2 === 1 })).join('') : undefined));
  };
  for (const beat of board.beats || []) {
    if (!beat || typeof beat !== 'object') continue;
    if (typeof beat.say === 'string' && beat.say.includes('{{')) beat.say = replaceCalc(beat.say, { spoken: true });
    for (const cue of Array.isArray(beat.cues) ? beat.cues : []) if (typeof cue?.at === 'string') cue.at = replaceCalc(cue.at, { spoken: true, timing: true });
    for (const blk of Array.isArray(beat.show) ? beat.show : []) { if (typeof blk?.at === 'string') blk.at = replaceCalc(blk.at, { spoken: true, timing: true }); resolveBlock(blk); }
  }
  return fixes;
}

// ── Schema coercion and single-pass board normalization ────────────────────────────────────────

const isPair = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
const angleDeg = (at, p) => (Math.atan2(p[1] - at[1], p[0] - at[0]) * 180) / Math.PI;

function expandCompact(plan, board) {
  const fixes = [];
  if (!isPlainObj(board)) return fixes;
  const applyAliases = (obj, map, path) => {
    for (const [want, aliases] of map) {
      if (obj[want] !== undefined) continue;
      for (const a of aliases) {
        if (obj[a] !== undefined) {
          obj[want] = obj[a]; delete obj[a];
          fixes.push(`${path}: "${a}" -> "${want}"`);
          break;
        }
      }
    }
  };
  const expandBlock = (blk, path) => {
    if (!isPlainObj(blk)) return blk;
    if (blk.type === undefined) {
      if (blk.options === true) {
        delete blk.options; blk.type = 'options';
        fixes.push(`${path}: options shorthand -> {"type":"options"}`);
      } else {
        const hits = Object.keys(BLOCK_SHORTHANDS).filter((k) => blk[k] !== undefined);
        if (hits.length === 1) {
          const sk = hits[0], [type, field] = BLOCK_SHORTHANDS[sk];
          blk.type = type;
          if (sk !== field) { blk[field] = blk[sk]; delete blk[sk]; }
          fixes.push(`${path}: shorthand "${sk}" -> "${type}"`);
        }
      }
    }
    if (blk.type === 'math') applyAliases(blk, [['tex', FIELD_NAMES.tex]], path);
    else if (blk.type === 'options' || blk.type === 'list') applyAliases(blk, [['items', FIELD_NAMES.items]], path);
    if (blk.type === 'options' && (blk.items === undefined || (Array.isArray(blk.items) && !blk.items.length))
      && Array.isArray(plan?.source?.options) && plan.source.options.length) {
      blk.items = [...plan.source.options];
      fixes.push(`${path}: options items populated from source`);
    }
    if (blk.type === 'box' && !blk.title && BOX_TITLES[blk.kind]) {
      blk.title = BOX_TITLES[blk.kind];
      fixes.push(`${path}: title "${blk.title}"`);
    }
    if (Array.isArray(blk.items) && blk.items.some(isPlainObj)) {
      blk.items.forEach((it, i) => expandBlock(it, `${path}.items[${i}]`));
    }
    if (Array.isArray(blk.rows)) {
      blk.rows.forEach((r, i) => {
        if (isPlainObj(r) && Array.isArray(r.items) && r.items.some(isPlainObj)) {
          r.items.forEach((it, j) => expandBlock(it, `${path}.rows[${i}].items[${j}]`));
        }
      });
    }
    return blk;
  };
  const expandCue = (c, path) => {
    if (Array.isArray(c) && c.length >= 2 && typeof c[0] === 'string') {
      const [rawVerb, target, at, hold] = c;
      const lower = rawVerb.toLowerCase();
      const verb = CUE_ALIASES[lower] || lower;
      const out = { do: verb, target };
      if (typeof at === 'string' && at) out.at = at;
      if (hold === true || hold === 'forever') out.hold = 'forever';
      else if (typeof hold === 'number' && Number.isFinite(hold) && hold > 0) out.hold = hold;
      fixes.push(`${path}: cue tuple -> "${verb}"`);
      return out;
    }
    if (isPlainObj(c) && typeof c.do === 'string') {
      const mapped = CUE_ALIASES[c.do.toLowerCase()];
      if (mapped && mapped !== c.do) { fixes.push(`${path}: "${c.do}" -> "${mapped}"`); c.do = mapped; }
    }
    return c;
  };
  const expandDerived = (obj, path) => {
    if (!isPlainObj(obj.derived) || !Object.keys(obj.derived).length) return;
    obj.derived = Object.entries(obj.derived).map(([name, spec]) => {
      if (Array.isArray(spec)) {
        const [expr, unit, means] = spec;
        return {
          name,
          expr: typeof expr === 'number' && Number.isFinite(expr) ? String(expr) : expr,
          ...(unit ? { unit } : {}),
          ...(means ? { means } : {}),
        };
      }
      return { name, expr: typeof spec === 'number' && Number.isFinite(spec) ? String(spec) : spec };
    });
    fixes.push(`${path}.derived: expanded flat map`);
  };
  expandDerived(board, 'board');
  if (isPlainObj(board.show) && Object.keys(board.show).length > 0) {
    board.show = [board.show];
    fixes.push('board.show: wrapped single object');
  }
  if (Array.isArray(board.beats)) {
    board.beats.forEach((beat, ki) => {
      if (!isPlainObj(beat)) return;
      const kpath = `board.beats[${ki}]`;
      applyAliases(beat, [['say', FIELD_NAMES.say], ['show', FIELD_NAMES.show]], kpath);
      expandDerived(beat, kpath);
      if (Array.isArray(beat.derived)) { // written one level too deep: it is the board's
        board.derived = [...(Array.isArray(board.derived) ? board.derived : []), ...beat.derived];
        delete beat.derived;
        fixes.push(`${kpath}.derived: moved to the board`);
      }
      if (isPlainObj(beat.show) && Object.keys(beat.show).length > 0) {
        beat.show = [beat.show];
        fixes.push(`${kpath}.show: wrapped single object`);
      }
      if (isPlainObj(beat.cues) && Object.keys(beat.cues).length > 0) {
        beat.cues = [beat.cues];
        fixes.push(`${kpath}.cues: wrapped single object`);
      }
      if (Array.isArray(beat.show)) beat.show.forEach((blk, si) => expandBlock(blk, `${kpath}.show[${si}]`));
      if (Array.isArray(beat.cues)) beat.cues = beat.cues.map((c, ci) => expandCue(c, `${kpath}.cues[${ci}]`));
    });
  }
  return fixes;
}

export function coerceBoardText(board) {
  const fixes = [];
  const recolor = (o, path) => {
    if (Array.isArray(o)) return o.forEach((v) => recolor(v, path));
    if (!o || typeof o !== 'object') return;
    if (typeof o.colour === 'string' && !o.color) { o.color = o.colour; delete o.colour; fixes.push(`${path}: "colour" -> "color"`); }
    if (typeof o.color === 'string' && Object.hasOwn(COLOR_ALIASES, o.color.toLowerCase())) {
      const next = COLOR_ALIASES[o.color.toLowerCase()];
      fixes.push(`${path}: colour "${o.color}" -> "${next}"`);
      o.color = next;
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') recolor(v, path);
  };
  const visitBlock = (blk, path) => {
    if (!blk || typeof blk !== 'object') return;
    if (blk.type !== 'code') recolor(blk, path);
    const codeKey = blk.type === 'code' && blk.lines === undefined
      && ['code', 'text'].find((k) => typeof blk[k] === 'string' || (Array.isArray(blk[k]) && blk[k].every((l) => typeof l === 'string')));
    if (codeKey) {
      blk.lines = Array.isArray(blk[codeKey]) ? blk[codeKey] : blk[codeKey].replace(/\n+$/, '').split('\n');
      delete blk[codeKey];
      fixes.push(`${path}: code "${codeKey}" -> "lines"`);
    }
    if (typeof blk.tex === 'string' && /\\text\{[^{}]*·/.test(blk.tex)) {
      let tex = blk.tex, was;
      do { was = tex; tex = tex.replace(/\\text\{([^{}]*?)\s*·\s*([^{}]*)\}/, '\\text{$1}\\cdot\\text{$2}'); } while (tex !== was);
      blk.tex = tex;
      fixes.push(`${path}: "·" inside \\text -> \\cdot`);
    }
    if (typeof blk.tex === 'string' && /\\text\{[a-z]+\|/.test(blk.tex)) {
      const tex = blk.tex.replace(/\\text\{(blue|orange|green|purple|grey|yellow|pink)\|([^{}|]*)\}/g, '\\$1{\\text{$2}}');
      if (tex !== blk.tex) { blk.tex = tex; fixes.push(`${path}: {colour|...} inside TeX -> colour macro`); }
    }
    if (blk.type === 'sketch' && Array.isArray(blk.shapes)) {
      for (const s of blk.shapes) {
        if (['rect', 'segment', 'arrow', 'brace'].includes(s?.kind) && s.from === undefined && s.to === undefined && Array.isArray(s.points) && s.points.length === 2 && s.points.every(isPair)) {
          [s.from, s.to] = s.points; delete s.points;
          fixes.push(`${path}: ${s.kind} "${s.id}" points -> from/to`);
        }
        if (s?.kind === 'rect' && s.from === undefined && isPair(s.at) && isPair(s.to)) {
          s.from = s.at; delete s.at;
          fixes.push(`${path}: rect "${s.id}" at/to -> from/to`);
        }
        if (s?.kind === 'angle' && s.start === undefined && s.end === undefined && isPair(s.at) && isPair(s.from) && isPair(s.to)) {
          let a = angleDeg(s.at, s.from), b = angleDeg(s.at, s.to);
          if ((((b - a) % 360) + 360) % 360 > 180) [a, b] = [b, a];
          if (b < a) b += 360;
          s.start = Math.round(a * 10) / 10; s.end = Math.round(b * 10) / 10;
          delete s.from; delete s.to;
          fixes.push(`${path}: angle "${s.id}" arms -> start/end`);
        }
      }
      if (isPair(blk.x) && isPair(blk.y)) {
        const pts = blk.shapes.flatMap((s) => [s?.at, s?.from, s?.to, ...(Array.isArray(s?.points) ? s.points : [])]).filter(isPair);
        let widened = false;
        for (const [px, py] of pts) {
          const x0 = Math.min(blk.x[0], Math.floor(px)), x1 = Math.max(blk.x[1], Math.ceil(px));
          const y0 = Math.min(blk.y[0], Math.floor(py)), y1 = Math.max(blk.y[1], Math.ceil(py));
          if (x0 !== blk.x[0] || x1 !== blk.x[1] || y0 !== blk.y[0] || y1 !== blk.y[1]) {
            blk.x = [x0, x1]; blk.y = [y0, y1]; widened = true;
          }
        }
        if (widened) fixes.push(`${path}: sketch window widened`);
      }
    }
    if (blk.type === 'figure' && Array.isArray(blk.items)) blk.items.forEach((it, i) => visitBlock(it, `${path}.items[${i}]`));
  };
  if (Array.isArray(board?.beats)) board.beats.forEach((beat, k) => {
    if (Array.isArray(beat?.cues) && beat.cues.some((c) => c && typeof c === 'object' && c.target == null)) {
      beat.cues = beat.cues.filter((c) => !(c && typeof c === 'object' && c.target == null));
      fixes.push(`board.beats[${k}]: cue with no target dropped`);
    }
    if (Array.isArray(beat?.show)) beat.show.forEach((blk, i) => visitBlock(blk, `board.beats[${k}].show[${i}]`));
  });
  const coerceWalk = (value, key, path, parentType) => {
    if (value && typeof value === 'object' && value.type === 'code') return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      const asText = TEXT_KEYS.has(key)
        || (key === 'items' && (parentType === 'list' || parentType === 'options'))
        || (key === 'rows' && parentType === 'table');
      if (asText) {
        fixes.push(`${path}: converted number to string`);
        return Object.is(value, -0) ? '-0' : String(value);
      }
      return value;
    }
    if (typeof value === 'string' && /&nbsp;|\u00a0/.test(value)) {
      fixes.push(`${path}: non-breaking spaces made plain`);
      return value.replace(/&nbsp;|\u00a0/g, ' ');
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = coerceWalk(value[i], key, `${path}[${i}]`, parentType);
    } else if (value && typeof value === 'object') {
      const nextType = typeof value.type === 'string' ? value.type : parentType;
      for (const k of Object.keys(value)) value[k] = coerceWalk(value[k], k, `${path}.${k}`, nextType);
    }
    return value;
  };
  coerceWalk(board, '', 'board', '');
  return fixes;
}

export function normalize(plan, { preserve = false } = {}) {
  const fixes = [], scope = {}, textFacts = new Set();
  for (const [name, f] of Object.entries(plan.facts || {})) {
    if (typeof f?.value === 'number' && Number.isFinite(f.value)) scope[name] = f.value;
    else if (typeof f?.value === 'string') textFacts.add(name);
  }
  for (const [name, v] of Object.entries(plan.computed || {})) if (typeof v === 'number' && Number.isFinite(v) && !(name in scope)) scope[name] = v;
  const cleanDerived = (list, prefix) => {
    if (!Array.isArray(list)) return list;
    const kept = [];
    for (const [di, d] of list.entries()) {
      if (!d || typeof d !== 'object') { kept.push(d); continue; }
      if (typeof d.expr === 'string' && /:\s*\d+\s*$/.test(d.expr)) {
        const cleaned = d.expr.replace(/:\s*\d+\s*$/, '').trim();
        fixes.push(`${prefix}.derived[${di}] (${d.name || '?'}): precision suffix stripped ("${d.expr}" -> "${cleaned}")`);
        d.expr = cleaned;
      }
      if (!preserve && typeof d.expr === 'string' && textFacts.size) {
        let names = [];
        try { names = exprNames(d.expr); } catch {}
        const refsText = names.filter((n) => textFacts.has(n));
        if (refsText.length) { fixes.push(`${prefix}.derived[${di}] (${d.name || '?'}): dropped non-numeric fact reference (${refsText.join(', ')})`); continue; }
      }
      kept.push(d);
    }
    return kept;
  };
  if (Array.isArray(plan.derived)) plan.derived = cleanDerived(plan.derived, 'plan');
  evalInto(plan.derived, scope);
  for (const [bi, b] of (plan.boards || []).entries()) {
    if (Array.isArray(b.derived)) { b.derived = cleanDerived(b.derived, `boards[${bi}]`); evalInto(b.derived, scope); }
    for (const cf of resolveInlineCalc(b, scope)) fixes.push(`boards[${bi}] inline calc: ${cf}`);
    if (Array.isArray(b.beats) && b.beats.length > 1 && b.beats.some((x) => typeof x?.say === 'string' && x.say.trim())) {
      const kept = [], carryShow = [], carryCues = [];
      for (const [ki, beat] of b.beats.entries()) {
        if (beat && typeof beat === 'object' && typeof beat.type === 'string' && BLOCK_TYPES.has(beat.type) && !('say' in beat)) {
          (kept.length ? (kept.at(-1).show ||= []) : carryShow).push(beat);
          fixes.push(`boards[${bi}].beats[${ki}]: hoisted stray "${beat.type}" block into beat show[]`);
          continue;
        }
        if (beat && typeof beat === 'object' && typeof beat.say === 'string' && !beat.say.trim()) {
          if (Array.isArray(beat.show) && beat.show.length) (kept.length ? (kept.at(-1).show ||= []) : carryShow).push(...beat.show);
          if (Array.isArray(beat.cues) && beat.cues.length) (kept.length ? (kept.at(-1).cues ||= []) : carryCues).push(...beat.cues);
          fixes.push(`boards[${bi}].beats[${ki}]: folded empty-narration beat`);
          continue;
        }
        if (carryShow.length) beat.show = [...carryShow.splice(0), ...(beat.show || [])];
        if (carryCues.length) beat.cues = [...carryCues.splice(0), ...(beat.cues || [])];
        kept.push(beat);
      }
      if (kept.length !== b.beats.length) b.beats = kept;
    }
    for (const [ki, beat] of (b.beats || []).entries()) {
      for (const [ci, cue] of (beat?.cues || []).entries()) {
        if (cue && typeof cue === 'object' && !cue.do) {
          const alias = typeof cue.action === 'string' ? 'action' : typeof cue.op === 'string' ? 'op' : null;
          if (alias) { cue.do = cue[alias]; delete cue[alias]; fixes.push(`boards[${bi}].beats[${ki}].cues[${ci}]: "${alias}" -> "do"`); }
          else if (typeof cue.target === 'string' && cue.target.trim()) { cue.do = 'highlight'; fixes.push(`boards[${bi}].beats[${ki}].cues[${ci}]: missing "do" defaulted to "highlight"`); }
        }
      }
      if (typeof beat.say !== 'string') continue;
      const before = beat.say, said = sayMarkup(before.replace(STAGE_DIRECTION, '').replace(VOICE_DIRECTION, '').trimStart());
      const formulas = speakFormulas(said);
      const say = mapSpoken(formulas.say, (p) => p.replace(SPOKEN_SYMBOL, spokenSymbol)).replace(/ {2,}/g, ' ');
      if (say !== before && say.trim()) {
        beat.say = say;
        fixes.push(`boards[${bi}].beats[${ki}] say: "${before.slice(0, 40)}" -> "${say.slice(0, 40)}"`);
      }
      for (const [si, blk] of (beat.show || []).entries()) {
        const path = `boards[${bi}].beats[${ki}].show[${si}] (${blk?.type})`;
        if (blk?.type === 'box' && !blk.title && BOX_TITLES[blk.kind]) { blk.title = BOX_TITLES[blk.kind]; fixes.push(`${path}: title "${blk.title}"`); }
        if (blk?.type === 'math' && typeof blk.tex === 'string') {
          const tex = mathTex(blk.tex);
          if (tex !== blk.tex) { blk.tex = tex; fixes.push(`${path}: math block TeX/colour cleaned`); }
        } else if (blk && TEXT_FIELDS[blk.type]) {
          for (const [owner, key] of TEXT_FIELDS[blk.type](blk)) {
            const text = typeof owner[key] === 'string' ? chemInMaths(boardTex(owner[key])) : owner[key];
            if (text !== owner[key]) { owner[key] = text; fixes.push(`${path}: maths markup put in $...$`); }
          }
        }
      }
    }
  }
  if (plan.boards) {
    plan.colors ||= {};
    const used = new Map();
    const scanColors = (x, key) => {
      if (typeof x === 'string') {
        if (key === 'color') { if (!used.has(x)) used.set(x, x); return; }
        for (const m of x.matchAll(/\{([a-z]+)(?:#[\w-]+)?\|([^}]*)\}/g)) if (!used.has(m[1])) used.set(m[1], m[2]);
        for (const m of x.matchAll(/\\(blue|orange|green|purple|grey)\{/g)) if (!used.has(m[1])) used.set(m[1], m[1]);
      } else if (Array.isArray(x)) for (const v of x) scanColors(v, key);
      else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) scanColors(v, k);
    };
    scanColors(plan.boards);
    for (const [c, phrase] of used) {
      if (!QUANTITY_COLORS.includes(c) || plan.colors[c]) continue;
      plan.colors[c] = phrase.replace(/[$*=]/g, '').trim().slice(0, 60) || c;
      fixes.push(`colors.${c}: declared as "${plan.colors[c]}"`);
    }
  }
  return fixes;
}

// ── Path & schema field helpers ────────────────────────────────────────────────────────────────

export function objectAt(root, path) {
  let o = root;
  for (const m of path.replace(/ \([^)]*\)/g, '').matchAll(/([A-Za-z_]\w*)|\[(\d+)\]/g)) {
    if (o == null || typeof o !== 'object') return undefined;
    o = o[m[1] ?? Number(m[2])];
  }
  return o;
}

export function renameFields(root, report) {
  const at = new Map();
  for (const e of report.errors || []) {
    let missingField = null, unknownField = null;
    if (e.code === 'MISSING_FIELD') missingField = e.field;
    else if (e.code === 'UNKNOWN_FIELD') unknownField = e.field;
    else if (!e.code && e.message) {
      const m = /is missing the required field "([^"]+)"|has an unknown field "([^"]+)"/.exec(e.message);
      if (m) { missingField = m[1] || null; unknownField = m[2] || null; }
    }
    if (!missingField && !unknownField) continue;
    const slot = at.get(e.path) || at.set(e.path, { missing: [], unknown: [] }).get(e.path);
    (missingField ? slot.missing : slot.unknown).push(missingField || unknownField);
  }
  const fixes = [];
  for (const [path, { missing, unknown }] of at) {
    const obj = objectAt(root, path);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    for (const want of missing) {
      const names = unknown.filter((u) => (FIELD_NAMES[want] || []).includes(u.toLowerCase()) || u.toLowerCase().startsWith(want.toLowerCase()));
      if (names.length !== 1 || !(names[0] in obj) || want in obj) continue;
      obj[want] = obj[names[0]]; delete obj[names[0]];
      unknown.splice(unknown.indexOf(names[0]), 1);
      fixes.push(`${path}: "${names[0]}" -> "${want}"`);
    }
  }
  return fixes;
}

// ── Unified phrase matching & cue recovery ─────────────────────────────────────────────────────

const normKey = (s) => s.toLowerCase().replace(/[-_\s]+/g, '');
const onlyDigits = (s) => s.replace(/\D/g, '');
const wordTokens = (s) => [...s.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];

function oneTypo(a, b) {
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1 || onlyDigits(a) !== onlyDigits(b)) return false;
  if (a.length > b.length) [a, b] = [b, a];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function findPhrase(at, say, { unique = false } = {}) {
  const want = wordTokens(at).map(([w]) => w.toLowerCase());
  if (!want.length) return null;
  const visible = [], spoken = [];
  let offset = 0;
  for (const part of say.split(/(\[\[[^\]]*\]\])/)) {
    const pair = /^\[\[([^|\]]*)\|([^\]]*)\]\]$/.exec(part);
    const display = pair ? pair[1] : part;
    for (const [seq, src] of [[visible, display], [spoken, pair ? pair[2] : part]]) {
      for (const tok of wordTokens(src)) {
        const start = offset + (pair ? 0 : tok.index);
        seq.push({ word: tok[0].toLowerCase(), start, end: pair ? offset + display.length : start + tok[0].length });
      }
    }
    offset += display.length;
  }
  const shown = shownText(say), lower = shown.toLowerCase();
  if (!unique) {
    for (const seq of [visible, spoken]) {
      for (let i = 0; i + want.length <= seq.length; i++) {
        if (want.every((w, j) => seq[i + j].word === w)) return shown.slice(seq[i].start, seq[i + want.length - 1].end);
      }
    }
    return null;
  }
  const matches = new Map(), byKey = new Map();
  let longest = 0;
  for (const seq of [visible, spoken]) {
    for (let i = 0; i < seq.length; i++) {
      for (let j = 0; j < want.length; j++) {
        let len = 0;
        while (len + j < want.length && seq[i + len]?.word === want[j + len]) len++;
        if (len < 2 && len !== want.length) continue;
        const { start } = seq[i], { end } = seq[i + len - 1];
        if (start === end) continue;
        const span = `${start}:${end}`, k = want.slice(j, j + len).join(' ');
        (byKey.get(k) || byKey.set(k, new Set()).get(k)).add(span);
        if (len < longest) continue;
        const phrase = shown.slice(start, end), needle = phrase.toLowerCase();
        const first = lower.indexOf(needle);
        if (first < 0 || lower.indexOf(needle, first + 1) >= 0) continue;
        if (len > longest) { matches.clear(); longest = len; }
        (matches.get(span) || matches.set(span, { phrase, keys: new Set() }).get(span)).keys.add(k);
      }
    }
  }
  if (matches.size !== 1) return null;
  const [{ phrase, keys }] = matches.values();
  return [...keys].every((k) => byKey.get(k).size === 1) ? phrase : null;
}

function validCueTarget(info, part, action) {
  if (!info) return false;
  if (OPTION_CUES.has(action)) return info.kind === 'options' && info.letters.includes(part);
  if (action === 'reveal') return info.kind === 'component' && info.parts.includes(part);
  return part === undefined ? true : (info.parts ?? info.letters ?? []).includes(part);
}

function recoverTarget(ids, target, action, { looseOption = false } = {}) {
  const raw = target.trim();
  const [head, part, ...extra] = raw.split('.').map((s) => s.trim());
  const exact = ids.get(head);
  if (exact?.kind === 'broken') return target;
  if (!extra.length && target === [head, part].filter((s) => s !== undefined).join('.') && validCueTarget(exact, part, action)) return target;
  const option = OPTION_CUES.has(action);
  const candidates = new Set();
  const match = (id, info, suffix) => {
    if (info.kind === 'broken') return;
    if ((option || info.kind === 'options') && suffix !== undefined && !/^[a-h]$/i.test(suffix)) {
      if (!option) candidates.add(id);
      return;
    }
    if (suffix !== undefined) {
      const norm = normKey(suffix);
      if (norm) for (const p of info.parts ?? info.letters ?? []) {
        if (normKey(p) === norm && validCueTarget(info, p, action)) candidates.add(`${id}.${p}`);
      }
    }
    if (!candidates.size && validCueTarget(info, undefined, action)) candidates.add(id);
  };
  if (exact) { match(head, exact, extra.length ? undefined : part); return candidates.size === 1 ? [...candidates][0] : null; }
  if (!raw || extra.length || (option && !/^[a-h]$/i.test(part ?? ''))) return null;
  const preferred = [...ids].filter(([id]) => normKey(id) === normKey(head));
  const aliases = preferred.length ? preferred : [...ids].filter(([id]) => oneTypo(normKey(id), normKey(head)));
  if (aliases.length === 1) { match(...aliases[0], part); return candidates.size === 1 ? [...candidates][0] : null; }
  if (looseOption && option && /^[A-H]$/.test(part || '')) {
    const opts = [...ids].filter(([, info]) => info.kind === 'options' && info.letters.includes(part));
    if (opts.length === 1) return `${opts[0][0]}.${part}`;
  }
  if (aliases.length || part !== undefined) return null;
  for (const [id, info] of ids) if (info.kind === 'component' && info.parts.includes(head)) candidates.add(`${id}.${head}`);
  return candidates.size === 1 ? [...candidates][0] : null;
}

export function recoverBoardCues(board, bi, { invalidTargetsOnly = false, uniqueTiming = true, preserve = false } = {}) {
  const changes = [];
  if (!Array.isArray(board?.beats) || !board.beats.some((beat) => Array.isArray(beat?.cues) && beat.cues.length)) return changes;
  const ids = invalidTargetsOnly ? null : cueTargetIndex(board);
  for (const [ki, beat] of board.beats.entries()) {
    if (typeof beat?.say !== 'string' || !Array.isArray(beat.cues)) continue;
    const shown = shownText(beat.say), removed = new Set();
    for (const [ci, cue] of beat.cues.entries()) {
      if (!cue || !Object.hasOwn(CUES, cue.do) || (invalidTargetsOnly && typeof cue.target === 'string')) continue;
      const path = `boards[${bi}].beats[${ki}].cues[${ci}] (${cue.do} ${cue.target ?? ''})`;
      const record = (action, from, to) => changes.push({ action, path, from, ...(to !== undefined && { to }) });
      if (!invalidTargetsOnly && !preserve && cue.do === 'reveal' && typeof cue.target === 'string' && !cue.target.includes('.') && ['block', 'phrase'].includes(ids.get(cue.target)?.kind)) {
        cue.do = 'highlight'; record('retargeted', 'reveal', 'highlight');
      }
      const target = typeof cue.target === 'string' ? recoverTarget(ids, cue.target, cue.do, { looseOption: !uniqueTiming }) : null;
      if (target === null) {
        if (preserve || (board.role === 'answer' && cue.do === 'answer')) continue;
        record('removed', cue.target); removed.add(ci);
        continue;
      }
      if (target !== cue.target) { record('retargeted', cue.target, target); cue.target = target; }
      if (typeof cue.at === 'string' && cue.at && !shown.toLowerCase().includes(cue.at.toLowerCase())) {
        const at = findPhrase(cue.at, beat.say, { unique: uniqueTiming });
        if (at) { record('retimed', cue.at, at); cue.at = at; }
        else if (!preserve) { record('cleared', cue.at); delete cue.at; }
      }
    }
    if (removed.size) beat.cues = beat.cues.filter((_, i) => !removed.has(i));
  }
  return changes;
}

// ── Structural board fixes & verified answer checks ────────────────────────────────────────────

function cleanArithmeticLHS(raw) {
  let s = (raw.split(/\\Rightarrow|\\rightarrow|\\to|=>|->|;|,|\\quad|\\qquad|:/).pop() || '')
    .replace(/\$/g, ' ').replace(/(\d)(?:\\[,;:! ]|\{,\})\s*(?=\d{3}(?!\d))/g, '$1')
    .replace(/\{[a-z]+(?:#[\w-]+)?\|([^{}]*)\}/g, '$1');
  for (let i = 0; i < 3; i++) s = s.replace(/\\(?:blue|orange|green|purple|grey|yellow|pink|mathrm|mathbf)\{([^{}]*)\}/g, '$1').replace(/\\(?:text|cancel)\{([^}\d]*)\}/g, ' ');
  s = s.replace(/\\(?:left|right)([()[\]|.])/g, '$1');
  for (let m; (m = /\\(?:frac|tfrac|dfrac)\{/.exec(s));) {
    const end1 = closing(s, m.index + m[0].length - 1);
    if (end1 < 0) break;
    const rest = s.slice(end1).match(/^\s*\{/);
    if (!rest) break;
    const open2 = end1 + rest[0].length - 1, end2 = closing(s, open2);
    if (end2 < 0) break;
    s = `${s.slice(0, m.index)}((${s.slice(m.index + m[0].length, end1 - 1)})/(${s.slice(open2 + 1, end2 - 1)}))${s.slice(end2)}`;
  }
  return s.replace(/\\(?:times|cdot)(?![A-Za-z])|[×·]/g, '*').replace(/\\div(?![A-Za-z])|÷/g, '/').replace(/−/g, '-').replace(/\\ /g, ' ').trim();
}

function verifyEquationLHS(board, eNumber, nonOptionValues, scope) {
  const strings = [];
  for (const beat of Array.isArray(board?.beats) ? board.beats : []) for (const blk of Array.isArray(beat?.show) ? beat.show : []) {
    eachString(blk, (x) => { if (typeof x === 'string' && x.includes('=')) strings.push(x); });
  }
  for (const str of strings) {
    const parts = str.split(/(?<![!<>=])=(?!=)/);
    for (let j = 1; j < parts.length; j++) {
      if (!numbersIn(parts[j]).includes(eNumber)) continue;
      const expr = cleanArithmeticLHS(parts[j - 1]);
      if (!expr || !/[+\-*/^]/.test(expr)) continue;
      let val;
      try {
        parseExpr(expr);
        if (exprNames(expr).some((n) => !(n in scope)) || !numbersIn(expr).every((lit) => matchNumber(lit, nonOptionValues).ok)) continue;
        val = evalExpr(expr, scope);
      } catch { continue; }
      if (Number.isFinite(val) && matchNumber(eNumber, [{ value: val }]).ok) return { expr, value: val };
    }
  }
  return null;
}

function answerCue(board, letter, options) {
  if (!Array.isArray(board.beats) || !board.beats.length || board.beats.some((beat) =>
    !beat || typeof beat.say !== 'string' || (beat.show !== undefined && !Array.isArray(beat.show))
    || (beat.cues !== undefined && !Array.isArray(beat.cues)) || beat.cues?.some((c) => c?.do === 'answer' && typeof c.target !== 'string'))) return null;
  const cues = board.beats.flatMap((k) => (k.cues || []).filter((c) => c?.do === 'answer'));
  const named = (L) => board.beats.findIndex((k) => typeof k.say === 'string' && new RegExp(`\\b(?:option|answer is|answer|choice)\\s+${L}\\b`, 'i').test(shownText(k.say)));
  const blocks = board.beats.flatMap((k, ki) => (k.show || []).filter((b) => b?.type === 'options' && b.id).map((b) => [ki, b]));
  if (blocks.length > 1) return null;
  const wrong = cues.map((c) => c.target?.split('.')[1]).find((L) => L && L !== letter);
  if (wrong && named(wrong) >= 0) return null;
  let id = blocks[0]?.[1].id, ki = blocks[0]?.[0];
  if (!id) {
    if (!options?.length) return null;
    const taken = cueTargetIndex(board);
    id = ['o', 'opts', 'options'].find((x) => !taken.has(x)); ki = 0;
    (board.beats[0].show ||= []).push({ type: 'options', id, items: [...options] });
  }
  for (const k of board.beats) if (k.cues) k.cues = k.cues.filter((c) => c?.do !== 'answer');
  const k = named(letter) >= 0 ? named(letter) : ki;
  const at = shownText(board.beats[k].say || '').match(new RegExp(`\\b(?:option|choice)\\s+${letter}\\b`, 'i'))?.[0];
  (board.beats[k].cues ||= []).push({ do: 'answer', target: `${id}.${letter}`, ...(at && { at }) });
  return `${wrong ? `answer cue picked ${wrong}; ` : ''}answer cue on ${id}.${letter}${blocks.length ? '' : ' (options shown)'}`;
}

// A figure is 2–3 catalogue drawings side by side. Writers fill it with anything: writing (moved out beside it), sketch
// shapes typed as blocks (gathered into one sketch), `{"type":"component","component":"incline"}` (read as the incline).
const SHAPE_KINDS = new Set(['point', 'segment', 'arrow', 'circle', 'arc', 'angle', 'rect', 'polygon', 'curve', 'brace', 'label']);
const pairsOf = (s) => [s.at, s.from, s.to, ...(Array.isArray(s.points) ? s.points : [])].filter(isPair);

export function salvageFigure(fig) {
  if (fig?.type !== 'figure' || !Array.isArray(fig.items)) return null;
  const drawings = [], beside = [], shapes = [];
  for (const raw of fig.items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const it = { ...raw };
    const alias = it.type === 'component' && [it.component, it.kind, it.name].find((t) => typeof t === 'string' && COMPONENTS[t]);
    if (alias) { it.type = alias; for (const k of ['component', 'name']) delete it[k]; if (it.kind === alias) delete it.kind; }
    delete it.side;
    if (typeof it.at === 'string') delete it.at;
    if (COMPONENTS[it.type]) drawings.push(it);
    else if (SHAPE_KINDS.has(it.type) || SHAPE_KINDS.has(it.kind)) {
      const { type, ...shape } = it;
      shapes.push({ ...shape, id: String(shape.id || `${shape.kind || type}${shapes.length + 1}`), kind: SHAPE_KINDS.has(it.kind) ? it.kind : type });
    } else if (BLOCKS[it.type] && it.type !== 'figure') beside.push(it);
  }
  if (shapes.length) {
    const pts = shapes.flatMap(pairsOf), xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    const span = (v) => (v.length ? [Math.floor(Math.min(...v)) - 1, Math.ceil(Math.max(...v)) + 1] : [0, 10]);
    drawings.push({ type: 'sketch', id: `${fig.id || 'fig'}_sketch`, x: span(xs), y: span(ys), shapes: shapes.slice(0, 24) });
  }
  const placed = (b) => ({ ...b, ...(fig.side && { side: fig.side }) });
  if (!drawings.length) return beside.map(placed);
  const drawing = drawings.length === 1 ? { ...drawings[0], ...(fig.at && { at: fig.at }) } : { type: 'figure', ...(fig.id && { id: fig.id }), items: drawings.slice(0, 3), ...(fig.at && { at: fig.at }) };
  return [placed(drawing), ...beside.map(placed)];
}

export function fixBoard(plan, bi, report, { values = [], verified = null, options = plan.source?.options || [], scope = null, preserve = false, streaming = false, acceptedBoards, cueRecovery = false } = {}) {
  const board = plan.boards[bi], fixes = [];
  if (!board || typeof board !== 'object') return fixes;
  const beats = Array.isArray(board.beats) ? board.beats : [];
  for (const [ki, beat] of beats.entries()) {
    if (!Array.isArray(beat?.show)) continue;
    for (let si = beat.show.length - 1; si >= 0; si--) {
      const fig = beat.show[si], path = `boards[${bi}].beats[${ki}].show[${si}] (figure)`;
      const broken = report.errors.some((e) => e.path === path || e.path.startsWith(`${path}.items`));
      if (fig?.type === 'figure' && broken) {
        const salvaged = salvageFigure(fig);
        if (salvaged && JSON.stringify(salvaged) !== JSON.stringify([fig])) { beat.show.splice(si, 1, ...salvaged); fixes.push(`${path}: figure salvaged into ${salvaged.map((b) => b.type).join(' + ') || 'nothing'}`); continue; }
      }
      if (fig?.type !== 'figure' || !Array.isArray(fig.items) || !fig.items.length
        || Object.keys(fig).some((k) => !['type', 'id', 'side', 'at', 'items'].includes(k))
        || !report.errors.some((e) => e.path === path || e.path.startsWith(`${path}.`))) continue;
      const { items, id, side, at } = fig;
      if ((at !== undefined && typeof at !== 'string') || !items.every((it) => it && !Array.isArray(it) && !it.side && !it.at)) continue;
      if (items.length === 1 && (Object.hasOwn(COMPONENTS, items[0].type) || (Object.hasOwn(BLOCKS, items[0].type) && items[0].type !== 'figure'))) {
        if (id && items[0].id && id !== items[0].id) continue;
      } else if (!(items.length > 1 && !id && items.every((it) => Object.hasOwn(BLOCKS, it.type) && it.type !== 'figure'))) continue;
      beat.show.splice(si, 1, ...items.map((it) => ({ ...(id && { id }), ...it, ...(side && { side }), ...(at && { at }) })));
      fixes.push(`${path}: unwrapped figure`);
    }
  }
  if (fixes.length) return fixes;
  const evalScope = scope ? { ...scope } : buildScope(plan, bi + 1).scope;
  const localValues = [...values], nonOptionValues = localValues.filter((v) => !v.option);
  const fix = (path, what) => fixes.push(`${path}: ${what}`);
  const beatOf = (path) => { const m = /^boards\[\d+\]\.beats\[(\d+)\]/.exec(path); return m ? board.beats[Number(m[1])] : null; };
  const ids = cueTargetIndex(board), reserved = new Set(ids.keys());
  for (const beat of beats) {
    for (const block of Array.isArray(beat?.show) ? beat.show : []) if (block?.id) reserved.add(block.id);
    for (const cue of Array.isArray(beat?.cues) ? beat.cues : []) if (typeof cue?.target === 'string') reserved.add(cue.target.split('.')[0]);
  }
  let movedDerived = false;

  for (const e of report.errors) {
    const { path, code } = e;
    if (code === 'UNKNOWN_FIELD' && e.field === 'derived' && /^boards\[\d+\]\.beats\[\d+\]$/.test(path)) {
      const beat = beatOf(path), entries = beat?.derived;
      if (!isDerivedList(entries) || (board.derived !== undefined && !isDerivedList(board.derived))) continue;
      const ds = { ...evalScope }, fresh = [], seen = new Set();
      let conflict = false;
      for (const entry of entries) {
        if (seen.has(entry.name)) { conflict = true; break; }
        seen.add(entry.name);
        if (Object.hasOwn(ds, entry.name)) {
          let v;
          try { v = evalExpr(entry.expr, ds); } catch { conflict = true; break; }
          if (!Number.isFinite(v) || Math.abs(v - ds[entry.name]) > 1e-6 * Math.max(1, Math.abs(ds[entry.name]))) { conflict = true; break; }
          continue;
        }
        if (addDerived([entry], ds, [], () => path).length) { conflict = true; break; }
        fresh.push(entry);
      }
      if (conflict) continue;
      if (fresh.length) (board.derived ||= []).push(...fresh);
      Object.assign(evalScope, ds); delete beat.derived; movedDerived ||= fresh.length > 0;
      fix(path, fresh.length ? 'moved derived entries to board' : 'dropped duplicate beat derived entries');
    } else if (code === 'MISSING_ID' || (code === 'MISSING_FIELD' && e.field === 'id' && /\.show\[\d+\].*\.items\[\d+\]$/.test(path))) {
      const block = objectAt(plan, path);
      if (!COMPONENTS[block?.type] || block.id !== undefined) continue;
      let n = 1; while (reserved.has(`${block.type}${n}`)) n++;
      block.id = `${block.type}${n}`; reserved.add(block.id);
      fix(path, `assigned id "${block.id}"`);
    } else if (code === 'COLUMN_FULL') {
      const moved = balanceColumns(board, bi);
      if (!moved.length) continue;
      fixes.push(...moved);
    } else if (code === 'AT_NOT_IN_SAY' && !/\.cues\[\d+\]/.test(path)) {
      const o = objectAt(plan, path), beat = beatOf(path);
      if (!o || !beat || typeof beat.say !== 'string') continue;
      const phrase = findPhrase(o.at, beat.say);
      if (phrase) { fix(path, `at "${o.at}" -> "${phrase}"`); o.at = phrase; }
      else if (!preserve) { fix(path, `at "${o.at}" cleared`); delete o.at; }
    } else if (code === 'ANSWER_CUE_WRONG') {
      if (cueRecovery && beats.some((beat) => Array.isArray(beat?.cues) && beat.cues.some((cue) => cue?.do === 'answer'))) continue;
      const done = (!preserve || !e.actual) && answerCue(board, e.expected, options);
      if (done) fix(path, done);
    } else if (code === 'UNKNOWN_FIELD' && path === `boards[${bi}]` && e.field === 'pause') {
      const last = beats.at(-1);
      if (!last || typeof last !== 'object' || last.pause !== undefined || !Number.isFinite(board.pause) || board.pause < 0 || board.pause > 15) continue;
      const style = effectiveStyle(plan.style);
      const laterReq = Object.keys(style?.required || {}).some((role) => style.ranks[role][0] > style.ranks[board.role]?.[0]);
      if (board.pause && (streaming ? !laterReq : bi === plan.boards.length - 1)) continue;
      if (board.pause) {
        const used = (acceptedBoards ? [...acceptedBoards, board] : plan.boards).reduce((sum, b) => sum + (Array.isArray(b?.beats) ? b.beats.filter((x) => typeof x?.pause === 'number' && x.pause > 0).length : 0), 0);
        if (used >= (style?.pauses[1] ?? 0)) continue;
      }
      last.pause = board.pause; delete board.pause;
      fix(path, 'pause moved to last beat');
    } else if (code === 'UNKNOWN_FIELD' && path === `boards[${bi}]` && e.field === 'cues' && Array.isArray(board.cues)) {
      if (!beats.length) continue;
      const moves = board.cues.map((cue) => {
        const k = beats.findIndex((b) => cue?.at && typeof b?.say === 'string' && shownText(b.say).toLowerCase().includes(String(cue.at).toLowerCase()));
        return [beats[k >= 0 ? k : beats.length - 1], cue];
      });
      if (moves.some(([into]) => !into || typeof into !== 'object' || (into.cues !== undefined && !Array.isArray(into.cues)))) continue;
      for (const [into, cue] of moves) (into.cues ||= []).push(cue);
      fix(path, `${board.cues.length} cue(s) moved into beats`); delete board.cues;
    } else if (code === 'UNKNOWN_FIELD' && e.field === 'at' && /^boards\[\d+\]\.beats\[\d+\]$/.test(path)) {
      const beat = beatOf(path);
      if (beat && typeof beat.at === 'string') { delete beat.at; fix(path, 'dropped beat.at'); }
    } else if (code === 'UNKNOWN_FIELD' && /\.show\[\d+\]/.test(path)) {
      const o = objectAt(plan, path), field = e.field;
      if (!o || typeof o !== 'object' || !(field in o)) continue;
      const value = o[field];
      if (field === 'colour' && !o.color) o.color = value;
      else if (preserve && value !== '' && value != null) continue;
      delete o[field];
      fix(path, `unknown field "${field}" dropped`);
    } else if (code === 'BAD_ENUM') {
      const key = /\.(\w+)$/.exec(path)?.[1], o = key && objectAt(plan, path.slice(0, -key.length - 1));
      const val = typeof o?.[key] === 'string' ? o[key].toLowerCase() : null;
      const hits = val ? (e.allowed || []).filter((a) => val.includes(String(a).toLowerCase())) : [];
      if (hits.length === 1) { fix(path, `"${o[key]}" -> "${hits[0]}"`); o[key] = hits[0]; }
    } else if (e.number && !matchNumber(e.number, nonOptionValues).ok) {
      const verifiedLHS = verifyEquationLHS(board, e.number, nonOptionValues, evalScope);
      if (verifiedLHS && (board.derived === undefined || Array.isArray(board.derived))) {
        let vk = 0; while (`_v${vk}` in evalScope) vk++;
        const name = `_v${vk}`, entry = { name, value: verifiedLHS.value };
        (board.derived ||= []).push({ name, expr: verifiedLHS.expr });
        evalScope[name] = verifiedLHS.value; localValues.push(entry); nonOptionValues.push(entry);
        fix(path, `${e.number} verified from ${verifiedLHS.expr}`);
      }
    }
  }
  if (!cueRecovery) {
    for (const c of recoverBoardCues(board, bi, { uniqueTiming: false, preserve })) fix(c.path, `cue ${c.action}: ${c.from}${c.to !== undefined ? ` -> ${c.to}` : ''}`);
  }
  if (movedDerived) for (const change of resolveInlineCalc(board, evalScope)) fix(`boards[${bi}]`, `inline calc: ${change}`);
  return fixes;
}

function compareOpenAnswer(text, verified) {
  const m = /^(?:[\p{L} ]+=\s*)?([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:[eE]([+-]?\d+))?(?:\s*([\p{L}°%][\p{L}°% /·^²³-]*))?$/u.exec(text.replace(/−/g, '-').trim());
  if (!m) return null;
  const [, mantissa, power, unit] = m;
  if (unit && !sameUnit(unit, verified.unit)) return null;
  const exp = Number(power || 0), places = (mantissa.split('.')[1] || '').length;
  const value = Number(mantissa.replace(/,/g, '')) * 10 ** exp, tol = 0.5 * 10 ** (exp - places);
  return Number.isFinite(value) && tol > 0 ? Math.abs(value - verified.value) <= tol * 1.0001 : null;
}

function checkBoard(plan, bi, ctx, verified) {
  let r = validateBoard(plan, bi, ctx);
  if (renameFields(plan, r).length) r = validateBoard(plan, bi, ctx);
  const board = plan.boards[bi], beats = Array.isArray(board?.beats) ? board.beats : null;
  if (board?.role === 'answer' && verified?.option) {
    const wrong = (beats || []).flatMap((beat) => (Array.isArray(beat?.cues) ? beat.cues : []))
      .filter((c) => c?.do === 'answer' && typeof c.target === 'string').map((c) => c.target.split('.')[1]).find((l) => l && l !== verified.option);
    if (!wrong && r.answerCue?.letter === verified.option) return r;
    r.errors.push({ code: 'ANSWER_CUE_WRONG', expected: verified.option, actual: wrong, path: `boards[${bi}]`,
      message: wrong ? `the answer cue picks ${wrong}, but the verified answer is ${verified.option}` : `the answer board must pick the verified answer ${verified.option} with an "answer" cue`,
      fix: `{ "do": "answer", "target": "<options id>.${verified.option}" }` });
  }
  if (board?.role === 'answer' && !verified?.option && Number.isFinite(verified?.value)) {
    if (!beats) return r;
    const boxes = beats.flatMap((b) => (Array.isArray(b?.show) ? b.show : [])).filter((b) => b?.type === 'box' && b.kind === 'answer');
    const expected = `${verified.value}${verified.unit ? ` ${verified.unit}` : ''}`;
    const cmp = boxes.map((box) => (typeof box.text === 'string' ? compareOpenAnswer(box.text, verified) : null));
    if (!boxes.length || cmp.includes(false)) r.errors.push({ code: 'ANSWER_VALUE_WRONG', path: `boards[${bi}]`, message: `the answer box must show the verified answer ${expected}`, fix: 'show the verified result in a box with kind "answer"' });
    if (cmp.includes(null)) r.warnings.push({ code: 'ANSWER_VALUE_UNVERIFIED', path: `boards[${bi}]`, message: `could not compare the answer box with the verified answer ${expected}` });
  }
  if (board?.role === 'example' && Number.isFinite(verified?.value) && beats?.flatMap((b) => (Array.isArray(b?.show) ? b.show : []))
    .some((b) => b?.type === 'box' && b.kind === 'answer' && typeof b.text === 'string' && compareOpenAnswer(b.text, verified) === false)) {
    r.errors.push({ code: 'ANSWER_VALUE_WRONG', path: `boards[${bi}]`, message: `the example's answer box must show the computed result ${verified.value}${verified.unit ? ` ${verified.unit}` : ''}`, fix: 'show the computed result in the box with kind "answer"' });
  }
  return r;
}

/** The harness's own fixes for one board as it arrives (none changes what it teaches); returns what was fixed. */
export function prepareBoard(plan, board) {
  const expanded = expandCompact(plan, board);
  const coerced = coerceBoardText(board);
  if (!Array.isArray(board.beats) || board.beats.some((beat) => !beat || typeof beat !== 'object'
    || (beat.show != null && !Array.isArray(beat.show)) || (beat.cues != null && !Array.isArray(beat.cues)))) return [...expanded, ...coerced];
  const derived = [...(plan.derived || []), ...(plan.boards || []).flatMap((b) => (b && b !== board ? b.derived || [] : []))];
  return [...expanded, ...coerced, ...speakSymbols({ boards: [board] }), ...normalize({ facts: plan.facts, computed: plan.computed, derived, boards: [board], colors: plan.colors }, { preserve: true })];
}

export function settleBoard(plan, bi, ctx, verified, { preserve = false, streaming = false, acceptedBoards, cueRecovery = false } = {}) {
  const cueChanges = cueRecovery ? recoverBoardCues(plan.boards[bi], bi, { invalidTargetsOnly: true }) : [];
  let report = checkBoard(plan, bi, ctx, verified);
  const fixes = [];
  for (let round = 0; round < 3 && report.errors.length; round++) {
    const values = ctx?.known ? [...ctx.known.values] : [], scope = ctx?.known ? { ...ctx.known.scope } : {};
    if (ctx?.known) addDerived(plan.boards[bi]?.derived, scope, values, () => '');
    const done = fixBoard(plan, bi, report, { values, verified, scope, preserve, streaming, acceptedBoards, cueRecovery });
    if (!done.length) break;
    fixes.push(...done);
    report = checkBoard(plan, bi, ctx, verified);
  }
  if (cueRecovery) {
    const recovered = recoverBoardCues(plan.boards[bi], bi);
    if (recovered.length) { cueChanges.push(...recovered); report = checkBoard(plan, bi, ctx, verified); }
  }
  return { report, fixes, cueChanges };
}

export function closeLists(s) {
  const stack = [];
  let out = '', changed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) if (s[j] === '\\') j++;
      if (stack.at(-1) === '[' && /^\s*:/.test(s.slice(j + 1))) {
        const k = out.search(/,\s*$/);
        if (k < 0) return null;
        out = `${out.slice(0, k)}]${out.slice(k)}`; stack.pop(); changed = true;
      }
      out += s.slice(i, j + 1); i = j; continue;
    }
    if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') { stack.pop(); if (!stack.length && changed && /^[\s\]}]*$/.test(s.slice(i + 1))) return out + c; }
    out += c;
  }
  return changed ? out : null;
}

// ── Degrade instead of drop ────────────────────────────────────────────────────────────────────

const LIGHT_FIRST = ['note', 'heading', 'text', 'list', 'table', 'math', 'box', 'code'];
export const isDrawing = (blk) => Boolean(COMPONENTS[blk?.type]) || blk?.type === 'figure' || blk?.type === 'molecule';
const errorAt = (e) => /^boards\[\d+\]\.beats\[(\d+)\]\.(show|cues)\[(\d+)\]/.exec(e?.path || '');

/** What degradeBoard would take out, without changing the board: the drawings among it decide whether a repair is worth a call. */
export function degradeCost(board, report) {
  const lost = [];
  for (const e of report.errors) {
    const m = errorAt(e);
    if (m?.[2] === 'show') { const blk = board?.beats?.[m[1]]?.show?.[m[3]]; if (blk && !lost.includes(blk)) lost.push(blk); }
  }
  return { blocks: lost, drawings: lost.filter(isDrawing) };
}

/**
 * The last resort before a board would be dropped: take out exactly what the remaining errors point at (a broken
 * block and the cues aimed at it, a broken cue, a broken derived value), clean markup out of narration, give a
 * duplicate id a new name, lighten an overfull column, and add the key sentence where the style requires it. A board
 * that keeps its narration and what is still valid plays; a dropped board costs a rewrite call and leaves a gap.
 * Returns what changed (empty when nothing could be done).
 */
export function degradeBoard(plan, bi, report) {
  const board = plan.boards?.[bi], done = [];
  if (!board || !Array.isArray(board.beats)) return done;
  const blocks = new Map(), cues = new Map(), gone = new Set(); // what is taken out, with the first error that took it
  for (const e of report.errors) {
    const m = errorAt(e);
    if (/^id "[^"]+" is used twice/.test(e.message) && m?.[2] === 'show') {
      const blk = board.beats[m[1]]?.show?.[m[3]];
      if (blk?.id) { const was = blk.id; blk.id = `${was}_${m[1]}${m[3]}`; done.push(`${e.path}: duplicate id "${was}" renamed to "${blk.id}"`); continue; }
    }
    if (m) { const taken = m[2] === 'show' ? blocks : cues, at = `${m[1]}:${m[3]}`; if (!taken.has(at)) taken.set(at, e.message); continue; }
    const derived = /^boards\[\d+\]\.derived\[(\d+)\]/.exec(e.path || '');
    if (derived && Array.isArray(board.derived)) { board.derived[derived[1]] = null; done.push(`${e.path}: derived value removed (${e.message})`); continue; }
    const beat = /^boards\[\d+\]\.beats\[(\d+)\]$/.exec(e.path || '');
    if (beat && typeof board.beats[beat[1]]?.say === 'string') {
      if (board.beats[beat[1]].say.includes('{{')) continue; // a value nothing computed: a repair's work, never read out by its name
      const b = board.beats[beat[1]], before = b.say;
      b.say = sayAloud(sayMarkup(before).replace(/\*\*|==|\$|\\|[{}]/g, '').replace(/\[\[([^\]|]*)\]\]/g, '$1')).replace(/\s+/g, ' ').trim();
      if (b.say !== before) done.push(`${e.path}: narration cleaned (${e.message})`);
      continue;
    }
    if (e.code === 'COLUMN_FULL') done.push(...balanceColumns(board, bi, { drop: true }));
    const key = /never says the key sentence word for word/.test(e.message) && plan.key_sentence;
    const last = board.beats.at(-1);
    if (key && last && typeof last === 'object') { last.say = `${String(last.say || '').trim()} ${key}`.trim(); done.push(`boards[${bi}]: key sentence added to the last beat`); }
  }
  if (Array.isArray(board.derived)) board.derived = board.derived.filter(Boolean);
  board.beats.forEach((beat, k) => {
    if (!Array.isArray(beat.show)) return;
    beat.show = beat.show.filter((blk, s) => {
      const why = blocks.get(`${k}:${s}`);
      if (why === undefined) return true;
      if (blk?.id) gone.add(blk.id);
      done.push(`boards[${bi}].beats[${k}].show[${s}] (${blk?.type}) removed: ${why}`);
      return false;
    });
  });
  board.beats.forEach((beat, k) => {
    if (!Array.isArray(beat.cues)) return;
    beat.cues = beat.cues.filter((cue, c) => {
      const why = cues.get(`${k}:${c}`) ?? (gone.has(String(cue?.target || '').split('.')[0]) ? 'its block was taken out' : undefined);
      if (why === undefined) return true;
      done.push(`boards[${bi}].beats[${k}].cues[${c}] (${cue?.do} ${cue?.target}) removed: ${why}`);
      return false;
    });
  });
  return done;
}

// Greedy 2-column bin-packer: keeps drawings whole, balances writing across left/right while keeping order,
// and in drop mode removes the lightest un-id'd writing from any column still over COLUMN_LOAD.
function balanceColumns(board, bi, { drop = false } = {}) {
  const all = board.beats.flatMap((beat) => (Array.isArray(beat.show) ? beat.show : [])).filter((b) => b && typeof b === 'object');
  if (!all.length) return [];
  const load = { L: 0, R: 0 }, plan = new Map(), total = all.reduce((s, b) => s + blockLoad(b), 0);
  const target = Math.min(COLUMN_LOAD, Math.ceil(total / 2));
  const sideOf = (b) => (b.side === 'right' ? 'R' : 'L');
  const place = (b, s) => { plan.set(b, s); load[s] += blockLoad(b); };
  for (const b of all) {
    if (!isDrawing(b)) continue;
    const w = blockLoad(b), cur = sideOf(b), other = cur === 'L' ? 'R' : 'L';
    place(b, load[cur] + w <= COLUMN_LOAD ? cur : load[other] + w <= COLUMN_LOAD ? other : load.L <= load.R ? 'L' : 'R');
  }
  for (const b of all) {
    if (isDrawing(b)) continue;
    const w = blockLoad(b);
    place(b, load.L + w <= target ? 'L' : load.R + w <= COLUMN_LOAD ? 'R' : load.L + w <= COLUMN_LOAD ? 'L' : load.L <= load.R ? 'L' : 'R');
  }
  if (!drop && Math.max(load.L, load.R) > COLUMN_LOAD) return [];
  const done = [];
  let moved = 0;
  for (const b of all) {
    const next = plan.get(b);
    if (sideOf(b) !== next) {
      if (next === 'R') b.side = 'right'; else delete b.side;
      moved++;
    }
  }
  if (moved) done.push(`boards[${bi}]: balanced ${moved} block(s) across columns`);
  if (drop) {
    for (const col of ['L', 'R']) {
      for (const type of LIGHT_FIRST) {
        for (const beat of [...board.beats].reverse()) {
          if (load[col] <= COLUMN_LOAD || !Array.isArray(beat.show)) continue;
          for (let s = beat.show.length - 1; s >= 0 && load[col] > COLUMN_LOAD; s--) {
            const b = beat.show[s];
            if (b?.type !== type || sideOf(b) !== col || b.id) continue;
            beat.show.splice(s, 1); load[col] -= blockLoad(b);
            done.push(`boards[${bi}]: ${type} taken out of the overfull ${col === 'R' ? 'right' : 'left'} column`);
          }
        }
      }
    }
  }
  return done;
}
