// The harness's own fixes to a lesson plan's boards, made before (and instead of) asking a model: every path that writes
// boards (a whole plan, a streamed lesson, a change to a lesson) applies the same ones, so a board is judged the same
// way wherever it comes from. None of them changes what a board teaches or a number it shows.
import { COLORS } from '../dsl.mjs';
import { COMPONENTS, partNames } from './components.mjs';
import { addDerived, snapNumber } from './numbers.mjs';
import { QUANTITY_COLORS } from './schema.mjs';
import { STAGE_DIRECTION as VOICE_DIRECTION, shownText, validateBoard } from './validate.mjs';

const ELEMENT_NAMES = Object.fromEntries(('H hydrogen,He helium,Li lithium,Be beryllium,B boron,C carbon,N nitrogen,O oxygen,' +
  'F fluorine,Ne neon,Na sodium,Mg magnesium,Al aluminium,Si silicon,P phosphorus,S sulfur,Cl chlorine,Ar argon,K potassium,' +
  'Ca calcium,Sc scandium,Ti titanium,V vanadium,Cr chromium,Mn manganese,Fe iron,Co cobalt,Ni nickel,Cu copper,Zn zinc,' +
  'Ga gallium,Ge germanium,As arsenic,Se selenium,Br bromine,Kr krypton,Rb rubidium,Sr strontium,Y yttrium,Zr zirconium,' +
  'Nb niobium,Mo molybdenum,Tc technetium,Ru ruthenium,Rh rhodium,Pd palladium,Ag silver,Cd cadmium,In indium,Sn tin,' +
  'Sb antimony,Te tellurium,I iodine,Xe xenon,Cs caesium,Ba barium,La lanthanum,Ce cerium,Nd neodymium,Eu europium,' +
  'Gd gadolinium,W tungsten,Pt platinum,Au gold,Hg mercury,Tl thallium,Pb lead,Bi bismuth,Po polonium,Rn radon,Ra radium,' +
  'Th thorium,U uranium,Pu plutonium').split(',').map((x) => x.split(' ')));

/** Safe narration fixes the harness always applies: isotope symbols are spoken as words ("Rb-85" -> "rubidium 85",
 * a practice problem's "X-121" -> "X 121"). */
export function speakSymbols(plan) {
  const fixes = [];
  for (const b of plan.boards || []) for (const beat of b.beats || []) {
    if (typeof beat?.say !== 'string') continue; // a malformed beat: the check reports it
    // Only outside [[shown|spoken]] pairs, which are already spelled out.
    beat.say = beat.say.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
      : part.replace(/\b([A-Z][a-z]?)-(\d{1,3})\b/g, (m, el, n) => {
        const name = ELEMENT_NAMES[el] || (/^[XZ]$/.test(el) && el); // X and Z: a practice problem's made-up element
        if (!name) return m;
        fixes.push(m);
        return `[[${m}|${name} ${n}]]`;
      }))).join('');
  }
  return fixes;
}

const NUMBER_WORDS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
/** A small count in words ("12" -> "twelve"): a formula's subscripts are said, not checked as numbers. */
const inWords = (n) => (n < 20 ? NUMBER_WORDS[n] : n < 100 ? `${TENS[Math.floor(n / 10) - 2]}${n % 10 ? `-${NUMBER_WORDS[n % 10]}` : ''}` : String(n).split('').map((d) => NUMBER_WORDS[d]).join(' '));

