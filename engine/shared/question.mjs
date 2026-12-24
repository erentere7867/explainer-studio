// Questions as uploads and models write them, brought into one shape.
import { createHash } from 'node:crypto';
import { LEADING_Q_NUM, stripOptionLabel } from './text.mjs';

const words = (s, most) => String(s).replace(/\s+/g, ' ').trim().split(' ').slice(0, most).join(' ');

function about(raw) {
  const out = {};
  if (typeof raw.topic === 'string' && raw.topic.trim() && raw.topic.length <= 80) out.topic = words(raw.topic, 12);
  const concepts = [...new Set((Array.isArray(raw.concepts) ? raw.concepts : []).filter((c) => typeof c === 'string')
    .map((c) => c.toLowerCase().replace(/\s+/g, ' ').replace(/^[\s.,;:]+|[\s.,;:]+$/g, '')).filter((c) => c && c.length <= 40 && c.split(' ').length <= 5))].slice(0, 5);
  if (concepts.length) out.concepts = concepts;
  return out;
}

const asText = (v) => (v == null ? '' : Array.isArray(v) ? v.map(asText).join('\n') : typeof v === 'object' ? asText(v.text ?? v.value ?? v.question ?? Object.values(v).at(-1)) : String(v));
/** The words of a question under any of the names a reader gives them, with its parts below them. */
export const questionText = (raw) => [raw?.text ?? raw?.question ?? raw?.prompt ?? raw?.statement ?? raw?.stem, raw?.parts ?? raw?.subquestions ?? raw?.sub_questions].map(asText).filter(Boolean).join('\n').trim();
/** Choices given as a list, as {"A": "…"}, as objects or in one string. */
export const choices = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : String(v ?? '').split(/\n|(?<=\s)(?=\(?[A-H][).]\s)/)).map((x) => stripOptionLabel(asText(x))).filter(Boolean);

export function normalizeQuestion(raw, index) {
  let qtext = questionText(raw);
  if (!qtext) return null;
  let number = Number.isInteger(raw?.number) && raw.number > 0 && raw.number < 1000 ? raw.number : null;
  const lead = LEADING_Q_NUM.exec(qtext);
  if (lead) {
    if (!number && Number(lead[1]) > 0 && Number(lead[1]) < 1000) number = Number(lead[1]);
    qtext = qtext.slice(lead[0].length).trim() || qtext;
  }
  return {
    id: `q${String(index + 1).padStart(2, '0')}`, ...(number && { number }), text: qtext,
    options: choices(raw.options ?? raw.choices),
    key: /^\W*([A-H])(?:\W|$)/i.exec(raw.key ?? '')?.[1].toUpperCase() ?? null,
    ...about(raw),
  };
}

/** The same question asked twice has the same mark. */
export function questionMark(q, constants) {
  const n = (x) => String(x || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([n(q.text), (q.options || []).map(n), n(constants)])).digest('hex').slice(0, 24);
}
