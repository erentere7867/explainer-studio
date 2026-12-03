// The question board without a model: compiled from what the reader already returned for the question (extract.mjs,
// contract in docs/upgrade/PLAN.md section 4): `spoken`, the question as a voice reads it, and `quantities`, each given
// and the unknown as written in the text and as said. The board is ready the moment the lesson starts (photos and PDFs
// too): "Question N." and the question read in 2–4 beats, the question as text with each quantity in the colour it
// keeps for the whole lesson and highlighted as it is said, the options as given, and for the teach type the one-line
// summary. A question read before the reader returned these gets the model-written board instead (live.mjs).
import { shown } from '../build.mjs';
import { normalize, speakSymbols } from '../plan/fix.mjs';
import { QUANTITY_COLORS, effectiveStyle } from '../plan/schema.mjs';
import { validateBoard } from '../plan/validate.mjs';

const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻' };
const NUMBER_WORDS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
/** "Question 16" is said "Question sixteen": a number in the narration is a number to trace, and this one is not data. */
const spokenNumber = (n) => (n < 20 ? NUMBER_WORDS[n] : n < 100 ? `${TENS[Math.floor(n / 10) - 2]}${n % 10 ? `-${NUMBER_WORDS[n % 10]}` : ''}` : String(n));

/**
 * Question text as the board shows it. The board's markup would read some of a typed question as markup, so outside
 * $...$: braces become brackets, doubled markup characters ("__" of a blank to fill in) are kept apart by an invisible
 * space, and a "$" is a dollar sign. Formulas and powers get their sub- and superscripts ("CO2" -> "CO₂",
 * "K^-1" -> "K⁻¹", "C2O4^2-" -> "C₂O₄²⁻"), as subtitles show them.
 */
export function boardText(s, { tex = true } = {}) {
  const parts = tex ? s.split(/(\$[^$]+\$)/) : [s];
  return parts.map((part, i) => {
    if (i % 2) return part; // TeX the reader kept
    const plain = part.replace(/\$/g, '＄').replace(/\{/g, '(').replace(/\}/g, ')').replace(/([*=_~^])(?=\1)/g, '$1\u200b')
      .replace(/(?<=[\w)])(?=\((?:aq|g|s|l)\))/g, '\u200b'); // a state symbol is not part of the formula: "CO2(g)"
    return shown(plain).replace(/\^\(?([-−+]?\d*[+\-−]?)\)?/g, (m, p) => (p && [...p].every((c) => SUP[c]) ? [...p].map((c) => SUP[c]).join('') : m));
  }).join('');
}

