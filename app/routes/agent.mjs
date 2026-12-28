// /api/agent: the student's one conversation. A message goes to the model with the window so far; what comes back is
// checked sentence by sentence as it streams. When the student goes quiet, or the window grows long, the conversation is
// wrapped up: what should last goes to their notes, and the next window opens with a short summary.
import { forModel, runTurn, toolSpecs } from '../../engine/ai/agent.mjs';
import { parseValidTargets, tagStream, vetEvents } from '../../engine/ai/board.mjs';
import { runPen } from '../../engine/ai/pen.mjs';
import { parseJsonAnswer, stream } from '../../engine/ai/provider.mjs';
import { leaked } from '../../engine/shared/text.mjs';
import { SYSTEM, TOOLS, cardUpdate, doing, lessonMessage, pageMessage, studentCard } from '../agent.mjs';
import { quotaCheck } from '../entitlements.mjs';
import { clampTz, httpError, readJson, reply, startNdjson } from '../http.mjs';
import { dayOf } from '../learner.mjs';
import { zoneOffset } from '../reminders.mjs';
import { clip } from '../sqlite.mjs';

const MAX_MESSAGE = 4000, WINDOW_CHARS = 110e3, TAIL = 6, TURN_MS = 10 * 60e3;
// Said in words: DeepSeek does not hold to a named tool_choice once a conversation has tool calls in it.
const LESSON_ON = '[The lesson switch is on: make this into a lesson now (call lesson), and write nothing.]';
const FAILED = 'I could not answer just now. Try again.';
const WRAP_UP = `[The app, not the student] This part of the conversation is being put away. Reply with one JSON object and nothing else:
{"summary": "at most 80 words: what they are working on, what was decided, what is still open", "changes": [edits to the notes as in the remember tool: action, note_id, text; only what will still matter in a month and is not there yet], "knows": [ideas they said they have], "lacks": [ideas they said they miss]}
Leave a list empty when there is nothing; most conversations change no notes.`;
const validZone = (z) => { try { return typeof z === 'string' && z.length < 64 && Boolean(new Intl.DateTimeFormat('en-US', { timeZone: z })); } catch { return false; } };
// A sentence ends at . ! ? before a space, or at a line end; "2.5" and "e.g.x" do not end one.
const SENTENCE = /^[\s\S]*?(?:[.!?](?=\s)|\n)/;
// Questions that need a brief moment of reasoning; quick navigation and course admin turns stay instant.
const NEEDS_THOUGHT = /\b(?:why|how does|prove|derive|derivation|solve|calculate|compute|integrate|differentiate|explain|what happens|compare|mistake|wrong|check)\b|[=∫√∑∏^]|\\(?:frac|int|sum|lim|det)/i;
const size = (messages) => messages.reduce((n, m) => n + String(m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);

/** A turn cut short keeps what was said, not tool calls that never got their results. */
function whole(added) {
  let end = added.length;
  while (end && (added[end - 1].role === 'tool' || added[end - 1].tool_calls?.length)) end--;
  return added.slice(0, end);
}

/** The conversation as the page draws it. `lesson`: only what was said beside that lesson. */
export function shownItems(messages, { lesson = null, gap = 90 * 60e3 } = {}) {
  const items = [];
  let seen = new Set(), last = null, here = null;
  for (const m of messages) {
    if (m.role === 'user') here = m.lesson || null;
    if (lesson && here !== lesson) continue;
    if (m.role === 'user' && last != null && m.at - last > gap) items.push({ role: 'gap', at: m.at });
    last = m.at;
    if (m.role === 'user' || m.said) seen = new Set();
    if (m.role === 'user') items.push({ role: 'user', text: m.text, ...(m.lesson && { lesson: m.lesson, where: m.where, about: m.about }), ...(m.photo && { photo: true }) });
    else if (m.role === 'assistant' && (m.shown?.length || m.content?.trim())) items.push({ role: 'agent', events: m.shown || [{ type: 'text', text: m.content.trim() }] });
    else if (m.role === 'tool') {
      const asked = m.ui?.ask;
      if (asked) items.push({ role: 'agent', ask: { ...asked, open: Boolean(m.pending) } });
      if (asked && m.said) items.push({ role: 'user', text: m.said });
      if (m.ui?.draw) items.push({ role: 'agent', events: [{ type: 'tag', name: 'draw', ...m.ui.draw }] });
      const cards = (m.ui?.cards || []).filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      if (cards.length) items.push({ role: 'agent', cards });
    }
  }
  return items;
}

export function createAgentRoutes({ config, db, ledger, jobs, lessons, memory, learner, study, ideas, names, curriculum, practice, reminders, chat }) {
  const busy = new Map(), wrapping = new Map(), specs = toolSpecs(TOOLS);
  const opening = (card) => [{ role: 'user', content: card }, { role: 'assistant', content: 'Ready.' }];
  const contextFor = (user, { tz = 0, zone = '', course = null, beside = null, message = '' } = {}) => ({
    user, uid: user.id, tz, zone, today: dayOf(zone ? zoneOffset(zone, Date.now()) : tz), course, beside, message,
    config, ledger, jobs, lessons, memory, learner, study, ideas, names, curriculum, practice, reminders, chat, photo: () => chat.picture(user.id)?.file,
  });

  /** Puts the window away: its lasting facts into the notes, the rest into a short summary. Runs while nobody waits. */
  async function wrapUp(user, { keep = 0 } = {}) {
    const uid = user.id, w = chat.window(uid), c = contextFor(user), t0 = Date.now();
    if (!w.messages.length) return;
    let summary = '';
    try {
      // The same start as every turn, so nearly all of this call is read from the provider's cache.
      const r = await stream(config.AGENT_MODEL, { stage: 'agent', system: SYSTEM, messages: [...opening(w.card), ...forModel(w.messages), { role: 'user', content: WRAP_UP }], tools: specs, toolChoice: 'none', maxTokens: 700, effort: 'none' }, () => {});
      db.recordUsage({ userId: uid, kind: 'wrap-up', model: config.AGENT_MODEL, usage: r.usage, ms: Date.now() - t0 });
      const out = parseJsonAnswer(r.text), each = (x) => (Array.isArray(x) ? x : []);
      summary = clip(out.summary, 700);
      // Each change stands alone: one the notes refuse does not lose the others.
      for (const x of each(out.changes).slice(0, 8)) { try { memory.curate(uid, [{ action: x.action, id: x.note_id, text: x.text }]); } catch (e) { console.log(`agent ${uid}: a note was not kept: ${e.message.slice(0, 120)}`); } }
      for (const [names, o] of [[each(out.knows), 1], [each(out.lacks), 0]]) for (const id of names.length ? await ideas.resolve(names.slice(0, 8), { userId: uid }) : []) if (id) learner.record(uid, { kind: 'says', ideas: [id], o });
    } catch (e) { console.log(`agent ${uid}: wrap-up failed (${e.message.slice(0, 160)}); the last messages are kept as they were`); }
    summary ||= clip([w.summary, ...w.messages.filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content)).slice(-4).map((m) => `${m.role === 'user' ? 'Student' : 'You'}: ${clip(m.text || m.content, 160)}`)].join(' '), 900);
    const tail = keep ? w.messages.slice(-keep) : [], from = tail.findIndex((m) => m.role === 'user');
    chat.setWindow(uid, { start: from >= 0 ? tail[from].seq : w.messages.at(-1).seq + 1, summary, card: '', ...(!keep && { at: Date.now() }) });
    if (keep) chat.setWindow(uid, { card: studentCard(c, summary) }); else chat.dropPicture(uid);
  }
  const wrap = (user, opts) => { const p = wrapUp(user, opts).catch((e) => console.error(`agent wrap-up: ${e.stack || e.message}`)).finally(() => wrapping.delete(user.id)); wrapping.set(user.id, p); return p; };
  /** Wraps up every conversation left alone for a while. */
  async function sweep() {
    for (const uid of chat.idle(Date.now() - config.AGENT_IDLE_MS)) { const user = db.getUserById(uid); if (user && !busy.has(uid) && !wrapping.has(uid) && quotaCheck(db, user, 'practice').ok) await wrap(user); }
  }
  const sweeper = setInterval(() => sweep().catch(() => {}), 5 * 60e3);
  sweeper.unref();

  /** Where the message is sent from: a page and what stands on it, a practice question on it, or a lesson with its board (and maybe a picture of their work). */
  function placeOf(user, body, tz) {
    const p = body.place || {}, question = p.question ? practice.forTutor(user.id, p.question) : null;
    if (p.lesson) {
      const l = lessons.get(p.lesson.id);
      if (!lessons.canSee(user.id, l) || l.status !== 'ready') throw httpError(404, 'The tutor joins once the lesson is ready.');
      return { lesson: l, course: memory.courses(user.id).find((c) => c.ideas.includes(l.idea)) || null, at: p.lesson, question };
    }
    return { course: typeof p.course === 'string' ? memory.get(user.id, tz).courses.find((x) => x.id === p.course) || null : null, page: clip(p.page, 80), screen: String(p.screen ?? '').slice(0, 3500), question };
  }

  /** Answers a message to the end, also when the connection goes: the page picks the answer up with GET. Only the student stops it. */
  async function turn(req, res, user) {
    const body = await readJson(req, 1.5e6), uid = user.id;
    const intent = ['lost', 'circle', 'check'].includes(body.intent) ? body.intent : null, message = String(body.message ?? '').trim();
    const image = typeof body.image === 'string' && body.image.length < 1.2e6 && /^[A-Za-z0-9+/=]+$/.test(body.image) ? body.image : null;
    if (!message && !intent && !image) throw httpError(400, 'say something');
    if (message.length > MAX_MESSAGE) throw httpError(400, `that is too long to send at once; keep it under ${MAX_MESSAGE} characters`);
    const same = JSON.stringify([message, intent, image, body.place?.lesson?.id]), stop = new AbortController(), { promise: done, resolve: free } = Promise.withResolvers();
    // Sent again after a cut, by the browser or the student: the page waits for the answer under way instead of paying for another.
    if (busy.get(uid)?.same === same) { startNdjson(res); return void res.end(`${JSON.stringify({ type: 'error', lost: true })}\n`); }
    const quota = quotaCheck(db, user, 'turn');
    if (!quota.ok) throw httpError(quota.status, quota.error);
    // Another one, sent from the next page while an answer is still coming, is answered right after it.
    for (let running; (running = busy.get(uid));) {
      if (running.same === same) { if (!res.headersSent) startNdjson(res); return void res.end(`${JSON.stringify({ type: 'error', lost: true })}\n`); }
      if (running.next) {
        if (!res.headersSent) throw httpError(409, 'still answering; wait for it to finish');
        return void res.end(`${JSON.stringify({ type: 'error', error: 'still answering; wait for it to finish', unsent: true })}\n`);
      }
      running.next = stop;
      if (!res.headersSent) startNdjson(res);
      await running.done;
      if (stop.signal.aborted) return void res.end(`${JSON.stringify({ type: 'error', unsent: true })}\n`);
    }
    busy.set(uid, { same, stop, done });
    try {
      await wrapping.get(uid);
      const tz = clampTz(body.tz), place = placeOf(user, body, tz), c = contextFor(user, { tz, zone: validZone(body.zone) ? body.zone : '', course: place.course, beside: place.lesson });
      const w = chat.window(uid), open = w.messages.findLast((m) => m.pending);
      const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
      if (!res.headersSent) startNdjson(res);

      // The card is frozen at the start of a window; what changed on it since is said once, in the message it changed by.
      const card = studentCard(c, w.summary), first = !w.card, sent = w.messages.findLast((m) => m.card)?.card || w.card || card, update = card === sent ? '' : cardUpdate(sent, card);
      if (first) chat.setWindow(uid, { card });
      const asking = Boolean(open?.ui?.ask) && !image && body.fresh !== true, photo = Boolean(image && body.source === 'photo');
      c.lesson = !place.lesson && body.lesson === true; // the lesson switch is on
      const read = place.lesson ? lessonMessage({ text: lessons.text(place.lesson.id), id: place.lesson.id, place: place.at, message, intent, photo, guided: body.guided === true, window: w.messages })
        : pageMessage({ ...place, lines: [c.lesson && LESSON_ON, photo && '[With a photo.]'], message, window: w.messages });
      const note = `${update ? `[UPDATE]\n${update}\n\n` : ''}${place.question ? `${place.question}\n\n` : ''}`;
      if (!asking) c.message = message;
      // An open question is answered by this message, unless a picture came instead or it was not there to be seen.
      const mine = asking ? { ...open, pending: undefined, said: message, content: `${note}The student answered: ${message}` }
        : { role: 'user', ...read, content: note + read.content, text: message || { lost: 'I didn’t understand here', check: photo ? 'Check my handwritten work' : 'Check my work' }[intent] || (place.lesson ? 'Explain this' : 'A photo'),
          ...(place.at && { where: place.at.time, ...(place.at.about && { about: clip(place.at.about, 300) }) }), ...(photo && { photo: true }) };
      if (update) mine.card = card;
      const declined = open && !asking ? { ...open, pending: undefined, content: `The student ${image ? 'sent a picture' : 'went on with something else'} instead of answering.` } : null;
      const swap = asking ? mine : declined, history = swap ? w.messages.map((m) => (m.seq === open.seq ? swap : m)) : w.messages;
      const at = (chat.recent(uid, 1)[0]?.seq ?? -1) + 1;
      chat.save(uid, [...(swap ? [swap] : []), ...(asking ? [] : [{ ...mine, seq: at }])]);
      if (image) chat.setPicture(uid, at, { mimeType: ['image/png', 'image/webp'].includes(body.imageMime) ? body.imageMime : 'image/jpeg', data: image, path: photo ? 'photo.jpg' : 'board.jpg' });
      const talk = asking ? history : [...history, { ...mine, seq: at }], asked = forModel(talk), seen = chat.picture(uid), where = talk.findIndex((m) => m.seq === seen?.seq);
      if (where >= 0) asked[where].files = [seen.file];

      const vet = place.lesson ? { screen: parseValidTargets(place.at.screen), parts: lessons.about(place.lesson).parts?.length || 0 } : {};
      let raw = '', tags = tagStream(), part = [], dropped = 0;
      // What the page gets goes out in order; a drawing is worked out first, and what follows it waits those 0.1 seconds.
      let line = Promise.resolve();
      const send = (e) => { line = line.then(() => emit(e)); };
      /** A drawing from its lines: { pic, errors, shows }, no pic when nothing came of them. */
      c.draw = async (lines) => {
        const { panels, errors } = await runPen([lines].flat());
        for (const x of errors) console.log(`agent ${uid}: drawing: ${x}`);
        return { errors, shows: panels.flatMap((p) => p.shapes.map((x) => x.id)).join(', '), pic: panels.length ? { panels, attrs: {} } : null };
      };
      const draw = async (e) => {
        const { pic, errors } = await c.draw(e.body);
        if (pic) Object.assign(e, pic);
        else { for (const k of ['name', 'attrs', 'body']) delete e[k]; Object.assign(e, { type: 'text', text: errors.length ? '(The drawing did not come out.)\n' : '' }); }
        emit(e);
      };
      const all = [], parts = [], cards = new Set(), said = (events) => { for (const e of vetEvents(events, vet)) if (e.type === 'dropped') console.log(`agent ${uid}: ${e.name} not shown (${e.why}): ${clip(e.body, 80)}`); else { part.push(e); all.push(e); if (e.name === 'draw') line = line.then(() => draw(e)); else send(e); } };
      const flush = (final) => {
        for (let m; raw && ((m = SENTENCE.exec(raw)) || final);) { const s = m ? m[0] : raw; raw = raw.slice(s.length); if (leaked(s)) dropped++; else said(tags.push(s)); }
        if (final) { said(tags.end()); tags = tagStream(); if (part.length) parts.push(part); part = []; }
      };
      const r = await runTurn({ model: config.AGENT_MODEL, system: SYSTEM, tools: TOOLS, ctx: c, maxSteps: config.AGENT_STEPS, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(TURN_MS)]), messages: [...opening(first ? card : w.card), ...asked],
        // Think briefly on photos, board intents, practice help, math/why questions, and after compute; quick admin turns stay instant.
        effort: (added) => (photo || intent || Boolean(place.question) || NEEDS_THOUGHT.test(message) || added.some((m) => m.name === 'compute') ? 'low' : undefined), maxTokens: 5000, log: (m) => console.log(`agent ${uid}: ${m}`),
        onEvent(e) {
          if (e.type === 'text') { raw += e.delta; flush(false); return; }
          flush(true);
          if (e.type === 'tool') { const label = doing(e.name, e.args); if (label) send({ type: 'doing', label }); return; }
          const { ui } = e, fresh = (ui.cards || []).filter((x) => { const k = JSON.stringify(x); return !cards.has(k) && cards.add(k); });
          if (fresh.length) send({ type: 'cards', cards: fresh });
          for (const k of ['ask', 'practice', 'learn']) if (ui[k]) send({ ...ui[k], type: k });
          if (ui.draw) send({ type: 'tag', name: 'draw', ...ui.draw });
          if (ui.refresh) send({ type: 'refresh', what: ui.refresh });
          if (ui.open) send({ type: 'open', to: ui.open });
        } });
      flush(true);
      await line;
      if (dropped) { console.log(`agent ${uid}: ${dropped} sentence(s) of leaked reasoning not shown`); for (const m of r.added) if (m.role === 'assistant' && m.content) m.content = m.content.split(/(?<=[.!?])(?=\s)|(?<=\n)/).filter((x) => !leaked(x)).join('').trim(); }
      const stopped = r.stopped === 'error' || r.stopped === 'aborted', added = stopped ? whole(r.added) : r.added;
      // Nobody is there to get the message back and send it again: it stays, with a word on what happened.
      if (stopped && !added.length && res.destroyed && !stop.signal.aborted) added.push({ role: 'assistant', content: FAILED });
      // What the student saw is kept beside what was written, when the two differ (marks, worked-out numbers).
      r.added.filter((m) => m.role === 'assistant' && m.content?.trim()).forEach((m, i) => { if (parts[i]?.some((e) => e.type === 'tag' || e.flag)) m.shown = parts[i]; });
      if (added.length || !stopped) chat.save(uid, added); else if (asking) chat.save(uid, [open]); else chat.cut(uid, at);
      if (r.steps || r.usage.input) db.recordUsage({ userId: uid, kind: 'agent', ...(place.lesson && { jobId: place.lesson.id }), model: config.AGENT_MODEL, usage: r.usage, ms: r.ms });
      if (stop.signal.aborted) { emit(added.length ? { type: 'done' } : { type: 'error', unsent: true }); return; }
      if (stopped) { console.error(`agent ${uid}: ${r.error?.message || 'took too long'}`); emit({ type: 'error', error: r.error?.status ? r.error.message : FAILED, ...(!added.length && { unsent: true }) }); return; }
      if (!all.length && !r.added.some((m) => m.ui)) emit({ type: 'text', text: 'I could not finish that. Ask again, or put it another way.' });
      learned(user, place, intent, all).catch((e) => console.error(`agent ${uid}: ${e.message}`));
      emit({ type: 'done' });
      if (w.card.length + size(w.messages) + size(added) > WINDOW_CHARS) wrap(user, { keep: TAIL });
    } catch (e) {
      if (!e.status) console.error(`agent: ${e.stack || e.message}`);
      if (!res.headersSent) throw e;
      if (!res.writableEnded) res.write(`${JSON.stringify({ type: 'error', error: e.status ? e.message : FAILED })}\n`);
    } finally { if (busy.get(uid)?.done === done) busy.delete(uid); free(); if (res.headersSent && !res.writableEnded) res.end(); }
  }

  /** What a message says about the student: they are stuck at this board, or their own work was right or not. */
  async function learned(user, { lesson, at }, intent, events) {
    const verdict = events.find((e) => e.name === 'verdict')?.attrs, idea = lesson?.idea || (verdict?.idea && (await ideas.resolve([verdict.idea], { userId: user.id }))[0]);
    if (!idea) return;
    const about = { ideas: [idea], ...(lesson && { job: lesson.id }) };
    if (intent === 'lost' && lesson) learner.record(user.id, { kind: 'stuck', ...about, t: Math.round(Number(at.t) || 0), ...(at.said && { heard: clip(at.said, 160) }), ref: `${lesson.id}/${at.part}/${dayOf()}` });
    if (verdict) learner.record(user.id, { kind: 'work', ...about, o: { right: 1, partial: 0.5, wrong: 0 }[verdict.status], ...(verdict.mistake && verdict.status !== 'right' && { says: verdict.mistake }) });
  }
  async function route(req, res, url, user) {
    if (url.pathname === '/api/agent/stop' && req.method === 'POST') { const b = busy.get(user.id); b?.next?.abort(); b?.stop.abort(); return reply(res, 200, { ok: true }); }
    if (url.pathname !== '/api/agent') return false;
    if (req.method === 'POST') { await turn(req, res, user); return true; }
    if (req.method === 'GET') return reply(res, 200, { busy: busy.has(user.id), items: shownItems(chat.recent(user.id), { lesson: url.searchParams.get('lesson'), gap: config.AGENT_IDLE_MS }) });
    if (req.method !== 'DELETE') return reply(res, 405, { error: 'GET, POST or DELETE' });
    if (busy.has(user.id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
    chat.clear(user.id);
    return reply(res, 200, { ok: true });
  }
  return { route, sweep, close: () => clearInterval(sweeper) };
}