/** What a chemist says for common formulas and ions. Keys have plain digits and the charge after "^" ("MnO4^-"). */
const FORMULA_NAMES = Object.fromEntries(('H2O water,CO2 carbon dioxide,O2 oxygen,O3 ozone,H2 hydrogen,N2 nitrogen,Cl2 chlorine,F2 fluorine,' +
  'Br2 bromine,I2 iodine,NaCl sodium chloride,KCl potassium chloride,HCl hydrochloric acid,HBr hydrobromic acid,HF hydrofluoric acid,' +
  'NaOH sodium hydroxide,KOH potassium hydroxide,H2SO4 sulfuric acid,HNO3 nitric acid,H3PO4 phosphoric acid,NH3 ammonia,CH4 methane,' +
  'C2H6 ethane,C3H8 propane,C4H10 butane,C2H4 ethene,C2H2 ethyne,C6H12O6 glucose,C2H5OH ethanol,CH3OH methanol,CH3COOH acetic acid,' +
  'CaCO3 calcium carbonate,MgCO3 magnesium carbonate,Na2CO3 sodium carbonate,NaHCO3 sodium bicarbonate,CaO calcium oxide,' +
  'MgO magnesium oxide,Al2O3 aluminium oxide,Fe2O3 iron three oxide,KMnO4 potassium permanganate,K2Cr2O7 potassium dichromate,' +
  'MnO2 manganese dioxide,CaC2O4 calcium oxalate,H2C2O4 oxalic acid,Na2C2O4 sodium oxalate,H2O2 hydrogen peroxide,' +
  'NO2 nitrogen dioxide,N2O nitrous oxide,SO2 sulfur dioxide,SO3 sulfur trioxide,AgCl silver chloride,AgNO3 silver nitrate,' +
  'BaSO4 barium sulfate,CuSO4 copper sulfate,Mg(NO3)2 magnesium nitrate,Ca(OH)2 calcium hydroxide,NH4Cl ammonium chloride,' +
  'MgCl2 magnesium chloride,CaCl2 calcium chloride,FeCl3 iron three chloride,H2CO3 carbonic acid,' +
  'H^+ hydrogen ion,H3O^+ hydronium,OH^- hydroxide,Cl^- chloride,F^- fluoride,Br^- bromide,I^- iodide,Na^+ sodium ion,' +
  'K^+ potassium ion,Ag^+ silver ion,Ca^2+ calcium ion,Mg^2+ magnesium ion,NH4^+ ammonium,NO3^- nitrate,NO2^- nitrite,' +
  'SO4^2- sulfate,SO3^2- sulfite,CO3^2- carbonate,HCO3^- bicarbonate,PO4^3- phosphate,C2O4^2- oxalate,MnO4^- permanganate,' +
  'Cr2O7^2- dichromate,CrO4^2- chromate,ClO3^- chlorate,ClO4^- perchlorate,ClO^- hypochlorite,CN^- cyanide,O^2- oxide,S^2- sulfide')
  .split(',').map((x) => [x.slice(0, x.indexOf(' ')), x.slice(x.indexOf(' ') + 1)]));
