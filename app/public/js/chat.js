// The conversation with the tutor, wherever it shows: on its own page, or beside a lesson, where a reply also points at the
// board. One conversation, one way of sending, one way of drawing what comes back.
import { fill, h, icon, item, plural, rich } from './dom.js';
import { drawing } from './drawing.js';
import { go } from './main.js';
import { countdown, dayText, daysTo, examLabel, learn, practicePath } from './plan.js';
import { createStreamRenderer, inlineReply, renderReply } from './reply.js';
import { api, friendly, job as jobOf, lessonOf, loadMemory, loadStudy, refresh, store, streamJson, subscribe, titleOf, whyFailed } from './store.js';

const VERDICT = { right: ['check', 'Looks right'], partial: ['help', 'Partly right'], wrong: ['close', 'Needs a fix'] };
const MEMO = { add: 'Remembered', rewrite: 'Changed what I remember', remove: 'Forgot', knows: 'You already know', lacks: 'To learn first', covered: 'Covered in class' };
// The conversations as they were last read: coming back to one shows it at once, and what is new when it is here.
const kept = new Map();
const dots = () => [h('i'), h('i'), h('i')];

/** Something of the student's as a card that opens it (null when it is gone). */
function cardFor(c) {
  const row = (path, lead, title, sub, cls = '') => item({ lead, title: rich(title), sub, cls, end: icon('chevron'), onclick: () => go(path) });
  if (c.type === 'course') {
    const x = store.memory?.courses.find((k) => k.id === c.id), next = x?.exams.find((e) => daysTo(e.date) >= 0);
    return x && row(`/c/${x.id}`, 'layers', x.name, [next && `${examLabel(next)} ${dayText(next.date)}, ${countdown(daysTo(next.date))}`, x.covers.length && plural(x.covers.length, 'topic')].filter(Boolean).join(', ') || 'Open the course');
  }
  if (c.type === 'practice') return row(practicePath(c), 'quiz', c.mode === 'exam' ? `Mock exam: ${c.courseName || c.names.join(', ')}` : `Practise ${c.names.join(', ') || c.courseName || 'what you need most'}`, c.mode === 'exam' ? 'Timed, then your score and gaps' : 'Answers marked as you go');
  if (c.type === 'reminder') return item({ lead: 'clock', title: c.text, sub: c.when });
  if (c.type === 'memory') {
    const [first, ...more] = c.changes || [];
    return first ? row('/memory', 'user', MEMO[first.action], `${first.text}${more.length ? `, and ${more.length} more` : ''}`) : row('/memory', 'user', 'What your tutor knows', plural(store.memory?.preferences.length || 0, 'note'));
  }
  if (c.type === 'learn') return item({ lead: 'play', title: c.name, sub: 'Lesson', end: icon('chevron'), onclick: (e) => { const b = e.currentTarget; b.disabled = true; learn({ idea: c.idea, courseId: c.course || null }).then(() => { b.disabled = false; }); } });
  if (c.type === 'lesson') {
    const l = lessonOf(c.id), state = l && { ready: l.done ? 'Watched' : l.t > 5 ? 'Go on with it' : 'Ready', failed: `Could not be made. ${whyFailed(l.error)}` }[l.status];
    return l ? row(`/l/${l.id}`, { ready: 'play', failed: 'help' }[l.status] || 'spinner', l.title, state || 'Being made. You’ll be told when it’s ready', state ? '' : 'working') : store.loaded ? null : h('div', { class: 'item skeleton' });
  }
  const j = jobOf(c.job);
  if (!j) return store.loaded ? null : h('div', { class: 'item skeleton' });
  const n = j.questions?.length || 0;
  return row(`/u/${j.id}`, j.status === 'reading' ? 'spinner' : j.status === 'failed' ? 'help' : 'notes', titleOf(j), j.status === 'reading' ? 'Being read' : j.status === 'failed' ? 'Could not be read' : plural(n, j.kind === 'notes' ? 'topic' : 'question'), j.status === 'reading' ? 'working' : '');
}

/**
 * `lesson`: a lesson's id, to show only what was said beside it. `place()` says where a message is sent from. `board` takes the
 * marks; `seek(i)` goes to a part of the lesson; `practise(card)` opens practice.
 */
