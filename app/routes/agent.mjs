// The study assistant's conversation routes: every message goes to the model, which picks tools by what the student
// wants. A tool that spends the student's lessons waits for their yes ({ confirm, action }), and then runs without
// another model call. Replies stream sentence by sentence, and a sentence of leaked reasoning is never shown.
import { forModel, runTurn } from '../../engine/ai/agent.mjs';
import { leaked } from '../../engine/ai/check.mjs';
import { complete } from '../../engine/ai/provider.mjs';
import { SYSTEM, TOOLS, contextFor, doing, standingLine, studentBlock } from '../agent.mjs';
import { clampTz, readJson, reply, startNdjson } from '../http.mjs';
import { accountSummary, quotaCheck } from '../entitlements.mjs';

const MAX_MESSAGE = 4000, WINDOW = 48, KEEP = 20, SHOWN = 300;
const validZone = (z) => { try { return typeof z === 'string' && z.length < 64 && Boolean(new Intl.DateTimeFormat('en-US', { timeZone: z })); } catch { return false; } };
// A sentence ends at . ! ? before a space, or at a line end; "2.5" and "e.g.x" do not end one.
const SENTENCE = /^[\s\S]*?(?:[.!?](?=\s)|\n)/;
const withoutLeaks = (text) => String(text || '').split(/(?<=[.!?])(?=\s)|(?<=\n)/).filter((s) => !leaked(s)).join('').trim();

const bodyLines = (block) => String(block || '').split('\n').map((l) => l.trim()).filter((l) => l && l !== '<student>' && l !== '</student>');
function contextDelta(prev, next) {
  if (prev === next) return '';
  const a = bodyLines(prev), b = bodyLines(next);
  const aSet = new Set(a), bSet = new Set(b);
  const added = b.filter((l) => !aSet.has(l));
  const removed = a.filter((l) => !bSet.has(l)).map((l) => `Removed: ${l}`);
  return [...added, ...removed].join('\n');
}

function trimDanglingTools(added) {
  let end = added.length;
  while (end > 0) {
    const last = added[end - 1];
    if (last.role === 'tool' || (last.role === 'assistant' && last.tool_calls?.length)) end--;
    else break;
  }
  return added.slice(0, end);
}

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
      const asked = m.ui?.ask || m.ui?.confirm;
      if (asked) items.push({ role: 'agent', [m.ui.ask ? 'ask' : 'confirm']: { ...asked, open: Boolean(m.pending) } });
      if (asked && !m.pending && m.said) items.push({ role: 'user', text: m.said });
      const cards = (m.ui?.cards || []).filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      if (cards.length) items.push({ role: 'agent', cards });
    }
  }
  return items;
}

