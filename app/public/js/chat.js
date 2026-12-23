// The conversation with the tutor, wherever it shows: on its own page, or beside a lesson, where a reply also points at the
// board. One conversation, one way of sending, one way of drawing what comes back.
import { cleanQText, fill, h, icon, plural, rich, toast } from './dom.js';
import { drawing } from './drawing.js';
import { go } from './main.js';
import { countdown, dayText, daysTo, examLabel, practicePath } from './plan.js';
import { learn } from './start.js';
import { createStreamRenderer, inlineReply, renderReply } from './reply.js';
import { LONG, api, currentSettings, friendly, job as jobOf, loadMemory, loadStudy, refresh, store, streamJson, subscribe, titleOf, whyFailed } from './store.js';

const VERDICT = { right: ['check', 'Looks right'], partial: ['sparkle', 'Partly right'], wrong: ['sparkle', 'Needs a fix'] };
const MEMO = { add: 'Remembered', rewrite: 'Changed what I remember', remove: 'Forgot', knows: 'You already know', lacks: 'To learn first' };
const dots = () => [h('i'), h('i'), h('i')];

/** Something of the student's as a card that opens it (null when it is gone). */
function cardFor(c) {
  const row = (path, glyph, title, sub, cls = '') => h('button', { class: `agent-card ${cls}`, onclick: () => go(path) },
    h('span', { class: 'glyph' }, icon(glyph)), h('span', { class: 'what' }, h('b', {}, rich(title)), sub ? h('small', {}, sub) : null), icon('chevron'));
  if (c.type === 'course') {
    const x = store.memory?.courses.find((k) => k.id === c.id), next = x?.exams.find((e) => daysTo(e.date) >= 0);
    return x && row(`/c/${x.id}`, 'layers', x.name, [next && `${examLabel(next)} ${dayText(next.date)}, ${countdown(daysTo(next.date))}`, x.covers.length && `covers ${plural(x.covers.length, 'idea')}`].filter(Boolean).join(', ') || 'Open the course');
  }
  if (c.type === 'practice') return row(practicePath(c), 'quiz', c.mode === 'exam' ? `Mock exam: ${c.courseName || c.names.join(', ')}` : `Practise ${c.names.join(', ') || c.courseName || 'what you need most'}`, c.mode === 'exam' ? 'Timed, then your score and gaps' : 'Answers marked as you go');
  if (c.type === 'reminder') return h('div', { class: 'agent-card' }, h('span', { class: 'glyph' }, icon('clock')), h('span', { class: 'what' }, h('b', {}, c.text), h('small', {}, c.when)));
  if (c.type === 'memory') {
    const [first, ...more] = c.changes || [];
    return first ? row('/memory', 'user', MEMO[first.action], `${first.text}${more.length ? `, and ${more.length} more` : ''}`, 'wraps') : row('/memory', 'user', 'What your tutor knows', plural(store.memory?.preferences.length || 0, 'note'));
  }
  if (c.type === 'learn') return h('button', { class: 'agent-card', onclick: (e) => { const b = e.currentTarget; b.disabled = true; learn({ idea: c.idea, courseId: c.course || null }).then(() => { b.disabled = false; }); } }, h('span', { class: 'glyph' }, icon('play')), h('span', { class: 'what' }, h('b', {}, c.name), h('small', {}, 'Lesson')), icon('chevron'));
  const j = jobOf(c.job);
  if (!j) return store.loaded ? null : h('div', { class: 'agent-card skeleton' });
  const part = c.part || (j.questions?.length === 1 && Object.keys(j.lessons || {})[0]), l = part && j.lessons[part];
  if (l) {
    const q = j.questions.find((x) => x.id === l.qid), state = l.status === 'done' ? (l.resume?.done ? 'watched' : l.resume?.t > 5 ? 'continue' : 'ready') : l.status === 'failed' ? `could not be made. ${whyFailed(l.error)}` : 'being written';
    return row(`/l/${j.id}/${part}`, l.status === 'done' ? 'play' : l.status === 'failed' ? 'help' : 'spinner', cleanQText((q?.text || titleOf(j)).split('\n')[0]), `${LONG[l.style || l.explanation]}, ${state}`, ['done', 'failed'].includes(l.status) ? '' : 'working');
  }
  const n = j.questions?.length || 0;
  return row(`/u/${j.id}`, j.status === 'reading' ? 'spinner' : j.status === 'failed' ? 'help' : 'notes', titleOf(j), j.status === 'reading' ? 'Being read' : j.status === 'failed' ? 'Could not be read' : plural(n, j.kind === 'notes' ? 'topic' : 'question'), j.status === 'reading' ? 'working' : '');
}

