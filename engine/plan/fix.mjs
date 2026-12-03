// The harness's own fixes to a lesson plan's boards, made before (and instead of) asking a model: every path that writes
// boards (a whole plan, a streamed lesson, a change to a lesson) applies the same ones, so a board is judged the same
// way wherever it comes from. None of them changes what a board teaches or a number it shows.
import { COLORS } from '../dsl.mjs';
import { QUANTITY_COLORS } from './schema.mjs';
import { shownText } from './validate.mjs';

const ELEMENT_NAMES = Object.fromEntries(('H hydrogen,He helium,Li lithium,Be beryllium,B boron,C carbon,N nitrogen,O oxygen,' +
  'F fluorine,Ne neon,Na sodium,Mg magnesium,Al aluminium,Si silicon,P phosphorus,S sulfur,Cl chlorine,Ar argon,K potassium,' +
  'Ca calcium,Sc scandium,Ti titanium,V vanadium,Cr chromium,Mn manganese,Fe iron,Co cobalt,Ni nickel,Cu copper,Zn zinc,' +
  'Ga gallium,Ge germanium,As arsenic,Se selenium,Br bromine,Kr krypton,Rb rubidium,Sr strontium,Y yttrium,Zr zirconium,' +
  'Nb niobium,Mo molybdenum,Tc technetium,Ru ruthenium,Rh rhodium,Pd palladium,Ag silver,Cd cadmium,In indium,Sn tin,' +
  'Sb antimony,Te tellurium,I iodine,Xe xenon,Cs caesium,Ba barium,La lanthanum,Ce cerium,Nd neodymium,Eu europium,' +
  'Gd gadolinium,W tungsten,Pt platinum,Au gold,Hg mercury,Tl thallium,Pb lead,Bi bismuth,Po polonium,Rn radon,Ra radium,' +
  'Th thorium,U uranium,Pu plutonium').split(',').map((x) => x.split(' ')));

/** Safe narration fixes the harness always applies: isotope symbols are spoken as words ("Rb-85" -> "rubidium 85"). */
export function speakSymbols(plan) {
  const fixes = [];
  for (const b of plan.boards || []) for (const beat of b.beats || []) {
    if (typeof beat?.say !== 'string') continue; // a malformed beat: the check reports it
    // Only outside [[shown|spoken]] pairs, which are already spelled out.
    beat.say = beat.say.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
      : part.replace(/\b([A-Z][a-z]?)-(\d{1,3})\b/g, (m, el, n) => {
        if (!ELEMENT_NAMES[el]) return m;
        fixes.push(m);
        return `[[${m}|${ELEMENT_NAMES[el]} ${n}]]`;
      }))).join('');
  }
  return fixes;
}

const SPOKEN_SYMBOL = /(-?\d[\d.,]*)\s*°\s*C\b|°\s*C\b|[Δ∆]|×/g;
const spokenSymbol = (m, n) => `[[${m}|${n ? `${n} degrees Celsius` : /C$/.test(m) ? 'degrees Celsius' : m === '×' ? 'times' : 'delta '}]]`;
const TEX_COLOURS = Object.keys(COLORS);

/** Where a block keeps text in the board's markup: [object, key] pairs, so a fix can be written back. */
const TEXT_FIELDS = {
  text: (b) => [[b, 'text']], heading: (b) => [[b, 'text']], note: (b) => [[b, 'text']], box: (b) => [[b, 'title'], [b, 'text']],
  list: (b) => (b.items || []).map((_, i) => [b.items, i]), options: (b) => (b.items || []).map((_, i) => [b.items, i]),
  table: (b) => (b.rows || []).flatMap((r) => (Array.isArray(r) ? r.map((_, i) => [r, i]) : [])),
};

