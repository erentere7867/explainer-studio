// A tool-calling agent turn: the model is asked, the tools it calls are run, and it is asked again with their
// results, until it answers in words, a tool ends the turn (a question to the person), or the step limit is reached.
//
// Built to be cheap: the system prompt and the tool list never change between people or turns, and the conversation
// only ever grows at its end, so each request repeats the last one's start and the provider bills that part at its
// cached rate. Tool results are short text; whatever a tool makes at length stays out of the conversation.
import { stream } from './provider.mjs';

/** The tool list as the model API takes it, in the order given (kept stable: it is part of the cached prefix). */
export const toolSpecs = (tools) => tools.map(({ name, description, parameters }) => ({ type: 'function',
  function: { name, description, parameters: parameters || { type: 'object', properties: {} } } }));

const addUsage = (a, u = {}) => {
  for (const k of ['input', 'output', 'thinking', 'cached']) a[k] += Number(u[k]) || 0;
  if (u.cost != null) a.cost = (a.cost || 0) + u.cost;
  if (u.estimated) a.estimated = true;
};

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
}

/**
 * Runs one turn. `messages` is the conversation so far, ending with what the person just said (or with the answer to
 * a question the agent asked); it is not changed. `tools`: [{ name, description, parameters, run(args, ctx) }], where
 * run returns the text the model reads, or { content, ui, wait }: `ui` is something to show the person (sent to
 * onEvent as { type: 'ui', ui } and kept on the tool's message), `wait: true` ends the turn with this call left
 * unanswered (its message has `pending: true`), for the person to answer. A tool marked `closes: true` only shows
 * something: when the model wrote its answer and called nothing but such tools, the turn ends there. A tool that throws answers "Error: ...",
 * which the model reads and can recover from.
 *
 * onEvent gets { type: 'text', delta }, { type: 'tool', name, args }, { type: 'ui', ui }.
 * Returns { added, text, steps, usage, ms, stopped }: `added` are the messages to append to the conversation (also
 * when the turn was cut short: every call in it has its result), `stopped` is 'done' | 'wait' | 'limit' (the steps ran out without an answer) | 'empty' (the model said nothing) | 'aborted' |
 * 'error' (the model could not be reached or gave nothing; `error` holds why).
 */
export async function runTurn({ model, system, messages, tools, ctx = {}, maxSteps = 6, maxTokens = 1500, stage = 'agent', effort,
  signal, replayState, onEvent = () => {}, log }) {
  const byName = new Map(tools.map((t) => [t.name, t])), specs = toolSpecs(tools);
  const added = [], usage = { input: 0, output: 0, thinking: 0, cached: 0 }, t0 = Date.now();
  const done = (stopped, text = '') => ({ added, text, steps, usage, ms: Date.now() - t0, stopped });
  let steps = 0;
  for (;;) {
    if (signal?.aborted) return done('aborted');
    const last = steps + 1 >= maxSteps;
    let r;
    try {
      // On the last step the model must answer in words; the tool list stays in the request so the prefix is the same.
      r = await stream(model, { stage, system, messages: [...messages, ...added], tools: specs, ...(last && { toolChoice: 'none' }),
        maxTokens, effort, signal, replayState, log }, (delta) => onEvent({ type: 'text', delta }));
    } catch (e) {
      if (signal?.aborted) return done('aborted');
      return { ...done('error'), error: e };
    }
    steps++;
    addUsage(usage, r.usage);
    const calls = last ? [] : (r.toolCalls || []);
    if (!calls.length) {
      const text = (r.text || '').trim();
      if (text) added.push({ role: 'assistant', content: text });
      return done(text ? 'done' : last ? 'limit' : 'empty', text);
    }
    added.push({ role: 'assistant', content: r.text || '', tool_calls: calls, ...(r.reasoning && { reasoning_content: r.reasoning }) });
    let wait = false;
    for (const tc of calls) {
      const name = tc.function?.name, tool = byName.get(name), args = parseArgs(tc.function?.arguments);
      const msg = { role: 'tool', tool_call_id: tc.id, name, content: '' };
      added.push(msg);
      if (!tool) { msg.content = `Error: there is no tool "${name}".`; continue; }
      if (!args) { msg.content = 'Error: the arguments were not a JSON object.'; continue; }
      if (wait) { msg.content = 'Not done: the turn ended with the question before it. Call it again after the answer if it is still needed.'; continue; }
      onEvent({ type: 'tool', name, args });
      try {
        const out = await tool.run(args, ctx);
        const o = typeof out === 'string' ? { content: out } : (out || {});
        msg.content = String(o.content ?? '');
        if (o.ui) { msg.ui = o.ui; onEvent({ type: 'ui', ui: o.ui }); }
        if (o.wait) { msg.pending = true; wait = true; }
      } catch (e) {
        if (!e.status) log?.(`agent tool ${name}: ${e.stack || e.message}`);
        msg.content = `Error: ${e.status ? e.message : 'the tool failed; tell the student it did not work and do not retry'}`;
      }
    }
    if (wait) return done('wait');
    // The answer was already given in words and the calls only showed things: nothing is left to say, so the model
    // is not asked again (a whole request saved on the most common kind of turn).
    if ((r.text || '').trim() && calls.every((tc) => byName.get(tc.function?.name)?.closes)) return done('done', r.text.trim());
  }
}

/** The conversation as the model API takes it: only the fields it knows (what is kept for the screen is left out). */
export const forModel = (messages) => messages.map(({ role, content, tool_calls, tool_call_id, name, reasoning_content }) => ({
  role, content: content ?? '', ...(tool_calls && { tool_calls }), ...(tool_call_id && { tool_call_id }), ...(role === 'tool' && name && { name }),
  ...(reasoning_content && { reasoning_content }) }));
