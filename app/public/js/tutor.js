// The tutor beside a lesson: the conversation, plus what only makes sense at a board: circling a part of it, a photo of
// your working, a board again more slowly or with your own change, and questions on what it taught.
import { answerCard, goalCard } from './answer.js';
import { createChat } from './chat.js';
import { autoGrow, h, icon, menu, scaleImageToCanvas, scribble, toast } from './dom.js';
import { bboxOf } from './ink.js';
import { playRound } from './quiz.js';
import { inlineReply } from './reply.js';
import { friendly, pref, setPref } from './store.js';

const ASKS = { topic: ['Explain it another way', 'Give me an example'], question: ['Why this step?', 'Where does this number come from?', 'Give me a simpler picture'] };

async function workPhoto(file) {
  const scaled = await scaleImageToCanvas(file, 1400);
  if (!scaled) throw new Error('Could not read this image.');
  for (const q of [0.84, 0.72, 0.58]) {
    const url = scaled.canvas.toDataURL('image/jpeg', q), base64 = url.slice(url.indexOf(',') + 1);
    if (base64.length < 1_050_000) return { base64, url };
  }
  throw new Error('That photo is too large; crop closer to your working.');
}
const circledText = (items) => { let t = ''; for (const a of items) { const next = a.text || a.id; if (t && t.length + next.length > 160) return `${t} · …`; t += t ? ` · ${next}` : next; } return t; };

