// Unified LLM client across gemini:, deepseek:, opencode:, openrouter:, openai:, replay:, and agent:.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { jsonrepair } from 'jsonrepair';
import { EnvHttpProxyAgent, FormData, fetch } from 'undici';
import { withHeartbeat } from '../events.mjs';
import { createLruCache, readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { costOf } from './prices.mjs';

const execFileAsync = promisify(execFile);
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('EnvHttpProxyAgent') ? undefined : emitWarning.call(process, w, ...a));
const dispatcher = new EnvHttpProxyAgent({ headersTimeout: 20 * 60e3, bodyTimeout: 20 * 60e3 });
process.emitWarning = emitWarning;

const PROVIDERS = new Set(['gemini', 'deepseek', 'opencode', 'openrouter', 'openai', 'replay', 'agent']);
const ENDPOINTS = {
  opencode: ['https://opencode.ai/zen/v1/chat/completions', 'OPENCODE_API_KEY'],
  deepseek: ['https://api.deepseek.com/chat/completions', 'DEEPSEEK_API_KEY'],
  openrouter: ['https://openrouter.ai/api/v1/chat/completions', 'OPENROUTER_API_KEY'],
};

export function parseModel(spec) {
  const i = spec.indexOf(':');
  if (i < 0) throw new Error(`model "${spec}": write provider:model, e.g. gemini:gemini-4-hydrogen`);
  const provider = spec.slice(0, i), rest = spec.slice(i + 1);
  if (!PROVIDERS.has(provider)) throw new Error(`unknown provider "${provider}"`);
  const [main, effort] = rest.split('#');
  const [model, url] = main.split('@');
  return { provider, model, url, effort, spec };
}

export const capHit = (finish) => Boolean(finish && /length|max_tokens/i.test(finish));

export function mergeUsage(r, first) {
  for (const k of ['input', 'output', 'thinking', 'cached', 'cost']) {
    if (k === 'cost' && (r.usage?.cost === null || first.usage?.cost === null)) r.usage.cost = null;
    else if (r.usage?.[k] != null || first.usage?.[k] != null) r.usage[k] = (r.usage[k] || 0) + (first.usage[k] || 0);
  }
  r.ms = (r.ms || 0) + (first.ms || 0);
  return r;
}

/** Runs complete() and retries once at 2x maxTokens if the model hits its token cap (when allowCapRetry is true). */
export async function completeWithCap(spec, req, { allowCapRetry = true, label = req.stage, log = req.log } = {}) {
  const capped = (finish) => Boolean(capHit(finish) && req.maxTokens);
  let r = await complete(spec, req).catch((e) => { if (capped(e.finish)) return { finish: e.finish, empty: true }; throw e; });
  if (capped(r.finish)) {
    if (!allowCapRetry) throw new Error(`${label} capped, not using a cut answer`);
    log?.(`${label} hit its ${req.maxTokens}-token cap${r.empty ? ' with no answer' : ''}, asking again with ${req.maxTokens * 2}`);
    const first = r;
    r = mergeUsage(await complete(spec, { ...req, maxTokens: req.maxTokens * 2 }), first);
    if (capped(r.finish)) throw new Error(`${label} capped twice, not using a cut answer`);
  }
  return r;
}

function noText(m, finish, detail = `finish ${finish}`) {
  const e = new Error(`no text from ${m.model} (${detail})`);
  e.finish = finish;
  return e;
}

function openaiTarget(m) {
  const known = ENDPOINTS[m.provider];
  if (!known && !m.url) throw new Error(`model "${m.spec}" requires @<base-url>, e.g. openai:gpt-4o@https://api.openai.com/v1`);
  const url = known ? known[0] : `${m.url.replace(/\/$/, '')}/chat/completions`;
  const keyName = known ? known[1] : 'OPENAI_API_KEY', key = process.env[keyName];
  if (!key) throw new Error(`Set ${keyName}.`);
  const extra = m.provider === 'openrouter'
    ? { usage: { include: true }, ...(m.effort && { reasoning: m.effort === 'none' ? { enabled: false } : { effort: m.effort === 'max' ? 'high' : m.effort } }),
      ...(m.url && { provider: { order: [m.url], allow_fallbacks: false } }) }
    : m.effort === 'none' ? { thinking: { type: 'disabled' } }
      : m.effort ? { reasoning_effort: m.effort, ...(m.provider === 'deepseek' && { thinking: { type: 'enabled' } }) } : {};
  return { url, key, extra };
}

