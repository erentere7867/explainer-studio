// The question board without a model: compiled from what the reader already returned for the question (extract.mjs,
// contract in docs/upgrade/PLAN.md section 4): `spoken`, the question as a voice reads it, and `quantities`, each given
// and the unknown as written in the text and as said. The board is ready the moment the lesson starts (photos and PDFs
// too): "Question N." and the question read in 2–4 beats, the question as text with each quantity in the colour it
// keeps for the whole lesson and highlighted as it is said, the options as given, and for the teach type the one-line
// summary. A question read before the reader returned these gets the model-written board instead (live.mjs).
import { shown } from '../build.mjs';
import { normalize } from '../plan/fix.mjs';
import { QUANTITY_COLORS, effectiveStyle } from '../plan/schema.mjs';
import { validateBoard } from '../plan/validate.mjs';
import { inWords, speakFormulas, speakSymbols } from '../shared/speech.mjs';
import { LEADING_OPT_LABEL, LEADING_Q_NUM } from '../shared/text.mjs';

const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻' };
/** "Question 16" is said "Question sixteen": a number in the narration is a number to trace, and this one is not data. */
const spokenNumber = inWords;

/**
 * Question text as the board shows it. The board's markup would read some of a typed question as markup, so outside
 * $...$: braces become brackets, doubled markup characters ("__" of a blank to fill in) are kept apart by an invisible
 * space, and a "$" is a dollar sign. Formulas and powers get their sub- and superscripts ("CO2" -> "CO₂",
 * "K^-1" -> "K⁻¹", "C2O4^2-" -> "C₂O₄²⁻"), as subtitles show them.
 */
export function boardText(s, { tex = true } = {}) {
  const parts = tex ? s.split(/(\$[^$]+\$)/) : [s];
  return parts.map((part, i) => {
    if (i % 2) return part; // TeX the reader kept
    const plain = part.replace(/\$/g, '＄').replace(/\{/g, '(').replace(/\}/g, ')').replace(/([*=_~^])(?=\1)/g, '$1\u200b')
      .replace(/(?<=[\w)])(?=\((?:aq|g|s|l)\))/g, '\u200b'); // a state symbol is not part of the formula: "CO2(g)"
    return shown(plain).replace(/\^\(?([-−+]?\d*[+\-−]?)\)?/g, (m, p) => (p && [...p].every((c) => SUP[c]) ? [...p].map((c) => SUP[c]).join('') : m));
  }).join('');
}

