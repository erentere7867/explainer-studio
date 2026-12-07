// Unified physical/chemical unit parser, canonical key, and SI-prefix converter.
const PREFIX = { G: 1e9, M: 1e6, k: 1e3, d: 1e-1, c: 1e-2, m: 1e-3, µ: 1e-6, μ: 1e-6, u: 1e-6, n: 1e-9, p: 1e-12 };
const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };

const normUnit = (u) => String(u ?? '').trim()
  .replace(/[⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (r) => `^${[...r].map((c) => SUP[c]).join('')}`)
  .normalize('NFKC').replace(/[−–]/g, '-').replace(/\blitres?\b|\bliters?\b/gi, 'L')
  .replace(/\b(square|cubic)\s+(?:(kilo|centi|milli))?met(?:er|re)s?\b/gi,
    (_, power, prefix) => `${prefix?.[0].toLowerCase() ?? ''}m^${power.toLowerCase() === 'square' ? 2 : 3}`)
  .replace(/\bkilomet(?:er|re)s?\b/gi, 'km').replace(/\bmet(?:er|re)s?\b/gi, 'm')
  .replace(/\bjoules?\b/gi, 'J').replace(/\bseconds?\b/gi, 's').replace(/\bminutes?\b/gi, 'min').replace(/\bhours?\b/gi, 'h')
  .replace(/\bdeg\s*([CF])\b/gi, '°$1').replace(/\^\s*°/g, '°').replace(/[·×⋅]/g, '*').trim();

const canonAtom = (r) => (/^°[CF]$/i.test(r) ? `°${r[1].toUpperCase()}` : r === 'l' ? 'L'
  : /^[GMkdcmµμunp]l$/.test(r) ? `${r[0]}L` : r.replace(/μ/g, 'µ'));

/** Parses a unit expression (supporting parentheses, slashes, negative/superscript exponents, °C/°F) into { atom: exp }. */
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
  const readExp = () => {
    if (toks[pos]?.[0] === '^') return toks[++pos]?.[0] === 'n' ? toks[pos++][1] : null;
    return toks[pos]?.[0] === 'n' ? toks[pos++][1] : 1;
  };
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
    const grouped = toks[pos]?.[0] === '(';
    const product = parseItem();
    if (!product) return null;
    // Explicit products bind to a solidus; "per" also binds whitespace-separated factors.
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
  if (!parsed || pos !== toks.length) return null;
  return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v));
}

export const unitKey = (u) => { const f = unitFactors(u); return f && Object.keys(f).sort().map((k) => `${k}^${f[k]}`).join(' '); };
export const sameUnit = (a, b) => { const ka = unitKey(a); return ka !== null && ka === unitKey(b); };

/** Converts `{ value, unit }` into `targetUnit` via SI prefixes (incl. powers) and optional degree signs, or null. */
export function inUnit(reply, targetUnit) {
  const a = unitFactors(reply.unit), b = unitFactors(targetUnit);
  if (!a || !b) return null;
  const ak = Object.keys(a), bk = Object.keys(b);
  if (!String(reply.unit ?? '').trim() || !String(targetUnit ?? '').trim() || unitKey(reply.unit) === unitKey(targetUnit)) return reply.value;
  if (ak.length !== bk.length) return null;
  let factor = 1;
  const left = new Map(Object.entries(b));
  for (const [an, ap] of Object.entries(a)) {
    if (left.get(an) === ap) { left.delete(an); continue; }
    const deg = [...left].find(([bn, bp]) => bp === ap && (bn === `°${an}` || an === `°${bn}`));
    if (deg) { left.delete(deg[0]); continue; }
    const pRatio = (x, y) => (x.length === y.length + 1 && x.slice(1) === y && PREFIX[x[0]] ? PREFIX[x[0]]
      : y.length === x.length + 1 && y.slice(1) === x && PREFIX[y[0]] ? 1 / PREFIX[y[0]]
        : x.length === y.length && x.length >= 2 && x.slice(1) === y.slice(1) && PREFIX[x[0]] && PREFIX[y[0]] ? PREFIX[x[0]] / PREFIX[y[0]] : null);
    const match = [...left].find(([bn, bp]) => bp === ap && pRatio(an, bn) != null);
    if (!match) return null;
    factor *= pRatio(an, match[0]) ** ap;
    left.delete(match[0]);
  }
  return left.size ? null : reply.value * factor;
}
