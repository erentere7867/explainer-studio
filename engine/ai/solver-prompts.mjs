// Prompts and Python harness prelude/epilogue for the solver stage.

// The Python rules every solver program written for the harness follows.
const PYTHON_RULES = `Python rules:
- Helpers available: fact(name, value, unit="", means="") records an important number or formula for the lesson;
  trap(name, value, unit="", means="") records a common-mistake / wrong-option value;
  answer(value=None, option=None, unit="") records the final answer. Do not print anything yourself.
- Keep "python" direct and concise (~10–25 lines). Call fact() ONLY for the 3–8 main intermediate results and final result
  the lesson will show (snake_case names), plus trap() for at most 1–2 tempting mistakes. Do NOT call fact() for
  question givens, all answer options (option_a..e), small integers, or rounded duplicates — those and numeric locals are
  already captured automatically.
- Use the data exactly as given in the question and the constants (including the atomic masses listed there).
- For symbolic derivations (e.g. sympy), cross-check against an independent numeric evaluation in the same script where practical.`;
const PYTHON_LIMITS = `- Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy, numpy. No files, no network,
  no eval/exec, no dunder names.`;

// Fixed for every question and every primary solve (only the second-opinion note varies at the end of the user message),
// so the whole system prompt is one cached prefix.
export const SOLVER_SYSTEM = `You solve exam questions (chemistry, physics, maths) for a teaching video, and you prove every number with code.

When original material (a photo, scan or PDF) is attached, it is the truth: check numbers, units, signs, options and
figure details (labels, values, arrows) against it and use its values. Keep the copied text as-is and OMIT "question"
unless the quick copy actually got a number, sign, unit, symbol, figure detail or option wrong or missing (never return
"question" just to reformat plain text into LaTeX or change spacing).

Return one concise JSON object:
{
  "question": omit unless needed to fix a real error/missing figure detail in the quick copy:
              { "text": "the corrected question text (any figure described in words with all its values)",
                "options": ["option texts, without the letters", ...] or [] },
  "asked": "one short plain sentence of what is asked",
  "big_idea": "one short sentence of the core principle",
  "steps": ["2–4 brief step questions the lesson answers, e.g. 'How many moles of gas are there?'"],
  "trap": "one short sentence naming the likely mistake",
  "python": "a concise Python program (see rules)"
}

${PYTHON_RULES}
- For multiple choice: compute the answer, then pick the option in code (for numeric options, the closest one) and
  call answer(value, option="D"). For a conceptual question, encode the reasoning (data tables, comparisons) in code
  and call answer(option="B").
${PYTHON_LIMITS}`;

/** Ultra-lean system prompt for the independent verification solver (solver-b): JSON with only {"python": "..."}. */
export const VERIFIER_SYSTEM = `You are an independent verification solver for chemistry, physics and maths exam questions.

When original material (photo, scan or PDF) is attached, read all numbers, units, options and figure details directly from the original rather than trusting the copied text.

Work out the solution independently from first principles, definitions, balances and units before comparing with options. Return ONLY one JSON object:
{"python": "a Python program that computes the answer and calls answer(...)"}

Python rules:
- Helpers available: answer(value=None, option=None, unit="") records the final answer; fact(name, value, unit="", means="") optionally records key values. Do not print anything yourself.
- Multiple choice: compute the value in code, pick the closest option, and call answer(value, option="D"). Conceptual questions: encode reasoning in code and call answer(option="B"). Open questions: call answer(value, unit="...").
- Allowed imports: math, fractions, decimal, statistics, itertools, collections, sympy, numpy. No files, no network, no eval/exec, no dunder names.`;

