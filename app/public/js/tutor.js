// Lesson tutor sidebar: NDJSON streaming replies, board marks, handwritten photo grading, guided mode, and quizzes.
import { answerCard, goalCard } from './answer.js';
import { autoGrow, h, icon, menu, scaleImageToCanvas, scribble, toast } from './dom.js';
import { bboxOf } from './ink.js';
import { quizCard } from './quiz.js';
import { createStreamRenderer, inlineReply, renderReply } from './reply.js';
import { api, apiFetch, apiJson, friendly, readNdjson } from './store.js';

const TUTOR_MODE_KEY = 'es-tutor-mode';
const readTutorMode = () => { try { const v = localStorage.getItem(TUTOR_MODE_KEY); return v === 'direct' || v === 'guided' ? v : 'guided'; } catch { return 'guided'; } };

async function compressWorkPhoto(file) {
  const scaled = await scaleImageToCanvas(file, 1400);
  if (!scaled) throw new Error('Could not read this image.');
  for (const q of [0.84, 0.72, 0.58]) {
    const dataUrl = scaled.canvas.toDataURL('image/jpeg', q), base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (base64.length < 1_050_000 || q === 0.58) return { base64, mime: 'image/jpeg', previewUrl: dataUrl };
  }
}

function expandCalcPieces(pieces) {
  const out = [], re = /<calc(?:\s+expr="([^"]*)")?\s*>([\s\S]*?)<\/calc>/g;
  for (const p of pieces) {
    if (p.flag || !p.text?.includes('<calc')) { out.push(p); continue; }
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
  for (const node of nodes) {
    if (!(node instanceof Element)) continue;
    for (const el of node.matches('.num.computed') ? [node] : node.querySelectorAll('.num.computed')) {
      el.classList.add('calc-val');
      const raw = el.getAttribute('title') || '', expr = raw.startsWith('Verified: ') ? raw.slice(10) : raw;
      el.setAttribute('title', expr && expr !== 'undefined' ? expr : 'Verified');
    }
  }
  return nodes;
}

