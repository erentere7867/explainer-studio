// Deterministic question board compiler (zero model calls) from extracted or synthesized readings.
import { shown } from '../build.mjs';
import { normalize } from '../plan/fix.mjs';
import { QUANTITY_COLORS, effectiveStyle } from '../plan/schema.mjs';
import { validateBoard } from '../plan/validate.mjs';
import { cleanQuestionText, questionNumberOf } from '../shared/question.mjs';
import { SUB_REV, SUP_MAP, SUP_REV, inWords, mapSpoken, speakFormulas, speakSymbols } from '../shared/speech.mjs';
import { mathSpans, splitMath, stripOptionLabel } from '../shared/text.mjs';
import { knowsLevel } from './topic.mjs';

export function boardText(s, { tex = true } = {}) {
  return (tex ? splitMath(s) : [s]).map((part, i) => {
    if (i % 2) return part;
    const plain = part.replace(/\$/g, '＄').replace(/\{/g, '(').replace(/\}/g, ')').replace(/([*=_~^])(?=\1)/g, '$1\u200b')
      .replace(/(?<=[\w)])(?=\((?:aq|g|s|l)\))/g, '\u200b');
    return shown(plain).replace(/\^\(?([-−+]?\d*[+\-−]?)\)?/g, (m, p) => (p && [...p].every((c) => SUP_MAP[c]) ? [...p].map((c) => SUP_MAP[c]).join('') : m));
  }).join('');
}