function openaiUsage(spec, u = {}) {
  const usage = {
    input: u.prompt_tokens, output: u.completion_tokens, thinking: u.completion_tokens_details?.reasoning_tokens || 0,
    cached: u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0,
    ...(u.prompt_cache_miss_tokens !== undefined && { missed: u.prompt_cache_miss_tokens }), ...(typeof u.cost === 'number' && { cost: u.cost }),
  };
  return { ...usage, cost: costOf(spec, usage) };
}

function geminiUsage(spec, u = {}) {
  const usage = { input: u.promptTokenCount, output: u.candidatesTokenCount, thinking: u.thoughtsTokenCount || 0, cached: u.cachedContentTokenCount || 0 };
  return { ...usage, cost: costOf(spec, { ...usage, thinkingApart: true }) };
}

async function fetchWithRetry(url, headers, body, { retries = 3, delayMs = 10e3, signal, log } = {}) {
  for (let attempt = 1; ; attempt++) {
    const t0 = Date.now();
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), dispatcher, signal });
    if (res.ok) return { res, ms: Date.now() - t0 };
    const text = await res.text();
    const transient = [429, 500, 502, 503, 504].includes(res.status) && !/FreeUsageLimit|insufficient|billing|credit/i.test(text);
    if (!transient || attempt > retries) throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 600)}`);
    log?.(`HTTP ${res.status}, retrying in ${(delayMs * attempt) / 1000} s`);
    await new Promise((r) => setTimeout(r, delayMs * attempt));
  }
}

function geminiContents(messages) {
  const contents = [], idToName = new Map();
  let lastWasTool = false;
  for (const m of messages) {
    if (m.role === 'assistant') {
      lastWasTool = false;
      const parts = m.content ? [{ text: m.content }] : [];
      for (const tc of m.tool_calls || []) {
        const name = tc.function?.name || tc.name;
        if (tc.id && name) idToName.set(tc.id, name);
        let args = {};
        try { args = typeof tc.function?.arguments === 'string' ? JSON.parse(tc.function.arguments || '{}') : (tc.function?.arguments || tc.args || {}); } catch {}
        parts.push({ functionCall: { name, args }, ...(tc.thoughtSignature && { thoughtSignature: tc.thoughtSignature }) });
      }
      contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] });
    } else if (m.role === 'tool') {
      const part = { functionResponse: { name: m.name || idToName.get(m.tool_call_id) || 'tool', response: { result: m.content } } };
      if (lastWasTool && contents.length) contents.at(-1).parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      lastWasTool = true;
    } else {
      lastWasTool = false;
      contents.push({ role: 'user', parts: [...(m.files || []).map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.data } })), { text: m.content }] });
    }
  }
  return contents;
}

export const geminiBody = ({ system, messages, json, maxTokens, effort, tools }) => ({
  ...(system && { systemInstruction: { parts: [{ text: system }] } }),
  contents: geminiContents(messages),
  ...(tools?.length && {
    tools: [{ functionDeclarations: tools.map((t) => { const fn = t.function || t; return { name: fn.name, ...(fn.description && { description: fn.description }), ...(fn.parameters && { parameters: fn.parameters }) }; }) }],
  }),
  generationConfig: {
    ...(json && !tools?.length && { responseMimeType: 'application/json' }),
    ...(maxTokens && { maxOutputTokens: maxTokens }),
    ...(effort && effort !== 'none' && { thinkingConfig: { thinkingLevel: effort } }),
    ...(effort === 'none' && { thinkingConfig: { thinkingBudget: 0 } }),
  },
});

const replayCount = new Map();
export function createReplayState() { return new Map(); }
function writePrompt(dir, stage, n, system, messages, json) {
  mkdirSync(dir, { recursive: true });
  const prompt = join(dir, `${stage}-${n}.prompt.md`);
  writeFileSync(prompt, [`=== SYSTEM ===\n${system}`, ...messages.map((x) => `=== ${x.role.toUpperCase()} ===\n${(x.files || []).map((f) => `[attached file: ${f.path || f.mimeType}]\n`).join('')}${x.content}`),
    `=== YOUR TURN ===\nReply as the assistant to the last USER message above${json ? ', with one JSON object and nothing else' : ''}.`].join('\n\n'));
  return prompt;
}

async function buildOpenaiMessages(m, system, messages, key, log) {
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
  const msg = async (x) => (x.role === 'tool' ? { role: 'tool', tool_call_id: x.tool_call_id, content: x.content }
    : { role: x.role, content: await content(x) ?? '', ...(x.tool_calls && { tool_calls: x.tool_calls }), ...(x.reasoning_content && { reasoning_content: x.reasoning_content }) });
  return { messages: [...(system ? [{ role: 'system', content: system }] : []), ...await Promise.all(messages.map(msg))], parsed };
}

function withParsingCost(usage, parsed) {
  if (!parsed.charged) return usage;
  const fileCost = parsed.unknown ? null : parsed.cost;
  return { ...usage, filePages: parsed.pages || null, fileCost, cost: usage.cost == null || fileCost == null ? null : usage.cost + fileCost };
}

async function buildRequest(m, req, isStream) {
  const { system, messages, json, maxTokens = 32768, log, tools, toolChoice } = req;
  if (m.provider === 'gemini') {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error('Set GEMINI_API_KEY.');
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${m.model}:${isStream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
      headers: { 'x-goog-api-key': key },
      body: geminiBody({ system, messages, json, maxTokens, effort: m.effort, tools }),
      parsed: { charged: false, pages: 0, cost: 0, unknown: false },
    };
  }
  const { url, key, extra } = openaiTarget(m);
  const { messages: built, parsed } = await buildOpenaiMessages(m, system, messages, key, log);
  return {
    url, headers: { Authorization: `Bearer ${key}` }, parsed,
    body: {
      model: m.model, max_tokens: maxTokens, ...(isStream && { stream: true, stream_options: { include_usage: true } }),
      ...(json && !tools && { response_format: { type: 'json_object' } }), ...extra,
      ...(tools && { tools, ...(toolChoice && { tool_choice: toolChoice }) }), messages: built,
    },
  };
}

export async function complete(spec, req) {
  const m = parseModel(spec);
  m.effort ??= req.effort;
  const { system, messages, json, log, retry = true } = req;
  if (m.provider === 'replay' || m.provider === 'agent') {
    const counts = req.replayState || replayCount, key = `${m.model}|${req.stage}`, n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    const file = join(m.model, `${req.stage}-${n}.txt`);
    if (!existsSync(file) && m.provider === 'agent' && req.wait) {
      writePrompt(m.model, req.stage, n, system, messages, json);
      for (const end = Date.now() + req.wait; !existsSync(file) && Date.now() < end;) await new Promise((r) => setTimeout(r, 500));
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!existsSync(file)) {
      if (m.provider === 'replay') throw new Error(`replay: no recorded response ${file}`);
      const e = new Error(`answer needed: read ${writePrompt(m.model, req.stage, n, system, messages, json)}, write the reply to ${file}`);
      e.needResponse = file;
      throw e;
    }
    let text = readFileSync(file, 'utf8'), finish;
    const cut = /^%finish (\S+)\n/.exec(text);
    if (cut) { finish = cut[1]; text = text.slice(cut[0].length); }
    if (req.tools && /^\s*\{\s*"tool_calls"/.test(text)) {
      const rec = JSON.parse(text);
      return { text: String(rec.content || ''), toolCalls: rec.tool_calls, reasoning: null, usage: { input: 0, output: Math.round(text.length / 4), thinking: 0, estimated: true, cost: null }, ms: 0 };
    }
    return { text, finish, usage: { input: Math.round((system.length + messages.reduce((a, x) => a + x.content.length, 0)) / 4), output: Math.round(text.length / 4), thinking: 0, estimated: true, cost: null }, ms: 0 };
  }
  const { url, headers, body, parsed } = await buildRequest(m, req, false);
  const stage = req.stage || 'llm';
  if (m.provider === 'gemini') {
    const { res, ms } = await withHeartbeat(() => fetchWithRetry(url, headers, body, { log }), { stage });
    const data = JSON.parse(await res.text()), cand = data.candidates?.[0], parts = cand?.content?.parts || [];
    const text = parts.filter((p) => !p.thought && p.text).map((p) => p.text).join('');
    const fcParts = parts.filter((p) => p.functionCall);
    if (fcParts.length) {
      return {
        text, reasoning: null, finish: cand.finishReason, usage: geminiUsage(spec, data.usageMetadata), ms,
        toolCalls: fcParts.map((p, i) => ({ id: `call_${Date.now()}_${i}`, type: 'function',
          function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args ?? {}) },
          ...(p.thoughtSignature && { thoughtSignature: p.thoughtSignature }) })),
      };
    }
    if (!text) throw noText(m, cand?.finishReason, `finishReason ${cand?.finishReason}, block ${data.promptFeedback?.blockReason}`);
    return { text, finish: cand.finishReason, usage: geminiUsage(spec, data.usageMetadata), ms };
  }
  for (let attempt = 1; ; attempt++) {
    const { res, ms } = await withHeartbeat(() => fetchWithRetry(url, headers, body, { log, ...(retry ? {} : { retries: 0 }) }), { stage });
    const data = JSON.parse(await res.text()), c = data.choices?.[0];
    if (c?.message?.tool_calls?.length) {
      return { text: c.message.content || '', toolCalls: c.message.tool_calls, reasoning: c.message.reasoning_content || null,
        finish: c.finish_reason, usage: withParsingCost(openaiUsage(spec, data.usage), parsed), ms };
    }
    if (!c?.message?.content?.trim()) {
      if (retry && attempt === 1 && json && m.provider === 'deepseek') { log?.(`${m.model}: empty JSON answer, asking again`); continue; }
      throw noText(m, c?.finish_reason);
    }
    return { text: c.message.content, finish: c.finish_reason, usage: withParsingCost(openaiUsage(spec, data.usage), parsed), ms };
  }
}

export async function stream(spec, req, onText) {
  const m = parseModel(spec);
  m.effort ??= req.effort;
  const t0 = Date.now();
  let firstMs = null;
  const emit = (d) => { if (!d) return; if (firstMs === null) firstMs = Date.now() - t0; onText(d); };
  if (m.provider === 'replay' || m.provider === 'agent') {
    const r = await complete(spec, req);
    if (req.signal?.aborted) throw req.signal.reason;
    const delay = Number(process.env.REPLAY_DELAY || 0);
    for (let i = 0; i < r.text.length; i += 24) {
      emit(r.text.slice(i, i + 24));
      if (delay) await new Promise((ok) => setTimeout(ok, delay));
    }
    return { ...r, firstMs: firstMs ?? 0, ms: Date.now() - t0 };
  }
  const { url, headers, body, parsed } = await buildRequest(m, req, true);
  const stage = req.stage || 'llm';
  const { res } = await withHeartbeat(() => fetchWithRetry(url, headers, body, { retries: 2, delayMs: 5e3, signal: req.signal, log: req.log }), { stage });
  let text = '', usage = {}, finish = null, reasoning = '';
  const toolCalls = [];
  await withHeartbeat(() => consumeSse(res.body, (data) => {
    if (!data || data === '[DONE]') return;
    const j = JSON.parse(data);
    if (m.provider === 'gemini') {
      const cand = j.candidates?.[0], parts = cand?.content?.parts || [];
      const d = parts.filter((p) => !p.thought && p.text).map((p) => p.text).join('');
      text += d; emit(d);
      for (const p of parts) if (p.functionCall) toolCalls.push({
        id: `call_${t0}_${toolCalls.length}`, type: 'function',
        function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args ?? {}) },
        ...(p.thoughtSignature && { thoughtSignature: p.thoughtSignature }),
      });
      if (cand?.finishReason) finish = cand.finishReason;
      if (j.usageMetadata) usage = geminiUsage(spec, j.usageMetadata);
    } else {
      const c = j.choices?.[0], d = c?.delta?.content || '';
      text += d; emit(d);
      reasoning += c?.delta?.reasoning_content || '';
      for (const tc of c?.delta?.tool_calls || []) {
        const call = toolCalls[tc.index ?? 0] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) call.id = tc.id;
        call.function.name += tc.function?.name || '';
        call.function.arguments += tc.function?.arguments || '';
      }
      if (c?.finish_reason) finish = c.finish_reason;
      if (j.usage) usage = openaiUsage(spec, j.usage);
    }
  }), { stage });
  const calls = toolCalls.filter(Boolean);
  if (calls.length) return { text, toolCalls: calls, reasoning: reasoning || null, finish, usage: withParsingCost(usage, parsed), ms: Date.now() - t0, firstMs: firstMs ?? 0 };
  if (!text) throw noText(m, finish);
  return { text, finish, usage: withParsingCost(usage, parsed), ms: Date.now() - t0, firstMs };
}

export async function consumeSse(body, onEvent) {
  const decoder = new TextDecoder();
  let buf = '';
  const data = (ev) => ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
  const drain = () => { for (let i; (i = buf.indexOf('\n\n')) >= 0;) { onEvent(data(buf.slice(0, i))); buf = buf.slice(i + 2); } };
  for await (const chunk of body) { buf = (buf + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n'); drain(); }
  const tail = decoder.decode();
  if (tail) { buf = (buf + tail).replace(/\r\n/g, '\n'); drain(); }
  if (buf.trim()) onEvent(data(buf));
}

export function lineSplitter() {
  let buf = '';
  return {
    push(d) { buf += d; const lines = buf.split('\n'); buf = lines.pop(); return lines.filter((l) => l.trim()); },
    end() { const l = buf; buf = ''; return l.trim() ? [l] : []; },
  };
}

function repairBrackets(s, mode = 'stray') {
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

function parseBalancedObjects(s) {
  const found = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') { if (depth++ === 0) start = i; }
    else if (c === '}' && depth > 0 && --depth === 0 && start >= 0) {
      try { found.push(JSON.parse(s.slice(start, i + 1))); } catch {}
      start = -1;
    }
  }
  return found;
}

export function parseJsonAnswer(text) {
  let s = String(text || '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  const think = [...s.matchAll(/<(?:｜|[\|｜])?end[▁_ ]of[▁_ ]thinking(?:｜|[\|｜])?>|<\/think>/gi)];
  if (think.length) {
    const tail = s.slice(think.at(-1).index + think.at(-1)[0].length);
    if (tail.includes('{')) s = tail;
  }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a > 0 || (b >= 0 && b < s.length - 1)) s = s.slice(Math.max(0, a), b + 1);
  try { return JSON.parse(s); } catch {}
  const balanced = parseBalancedObjects(s);
  if (balanced.length) return balanced.at(-1);
  for (const fn of [() => repairBrackets(s, 'swap'), () => repairBrackets(s, 'stray'), () => jsonrepair(s)]) {
    try { return JSON.parse(fn()); } catch {}
  }
  try { return JSON.parse(s); } catch (e) {
    const at = Number(/position (\d+)/.exec(e.message)?.[1]);
    throw new Error(Number.isFinite(at) ? `${e.message.split(' in JSON')[0]}, near: ${JSON.stringify(s.slice(Math.max(0, at - 80), at + 40))}` : e.message);
  }
}

const DS_FILES = fileURLToPath(new URL('../../cache/deepseek-files.json', import.meta.url));
const dsInflight = new Map(), pdfPagesCache = createLruCache(8), pdfInflight = new Map();

async function deepseekFile(f, key, log) {
  const hash = createHash('sha1').update(f.data).digest('hex');
  const known = readJsonSafeSync(DS_FILES, {});
  if (known[hash]?.expires > Date.now() / 1000 + 3600) return { id: known[hash].id, charged: false, pages: 0, cost: 0 };
  if (dsInflight.has(hash)) return { id: (await dsInflight.get(hash)).id, charged: false, pages: 0, cost: 0 };
  const upload = (async () => {
    const form = new FormData();
    form.append('purpose', 'rich_layout_recognition');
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
    mkdirSync(join(DS_FILES, '..'), { recursive: true });
    const latest = readJsonSafeSync(DS_FILES, {});
    latest[hash] = { id: file.id, expires: file.expires_at || Date.now() / 1000 + 30 * 24 * 3600, pages, cost };
    writeAtomicSync(DS_FILES, JSON.stringify(latest, null, 1));
    return { id: file.id, charged: true, pages, cost };
  })();
  dsInflight.set(hash, upload);
  try { return await upload; } finally { dsInflight.delete(hash); }
}

async function renderPdfPages(f, maxPages, log) {
  const tag = (pages) => pages.map(({ mimeType, data, name }) => ({ mimeType, data, path: `${f.path || 'upload'}#${name}` }));
  const cacheKey = `${createHash('sha1').update(f.data).digest('hex')}:${maxPages}`;
  const cached = pdfPagesCache.get(cacheKey);
  if (cached) return tag(cached);
  if (pdfInflight.has(cacheKey)) return tag(await pdfInflight.get(cacheKey));
  const job = (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pages-'));
    try {
      const pdfPath = join(dir, 'in.pdf');
      await writeFile(pdfPath, Buffer.from(f.data, 'base64'));
      let totalPages = null;
      try { const m = /^Pages:\s+(\d+)/m.exec((await execFileAsync('pdfinfo', [pdfPath])).stdout); if (m) totalPages = Number(m[1]); } catch {}
      await execFileAsync('pdftoppm', ['-r', '110', ...(maxPages ? ['-l', String(maxPages)] : []), '-png', pdfPath, join(dir, 'page')]);
      const names = (await readdir(dir)).filter((n) => n.endsWith('.png')).sort();
      if (totalPages && maxPages && totalPages > maxPages) log?.(`warning: PDF has ${totalPages} pages; converted the first ${maxPages} pages (set APP_MAX_PDF_PAGES to adjust)`);
      const pages = await Promise.all(names.map(async (name) => ({ mimeType: 'image/png', data: (await readFile(join(dir, name))).toString('base64'), name })));
      return pdfPagesCache.set(cacheKey, pages);
    } catch (err) {
      log?.(`warning: PDF page conversion failed (${err.message}); continuing without page images`);
      return [];
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  pdfInflight.set(cacheKey, job);
  try { return tag(await job); } finally { pdfInflight.delete(cacheKey); }
}

export async function filesForAsync(spec, files = [], { maxPages = Number(process.env.APP_MAX_PDF_PAGES) || 40, log } = {}) {
  const m = parseModel(spec);
  if (m.provider === 'gemini' || m.provider === 'replay' || m.provider === 'agent') return files;
  if (m.provider === 'deepseek') return files.filter((f) => f.mimeType.startsWith('image/') || f.mimeType === 'application/pdf');
  return (await Promise.all(files.map((f) => (f.mimeType.startsWith('image/') ? [f] : f.mimeType === 'application/pdf' ? renderPdfPages(f, maxPages, log) : [])))).flat();
}
