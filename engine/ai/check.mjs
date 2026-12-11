// Checks on model output before a student sees it.
import { evalExpr } from '../plan/components.mjs';
import { checkBoardNumbers, knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { boardTexts, factTable } from './prompts.mjs';
import { parseJsonAnswer, stream } from './provider.mjs';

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
- "drop" only a board whose teaching is false beyond a short fix.`;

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

// Boards that need a model's eye wait here a moment for the boards written just after them, and go in one call; each
// effort has its own batch. Once the writer has finished (flushChecks), what waits goes at once, and so does what follows.
const batches = new WeakMap(), ended = new WeakSet();
const batchesOf = (plan) => batches.get(plan) || (batches.set(plan, new Map()), batches.get(plan));
async function flush(plan, batch) {
  if (batch.sent) return;
  batch.sent = true;
  clearTimeout(batch.timer);
  const open = batchesOf(plan);
  if (open.get(batch.effort) === batch) open.delete(batch.effort);
  const { llm, facts, log } = batch.opts, t0 = Date.now();
  // A check gates publication: a call that has not answered in DEADLINE (a provider latency spike) is asked once more.
  const ask = () => stream(llm, { stage: 'check', system: CHECK_SYSTEM, messages: [{ role: 'user', content: checkPrompt(plan, facts, batch.items) }], json: true, maxTokens: 6144,
    effort: batch.effort, log, signal: AbortSignal.timeout(DEADLINE[batch.effort]) });
  try {
    const r = await ask().catch((e) => { if (e.needResponse) throw e; log(`check: no answer in time (${clip(e.message, 80)}); asking once more`); return ask(); });
    const out = parseJsonAnswer(r.text), ms = Date.now() - t0;
    const fixes = Array.isArray(out?.fixes) ? out.fixes : [], drops = Array.isArray(out?.drop) ? out.drop : [];
    batch.items.forEach((it, k) => {
      const mine = fixes.filter((f) => Number(f?.board) === it.bi + 1 && typeof f.find === 'string' && f.find && typeof f.replace === 'string' && f.find !== f.replace)
        .map((f) => ({ find: f.find, replace: f.replace, why: clip(f.why, 120) }));
      const drop = drops.find((d) => Number(d?.board) === it.bi + 1);
      it.resolve({ ...it.verdict, ok: !drop, fixes: mine, ...(drop && { why: `the check found it wrong: ${clip(drop.why, 120) || 'no reason given'}` }),
        ...(k === 0 && { usage: r.usage, model: llm, ms }) }); // one call: its usage goes on one verdict
    });
  } catch (e) {
    if (e.needResponse) return batch.items.forEach((it) => it.reject(e)); // a hand-written answer is needed: say so
    log(`check: the model check could not run (${clip(e.message, 160)}); the boards keep their deterministic checks`);
    for (const it of batch.items) it.resolve(it.verdict);
  }
}

// The check gates publication, so its worst case is what a student waits for: it reads without reasoning, given the
// exact numbers and phrases code could not settle. Only a topic's worked example and the student's turn (they play
// minutes in, and work a new case out from scratch) are read with low reasoning.
const WORKED = new Set(['example', 'try']);
const DEADLINE = { none: 15e3, low: 45e3 };
const effortFor = (plan, board) => (plan.style === 'topic' && WORKED.has(board.role) ? 'low' : 'none');
// Quantities said in words, which no number check sees: the errors a proofread found ("ten times faster", "a fifth").
const QUANTITY_WORDS = /\b(?:twice|double[ds]?|triple[ds]?|halve[ds]?|half|thirds?|quarters?|fifths?|tenths?|hundredths?|hundred|thousand|million|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|fifty|hundred)\s+(?:times|degrees|percent))\b/i;

/**
 * The content check of one lesson board before it is published (the pipeline gates every board on it).
 * ok: false = do not show the board as it is (`why` says what is wrong); `fixes` are exact find → replace patches.
 * Deterministic first: leaked reasoning fails a board; `untraced` lists numbers neither the code nor the board's own
 * written arithmetic accounts for. With an `llm`, a model reads only boards code could not settle (an untraced number;
 * on a topic board after the hook, also a quantity in words), reasoning where the lesson works things out; boards
 * arriving within `wait` ms (or three at once) share one call, whose usage, model and time come back on one verdict.
 */
export async function checkBoard(plan, board, { facts = plan.facts, bi = (plan.boards || []).indexOf(board), llm = null, log = () => {}, wait = 1500 } = {}) {
  const at = bi >= 0 ? bi : (plan.boards || []).length, said = (board?.beats || []).map((b) => b?.say).filter((x) => typeof x === 'string'), shown = boardTexts(board);
  const leak = said.map((x) => leaked(x, { spoken: true })).find(Boolean) || shown.map((t) => leaked(t)).find(Boolean);
  const { values } = knownValues({ ...plan, facts, boards: [...(plan.boards || []).slice(0, at), board] });
  const worked = workedNumbers([...said, ...shown], values);
  const untraced = [...new Set(checkBoardNumbers(board, at, values).errors.map((e) => e.number))].filter((t) => !worked.has(t));
  const verdict = { ok: !leak, fixes: [], usage: null, untraced, ...(leak && { why: `leaked reasoning: "${leak}"` }) };
  // A model reads only what code could not settle: a number nothing computed, or (on a topic board) a quantity in words.
  const unsettled = untraced.length || (plan.style === 'topic' && board.role !== 'hook' && QUANTITY_WORDS.test([...said, ...shown].join(' ')));
  if (leak || !llm || !unsettled) return verdict;
  const effort = effortFor(plan, board), open = batchesOf(plan);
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
