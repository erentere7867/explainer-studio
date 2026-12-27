// Pure browser + Node module for parsing student replies and diagnosing numeric/unit/option mistakes at $0.
import { evalExpr } from './expr.mjs';
import { inUnit, isKnownUnit } from './units.mjs';

const LETTERS = 'ABCDEFGH';
const OPTION = /^(?:(?:option|answer|choice)(?:\s+is)?\s*:?\s*)?\(?([A-H])\)?[.)]?$/i;
const FRACTIONS = { '½': '(1/2)', '¼': '(1/4)', '¾': '(3/4)', '⅓': '(1/3)', '⅔': '(2/3)' };

export const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(b), 1e-12);

/** A number, also one still to be worked out ("√2/2", "4.05·10⁵", "1/2"), with the unit after it. */
function quantity(t) {
  for (let i = t.length; i > 0; i--) {
    const head = t.slice(0, i), unit = t.slice(i);
    if (/[°\s]$/.test(head) || (unit && !/^[\s\p{L}µ°%]/u.test(unit))) continue;
    try { const value = evalExpr(head, {}); if (Number.isFinite(value)) return { value, unit: unit.trim(), radians: !unit && /π|pi/.test(head) }; } catch {}
  }
  return null;
}

/** What a reply can mean, likeliest first: an option's letter, or a number with its unit. "2,591" is 2.591 or 2591. */
function readings(reply) {
  let t = String(reply ?? '').trim();
  const letter = OPTION.exec(t);
  if (letter) return [{ option: letter[1].toUpperCase() }];
  t = t.replace(/[.?\s]+$/, '');
  t = (t.split(/[=≈~]/).filter((x) => /[\dπ√½¼¾⅓⅔]|\bpi\b/.test(x)).pop() ?? '').trim();
  t = t.replace(/[−–]/g, '-').replace(/\b(?:minus|negative)\s+/i, '-').replace(/\bcube root(?: of)?\s*(\d+(?:\.\d+)?)/gi, '($1)^(1/3)').replace(/\b(?:sqrt|(?:square )?root(?: of)?)\s*(\d+(?:\.\d+)?)/gi, '√$1')
    .replace(/(\d)\s*([½¼¾⅓⅔])/g, (_, n, c) => `${n}+${FRACTIONS[c]}`).replace(/[½¼¾⅓⅔]/g, (c) => FRACTIONS[c]) // 2½ is a sum, not a product
    .replace(/(?<![\d.,/])(\d+)\s+(\d{1,2}\/\d{1,2})(?![\d.])/g, '$1+$2').replace(/(?<![\d.,/])(\d+\+(?:\(\d\/\d\)|\d+\/\d+))/g, '($1)')
    .replace(/^[^\d√π]*\b(?:is|got)\b[\s:]*(?=[-+.\d√π(])/i, '').replace(/^(?:[A-Za-z']{2,}[\s:]+)+(?=[-+.\d√π(])/, '').replace(/^\+\s*/, '').replace(/^-\s+/, '-')
    .replace(/(\d)\s*(thousand|million)\b/gi, (_, d, w) => `${d}*${/^t/i.test(w) ? '1e3' : '1e6'}`)
    .replace(/(\d)\s*[x×]\s*(?=10)/gi, '$1*').replace(/(\d)\s+e(?=[-+]?\d)/gi, '$1e').replace(/(\d)[ \u00a0\u202f'](?=\d{3}(?!\d))/g, '$1');
  const ways = [t.replace(/(\d),(?=\d)/g, '$1.')];
  if (/^[-+]?\d{1,3}(?:,\d{3})+(?!\d)/.test(t)) ways.push(t.replace(/(\d),(?=\d{3}(?!\d))/g, '$1'));
  if (/^[-+]?\d{1,3}(?:(?:\.\d{3}){2,}|\.000)(?!\d)/.test(t)) ways.push(t.replace(/(\d)\.(?=\d{3}(?!\d))/g, '$1'));
  return ways.map(quantity).filter(Boolean);
}

const optionValue = (o) => readings(o)[0]?.value ?? null;

/**
 * Checks a student's reply against a question or solved answer and diagnoses common slips deterministically at $0:
 * exact/option match, pre-computed mistakes[], unit mismatch, sign flip, reciprocal, percent (x100 / /100),
 * intermediate (non-trivial non-answer entry in facts, skipping raw givens and 0/1 constants), and power of ten.
 */
export function diagnoseReply(q, reply, { tol = 0.02 } = {}) {
  const read = readings(reply).map((r) => diagnose(q, r, tol));
  return read.find((d) => d.correct) || read[0] || { correct: false, why: 'unreadable', value: null, unit: '' };
}

function diagnose(q, r, tol) {
  if (r.radians && /^(?:°|deg)/.test(q?.unit || q?.answer?.unit || '')) r = { ...r, unit: 'rad' }; // π/3 for 60°
  const named = (m) => (m ? { why: 'mistake', mistake: { name: m.name, says: m.says } } : {});
  const options = q?.options || [];
  const answer = q?.answer || {};

  if (options.length) {
    let given = r.option;
    if (!given) {
      const k = options.findIndex((o) => optionValue(o) != null && near(r.value, optionValue(o), tol));
      if (k < 0) return { correct: false, why: 'not an option', value: r.value, unit: r.unit };
      given = LETTERS[k];
    }
    const correct = given === answer.option;
    return {
      correct, given, value: r.value ?? null, unit: r.unit ?? '',
      ...(!correct && named(q.mistakes?.find((m) => m.option === given))),
    };
  }

  if (r.option) {
    if (!answer.option) return { correct: false, why: 'unreadable', value: null, unit: '' };
    return { correct: r.option === answer.option, given: r.option, value: null, unit: '' };
  }

  if (r.value == null || !Number.isFinite(answer.value)) return { correct: false, why: 'unreadable', value: null, unit: '' };
  const ans = answer.value, targetUnit = q.unit || answer.unit || '';
  const v = inUnit(r, targetUnit) ?? inUnit({ ...r, unit: r.unit.replace(/^(k|c)?ms(?=\^?[-⁻])/, '$1m s') }, targetUnit); // "ms⁻²" is metres per second squared here
  const base = { value: r.value, unit: r.unit };

  if (v != null && near(v, ans, tol)) return { correct: true, ...base };
  if (near(r.value, ans, tol)) {
    // Only blame the unit when it is a recognised wrong/incompatible one; unrecognised prose falls back to the number.
    return targetUnit && v == null && !isKnownUnit(r.unit)
      ? { correct: true, ...base }
      : { correct: false, why: 'unit', ...base };
  }

  if (v != null) {
    const m = q.mistakes?.find((x) => typeof x.value === 'number' && near(v, x.value, tol));
    if (m) return { correct: false, ...named(m), ...base };

    if (ans !== 0 && near(v, -ans, tol)) return { correct: false, why: 'sign', ...base };
    if (ans !== 0 && near(v, 1 / ans, tol)) return { correct: false, why: 'reciprocal', ...base };
    if (ans !== 0 && (near(v, ans * 100, tol) || near(v, ans / 100, tol))) return { correct: false, why: 'percent', ...base };
  }

  // Check intermediate steps before bailing on an incompatible target unit (e.g. "18.02 g/mol" when answer is in "mol").
  const givenSet = new Set(Array.isArray(q.givens) ? q.givens : Object.keys(q.givens || {}));
  for (const [name, entry] of Object.entries(q.facts || {})) {
    if (name === 'answer' || name.startsWith('_') || givenSet.has(name)) continue;
    const fv = typeof entry === 'number' ? entry : entry?.value;
    if (typeof fv !== 'number' || !Number.isFinite(fv) || fv === 0 || Math.abs(fv) === 1) continue;
    if (near(fv, ans, tol)) continue;
    const fUnit = typeof entry === 'object' && entry?.unit ? entry.unit : '';
    const asFact = r.unit ? (fUnit ? inUnit(r, fUnit) : null) : r.value;
    if ((v != null && near(v, fv, tol)) || (asFact != null && near(asFact, fv, tol))) {
      return { correct: false, why: 'intermediate', fact: name, ...base };
    }
  }

  if (v == null) return { correct: false, ...base };

  if (ans !== 0 && v !== 0) {
    const ratio = v / ans, p10 = Math.round(Math.log10(Math.abs(ratio)));
    if (p10 && Math.abs(ratio / 10 ** p10 - 1) <= tol) return { correct: false, why: 'power of ten', ...base };
  }
  return { correct: false, ...base };
}