export function createChat({ log, scroller = log, lesson = '', place = () => ({}), board = null, seek = null, partTitle = () => '', practise = (c) => go(practicePath(c)), onBusy = () => {}, onEmpty = () => {}, onStart = () => {} }) {
  let busy = false, alive = true, abort = null, asking = null, bubble = null, timer = 0, loaded = false, filling = false, reached = false, slots = [];
  const url = `/api/agent${lesson ? `?lesson=${lesson}` : ''}`;
  const near = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  const down = (force = false) => { if (force || near()) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; }); };
  const add = (el) => { const stick = !filling && near(); onStart(); log.append(el); if (stick) down(true); return el; };
  const status = h('div', { class: 'agent-doing' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, dots()), h('span'));
  const doing = (label) => { if (label == null) return status.remove(); status.lastChild.textContent = label; add(status); };
  const setBusy = (on) => { busy = on; onBusy(on); };

  function mine({ text, where, about, photo, lesson: from }) {
    const l = !lesson && from && lessonOf(from);
    add(h('div', { class: 'msg me' }, h('div', { class: 'msg-body' }, typeof photo === 'string' ? h('img', { class: 'msg-photo', src: photo, alt: 'Your working' }) : null, rich(text)),
      about || where ? h('div', { class: 'msg-ctx' }, l ? [h('button', { class: 'linkish', onclick: () => go(`/l/${from}`) }, l.title), ' · '] : null, ...(about ? inlineReply(about) : [where[0].toUpperCase() + where.slice(1)])) : null));
  }

  /** One reply: text as it streams, marks drawn on the board, and the buttons it offers. */
  function theirs({ live = false } = {}) {
    const talk = h('div', { class: 'msg-talk' }), marks = [], offers = h('div', { class: 'offers' }), verdict = h('div', { class: 'verdict-row', hidden: true });
    const again = h('button', { class: 'linkish', hidden: true, onclick: () => { board.clearMarks(); setTimeout(() => marks.forEach((t) => board.mark(t)), 420); } }, icon('eye'), 'Show it on the board again');
    const m = add(h('div', { class: 'msg them' }, talk, verdict, offers, again));
    let pieces, renderer, body;
    // A picture stands where it was drawn: the words after it start a new stretch of text.
    const stretch = () => { body = h('div', { class: 'msg-body' }); talk.append(body); pieces = []; renderer = createStreamRenderer(body, renderReply); };
    stretch();
    const draw = (now) => { const stick = live && near(); body.classList.toggle('live', live && !now); renderer[now ? 'flush' : 'update'](pieces, { onDraw: () => { if (stick) down(true); } }); };
    return {
      add(e) {
        if (e.type === 'text') { pieces.push(e); if (live) draw(false); return; }
        const { name, attrs } = e;
        if (name === 'seek') { if (seek) offers.append(h('button', { class: 'btn secondary sm offer seek-btn', onclick: () => seek(attrs.part - 1) }, icon('play'), `Part ${attrs.part}${partTitle(attrs.part - 1) ? ` · ${partTitle(attrs.part - 1)}` : ''}`)); }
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
    const before = log.childElementCount, fresh = !asking; // no question of the tutor's stands here, so this does not answer one
    asking?.classList.add('closed'); asking?.querySelectorAll('.opts, .own').forEach((x) => x.remove()); asking = null;
    mine({ text: message, ...shown });
    down(true); doing('');
    let next = null, failed = null;
    reached = false;
    abort = new AbortController();
    try {
      await streamJson('/api/agent', { message, fresh, ...extra, place: place(), tz: new Date().getTimezoneOffset(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }, (e) => {
        if (!alive) return;
        if (e.type === 'open') next = () => go(e.to); else if (e.type === 'learn') next = () => learn({ idea: e.idea, courseId: e.course || null }); else if (e.type === 'practice') next = () => practise(e); else if (e.type === 'error') failed = e; else take(e);
      }, { signal: abort.signal, onOpen: () => { reached = true; } });
    } catch (e) { if (alive) failed = abort.signal.aborted ? { unsent: true } : { error: friendly(e), unsent: e.refused || !reached, lost: !e.refused && reached }; }
    if (!alive) return true;
    endBubble(); doing(null);
    if (failed?.lost) { wait(); return true; } // the connection went, not the answer: it is picked up when it is done
    if (failed) { if (failed.unsent) [...log.children].slice(before).forEach((x) => x.remove()); if (failed.error) add(h('p', { class: 'agent-error', role: 'alert' }, failed.error)); }
    setBusy(false);
    api(url).then((t) => { if (!t.busy) kept.set(url, t.items); }).catch(() => {}); // for when they come back
    if (next) next();
    return !failed?.unsent;
  }

  function draw(items) {
    filling = true; slots = []; // measuring the page after every message would cost a layout each
    log.querySelectorAll('.msg, .agent-cards, .agent-ask, .agent-gap, .agent-doing, .agent-error').forEach((x) => x.remove());
    for (const it of items) {
      if (it.role === 'gap') add(h('div', { class: 'agent-gap' }, new Date(it.at).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })));
      else if (it.role === 'user') mine(it);
      else if (it.cards) showCards(it.cards);
      else if (it.ask) showQuestion(it.ask);
      else { const b = theirs(); it.events.forEach(b.add); b.end(); }
    }
    filling = false;
    if (!items.length) onEmpty();
    down(true);
  }
  async function load() {
    const had = !loaded && kept.get(url);
    if (had) draw(had);
    const t = await api(url).catch((e) => { if (alive && !lesson && !had) add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e))); addEventListener('online', load, { once: true }); return null; });
    if (!t || !alive || (loaded && !busy) || bubble || (!loaded && busy)) return; // what was said meanwhile stands already
    loaded = true; kept.set(url, t.items);
    if (JSON.stringify(t.items) !== JSON.stringify(had)) draw(t.items);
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
    /** The student has heard enough: the answer ends here, and what was said stays. */
    halt() { if (!reached) abort?.abort(); api('/api/agent/stop', { method: 'POST' }).catch(() => {}); },
    /** A line from the app itself; the returned element can be filled again. */
    note: (...nodes) => add(h('div', { class: 'msg system' }, ...nodes)),
    stop() { alive = false; removeEventListener('online', load); clearTimeout(timer); if (reached) abort?.abort(); off(); } }; // one still on its way there arrives, and is answered
}
