// Safe zero-dependency math expression parser and evaluator with LRU caching.
// Shared by the lesson engine (Node) and browser manipulatives (no Node imports).

const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, exp: Math.exp, ln: Math.log, log: Math.log10, log10: Math.log10, sqrt: Math.sqrt, abs: Math.abs };
// A number as a program writes it, 9e9 included: read whole, so its "e9" is never taken for a name.
const NUMBER = '(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?';
const TOKEN = new RegExp(`${NUMBER}|[a-z_][a-z0-9_]*|\\*\\*|[-+*/^()]`, 'gi');
const MAX_CACHE = 512;
const compiled = new Map();

export function evalExpr(src, scope) {
  let fn = compiled.get(src);
  if (fn) {
    compiled.delete(src);
    compiled.set(src, fn);
  } else {
    fn = parseExpr(src);
    if (compiled.size >= MAX_CACHE) compiled.delete(compiled.keys().next().value);
    compiled.set(src, fn);
  }
  return fn(typeof scope === 'number' ? { x: scope } : scope);
}

const whole = (src) => (src.match(TOKEN) || []).join('') === src.replace(/\s+/g, '');
/** An expression as people and TeX write it ("v = \frac{1,200 × 3²}{2}", "Math.sin(x)", "6 ÷ 2 =") in the form read here. */
export const plainExpr = (src) => (whole(src) ? src : src.replace(/^\s*[A-Za-z]\w*(?:\(\s*[a-z]\s*\))?\s*=(?!=)|=\s*$/g, '').replace(/\b(?:Math|numpy|np|math)\./g, '')
  .replace(/\\left|\\right|\$|\\[,;:! ]/g, '').replace(/\\(?:text|mathrm)\{[^{}]*\}/g, '').replace(/(\d)(?:,|\{,\})(?=\d{3}(?!\d))/g, '$1')
  .replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '(($1)/($2))').replace(/\\(?:cdot|times)(?![A-Za-z])|[×·]/g, '*').replace(/\\div(?![A-Za-z])|÷/g, '/').replace(/√\s*(\d+(?:\.\d+)?|π)/g, 'sqrt($1)').replace(/√/g, 'sqrt').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, (m) => `^(${[...m].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).map((d) => (d < 0 ? '-' : d)).join('')})`)
  .replace(/\\([A-Za-z]+)/g, '$1').replace(/\{/g, '(').replace(/\}/g, ')').replace(/−/g, '-').replace(/π/g, 'pi').replace(/°/g, '*pi/180'));
export const exprNames = (src) => [...new Set((plainExpr(src).match(TOKEN) || []).filter((t) => /^[a-z_]/i.test(t) && !Object.hasOwn(FN, t) && t !== 'pi' && t !== 'e'))];

export function parseExpr(src) {
  const read = plainExpr(src), toks = read.match(TOKEN);
  if (!toks || !whole(read)) throw new Error(`cannot read expression "${src}"`);
  toks.forEach((t, k) => { if (t === '**') toks[k] = '^'; }); // Python's power
  let i = 0;
  const peek = () => toks[i], next = () => toks[i++];
  const primary = () => {
    const t = next();
    if (t === undefined) throw new Error(`expression "${src}" ends early`);
    if (t === '(') { const e = sum(); if (next() !== ')') throw new Error(`missing ) in "${src}"`); return e; }
    if (t === '-') { const e = power(); return (s) => -e(s); }
    if (/^[\d.]/.test(t)) { const v = Number(t); return () => v; }
    if (t === 'pi') return () => Math.PI;
    if (t === 'e') return () => Math.E;
    if (Object.hasOwn(FN, t)) { if (next() !== '(') throw new Error(`${t} needs ( in "${src}"`); const e = sum(); if (next() !== ')') throw new Error(`missing ) in "${src}"`); return (s) => FN[t](e(s)); }
    if (/^[a-z_]/i.test(t)) return (s) => { if (!s || !Object.hasOwn(s, t)) throw new Error(`unknown name "${t}" in "${src}"`); return s[t]; };
    throw new Error(`unexpected "${t}" in "${src}"`);
  };
  const power = () => { const b = primary(); if (peek() === '^') { next(); const ex = power(); return (s) => b(s) ** ex(s); } return b; };
  const product = () => {
    let a = power();
    while (peek() === '*' || peek() === '/' || (peek() && /^[\d(a-z_]/i.test(peek()))) {
      const op = /^[*/]$/.test(peek()) ? next() : '*', b = power(), l = a;
      a = op === '*' ? (s) => l(s) * b(s) : (s) => l(s) / b(s);
    }
    return a;
  };
  const sum = () => {
    let a = product();
    while (peek() === '+' || peek() === '-') { const op = next(), b = product(), l = a; a = op === '+' ? (s) => l(s) + b(s) : (s) => l(s) - b(s); }
    return a;
  };
  const e = sum();
  if (i !== toks.length) throw new Error(`unexpected "${toks[i]}" in "${src}"`);
  return e;
}