export function createAgentRoutes({ config, db, ledger, jobs, learning, memory, threads, reminders = null }) {
  const busy = new Set();

  async function windowOf(thread, fresh) {
    const live = thread.messages.filter((m) => m.seq >= thread.modelFrom), start = keepFrom(live, fresh);
    let summary = thread.summary;
    if (start <= 0) return { live, summary, compacted: false };
    const toSummarize = live.slice(0, start);
    const said = toSummarize.map((m) => (m.role === 'user' ? `Student: ${m.content}` : m.role === 'assistant' ? (m.content && `Assistant: ${m.content}`)
      : `(${m.name}: ${m.said ? `student answered "${m.said}"` : String(m.content).slice(0, 200)})`)).filter(Boolean).join('\n').slice(-12000);
    if (toSummarize.length >= 4 && said.length >= 400) {
      try {
        const r = await complete(config.AGENT_MODEL, { stage: 'agent-summary', maxTokens: 500, effort: 'none',
          system: 'Summarize this study assistant conversation in ≤120 words of plain sentences (no list): what the student is working on, durable personal details, decisions/changes made, and anything open. Keep prior notes that still hold.',
          messages: [{ role: 'user', content: `${summary ? `Notes so far: ${summary}\n\n` : ''}${said}` }] });
        summary = r.text.trim();
        db?.recordUsage?.({ userId: thread.userId, kind: 'agent_summary', model: config.AGENT_MODEL, usage: r.usage, fromCache: 0, ms: r.ms || 0 });
      } catch (e) { console.log(`agent ${thread.id}: summary failed (${e.message})`); }
    }
    threads.setWindow(thread.id, start < live.length ? live[start].seq : live.at(-1).seq + 1, summary);
    return { live: live.slice(start), summary, compacted: true };
  }

  /** The student's answer to a confirmation card: run the tool (yes) or not (no), with no model call either way. */
  async function decide({ thread, open, action, c, emit, fresh }) {
    const tool = TOOLS.find((t) => t.name === open.name), yes = action === 'yes', card = open.ui.confirm;
    let out = null, text;
    if (yes) {
      try { out = await tool.run(open.args, c); } catch (e) { out = { error: e.status ? e.message : 'it could not be started just now; try again' }; }
      text = out.error ? `${out.error[0].toUpperCase()}${out.error.slice(1)}${/[.!?]$/.test(out.error) ? '' : '.'}`
        : open.name === 'explain_question' ? 'Starting your lesson: the question is on the board in a moment, and its solution follows, checked by code.' : 'Starting your lesson.';
    } else text = 'No lesson started.';
    const done = { ...open, pending: undefined, said: yes ? card.yes : card.no, content: !yes ? 'The student chose not to start it.' : out.content ?? `Error: ${out.error}`,
      ui: { confirm: card, ...(out?.ui?.cards && { cards: out.ui.cards }) } };
    threads.save(thread.id, [{ ...done, seq: open.seq }, { role: 'assistant', content: text }]);
    const cards = fresh(out?.ui?.cards);
    if (cards.length) emit({ type: 'cards', cards });
    if (out?.ui?.refresh) emit({ type: 'refresh', what: out.ui.refresh });
    emit({ type: 'text', delta: text });
    if (out?.ui?.open) emit({ type: 'open', to: out.ui.open });
    emit({ type: 'done', stopped: 'done' });
  }

  async function turn(req, res, user, threadId) {
    const body = await readJson(req, 4e4), message = String(body.message ?? '').trim(), choice = typeof body.confirm === 'string' ? body.confirm : null;
    if (!message && !choice) return reply(res, 400, { error: 'say something' });
    if (message.length > MAX_MESSAGE) return reply(res, 400, { error: `that is too long to send at once; keep it under ${MAX_MESSAGE} characters` });
    const tz = clampTz(body.tz), zone = validZone(body.zone) ? body.zone : '';
    const settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    const here = typeof body.course === 'string' ? memory.get(user.id, tz).courses.find((x) => x.id === body.course) || null : null;
    if (threadId && !threads.get(user.id, threadId)) return reply(res, 404, { error: 'no such conversation' });
    if (choice && !threadId) return reply(res, 409, { error: 'that choice is no longer open' });
    if (busy.has(user.id)) return reply(res, 409, { error: 'still answering; wait for it to finish' });
    const made = !threadId;
    const owner = user.role === 'owner' || user.id === 'owner';
    // Confirmation answers are $0 (no model call): resolve them before quotaCheck so capped users can confirm shown cards.
    if (choice) {
      const thread = { ...threads.get(user.id, threadId), userId: user.id };
      const open = thread.messages.findLast((m) => m.pending);
      if (open?.ui?.confirm?.id !== choice) return reply(res, 409, { error: 'that choice is no longer open' });
      busy.add(user.id);
      try {
        startNdjson(res);
        const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
        const seen = new Set(), fresh = (cards = []) => cards.filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
        const c = contextFor({ user, tz, zone, settings, memory, jobs, learning, ledger, config, threads, reminders, message: '',
          lessonsLeft: owner ? null : () => accountSummary(db, user).credits });
        await decide({ thread, open, action: body.action === 'yes' ? 'yes' : 'no', c, emit, fresh });
        res.end();
      } catch (e) {
        console.error(`agent: ${e.stack || e.message}`);
        if (res.headersSent) { if (!res.writableEnded) res.end(`${JSON.stringify({ type: 'error', error: 'The assistant could not answer just now. Try again.' })}\n`); }
        else reply(res, e.status || 500, { error: e.status ? e.message : 'the assistant failed' });
      } finally { busy.delete(user.id); }
      return true;
    }
    const quota = quotaCheck(db, user, 'tutor');
    if (!quota.ok) return reply(res, quota.status, { error: quota.error });
    busy.add(user.id);
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      const thread = { ...(made ? { ...threads.create(user.id, message), messages: [] } : threads.get(user.id, threadId)), userId: user.id };
      const open = thread.messages.findLast((m) => m.pending);
      startNdjson(res);
      const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
      if (made) emit({ type: 'thread', id: thread.id, title: thread.title });
      const seen = new Set(), fresh = (cards = []) => cards.filter((x) => { const k = JSON.stringify(x); return !seen.has(k) && seen.add(k); });
      const asking = Boolean(open?.ui?.ask);
      const c = contextFor({ user, tz, zone, settings, memory, jobs, learning, ledger, config, threads, reminders, message: asking ? '' : message,
        lessonsLeft: owner ? null : () => accountSummary(db, user).credits });

      // An open question is answered by this message; an open confirmation is declined by it (the student moved on).
      const mineBase = asking
        ? { ...open, pending: undefined, said: message, content: open.ui.ask.options.includes(message) ? `The student chose: ${message}` : `The student typed their own answer: ${message}` }
        : { role: 'user', content: message };
      const declined = open?.ui?.confirm ? { ...open, pending: undefined, content: 'Not started: the student wrote something else instead.' } : null;
      const { live, summary, compacted } = await windowOf(thread, !open && thread.messages.length > 0 && Date.now() - thread.at > config.AGENT_IDLE_MS);
      let said = false, buffered = '', dropped = 0;
      // Prefix-cache anchor: <student> snapshot stays frozen for the window; each genuine change is sent once as a compact delta.
      const standing = standingLine(learning?.overview?.(tz, user.id));
      const baseContext = studentBlock(memory.get(user.id, tz), c.today, summary, null, standing);
      let anchor = (!compacted && thread.contextSnapshot) ? thread.contextSnapshot : '';
      if (!anchor) { anchor = baseContext; threads.setContext(thread.id, anchor); }
      const lastSentContext = (!compacted && live.findLast((m) => m.studentState)?.studentState) || anchor;
      const delta = contextDelta(lastSentContext, baseContext);
      const tailNotes = [];
      if (delta) tailNotes.push(`Updated student state:\n${delta}`);
      if (here) tailNotes.push(`The student is writing from their course page: ${here.name} [${here.id}] (file new lessons/plans under it unless they name another).`);
      const modelContent = tailNotes.length ? `[${tailNotes.join('\n')}]\n\n${mineBase.content}` : undefined;
      const mine = { ...mineBase, ...(modelContent !== undefined && { modelContent }), ...(delta && { studentState: baseContext }) };
      const history = asking ? live.map((m) => (m.seq === open.seq ? mine : m)) : [...live.map((m) => (declined && m.seq === open.seq ? declined : m)), mine];
      const at = asking ? open.seq : (thread.messages.at(-1)?.seq ?? -1) + 1;
      threads.save(thread.id, [...(declined ? [{ ...declined, seq: open.seq }] : []), { ...mine, seq: at }]);
      const modelHistory = forModel(history);
      const flush = (final) => {
        for (let m; buffered && ((m = SENTENCE.exec(buffered)) || final);) {
          const s = m ? m[0] : buffered;
          buffered = buffered.slice(s.length);
          if (leaked(s)) dropped++;
          else { said = true; emit({ type: 'text', delta: s }); }
        }
      };
      const r = await runTurn({
        model: config.AGENT_MODEL, system: SYSTEM, tools: TOOLS, ctx: c, maxSteps: config.AGENT_STEPS, signal: abort.signal,
        messages: [{ role: 'user', content: anchor }, { role: 'assistant', content: 'Ready.' }, ...modelHistory],
        log: (m) => console.log(`agent ${thread.id}: ${m}`),
        onEvent(e) {
          if (e.type === 'text') { buffered += e.delta; flush(false); return; }
          flush(true);
          if (e.type === 'tool') { const label = doing(e.name, e.args); if (label) emit({ type: 'doing', label }); }
          else if (e.type === 'ui') {
            const cards = fresh(e.ui.cards);
            if (cards.length) emit({ type: 'cards', cards });
            if (e.ui.ask) emit({ type: 'ask', ...e.ui.ask });
            if (e.ui.confirm) emit({ type: 'confirm', ...e.ui.confirm, actions: [{ id: 'yes', label: e.ui.confirm.yes }, { id: 'no', label: e.ui.confirm.no }] });
            if (e.ui.refresh) emit({ type: 'refresh', what: e.ui.refresh });
            if (e.ui.open) emit({ type: 'open', to: e.ui.open });
          }
        },
      });
      flush(true);
      if (dropped) {
        console.log(`agent ${thread.id}: ${dropped} sentence(s) of leaked reasoning not shown`);
        for (const m of r.added) if (m.role === 'assistant' && m.content) m.content = withoutLeaks(m.content);
      }
      const toSave = r.stopped === 'error' || r.stopped === 'aborted' ? trimDanglingTools(r.added) : r.added;
      const failed = (r.stopped === 'error' || r.stopped === 'aborted') && !toSave.length;
      if (!failed) { threads.save(thread.id, toSave); if (made) threads.prune(user.id); }
      else if (made) threads.remove(user.id, thread.id);
      else if (asking) threads.save(thread.id, [open]);
      else threads.cut(thread.id, at);
      if (r.steps || r.usage.input) db?.recordUsage?.({ userId: user.id, kind: 'agent', model: config.AGENT_MODEL, usage: r.usage, fromCache: 0, ms: r.ms });
      if (r.stopped === 'error') {
        console.error(`agent ${thread.id}: ${r.error?.message}`);
        emit({ type: 'error', error: 'The assistant could not answer just now. Try again.', ...(failed && { unsent: true }) });
      } else if (r.stopped !== 'aborted') {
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
