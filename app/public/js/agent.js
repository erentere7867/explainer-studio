// The student's one ongoing conversation with the study agent (#/a): what each side said, the agent's questions as
// buttons with a field to type another answer, and cards that open what it found or made. It is kept on the server
// and goes on being answered there, so leaving the page and coming back finds it where it is.
import { countdown, daysTo, plural, shortDate } from './courses.js';
import { cleanQText, fill, h, icon, menu, rich, toast } from './dom.js';
import { go } from './main.js';
import { renderReply } from './reply.js';
import { sheet } from './sheets.js';
import { topBar } from './top.js';
import { LONG, api, currentSettings, friendly, job as jobOf, loadMemory, refresh, store, subscribe, titleOf, whyFailed } from './store.js';

let first = null; // what was typed in the ask box, on its way to the conversation
/** Says something to the agent from the ask box. */
export function ask(message, settings = {}, course = null) { first = { message, settings, course }; go('/a'); }

const KINDS = { midterm: 'Midterm', final: 'Final', quiz: 'Quiz', exam: 'Exam' };
const row = (path, glyph, title, sub, extra = '') => h('button', { class: `agent-card ${extra}`, type: 'button', onclick: () => go(path) },
  h('span', { class: 'glyph' }, icon(glyph)), h('span', { class: 'what' }, h('b', {}, rich(title)), sub ? h('small', {}, sub) : null), icon('chevron'));

/** A card for what the agent showed; null once the thing is gone. It is drawn from the store, so it stays current. */
function cardFor(c) {
  if (c.type === 'course') {
    const x = store.memory?.courses.find((k) => k.id === c.id);
    if (!x) return null;
    const next = (x.exams || []).filter((e) => daysTo(e.date) >= 0);
    return row(`/c/${x.id}`, 'layers', x.name, next.length
      ? next.slice(0, 2).map((e) => `${e.title || KINDS[e.kind] || 'Exam'} ${shortDate(e.date)}, ${countdown(daysTo(e.date))}`).join(' · ') + (next.length > 2 ? ` · ${next.length - 2} more` : '')
      : 'No upcoming exam');
  }
  if (c.type === 'review') return row(c.concept ? `/review?concept=${encodeURIComponent(c.concept)}` : '/review', 'replay', c.concept ? `Practise ${c.concept}` : 'Your review', 'A short round of questions');
  if (c.type === 'memory' && c.changes?.length) {
    // What was remembered is said on the card itself, so the student sees it without opening the page.
    const d = c.changes[0], more = c.changes.length - 1;
    return row('/memory', 'user', { add: 'Remembered', rewrite: 'Updated what I remember', remove: 'Forgot' }[d.action] || 'What your tutor knows', `${d.text}${more ? ` · and ${more} more` : ''}`, 'wraps');
  }
  if (c.type === 'memory') return row('/memory', 'user', 'What your tutor knows', [store.memory?.profile && `${store.memory.profile.pace} pace`, store.memory?.preferences.length && plural(store.memory.preferences.length, 'note')].filter(Boolean).join(' · '));
  const j = jobOf(c.job);
  if (!j) return store.loaded ? null : h('div', { class: 'agent-card skeleton' });
  if (c.type === 'lesson') {
    const l = j.lessons?.[c.part];
    if (!l) return null;
    const q = j.questions?.find((x) => x.id === l.qid);
    const state = l.status === 'done' ? (l.resume?.done ? 'Watched' : l.resume?.t > 5 ? 'Continue' : 'Ready') : l.status === 'failed' ? 'Could not be made' : 'Being written';
    return row(`/l/${j.id}/${c.part}`, l.status === 'done' ? 'play' : l.status === 'failed' ? 'help' : 'spinner',
      cleanQText((q?.text || titleOf(j)).split('\n')[0]), `${LONG[l.explanation] || 'Lesson'} · ${state}${l.status === 'failed' ? `. ${whyFailed(l.error)}` : ''}`, l.status === 'done' || l.status === 'failed' ? '' : 'working');
  }
  // An upload: once it has a lesson the card opens that lesson.
  const [part, l] = Object.entries(j.lessons || {})[0] || [];
  if (l) return cardFor({ type: 'lesson', job: j.id, part });
  const reading = j.status === 'reading' || j.status === 'queued';
  return row(`/u/${j.id}${c.fresh ? '?new=1' : ''}`, reading ? 'spinner' : j.status === 'failed' ? 'help' : 'play', titleOf(j),
    reading ? (j.kind === 'topic' ? 'Being prepared' : 'Being read') : j.status === 'failed' ? (j.kind === 'topic' ? 'Could not be prepared' : 'Could not be read') : j.kind === 'topic' ? 'Topic lesson' : `${plural(j.questions?.length || 0, 'question')} · Open to start the lesson`, reading ? 'working' : '');
}

