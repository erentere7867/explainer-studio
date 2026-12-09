// Pre-validation deterministic normalization for lesson plans: TeX/chemistry delimiters,
// inline `{{expr}}` calculation resolution, narration speech/symbol normalization, and field renaming.
import { COLORS } from '../dsl.mjs';
import { SPOKEN_SYMBOL, STAGE_DIRECTION, sayMarkup, speakFormulas, spokenSymbol } from '../shared/speech.mjs';
import { mathSpans, splitMath } from '../shared/text.mjs';
import { COMPONENTS, evalExpr, exprNames } from './components.mjs';
import { QUANTITY_COLORS } from './schema.mjs';
import { STAGE_DIRECTION as VOICE_DIRECTION } from './validate.mjs';

const TEX_COLOURS = Object.keys(COLORS);
const BLOCK_TYPES = new Set(['text', 'heading', 'note', 'math', 'list', 'box', 'table', 'options', 'molecule', 'figure', ...Object.keys(COMPONENTS)]);
const BOX_TITLES = { answer: 'Result', idea: 'Key idea', rule: 'In one line', warn: 'Watch out' };

const TEXT_FIELDS = {
  text: (b) => [[b, 'text']], heading: (b) => [[b, 'text']], note: (b) => [[b, 'text']], box: (b) => [[b, 'title'], [b, 'text']],
  list: itemSlots, options: itemSlots,
  table: (b) => Array.isArray(b.rows) ? b.rows.flatMap((r) => (Array.isArray(r) ? r.map((_, i) => [r, i]) : [])) : [],
};
function itemSlots(b) {
  return Array.isArray(b.items) ? b.items.map((_, i) => [b.items, i]) : [];
}

