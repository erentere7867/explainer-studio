// The tutor panel: one conversation about this question, beside the lesson. A turn sends the student's message with
// what is on the board (as text) and, when they circled something, a small picture of it; the reply streams back as
// JSON lines: text pieces (some marked "computed" by code or "unverified"), the tutor's marks as checked tags (drawn
// on the board as they arrive), and the end of the turn. Text is shown as a small, safe Markdown (bold, italics,
// lists) with $TeX$ through KaTeX, built element by element: nothing the model writes is parsed as HTML.
import { h, icon, scribble, toast } from './dom.js';
import { friendly } from './store.js';
import { bboxOf } from './ink.js';
import { quizCard } from './quiz.js';
import { renderReply } from './reply.js';

const TUTOR_MODE_KEY = 'es-tutor-mode';
function readTutorMode() {
  try {
    const v = localStorage.getItem(TUTOR_MODE_KEY);
    return v === 'guided' || v === 'direct' ? v : 'direct';
  } catch { return 'direct'; }
}

/** Downscales a handwritten photo client-side so uploads stay fast and within the 1.2 MB tutor image cap. */
async function compressWorkPhoto(file) {
  const srcUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Could not read this image.'));
      i.src = srcUrl;
    });
    const maxEdge = 1400;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const hPx = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = hPx;
    canvas.getContext('2d').drawImage(img, 0, 0, w, hPx);
    for (const q of [0.84, 0.72, 0.58]) {
      const dataUrl = canvas.toDataURL('image/jpeg', q);
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      if (base64.length < 1_050_000 || q === 0.58) return { base64, mime: 'image/jpeg', previewUrl: dataUrl };
    }
  } finally {
    URL.revokeObjectURL(srcUrl);
  }
}

function expandCalcPieces(pieces) {
  const out = [];
  const re = /<calc(?:\s+expr="([^"]*)")?\s*>([\s\S]*?)<\/calc>/g;
  for (const p of pieces) {
    if (p.flag || !p.text || !p.text.includes('<calc')) { out.push(p); continue; }
    let at = 0;
    for (const m of p.text.matchAll(re)) {
      if (m.index > at) out.push({ ...p, text: p.text.slice(at, m.index) });
      out.push({ type: 'text', text: m[2], flag: 'computed', expr: m[1] || 'Computed' });
      at = m.index + m[0].length;
    }
    if (at < p.text.length) out.push({ ...p, text: p.text.slice(at) });
  }
  return out;
}

function renderTutorPieces(pieces) {
  const nodes = renderReply(expandCalcPieces(pieces));
  for (const rootNode of nodes) {
    if (!(rootNode instanceof Element)) continue;
    const calcEls = rootNode.matches('.num.computed') ? [rootNode] : [...rootNode.querySelectorAll('.num.computed')];
    for (const el of calcEls) {
      el.classList.add('calc-val');
      const raw = el.getAttribute('title') || '';
      const expr = raw.startsWith('Computed by code: ') ? raw.slice('Computed by code: '.length) : raw;
      el.setAttribute('title', expr && expr !== 'undefined' ? expr : 'Computed');
    }
  }
  return nodes;
}

