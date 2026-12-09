// Safe Markdown + $TeX$ renderer for tutor, quiz, agent, and cheat sheet text (DOM elements only, never HTML).
import katex from '/node_modules/katex/dist/katex.mjs';
import '/node_modules/katex/dist/contrib/mhchem.mjs';
import { h } from './dom.js';

function tex(src, display = false) {
  const span = h('span', { class: display ? 'tex display' : 'tex' });
  katex.render(src, span, { throwOnError: false, displayMode: display, trust: false, strict: false, maxSize: 20, maxExpand: 200 });
  return span;
}

export function renderReply(pieces) {
  const marked = [];
  const clean = (s) => String(s ?? '').replace(/\u0000/g, '');
  const text = pieces.map((p) => (p.flag ? `\u0000${marked.push({ ...p, text: clean(p.text) }) - 1}\u0000` : clean(p.text))).join('');
  const numberEl = (p, child = p.text) => h('span', {
    class: p.flag === 'computed' ? 'num computed' : 'num unverified',
    title: p.flag === 'computed' ? `Computed by code: ${p.expr}` : 'Not a value computed for this lesson: check it',
  }, child);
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
    let at = 0;
    for (const m of s.matchAll(/\$\$([^$]+)\$\$|\$([^$\n]+)\$|\*\*([^*]+)\*\*|\*([^*\n]+)\*|`([^`]+)`/g)) {
      if (m.index > at) out.push(s.slice(at, m.index));
      out.push(m[1] !== undefined ? formula(m[1], true) : m[2] !== undefined ? formula(m[2], false)
        : m[3] !== undefined ? h('b', {}, ...inline(m[3])) : m[4] !== undefined ? h('i', {}, ...inline(m[4])) : h('code', {}, m[5]));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(s.slice(at));
    return out.flatMap((n) => (typeof n !== 'string' ? [n] : n.split(/\u0000(\d+)\u0000/).map((x, i) => (i % 2 ? (marked[+x] ? numberEl(marked[+x]) : '') : x)).filter((x) => x !== '')));
  };
  const blocks = [];
  let list = null;
  for (const line of text.split('\n')) {
    const li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      if (!list) blocks.push(list = h(/^\s*\d/.test(line) ? 'ol' : 'ul'));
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

export const inlineReply = (text) => {
  const [p] = renderReply([{ text }]);
  return p ? [...p.childNodes] : [text];
};