/** The index just after the brace that closes the one opening at `open`, or -1 when it is never closed. */
export function closing(s, open) {
  for (let i = open, depth = 0; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Board text fields and numbers drawn on the board, each written back through fn(). */
export function eachString(x, fn, key) {
  if (typeof x === 'string' || typeof x === 'number') return fn(x, key);
  if (Array.isArray(x)) { x.forEach((y, i) => { const r = eachString(y, fn, key); if (r !== undefined) x[i] = r; }); return undefined; }
  if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { if (['type', 'id', 'side', 'at', 'color', 'kind', 'expr'].includes(k)) continue; const r = eachString(v, fn, k); if (r !== undefined) x[k] = r; }
  return undefined;
}

/** Puts complete \ce{...} outside $...$ inside maths delimiters so braces are not parsed as colour markup. */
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

const TEX_SYMBOL = /\\(?:times|div|cdot|pm|approx|to|rightarrow|Rightarrow|leftarrow|longrightarrow|rightleftharpoons|Delta|delta|leq|geq|neq|le|ge|ne|sim|propto|infty|circ|degree)(?![A-Za-z])/g;

/** Normalizes LaTeX delimiters (\(...\), \[...\]), TeX colours outside maths, and bare TeX symbols in board text. */
export function boardTex(s) {
  let out = s.replace(/\\\((.+?)\\\)|\\\[(.+?)\\\]/g, (m, a, b) => `$${a ?? b}$`);
  const words = out.replace(/\\text\{[^}]*\}|\\[A-Za-z]+/g, ' ');
  if (!out.includes('$') && /\\[A-Za-z]+/.test(out) && /=|\\frac/.test(out) && !/\\ce\{|\{[a-z]+(?:#[\w-]+)?\|/.test(out) && !/[A-Za-z]{3,}\s+[A-Za-z]{3,}/.test(words)) return `$${out}$`;
  for (let i = 0; ;) {
    const re = /\\(blue|orange|green|purple|grey|yellow|pink)\{/g;
    re.lastIndex = i;
    const m = re.exec(out);
    if (!m) break;
    if ([...mathSpans(out)].some(({ start, end }) => m.index > start && m.index < end)) {
      i = m.index + m[0].length; continue;
    }
    const end = closing(out, m.index + m[0].length - 1);
    if (end < 0) break;
    out = `${out.slice(0, m.index)}{${m[1]}|${out.slice(m.index + m[0].length, end - 1)}}${out.slice(end)}`;
    i = m.index + m[1].length + 2;
  }
  return splitMath(out).map((part, i) => {
    if (i % 2) {
      const q = part.startsWith('$$') ? 2 : 1;
      return `${'$'.repeat(q)}${texColours(part.slice(q, -q))}${'$'.repeat(q)}`;
    }
    return part.replace(TEX_SYMBOL, (m) => `$${m}$`);
  }).join('');
}

/** Converts board colour markup {blue|x} inside TeX to \blue{x}. */
export function texColours(tex) {
  let out = tex;
  for (let m; (m = /\{([a-z]+)(?:#[\w-]+)?\|/.exec(out)) && TEX_COLOURS.includes(m[1]);) {
    const end = closing(out, m.index);
    if (end < 0) break;
    out = `${out.slice(0, m.index)}\\${m[1]}{${out.slice(m.index + m[0].length, end - 1)}}${out.slice(end)}`;
  }
  return out;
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
    if (inMath) return `${neg ? '-' : ''}${man} \\times 10^{${exp}}`;
    return `${neg ? '-' : ''}${man} × 10^${exp}`;
  }
  return String(rounded);
}

/** Evaluates inline `{{expr}}` or `{{expr:N}}` against `scope`, recording derived values on `board.derived`. */
export function resolveInlineCalc(board, scope = {}) {
  const fixes = [];
  if (!board || typeof board !== 'object' || (board.derived !== undefined && !Array.isArray(board.derived))) return fixes;
  for (const d of board.derived || []) {
    if (!d?.name || typeof d.expr !== 'string') continue;
    try {
      const v = evalExpr(d.expr, scope);
      if (Number.isFinite(v)) scope[d.name] = v;
    } catch {}
  }
  const added = new Map();
  let nextIdx = 0;
  const ensureDerived = (expr, val) => {
    if (added.has(expr)) return added.get(expr);
    while (`_c${nextIdx}` in scope) nextIdx++;
    const name = `_c${nextIdx++}`;
    (board.derived ||= []).push({ name, expr });
    scope[name] = val;
    added.set(expr, name);
    return name;
  };
  const replaceCalc = (s, { timing = false, ...format }) => {
    if (typeof s !== 'string' || !s.includes('{{')) return s;
    return s.replace(/\{\{([^}:]+?)(?::(\d+))?\}\}/g, (full, rawExpr, sfStr) => {
      const expr = rawExpr.trim();
      const sf = sfStr !== undefined ? Number(sfStr) : 4;
      if (!expr || !Number.isInteger(sf) || sf < 1 || sf > 10) return full;
      let val;
      try {
        val = evalExpr(expr, scope);
        if (!Number.isFinite(val)) return full;
      } catch { return full; }
      if (!timing) ensureDerived(expr, val);
      const out = formatCalcValue(val, sf, format);
      fixes.push(`{{${rawExpr}${sfStr !== undefined ? `:${sfStr}` : ''}}} -> ${out}`);
      return out;
    });
  };
  const resolveBlock = (blk) => {
    if (!blk || typeof blk !== 'object' || blk.type === 'code') return; // code is shown as written
    if (blk.type === 'math' && typeof blk.tex === 'string') {
      blk.tex = replaceCalc(blk.tex, { inMath: true });
    } else if (blk.type === 'figure' && Array.isArray(blk.items)) {
      blk.items.forEach(resolveBlock);
    } else {
      eachString(blk, (x) => (typeof x === 'string' && x.includes('{{')
        ? splitMath(x).map((part, i) => replaceCalc(part, { inMath: i % 2 === 1 })).join('')
        : undefined));
    }
  };
  for (const beat of board.beats || []) {
    if (!beat || typeof beat !== 'object') continue;
    if (typeof beat.say === 'string' && beat.say.includes('{{')) beat.say = replaceCalc(beat.say, { spoken: true });
    for (const cue of Array.isArray(beat.cues) ? beat.cues : []) {
      if (typeof cue?.at === 'string') cue.at = replaceCalc(cue.at, { spoken: true, timing: true });
    }
    for (const blk of Array.isArray(beat.show) ? beat.show : []) {
      if (typeof blk?.at === 'string') blk.at = replaceCalc(blk.at, { spoken: true, timing: true });
      resolveBlock(blk);
    }
  }
  return fixes;
}

/** Deterministic pre-validation normalization applied to every plan and board before checking. */
export function normalize(plan, { preserve = false } = {}) {
  const fixes = [];
  const scope = {};
  const textFacts = new Set();
  for (const [name, f] of Object.entries(plan.facts || {})) {
    if (typeof f?.value === 'number' && Number.isFinite(f.value)) scope[name] = f.value;
    else if (typeof f?.value === 'string') textFacts.add(name);
  }
  for (const [name, v] of Object.entries(plan.computed || {})) {
    if (typeof v === 'number' && Number.isFinite(v) && !(name in scope)) scope[name] = v;
  }
  const cleanDerived = (list, prefix) => {
    if (!Array.isArray(list)) return list;
    const kept = [];
    for (const [di, d] of list.entries()) {
      if (!d || typeof d !== 'object') { kept.push(d); continue; }
      if (typeof d.expr === 'string' && /:\s*\d+\s*$/.test(d.expr)) {
        const cleaned = d.expr.replace(/:\s*\d+\s*$/, '').trim();
        fixes.push(`${prefix}.derived[${di}] (${d.name || '?'}): precision suffix stripped from expr ("${d.expr}" -> "${cleaned}")`);
        d.expr = cleaned;
      }
      if (!preserve && typeof d.expr === 'string' && textFacts.size) {
        let names = [];
        try { names = exprNames(d.expr); } catch {}
        const refsText = names.filter((n) => textFacts.has(n));
        if (refsText.length) {
          fixes.push(`${prefix}.derived[${di}] (${d.name || '?'}): dropped non-numeric fact reference (${refsText.join(', ')})`);
          continue;
        }
      }
      kept.push(d);
    }
    return kept;
  };
  if (Array.isArray(plan.derived)) plan.derived = cleanDerived(plan.derived, 'plan');
  for (const d of Array.isArray(plan.derived) ? plan.derived : []) {
    if (!d?.name || typeof d.expr !== 'string') continue;
    try { const v = evalExpr(d.expr, scope); if (Number.isFinite(v)) scope[d.name] = v; } catch {}
  }
  for (const [bi, b] of (plan.boards || []).entries()) {
    if (Array.isArray(b.derived)) {
      b.derived = cleanDerived(b.derived, `boards[${bi}]`);
      for (const d of b.derived) {
        if (!d?.name || typeof d.expr !== 'string') continue;
        try { const v = evalExpr(d.expr, scope); if (Number.isFinite(v)) scope[d.name] = v; } catch {}
      }
    }
    for (const cf of resolveInlineCalc(b, scope)) fixes.push(`boards[${bi}] inline calc: ${cf}`);
    if (Array.isArray(b.beats) && b.beats.length > 1 && b.beats.some((x) => typeof x?.say === 'string' && x.say.trim())) {
      const kept = [], carryShow = [], carryCues = [];
      for (const [ki, beat] of b.beats.entries()) {
        if (beat && typeof beat === 'object' && typeof beat.type === 'string' && BLOCK_TYPES.has(beat.type) && !('say' in beat)) {
          if (kept.length) (kept.at(-1).show ||= []).push(beat);
          else carryShow.push(beat);
          fixes.push(`boards[${bi}].beats[${ki}]: hoisted stray "${beat.type}" block into beat show[]`);
          continue;
        }
        if (beat && typeof beat === 'object' && typeof beat.say === 'string' && !beat.say.trim()) {
          if (kept.length) {
            if (Array.isArray(beat.show) && beat.show.length) (kept.at(-1).show ||= []).push(...beat.show);
            if (Array.isArray(beat.cues) && beat.cues.length) (kept.at(-1).cues ||= []).push(...beat.cues);
          } else {
            if (Array.isArray(beat.show)) carryShow.push(...beat.show);
            if (Array.isArray(beat.cues)) carryCues.push(...beat.cues);
          }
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
          if (alias) {
            cue.do = cue[alias];
            delete cue[alias];
            fixes.push(`boards[${bi}].beats[${ki}].cues[${ci}]: "${alias}" -> "do"`);
          } else if (typeof cue.target === 'string' && cue.target.trim()) {
            cue.do = 'highlight';
            fixes.push(`boards[${bi}].beats[${ki}].cues[${ci}]: missing "do" defaulted to "highlight"`);
          }
        }
      }
      if (typeof beat.say !== 'string') continue;
      const before = beat.say;
      const said = sayMarkup(before.replace(STAGE_DIRECTION, '').replace(VOICE_DIRECTION, '').trimStart());
      const formulas = speakFormulas(said);
      const say = formulas.say.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
        : part.replace(SPOKEN_SYMBOL, spokenSymbol))).join('').replace(/ {2,}/g, ' ');
      if (say !== before && say.trim()) {
        beat.say = say;
        fixes.push(`boards[${bi}].beats[${ki}] say: ${said !== before.trimStart() ? 'markup or direction dropped, ' : ''}${formulas.changed.length ? `formulas spoken (${formulas.changed.join(', ')}), ` : ''}"${before.slice(0, 40)}" -> "${say.slice(0, 40)}"`);
      }
      for (const [si, blk] of (beat.show || []).entries()) {
        const path = `boards[${bi}].beats[${ki}].show[${si}] (${blk?.type})`;
        if (blk?.type === 'box' && !blk.title && BOX_TITLES[blk.kind]) {
          blk.title = BOX_TITLES[blk.kind];
          fixes.push(`${path}: title "${blk.title}"`);
        }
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
    const text = JSON.stringify(plan.boards);
    const used = new Map();
    for (const m of text.matchAll(/\{([a-z]+)(?:#[\w-]+)?\|([^}]*)\}/g)) if (!used.has(m[1])) used.set(m[1], m[2]);
    for (const m of text.matchAll(/\\\\(blue|orange|green|purple|grey)\{|"(?:color|gas_color)":"([a-z]+)"/g)) {
      const c = m[1] || m[2];
      if (!used.has(c)) used.set(c, c);
    }
    for (const [c, phrase] of used) {
      if (!QUANTITY_COLORS.includes(c) || plan.colors[c]) continue;
      plan.colors[c] = phrase.replace(/[$*=]/g, '').trim().slice(0, 60) || c;
      fixes.push(`colors.${c}: declared as "${plan.colors[c]}"`);
    }
  }
  return fixes;
}

const FIELD_NAMES = { el: ['element', 'elem', 'atom', 'symbol'], p: ['pos', 'position', 'xyz', 'coords'], color: ['colour'], rows: ['table', 'data', 'cells'], do: ['action', 'op', 'kind'] };

/** The object a validator path points to ("boards[4].beats[3].show[1] (molecule).atoms[0]"), or undefined. */
export function objectAt(root, path) {
  let o = root;
  for (const m of path.replace(/ \([^)]*\)/g, '').matchAll(/([A-Za-z_]\w*)|\[(\d+)\]/g)) {
    if (o == null || typeof o !== 'object') return undefined;
    o = o[m[1] ?? Number(m[2])];
  }
  return o;
}

/** Renames common model alias fields to schema-required names using error codes (with message fallback for synthetic tests). */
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
    if (missingField) slot.missing.push(missingField);
    else slot.unknown.push(unknownField);
  }
  const fixes = [];
  for (const [path, { missing, unknown }] of at) {
    const obj = objectAt(root, path);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    for (const want of missing) {
      const names = unknown.filter((u) => (FIELD_NAMES[want] || []).includes(u.toLowerCase()) || u.toLowerCase().startsWith(want.toLowerCase()));
      if (names.length !== 1 || !(names[0] in obj) || want in obj) continue;
      obj[want] = obj[names[0]];
      delete obj[names[0]];
      unknown.splice(unknown.indexOf(names[0]), 1);
      fixes.push(`${path}: "${names[0]}" -> "${want}"`);
    }
  }
  return fixes;
}

/** Finds the shown narration substring matching `at` (ignoring case/punctuation or matching spoken side of [[shown|spoken]]). */
export function findPhrase(at, say) {
  const loose = (x) => x.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const want = loose(at).split(' ').filter(Boolean);
  if (!want.length) return null;
  const toks = [];
  let shown = '';
  for (const part of say.split(/(\[\[[^\]]*\]\])/)) {
    const pair = /^\[\[([^|\]]*)\|([^\]]*)\]\]$/.exec(part);
    if (pair) {
      toks.push({ start: shown.length, end: shown.length + pair[1].length, shown: loose(pair[1]).split(' '), said: loose(pair[2]).split(' ') });
      shown += pair[1];
      continue;
    }
    for (const w of part.matchAll(/\S+/g)) {
      const words = loose(w[0]).split(' ').filter(Boolean);
      toks.push({ start: shown.length + w.index, end: shown.length + w.index + w[0].length, shown: words, said: words });
    }
    shown += part;
  }
  for (const side of ['shown', 'said']) {
    const seq = toks.flatMap((t, i) => t[side].map((w) => [w, i]));
    for (let i = 0; i + want.length <= seq.length; i++) {
      if (want.every((w, j) => seq[i + j][0] === w)) return shown.slice(toks[seq[i][1]].start, toks[seq[i + want.length - 1][1]].end);
    }
  }
  return null;
}
