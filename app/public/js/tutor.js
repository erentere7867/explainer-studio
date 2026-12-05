// The tutor panel: one conversation about this question, beside the lesson. A turn sends the student's message with
// what is on the board (as text) and, when they circled something, a small picture of it; the reply streams back as
// JSON lines: text pieces (some marked "computed" by code or "unverified"), the tutor's marks as checked tags (drawn
// on the board as they arrive), and the end of the turn. Text is shown as a small, safe Markdown (bold, italics,
// lists) with $TeX$ through KaTeX, built element by element: nothing the model writes is parsed as HTML.
import katex from '/node_modules/katex/dist/katex.mjs';
import '/node_modules/katex/dist/contrib/mhchem.mjs';
import { h, icon, toast } from './dom.js';
import { friendly } from './store.js';
import { bboxOf } from './ink.js';
import { createQuiz } from './quiz.js';

// ── rendering a reply ──────────────────────────────────────────────────────────────────────────────────────────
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
  const text = pieces.map((p) => (p.flag ? `\u0000${marked.push(p) - 1}\u0000` : p.text)).join('');
  const numberEl = (p, child = p.text) => (p.flag === 'computed'
    ? h('span', { class: 'num computed', title: `Computed by code: ${p.expr}` }, child)
    : h('span', { class: 'num unverified', title: 'Not a value computed for this lesson: check it' }, child));
  const formula = (src, display) => {
    let flag = null;
    const plain = src.replace(/\u0000(\d+)\u0000/g, (_, i) => { const p = marked[+i]; if (!flag || p.flag === 'unverified') flag = p; return p.text; });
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
      : n.split(/\u0000(\d+)\u0000/).map((x, i) => (i % 2 ? numberEl(marked[+x]) : x)).filter((x) => x !== '')));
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

/** One line of text with its $TeX$ rendered (what was circled is quoted with its formulas). */
const inlineNodes = (text) => { const [p] = renderReply([{ text }]); return p ? [...p.childNodes] : []; };
/** "About: …" for what was circled: whole items only (cutting one could split a formula), then "…". */
const aboutLine = (items) => {
  const parts = [];
  for (const a of items) {
    const t = a.text || a.id;
    if (parts.length && [...parts, t].join(' · ').length > 160) { parts.push('…'); break; }
    parts.push(t);
  }
  return `About: ${parts.join(' · ')}`;
};

// ── the panel ──────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * board: the layer over the lesson (ink, marks, circle to ask, the screen as text); info(): where the student is now
 * ({ index, count, title, time, total, playing, building, said }, or null before the lesson plays); pause(): stops the
 * lesson while the student reads; onOpen / onClose: show and hide the panel; onChange(kind, request): add boards to
 * the lesson ('detour': after this board, 'slower': this board again).
 */