function beatsOf(spoken) {
  const sentences = spoken.trim().split(/(?<=[.?!])\s+(?=["'(\[A-Z0-9])/).filter(Boolean);
  const n = Math.min(4, sentences.length), words = sentences.map((x) => x.split(/\s+/).length), total = words.reduce((a, b) => a + b, 0);
  const out = [];
  let cur = [], acc = 0;
  sentences.forEach((x, i) => {
    cur.push(x); acc += words[i];
    const left = sentences.length - i - 1, room = n - out.length - 1;
    if (room > 0 && left >= room && (acc >= (total * (out.length + 1)) / n || left === room)) { out.push(cur.join(' ')); cur = []; }
  });
  if (cur.length) out.push(cur.join(' '));
  return out;
}

// Grouped unit table: [comma-separated unit variants, spoken English, quantity category].
const UNIT_GROUPS = [
  ['J/g·°C,J/(g·°C),J/g°C', 'joules per gram degree Celsius', 'specific heat'], ['J/g·K,J/(g·K)', 'joules per gram kelvin', 'specific heat'],
  ['kJ/mol', 'kilojoules per mole', 'molar energy'], ['J/mol', 'joules per mole', 'molar energy'],
  ['kJ K^-1,kJ/K', 'kilojoules per kelvin', 'heat capacity'], ['g/mol', 'grams per mole', 'molar mass'],
  ['mol/L', 'moles per liter', 'concentration'], ['m/s^2,m/s²', 'meters per second squared', 'acceleration'],
  ['m/s', 'meters per second', 'speed'], ['km/h', 'kilometers per hour', 'speed'],
  ['mL/min', 'milliliters per minute', 'flow rate'], ['L/min', 'liters per minute', 'flow rate'],
  ['g/mL', 'grams per milliliter', 'density'], ['g/cm^3,g/cm³', 'grams per cubic centimeter', 'density'],
  ['kg/m^3,kg/m³', 'kilograms per cubic meter', 'density'], ['(√s)^-1', 'per root second', 'constant'],
  ['grams,g', 'grams', 'mass'], ['gram', 'gram', 'mass'], ['kilograms,kg', 'kilograms', 'mass'], ['kilogram', 'kilogram', 'mass'],
  ['milligrams,mg', 'milligrams', 'mass'], ['μg,ug', 'micrograms', 'mass'], ['amu', 'atomic mass units', 'mass'], ['Da', 'daltons', 'molar mass'],
  ['milliliters,mL', 'milliliters', 'volume'], ['dL', 'deciliters', 'volume'], ['liters,litres,L', 'liters', 'volume'],
  ['moles,mol', 'moles', 'amount'], ['mole', 'mole', 'amount'], ['mmol', 'millimoles', 'amount'],
  ['mmHg', 'millimeters of mercury', 'pressure'], ['torr', 'torr', 'pressure'], ['MPa', 'megapascals', 'pressure'],
  ['kPa', 'kilopascals', 'pressure'], ['Pa', 'pascals', 'pressure'], ['atm', 'atmospheres', 'pressure'],
  ['kcal', 'kilocalories', 'energy'], ['cal', 'calories', 'energy'], ['kJ', 'kilojoules', 'energy'], ['J', 'joules', 'energy'],
  ['mM', 'millimolar', 'concentration'], ['M', 'molar', 'concentration'], ['ppm', 'parts per million', 'concentration'], ['ppb', 'parts per billion', 'concentration'],
  ['°C', 'degrees Celsius', 'temperature'], ['°F', 'degrees Fahrenheit', 'temperature'], ['K', 'kelvin', 'temperature'], ['°', 'degrees', 'angle'],
  ['ms', 'milliseconds', 'time'], ['min', 'minutes', 'time'], ['hr,h', 'hours', 'time'], ['s', 'seconds', 'time'],
  ['Hz', 'hertz', 'frequency'], ['kHz', 'kilohertz', 'frequency'], ['MHz', 'megahertz', 'frequency'],
  ['km', 'kilometers', 'length'], ['cm', 'centimeters', 'length'], ['mm', 'millimeters', 'length'], ['nm', 'nanometers', 'wavelength'],
  ['pm', 'picometers', 'length'], ['μm', 'micrometers', 'length'], ['m', 'meters', 'length'],
  ['N', 'newtons', 'force'], ['mV', 'millivolts', 'voltage'], ['V', 'volts', 'voltage'], ['mA', 'milliamps', 'current'], ['A', 'amps', 'current'],
  ['Ω', 'ohms', 'resistance'], ['kW', 'kilowatts', 'power'], ['W', 'watts', 'power'], ['%', 'percent', 'percentage'],
];
const UNIT_MAP = new Map();
for (const [keys, sp, cat] of UNIT_GROUPS) for (const u of keys.split(',')) UNIT_MAP.set(u, { sp, cat });
const UNIT_ALT = [...UNIT_MAP.keys()].map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|');
const QTY_RE = new RegExp(`(?<![A-Za-z0-9.])([−-]?\\d+(?:\\.\\d+)?(?:\\s*(?:×|\\\\times|\\*|·)\\s*10\\s*\\^\\s*\\{?\\s*[−-]?\\d+\\s*\\}?)?)(?:\\s*(%)|\\s+(${UNIT_ALT})(?![A-Za-z0-9]))`, 'g');

function speakNumeric(raw) {
  const s = raw.trim().replace(/−/g, '-');
  const sci = /^(-?\d+(?:\.\d+)?)\s*(?:×|\\times|\*|·)\s*10\s*\^\s*\{?\s*(-?\d+)\s*\}?$/.exec(s);
  if (sci) {
    const man = sci[1].startsWith('-') ? `minus ${sci[1].slice(1)}` : sci[1], e = Number(sci[2]);
    return `${man} times 10 to the ${e < 0 ? `minus ${-e}` : e}`;
  }
  return s.startsWith('-') ? `minus ${s.slice(1)}` : s;
}

function speakUnit(unit, rawNum) {
  const entry = UNIT_MAP.get(unit);
  if (!entry) return unit;
  let sp = entry.sp;
  if (Number(String(rawNum).replace(/−/g, '-')) === 1 && sp.endsWith('s') && !sp.includes(' ') && !['pascals', 'hertz'].includes(sp)) sp = sp.slice(0, -1);
  return sp;
}

const FN_WORDS = { sin: 'sine', cos: 'cosine', tan: 'tangent', cot: 'cotangent', sec: 'secant', csc: 'cosecant', arctan: 'arctangent', arcsin: 'arcsine', arccos: 'arccosine', ln: 'natural log', log: 'log' };
const ORD_POW = { 2: 'squared', 3: 'cubed', 4: 'to the fourth', 5: 'to the fifth', n: 'to the n', k: 'to the k' };
const STATES = { aq: ' aqueous', g: ' gas', s: ' solid', l: ' liquid' };

function readTexArg(s, i) {
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] === '{') {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return { arg: s.slice(i + 1, j), end: j + 1 };
    }
    return null;
  }
  const m = /^(?:\\[A-Za-z]+|[^\s^{}_])/.exec(s.slice(i));
  return m ? { arg: m[0], end: i + m[0].length } : null;
}

