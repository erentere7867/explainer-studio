// The tutor: one conversation per question, beside the lesson. Each turn is sent as
//   1. TUTOR_SYSTEM: fixed instructions, the same for every student and question (cached by the API),
//   2. the question record: the question, the verified answer, the solver's analysis, the computed facts and the
//      lesson's narration board by board; the same on every turn of this lesson (cached after the first turn),
//   3. the conversation so far (short: each student turn keeps one line about where they were, not the screen),
//   4. the turn itself: what earlier sessions showed about the student (the learner profile, app/learner.mjs: it
//      changes as they learn, so it rides on the turn, not on the cached record), what is on the screen now (as text:
//      ids, places and contents of what is visible, the sentence being said, the student's ink as shapes and boxes),
//      a picture only when the turn needs one (a small crop of the board with the ink: check my work, or what the
//      student circled), and the student's message.
// The reply streams back as text with inline action tags (<circle target="..."/>, <note at="...">...</note>, ...)
// that the app draws on the board as the words arrive. Numbers keep the lessons' guarantee: a number in the reply
// must be a computed fact, a number from the question or on the screen, or a <calc expr="..."/> the server computes
// from the facts; any other number is marked as not verified, and a note with one is not drawn.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evalExpr, exprNames } from '../plan/components.mjs';
import { derivedEntries, knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { STYLES } from '../plan/schema.mjs';
import { spokenText } from '../plan/validate.mjs';
import { createLruCache, writeAtomic } from '../shared/fs.mjs';

/** The tags a reply may contain, with the attributes each needs. */
const TAGS = {
  circle: ['target'], underline: ['target'], box: ['target'], highlight: ['target'], arrow: ['from', 'to'],
  tick: ['at'], cross: ['at'], note: ['at'], clear: [], calc: ['expr'], offer: ['kind'],
  seek: ['board'], verdict: ['status'],
};
/** What an offer can lead to: new boards after this one, this board more slowly, or practice questions. */
const OFFERS = ['detour', 'slower', 'quiz'];
const VERDICTS = ['right', 'partial', 'wrong'];
const WITH_BODY = new Set(['note', 'offer']);

export const TUTOR_SYSTEM = `You are the tutor beside a narrated lesson that builds itself on a board (1920×1080). The student is
watching it on an iPad and can ask you anything at any moment. You see the whole lesson (THE LESSON) and, with every
message, exactly what is on the board now (SCREEN): the ids, places and contents of what is visible, the sentence
being said, and what the student wrote on the board with the Pencil (ink:1, ink:2, ... as shapes and boxes). When
the student circles something or asks you to check their work, you also get a picture of that part of the board.

How to answer
- Be brief: 2–5 short sentences unless the student asks for more. One idea at a time, in plain words. Use the
  lesson's own words, colours and symbols; introduce a symbol only after the idea (picture → words → symbol).
- "I didn't understand here" means: explain the current point (the sentence being said, the board in view) another
  way: simpler words, a smaller step, an everyday picture or comparison. Do not repeat the narration.
- Point at the board while you talk. Put a mark right before the words about the thing it marks, 1–4 marks per
  answer. Marks (self-closing, target = an id from SCREEN; anything else is ignored):
    <circle target="id"/>  <underline target="id"/>  <box target="id"/>  <highlight target="id"/>
    <arrow from="id" to="id"/>   (from/to may also be "x,y" board coordinates)
    <tick at="id or ink:N"/>  <cross at="id or ink:N"/>
    <note at="id or x,y">ΔV = 0.0197 m³</note>   (a short label written on the board: at most 5 words or one short
      equation, plain text with ² ³ ⁻ Δ, no $)
    <clear/>   (removes your earlier marks)
    <seek board="N"/>   (button jumping straight to board N in THE LESSON board index, e.g. where a step is explained)
  Write notes on empty parts of the board (SCREEN lists where things are), never over the student's ink.
- NUMBERS: every number you write (in words or in a note) must be a FACT, a number from the question, or a number on
  the board. For anything else write <calc expr="..." unit="..."/> with an expression over fact names
  (+ - * / ^ ( ), numbers allowed), e.g. <calc expr="q_bomb - q_cyl" unit="kJ"/>; the app computes and shows the
  value. Never work a number out in your head.
  For "what if" questions with changed values, add vars="name=value; ...": <calc expr="n*R*T/V" vars="T=300; V=2.5" unit="atm"/>.
- CHECK MY WORK:
  - On board ink: mark steps with <tick at="ink:N"/> or <cross at="ink:N"/>; give one sentence per error plus a hint, not the full solution unless asked.
  - On an uploaded photo of handwritten paper work: check every line step by step against the verified solution and FACTS; mark steps in text with ✓ / ✗; pinpoint the first line where anything goes wrong with one clear sentence and a hint; include <seek board="N"/> for the matching lesson board; and end with <verdict status="right|partial|wrong" mistake="3–8 word slip"/> (omit mistake when status="right"). If handwriting is unreadable, say so.
- When something bigger would help, offer it at the end, once: a board that shows this another way, this board
  again more slowly, or practice questions:
    <offer kind="detour">Want me to add a board that shows this with a picture?</offer>   (kind: detour, slower or quiz)
  It becomes a button; it happens only if the student taps it.
- A turn may start with what earlier lessons and quizzes showed ("STUDENT: secure: … Shaky: … New: …"): build on what
  is secure, take smaller steps and check understanding on what is shaky or new. Never mention that you were told.
- Format: plain text with **bold** and short lists; maths in $...$ (TeX). No HTML, no headings, no code blocks.`;

const fmtNum = (v) => (typeof v === 'number' ? +v.toPrecision(10) : JSON.stringify(v));
const plainText = (s) => String(s || '').replace(/\{[a-z]*#?[\w-]*\|([^}]*)\}/g, '$1').replace(/\^\^|\*\*/g, '').replace(/\s+/g, ' ').trim();

function summarizeBoard(b) {
  const boxes = [], rest = [];
  for (const beat of b.beats || []) {
    for (const blk of beat.show || []) {
      if (blk.type === 'box') {
        const msg = [blk.title ? `${plainText(blk.title)}:` : '', plainText(blk.text)].filter(Boolean).join(' ');
        if (msg) boxes.push(msg);
      } else if (blk.type === 'text' && blk.text) {
        rest.push(plainText(blk.text));
      } else if (blk.type === 'math' && blk.tex) {
        rest.push(plainText(blk.tex));
      } else if (blk.type === 'list' && blk.items?.length) {
        rest.push(blk.items.slice(0, 3).map(plainText).join('; '));
      } else if (blk.type === 'figure' && blk.items?.length) {
        const fig = blk.items.map((it) => plainText(it.title || it.caption || it.type)).filter(Boolean).join(', ');
        if (fig) rest.push(fig);
      } else if (blk.title || blk.caption) {
        rest.push(plainText(blk.title || blk.caption));
      }
    }
  }
  const parts = boxes.length ? boxes : rest;
  let line = parts.join(' | ');
  if (!line && b.beats?.length) line = plainText(spokenText(b.beats[0].say || ''));
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/**
 * The question record: everything about this question and lesson that stays the same across turns, so it is sent
 * identically every time (the API's cache serves it after the first turn).
 */
export function questionRecord({ plan, solved, verified }) {
  const q = plan.source || {};
  const facts = Object.entries(plan.facts || {}).map(([k, f]) => `  ${k} = ${fmtNum(f.value)}${f.unit ? ` ${f.unit}` : ''}${f.means ? `   (${f.means})` : ''}`);
  const { values } = knownValues(plan);
  const derived = derivedEntries(plan).map((d) => {
    const v = values.find((x) => x.name === d.name);
    return `  ${d.name} = ${d.expr}${v ? ` = ${fmtNum(v.value)}` : ''}${d.unit ? ` ${d.unit}` : ''}`;
  });
  const boards = plan.boards.map((b, i) => {
    const summary = summarizeBoard(b);
    return `Board ${i + 1} · ${b.role} · "${b.title}"${summary ? ` — ${summary}` : ''}`;
  });
  return [
    `QUESTION ${plan.label || ''}`.trim(), q.text || '',
    q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question)',
    q.constants ? `Data given: ${q.constants}` : '',
    `VERIFIED ANSWER (computed by code): ${verified?.option ? `option ${verified.option}` : ''}${plan.answer?.text ? ` · ${plan.answer.text}` : ''}`,
    solved ? `HOW IT IS SOLVED\n  asked: ${solved.asked}\n  big idea: ${solved.big_idea}\n  steps: ${(solved.steps || []).map((s, i) => `${i + 1}. ${s}`).join('  ')}\n  trap: ${solved.trap}` : '',
    `FACTS (computed by code; the numbers you may use)\n${facts.join('\n')}`,
    derived.length ? `DERIVED (computed from the facts)\n${derived.join('\n')}` : '',
    `KEY SENTENCE: ${plan.key_sentence || ''}`,
    `THE LESSON (${STYLES[plan.style]?.name || plan.style}, ${plan.boards.length} boards — board index)\n${boards.join('\n')}`,
  ].filter(Boolean).join('\n\n');
}

/** The scope a <calc> may use: facts and derived values. */
export function calcScope(plan) {
  const scope = {};
  for (const v of knownValues(plan).values) if (v.name !== 'question') scope[v.name] = v.value;
  return scope;
}

/** Formats a computed value at a sensible precision (4 significant figures unless digits says otherwise). */
export function formatValue(v, digits = 4) {
  if (!Number.isFinite(v)) return '?';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) {
    const [m, e] = v.toExponential(digits - 1).split('e');
    return `${+m} × 10^${Number(e)}`;
  }
  return String(+v.toPrecision(digits));
}

function parseAttrs(s) {
  const out = {};
  for (const m of s.matchAll(/([a-z]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/**
 * Turns the streamed reply into events as it arrives: text pieces and complete tags. A tag is only passed on when it
 * is complete and known (unknown or broken tags are dropped, never shown as text); a number is never split across
 * two pieces, so each can be checked whole. push(delta) and end() return arrays of
 * { type: 'text', text } | { type: 'tag', name, attrs, body }.
 */
export function tagStream() {
  let buf = '';
  const take = (final) => {
    const out = [];
    for (;;) {
      const lt = buf.indexOf('<');
      if (lt < 0) {
        // Hold back a trailing number (or a word that may become one) until it is complete.
        const m = final ? null : /[\d.,]*\d[\d.,]*$|[\d.]$/.exec(buf);
        const cut = m ? m.index : buf.length;
        if (cut > 0) { out.push({ type: 'text', text: buf.slice(0, cut) }); buf = buf.slice(cut); }
        return out;
      }
      if (lt > 0) { out.push({ type: 'text', text: buf.slice(0, lt) }); buf = buf.slice(lt); continue; }
      // buf starts with "<"
      const open = /^<([a-z]+)((?:\s+[a-z]+\s*=\s*"[^"]*")*)\s*(\/?)>/.exec(buf);
      if (!open) {
        // Not (yet) a tag: wait for more if it could still become one, else it is plain text ("x < 3").
        if (!final && /^<[a-z]*(?:\s+[a-z]*\s*=?\s*"?[^"<>]*"?)*\s*\/?$/.test(buf) && buf.length < 300) return out;
        const closing = /^<\/[a-z]+>/.exec(buf); // a stray closing tag: dropped
        if (closing) { buf = buf.slice(closing[0].length); continue; }
        out.push({ type: 'text', text: '<' }); buf = buf.slice(1); continue;
      }
      const [all, name, attrStr, selfClose] = open;
      if (!TAGS[name]) { buf = buf.slice(all.length); continue; } // unknown tag: dropped
      if (selfClose || !WITH_BODY.has(name)) {
        out.push({ type: 'tag', name, attrs: parseAttrs(attrStr), body: '' });
        buf = buf.slice(all.length);
        continue;
      }
      const end = buf.indexOf(`</${name}>`, all.length);
      if (end < 0) {
        if (!final && buf.length < 600) return out; // the body is still arriving
        out.push({ type: 'tag', name, attrs: parseAttrs(attrStr), body: buf.slice(all.length).replace(/<[^>]*>?/g, '').trim() });
        buf = '';
        continue;
      }
      out.push({ type: 'tag', name, attrs: parseAttrs(attrStr), body: buf.slice(all.length, end).replace(/<[^>]*>/g, '').trim() });
      buf = buf.slice(end + name.length + 3);
    }
  };
  return { push(d) { buf += d; return take(false); }, end() { return take(true); } };
}

function parseCalcVars(raw) {
  const s = String(raw).trim();
  if (!s) throw new Error('empty vars');
  const parts = s.split(/[;,]/).map((p) => p.trim());
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  if (!parts.length || parts.some((p) => !p)) throw new Error('invalid vars');
  const overrides = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 1 || part.indexOf('=', eq + 1) >= 0) throw new Error(`invalid var "${part}"`);
    const name = part.slice(0, eq).trim();
    const valStr = part.slice(eq + 1).trim();
    if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error(`invalid var name "${name}"`);
    if (!valStr) throw new Error(`missing value for "${name}"`);
    const num = Number(valStr);
    if (!Number.isFinite(num)) throw new Error(`non-finite value for "${name}"`);
    overrides[name] = num;
  }
  return overrides;
}

/**
 * Checks and completes the events of a reply: computes <calc>, checks every number in the text and in notes against
 * the values the turn allows (facts, derived, the question, the screen, the student's own message), and validates
 * tag attributes. Returns the events to send to the app.
 */
export function vetEvents(events, { scope, values, boardCount = 0 }) {
  const out = [];
  for (const e of events) {
    if (e.type === 'text') {
      // Split around numbers so an untraced one can be marked.
      let at = 0;
      for (const m of e.text.matchAll(/\d+(?:[.,]\d+)*/g)) {
        const nums = numbersIn(m[0]);
        const bad = nums.some((t) => !matchNumber(t, values).ok);
        if (!bad) continue;
        if (m.index > at) out.push({ type: 'text', text: e.text.slice(at, m.index) });
        out.push({ type: 'text', text: m[0], flag: 'unverified' });
        at = m.index + m[0].length;
      }
      if (at < e.text.length) out.push({ type: 'text', text: e.text.slice(at) });
      continue;
    }
    const { name, attrs, body } = e;
    if (name === 'calc') {
      const expr = attrs.expr || '';
      let text, flag = 'computed';
      try {
        const localScope = attrs.vars !== undefined ? { ...scope, ...parseCalcVars(attrs.vars) } : scope;
        const unknown = exprNames(expr).filter((n) => !(n in localScope));
        if (unknown.length) throw new Error(`unknown ${unknown.join(', ')}`);
        const v = evalExpr(expr, localScope);
        if (!Number.isFinite(v)) throw new Error('non-finite result');
        text = formatValue(v, Number(attrs.digits) || 4) + (attrs.unit ? ` ${attrs.unit}` : '');
        values.push({ name: 'calc', value: v }); // a later note may show it
      } catch (err) { text = '?'; flag = 'unverified'; }
      out.push({ type: 'text', text, flag, expr });
      continue;
    }
    const need = TAGS[name];
    if (!need || need.some((k) => !attrs[k])) continue; // an unknown tag, or a mark without its target, is dropped
    if (name === 'offer' && !OFFERS.includes(attrs.kind)) continue;
    if (name === 'seek') {
      const n = Number(attrs.board);
      if (!Number.isInteger(n) || n < 1 || (boardCount && n > boardCount)) continue;
      out.push({ type: 'tag', name, attrs: { board: String(n) }, body: '' });
      continue;
    }
    if (name === 'verdict') {
      if (!VERDICTS.includes(attrs.status)) continue;
      out.push({ type: 'tag', name, attrs: { status: attrs.status, ...(attrs.mistake && { mistake: String(attrs.mistake).slice(0, 120) }) }, body: '' });
      continue;
    }
    if (name === 'note') {
      const nums = numbersIn(body);
      if (!body || body.length > 60 || nums.some((t) => !matchNumber(t, values).ok)) { out.push({ type: 'dropped', name, body, why: body.length > 60 ? 'too long' : 'a number that is not computed' }); continue; }
    }
    out.push({ type: 'tag', name, attrs: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, v.slice(0, 80)])), body: body.slice(0, 200) });
  }
  return out;
}

/** The values numbers may trace to in one turn: the lesson's, plus what is on the screen and what the student wrote. */
export function turnValues(plan, screen = '', message = '') {
  const { values } = knownValues(plan);
  for (const t of [...numbersIn(screen), ...numbersIn(message)]) values.push({ name: 'screen', value: Number(t) });
  return values;
}

// ── conversation storage: app-data/jobs/<id>/tutor/<qid>.json ─────────────────────────────────────────────────
export async function loadSessionAsync(dir, qid) {
  const f = join(dir, 'tutor', `${qid}.json`);
  try {
    return JSON.parse(await readFile(f, 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return { qid, turns: [] };
    throw err;
  }
}
export async function saveSessionAsync(dir, session) {
  const tutorDir = join(dir, 'tutor');
  await mkdir(tutorDir, { recursive: true });
  await writeAtomic(join(tutorDir, `${session.qid}.json`), JSON.stringify(session, null, 1));
}

/**
 * How much the tutor thinks on a turn. Reading handwriting and marking it step by step is where thinking pays (check
 * my work, or any other picture that is not a circled part of the lesson); every other turn answers from the screen
 * as text, which the model reads well without it.
 */
export const tutorEffort = ({ intent, image }) => (intent === 'check' || (image && intent !== 'circle') ? 'low' : 'none');

function compressAssistantTurn(text) {
  const plain = String(text || '')
    .replace(/<(?:circle|underline|box|highlight|arrow|tick|cross|clear|seek|verdict|calc)[^>]*\/>/g, '')
    .replace(/<(?:note|offer)[^>]*>[\s\S]*?<\/(?:note|offer)>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= 160) return plain;
  const first = /^[^.!?]+[.!?]/.exec(plain)?.[0];
  if (first && first.length <= 160) return first;
  return `${plain.slice(0, 157)}...`;
}

/** The messages of one turn, static parts first; older assistant turns are compressed to save uncached history tokens. */
export function tutorMessages({ record, turns, screen, message, intent, image, imageMime = 'image/jpeg', source = null, learner = '', keep = 12, recentFull = 4, mode = 'direct' }) {
  const context = (t) => [t.where, t.about].filter(Boolean).join(' · ');
  const slice = turns.slice(-keep);
  const recentCutoff = Math.max(0, slice.length - recentFull);
  const history = slice.map((t, idx) => (t.role === 'user'
    ? { role: 'user', content: context(t) ? `[${context(t)}] ${t.text}` : t.text }
    : { role: 'assistant', content: idx < recentCutoff ? compressAssistantTurn(t.text) : t.text }));
  while (history.length && history[0].role !== 'user') history.shift();
  const ask = { lost: "I didn't understand here. Explain the point being made right now in another way.", circle: 'About what I circled:',
    check: source === 'photo'
      ? 'Check my handwritten work in the attached photo line by line against the verified solution and facts. Confirm correct steps, pinpoint the first mistake with a concise hint, include <seek board="N"/> for the matching lesson board, and end with <verdict status="right|partial|wrong" mistake="..."/>.'
      : 'Check my work: look at what I wrote on the board and mark it.' }[intent];
  const guided = mode === 'guided' ? 'MODE: GUIDED — do not give the final answer away; give one concrete hint or ask one bite-sized next-step question.\n\n' : '';
  const content = `${guided}${learner ? `ABOUT THE STUDENT (from earlier sessions): ${learner}\n\n` : ''}${screen}\n\nSTUDENT: ${[ask, message].filter(Boolean).join(' ')}`;
  return [
    { role: 'user', content: record },
    { role: 'assistant', content: 'Ready.' },
    ...history,
    { role: 'user', content, ...(image && { files: [{ mimeType: imageMime, data: image, path: source === 'photo' ? 'student-work.jpg' : 'board.jpg' }] }) },
  ];
}

const jsonFileCache = createLruCache(128);
function readJsonCached(file) {
  const st = statSync(file);
  const key = `${file}:${st.mtimeMs}:${st.size}`;
  return jsonFileCache.getOrSet(key, () => JSON.parse(readFileSync(file, 'utf8')));
}

/** Finds a lesson's plan, the solver's analysis and the verified answer on disk (cached by path + mtime). */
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
