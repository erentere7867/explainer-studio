// Safe Markdown + $TeX$ renderer for tutor, quiz, agent, and cheat sheet text (DOM elements only, never HTML).
import { raised } from '/engine/shared/text.mjs';
import { setMath } from './katex.js';
import { h } from './dom.js';

// A formula is typeset once and copied after that: an answer that streams in is rendered again for every few words.
// shortcut: 200 are kept, then it starts over; one list with more than that would typeset them again at every step.
const typeset = new Map();
function tex(src, display = false) {
  const key = `${display} ${src}`;
  if (!typeset.has(key)) {
    const span = h('span', { class: display ? 'tex display' : 'tex' });
    setMath(src, span, { throwOnError: false, displayMode: display, trust: false, strict: false, maxSize: 20, maxExpand: 200 });
    if (!globalThis.katex) return span; // still its source: this very one is set when KaTeX is here
    if (typeset.size >= 200) typeset.clear();
    typeset.set(key, span);
  }
  return typeset.get(key).cloneNode(true);
}

export function renderReply(pieces) {
  const marked = [];
  const clean = (s) => String(s ?? '').replace(/\u0000/g, '');
  // Formulas also come as \[…\] and \(…\), or spread over lines.
  const text = pieces.map((p) => (p.flag ? `\u0000${marked.push({ ...p, text: clean(p.text) }) - 1}\u0000` : clean(p.text))).join('')
    .replace(/\\\[([\s\S]+?)\\\]/g, '$$$$$1$$$$').replace(/\\\((.+?)\\\)/g, '$$$1$$').replace(/\$\$[^$]+\$\$/g, (m) => m.replace(/\s*\n\s*/g, ' '));
  const numberEl = (p, child = p.text) => (p.flag === 'unverified' ? h('span', { class: 'num unverified', title: 'Double-check this number' }, child) : child);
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
      if (m.index > at) out.push(raised(s.slice(at, m.index)));
      out.push(m[1] !== undefined ? formula(m[1], true) : m[2] !== undefined ? formula(m[2], false)
        : m[3] !== undefined ? h('b', {}, ...inline(m[3])) : m[4] !== undefined ? h('i', {}, ...inline(m[4])) : h('code', {}, m[5]));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(raised(s.slice(at)));
    return out.flatMap((n) => (typeof n !== 'string' ? [n] : n.split(/\u0000(\d+)\u0000/).map((x, i) => (i % 2 ? (marked[+x] ? numberEl(marked[+x]) : '') : x)).filter((x) => x !== '')));
  };
  const blocks = [];
  let list = null, code = null; // the code block we are in: { el, indent }
  for (const line of text.split('\n')) {
    const fence = /^(\s*)```/.exec(line);
    if (code && !fence) { code.el.append(`${line.replace(/\u0000(\d+)\u0000/g, (_, i) => marked[+i]?.text ?? '').replace(new RegExp(`^\\s{0,${code.indent}}`), '')}\n`); continue; }
    if (fence) { list = null; if (code) code = null; else { code = { el: h('code'), indent: fence[1].length }; blocks.push(h('pre', {}, code.el)); } continue; }
    const head = /^\s*#{1,6}\s+(.+)$/.exec(line);
    if (head) { list = null; blocks.push(h('p', {}, h('b', {}, ...inline(head[1]))), null); continue; }
    const li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      const n = Number(/^\s*(\d+)/.exec(line)?.[1]);
      if (!list) blocks.push(list = n ? h('ol', { start: n }) : h('ul'));
      list.append(h('li', {}, ...inline(li[1])));
      continue;
    }
    if (list && /^\s{2,}\S|^\$\$/.test(line)) { list.lastChild.append(' ', ...inline(line.trim())); continue; } // it belongs to the point above it
    list = null;
    const last = blocks.at(-1), row = /^\s*\|(.+)\|\s*$/.exec(line)?.[1].split('|');
    if (row) { // a table: its first row is the head, the line under it only says so
      const rule = row.every((c) => /^\s*:?-+:?\s*$/.test(c)), table = last?.className === 'table' ? last.firstChild : null;
      if (!table) blocks.push(h('div', { class: 'table' }, h('table', {}, h('tr', {}, row.map((c) => h('th', {}, ...inline(c.trim())))))));
      else if (!rule) table.append(h('tr', {}, row.map((c) => h('td', {}, ...inline(c.trim())))));
      continue;
    }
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

function splitParagraphs(pieces) {
  const merged = [];
  for (const p of pieces) {
    const prev = merged.at(-1);
    if (p && !p.flag && prev && !prev.flag && typeof p.text === 'string' && typeof prev.text === 'string') {
      merged[merged.length - 1] = { ...prev, text: prev.text + p.text };
    } else merged.push(p);
  }
  const out = [[]];
  let inDisplay = false, inCode = false;
  for (const p of merged) {
    if (p.flag || typeof p.text !== 'string') { out.at(-1).push(p); continue; }
    for (const part of p.text.split(/(\n[ \t]*\n+)/)) {
      if (!part) continue;
      if (/^\n[ \t]*\n+$/.test(part) && !inDisplay && !inCode) { if (out.at(-1).length) out.push([]); }
      else {
        if ((part.match(/\$\$/g) || []).length % 2) inDisplay = !inDisplay;
        if ((part.match(/```/g) || []).length % 2) inCode = !inCode;
        out.at(-1).push({ ...p, text: part });
      }
    }
  }
  return out.filter((b) => b.some((x) => x.flag || x.text?.trim()));
}

