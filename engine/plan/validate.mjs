// Validates a lesson plan and explains every problem in a way a model can act on: where it is, what is wrong, and
// how to fix it. Errors block the build; warnings are reported (and sent back to the model) but do not block.
import Ajv from 'ajv';
import { tex, words } from '../dsl.mjs';
import { COMPONENTS, exprNames, parseExpr, partNames } from './components.mjs';
import { addDerived, checkBoardNumbers, knownValues } from './numbers.mjs';
import { LETTERS, splitMath } from '../shared/text.mjs';
import { BLOCKS, EMPHASIS_COLORS, QUANTITY_COLORS, ROLES, blockFieldSchema, effectiveStyle, planSchema } from './schema.mjs';

const ajv = new Ajv({ allErrors: true, strict: false });
const checkPlan = ajv.compile(planSchema);
const fieldCheckers = new Map();
const fieldsOf = (type) => {
  if (!fieldCheckers.has(type)) fieldCheckers.set(type, ajv.compile(blockFieldSchema(type)));
  return fieldCheckers.get(type);
};

/** Words per second of the narration, measured on the reference lesson (q01). */
const WORDS_PER_SECOND = 2.6;
const SCENE_GAP = 1.2;

export const shownText = (say) => say.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$1');
export const spokenText = (say) => say.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$2');
const norm = (s) => s.toLowerCase().replace(/[’']/g, "'").replace(/[—–-]+/g, ' ').replace(/[^a-z0-9.' ]+/g, ' ').replace(/\s+/g, ' ').trim();
const countWords = (s) => s.split(/\s+/).filter(Boolean).length;

function ajvMessages(errors, base) {
  return errors.map((e) => {
    const at = base + e.instancePath.replace(/\/(\d+)/g, '[$1]').replace(/\//g, '.');
    let msg = e.message;
    let code, meta;
    if (e.keyword === 'additionalProperties') {
      msg = `has an unknown field "${e.params.additionalProperty}"`;
      code = 'UNKNOWN_FIELD';
      meta = { field: e.params.additionalProperty };
    } else if (e.keyword === 'enum') {
      msg = `must be one of: ${e.params.allowedValues.join(', ')}`;
      code = 'BAD_ENUM';
      meta = { allowed: e.params.allowedValues };
    } else if (e.keyword === 'propertyNames') {
      msg = `colour key names must be ${QUANTITY_COLORS.join(', ')}`;
      code = 'BAD_COLOR_KEY';
    } else if (e.keyword === 'required') {
      msg = `is missing the required field "${e.params.missingProperty}"`;
      code = 'MISSING_FIELD';
      meta = { field: e.params.missingProperty };
    }
    return { path: at || '(plan)', message: msg, ...(code && { code }), ...meta };
  });
}

/** Texts written on the board by a block (for markup, colour and TeX checks). */
function blockTexts(b) {
  switch (b.type) {
    case 'text': case 'heading': case 'note': return [b.text];
    case 'list': case 'options': return b.items || [];
    case 'box': return [b.title, b.text];
    case 'table': return (b.rows || []).flat();
    default: return [];
  }
}

export function cueTargetIndex(board) {
  const ids = new Map();
  const add = (id, target) => ids.set(id, ids.has(id) ? { kind: 'broken' } : target);
  const visit = (block, inFigure = false) => {
    if (!block || typeof block !== 'object') return;
    const { type, id, side, at, ...fields } = block;
    if (type === 'figure' && !inFigure) {
      if (fieldsOf(type)(fields)) fields.items.forEach((item) => visit(item, true));
      return;
    }
    const component = Object.hasOwn(COMPONENTS, type);
    if (inFigure ? !component : !component && !Object.hasOwn(BLOCKS, type)) return;
    const hasId = typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(id);
    if (!fieldsOf(type)(fields)) {
      if (hasId) add(id, { kind: 'broken' });
      return;
    }
    if (component) {
      if (hasId) {
        let parts = [];
        try { parts = partNames(type, fields); } catch {}
        add(id, { kind: 'component', parts, bare: !inFigure });
      }
    } else {
      if (hasId) add(id, type === 'options' ? { kind: 'options', letters: fields.items.map((_, k) => LETTERS[k]) } : { kind: 'block' });
      for (const t of blockTexts(block)) for (const m of t.matchAll(/\{[a-z]*#([\w-]+)\|/g)) add(m[1], { kind: 'phrase' });
    }
  };
  for (const beat of Array.isArray(board?.beats) ? board.beats : []) {
    for (const block of Array.isArray(beat?.show) ? beat.show : []) visit(block);
  }
  return ids;
}

/** Every component colour parameter, wherever it is nested. */
function componentColors(params, out = []) {
  if (Array.isArray(params)) params.forEach((p) => componentColors(p, out));
  else if (params && typeof params === 'object') {
    for (const [k, v] of Object.entries(params)) {
      if ((k === 'color' || k === 'gas_color') && typeof v === 'string') out.push(v);
      else componentColors(v, out);
    }
  }
  return out;
}

/** An instruction to the voice at the start of a beat ("Say warmly:", "Read slowly and clearly:", "Speak in a calm voice:"),
 * which text-to-speech reads aloud; not a sentence to the student ("Read the coefficients aloud: two permanganate..."). */
export const STAGE_DIRECTION = /^\s*(?:say|read|speak)(?: (?:it|this|that|the following))?(?:,? (?:and )?(?:\w+ly|aloud|with (?:enthusiasm|energy|emphasis|feeling|a smile)|in an? [\w -]{1,25}(?:tone|voice)))+\s*:/i;

const SYMBOLS = /[Δ∆×÷≈→←⇒⇌²³⁻⁺°µμ±≤≥≠√∑∫πθλ₀₁₂₃₄₅₆₇₈₉]/;

const boardSchema = planSchema.properties.boards.items;
const checkBoardShape = ajv.compile(boardSchema);
export const isDerivedList = ajv.compile(boardSchema.properties.derived);
const headerSchema = { ...planSchema, required: planSchema.required.filter((k) => k !== 'boards'),
  properties: Object.fromEntries(Object.entries(planSchema.properties).filter(([k]) => k !== 'boards')) };
const checkHeaderShape = ajv.compile(headerSchema);

/**
 * What every board check needs to know about the lesson: the style, the colour key, the key sentence and the values
 * numbers may trace to. A streamed lesson builds it from the header line (and the question board's colours).
 */
export function lessonContext(plan) {
  const style = effectiveStyle(plan.style, plan.options);
  const declared = new Set([...Object.keys(plan.colors || {}), ...EMPHASIS_COLORS]);
  const known = (plan.facts || plan.computed) ? knownValues(plan) : null;
  return { style, declared, key: norm(plan.key_sentence || ''), known, colors: Object.keys(plan.colors || {}) };
}

/** The header of a streamed lesson (everything but the boards). */
export function validateHeader(header) {
  const errors = [];
  if (!checkHeaderShape(header)) for (const e of ajvMessages(checkHeaderShape.errors, 'header')) errors.push(e);
  return { ok: !errors.length, errors, warnings: [] };
}

/**
 * The checks local to one board: structure, blocks and components, ids and cue targets, narration hazards, TeX,
 * colours and numbers. Returns its errors and warnings and what the lesson-wide checks need (words, pauses, key
 * sentence count, the answer cue).
 */
/** A rough height of a block, in lines of board writing. */
export const blockLoad = (blk) => (COMPONENTS[blk?.type] || ['figure', 'sketch', 'diagram', 'field'].includes(blk?.type) ? 4
  : blk?.type === 'code' ? 1 + (blk.lines?.length || 0) / 3 : blk?.type === 'table' ? 1 + (blk.rows?.length || 0) / 2
  : blk?.type === 'list' ? 0.7 * (blk.items?.length || 1) : blk?.type === 'box' ? 1.5 : 1);
export const COLUMN_LOAD = 7;

export function validateBoard(plan, bi, ctx = lessonContext(plan)) {
  const errors = [], warnings = [];
  const err = (path, message, fix, extra) => errors.push({ path, message, fix, ...extra });
  const warn = (path, message, fix) => warnings.push({ path, message, fix });
  const board = plan.boards?.[bi];
  const bpath = `boards[${bi}]`;
  const res = { errors, warnings, held: new Set(), words: 0, pauses: 0, pauseSecs: 0, keyCount: 0, answerCue: null };
  if (!checkBoardShape(board) || !board.beats.every((b) => b && typeof b === 'object')) {
    if (checkBoardShape.errors) for (const e of ajvMessages(checkBoardShape.errors, bpath)) errors.push(e);
    else err(bpath, 'malformed beats');
    return res;
  }
  const { style, declared } = ctx;
  const checkColor = (path, c) => {
    if (!declared.has(c)) err(path, `uses colour "${c}", which the colour key does not define`,
      `add "${c}": "<what it stands for>" to "colors", or use a colour that is already in the key (${ctx.colors.join(', ')})`);
  };
  const checkMarkup = (path, s) => {
    if (/\{\{[^{}]+\}\}/.test(s.replace(/\$[^$]*\$/g, ''))) {
      err(path, 'unresolved inline calculation', 'use a known expression in the placeholder or write the computed value');
    }
    for (const m of s.matchAll(/\{([a-z]+)(?:#[\w-]+)?\|/g)) checkColor(path, m[1]);
    for (const m of s.matchAll(/\\(blue|orange|green|purple|grey)\{/g)) checkColor(path, m[1]);
    try { words(s); } catch (e) { err(path, `TeX error: ${e.message.split('\n')[0]}`, 'fix the $...$ maths (balanced braces, valid commands; \\ce{} for chemistry)'); }
  };
  const ids = new Map(); // id -> { kind, parts?, letters? }
  const invalidBlocks = new Set();
  const addId = (path, id, info) => {
    if (ids.has(id)) err(path, `id "${id}" is used twice on this board`, 'give every block, component and highlightable phrase on a board its own id');
    ids.set(id, info);
  };
  let blocks = 0, boardWords = 0, boardPause = 0;
  const load = { L: 0, R: 0 }; // a rough height of each column, in lines of board writing
  board.beats.forEach((beat, ki) => {
    const kpath = `${bpath}.beats[${ki}]`;
    (beat.show || []).forEach((blk, si) => {
      const path = `${kpath}.show[${si}] (${blk.type})`;
      blocks++;
      const col = blk.side === 'right' ? 'R' : 'L';
      load[col] += blockLoad(blk);
      const checkBlock = (b, p, inFigure) => {
        const { type, id, side, at, ...fields } = b;
        const isComponent = !!COMPONENTS[type];
        if (!BLOCKS[type] && !isComponent) { err(p, `unknown block type "${type}"`); return; }
        if (inFigure && !isComponent) { err(p, `a figure can only hold components, not "${type}"`); return; }
        if (inFigure && (side || at)) err(p, 'items inside a figure cannot have side or at', 'put side/at on the figure block itself');
        const check = fieldsOf(type);
        if (!check(fields)) {
          invalidBlocks.add(b);
          for (const e of ajvMessages(check.errors, p)) errors.push({ ...e, ...(isComponent && { fix: `see the ${type} example in the catalogue` }) });
          // Register the id anyway, so cues pointing at it do not produce follow-on errors.
          if (id && !ids.has(id)) ids.set(id, { kind: 'broken' });
          return;
        }
        if ((isComponent || type === 'options') && !id) err(p, `a ${type} block needs an id`, 'cues point at it by id', { code: 'MISSING_ID' });
        if (id !== undefined && !/^[A-Za-z][A-Za-z0-9_]*$/.test(id)) err(p, `id "${id}" must be letters, digits and _ starting with a letter`);
        if (isComponent) {
          let parts = [];
          try { parts = partNames(type, fields); } catch (e) { err(p, `cannot draw: ${e.message}`); }
          for (const x of COMPONENTS[type].check?.(fields) || []) err(p, x.message, x.fix); // the component's own rules
          if (type === 'graph') for (const c of fields.curves || []) {
            if (!c.expr && !c.data) err(p, `curve "${c.id}" needs expr or data`);
            if (c.expr) {
              try { parseExpr(c.expr); } catch (e) { err(p, e.message); }
              const other = exprNames(c.expr).filter((n) => n !== 'x');
              if (other.length) err(p, `curve "${c.id}" uses ${other.join(', ')}; a curve is a function of x only`, 'write the numbers into the expression');
            }
          }
          if (type === 'number_line') {
            const ticks = (fields.max - fields.min) / fields.step;
            if (!(fields.max > fields.min)) err(p, 'max must be greater than min');
            else if (ticks > 40) err(p, `${Math.round(ticks)} ticks are too many to read`, `use a step of at least ${+((fields.max - fields.min) / 40).toPrecision(2)} (or narrow min–max)`);
            const outside = [...(fields.points || []).map((x) => x.value), ...(fields.intervals || []).flatMap((x) => [x.from, x.to]), ...(fields.hops || []).flatMap((x) => [x.from, x.to])]
              .filter((v) => v < fields.min || v > fields.max);
            if (outside.length) err(p, `values outside min–max: ${outside.join(', ')}`, 'widen min–max so every marked value is on the line');
          }
          if (type === 'graph' && (!(fields.x[1] > fields.x[0]) || !(fields.y[1] > fields.y[0]))) err(p, 'x and y ranges must be [low, high]');
          if (type === 'energy_flow' && new Set(fields.flows.map((f) => f.side)).size < fields.flows.length) err(p, 'two flows on the same side', 'one flow per side (left, right)');
          if (id) addId(p, id, { kind: 'component', type, parts });
          for (const c of componentColors(fields)) checkColor(p, c);
          for (const s of JSON.stringify(fields).match(/"(label|note|title|subtitle|caption|body|edge|row|layer|stack)":"([^"]*)"/g) || []) {
            if (/\$|\\/.test(s)) err(p, `drawing labels are plain text: ${s}`, 'write symbols directly (ΔV, m³, °C) without $ or backslashes');
          }
        } else {
          if (id) addId(p, id, type === 'options' ? { kind: 'options', letters: (fields.items || []).map((_, k) => LETTERS[k]) } : { kind: 'block' });
          for (const t of blockTexts(b)) {
            checkMarkup(p, t);
            for (const m of t.matchAll(/\{[a-z]*#([\w-]+)\|/g)) addId(p, m[1], { kind: 'phrase' });
            // Outside $...$ a TeX command is shown as typed ("\ce{CaC2O4" on the board).
            const raw = splitMath(t).filter((_, i) => i % 2 === 0).join(' ').match(/\\[A-Za-z]+/);
            if (raw) err(p, `"${raw[0]}" outside $...$ is shown as typed`, 'write maths and chemistry inside $...$, e.g. $\\ce{CO2}$ or $\\Delta H$');
          }
          if (type === 'math') {
            try { tex(fields.tex, true); } catch (e) { err(p, `TeX error: ${e.message.split('\n')[0]}`, 'fix the equation; \\ce{} for chemistry, \\blue{} etc. for colours'); }
            // KaTeX shows board markup as typed ("yellow|m_O").
            const markup = /\{[a-z]+(?:#[\w-]+)?\|/.exec(fields.tex);
            if (markup) err(p, `board markup "${markup[0]}" inside maths is shown as typed`, 'colour a term with \\blue{...} (\\orange, \\green, \\purple, \\grey, \\yellow)');
            for (const m of fields.tex.matchAll(/\\(blue|orange|green|purple|grey)\{/g)) checkColor(p, m[1]);
            // Visible characters: about 70 fit across a wide board, about 44 in one column of a split board.
            const visible = fields.tex.replace(/\\[a-zA-Z]+|[{}\s^_]/g, '').length;
            const split = board.layout === 'split' || board.layout === 'half' || board.beats.some((k) => (k.show || []).some((x) => x.side === 'right'));
            if (visible > (split ? 44 : 70)) warn(p, `long equation (${visible} characters) for a ${split ? 'split-board column' : 'wide board'}; it will be shrunk or overflow`, 'split it across two math blocks');
          }
        }
        if (at && !shownText(beat.say).toLowerCase().includes(at.toLowerCase())) {
          err(p, `"at": "${at}" is not in this beat's narration`, 'use words copied exactly from "say"', { code: 'AT_NOT_IN_SAY', at });
        }
      };
      if (blk.type === 'figure') {
        const { type, side, at, id, ...fields } = blk;
        const check = fieldsOf('figure');
        if (!check(fields)) { for (const e of ajvMessages(check.errors, path)) errors.push(e); return; }
        if (at && !shownText(beat.say).toLowerCase().includes(at.toLowerCase())) err(path, `"at": "${at}" is not in this beat's narration`, 'use words copied exactly from "say"', { code: 'AT_NOT_IN_SAY', at });
        fields.items.forEach((it, k) => checkBlock(it, `${path}.items[${k}] (${it.type})`, true));
      } else checkBlock(blk, path, false);
    });
  });
  // Cues are checked after all blocks of the board are known (a cue may point at a block shown in an earlier beat).
  board.beats.forEach((beat, ki) => {
    const kpath = `${bpath}.beats[${ki}]`, shown = shownText(beat.say);
    (beat.cues || []).forEach((cue, ci) => {
      const path = `${kpath}.cues[${ci}] (${cue.do} ${cue.target})`;
      if (cue.at && !shown.toLowerCase().includes(cue.at.toLowerCase())) err(path, `"at": "${cue.at}" is not in this beat's narration`, 'use words copied exactly from "say"', { code: 'AT_NOT_IN_SAY', at: cue.at });
      const [head, part, ...extra] = cue.target.split('.');
      if (!head || part === '' || extra.length) {
        err(path, `invalid cue target "${cue.target}"`, 'use an id or a single part, like "tank.target"');
        return;
      }
      const t = ids.get(head);
      if (!t) { err(path, `no block, component or {colour#id|phrase} with id "${head}" on this board`, `ids on this board: ${[...ids.keys()].join(', ') || 'none'}`, { code: 'UNKNOWN_ID', head }); return; }
      if (t.kind === 'broken') return;
      if (['answer', 'pick', 'strike'].includes(cue.do)) {
        if (t.kind !== 'options' || !t.letters.includes(part)) { err(path, `${cue.do} needs an option, like "${t.kind === 'options' ? head : 'opts'}.B"`, undefined, { code: 'OPTION_CUE_INVALID', head, part }); return; }
        // Only the answer board decides the question's answer.
        if (cue.do === 'answer' && board.role === 'answer') res.answerCue = { board: board.role, letter: part };
      } else if (cue.do === 'reveal') {
        if (t.kind !== 'component' || !part) { err(path, 'reveal needs a component part, like "cyl.heat"', t.kind === 'component' ? `parts of ${head}: ${t.parts.join(', ')}` : undefined, { code: 'REVEAL_NEEDS_PART', head }); return; }
        if (!t.parts.includes(part)) { err(path, `${head} (${t.type}) has no part "${part}"`, `its parts: ${t.parts.join(', ')}${t.type === 'sketch' ? `. The voice names "${part}" here, so it must be drawn: add a shape {"id":"${part}","kind":...} to the "shapes" list of the sketch block "${head}" where it is first shown (a beat cannot add shapes later), and keep this cue. Do not return the board unchanged` : ''}`, { code: 'UNKNOWN_PART', head, type: t.type, part }); return; }
        res.held.add(`${bi}:${cue.target}`);
      } else if (part) {
        if (t.kind === 'component' && !t.parts.includes(part)) err(path, `${head} (${t.type}) has no part "${part}"`, `its parts: ${t.parts.join(', ')}`, { code: 'UNKNOWN_PART', head, type: t.type, part });
        if (t.kind === 'options' && !t.letters.includes(part)) err(path, `${head} has no option ${part}`, undefined, { code: 'OPTION_CUE_INVALID', head, part });
        if (t.kind === 'block' || t.kind === 'phrase') err(path, `"${head}" has no parts`, `target "${head}" itself`, { code: 'NO_PARTS', head });
      }
    });
    // Narration: the voice reads "say" literally.
    const spoken = beat.say.replace(/\[\[[^\]]*\]\]/g, ' ');
    const sym = spoken.match(SYMBOLS);
    if (sym) err(kpath, `narration contains "${sym[0]}" outside [[shown|spoken]]; the voice reads text literally`, `write it as [[shown|how it is said]], e.g. [[ΔH|delta H]], or spell it out ("18 degrees Celsius")`);
    const mark = spoken.match(/\$|\\|\*\*|==|\^\^|~~|[{}]/);
    if (mark) err(kpath, `narration contains board markup "${mark[0]}"`, 'narration is plain spoken English; markup belongs in blocks');
    const chem = spoken.match(/\b(?:[A-Z][a-z]?-\d{1,3}|(?:[A-Z][a-z]?\d*){2,}\d(?:[A-Z][a-z]?\d*)*|[A-Z][a-z]?\d+)\b/);
    if (chem && !/^(?:[A-Z]\d)$/.test(chem[0])) warn(kpath, `narration contains the symbol "${chem[0]}"; the voice may spell it out letter by letter`, `write it as [[${chem[0]}|how it is said]], e.g. [[Rb-85|rubidium 85]]`);
    if (STAGE_DIRECTION.test(beat.say)) err(kpath, 'narration starts with a stage direction', 'tone is set by the voice settings, never in the text', { code: 'NARRATION_STYLE' });
    if (/\[\[[^\]|]*\]\]/.test(beat.say)) err(kpath, 'malformed [[shown|spoken]]: missing "|"');
    const n = countWords(spokenText(beat.say));
    if (n > 70) warn(kpath, `${n} words in one beat`, 'split it into two beats so the board can change in between');
    boardWords += n;
    if (ctx.key && norm(spokenText(beat.say)).includes(ctx.key)) res.keyCount++;
    if (beat.pause) {
      res.pauses++; boardPause += beat.pause;
      if (beat.pause < 3) warn(kpath, `a ${beat.pause} s pause is too short to try anything`, 'use 4–6 s, 6–7 s for recap questions');
    }
  });
  if (ctx.key && style.keyOn?.includes(board.role) && !res.keyCount) err(bpath, `the ${board.role} board never says the key sentence word for word`, `end one beat's "say" with exactly: ${plan.key_sentence}`);
  if (style.asks === 'topic' && Math.max(load.L, load.R) > COLUMN_LOAD) err(bpath, 'too much in one column to fit the board', 'a drawing or a code block takes half a column. Keep the drawing whole, with every shape the voice names, and put the writing in the column the drawing is not in (a block without "side" is on the left, "side": "right" on the right); keep at most three short blocks in the drawing\'s own column, or move part of the writing to its own board', { code: 'COLUMN_FULL' });
  if (blocks > 8) warn(bpath, `${blocks} blocks on one board`, 'keep a board to about six items with one focal area; split it');
  const secs = boardWords / WORDS_PER_SECOND + boardPause;
  if (secs > 85) warn(bpath, `about ${Math.round(secs)} s on one board`, 'keep boards to 30–70 s: split into two boards');
  if (board.role === 'step' && !/^step/i.test(board.title)) warn(bpath, 'step titles orient the viewer', 'title it "Step k of N · [the question this step answers]"');
  if (board.role === 'question') for (const e of optionsReadAloud(plan, bi)) err(e.path, e.message, e.fix, { code: 'NARRATION_STYLE' });
  // Every number must trace back to the question or to the solver's computation. The board's own derived values are
  // computed first (over the lesson's), so a board can bring a value it needs and be repaired on its own.
  if (ctx.known) {
    let values = ctx.known.values;
    if (board.derived?.length) {
      values = [...values];
      for (const e of addDerived(board.derived, { ...ctx.known.scope }, values, (i, d) => `${bpath}.derived[${i}] (${d.name})`)) err(e.path, e.message, e.fix);
    }
    const nums = checkBoardNumbers(board, bi, values, invalidBlocks);
    errors.push(...nums.errors.slice(0, 12)); // with the number, for the harness's own fixes
    if (nums.errors.length > 12) err(bpath, `${nums.errors.length - 12} more numbers are not computed values`, undefined, { code: 'UNTRACED_NUMBER_OVERFLOW' });
    res.numbersChecked = nums.checked;
  }
  res.words = boardWords; res.pauseSecs = boardPause;
  return res;
}

// The answer options are on the board; reading them aloud only makes the student wait.
function optionsReadAloud(plan, bi) {
  const b = plan.boards[bi];
  const options = Array.isArray(plan.source?.options) && plan.source.options.length ? plan.source.options
    : plan.boards.flatMap((x) => Array.isArray(x?.beats) ? x.beats.flatMap((k) =>
      Array.isArray(k?.show) ? k.show.filter((y) => y?.type === 'options' && Array.isArray(y.items)).map((y) => y.items) : []) : [])[0] || [];
  const loose = (x) => splitMath(String(x)).filter((_, i) => i % 2 === 0).join(' ').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim();
  const said = loose(b.beats.map((k) => spokenText(k.say)).join(' '));
  // An option counts as read when all of its numbers (or, for a text option, its words) are spoken,
  // avoiding false positives from single shared digits already in the question stem.
  const numberPattern = /\d*\.?\d+/g, numbers = new Set(said.match(numberPattern));
  const qText = plan.source?.text || '';
  const qNums = new Set(String(qText).match(numberPattern) || []);
  const qLoose = loose(qText);
  const matched = new Set(), novel = new Set();
  for (const o of options) {
    const nums = String(o).match(numberPattern) || [];
    const words = loose(o);
    if (nums.length) {
      if (nums.every((n) => numbers.has(n))) {
        const key = `num:${nums.join('/')}`;
        matched.add(key);
        if (nums.some((n) => !qNums.has(n))) novel.add(key);
      }
    } else if (words && said.includes(words)) {
      const key = `txt:${words}`;
      matched.add(key);
      if (!qLoose || !qLoose.includes(words)) novel.add(key);
    }
  }
  const read = matched.size;
  if ((read >= 3 && (novel.size >= 2 || !qText)) || /\b(the )?(answer )?options are\b|\bchoices are\b/.test(said)) {
    return [{ path: `boards[${bi}]`, message: `the narration reads the answer options aloud (${read} of ${options.length})`, fix: 'read the question itself; the options are on the board and are not read out' }];
  }
  return [];
}

/**
 * The checks that need the whole lesson: the template (roles, order, counts), pauses, the key sentence repeated,
 * the answer cue, the derived values, and the length. `boards` are validateBoard's results, in order.
 */
export function validateLesson(plan, boards, ctx = lessonContext(plan)) {
  const errors = [], warnings = [];
  const err = (path, message, fix) => errors.push({ path, message, fix });
  const warn = (path, message, fix) => warnings.push({ path, message, fix });
  const { style } = ctx;
  // Template: roles allowed by the style, in order, with the required count of each.
  let rank = 0, last = null;
  const counts = {};
  plan.boards.forEach((b, i) => {
    const r = style.ranks[b.role];
    const path = `boards[${i}] ("${b.title}")`;
    counts[b.role] = (counts[b.role] || 0) + 1;
    if (!r) { err(path, `role "${b.role}" is not part of the ${style.name} style`, `use one of: ${Object.keys(style.ranks).join(', ')}`); return; }
    if (r[1] < rank) err(path, `a "${b.role}" board cannot come after a "${last}" board`,
      `order the boards as the template does: ${Object.keys(style.ranks).sort((a, c) => style.ranks[a][0] - style.ranks[c][0]).join(' → ')}`);
    rank = Math.max(rank, r[0]); last = b.role;
  });
  for (const [role, n] of Object.entries(style.required)) {
    if ((counts[role] || 0) < n) err('boards', `the ${style.name} style needs ${n > 1 ? `${n} "${role}" boards` : `a "${role}" board`}`, `add it: ${style.roleText(role)}`);
  }
  for (const [role, n] of Object.entries(style.max || {})) {
    if ((counts[role] || 0) > n) err('boards', `${counts[role]} "${role}" boards; the ${style.name} style allows at most ${n}`, `merge ${role} boards: each board can carry two short ${role === 'step' ? 'calculations' : 'points'}`);
  }
  const first = style.first || 'question';
  if (plan.boards[0]?.role !== first) err('boards[0]', `the first board must be the ${first}`, style.roleText(first));
  const lastBoard = plan.boards.at(-1);
  if (Array.isArray(lastBoard?.beats) && lastBoard.beats.at(-1)?.pause) err(`boards[${plan.boards.length - 1}].beats[${lastBoard.beats.length - 1}]`, 'pause on the last beat: nothing reveals the answer', 'follow every pause with a beat that gives the answer');

  const pauses = boards.reduce((a, b) => a + b.pauses, 0), keyCount = boards.reduce((a, b) => a + b.keyCount, 0);
  const totalWords = boards.reduce((a, b) => a + b.words, 0), pauseSecs = boards.reduce((a, b) => a + b.pauseSecs, 0);
  const answerCue = boards.map((b) => b.answerCue).filter(Boolean).at(-1) || null;
  if (pauses < style.pauses[0] || pauses > style.pauses[1]) {
    err('boards', `${pauses} pauses; the ${style.name} style uses ${style.pauses[0]}–${style.pauses[1]}`,
      pauses < style.pauses[0] ? 'add "pause" to beats that ask a prediction, a one-step calculation, an estimate or the recap questions' : 'remove some pauses');
  }
  const needKey = style.keyRepeats;
  if (keyCount < needKey) err('key_sentence', `the key sentence is said word for word ${keyCount} time(s); this style needs ${needKey}`,
    needKey > 1 ? 'say it exactly at the big idea and again at the end (the recap or the takeaway)' : 'say it exactly once, at the big idea or the takeaway');
  else if (plan.style === 'teach' && keyCount < 3) warn('key_sentence', `the key sentence is said ${keyCount} times`, 'three times (big idea, answer, recap) helps it stick');
  if (plan.answer.option) {
    if (!answerCue) err('answer', `the answer is option ${plan.answer.option} but no "answer" cue picks it`, 'on the answer board, add { "do": "answer", "target": "<options id>.' + plan.answer.option + '" }');
    else if (answerCue.letter !== plan.answer.option) err('answer', `the answer cue picks ${answerCue.letter} but answer.option is ${plan.answer.option}`);
  }
  if (ctx.known) for (const e of ctx.known.errors) err(e.path, e.message, e.fix);
  else warn('facts', 'no computed facts: the numbers in this lesson are not verified');
  const minutes = (totalWords / WORDS_PER_SECOND + pauseSecs + plan.boards.length * SCENE_GAP) / 60;
  // Length: the spoken-word budget. Short types must stay short (an error the model has to fix by cutting); the
  // teach type only gets a warning, since a hard question may honestly need more.
  const [lo, hi] = style.words;
  if (totalWords > hi * 1.1) {
    (plan.style === 'teach' ? warn : err)('boards', `${totalWords} spoken words (about ${minutes.toFixed(1)} min); the ${style.name} style allows about ${lo}–${hi}`,
      'cut words, not steps: say each thing once, let the board carry what it shows, drop filler and repeated summaries; keep the full question reading');
  } else if (totalWords < lo * 0.8) {
    warn('boards', `${totalWords} spoken words (about ${minutes.toFixed(1)} min); the ${style.name} style expects about ${lo}–${hi}`, 'explain the steps more fully');
  }
  return { errors, warnings, stats: { style: plan.style, boards: plan.boards.length, words: totalWords, pauses, minutes: +minutes.toFixed(1), keyCount,
    numbersChecked: ctx.known ? boards.reduce((a, b) => a + (b.numbersChecked || 0), 0) : 0 } };
}

export const isBlockingLessonError = (e) => e.path === 'answer' || /needs (a|\d+) "answer"/.test(e.message);
export const isUntraced = (e) => e.code === 'UNTRACED_NUMBER' || e.code === 'UNTRACED_NUMBER_OVERFLOW';
export const isBoardWarning = (e) => isUntraced(e) || e.code === 'NARRATION_STYLE';

export function liveBoardReport(report) {
  return { ...report, errors: report.errors.filter((e) => !isBoardWarning(e)),
    warnings: [...report.warnings, ...report.errors.filter(isBoardWarning)] };
}

/** The whole plan at once: the header, every board, then the lesson. */
export function validatePlan(plan, { live = false } = {}) {
  if (!checkPlan(plan)) {
    return { ok: false, errors: ajvMessages(checkPlan.errors, '').map((e) => ({ path: e.path, message: e.message })), warnings: [], stats: null };
  }
  const ctx = lessonContext(plan);
  const boards = plan.boards.map((_, bi) => {
    const report = validateBoard(plan, bi, ctx);
    return live ? liveBoardReport(report) : report;
  });
  const lesson = validateLesson(plan, boards, ctx);
  if (live) {
    lesson.warnings.push(...lesson.errors.filter((e) => !isBlockingLessonError(e)));
    lesson.errors = lesson.errors.filter(isBlockingLessonError);
  }
  // Board errors first, in board order, then the lesson's (the order a model reads them in).
  const errors = [...boards.flatMap((b) => b.errors), ...lesson.errors];
  const warnings = [...boards.flatMap((b) => b.warnings), ...lesson.warnings];
  const held = new Set(boards.flatMap((b) => [...b.held]));
  return { ok: errors.length === 0, errors, warnings, held, stats: lesson.stats };
}

/** The report a model gets back when its plan is refused. */
export function formatReport({ errors, warnings }) {
  const line = (x, i) => `${i + 1}. ${x.path}: ${x.message}${x.fix ? `\n   fix: ${x.fix}` : ''}`;
  const out = [];
  if (errors.length) out.push(`${errors.length} error(s), the plan was not accepted:`, ...errors.map(line));
  if (warnings.length) out.push(`${warnings.length} warning(s):`, ...warnings.map(line));
  return out.join('\n') || 'plan accepted';
}
