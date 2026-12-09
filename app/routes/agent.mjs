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
const SHOWN = 300; // how many of a long conversation's last messages the screen is given

/** From which of the messages still sent to the model to keep sending: all of them (0), the last KEEP once there are
 * more than WINDOW, or none (`fresh`: the conversation was left alone, and goes on from notes alone). */
export function keepFrom(live, fresh = false) {
  if (fresh) return live.length;
  if (live.length <= WINDOW) return 0;
  return Math.max(0, live.findIndex((m, i) => m.role === 'user' && live.length - i <= KEEP));
}

/** What the screen shows of a thread: what each side said, the cards, and the questions asked with their answers. */
export function shownItems(messages, idle = Infinity) {
  const items = [];
  let seen = new Set(), last = null; // a card is shown once a turn
  for (const m of messages) {
    // Where the student came back after a long while, the screen says when.
    if (m.role === 'user' && last != null && m.at - last > idle) items.push({ role: 'gap', at: m.at });
    if (m.at) last = m.at;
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
 *   GET    /api/agent/thread           the student's ongoing conversation (the thread last used; id null before the first)
 *   POST   /api/agent/thread           the next message in it, starting it when there is none; the answer streams back
 *   DELETE /api/agent/thread           clears it: what was said is removed, what the student's memory holds stays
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
  async function windowOf(thread, fresh) {
    let live = thread.messages.filter((m) => m.seq >= thread.modelFrom), summary = thread.summary;
    const start = keepFrom(live, fresh);
    if (start <= 0) return { live, summary };
    const dropped = live.slice(0, start);
    try {
      const said = dropped.map((m) => (m.role === 'user' ? `Student: ${m.content}` : m.role === 'assistant' ? (m.content && `Assistant: ${m.content}`)
        : `(${m.name}: ${m.said ? `student answered "${m.said}"` : String(m.content).slice(0, 200)})`)).filter(Boolean).join('\n').slice(-12000);
      const r = await complete(config.AGENT_MODEL, { stage: 'agent-summary', maxTokens: 500, effort: 'none',
        system: 'You keep notes for a study assistant, which will read them instead of the conversation below when the student comes back. Write at most 120 words: what the student is working on and why, what they said about themselves that will matter later, what was decided or changed, and anything left open. Keep what the notes so far say that still holds. Plain sentences, no list.',
        messages: [{ role: 'user', content: `${summary ? `Notes so far: ${summary}\n\n` : ''}${said}` }] });
      summary = r.text.trim();
      db?.recordUsage?.({ userId: thread.userId, kind: 'agent_summary', model: config.AGENT_MODEL, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
    } catch (e) { console.log(`agent ${thread.id}: summary failed (${e.message}); older turns dropped without one`); }
    threads.setWindow(thread.id, start < live.length ? live[start].seq : live.at(-1).seq + 1, summary);
    return { live: live.slice(start), summary };
  }

  async function turn(req, res, user, threadId) {
    const body = await readJson(req, 4e4);
    const message = String(body.message ?? '').trim();
    if (!message) return reply(res, 400, { error: 'say something' });
    if (message.length > MAX_MESSAGE) return reply(res, 400, { error: `that is too long to send at once; keep it under ${MAX_MESSAGE} characters` });
    const tz = Math.max(-840, Math.min(840, Number(body.tz) || 0));
    const settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    // The course page the student asked from, when it is one of theirs.
    const here = typeof body.course === 'string' ? memory.get(user.id, tz).courses.find((x) => x.id === body.course) || null : null;
    if (threadId && !threads.get(user.id, threadId)) return reply(res, 404, { error: 'no such conversation' });
    // One turn at a time for a student, so the day's allowance is checked against every turn before it.
    const lock = user.id;
    if (busy.has(lock)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
    const quota = quotaCheck(db, ledger, user, 'tutor', 0);
    if (!quota.ok) return reply(res, quota.status, { error: quota.error });
    busy.add(lock);
    // The turn runs to its end whether or not the student stays to watch: what it did is there when they come back.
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
      const { live, summary } = await windowOf(thread, !open && thread.messages.length > 0 && Date.now() - thread.at > config.AGENT_IDLE_MS);
      const history = open ? live.map((m) => (m.seq === open.seq ? mine : m)) : [...live, mine];
      // What they said is kept at once, so it is on the screen of a student who leaves and comes back mid-answer.
      const at = open ? open.seq : (thread.messages.at(-1)?.seq ?? -1) + 1;
      threads.save(thread.id, [{ ...mine, seq: at }]);
      // A card is shown once a turn, however many tools point at the same thing.
      const seen = new Set(), fresh = (cards = []) => cards.filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      let said = false;
      const c = contextFor({ user, tz, settings, memory, jobs, learning, ledger, config, threads });
      const r = await runTurn({
        model: config.AGENT_MODEL, system: SYSTEM, tools: TOOLS, ctx: c, maxSteps: config.AGENT_STEPS,
        messages: [{ role: 'user', content: studentBlock(memory.get(user.id, tz), c.today, summary, here) }, ...forModel(history)],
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
      if (!failed) { threads.save(thread.id, r.added); if (made) threads.prune(user.id); }
      else if (made) threads.remove(user.id, thread.id);
      else if (open) threads.save(thread.id, [open]);
      else threads.cut(thread.id, at);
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

  const shown = (t, user) => ({ id: t.id, title: t.title, at: t.at, busy: busy.has(user.id), items: shownItems(t.messages.slice(-SHOWN), config.AGENT_IDLE_MS) });

  return async function handleAgentRoute(req, res, url, user) {
    const p = url.pathname;
    if (!p.startsWith('/api/agent/')) return false;
    // The student's one ongoing conversation: the thread last used, or none yet.
    if (p === '/api/agent/thread') {
      const now = threads.list(user.id, 1)[0];
      if (req.method === 'POST') return turn(req, res, user, now?.id || null);
      if (req.method === 'GET') return reply(res, 200, now ? shown(threads.get(user.id, now.id), user) : { id: null, busy: false, items: [] });
      if (req.method === 'DELETE') {
        if (busy.has(user.id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
        // Every thread goes, so an older one does not take the cleared one's place.
        for (const t of threads.list(user.id, 1000)) threads.remove(user.id, t.id);
        return reply(res, 200, { ok: true });
      }
    }
    if (p === '/api/agent/threads') {
      if (req.method === 'GET') return reply(res, 200, { threads: threads.list(user.id) });
      if (req.method === 'POST') return turn(req, res, user, null);
    }
    const [, id] = /^\/api\/agent\/threads\/([a-f0-9]{12})$/.exec(p) || [];
    if (!id) return false;
    if (req.method === 'POST') return turn(req, res, user, id);
    if (req.method === 'GET') {
      const t = threads.get(user.id, id);
      return t ? reply(res, 200, shown(t, user)) : reply(res, 404, { error: 'no such conversation' });
    }
    if (req.method === 'DELETE') {
      if (busy.has(user.id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
      return threads.remove(user.id, id) ? reply(res, 200, { ok: true }) : reply(res, 404, { error: 'no such conversation' });
    }
    return false;
  };
}
