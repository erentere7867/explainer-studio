// The tutor panel: the conversation about this question, streamed. The server sends JSON lines: text pieces (some
// marked "computed" by code or "unverified"), the tutor's marks as checked tags (drawn on the board as they arrive),
// and the end of the turn. Text is shown as a small, safe Markdown (bold, italics, lists) with $TeX$ through KaTeX,
// built element by element: nothing the model writes is ever parsed as HTML.
import katex from '/node_modules/katex/dist/katex.mjs';
import { h, icon } from './dom.js';

let mhchem = null;
const loadChem = () => (mhchem ||= import('/node_modules/katex/dist/contrib/mhchem.mjs').catch(() => null));

function tex(src, display = false) {
  const span = h('span', { class: display ? 'tex display' : 'tex' });
  try { katex.render(src, span, { throwOnError: false, displayMode: display, trust: false, strict: false, maxSize: 20, maxExpand: 200 }); }
  catch { span.textContent = src; }
  return span;
}

// Numbers the server marked (computed / unverified) inside the text being rendered: \u0000<i>\u0000 placeholders.
let marked = [];
/** TeX with marked numbers in it: the numbers go back into the TeX; an unverified one marks the whole formula. */
function texMarked(src, display) {
  let bad = false, calc = null;
  const plain = src.replace(/\u0000(\d+)\u0000/g, (_, i) => { const p = marked[+i]; if (p.flag === 'unverified') bad = true; else calc = p; return p.text; });
  const t = tex(plain, display);
  if (bad) return h('span', { class: 'num unverified', title: 'Contains a value not computed for this lesson: check it' }, t);
  if (calc) return h('span', { class: 'num computed', title: `Computed by code: ${calc.expr}` }, t);
  return t;
}
/** Inline Markdown: **bold**, *italic*, `code`, $tex$. Returns DOM nodes. */
function inline(s) {
  const out = [];
  const re = /\$\$([^$]+)\$\$|\$([^$\n]+)\$|\*\*([^*]+)\*\*|\*([^*\n]+)\*|`([^`]+)`/g;
  let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    if (m[1] !== undefined) out.push(texMarked(m[1], true));
    else if (m[2] !== undefined) out.push(texMarked(m[2]));
    else if (m[3] !== undefined) out.push(h('b', {}, ...inline(m[3])));
    else if (m[4] !== undefined) out.push(h('i', {}, m[4]));
    else out.push(h('code', {}, m[5]));
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}

/**
 * A reply's pieces -> paragraphs and lists. Pieces carry flags (computed, unverified); a flagged piece is wrapped so
 * the student can see which numbers were computed by code and which were not checked.
 */
export function renderReply(pieces) {
  // Join the plain text, keeping flagged pieces as placeholders that survive the Markdown pass.
  const flagged = [];
  let text = '';
  for (const p of pieces) {
    if (p.flag) { flagged.push(p); text += `\u0000${flagged.length - 1}\u0000`; } else text += p.text;
  }
  marked = flagged;
  const withFlags = (s) => inline(s).flatMap((n) => {
    if (typeof n !== 'string') return [n];
    return n.split(/\u0000(\d+)\u0000/).map((x, i) => {
      if (i % 2 === 0) return x;
      const p = flagged[+x];
      return p.flag === 'computed'
        ? h('span', { class: 'num computed', title: `Computed by code: ${p.expr}` }, p.text)
        : h('span', { class: 'num unverified', title: 'Not a value computed for this lesson: check it' }, p.text);
    }).filter((x) => x !== '');
  });
  const blocks = [];
  let list = null;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      if (!list) { list = h(/^\s*\d/.test(line) ? 'ol' : 'ul', {}); blocks.push(list); }
      list.append(h('li', {}, ...withFlags(li[1])));
      continue;
    }
    list = null;
    if (!line.trim()) { blocks.push(null); continue; }
    const last = blocks.at(-1);
    if (last && last.tagName === 'P') last.append(' ', ...withFlags(line));
    else blocks.push(h('p', {}, ...withFlags(line)));
  }
  return blocks.filter(Boolean);
}

const MARK_NAMES = { circle: 'circled', underline: 'underlined', box: 'boxed', highlight: 'highlighted', arrow: 'drew an arrow', tick: 'ticked', cross: 'crossed', note: 'wrote' };

export function createTutor({ api, board, chat, emptyState, onOffer, onBusy }) {
  let busy = false;

  function bubble(role) {
    const body = h('div', { class: 'msg-body' });
    const el = h('div', { class: `msg ${role}` }, body);
    emptyState?.remove();
    chat.append(el);
    return { el, body };
  }
  const scroll = () => { chat.scrollTop = chat.scrollHeight; requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; }); };

  /** A finished or streaming tutor message: its pieces, its marks (to show again), its offers. */
  function tutorMessage(events, { live = false } = {}) {
    const m = bubble('tutor');
    const pieces = [], tags = [], offers = [];
    const foot = h('div', { class: 'msg-foot' });
    const redraw = () => {
      m.body.replaceChildren(...renderReply(pieces));
      if (live && !done) m.body.append(h('span', { class: 'caret' }));
      foot.replaceChildren(
        ...offers.map((o) => h('button', { class: 'btn soft sm offer', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; onOffer?.(o.attrs.kind, o.body); } }, icon('sparkle'), o.body || 'Yes, show me')),
        tags.length ? h('button', { class: 'linkish', type: 'button', title: 'Draw these marks on the board again', onclick: () => { board.clearMarks(); setTimeout(() => tags.forEach((t) => board.mark(t)), 420); } },
          icon('eye'), 'Show the marks again') : null);
      if (!foot.parentNode && (offers.length || tags.length)) m.el.append(foot);
    };
    let done = !live;
    const add = (e) => {
      if (e.type === 'text') pieces.push(e);
      else if (e.type === 'tag' && e.name === 'offer') offers.push(e);
      else if (e.type === 'tag' && e.name !== 'calc') {
        tags.push(e);
        if (live) board.mark(e); // drawn the moment it arrives, in step with the words around it
      }
    };
    events.forEach(add);
    redraw();
    return { add(e) { add(e); redraw(); scroll(); }, end() { done = true; redraw(); }, el: m.el, body: m.body };
  }

  function userMessage(text, extra) {
    const m = bubble('me');
    m.body.append(text);
    // Where the student was ("board 5 \"...\" at 4:12" -> "Board 5 · 4:12"), or what they circled.
    const where = /^board (\d+) ".*" at ([\d:]+)$/.exec(extra || '');
    if (where) m.el.append(h('div', { class: 'msg-ctx' }, `Board ${where[1]} · ${where[2]}`));
    else if (extra) m.el.append(h('div', { class: 'msg-ctx' }, ...inline(extra)));
    scroll();
  }

  async function load() {
    try {
      const { turns } = await api('GET');
      for (const t of turns) {
        if (t.role === 'user') userMessage(t.text, t.where);
        else tutorMessage(t.shown || [{ type: 'text', text: t.text.replace(/<[^>]*>/g, '') }]);
      }
      scroll();
    } catch {}
  }

  /** One turn: what the student asked, with the screen, streamed back. */
  async function send({ message = '', intent = null, label, about = null, image = null, info }) {
    if (busy) return;
    busy = true; onBusy?.(true);
    userMessage(label || message, about);
    const reply = tutorMessage([], { live: true });
    reply.body.append(h('span', { class: 'typing' }, h('i'), h('i'), h('i')));
    try {
      const res = await api('POST', { message, intent, screen: info.screen, where: info.where, image });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `the tutor could not answer (${res.status})`);
      }
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.type === 'error') throw new Error(e.error);
          if (e.type !== 'done' && e.type !== 'dropped') reply.add(e);
        }
      }
      reply.end();
    } catch (e) {
      reply.end();
      reply.body.append(h('p', { class: 'error' }, e.message));
    } finally {
      busy = false; onBusy?.(false);
      scroll();
    }
  }

  loadChem();
  return { load, send, get busy() { return busy; }, userMessage };
}
