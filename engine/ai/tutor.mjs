// Side-by-side lesson tutor: cached question record, inline board-mark tag stream, server-side <calc>, and session IO.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evalExpr, exprNames } from '../plan/components.mjs';
import { derivedEntries, knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { STYLES } from '../plan/schema.mjs';
import { spokenText } from '../plan/validate.mjs';
import { createLruCache, writeAtomic } from '../shared/fs.mjs';
import { formatOptions } from '../shared/text.mjs';

const TAGS = {
  circle: ['target'], underline: ['target'], box: ['target'], highlight: ['target'], arrow: ['from', 'to'],
  tick: ['at'], cross: ['at'], note: ['at'], clear: [], calc: ['expr'], offer: ['kind'], seek: ['board'], verdict: ['status'],
};
const OFFERS = ['edit', 'detour', 'slower', 'example', 'quiz'];
const VERDICTS = ['right', 'partial', 'wrong'];
const WITH_BODY = new Set(['note', 'offer']);
const MARK_TAGS = new Set(['circle', 'underline', 'box', 'highlight', 'arrow', 'tick', 'cross', 'note']);
const COORD_RE = /^\d{1,4}\s*,\s*\d{1,4}$/;
const INK_RE = /^ink:\d+$/;
const MARK_TAG_RE = /<(note|offer)((?:\s+[a-z]+\s*=\s*"[^"]*")*)\s*>([\s\S]*?)<\/\1>|<(circle|underline|box|highlight|arrow|tick|cross|clear|seek|verdict)((?:\s+[a-z]+\s*=\s*"[^"]*")*)\s*\/?>/g;
const GUIDED_PROMPTS = {
  1: 'MODE: GUIDED STEP 1/3 — Give one short orienting nudge and point at a relevant board element (with a board mark if helpful). Do not name the full formula yet and do not give the final answer.',
  2: 'MODE: GUIDED STEP 2/3 — Name the rule, formula, or next intermediate step clearly, still withholding the final answer. Ask one bite-sized next-step question.',
  3: 'MODE: GUIDED STEP 3/3 — The student has already tried twice; walk through the full step clearly and plainly, still concise and reusing the board.',
};
export const SCREEN_UNCHANGED_STUB = 'SCREEN: unchanged (same board, pause time, and ink as earlier turn)';

export const TUTOR_SYSTEM = `You are the tutor beside a narrated board lesson (1920×1080). You see the lesson (THE LESSON) and current board state (SCREEN: visible ids/positions, current narration, student Pencil ink ink:1, ink:2...). You also receive a crop/photo when checking work or explaining circled regions.

Rules:
- Brief: 2–5 short plain sentences unless asked for more. Start with the answer itself: no praise or preamble ("Good question"). One idea at a time, reusing the lesson's words, colours and symbols (picture → words → symbol).
- "I didn't understand here": explain the current point another way (simpler words, smaller step, everyday picture); do not repeat narration.
- Point at the board with 1–4 inline tags placed right before the words describing them (target = id from SCREEN):
  <circle target="id"/> <underline target="id"/> <box target="id"/> <highlight target="id"/>
  <arrow from="id|x,y" to="id|x,y"/> <tick at="id|ink:N"/> <cross at="id|ink:N"/> <clear/>
  <note at="id|x,y">≤5 words or 1 short equation, plain text with ² ³ ⁻ Δ, no $, on empty space</note>
  <seek board="N"/> (jump button to board N in THE LESSON)
- NUMBERS: every number must be a FACT, question value, or visible board number. Compute anything else with <calc expr="..." unit="..."/> over fact names and numbers (add vars="T=300; V=2.5" for what-if overrides; angles in degrees as cos(60°)). Never calculate mentally.
- CHECK MY WORK:
  - Board ink: mark steps with <tick at="ink:N"/> or <cross at="ink:N"/>; give one sentence per error plus a hint.
  - Handwritten photo: check line by line against solution/FACTS using ✓ / ✗, pinpoint first error with a hint, include <seek board="N"/>, and end with <verdict status="right|partial|wrong" mistake="3–8 word slip"/> (omit mistake if right). Say if unreadable.
- Live board edits & offers (at most once at end when modifying the lesson or practising fits — ALWAYS include when the student asks to edit/rewrite/simplify/visualize a board, add an example, slow down, or practise):
  <offer kind="edit|slower|detour|example|quiz" request="concise exact instruction for the board writer">short button label</offer>
  (edit = replace current board in place; slower = break current board into gentler steps; detour = add clarifying board after; example = add a fresh worked example board; quiz = instant verified practice questions.)
- If a turn starts with learner history ("STUDENT: ..."), adapt silently without mentioning it.
- Format: plain text, **bold**, short lists, $...$ TeX. No HTML, headings, or code blocks.`;

const fmtNum = (v) => (typeof v === 'number' ? +v.toPrecision(10) : JSON.stringify(v));
const plainText = (s) => String(s || '').replace(/\{[a-z]*#?[\w-]*\|([^}]*)\}/g, '$1').replace(/\^\^|\*\*/g, '').replace(/\s+/g, ' ').trim();

function summarizeBoard(b) {
  const boxes = [], rest = [];
  for (const beat of b.beats || []) {
    for (const blk of beat.show || []) {
      if (blk.type === 'box') { const m = [blk.title ? `${plainText(blk.title)}:` : '', plainText(blk.text)].filter(Boolean).join(' '); if (m) boxes.push(m); }
      else if (blk.type === 'text' && blk.text) rest.push(plainText(blk.text));
      else if (blk.type === 'math' && blk.tex) rest.push(plainText(blk.tex));
      else if (blk.type === 'list' && blk.items?.length) rest.push(blk.items.slice(0, 3).map(plainText).join('; '));
      else if (blk.type === 'figure' && blk.items?.length) { const f = blk.items.map((it) => plainText(it.title || it.caption || it.type)).filter(Boolean).join(', '); if (f) rest.push(f); }
      else if (blk.title || blk.caption) rest.push(plainText(blk.title || blk.caption));
    }
  }
  let line = (boxes.length ? boxes : rest).join(' | ');
  if (!line && b.beats?.length) line = plainText(spokenText(b.beats[0].say || ''));
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

const recordCache = new WeakMap();
export function questionRecord({ plan, solved, verified }) {
  if (plan && typeof plan === 'object') {
    const hit = recordCache.get(plan);
    if (hit && hit.solved === solved && hit.verified === verified) return hit.record;
  }
  const q = plan.source || {}, { values } = knownValues(plan);
  const facts = Object.entries(plan.facts || {}).map(([k, f]) => `  ${k} = ${fmtNum(f.value)}${f.unit ? ` ${f.unit}` : ''}${f.means ? `   (${f.means})` : ''}`);
  const derived = derivedEntries(plan).map((d) => {
    const v = values.find((x) => x.name === d.name);
    return `  ${d.name} = ${d.expr}${v ? ` = ${fmtNum(v.value)}` : ''}${d.unit ? ` ${d.unit}` : ''}`;
  });
  const boards = plan.boards.map((b, i) => { const s = summarizeBoard(b); return `Board ${i + 1} · ${b.role} · "${b.title}"${s ? ` — ${s}` : ''}`; });
  const record = [
    `QUESTION ${plan.label || ''}`.trim(), q.text || '',
    q.options?.length ? `Options: ${formatOptions(q.options)}` : '(open question)',
    q.constants ? `Data given: ${q.constants}` : '',
    `VERIFIED ANSWER (computed by code): ${verified?.option ? `option ${verified.option}` : ''}${plan.answer?.text ? ` · ${plan.answer.text}` : ''}`,
    solved ? `HOW IT IS SOLVED\n  asked: ${solved.asked}\n  big idea: ${solved.big_idea}\n  steps: ${(solved.steps || []).map((s, i) => `${i + 1}. ${s}`).join('  ')}\n  trap: ${solved.trap}` : '',
    `FACTS (computed by code; the numbers you may use)\n${facts.join('\n')}`,
    derived.length ? `DERIVED (computed from the facts)\n${derived.join('\n')}` : '',
    `KEY SENTENCE: ${plan.key_sentence || ''}`,
    `THE LESSON (${STYLES[plan.style]?.name || plan.style}, ${plan.boards.length} boards — board index)\n${boards.join('\n')}`,
  ].filter(Boolean).join('\n\n');
  if (plan && typeof plan === 'object') recordCache.set(plan, { solved, verified, record });
  return record;
}

export function calcScope(plan) {
  const scope = {};
  for (const v of knownValues(plan).values) if (v.name !== 'question') scope[v.name] = v.value;
  return scope;
}

export function formatValue(v, digits = 4) {
  if (!Number.isFinite(v)) return '?';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) { const [m, e] = v.toExponential(digits - 1).split('e'); return `${+m} × 10^${Number(e)}`; }
  return String(+v.toPrecision(digits));
}

const parseAttrs = (s) => Object.fromEntries([...s.matchAll(/([a-z]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));

export function tagStream() {
  let buf = '';
  const take = (final) => {
    const out = [];
    for (;;) {
      const lt = buf.indexOf('<');
      if (lt < 0) {
        const m = final ? null : /[\d.,]*\d[\d.,]*$|[\d.]$/.exec(buf), cut = m ? m.index : buf.length;
        if (cut > 0) { out.push({ type: 'text', text: buf.slice(0, cut) }); buf = buf.slice(cut); }
        return out;
      }
      if (lt > 0) { out.push({ type: 'text', text: buf.slice(0, lt) }); buf = buf.slice(lt); continue; }
      const open = /^<([a-z]+)((?:\s+[a-z]+\s*=\s*"[^"]*")*)\s*(\/?)>/.exec(buf);
      if (!open) {
        if (!final && (/^<[a-z]*(?:\s+[a-z]*\s*=?\s*"?[^"<>]*"?)*\s*\/?$/.test(buf) || /^<\/[a-z]*$/.test(buf)) && buf.length < 300) return out;
        const closing = /^<\/[a-z]+>/.exec(buf);
        if (closing) { buf = buf.slice(closing[0].length); continue; }
        out.push({ type: 'text', text: '<' }); buf = buf.slice(1); continue;
      }
      const [all, name, attrStr, selfClose] = open;
      if (!TAGS[name]) { buf = buf.slice(all.length); continue; }
      if (selfClose || !WITH_BODY.has(name)) { out.push({ type: 'tag', name, attrs: parseAttrs(attrStr), body: '' }); buf = buf.slice(all.length); continue; }
      const end = buf.indexOf(`</${name}>`, all.length);
      if (end < 0) {
        if (!final && buf.length < 600) return out;
        out.push({ type: 'tag', name, attrs: parseAttrs(attrStr), body: buf.slice(all.length).replace(/<[^>]*>?/g, '').trim() });
        buf = ''; continue;
      }
      out.push({ type: 'tag', name, attrs: parseAttrs(attrStr), body: buf.slice(all.length, end).replace(/<[^>]*>/g, '').trim() });
      buf = buf.slice(end + name.length + 3);
    }
  };
  return { push(d) { buf += d; return take(false); }, end() { return take(true); } };
}

function parseCalcVars(raw) {
  const s = String(raw).trim();
  if (!s) return {}; // vars="": no overrides
  const parts = s.split(/[;,]/).map((p) => p.trim());
  if (parts.length > 1 && parts.at(-1) === '') parts.pop();
  if (!parts.length || parts.some((p) => !p)) throw new Error('invalid vars');
  const overrides = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 1 || part.indexOf('=', eq + 1) >= 0) throw new Error(`invalid var "${part}"`);
    const name = part.slice(0, eq).trim(), valStr = part.slice(eq + 1).trim(), num = Number(valStr);
    if (!/^[A-Za-z_]\w*$/.test(name) || !valStr || !Number.isFinite(num)) throw new Error(`invalid var "${part}"`);
    overrides[name] = num;
  }
  return overrides;
}

// A number written by hand is still computed when one arithmetic step on known values (or a small factor) gives it:
// "2 × 1.008 = 2.016", then "16.00 + 2.016 = 18.016". Each one found joins the known values, so a chain of written
// steps checks out step by step. Numbers with fewer than two significant figures are left to matchNumber.
function relevantValues(values, cap = 24) {
  const seen = new Set(), out = [];
  const push = (v) => {
    if (out.length >= cap || !Number.isFinite(v) || v === 0 || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  // Keep recent worked/calc results and facts ahead of noisy screen coordinates and timestamps.
  for (let i = values.length - 1; i >= 0 && out.length < cap; i--) {
    if (values[i].name === 'worked' || values[i].name === 'calc') push(values[i].value);
  }
  for (let i = values.length - 1; i >= 0 && out.length < cap; i--) {
    const n = values[i].name;
    if (n !== 'worked' && n !== 'calc' && n !== 'screen') push(values[i].value);
  }
  for (const k of [2, 3, 4, 10, 100, 1000]) push(k);
  for (let i = values.length - 1; i >= 0 && out.length < cap; i--) {
    if (values[i].name === 'screen') push(values[i].value);
  }
  return out;
}

function oneStep(t, values, failCache) {
  const n = Number(t), sigDigits = t.replace(/^-?0*\.?0*/, '').replace('.', '').length, digits = t.includes('.') ? t.split('.')[1].length : 0;
  if (!Number.isFinite(n) || sigDigits < 2) return false;
  if (failCache?.has(t)) return false;
  const tol = 0.5 * 10 ** -digits * 1.0001, xs = relevantValues(values, 24);
  for (const a of xs) for (const b of xs) for (const r of [a + b, a - b, a * b, a / b]) {
    if (Math.abs(Math.abs(r) - Math.abs(n)) <= tol) {
      values.push({ name: 'worked', value: n });
      failCache?.clear();
      return true;
    }
  }
  failCache?.add(t);
  return false;
}

export function parseValidTargets(screen) {
  const ids = new Set();
  for (const line of String(screen || '').split('\n')) {
    const m = /^\s*- (\S+) \[/.exec(line);
    if (m) ids.add(m[1]);
  }
  return ids;
}

const isValidTarget = (ref, validTargets) => {
  const r = String(ref || '').trim();
  return Boolean(r) && (validTargets.has(r) || INK_RE.test(r) || COORD_RE.test(r));
};

// Angles: "cos(60°)" is in degrees, and so is trig of a whole number of degrees ("cos(60)"), which no tutor means in
// radians; any other argument is radians.
const degrees = (expr) => expr.replace(/(\d+(?:\.\d+)?)\s*°/g, '($1*pi/180)')
  .replace(/\b(sin|cos|tan)\(\s*(\d+)\s*\)/g, (m, fn, n) => (Number(n) % 5 === 0 && n >= 5 && n <= 360 ? `${fn}(${n}*pi/180)` : m));

export function vetEvents(events, { scope, values, boardCount = 0, validTargets = null, failCache = new Set() }) {
  const out = [];
  for (const e of events) {
    if (e.type === 'text') {
      let at = 0;
      for (const m of e.text.matchAll(/\d+(?:[.,]\d+)*/g)) {
        if (!numbersIn(m[0]).some((t) => !matchNumber(t, values).ok && !oneStep(t, values, failCache))) continue;
        if (m.index > at) out.push({ type: 'text', text: e.text.slice(at, m.index) });
        out.push({ type: 'text', text: m[0], flag: 'unverified' });
        at = m.index + m[0].length;
      }
      if (at < e.text.length) out.push({ type: 'text', text: e.text.slice(at) });
      continue;
    }
    const { name, attrs, body } = e;
    if (name === 'calc') {
      const expr = degrees(attrs.expr || '');
      let text, flag = 'computed';
      try {
        const localScope = attrs.vars !== undefined ? { ...scope, ...parseCalcVars(attrs.vars) } : scope;
        if (exprNames(expr).some((n) => !(n in localScope))) throw new Error('unknown var');
        const v = evalExpr(expr, localScope);
        if (!Number.isFinite(v)) throw new Error('non-finite');
        text = formatValue(v, Number(attrs.digits) || 4) + (attrs.unit ? ` ${attrs.unit}` : '');
        values.push({ name: 'calc', value: v });
        failCache?.clear();
      } catch (err) {
        // Not computable (a name that is not a fact): the expression is shown as written, never a "?" or a guess.
        out.push({ type: 'dropped', name: 'calc', body: expr, why: err.message });
        out.push({ type: 'text', text: expr.replace(/\*/g, '·') });
        continue;
      }
      out.push({ type: 'text', text, flag, expr });
      continue;
    }
    if (!TAGS[name] || TAGS[name].some((k) => !attrs[k])) continue;
    if (MARK_TAGS.has(name) && validTargets && TAGS[name].some((k) => !isValidTarget(attrs[k], validTargets))) {
      out.push({ type: 'dropped', name, body: body || TAGS[name].map((k) => attrs[k]).join('->'), why: 'unknown target' });
      continue;
    }
    if (name === 'offer' && !OFFERS.includes(attrs.kind)) continue;
    if (name === 'seek') {
      const n = Number(attrs.board);
      if (Number.isInteger(n) && n >= 1 && (!boardCount || n <= boardCount)) out.push({ type: 'tag', name, attrs: { board: String(n) }, body: '' });
      continue;
    }
    if (name === 'verdict') {
      if (VERDICTS.includes(attrs.status)) out.push({ type: 'tag', name, attrs: { status: attrs.status, ...(attrs.mistake && { mistake: String(attrs.mistake).slice(0, 120) }) }, body: '' });
      continue;
    }
    if (name === 'note' && (!body || body.length > 60 || numbersIn(body).some((t) => !matchNumber(t, values).ok && !oneStep(t, values, failCache)))) {
      out.push({ type: 'dropped', name, body, why: body.length > 60 ? 'too long' : 'a number that is not computed' });
      continue;
    }
    out.push({ type: 'tag', name, attrs: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, v.slice(0, k === 'request' ? 300 : 80)])), body: body.slice(0, 200) });
  }
  return out;
}

export function turnValues(plan, screen = '', message = '') {
  const { values } = knownValues(plan);
  for (const t of [...numbersIn(screen), ...numbersIn(message)]) values.push({ name: 'screen', value: Number(t) });
  return values;
}

export async function loadSessionAsync(dir, qid) {
  try { return JSON.parse(await readFile(join(dir, 'tutor', `${qid}.json`), 'utf8')); }
  catch (err) { if (err?.code === 'ENOENT') return { qid, turns: [] }; throw err; }
}

export async function saveSessionAsync(dir, session) {
  const tutorDir = join(dir, 'tutor');
  await mkdir(tutorDir, { recursive: true });
  await writeAtomic(join(tutorDir, `${session.qid}.json`), JSON.stringify(session, null, 1));
}

export const tutorEffort = ({ intent, image }) => (intent === 'check' || (image && intent !== 'circle') ? 'low' : 'none');

const PLAYBACK_RE = /,\s*at\s+\d+(?::\d+)+\s+of\s+\d+(?::\d+)+,\s*(?:playing|paused)\b/i;
const BUILDING_HEADER_RE = /\+\s*\(more being written\)/gi;
const BUILDING_LINE_RE = /^\s*(?:building|still building|more boards? being written)\b.*$/i;

export function splitScreenVolatility(screen) {
  const raw = String(screen || '');
  let note = '';
  const lines = raw.split('\n').map((line, i) => {
    if (i === 0 && line.startsWith('SCREEN:')) {
      const m = PLAYBACK_RE.exec(line);
      if (m) note = m[0].replace(/^,\s*/, '').trim();
      return line.replace(PLAYBACK_RE, '').replace(BUILDING_HEADER_RE, '').replace(/\s+/g, ' ').trim();
    }
    return line;
  }).filter((line, i) => i === 0 || !BUILDING_LINE_RE.test(line));
  return { stable: lines.join('\n').trim(), note };
}

export const hashScreen = (screen) => createHash('sha1').update(splitScreenVolatility(screen).stable).digest('hex').slice(0, 12);

const shortClip = (s, max) => {
  const c = String(s || '').replace(/\s+/g, ' ').trim();
  return c.length > max ? `${c.slice(0, max - 3)}...` : c;
};

export function cleanAssistantHistory(text) {
  const marks = [];
  const prose = String(text || '').replace(MARK_TAG_RE, (_, bodyName, bodyAttrs, bodyText, selfName, selfAttrs) => {
    const name = bodyName || selfName;
    const attrs = parseAttrs(bodyAttrs || selfAttrs || '');
    if (marks.length < 6) {
      if ((name === 'circle' || name === 'underline' || name === 'box' || name === 'highlight') && attrs.target) marks.push(`${name} ${attrs.target}`);
      else if (name === 'arrow' && attrs.from && attrs.to) marks.push(`arrow ${attrs.from}->${attrs.to}`);
      else if ((name === 'tick' || name === 'cross') && attrs.at) marks.push(`${name} ${attrs.at}`);
      else if (name === 'note' && bodyText?.trim()) marks.push(`note "${shortClip(bodyText, 24)}"`);
      else if (name === 'offer' && attrs.kind) marks.push(`offered ${attrs.kind}`);
      else if (name === 'seek' && attrs.board) marks.push(`seek board ${attrs.board}`);
      else if (name === 'verdict' && attrs.status) marks.push(`verdict ${attrs.status}${attrs.mistake ? ` (${shortClip(attrs.mistake, 28)})` : ''}`);
    }
    return '';
  }).replace(/\s+/g, ' ').trim();
  const summary = marks.length ? `[marked: ${marks.join(', ')}]` : '';
  return [prose, summary].filter(Boolean).join(' ');
}

const boardKey = (where) => {
  const m = /^(board\s+\d+)/i.exec(String(where || '').trim());
  return m ? m[1].toLowerCase() : String(where || '').trim();
};

export function guidedHintStep(turns = [], where = '', mode = 'guided') {
  if (mode !== 'guided') return 0;
  const here = boardKey(where);
  let count = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t.role !== 'user') continue;
    if (t.mode !== 'guided' || boardKey(t.where) !== here) break;
    count++;
    if (count >= 2) break;
  }
  return count + 1;
}

export function quizDigest(quizzes = [], maxItems = 3, maxChars = 460) {
  const answered = [];
  for (const round of quizzes || []) {
    for (const q of round.questions || []) {
      if (q?.result && typeof q.result.correct === 'boolean') answered.push(q);
    }
  }
  if (!answered.length) return '';
  const lines = [];
  for (const q of answered.slice(-maxItems)) {
    const stem = shortClip(q.text, 80);
    const bits = [];
    if (!q.result.correct && q.lastReply) bits.push(`replied "${shortClip(q.lastReply, 24)}"`);
    if (!q.result.correct && q.mistake) bits.push(shortClip(q.mistake, 48));
    else if (!q.result.correct && q.result.why) bits.push(shortClip(q.result.why, 24));
    else if (q.result.correct && q.hintsUsed) bits.push(`${q.hintsUsed} hint${q.hintsUsed === 1 ? '' : 's'}`);
    lines.push(`- "${stem}" -> ${q.result.correct ? 'right' : 'wrong'}${bits.length ? ` (${bits.join(', ')})` : ''}`);
  }
  const out = `RECENT QUIZ:\n${lines.join('\n')}`;
  return out.length > maxChars ? `${out.slice(0, maxChars - 3)}...` : out;
}

function historyWindow(turns, keep, chunk) {
  const step = Math.max(2, chunk - (chunk % 2));
  const drop = turns.length > keep ? Math.ceil((turns.length - keep) / step) * step : 0;
  let firstIdx = drop;
  while (firstIdx < turns.length && turns[firstIdx].role !== 'user') firstIdx++;
  return { slice: turns.slice(firstIdx), firstIdx };
}

export function canReuseScreen({ turns = [], screen = '', screenHash = null, lastScreenHash = null, lastScreenTurnIdx = -1, keep = 12, chunk = 6 }) {
  if (!screen) return false;
  const targetHash = screenHash || hashScreen(screen);
  const { slice, firstIdx } = historyWindow(turns, keep, chunk);
  for (const t of slice) {
    if (t.role !== 'user' || !t.screen) continue;
    if ((t.screenHash || hashScreen(t.screen)) === targetHash) return true;
  }
  if (lastScreenHash && lastScreenTurnIdx >= firstIdx && lastScreenTurnIdx < turns.length && turns[lastScreenTurnIdx]?.screen) {
    return targetHash === lastScreenHash;
  }
  return false;
}

export function effectiveLearnerSent({ turns = [], learnerAnchor = '', learnerSent, learnerSentTurnIdx = -1, keep = 12, chunk = 6 }) {
  const sent = learnerSent !== undefined ? learnerSent : learnerAnchor;
  const { firstIdx } = historyWindow(turns, keep, chunk);
  return learnerSentTurnIdx >= 0 && learnerSentTurnIdx < firstIdx ? learnerAnchor : sent;
}

// Prefix-cache-friendly history window: replays exact prior modelContent verbatim; drops oldest turns in fixed chunks.
export function tutorMessages({
  record, turns = [], screen = '', message = '', intent = null, image = null, imageMime = 'image/jpeg',
  source = null, learner = '', learnerAnchor, learnerSent, learnerSentTurnIdx = -1, keep = 12, chunk = 6, mode = 'direct', hintStep = 0, quiz = '',
  screenHash = null, lastScreenHash = null, lastScreenTurnIdx = -1,
}) {
  const { slice } = historyWindow(turns, keep, chunk);
  const history = slice.map((t) => {
    if (t.role !== 'user') return { role: 'assistant', content: typeof t.modelContent === 'string' ? t.modelContent : (cleanAssistantHistory(t.text) || 'Done.') };
    if (typeof t.modelContent === 'string') return { role: 'user', content: t.modelContent };
    const label = [t.where, t.about].filter(Boolean).join(' · ');
    const body = label ? `[${label}] ${t.text}` : t.text;
    return { role: 'user', content: t.screen ? `${t.screen}\n\n${body}` : body };
  });
  const anchor = learnerAnchor !== undefined ? learnerAnchor : learner;
  const prefix = [
    { role: 'user', content: record },
    { role: 'assistant', content: 'Ready.' },
    ...(anchor ? [{ role: 'user', content: `ABOUT THE STUDENT (from earlier sessions): ${anchor}` }, { role: 'assistant', content: 'Noted.' }] : []),
  ];
  const ask = {
    lost: "I didn't understand here. Explain the point being made right now in another way.", circle: 'About what I circled:',
    check: source === 'photo'
      ? 'Check my handwritten work in the attached photo line by line against the verified solution and facts. Confirm correct steps, pinpoint the first mistake with a concise hint, include <seek board="N"/> for the matching lesson board, and end with <verdict status="right|partial|wrong" mistake="..."/>.'
      : 'Check my work: look at what I wrote on the board and mark it.',
  }[intent];
  const stepNum = Math.min(3, Math.max(1, hintStep || 1));
  const guided = mode === 'guided' ? GUIDED_PROMPTS[stepNum] : '';
  const effectiveSent = effectiveLearnerSent({ turns, learnerAnchor: anchor, learnerSent, learnerSentTurnIdx, keep, chunk });
  const learnerDelta = learner && learner !== effectiveSent
    ? (anchor ? `UPDATED STUDENT PROFILE: ${learner}` : `STUDENT PROFILE: ${learner}`)
    : '';
  const reused = canReuseScreen({ turns, screen, screenHash, lastScreenHash, lastScreenTurnIdx, keep, chunk });
  const { stable, note: playbackNote } = splitScreenVolatility(screen);
  const targetHash = screen ? (screenHash || hashScreen(screen)) : null;
  const prevScreen = lastScreenHash || (() => {
    const prev = slice.findLast((t) => t.role === 'user' && t.screen);
    return prev ? (prev.screenHash || hashScreen(prev.screen)) : null;
  })();
  const returnedBoard = reused && targetHash && prevScreen && targetHash !== prevScreen
    ? stable.split('\n')[0].replace(/^SCREEN:\s*/i, '').trim()
    : '';
  const stubNote = [returnedBoard, playbackNote].filter(Boolean).join(', ');
  const screenBlock = reused ? `${SCREEN_UNCHANGED_STUB}${stubNote ? ` (${stubNote})` : ''}` : screen;
  const header = [guided, learnerDelta, quiz].filter(Boolean);
  const content = `${header.length ? `${header.join('\n\n')}\n\n` : ''}${screenBlock}\n\nSTUDENT: ${[ask, message].filter(Boolean).join(' ')}`;
  return [
    ...prefix,
    ...history,
    { role: 'user', content, ...(image && { files: [{ mimeType: imageMime, data: image, path: source === 'photo' ? 'student-work.jpg' : 'board.jpg' }] }) },
  ];
}

const jsonFileCache = createLruCache(128);
function readJsonCached(file) {
  const st = statSync(file);
  return jsonFileCache.getOrSet(`${file}:${st.mtimeMs}:${st.size}`, () => JSON.parse(readFileSync(file, 'utf8')));
}

export function lessonContextFiles({ planFiles, solvedDir, qid }) {
  const planFile = planFiles.find((f) => existsSync(f));
  if (!planFile) return null;
  const plan = readJsonCached(planFile);
  let solved = null, verified = null;
  if (solvedDir && existsSync(solvedDir)) {
    const f = readdirSync(solvedDir).find((n) => n.startsWith(`${qid}-`) && n.endsWith('.json'));
    if (f) ({ solved, verified } = readJsonCached(join(solvedDir, f)));
  }
  return { plan, solved, verified: verified || (plan.answer?.option ? { option: plan.answer.option } : null) };
}
