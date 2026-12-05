// One interface for every model, so each stage (solver, planner) can use a different one:
//   gemini:<model>        Google Generative Language API (GEMINI_API_KEY)
//   deepseek:<model>      DeepSeek's own API (DEEPSEEK_API_KEY), e.g. deepseek:deepseek-flash (V4.1 Flash, reads images)
//   opencode:<model>      OpenCode Zen, OpenAI-compatible (OPENCODE_API_KEY), e.g. opencode:deepseek-v4.1-flash
//   openai:<model>@<url>  any OpenAI-compatible chat-completions endpoint (OPENAI_API_KEY)
//   openrouter:<model>[@<host>]   OpenRouter (OPENROUTER_API_KEY); "@<host>" pins one host with no fallback to others
//                         (its price and quantization are what was measured), e.g.
//                         openrouter:deepseek/deepseek-v4.1-flash@particle. OpenRouter reports each call's cost.
//   A "#low" / "#high" / "#max" suffix sets the reasoning effort where the API has one (deepseek:deepseek-flash#low);
//   "#none" turns thinking off (DeepSeek).
//   replay:<dir>          recorded responses <dir>/<stage>-<n>.txt, for tests that must not spend credits
//   agent:<dir>           an outside agent answers: a missing answer is requested as <dir>/<stage>-<n>.prompt.md and
//                         the run stops (error.needResponse); run again once <dir>/<stage>-<n>.txt exists. Runs are
//                         deterministic, so earlier answers replay and the conversation continues where it stopped.
// complete() returns { text, usage: { input, cached, output, thinking, cost }, ms }: cost in dollars (prices.mjs), null
// when the price is not known. Calls wait up to 20 minutes for an answer: thinking models can be silent for minutes,
// and Node's fetch gives up on headers after 5.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { jsonrepair } from 'jsonrepair';
import { EnvHttpProxyAgent, FormData, fetch } from 'undici';
import { costOf } from './prices.mjs';

const emitWarning = process.emitWarning; // suppress only the warning constructing this agent emits, then restore the hook
process.emitWarning = (warning, ...args) => String(warning).includes('EnvHttpProxyAgent') ? undefined : emitWarning.call(process, warning, ...args);
const dispatcher = new EnvHttpProxyAgent({ headersTimeout: 20 * 60e3, bodyTimeout: 20 * 60e3 });
process.emitWarning = emitWarning;

export function parseModel(spec) {
  const i = spec.indexOf(':');
  if (i < 0) throw new Error(`model "${spec}": write provider:model, e.g. gemini:gemini-4-hydrogen`);
  const provider = spec.slice(0, i), rest = spec.slice(i + 1);
  if (!['gemini', 'deepseek', 'opencode', 'openrouter', 'openai', 'replay', 'agent'].includes(provider)) throw new Error(`unknown provider "${provider}"`);
  const [main, effort] = rest.split('#');
  const [model, url] = main.split('@');
  return { provider, model, url, effort, spec };
}

/** An answer with no text. `finish` says why: "length" (or MAX_TOKENS) means the thinking used all the room, and the
 * caller may ask again with more (pipeline.mjs does). */
export const capHit = (finish) => Boolean(finish && /length|max_tokens/i.test(finish));
/** Adds a discarded capped retry's metered usage to the answer finally used. */
export function mergeUsage(r, first) {
  for (const k of ['input', 'output', 'thinking', 'cached', 'cost']) {
    if (k === 'cost' && (r.usage?.cost === null || first.usage?.cost === null)) r.usage.cost = null;
    else if (r.usage?.[k] != null || first.usage?.[k] != null) r.usage[k] = (r.usage[k] || 0) + (first.usage[k] || 0);
  }
  r.ms = (r.ms || 0) + (first.ms || 0);
  return r;
}

function noText(m, finish, detail = `finish ${finish}`) {
  const e = new Error(`no text from ${m.model} (${detail})`);
  e.finish = finish;
  return e;
}

/** Endpoint, key and the provider-specific body fields of an OpenAI-compatible call. */
const ENDPOINTS = { opencode: ['https://opencode.ai/zen/v1/chat/completions', 'OPENCODE_API_KEY'],
  deepseek: ['https://api.deepseek.com/chat/completions', 'DEEPSEEK_API_KEY'],
  openrouter: ['https://openrouter.ai/api/v1/chat/completions', 'OPENROUTER_API_KEY'] };
