// Puts a board the model wrote into the form the schema names, wherever its meaning is plain: shorthands written out, a
// field or a value under another name, a number in quotes, one object where a list goes, TeX in a drawing's label. What has
// no place is taken out. None of this is worth asking the model again.
import katex from 'katex';
import { SUB, SUP_MAP } from '../shared/speech.mjs';
import { splitMath, unmarked } from '../shared/text.mjs';
import { evalExpr } from '../shared/expr.mjs';
import { COMPONENTS } from './components.mjs';
import { BLOCKS, blockFieldSchema, planSchema } from './schema.mjs';

const BOARD = planSchema.properties.boards.items, BEAT = BOARD.properties.beats.items, CUE = BEAT.properties.cues.items, DERIVED = BOARD.properties.derived.items;
const TEXT = { type: 'string' }, PLACE = { type: { enum: [...Object.keys(BLOCKS), ...Object.keys(COMPONENTS)] }, id: { ...TEXT, pattern: '^[A-Za-z]' }, side: { enum: ['left', 'right'] }, at: TEXT };
const SHORTHAND = { text: ['text', 'text'], math: ['math', 'tex'], list: ['list', 'items'], code: ['code', 'lines'], draw: ['drawing', 'code'] }; // {"math": "…"}
const TITLES = { answer: 'Result', idea: 'Key idea', rule: 'In one line', warn: 'Watch out' };
const FIELDS = { // other names a field goes by
  say: ['narration', 'script', 'speech'], show: ['blocks'], do: ['action', 'op', 'kind', 'verb'], tex: ['latex', 'equation', 'math'], items: ['choices', 'bullets'],
  lines: ['code', 'text', 'python', 'program', 'draw'], code: ['draw', 'python', 'program', 'lines', 'drawing'], rows: ['table', 'data', 'cells'], text: ['content', 'body'], color: ['colour'], el: ['element', 'elem', 'atom', 'symbol'], p: ['pos', 'position', 'xyz', 'coords'],
  nodes: ['boxes', 'items'], arrows: ['edges', 'links', 'connections'], label: ['text', 'name'], expr: ['formula', 'function', 'equation'],
};
const VALUES = { // other names a value goes by; the first one the field allows
  red: ['pink'], gray: ['grey'], white: ['ink'], black: ['ink'], violet: ['purple'], magenta: ['pink'], cyan: ['blue'], teal: ['green'],
  hl: ['highlight'], foc: ['highlight'], focus: ['highlight'], pt: ['highlight'], point: ['highlight'], rev: ['reveal'], sh: ['reveal'], show: ['reveal'], ans: ['answer'], pk: ['pick'], str: ['strike'],
  tip: ['idea'], info: ['idea'], result: ['answer'], definition: ['rule'], trap: ['warn'], your_turn: ['try'], practice: ['try'], exercise: ['try'], summary: ['recap'],
  equation: ['math'], formula: ['math'], latex: ['math'], paragraph: ['text'], bullets: ['list'], callout: ['box'], draw: ['drawing', 'reveal'], picture: ['drawing'], figure: ['drawing'], sketch: ['drawing'], graph: ['drawing'], plot: ['drawing'], chart: ['drawing'], python: ['drawing'], flowchart: ['diagram'],
  update: ['change', 'rewrite'], edit: ['change', 'rewrite'], delete: ['remove', 'cancel'], create: ['add', 'set'], new: ['add', 'set'], add: ['set'], // a tool's action
};
const COLOUR_WORD = /([{\\])(red|gray|white|black|violet|magenta|cyan|teal)((?:#[\w-]+)?\||\{)/g; // {red|…} or \red{…}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const only = (xs) => (xs.length === 1 ? xs[0] : undefined);
const idOf = (s) => { const x = String(s).trim().replace(/[^A-Za-z0-9_]+/g, '_'); return /^[A-Za-z]/.test(x) ? x : `n${x}`; };
const NO = Symbol('cannot be read as the schema wants it');

const symbol = (cmd) => katex.renderToString(cmd, { output: 'mathml', throwOnError: false, strict: false }).replace(/<annotation[\s\S]*?<\/annotation>|<[^>]+>/g, '').trim();
/** TeX as plain writing, for a drawing's label: "$\vec{v}_0^2$" is "v₀²", "$2\pi r$" is "2π r". `scripts` keeps _ and ^ for whoever sets them. */
export function plainTex(s, { scripts = false } = {}) {
  const plain = (t) => {
    let out = t, was;
    do { was = out; out = out.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2').replace(/\\sqrt\{([^{}]*)\}/g, '√($1)').replace(/\\(?:vec|hat|bar|text|mathrm|mathbf|mathit|ce)\{([^{}]*)\}/g, '$1'); } while (out !== was);
    if (!scripts) out = out.replace(/_\{?(\d+)\}?/g, (_, d) => [...d].map((c) => SUB[c]).join('')).replace(/\^\{?([\d+−-]+)\}?/g, (_, d) => [...d].map((c) => SUP_MAP[c]).join(''));
    out = out.replace(/\\(?:left|right|q?quad)(?![A-Za-z])|\\[ ,;:!]/g, ' ').replace(/\\[A-Za-z]+/g, symbol);
    return (scripts ? out.replace(/([_^])\{([^{}]*)\}|[{}]/g, (all, mark, x) => (mark ? all : '')) : out.replace(/[{}]/g, '')).replace(/ {2,}/g, ' ').trim();
  };
  const text = unmarked(s);
  return text.includes('$') ? splitMath(text).map((part, i) => (i % 2 ? plain(part.replace(/^\$+|\$+$/g, '')) : part)).join('') : /\\[A-Za-z]/.test(text) ? plain(text) : text;
}

/** A value as its schema wants it, or NO. Objects are fitted in place. */
function fit(v, s, path, key, cx) {
  const say = (what, to) => { cx.note(`${path}: ${what}`); return to; };
  if (!s.type && !s.enum) return v; // a union, or a part fitted on its own
  if (s.enum) {
    if (s.enum.includes(v)) return v;
    const raw = String(v).trim().toLowerCase(), hit = s.enum.find((a) => String(a).toLowerCase() === raw) ?? (VALUES[raw] || []).find((a) => s.enum.includes(a)) ?? (raw && only(s.enum.filter((a) => raw.includes(String(a).toLowerCase()))));
    return hit === undefined ? NO : say(`"${v}" -> "${hit}"`, hit);
  }
  const types = [s.type].flat(), is = Array.isArray(v) ? 'array' : Number.isInteger(v) && types.includes('integer') ? 'integer' : typeof v;
  if (is === 'object' && types.includes('object')) return s.properties ? fields(v, s, path, cx) : v;
  if (is === 'array' && types.includes('array')) {
    if (s.items?.required?.includes('id')) { // each part has an id of its own
      const used = new Set();
      v.forEach((x, i) => { if (!isObj(x)) return; const was = x.id ?? `${key.replace(/s$/, '')}${i + 1}`; let id = was; for (let n = 2; used.has(id); n++) id = `${was}_${n}`; if (id !== x.id) { cx.note(`${path}[${i}]: id "${id}"`); x.id = id; } used.add(id); });
    }
    let list = v.filter((x) => x !== null).map((x, i) => { const r = s.items ? fit(x, s.items, `${path}[${i}]`, key, cx) : x; return r === NO ? x : r; });
    // One part of a drawing that says too little to be drawn is left out; the rest of the drawing stands.
    const whole = cx.drawing ? list.filter((x) => !isObj(x) || (s.items.required || []).every((k) => x[k] != null && x[k] !== '' && (s.items.properties[k].enum?.includes(x[k]) ?? true))) : list;
    if (whole.length < list.length && whole.length >= (s.minItems || 1)) { cx.note(`${path}: ${list.length - whole.length} left out, not enough to draw`); list = whole; }
    return list.length === v.length && list.every((x, i) => x === v[i]) ? v : list;
  }
  if (is === 'number' && types.includes('number')) return v < s.minimum ? say(`${v} -> ${s.minimum}`, s.minimum) : v > s.maximum ? say(`${v} -> ${s.maximum}`, s.maximum) : v;
  if (types.includes(is)) return v;
  if (types.includes('array')) {
    if (typeof v === 'string' && s.items?.type === 'string') return say('text put in a list', key === 'lines' ? v.replace(/\n+$/, '').split('\n') : [v]);
    if (isObj(v) && s.items?.type === 'number' && Number.isFinite(v.x) && Number.isFinite(v.y)) return say('{x, y} -> [x, y]', [v.x, v.y, ...(Number.isFinite(v.z) ? [v.z] : [])]);
    if (isObj(v) && Object.keys(v).length && [s.items?.type].flat().includes('object')) return say('one object put in a list', fit([v], s, path, key, cx));
  }
  if (types.includes('string')) {
    if (typeof v === 'number' && Number.isFinite(v)) return say('converted number to string', Object.is(v, -0) ? '-0' : String(v));
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return say('lines joined', v.join(key === 'say' ? ' ' : '\n'));
  }
  if ((types.includes('number') || types.includes('integer')) && ['string', 'number'].includes(typeof v)) {
    if (String(v).includes('{{')) return v; // worked out later (resolveInlineCalc)
    let n = NaN;
    try { n = evalExpr(String(v), {}); } catch {}
    if (Number.isFinite(n)) return say(`"${v}" read as a number`, fit(types.includes('integer') ? Math.round(n) : n, s, path, key, { note() {} }));
  }
  if (types.includes('boolean') && ['true', 'false', '1', '0', 'yes', 'no'].includes(String(v).toLowerCase())) return say(`"${v}" read as yes or no`, ['true', '1', 'yes'].includes(String(v).toLowerCase()));
  return types.includes('object') && Array.isArray(v) && v.length === 1 && isObj(v[0]) ? say('taken out of its list', fit(v[0], s, path, key, cx)) : NO;
}

/** Fields under another name. */
function names(o, s, path, cx) {
  const props = s.properties, extra = () => Object.keys(o).filter((k) => !(k in props));
  for (const want of Object.keys(props)) {
    if (o[want] !== undefined) continue;
    const name = extra().find((k) => (FIELDS[want] || []).includes(k.toLowerCase())) ?? (s.required?.includes(want) ? only(extra().filter((k) => k.toLowerCase().startsWith(want))) : extra().find((k) => want === `${k}_id`));
    if (name !== undefined) { o[want] = o[name]; delete o[name]; cx.note(`${path}: "${name}" -> "${want}"`); }
  }
}

/** An object's fields: other names put right, each value fitted, and what has no place taken out (`keep`: placed later). */
function fields(o, s, path, cx, keep = []) {
  const props = s.properties, required = s.required || [], extra = () => Object.keys(o).filter((k) => !(k in props));
  names(o, s, path, cx);
  for (const k of extra()) if (!keep.includes(k)) { delete o[k]; cx.note(`${path}: unknown field "${k}" dropped`); }
  for (const k of Object.keys(o)) {
    if (!(k in props) || o[k] === undefined) continue;
    const r = o[k] === null ? NO : k === 'id' && props.id.pattern ? idOf(o[k]) : fit(o[k], props[k], `${path}.${k}`, k, cx);
    if (r !== NO) { if (k === 'id' && r !== o[k]) { cx.note(`${path}: id "${o[k]}" -> "${r}"`); cx.ids.set(String(o[k]), r); } o[k] = r; }
    else if (!required.includes(k)) { cx.note(`${path}: "${k}" dropped (${JSON.stringify(o[k])?.slice(0, 40)})`); delete o[k]; }
  }
  return o;
}

/** Other ways to write a drawing's parts, before they are fitted to its schema. */
const WRITTEN = {
  diagram(b) {
    if (Array.isArray(b.nodes)) b.nodes = b.nodes.map((x) => (typeof x === 'string' ? { id: idOf(x), label: x } : x));
    if (Array.isArray(b.arrows)) b.arrows = b.arrows.map((x) => (Array.isArray(x) ? { from: x[0], to: x[1], ...(x[2] && { label: x[2] }) } : x));
  },
  bars(b) {
    if (isObj(b.rows) && !b.rows.segments) b.rows = Object.entries(b.rows).map(([label, value]) => ({ label, value }));
    for (const r of Array.isArray(b.rows) ? b.rows.filter(isObj) : []) {
      if (r.segments === undefined && r.value !== undefined) r.segments = [].concat(r.value);
      if (Array.isArray(r.segments)) r.segments = r.segments.map((x) => (isObj(x) ? x : { value: x }));
    }
  },
  table(b) {
    if (Array.isArray(b.rows) && b.rows.length && b.rows.every(isObj)) { const keys = Object.keys(b.rows[0]); b.rows = [keys, ...b.rows.map((r) => keys.map((k) => r[k] ?? ''))]; }
    const head = b.headers || b.header || b.columns;
    if (Array.isArray(head) && Array.isArray(b.rows)) b.rows = [head, ...b.rows];
  },
};

/** Arrows only between parts that exist, named by id or by label. */
const joined = (b) => {
  const ref = (x) => { const id = idOf(x); return (b.nodes.find((n) => n.id === id) || b.nodes.find((n) => idOf(n.label ?? '').toLowerCase() === id.toLowerCase()))?.id; };
  if (!Array.isArray(b.arrows)) return;
  for (const a of b.arrows) { a.from = ref(a.from); a.to = ref(a.to); }
  b.arrows = b.arrows.filter((a) => a.from && a.to && a.from !== a.to);
};

function block(b, path, cx) {
  if (!isObj(b)) return;
  if (b.type === undefined) {
    if (b.options === true) { delete b.options; b.type = 'options'; cx.note(`${path}: options shorthand`); }
    const short = b.draw !== undefined ? 'draw' : only(Object.keys(SHORTHAND).filter((k) => b[k] !== undefined));
    if (!b.type && short) { const [type, field] = SHORTHAND[short]; b.type = type; if (short !== field) { b[field] = b[short]; delete b[short]; } cx.note(`${path}: shorthand "${short}"`); }
  }
  const type = fit(b.type, PLACE.type, path, 'type', cx);
  if (type === NO) return;
  b.type = type;
  if (type === 'options' && !b.items?.length && !b.choices?.length && cx.plan.source?.options?.length) { b.items = [...cx.plan.source.options]; cx.note(`${path}: the question's options`); }
  const s = blockFieldSchema(type), was = JSON.stringify(b);
  names(b, s, path, cx);
  WRITTEN[type]?.(b);
  cx.drawing = Boolean(COMPONENTS[type]) && type !== 'drawing'; // a drawing's code is left as it is written
  fields(b, { properties: { ...s.properties, ...PLACE }, required: s.required }, path, cx);
  if (type === 'box') {
    if (s.properties.kind.enum.includes(b.kind) === false) { b.kind = 'idea'; cx.note(`${path}: kind "idea"`); }
    if (!b.title) { b.title = TITLES[b.kind]; cx.note(`${path}: title "${b.title}"`); }
  }
  if (type === 'math' && typeof b.tex === 'string') {
    let tex = b.tex.replace(/\\text\{(blue|orange|green|purple|grey|yellow|pink)\|([^{}|]*)\}/g, '\\$1{\\text{$2}}'), was;
    do { was = tex; tex = tex.replace(/\\text\{([^{}]*?)\s*·\s*([^{}]*)\}/, '\\text{$1}\\cdot\\text{$2}'); } while (tex !== was);
    tex += '}'.repeat(Math.max(0, (tex.match(/(?<!\\)\{/g)?.length || 0) - (tex.match(/(?<!\\)\}/g)?.length || 0))); // left open at the end
    if (tex !== b.tex) { b.tex = tex; cx.note(`${path}: \\text put right`); }
  }
  if (!cx.drawing) return;
  if (type === 'diagram' && Array.isArray(b.nodes)) joined(b);
  if (JSON.stringify(b) !== was) cx.note(`${path}: ${type} put right`);
  const labels = (o) => { for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object') labels(v); else if (typeof v === 'string' && /^(label|note|title|caption|[xy]_label)$/.test(k) && /[$\\]|\*\*|\{[a-z]+\|/.test(v)) { o[k] = plainTex(v); cx.note(`${path}: "${v}" -> "${o[k]}"`); } } };
  labels(b);
}

function cue(c, path, cx) {
  if (Array.isArray(c) && c.length >= 2 && typeof c[0] === 'string') { // ["hl", "s.step", "tiny step", 4]
    const [verb, target, at, hold] = c;
    cx.note(`${path}: cue tuple`);
    c = { do: verb, target, ...(typeof at === 'string' && at && { at }), ...((hold === true || hold === 'forever' || hold > 0) && { hold: hold === true ? 'forever' : hold }) };
  }
  if (!isObj(c)) return c;
  fields(c, CUE, path, cx);
  if (!CUE.properties.do.enum.includes(c.do)) { cx.note(`${path}: "${c.do}" -> "highlight"`); c.do = 'highlight'; }
  if (typeof c.target === 'string') { const to = c.target.split('.').map((x) => cx.ids.get(x) ?? x).join('.'); c.target = cx.ids.get(to) ?? to; }
  return c;
}

/** `{"v": "2*3"}` or `{"v": ["2*3", "m/s"]}` written out as entries. */
const entries = (d) => (isObj(d) && !('expr' in d) ? Object.entries(d).map(([name, spec]) => { const [expr, unit, means] = [spec].flat(); return { name, expr, ...(unit && { unit }), ...(means && { means }) }; }) : d);

/** Fits an object to a schema in place: the arguments of a tool call. */
export const fitTo = (o, schema) => fields(o, schema, '', { ids: new Map(), note() {} });

/** Fits one board in place. Returns what was changed, in words. */
export function fitBoard(plan, board) {
  const notes = [], cx = { plan, ids: new Map(), note: (x) => notes.push(x) }; // ids: those that had to be renamed, for the cues that name them
  if (!isObj(board)) return notes;
  const list = (x) => (isObj(x) && Object.keys(x).length ? [x] : x);
  if (board.beats === undefined && FIELDS.say.concat('say').some((k) => typeof board[k] === 'string')) { // a board of one beat, written flat
    const beat = {};
    for (const k of ['say', 'show', 'cues', 'pause', ...FIELDS.say, ...FIELDS.show]) if (board[k] !== undefined) { beat[k] = board[k]; delete board[k]; }
    board.beats = [beat]; cx.note('board: its one beat put in "beats"');
  }
  board.beats = list(board.beats); board.derived = entries(board.derived);
  if (Array.isArray(board.beats)) board.beats.forEach((beat, k) => {
    const path = `board.beats[${k}]`;
    if (!isObj(beat) || beat.type !== undefined) return; // a block among the beats is moved by normalize()
    if (beat.derived !== undefined) { const more = entries(beat.derived); if (Array.isArray(more)) { const had = Array.isArray(board.derived) ? board.derived : []; board.derived = [...had, ...more.filter((d) => !had.some((x) => x?.name === d?.name && x?.expr === d?.expr))]; delete beat.derived; cx.note(`${path}.derived: moved to the board`); } }
    fields(beat, { ...BEAT, properties: { ...BEAT.properties, show: {}, cues: {} } }, path, cx);
    beat.show = list(beat.show); beat.cues = list(beat.cues);
    if (beat.show === undefined) delete beat.show;
    if (Array.isArray(beat.show)) beat.show.forEach((b, i) => block(b, `${path}.show[${i}]`, cx));
    if (beat.cues === undefined) delete beat.cues;
    if (Array.isArray(beat.cues)) beat.cues = beat.cues.map((c, i) => cue(c, `${path}.cues[${i}]`, cx)).filter((c) => !isObj(c) || c.target != null || !cx.note(`${path}: cue with no target dropped`));
  });
  if (board.show !== undefined && isObj(board.beats?.[0])) { board.beats[0].show = [].concat(board.beats[0].show || [], board.show); delete board.show; cx.note('board.show: moved into its first beat'); board.beats[0].show.forEach((b, i) => block(b, `board.beats[0].show[${i}]`, cx)); }
  const alone = only(Array.isArray(board.beats) ? board.beats : []); // a silent beat among others is folded into its neighbour by normalize()
  if (isObj(alone) && Array.isArray(alone.show) && !String(alone.say ?? '').trim()) {
    const shown = alone.show.flatMap((b) => (typeof b?.text === 'string' ? [b.text] : (b?.items || []).filter((x) => typeof x === 'string'))).join('. ');
    if (shown) { alone.say = plainTex(shown); cx.note('board: its writing is read out, the narration was empty'); }
  }
  if (Array.isArray(board.derived)) board.derived.forEach((d, i) => isObj(d) && fields(d, DERIVED, `board.derived[${i}]`, cx)); else delete board.derived;
  fields(board, { ...BOARD, properties: { ...BOARD.properties, beats: {}, derived: {} } }, 'board', cx, ['cues', 'pause']); // those two are placed by fixBoard
  if (!BOARD.properties.role.enum.includes(board.role)) { const role = plan.style === 'topic' ? 'build' : 'step'; cx.note(`board: role "${board.role}" -> "${role}"`); board.role = role; }
  if (typeof board.title !== 'string' || !board.title.trim()) { board.title = board.role[0].toUpperCase() + board.role.slice(1); cx.note(`board: title "${board.title}"`); }
  const texts = (o) => {
    for (const [k, v] of Object.entries(o)) {
      if (v && typeof v === 'object') { if (v.type !== 'code') texts(v); continue; }
      if (typeof v !== 'string') continue;
      const to = v.replace(/&nbsp;|\u00a0/g, ' ').replace(COLOUR_WORD, (_, a, b, c) => `${a}${VALUES[b][0]}${c}`);
      if (to !== v) { o[k] = to; cx.note(`"${v.slice(0, 40)}": spaces or colour names put right`); }
    }
  };
  texts(board);
  return notes;
}
