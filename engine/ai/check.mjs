// Checks on model output before a student sees it.
import { checkBoardNumbers, knownValues, matchNumber, numbersIn, workedNumbers, wrongSums } from '../plan/numbers.mjs';
import { spokenText } from '../shared/speech.mjs';
import { leaked } from '../shared/text.mjs';
import { boardTexts, compactPython, factTable } from './prompts.mjs';
import { atEffort, parseJsonAnswer, stream } from './provider.mjs';

const CHECK_SYSTEM = `You check boards of a narrated lesson before a student sees them. Trust FACTS and VERIFIED PYTHON (do not re-derive from scratch). Report only real errors: a wrong number or arithmetic, a wrong formula, derivative or fact, a conclusion that does not follow from the lesson's own results, narration that contradicts its board, or a comparison the numbers do not bear out ("ten times faster" when the facts give four, "a third" when it is a half, "like a car battery" when that is far off): work each comparison out; or a drawing (its program stands under "draws") that shows something else than the words say: an arrow that points the wrong way (up is +y, a weight points down), a wrong function, a thing in the wrong place. Ignore style, wording and length.
Reply with one JSON object: {"worked":[{"board":N,"out":"≤40 words"}],"fixes":[{"board":N,"find":"exact text copied from that board","replace":"the corrected text","why":"≤12 words"}],"drop":[{"board":N,"why":"≤12 words"}]}. Usually "fixes" and "drop" are [].
- "worked" comes first, one entry for every board: what you worked out yourself to test it. Redo its key number or comparison, and trace its drawing (where each shape is, which way each arrow points, what is inside what) against the words.
- "find" is copied exactly from the board's narration, its text or a line of its drawing, as short as still unique. When both are wrong, give one fix for each.
- Write numbers the way the board already writes them; in narration, say symbols in words.
- "drop" only a board whose teaching is false beyond a short fix.
- TRAP NUMBERS and wrong methods shown on purpose (a trap, a common mistake, "the wrong way round") are teaching, not errors.
- Not errors: wording, stated rounding, a missing clarification, or phrasing preferences.`;

// What a quick read flags is decided by a careful one: most of a no-reasoning reader's changes are wrong (it "fixes"
// a correct formula or sentence), so a change goes out only if a reasoning read of that board keeps it.
const CONFIRM_SYSTEM = `A quick first reader proposed changes to boards of a narrated lesson. Most of its proposals are wrong: it often "corrects" something that was right. Work out each one yourself. Keep a change only if the board as written is really wrong (a wrong number, formula, derivative, fact or conclusion) and the change makes it right; you may correct a kept change. When a board is wrong, put right every place that says it: the formula, the words, the box and what is concluded from it. "the arithmetic is false" was found by code: that step does not hold as written. A wrong method shown on purpose (a trap, a common mistake) is teaching, not an error. Wording and style are never errors.
Reply with one JSON object: {"keep":[{"board":N,"find":"exact text copied from that board","replace":"…","why":"≤12 words"}],"false_board":[{"board":N,"why":"≤12 words"}]}. "keep" lists only the changes you keep; leave a rejected proposal out (rejecting it is not a false board). "false_board" is only for a board the reader proposed to drop and whose teaching really is false. Usually {"keep":[],"false_board":[]}.`;

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** The programs of a board's drawings: what they show is checked against the words, and a fix is one to their text. */
const drawnLines = (board) => (board.beats || []).flatMap((x) => x?.show || []).filter((b) => b?.type === 'drawing').map((b) => `\n  draws: ${b.code.join('\n         ')}`).join('');

