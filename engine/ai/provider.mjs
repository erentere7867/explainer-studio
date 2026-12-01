// One interface for every model, so each stage (solver, planner) can use a different one:
//   gemini:<model>        Google Generative Language API (GEMINI_API_KEY)
//   opencode:<model>      OpenCode Zen, OpenAI-compatible (OPENCODE_API_KEY), e.g. opencode:deepseek-v4.1-flash
//   openai:<model>@<url>  any OpenAI-compatible chat-completions endpoint (OPENAI_API_KEY)
//   replay:<dir>          recorded responses <dir>/<stage>-<n>.txt, for tests that must not spend credits
//   agent:<dir>           an outside agent answers: a missing answer is requested as <dir>/<stage>-<n>.prompt.md and
//                         the run stops (error.needResponse); run again once <dir>/<stage>-<n>.txt exists. Runs are
//                         deterministic, so earlier answers replay and the conversation continues where it stopped.
// complete() returns { text, usage: { input, output, thinking }, ms }. Calls wait up to 20 minutes for an answer:
// thinking models can be silent for minutes, and Node's fetch gives up on headers after 5.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EnvHttpProxyAgent, fetch } from 'undici';

process.removeAllListeners('warning'); // undici marks EnvHttpProxyAgent experimental on every start
const dispatcher = new EnvHttpProxyAgent({ headersTimeout: 20 * 60e3, bodyTimeout: 20 * 60e3 });

export function parseModel(spec) {
  const i = spec.indexOf(':');
  if (i < 0) throw new Error(`model "${spec}": write provider:model, e.g. gemini:gemini-4-hydrogen`);
  const provider = spec.slice(0, i), rest = spec.slice(i + 1);
  if (!['gemini', 'opencode', 'openai', 'replay', 'agent'].includes(provider)) throw new Error(`unknown provider "${provider}"`);
  const [model, url] = rest.split('@');
  return { provider, model, url, spec };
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
const geminiBody = ({ system, messages, json, maxTokens }) => ({
  ...(system && { systemInstruction: { parts: [{ text: system }] } }),
  contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user',
    parts: [...(m.files || []).map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.data } })), { text: m.content }] })),
  generationConfig: { ...(json && { responseMimeType: 'application/json' }), ...(maxTokens && { maxOutputTokens: maxTokens }) },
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

/** req: { stage, system, messages: [{ role: 'user' | 'assistant', content }], json, maxTokens, log } */
export async function complete(spec, req) {
  const m = parseModel(spec);
  const { system, messages, json, maxTokens = 32768, log } = req;
  if (m.provider === 'replay' || m.provider === 'agent') {
    const key = `${m.model}|${req.stage}`, n = (replayCount.get(key) || 0) + 1;
    replayCount.set(key, n);
    const file = join(m.model, `${req.stage}-${n}.txt`);
    if (!existsSync(file)) {
      if (m.provider === 'replay') throw new Error(`replay: no recorded response ${file}`);
      mkdirSync(m.model, { recursive: true });
      const prompt = join(m.model, `${req.stage}-${n}.prompt.md`);
      writeFileSync(prompt, [`=== SYSTEM ===\n${system}`, ...messages.map((x) => `=== ${x.role.toUpperCase()} ===\n${(x.files || []).map((f) => `[attached file: ${f.path || f.mimeType}]\n`).join('')}${x.content}`),
        `=== YOUR TURN ===\nReply as the assistant to the last USER message above${json ? ', with one JSON object and nothing else' : ''}.`].join('\n\n'));
      const e = new Error(`answer needed: read ${prompt}, write the reply to ${file}`);
      e.needResponse = file;
      throw e;
    }
    const text = readFileSync(file, 'utf8');
    return { text, usage: { input: Math.round((system.length + messages.reduce((a, x) => a + x.content.length, 0)) / 4), output: Math.round(text.length / 4), thinking: 0, estimated: true }, ms: 0 };
  }
  if (m.provider === 'gemini') {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error('Set GEMINI_API_KEY.');
    const { json: data, ms } = await post(`https://generativelanguage.googleapis.com/v1beta/models/${m.model}:generateContent`,
      { 'x-goog-api-key': key }, geminiBody({ system, messages, json, maxTokens }), { log });
    const cand = data.candidates?.[0];
    const text = (cand?.content?.parts || []).filter((p) => !p.thought && p.text).map((p) => p.text).join('');
    if (!text) throw new Error(`no text from ${m.model} (finishReason ${cand?.finishReason}, block ${data.promptFeedback?.blockReason})`);
    const u = data.usageMetadata || {};
    return { text, finish: cand.finishReason, usage: { input: u.promptTokenCount, output: u.candidatesTokenCount, thinking: u.thoughtsTokenCount || 0 }, ms };
  }
  const url = m.provider === 'opencode' ? 'https://opencode.ai/zen/v1/chat/completions' : `${m.url.replace(/\/$/, '')}/chat/completions`;
  const key = m.provider === 'opencode' ? process.env.OPENCODE_API_KEY : process.env.OPENAI_API_KEY;
  if (!key) throw new Error(`Set ${m.provider === 'opencode' ? 'OPENCODE_API_KEY' : 'OPENAI_API_KEY'}.`);
  const content = (x) => (x.files?.length ? [...x.files.map((f) => ({ type: 'image_url', image_url: { url: `data:${f.mimeType};base64,${f.data}` } })),
    { type: 'text', text: x.content }] : x.content);
  const body = { model: m.model, max_tokens: maxTokens, ...(json && { response_format: { type: 'json_object' } }),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages.map((x) => ({ role: x.role, content: content(x) }))] };
  const { json: data, ms } = await post(url, { Authorization: `Bearer ${key}` }, body, { log });
  const c = data.choices?.[0];
  if (!c?.message?.content) throw new Error(`no text from ${m.model} (finish ${c?.finish_reason})`);
  const u = data.usage || {};
  return { text: c.message.content, finish: c.finish_reason, usage: { input: u.prompt_tokens, output: u.completion_tokens, thinking: u.completion_tokens_details?.reasoning_tokens || 0 }, ms };
}

/** The first JSON object in a model's answer (tolerates ```json fences and text around it). */
export function parseJsonAnswer(text) {
  const s = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  try { return JSON.parse(s); } catch {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('the answer is not JSON');
}