function createTutorQuiz({ chat, url, scroll, onDetour, onExplain }) {
  let busy = false;
  function mountCard(round, q, label, onDone) {
    const wrappedDone = (res, el) => {
      if (!res.correct && onExplain) {
        const whyBtn = h('button', {
          class: 'btn quiet sm offer',
          onclick: () => { if (onExplain(q)) whyBtn.disabled = true; },
        }, icon('help'), 'Why was that wrong?');
        (el.querySelector('.quiz-feedback') || el).append(whyBtn);
        scroll();
      }
      onDone?.(res, el);
    };
    const card = quizCard({
      q, label, scroll, onDetour, onDone: wrappedDone,
      answer: (reply, reveal) => apiJson(`${url}/quiz/answer`, 'POST', { round, id: q.id, reply, reveal }),
      onHint: () => apiJson(`${url}/quiz/answer`, 'POST', { round, id: q.id, hint: true }),
      onTwin: async (_item, el) => {
        try {
          const tr = await apiJson(`${url}/quiz/twin`, 'POST', { round, id: q.id });
          const twinCard = mountCard(tr.round, tr.question, 'Similar question (new numbers)', null);
          el.after(twinCard);
          scroll();
        } catch (e) {
          toast(friendly(e));
          el.querySelector('.quiz-feedback .btn.primary')?.removeAttribute('disabled');
        }
      },
    });
    return card;
  }
  async function start(opts = {}) {
    if (busy) return;
    busy = true;
    chat.querySelector('.tutor-empty')?.remove();
    const note = h('div', { class: 'msg system quiz-meta' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i')), ' Writing questions and computing their answers…');
    chat.append(note); scroll();
    try {
      const r = await apiJson(`${url}/quiz`, 'POST', opts?.fresh ? { ...(opts.level != null && { level: opts.level }), ...(opts.kind != null && { kind: opts.kind }), fresh: true } : {});
      const freshBtn = r.fromBank ? h('button', { class: 'btn quiet sm', onclick: () => { freshBtn.disabled = true; start({ fresh: true, level: r.level, kind: r.kind }); } }, icon('replay'), 'Fresh numbers') : null;
      note.replaceChildren(
        h('span', { class: 'quiz-meta-line' }, icon('quiz'), ` Quiz · level ${r.level} of 3 · verified answers`),
        r.fromBank ? h('span', { class: 'quiz-meta-actions' }, h('span', { class: 'badge-instant' }, icon('sparkle'), 'Instant · Verified'), freshBtn) : null);
      let left = r.questions.length, right = 0;
      const finished = ({ correct }) => {
        right += correct ? 1 : 0;
        if (--left) return;
        const all = right === r.questions.length;
        chat.append(h('div', { class: `quiz-end ${all ? 'all' : ''}` }, h('b', { class: 'score' }, h('span', {}, `${right} of ${r.questions.length} right`), all ? scribble('ring') : null),
          h('button', { class: 'btn soft sm', onclick: (e) => { e.currentTarget.disabled = true; start(); } }, icon('quiz'), right >= 2 ? 'Harder questions' : 'More questions')));
        scroll();
      };
      r.questions.forEach((q, i) => chat.append(mountCard(r.round, q, `Question ${i + 1} of ${r.questions.length}`, finished)));
    } catch (e) { note.replaceChildren(friendly(e)); }
    busy = false; scroll();
  }
  return { start };
}

const aboutLine = (items) => {
  const parts = [];
  for (const a of items) {
    const t = a.text || a.id;
    if (parts.length && [...parts, t].join(' · ').length > 160) { parts.push('…'); break; }
    parts.push(t);
  }
  return `About: ${parts.join(' · ')}`;
};

// Quiz me sits in the tutor's own row of actions, so the suggestions leave it out.
const ASKS = { topic: ['Explain it another way', 'Give me an example'], question: ['Why this step?', 'Where does this number come from?', 'Give me a simpler picture'] };

export function createTutorPanel({ jobId, part, board, info, pause, onOpen, onClose, onChange, onSeek, boardTitle }) {
  const url = `/api/tutor/${jobId}/${part}`;
  let busy = false, circled = null, attachedPhoto = null, loaded = false, loading = null, mode = readTutorMode();

  const ctxText = h('span'), chat = h('div', { class: 'tutor-body', 'aria-live': 'polite' }), suggest = h('div', { class: 'suggest' });
  const empty = h('div', { class: 'tutor-empty' }, h('div', { class: 'avatar big' }, icon('sparkle')),
    h('h3', {}, 'Ask about anything on the board'), h('p', {}, 'Your tutor sees the board, your writing, and photos of your paper working.'), suggest);
  const answer = answerCard(), goal = goalCard();
  let kind = null;
  chat.append(goal.el, answer.el, empty);

  const photoChip = h('div', { class: 'work-chip', hidden: true });
  const fileInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const clearPhoto = () => { attachedPhoto = null; photoChip.hidden = true; photoChip.replaceChildren(); fileInput.value = ''; box.placeholder = circled ? 'Ask about it…' : 'Ask your tutor…'; update(); };
  async function attachFile(file) {
    if (!file || busy) return;
    if (!String(file.type || '').startsWith('image/')) return toast('Choose a photo or image of your working.');
    try {
      const pic = await compressWorkPhoto(file);
      if (pic.base64.length >= 1_180_000) return toast('That photo is too large; crop closer to your working.');
      attachedPhoto = pic; onOpen(); photoChip.hidden = false;
      photoChip.replaceChildren(
        h('img', { class: 'work-thumb', src: pic.previewUrl, alt: 'Your working' }),
        h('div', { class: 'work-meta' }, h('b', {}, 'Handwritten work'), h('span', { class: 'muted small' }, 'Ready to grade step by step')),
        h('button', { class: 'btn soft sm', onclick: () => send() }, icon('check'), 'Check now'),
        h('button', { class: 'icon-btn', 'aria-label': 'Remove photo', onclick: clearPhoto }, icon('close')));
      box.placeholder = 'Optional note (or tap Check now)…'; update();
    } catch (e) { toast(friendly(e)); }
  }
  fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) attachFile(f); });

  const box = h('textarea', { rows: 1, placeholder: 'Ask your tutor…', 'aria-label': 'Message the tutor',
    oninput: () => { autoGrow(box, 140); update(); },
    onpaste: (e) => { const img = [...(e.clipboardData?.items || [])].find((it) => it.type?.startsWith('image/'))?.getAsFile(); if (img) { e.preventDefault(); attachFile(img); } },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'icon-btn send', 'aria-label': 'Send', onclick: () => send() }, icon('send'));
  const lostBtn = h('button', { class: 'lost', onclick: () => ask({ intent: 'lost' }) }, icon('help'), 'I didn’t understand here');
  const circleBtn = h('button', { class: 'icon-btn', 'aria-label': 'Circle something on the board to ask about it', title: 'Circle to ask', onclick: () => { board.arm(); toast('Draw a loop around what you want to ask about.'); } }, icon('lasso'));
  const cameraBtn = h('button', { class: 'icon-btn', 'aria-label': 'Upload a photo of your handwritten work', title: 'Check a photo of your handwritten work', onclick: () => fileInput.click() }, icon('camera'));
  const chip = h('div', { class: 'about-chip', hidden: true });
  const modeSeg = h('div', { class: 'seg tutor-mode', role: 'group', 'aria-label': 'Tutor answer style' });
  const drawMode = () => modeSeg.replaceChildren(...[['direct', 'Direct'], ['guided', 'Guide me']].map(([k, label]) =>
    h('button', { 'aria-pressed': String(mode === k), onclick: () => { mode = k; try { localStorage.setItem(TUTOR_MODE_KEY, k); } catch {} drawMode(); } }, label)));
  drawMode();

  const editPanel = h('div', { class: 'edit-board-panel', hidden: true });
  let editKind = 'edit';
  const editInput = h('input', { class: 'input edit-board-input', placeholder: 'e.g. Add a visual diagram, show every algebra step, use a simpler analogy…',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); applyBoardEdit(); } if (e.key === 'Escape') { editPanel.hidden = true; } } });
  const editKindSeg = h('div', { class: 'seg edit-kind-seg', role: 'group', 'aria-label': 'Modification type' });
  const drawEditKinds = () => editKindSeg.replaceChildren(...[['edit', 'Edit'], ['example', 'Example'], ['slower', 'Slower'], ['detour', 'Detour']].map(([k, l]) =>
    h('button', { 'aria-pressed': String(editKind === k), onclick: () => { editKind = k; drawEditKinds(); editInput.focus(); } }, l)));
  drawEditKinds();
  function applyBoardEdit() {
    const req = editInput.value.trim() || ({ edit: 'Simplify and clarify this board visually.', example: 'Add a fresh worked example with concrete numbers.', slower: 'This board, more slowly step by step.', detour: 'Explain this step another way.' }[editKind]);
    editPanel.hidden = true;
    editInput.value = '';
    onChange(editKind, req);
  }
  editPanel.append(
    h('div', { class: 'edit-board-head' }, h('b', {}, 'Modify lesson live'), h('button', { class: 'icon-btn', 'aria-label': 'Close editor', onclick: () => { editPanel.hidden = true; } }, icon('close'))),
    editKindSeg,
    h('div', { class: 'edit-board-row' }, editInput, h('button', { class: 'btn primary sm', onclick: applyBoardEdit }, 'Apply')));

  // The three things students reach for most stay in view; the rest live one tap away.
  const moreBtn = h('button', { 'aria-haspopup': 'menu', onclick: () => menu(moreBtn, [
    { icon: 'sparkle', label: 'New example', hint: 'A fresh worked example', onclick: () => onChange('example', 'Give me another concrete worked example of this exact idea.') },
    { icon: 'camera', label: 'Check my work', hint: 'A photo of your working', onclick: () => fileInput.click() },
    { icon: 'pen', label: 'Change this board', hint: 'Say what to change', onclick: () => { editPanel.hidden = false; editInput.focus(); } },
  ], { label: 'More ways the tutor can help' }) }, icon('more'), 'More');
  const chips = h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Ask the tutor to' }, lostBtn,
    h('button', { onclick: () => onChange('slower', 'This board, more slowly.') }, icon('clock'), 'Slower'),
    h('button', { onclick: () => quiz.start() }, icon('quiz'), 'Quiz me'),
    moreBtn);
  const el = h('aside', { class: 'tutor', 'aria-label': 'Tutor' },
    h('div', { class: 'tutor-head', onclick: (e) => { if (!e.target.closest('button')) onOpen(); } },
      h('span', { class: 'grab', onclick: () => el.classList.toggle('full') }),
      h('span', { class: 'avatar' }, icon('sparkle')),
      h('div', { class: 'who' }, h('b', {}, 'Tutor'), h('div', { class: 'sees' }, icon('eye'), ctxText)),
      modeSeg,
      h('button', { class: 'icon-btn', 'aria-label': 'Hide the tutor', onclick: () => onClose() }, icon('close'))),
    chat,
    h('div', { class: 'tutor-foot' }, fileInput, chips, editPanel, chip, photoChip, h('div', { class: 'composer' }, circleBtn, cameraBtn, box, sendBtn)));
  const update = () => { sendBtn.disabled = busy || !(box.value.trim() || circled || attachedPhoto); lostBtn.disabled = busy; moreBtn.disabled = busy; cameraBtn.disabled = busy; };
  update();

  const near = () => chat.scrollHeight - chat.scrollTop - chat.clientHeight < 120;
  const scroll = (force = false) => { if (force || near()) requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; }); };
  const quiz = createTutorQuiz({
    chat, url, scroll: () => scroll(true),
    onDetour: (text) => onChange('detour', `I got this practice question wrong: ${text}`),
    onExplain: (q) => ask({ message: `Why was my answer wrong for: "${String(q.text || '').slice(0, 120)}"?` }),
  });
  const bubble = (role) => { empty.remove(); const body = h('div', { class: 'msg-body' }), m = h('div', { class: `msg ${role}` }, body); chat.append(m); return { m, body }; };

  function userMessage(text, where, about, photoUrl = null) {
    const { m, body } = bubble('me');
    if (photoUrl) body.append(h('img', { class: 'msg-photo', src: photoUrl, alt: 'Handwritten work photo' }));
    if (text) body.append(photoUrl ? h('div', {}, text) : text);
    const w = /^board (\d+) ".*" at ([\d:]+)$/.exec(where || '');
    if (about || w) m.append(h('div', { class: 'msg-ctx' }, ...(about ? inlineReply(about) : [`Board ${w[1]} · ${w[2]}`])));
  }

  function tutorMessage({ live = false } = {}) {
    const { m, body } = bubble('tutor'), pieces = [], marks = [], offers = h('div', { class: 'offers' }), verdictBox = h('div', { class: 'verdict-row', hidden: true });
    const again = h('button', { class: 'linkish', hidden: true, title: 'Draw these marks on the board again',
      onclick: () => { board.clearMarks(); setTimeout(() => marks.forEach((t) => board.mark(t)), 420); } }, icon('eye'), 'Show the marks again');
    m.append(verdictBox, offers, again);
    const renderer = createStreamRenderer(body, renderTutorPieces);
    let done = !live;
    const renderOpts = (stick = false) => ({
      live: !done,
      trailing: done ? null : pieces.length ? h('span', { class: 'caret' }) : h('span', { class: 'typing' }, h('i'), h('i'), h('i')),
      onDraw: () => { again.hidden = !marks.length || !done; if (stick) chat.scrollTop = chat.scrollHeight; },
    });
    renderer.flush(pieces, renderOpts(false));
    return {
      add(e) {
        const stick = live && near();
        if (e.type === 'text') {
          pieces.push(e);
          if (live) renderer.update(pieces, renderOpts(stick));
        } else if (e.name === 'offer') {
          offers.append(h('button', { class: 'btn soft sm offer', onclick: (ev) => { ev.currentTarget.disabled = true; e.attrs.kind === 'quiz' ? quiz.start() : onChange(e.attrs.kind, e.attrs.request || e.body); } }, icon('sparkle'), e.body || 'Apply to board'));
        } else if (e.name === 'seek') {
          const n = Number(e.attrs?.board), idx = n - 1, label = boardTitle?.(idx);
          offers.append(h('button', { class: 'btn soft sm offer seek-btn', onclick: () => { if (!onSeek?.(idx)) toast(`Board ${n} is not ready yet.`); } }, icon('play'), `Jump to Board ${n}${label ? ` · ${label}` : ''}`));
        } else if (e.name === 'verdict') {
          const st = e.attrs?.status, labels = { right: 'Looks right', partial: 'Partly right', wrong: 'Needs a fix' };
          verdictBox.hidden = false;
          verdictBox.replaceChildren(h('span', { class: `verdict-pill ${st || ''}` }, icon(st === 'right' ? 'check' : 'sparkle'), labels[st] || st,
            e.attrs?.mistake ? h('span', { class: 'verdict-note' }, ` · ${e.attrs.mistake}`) : null));
        } else if (e.name === 'clear') { if (live) board.clearMarks(); }
        else { marks.push(e); if (live) board.mark(e); }
        if (live && e.type !== 'text') renderer.update(pieces, renderOpts(stick));
      },
      end(error) {
        done = true;
        const stick = live && near();
        renderer.flush(pieces, renderOpts(stick));
        if (error) body.append(h('p', { class: 'error' }, error));
        if (stick || !live) scroll(stick);
      },
    };
  }

  async function load() {
    if (loaded) return;
    loading ||= (async () => {
      try {
        const { turns } = await api(url);
        if (loaded) return;
        loaded = true;
        for (const t of turns) {
          if (t.role === 'user') userMessage(t.text, t.where, t.about);
          else { const msg = tutorMessage(); (t.shown || []).forEach((e) => msg.add(e)); msg.end(); }
        }
        scroll(true);
      } catch {} finally { loading = null; }
    })();
    return loading;
  }

  function check() {
    if (!board.inkBox()) return toast('Write your working on the board first, with the Pencil (or turn on writing).');
    ask({ intent: 'check' });
  }

  function circle(items, poly) {
    if (!items.length) return toast('Nothing on the board inside that loop. Draw it around a line, a number or a picture.');
    circled = { items, poly }; onOpen(); chip.hidden = false;
    chip.replaceChildren(icon('lasso'), h('div', { class: 'about-text' }, ...inlineReply(aboutLine(items))),
      h('button', { class: 'icon-btn', 'aria-label': 'Do not ask about this', onclick: () => { circled = null; chip.hidden = true; box.placeholder = 'Ask your tutor…'; update(); } }, icon('close')),
      h('button', { class: 'btn quiet sm explain', onclick: () => ask({ message: 'Explain this.' }) }, 'Explain this'));
    box.placeholder = 'Ask about it…'; update(); box.focus();
  }

  function send() {
    if (attachedPhoto) return ask({ intent: 'check', message: box.value.trim(), photo: attachedPhoto });
    if (box.value.trim() || circled) ask({ message: box.value.trim() || 'Explain this.' });
  }

  function ask({ message = '', intent = null, photo = null }) {
    if (busy) return false;
    const now = info();
    if (!now) { toast('The tutor joins as soon as the first board plays.'); return false; }
    busy = true; update(); onOpen(); pause(); board.clearMarks();
    const c = circled, p = photo;
    circled = null; chip.hidden = true;
    if (p) clearPhoto();
    box.value = ''; box.style.height = 'auto'; box.placeholder = 'Ask your tutor…';
    if (c) intent = 'circle';
    const source = p ? 'photo' : intent === 'check' ? 'ink' : null;
    let screen = board.describe(now);
    if (c) screen += `\nThe student circled: ${c.items.map((a) => a.id).join(', ')}`;
    const where = `board ${now.index + 1} "${now.title}" at ${now.time}`, about = c ? aboutLine(c.items) : '';
    userMessage(p ? (message || 'Check my handwritten work') : ({ lost: 'I didn’t understand here', check: 'Check my work' }[intent] || message), where, about, p?.previewUrl || null);
    const reply = tutorMessage({ live: true }); scroll(true);
    (async () => {
      let error = null;
      try {
        const image = p ? p.base64 : c ? await board.picture(bboxOf(c.poly), c.poly) : intent === 'check' ? await board.picture(board.inkBox()) : null;
        const r = await apiFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          message: p ? message : (intent === 'lost' || intent === 'check' ? '' : message),
          intent, source, mode, screen, where, about, image, tz: new Date().getTimezoneOffset(), ...(p && { imageMime: p.mime }),
        }) });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The tutor could not answer just now.');
        await readNdjson(r, (e) => {
          if (e.type === 'error') throw new Error(e.error);
          if (e.type === 'text' || e.type === 'tag') reply.add(e);
        });
        loaded = true;
      } catch (e) { error = friendly(e); }
      reply.end(error); busy = false; update();
    })();
    return true;
  }

  function note(...nodes) { empty.remove(); const n = h('div', { class: 'msg system' }, ...nodes); chat.append(n); scroll(true); return n; }

  return {
    el, load, circle, check, note, scroll,
    /** What the lesson is (the job may arrive after the panel): a topic shows its goal, a question its checked answer. */
    setLesson({ topic, solved, design }) {
      const now = topic ? 'topic' : 'question';
      if (now !== kind) {
        kind = now;
        suggest.replaceChildren(...ASKS[kind].map((s) => h('button', { onclick: () => (s === 'Quiz me on this' ? quiz.start() : ask({ message: s })) }, s)));
      }
      answer.set(topic ? null : solved);
      goal.set(topic ? design : null);
    },
    setContext(title, said) {
      ctxText.textContent = title ? `Sees ${title.charAt(0).toLowerCase()}${title.slice(1)}` : '';
      const sees = el.querySelector('.sees'); sees.hidden = !title; sees.title = said ? `Saying: “${said}”` : '';
    },
    quiz: () => quiz.start(),
  };
}
