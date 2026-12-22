// /api/agent: the student's one conversation. A message goes to the model with the window so far; what comes back is
// checked sentence by sentence as it streams. When the student goes quiet, or the window grows long, the conversation is
// wrapped up: what should last goes to their notes, and the next window opens with a short summary.
import { forModel, runTurn, toolSpecs } from '../../engine/ai/agent.mjs';
import { calcScope, linesOf, parseValidTargets, tagStream, turnValues, vetEvents } from '../../engine/ai/board.mjs';
import { runPen } from '../../engine/ai/pen.mjs';
import { parseJsonAnswer, stream } from '../../engine/ai/provider.mjs';
import { QUESTION_STYLES } from '../../engine/plan/schema.mjs';
import { createLruCache } from '../../engine/shared/fs.mjs';
import { leaked } from '../../engine/shared/text.mjs';
import { cleanSettings } from '../../engine/settings.mjs';
import { SYSTEM, TOOLS, cardUpdate, doing, lessonMessage, studentCard } from '../agent.mjs';
import { accountSummary, isOwner, quotaCheck } from '../entitlements.mjs';
import { clampTz, httpError, readJson, reply, startNdjson } from '../http.mjs';
import { dayOf } from '../learner.mjs';
import { zoneOffset } from '../reminders.mjs';
import { clip } from '../sqlite.mjs';

const MAX_MESSAGE = 4000, WINDOW_CHARS = 110e3, TAIL = 6;
// Said in words: DeepSeek does not hold to a named tool_choice once a conversation has tool calls in it.
const LESSON_ON = '[The lesson switch is on: make this into a lesson now (call lesson), and write nothing.]';
const FAILED = 'I could not answer just now. Try again.';
const WRAP_UP = `[The app, not the student] This part of the conversation is being put away. Reply with one JSON object and nothing else:
{"summary": "at most 80 words: what they are working on, what was decided, what is still open", "changes": [edits to the notes as in the remember tool: action, note_id, text; only what will still matter in a month and is not there yet], "knows": [ideas they said they have], "lacks": [ideas they said they miss]}
Leave a list empty when there is nothing; most conversations change no notes.`;
const validZone = (z) => { try { return typeof z === 'string' && z.length < 64 && Boolean(new Intl.DateTimeFormat('en-US', { timeZone: z })); } catch { return false; } };
// A sentence ends at . ! ? before a space, or at a line end; "2.5" and "e.g.x" do not end one.
const SENTENCE = /^[\s\S]*?(?:[.!?](?=\s)|\n)/;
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
      const asked = m.ui?.ask || m.ui?.confirm;
      if (asked) items.push({ role: 'agent', [m.ui.ask ? 'ask' : 'confirm']: { ...asked, open: Boolean(m.pending) } });
      if (asked && m.said) items.push({ role: 'user', text: m.said });
      if (m.ui?.draw) items.push({ role: 'agent', events: [{ type: 'tag', name: 'draw', ...m.ui.draw }] });
      const cards = (m.ui?.cards || []).filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      if (cards.length) items.push({ role: 'agent', cards });
    }
  }
  return items;
}

