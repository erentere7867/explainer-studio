import { forModel, runTurn } from '../../engine/ai/agent.mjs';
import { readTypedQuestion } from '../../engine/ai/extract.mjs';
import { complete } from '../../engine/ai/provider.mjs';
import { DOING, SYSTEM, TOOLS, contextFor, studentBlock } from '../agent.mjs';
import { clampTz, readJson, reply, startNdjson } from '../http.mjs';
import { quotaCheck } from '../plans.mjs';

const MAX_MESSAGE = 4000, WINDOW = 48, KEEP = 20, SHOWN = 300;

// Words that make a message about the student's own studies (exams, plans, memory), which the assistant handles.
const ABOUT_STUDIES = /\b(?:my (?:exam|midterm|final|quiz|course|class|lesson|notes?|teacher|professor)|quiz me|test me|study plan|remind me|remember|forget|schedule|add (?:a|an|my) |delete|remove|rename|teach me)\b/i;

/** A message that is one clearly-posed problem starts its lesson directly: no model call, and nobody re-types it. */
export const directProblem = (message) => (ABOUT_STUDIES.test(message) ? null : readTypedQuestion(message));

export function keepFrom(live, fresh = false) {
  if (fresh) return live.length;
  if (live.length <= WINDOW) return 0;
  return Math.max(0, live.findIndex((m, i) => m.role === 'user' && live.length - i <= KEEP));
}