const SUB = '₀₁₂₃₄₅₆₇₈₉', SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
// A formula in narration: element symbols with counts (plain digits or subscripts) and brackets, then maybe a charge
// ("Mn2+", "Fe^3+", "MnO₄⁻", "Cr₂O₇²⁻"). The tail keeps "CO2-rich" a formula followed by a word.
const FORMULA = /(?<![\w(^])([A-Z][a-z]?(?:[A-Z][a-z]?|[0-9₀-₉]+|\((?:[A-Z][a-z]?[0-9₀-₉]*)+\)[0-9₀-₉]*)*)(\^?[0-9⁰¹²³⁴-⁹]*[+\-−⁺⁻](?![\w(]))?(?![\w(₀-₉⁰¹²³⁴-⁹])/g;

/**
 * How a formula is said, or null when it is left as written: a known compound or ion by name ("CO2" -> "carbon dioxide",
 * "MnO₄⁻" -> "permanganate"), an ion of one element by its name and charge ("Mn2+" -> "manganese two plus"), any other
 * compound with counts symbol by symbol ("C4H5O2Cl" -> "C four H five O two C L"). One element with a count and no
 * charge ("C4") and compounds without counts ("NaCl") are said by name only when known: elsewhere they may be words.
 */
export function spokenFormula(token, body, charge = '') {
  const plainBody = [...body].map((c) => (SUB.includes(c) ? SUB.indexOf(c) : c)).join('');
  let sign = '', count = '';
  if (charge) {
    const c = [...charge].map((x) => (SUP.includes(x) ? SUP.indexOf(x) : x === '⁺' ? '+' : x === '⁻' || x === '−' ? '-' : x)).join('').replace('^', '');
    sign = c.at(-1); count = c.slice(0, -1);
  }
  const parts = plainBody.match(/[A-Z][a-z]?|\d+|[()]/g) || [];
  if (parts.join('') !== plainBody || !parts.every((p) => /\d|[()]/.test(p) || ELEMENT_NAMES[p])) return null;
  const elements = parts.filter((p) => ELEMENT_NAMES[p]);
  // "Mn2+" is manganese with a charge of 2+ ("Mn²⁺"), as subtitles show it; "SO42-" may be SO4 with 2-.
  let formula = plainBody;
  if (sign && !count && !/\^/.test(charge) && /\d$/.test(plainBody) && (elements.length === 1 || !FORMULA_NAMES[`${plainBody}^${sign}`])) {
    const m = /^(.*?)(\d)$/.exec(plainBody);
    if (elements.length === 1 || FORMULA_NAMES[`${m[1]}^${m[2]}${sign}`]) { formula = elements.length === 1 ? elements[0] : m[1]; count = elements.length === 1 ? plainBody.slice(elements[0].length) : m[2]; }
  }
  const key = sign ? `${formula}^${count}${sign}` : formula;
  if (FORMULA_NAMES[key]) return FORMULA_NAMES[key];
  const chargeWords = sign ? `${count && count !== '1' ? `${inWords(Number(count))} ` : ''}${sign === '+' ? 'plus' : 'minus'}` : '';
  if (sign && elements.length === 1 && formula === elements[0]) return `${ELEMENT_NAMES[formula]} ${chargeWords}`;
  if (elements.length < 2 || /[()]/.test(formula) || !(/\d/.test(formula) || sign) || token !== `${body}${charge}`) return null;
  const said = formula.match(/[A-Z][a-z]?|\d+/g).map((p) => (/\d/.test(p) ? inWords(Number(p)) : [...p].join(' ').toUpperCase())).join(' ');
  return sign ? `${said} ${chargeWords}` : said;
}

/** Formulas in narration given the spoken form a voice needs ([[CO2|carbon dioxide]]); text inside [[...]] is left
 * alone. Returns the narration and the formulas it changed. */
function speakFormulas(say) {
  const changed = [];
  const out = say.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part : part.replace(FORMULA, (m, body, charge = '') => {
    // Only what needs it: counts, a charge, sub- or superscripts, or a known digitless compound ("NaCl").
    if (!/[0-9₀-₉⁰¹²³⁴-⁹]/.test(m) && !charge && !(body.match(/[A-Z]/g)?.length > 1 && FORMULA_NAMES[body])) return m;
    const spoken = spokenFormula(m, body, charge);
    if (!spoken) return m;
    changed.push(m);
    return `[[${m}|${spoken}]]`;
  }))).join('');
  return { say: out, changed };
}

/** Board markup in narration, which the voice would read out: a coloured phrase keeps its words, bold and emphasis their
 * text, and $...$ around a plain number or word its content. TeX that needs reading (fractions, powers) is left to the check. */
const sayMarkup = (s) => s.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
  : part.replace(/\{[a-z]+(?:#[\w-]+)?\|([^{}]*)\}/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/==([^=]+)==/g, '$1')
    .replace(/\$([\w .,%]+)\$/g, '$1'))).join('');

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

/** TeX symbols a writer types outside maths (the board would show "\times"): each is put in $...$ on its own. */
const TEX_SYMBOL = /\\(?:times|div|cdot|pm|approx|to|rightarrow|Rightarrow|leftarrow|longrightarrow|rightleftharpoons|Delta|delta|leq|geq|neq|le|ge|ne|sim|propto|infty|circ|degree)(?![A-Za-z])/g;

/** Board text in LaTeX's own delimiters, which the board shows as typed: \(x\) and \[x\] become $x$, an equation
 * with no delimiters at all $...$, a TeX colour outside maths (\green{x}) the board's colour markup {green|x}, and a
 * lone TeX symbol (\times) maths of its own. */
export function boardTex(s) {
  const out = s.replace(/\\\((.+?)\\\)|\\\[(.+?)\\\]/g, (m, a, b) => `$${a ?? b}$`);
  // A whole equation written without $...$ ("\green{m} = 3.591 \times x"): it is maths, so all of it goes in.
  const words = out.replace(/\\text\{[^}]*\}|\\[A-Za-z]+/g, ' ');
  if (!out.includes('$') && /\\[A-Za-z]+/.test(out) && /=|\\frac/.test(out) && !/\\ce\{|\{[a-z]+(?:#[\w-]+)?\|/.test(out) && !/[A-Za-z]{3,}\s+[A-Za-z]{3,}/.test(words)) return `$${out}$`;
  return out.split(/(\$[^$]*\$)/).map((part, i) => {
    if (i % 2) return part;
    for (let m; (m = /\\(blue|orange|green|purple|grey|yellow|pink)\{/.exec(part));) {
      const end = closing(part, m.index + m[0].length - 1);
      if (end < 0) break;
      part = `${part.slice(0, m.index)}{${m[1]}|${part.slice(m.index + m[0].length, end - 1)}}${part.slice(end)}`;
    }
    return part.replace(TEX_SYMBOL, (m) => `$${m}$`);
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
    const said = sayMarkup(before.replace(STAGE_DIRECTION, '').replace(VOICE_DIRECTION, '').trimStart());
    const formulas = speakFormulas(said.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
      : part.replace(SPOKEN_SYMBOL, spokenSymbol))).join('').replace(/ {2,}/g, ' '));
    const say = formulas.say;
    if (say !== before && say.trim()) {
      beat.say = say;
      fixes.push(`boards[${bi}].beats[${ki}] say: ${said !== before.trimStart() ? 'markup or direction dropped, ' : ''}${formulas.changed.length ? `formulas spoken (${formulas.changed.join(', ')}), ` : ''}"${before.slice(0, 40)}" -> "${say.slice(0, 40)}"`);
    }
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
          const text = typeof owner[key] === 'string' ? chemInMaths(boardTex(owner[key])) : owner[key];
          if (text !== owner[key]) { owner[key] = text; fixes.push(`${path}: maths markup put in $...$`); }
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
const FIELD_NAMES = { el: ['element', 'elem', 'atom', 'symbol'], p: ['pos', 'position', 'xyz', 'coords'], color: ['colour'], rows: ['table', 'data', 'cells'] };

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

/** The words of a beat's narration a cue phrase means, as the cue check reads them (the shown side of [[shown|spoken]]),
 * or null: the same words with other case or punctuation, or the spoken side of a pair ("rubidium 85" is "Rb-85"). */
export function findPhrase(at, say) {
  const loose = (x) => x.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const want = loose(at).split(' ').filter(Boolean);
  if (!want.length) return null;
  const toks = []; // each word as shown, with its place in the shown text, and the words it is said as
  let shown = '';
  for (const part of say.split(/(\[\[[^\]]*\]\])/)) {
    const pair = /^\[\[([^|\]]*)\|([^\]]*)\]\]$/.exec(part);
    if (pair) {
      toks.push({ start: shown.length, end: shown.length + pair[1].length, shown: loose(pair[1]).split(' '), said: loose(pair[2]).split(' ') });
      shown += pair[1];
      continue;
    }
    for (const w of part.matchAll(/\S+/g)) {
      const words = loose(w[0]).split(' ').filter(Boolean);
      toks.push({ start: shown.length + w.index, end: shown.length + w.index + w[0].length, shown: words, said: words });
    }
    shown += part;
  }
  for (const side of ['shown', 'said']) {
    const seq = toks.flatMap((t, i) => t[side].map((w) => [w, i]));
    for (let i = 0; i + want.length <= seq.length; i++) {
      if (want.every((w, j) => seq[i + j][0] === w)) return shown.slice(toks[seq[i][1]].start, toks[seq[i + want.length - 1][1]].end);
    }
  }
  return null;
}

/** What cues on a board can point at: id -> { kind, parts | letters }, as the check registers them. */
function boardIds(board) {
  const ids = new Map();
  const add = (b) => {
    if (!b || typeof b !== 'object') return;
    if (COMPONENTS[b.type] && b.id) {
      const { type, id, side, at, ...params } = b;
      let parts = [];
      try { parts = partNames(type, params); } catch {}
      ids.set(b.id, { kind: 'component', parts });
    } else if (b.type === 'options' && b.id) ids.set(b.id, { kind: 'options', letters: (b.items || []).map((_, k) => 'ABCDEFGH'[k]) });
    else if (b.id) ids.set(b.id, { kind: 'block' });
    for (const m of JSON.stringify(b).matchAll(/\{[a-z]*#([\w-]+)\|/g)) ids.set(m[1], { kind: 'phrase' });
  };
  for (const k of board.beats || []) for (const b of k.show || []) (b?.type === 'figure' ? b.items || [] : [b]).forEach(add);
  return ids;
}

/** Board text fields and numbers drawn on the board, each written back through set(). */
function eachString(x, fn, key) {
  if (typeof x === 'string' || typeof x === 'number') return fn(x, key);
  if (Array.isArray(x)) { x.forEach((y, i) => { const r = eachString(y, fn, key); if (r !== undefined) x[i] = r; }); return undefined; }
  if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { if (['type', 'id', 'side', 'at', 'color', 'kind', 'expr'].includes(k)) continue; const r = eachString(v, fn, k); if (r !== undefined) x[k] = r; }
  return undefined;
}

const SHORT_TEXT_FIELDS = ['caption', 'subtitle', 'note', 'title', 'label', 'text'];

/**
 * The harness's fixes for what a board's check found, made before any repair call (a repair costs a model call and
 * seconds; these cost nothing and never change what the board teaches):
 * - a cue phrase ("at") not in its beat's narration: the narration's own words for it (other case or punctuation, or
 *   the shown side of [[shown|spoken]]), else the cue fires when its beat starts;
 * - a cue at an id the board does not have: the same id in other case, the only options block for an option cue, the
 *   one component with that part; else the cue is dropped (a highlight less, nothing shown wrongly);
 * - a cue at a part a component does not have: its part of that name in other case or as "el_<name>"
 *   (periodic_snippet), the whole component for a highlight; a reveal of nothing is dropped;
 * - the answer board without the verified answer's cue: it is added on the options block (shown first if the board has
 *   none), unless the narration names another option as the answer;
 * - cues written on the board instead of a beat: moved to the beat that says their phrase;
 * - a field a block does not have: a caption or label becomes a text block under it, anything else goes; an enum value
 *   that contains exactly one allowed value is that value ("inclined" -> "incline");
 * - a number written with more digits than its value has, or with its last digit rounded wrongly: the value's own
 *   digits (snapNumber); no other number changes, and an untraced number is still refused.
 * `values` are the numbers the board may show (lessonContext's known values and the board's derived ones); `verified`
 * the computed answer ({ option }); `options` the question's options. Returns the list of changes.
 */
export function fixBoard(plan, bi, report, { values = [], verified = null, options = plan.source?.options || [] } = {}) {
  const board = plan.boards[bi], fixes = [], dropped = new Set(), insertions = [];
  const fix = (path, what) => fixes.push(`${path}: ${what}`);
  const beatOf = (path) => { const m = /^boards\[\d+\]\.beats\[(\d+)\]/.exec(path); return m ? board.beats[Number(m[1])] : null; };
  const ids = boardIds(board);
  const optionBlocks = [...ids].filter(([, t]) => t.kind === 'options').map(([id]) => id);
  for (const e of report.errors) {
    const { path, message } = e;
    let m;
    if ((m = /^"at": "(.*)" is not in this beat's narration$/.exec(message))) {
      const o = objectAt(plan, path), beat = beatOf(path);
      if (!o || !beat || typeof beat.say !== 'string') continue;
      const phrase = findPhrase(o.at, beat.say);
      if (phrase) { fix(path, `at "${o.at}" -> "${phrase}"`); o.at = phrase; } else { fix(path, `at "${o.at}" is not said: fires when the beat starts`); delete o.at; }
    } else if ((m = /^no block, component or \{colour#id\|phrase\} with id "(.+)" on this board$/.exec(message))) {
      const cue = objectAt(plan, path);
      if (!cue?.target) continue;
      const [head, part] = cue.target.split('.');
      const same = [...ids.keys()].filter((id) => id.toLowerCase() === head.toLowerCase());
      const owners = [...ids].filter(([, t]) => t.kind === 'component' && t.parts.includes(head)).map(([id]) => id);
      const target = same.length === 1 ? [same[0], part].filter(Boolean).join('.')
        : ['answer', 'pick', 'strike'].includes(cue.do) && optionBlocks.length === 1 && /^[A-H]$/.test(part || '') ? `${optionBlocks[0]}.${part}`
          : !part && owners.length === 1 ? `${owners[0]}.${head}` : null;
      if (target) { fix(path, `target "${cue.target}" -> "${target}"`); cue.target = target; } else { fix(path, `cue at "${cue.target}", which is not on this board, dropped`); dropped.add(cue); }
    } else if ((m = /^(\w+) \((\w+)\) has no part "(.+)"$/.exec(message))) {
      const cue = objectAt(plan, path), parts = ids.get(m[1])?.parts || [];
      if (!cue?.target) continue;
      const want = m[3].toLowerCase();
      const match = parts.filter((p) => p.toLowerCase() === want || p.toLowerCase() === `el_${want}`);
      if (match.length === 1) { fix(path, `target "${cue.target}" -> "${m[1]}.${match[0]}"`); cue.target = `${m[1]}.${match[0]}`; }
      else if (cue.do !== 'reveal') { fix(path, `target "${cue.target}" -> "${m[1]}" (it has no such part)`); cue.target = m[1]; }
      else { fix(path, `reveal of "${cue.target}", which does not exist, dropped`); dropped.add(cue); }
    } else if ((m = /^"(.+)" has no parts$/.exec(message))) {
      const cue = objectAt(plan, path);
      if (cue?.target) { fix(path, `target "${cue.target}" -> "${m[1]}"`); cue.target = m[1]; }
    } else if (/^reveal needs a component part/.test(message)) {
      const cue = objectAt(plan, path);
      if (!cue) continue;
      if (ids.get(cue.target)?.kind === 'component') { fix(path, 'reveal of a whole component (drawn with its block) dropped'); dropped.add(cue); }
      else { fix(path, 'reveal of a block is a highlight'); cue.do = 'highlight'; }
    } else if (/^(answer|pick|strike) needs an option/.test(message) || /has no option [A-H]$/.test(message)) {
      const cue = objectAt(plan, path);
      if (!cue) continue;
      if (cue.do === 'answer' && board.role === 'answer' && verified?.option && optionBlocks.length === 1) {
        fix(path, `target "${cue.target}" -> "${optionBlocks[0]}.${verified.option}"`); cue.target = `${optionBlocks[0]}.${verified.option}`;
      } else { fix(path, `cue at "${cue.target}", not an option on this board, dropped`); dropped.add(cue); }
    } else if ((m = /must pick the verified answer ([A-H])|the answer cue picks [A-H], but the verified answer is ([A-H])/.exec(message))) {
      const done = answerCue(board, m[1] || m[2], options);
      if (done) fix(path, done);
    } else if (path === `boards[${bi}]` && message === 'has an unknown field "cues"' && Array.isArray(board.cues)) {
      if (!Array.isArray(board.beats) || !board.beats.length) continue;
      for (const cue of board.cues) {
        const k = board.beats.findIndex((b) => cue?.at && typeof b?.say === 'string' && shownText(b.say).toLowerCase().includes(String(cue.at).toLowerCase()));
        const into = board.beats[k >= 0 ? k : board.beats.length - 1];
        if (into && typeof into === 'object') (into.cues ||= []).push(cue);
      }
      fix(path, `${board.cues.length} cue(s) moved into the beats`);
      delete board.cues;
    } else if ((m = /^has an unknown field "(.+)"$/.exec(message)) && /\.show\[\d+\]/.test(path)) {
      const o = objectAt(plan, path);
      if (!o || typeof o !== 'object' || !(m[1] in o)) continue;
      const value = o[m[1]];
      if (m[1] === 'colour' && !o.color) o.color = value;
      // A caption or label on a drawing that has none: the words stay, as a text block under it.
      const item = /^(boards\[\d+\]\.beats\[\d+\])\.show\[(\d+)\] \(\w+\)(?:\.items\[\d+\] \(\w+\))?$/.exec(path);
      if (item && COMPONENTS[o.type] && typeof value === 'string' && value.trim() && SHORT_TEXT_FIELDS.includes(m[1])) {
        const show = objectAt(plan, item[1]).show, top = show[Number(item[2])];
        insertions.push({ show, at: Number(item[2]) + 1, block: { type: 'text', text: value, ...(top.side && { side: top.side }) } });
        fix(path, `"${m[1]}" shown as a text block under it`);
      } else fix(path, `unknown field "${m[1]}" dropped`);
      delete o[m[1]];
    } else if ((m = /^must be one of: (.+)$/.exec(message))) {
      const key = /\.(\w+)$/.exec(path)?.[1], o = key && objectAt(plan, path.slice(0, -key.length - 1));
      const allowed = m[1].split(', '), value = typeof o?.[key] === 'string' ? o[key].toLowerCase() : null;
      const hits = value ? allowed.filter((a) => value.includes(a.toLowerCase())) : [];
      if (hits.length === 1) { fix(path, `"${o[key]}" -> "${hits[0]}"`); o[key] = hits[0]; }
    } else if (e.number) {
      const snapped = snapNumber(e.number, values);
      const beat = beatOf(path);
      if (!snapped || !beat) continue;
      // Every spelling of that number in the place it was found: the narration (and its cue phrases), or one block.
      const re = new RegExp(`(?<![\\d.])${e.number.replace('.', '\\.')}(?![\\d]|\\.\\d)`, 'g');
      const si = /show\[(\d+)\]/.exec(path.slice(path.indexOf(' ')))?.[1];
      if (si === undefined) {
        beat.say = beat.say.replace(re, snapped);
        for (const o of [...(beat.cues || []), ...(beat.show || [])]) if (typeof o?.at === 'string') o.at = o.at.replace(re, snapped);
      } else eachString(beat.show[Number(si)], (x, key) => (typeof x === 'number' ? (x === Number(e.number) ? Number(snapped) : undefined)
        : key === 'at' ? undefined : x.replace(re, snapped)));
      fix(path, `${e.number} written as the computed ${snapped}`);
    }
  }
  for (const x of insertions.sort((a, b) => b.at - a.at)) x.show.splice(x.at, 0, x.block); // later indices first: earlier fixes stay valid
  if (dropped.size) for (const k of board.beats) if (Array.isArray(k.cues)) k.cues = k.cues.filter((c) => !dropped.has(c));
  return fixes;
}

/** The answer board picks the verified option: its answer cue is added or corrected. Returns what was done, or null
 * when the narration itself names another option as the answer (that board needs its words rewritten). */
function answerCue(board, letter, options) {
  const cues = board.beats.flatMap((k) => (k.cues || []).filter((c) => c?.do === 'answer'));
  const named = (L) => board.beats.findIndex((k) => typeof k.say === 'string' && new RegExp(`\\b(?:option|answer is|answer|choice)\\s+${L}\\b`, 'i').test(shownText(k.say)));
  const blocks = board.beats.flatMap((k, ki) => (k.show || []).filter((b) => b?.type === 'options' && b.id).map((b) => [ki, b]));
  if (blocks.length > 1) return null;
  const wrong = cues.map((c) => c.target?.split('.')[1]).find((L) => L && L !== letter);
  if (wrong && named(wrong) >= 0) return null;
  let id = blocks[0]?.[1].id, ki = blocks[0]?.[0];
  if (!id) { // the board never showed the options: they go first, as given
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

/** The board checks, plus one only a lesson with a verified answer needs: the answer board picks that answer. */
export function checkBoard(plan, bi, ctx, verified) {
  let r = validateBoard(plan, bi, ctx);
  if (renameFields(plan, r).length) r = validateBoard(plan, bi, ctx); // a renamed field costs no repair call
  if (plan.boards[bi].role === 'answer' && verified?.option && r.answerCue?.letter !== verified.option) {
    r.errors.push({ path: `boards[${bi}]`, message: r.answerCue ? `the answer cue picks ${r.answerCue.letter}, but the verified answer is ${verified.option}`
      : `the answer board must pick the verified answer ${verified.option} with an "answer" cue`, fix: `{ "do": "answer", "target": "<options id>.${verified.option}" }` });
  }
  return r;
}

/** A board checked after the harness's own fixes (fixBoard, up to three rounds: a fix can uncover another problem).
 * Returns { report, fixes }: what is still wrong goes to a repair call. */
export function settleBoard(plan, bi, ctx, verified) {
  let report = checkBoard(plan, bi, ctx, verified);
  const fixes = [];
  for (let round = 0; round < 3 && report.errors.length; round++) {
    const values = ctx?.known ? [...ctx.known.values] : [];
    if (ctx?.known && plan.boards[bi].derived?.length) addDerived(plan.boards[bi].derived, { ...ctx.known.scope }, values, () => '');
    const done = fixBoard(plan, bi, report, { values, verified });
    if (!done.length) break;
    fixes.push(...done);
    report = checkBoard(plan, bi, ctx, verified);
  }
  return { report, fixes };
}

/**
 * A JSON line whose list was never closed before the next key ('"show":[{...},"cues":[]}]}]}', a slip DeepSeek makes):
 * the "]" goes in before that key, and the closers left over at the end go. Returns the repaired text, or null when there is nothing of this kind to repair
 * (other slips are the JSON reader's: parseJsonAnswer).
 */
export function closeLists(s) {
  const stack = [];
  let out = '', changed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) if (s[j] === '\\') j++;
      if (stack.at(-1) === '[' && /^\s*:/.test(s.slice(j + 1))) { // a key where a list item should be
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
      // The object is complete: what follows is the slip's own closers, now one too many.
      if (!stack.length && changed && /^[\s\]}]*$/.test(s.slice(i + 1))) return out + c;
    }
    out += c;
  }
  return changed ? out : null;
}