// Balanced-brace scanner for \int, \sum, and \lim so compound limits like \int_1^{\sin(x^2)} stay intact.
function speakBigOps(s) {
  const opRe = /(?:\\(int|sum|lim)(?![A-Za-z])|([∫∑]))/g;
  let out = '', pos = 0, m;
  while ((m = opRe.exec(s))) {
    const op = m[1] || (m[2] === '∫' ? 'int' : 'sum');
    let i = opRe.lastIndex;
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '_') continue;
    const sub = readTexArg(s, i + 1);
    if (!sub) continue;
    if (op === 'lim') {
      const arrow = /^\s*(.*?)\s*(?:\\to|->|→)\s*(.+?)\s*$/.exec(sub.arg);
      if (!arrow) continue;
      out += `${s.slice(pos, m.index)}the limit as ${arrow[1]} approaches ${arrow[2]} of `;
      pos = opRe.lastIndex = sub.end;
      continue;
    }
    let j = sub.end;
    while (j < s.length && /\s/.test(s[j])) j++;
    if (s[j] !== '^') continue;
    const sup = readTexArg(s, j + 1);
    if (!sup) continue;
    if (op === 'sum') {
      const eq = /^(.*?)=(.+)$/.exec(sub.arg.trim());
      if (!eq) continue;
      out += `${s.slice(pos, m.index)}the sum from ${eq[1].trim()} equals ${eq[2].trim()} to ${sup.arg.trim()} of `;
    } else {
      out += `${s.slice(pos, m.index)}the integral from ${sub.arg.trim()} to ${sup.arg.trim()} of `;
    }
    pos = opRe.lastIndex = sup.end;
  }
  return out + s.slice(pos);
}

