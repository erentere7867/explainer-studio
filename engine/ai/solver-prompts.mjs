// Prompts of the solver stage.
import { formatOptions } from '../shared/text.mjs';
import { PROGRAM_RULES } from './program.mjs';

// A computed value is matched to its option by code, so the model need not work the numbers out in its head first.
const ANSWER_RULE = '- A numeric answer, open or multiple choice: compute it and call answer(value, unit="…"); it is matched to the closest option for you, so never work numbers out in your head first. A conceptual choice: answer(option="B"). A symbolic or conceptual open answer: answer(exact=…). A question with parts: fact() for the result of each part, and one answer(value) for the last number it asks for.';

export const SOLVER_SYSTEM = `You solve exam questions (chemistry, physics, maths, statistics, engineering) for a lesson and prove every number with code.

When original material (photo, scan or PDF) is attached, it is truth: check numbers, units, signs, options and figure details against it. OMIT "question" unless the quick copy got a number, sign, unit, symbol, figure detail or option wrong or missing (never override just for LaTeX/spacing).

Return one concise JSON object:
{
  "question": omit unless fixing a real error: { "text": "...", "options": ["...", ...] or [] },
  "asked": "≤12 words naming the exact quantity or question asked",
  "big_idea": "one short sentence of the core principle",
  "steps": ["2-5 short step labels in solving order"],
  "trap": "one short sentence naming the likely mistake",
  "python": "a concise program (~10–25 lines)",
  "twin": numeric questions only: { "text": "the same question with its numbers as {{name}}", "given": {"name": [lowest, highest, step]} }
}

Python rules:
- First set each number the question gives to a variable (m = 2.5), verbatim; compute with the names, so the program also solves its twin. A relation the twin's values must keep: need(r < b).
- fact() ONLY for the 3–8 main intermediate and final results the lesson shows, each with means="short step label". mistake() for 2–3 tempting slips.
${ANSWER_RULE}
${PROGRAM_RULES}`;

export const VERIFIER_SYSTEM = `You are an independent verification solver for exam questions.
When original material is attached, read all numbers, units, options and figure details directly from it.
Solve from first principles, definitions, balances and units before comparing with options. Return ONLY valid JSON: {"python": "..."}
${ANSWER_RULE}
${PROGRAM_RULES}`;

export function solverPrompt(q, constants, { attached = false, second = false } = {}) {
  return `${attached ? `The original material is attached; this is question ${Number(q.id.replace(/\D/g, ''))}. Check the quick copy against it:\n` : ''}QUESTION ${q.id}
${q.text}
${q.options?.length ? `Options: ${formatOptions(q.options)}` : '(open question: no options)'}

Constants and data given with the exam:
${constants || '(none)'}${second ? '\n\nYour solution will be compared with another solver\'s: work independently.' : ''}`;
}