function openaiTarget(m) {
  const known = ENDPOINTS[m.provider];
  const url = known ? known[0] : `${m.url.replace(/\/$/, '')}/chat/completions`;
  const keyName = known ? known[1] : 'OPENAI_API_KEY', key = process.env[keyName];
  if (!key) throw new Error(`Set ${keyName}.`);
  let extra;
  if (m.provider === 'openrouter') {
    // One reasoning field for every model; the cost of each call in the usage; a pinned host never falls back.
    extra = { usage: { include: true }, ...(m.effort && { reasoning: m.effort === 'none' ? { enabled: false } : { effort: m.effort === 'max' ? 'high' : m.effort } }),
      ...(m.url && { provider: { order: [m.url], allow_fallbacks: false } }) };
  } else {
    // "#none" turns thinking off (DeepSeek), "#low" / "#high" / "#max" set its effort.
    extra = m.effort === 'none' ? { thinking: { type: 'disabled' } }
      : m.effort ? { reasoning_effort: m.effort, ...(m.provider === 'deepseek' && { thinking: { type: 'enabled' } }) } : {};
  }
  return { url, key, extra };
}

/** Usage of an OpenAI-compatible answer (reasoning tokens are part of completion_tokens there). */
function openaiUsage(spec, u = {}) {
  const usage = { input: u.prompt_tokens, output: u.completion_tokens, thinking: u.completion_tokens_details?.reasoning_tokens || 0,
    cached: u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0,
    ...(u.prompt_cache_miss_tokens !== undefined && { missed: u.prompt_cache_miss_tokens }), ...(typeof u.cost === 'number' && { cost: u.cost }) };
  return { ...usage, cost: costOf(spec, usage) };
}

/** Usage of a Gemini answer (thinking tokens are counted apart from the output there, and billed as output). */
function geminiUsage(spec, u = {}) {
  const usage = { input: u.promptTokenCount, output: u.candidatesTokenCount, thinking: u.thoughtsTokenCount || 0, cached: u.cachedContentTokenCount || 0 };
  return { ...usage, cost: costOf(spec, { ...usage, thinkingApart: true }) };
}

async function post(url, headers, body, { retries = 3, log }) {
  for (let attempt = 1; ; attempt++) {
    const t0 = Date.now();
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), dispatcher });
    const text = await res.text();
    if (res.ok) return { json: JSON.parse(text), ms: Date.now() - t0 };
    // Rate limits and server errors are not billed and usually pass; bad requests and quota errors do not.
    const transient = [429, 500, 502, 503, 504].includes(res.status) && !/FreeUsageLimit|insufficient|billing|credit/i.test(text);
    if (!transient || attempt > retries) throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 600)}`);
    log?.(`HTTP ${res.status}, retrying in ${10 * attempt} s`);
    await new Promise((r) => setTimeout(r, 10e3 * attempt));
  }
}

// A message may carry files (images, PDFs) as { mimeType, data: base64 }: the question the student uploaded.
// "#low" (or minimal / medium / high) sets Gemini's thinking level: low for lesson writing and the tutor, the default
// (high) for solving, where correctness comes first.
const geminiBody = ({ system, messages, json, maxTokens, effort }) => ({
  ...(system && { systemInstruction: { parts: [{ text: system }] } }),
  contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user',
    parts: [...(m.files || []).map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.data } })), { text: m.content }] })),
  generationConfig: { ...(json && { responseMimeType: 'application/json' }), ...(maxTokens && { maxOutputTokens: maxTokens }),
    ...(effort && effort !== 'none' && { thinkingConfig: { thinkingLevel: effort } }),
    ...(effort === 'none' && { thinkingConfig: { thinkingBudget: 0 } }) },
});

/** Gemini's free token count for a request: checks the request shape and estimates cost without generating. */
export async function countTokens(spec, req) {
  const m = parseModel(spec);
  if (m.provider !== 'gemini') return null;
  const { system, messages } = req;
  const body = { generateContentRequest: { model: `models/${m.model}`, ...geminiBody({ system, messages }) } };
  const { json } = await post(`https://generativelanguage.googleapis.com/v1beta/models/${m.model}:countTokens`,
    { 'x-goog-api-key': process.env.GEMINI_API_KEY }, body, { retries: 1 });
  return json.totalTokens;
}

