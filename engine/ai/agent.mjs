// A model that acts through tools. `step` is one answer and the tools it called; `runTurn` is the tutor's turn (short, streamed,
// with cards); `work` is a long job done alone (the lesson's maker, its checkers), saved after every step.
import { faultOf, fitTo } from './args.mjs';
import { parseJsonAnswer, stream } from './provider.mjs';

export const toolSpecs = (tools) => tools.map(({ name, description, parameters }) => ({
  type: 'function', function: { name, description, parameters: parameters || { type: 'object', properties: {} } },
}));

/** The arguments of a call as its tool takes them; an id copied with its brackets is the id. */
const argsOf = (raw, tool) => {
  try {
    const v = tool.exact ? JSON.parse(raw || '{}') : parseJsonAnswer(raw || '{}'); // exact: what goes into a file is not guessed at or tidied up
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    if (tool.exact) return v;
    for (const k of Object.keys(v)) if (typeof v[k] === 'string') v[k] = v[k].trim().replace(/^\[([\w/-]+)\]$/, '$1');
    return tool.parameters ? fitTo(v, tool.parameters) : v;
  } catch { return null; }
};

/** Runs the tools an answer called, in order. Returns their messages; `wait`: one of them waits for the student. */
async function runTools(calls, { tools, ctx, onEvent = () => {}, log, failText }) {
  const messages = [];
  let wait = false, failed = false;
  for (const tc of calls) {
    const name = tc.function?.name, tool = tools.find((t) => t.name === name), args = tool && argsOf(tc.function?.arguments, tool), msg = { role: 'tool', tool_call_id: tc.id, name, content: '' };
    messages.push(msg);
    if (!tool) { msg.content = `Error: there is no tool "${name}".`; continue; }
    if (!args) { msg.content = 'Error: the arguments were not valid JSON, so nothing was done.'; continue; }
    const fault = tool.parameters && faultOf(args, tool.parameters);
    if (fault) { msg.content = `Error: ${fault}. Nothing was done.`; continue; }
    if (wait) { msg.content = 'Not done: the turn ended with the question before it. Call it again after the answer if it is still needed.'; continue; }
    onEvent({ type: 'tool', name, args });
    try {
      const out = await tool.run(args, ctx), o = typeof out === 'string' ? { content: out } : (out || {});
      msg.content = o.content ?? '';
      if (o.ui) { msg.ui = o.ui; onEvent({ type: 'ui', ui: o.ui }); }
      if (o.wait) { msg.pending = true; wait = true; }
      if (o.done) msg.done = o.done;
    } catch (e) {
      failed = true;
      if (!e.status) log?.(`agent tool ${name}: ${e.stack || e.message}`);
      msg.content = `Error: ${e.status || !failText ? e.message : failText}`;
    }
  }
  return { messages, wait, failed };
}
const answerOf = (r) => ({ role: 'assistant', content: r.text || '', ...(r.toolCalls?.length && { tool_calls: r.toolCalls }), ...(r.reasoning && { reasoning_content: r.reasoning }) });
const addUsage = (sum, u = {}) => {
  for (const k of ['input', 'output', 'thinking', 'cached']) sum[k] = (sum[k] || 0) + (Number(u[k]) || 0);
  if (u.cost != null) sum.cost = (sum.cost || 0) + u.cost;
  if (u.estimated) sum.estimated = true;
  return sum;
};

// On its last step a model that still wants a tool writes the call into its answer, unless it is told where it stands.
const LAST = { role: 'user', content: '[From the app, not the student: no tool can be used any more in this turn. Answer now, in words, with what is known so far, and say plainly what could not be checked.]' };

