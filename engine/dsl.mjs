// Authoring vocabulary for lessons. A lesson is a list of scenes; a scene is a list of beats; a beat is one
// narrated sentence or two plus what appears on the board while it is spoken. Blocks (T, M, Svg, ...) are written
// onto the board in step with the voice; ops (hl, show, strike, pick) change what is already there.
import katex from 'katex';
import 'katex/contrib/mhchem';
import { createLruCache } from './shared/fs.mjs';
import { LETTERS, escapeHtml, splitMath } from './shared/text.mjs';

const esc = escapeHtml;
const texCache = createLruCache(2048);
const wordsCache = createLruCache(2048);

// One colour per quantity, the same in text, formulas and drawings, so a viewer links "the green bit of the bar" to
// "the green term of the equation" without words. In TeX: \blue{...}; in text: {blue|...}.
export const COLORS = { blue: '#4cb4ff', orange: '#ff9a3d', green: '#3fe29b', purple: '#cf8cff', grey: '#a9a9a4',
  yellow: '#ffd84a', pink: '#ff6b98' };
// '#' must be doubled inside a KaTeX macro, or '#4cb4ff' reads as argument 5.
const macros = Object.fromEntries(Object.entries(COLORS).map(([k, v]) => [`\\${k}`, `\\textcolor{${v.replace('#', '##')}}{#1}`]));

export function tex(src, display = false) {
  const key = `${display ? '1' : '0'}:${src}`;
  return texCache.getOrSet(key, () => katex.renderToString(src, {
    displayMode: display, throwOnError: true, strict: false, trust: false, macros: { ...macros },
  }));
}