const replayCount = new Map();
function writePrompt(dir, stage, n, system, messages, json) {
  mkdirSync(dir, { recursive: true });
  const prompt = join(dir, `${stage}-${n}.prompt.md`);
  writeFileSync(prompt, [`=== SYSTEM ===\n${system}`, ...messages.map((x) => `=== ${x.role.toUpperCase()} ===\n${(x.files || []).map((f) => `[attached file: ${f.path || f.mimeType}]\n`).join('')}${x.content}`),
    `=== YOUR TURN ===\nReply as the assistant to the last USER message above${json ? ', with one JSON object and nothing else' : ''}.`].join('\n\n'));
  return prompt;
}

/** req: { stage, system, messages: [{ role: 'user' | 'assistant', content }], json, maxTokens, effort, log }. `effort`
 * (low / high / max / none) is used when the model spec has no "#effort" of its own. */
export async function complete(spec, req) {
  const m = parseModel(spec);
  m.effort ??= req.effort;
  const { system, messages, json, maxTokens = 32768, log } = req;
  if (m.provider === 'replay' || m.provider === 'agent') {
    const key = `${m.model}|${req.stage}`, n = (replayCount.get(key) || 0) + 1;
    replayCount.set(key, n);
    const file = join(m.model, `${req.stage}-${n}.txt`);
    if (!existsSync(file) && m.provider === 'agent' && req.wait) {
      // An interactive run (the app's tutor during development): write the prompt and wait for the answer file.
      writePrompt(m.model, req.stage, n, system, messages, json);
      for (const end = Date.now() + req.wait; !existsSync(file) && Date.now() < end;) await new Promise((r) => setTimeout(r, 500));
      await new Promise((r) => setTimeout(r, 300)); // let the writer finish
    }
    if (!existsSync(file)) {
      if (m.provider === 'replay') throw new Error(`replay: no recorded response ${file}`);
      const prompt = writePrompt(m.model, req.stage, n, system, messages, json);
      const e = new Error(`answer needed: read ${prompt}, write the reply to ${file}`);
      e.needResponse = file;
      throw e;
    }
    let text = readFileSync(file, 'utf8');
    // A first line "%finish <reason>" records how the answer ended, so a test can replay a truncated answer.
    let finish;
    const cut = /^%finish (\S+)\n/.exec(text);
    if (cut) { finish = cut[1]; text = text.slice(cut[0].length); }
    // A recorded tool call: {"tool_calls": [{ "id", "type": "function", "function": { "name", "arguments" } }]}.
    if (req.tools && /^\s*\{\s*"tool_calls"/.test(text)) {
      return { text: '', toolCalls: JSON.parse(text).tool_calls, reasoning: null, usage: { input: 0, output: Math.round(text.length / 4), thinking: 0, estimated: true, cost: null }, ms: 0 };
    }
    return { text, finish, usage: { input: Math.round((system.length + messages.reduce((a, x) => a + x.content.length, 0)) / 4), output: Math.round(text.length / 4), thinking: 0, estimated: true, cost: null }, ms: 0 };
  }
  if (m.provider === 'gemini') {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error('Set GEMINI_API_KEY.');
    const { json: data, ms } = await post(`https://generativelanguage.googleapis.com/v1beta/models/${m.model}:generateContent`,
      { 'x-goog-api-key': key }, geminiBody({ system, messages, json, maxTokens, effort: m.effort }), { log });
    const cand = data.candidates?.[0];
    const text = (cand?.content?.parts || []).filter((p) => !p.thought && p.text).map((p) => p.text).join('');
    if (!text) throw noText(m, cand?.finishReason, `finishReason ${cand?.finishReason}, block ${data.promptFeedback?.blockReason}`);
    // cachedContentTokenCount: the part of the prompt Gemini served from its implicit cache (billed at a discount).
    return { text, finish: cand.finishReason, usage: geminiUsage(spec, data.usageMetadata), ms };
  }
  const { url, key, extra: effort } = openaiTarget(m);
  // Files go before the text, so requests about the same upload share a prefix (cache hits). DeepSeek reads documents
  // it parsed itself (uploaded once, referenced by file_id); images go inline everywhere.
  const parsed = { charged: false, pages: 0, cost: 0, unknown: false };
  const part = async (f) => {
    if (m.provider === 'deepseek' && !f.mimeType.startsWith('image/')) {
      const up = await deepseekFile(f, key, log);
      if (up.charged) { parsed.charged = true; parsed.pages += up.pages || 0; parsed.cost += up.cost || 0; parsed.unknown ||= up.cost == null; }
      return { type: 'file', file_id: up.id };
    }
    return { type: 'image_url', image_url: { url: `data:${f.mimeType};base64,${f.data}` } };
  };
  const content = async (x) => (x.files?.length ? [...await Promise.all(x.files.map(part)), { type: 'text', text: x.content }] : x.content);
  // Tool use (OpenAI-compatible APIs): an assistant turn may carry tool_calls (and, with thinking on, the reasoning that
  // led to them, which DeepSeek wants back within the same question), answered by role "tool" messages.
  const message = async (x) => (x.role === 'tool' ? { role: 'tool', tool_call_id: x.tool_call_id, content: x.content }
    : { role: x.role, content: await content(x) ?? '', ...(x.tool_calls && { tool_calls: x.tool_calls }), ...(x.reasoning_content && { reasoning_content: x.reasoning_content }) });
  const { tools, toolChoice } = req;
  const body = { model: m.model, max_tokens: maxTokens, ...(json && !tools && { response_format: { type: 'json_object' } }), ...effort,
    ...(tools && { tools, ...(toolChoice && { tool_choice: toolChoice }) }),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...await Promise.all(messages.map(message))] };
  const withParsingCost = (usage) => {
    if (!parsed.charged) return usage;
    const fileCost = parsed.unknown ? null : parsed.cost;
    return { ...usage, filePages: parsed.pages || null, fileCost, cost: usage.cost == null || fileCost == null ? null : usage.cost + fileCost };
  };
  // DeepSeek's JSON mode can return empty content now and then; one more try is the documented remedy.
  for (let attempt = 1; ; attempt++) {
    const { json: data, ms } = await post(url, { Authorization: `Bearer ${key}` }, body, { log });
    const c = data.choices?.[0];
    if (c?.message?.tool_calls?.length) {
      return { text: c.message.content || '', toolCalls: c.message.tool_calls, reasoning: c.message.reasoning_content || null,
        finish: c.finish_reason, usage: withParsingCost(openaiUsage(spec, data.usage)), ms };
    }
    if (!c?.message?.content?.trim()) {
      if (attempt === 1 && json && m.provider === 'deepseek') { log?.(`${m.model}: empty JSON answer, asking again`); continue; }
      throw noText(m, c?.finish_reason);
    }
    return { text: c.message.content, finish: c.finish_reason, usage: withParsingCost(openaiUsage(spec, data.usage)), ms };
  }
}