/** The index just after the brace that closes the one opening at `open`, or -1 when it is never closed. */
function closing(s, open) {
  for (let i = open, depth = 0; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Board text: a complete \ce{...} outside $...$ is put inside it ("\ce{CO2} gas" -> "$\ce{CO2}$ gas"): text outside
 * maths reads braces as colour markup, so the formula would show half-parsed. */
export function chemInMaths(s) {
  return s.split(/(\$[^$]*\$)/).map((part, i) => {
    if (i % 2) return part; // maths already
    let out = '', at = 0;
    for (let k = part.indexOf('\\ce{'); k >= 0; k = part.indexOf('\\ce{', at)) {
      const end = closing(part, k + 3);
      if (end < 0) break; // unbalanced: left for the check to report
      out += `${part.slice(at, k)}$${part.slice(k, end)}$`;
      at = end;
    }
    return out + part.slice(at);
  }).join('');
}

/** Maths: board colour markup {blue|x} or {blue#id|x} becomes the TeX colour \blue{x} (every board colour has one). */
export function texColours(tex) {
  let out = tex;
  for (let m; (m = /\{([a-z]+)(?:#[\w-]+)?\|/.exec(out)) && TEX_COLOURS.includes(m[1]);) {
    const end = closing(out, m.index);
    if (end < 0) break;
    out = `${out.slice(0, m.index)}\\${m[1]}{${out.slice(m.index + m[0].length, end - 1)}}${out.slice(end)}`;
  }
  return out;
}

/** A box's heading when the writer left it out (the reference lessons' most common one for each kind). */
const BOX_TITLES = { answer: 'Result', idea: 'Key idea', rule: 'In one line', warn: 'Watch out' };
const STAGE_DIRECTION = /^\s*(?:\([^)]{1,40}\)|\[[^\]|]{1,40}\]|\*[^*]{1,40}\*)\s*[:,-]?\s*/;

/**
 * Deterministic fixes made before every check, so the model is never asked to fix them: symbols the voice would
 * misread (°C, Δ, ×) given a spoken form ([[°C|degrees Celsius]]: subtitles and "at" cues keep the symbol), a leading stage direction ("(pause)", "[warmly]") dropped from the narration,
 * a box without a heading given its kind's usual one, chemistry put inside maths and board colours in maths made TeX ones,
 * a quantity colour used on the boards but missing from the colour key declared with the first phrase it marks.
 * Spoken text inside [[shown|spoken]] is left alone. Returns the list of changes.
 */
export function normalize(plan) {
  const fixes = [];
  for (const [bi, b] of (plan.boards || []).entries()) for (const [ki, beat] of (b.beats || []).entries()) {
    if (typeof beat.say !== 'string') continue;
    const before = beat.say;
    let say = before.replace(STAGE_DIRECTION, '');
    say = say.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
      : part.replace(SPOKEN_SYMBOL, spokenSymbol))).join('').replace(/ {2,}/g, ' ');
    if (say !== before && say.trim()) { beat.say = say; fixes.push(`boards[${bi}].beats[${ki}] say: "${before.slice(0, 40)}" -> "${say.slice(0, 40)}"`); }
    for (const [si, blk] of (beat.show || []).entries()) {
      const path = `boards[${bi}].beats[${ki}].show[${si}] (${blk?.type})`;
      if (blk?.type === 'box' && !blk.title && BOX_TITLES[blk.kind]) {
        blk.title = BOX_TITLES[blk.kind];
        fixes.push(`${path}: title "${blk.title}"`);
      }
      // Markup in the wrong place renders as raw text: chemistry outside maths, board colours inside maths.
      if (blk?.type === 'math' && typeof blk.tex === 'string') {
        const tex = texColours(blk.tex);
        if (tex !== blk.tex) { blk.tex = tex; fixes.push(`${path}: colour markup as TeX colours`); }
      } else if (blk && TEXT_FIELDS[blk.type]) {
        for (const [owner, key] of TEXT_FIELDS[blk.type](blk)) {
          const text = typeof owner[key] === 'string' ? chemInMaths(owner[key]) : owner[key];
          if (text !== owner[key]) { owner[key] = text; fixes.push(`${path}: \\ce{} put in $...$`); }
        }
      }
    }
  }
  if (plan.boards) {
    plan.colors ||= {};
    const text = JSON.stringify(plan.boards);
    const used = new Map();
    for (const m of text.matchAll(/\{([a-z]+)(?:#[\w-]+)?\|([^}]*)\}/g)) if (!used.has(m[1])) used.set(m[1], m[2]);
    for (const m of text.matchAll(/\\\\(blue|orange|green|purple|grey)\{|"(?:color|gas_color)":"([a-z]+)"/g)) {
      const c = m[1] || m[2];
      if (!used.has(c)) used.set(c, c);
    }
    for (const [c, phrase] of used) {
      if (!QUANTITY_COLORS.includes(c) || plan.colors[c]) continue;
      plan.colors[c] = phrase.replace(/[$*=]/g, '').trim().slice(0, 60) || c;
      fixes.push(`colors.${c}: declared as "${plan.colors[c]}"`);
    }
  }
  return fixes;
}

/** Field names models write for the schema's short ones (molecule atoms: "element" for "el", "pos" for "p"). */
const FIELD_NAMES = { el: ['element', 'elem', 'atom', 'symbol'], p: ['pos', 'position', 'xyz', 'coords'], color: ['colour'] };

/** The object a validator path points to ("boards[4].beats[3].show[1] (molecule).atoms[0]"), or undefined. */
export function objectAt(root, path) {
  let o = root;
  for (const m of path.replace(/ \([^)]*\)/g, '').matchAll(/([A-Za-z_]\w*)|\[(\d+)\]/g)) {
    if (o == null || typeof o !== 'object') return undefined;
    o = o[m[1] ?? Number(m[2])];
  }
  return o;
}

/**
 * Renames fields a model gave another name, so no repair call is spent on them: where an object both lacks a required
 * field and has an unknown one that is a known name for it (FIELD_NAMES), or that the required name begins ("el" /
 * "element"), the value moves to the required field. Nothing else changes, and only when the match is the one
 * possible. `root` is what the report's paths start from. Returns the list of changes.
 */
export function renameFields(root, report) {
  const at = new Map(); // path -> { missing: [], unknown: [] }
  for (const e of report.errors || []) {
    const m = /is missing the required field "([^"]+)"|has an unknown field "([^"]+)"/.exec(e.message);
    if (!m) continue;
    const slot = at.get(e.path) || at.set(e.path, { missing: [], unknown: [] }).get(e.path);
    if (m[1]) slot.missing.push(m[1]); else slot.unknown.push(m[2]);
  }
  const fixes = [];
  for (const [path, { missing, unknown }] of at) {
    const obj = objectAt(root, path);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    for (const want of missing) {
      const names = unknown.filter((u) => (FIELD_NAMES[want] || []).includes(u.toLowerCase()) || u.toLowerCase().startsWith(want.toLowerCase()));
      if (names.length !== 1 || !(names[0] in obj) || want in obj) continue;
      obj[want] = obj[names[0]];
      delete obj[names[0]];
      unknown.splice(unknown.indexOf(names[0]), 1);
      fixes.push(`${path}: "${names[0]}" -> "${want}"`);
    }
  }
  return fixes;
}

/** Harmless problems the harness fixes itself once the model has had its chances. Returns the list of changes. */
export function autofix(plan) {
  const fixes = [];
  const loose = (s) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  plan.boards.forEach((b, bi) => (Array.isArray(b?.beats) ? b.beats : []).forEach((beat, ki) => {
    if (typeof beat?.say !== 'string') return; // a malformed beat: the check reports it
    const said = shownText(beat.say), low = said.toLowerCase();
    const fixAt = (o, what) => {
      if (!o.at || low.includes(o.at.toLowerCase())) return;
      // The same words with different punctuation or case: use the narration's spelling.
      const words = loose(o.at).split(' '), toks = said.split(/\s+/);
      for (let i = 0; i + words.length <= toks.length; i++) {
        if (loose(toks.slice(i, i + words.length).join(' ')) === words.join(' ')) {
          fixes.push(`boards[${bi}].beats[${ki}] ${what}: at "${o.at}" -> "${toks.slice(i, i + words.length).join(' ')}"`);
          o.at = toks.slice(i, i + words.length).join(' ');
          return;
        }
      }
      fixes.push(`boards[${bi}].beats[${ki}] ${what}: at "${o.at}" not in the narration, now fires when the beat starts`);
      delete o.at;
    };
    (beat.show || []).forEach((blk, si) => fixAt(blk, `show[${si}]`));
    (beat.cues || []).forEach((c, ci) => fixAt(c, `cues[${ci}]`));
  }));
  return fixes;
}
