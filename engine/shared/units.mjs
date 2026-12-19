const PREFIX = { G: 1e9, M: 1e6, k: 1e3, h: 1e2, d: 1e-1, c: 1e-2, m: 1e-3, µ: 1e-6, μ: 1e-6, u: 1e-6, n: 1e-9, p: 1e-12 };
const WORD_PRE = { giga: 'G', mega: 'M', kilo: 'k', hecto: 'h', deci: 'd', centi: 'c', milli: 'm', micro: 'µ', nano: 'n', pico: 'p' };
const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };
const BASE_UNITS = new Set([
  'm', 'g', 's', 'min', 'h', 'd', 'yr', 'A', 'K', 'mol', 'cd',
  'L', 'N', 'Pa', 'J', 'W', 'C', 'V', 'F', 'Ω', 'S', 'Wb', 'T', 'H', 'Hz',
  '°C', '°F', 'deg', 'rad', 'sr', 'lm', 'lx', 'Bq', 'Gy', 'Sv', 'kat',
  'bar', 'atm', 'torr', 'mmHg', 'psi', 'cal', 'eV', 'u', 'Da', 'amu',
  'in', 'ft', 'yd', 'mi', 'oz', 'lb', 'gal', 'qt', 'pt', 'fl',
  '%', 'ppm', 'ppb', 'Å', 'rpm', 'bit', 'B', 'ohm',
]);
const SINGLE_CI = new Set(['j', 'k', 'n', 'v', 'w']);
const pre = (p) => (p ? WORD_PRE[p.toLowerCase()] : '');