/**
 * Like complete(), but the answer arrives in pieces: onText(delta) is called as text comes in (Gemini and
 * OpenAI-compatible APIs stream server-sent events; replay and agent answers are replayed in small pieces, with
 * REPLAY_DELAY ms between them). Returns what complete() returns, plus firstMs (time to the first text).
 */
export async function stream(spec, req, onText) {
  const m = parseModel(spec);
  m.effort ??= req.effort;
  const t0 = Date.now();
  let firstMs = null;
  const emit = (d) => { if (!d) return; if (firstMs === null) firstMs = Date.now() - t0; onText(d); };
  if (m.provider === 'replay' || m.provider === 'agent') {
    const r = await complete(spec, req);
    const delay = Number(process.env.REPLAY_DELAY || 0);
    for (let i = 0; i < r.text.length; i += 24) {
      emit(r.text.slice(i, i + 24));
      if (delay) await new Promise((ok) => setTimeout(ok, delay));
    }
    return { ...r, firstMs: firstMs ?? 0, ms: Date.now() - t0 };
  }
  const { system, messages, json, maxTokens = 32768, log, signal } = req;
  let url, headers, body;
  if (m.provider === 'gemini') {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error('Set GEMINI_API_KEY.');
    url = `https://generativelanguage.googleapis.com/v1beta/models/${m.model}:streamGenerateContent?alt=sse`;
    headers = { 'x-goog-api-key': key };
    body = geminiBody({ system, messages, json, maxTokens, effort: m.effort });
  } else {
    const t = openaiTarget(m), effort = t.extra;
    url = t.url;
    headers = { Authorization: `Bearer ${t.key}` };
    body = { model: m.model, max_tokens: maxTokens, stream: true, stream_options: { include_usage: true }, ...effort,
      ...(json && { response_format: { type: 'json_object' } }),
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages.map((x) => ({ role: x.role,
        content: x.files?.length ? [...x.files.filter((f) => f.mimeType.startsWith('image/')).map((f) => ({ type: 'image_url', image_url: { url: `data:${f.mimeType};base64,${f.data}` } })), { type: 'text', text: x.content }] : x.content }))] };
  }
  let res;
  for (let attempt = 1; ; attempt++) {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), dispatcher, signal });
    if (res.ok) break;
    const text = await res.text();
    const transient = [429, 500, 502, 503, 504].includes(res.status) && !/FreeUsageLimit|insufficient|billing|credit/i.test(text);
    if (!transient || attempt > 2) throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 600)}`);
    log?.(`HTTP ${res.status}, retrying in ${5 * attempt} s`);
    await new Promise((r) => setTimeout(r, 5e3 * attempt));
  }
  let text = '', usage = {}, finish = null;
  const onEvent = (data) => {
    if (!data || data === '[DONE]') return;
    const j = JSON.parse(data);
    if (m.provider === 'gemini') {
      const cand = j.candidates?.[0];
      const d = (cand?.content?.parts || []).filter((p) => !p.thought && p.text).map((p) => p.text).join('');
      text += d; emit(d);
      if (cand?.finishReason) finish = cand.finishReason;
      if (j.usageMetadata) usage = geminiUsage(spec, j.usageMetadata);
    } else {
      const c = j.choices?.[0];
      const d = c?.delta?.content || '';
      text += d; emit(d);
      if (c?.finish_reason) finish = c.finish_reason;
      if (j.usage) usage = openaiUsage(spec, j.usage);
    }
  };
  await consumeSse(res.body, onEvent);
  if (!text) throw noText(m, finish);
  return { text, finish, usage, ms: Date.now() - t0, firstMs };
}

export async function consumeSse(body, onEvent) {
  const decoder = new TextDecoder();
  let buf = '';
  const data = (event) => event.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
  for await (const chunk of body) {
    buf = (buf + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      onEvent(data(buf.slice(0, i)));
      buf = buf.slice(i + 2);
    }
  }
  if (buf.trim()) onEvent(data(buf));
}

/**
 * Splits streamed text into complete lines as they arrive: push(delta) returns the lines finished so far; end()
 * returns the last one. Used for answers written as one JSON object per line.
 */
export function lineSplitter() {
  let buf = '';
  return {
    push(d) { buf += d; const lines = buf.split('\n'); buf = lines.pop(); return lines.filter((l) => l.trim()); },
    end() { const l = buf; buf = ''; return l.trim() ? [l] : []; },
  };
}

/**
 * Closing-bracket slips some models make after text with braces in it (our {colour|...} markup). DeepSeek V4.1 Flash
 * wrote a stray "}" before the "]" that closes a list ("...total}\"}]" for "...total}\"]"), three times in a row.
 * Outside strings, a closer that does not match the open bracket and is followed by the one that does is either a
 * stray (removed) or swapped with it; mode picks which. Nothing else is changed.
 */
export function repairBrackets(s, mode = 'stray') {
  const out = [...s], stack = [];
  let inStr = false, esc = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') {
      const want = stack.at(-1) === '{' ? '}' : ']';
      if (c !== want && out[i + 1] === want) {
        if (mode === 'stray') { out.splice(i, 1); i--; continue; }
        out[i] = want; out[i + 1] = c;
      }
      stack.pop();
    }
  }
  return out.join('');
}

/** The first JSON object in a model's answer (tolerates ```json fences, text around it and swapped closing brackets). */
export function parseJsonAnswer(text) {
  let s = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a > 0 || (b >= 0 && b < s.length - 1)) s = s.slice(Math.max(0, a), b + 1);
  try { return JSON.parse(s); } catch {}
  try { return JSON.parse(repairBrackets(s, 'swap')); } catch {}
  try { return JSON.parse(repairBrackets(s, 'stray')); } catch {}
  // Last, a general repair (mixed slips); the validator still checks that what comes out is a complete plan.
  try { return JSON.parse(jsonrepair(s)); } catch {}
  try { return JSON.parse(s); } catch (e) {
    // Show the model where its JSON breaks, not only a character position.
    const at = Number(/position (\d+)/.exec(e.message)?.[1]);
    throw new Error(Number.isFinite(at) ? `${e.message.split(' in JSON')[0]}, near: ${JSON.stringify(s.slice(Math.max(0, at - 80), at + 40))}` : e.message);
  }
}

