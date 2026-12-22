import katex from 'katex';
import 'katex/contrib/mhchem';
import { createLruCache } from './shared/fs.mjs';
import { raised } from './shared/speech.mjs';
import { LETTERS, escapeHtml, splitMath } from './shared/text.mjs';

const texCache = createLruCache(2048);
const wordsCache = createLruCache(2048);

export const COLORS = { blue: '#4cb4ff', orange: '#ff9a3d', green: '#3fe29b', purple: '#cf8cff', grey: '#a9a9a4', yellow: '#ffd84a', pink: '#ff6b98' };
const macros = Object.fromEntries(Object.entries(COLORS).map(([k, v]) => [`\\${k}`, `\\textcolor{${v.replace('#', '##')}}{#1}`]));

export const tex = (src, display = false) => texCache.getOrSet(`${display ? 1 : 0}:${src}`,
  () => katex.renderToString(src.replace(/=\s*\?/g, '= {}\\,?'), { displayMode: display, throwOnError: true, strict: false, trust: false, macros: { ...macros } }));

const STYLE_KEYS = { '**': 'b', '==': 'y', __: 'c', '~~': 'p', '^^': 'g' };

// Maths typed as plain text ("E_peak = 1.9 × 10^-9") is set as it would be written.
const typeset = (text) => splitMath(text).map((p, i) => (i % 2 ? p : raised(p).replace(/(?<![\w\\])([A-Za-z])_([A-Za-z0-9]{1,8})(?![\w])/g, (_, a, b) => `$${a}_{${/^[A-Za-z]{2,}$/.test(b) ? `\\text{${b}}` : b}}$`))).join('');

export function words(src) {
  const key = typeset(String(src ?? ''));
  return wordsCache.getOrSet(key, () => {
    const out = [], style = { b: false, y: false, c: false, p: false, g: false };
    const re = /\{([a-z]*)(?:#([\w-]+))?\||\}|\*\*|==|__|~~|\^\^|\n|[^\s*=_~^{}|]+|[*=_~^{}|]|\s+/g;
    const word = (html) => out.push(`<span class="${['w', ...Object.keys(style).filter((k) => style[k])].join(' ')}">${html}</span>`);
    splitMath(key).forEach((part, i) => {
      if (i % 2) { const d = part.startsWith('$$') ? 2 : 1; word(tex(part.slice(d, -d))); return; }
      for (const m of part.matchAll(re)) {
        const t = m[0];
        if (t.startsWith('{') && t.endsWith('|')) out.push(`<span class="seg ${m[1] || ''}"${m[2] ? ` id="${m[2]}"` : ''}>`);
        else if (t === '}') out.push('</span>');
        else if (STYLE_KEYS[t]) style[STYLE_KEYS[t]] = !style[STYLE_KEYS[t]];
        else if (t === '\n') out.push('<br>');
        else if (/^\s+$/.test(t)) out.push(' ');
        else word(escapeHtml(t.replace(/\\\$/g, '$')));
      }
    });
    return out.join('').replace(/ (<span class="w[^"]*">[.,;:!?)]<\/span>)/g, '$1');
  });
}

let auto = 0;
const block = (rev, html, o = {}) => ({ kind: 'block', rev, html, id: o.id || `b${++auto}`, to: o.to || 'L', at: o.at, dur: o.dur, over: o.over, cls: o.cls || '', style: o.style || '' });

export const T = (s, o = {}) => block('words', `<p class="txt">${words(s)}</p>`, o);
export const H = (s, o = {}) => block('words', `<h2>${words(s)}</h2>`, o);
export const Note = (s, o = {}) => block('words', `<p class="note">${words(s)}</p>`, o);
export const M = (src, o = {}) => block('wipe', `<div class="math">${tex(src, true)}</div>`, o);
export const List = (items, o = {}) => block('words', `<ul class="list">${items.map((s) => `<li>${words(s)}</li>`).join('')}</ul>`, o);
export const Box = (kind, title, s, o = {}) => block('words', `<div class="box ${kind}"><div class="box-t">${words(title)}</div><p>${words(s)}</p></div>`, o);
export const Table = (rows, o = {}) => block('rows', `<table class="tbl">${rows.map((r, i) => `<tr class="row">${r.map((c) => (i ? `<td>${words(c)}</td>` : `<th>${words(c)}</th>`)).join('')}</tr>`).join('')}</table>`, o);
export const Code = (lines, o = {}) => block('rows', `<pre class="code">${lines.map((l) => `<div class="row">${String(l).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') || ' '}</div>`).join('')}</pre>`, o);
export const Svg = (w, h, inner, o = {}) => {
  const frames = o.frames ? ` data-frames='${escapeHtml(JSON.stringify(o.frames))}' data-code='${escapeHtml(o.code || '')}'` : '';
  return block('draw', `<svg class="svg"${frames} viewBox="0 0 ${w} ${h}" style="width:${w * (o.scale || 1.6)}px">${inner}</svg>`, o);
};
export const Mol = (spec, o = {}) => block('mol', `<div class="mol" data-spec='${escapeHtml(JSON.stringify(spec))}' style="height:${spec.height || 420}px"></div>`, o);
export const Opts = (items, o = {}) => {
  const id = o.id || `b${++auto}`, cols = o.cols || (items.every((s) => s.length < 18) ? 5 : 1);
  return block('rows', `<div class="opts" style="grid-template-columns:repeat(${cols},1fr)">${items.map((s, i) => `<div class="opt" id="${id}-${LETTERS[i]}"><span class="opt-l">${LETTERS[i]}</span><span>${words(s)}</span></div>`).join('')}</div>`, { ...o, id });
};

const op = (kind, id, o = {}) => ({ kind: 'op', op: kind, id, at: o.at, dur: o.dur, hold: o.hold });
export const pause = (secs = 4) => ({ kind: 'pause', secs });
export const hl = (id, o) => op('hl', id, o);
export const show = (id, o) => op('show', id, o);
export const strike = (id, o) => op('strike', id, o);
export const pick = (id, o) => op('pick', id, o);
export const dim = (id, o) => op('dim', id, o);
export const B = (say, ...items) => ({ say, items: items.flat() });
export const S = (title, layout, ...beats) => ({ title, layout, beats: beats.flat() });
