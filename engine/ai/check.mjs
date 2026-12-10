// Checks on model output before a student sees it.
import { checkBoardNumbers, knownValues } from '../plan/numbers.mjs';
import { boardTexts } from './prompts.mjs';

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

/**
 * The content check of one lesson board before it is published (the pipeline gates every board on it).
 * ok: false = do not show the board as it is (`why` says what is wrong); `fixes` are exact find → replace patches.
 * Deterministic so far: leaked reasoning fails a board; numbers the code did not compute are listed in `untraced`
 * for the pipeline to decide on.
 */
export async function checkBoard(plan, board, { facts = plan.facts, bi = (plan.boards || []).indexOf(board) } = {}) {
  const at = bi >= 0 ? bi : (plan.boards || []).length;
  const leak = (board?.beats || []).map((b) => leaked(b?.say, { spoken: true })).find(Boolean) || boardTexts(board).map((t) => leaked(t)).find(Boolean);
  const { values } = knownValues({ ...plan, facts, boards: [...(plan.boards || []).slice(0, at), board] });
  const untraced = [...new Set(checkBoardNumbers(board, at, values).errors.map((e) => e.number))];
  return { ok: !leak, fixes: [], usage: null, untraced, ...(leak && { why: `leaked reasoning: "${leak}"` }) };
}
