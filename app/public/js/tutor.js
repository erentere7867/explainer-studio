// The tutor beside a lesson: the conversation, plus what only makes sense there: circling a part of the picture, a photo of
// your working, and questions with other numbers.
import { sendFace } from './ask.js';
import { createChat } from './chat.js';
import { autoGrow, h, icon, item, menu, scribble, toast, workPhoto } from './dom.js';
import { bboxOf } from './ink.js';
import { playRound } from './quiz.js';
import { inlineReply } from './reply.js';
import { friendly, ownLesson, pref, setPref } from './store.js';
import { go } from './main.js';
import { sheet } from './sheets.js';

const ASKS = ['Why is that so?', 'Explain it another way', 'Give me an example with other numbers'];

const circledText = (items) => { let t = ''; for (const a of items) { const next = a.text || a.id; if (t && t.length + next.length > 160) return `${t} · …`; t += t ? ` · ${next}` : next; } return t; };

export function createTutorPanel({ id, board, info, pause, onOpen, onClose, onSeek, partTitle }) {
  let busy = false, circled = null, photo = null, loaded = false, quizzing = false;
  const sees = h('div', { class: 'sees', hidden: true }), body = h('div', { class: 'tutor-body', 'aria-live': 'polite' }), suggest = h('div', { class: 'list' }, ASKS.map((x) => item({ title: x, end: icon('chevron'), onclick: () => ask({ message: x }) })));
  const empty = h('div', { class: 'tutor-empty' }, h('h3', {}, 'Ask about anything on the board'), h('p', {}, 'Your tutor sees the board, what you write on it, and photos of your working.'), suggest);
  body.append(empty);
  const guided = () => pref('es-guided', false);

  const chat = createChat({ log: body, lesson: id, board, seek: onSeek, partTitle, practise: (c) => quiz(c), onStart: () => empty.remove(), onBusy: (on) => { busy = on; sync(); },
    place: () => { const now = info(); return { question: sent.question, lesson: { id, part: now?.part ?? 0, t: now?.t, time: now?.time, said: now?.said, screen: sent.screen, about: sent.about } }; } });
  let sent = { screen: '', about: '' };

  /** Sends a message about the board as it is right now. */
  async function ask({ message = '', intent = null, picture = null, question = null } = {}) {
    if (busy) return;
    const now = info();
    if (!now) return toast('The tutor joins once the lesson is there.');
    onOpen(); pause(); board.clearMarks();
    const c = circled, about = c ? circledText(c.items) : '', source = picture ? 'photo' : null;
    sent = { question, screen: board.describe(now), about: c ? `${c.items.map((a) => a.id).join(', ')} (${about})` : '' };
    if (c) intent = 'circle';
    const typed = box.value;
    drop(); box.value = ''; autoGrow(box, 140);
    const image = picture?.base64 || (c ? await board.picture(bboxOf(c.poly), c.poly) : intent === 'check' ? await board.picture(board.inkBox()) : null);
    const text = message || { lost: 'I didn’t understand here', check: picture ? 'Check my handwritten work' : 'Check my work' }[intent] || 'Explain this';
    const ok = await chat.say(text, { message, intent, source, image, guided: guided() }, { where: now.time, about, photo: picture?.url });
    if (!ok && typed) { box.value = typed; autoGrow(box, 140); sync(); }
  }

  /** Questions on this lesson (or what the tutor picked), played right here. */
  function quiz(card = {}) {
    if (quizzing) return;
    quizzing = true; onOpen(); empty.remove();
    const into = chat.add(h('div', { class: 'quiz-round' }));
    playRound({ into, scroll: (el, block) => el.scrollIntoView({ block, behavior: 'smooth' }), alive: () => body.isConnected, body: card.ideas?.length ? { ideas: card.ideas, count: card.count || 3 } : { lesson: id, count: 3 },
      tutor: ({ question, asks }) => ask({ message: asks[0], question }),
      offers: (q) => [
        h('button', { class: 'btn quiet sm', onclick: (e) => { e.currentTarget.disabled = true; ask({ message: `Why was my answer wrong? "${q.text.slice(0, 160)}"` }); } }, icon('help'), 'Why?')],
      onEnd: ({ right, of }) => { into.append(h('div', { class: `quiz-end ${right === of ? 'all' : ''}` }, h('b', { class: 'score' }, h('span', {}, `${right} of ${of} right`), right === of ? scribble('ring') : null),
        h('button', { class: 'btn secondary sm', onclick: (e) => { e.currentTarget.disabled = true; quiz(card); } }, 'More questions'))); chat.down(true); } }).done.finally(() => { quizzing = false; });
  }

  // What the next message is about: a circled part of the picture, or a photo.
  const chip = h('div', { class: 'about-chip', hidden: true });
  const drop = () => { circled = null; photo = null; chip.hidden = true; box.placeholder = 'Ask your tutor…'; sync(); };
  const hold = (glyph, what, placeholder, action = null) => { onOpen(); chip.hidden = false; chip.replaceChildren(glyph, h('div', { class: 'about-text' }, what), h('button', { class: 'icon-btn', 'aria-label': 'Never mind', onclick: drop }, icon('close')), ...(action ? [action] : [])); box.placeholder = placeholder; sync(); box.focus(); };
  const now = (label, onclick) => h('button', { class: 'btn quiet sm explain', onclick }, label);
  async function takePhoto(f) {
    if (!f || busy) return;
    try { const p = await workPhoto(f); drop(); photo = p; hold(h('img', { class: 'work-thumb', src: p.url, alt: 'Your working' }), 'Your working, checked line by line', 'Add a note, or send it', now('Check it', send)); } catch (e) { toast(friendly(e)); }
  }
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: () => { const f = camera.files[0]; camera.value = ''; takePhoto(f); } });

  const box = h('textarea', { rows: 1, placeholder: 'Ask your tutor…', 'aria-label': 'Message the tutor', oninput: () => { autoGrow(box, 140); sync(); },
    onpaste: (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); takePhoto(f); } },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'icon-btn send', onclick: () => (busy ? chat.halt() : send()) });
  function send() {
    const message = box.value.trim();
    if (photo) return ask({ message, intent: 'check', picture: photo });
    if (message || circled) ask({ message });
  }
  const lost = h('button', { class: 'lost', onclick: () => ask({ intent: 'lost' }) }, icon('help'), 'I didn’t understand here');
  function ownVersion() {
    const what = h('textarea', { class: 'input', rows: 3, maxlength: 800, placeholder: 'For example: slower, with an example from circuits, and more on why the determinant has to be zero' });
    const close = sheet({ title: 'Your own version', body: [h('p', { class: 'muted' }, 'Say what should be different. It takes some minutes, and this lesson stays as it is.'), what],
      foot: [h('button', { class: 'btn quiet', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async (e) => { const b = e.currentTarget, request = what.value.trim(); if (!request) return what.focus(); b.disabled = true; try { const l = await ownLesson(id, request); close(); go(`/l/${l.id}`); } catch (x) { b.disabled = false; toast(friendly(x)); } } }, 'Make it')] });
    setTimeout(() => what.focus(), 80);
  }
  const more = h('button', { 'aria-haspopup': 'menu', onclick: () => menu(more, [
    { icon: 'camera', label: 'Check my work', hint: 'From a photo', onclick: () => camera.click() },
    { icon: 'replay', label: 'My own version of this lesson', hint: 'Made again the way you want it', onclick: ownVersion },
    { icon: guided() ? 'check' : 'tutor', label: 'Guide me instead of telling', on: guided(), radio: true, onclick: () => setPref('es-guided', !guided()) },
  ], { label: 'More the tutor can do' }) }, icon('more'), 'More');
  const el = h('aside', { class: 'tutor', 'aria-label': 'Tutor' },
    h('div', { class: 'tutor-head', onclick: (e) => { if (!e.target.closest('button')) onOpen(); } }, h('span', { class: 'grab', onclick: () => el.classList.toggle('full') }), icon('tutor'),
      h('div', { class: 'who' }, h('b', {}, 'Tutor'), sees), h('button', { class: 'icon-btn', 'aria-label': 'Hide the tutor', onclick: () => onClose() }, icon('close'))),
    body,
    h('div', { class: 'tutor-foot' }, camera, h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Ask the tutor to' }, lost, h('button', { onclick: () => quiz() }, icon('quiz'), 'Quiz me'), more), chip,
      h('div', { class: 'composer' }, h('button', { class: 'icon-btn', 'aria-label': 'Circle something on the board to ask about it', title: 'Circle to ask', onclick: () => { board.arm(); toast('Draw a loop around what you want to ask about.'); } }, icon('lasso')),
        h('button', { class: 'icon-btn', 'aria-label': 'Check a photo of your working', title: 'Check a photo of your working', onclick: () => camera.click() }, icon('camera')), box, sendBtn)));
  const sync = () => { sendBtn.disabled = !busy && !(box.value.trim() || circled || photo); sendFace(sendBtn, busy, 'Send'); lost.disabled = busy; };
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
    setContext(title) { sees.textContent = `Sees ${title.charAt(0).toLowerCase()}${title.slice(1)}`; sees.hidden = !title; },
  };
}
