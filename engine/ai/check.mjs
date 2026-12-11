// Checks on model output before a student sees it.
import { checkBoardNumbers, knownValues } from '../plan/numbers.mjs';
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
    `CHECK THESE BOARDS:\n${items.map(({ bi, board }) => `BOARD ${bi + 1} · ${board.role} · "${clip(board.title, 80)}"
  says: ${(board.beats || []).map((x) => x?.say).filter(Boolean).join(' ')}
  shows: ${boardTexts(board).join(' | ')}`).join('\n')}`,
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
  try {
    const r = await stream(llm, { stage: 'check', system: CHECK_SYSTEM, messages: [{ role: 'user', content: checkPrompt(plan, facts, batch.items) }], json: true, maxTokens: 6144, effort: batch.effort, log });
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

// Where a lesson works things out (a topic's builds, worked example and the student's turn; a question board the code
// did not compute), the check reasons at low effort: those boards play a minute or more after the lesson starts. The
// picture, which plays right after the hook, and the mistake and recap boards are read without reasoning.
const WORKED = new Set(['build', 'example', 'try']);
const effortFor = (plan, board, untraced) => (plan.style !== 'topic' || WORKED.has(board.role) || untraced.length ? 'low' : 'none');

/**
 * The content check of one lesson board before it is published (the pipeline gates every board on it).
 * ok: false = do not show the board as it is (`why` says what is wrong); `fixes` are exact find → replace patches.
 * Deterministic first: leaked reasoning fails a board; `untraced` lists numbers the code did not compute. With an
 * `llm`, a model also reads the boards code cannot judge (every board of a topic lesson after its hook; a question
 * lesson's boards with an untraced number), reasoning only where numbers are worked out; boards arriving within `wait`
 * ms (or three at once) share one call, and that call's usage, model and time come back on one of their verdicts.
 */
export async function checkBoard(plan, board, { facts = plan.facts, bi = (plan.boards || []).indexOf(board), llm = null, log = () => {}, wait = 1500 } = {}) {
  const at = bi >= 0 ? bi : (plan.boards || []).length;
  const leak = (board?.beats || []).map((b) => leaked(b?.say, { spoken: true })).find(Boolean) || boardTexts(board).map((t) => leaked(t)).find(Boolean);
  const { values } = knownValues({ ...plan, facts, boards: [...(plan.boards || []).slice(0, at), board] });
  const untraced = [...new Set(checkBoardNumbers(board, at, values).errors.map((e) => e.number))];
  const verdict = { ok: !leak, fixes: [], usage: null, untraced, ...(leak && { why: `leaked reasoning: "${leak}"` }) };
  if (leak || !llm || !(plan.style === 'topic' ? board.role !== 'hook' : untraced.length)) return verdict;
  const effort = effortFor(plan, board, untraced), open = batchesOf(plan);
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