/** The spoken question in 2–4 beats, split between sentences (as evenly as the sentences allow). */
function beatsOf(spoken) {
  const sentences = spoken.trim().split(/(?<=[.?!])\s+(?=["'(A-Z0-9])/).filter(Boolean);
  const n = Math.min(4, sentences.length);
  const words = sentences.map((x) => x.split(/\s+/).length), total = words.reduce((a, b) => a + b, 0);
  const out = [];
  let cur = [], acc = 0;
  sentences.forEach((x, i) => {
    cur.push(x);
    acc += words[i];
    const left = sentences.length - i - 1, room = n - out.length - 1;
    // Close a beat at its share of the words, but leave at least one sentence for each beat still to come.
    if (room > 0 && left >= room && (acc >= (total * (out.length + 1)) / n || left === room)) { out.push(cur.join(' ')); cur = []; }
  });
  if (cur.length) out.push(cur.join(' '));
  return out;
}

/**
 * The question board for q, or null when q does not have the reader's spoken form and quantities (or they do not
 * make a board that passes the checks: the model then writes it). Returns { board, colors, held } like the model's
 * question board (writeQuestionBoard in live.mjs): colors maps each quantity colour to what it stands for.
 */
export function questionBoard(q, { style = 'teach', options = {}, label = `Question ${Number(String(q.id).replace(/\D/g, ''))}` } = {}) {
  if (typeof q?.spoken !== 'string' || !q.spoken.trim() || !Array.isArray(q.quantities) || typeof q.text !== 'string') return null;
  const st = effectiveStyle(style, options);
  // Each quantity where it is written, in reading order; a quantity the text does not contain is left out.
  const found = [];
  let from = 0;
  for (const x of q.quantities) {
    if (!x || typeof x.text !== 'string' || !x.text.trim()) continue;
    let at = q.text.indexOf(x.text, from);
    if (at < 0) at = q.text.indexOf(x.text);
    if (at < 0 || found.some((f) => at < f.end && at + x.text.length > f.at)) continue; // missing, or overlapping another
    found.push({ ...x, at, end: at + x.text.length });
    from = at + x.text.length;
  }
  found.sort((a, b) => a.at - b.at);
  // One quantity colour each, in reading order; past the fifth, highlightable without a colour of their own.
  const colors = {};
  found.forEach((x, k) => {
    x.id = `q${k + 1}`;
    x.color = QUANTITY_COLORS[k] || '';
    if (x.color) colors[x.color] = String(x.means || x.text).trim().slice(0, 60);
  });
  const make = (tex) => {
    let text = '', at = 0;
    for (const x of found) {
      text += `${boardText(q.text.slice(at, x.at), { tex })}{${x.color}#${x.id}|${boardText(x.text, { tex })}}`;
      at = x.end;
    }
    text += boardText(q.text.slice(at), { tex });
    const n = Number(String(q.id).replace(/\D/g, '')) || 1;
    const spoken = q.spoken.trim();
    const lines = beatsOf(spoken.replace(/^question\s+\w+[.:]?\s*/i, ''));
    lines[0] = `Question ${spokenNumber(n)}. ${lines[0]}`;
    const beats = lines.map((say) => ({ say, cues: [] }));
    beats[0].show = [{ type: 'text', text }, ...(q.options?.length ? [{ type: 'options', id: 'o', items: q.options.map(String) }] : [])];
    // Each quantity lights up as it is said: in the first beat that says it.
    for (const x of found) {
      const words = typeof x.spoken === 'string' && x.spoken.trim();
      const k = words ? beats.findIndex((b) => b.say.toLowerCase().includes(words.toLowerCase())) : -1;
      if (k >= 0) beats[k].cues.push({ do: 'highlight', target: x.id, at: words });
    }
    // Teach: the question in one line, no solving ("[situation] · [given] · want: [quantity]").
    const givens = found.filter((x) => x.kind !== 'unknown' && x.means), unknown = found.find((x) => x.kind === 'unknown' && x.means);
    if (st.roleText('question').includes('one-line summary') && (givens.length || unknown)) {
      const mark = (x) => (x.color ? `{${x.color}|${x.means}}` : x.means);
      const topic = typeof q.topic === 'string' && q.topic.trim();
      beats.push({ say: `In one line: ${topic ? `${topic}; ` : ''}${givens.length ? `given ${givens.map((x) => x.means).join(', ')}` : ''}${unknown ? `${givens.length ? ', and ' : ''}we want ${unknown.means}` : ''}.`,
        show: [{ type: 'box', kind: 'rule', title: 'In one line', text: [topic, ...givens.map(mark), unknown && `want: **${mark(unknown)}**`].filter(Boolean).join(' · ') }] });
    }
    for (const b of beats) if (!b.cues?.length) delete b.cues;
    return { role: 'question', title: label, beats };
  };
  for (const tex of [true, false]) { // the reader's TeX kept, or (if it does not render) shown as typed
    const board = make(tex);
    const draft = { version: 1, style, options, label, topic: '-', colors: { ...colors }, key_sentence: '-', answer: { text: '-' },
      source: { text: q.text, options: q.options || [] }, facts: {}, boards: [board] };
    speakSymbols(draft); normalize(draft); // the harness's own fixes, as on every board
    const r = validateBoard(draft, 0);
    if (!r.errors.length) return { board, colors: draft.colors, held: r.held };
  }
  return null;
}
