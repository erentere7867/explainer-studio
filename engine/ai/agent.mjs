// Tool-calling agent loop: stable system/tools prefix for prompt caching, streaming text, UI cards, wait tools, and
// tools that need the student's go-ahead.
import { stream } from './provider.mjs';

export const toolSpecs = (tools) => tools.map(({ name, description, parameters }) => ({
  type: 'function', function: { name, description, parameters: parameters || { type: 'object', properties: {} } },
}));

const parseArgs = (raw) => {
  if (raw && typeof raw === 'object') return raw;
  try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
};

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
      r = await stream(model, { stage, system, messages: [...messages, ...added], tools: specs, ...(last && { toolChoice: 'none' }),
        maxTokens, effort, signal, replayState, log }, (delta) => onEvent({ type: 'text', delta }));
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
        // A tool that spends the student's allowance is not run on the model's word: the student is shown what it
        // will do and the turn waits for their answer (the route runs it then, without another model call).
        if (tool.confirm) {
          const card = await tool.confirm(args, ctx);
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
        if (!e.status) log?.(`agent tool ${name}: ${e.stack || e.message}`);
        msg.content = `Error: ${e.status ? e.message : 'the tool failed; tell the student it did not work and do not retry'}`;
      }
    }
    if (wait) return done('wait');
    if ((r.text || '').trim() && calls.every((tc) => byName.get(tc.function?.name)?.closes)) return done('done', r.text.trim());
  }
}

// Strip reasoning_content from completed prior turns (per DeepSeek spec: keep CoT only inside the active turn's tool loop).
export const forModel = (messages) => messages.map(({ role, content, modelContent, tool_calls, tool_call_id, name }) => ({
  role, content: typeof modelContent === 'string' ? modelContent : (content ?? ''),
  ...(tool_calls && { tool_calls }), ...(tool_call_id && { tool_call_id }),
  ...(role === 'tool' && name && { name }),
}));
