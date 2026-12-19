// Ongoing study assistant conversation (#/a) with streaming NDJSON replies, tool cards, file upload, and tailored starters.
import { countdown, daysTo, shortDate } from './courses.js';
import { autoGrow, cleanQText, fill, h, icon, menu, plural, rich, toast } from './dom.js';
import { go } from './main.js';
import { renderReply, createStreamRenderer } from './reply.js';
import { confirmSheet, sendQuestion } from './sheets.js';
import { LONG, api, apiFetch, currentSettings, friendly, getSetting, job as jobOf, loadMemory, readNdjson, refresh, store, subscribe, titleOf, whyFailed } from './store.js';
import { topBar } from './top.js';

let first = null;
export function ask(message, settings = {}, course = null) { first = { message, settings, course }; go('/a'); }

const KINDS = { midterm: 'Midterm', final: 'Final', quiz: 'Quiz', exam: 'Exam' };
const row = (path, glyph, title, sub, extra = '') => h('button', { class: `agent-card ${extra}`, onclick: () => go(path) },
  h('span', { class: 'glyph' }, icon(glyph)), h('span', { class: 'what' }, h('b', {}, rich(title)), sub ? h('small', {}, sub) : null), icon('chevron'));

function cardFor(c) {
  if (c.type === 'course') {
    const x = store.memory?.courses.find((k) => k.id === c.id);
    if (!x) return null;
    const next = (x.exams || []).filter((e) => daysTo(e.date) >= 0);
    return row(`/c/${x.id}`, 'layers', x.name, next.length
      ? next.slice(0, 2).map((e) => `${e.title || KINDS[e.kind] || 'Exam'} ${shortDate(e.date)}, ${countdown(daysTo(e.date))}`).join(', ') + (next.length > 2 ? `, ${next.length - 2} more` : '')
      : 'Open course workspace & study plan');
  }
  if (c.type === 'practice') {
    const q = new URLSearchParams({ mode: c.mode === 'exam' ? 'exam' : 'diagnostic' });
    if (c.topic) q.set('topic', c.topic);
    if (c.courseId) q.set('course', c.courseId);
    const label = c.mode === 'exam' ? `Timed mock exam: ${c.courseName || c.topic || 'Practice'}` : `Diagnostic: ${c.topic || c.courseName || 'Practice'}`;
    return row(`/review?${q.toString()}`, 'quiz', label, c.mode === 'exam' ? 'A countdown, then your score and gaps' : 'Four verified questions, marked at once');
  }
  if (c.type === 'review' && c.concepts?.length) {
    const q = new URLSearchParams(c.concepts.map((x) => ['concept', x]));
    if (c.label) q.set('label', c.label);
    return row(`/review?${q}`, 'replay', `Practise ${c.label || c.concepts.join(', ')}`, c.concepts.join(', '));
  }
  if (c.type === 'review') return row(c.concept ? `/review?concept=${encodeURIComponent(c.concept)}` : '/review', 'replay', c.concept ? `Practise ${c.concept}` : 'Daily review', 'Spaced repetition questions');
  if (c.type === 'reminder') return h('div', { class: 'agent-card' }, h('span', { class: 'glyph' }, icon('clock')), h('span', { class: 'what' }, h('b', {}, c.text), h('small', {}, c.when)));
  if (c.type === 'memory' && c.changes?.length) {
    const d = c.changes[0], more = c.changes.length - 1;
    return row('/memory', 'user', { add: 'Remembered', rewrite: 'Updated study memory', remove: 'Forgot' }[d.action] || 'Study profile', `${d.text}${more ? `, and ${more} more` : ''}`, 'wraps');
  }
  if (c.type === 'memory') return row('/memory', 'user', 'Study profile', [store.memory?.profile && `${store.memory.profile.pace} pace`, store.memory?.preferences.length && plural(store.memory.preferences.length, 'note')].filter(Boolean).join(', '));
  const j = jobOf(c.job);
  if (!j) return store.loaded ? null : h('div', { class: 'agent-card skeleton' });
  if (c.type === 'lesson') {
    const l = j.lessons?.[c.part];
    if (!l) return null;
    const q = j.questions?.find((x) => x.id === l.qid);
    const state = l.status === 'done' ? (l.resume?.done ? 'Watched' : l.resume?.t > 5 ? 'Continue' : 'Ready') : l.status === 'failed' ? 'Could not be made' : 'Being written';
    return row(`/l/${j.id}/${c.part}`, l.status === 'done' ? 'play' : l.status === 'failed' ? 'help' : 'spinner',
      cleanQText((q?.teach?.topic || q?.text || titleOf(j)).split('\n')[0]), `${LONG[l.explanation] || 'Lesson'}, ${state.toLowerCase()}${l.status === 'failed' ? `. ${whyFailed(l.error)}` : ''}`, l.status === 'done' || l.status === 'failed' ? '' : 'working');
  }
  const [part, l] = Object.entries(j.lessons || {})[0] || [];
  if (l && j.kind !== 'notes') return cardFor({ type: 'lesson', job: j.id, part });
  const reading = j.status === 'reading' || j.status === 'queued';
  return row(`/u/${j.id}${c.fresh ? '?new=1' : ''}`, reading ? 'spinner' : j.status === 'failed' ? 'help' : j.kind === 'notes' ? 'notes' : 'play', titleOf(j),
    reading ? (j.kind === 'topic' ? 'Being prepared' : 'Reading material') : j.status === 'failed' ? 'Could not be read' : j.kind === 'notes' ? `${plural(j.topics?.length || 0, 'module')} · Open study guide` : `${plural(j.questions?.length || 0, 'question')} · Open`, reading ? 'working' : '');
}

