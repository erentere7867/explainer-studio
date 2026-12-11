// Checks on model output before a student sees it.
import { evalExpr } from '../plan/components.mjs';
import { checkBoardNumbers, knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { boardTexts, factTable } from './prompts.mjs';
import { atEffort, mergeUsage, parseJsonAnswer, stream } from './provider.mjs';

// A model correcting itself: never teaching, wherever it appears (narration included).
const SELF_CORRECTION = /<\/?think>|\bactually,?\s+no\b|\bno,?\s+wait\b|\blet me (?:re-?check|recalculate|recompute|redo)\b|\blet'?s (?:re-?check|recalc\w*|recompute|double-check|redo)\b|\bi (?:made a mistake|was wrong|miscalculated)\b|\b(?:re-?check\w*|recalculat\w*|double-check\w*)\s*:|\bscratch that\b|\bon second thought\b/i;
// Second thoughts: a spoken "Wait, let's think" can be teaching, a written "Wait, check:" in an explanation is not.
const SECOND_THOUGHT = /\b(?:wait|hmm+|oops)[,.!—–-]*\s+(?:that'?s|that is|this is|it'?s|i|let|check|actually|so|we need|no)\b|\bactually,?\s+(?:wait|that'?s|it'?s|the (?:answer|correct)|i|if they)\b|(?:^|[.!?:;]\s+|\(\s*|\n\s*)(?:wait|hmm+|oops|actually)\b/i;

/** The first sign of leaked reasoning in a text (a few words of it), or null. Spoken narration is held only to
 * self-corrections; written text (explanations, chat) also to second thoughts. */
export function leaked(text, { spoken = false } = {}) {
  const s = String(text ?? ''), m = SELF_CORRECTION.exec(s) || (!spoken && SECOND_THOUGHT.exec(s));
  return m ? m[0].replace(/^[\s.!?:;(]+/, '').slice(0, 40) : null;
}

// ── Arithmetic a text works out itself ─────────────────────────────────────────────────────────────
// "u = 3 · 2 + 7 = 13" or "Moles = 54 g ÷ 18.02 g/mol = 2.997 mol": a number after "=" is right when the expression
// before it, made of known numbers, evaluates to it. Units are dropped only from products and quotients (a sum with
// units could add grams to kilograms); anything unreadable is simply not verified.
const FN = /\b(?:sqrt|sin|cos|tan|ln|log|exp|pi)\b/;
function asExpr(s) {
  let x = String(s).replace(/\\left|\\right|\\[,;!:]|~|\\quad|\$/g, '').replace(/−/g, '-')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, (m) => `^(${[...m].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c) < 0 ? '-' : '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).join('')})`);
  for (let k = 0; k < 4; k++) x = x.replace(/\\sqrt\{([^{}]*)\}/g, 'sqrt($1)').replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '(($1)/($2))'); // innermost first
  x = x.replace(/\\(?:times|cdot)|×|·/g, '*').replace(/÷|\\div/g, '/')
    .replace(/(\d)\s*(?:°|\^\{?\\circ\}?)/g, '$1*pi/180').replace(/\\pi\b/g, 'pi').replace(/\\(sin|cos|tan|ln|log|exp)\b/g, '$1')
    .replace(/\\text\{[^{}]*\}|\\mathrm\{[^{}]*\}/g, ' u ').replace(/[{}]/g, (c) => (c === '{' ? '(' : ')'));
  const words = x.match(/[A-Za-zµμΩ%]+/g)?.filter((w) => !FN.test(w)) || [];
  x = x.replace(/[A-Za-zµμΩ%]+(?:\s*\/\s*[A-Za-zµμ]+)*(?:\^\(?-?\d+\)?)?/g, (w) => (FN.test(w) ? w : ' '));
  x = x.replace(/\s+/g, '').replace(/(\d|\))(?=[a-z(])/g, '$1*').replace(/\)\(/g, ')*(').replace(/^[*/]+|[*/]+$/g, '');
  if (!x || !/\d/.test(x) || /[^0-9.+\-*/^()a-z]/.test(x) || (words.length && /\d\s*[+-]|[+-]\s*\(?\d/.test(x.replace(/^-/, '')))) return null;
  return x;
}
const exactly = (t, v) => {
  const [m, e = '0'] = t.split('e'), decimals = (m.split('.')[1] || '').length;
  return Math.abs(v - Number(t)) <= 0.5 * 10 ** (Number(e) - decimals) * 1.0001 + 1e-12 * Math.abs(v);
};

/** The numbers in these texts that their own written arithmetic, from known values, gives. */
export function workedNumbers(texts, values) {
  const known = [...values], ok = new Set();
  const learn = (t) => { ok.add(t); known.push({ name: 'worked', value: Number(t) }); };
  for (const text of texts) {
    for (const seg of String(text || '').split(/(?<!\\)\$+/)) {
      const parts = seg.split(/=|≈|\\approx/);
      for (let i = 1; i < parts.length; i++) {
        const lhs = asExpr(parts[i - 1]), rhs = numbersIn(parts[i]);
        if (!lhs || !rhs.length || !numbersIn(parts[i - 1]).every((t) => matchNumber(t, known).ok)) continue;
        let v;
        try { v = evalExpr(lhs, {}); } catch { continue; }
        if (!Number.isFinite(v)) continue;
        if (rhs.length === 1 && exactly(rhs[0], v)) { learn(rhs[0]); continue; }
        const other = asExpr(parts[i]);
        try { if (other && Math.abs(evalExpr(other, {}) - v) <= 1e-9 * Math.max(1, Math.abs(v))) rhs.forEach(learn); } catch {}
      }
    }
  }
  return ok;
}

export const CHECK_SYSTEM = `You check boards of a narrated lesson before a student sees them. Report only real errors: a wrong number or arithmetic, a wrong formula, derivative or fact, a conclusion that does not follow from the lesson's own results, narration that contradicts its board, or a number said in words that disagrees with the computed facts ("ten times faster" when the facts give four). Ignore style, wording and length.
Reply with one JSON object: {"fixes":[{"board":N,"find":"exact text copied from that board","replace":"the corrected text","why":"≤12 words"}],"drop":[{"board":N,"why":"≤12 words"}]}. Usually {"fixes":[],"drop":[]}.
- "find" is copied exactly from the board's narration or board text, as short as still unique. When the narration and the board text are both wrong, give one fix for each.
- Write numbers the way the board already writes them; in narration, say symbols in words.
- "drop" only a board whose teaching is false beyond a short fix.
- A board may show a wrong method on purpose (a trap, a common mistake, "the wrong way round"): that is teaching, not an error.
- Not errors: wording, rounding the board already says is approximate, a missing clarification, a correct statement you would phrase differently.`;

// What a quick read flags is decided by a careful one: most of a no-reasoning reader's changes are wrong (it "fixes"
// a correct formula or sentence), so a change goes out only if a reasoning read of that board keeps it.
export const CONFIRM_SYSTEM = `A quick first reader proposed changes to boards of a narrated lesson. Most of its proposals are wrong: it often "corrects" something that was right. Work out each one yourself. Keep a change only if the board as written is really wrong (a wrong number, formula, derivative, fact or conclusion) and the change makes it right; you may correct a kept change. A wrong method shown on purpose (a trap, a common mistake) is teaching, not an error. Wording and style are never errors.
Reply with one JSON object: {"keep":[{"board":N,"find":"exact text copied from that board","replace":"…","why":"≤12 words"}],"false_board":[{"board":N,"why":"≤12 words"}]}. "keep" lists only the changes you keep; leave a rejected proposal out (rejecting it is not a false board). "false_board" is only for a board the reader proposed to drop and whose teaching really is false. Usually {"keep":[],"false_board":[]}.`;

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function checkPrompt(plan, facts, items) {
  const first = Math.min(...items.map((x) => x.bi)), before = (plan.boards || []).slice(0, first).filter(Boolean);
  const table = factTable(facts);
  return [
    table ? `FACTS (computed by code; these are right):\n${table}` : '',
    plan.key_sentence ? `KEY SENTENCE: ${plan.key_sentence}` : '',
    before.length ? `EARLIER BOARDS (already checked): ${before.map((b, i) => `${i + 1}. ${b.role} "${clip(b.title, 60)}"`).join('; ')}` : '',
    `CHECK THESE BOARDS:\n${items.map(({ bi, board, verdict }) => `BOARD ${bi + 1} · ${board.role} · "${clip(board.title, 80)}"
  says: ${(board.beats || []).map((x) => x?.say).filter(Boolean).join(' ')}
  shows: ${boardTexts(board).join(' | ')}${verdict.untraced.length ? `\n  numbers no code computed, check each against the facts: ${verdict.untraced.join(', ')}` : ''}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
}

// Boards wait here a moment for the boards written just after them, and go in one call; each effort has its own batch.
// Once the writer has finished (flushChecks), what waits goes at once, and so does what follows.
const batches = new WeakMap(), ended = new WeakSet();
const batchesOf = (plan) => batches.get(plan) || (batches.set(plan, new Map()), batches.get(plan));
async function flush(plan, batch) {
  if (batch.sent) return;
  batch.sent = true;
  clearTimeout(batch.timer);
  const open = batchesOf(plan), { effort } = batch;
  if (open.get(effort) === batch) open.delete(effort);
  const { llm, facts, log } = batch.opts, t0 = Date.now();
  // A check gates publication: a call that has not answered in DEADLINE (a provider latency spike) is asked once more.
  const ask = () => stream(atEffort(llm, effort), { stage: 'check', system: CHECK_SYSTEM, messages: [{ role: 'user', content: checkPrompt(plan, facts, batch.items) }], json: true, maxTokens: 6144,
    log, signal: AbortSignal.timeout(DEADLINE[effort]) });
  try {
    const r = await ask().catch((e) => { if (e.needResponse) throw e; log(`check: no answer in time (${clip(e.message, 80)}); asking once more`); return ask(); });
    let found = changesOf(parseJsonAnswer(r.text), batch.items), usage = r.usage;
    const flagged = batch.items.filter((it) => found.get(it).drop || found.get(it).fixes.length);
    if (effort === 'none' && flagged.length) {
      const proposed = flagged.map((it) => { const c = found.get(it);
        return `BOARD ${it.bi + 1}: ${c.drop ? `drop (${clip(c.drop.why, 120)})` : c.fixes.map((f) => `"${f.find}" → "${f.replace}" (${f.why})`).join('; ')}`; }).join('\n');
      try {
        const c = await stream(atEffort(llm, 'low'), { stage: 'check-confirm', system: CONFIRM_SYSTEM, json: true, maxTokens: 6144, log, signal: AbortSignal.timeout(DEADLINE.low),
          messages: [{ role: 'user', content: `${checkPrompt(plan, facts, flagged)}\n\nPROPOSED CHANGES:\n${proposed}` }] });
        const kept = changesOf(parseJsonAnswer(c.text), flagged, ['keep', 'false_board']);
        found = new Map(batch.items.map((it) => [it, kept.get(it) || { fixes: [], drop: null }]));
        usage = mergeUsage({ usage: { ...c.usage } }, { usage: usage || {} }).usage;
      } catch (e) {
        if (e.needResponse) throw e;
        log(`check: the flagged boards could not be confirmed (${clip(e.message, 120)}); their changes are not taken`);
        found = new Map(batch.items.map((it) => [it, { fixes: [], drop: null, unchecked: flagged.includes(it) }]));
      }
    }
    const ms = Date.now() - t0;
    batch.items.forEach((it, k) => {
      const { fixes, drop, unchecked } = found.get(it);
      it.resolve({ ...it.verdict, ok: !drop, fixes, ...(unchecked && { unchecked }), ...(drop && { why: `the check found it wrong: ${clip(drop.why, 120) || 'no reason given'}` }),
        ...(k === 0 && { usage, model: llm, ms }) }); // one call: its usage goes on one verdict
    });
  } catch (e) {
    if (e.needResponse) return batch.items.forEach((it) => it.reject(e)); // a hand-written answer is needed: say so
    log(`check: the model check could not run (${clip(e.message, 160)})`);
    for (const it of batch.items) it.resolve({ ...it.verdict, unchecked: true }); // the caller decides what may go out unread
  }
}

/** Each item's changes from a check answer: exact find → replace fixes and a drop, matched by board number. */
function changesOf(out, items, [fixKey, dropKey] = ['fixes', 'drop']) {
  const fixes = Array.isArray(out?.[fixKey]) ? out[fixKey] : [], drops = Array.isArray(out?.[dropKey]) ? out[dropKey] : [];
  return new Map(items.map((it) => [it, {
    fixes: fixes.filter((f) => Number(f?.board) === it.bi + 1 && typeof f.find === 'string' && f.find && typeof f.replace === 'string' && f.find !== f.replace)
      .map((f) => ({ find: f.find, replace: f.replace, why: clip(f.why, 120) })),
    drop: drops.find((d) => Number(d?.board) === it.bi + 1) || null }]));
}

// The check gates publication, so its worst case is what a student waits for: it reads without reasoning, given the
// exact numbers code could not settle. A topic's worked example and the student's turn (they play minutes in, and work
// a new case out from scratch) are read with low reasoning. Boards that set a lesson up rather than teach (the question
// as asked, the engine's title card, a drawing of the question, the opening situation) are read only for a number
// nothing computed.
const WORKED = new Set(['example', 'try']), SETUP = new Set(['question', 'title', 'picture', 'hook']);
const DEADLINE = { none: 15e3, low: 45e3 };

/** Numbers on a board that neither the code nor the board's own written arithmetic accounts for. */
export function untracedNumbers(plan, board, { facts = plan.facts, bi = (plan.boards || []).indexOf(board) } = {}) {
  const at = bi >= 0 ? bi : (plan.boards || []).length, said = (board?.beats || []).map((b) => b?.say).filter((x) => typeof x === 'string');
  const { values } = knownValues({ ...plan, facts, boards: [...(plan.boards || []).slice(0, at), board] });
  const worked = workedNumbers([...said, ...boardTexts(board)], values);
  return [...new Set(checkBoardNumbers(board, at, values).errors.map((e) => e.number))].filter((t) => !worked.has(t));
}

/**
 * The content check of one lesson board before it is published (the pipeline gates every board on it).
 * ok: false = do not show the board as it is (`why` says what is wrong); `fixes` are exact find → replace patches;
 * unchecked: the model could not read it. Deterministic first: leaked reasoning fails a board; `untraced` lists numbers
 * neither the code nor the board's own written arithmetic accounts for. With an `llm`, a model reads every teaching
 * board (a wrong formula or explanation carries no wrong number), and any board with an untraced number; boards
 * arriving within `wait` ms (or three at once) share one call, whose usage, model and time come back on one verdict.
 */
export async function checkBoard(plan, board, { facts = plan.facts, bi = (plan.boards || []).indexOf(board), llm = null, log = () => {}, wait = 1500 } = {}) {
  const at = bi >= 0 ? bi : (plan.boards || []).length, said = (board?.beats || []).map((b) => b?.say).filter((x) => typeof x === 'string');
  const leak = said.map((x) => leaked(x, { spoken: true })).find(Boolean) || boardTexts(board).map((t) => leaked(t)).find(Boolean);
  const untraced = untracedNumbers(plan, board, { facts, bi: at });
  const verdict = { ok: !leak, fixes: [], usage: null, untraced, ...(leak && { why: `leaked reasoning: "${leak}"` }) };
  if (leak || !llm || (SETUP.has(board.role) && !untraced.length)) return verdict;
  const effort = plan.style === 'topic' && WORKED.has(board.role) ? 'low' : 'none', open = batchesOf(plan);
  return new Promise((resolve, reject) => {
    let batch = open.get(effort);
    if (!batch) open.set(effort, (batch = { effort, items: [], sent: false, timer: null, opts: { llm, facts, log } }));
    batch.items.push({ bi: at, board, verdict, resolve, reject });
    if (batch.items.length >= 3 || ended.has(plan)) flush(plan, batch);
    else batch.timer ??= setTimeout(() => flush(plan, batch), wait);
  });
}

/** The lesson's writer is done: boards waiting for company are checked now, and later ones without waiting. */
export function flushChecks(plan) {
  ended.add(plan);
  for (const batch of [...batchesOf(plan).values()]) flush(plan, batch);
}