export function shownItems(messages, idle = Infinity) {
  const items = [];
  let seen = new Set(), last = null;
  for (const m of messages) {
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

export function createAgentRoutes({ config, db, ledger, jobs, learning, memory, threads }) {
  const busy = new Set();

  async function windowOf(thread, fresh) {
    const live = thread.messages.filter((m) => m.seq >= thread.modelFrom), start = keepFrom(live, fresh);
    let summary = thread.summary;
    if (start <= 0) return { live, summary, compacted: false };
    try {
      const said = live.slice(0, start).map((m) => (m.role === 'user' ? `Student: ${m.content}` : m.role === 'assistant' ? (m.content && `Assistant: ${m.content}`)
        : `(${m.name}: ${m.said ? `student answered "${m.said}"` : String(m.content).slice(0, 200)})`)).filter(Boolean).join('\n').slice(-12000);
      const r = await complete(config.AGENT_MODEL, { stage: 'agent-summary', maxTokens: 500, effort: 'none',
        system: 'Summarize this study assistant conversation in ≤120 words of plain sentences (no list): what the student is working on, durable personal details, decisions/changes made, and anything open. Keep prior notes that still hold.',
        messages: [{ role: 'user', content: `${summary ? `Notes so far: ${summary}\n\n` : ''}${said}` }] });
      summary = r.text.trim();
      db?.recordUsage?.({ userId: thread.userId, kind: 'agent_summary', model: config.AGENT_MODEL, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
    } catch (e) { console.log(`agent ${thread.id}: summary failed (${e.message})`); }
    threads.setWindow(thread.id, start < live.length ? live[start].seq : live.at(-1).seq + 1, summary);
    return { live: live.slice(start), summary, compacted: true };
  }

  async function turn(req, res, user, threadId) {
    const body = await readJson(req, 4e4), message = String(body.message ?? '').trim();
    if (!message) return reply(res, 400, { error: 'say something' });
    if (message.length > MAX_MESSAGE) return reply(res, 400, { error: `that is too long to send at once; keep it under ${MAX_MESSAGE} characters` });
    const tz = clampTz(body.tz), settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    const here = typeof body.course === 'string' ? memory.get(user.id, tz).courses.find((x) => x.id === body.course) || null : null;
    if (threadId && !threads.get(user.id, threadId)) return reply(res, 404, { error: 'no such conversation' });
    if (busy.has(user.id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
    const quota = quotaCheck(db, ledger, user, 'tutor', 0);
    if (!quota.ok) return reply(res, quota.status, { error: quota.error });
    busy.add(user.id);
    try {
      const made = !threadId;
      const thread = { ...(made ? { ...threads.create(user.id, message), messages: [] } : threads.get(user.id, threadId)), userId: user.id };
      startNdjson(res);
      const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
      if (made) emit({ type: 'thread', id: thread.id, title: thread.title });
      const open = thread.messages.findLast((m) => m.pending);
      const mine = open
        ? { ...open, pending: undefined, said: message, content: open.ui.ask.options.includes(message) ? `The student chose: ${message}` : `The student typed their own answer: ${message}` }
        : { role: 'user', content: message };
      const { live, summary, compacted } = await windowOf(thread, !open && thread.messages.length > 0 && Date.now() - thread.at > config.AGENT_IDLE_MS);
      const history = open ? live.map((m) => (m.seq === open.seq ? mine : m)) : [...live, mine];
      const at = open ? open.seq : (thread.messages.at(-1)?.seq ?? -1) + 1;
      threads.save(thread.id, [{ ...mine, seq: at }]);
      const seen = new Set(), fresh = (cards = []) => cards.filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      let said = false;
      const c = contextFor({ user, tz, settings, memory, jobs, learning, ledger, config, threads, message: open ? '' : message });
      // Prefix-cache anchor: freeze <student> snapshot for the lifetime of this window; send any changes or `here` course as a tiny tail note on the latest turn.
      const baseContext = studentBlock(memory.get(user.id, tz), c.today, summary, null);
      let anchor = (!compacted && thread.contextSnapshot) ? thread.contextSnapshot : '';
      if (!anchor) { anchor = baseContext; threads.setContext(thread.id, anchor); }
      const modelHistory = forModel(history);
      const tailNotes = [];
      if (baseContext !== anchor) tailNotes.push(`Updated student state:\n${baseContext}`);
      if (here) tailNotes.push(`The student is writing from their course page: ${here.name} [${here.id}] (file new lessons/plans under it unless they name another).`);
      if (tailNotes.length && modelHistory.length) {
        const last = modelHistory[modelHistory.length - 1];
        modelHistory[modelHistory.length - 1] = { ...last, content: `[${tailNotes.join('\n')}]\n\n${last.content}` };
      }
      if (!open && directProblem(message)) {
        emit({ type: 'doing', label: DOING.explain_question });
        const args = { from_message: true, ...(here && { course_id: here.id }) };
        const call = { id: `direct_${Date.now()}`, type: 'function', function: { name: 'explain_question', arguments: JSON.stringify(args) } };
        let out;
        try { out = await TOOLS.find((t) => t.name === 'explain_question').run(args, c); }
        catch (e) { out = { error: e.status ? e.message : 'The lesson could not be started. Try again.' }; }
        const text = out.ui ? 'Starting your lesson: the question is on the board in a moment, and the solution follows it, checked by code.' : out.error;
        const cards = fresh(out.ui?.cards);
        if (cards.length) emit({ type: 'cards', cards });
        if (out.ui?.refresh) emit({ type: 'refresh', what: out.ui.refresh });
        emit({ type: 'text', delta: text });
        const job = out.ui?.cards?.find((x) => x.type === 'upload')?.job;
        if (job) emit({ type: 'open', to: `/u/${job}?new=1` });
        threads.save(thread.id, [{ role: 'assistant', content: '', tool_calls: [call] }, { role: 'tool', tool_call_id: call.id, name: 'explain_question', content: out.content ?? `Error: ${out.error}`, ...(out.ui && { ui: out.ui }) },
          { role: 'assistant', content: text }]);
        if (made) threads.prune(user.id);
        emit({ type: 'done', stopped: 'done' });
        res.end();
        return true;
      }
      const r = await runTurn({
        model: config.AGENT_MODEL, system: SYSTEM, tools: TOOLS, ctx: c, maxSteps: config.AGENT_STEPS,
        messages: [{ role: 'user', content: anchor }, { role: 'assistant', content: 'Ready.' }, ...modelHistory],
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
        if ((r.stopped === 'limit' || r.stopped === 'empty') && !said) emit({ type: 'text', delta: 'I could not finish that. Ask again, or put it another way.' });
        emit({ type: 'done', stopped: r.stopped });
      }
      res.end();
    } catch (e) {
      console.error(`agent: ${e.stack || e.message}`);
      if (res.headersSent) { if (!res.writableEnded) res.end(`${JSON.stringify({ type: 'error', error: 'The assistant could not answer just now. Try again.' })}\n`); }
      else reply(res, e.status || 500, { error: e.status ? e.message : 'the assistant failed' });
    } finally { busy.delete(user.id); }
    return true;
  }

  const shown = (t, user) => ({ id: t.id, title: t.title, at: t.at, busy: busy.has(user.id), items: shownItems(t.messages.slice(-SHOWN), config.AGENT_IDLE_MS) });

  return async function handleAgentRoute(req, res, url, user) {
    const p = url.pathname;
    if (!p.startsWith('/api/agent/')) return false;
    if (p === '/api/agent/thread') {
      const now = threads.list(user.id, 1)[0];
      if (req.method === 'POST') return turn(req, res, user, now?.id || null);
      if (req.method === 'GET') return reply(res, 200, now ? shown(threads.get(user.id, now.id), user) : { id: null, busy: false, items: [] });
      if (req.method === 'DELETE') {
        if (busy.has(user.id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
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
    if (req.method === 'GET') { const t = threads.get(user.id, id); return t ? reply(res, 200, shown(t, user)) : reply(res, 404, { error: 'no such conversation' }); }
    if (req.method === 'DELETE') {
      if (busy.has(user.id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
      return threads.remove(user.id, id) ? reply(res, 200, { ok: true }) : reply(res, 404, { error: 'no such conversation' });
    }
    return false;
  };
}
