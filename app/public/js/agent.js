// The conversation with the study agent (#/a/<thread>, #/a/new for one not started yet): what each side said, the
// agent's questions as buttons with a field to type another answer, and cards that open what it found or made.
import { countdown, daysTo, plural, shortDate } from './courses.js';
import { ago, cleanQText, fill, h, icon, menu, rich, toast } from './dom.js';
import { pageTop } from './home.js';
import { go } from './main.js';
import { renderReply } from './reply.js';
import { LONG, api, currentSettings, friendly, job as jobOf, loadMemory, refresh, store, subscribe, titleOf } from './store.js';

let first = null; // what was typed in the ask box, on its way to a new conversation
/** Starts a conversation from the ask box. */
export function ask(message, settings = {}) { first = { message, settings }; go('/a/new'); }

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
  if (c.type === 'memory') return row('/memory', 'user', 'What your tutor knows', [store.memory?.profile && `${store.memory.profile.pace} pace`, store.memory?.preferences.length && plural(store.memory.preferences.length, 'preference')].filter(Boolean).join(' · '));
  const j = jobOf(c.job);
  if (!j) return store.loaded ? null : h('div', { class: 'agent-card skeleton' });
  if (c.type === 'lesson') {
    const l = j.lessons?.[c.part];
    if (!l) return null;
    const q = j.questions?.find((x) => x.id === l.qid);
    const state = l.status === 'done' ? (l.resume?.done ? 'Watched' : l.resume?.t > 5 ? 'Continue' : 'Ready') : l.status === 'failed' ? 'Could not be made' : 'Being written';
    return row(`/l/${j.id}/${c.part}`, l.status === 'done' ? 'play' : l.status === 'failed' ? 'help' : 'spinner',
      cleanQText((q?.text || titleOf(j)).split('\n')[0]), `${LONG[l.explanation] || 'Lesson'} · ${state}`, l.status === 'done' || l.status === 'failed' ? '' : 'working');
  }
  // An upload: once it has a lesson the card opens that lesson.
  const [part, l] = Object.entries(j.lessons || {})[0] || [];
  if (l) return cardFor({ type: 'lesson', job: j.id, part });
  const reading = j.status === 'reading' || j.status === 'queued';
  return row(`/u/${j.id}${c.fresh ? '?new=1' : ''}`, reading ? 'spinner' : j.status === 'failed' ? 'help' : 'play', titleOf(j),
    reading ? 'Being read' : j.status === 'failed' ? 'Could not be read' : `${plural(j.questions?.length || 0, 'question')} · Open to start the lesson`, reading ? 'working' : '');
}

export function agentView(root, id) {
  let thread = id === 'new' ? null : id, busy = false, alive = true, abort = null, live = null, pendingAsk = null;
  const cards = []; // { c, el } drawn again when the store changes
  const title = h('div', { class: 'stack' }, h('b', {}, 'Study assistant'));
  const past = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Your conversations', onclick: openPast }, icon('library'));
  const top = pageTop(title, past);
  const log = h('div', { class: 'agent-log', role: 'log', 'aria-live': 'polite' });
  const text = h('textarea', { rows: 1, placeholder: 'Ask anything about your studies', 'aria-label': 'Your message', oninput: () => { grow(); sync(); } });
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 160)}px`; };
  const send = h('button', { class: 'btn primary agent-send', type: 'submit', 'aria-label': 'Send' }, icon('send'));
  const sync = () => { send.disabled = busy || !text.value.trim(); };
  const form = h('form', { class: 'agent-form', onsubmit: (e) => { e.preventDefault(); const t = text.value.trim(); if (!busy && t) { text.value = ''; grow(); say(t); } } }, text, send);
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
      el.append(h('div', { class: 'opts' }, options.map((o) => h('button', { class: 'opt', type: 'button', onclick: () => say(o) }, o))),
        h('form', { class: 'own', onsubmit: (e) => { e.preventDefault(); const t = own.value.trim(); if (t) say(t); } }, own,
          h('button', { class: 'icon-btn', type: 'submit', 'aria-label': 'Send your answer' }, icon('send'))));
      pendingAsk = el;
    } else el.classList.add('closed');
    add(el);
  }
  const closeAsk = () => { if (!pendingAsk) return; pendingAsk.classList.add('closed'); pendingAsk.querySelectorAll('.opts, .own').forEach((x) => x.remove()); pendingAsk = null; };
  const status = h('div', { class: 'agent-doing', hidden: true }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', { class: 'label' }));
  const doing = (label) => { status.hidden = label == null; status.querySelector('.label').textContent = label || ''; if (label != null) { log.append(status); down(); } };

  async function say(message, settings = currentSettings()) {
    if (busy) return;
    busy = true; sync(); closeAsk(); form.classList.add('busy');
    const bubble = mine(message);
    down(true);
    doing('');
    live = null;
    let buf = '', failed = null;
    const had = thread;
    abort = new AbortController();
    try {
      const r = await fetch(`/api/agent/threads${thread ? `/${thread}` : ''}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
        body: JSON.stringify({ message, tz: new Date().getTimezoneOffset(), settings }) });
      if (r.status === 401) { location.reload(); return; }
      if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || `request failed (${r.status})`), { unsent: true });
      const reader = r.body.getReader(), dec = new TextDecoder();
      let rest = '';
      const handle = (e) => {
        if (e.type === 'thread') { thread = e.id; history.replaceState(null, '', `#/a/${e.id}`); }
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
      if (e.unsent || !thread) { bubble.remove(); text.value = message; grow(); }
      // A first message that was never answered left no conversation behind: the next try starts one.
      if (e.unsent && !had && thread) { thread = null; history.replaceState(null, '', '#/a/new'); }
      add(h('p', { class: 'agent-error', role: 'alert' }, e.name === 'AbortError' ? 'Stopped.' : friendly(e)));
    } finally {
      busy = false; abort = null; doing(null); form.classList.remove('busy'); sync();
      if (alive && !pendingAsk && matchMedia('(pointer: fine)').matches) text.focus();
    }
  }

  async function openPast() {
    try {
      const { threads } = await api('/api/agent/threads');
      menu(past, [{ label: 'New conversation', icon: 'plus', onclick: () => go('/') },
        ...threads.filter((t) => t.id !== thread).slice(0, 8).map((t) => ({ label: t.title || 'Conversation', hint: ago(t.at), onclick: () => go(`/a/${t.id}`) }))], { label: 'Conversations' });
    } catch (e) { toast(friendly(e)); }
  }

  if (thread) {
    api(`/api/agent/threads/${thread}`).then((t) => {
      if (!alive) return;
      for (const it of t.items) {
        if (it.cards) showCards(it.cards);
        else if (it.ask) showAsk(it.ask);
        else if (it.role === 'user') mine(it.text);
        else theirs(it.text);
      }
      down(true);
    }).catch((e) => add(h('div', { class: 'empty' }, h('b', {}, 'This conversation is gone'), friendly(e))));
  } else if (first) { const f = first; first = null; say(f.message, f.settings); }
  else { go('/', { replace: true }); return () => {}; }
  sync();
  if (matchMedia('(pointer: fine)').matches) text.focus();
  const off = subscribe(redraw);
  return () => { alive = false; abort?.abort(); off(); };
}
