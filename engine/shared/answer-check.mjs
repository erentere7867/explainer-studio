// Pure browser + Node module for parsing student replies and diagnosing numeric/unit/option mistakes at $0.
import { inUnit, isKnownUnit } from './units.mjs';

const LETTERS = 'ABCDEFGH';
const OPT_RE = /^\(?([A-Ha-h])\)?[.)]?$/;
const NUM_PART = '([-−+]?\\d+(?:[.,]\\d+)?)(?:\\s*(?:[eE]|[×x*]\\s*10\\^?)\\s*\\(?([-−+]?\\d+)\\)?)?';
const NUM_STRICT = new RegExp(`^${NUM_PART}\\s*(.*)$`);
const NUM_LOOSE = new RegExp(`${NUM_PART}\\s*(.*)$`);

export const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(b), 1e-12);

/** Reads a reply as either an option letter or { value, unit }. Set loose=true to allow leading prose and digit spaces. */
export function parseReply(s, { loose = false } = {}) {
  const t = String(s || '').trim();
  const opt = OPT_RE.exec(t);
  if (opt) return { option: opt[1].toUpperCase() };
  const src = loose ? t.replace(/\s+(?=\d)/g, '') : t;
  const m = (loose ? NUM_LOOSE : NUM_STRICT).exec(src);
  if (!m) return null;
  const value = Number(m[1].replace(',', '.').replace('−', '-')) * 10 ** Number((m[2] || '0').replace('−', '-'));
  return Number.isFinite(value) ? { value, unit: m[3].trim() } : null;
}

const optionValue = (o) => parseReply(o)?.value ?? null;

/**
 * Checks a student's reply against a question or solved answer and diagnoses common slips deterministically at $0:
 * exact/option match, pre-computed mistakes[], unit mismatch, sign flip, reciprocal, percent (x100 / /100),
 * intermediate (non-trivial non-answer entry in facts, skipping raw givens and 0/1 constants), and power of ten.
 */
export function diagnoseReply(q, reply, { tol = 0.02, loose = false } = {}) {
  const r = parseReply(reply, { loose });
  if (!r) return { correct: false, why: 'unreadable', value: null, unit: '' };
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
  const v = inUnit(r, targetUnit);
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
