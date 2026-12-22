// Safe Markdown + $TeX$ renderer for tutor, quiz, agent, and cheat sheet text (DOM elements only, never HTML).
import { raised } from '../../../engine/shared/speech.mjs';
import katex from './katex.js';
import { h } from './dom.js';

function tex(src, display = false) {
  const span = h('span', { class: display ? 'tex display' : 'tex' });
  katex.render(src, span, { throwOnError: false, displayMode: display, trust: false, strict: false, maxSize: 20, maxExpand: 200 });
  return span;
}

export function renderReply(pieces) {
  const marked = [];
  const clean = (s) => String(s ?? '').replace(/\u0000/g, '');
  // Formulas also come as \[…\] and \(…\), or spread over lines.
  const text = pieces.map((p) => (p.flag ? `\u0000${marked.push({ ...p, text: clean(p.text) }) - 1}\u0000` : clean(p.text))).join('')
    .replace(/\\\[([\s\S]+?)\\\]/g, '$$$$$1$$$$').replace(/\\\((.+?)\\\)/g, '$$$1$$').replace(/\$\$[^$]+\$\$/g, (m) => m.replace(/\s*\n\s*/g, ' '));
  const numberEl = (p, child = p.text) => h('span', {
    class: p.flag === 'computed' ? 'num computed' : 'num unverified',
    title: p.flag === 'computed' ? `Verified: ${p.expr}` : 'Not a value computed for this lesson: check it',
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
      if (m.index > at) out.push(raised(s.slice(at, m.index)));
      out.push(m[1] !== undefined ? formula(m[1], true) : m[2] !== undefined ? formula(m[2], false)
        : m[3] !== undefined ? h('b', {}, ...inline(m[3])) : m[4] !== undefined ? h('i', {}, ...inline(m[4])) : h('code', {}, m[5]));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(raised(s.slice(at)));
    return out.flatMap((n) => (typeof n !== 'string' ? [n] : n.split(/\u0000(\d+)\u0000/).map((x, i) => (i % 2 ? (marked[+x] ? numberEl(marked[+x]) : '') : x)).filter((x) => x !== '')));
  };
  const blocks = [];
  let list = null;
  for (const line of text.split('\n')) {
    const li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      const n = Number(/^\s*(\d+)/.exec(line)?.[1]);
      if (!list) blocks.push(list = n ? h('ol', { start: n }) : h('ul'));
      list.append(h('li', {}, ...inline(li[1])));
      continue;
    }
    if (list && /^\s{2,}\S|^\$\$/.test(line)) { list.lastChild.append(' ', ...inline(line.trim())); continue; } // it belongs to the point above it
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

function splitParagraphs(pieces) {
  const merged = [];
  for (const p of pieces) {
    const prev = merged.at(-1);
    if (p && !p.flag && prev && !prev.flag && typeof p.text === 'string' && typeof prev.text === 'string') {
      merged[merged.length - 1] = { ...prev, text: prev.text + p.text };
    } else merged.push(p);
  }
  const out = [[]];
  let inDisplay = false;
  for (const p of merged) {
    if (p.flag || typeof p.text !== 'string') { out.at(-1).push(p); continue; }
    for (const part of p.text.split(/(\n[ \t]*\n+)/)) {
      if (!part) continue;
      if (/^\n[ \t]*\n+$/.test(part) && !inDisplay) { if (out.at(-1).length) out.push([]); }
      else {
        if ((part.match(/\$\$/g) || []).length % 2) inDisplay = !inDisplay;
        out.at(-1).push({ ...p, text: part });
      }
    }
  }
  return out.filter((b) => b.some((x) => x.flag || x.text?.trim()));
}

/** Coalesces streaming updates on rAF and keeps completed paragraphs mounted without re-running KaTeX. */
export function createStreamRenderer(container, renderFn = renderReply) {
  const committed = [];
  let tailNodes = [], raf = 0, last = null;
  const clearTail = () => { for (const n of tailNodes) n.remove(); tailNodes = []; };
  const dropFrom = (i) => {
    for (const entry of committed.splice(i)) for (const n of entry.nodes) n.remove();
  };
  function drawNow(pieces, { live = false, trailing = null, onDraw = null } = {}) {
    const chunks = splitParagraphs(pieces);
    const freezeLimit = live ? Math.max(0, chunks.length - 1) : chunks.length;
    clearTail();
    let mismatch = -1;
    for (let i = 0; i < freezeLimit; i++) {
      const sig = JSON.stringify(chunks[i]);
      if (committed[i]?.sig !== sig) { mismatch = i; break; }
    }
    if (mismatch >= 0) dropFrom(mismatch);
    else if (committed.length > freezeLimit) dropFrom(freezeLimit);
    for (let i = committed.length; i < freezeLimit; i++) {
      const nodes = renderFn(chunks[i]);
      committed.push({ sig: JSON.stringify(chunks[i]), nodes });
      container.append(...nodes);
    }
    const active = live && chunks.length > freezeLimit ? renderFn(chunks[chunks.length - 1]) : [];
    tailNodes = [...active, ...(trailing ? (Array.isArray(trailing) ? trailing : [trailing]) : [])];
    container.append(...tailNodes);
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