/** Added to SOLVER_SYSTEM when the solver has the run_python tool. */
export const SOLVER_TOOLS = `

You have a tool, run_python(code): it runs a program under the rules above (fact(), trap(), and answer() exist; print() is
allowed here to look at intermediate values) and returns what it printed, the facts it recorded, its answer and, for
multiple choice, which option that answer matches, and anything still missing. Work out the method first: what exactly
is asked, what the measured or given quantities include, which principle applies. Then run your program; if a number
looks wrong, no option matches or something is missing, fix it and run it again (at most 4 runs). Wrong options are
built from common mistakes, so matching one proves nothing: before you answer, read the question's wording once more
and check that your program computes exactly the asked quantity, and name in "trap" the mistake behind the most
tempting wrong option. Then reply with the JSON object. When your final program is the one you ran last (it usually is), write
"python": "same as last run" instead of copying it.`;

export const RUN_PYTHON = { type: 'function', function: { name: 'run_python',
  description: 'Run a solver program (fact(), trap() and answer() are defined) and see its facts, its answer and the option it matches.',
  parameters: { type: 'object', properties: { code: { type: 'string', description: 'the Python program' } }, required: ['code'] } } };

/** The second of two solves that must agree: the same question, approached on its own. */
const SECOND_OPINION = `Your solution will be compared with another solver's, so work it out on your own: from the definitions, balances
and units rather than a remembered shortcut, and compute the answer before you compare it with the options.`;

/**
 * The question as the solver gets it. The second-opinion note comes last, so every solve of a question shares the
 * prefix before it.
 */
export function solverPrompt(q, constants, { attached = false, second = false } = {}) {
  return `${attached ? `The original material is attached; it may contain several questions. This is question ${Number(q.id.replace(/\D/g, ''))} of it.
Its text as copied by a quick reader (check it against the original):
` : ''}QUESTION ${q.id}
${q.text}
${q.options?.length ? `Options: ${q.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('   ')}` : '(open question: no options; call answer(value, unit=...))'}

Constants and data given with the exam:
${constants || '(none)'}

${second ? `\n${SECOND_OPINION}` : ''}`;
}

const PRELUDE = `import math as _math
from fractions import Fraction as _Fraction
_facts = {}
_answer = {}
_vars = vars
def _record(name, value, unit="", means="", is_trap=False):
    # Numbers are what the lesson's numbers are checked against; a text result (a formula, an element) is kept as text.
    try:
        v = float(value)
        if not _math.isfinite(v):
            v = str(value)
    except (TypeError, ValueError, OverflowError):
        v = str(value)
    entry = {"value": v, "unit": str(unit), "means": str(means)}
    if is_trap:
        entry["trap"] = True
    _facts[str(name)] = entry
    return value
def fact(name, value, unit="", means=""):
    return _record(name, value, unit, means, False)
def trap(name, value, unit="", means=""):
    return _record(name, value, unit, means, True)
def answer(value=None, option=None, unit=""):
    if value is None:
        v = None
    else:
        try:
            if isinstance(value, str) and "/" in value:
                value = _Fraction("/".join(part.strip() for part in value.split("/")))
            v = float(value)
            if not _math.isfinite(v):
                if option is None:
                    raise ValueError("answer must be finite")
                v = None
        except (TypeError, ValueError, OverflowError, ZeroDivisionError):
            if option is None:
                raise
            v = None
    _answer.update({"value": v, "option": option, "unit": unit})
`;
const EPILOGUE = `
import json as _json, math as _math
_computed = {}
for _k, _v in list(_vars().items()):
    if _k.startswith("_") or _k in ("i", "j", "k", "n", "x") or _k in _facts:
        continue
    # Any numeric object (int, float, Fraction, Decimal, evaluated SymPy, NumPy scalar); symbolic values raise and are skipped.
    if isinstance(_v, (bool, str, bytes, list, tuple, dict, set, type)) or callable(_v):
        continue
    try:
        _fv = float(_v)
        if _math.isfinite(_fv):
            _computed[_k] = _v if isinstance(_v, int) else _fv
    except (TypeError, ValueError, OverflowError, AttributeError):
        pass
print(_json.dumps({"facts": _facts, "computed": _computed, "answer": _answer}, allow_nan=False))
`;
export const wrapSolver = (code) => PRELUDE + code + EPILOGUE;