export function createAgentRoutes({ config, db, ledger, jobs, memory, learner, study, ideas, practice, reminders, chat }) {
  const busy = new Set(), wrapping = new Map(), specs = toolSpecs(TOOLS);
  const pictures = createLruCache(60); // the last picture in a conversation, for the messages after it: student → { seq, file }
  const opening = (card) => [{ role: 'user', content: card }, { role: 'assistant', content: 'Ready.' }];
  const contextFor = (user, { tz = 0, zone = '', settings = {}, course = null, message = '' } = {}) => ({
    user, uid: user.id, tz, zone, today: dayOf(zone ? zoneOffset(zone, Date.now()) : tz), settings: cleanSettings(settings, config.NARRATOR), course, message,
    config, ledger, jobs, memory, learner, study, ideas, practice, reminders, chat, photo: () => pictures.get(user.id)?.file, lessonsLeft: () => (isOwner(user) ? null : accountSummary(db, user).credits),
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
    if (keep) chat.setWindow(uid, { card: studentCard(c, summary) });
  }
  const wrap = (user, opts) => { const p = wrapUp(user, opts).catch((e) => console.error(`agent wrap-up: ${e.stack || e.message}`)).finally(() => wrapping.delete(user.id)); wrapping.set(user.id, p); return p; };
  /** Wraps up every conversation left alone for a while. */
  async function sweep() {
    for (const uid of chat.idle(Date.now() - config.AGENT_IDLE_MS)) { const user = db.getUserById(uid); if (user && !busy.has(uid) && !wrapping.has(uid) && quotaCheck(db, user, 'practice').ok) await wrap(user); }
  }
  const sweeper = setInterval(() => sweep().catch(() => {}), 5 * 60e3);
  sweeper.unref();

  /** The answer to a confirmation card: does it, or not, with no model call either way. */
  async function decide({ c, open, yes, emit }) {
    const tool = TOOLS.find((t) => t.name === open.name), card = open.ui.confirm;
    let out = null;
    if (yes) { try { out = await tool.run(open.args, c); } catch (e) { out = { error: e.status ? e.message : 'it could not be started just now; try again' }; } }
    const text = !yes ? 'No lesson started.' : out.error ? `${out.error[0].toUpperCase()}${out.error.slice(1)}.` : 'Starting your lesson.';
    chat.save(c.uid, [{ ...open, pending: undefined, said: yes ? card.yes : card.no, content: !yes ? 'The student chose not to start it.' : out.content ?? `Error: ${out.error}`, ui: { confirm: card, ...(out?.ui?.cards && { cards: out.ui.cards }) } }, { role: 'assistant', content: text }]);
    if (out?.ui?.cards) emit({ type: 'cards', cards: out.ui.cards });
    if (out?.ui?.refresh) emit({ type: 'refresh', what: out.ui.refresh });
    emit({ type: 'text', text });
    if (out?.ui?.open) emit({ type: 'open', to: out.ui.open });
    emit({ type: 'done' });
  }

  /** Where the message is sent from: a course page, or a lesson with its board (and maybe a picture of their work). */
  function placeOf(user, body, tz) {
    const p = body.place || {};
    if (p.lesson) {
      const job = jobs.get(p.lesson.job), lesson = jobs.canAccess(user, job) ? jobs.lessonContext(job, String(p.lesson.part)) : null;
      if (!lesson) throw httpError(404, 'The tutor joins once the first boards are written.');
      const course = job.courseId ? memory.course(user.id, job.courseId) : null;
      return { lesson, job, part: String(p.lesson.part), id: `${job.id}/${p.lesson.part}`, course, at: p.lesson };
    }
    return { course: typeof p.course === 'string' ? memory.get(user.id, tz).courses.find((x) => x.id === p.course) || null : null };
  }

  async function turn(req, res, user) {
    const body = await readJson(req, 1.5e6), uid = user.id, choice = typeof body.confirm === 'string' ? body.confirm : null;
    const intent = ['lost', 'circle', 'check'].includes(body.intent) ? body.intent : null, message = String(body.message ?? '').trim();
    const image = typeof body.image === 'string' && body.image.length < 1.2e6 && /^[A-Za-z0-9+/=]+$/.test(body.image) ? body.image : null;
    if (!message && !choice && !intent && !image) throw httpError(400, 'say something');
    if (message.length > MAX_MESSAGE) throw httpError(400, `that is too long to send at once; keep it under ${MAX_MESSAGE} characters`);
    if (busy.has(uid)) throw httpError(409, 'still answering; wait for it to finish');
    busy.add(uid);
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      await wrapping.get(uid);
      const tz = clampTz(body.tz), place = placeOf(user, body, tz), c = contextFor(user, { tz, zone: validZone(body.zone) ? body.zone : '', settings: body.settings, course: place.course });
      const w = chat.window(uid), open = w.messages.findLast((m) => m.pending);
      const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
      if (choice) {
        if (open?.ui?.confirm?.id !== choice) throw httpError(409, 'that choice is no longer open');
        startNdjson(res);
        await decide({ c, open, yes: body.action === 'yes', emit });
        return;
      }
      const quota = quotaCheck(db, user, 'turn');
      if (!quota.ok) throw httpError(quota.status, quota.error);
      startNdjson(res);

      // The card is frozen at the start of a window; what changed on it since is said once, in the message it changed by.
      const card = studentCard(c, w.summary), first = !w.card, sent = w.messages.findLast((m) => m.card)?.card || w.card || card, update = card === sent ? '' : cardUpdate(sent, card);
      if (first) chat.setWindow(uid, { card });
      const asking = Boolean(open?.ui?.ask) && !image, photo = Boolean(image && body.source === 'photo');
      if (!place.lesson && Object.hasOwn(QUESTION_STYLES, body.lesson ?? '')) c.lesson = body.lesson; // the lesson switch is on, with this way of explaining
      const read = place.lesson ? lessonMessage({ lesson: place.lesson, id: place.id, place: place.at, message, intent, photo, guided: body.guided === true, window: w.messages })
        : { content: [place.course && `[On the page of their course ${place.course.name} [${place.course.id}].]`, c.lesson && LESSON_ON, photo && '[With a photo.]', message].filter(Boolean).join('\n') };
      const note = update ? `[UPDATE]\n${update}\n\n` : '';
      if (!asking) c.message = message;
      // An open question is answered by this message; an open confirmation is declined by it (they moved on).
      const mine = asking ? { ...open, pending: undefined, said: message, content: `${note}The student answered: ${message}` }
        : { role: 'user', ...read, content: note + read.content, text: message || { lost: 'I didn’t understand here', check: photo ? 'Check my handwritten work' : 'Check my work' }[intent] || (place.lesson ? 'Explain this' : 'A photo'),
          ...(place.at && { where: `board ${Number(place.at.board) + 1}`, ...(place.at.about && { about: clip(place.at.about, 300) }) }), ...(photo && { photo: true }) };
      if (update) mine.card = card;
      const declined = open && !asking ? { ...open, pending: undefined, content: 'Not started: the student wrote something else instead.' } : null;
      const swap = asking ? mine : declined, history = swap ? w.messages.map((m) => (m.seq === open.seq ? swap : m)) : w.messages;
      const at = (chat.recent(uid, 1)[0]?.seq ?? -1) + 1;
      chat.save(uid, [...(swap ? [swap] : []), ...(asking ? [] : [{ ...mine, seq: at }])]);
      if (image) pictures.set(uid, { seq: at, file: { mimeType: ['image/png', 'image/webp'].includes(body.imageMime) ? body.imageMime : 'image/jpeg', data: image, path: photo ? 'photo.jpg' : 'board.jpg' } });
      const talk = asking ? history : [...history, { ...mine, seq: at }], asked = forModel(talk), seen = pictures.get(uid), where = talk.findIndex((m) => m.seq === seen?.seq);
      if (where >= 0) asked[where].files = [seen.file];

      const vet = place.lesson ? { scope: calcScope(place.lesson.plan), values: turnValues(place.lesson.plan, place.at.screen, message), boardCount: place.lesson.plan.boards.length, validTargets: place.at.screen ? parseValidTargets(place.at.screen) : null } : {};
      let raw = '', tags = tagStream(), part = [], dropped = 0;
      // What the page gets goes out in order; a drawing is worked out first, and what follows it waits those 0.1 seconds.
      let line = Promise.resolve();
      const send = (e) => { line = line.then(() => emit(e)); };
      /** A drawing from its lines, or from those of the one on the board and more: { pic, errors, shows }, no pic when it is empty. */
      c.draw = async (lines, on) => {
        const base = on ? linesOf(place.at?.screen, on) : null, about = { program: place.lesson?.plan.program, facts: vet.scope }, ids = (d) => d.panels.flatMap((p) => p.shapes.map((x) => x.id));
        const [now, before] = await runPen([{ ...about, code: [...(base || []), ...[lines].flat()] }, { ...about, code: base || [] }]), had = new Set(ids(before)), fresh = ids(now).filter((id) => !had.has(id));
        for (const x of now.errors) console.log(`agent ${uid}: drawing: ${x}`);
        return { errors: now.errors, shows: fresh.join(', '), pic: fresh.length ? { panels: now.panels, attrs: base ? { on } : {}, ...(base && { fresh }) } : null };
      };
      const draw = async (e) => {
        const { pic, errors } = await c.draw(e.body, e.attrs.on);
        if (pic) Object.assign(e, pic);
        else { for (const k of ['name', 'attrs', 'body']) delete e[k]; Object.assign(e, { type: 'text', text: errors.length ? '(The drawing did not come out.)\n' : '' }); }
        emit(e);
      };
      const all = [], parts = [], cards = new Set(), said = (events) => { for (const e of vetEvents(events, vet)) if (e.type === 'dropped') console.log(`agent ${uid}: ${e.name} not shown (${e.why}): ${clip(e.body, 80)}`); else { part.push(e); all.push(e); if (e.name === 'draw') line = line.then(() => draw(e)); else send(e); } };
      const flush = (final) => {
        for (let m; raw && ((m = SENTENCE.exec(raw)) || final);) { const s = m ? m[0] : raw; raw = raw.slice(s.length); if (leaked(s)) dropped++; else said(tags.push(s)); }
        if (final) { said(tags.end()); tags = tagStream(); if (part.length) parts.push(part); part = []; }
      };
      const r = await runTurn({ model: config.AGENT_MODEL, system: SYSTEM, tools: TOOLS, ctx: c, maxSteps: config.AGENT_STEPS, signal: abort.signal, messages: [...opening(first ? card : w.card), ...asked],
        // Only a photo or a student's own work is worth thinking about first: everything else should start at once.
        effort: photo || intent === 'check' ? 'low' : undefined, maxTokens: photo || intent === 'check' ? 4000 : 2500, log: (m) => console.log(`agent ${uid}: ${m}`),
        onEvent(e) {
          if (e.type === 'text') { raw += e.delta; flush(false); return; }
          flush(true);
          if (e.type === 'tool') { const label = doing(e.name, e.args); if (label) send({ type: 'doing', label }); return; }
          const { ui } = e, fresh = (ui.cards || []).filter((x) => { const k = JSON.stringify(x); return !cards.has(k) && cards.add(k); });
          if (fresh.length) send({ type: 'cards', cards: fresh });
          for (const k of ['ask', 'confirm', 'practice']) if (ui[k]) send({ ...ui[k], type: k });
          if (ui.draw) send({ type: 'tag', name: 'draw', ...ui.draw });
          if (ui.refresh) send({ type: 'refresh', what: ui.refresh });
          if (ui.open) send({ type: 'open', to: ui.open });
        } });
      flush(true);
      await line;
      if (dropped) { console.log(`agent ${uid}: ${dropped} sentence(s) of leaked reasoning not shown`); for (const m of r.added) if (m.role === 'assistant' && m.content) m.content = m.content.split(/(?<=[.!?])(?=\s)|(?<=\n)/).filter((x) => !leaked(x)).join('').trim(); }
      const stopped = r.stopped === 'error' || r.stopped === 'aborted', added = stopped ? whole(r.added) : r.added;
      // What the student saw is kept beside what was written, when the two differ (marks, worked-out numbers).
      r.added.filter((m) => m.role === 'assistant' && m.content?.trim()).forEach((m, i) => { if (parts[i]?.some((e) => e.type === 'tag' || e.flag)) m.shown = parts[i]; });
      if (added.length || !stopped) chat.save(uid, added); else if (asking) chat.save(uid, [open]); else chat.cut(uid, at);
      if (r.steps || r.usage.input) db.recordUsage({ userId: uid, kind: 'agent', ...(place.job && { jobId: place.job.id, part: place.part }), model: config.AGENT_MODEL, usage: r.usage, ms: r.ms });
      if (r.stopped === 'error') { console.error(`agent ${uid}: ${r.error?.message}`); emit({ type: 'error', error: FAILED, ...(!added.length && { unsent: true }) }); return; }
      if (r.stopped === 'aborted') return;
      if (!all.length && !r.added.some((m) => m.ui)) emit({ type: 'text', text: 'I could not finish that. Ask again, or put it another way.' });
      learned(user, place, intent, all).catch((e) => console.error(`agent ${uid}: ${e.message}`));
      emit({ type: 'done' });
      if (w.card.length + size(w.messages) + size(added) > WINDOW_CHARS) wrap(user, { keep: TAIL });
    } catch (e) {
      if (!e.status) console.error(`agent: ${e.stack || e.message}`);
      if (!res.headersSent) throw e;
      if (!res.writableEnded) res.write(`${JSON.stringify({ type: 'error', error: e.status ? e.message : FAILED })}\n`);
    } finally { busy.delete(uid); if (res.headersSent && !res.writableEnded) res.end(); }
  }

  /** What a message says about the student: they are stuck at this board, or their own work was right or not. */
  async function learned(user, { lesson, job, part, at }, intent, events) {
    const verdict = events.find((e) => e.name === 'verdict')?.attrs;
    const about = lesson ? { ideas: lesson.ideas.slice(0, 1), job: job.id, part, lesson: lesson.lesson.shared || '', board: Number(at.origin ?? at.board) || 0 } : { ideas: verdict?.idea ? (await ideas.resolve([verdict.idea], { userId: user.id })).filter(Boolean) : [] };
    if (!about.ideas.length) return;
    if (intent === 'lost') { learner.record(user.id, { kind: 'stuck', ...about, ...(at.said && { heard: clip(at.said, 160) }), ref: `${job.id}/${part}/${about.board}/${dayOf()}` }); jobs.improve(about.lesson, about.board); }
    if (verdict) learner.record(user.id, { kind: 'work', ...about, o: { right: 1, partial: 0.5, wrong: 0 }[verdict.status], ...(verdict.mistake && verdict.status !== 'right' && { says: verdict.mistake }) });
  }

  async function route(req, res, url, user) {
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