const SPEECH_RULES = [
  [/\\(?:left|right)([()[\]|.])/g, '$1'],
  [/\{\s*(\([^()]+\))\s*\}/g, '$1'],
  [/∫\s*from\s+([^\s]+)\s+to\s+([^\s]+)\s*/gi, 'the integral from $1 to $2 of '],
  [/\\(?:frac|tfrac|dfrac)\{([^{}]+)\}\{([^{}]+)\}/g, '$1 over $2'], [/\\sqrt\{([^{}]+)\}|\bsqrt\(([^)]+)\)/gi, (_, a, b) => `the square root of ${a ?? b}`],
  [/\\sqrt\s*(?=\{)/gi, ' the square root of '],
  [/\bsqrt\b/gi, 'square root of '],
  [/\\(sin|cos|tan|cot|sec|csc|arctan|arcsin|arccos|ln|log)\s*\^\s*(?:\{\s*([2-9]|n|k)\s*\}|([2-9]|n|k))(?=\s*[(A-Za-z0-9\\])/g, (_, f, e1, e2) => ` ${FN_WORDS[f]} ${ORD_POW[e1 ?? e2]} of `],
  [/\\(sin|cos|tan|cot|sec|csc|arctan|arcsin|arccos|ln|log)(?=\s*\()/g, (_, f) => ` ${FN_WORDS[f]} of `],
  [/\\(sin|cos|tan|cot|sec|csc|arctan|arcsin|arccos|ln|log)\b/g, (_, f) => ` ${FN_WORDS[f]} `],
  [/\b(sin|cos|tan)(?=\s*\()/g, (_, f) => `${FN_WORDS[f]} of `], [/\bln\b/g, 'natural log '],
  [/\\infty\b|∞/g, ' infinity '], [/\\(pi|theta|lambda)\b/g, ' $1 '], [/\\[,;:! ]/g, ' '],
  [/\\times|×/g, ' times '], [/\\cdot|·/g, ' dot '], [/\\div|÷/g, ' divided by '], [/\\pm|±/g, ' plus or minus '], [/\\approx|≈/g, ' approximately '],
  [/\\(?:to|rightarrow|Rightarrow)|[→⇒]/g, ' yields '], [/\\Delta|[Δ∆]/g, 'delta '],
  [/([A-Za-z])'\(([^)]+)\)/g, '$1 prime of $2'], [/([A-Za-z])'(?![A-Za-z])/g, '$1 prime '], [/([A-Za-z0-9)])\s*\(\s*x\s*\)/g, '$1 of x'],
  [/\bd([a-z])\s*\/\s*d([a-z])\b/g, 'd $1 by d $2'], [/\bd([tx])\b/g, 'd $1'], [/(?<=[A-Za-z0-9₀-₉+\-−⁺⁻])\((aq|g|s|l)\)/g, (_, st) => STATES[st]],
  [/([−-]?\d+(?:\.\d+)?)\s*(?:×|\*)\s*10\s*\^\s*\{?\s*([−-]?\d+)\s*\}?/g, (_, m, e) => speakNumeric(`${m} × 10^${e}`)],
  [/\b10\s*\^\s*\{?\s*([−-]?\d+)\s*\}?/g, (_, e) => { const n = Number(String(e).replace(/−/g, '-')); return `10 to the ${n < 0 ? `minus ${-n}` : n}`; }],
  [/°\s*C\b/g, 'degrees Celsius'], [/°\s*F\b/g, 'degrees Fahrenheit'], [/°/g, ' degrees'],
  [/\bK\s*\^\s*-1\b/g, 'per kelvin'], [/\bs\s*\^\s*-2\b/g, 'per second squared'], [/\bs\s*\^\s*-1\b/g, 'per second'], [/\bmol\s*\^\s*-1\b/g, 'per mole'],
  [/\bm\s*\/\s*s\s*(?:\^\s*2\b|²)/g, 'meters per second squared'], [/\bm\s*\/\s*s\b/g, 'meters per second'],
  [/([A-Za-z)])\^(?:\{\s*([2-9]|n|k)\s*\}|([2-9]|n|k)\b)/g, (_, b, e1, e2) => `${b} ${ORD_POW[e1 ?? e2] || `to the power of ${e1 ?? e2}`} `],
  [/\^\s*2\b|²/g, ' squared'], [/\^\s*3\b|³/g, ' cubed'], [/√([A-Za-z])/g, 'square root of $1'], [/√/g, 'square root of '],
  [/ν/g, 'nu'], [/π/g, 'pi'], [/θ/g, 'theta'], [/λ/g, 'lambda'], [/[µμ]/g, 'micro'], [/←/g, ' from '], [/⇌/g, ' in equilibrium with '],
  [/≤/g, ' less than or equal to '], [/≥/g, ' greater than or equal to '], [/≠/g, ' not equal to '], [/∑/g, 'sum '], [/∫/g, 'integral '],
  [/=\s*\?/g, ' equals what?'], [/\s*(?<![<>!=])=(?!=)\s*/g, ' equals '], [/(?<=[\w)])\s+[-−]\s+(?=[\w(])/g, ' minus '], [/\s*\+\s*/g, ' plus '], [/−(?=\d)/g, 'minus '], [/−/g, ' minus '],
  [/\bof\s*\(([^()]+)\)/g, (_, inner) => `of ${inner.trim()}`],
];

export function synthesizeReading(q) {
  if (!q || typeof q.text !== 'string' || !q.text.trim()) return null;
  const text = cleanQuestionText(q.text), matches = [], counts = {};
  for (const m of text.matchAll(QTY_RE)) {
    const start = m.index, end = start + m[0].length;
    if (matches.some((x) => start < x.end && end > x.start)) continue;
    const rawNum = m[1], unit = m[2] || m[3], cat = UNIT_MAP.get(unit)?.cat || 'quantity';
    counts[cat] = (counts[cat] || 0) + 1;
    matches.push({ start, end, text: m[0], spoken: `${speakNumeric(rawNum)} ${speakUnit(unit, rawNum)}`, kind: 'given', cat });
  }
  const seenCat = {}, ord = ['first', 'second', 'third', 'fourth', 'fifth'];
  const quantities = [];
  for (const { text: t, spoken, kind, cat } of matches.slice(0, 5)) {
    const idx = seenCat[cat] || 0;
    if (counts[cat] > 1) seenCat[cat] = idx + 1;
    quantities.push({ text: t, spoken, kind, means: counts[cat] > 1 ? `${ord[idx] || ''} ${cat}`.trim() : cat });
  }
  let out = '', pos = 0;
  for (const m of matches) { out += text.slice(pos, m.start) + m.spoken; pos = m.end; }
  out += text.slice(pos);
  out = out.replace(/\$\$([^$]+)\$\$|\$([^$]+)\$/g, (_, a, b) => a ?? b).replace(/\\ce\{([^}]+)\}/g, '$1');
  out = speakBigOps(out);
  // Collapse chemical subscripts (SO_4 -> SO4, H_2O -> H2O) and speak ion charges (Li^{2+}, Fe^{3+}, SO_4^{2-}) before +/- become words.
  out = out.replace(/([A-Z][a-z]?)_\{?(\d+)\}?/g, '$1$2')
    .replace(/([A-Z][a-z]?(?:[A-Z][a-z]?|\d+)*)\s*\^\s*(?:\{\s*(\d*[+−-])\s*\}|(\d*[+−-]))/g, (_, base, c1, c2) => {
      const charge = (c1 ?? c2).replace('−', '-');
      const spoken = speakFormulas(`${base}${charge}`).say;
      if (spoken.includes('[[')) return spoken;
      const n = charge.slice(0, -1), word = charge.endsWith('+') ? 'plus' : 'minus';
      return `${base} ${n ? `${n} ` : ''}${word}`;
    });
  for (const [re, rep] of SPEECH_RULES) out = mapSpoken(out, (p) => p.replace(re, rep));
  out = mapSpoken(out, (p) => p.replace(/(?<=\s)\(([A-Z][a-z]?(?:[A-Z][a-z]?|\d+)*(?:\^?[0-9]*[+\-−])?)\)/g, '( $1 )'));
  out = mapSpoken(out, (p) => speakFormulas(p).say).replace(/\( (\[\[[^\]]+\]\]) \)/g, '($1)').replace(/\( ([^)]+) \)/g, '($1)');
  out = mapSpoken(out, (p) => p.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]/g, (c) => SUP_REV[c] || '').replace(/[₀₁₂₃₄₅₆₇₈₉]/g, (c) => SUB_REV[c] || '')
    .replace(/[$\\*={}~_^Δ∆×÷≈→←⇒⇌²³⁻⁺°µμ±≤≥≠√∑∫πθλ∞₀₁₂₃₄₅₆₇₈₉]/g, ' ')).replace(/ {2,}/g, ' ').trim();
  return { spoken: out, quantities };
}

