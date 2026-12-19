// Safe zero-dependency math expression parser and evaluator with LRU caching.
// Shared by the lesson engine (Node) and browser manipulatives (no Node imports).

const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log10, sqrt: Math.sqrt, abs: Math.abs };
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

export const exprNames = (src) => [...new Set((src.match(/[a-z_][a-z0-9_]*/gi) || []).filter((t) => !Object.hasOwn(FN, t) && t !== 'pi' && t !== 'e'))];

export function parseExpr(src) {
  const toks = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|[a-z_][a-z0-9_]*|[-+*/^()]/gi);
  if (!toks || toks.join('') !== src.replace(/\s+/g, '')) throw new Error(`cannot read expression "${src}"`);
  let i = 0;
  const peek = () => toks[i], next = () => toks[i++];
  const primary = () => {
    const t = next();
    if (t === undefined) throw new Error(`expression "${src}" ends early`);
    if (t === '(') { const e = sum(); if (next() !== ')') throw new Error(`missing ) in "${src}"`); return e; }
    if (t === '-') { const e = power(); return (s) => -e(s); }
    if (/^\d/.test(t)) { const v = Number(t); return () => v; }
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