/**
 * Uploads a document (PDF, Word, PowerPoint) to DeepSeek's Files API once and returns its file_id. DeepSeek parses it
 * on upload, with "rich_layout_recognition" so the figures reach the model too ($0.225 per 1,000 pages, billed once);
 * the file_id is kept by content hash, so every question of an upload reuses the same parsed file. Files expire after
 * 30 days on DeepSeek's side, and the local record with them.
 */
const DS_FILES = new URL('../../cache/deepseek-files.json', import.meta.url).pathname;
async function deepseekFile(f, key, log) {
  const hash = createHash('sha1').update(f.data).digest('hex');
  const known = existsSync(DS_FILES) ? JSON.parse(readFileSync(DS_FILES, 'utf8')) : {};
  if (known[hash] && known[hash].expires > Date.now() / 1000 + 3600) return { id: known[hash].id, charged: false, pages: 0, cost: 0 };
  const form = new FormData();
  form.append('purpose', 'rich_layout_recognition'); // purpose must come before the file
  form.append('expires_after[anchor]', 'created_at');
  form.append('expires_after[seconds]', String(30 * 24 * 3600));
  form.append('file', new Blob([Buffer.from(f.data, 'base64')], { type: f.mimeType }), (f.path || 'upload.pdf').split(/[\\/]/).pop());
  log?.('uploading the document to DeepSeek (parsed once, with its figures)');
  const res = await fetch('https://api.deepseek.com/files', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, dispatcher });
  const text = await res.text();
  if (!res.ok) throw new Error(`DeepSeek file upload failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  const file = JSON.parse(text);
  const pages = Number.isFinite(file.page_count) ? file.page_count : null;
  const cost = pages == null ? null : pages * 0.225 / 1000;
  known[hash] = { id: file.id, expires: file.expires_at || Date.now() / 1000 + 30 * 24 * 3600, pages, cost };
  mkdirSync(join(DS_FILES, '..'), { recursive: true });
  writeFileSync(DS_FILES, JSON.stringify(known, null, 1));
  return { id: file.id, charged: true, pages, cost };
}

/** The attachments a model can read: Gemini takes PDFs and images; other models get images, and a PDF's pages as
 * images (pdftoppm, up to 12 pages); what cannot be converted is left out (the copied text still goes with the call). */
export function filesFor(spec, files = []) {
  const m = parseModel(spec);
  if (m.provider === 'gemini' || m.provider === 'replay' || m.provider === 'agent') return files;
  if (m.provider === 'deepseek') return files.filter((f) => f.mimeType.startsWith('image/') || f.mimeType === 'application/pdf');
  return files.flatMap((f) => {
    if (f.mimeType.startsWith('image/')) return [f];
    if (f.mimeType !== 'application/pdf') return [];
    const dir = mkdtempSync(join(tmpdir(), 'pages-'));
    try {
      writeFileSync(join(dir, 'in.pdf'), Buffer.from(f.data, 'base64'));
      execFileSync('pdftoppm', ['-r', '110', '-l', '12', '-png', join(dir, 'in.pdf'), join(dir, 'page')], { stdio: 'ignore' });
      return readdirSync(dir).filter((n) => n.endsWith('.png')).sort()
        .map((n) => ({ mimeType: 'image/png', data: readFileSync(join(dir, n)).toString('base64'), path: `${f.path || 'upload'}#${n}` }));
    } catch { return []; } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