export function questionBoard(q, { style = 'teach', options = {}, label = '' } = {}) {
  if (typeof q?.text !== 'string' || !q.text.trim()) return null;
  const qNum = questionNumberOf(q), boardLabel = label || `Question ${qNum}`, displayText = cleanQuestionText(q.text);
  if (typeof q.spoken !== 'string' || !q.spoken.trim() || !Array.isArray(q.quantities)) {
    const syn = synthesizeReading(q);
    if (!syn) return null;
    q = { ...q, spoken: typeof q.spoken === 'string' && q.spoken.trim() ? q.spoken : syn.spoken,
      quantities: Array.isArray(q.quantities) ? q.quantities : syn.quantities };
  }
  if (typeof q.spoken !== 'string' || !q.spoken.trim() || !Array.isArray(q.quantities)) return null;
  const st = effectiveStyle(style, options), mathRanges = [...mathSpans(displayText)];
  const inTex = (a, b) => mathRanges.some(({ start: s, end: e }) => a < e && b > s && !(a <= s && b >= e));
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
  const colors = {};
  found.forEach((x, k) => {
    x.id = `q${k + 1}`;
    x.color = QUANTITY_COLORS[k] || '';
    if (x.color) colors[x.color] = String(x.means || x.text).trim().slice(0, 60);
  });
  const make = (tex) => {
    let text = '', at = 0;
    for (const x of found) { text += `${boardText(displayText.slice(at, x.at), { tex })}{${x.color}#${x.id}|${boardText(x.text, { tex })}}`; at = x.end; }
    text += boardText(displayText.slice(at), { tex });
    const lines = beatsOf(q.spoken.trim().replace(/^(?:question\s+\w+[.:]?\s*|\d{1,3}\s*[.):]\s+)/i, ''));
    lines[0] = `Question ${inWords(qNum)}. ${lines[0]}`;
    const beats = lines.map((say) => ({ say, cues: [] }));
    beats[0].show = [{ type: 'text', text }, ...(q.options?.length ? [{ type: 'options', id: 'o', items: q.options.map(stripOptionLabel) }] : [])];
    for (const x of found) {
      const words = typeof x.spoken === 'string' && x.spoken.trim();
      const k = words ? beats.findIndex((b) => b.say.toLowerCase().includes(words.toLowerCase())) : -1;
      if (k >= 0) beats[k].cues.push({ do: 'highlight', target: x.id, at: words });
    }
    const givens = found.filter((x) => x.kind !== 'unknown' && x.means), unknown = found.find((x) => x.kind === 'unknown' && x.means);
    if (st.roleText('question').includes('one-line summary') && (givens.length || unknown)) {
      const mark = (x) => (x.color ? `{${x.color}|${x.means}}` : x.means), topic = typeof q.topic === 'string' && q.topic.trim();
      beats.push({
        say: `In one line: ${topic ? `${topic}; ` : ''}${givens.length ? `given ${givens.map((x) => x.means).join(', ')}` : ''}${unknown ? `${givens.length ? ', and ' : ''}we want ${unknown.means}` : ''}.`,
        show: [{ type: 'box', kind: 'rule', title: 'In one line', text: [topic, ...givens.map(mark), unknown && `want: **${mark(unknown)}**`].filter(Boolean).join(' · ') }],
      });
    }
    for (const b of beats) if (!b.cues?.length) delete b.cues;
    return { role: 'question', title: boardLabel, beats };
  };
  for (const tex of [true, false]) {
    const board = make(tex);
    const draft = { version: 1, style, options, label: boardLabel, topic: '-', colors: { ...colors }, key_sentence: '-', answer: { text: '-' },
      source: { text: displayText, options: (q.options || []).map(stripOptionLabel) }, facts: {}, boards: [board] };
    speakSymbols(draft); normalize(draft);
    const r = validateBoard(draft, 0);
    if (!r.errors.length) return { board, colors: draft.colors, held: r.held };
  }
  return null;
}