/** Turns the nodes `olds` of `parent` into `news`, touching only what differs. Returns the nodes that now stand there. */
function patch(parent, olds, news) {
  for (const x of olds.slice(news.length)) x.remove();
  return news.map((b, i) => {
    const a = olds[i];
    if (!a) return parent.appendChild(b);
    if (a.isEqualNode(b)) return a;
    if (a.nodeType === Node.TEXT_NODE && b.nodeType === Node.TEXT_NODE) {
      if (b.data.startsWith(a.data)) a.appendData(b.data.slice(a.data.length)); // keeps what the student has selected
      else a.data = b.data;
      return a;
    }
    if (a.nodeType === Node.TEXT_NODE || a.classList.contains('tex') || !a.cloneNode(false).isEqualNode(b.cloneNode(false))) { a.replaceWith(b); return b; }
    patch(a, [...a.childNodes], [...b.childNodes]);
    return a;
  });
}

/** Coalesces streaming updates on rAF. Only the paragraphs that changed are rendered, and only what changed in them is redrawn. */
export function createStreamRenderer(container, renderFn = renderReply) {
  let shown = [], raf = 0, last = null; // `shown`: each paragraph and its nodes
  function drawNow(pieces, { onDraw = null } = {}) {
    const chunks = splitParagraphs(pieces).map((chunk) => ({ chunk, sig: JSON.stringify(chunk) }));
    let same = 0;
    while (same < shown.length && shown[same].sig === chunks[same]?.sig) same++;
    const fresh = chunks.slice(same).map(({ chunk, sig }) => ({ sig, nodes: renderFn(chunk) }));
    const nodes = patch(container, shown.slice(same).flatMap((x) => x.nodes), fresh.flatMap((x) => x.nodes));
    for (const x of fresh) x.nodes = nodes.splice(0, x.nodes.length);
    shown = [...shown.slice(0, same), ...fresh];
    onDraw?.();
  }
  return {
    update(pieces, opts = {}) {
      last = [pieces, opts];
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; const cur = last; last = null; if (cur) drawNow(cur[0], cur[1]); });
    },
    flush(pieces, opts = {}) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      last = null;
      drawNow(pieces, opts);
    },
    cancel() { if (raf) { cancelAnimationFrame(raf); raf = 0; } last = null; },
  };
}