/** `effort(added)`: how much to think on the next step, going by what this turn did so far (nothing: not at all). */
export async function runTurn({ model, system, messages, tools, ctx = {}, maxSteps = 6, maxTokens, stage = 'agent', effort = () => undefined, signal, onEvent = () => {}, log }) {
  const specs = toolSpecs(tools), added = [], usage = { input: 0, output: 0, thinking: 0, cached: 0 }, t0 = Date.now();
  let steps = 0;
  const done = (stopped, text = '') => ({ added, text, steps, usage, ms: Date.now() - t0, stopped });
  for (;;) {
    if (signal?.aborted) return done('aborted');
    const last = steps + 1 >= maxSteps, think = effort(added);
    let r;
    try {
      r = await stream(model, { stage, system, messages: [...messages, ...added, ...(last ? [LAST] : [])], tools: specs, ...(last && { toolChoice: 'none' }), maxTokens: think ? 16e3 : maxTokens, effort: think, signal, log }, (delta) => onEvent({ type: 'text', delta }));
    } catch (e) { return signal?.aborted ? done('aborted') : { ...done('error'), error: e }; }
    steps++;
    addUsage(usage, r.usage);
    const calls = last ? [] : (r.toolCalls || []), text = (r.text || '').trim();
    if (!calls.length) {
      if (text) added.push({ role: 'assistant', content: text });
      return done(text ? 'done' : last ? 'limit' : 'empty', text);
    }
    const { messages: results, wait, failed } = await runTools(calls, { tools, ctx, onEvent, log, failText: 'the tool failed; tell the student it did not work and do not retry' });
    added.push(answerOf(r), ...results);
    if (wait) return done('wait');
    // What a call put on the page is the reply (`ends`), or goes with one already written (`closes`): no need to ask again.
    const is = (k) => calls.every((tc) => tools.find((t) => t.name === tc.function?.name)?.[k]);
    if (!failed && (is('ends') || (text && is('closes')))) return done('done', text);
  }
}

const pause = (s) => new Promise((ok) => setTimeout(ok, s * 1000));
/**
 * A job done alone, for as long as it takes. It ends with a tool that says so (`done`), or, without such a tool, with an answer
 * that calls none; `goOn` is then what it is told when it stops too early. Nothing limits its thinking or its steps; it is only
 * given up when it does the same failing thing over and over. `save(messages)` after every step lets a job cut short go on.
 */
export async function work({ model, effort = 'high', system, messages, tools, ctx = {}, stage, goOn = null, save = () => {}, onStep = () => {}, log = () => {} }) {
  const specs = toolSpecs(tools), usage = {}, t0 = Date.now();
  let idle = 0, same = 0, before = '';
  for (let n = 1; ; n++) {
    let r;
    for (let tries = 1; ; tries++) {
      // The provider being busy or a line that drops is no reason to lose an hour's work: wait, and ask the same again.
      try { r = await stream(model, { stage, system, messages, tools: specs, effort: typeof effort === 'function' ? effort() : effort, log }); break; } catch (e) { if (e.status || tries >= 8 || /HTTP 4(?!29|08)/.test(e.message)) throw e; log(`${stage}: ${e.message.slice(0, 160)}; trying again`); await pause(Math.min(120, 5 * 2 ** tries)); }
    }
    addUsage(usage, r.usage);
    messages.push(answerOf(r));
    const calls = r.toolCalls || [];
    onStep({ n, usage: r.usage, ms: r.ms, calls: calls.map((c) => c.function?.name), text: r.text });
    if (!calls.length) {
      if (!goOn) return { text: r.text, usage, ms: Date.now() - t0 };
      if (++idle > 5) throw new Error('it stopped working before it was done');
      messages.push({ role: 'user', content: goOn });
      save(messages);
      continue;
    }
    const { messages: results } = await runTools(calls, { tools, ctx, log });
    messages.push(...results);
    save(messages);
    const end = results.find((m) => m.done);
    if (end) return { done: end.done, usage, ms: Date.now() - t0 };
    idle = 0;
    const now = JSON.stringify([calls.map((c) => c.function), results.map((m) => String(m.content))]);
    same = now === before && results.some((m) => /^Error/.test(m.content)) ? same + 1 : 0; before = now;
    if (same >= 4) throw new Error(`it keeps doing the same thing, which fails: ${String(results.at(-1).content).slice(0, 200)}`);
  }
}

// What earlier turns look like to the model: only the active turn keeps its reasoning (DeepSeek's rule).
export const forModel = (messages) => messages.map(({ role, content, tool_calls, tool_call_id, name }) => ({
  role, content: content ?? '', ...(tool_calls && { tool_calls }), ...(tool_call_id && { tool_call_id }), ...(role === 'tool' && name && { name }),
}));