export function createTutorPanel({ jobId, part, board, info, pause, onOpen, onClose, onChange, onSeek, boardTitle }) {
  let busy = false, circled = null, photo = null, changing = false, loaded = false, kind = '', quizzing = false;
  const sees = h('span'), body = h('div', { class: 'tutor-body', 'aria-live': 'polite' }), suggest = h('div', { class: 'suggest' }), answer = answerCard({ onPractice: () => quiz() }), goal = goalCard();
  const empty = h('div', { class: 'tutor-empty' }, h('h3', {}, 'Ask about anything on the board'), h('p', {}, 'Your tutor sees the board, what you write on it, and photos of your working.'), suggest);
  body.append(goal.el, answer.el, empty);
  const guided = () => pref('es-guided', false);

  const chat = createChat({ log: body, lesson: `${jobId}/${part}`, board, seek: onSeek, boardTitle, practise: (c) => quiz(c), onStart: () => empty.remove(), onBusy: (on) => { busy = on; sync(); },
    offer: (attrs, label) => (attrs.kind === 'quiz' ? quiz() : onChange(attrs.kind, attrs.request || label)),
    place: () => { const now = info(); return { lesson: { job: jobId, part, board: now?.index ?? 0, time: now?.time, said: now?.said, screen: sent.screen, about: sent.about } }; } });
  let sent = { screen: '', about: '' };

  /** Sends a message about the board as it is right now. */
  async function ask({ message = '', intent = null, picture = null } = {}) {
    if (busy) return;
    const now = info();
    if (!now) return toast('The tutor joins as soon as the first board plays.');
    onOpen(); pause(); board.clearMarks();
    const c = circled, about = c ? circledText(c.items) : '', source = picture ? 'photo' : null;
    sent = { screen: board.describe(now), about: c ? `${c.items.map((a) => a.id).join(', ')} (${about})` : '' };
    if (c) intent = 'circle';
    const typed = box.value;
    drop(); box.value = ''; autoGrow(box, 140);
    const image = picture?.base64 || (c ? await board.picture(bboxOf(c.poly), c.poly) : intent === 'check' ? await board.picture(board.inkBox()) : null);
    const text = message || { lost: 'I didn’t understand here', check: picture ? 'Check my handwritten work' : 'Check my work' }[intent] || 'Explain this';
    const ok = await chat.say(text, { message, intent, source, image, guided: guided() }, { where: `board ${now.index + 1}`, about, photo: picture?.url });
    if (!ok && typed) { box.value = typed; autoGrow(box, 140); sync(); }
  }

  /** Questions on this lesson (or what the tutor picked), played right here. */
  function quiz(card = {}) {
    if (quizzing) return;
    quizzing = true; onOpen(); empty.remove();
    const into = chat.add(h('div', { class: 'quiz-round' }));
    playRound({ into, scroll: () => chat.down(true), alive: () => body.isConnected, body: card.ideas?.length ? { ideas: card.ideas, count: card.count || 3 } : { lesson: { job: jobId, part }, count: 3 },
      offers: (q) => [h('button', { class: 'btn soft sm', onclick: (e) => { e.currentTarget.disabled = true; onChange('detour', `Practice went wrong on this question: ${q.text}`); } }, icon('sparkle'), 'Show me on the board'),
        h('button', { class: 'btn quiet sm', onclick: (e) => { e.currentTarget.disabled = true; ask({ message: `Why was my answer wrong? "${q.text.slice(0, 160)}"` }); } }, icon('help'), 'Why?')],
      onEnd: ({ right, of }) => { into.append(h('div', { class: `quiz-end ${right === of ? 'all' : ''}` }, h('b', { class: 'score' }, h('span', {}, `${right} of ${of} right`), right === of ? scribble('ring') : null),
        h('button', { class: 'btn soft sm', onclick: (e) => { e.currentTarget.disabled = true; quiz(card); } }, icon('quiz'), 'More questions'))); chat.down(true); } }).done.finally(() => { quizzing = false; });
  }

  // What the next message is about: a circled part of the board, a photo, or a change to this board.
  const chip = h('div', { class: 'about-chip', hidden: true });
  const drop = () => { circled = null; photo = null; changing = false; chip.hidden = true; box.placeholder = 'Ask your tutor…'; sync(); };
  const hold = (glyph, what, placeholder, action = null) => { onOpen(); chip.hidden = false; chip.replaceChildren(glyph, h('div', { class: 'about-text' }, what), h('button', { class: 'icon-btn', 'aria-label': 'Never mind', onclick: drop }, icon('close')), ...(action ? [action] : [])); box.placeholder = placeholder; sync(); box.focus(); };
  const now = (label, onclick) => h('button', { class: 'btn quiet sm explain', onclick }, label);
  const change = () => { drop(); changing = true; hold(icon('pen'), 'Change this board', 'What should be different? For example: add a picture'); };
  async function takePhoto(f) {
    if (!f || busy) return;
    try { const p = await workPhoto(f); drop(); photo = p; hold(h('img', { class: 'work-thumb', src: p.url, alt: 'Your working' }), 'Your working, checked line by line', 'Add a note, or send it', now('Check it', send)); } catch (e) { toast(friendly(e)); }
  }
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: () => { const f = camera.files[0]; camera.value = ''; takePhoto(f); } });

  const box = h('textarea', { rows: 1, placeholder: 'Ask your tutor…', 'aria-label': 'Message the tutor', oninput: () => { autoGrow(box, 140); sync(); },
    onpaste: (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); takePhoto(f); } },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'icon-btn send', 'aria-label': 'Send', onclick: () => send() }, icon('send'));
  function send() {
    const message = box.value.trim();
    if (changing && message) { box.value = ''; autoGrow(box, 140); drop(); return onChange('edit', message); }
    if (photo) return ask({ message, intent: 'check', picture: photo });
    if (message || circled) ask({ message });
  }
  const lost = h('button', { class: 'lost', onclick: () => ask({ intent: 'lost' }) }, icon('help'), 'I didn’t understand here');
  const more = h('button', { 'aria-haspopup': 'menu', onclick: () => menu(more, [
    { icon: 'sparkle', label: 'Another example', onclick: () => onChange('example', '') },
    { icon: 'camera', label: 'Check my work', hint: 'From a photo', onclick: () => camera.click() },
    { icon: 'pen', label: 'Change this board', onclick: change },
    { icon: guided() ? 'check' : 'tutor', label: 'Guide me instead of telling', on: guided(), radio: true, onclick: () => setPref('es-guided', !guided()) },
  ], { label: 'More the tutor can do' }) }, icon('more'), 'More');
  const el = h('aside', { class: 'tutor', 'aria-label': 'Tutor' },
    h('div', { class: 'tutor-head', onclick: (e) => { if (!e.target.closest('button')) onOpen(); } }, h('span', { class: 'grab', onclick: () => el.classList.toggle('full') }), h('span', { class: 'avatar' }, icon('sparkle')),
      h('div', { class: 'who' }, h('b', {}, 'Tutor'), h('div', { class: 'sees', hidden: true }, icon('eye'), sees)), h('button', { class: 'icon-btn', 'aria-label': 'Hide the tutor', onclick: () => onClose() }, icon('close'))),
    body,
    h('div', { class: 'tutor-foot' }, camera, h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Ask the tutor to' }, lost, h('button', { onclick: () => onChange('slower', '') }, icon('clock'), 'Slower'), h('button', { onclick: () => quiz() }, icon('quiz'), 'Quiz me'), more), chip,
      h('div', { class: 'composer' }, h('button', { class: 'icon-btn', 'aria-label': 'Circle something on the board to ask about it', title: 'Circle to ask', onclick: () => { board.arm(); toast('Draw a loop around what you want to ask about.'); } }, icon('lasso')),
        h('button', { class: 'icon-btn', 'aria-label': 'Check a photo of your working', title: 'Check a photo of your working', onclick: () => camera.click() }, icon('camera')), box, sendBtn)));
  const sync = () => { sendBtn.disabled = busy || !(box.value.trim() || circled || photo); lost.disabled = busy; };
  sync();

  return {
    el, quiz, note: chat.note, scroll: () => chat.down(true), stop: chat.stop,
    load: () => { if (!loaded) { loaded = true; chat.load(); } },
    circle(items, poly) {
      if (!items.length) return toast('Nothing on the board inside that loop. Draw it around a line, a number or a picture.');
      drop(); circled = { items, poly };
      hold(icon('lasso'), inlineReply(circledText(items)), 'Ask about it…', now('Explain this', () => ask({ message: 'Explain this.' })));
    },
    check() { if (board.inkBox()) ask({ intent: 'check' }); else toast('Write your working on the board first, with the Pencil (or turn on writing).'); },
    /** What the lesson is (its job may arrive after the panel): a topic shows its goal, a question its checked answer. */
    setLesson({ topic, solved, design }) {
      const next = topic ? 'topic' : 'question';
      if (next !== kind) { kind = next; suggest.replaceChildren(...ASKS[kind].map((s) => h('button', { onclick: () => ask({ message: s }) }, s))); }
      answer.set(topic ? null : solved); goal.set(topic ? design : null);
    },
    setContext(title, said) { const box2 = sees.parentElement; sees.textContent = title ? `Sees ${title.charAt(0).toLowerCase()}${title.slice(1)}` : ''; box2.hidden = !title; box2.title = said ? `Saying: “${said}”` : ''; },
  };
}