export function agentView(root) {
  let thread = null, busy = false, alive = true, abort = null, live = null, pendingAsk = null, timer = 0;
  let cards = []; // { c, slot } drawn again when the store changes
  const more = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Conversation', onclick: () => menu(more, [{ label: 'Clear the conversation', icon: 'trash', onclick: clear }], { label: 'Conversation' }) }, icon('more'));
  const top = topBar({ title: 'Study assistant', actions: [more] });
  const log = h('div', { class: 'agent-log', role: 'log', 'aria-live': 'polite' });
  const text = h('textarea', { rows: 1, placeholder: 'Ask anything about your studies', 'aria-label': 'Your message', oninput: () => { grow(); sync(); } });
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 160)}px`; };
  const send = h('button', { class: 'btn primary agent-send', type: 'submit', 'aria-label': 'Send' }, icon('send'));
  const sync = () => { send.disabled = busy || !text.value.trim(); };
  const form = h('form', { class: 'agent-form', onsubmit: (e) => { e.preventDefault(); const t = text.value.trim(); if (!busy && t) { text.value = ''; grow(); say(t, undefined, pendingAsk ? here : null); } } }, text, send);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); form.requestSubmit(); } });
  const scroll = h('div', { class: 'scroll agent-scroll' }, h('main', { class: 'page agent-page' }, log));
  root.replaceChildren(top.bar, scroll, h('div', { class: 'agent-foot' }, form));
  top.sync();

  const near = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
  const down = (force = false) => { if (force || near()) scroll.scrollTop = scroll.scrollHeight; };
  const add = (el) => { const stick = near(); log.append(el); if (stick) down(true); return el; };
  const mine = (t) => add(h('div', { class: 'agent-msg me' }, h('p', {}, t)));
  const theirs = (t) => add(h('div', { class: 'agent-msg' }, ...renderReply([{ text: t }])));
  function showCards(list) {
    const wrap = h('div', { class: 'agent-cards' });
    for (const c of list) { const slot = h('div', { class: 'slot' }); cards.push({ c, slot }); fill(slot, cardFor(c)); wrap.append(slot); }
    add(wrap);
  }
  const redraw = () => { for (const { c, slot } of cards) fill(slot, cardFor(c)); };
  /** The agent's question: its choices, and a field for an answer of one's own. Closed once answered. */
  function showAsk({ question, options, open = true }) {
    const own = h('input', { type: 'text', placeholder: 'Or type your answer', 'aria-label': 'Your own answer', maxlength: 400 });
    const el = h('div', { class: 'agent-ask' }, h('p', { class: 'q' }, question));
    if (open) {
      el.append(h('div', { class: 'opts' }, options.map((o) => h('button', { class: 'opt', type: 'button', onclick: () => say(o, undefined, here) }, o))),
        h('form', { class: 'own', onsubmit: (e) => { e.preventDefault(); const t = own.value.trim(); if (t) say(t, undefined, here); } }, own,
          h('button', { class: 'icon-btn', type: 'submit', 'aria-label': 'Send your answer' }, icon('send'))));
      pendingAsk = el;
    } else el.classList.add('closed');
    add(el);
  }
  const closeAsk = () => { if (!pendingAsk) return; pendingAsk.classList.add('closed'); pendingAsk.querySelectorAll('.opts, .own').forEach((x) => x.remove()); pendingAsk = null; };
  const status = h('div', { class: 'agent-doing', hidden: true }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', { class: 'label' }));
  const doing = (label) => { status.hidden = label == null; status.querySelector('.label').textContent = label || ''; if (label != null) { log.append(status); down(); } };

  // The course page a request came from stays with the answers to what the agent asks back, not with what is typed after.
  let here = null;
  async function say(message, settings = currentSettings(), course = null) {
    if (busy) return;
    here = course;
    busy = true; sync(); closeAsk(); form.classList.add('busy');
    const bubble = mine(message);
    down(true);
    doing('');
    live = null;
    let buf = '', failed = null, reached = false;
    abort = new AbortController();
    try {
      const r = await fetch('/api/agent/thread', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
        body: JSON.stringify({ message, tz: new Date().getTimezoneOffset(), settings, ...(course && { course }) }) });
      if (r.status === 401) { location.reload(); return; }
      if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || `request failed (${r.status})`), { unsent: true });
      reached = true;
      const reader = r.body.getReader(), dec = new TextDecoder();
      let rest = '';
      const handle = (e) => {
        if (e.type === 'thread') thread = e.id;
        else if (e.type === 'text') {
          doing(null);
          buf += e.delta;
          if (!live) live = add(h('div', { class: 'agent-msg' }));
          fill(live, renderReply([{ text: buf }]));
          down();
        } else if (e.type === 'doing') { live = null; buf = ''; doing(e.label); }
        else if (e.type === 'cards') { live = null; buf = ''; showCards(e.cards); }
        else if (e.type === 'ask') { live = null; buf = ''; doing(null); showAsk(e); }
        else if (e.type === 'refresh') { if (e.what === 'memory') loadMemory().then(redraw); else refresh(); }
        else if (e.type === 'error') failed = e;
      };
      for (;;) {
        const { done, value } = await reader.read();
        rest += dec.decode(value || new Uint8Array(), { stream: !done });
        const lines = rest.split('\n');
        rest = lines.pop();
        for (const l of lines) if (l.trim()) handle(JSON.parse(l));
        if (done) break;
      }
      if (failed) throw Object.assign(new Error(failed.error), { unsent: failed.unsent });
    } catch (e) {
      if (!alive) return;
      if (e.unsent || !reached) {
        // It was never taken in: the words go back in the box to send again.
        bubble.remove(); text.value = message; grow();
        add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e)));
      } else if (failed) add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e)));
      // The connection dropped mid-answer: the answer is still being written, and is shown from the server.
      else { busy = false; abort = null; return void wait(); }
    } finally {
      if (abort) { busy = false; abort = null; doing(null); form.classList.remove('busy'); sync(); }
      if (alive && !busy && !pendingAsk && matchMedia('(pointer: fine)').matches) text.focus();
    }
  }

  function clear() {
    const err = h('p', { class: 'error small', hidden: true, style: { margin: 0 } });
    const close = sheet({ title: 'Clear the conversation?',
      body: [h('p', { style: { margin: 0 } }, 'What was said here is removed. Your courses, exams, preferences and lessons stay.'), err],
      foot: [h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Keep it'),
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          try { await api('/api/agent/thread', { method: 'DELETE' }); close(); go('/', { replace: true }); toast('Conversation cleared.'); }
          catch (e) { err.textContent = friendly(e); err.hidden = false; }
        } }, 'Clear it')] });
  }

  const day = (at) => new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  /** Draws the conversation as the server has it; while an answer is still being written there, waits for it. */
  async function load() {
    let t;
    try { t = await api('/api/agent/thread'); } catch (e) { if (alive) add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e))); return; }
    if (!alive) return;
    thread = t.id;
    log.replaceChildren(); cards = []; pendingAsk = null; live = null;
    for (const it of t.items) {
      if (it.role === 'gap') add(h('div', { class: 'agent-gap' }, day(it.at)));
      else if (it.cards) showCards(it.cards);
      else if (it.ask) showAsk(it.ask);
      else if (it.role === 'user') mine(it.text);
      else theirs(it.text);
    }
    if (!t.items.length && !first) add(h('div', { class: 'empty' }, h('b', {}, 'Your study assistant'), 'Ask about your courses, exams and lessons, name a topic to learn, or paste a question.'));
    busy = t.busy; form.classList.toggle('busy', busy); sync();
    doing(busy ? '' : null);
    down(true);
    if (busy) { timer = setTimeout(wait, 1500); return; }
    if (first) { const f = first; first = null; say(f.message, f.settings, f.course); }
    else if (!pendingAsk && matchMedia('(pointer: fine)').matches) text.focus();
  }
  async function wait() {
    if (!alive) return;
    let still = true;
    try { still = (await api('/api/agent/thread')).busy; } catch { /* asked again below */ }
    if (!alive) return;
    if (still) { timer = setTimeout(wait, 1500); return; }
    // What the turn changed while nobody watched (a course, an exam, a lesson started) is fetched before it is drawn.
    await Promise.allSettled([loadMemory(), refresh()]);
    if (alive) load();
  }

  load();
  const off = subscribe(redraw);
  return () => { alive = false; clearTimeout(timer); abort?.abort(); off(); };
}
