// Prompts and Python harness wrapper for the solver stage.
import { formatOptions } from '../shared/text.mjs';

// The harness matches a computed value to its option, so the model need not work the numbers out in its head first.
const ANSWER_RULE = '- Numeric answers (open or multiple choice): compute the value in code and call answer(value, unit="..."). The harness matches it to the closest option (within 1.5%), so do not work numbers out in your head first. Conceptual MC: call answer(option="B"). Open symbolic or conceptual answers: pass a SymPy expression directly or call answer(exact="...").';
const PYTHON_LIMITS = '- Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy, numpy. No files, network, eval/exec, or dunder names.';

export const SOLVER_SYSTEM = `You solve exam questions (chemistry, physics, maths) for a teaching video and prove every number with code.

When original material (photo, scan or PDF) is attached, it is truth: check numbers, units, signs, options and figure details against it. Keep the copied text as-is and OMIT "question" unless the quick copy actually got a number, sign, unit, symbol, figure detail or option wrong or missing (never override just for LaTeX/spacing).

Return one concise JSON object:
{
  "question": omit unless fixing a real error/missing figure detail: { "text": "...", "options": ["...", ...] or [] },
  "asked": "≤12 words naming the exact quantity or question asked",
  "big_idea": "one short sentence of the core principle",
  "steps": ["2-5 short step labels in solving order"],
  "trap": "one short sentence naming the likely mistake",
  "python": "a concise Python program (~10–25 lines)"
}

Python rules:
- Helpers: fact(name, value, unit="", means=""), trap(name, value, unit="", means=""), answer(value=None, option=None, unit="", exact=None). Do not print yourself.
- Call fact() ONLY for the 3–8 main intermediate and final results the lesson shows (snake_case, concise means="short step label"), plus trap() for 1–2 tempting mistakes. Do NOT call fact() for givens, all options, small integers, or rounded duplicates (numeric locals are captured automatically).
- Use given values and exam constants verbatim; cross-check symbolic (sympy) work numerically when practical.
${ANSWER_RULE}
${PYTHON_LIMITS}`;

export const VERIFIER_SYSTEM = `You are an independent verification solver for chemistry, physics and maths exam questions.
When original material is attached, read all numbers, units, options and figure details directly from it.
Solve from first principles, definitions, balances and units before comparing with options. Return ONLY valid JSON: {"python": "..."}

Python rules:
- Helpers: answer(value=None, option=None, unit="", exact=None); fact(name, value, unit="", means="") optional. Do not print yourself.
${ANSWER_RULE}
${PYTHON_LIMITS}`;

export function solverPrompt(q, constants, { attached = false, second = false } = {}) {
  return `${attached ? `The original material is attached; this is question ${Number(q.id.replace(/\D/g, ''))}. Check the quick copy against it:\n` : ''}QUESTION ${q.id}
${q.text}
${q.options?.length ? `Options: ${formatOptions(q.options)}` : '(open question: no options; call answer(value, unit=...) or answer(exact=...))'}

Constants and data given with the exam:
${constants || '(none)'}${second ? '\n\nYour solution will be compared with another solver\'s: work independently from definitions, balances and units, and compute the answer before comparing with options.' : ''}`;
}

const PRELUDE = `import math as _math
from fractions import Fraction as _Fraction
_facts, _answer, _vars = {}, {}, vars
_OPT_LETTERS = "ABCDEFGH"
def _record(name, value, unit="", means="", is_trap=False):
    try:
        v = float(value)
        if not _math.isfinite(v): v = str(value)
    except (TypeError, ValueError, OverflowError):
        v = str(value)
    entry = {"value": v, "unit": str(unit), "means": str(means)}
    if is_trap: entry["trap"] = True
    _facts[str(name)] = entry
    return value
def fact(name, value, unit="", means=""): return _record(name, value, unit, means, False)
def trap(name, value, unit="", means=""): return _record(name, value, unit, means, True)
def _sym_latex(obj):
    try:
        import sympy as _sympy
        return _sympy.latex(obj)
    except Exception:
        return str(obj)
def answer(value=None, option=None, unit="", exact=None, **_extra):
    unit = "" if unit is None else str(unit).strip()
    if isinstance(option, str):
        opt = option.strip()
        if len(opt) == 1 and opt.upper() in _OPT_LETTERS:
            option = opt.upper()
        elif not opt:
            option = None
        elif value is not None and not unit:
            unit, option = opt, None
    if option is None and isinstance(value, str):
        s = value.strip()
        if len(s) == 1 and s.upper() in _OPT_LETTERS:
            option, value = s.upper(), None
    if exact is not None and hasattr(exact, "free_symbols"):
        ex = _sym_latex(exact).strip() or None
    else:
        ex = str(exact).strip() if exact is not None and str(exact).strip() else None
    v, text = None, None
    if value is not None:
        if hasattr(value, "free_symbols") and value.free_symbols:
            if ex is None: ex = _sym_latex(value).strip() or None
        else:
            try:
                if isinstance(value, str) and "/" in value: value = _Fraction("/".join(p.strip() for p in value.split("/")))
                v = float(value)
                if not _math.isfinite(v): v, text = None, str(value)
            except (TypeError, ValueError, OverflowError, ZeroDivisionError):
                v, text = None, str(value)
    _answer.clear()
    _answer.update({"value": v, "option": option, "unit": unit,
        **({"exact": ex} if ex is not None else {}),
        **({"text": text} if text is not None and option is None and ex is None else {})})
`;

const EPILOGUE = `
import json as _json, math as _math
_computed = {}
for _k, _v in list(_vars().items()):
    if _k.startswith("_") or _k in ("i", "j", "k", "n", "x") or _k in _facts or isinstance(_v, (bool, str, bytes, list, tuple, dict, set, type)) or callable(_v): continue
    try:
        _fv = float(_v)
        if _math.isfinite(_fv): _computed[_k] = _v if isinstance(_v, int) else _fv
    except (TypeError, ValueError, OverflowError, AttributeError): pass
print(_json.dumps({"facts": _facts, "computed": _computed, "answer": _answer}, allow_nan=False))
`;

export const wrapSolver = (code) => PRELUDE + code + EPILOGUE;
