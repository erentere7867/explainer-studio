// The one harness for programs a model writes: a question's solution, a lesson's numbers, a practice question and its
// independent check. The program states its results with fact / mistake / answer; every number it computes is read back
// too, so a right program is never refused over how it is written.
import { evalExpr } from '../shared/expr.mjs';
import { runPythonAsync } from './python.mjs';

/** What a program may call, for the prompts that ask for one. */
export const PROGRAM_RULES = `- Helpers: fact(name, value, unit="", means="") for a number that is shown; mistake(name, value, says) for a wrong result a real slip leads to ("says" finishes "that is what you get if you…"); answer(value, unit="…"), or answer(option="B") / answer(choice=<exact text>) for a choice, or answer(exact=<SymPy expression or text>) for a symbolic result.
- Everything in math is imported (sqrt, sin, pi…); sympy, numpy and fractions are there too. No files, network, eval or dunder names.`;

const PRELUDE = `import math, math as _math
from math import *
from fractions import Fraction, Fraction as _Fraction
_builtin_math = dict(vars(_math))
def _exact(f):
    def g(x):
        v = f(x)
        r = round(v)
        return float(r) if abs(v - r) < 1e-12 else v
    return g
_trig = {"sin": _exact(math.sin), "cos": _exact(math.cos), "tan": _exact(math.tan)}
math.sin, math.cos, math.tan = sin, cos, tan = _trig["sin"], _trig["cos"], _trig["tan"]
_facts, _mistakes, _answer, _scope = {}, [], {}, vars
def _num(v):
    try:
        if isinstance(v, str) and "/" in v: v = _Fraction("/".join(p.strip() for p in v.split("/")))
        f = float(v)
        return f if _math.isfinite(f) else None
    except (TypeError, ValueError, OverflowError, ZeroDivisionError):
        return None
def _tex(v):
    try:
        import sympy as _sp
        return _sp.latex(v) if isinstance(v, _sp.Basic) else None
    except Exception:
        return None
def _name(n): return "_".join("".join(c if c.isalnum() else " " for c in str(n)).split())
def fact(name, value, unit="", means=""):
    n = _num(value)
    _facts[_name(name)] = {"value": str(value) if n is None else n, "unit": str(unit), "means": str(means), **({"shown": "$" + _tex(value) + "$"} if n is None and _tex(value) else {})}
    return value
def mistake(name, value, says="", unit=""):
    n = _num(value)
    _mistakes.append({"name": _name(name), "value": n, "choice": str(value) if n is None else None, "says": str(says)})
    if n is not None: _facts[_name(name)] = {"value": n, "unit": str(unit), "means": str(says), "trap": True}
    return value
def trap(name, value, unit="", means=""): return mistake(name, value, means, unit)
def need(condition, *why):
    if not condition:
        print('{"redraw": true}')
        raise SystemExit(0)
def invalid(why=""): _answer.update({"invalid": str(why) or "it cannot be answered as written"})
def answer(value=None, second=None, unit="", option=None, choice=None, exact=None, **_more):
    if isinstance(second, str) and second.strip():
        if value is None and len(second.strip()) == 1: option = option or second
        else: unit = unit or second
    for given in (option, value if isinstance(value, str) else None):
        s = str(given or "").strip()
        if len(s) == 1 and s.upper() in "ABCDEFGH":
            option = s.upper()
            if given is value: value = None
    v = None if value is None else _num(value)
    if value is not None and v is None and exact is None and _tex(value): exact = value
    text = None if exact is None else (_tex(exact) or str(exact)).strip()
    _was = _answer.pop("invalid", None); _answer.clear()
    if _was: _answer["invalid"] = _was
    _answer.update({"value": v, "unit": str(unit or "").strip(), "option": str(option).strip().upper() if option else None,
        "choice": None if choice is None else str(choice), **({"exact": text} if text else {}), **({"text": str(value)} if value is not None and v is None and not text else {})})
`;
const EPILOGUE = `
import json as _json
_computed, _shown = {}, {}
for _k, _v in list(_scope().items()):
    if _k.startswith("_") or _k in ("i", "j") or _k in _facts or callable(_v) or isinstance(_v, (bool, str, bytes, list, tuple, dict, set, type)): continue
    if _k in _builtin_math and _v is _builtin_math[_k]: continue
    _n = _num(_v)
    if _n is not None: _computed[_k] = _v if isinstance(_v, int) else _n
    elif _tex(_v): _shown[_k] = "$" + _tex(_v) + "$"
print(_json.dumps({"facts": _facts, "computed": _computed, "shown": _shown, "mistakes": _mistakes, "answer": _answer}, allow_nan=False))
`;

