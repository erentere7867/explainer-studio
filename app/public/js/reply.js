// Safe rendering of tutor and quiz markdown: bold, italics, lists and $TeX$, built element by element (never HTML).
import katex from '/node_modules/katex/dist/katex.mjs';
import '/node_modules/katex/dist/contrib/mhchem.mjs';
import { h } from './dom.js';

function tex(src, display = false) {
  const span = h('span', { class: display ? 'tex display' : 'tex' });
  katex.render(src, span, { throwOnError: false, displayMode: display, trust: false, strict: false, maxSize: 20, maxExpand: 200 });
  return span;
}

/**
 * A reply's pieces -> paragraphs and lists. Pieces the server marked (a number computed by code, or one it could not
 * trace) stand in the text as \u0000<i>\u0000 while the Markdown is read, so a mark survives inside bold text or a
 * formula; a formula with an unverified number in it is marked as a whole.
 */
export function renderReply(pieces) {
  const marked = [];
  const clean = (s) => String(s ?? '').replace(/\u0000/g, '');
  const text = pieces.map((p) => (p.flag ? `\u0000${marked.push({ ...p, text: clean(p.text) }) - 1}\u0000` : clean(p.text))).join('');
  const numberEl = (p, child = p.text) => (p.flag === 'computed'
    ? h('span', { class: 'num computed', title: `Computed by code: ${p.expr}` }, child)
    : h('span', { class: 'num unverified', title: 'Not a value computed for this lesson: check it' }, child));
  const formula = (src, display) => {
    let flag = null;
    const plain = src.replace(/\u0000(\d+)\u0000/g, (_, i) => {
      const p = marked[+i];
      if (!p) return '';
      if (!flag || p.flag === 'unverified') flag = p;
      return p.text;
    });
    return flag ? numberEl(flag, tex(plain, display)) : tex(plain, display);
  };
  const inline = (s) => {
    const out = [];
    const re = /\$\$([^$]+)\$\$|\$([^$\n]+)\$|\*\*([^*]+)\*\*|\*([^*\n]+)\*|`([^`]+)`/g;
    let at = 0;
    for (const m of s.matchAll(re)) {
      if (m.index > at) out.push(s.slice(at, m.index));
      if (m[1] !== undefined) out.push(formula(m[1], true));
      else if (m[2] !== undefined) out.push(formula(m[2], false));
      else if (m[3] !== undefined) out.push(h('b', {}, ...inline(m[3])));
      else if (m[4] !== undefined) out.push(h('i', {}, ...inline(m[4])));
      else out.push(h('code', {}, m[5]));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(s.slice(at));
    // Marked numbers left in plain text.
    return out.flatMap((n) => (typeof n !== 'string' ? [n]
      : n.split(/\u0000(\d+)\u0000/).map((x, i) => (i % 2 ? (marked[+x] ? numberEl(marked[+x]) : '') : x)).filter((x) => x !== '')));
  };
  const blocks = [];
  let list = null;
  for (const line of text.split('\n')) {
    const li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      if (!list) blocks.push(list = h(/^\s*\d/.test(line) ? 'ol' : 'ul', {}));
      list.append(h('li', {}, ...inline(li[1])));
      continue;
    }
    list = null;
    const last = blocks.at(-1);
    if (!line.trim()) blocks.push(null);
    else if (last?.tagName === 'P') last.append(' ', ...inline(line));
    else blocks.push(h('p', {}, ...inline(line)));
  }
  return blocks.filter(Boolean);
}