/**
 * The verified answer as a board, with no model call: the option picked with the rest struck, or the computed value
 * in an answer box. A question lesson ends on it when the writer's own answer board is missing or failed its check.
 */
export function answerBoard(plan, verified) {
  const options = plan.source?.options || [];
  if (verified.option) {
    return { role: 'answer', title: 'The answer', beats: [{ say: `The answer is option ${verified.option}.`,
      show: [{ type: 'options', id: 'o', items: options.map(stripOptionLabel) }], cues: [{ do: 'answer', target: `o.${verified.option}`, at: `option ${verified.option}` }] }] };
  }
  if (!Number.isFinite(verified.value)) {
    const exact = typeof verified.exact === 'string' ? verified.exact.trim() : '';
    if (!exact) return null;
    const shownExact = /\$/.test(exact) ? exact : (/\\[a-zA-Z]+|[\^_{}]/.test(exact) ? `$${exact}$` : exact);
    const said = (synthesizeReading({ text: shownExact })?.spoken || exact).replace(/\.$/, '');
    return { role: 'answer', title: 'The answer', beats: [{ say: `The answer is ${said}.`, show: [{ type: 'box', kind: 'answer', text: shownExact }] }] };
  }
  const v = verified.value, a = Math.abs(v), unit = verified.unit || '';
  const [man, exp] = a && (a >= 1e6 || a < 1e-3) ? v.toExponential(3).split('e').map(Number) : [+v.toPrecision(4), 0];
  const number = exp ? `${man} × 10^${exp}` : String(man), shownValue = exp ? `$${man} \\times 10^{${exp}}$` : String(man);
  const said = `${speakNumeric(number)}${unit ? ` ${speakUnit(unit, number)}` : ''}`;
  return { role: 'answer', title: 'The answer', beats: [{ say: `The answer is ${said}.`, show: [{ type: 'box', kind: 'answer', text: `${shownValue}${unit ? ` ${unit}` : ''}` }] }] };
}

// What the lesson builds on, by the student's level: [said, shown].
const BUILDS_ON = { zero: ['We start from the very beginning', 'From the very beginning'], basics: ['It builds on the basics you already know', 'Builds on the basics'],
  solid: ['We skip the basics and spend the time on the hard part', 'Straight to the hard part'] };

/**
 * The opening card of a topic lesson, made from the request alone so it plays at once while the lesson is written:
 * the topic and what it builds on, in two short sentences, with no formula, number or answer (the hook keeps its
 * puzzle). A topic named with digits or symbols gets no card: naming it is the lesson's job.
 */
export function topicBoard(topic, { style = 'topic', options = {} } = {}) {
  const words = String(topic?.topic || '').replace(/\s+/g, ' ').trim(), name = words.charAt(0).toUpperCase() + words.slice(1);
  if (!name || name.length > 80 || /[\d=^$\\{}<>_*|]/.test(name)) return null;
  const [said, shown] = BUILDS_ON[knowsLevel(topic.knows)];
  const board = { role: 'title', title: 'Today\'s topic', beats: [{ say: `Today: ${name}. ${said}, and at the end you try it yourself.`,
    show: [{ type: 'text', text: `**${name}**` }, { type: 'list', items: [shown, 'At the end: you try it yourself'] }] }] };
  const draft = { version: 1, style, options, label: name, topic: name, colors: {}, key_sentence: '-', answer: { text: '-' }, source: { text: name, options: [] }, facts: {}, boards: [board] };
  speakSymbols(draft); normalize(draft);
  const r = validateBoard(draft, 0);
  return r.errors.length ? null : { board, colors: {}, held: r.held };
}