/** The spoken question in 2–4 beats, split between sentences (as evenly as the sentences allow). */
function beatsOf(spoken) {
  const sentences = spoken.trim().split(/(?<=[.?!])\s+(?=["'(\[A-Z0-9])/).filter(Boolean);
  const n = Math.min(4, sentences.length);
  const words = sentences.map((x) => x.split(/\s+/).length), total = words.reduce((a, b) => a + b, 0);
  const out = [];
  let cur = [], acc = 0;
  sentences.forEach((x, i) => {
    cur.push(x);
    acc += words[i];
    const left = sentences.length - i - 1, room = n - out.length - 1;
    // Close a beat at its share of the words, but leave at least one sentence for each beat still to come.
    if (room > 0 && left >= room && (acc >= (total * (out.length + 1)) / n || left === room)) { out.push(cur.join(' ')); cur = []; }
  });
  if (cur.length) out.push(cur.join(' '));
  return out;
}

const UNIT_ENTRIES = [
  ['J/g·°C', 'joules per gram degree Celsius', 'specific heat'],
  ['J/(g·°C)', 'joules per gram degree Celsius', 'specific heat'],
  ['J/g°C', 'joules per gram degree Celsius', 'specific heat'],
  ['J/g·K', 'joules per gram kelvin', 'specific heat'],
  ['J/(g·K)', 'joules per gram kelvin', 'specific heat'],
  ['kJ/mol', 'kilojoules per mole', 'molar energy'],
  ['J/mol', 'joules per mole', 'molar energy'],
  ['kJ K^-1', 'kilojoules per kelvin', 'heat capacity'],
  ['kJ/K', 'kilojoules per kelvin', 'heat capacity'],
  ['g/mol', 'grams per mole', 'molar mass'],
  ['mol/L', 'moles per liter', 'concentration'],
  ['m/s^2', 'meters per second squared', 'acceleration'],
  ['m/s²', 'meters per second squared', 'acceleration'],
  ['m/s', 'meters per second', 'speed'],
  ['km/h', 'kilometers per hour', 'speed'],
  ['mL/min', 'milliliters per minute', 'flow rate'],
  ['L/min', 'liters per minute', 'flow rate'],
  ['g/mL', 'grams per milliliter', 'density'],
  ['g/cm^3', 'grams per cubic centimeter', 'density'],
  ['g/cm³', 'grams per cubic centimeter', 'density'],
  ['kg/m^3', 'kilograms per cubic meter', 'density'],
  ['kg/m³', 'kilograms per cubic meter', 'density'],
  ['(√s)^-1', 'per root second', 'constant'],
  ['grams', 'grams', 'mass'],
  ['gram', 'gram', 'mass'],
  ['kilograms', 'kilograms', 'mass'],
  ['kilogram', 'kilogram', 'mass'],
  ['milligrams', 'milligrams', 'mass'],
  ['milliliters', 'milliliters', 'volume'],
  ['liters', 'liters', 'volume'],
  ['litres', 'liters', 'volume'],
  ['moles', 'moles', 'amount'],
  ['mole', 'mole', 'amount'],
  ['mmHg', 'millimeters of mercury', 'pressure'],
  ['torr', 'torr', 'pressure'],
  ['MPa', 'megapascals', 'pressure'],
  ['kPa', 'kilopascals', 'pressure'],
  ['Pa', 'pascals', 'pressure'],
  ['atm', 'atmospheres', 'pressure'],
  ['kcal', 'kilocalories', 'energy'],
  ['cal', 'calories', 'energy'],
  ['kJ', 'kilojoules', 'energy'],
  ['J', 'joules', 'energy'],
  ['kg', 'kilograms', 'mass'],
  ['mg', 'milligrams', 'mass'],
  ['μg', 'micrograms', 'mass'],
  ['ug', 'micrograms', 'mass'],
  ['g', 'grams', 'mass'],
  ['mL', 'milliliters', 'volume'],
  ['dL', 'deciliters', 'volume'],
  ['L', 'liters', 'volume'],
  ['mM', 'millimolar', 'concentration'],
  ['M', 'molar', 'concentration'],
  ['mmol', 'millimoles', 'amount'],
  ['mol', 'moles', 'amount'],
  ['°C', 'degrees Celsius', 'temperature'],
  ['°F', 'degrees Fahrenheit', 'temperature'],
  ['°', 'degrees', 'angle'],
  ['K', 'kelvin', 'temperature'],
  ['ms', 'milliseconds', 'time'],
  ['min', 'minutes', 'time'],
  ['hr', 'hours', 'time'],
  ['h', 'hours', 'time'],
  ['s', 'seconds', 'time'],
  ['Hz', 'hertz', 'frequency'],
  ['kHz', 'kilohertz', 'frequency'],
  ['MHz', 'megahertz', 'frequency'],
  ['km', 'kilometers', 'length'],
  ['cm', 'centimeters', 'length'],
  ['mm', 'millimeters', 'length'],
  ['nm', 'nanometers', 'wavelength'],
  ['pm', 'picometers', 'length'],
  ['μm', 'micrometers', 'length'],
  ['m', 'meters', 'length'],
  ['N', 'newtons', 'force'],
  ['mV', 'millivolts', 'voltage'],
  ['V', 'volts', 'voltage'],
  ['mA', 'milliamps', 'current'],
  ['A', 'amps', 'current'],
  ['Ω', 'ohms', 'resistance'],
  ['kW', 'kilowatts', 'power'],
  ['W', 'watts', 'power'],
  ['amu', 'atomic mass units', 'mass'],
  ['Da', 'daltons', 'molar mass'],
  ['ppm', 'parts per million', 'concentration'],
  ['ppb', 'parts per billion', 'concentration'],
  ['%', 'percent', 'percentage'],
];
const UNIT_MAP = new Map(UNIT_ENTRIES.map(([u, sp, cat]) => [u, { sp, cat }]));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const UNIT_ALT = UNIT_ENTRIES.map(([u]) => escRe(u)).sort((a, b) => b.length - a.length).join('|');
const QTY_RE = new RegExp(
  `(?<![A-Za-z0-9.])([−-]?\\d+(?:\\.\\d+)?(?:\\s*(?:×|\\\\times|\\*|·)\\s*10\\s*\\^\\s*\\{?\\s*[−-]?\\d+\\s*\\}?)?)(?:\\s*(%)|\\s+(${UNIT_ALT})(?![A-Za-z0-9]))`,
  'g',
);

const SUP_REV = Object.fromEntries(Object.entries(SUP).map(([k, v]) => [v, k]));
const SUB_REV = Object.fromEntries([...'₀₁₂₃₄₅₆₇₈₉'].map((c, i) => [c, String(i)]));

/** Expands a numeric expression (with optional × 10^exp) into TTS-safe words while keeping all digits intact. */
function speakNumeric(raw) {
  let s = raw.trim().replace(/−/g, '-');
  const sci = /^(-?\d+(?:\.\d+)?)\s*(?:×|\\times|\*|·)\s*10\s*\^\s*\{?\s*(-?\d+)\s*\}?$/.exec(s);
  if (sci) {
    const man = sci[1].startsWith('-') ? `minus ${sci[1].slice(1)}` : sci[1];
    const e = Number(sci[2]);
    return `${man} times 10 to the ${e < 0 ? `minus ${-e}` : e}`;
  }
  return s.startsWith('-') ? `minus ${s.slice(1)}` : s;
}

/** Expands a unit string into spoken English, using singular for unit magnitudes of 1. */
function speakUnit(unit, rawNum) {
  const entry = UNIT_MAP.get(unit);
  if (!entry) return unit;
  const val = Number(String(rawNum).replace(/−/g, '-'));
  let sp = entry.sp;
  if (val === 1 && sp.endsWith('s') && !['degrees Celsius', 'degrees Fahrenheit', 'pascals', 'hertz'].includes(sp)) {
    if (sp.endsWith('s') && !sp.includes(' ')) sp = sp.slice(0, -1);
  }
  return sp;
}

/** The question's printed number if known ("3. If F(x)..."), else its ordinal from q.id. */
export function questionNumberOf(q) {
  if (Number.isInteger(q?.number) && q.number > 0 && q.number < 1000) return q.number;
  const m = LEADING_Q_NUM.exec(String(q?.text || '').trim());
  if (m && Number(m[1]) > 0 && Number(m[1]) < 1000) return Number(m[1]);
  return Number(String(q?.id || '').replace(/\D/g, '')) || 1;
}

/** Strips a redundant printed number ("3. ") from question text before displaying under "Question 3". */
export function cleanQuestionText(text) {
  const s = String(text || '').trim();
  const m = LEADING_Q_NUM.exec(s);
  const rest = m ? s.slice(m[0].length).trim() : '';
  return rest || s;
}

/** Spans of `$...$` / `$$...$$` maths blocks so quantity highlights never slice inside TeX. */
function texSpans(s) {
  const out = [];
  for (const m of s.matchAll(/\$\$[^$]+\$\$|\$[^$\n]+\$/g)) out.push([m.index, m.index + m[0].length]);
  return out;
}

/**
 * Deterministic fallback reading when a question lacks `spoken` or `quantities`: extracts up to 5 non-overlapping
 * `<number> <unit>` (or `<number>%`) quantities in reading order and expands units, formulas, calculus and math
 * symbols into natural TTS-safe English while keeping all numeric digits identical to `q.text`.
 */
export function synthesizeReading(q) {
  if (!q || typeof q.text !== 'string' || !q.text.trim()) return null;
  const text = cleanQuestionText(q.text);
  const matches = [];
  const counts = {};
  for (const m of text.matchAll(QTY_RE)) {
    const start = m.index, end = start + m[0].length;
    if (matches.some((x) => start < x.end && end > x.start)) continue;
    const rawNum = m[1], unit = m[2] || m[3];
    const spokenUnit = speakUnit(unit, rawNum);
    const spoken = `${speakNumeric(rawNum)} ${spokenUnit}`;
    const cat = UNIT_MAP.get(unit)?.cat || 'quantity';
    counts[cat] = (counts[cat] || 0) + 1;
    matches.push({ start, end, text: m[0], spoken, kind: 'given', cat });
  }
  const seenCat = {};
  const ord = ['first', 'second', 'third', 'fourth', 'fifth'];
  const quantities = matches.slice(0, 5).map(({ text: t, spoken, kind, cat }) => {
    const means = counts[cat] > 1 ? `${ord[seenCat[cat] = (seenCat[cat] || 0)] || ''} ${cat}`.trim() : cat;
    if (counts[cat] > 1) seenCat[cat]++;
    return { text: t, spoken, kind, means };
  });

  // Build spoken text by replacing every matched quantity with its spoken expansion, then cleaning remaining text.
  let out = '', pos = 0;
  for (const m of matches) {
    out += text.slice(pos, m.start) + m.spoken;
    pos = m.end;
  }
  out += text.slice(pos);

  const ordPow = (e) => ({ 2: 'squared', 3: 'cubed', 4: 'to the fourth', 5: 'to the fifth', n: 'to the n', k: 'to the k' }[e] || `to the power of ${e}`);

  // Unwrap $...$ TeX and expand calculus, trig/log functions and fractions naturally for speech.
  out = out.replace(/\$\$([^$]+)\$\$|\$([^$]+)\$/g, (_, a, b) => a ?? b)
    .replace(/\\ce\{([^}]+)\}/g, '$1')
    .replace(/(?:\\lim|lim)_\{?\s*([^}\s]+)\s*(?:\\to|->|→)\s*([^}\s]+)\s*\}?/g, 'the limit as $1 approaches $2 of ')
    .replace(/(?:\\sum|∑)_\{?\s*([^}=]+)=([^}\s]+)\s*\}?\^\{?\s*([^}\s]+)\s*\}?/g, 'the sum from $1 equals $2 to $3 of ')
    .replace(/(?:\\int|∫)_\{?\s*([^}\s]+)\s*\}?\^\{?\s*([^}\s]+)\s*\}?/g, 'the integral from $1 to $2 of ')
    .replace(/∫\s*from\s+([^\s]+)\s+to\s+([^\s]+)\s*/gi, 'the integral from $1 to $2 of ')
    .replace(/\\(?:frac|tfrac|dfrac)\{([^{}]+)\}\{([^{}]+)\}/g, '$1 over $2')
    .replace(/\\sqrt\{([^{}]+)\}/g, 'the square root of $1')
    .replace(/\bsqrt\(([^)]+)\)/gi, 'the square root of $1')
    .replace(/\bsqrt\b/gi, 'square root of ')
    .replace(/\\(?:sin|cos|tan|cot|sec|csc|arctan|arcsin|arccos|ln|log)\b/g, (m) => ({
      '\\sin': ' sine ', '\\cos': ' cosine ', '\\tan': ' tangent ', '\\cot': ' cotangent ', '\\sec': ' secant ', '\\csc': ' cosecant ',
      '\\arctan': ' arctangent ', '\\arcsin': ' arcsine ', '\\arccos': ' arccosine ', '\\ln': ' natural log ', '\\log': ' log ',
    }[m] || ' '))
    .replace(/\bsin(?=\s*\()/g, 'sine ').replace(/\bcos(?=\s*\()/g, 'cosine ').replace(/\btan(?=\s*\()/g, 'tangent ').replace(/\bln\b/g, 'natural log ')
    .replace(/\\infty\b|∞/g, ' infinity ')
    .replace(/\\pi\b/g, ' pi ').replace(/\\theta\b/g, ' theta ').replace(/\\lambda\b/g, ' lambda ')
    .replace(/\\(?:left|right)([()[\]|.])/g, '$1').replace(/\\[,;:! ]/g, ' ')
    .replace(/\\times/g, ' times ').replace(/\\cdot/g, ' dot ').replace(/\\div/g, ' divided by ')
    .replace(/\\pm/g, ' plus or minus ').replace(/\\approx/g, ' approximately ')
    .replace(/\\(?:to|rightarrow|Rightarrow)/g, ' yields ').replace(/\\Delta/g, 'delta ')
    .replace(/([A-Za-z])'\(([^)]+)\)/g, '$1 prime of $2').replace(/([A-Za-z])'(?![A-Za-z])/g, '$1 prime ')
    .replace(/([A-Za-z0-9)])\s*\(\s*x\s*\)/g, '$1 of x')
    .replace(/\bdt\b/g, 'd t').replace(/\bdx\b/g, 'd x')
    .replace(/(?<=[A-Za-z0-9₀-₉+\-−⁺⁻])\((aq|g|s|l)\)/g, (_, st) => ({ aq: ' aqueous', g: ' gas', s: ' solid', l: ' liquid' }[st]));

  // Expand any remaining scientific notation and superscripts/subscripts/units/symbols.
  out = out
    .replace(/([−-]?\d+(?:\.\d+)?)\s*(?:×|\*)\s*10\s*\^\s*\{?\s*([−-]?\d+)\s*\}?/g, (_, m, e) => speakNumeric(`${m} × 10^${e}`))
    .replace(/\b10\s*\^\s*\{?\s*([−-]?\d+)\s*\}?/g, (_, e) => { const n = Number(String(e).replace(/−/g, '-')); return `10 to the ${n < 0 ? `minus ${-n}` : n}`; })
    .replace(/°\s*C\b/g, 'degrees Celsius').replace(/°\s*F\b/g, 'degrees Fahrenheit').replace(/°/g, ' degrees')
    .replace(/\bK\s*\^\s*-1\b/g, 'per kelvin').replace(/\bs\s*\^\s*-2\b/g, 'per second squared').replace(/\bs\s*\^\s*-1\b/g, 'per second')
    .replace(/\bmol\s*\^\s*-1\b/g, 'per mole')
    .replace(/([A-Za-z)])\^\{?\s*([2-9]|n|k)\s*\}?/g, (_, base, e) => `${base} ${ordPow(e)}`)
    .replace(/\^\s*2\b|²/g, ' squared').replace(/\^\s*3\b|³/g, ' cubed')
    .replace(/√([A-Za-z])/g, 'square root of $1').replace(/√/g, 'square root of ')
    .replace(/ν/g, 'nu').replace(/[Δ∆]/g, 'delta ').replace(/π/g, 'pi').replace(/θ/g, 'theta').replace(/λ/g, 'lambda')
    .replace(/[µμ]/g, 'micro').replace(/×/g, ' times ').replace(/÷/g, ' divided by ')
    .replace(/±/g, ' plus or minus ').replace(/≈/g, ' approximately ')
    .replace(/[→⇒]/g, ' yields ').replace(/←/g, ' from ').replace(/⇌/g, ' in equilibrium with ')
    .replace(/≤/g, ' less than or equal to ').replace(/≥/g, ' greater than or equal to ').replace(/≠/g, ' not equal to ')
    .replace(/∑/g, 'sum ').replace(/∫/g, 'integral ').replace(/·/g, ' dot ').replace(/=\s*\?/g, ' equals what?')
    .replace(/−(?=\d)/g, 'minus ').replace(/−/g, ' minus ');

  // Allow standalone parenthetical formulas like "(N2)" to be spoken by speakFormulas.
  out = out.replace(/(?<=\s)\(([A-Z][a-z]?(?:[A-Z][a-z]?|\d+)*(?:\^?[0-9]*[+\-−])?)\)/g, '( $1 )');
  out = speakFormulas(out).say.replace(/\( (\[\[[^\]]+\]\]) \)/g, '($1)').replace(/\( ([^)]+) \)/g, '($1)');
  // Strip any leftover markup or symbols outside [[shown|spoken]] so validateBoard never rejects TTS text.
  out = out.split(/(\[\[[^\]]*\]\])/).map((part) => (part.startsWith('[[') ? part
    : part.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]/g, (c) => SUP_REV[c] || '')
      .replace(/[₀₁₂₃₄₅₆₇₈₉]/g, (c) => SUB_REV[c] || '')
      .replace(/[$\\*={}~_^]/g, ' ')
      .replace(/[Δ∆×÷≈→←⇒⇌²³⁻⁺°µμ±≤≥≠√∑∫πθλ∞₀₁₂₃₄₅₆₇₈₉]/g, ' '))).join('')
    .replace(/ {2,}/g, ' ').trim();

  return { spoken: out, quantities };
}