// Programs use these as if they were imported, the way all of math is. They are, unless the program has a name like it of its own.
const LENT = { sympy: 'import sympy', sp: 'import sympy as sp', numpy: 'import numpy', np: 'import numpy as np', Fraction: 'from fractions import Fraction', rad: 'rad = radians', deg: 'deg = degrees',
  ...Object.fromEntries(['Rational', 'Integer', 'Symbol', 'symbols', 'Matrix', 'Eq', 'solve', 'nsolve', 'diff', 'integrate', 'simplify', 'expand', 'factor', 'limit', 'binomial'].map((n) => [n, `from sympy import ${n}`])) };
const lent = (code) => Object.entries(LENT).filter(([n]) => new RegExp(`(?<![\\w.])${n}\\s*[.(]`).test(code)
  && !new RegExp(`^\\s*(?:import|from)\\b.*\\b${n}\\b|(?:^|[;,])\\s*${n}\\s*=(?!=)|\\bdef\\s+${n}\\b`, 'm').test(code)).map(([, line]) => line);

const LITERAL = String.raw`\d+\.?\d*(?:e[-+]?\d+)?`;

/**
 * Runs a program with its givens (and choices) already set. Resolves with { facts, computed, shown, mistakes, answer },
 * { redraw: true } when a need(…) of the program does not hold for these givens, or { error }.
 */
export async function runProgram(python, { givens = {}, options = null, timeout = 15e3 } = {}) {
  // Line ends escaped twice in the model's JSON are line ends all the same.
  const src = String(python), code0 = (/\n/.test(src) ? src : src.replace(/\\n/g, '\n')).replace(/__import__\(\s*(['"])(\w+)\1\s*\)/g, '$2');
  // A slip that divides by zero for some values is no slip there; the answer stands.
  let code = code0.replace(/^((?:mistake|trap)\(.*\))\s*$/gm, 'try: $1\nexcept (ArithmeticError, ValueError): pass');
  // The solution of one question sets its givens itself; run for other givens, those lines give way.
  for (const k of Object.keys(givens)) code = code.replace(new RegExp(`^${k}\\s*=\\s*-?${LITERAL}\\s*(?:#.*)?$`, 'gim'), '');
  const set = [...(options ? [`options = ${JSON.stringify(options)}`] : []), ...Object.entries(givens).map(([k, v]) => `${k} = ${v}`)];
  const r = await runPythonAsync([PRELUDE, ...lent(code), ...set, code, EPILOGUE].join('\n'), { timeout });
  if (!r.ok) return { error: String(r.error) };
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { error: 'the program ended without its result' }; }
}

/** The program in a model's answer, under any of its names, as lines or in a code fence. */
export const programOf = (raw) => [raw?.python ?? raw?.code ?? raw?.program ?? ''].flat().join('\n').replace(/^\s*```\w*\n?|\n?```\s*$/g, '').trim();

/** The constants a program is written with: its literals and what sums and products of them come to (40.08 + 16.00). */
export function programConstants(python) {
  const src = String(python ?? ''), out = new Set((src.match(new RegExp(LITERAL, 'gi')) || []).map(Number));
  for (const [chain] of src.matchAll(new RegExp(`${LITERAL}(?:\\s*(?:\\*\\*|[-+*/])\\s*${LITERAL})+`, 'gi'))) {
    try { out.add(evalExpr(chain, {})); } catch {}
  }
  return [...out].filter(Number.isFinite);
}