function starterPrompts() {
  const c = store.memory?.courses?.[0];
  if (c) {
    return [
      `Build a countdown study plan for ${c.name}`,
      `Quiz me on ${c.name} to find my weak spots`,
      'What should I focus on today?',
      `Teach me a key topic in ${c.name} from zero`,
    ];
  }
  return [
    'Teach me integration by parts from zero',
    'Quiz me on stoichiometry to check my level',
    'Add my courses and upcoming exam dates',
    'What should I study first?',
  ];
}

export function agentView(root) {
  let busy = false, alive = true, abort = null, live = null, liveRenderer = null, pendingAsk = null, timer = 0, here = null;
  let cards = [];
  const more = h('button', { class: 'icon-btn', 'aria-label': 'Conversation', onclick: () => menu(more, [{ label: 'Clear conversation', icon: 'trash', onclick: clear }], { label: 'Conversation' }) }, icon('more'));
  const top = topBar({ title: 'Study assistant', actions: [more] });
  const log = h('div', { class: 'agent-log', role: 'log', 'aria-live': 'polite' });

  const fileIn = h('input', { type: 'file', accept: 'image/*,application/pdf,.txt,.md', hidden: true, onchange: async () => {
    const f = fileIn.files?.[0]; fileIn.value = '';
    if (!f) return;
    toast(`Reading ${f.name}…`);
    try { await sendQuestion({ file: f, explanation: getSetting('explanation') || 'teach', courseId: here }); }
    catch (e) { toast(friendly(e)); }
  } });
  const uploadBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Upload slides, exam or photo', title: 'Upload slides, exam or photo', onclick: () => fileIn.click() }, icon('upload'));
  const text = h('textarea', { rows: 1, placeholder: 'Ask your study coach, paste a problem, or request a study plan…', 'aria-label': 'Your message', oninput: () => { autoGrow(text, 160); sync(); } });
  const send = h('button', { class: 'btn primary agent-send', type: 'submit', 'aria-label': 'Send' }, icon('send'));
  const sync = () => { send.disabled = busy || !text.value.trim(); };
  const form = h('form', { class: 'agent-form', onsubmit: (e) => { e.preventDefault(); const t = text.value.trim(); if (!busy && t) { text.value = ''; autoGrow(text, 160); say(t, undefined, pendingAsk ? here : null); } } }, fileIn, uploadBtn, text, send);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); form.requestSubmit(); } });
  const scroll = h('div', { class: 'scroll agent-scroll' }, h('main', { class: 'page agent-page' }, log));
  root.replaceChildren(top.bar, scroll, h('div', { class: 'agent-foot' }, form));
  top.sync();

  const near = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
  const down = (force = false) => { if (force || near()) scroll.scrollTop = scroll.scrollHeight; };
  const add = (el) => { const stick = near(); log.append(el); if (stick) down(true); return el; };
  const mine = (t) => add(h('div', { class: 'agent-msg me' }, h('p', {}, t)));
  const theirs = (t) => add(h('div', { class: 'agent-msg' }, ...renderReply([{ text: t }])));
  const redraw = () => { for (const { c, slot } of cards) fill(slot, cardFor(c)); };
  function showCards(list) {
    const wrap = h('div', { class: 'agent-cards' });
    for (const c of list) { const slot = h('div', { class: 'slot' }); cards.push({ c, slot }); fill(slot, cardFor(c)); wrap.append(slot); }
    add(wrap);
  }
  function showAsk({ question, options, open = true }) {
    const own = h('input', { type: 'text', placeholder: 'Or type your answer', 'aria-label': 'Your own answer', maxlength: 400 });
    const el = h('div', { class: 'agent-ask' }, h('p', { class: 'q' }, question));
    if (open) {
      el.append(h('div', { class: 'opts' }, options.map((o) => h('button', { class: 'opt', onclick: () => say(o, undefined, here) }, o))),
        h('form', { class: 'own', onsubmit: (e) => { e.preventDefault(); const t = own.value.trim(); if (t) say(t, undefined, here); } }, own,
          h('button', { class: 'icon-btn', type: 'submit', 'aria-label': 'Send your answer' }, icon('send'))));
      pendingAsk = el;
    } else el.classList.add('closed');
    add(el);
  }
  function showConfirm({ id, title, detail, cost, yes, no, open = true }) {
    const el = h('div', { class: 'agent-ask agent-confirm' }, h('p', { class: 'q' }, rich(title)), h('p', { class: 'muted small' }, detail), cost ? h('p', { class: 'small' }, cost) : null);
    if (open) {
      el.append(h('div', { class: 'opts' },
        h('button', { class: 'opt primary', onclick: () => say(yes, undefined, here, { confirm: id, action: 'yes' }) }, yes),
        h('button', { class: 'opt', onclick: () => say(no, undefined, here, { confirm: id, action: 'no' }) }, no)));
      pendingAsk = el;
    } else el.classList.add('closed');
    add(el);
  }
  const closeAsk = () => { if (!pendingAsk) return; pendingAsk.classList.add('closed'); pendingAsk.querySelectorAll('.opts, .own').forEach((x) => x.remove()); pendingAsk = null; };
  const status = h('div', { class: 'agent-doing', hidden: true }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', { class: 'label' }));
  const doing = (label) => { status.hidden = label == null; status.querySelector('.label').textContent = label || ''; if (label != null) { log.append(status); down(); } };

  const finishLive = (pieces = null) => {
    if (liveRenderer) { if (pieces) liveRenderer.flush(pieces); else liveRenderer.cancel(); }
    live = null; liveRenderer = null;
  };
  async function say(message, settings = currentSettings(), course = null, choice = null) {
    if (busy) return;
    log.querySelector('.agent-welcome')?.remove();
    here = course; busy = true; sync(); closeAsk(); form.classList.add('busy');
    const bubble = mine(message);
    down(true); doing(''); finishLive();
    let buf = '', failed = null, reached = false, opening = null;
    abort = new AbortController();
    try {
      const r = await apiFetch('/api/agent/thread', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
        body: JSON.stringify({ ...(choice || { message }), tz: new Date().getTimezoneOffset(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone, settings, ...(course && { course }) }) });
      if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || `request failed (${r.status})`), { unsent: true });
      reached = true;
      await readNdjson(r, (e) => {
        if (e.type === 'text') {
          doing(null);
          const stick = near();
          buf += e.delta;
          if (!live) { live = add(h('div', { class: 'agent-msg' })); liveRenderer = createStreamRenderer(live, renderReply); }
          liveRenderer.update([{ text: buf }], { live: true, onDraw: () => { if (stick) down(true); } });
        } else if (e.type === 'doing') { finishLive(buf ? [{ text: buf }] : null); buf = ''; doing(e.label); }
        else if (e.type === 'cards') { finishLive(buf ? [{ text: buf }] : null); buf = ''; showCards(e.cards); }
        else if (e.type === 'ask') { finishLive(buf ? [{ text: buf }] : null); buf = ''; doing(null); showAsk(e); }
        else if (e.type === 'confirm') { finishLive(buf ? [{ text: buf }] : null); buf = ''; doing(null); showConfirm(e); }
        else if (e.type === 'refresh') { if (e.what === 'memory') loadMemory().then(redraw); else refresh(); }
        else if (e.type === 'open') { opening = e.to; }
        else if (e.type === 'error') failed = e;
      });
      finishLive(buf ? [{ text: buf }] : null);
      if (failed) throw Object.assign(new Error(failed.error), { unsent: failed.unsent });
    } catch (e) {
      finishLive(buf ? [{ text: buf }] : null);
      if (!alive) return;
      if (e.unsent || !reached) { bubble.remove(); text.value = message; autoGrow(text, 160); add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e))); }
      else if (failed) add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e)));
      else { abort = null; return void wait(); } // keep composer locked while polling the in-flight server turn
    } finally {
      if (abort) { busy = false; abort = null; doing(null); form.classList.remove('busy'); sync(); }
      if (alive && !busy && !pendingAsk && matchMedia('(pointer: fine)').matches) text.focus();
    }
    // A problem started straight away: go to its lesson (back returns to this conversation).
    if (opening && alive) go(opening);
  }

  const clear = () => confirmSheet({
    title: 'Clear conversation?',
    message: 'Messages here are cleared. Your courses, study plans, exams, memory, and lessons stay intact.',
    confirm: 'Clear it',
    onConfirm: async () => { await api('/api/agent/thread', { method: 'DELETE' }); go('/a', { replace: true }); toast('Conversation cleared.'); },
  });

  const day = (at) => new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  async function load() {
    let t;
    try { t = await api('/api/agent/thread'); } catch (e) { if (alive) add(h('p', { class: 'agent-error', role: 'alert' }, friendly(e))); return; }
    if (!alive) return;
    log.replaceChildren(); cards = []; pendingAsk = null; live = null;
    for (const it of t.items) {
      if (it.role === 'gap') add(h('div', { class: 'agent-gap' }, day(it.at)));
      else if (it.cards) showCards(it.cards);
      else if (it.ask) showAsk(it.ask);
      else if (it.confirm) showConfirm(it.confirm);
      else if (it.role === 'user') mine(it.text);
      else theirs(it.text);
    }
    if (!t.items.length && !first) {
      add(h('div', { class: 'agent-welcome' },
        h('div', { class: 'avatar big' }, icon('sparkle')),
        h('h1', {}, 'Your study coach'),
        h('p', { class: 'muted' }, 'Build real countdown study plans, launch verified board lessons, run instant diagnostics, or organize your courses and exams.'),
        h('div', { class: 'welcome-grid' }, starterPrompts().map((p) => h('button', { class: 'welcome-chip', onclick: () => say(p) }, h('span', {}, p), icon('chevron'))))));
    }
    busy = t.busy; form.classList.toggle('busy', busy); sync(); doing(busy ? '' : null); down(true);
    if (busy) { timer = setTimeout(wait, 1500); return; }
    if (first) { const f = first; first = null; say(f.message, f.settings, f.course); }
    else if (!pendingAsk && matchMedia('(pointer: fine)').matches) text.focus();
  }

  async function wait() {
    if (!alive) return;
    let still = true;
    try { still = (await api('/api/agent/thread')).busy; } catch {}
    if (!alive) return;
    if (still) { timer = setTimeout(wait, 1500); return; }
    await Promise.allSettled([loadMemory(), refresh()]);
    if (alive) load();
  }

  load();
  const off = subscribe(redraw);
  return () => { alive = false; finishLive(); clearTimeout(timer); abort?.abort(); off(); };
}
