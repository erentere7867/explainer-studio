// Post-validation deterministic board repairs (keyed on validator error codes), board settlement,
// and JSON unclosed-list repair. Re-exports normalization and speech helpers for existing callers.
import { LETTERS } from '../shared/text.mjs';
import { inUnit } from '../shared/units.mjs';
import { COMPONENTS, evalExpr, exprNames, parseExpr, partNames } from './components.mjs';
import { closing, eachString, findPhrase, objectAt, renameFields } from './normalize.mjs';
import { addDerived, matchNumber, numbersIn, snapNumber } from './numbers.mjs';
import { shownText, validateBoard } from './validate.mjs';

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
    } else if (b.type === 'options' && b.id) ids.set(b.id, { kind: 'options', letters: (b.items || []).map((_, k) => LETTERS[k]) });
    else if (b.id) ids.set(b.id, { kind: 'block' });
    for (const m of JSON.stringify(b).matchAll(/\{[a-z]*#([\w-]+)\|/g)) ids.set(m[1], { kind: 'phrase' });
  };
  for (const k of board.beats || []) for (const b of k.show || []) (b?.type === 'figure' ? b.items || [] : [b]).forEach(add);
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
  for (const beat of board.beats || []) {
    for (const blk of beat.show || []) {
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
export function fixBoard(plan, bi, report, { values = [], verified = null, options = plan.source?.options || [], scope = null } = {}) {
  const board = plan.boards[bi], fixes = [], dropped = new Set(), insertions = [];
  const evalScope = scope ? { ...scope } : (() => {
    const s = {};
    for (const [k, f] of Object.entries(plan.facts || {})) if (typeof f?.value === 'number') s[k] = f.value;
    for (const [k, v] of Object.entries(plan.computed || {})) if (typeof v === 'number' && !(k in s)) s[k] = v;
    for (const d of [...(plan.derived || []), ...(plan.boards || []).slice(0, bi + 1).flatMap((b) => b?.derived || [])]) {
      if (d?.name && typeof d.expr === 'string') try { const v = evalExpr(d.expr, s); if (Number.isFinite(v)) s[d.name] = v; } catch {}
    }
    return s;
  })();
  const nonOptionValues = values.filter((v) => !v.option);
  const fix = (path, what) => fixes.push(`${path}: ${what}`);
  const beatOf = (path) => { const m = /^boards\[\d+\]\.beats\[(\d+)\]/.exec(path); return m ? board.beats[Number(m[1])] : null; };
  const ids = boardIds(board);
  const optionBlocks = [...ids].filter(([, t]) => t.kind === 'options').map(([id]) => id);

  for (const e of report.errors) {
    const { path, code } = e;
    if (code === 'AT_NOT_IN_SAY') {
      const o = objectAt(plan, path), beat = beatOf(path);
      if (!o || !beat || typeof beat.say !== 'string') continue;
      const phrase = findPhrase(o.at, beat.say);
      if (phrase) { fix(path, `at "${o.at}" -> "${phrase}"`); o.at = phrase; }
      else { fix(path, `at "${o.at}" is not said: fires when the beat starts`); delete o.at; }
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
      else { fix(path, `cue at "${cue.target}", which is not on this board, dropped`); dropped.add(cue); }
    } else if (code === 'UNKNOWN_PART') {
      const cue = objectAt(plan, path), parts = ids.get(e.head)?.parts || [];
      if (!cue?.target) continue;
      const want = String(e.part || '').toLowerCase();
      const match = parts.filter((p) => p.toLowerCase() === want || p.toLowerCase() === `el_${want}`);
      if (match.length === 1) { fix(path, `target "${cue.target}" -> "${e.head}.${match[0]}"`); cue.target = `${e.head}.${match[0]}`; }
      else if (cue.do !== 'reveal') { fix(path, `target "${cue.target}" -> "${e.head}" (it has no such part)`); cue.target = e.head; }
      else { fix(path, `reveal of "${cue.target}", which does not exist, dropped`); dropped.add(cue); }
    } else if (code === 'NO_PARTS') {
      const cue = objectAt(plan, path);
      if (cue?.target && e.head) { fix(path, `target "${cue.target}" -> "${e.head}"`); cue.target = e.head; }
    } else if (code === 'REVEAL_NEEDS_PART') {
      const cue = objectAt(plan, path);
      if (!cue) continue;
      if (ids.get(cue.target)?.kind === 'component') { fix(path, 'reveal of a whole component (drawn with its block) dropped'); dropped.add(cue); }
      else { fix(path, 'reveal of a block is a highlight'); cue.do = 'highlight'; }
    } else if (code === 'OPTION_CUE_INVALID') {
      const cue = objectAt(plan, path);
      if (!cue) continue;
      if (cue.do === 'answer' && board.role === 'answer' && verified?.option && optionBlocks.length === 1) {
        fix(path, `target "${cue.target}" -> "${optionBlocks[0]}.${verified.option}"`);
        cue.target = `${optionBlocks[0]}.${verified.option}`;
      } else { fix(path, `cue at "${cue.target}", not an option on this board, dropped`); dropped.add(cue); }
    } else if (code === 'ANSWER_CUE_WRONG') {
      const done = answerCue(board, e.expected, options);
      if (done) fix(path, done);
    } else if (code === 'UNKNOWN_FIELD' && path === `boards[${bi}]` && e.field === 'cues' && Array.isArray(board.cues)) {
      if (!Array.isArray(board.beats) || !board.beats.length) continue;
      for (const cue of board.cues) {
        const k = board.beats.findIndex((b) => cue?.at && typeof b?.say === 'string' && shownText(b.say).toLowerCase().includes(String(cue.at).toLowerCase()));
        const into = board.beats[k >= 0 ? k : board.beats.length - 1];
        if (into && typeof into === 'object') (into.cues ||= []).push(cue);
      }
      fix(path, `${board.cues.length} cue(s) moved into the beats`);
      delete board.cues;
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
      } else fix(path, `unknown field "${field}" dropped`);
      delete o[field];
    } else if (code === 'BAD_ENUM') {
      const key = /\.(\w+)$/.exec(path)?.[1], o = key && objectAt(plan, path.slice(0, -key.length - 1));
      const allowed = Array.isArray(e.allowed) ? e.allowed : [];
      const value = typeof o?.[key] === 'string' ? o[key].toLowerCase() : null;
      const hits = value ? allowed.filter((a) => value.includes(String(a).toLowerCase())) : [];
      if (hits.length === 1) { fix(path, `"${o[key]}" -> "${hits[0]}"`); o[key] = hits[0]; }
    } else if (code === 'UNTRACED_NUMBER' || e.number) {
      const snapped = snapNumber(e.number, values);
      const beat = beatOf(path);
      if (snapped && beat) {
        const re = new RegExp(`(?<![\\d.])${e.number.replace('.', '\\.')}(?![\\d]|\\.\\d)`, 'g');
        const si = /show\[(\d+)\]/.exec(path.slice(path.indexOf(' ')))?.[1];
        if (si === undefined) {
          beat.say = beat.say.replace(re, snapped);
          for (const o of [...(beat.cues || []), ...(beat.show || [])]) if (typeof o?.at === 'string') o.at = o.at.replace(re, snapped);
        } else eachString(beat.show[Number(si)], (x, key) => (typeof x === 'number' ? (x === Number(e.number) ? Number(snapped) : undefined)
          : key === 'at' ? undefined : x.replace(re, snapped)));
        fix(path, `${e.number} written as the computed ${snapped}`);
      } else if (!matchNumber(e.number, nonOptionValues).ok) {
        const verifiedLHS = verifyEquationLHS(board, e.number, nonOptionValues, evalScope);
        if (verifiedLHS) {
          let vk = 0;
          while (`_v${vk}` in evalScope) vk++;
          const name = `_v${vk}`;
          (board.derived ||= []).push({ name, expr: verifiedLHS.expr });
          evalScope[name] = verifiedLHS.value;
          const entry = { name, value: verifiedLHS.value };
          values.push(entry);
          nonOptionValues.push(entry);
          fix(path, `${e.number} verified from ${verifiedLHS.expr}`);
        }
      }
    }
  }
  for (const x of insertions.sort((a, b) => b.at - a.at)) x.show.splice(x.at, 0, x.block);
  if (dropped.size) for (const k of board.beats) if (Array.isArray(k.cues)) k.cues = k.cues.filter((c) => !dropped.has(c));
  return fixes;
}

function answerCue(board, letter, options) {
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

function readBoxQuantity(result) {
  const text = result.replace(/−/g, '-').replace(/\{[a-z]+(?:#[\w-]+)?\|/g, '')
    .replace(/\\(?:text|mathrm|blue|orange|green|purple|grey|yellow)\{([^{}]*)\}/g, '$1')
    .replace(/\\,\s*(?=\d{3}(?!\d))/g, ',')
    .replace(/\\(?:[,;:! ]|quad\b|qquad\b)/g, ' ').replace(/\$/g, '').trim();
  const fraction = /(?:([+-]?)\\(?:[dt]?frac)\{\s*([+-]?\d+)\s*\}\{\s*([+-]?\d+)\s*\}|([+-]?\d+)\s*\/\s*([+-]?\d+))/.exec(text);
  const decimal = /[+-]?(?:\d{1,3}(?:[, \u2009\u202f]\d{3})+(?!\d)|\d+)(?:\.\d+)?(?:(?:e|\s*(?:\\times|\\cdot|×)\s*10\s*\^\s*\{?)([+-]?\d+)\}?)?/i.exec(text);
  const useFraction = fraction && (!decimal || fraction.index <= decimal.index);
  const match = useFraction ? fraction : decimal;
  if (!match) return null;
  const unit = text.slice(match.index + match[0].length).trim()
    .replace(/\^\{([+-]?\d+)\}/g, '^$1').replace(/\s*\(\s*(?:compare|check|about)\b.*$/i, '').replace(/[}\s.]+$/, '');
  if (useFraction) {
    const value = (fraction[1] === '-' ? -1 : 1) * Number(fraction[2] ?? fraction[4]) / Number(fraction[3] ?? fraction[5]);
    return { value, unit, tolerance: Math.abs(value) * 1e-12 };
  }
  const mantissa = match[0].match(/^[+-]?[\d, \u2009\u202f]+(?:\.\d+)?/)[0].replace(/[, \u2009\u202f]/g, '');
  const exponent = Number(decimal[1] || 0), places = (mantissa.split('.')[1] || '').length;
  return { value: Number(mantissa) * 10 ** exponent, unit, tolerance: 0.5 * 10 ** (exponent - places) };
}

function matchesOpenAnswer(text, verified) {
  const result = text.split(/[✓✔]/, 1)[0];
  const shown = result.split(/\\approx\b|≈/)
    .map((part) => readBoxQuantity(part.split(/(?<![<>=])=(?![=])/).at(-1))).find(Boolean);
  if (!shown || !Number.isFinite(shown.value)) return false;
  const expected = shown.unit ? inUnit(verified, shown.unit) : verified.value;
  return expected !== null && Math.abs(shown.value - expected) <= shown.tolerance * 1.0001;
}

/** Validates a board and checks its answer against the solver's result. */
export function checkBoard(plan, bi, ctx, verified) {
  let r = validateBoard(plan, bi, ctx);
  if (renameFields(plan, r).length) r = validateBoard(plan, bi, ctx);
  if (plan.boards[bi].role === 'answer' && verified?.option && r.answerCue?.letter !== verified.option) {
    r.errors.push({
      code: 'ANSWER_CUE_WRONG',
      expected: verified.option,
      path: `boards[${bi}]`,
      message: r.answerCue ? `the answer cue picks ${r.answerCue.letter}, but the verified answer is ${verified.option}`
        : `the answer board must pick the verified answer ${verified.option} with an "answer" cue`,
      fix: `{ "do": "answer", "target": "<options id>.${verified.option}" }`,
    });
  }
  if (plan.boards[bi].role === 'answer' && !verified?.option && Number.isFinite(verified?.value)) {
    const boxes = plan.boards[bi].beats.flatMap((beat) => Array.isArray(beat?.show) ? beat.show : [])
      .filter((b) => b?.type === 'box' && b.kind === 'answer');
    const expected = `${verified.value}${verified.unit ? ` ${verified.unit}` : ''}`;
    if (!boxes.length || boxes.some((box) => typeof box.text !== 'string' || !matchesOpenAnswer(box.text, verified))) {
      r.errors.push({ code: 'ANSWER_VALUE_WRONG', path: `boards[${bi}]`,
        message: `the answer box must show the verified answer ${expected}`, fix: 'show the verified result in a box with kind "answer"' });
    }
  }
  return r;
}

/** Runs deterministic board fixes up to 3 rounds before falling back to an LLM repair call. */
export function settleBoard(plan, bi, ctx, verified) {
  let report = checkBoard(plan, bi, ctx, verified);
  const fixes = [];
  for (let round = 0; round < 3 && report.errors.length; round++) {
    const values = ctx?.known ? [...ctx.known.values] : [];
    const scope = ctx?.known ? { ...ctx.known.scope } : {};
    if (ctx?.known && plan.boards[bi].derived?.length) addDerived(plan.boards[bi].derived, scope, values, () => '');
    const done = fixBoard(plan, bi, report, { values, verified, scope });
    if (!done.length) break;
    fixes.push(...done);
    report = checkBoard(plan, bi, ctx, verified);
  }
  return { report, fixes };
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