/**
 * The question board without a model: compiled from what the reader already returned for the question (extract.mjs,
 * contract in docs/upgrade/PLAN.md section 4), or synthesized deterministically from q.text when omitted.
 */
export function questionBoard(q, { style = 'teach', options = {}, label = '' } = {}) {
  if (typeof q?.text !== 'string' || !q.text.trim()) return null;
  const qNum = questionNumberOf(q);
  const boardLabel = label || `Question ${qNum}`;
  const displayText = cleanQuestionText(q.text);
  if (typeof q.spoken !== 'string' || !q.spoken.trim() || !Array.isArray(q.quantities)) {
    const syn = synthesizeReading(q);
    if (!syn) return null;
    q = { ...q, spoken: typeof q.spoken === 'string' && q.spoken.trim() ? q.spoken : syn.spoken,
      quantities: Array.isArray(q.quantities) ? q.quantities : syn.quantities };
  }
  if (typeof q.spoken !== 'string' || !q.spoken.trim() || !Array.isArray(q.quantities)) return null;
  const st = effectiveStyle(style, options);
  const mathRanges = texSpans(displayText);
  const inTex = (a, b) => mathRanges.some(([s, e]) => a < e && b > s && !(a <= s && b >= e));
  // Each quantity where it is written in displayText, in reading order; spans inside $...$ are skipped so colour markup never splits TeX.
  const found = [];
  let from = 0;
  for (const x of q.quantities) {
    if (!x || typeof x.text !== 'string' || !x.text.trim()) continue;
    let at = displayText.indexOf(x.text, from);
    if (at < 0) at = displayText.indexOf(x.text);
    const end = at + x.text.length;
    if (at < 0 || inTex(at, end) || found.some((f) => at < f.end && end > f.at)) continue;
    found.push({ ...x, at, end });
    from = end;
  }
  found.sort((a, b) => a.at - b.at);
  // One quantity colour each, in reading order; past the fifth, highlightable without a colour of their own.
  const colors = {};
  found.forEach((x, k) => {
    x.id = `q${k + 1}`;
    x.color = QUANTITY_COLORS[k] || '';
    if (x.color) colors[x.color] = String(x.means || x.text).trim().slice(0, 60);
  });
  const cleanOpt = (o) => {
    const s = String(o ?? '').trim();
    const stripped = s.replace(LEADING_OPT_LABEL, '').trim();
    return stripped || s;
  };
  const make = (tex) => {
    let text = '', at = 0;
    for (const x of found) {
      text += `${boardText(displayText.slice(at, x.at), { tex })}{${x.color}#${x.id}|${boardText(x.text, { tex })}}`;
      at = x.end;
    }
    text += boardText(displayText.slice(at), { tex });
    const spoken = q.spoken.trim().replace(/^(?:question\s+\w+[.:]?\s*|\d{1,3}\s*[.):]\s+)/i, '');
    const lines = beatsOf(spoken);
    lines[0] = `Question ${spokenNumber(qNum)}. ${lines[0]}`;
    const beats = lines.map((say) => ({ say, cues: [] }));
    beats[0].show = [{ type: 'text', text }, ...(q.options?.length ? [{ type: 'options', id: 'o', items: q.options.map(cleanOpt) }] : [])];
    // Each quantity lights up as it is said: in the first beat that says it.
    for (const x of found) {
      const words = typeof x.spoken === 'string' && x.spoken.trim();
      const k = words ? beats.findIndex((b) => b.say.toLowerCase().includes(words.toLowerCase())) : -1;
      if (k >= 0) beats[k].cues.push({ do: 'highlight', target: x.id, at: words });
    }
    // Teach: the question in one line, no solving ("[situation] · [given] · want: [quantity]").
    const givens = found.filter((x) => x.kind !== 'unknown' && x.means), unknown = found.find((x) => x.kind === 'unknown' && x.means);
    if (st.roleText('question').includes('one-line summary') && (givens.length || unknown)) {
      const mark = (x) => (x.color ? `{${x.color}|${x.means}}` : x.means);
      const topic = typeof q.topic === 'string' && q.topic.trim();
      beats.push({ say: `In one line: ${topic ? `${topic}; ` : ''}${givens.length ? `given ${givens.map((x) => x.means).join(', ')}` : ''}${unknown ? `${givens.length ? ', and ' : ''}we want ${unknown.means}` : ''}.`,
        show: [{ type: 'box', kind: 'rule', title: 'In one line', text: [topic, ...givens.map(mark), unknown && `want: **${mark(unknown)}**`].filter(Boolean).join(' · ') }] });
    }
    for (const b of beats) if (!b.cues?.length) delete b.cues;
    return { role: 'question', title: boardLabel, beats };
  };
  for (const tex of [true, false]) { // the reader's TeX kept, or (if it does not render) shown as typed
    const board = make(tex);
    const draft = { version: 1, style, options, label: boardLabel, topic: '-', colors: { ...colors }, key_sentence: '-', answer: { text: '-' },
      source: { text: displayText, options: (q.options || []).map(cleanOpt) }, facts: {}, boards: [board] };
    speakSymbols(draft); normalize(draft); // the harness's own fixes, as on every board
    const r = validateBoard(draft, 0);
    if (!r.errors.length) return { board, colors: draft.colors, held: r.held };
  }
  return null;
}
