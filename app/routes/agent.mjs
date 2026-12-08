import { forModel, runTurn } from '../../engine/ai/agent.mjs';
import { complete } from '../../engine/ai/provider.mjs';
import { DOING, SYSTEM, TOOLS, contextFor, studentBlock } from '../agent.mjs';
import { readJson, send } from '../http.mjs';
import { quotaCheck } from '../plans.mjs';

const reply = (res, status, body) => (send(res, status, body), true);
const MAX_MESSAGE = 4000;
// The model is sent at most WINDOW messages of a thread. Past that the oldest turns are summed up in a few lines and
// left out, down to KEEP: done in one go and rarely, because every cut makes the next request start differently
// (one uncached request), while a thread that only grows is billed at the cached rate.
const WINDOW = 48, KEEP = 20;

/** What the screen shows of a thread: what each side said, the cards, and the questions asked with their answers. */
export function shownItems(messages) {
  const items = [];
  let seen = new Set(); // a card is shown once a turn
  for (const m of messages) {
    if (m.role === 'user' || m.said) seen = new Set();
    if (m.role === 'user') items.push({ role: 'user', text: m.content });
    else if (m.role === 'assistant' && m.content?.trim()) items.push({ role: 'agent', text: m.content.trim() });
    else if (m.role === 'tool') {
      const cards = (m.ui?.cards || []).filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      if (cards.length) items.push({ role: 'agent', cards });
      if (m.ui?.ask) {
        items.push({ role: 'agent', ask: { ...m.ui.ask, open: Boolean(m.pending) } });
        if (!m.pending && m.said) items.push({ role: 'user', text: m.said });
      }
    }
  }
  return items;
}

/**
 * The study agent (app/agent.mjs) as conversations:
 *   GET    /api/agent/threads          the student's threads
 *   POST   /api/agent/threads          a new thread from a first message; the answer streams back
 *   GET    /api/agent/threads/<id>     one thread as the screen shows it
 *   POST   /api/agent/threads/<id>     the next message (or the answer to the agent's question); streams back
 *   DELETE /api/agent/threads/<id>
 * A streamed answer is one JSON object a line: { type: 'thread', id, title } first on a new thread, then
 * { type: 'text', delta }, { type: 'doing', label }, { type: 'cards', cards }, { type: 'ask', question, options },
 * { type: 'refresh', what }, and last { type: 'done' } or { type: 'error', error }.
 */