export function checkPrompt(plan, facts, items, python = '') {
  const first = Math.min(...items.map((x) => x.bi)), before = (plan.boards || []).slice(0, first).filter(Boolean);
  const table = factTable(facts), py = compactPython(python || plan.solved?.python || plan.example?.python || '', 25);
  const question = clip(plan.source?.text, 400);
  return [
    question ? `QUESTION: ${question}` : '',
    table ? `FACTS (computed by code; these are right):\n${table}` : '',
    py ? `VERIFIED PYTHON (trust its formulas and values; do not re-derive):\n${py}` : '',
    plan.key_sentence ? `KEY SENTENCE: ${plan.key_sentence}` : '',
    before.length ? `EARLIER BOARDS (already checked): ${before.map((b, i) => `${i + 1}. ${b.role} "${clip(b.title, 60)}"`).join('; ')}` : '',
    items.some(({ board }) => drawnLines(board)) && plan.program ? `DEFINED FOR THE DRAWINGS:\n${compactPython(plan.program.split('\n').filter((l) => /^\s*(?:def|return|\w+\s*=\s*lambda)\b/.test(l) || /^\s+/.test(l)).join('\n'), 30)}` : '',
    `CHECK THESE BOARDS:\n${items.map(({ bi, board, verdict }) => `BOARD ${bi + 1} · ${board.role} · "${clip(board.title, 80)}"
  says: ${(board.beats || []).map((x) => x?.say).filter(Boolean).join(' ')}
  shows: ${boardTexts(board).join(' | ')}${drawnLines(board)}${verdict.untraced.length ? `\n  numbers no code computed, check each against the facts: ${verdict.untraced.join(', ')}` : ''}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
}

// Boards wait for company and go in one call per effort; once the writer finishes (flushChecks), waiting boards go at once.
const batches = new WeakMap(), ended = new WeakSet(), inFlight = new WeakMap();
const batchesOf = (plan) => batches.get(plan) || (batches.set(plan, new Map()), batches.get(plan));
async function flush(plan, batch) {
  if (batch.sent) return;
  batch.sent = true;
  clearTimeout(batch.timer);
  const open = batchesOf(plan), { effort } = batch;
  if (open.get(effort) === batch) open.delete(effort);
  inFlight.set(plan, (inFlight.get(plan) || 0) + 1);
  const { llm, facts, log, python } = batch.opts, t0 = Date.now(), model = atEffort(llm, effort);
  // A check gates publication: a call that has not answered in DEADLINE (a provider latency spike) is asked once more.
  const ask = () => stream(model, { stage: 'check', system: CHECK_SYSTEM, messages: [{ role: 'user', content: checkPrompt(plan, facts, batch.items, python) }],
    json: effort === 'none', maxTokens: CHECK_MAX_TOKENS[effort], // asked for JSON while it reasons, the model sometimes answers nothing at all
    log, signal: AbortSignal.timeout(DEADLINE[effort]) });
  try {
    const r = await ask().catch((e) => { log(`check: no answer in time (${clip(e.message, 80)}); asking once more`); return ask(); });
    const checkMs = Date.now() - t0;
    let found = changesOf(parseJsonAnswer(r.text), batch.items), confirm = null;
    // Arithmetic that code finds false counts as flagged, whatever the reader says.
    const sums = new Map(batch.items.map((it) => [it, wrongSums(boardTexts(it.board)).map((f) => ({ ...f, why: 'the arithmetic is false' }))]));
    const flagged = batch.items.filter((it) => found.get(it).drop || found.get(it).fixes.length || sums.get(it).length);
    if (effort === 'none' && flagged.length) {
      const proposed = flagged.map((it) => { const c = found.get(it);
        return `BOARD ${it.bi + 1}: ${[c.drop && `drop (${clip(c.drop.why, 120)})`, ...[...c.fixes, ...sums.get(it)].map((f) => `"${f.find}" → "${f.replace}" (${f.why})`)].filter(Boolean).join('; ')}`; }).join('\n');
      const tConfirm = Date.now(), confirmModel = atEffort(llm, 'low');
      try {
        const c = await stream(confirmModel, { stage: 'check-confirm', system: CONFIRM_SYSTEM, maxTokens: CHECK_MAX_TOKENS.low, log, signal: AbortSignal.timeout(DEADLINE.low),
          messages: [{ role: 'user', content: `${checkPrompt(plan, facts, flagged, python)}\n\nPROPOSED CHANGES:\n${proposed}` }] });
        const kept = changesOf(parseJsonAnswer(c.text), flagged, ['keep', 'false_board']);
        // Where it agrees that the board is wrong, a false sum it left standing is put right as well.
        found = new Map(batch.items.map((it) => { const k = kept.get(it) || { fixes: [], drop: null }; return [it, k.fixes.length ? { ...k, fixes: [...k.fixes, ...sums.get(it)] } : k]; }));
        confirm = { usage: c.usage, model: confirmModel, ms: Date.now() - tConfirm };
      } catch (e) {
        log(`check: the flagged boards could not be confirmed (${clip(e.message, 120)}); their changes are not taken`);
        found = new Map(batch.items.map((it) => [it, { fixes: [], drop: null, unchecked: flagged.includes(it) }]));
      }
    }
    batch.items.forEach((it, k) => {
      const { fixes, drop, unchecked } = found.get(it);
      it.resolve({ ...it.verdict, ok: !drop, fixes: [...it.verdict.fixes, ...fixes], ...(unchecked && { unchecked }), ...(drop && { why: `the check found it wrong: ${clip(drop.why, 120) || 'no reason given'}` }),
        ...(k === 0 && { usage: r.usage, model, ms: checkMs, ...(confirm && { confirm }) }) }); // one call: its usage goes on one verdict
    });
  } catch (e) {
    log(`check: the model check could not run (${clip(e.message, 160)})`);
    for (const it of batch.items) it.resolve({ ...it.verdict, unchecked: true }); // the caller decides what may go out unread
  } finally {
    inFlight.set(plan, Math.max(0, (inFlight.get(plan) || 1) - 1));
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

// Boards are read together in one call without hidden reasoning, which has no bound and ran past every cap: the reader
// writes what it worked out, board by board, before it judges. Reasoning is for what it flags, and for answers with
// numbers nothing computed.
const SETUP = new Set(['question', 'picture', 'hook']);
const DEADLINE = { none: 15e3, low: 45e3 }, CHECK_MAX_TOKENS = { none: 2048, low: 8192 }, MAX_BATCH = 8;

const nearAnchor = (t, anchors) => {
  const n = Number(t);
  if (!Number.isFinite(n) || n === 0) return null;
  let best = null;
  for (const a of anchors) {
    if (!Number.isFinite(a) || a === 0 || (a < 0) !== (n < 0)) continue;
    const rel = Math.abs(n - a) / Math.max(Math.abs(n), Math.abs(a));
    if (rel > 0 && rel <= 0.25 && (!best || rel < best.rel)) best = { value: a, rel };
  }
  return best ? best.value : null;
};

/** Non-fatal $0 pedagogy checks: narration-visual number drift and pauses without an answer beat. */
export function pedagogyWarnings(plan, board, { facts = plan.facts, bi = (plan.boards || []).indexOf(board) } = {}) {
  const at = bi >= 0 ? bi : (plan.boards || []).length, beats = Array.isArray(board?.beats) ? board.beats : [];
  const { values } = knownValues({ ...plan, facts, boards: [...(plan.boards || []).slice(0, at), board] });
  const traced = values.filter((v) => !v.option), warnings = [];
  const factNums = values.filter((v) => !v.option && !v.source).map((v) => v.value);
  const said = beats.map((b) => b?.say).filter((x) => typeof x === 'string');
  const worked = workedNumbers([...said, ...boardTexts(board)], values);
  const stripTpl = (s) => String(s).replace(/\{\{[^}]+\}\}/g, ' ');
  const matchedAnchors = (nums) => [...new Set([...nums.filter((t) => matchNumber(t, traced).by).map(Number), ...factNums])];
  beats.forEach((beat, ki) => {
    if (!beat || typeof beat !== 'object') return;
    const say = typeof beat.say === 'string' ? beat.say : '';
    const showTexts = boardTexts({ beats: [{ show: (Array.isArray(beat.show) ? beat.show : []).filter((b) => b?.type !== 'options') }] });
    const sayNums = numbersIn(spokenText(stripTpl(say)), { spoken: true }), showNums = showTexts.flatMap((s) => numbersIn(stripTpl(s)));
    const saySet = new Set(sayNums), showSet = new Set(showNums);
    const showAnchors = matchedAnchors(showNums), sayAnchors = matchedAnchors(sayNums);
    for (const t of saySet) {
      if (showSet.has(t) || worked.has(t) || matchNumber(t, traced).ok) continue;
      const near = nearAnchor(t, showAnchors);
      if (near != null) warnings.push({ code: 'NARRATION_NUMBER_DRIFT', beat: ki + 1, where: 'say', value: t, near, message: `beat ${ki + 1} says ${t}, near computed/shown ${+near.toPrecision(7)}` });
    }
    for (const t of showSet) {
      if (saySet.has(t) || worked.has(t) || matchNumber(t, traced).ok) continue;
      const near = nearAnchor(t, sayAnchors);
      if (near != null) warnings.push({ code: 'NARRATION_NUMBER_DRIFT', beat: ki + 1, where: 'show', value: t, near, message: `beat ${ki + 1} shows ${t}, near spoken/computed ${+near.toPrecision(7)}` });
    }
    if (Number(beat.pause) > 0) {
      const next = beats[ki + 1];
      if (!next) {
        if (board?.role !== 'hook') warnings.push({ code: 'PAUSE_WITHOUT_ANSWER', beat: ki + 1, message: `beat ${ki + 1} pauses on the last beat with no answer beat after it` });
      } else {
        const hasSay = typeof next.say === 'string' && next.say.trim().length > 0;
        const hasShow = Array.isArray(next.show) && next.show.length > 0;
        const hasCue = Array.isArray(next.cues) && next.cues.some((c) => c && ['reveal', 'answer', 'highlight'].includes(c.do));
        if (!hasSay && !hasShow && !hasCue) warnings.push({ code: 'PAUSE_WITHOUT_ANSWER', beat: ki + 1, message: `beat ${ki + 1} pauses with no answer text, show block, or reveal cue on the next beat` });
      }
    }
  });
  return warnings;
}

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
 * unchecked: the model could not read it; `warnings` holds non-fatal pedagogy checks (number drift, unanswered pauses).
 * With an `llm`, teaching boards batch into one effort:'none' call flushed at end-of-lesson (or on `wait` / buffer-low
 * flush); effort:'low' runs only for untraced numbers on worked/answer boards or check-confirm.
 */
export async function checkBoard(plan, board, { facts = plan.facts, bi = (plan.boards || []).indexOf(board), llm = null, log = () => {}, wait = 10000, python = '' } = {}) {
  const at = bi >= 0 ? bi : (plan.boards || []).length, said = (board?.beats || []).map((b) => b?.say).filter((x) => typeof x === 'string');
  // A "wait" in the narration is cut out. A recalculation, or a second thought that is all a beat says or that stands on
  // the board, fails the board: what it corrects is wrong too.
  const sentences = said.flatMap((x) => { const all = x.split(/(?<=[.!?])\s+/), bad = all.filter((s) => leaked(s, { spoken: true })); return bad.map((s) => ({ s, fails: bad.length === all.length || !/^wait\b/i.test(leaked(s, { spoken: true })) })); });
  const leak = sentences.find((x) => x.fails)?.s.slice(0, 60) || boardTexts(board).map((t) => leaked(t)).find(Boolean);
  const untraced = untracedNumbers(plan, board, { facts, bi: at });
  const warnings = pedagogyWarnings(plan, board, { facts, bi: at });
  const verdict = { ok: !leak, fixes: sentences.filter((x) => !x.fails).map(({ s }) => ({ find: s, replace: '', why: 'a second thought' })), usage: null, untraced, ...(warnings.length && { warnings }), ...(leak && { why: `leaked reasoning: "${leak}"` }) };
  if (leak || !llm || (plan.style !== 'topic' && SETUP.has(board.role) && !untraced.length)) return verdict;
  // On solver-verified question lessons, skip LLM check on clean non-step, non-answer boards (no untraced numbers or warnings).
  if (plan.style !== 'topic' && board.role !== 'answer' && board.role !== 'step' && !untraced.length && !warnings.length && !wrongSums(boardTexts(board)).length) return verdict;
  const effort = untraced.length && board.role === 'answer' ? 'low' : 'none', open = batchesOf(plan);
  return new Promise((resolve, reject) => {
    let batch = open.get(effort);
    if (!batch) open.set(effort, (batch = { effort, items: [], sent: false, timer: null, opts: { llm, facts, log, python } }));
    else if (python && !batch.opts.python) batch.opts.python = python;
    batch.items.push({ bi: at, board, verdict, resolve, reject });
    if (batch.items.length >= MAX_BATCH || ended.has(plan)) flush(plan, batch);
    else if (wait > 0) batch.timer ??= setTimeout(() => flush(plan, batch), wait);
  });
}

/** Flush queued check batches; pass `{ end: false }` to flush early without ending batching for later boards. */
export function flushChecks(plan, { end = true } = {}) {
  if (end) ended.add(plan);
  if (!end && (inFlight.get(plan) || 0) > 0) return;
  for (const batch of [...batchesOf(plan).values()]) flush(plan, batch);
}