const normUnit = (u) => String(u ?? '').trim()
  .replace(/\s*[.,;!?]+$/g, '')
  .replace(/[⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (r) => `^${[...r].map((c) => SUP[c]).join('')}`)
  .normalize('NFKC').replace(/[−–]/g, '-')
  .replace(/\b(square|cubic)\s+(?:(kilo|centi|milli))?met(?:er|re)s?\b/gi,
    (_, p, x) => `${pre(x)}m^${p.toLowerCase() === 'square' ? 2 : 3}`)
  .replace(/\b(kilo|deci|centi|milli|micro)?lit(?:er|re)s?\b/gi, (_, x) => `${pre(x)}L`)
  .replace(/\b(kilo|centi|milli|micro|nano)?met(?:er|re)s?\b/gi, (_, x) => `${pre(x)}m`)
  .replace(/\b(kilo|centi|milli|micro|nano)?grams?\b/gi, (_, x) => `${pre(x)}g`)
  .replace(/\b(kilo|milli|micro|nano)?moles?\b/gi, (_, x) => `${pre(x)}mol`)
  .replace(/\b(mega|kilo|milli|micro)?joules?\b/gi, (_, x) => `${pre(x)}J`)
  .replace(/\b(mega|kilo|milli)?newtons?\b/gi, (_, x) => `${pre(x)}N`)
  .replace(/\b(mega|kilo|hecto|milli)?pascals?\b/gi, (_, x) => `${pre(x)}Pa`)
  .replace(/\b(mega|kilo|milli|micro)?watts?\b/gi, (_, x) => `${pre(x)}W`)
  .replace(/\b(kilo|milli|micro)?volts?\b/gi, (_, x) => `${pre(x)}V`)
  .replace(/\b(milli|micro|nano)?amp(?:ere)?s?\b/gi, (_, x) => `${pre(x)}A`)
  .replace(/\b(mega|kilo|milli)?ohms?\b/gi, (_, x) => `${pre(x)}Ω`)
  .replace(/\bkilohms?\b/gi, 'kΩ')
  .replace(/\bkelvins?\b/gi, 'K').replace(/\bhertz\b/gi, 'Hz')
  .replace(/\b(?:seconds?|secs?)\b/gi, 's').replace(/\b(?:minutes?|mins?)\b/gi, 'min').replace(/\b(?:hours?|hrs?)\b/gi, 'h')
  .replace(/\bmph\b/gi, '(mi/h)').replace(/\b(?:kph|kmh)\b/gi, '(km/h)')
  .replace(/\bkj\b/gi, 'kJ').replace(/\bkpa\b/gi, 'kPa')
  .replace(/(?<![A-Za-zµμ])([mµμunp]?)M(?![A-Za-zΩ])/g, (_, x) => `(${x === 'u' || x === 'μ' ? 'µ' : x}mol/L)`)
  .replace(/\bmolar\b/gi, '(mol/L)')
  .replace(/\bdeg(?:rees?)?\s*([CF])\b/gi, '°$1').replace(/\^\s*°/g, '°').replace(/[·×⋅]/g, '*').trim();

const isKnownAtom = (a) => {
  if (BASE_UNITS.has(a) || SINGLE_CI.has(a)) return true;
  const low = a.toLowerCase();
  for (const b of BASE_UNITS) if (b.length > 1 && b.toLowerCase() === low) return true;
  if (a.length >= 2 && PREFIX[a[0]]) {
    const rest = a.slice(1);
    if (BASE_UNITS.has(rest) || SINGLE_CI.has(rest)) return true;
    const rlow = rest.toLowerCase();
    for (const b of BASE_UNITS) if (b.length > 1 && b.toLowerCase() === rlow) return true;
  }
  return false;
};

const canonAtom = (r) => {
  const c = /^°[CF]$/i.test(r) ? `°${r[1].toUpperCase()}` : r === 'l' ? 'L'
    : /^[GMkdcmµμunp]l$/.test(r) ? `${r[0]}L` : r.replace(/μ/g, 'µ');
  return c.endsWith('s') && c.length > 2 && !isKnownAtom(c) && isKnownAtom(c.slice(0, -1)) ? c.slice(0, -1) : c;
};

export function unitFactors(u) {
  const s = normUnit(u);
  if (!s) return {};
  const toks = [];
  for (let i = 0; i < s.length;) {
    if (/\s/.test(s[i])) { i++; continue; }
    if ('()/^*'.includes(s[i])) { toks.push([s[i], s[i++]]); continue; }
    const m = /^([+-]?\d+)|^(°[CFcf]?|[A-Za-zµμΩÅ%]+)/.exec(s.slice(i));
    if (!m) return null;
    toks.push(m[1] ? ['n', Number(m[1])] : /^per$/i.test(m[2]) ? ['per'] : ['a', canonAtom(m[2])]);
    i += m[0].length;
  }
  let pos = 0;
  const add = (dst, src, k) => { for (const [a, e] of Object.entries(src)) dst[a] = (dst[a] || 0) + e * k; };
  const readExp = () => (toks[pos]?.[0] === '^' ? (toks[++pos]?.[0] === 'n' ? toks[pos++][1] : null) : toks[pos]?.[0] === 'n' ? toks[pos++][1] : 1);
  const parseItem = () => {
    const t = toks[pos];
    if (!t) return null;
    if (t[0] === '(') {
      pos++;
      const inner = parseSeq(true), exp = inner && readExp();
      if (exp == null) return null;
      const out = {}; add(out, inner, exp); return out;
    }
    if (t[0] !== 'a') return null;
    pos++;
    const exp = readExp();
    return exp == null ? null : { [t[1]]: exp };
  };
  const parseProduct = (op) => {
    const grouped = toks[pos]?.[0] === '(', product = parseItem();
    if (!product) return null;
    while (toks[pos]?.[0] === '*' || (op === 'per' && !grouped && ['a', '('].includes(toks[pos]?.[0]))) {
      if (toks[pos][0] === '*') pos++;
      const item = parseItem();
      if (!item) return null;
      add(product, item, 1);
    }
    return product;
  };
  const parseSeq = (inParen) => {
    const out = {};
    let saw = false;
    while (pos < toks.length) {
      const op = toks[pos][0];
      if (op === ')') return inParen && saw ? (pos++, out) : null;
      if (op === '/' && !saw) return null;
      const divides = op === '/' || op === 'per';
      if (divides) pos++;
      const product = parseProduct(op);
      if (!product) return null;
      add(out, product, divides ? -1 : 1);
      saw = true;
    }
    return inParen ? null : out;
  };
  const parsed = parseSeq(false);
  return parsed && pos === toks.length ? Object.fromEntries(Object.entries(parsed).filter(([, v]) => v)) : null;
}

const keyOf = (f) => f && Object.keys(f).sort().map((k) => `${k}^${f[k]}`).join(' ');
export const unitKey = (u) => keyOf(unitFactors(u));
export const sameUnit = (a, b) => { const ka = unitKey(a); return ka !== null && ka === unitKey(b); };

/** True when a non-empty parsed unit string uses only recognised unit symbols (including cancelled units like m/m). */
export function isKnownUnit(u) {
  if (!normUnit(u)) return false;
  const f = unitFactors(u);
  return f !== null && Object.keys(f).every(isKnownAtom);
}

const safeCase = (a, b) => a.toLowerCase() === b.toLowerCase()
  && !((a[0] === 'm' && b[0] === 'M') || (a[0] === 'M' && b[0] === 'm'))
  && !(a.toLowerCase() === 's' && a !== b);

const pRatio = (x, y) => (x.length === y.length + 1 && x.slice(1) === y && PREFIX[x[0]] ? PREFIX[x[0]]
  : y.length === x.length + 1 && y.slice(1) === x && PREFIX[y[0]] ? 1 / PREFIX[y[0]]
    : x.length === y.length && x.length >= 2 && x.slice(1) === y.slice(1) && PREFIX[x[0]] && PREFIX[y[0]] ? PREFIX[x[0]] / PREFIX[y[0]] : null);

export function inUnit(reply, targetUnit) {
  const a = unitFactors(reply.unit), b = unitFactors(targetUnit);
  if (!a || !b) return null;
  if (!String(reply.unit ?? '').trim() || !String(targetUnit ?? '').trim() || keyOf(a) === keyOf(b)) return reply.value;
  const left = new Map(Object.entries(b));
  if (Object.keys(a).length !== left.size) return null;
  let factor = 1;
  for (const [an, ap] of Object.entries(a)) {
    if (left.get(an) === ap) { left.delete(an); continue; }
    const deg = [...left].find(([bn, bp]) => bp === ap && (bn === `°${an}` || an === `°${bn}`));
    if (deg) { left.delete(deg[0]); continue; }
    const ci = [...left].find(([bn, bp]) => bp === ap && safeCase(an, bn));
    if (ci) { left.delete(ci[0]); continue; }
    const match = [...left].find(([bn, bp]) => bp === ap && pRatio(an, bn) != null);
    if (!match) return null;
    factor *= pRatio(an, match[0]) ** ap;
    left.delete(match[0]);
  }
  return left.size ? null : reply.value * factor;
}