export function createTutorPanel({ jobId, part, board, info, pause, onOpen, onClose, onChange }) {
  const url = `/api/tutor/${jobId}/${part}`;
  let busy = false, circled = null, loaded = false, loading = null;

  const ctxText = h('span');
  const chat = h('div', { class: 'tutor-body', 'aria-live': 'polite' });
  const empty = h('div', { class: 'tutor-empty' },
    h('div', { class: 'avatar big' }, icon('sparkle')),
    h('h3', {}, 'Ask about anything on the board'),
    h('p', {}, 'Your tutor sees the board you are on and what you write, and shows you on the board.'),
    h('div', { class: 'suggest' }, ['Why this step?', 'Where does this number come from?', 'Give me a simpler picture'].map((s) =>
      h('button', { type: 'button', onclick: () => ask({ message: s }) }, s))));
  chat.append(empty);
  const box = h('textarea', { rows: 1, placeholder: 'Ask your tutor…', 'aria-label': 'Message the tutor',
    oninput: () => { box.style.height = 'auto'; box.style.height = `${Math.min(140, box.scrollHeight)}px`; update(); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'icon-btn send', type: 'button', 'aria-label': 'Send', onclick: () => send() }, icon('send'));
  const lostBtn = h('button', { class: 'lost', type: 'button', onclick: () => ask({ intent: 'lost' }) }, icon('help'), 'I didn’t understand here');
  const circleBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Circle something on the board to ask about it', title: 'Circle to ask',
    onclick: () => { board.arm(); toast('Draw a loop around what you want to ask about.'); } }, icon('lasso'));
  const chip = h('div', { class: 'about-chip', hidden: true });
  const chips = h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Ask the tutor to' },
    lostBtn,
    h('button', { type: 'button', onclick: () => quiz.start() }, icon('quiz'), 'Quiz me'),
    h('button', { type: 'button', onclick: () => onChange('detour', 'Show this another way.') }, icon('sparkle'), 'Another way'),
    h('button', { type: 'button', onclick: () => onChange('slower', 'This board, more slowly.') }, icon('clock'), 'Slower'));
  const el = h('aside', { class: 'tutor', 'aria-label': 'Tutor' },
    h('div', { class: 'tutor-head', onclick: (e) => { if (!e.target.closest('button')) onOpen(); } },
      h('span', { class: 'grab', onclick: () => el.classList.toggle('full') }),
      h('span', { class: 'avatar' }, icon('sparkle')),
      h('div', { class: 'who' }, h('b', {}, 'Tutor'), h('div', { class: 'sees' }, icon('eye'), ctxText)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Hide the tutor', onclick: () => onClose() }, icon('close'))),
    chat,
    h('div', { class: 'tutor-foot' }, chips, chip, h('div', { class: 'composer' }, circleBtn, box, sendBtn)));
  const update = () => { sendBtn.disabled = busy || !(box.value.trim() || circled); lostBtn.disabled = busy; };
  update();

  const scroll = () => requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; });
  const quiz = createQuiz({ chat, url, scroll, onDetour: (text) => onChange('detour', `I got this practice question wrong: ${text}`) });
  const bubble = (role) => {
    empty.remove();
    const body = h('div', { class: 'msg-body' });
    const m = h('div', { class: `msg ${role}` }, body);
    chat.append(m);
    return { m, body };
  };
  function userMessage(text, where, about) {
    const { m, body } = bubble('me');
    body.append(text);
    // "board 5 "…" at 4:12" -> "Board 5 · 4:12"
    const w = /^board (\d+) ".*" at ([\d:]+)$/.exec(where || '');
    if (about || w) m.append(h('div', { class: 'msg-ctx' }, ...(about ? inlineNodes(about) : [`Board ${w[1]} · ${w[2]}`])));
  }
  /** A tutor message: its pieces, its marks (which can be drawn again) and its offers (buttons). */
  function tutorMessage({ live = false } = {}) {
    const { m, body } = bubble('tutor');
    const pieces = [], marks = [], offers = h('div', { class: 'offers' });
    const again = h('button', { class: 'linkish', type: 'button', hidden: true, title: 'Draw these marks on the board again',
      onclick: () => { board.clearMarks(); setTimeout(() => marks.forEach((t) => board.mark(t)), 420); } }, icon('eye'), 'Show the marks again');
    m.append(offers, again);
    let done = !live;
    const draw = () => {
      body.replaceChildren(...renderReply(pieces));
      if (!done) body.append(pieces.length ? h('span', { class: 'caret' }) : h('span', { class: 'typing' }, h('i'), h('i'), h('i')));
      again.hidden = !marks.length || !done;
    };
    draw();
    return {
      add(e) {
        if (e.type === 'text') pieces.push(e);
        else if (e.name === 'offer') {
          offers.append(h('button', { class: 'btn soft sm offer', type: 'button', onclick: (ev) => { ev.currentTarget.disabled = true;
            if (e.attrs.kind === 'quiz') quiz.start(); else onChange(e.attrs.kind, e.body); } }, icon('sparkle'), e.body || 'Yes, show me'));
        } else if (e.name === 'clear') { if (live) board.clearMarks(); }
        else { marks.push(e); if (live) board.mark(e); } // drawn as it arrives, beside its words
        draw();
      },
      end(error) { done = true; draw(); if (error) body.append(h('p', { class: 'error' }, error)); scroll(); },
    };
  }

  /** The conversation so far. Called when the lesson plays; until the first boards are written the tutor has no
   * plan to work from, and a later call tries again. */
  async function load() {
    if (loaded) return;
    loading ||= (async () => {
      try {
        const r = await fetch(url);
        if (!r.ok) return;
        const turns = (await r.json()).turns;
        if (loaded) return;
        loaded = true;
        for (const t of turns) {
          if (t.role === 'user') userMessage(t.text, t.where, t.about);
          else { const msg = tutorMessage(); (t.shown || []).forEach((e) => msg.add(e)); msg.end(); }
        }
        scroll();
      } catch { /* offline: the next call tries again */ } finally { loading = null; }
    })();
    return loading;
  }

  /** "Check my work": the tutor reads the student's ink on this board and marks it. */
  function check() {
    if (!board.inkBox()) { toast('Write your working on the board first, with the Pencil (or turn on writing).'); return; }
    ask({ intent: 'check' });
  }

  /** A loop was drawn on the board around `items` (possibly nothing). */
  function circle(items, poly) {
    if (!items.length) { toast('Nothing on the board inside that loop. Draw it around a line, a number or a picture.'); return; }
    circled = { items, poly };
    onOpen();
    chip.hidden = false;
    chip.replaceChildren(icon('lasso'), h('div', { class: 'about-text' }, ...inlineNodes(aboutLine(items))),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Do not ask about this', onclick: () => { circled = null; chip.hidden = true; box.placeholder = 'Ask your tutor…'; update(); } }, icon('close')),
      h('button', { class: 'btn quiet sm explain', type: 'button', onclick: () => ask({ message: 'Explain this.' }) }, 'Explain this'));
    box.placeholder = 'Ask about it…';
    update();
    box.focus();
  }

  function send() { if (box.value.trim() || circled) ask({ message: box.value.trim() || 'Explain this.' }); }

  /** One turn: what the student asked, with the screen (and what they circled), streamed back. */
  async function ask({ message = '', intent = null }) {
    if (busy) return;
    const now = info();
    if (!now) { toast('The tutor joins as soon as the first board plays.'); return; }
    busy = true;
    update();
    onOpen();
    pause();
    board.clearMarks(); // the new answer draws its own
    const c = circled;
    circled = null; chip.hidden = true; box.value = ''; box.style.height = 'auto'; box.placeholder = 'Ask your tutor…';
    if (c) intent = 'circle';
    let screen = board.describe(now);
    if (c) screen += `\nThe student circled: ${c.items.map((a) => a.id).join(', ')}`; // their contents are listed above
    const where = `board ${now.index + 1} "${now.title}" at ${now.time}`, about = c ? aboutLine(c.items) : '';
    userMessage({ lost: 'I didn’t understand here', check: 'Check my work' }[intent] || message, where, about);
    const reply = tutorMessage({ live: true });
    scroll();
    let error = null;
    try {
      // A picture only when the turn needs one: what was circled, or the student's work.
      const image = c ? await board.picture(bboxOf(c.poly), c.poly) : intent === 'check' ? await board.picture(board.inkBox()) : null;
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: intent === 'lost' || intent === 'check' ? '' : message, intent, screen, where, about, image }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The tutor could not answer just now.');
      // JSON lines, as they arrive.
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const e = JSON.parse(line);
          if (e.type === 'error') throw new Error(e.error);
          if (e.type === 'text' || e.type === 'tag') { reply.add(e); scroll(); }
        }
      }
      loaded = true;
    } catch (e) { error = friendly(e); }
    reply.end(error);
    busy = false;
    update();
  }

  /** A line from the app in the conversation (a change being made); returns it, to be updated. */
  function note(...nodes) {
    empty.remove();
    const el = h('div', { class: 'msg system' }, ...nodes);
    chat.append(el);
    scroll();
    return el;
  }

  return {
    el, load, circle, check, note, scroll,
    /** What the tutor sees, kept up to date with the lesson. */
    setContext(title, said) { ctxText.textContent = title ? `Sees ${title.charAt(0).toLowerCase()}${title.slice(1)}` : ''; const sees = el.querySelector('.sees'); sees.hidden = !title; sees.title = said ? `Saying: “${said}”` : ''; },
    quiz: () => quiz.start(),
  };
}