/**
 * `lesson`: 'job/part' to show only what was said beside it. `place()` says where a message is sent from. `board` takes the
 * marks; `offer(attrs, label)` does what a button in a reply offers; `practise(card)` opens practice.
 */
export function createChat({ log, scroller = log, lesson = '', place = () => ({}), board = null, offer = null, seek = null, boardTitle = () => '', practise = (c) => go(practicePath(c)), onBusy = () => {}, onEmpty = () => {}, onStart = () => {} }) {
  let busy = false, alive = true, abort = null, asking = null, bubble = null, timer = 0, loaded = false, slots = [];
  const near = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  const down = (force = false) => { if (force || near()) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; }); };
  const add = (el) => { const stick = near(); onStart(); log.append(el); if (stick) down(true); return el; };
  const status = h('div', { class: 'agent-doing' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, dots()), h('span'));
  const doing = (label) => { if (label == null) return status.remove(); status.lastChild.textContent = label; add(status); };
  const setBusy = (on) => { busy = on; onBusy(on); };

  function mine({ text, where, about, photo, lesson: from }) {
    const j = !lesson && from && jobOf(from.split('/')[0]);
    add(h('div', { class: 'msg me' }, h('div', { class: 'msg-body' }, typeof photo === 'string' ? h('img', { class: 'msg-photo', src: photo, alt: 'Your working' }) : null, text),
      about || where ? h('div', { class: 'msg-ctx' }, j ? [h('button', { class: 'linkish', onclick: () => go(`/l/${from}`) }, titleOf(j)), ' · '] : null, ...(about ? inlineReply(about) : [where[0].toUpperCase() + where.slice(1)])) : null));
  }

  /** One reply: text as it streams, marks drawn on the board, and the buttons it offers. */
  function theirs({ live = false } = {}) {
    const talk = h('div', { class: 'msg-talk' }), marks = [], offers = h('div', { class: 'offers' }), verdict = h('div', { class: 'verdict-row', hidden: true });
    const again = h('button', { class: 'linkish', hidden: true, onclick: () => { board.clearMarks(); setTimeout(() => marks.forEach((t) => board.mark(t)), 420); } }, icon('eye'), 'Show it on the board again');
    const m = add(h('div', { class: 'msg them' }, talk, verdict, offers, again));
    let pieces, renderer;
    // A picture stands where it was drawn: the words after it start a new stretch of text.
    const stretch = () => { const body = h('div', { class: 'msg-body' }); talk.append(body); pieces = []; renderer = createStreamRenderer(body, renderReply); };
    stretch();
    const draw = (now) => { const stick = live && near(); renderer[now ? 'flush' : 'update'](pieces, { live: live && !now, trailing: live && !now ? h('span', { class: 'caret' }) : null, onDraw: () => { if (stick) down(true); } }); };
    return {
      add(e) {
        if (e.type === 'text') { pieces.push(e); if (live) draw(false); return; }
        const { name, attrs, body: label } = e;
        if (name === 'offer') {
          if (attrs.go && live) offer?.(attrs, label);
          else if (offer && !attrs.go) offers.append(h('button', { class: 'btn soft sm offer', onclick: (x) => { x.currentTarget.disabled = true; offer(attrs, label); } }, icon('sparkle'), label || 'Do it'));
        } else if (name === 'seek') { if (seek) offers.append(h('button', { class: 'btn soft sm offer seek-btn', onclick: () => { if (!seek(attrs.board - 1)) toast(`Board ${attrs.board} is not ready yet.`); } }, icon('play'), `Board ${attrs.board}${boardTitle(attrs.board - 1) ? ` · ${boardTitle(attrs.board - 1)}` : ''}`)); }
        else if (name === 'verdict') { verdict.hidden = false; fill(verdict, h('span', { class: `verdict-pill ${attrs.status}` }, icon(VERDICT[attrs.status][0]), VERDICT[attrs.status][1], attrs.mistake ? h('span', { class: 'verdict-note' }, ` · ${attrs.mistake}`) : null)); }
        else if (name === 'draw' && !board) { const stick = near(); draw(true); talk.append(h('figure', { class: 'msg-drawing' }, drawing(e, { w: 720, h: 460 }))); stretch(); if (live) down(stick); }
        else if (!board) return;
        else if (name === 'clear') { if (live) board.clearMarks(); }
        else { marks.push(e); if (live) board.mark(e); }
      },
      end() { draw(true); talk.querySelectorAll('.msg-body:empty').forEach((x) => x.remove()); again.hidden = !marks.length; if (!talk.childElementCount && !offers.childElementCount && verdict.hidden) m.remove(); },
    };
  }
  const endBubble = () => { bubble?.end(); bubble = null; };

  function showCards(list) {
    const wrap = h('div', { class: 'agent-cards' });
    for (const c of list) { const slot = h('div', { class: 'slot' }); slots.push({ c, slot }); fill(slot, cardFor(c)); wrap.append(slot); }
    add(wrap);
  }
  function showQuestion({ question, options, open = true }) {
    const own = h('input', { type: 'text', placeholder: 'Or type your answer', 'aria-label': 'Your own answer', maxlength: 400 });
    const el = h('div', { class: `agent-ask${open ? '' : ' closed'}` }, h('p', { class: 'q' }, rich(question)));
    if (open) {
      el.append(h('div', { class: 'opts' }, options.map((o) => h('button', { class: 'opt', onclick: () => say(o) }, o))), h('form', { class: 'own', onsubmit: (e) => { e.preventDefault(); if (own.value.trim()) say(own.value.trim()); } }, own, h('button', { class: 'icon-btn', type: 'submit', 'aria-label': 'Send your answer' }, icon('send'))));
      asking = el;
    }
    add(el);
  }

  function take(e) {
    if (e.type === 'text' || e.type === 'tag') { doing(null); bubble ||= theirs({ live: true }); return bubble.add(e); }
    endBubble();
    if (e.type === 'doing') doing(e.label);
    else if (e.type === 'cards') showCards(e.cards);
    else if (e.type === 'ask') { doing(null); showQuestion(e); }
    else if (e.type === 'refresh') { if (e.what === 'memory') Promise.all([loadMemory(), loadStudy({ force: true })]).catch(() => {}); else refresh(); }
  }

  /** Sends a message. `extra` goes with it (intent, image…); `shown` is how it looks here. Returns false when one is still being answered. */
  async function say(message, extra = {}, shown = {}) {
    if (busy) return false;
    setBusy(true);
    asking?.classList.add('closed'); asking?.querySelectorAll('.opts, .own').forEach((x) => x.remove()); asking = null;
    const before = log.childElementCount;
    mine({ text: message, ...shown });
    down(true); doing('');
    let next = null, reached = false, failed = null;
    abort = new AbortController();
    try {
      await streamJson('/api/agent', { message, ...extra, place: place(), tz: new Date().getTimezoneOffset(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone, settings: currentSettings() }, (e) => {
        reached = true;
        if (e.type === 'open') next = () => go(e.to); else if (e.type === 'learn') next = () => learn({ idea: e.idea, courseId: e.course || null }); else if (e.type === 'practice') next = () => practise(e); else if (e.type === 'error') failed = e; else take(e);
      }, { signal: abort.signal });
    } catch (e) { if (alive) failed = { error: friendly(e), unsent: e.refused || !reached, lost: !e.refused && reached }; }
    if (!alive) return true;
    endBubble(); doing(null);
    if (failed?.lost) { wait(); return true; } // the connection went, not the answer: it is picked up when it is done
    if (failed) { if (failed.unsent) [...log.children].slice(before).forEach((x) => x.remove()); add(h('p', { class: 'agent-error', role: 'alert' }, failed.error)); }
    setBusy(false);
    if (next) next();
    return !failed?.unsent;
  }

  async function load() {
    const t = await api(`/api/agent${lesson ? `?lesson=${lesson}` : ''}`).catch((e) => { if (alive && !lesson) add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e))); return null; });
    if (!t || !alive || (loaded && !busy) || bubble) return;
    loaded = true; slots = [];
    log.querySelectorAll('.msg, .agent-cards, .agent-ask, .agent-gap, .agent-doing').forEach((x) => x.remove());
    for (const it of t.items) {
      if (it.role === 'gap') add(h('div', { class: 'agent-gap' }, new Date(it.at).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })));
      else if (it.role === 'user') mine(it);
      else if (it.cards) showCards(it.cards);
      else if (it.ask) showQuestion(it.ask);
      else { const b = theirs(); it.events.forEach(b.add); b.end(); }
    }
    if (!t.items.length) onEmpty();
    down(true);
    setBusy(t.busy);
    if (t.busy) { doing(''); wait(); }
  }
  function wait() {
    timer = setTimeout(async () => {
      const t = await api('/api/agent').catch(() => ({ busy: true }));
      if (!alive) return;
      if (t.busy) return wait();
      await Promise.allSettled([loadMemory(), refresh()]);
      if (alive) load();
    }, 1500);
  }
  const off = subscribe(() => { for (const { c, slot } of slots) fill(slot, cardFor(c)); });
  return { say, load, add, down, asking: () => Boolean(asking), busy: () => busy,
    /** A line from the app itself; the returned element can be filled again. */
    note: (...nodes) => add(h('div', { class: 'msg system' }, ...nodes)),
    stop() { alive = false; clearTimeout(timer); abort?.abort(); off(); } };
}