function createTutorQuiz({ chat, url, scroll, onDetour }) {
  let busy = false;
  const post = async (path, body) => {
    const r = await fetch(`${url}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'The quiz could not be made just now.');
    return j;
  };

  async function start(opts = {}) {
    if (busy) return;
    busy = true;
    chat.querySelector('.tutor-empty')?.remove();
    const note = h('div', { class: 'msg system quiz-meta' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i')), ' Writing questions and computing their answers…');
    chat.append(note);
    scroll();
    try {
      const body = opts?.fresh ? { ...(opts.level != null && { level: opts.level }), ...(opts.kind != null && { kind: opts.kind }), fresh: true } : {};
      const r = await post('quiz', body);
      const freshBtn = r.fromBank ? h('button', {
        class: 'btn quiet sm', type: 'button',
        onclick: () => { freshBtn.disabled = true; start({ fresh: true, level: r.level, kind: r.kind }); },
      }, icon('replay'), 'Fresh numbers') : null;
      note.replaceChildren(
        h('span', { class: 'quiz-meta-line' },
          icon('quiz'),
          ` Quiz · level ${r.level} of 3 · answers computed by code`),
        r.fromBank ? h('span', { class: 'quiz-meta-actions' },
          h('span', { class: 'badge-instant' }, icon('sparkle'), 'Instant · Verified'),
          freshBtn) : null);
      let left = r.questions.length, right = 0;
      const finished = ({ correct }) => {
        right += correct ? 1 : 0;
        if (--left) return;
        const all = right === r.questions.length;
        chat.append(h('div', { class: `quiz-end ${all ? 'all' : ''}` }, h('b', { class: 'score' }, h('span', {}, `${right} of ${r.questions.length} right`), all ? scribble('ring') : null),
          h('button', { class: 'btn soft sm', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; start(); } }, icon('quiz'), right >= 2 ? 'Harder questions' : 'More questions')));
        scroll();
      };
      r.questions.forEach((q, i) => chat.append(quizCard({ q, label: `Question ${i + 1} of ${r.questions.length}`, scroll, onDetour, onDone: finished,
        answer: (reply, reveal) => post('quiz/answer', { round: r.round, id: q.id, reply, reveal }) })));
    } catch (e) { note.replaceChildren(friendly(e)); }
    busy = false;
    scroll();
  }
  return { start };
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
export function createTutorPanel({ jobId, part, board, info, pause, onOpen, onClose, onChange, onSeek, boardTitle, topic = false }) {
  const url = `/api/tutor/${jobId}/${part}`;
  let busy = false, circled = null, attachedPhoto = null, loaded = false, loading = null, mode = readTutorMode();

  const ctxText = h('span');
  const chat = h('div', { class: 'tutor-body', 'aria-live': 'polite' });
  const empty = h('div', { class: 'tutor-empty' },
    h('div', { class: 'avatar big' }, icon('sparkle')),
    h('h3', {}, 'Ask about anything on the board'),
    h('p', {}, 'Your tutor sees the board, your writing, and photos of your paper working.'),
    h('div', { class: 'suggest' }, (topic ? ['Explain it another way', 'Give me an example', 'Quiz me on this'] : ['Why this step?', 'Where does this number come from?', 'Give me a simpler picture']).map((s) =>
      h('button', { type: 'button', onclick: () => (s === 'Quiz me on this' ? quiz.start() : ask({ message: s })) }, s))));
  chat.append(empty);
  const photoChip = h('div', { class: 'work-chip', hidden: true });
  const fileInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const clearPhoto = () => {
    attachedPhoto = null;
    photoChip.hidden = true;
    photoChip.replaceChildren();
    fileInput.value = '';
    box.placeholder = circled ? 'Ask about it…' : 'Ask your tutor…';
    update();
  };
  async function attachFile(file) {
    if (!file || busy) return;
    if (!String(file.type || '').startsWith('image/')) { toast('Choose a photo or image of your working.'); return; }
    try {
      const pic = await compressWorkPhoto(file);
      if (pic.base64.length >= 1_180_000) { toast('That photo is too large; crop closer to your working.'); return; }
      attachedPhoto = pic;
      onOpen();
      photoChip.hidden = false;
      photoChip.replaceChildren(
        h('img', { class: 'work-thumb', src: pic.previewUrl, alt: 'Your working' }),
        h('div', { class: 'work-meta' }, h('b', {}, 'Handwritten work'), h('span', { class: 'muted small' }, 'Ready to grade step by step')),
        h('button', { class: 'btn soft sm', type: 'button', onclick: () => send() }, icon('check'), 'Check now'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove photo', onclick: clearPhoto }, icon('close')),
      );
      box.placeholder = 'Optional note (or tap Check now)…';
      update();
    } catch (e) { toast(friendly(e)); }
  }
  fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) attachFile(f); });

  const box = h('textarea', { rows: 1, placeholder: 'Ask your tutor…', 'aria-label': 'Message the tutor',
    oninput: () => { box.style.height = 'auto'; box.style.height = `${Math.min(140, box.scrollHeight)}px`; update(); },
    onpaste: (e) => {
      const img = [...(e.clipboardData?.items || [])].find((it) => it.type?.startsWith('image/'))?.getAsFile();
      if (img) { e.preventDefault(); attachFile(img); }
    },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'icon-btn send', type: 'button', 'aria-label': 'Send', onclick: () => send() }, icon('send'));
  const lostBtn = h('button', { class: 'lost', type: 'button', onclick: () => ask({ intent: 'lost' }) }, icon('help'), 'I didn’t understand here');
  const checkPhotoChip = h('button', { type: 'button', onclick: () => fileInput.click() }, icon('camera'), 'Check my work');
  const circleBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Circle something on the board to ask about it', title: 'Circle to ask',
    onclick: () => { board.arm(); toast('Draw a loop around what you want to ask about.'); } }, icon('lasso'));
  const cameraBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Upload a photo of your handwritten work', title: 'Check a photo of your handwritten work',
    onclick: () => fileInput.click() }, icon('camera'));
  const chip = h('div', { class: 'about-chip', hidden: true });
  const modeSeg = h('div', { class: 'seg tutor-mode', role: 'group', 'aria-label': 'Tutor answer style' });
  const drawMode = () => modeSeg.replaceChildren(...[['direct', 'Direct'], ['guided', 'Guide me']].map(([k, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(mode === k), onclick: () => {
      mode = k;
      try { localStorage.setItem(TUTOR_MODE_KEY, k); } catch {}
      drawMode();
    } }, label)));
  drawMode();
  const chips = h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Ask the tutor to' },
    lostBtn,
    checkPhotoChip,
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
    h('div', { class: 'tutor-foot' }, fileInput, chips, chip, photoChip, h('div', { class: 'tutor-mode-row' }, modeSeg), h('div', { class: 'composer' }, circleBtn, cameraBtn, box, sendBtn)));
  const update = () => { sendBtn.disabled = busy || !(box.value.trim() || circled || attachedPhoto); lostBtn.disabled = busy; checkPhotoChip.disabled = busy; cameraBtn.disabled = busy; };
  update();

  const scroll = () => requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; });
  const quiz = createTutorQuiz({ chat, url, scroll, onDetour: (text) => onChange('detour', `I got this practice question wrong: ${text}`) });
  const bubble = (role) => {
    empty.remove();
    const body = h('div', { class: 'msg-body' });
    const m = h('div', { class: `msg ${role}` }, body);
    chat.append(m);
    return { m, body };
  };
  function userMessage(text, where, about, photoUrl = null) {
    const { m, body } = bubble('me');
    if (photoUrl) body.append(h('img', { class: 'msg-photo', src: photoUrl, alt: 'Handwritten work photo' }));
    if (text) body.append(photoUrl ? h('div', {}, text) : text);
    // "board 5 "…" at 4:12" -> "Board 5 · 4:12"
    const w = /^board (\d+) ".*" at ([\d:]+)$/.exec(where || '');
    if (about || w) m.append(h('div', { class: 'msg-ctx' }, ...(about ? inlineNodes(about) : [`Board ${w[1]} · ${w[2]}`])));
  }
  /** A tutor message: its pieces, its marks (which can be drawn again) and its offers (buttons). */
  function tutorMessage({ live = false } = {}) {
    const { m, body } = bubble('tutor');
    const pieces = [], marks = [], offers = h('div', { class: 'offers' }), verdictBox = h('div', { class: 'verdict-row', hidden: true });
    const again = h('button', { class: 'linkish', type: 'button', hidden: true, title: 'Draw these marks on the board again',
      onclick: () => { board.clearMarks(); setTimeout(() => marks.forEach((t) => board.mark(t)), 420); } }, icon('eye'), 'Show the marks again');
    m.append(verdictBox, offers, again);
    let done = !live;
    const draw = () => {
      body.replaceChildren(...renderTutorPieces(pieces));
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
        } else if (e.name === 'seek') {
          const n = Number(e.attrs?.board);
          const idx = n - 1;
          const label = boardTitle?.(idx);
          offers.append(h('button', {
            class: 'btn soft sm offer seek-btn', type: 'button',
            onclick: () => { if (!onSeek?.(idx)) toast(`Board ${n} is not ready yet.`); },
          }, icon('play'), `Jump to Board ${n}${label ? ` · ${label}` : ''}`));
        } else if (e.name === 'verdict') {
          const st = e.attrs?.status;
          const labels = { right: 'Looks right', partial: 'Partly right', wrong: 'Needs a fix' };
          const text = labels[st] || st;
          verdictBox.hidden = false;
          verdictBox.replaceChildren(h('span', { class: `verdict-pill ${st || ''}` },
            icon(st === 'right' ? 'check' : 'sparkle'), text,
            e.attrs?.mistake ? h('span', { class: 'verdict-note' }, ` · ${e.attrs.mistake}`) : null));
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

  function send() {
    if (attachedPhoto) return ask({ intent: 'check', message: box.value.trim(), photo: attachedPhoto });
    if (box.value.trim() || circled) ask({ message: box.value.trim() || 'Explain this.' });
  }

  /** One turn: what the student asked, with the screen (and what they circled), streamed back. */
  async function ask({ message = '', intent = null, photo = null }) {
    if (busy) return;
    const now = info();
    if (!now) { toast('The tutor joins as soon as the first board plays.'); return; }
    busy = true;
    update();
    onOpen();
    pause();
    board.clearMarks(); // the new answer draws its own
    const c = circled;
    const p = photo;
    circled = null; chip.hidden = true;
    if (p) clearPhoto();
    box.value = ''; box.style.height = 'auto'; box.placeholder = 'Ask your tutor…';
    if (c) intent = 'circle';
    const source = p ? 'photo' : intent === 'check' ? 'ink' : null;
    let screen = board.describe(now);
    if (c) screen += `\nThe student circled: ${c.items.map((a) => a.id).join(', ')}`; // their contents are listed above
    const where = `board ${now.index + 1} "${now.title}" at ${now.time}`, about = c ? aboutLine(c.items) : '';
    const userLabel = p ? (message || 'Check my handwritten work') : ({ lost: 'I didn’t understand here', check: 'Check my work' }[intent] || message);
    userMessage(userLabel, where, about, p?.previewUrl || null);
    const reply = tutorMessage({ live: true });
    scroll();
    let error = null;
    try {
      // A picture only when the turn needs one: what was circled, uploaded working, or board ink.
      const image = p ? p.base64 : c ? await board.picture(bboxOf(c.poly), c.poly) : intent === 'check' ? await board.picture(board.inkBox()) : null;
      const payload = {
        message: p ? message : (intent === 'lost' || intent === 'check' ? '' : message),
        intent, source, mode, screen, where, about, image, tz: new Date().getTimezoneOffset(),
        ...(p && { imageMime: p.mime }),
      };
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The tutor could not answer just now.');
      // JSON lines, as they arrive.
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      const handleLine = (line) => {
        if (!line.trim()) return;
        const e = JSON.parse(line);
        if (e.type === 'error') throw new Error(e.error);
        if (e.type === 'text' || e.type === 'tag') { reply.add(e); scroll(); }
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) handleLine(line);
      }
      buf += dec.decode();
      if (buf.trim()) for (const line of buf.split('\n')) handleLine(line);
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
