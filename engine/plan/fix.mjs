// Post-validation deterministic board repairs (keyed on validator error codes), board settlement,
// and JSON unclosed-list repair. Re-exports normalization and speech helpers for existing callers.
import { LETTERS } from '../shared/text.mjs';
import { sameUnit } from '../shared/units.mjs';
import { COMPONENTS, evalExpr, exprNames, parseExpr, partNames } from './components.mjs';
import { recoverBoardCues } from './cue-recovery.mjs';
import { closing, eachString, findPhrase, objectAt, renameFields, resolveInlineCalc } from './normalize.mjs';
import { addDerived, matchNumber, numbersIn } from './numbers.mjs';
import { BLOCKS, effectiveStyle } from './schema.mjs';
import { COLUMN_LOAD, blockLoad, isDerivedList, shownText, validateBoard } from './validate.mjs';

export { speakFormulas, speakSymbols, spokenFormula } from '../shared/speech.mjs';
export { boardTex, chemInMaths, findPhrase, normalize, objectAt, renameFields, resolveInlineCalc, texColours } from './normalize.mjs';

const SHORT_TEXT_FIELDS = ['caption', 'subtitle', 'note', 'title', 'label', 'text'];

function boardIds(board) {
  const ids = new Map();
  const add = (b) => {
    if (!b || typeof b !== 'object') return;
    if (COMPONENTS[b.type] && b.id) {
      const { type, id, side, at, ...params } = b;
      let parts = [];
      try { parts = partNames(type, params); } catch {}
      ids.set(b.id, { kind: 'component', parts });
    } else if (b.type === 'options' && b.id && Array.isArray(b.items)) ids.set(b.id, { kind: 'options', letters: b.items.map((_, k) => LETTERS[k]) });
    else if (b.id) ids.set(b.id, { kind: 'block' });
    for (const m of JSON.stringify(b).matchAll(/\{[a-z]*#([\w-]+)\|/g)) ids.set(m[1], { kind: 'phrase' });
  };
  for (const k of Array.isArray(board.beats) ? board.beats : []) for (const b of Array.isArray(k?.show) ? k.show : []) {
    if (b?.type !== 'figure') add(b);
    else if (Array.isArray(b.items)) b.items.forEach(add);
  }
  return ids;
}

/** Converts an equation LHS string into a strict arithmetic expression for evalExpr. */
function cleanArithmeticLHS(raw) {
  let s = raw.split(/\\Rightarrow|\\rightarrow|\\to|=>|->|;|,|\\quad|\\qquad|:/).pop() || '';
  s = s.replace(/\$/g, ' ').replace(/(\d)(?:\\[,;:! ]|\{,\})\s*(?=\d{3}(?!\d))/g, '$1');
  s = s.replace(/\{[a-z]+(?:#[\w-]+)?\|([^{}]*)\}/g, '$1');
  for (let i = 0; i < 3; i++) {
    s = s.replace(/\\(?:blue|orange|green|purple|grey|yellow|pink|mathrm|mathbf)\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\(?:text|cancel)\{([^}\d]*)\}/g, ' ');
  }
  s = s.replace(/\\(?:left|right)([()[\]|.])/g, '$1');
  for (let m; (m = /\\(?:frac|tfrac|dfrac)\{/.exec(s));) {
    const end1 = closing(s, m.index + m[0].length - 1);
    if (end1 < 0) break;
    const a = s.slice(m.index + m[0].length, end1 - 1);
    const rest = s.slice(end1).match(/^\s*\{/);
    if (!rest) break;
    const open2 = end1 + rest[0].length - 1, end2 = closing(s, open2);
    if (end2 < 0) break;
    const b = s.slice(open2 + 1, end2 - 1);
    s = `${s.slice(0, m.index)}((${a})/(${b}))${s.slice(end2)}`;
  }
  return s.replace(/\\(?:times|cdot)(?![A-Za-z])|[×·]/g, '*').replace(/\\div(?![A-Za-z])|÷/g, '/').replace(/−/g, '-').replace(/\\ /g, ' ').trim();
}

/** Verifies an untraced number on the RHS of `<LHS> = <RHS>` when every LHS literal/var traces to facts. */
function verifyEquationLHS(board, eNumber, nonOptionValues, scope) {
  const strings = [];
  for (const beat of Array.isArray(board?.beats) ? board.beats : []) {
    for (const blk of Array.isArray(beat?.show) ? beat.show : []) {
      eachString(blk, (x) => { if (typeof x === 'string' && x.includes('=')) strings.push(x); });
    }
  }
  for (const str of strings) {
    const parts = str.split(/(?<![!<>=])=(?!=)/);
    for (let j = 1; j < parts.length; j++) {
      if (!numbersIn(parts[j]).includes(eNumber)) continue;
      const expr = cleanArithmeticLHS(parts[j - 1]);
      if (!expr || !/[+\-*/^]/.test(expr)) continue;
      let val;
      try {
        parseExpr(expr);
        if (exprNames(expr).some((n) => !(n in scope))) continue;
        const lits = numbersIn(expr);
        if (!lits.every((lit) => matchNumber(lit, nonOptionValues).ok)) continue;
        val = evalExpr(expr, scope);
      } catch { continue; }
      if (Number.isFinite(val) && matchNumber(eNumber, [{ value: val }]).ok) return { expr, value: val };
    }
  }
  return null;
}

/**
 * Deterministic board repairs keyed on validator error codes (`e.code`), applied before any LLM repair call.
 */
export function fixBoard(plan, bi, report, { values = [], verified = null, options = plan.source?.options || [], scope = null, preserve = false, streaming = false, acceptedBoards, cueRecovery = false } = {}) {
  const board = plan.boards[bi], fixes = [], dropped = new Set(), insertions = [];
  if (!board || typeof board !== 'object') return fixes;
  const beats = Array.isArray(board.beats) ? board.beats : [];
  for (const [ki, beat] of beats.entries()) {
    if (!Array.isArray(beat?.show)) continue;
    for (let si = beat.show.length - 1; si >= 0; si--) {
      const figure = beat.show[si];
      const path = `boards[${bi}].beats[${ki}].show[${si}] (figure)`;
      if (figure?.type !== 'figure' || !Array.isArray(figure.items) || !figure.items.length
        || Object.keys(figure).some((key) => !['type', 'id', 'side', 'at', 'items'].includes(key))
        || !report.errors.some((e) => e.path === path || e.path.startsWith(`${path}.`))) continue;
      const { items, id, side, at } = figure;
      if (at !== undefined && typeof at !== 'string') continue;
      if (!items.every((item) => item && !Array.isArray(item) && !item.side && !item.at)) continue;
      if (items.length === 1 && (Object.hasOwn(COMPONENTS, items[0].type) || Object.hasOwn(BLOCKS, items[0].type) && items[0].type !== 'figure')) {
        if (id && items[0].id && id !== items[0].id) continue;
      } else if (items.length > 1 && !id && items.every((item) => Object.hasOwn(BLOCKS, item.type) && item.type !== 'figure')) {
        // Standalone display blocks cannot be rendered as components.
      } else continue;
      beat.show.splice(si, 1, ...items.map((item) => ({ ...(id && { id }), ...item, ...(side && { side }), ...(at && { at }) })));
      fixes.push(`${path}: moved existing blocks out of the figure`);
    }
  }
  if (fixes.length) return fixes;
  const evalScope = scope ? { ...scope } : (() => {
    const s = {};
    for (const [k, f] of Object.entries(plan.facts || {})) if (typeof f?.value === 'number') s[k] = f.value;
    for (const [k, v] of Object.entries(plan.computed || {})) if (typeof v === 'number' && !(k in s)) s[k] = v;
    for (const d of [...(Array.isArray(plan.derived) ? plan.derived : []), ...plan.boards.slice(0, bi + 1).flatMap((b) => b?.derived || [])]) {
      if (d?.name && typeof d.expr === 'string') try { const v = evalExpr(d.expr, s); if (Number.isFinite(v)) s[d.name] = v; } catch {}
    }
    return s;
  })();
  const nonOptionValues = values.filter((v) => !v.option);
  const fix = (path, what) => fixes.push(`${path}: ${what}`);
  const beatOf = (path) => { const m = /^boards\[\d+\]\.beats\[(\d+)\]/.exec(path); return m ? board.beats[Number(m[1])] : null; };
  const ids = boardIds(board);
  const reserved = new Set(ids.keys());
  for (const beat of beats) {
    for (const block of Array.isArray(beat?.show) ? beat.show : []) if (block?.id) reserved.add(block.id);
    for (const cue of Array.isArray(beat?.cues) ? beat.cues : []) if (typeof cue?.target === 'string') reserved.add(cue.target.split('.')[0]);
  }
  const optionBlocks = [...ids].filter(([, t]) => t.kind === 'options').map(([id]) => id);
  let movedDerived = false;

  for (const e of report.errors) {
    const { path, code } = e;
    if (cueRecovery && /\.cues\[\d+\]/.test(path)
      && ['AT_NOT_IN_SAY', 'UNKNOWN_ID', 'UNKNOWN_PART', 'NO_PARTS', 'REVEAL_NEEDS_PART', 'OPTION_CUE_INVALID'].includes(code)) continue;
    if (code === 'UNKNOWN_FIELD' && e.field === 'derived' && /^boards\[\d+\]\.beats\[\d+\]$/.test(path)) {
      const beat = beatOf(path);
      const entries = beat?.derived;
      if (!isDerivedList(entries) || (board.derived !== undefined && !isDerivedList(board.derived))) continue;
      const names = new Set([...Object.keys(evalScope), ...(board.derived || []).map((entry) => entry.name)]);
      if (entries.some(({ name }) => { if (names.has(name)) return true; names.add(name); return false; })) continue;
      const derivedScope = { ...evalScope };
      if (addDerived(entries, derivedScope, [], () => path).length) continue;
      if (entries.length) (board.derived ||= []).push(...entries);
      Object.assign(evalScope, derivedScope);
      delete beat.derived;
      movedDerived ||= entries.length > 0;
      fix(path, 'moved derived entries to the board');
    } else if (code === 'MISSING_ID' || (code === 'MISSING_FIELD' && e.field === 'id' && /\.show\[\d+\].*\.items\[\d+\]$/.test(path))) {
      const block = objectAt(plan, path);
      if (!COMPONENTS[block?.type] || block.id !== undefined) continue;
      let n = 1;
      while (reserved.has(`${block.type}${n}`)) n++;
      block.id = `${block.type}${n}`;
      reserved.add(block.id);
      fix(path, `assigned id "${block.id}"`);
    } else if (code === 'COLUMN_FULL') {
      // Everything fits in two columns: the board's blocks, in the order they appear, fill the left one and then the right.
      const blocks = beats.flatMap((beat) => (Array.isArray(beat?.show) ? beat.show : [])).filter((b) => b && typeof b === 'object');
      const loads = blocks.map(blockLoad), total = loads.reduce((a, b) => a + b, 0);
      let best = -1, bestMax = Infinity, left = 0;
      for (let k = 1; k < blocks.length; k++) {
        left += loads[k - 1];
        const m = Math.max(left, total - left);
        if (m <= bestMax) { bestMax = m; best = k; }
      }
      if (best < 0 || bestMax > COLUMN_LOAD) continue;
      blocks.forEach((b, i) => { if (i < best) delete b.side; else b.side = 'right'; });
      fix(path, `too much in one column: the last ${blocks.length - best} block(s) moved to the right column`);
    } else if (code === 'AT_NOT_IN_SAY') {
      const o = objectAt(plan, path), beat = beatOf(path);
      if (!o || !beat || typeof beat.say !== 'string') continue;
      const phrase = findPhrase(o.at, beat.say);
      if (phrase) { fix(path, `at "${o.at}" -> "${phrase}"`); o.at = phrase; }
      else if (!preserve) { fix(path, `at "${o.at}" is not said: fires when the beat starts`); delete o.at; }
    } else if (code === 'UNKNOWN_ID') {
      const cue = objectAt(plan, path);
      if (!cue?.target) continue;
      const [head, part] = cue.target.split('.');
      const same = [...ids.keys()].filter((id) => id.toLowerCase() === head.toLowerCase());
      const owners = [...ids].filter(([, t]) => t.kind === 'component' && t.parts.includes(head)).map(([id]) => id);
      const target = same.length === 1 ? [same[0], part].filter(Boolean).join('.')
        : ['answer', 'pick', 'strike'].includes(cue.do) && optionBlocks.length === 1 && /^[A-H]$/.test(part || '') ? `${optionBlocks[0]}.${part}`
          : !part && owners.length === 1 ? `${owners[0]}.${head}` : null;
      if (target) { fix(path, `target "${cue.target}" -> "${target}"`); cue.target = target; }
      else if (!preserve) { fix(path, `cue at "${cue.target}", which is not on this board, dropped`); dropped.add(cue); }
    } else if (code === 'UNKNOWN_PART') {
      const cue = objectAt(plan, path), parts = ids.get(e.head)?.parts || [];
      if (!cue?.target) continue;
      const want = String(e.part || '').toLowerCase();
      const match = parts.filter((p) => p.toLowerCase() === want || p.toLowerCase() === `el_${want}`);
      if (match.length === 1) { fix(path, `target "${cue.target}" -> "${e.head}.${match[0]}"`); cue.target = `${e.head}.${match[0]}`; }
      else if (!preserve && cue.do !== 'reveal') { fix(path, `target "${cue.target}" -> "${e.head}" (it has no such part)`); cue.target = e.head; }
      else if (!preserve) { fix(path, `reveal of "${cue.target}", which does not exist, dropped`); dropped.add(cue); }
    } else if (code === 'NO_PARTS') {
      const cue = objectAt(plan, path);
      if (!preserve && cue?.target && e.head) { fix(path, `target "${cue.target}" -> "${e.head}"`); cue.target = e.head; }
    } else if (code === 'REVEAL_NEEDS_PART') {
      const cue = objectAt(plan, path);
      if (!cue) continue;
      if (ids.get(cue.target)?.kind === 'component') {
        if (!preserve) { fix(path, 'reveal of a whole component (drawn with its block) dropped'); dropped.add(cue); }
      }
      else if (!preserve) { fix(path, 'reveal of a block is a highlight'); cue.do = 'highlight'; }
    } else if (code === 'OPTION_CUE_INVALID') {
      const cue = objectAt(plan, path);
      if (!cue) continue;
      if (cue.do === 'answer' && board.role === 'answer' && verified?.option && optionBlocks.length === 1) {
        fix(path, `target "${cue.target}" -> "${optionBlocks[0]}.${verified.option}"`);
        cue.target = `${optionBlocks[0]}.${verified.option}`;
      } else if (!preserve) { fix(path, `cue at "${cue.target}", not an option on this board, dropped`); dropped.add(cue); }
    } else if (code === 'ANSWER_CUE_WRONG') {
      if (cueRecovery && beats.some((beat) => Array.isArray(beat?.cues) && beat.cues.some((cue) => cue?.do === 'answer'))) continue;
      const done = (!preserve || !e.actual) && answerCue(board, e.expected, options);
      if (done) fix(path, done);
    } else if (code === 'UNKNOWN_FIELD' && path === `boards[${bi}]` && e.field === 'pause') {
      const last = beats.at(-1);
      if (!last || typeof last !== 'object' || last.pause !== undefined
        || !Number.isFinite(board.pause) || board.pause < 0 || board.pause > 15) continue;
      const style = effectiveStyle(plan.style, plan.options);
      const laterRequiredRole = Object.keys(style?.required || {}).some((role) => style.ranks[role][0] > style.ranks[board.role]?.[0]);
      if (board.pause && (streaming ? !laterRequiredRole : bi === plan.boards.length - 1)) continue;
      if (board.pause) {
        const pauseBoards = acceptedBoards ? [...acceptedBoards, board] : plan.boards;
        const used = pauseBoards.reduce((sum, b) => sum + (Array.isArray(b?.beats) ?
          b.beats.filter((beat) => typeof beat?.pause === 'number' && beat.pause > 0).length : 0), 0);
        if (used >= (style?.pauses[1] ?? 0)) continue;
      }
      last.pause = board.pause;
      delete board.pause;
      fix(path, 'pause moved to the end of the last beat');
    } else if (code === 'UNKNOWN_FIELD' && path === `boards[${bi}]` && e.field === 'cues' && Array.isArray(board.cues)) {
      if (!Array.isArray(board.beats) || !board.beats.length) continue;
      const moves = board.cues.map((cue) => {
        const k = board.beats.findIndex((b) => cue?.at && typeof b?.say === 'string' && shownText(b.say).toLowerCase().includes(String(cue.at).toLowerCase()));
        return [board.beats[k >= 0 ? k : board.beats.length - 1], cue];
      });
      if (moves.some(([into]) => !into || typeof into !== 'object' || (into.cues !== undefined && !Array.isArray(into.cues)))) continue;
      for (const [into, cue] of moves) (into.cues ||= []).push(cue);
      fix(path, `${board.cues.length} cue(s) moved into the beats`);
      delete board.cues;
    } else if (code === 'UNKNOWN_FIELD' && e.field === 'at' && /^boards\[\d+\]\.beats\[\d+\]$/.test(path)) {
      const beat = beatOf(path);
      if (!beat || typeof beat.at !== 'string') continue;
      delete beat.at; // a cue's timing written on the beat: the beat starts when its narration does
      fix(path, 'unknown field "at" dropped from the beat');
    } else if (code === 'UNKNOWN_FIELD' && /\.show\[\d+\]/.test(path)) {
      const o = objectAt(plan, path), field = e.field;
      if (!o || typeof o !== 'object' || !(field in o)) continue;
      const value = o[field];
      if (field === 'colour' && !o.color) o.color = value;
      const item = /^(boards\[\d+\]\.beats\[\d+\])\.show\[(\d+)\] \(\w+\)(?:\.items\[\d+\] \(\w+\))?$/.exec(path);
      if (item && COMPONENTS[o.type] && typeof value === 'string' && value.trim() && SHORT_TEXT_FIELDS.includes(field)) {
        const show = objectAt(plan, item[1]).show, top = show[Number(item[2])];
        insertions.push({ show, at: Number(item[2]) + 1, block: { type: 'text', text: value, ...(top.side && { side: top.side }) } });
        fix(path, `"${field}" shown as a text block under it`);
      } else if (preserve && value !== '' && value != null && !(field === 'colour' && o.color === value)) continue;
      else fix(path, `unknown field "${field}" dropped`);
      delete o[field];
    } else if (code === 'BAD_ENUM') {
      const key = /\.(\w+)$/.exec(path)?.[1], o = key && objectAt(plan, path.slice(0, -key.length - 1));
      const allowed = Array.isArray(e.allowed) ? e.allowed : [];
      const value = typeof o?.[key] === 'string' ? o[key].toLowerCase() : null;
      const hits = value ? allowed.filter((a) => value.includes(String(a).toLowerCase())) : [];
      if (hits.length === 1) { fix(path, `"${o[key]}" -> "${hits[0]}"`); o[key] = hits[0]; }
    } else if (e.number && !matchNumber(e.number, nonOptionValues).ok) {
      const verifiedLHS = verifyEquationLHS(board, e.number, nonOptionValues, evalScope);
      if (verifiedLHS) {
        let vk = 0;
        while (`_v${vk}` in evalScope) vk++;
        const name = `_v${vk}`;
        if (board.derived !== undefined && !Array.isArray(board.derived)) continue;
        (board.derived ||= []).push({ name, expr: verifiedLHS.expr });
        evalScope[name] = verifiedLHS.value;
        const entry = { name, value: verifiedLHS.value };
        values.push(entry);
        nonOptionValues.push(entry);
        fix(path, `${e.number} verified from ${verifiedLHS.expr}`);
      }
    }
  }
  for (const x of insertions.sort((a, b) => b.at - a.at)) x.show.splice(x.at, 0, x.block);
  if (dropped.size) for (const k of beats) if (Array.isArray(k?.cues)) k.cues = k.cues.filter((c) => !dropped.has(c));
  if (movedDerived) {
    for (const change of resolveInlineCalc(board, evalScope)) fix('boards[' + bi + ']', 'inline calc: ' + change);
  }
  return fixes;
}

function answerCue(board, letter, options) {
  if (!Array.isArray(board.beats) || !board.beats.length || board.beats.some((beat) =>
    !beat || typeof beat.say !== 'string' ||
    (beat.show !== undefined && !Array.isArray(beat.show)) ||
    (beat.cues !== undefined && !Array.isArray(beat.cues)) ||
    beat.cues?.some((cue) => cue?.do === 'answer' && typeof cue.target !== 'string'))) return null;
  const cues = board.beats.flatMap((k) => (k.cues || []).filter((c) => c?.do === 'answer'));
  const named = (L) => board.beats.findIndex((k) => typeof k.say === 'string' && new RegExp(`\\b(?:option|answer is|answer|choice)\\s+${L}\\b`, 'i').test(shownText(k.say)));
  const blocks = board.beats.flatMap((k, ki) => (k.show || []).filter((b) => b?.type === 'options' && b.id).map((b) => [ki, b]));
  if (blocks.length > 1) return null;
  const wrong = cues.map((c) => c.target?.split('.')[1]).find((L) => L && L !== letter);
  if (wrong && named(wrong) >= 0) return null;
  let id = blocks[0]?.[1].id, ki = blocks[0]?.[0];
  if (!id) {
    if (!options?.length) return null;
    const taken = boardIds(board);
    id = ['o', 'opts', 'options'].find((x) => !taken.has(x));
    ki = 0;
    (board.beats[0].show ||= []).push({ type: 'options', id, items: [...options] });
  }
  for (const k of board.beats) if (k.cues) k.cues = k.cues.filter((c) => c?.do !== 'answer');
  const k = named(letter) >= 0 ? named(letter) : ki;
  const at = shownText(board.beats[k].say || '').match(new RegExp(`\\b(?:option|choice)\\s+${letter}\\b`, 'i'))?.[0];
  (board.beats[k].cues ||= []).push({ do: 'answer', target: `${id}.${letter}`, ...(at && { at }) });
  return `${wrong ? `the answer cue picked ${wrong}; ` : ''}answer cue on ${id}.${letter}${blocks.length ? '' : ' (the options shown first)'}`;
}

function compareOpenAnswer(text, verified) {
  const match = /^(?:[\p{L} ]+=\s*)?([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:[eE]([+-]?\d+))?(?:\s*([\p{L}°%][\p{L}°% /·^²³-]*))?$/u
    .exec(text.replace(/−/g, '-').trim());
  if (!match) return null;
  const [, mantissa, power, unit] = match;
  if (unit && !sameUnit(unit, verified.unit)) return null;
  const exponent = Number(power || 0), places = (mantissa.split('.')[1] || '').length;
  const value = Number(mantissa.replace(/,/g, '')) * 10 ** exponent;
  const tolerance = 0.5 * 10 ** (exponent - places);
  return Number.isFinite(value) && tolerance > 0 ? Math.abs(value - verified.value) <= tolerance * 1.0001 : null;
}

/** Validates a board and checks its answer against the solver's result. */
export function checkBoard(plan, bi, ctx, verified) {
  let r = validateBoard(plan, bi, ctx);
  if (renameFields(plan, r).length) r = validateBoard(plan, bi, ctx);
  const board = plan.boards[bi];
  if (board?.role === 'answer' && verified?.option) {
    const wrong = (Array.isArray(board.beats) ? board.beats : []).flatMap((beat) => Array.isArray(beat?.cues) ? beat.cues : [])
      .filter((cue) => cue?.do === 'answer' && typeof cue.target === 'string')
      .map((cue) => cue.target.split('.')[1]).find((letter) => letter && letter !== verified.option);
    if (!wrong && r.answerCue?.letter === verified.option) return r;
    r.errors.push({
      code: 'ANSWER_CUE_WRONG',
      expected: verified.option,
      actual: wrong,
      path: `boards[${bi}]`,
      message: wrong ? `the answer cue picks ${wrong}, but the verified answer is ${verified.option}`
        : `the answer board must pick the verified answer ${verified.option} with an "answer" cue`,
      fix: `{ "do": "answer", "target": "<options id>.${verified.option}" }`,
    });
  }
  if (board?.role === 'answer' && !verified?.option && Number.isFinite(verified?.value)) {
    const beats = plan.boards[bi].beats;
    if (!Array.isArray(beats)) return r;
    const boxes = beats.flatMap((beat) => Array.isArray(beat?.show) ? beat.show : [])
      .filter((b) => b?.type === 'box' && b.kind === 'answer');
    const expected = `${verified.value}${verified.unit ? ` ${verified.unit}` : ''}`;
    const comparisons = boxes.map((box) => typeof box.text === 'string' ? compareOpenAnswer(box.text, verified) : null);
    if (!boxes.length || comparisons.includes(false)) {
      r.errors.push({ code: 'ANSWER_VALUE_WRONG', path: `boards[${bi}]`,
        message: `the answer box must show the verified answer ${expected}`, fix: 'show the verified result in a box with kind "answer"' });
    }
    if (comparisons.includes(null)) {
      r.warnings.push({ code: 'ANSWER_VALUE_UNVERIFIED', path: `boards[${bi}]`,
        message: `could not compare the answer box with the verified answer ${expected}` });
    }
  }
  // A topic lesson's worked example: a result it boxes is the computed one.
  if (board?.role === 'example' && Number.isFinite(verified?.value)) {
    const wrong = (Array.isArray(board.beats) ? board.beats : []).flatMap((beat) => Array.isArray(beat?.show) ? beat.show : [])
      .some((b) => b?.type === 'box' && b.kind === 'answer' && typeof b.text === 'string' && compareOpenAnswer(b.text, verified) === false);
    if (wrong) r.errors.push({ code: 'ANSWER_VALUE_WRONG', path: `boards[${bi}]`,
      message: `the example's answer box must show the computed result ${verified.value}${verified.unit ? ` ${verified.unit}` : ''}`,
      fix: 'show the computed result in the box with kind "answer"' });
  }
  return r;
}

/** Runs deterministic board fixes up to 3 rounds before falling back to an LLM repair call. */
export function settleBoard(plan, bi, ctx, verified, { preserve = false, streaming = false, acceptedBoards, cueRecovery = false } = {}) {
  const cueChanges = cueRecovery ? recoverBoardCues(plan.boards[bi], bi, { invalidTargetsOnly: true }) : [];
  let report = checkBoard(plan, bi, ctx, verified);
  const fixes = [];
  for (let round = 0; round < 3 && report.errors.length; round++) {
    const values = ctx?.known ? [...ctx.known.values] : [];
    const scope = ctx?.known ? { ...ctx.known.scope } : {};
    if (ctx?.known) addDerived(plan.boards[bi]?.derived, scope, values, () => '');
    const done = fixBoard(plan, bi, report, { values, verified, scope, preserve, streaming, acceptedBoards, cueRecovery });
    if (!done.length) break;
    fixes.push(...done);
    report = checkBoard(plan, bi, ctx, verified);
  }
  const recovered = cueRecovery ? recoverBoardCues(plan.boards[bi], bi) : [];
  if (recovered.length) {
    cueChanges.push(...recovered);
    report = checkBoard(plan, bi, ctx, verified);
  }
  return { report, fixes, cueChanges };
}

/** Repairs an unclosed JSON list before an object key ('"show":[{...},"cues":[]}]}]}'). */
export function closeLists(s) {
  const stack = [];
  let out = '', changed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) if (s[j] === '\\') j++;
      if (stack.at(-1) === '[' && /^\s*:/.test(s.slice(j + 1))) {
        const k = out.search(/,\s*$/);
        if (k < 0) return null;
        out = `${out.slice(0, k)}]${out.slice(k)}`;
        stack.pop();
        changed = true;
      }
      out += s.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') {
      stack.pop();
      if (!stack.length && changed && /^[\s\]}]*$/.test(s.slice(i + 1))) return out + c;
    }
    out += c;
  }
  return changed ? out : null;
}