export function createAgentRoutes({ config, db, ledger, jobs, learning, memory, threads }) {
  const busy = new Set();

  /** Shortens what the model is sent of a long thread; returns the messages to send and the summary to give with them. */
  async function windowOf(thread, signal) {
    let live = thread.messages.filter((m) => m.seq >= thread.modelFrom), summary = thread.summary;
    if (live.length <= WINDOW) return { live, summary };
    const start = live.findIndex((m, i) => m.role === 'user' && live.length - i <= KEEP);
    if (start <= 0) return { live, summary };
    const dropped = live.slice(0, start);
    try {
      const said = dropped.map((m) => (m.role === 'user' ? `Student: ${m.content}` : m.role === 'assistant' ? (m.content && `Assistant: ${m.content}`)
        : `(${m.name}: ${m.said ? `student answered "${m.said}"` : String(m.content).slice(0, 200)})`)).filter(Boolean).join('\n').slice(-12000);
      const r = await complete(config.AGENT_MODEL, { stage: 'agent-summary', maxTokens: 400, signal, effort: 'none',
        system: 'You keep notes for a study assistant. Sum up the conversation below in at most 80 words: what the student wanted, what was decided or changed, and anything still open. Plain sentences, no list.',
        messages: [{ role: 'user', content: `${summary ? `Notes so far: ${summary}\n\n` : ''}${said}` }] });
      summary = r.text.trim();
      db?.recordUsage?.({ userId: thread.userId, kind: 'agent_summary', model: config.AGENT_MODEL, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
    } catch (e) { console.log(`agent ${thread.id}: summary failed (${e.message}); older turns dropped without one`); }
    threads.setWindow(thread.id, live[start].seq, summary);
    return { live: live.slice(start), summary };
  }

  async function turn(req, res, user, threadId) {
    const body = await readJson(req, 4e4);
    const message = String(body.message ?? '').trim();
    if (!message) return reply(res, 400, { error: 'say something' });
    if (message.length > MAX_MESSAGE) return reply(res, 400, { error: `that is too long to send at once; keep it under ${MAX_MESSAGE} characters` });
    const tz = Math.max(-840, Math.min(840, Number(body.tz) || 0));
    const settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    if (threadId && !threads.get(user.id, threadId)) return reply(res, 404, { error: 'no such conversation' });
    // One turn at a time for a student, so the day's allowance is checked against every turn before it.
    const lock = user.id;
    if (busy.has(lock)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
    const quota = quotaCheck(db, ledger, user, 'tutor', 0);
    if (!quota.ok) return reply(res, quota.status, { error: quota.error });
    busy.add(lock);
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      const made = !threadId;
      const thread = { ...(made ? { ...threads.create(user.id, message), messages: [] } : threads.get(user.id, threadId)), userId: user.id };
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
      const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
      if (made) emit({ type: 'thread', id: thread.id, title: thread.title });

      // What the student said: the answer to the agent's open question when there is one, a new message otherwise.
      const open = thread.messages.findLast((m) => m.pending);
      const mine = open
        ? { ...open, pending: undefined, said: message, content: open.ui.ask.options.includes(message) ? `The student chose: ${message}` : `The student typed their own answer: ${message}` }
        : { role: 'user', content: message };
      const { live, summary } = await windowOf(thread, abort.signal);
      const history = open ? live.map((m) => (m.seq === open.seq ? mine : m)) : [...live, mine];
      // A card is shown once a turn, however many tools point at the same thing.
      const seen = new Set(), fresh = (cards = []) => cards.filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      let said = false;
      const c = contextFor({ user, tz, settings, memory, jobs, learning, ledger, config });
      const r = await runTurn({
        model: config.AGENT_MODEL, system: SYSTEM, tools: TOOLS, ctx: c, signal: abort.signal, maxSteps: config.AGENT_STEPS,
        messages: [{ role: 'user', content: studentBlock(memory.get(user.id, tz), c.today, summary) }, ...forModel(history)],
        log: (m) => console.log(`agent ${thread.id}: ${m}`),
        onEvent(e) {
          if (e.type === 'text') { said = true; emit(e); }
          else if (e.type === 'tool') { if (DOING[e.name]) emit({ type: 'doing', label: DOING[e.name] }); }
          else if (e.type === 'ui') {
            const cards = fresh(e.ui.cards);
            if (cards.length) emit({ type: 'cards', cards });
            if (e.ui.ask) emit({ type: 'ask', ...e.ui.ask });
            if (e.ui.refresh) emit({ type: 'refresh', what: e.ui.refresh });
          }
        },
      });
      // A turn the model never answered leaves nothing behind (the student sends it again); any other is kept as far
      // as it got, so what its tools did is not forgotten.
      const failed = r.stopped === 'error' && !r.added.length;
      if (!failed) { threads.save(thread.id, [mine, ...r.added]); if (made) threads.prune(user.id); }
      else if (made) threads.remove(user.id, thread.id);
      if (r.steps || r.usage.input) db?.recordUsage?.({ userId: user.id, kind: 'agent', model: config.AGENT_MODEL, usage: r.usage, fromCache: 0, ms: r.ms });
      if (r.stopped === 'error') {
        console.error(`agent ${thread.id}: ${r.error?.message}`);
        emit({ type: 'error', error: 'The assistant could not answer just now. Try again.', ...(failed && { unsent: true }) });
      } else {
        // The model ended without a word (the steps ran out, or it said nothing): the student is still told something.
        if ((r.stopped === 'limit' || r.stopped === 'empty') && !said) emit({ type: 'text', delta: 'I could not finish that. Ask again, or put it another way.' });
        emit({ type: 'done', stopped: r.stopped });
      }
      res.end();
    } catch (e) {
      console.error(`agent: ${e.stack || e.message}`);
      if (res.headersSent) { if (!res.writableEnded) res.end(`${JSON.stringify({ type: 'error', error: 'The assistant could not answer just now. Try again.' })}\n`); } else reply(res, e.status || 500, { error: e.status ? e.message : 'the assistant failed' });
    } finally { busy.delete(lock); }
    return true;
  }

  return async function handleAgentRoute(req, res, url, user) {
    const p = url.pathname;
    if (!p.startsWith('/api/agent/')) return false;
    if (p === '/api/agent/threads') {
      if (req.method === 'GET') return reply(res, 200, { threads: threads.list(user.id) });
      if (req.method === 'POST') return turn(req, res, user, null);
    }
    const [, id] = /^\/api\/agent\/threads\/([a-f0-9]{12})$/.exec(p) || [];
    if (!id) return false;
    if (req.method === 'POST') return turn(req, res, user, id);
    if (req.method === 'GET') {
      const t = threads.get(user.id, id);
      return t ? reply(res, 200, { id: t.id, title: t.title, at: t.at, busy: busy.has(id), items: shownItems(t.messages) }) : reply(res, 404, { error: 'no such conversation' });
    }
    if (req.method === 'DELETE') {
      if (busy.has(id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
      return threads.remove(user.id, id) ? reply(res, 200, { ok: true }) : reply(res, 404, { error: 'no such conversation' });
    }
    return false;
  };
}
