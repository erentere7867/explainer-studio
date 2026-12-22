// Tool-calling agent loop: stable system/tools prefix for prompt caching, streaming text, UI cards, wait tools, and
// tools that need the student's go-ahead.
import { fitTo } from '../plan/fit.mjs';
import { parseJsonAnswer, stream } from './provider.mjs';

export const toolSpecs = (tools) => tools.map(({ name, description, parameters }) => ({
  type: 'function', function: { name, description, parameters: parameters || { type: 'object', properties: {} } },
}));

/** The arguments of a call as its tool takes them; an id copied with its brackets is the id. */
const argsOf = (raw, tool) => {
  try {
    const v = typeof raw === 'object' && raw ? raw : parseJsonAnswer(raw || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    for (const k of Object.keys(v)) if (typeof v[k] === 'string') v[k] = v[k].trim().replace(/^\[([\w/-]+)\]$/, '$1');
    return tool.parameters ? fitTo(v, tool.parameters) : v;
  } catch { return null; }
};

export async function runTurn({ model, system, messages, tools, ctx = {}, maxSteps = 6, maxTokens = 1500, stage = 'agent', effort,
  signal, onEvent = () => {}, log }) {
  const byName = new Map(tools.map((t) => [t.name, t])), specs = toolSpecs(tools);
  const added = [], usage = { input: 0, output: 0, thinking: 0, cached: 0 }, t0 = Date.now();
  const done = (stopped, text = '') => ({ added, text, steps, usage, ms: Date.now() - t0, stopped });
  let steps = 0;
  for (;;) {
    if (signal?.aborted) return done('aborted');
    const last = steps + 1 >= maxSteps;
    let r;
    try {
      r = await stream(model, { stage, system, messages: [...messages, ...added], tools: specs, ...(last && { toolChoice: 'none' }),
        maxTokens, effort, signal, log }, (delta) => onEvent({ type: 'text', delta }));
    } catch (e) {
      if (signal?.aborted) return done('aborted');
      return { ...done('error'), error: e };
    }
    steps++;
    for (const k of ['input', 'output', 'thinking', 'cached']) usage[k] += Number(r.usage?.[k]) || 0;
    if (r.usage?.cost != null) usage.cost = (usage.cost || 0) + r.usage.cost;
    if (r.usage?.estimated) usage.estimated = true;
    const calls = last ? [] : (r.toolCalls || []);
    if (!calls.length) {
      const text = (r.text || '').trim();
      if (text) added.push({ role: 'assistant', content: text });
      return done(text ? 'done' : last ? 'limit' : 'empty', text);
    }
    added.push({ role: 'assistant', content: r.text || '', tool_calls: calls, ...(r.reasoning && { reasoning_content: r.reasoning }) });
    let wait = false, failed = false;
    for (const tc of calls) {
      const name = tc.function?.name, tool = byName.get(name), args = tool && argsOf(tc.function?.arguments, tool);
      const msg = { role: 'tool', tool_call_id: tc.id, name, content: '' };
      added.push(msg);
      if (!tool) { msg.content = `Error: there is no tool "${name}".`; continue; }
      if (!args) { msg.content = 'Error: the arguments were not a JSON object.'; continue; }
      if (wait) { msg.content = 'Not done: the turn ended with the question before it. Call it again after the answer if it is still needed.'; continue; }
      onEvent({ type: 'tool', name, args });
      try {
        // What uses up the student's allowance is not run on the model's word: they are shown what it will do and the
        // turn waits for their answer (the route runs it then, without another model call).
        const card = tool.confirm && await tool.confirm(args, ctx);
        if (card) {
          Object.assign(msg, { pending: true, args, ui: { confirm: { id: tc.id, ...card } } });
          onEvent({ type: 'ui', ui: msg.ui });
          wait = true;
          continue;
        }
        const out = await tool.run(args, ctx);
        const o = typeof out === 'string' ? { content: out } : (out || {});
        msg.content = String(o.content ?? '');
        if (o.ui) { msg.ui = o.ui; onEvent({ type: 'ui', ui: o.ui }); }
        if (o.wait) { msg.pending = true; wait = true; }
      } catch (e) {
        failed = true;
        if (!e.status) log?.(`agent tool ${name}: ${e.stack || e.message}`);
        msg.content = `Error: ${e.status ? e.message : 'the tool failed; tell the student it did not work and do not retry'}`;
      }
    }
    if (wait) return done('wait');
    // What a call put on the page is the reply (`ends`), or goes with one already written (`closes`): no need to ask again.
    const text = (r.text || '').trim(), is = (k) => calls.every((tc) => byName.get(tc.function?.name)?.[k]);
    if (!failed && (is('ends') || (text && is('closes')))) return done('done', text);
  }
}

// What earlier turns look like to the model: only the active turn keeps its reasoning (DeepSeek's rule).
export const forModel = (messages) => messages.map(({ role, content, tool_calls, tool_call_id, name }) => ({
  role, content: content ?? '', ...(tool_calls && { tool_calls }), ...(tool_call_id && { tool_call_id }), ...(role === 'tool' && name && { name }),
}));