// Inline markup for board text: $tex$ (KaTeX, \ce{} for chemistry), **bold**, ==yellow==, __cyan__, ~~pink~~, ^^green^^,
// and {colour#id|words} for a coloured phrase (colour and #id both optional) that ops such as hl(id) can point at.
// Each word becomes a span.
export function words(src) {
  const key = String(src ?? '');
  return wordsCache.getOrSet(key, () => {
    const out = [];
    const style = { b: false, y: false, c: false, p: false, g: false };
    const re = /\{([a-z]*)(?:#([\w-]+))?\||\}|\*\*|==|__|~~|\^\^|\n|[^\s*=_~^{}|]+|[*=_~^{}|]|\s+/g;
    const word = (html) => {
      const cls = ['w', style.b && 'b', style.y && 'y', style.c && 'c', style.p && 'p', style.g && 'g'].filter(Boolean).join(' ');
      out.push('<span class="' + cls + '">' + html + '</span>');
    };
    const plain = (m) => {
      const t = m[0];
      if (t.startsWith('{') && t.endsWith('|')) out.push('<span class="seg ' + (m[1] || '') + '"' + (m[2] ? ' id="' + m[2] + '"' : '') + '>');
      else if (t === '}') out.push('</span>');
      else if (t === '**') style.b = !style.b;
      else if (t === '==') style.y = !style.y;
      else if (t === '__') style.c = !style.c;
      else if (t === '~~') style.p = !style.p;
      else if (t === '^^') style.g = !style.g;
      else if (t === '\n') out.push('<br>');
      else if (/^\s+$/.test(t)) out.push(' ');
      else word(esc(t.replace(/\\\$/g, '$')));
    };
    splitMath(key).forEach((part, i) => {
      if (i % 2) {
        const delim = part.startsWith('$$') ? 2 : 1;
        word(tex(part.slice(delim, -delim)));
      } else for (const m of part.matchAll(re)) plain(m);
    });
    return out.join('').replace(/ (<span class="w[^"]*">[.,;:!?)]<\/span>)/g, '$1');
  });
}

let auto = 0;
function block(rev, html, o = {}) {
  return { kind: 'block', rev, html, id: o.id || `b${++auto}`, to: o.to || 'L', at: o.at, dur: o.dur,
    cls: o.cls || '', style: o.style || '' };
}

/** Paragraph written word by word with the narration. */
export const T = (s, o = {}) => block('words', `<p class="txt">${words(s)}</p>`, o);
/** Section heading on the board. */
export const H = (s, o = {}) => block('words', `<h2>${words(s)}</h2>`, o);
/** Small handwritten-style note. */
export const Note = (s, o = {}) => block('words', `<p class="note">${words(s)}</p>`, o);
/** Display maths (KaTeX; \ce{...} for chemistry), written left to right. */
export const M = (src, o = {}) => block('wipe', `<div class="math">${tex(src, true)}</div>`, o);
/** Bulleted list, one item after another. */
export const List = (items, o = {}) =>
  block('words', `<ul class="list">${items.map((s) => `<li>${words(s)}</li>`).join('')}</ul>`, o);
/** Callout box: kind is idea | rule | warn | answer. */
export const Box = (kind, title, s, o = {}) =>
  block('words', `<div class="box ${kind}"><div class="box-t">${words(title)}</div><p>${words(s)}</p></div>`, o);
/** Table; rows appear one by one. Cells use the inline markup. First row is the header. */
export const Table = (rows, o = {}) => block('rows', `<table class="tbl">${rows.map((r, i) =>
  `<tr class="row">${r.map((c) => (i ? `<td>${words(c)}</td>` : `<th>${words(c)}</th>`)).join('')}</tr>`).join('')}</table>`, o);
/** Program code, written line by line. Nothing in it is markup. */
export const Code = (lines, o = {}) => block('rows', `<pre class="code">${lines.map((l) =>
  `<div class="row">${String(l).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') || ' '}</div>`).join('')}</pre>`, o);
/** Drawing. Elements with class "d" are drawn stroke by stroke, "f" fade in, in document order; add "later" and an
 * id to hold an element back until show(id). Use the CSS variables (--ink, --yellow, ...) for colours. o.scale sets
 * the drawing size (default 1.6 px per unit). */
export const Svg = (w, h, inner, o = {}) =>
  // Drawn at 1.6× their coordinates by default (shrunk to fit the column): at 1× the orbital boxes and the apparatus
  // filled a third of the board and their labels were hard to read.
  block('draw', `<svg class="svg" viewBox="0 0 ${w} ${h}" style="width:${w * (o.scale || 1.6)}px">${inner}</svg>`, o);
/** 3D model rendered with three.js: { atoms: [{ el, p: [x,y,z], label? }], bonds: [[i, j, order]],
 * lonePairs: [{ on: i, dir: [x,y,z] }], height?, spin? }. */
export const Mol = (spec, o = {}) =>
  block('mol', `<div class="mol" data-spec='${esc(JSON.stringify(spec))}' style="height:${spec.height || 420}px"></div>`, o);
/** Answer options A–E. Each option gets id `${id}-A` ... for strike()/pick(). */
export const Opts = (items, o = {}) => {
  const id = o.id || `b${++auto}`;
  const cols = o.cols || (items.every((s) => s.length < 18) ? 5 : 1);
  const html = `<div class="opts" style="grid-template-columns:repeat(${cols},1fr)">${items.map((s, i) => {
    const L = LETTERS[i];
    return `<div class="opt" id="${id}-${L}"><span class="opt-l">${L}</span><span>${words(s)}</span></div>`;
  }).join('')}</div>`;
  return block('rows', html, { ...o, id });
};
// Ops. `at` is a fraction of the beat (0..1) or a phrase from the narration: the op fires when that phrase is said.
// A highlight fades after `hold` seconds (default 3) so the board never ends up all yellow; hold: Infinity keeps it.
const op = (kind, id, o = {}) => ({ kind: 'op', op: kind, id, at: o.at, dur: o.dur, hold: o.hold });
/** "Pause and try": after this beat's narration the board holds silently for `secs`, with a pause badge. */
export const pause = (secs = 4) => ({ kind: 'pause', secs });
export const hl = (id, o) => op('hl', id, o);
export const show = (id, o) => op('show', id, o);
export const strike = (id, o) => op('strike', id, o);
export const pick = (id, o) => op('pick', id, o);
export const dim = (id, o) => op('dim', id, o);

/** A beat: narration plus board changes. Narration markup: [[shown|spoken]] when the subtitle and the voice should
 * differ (formulas, symbols). */
export const B = (say, ...items) => ({ say, items: items.flat() });
/** A scene: a fresh board. layout: split (text left, figure right) | wide | half |
 * model (bigger right column). */
export const S = (title, layout, ...beats) => ({ title, layout, beats: beats.flat() });
