// Talking about a lesson board: what the agent is told about a lesson and its screen, and what it may draw. Its reply is a
// text stream with small tags in it; numbers are worked out by <calc> here, and marks only land on things that are there.
import { createHash } from 'node:crypto';
import { derivedEntries, knownValues, matchNumber, numbersIn } from '../plan/numbers.mjs';
import { STYLES } from '../plan/schema.mjs';
import { spokenText } from '../plan/validate.mjs';
import { evalExpr, exprNames } from '../shared/expr.mjs';
import { formatOptions, unmarked } from '../shared/text.mjs';

const TAGS = {
  circle: ['target'], underline: ['target'], box: ['target'], highlight: ['target'], arrow: ['from', 'to'],
  tick: ['at'], cross: ['at'], note: ['at'], clear: [], calc: ['expr'], offer: ['kind'], seek: ['board'], verdict: ['status'], draw: [],
};
const OFFERS = ['edit', 'detour', 'slower', 'example', 'quiz'];
const OFFER_WORDS = { practice: 'quiz', practise: 'quiz', question: 'quiz', again: 'slower', step: 'slower', alternative: 'detour', another: 'detour', explain: 'detour', rewrite: 'edit', change: 'edit' };
const offerOf = (kind) => { const k = String(kind).trim().toLowerCase(); return OFFERS.find((o) => k && (o.startsWith(k) || k.startsWith(o))) || OFFER_WORDS[k]; };
const WITH_BODY = new Set(['note', 'offer', 'draw']);
const MARK_TAGS = new Set(['circle', 'underline', 'box', 'highlight', 'arrow', 'tick', 'cross', 'note']);
const COORD_RE = /^\d{1,4}\s*,\s*\d{1,4}$/;
const INK_RE = /^ink:\d+$/;

const fmtNum = (v) => (typeof v === 'number' ? +v.toPrecision(10) : JSON.stringify(v));
const plainText = (s) => unmarked(s).replace(/\s+/g, ' ');

function summarizeBoard(b) {
  const boxes = [], rest = [];
  for (const beat of b.beats || []) {
    for (const blk of beat.show || []) {
      if (blk.type === 'box') { const m = [blk.title ? `${plainText(blk.title)}:` : '', plainText(blk.text)].filter(Boolean).join(' '); if (m) boxes.push(m); }
      else if (blk.type === 'text' && blk.text) rest.push(plainText(blk.text));
      else if (blk.type === 'math' && blk.tex) rest.push(plainText(blk.tex));
      else if (blk.type === 'list' && blk.items?.length) rest.push(blk.items.slice(0, 3).map(plainText).join('; '));
      else if (blk.type === 'figure' && blk.items?.length) { const f = blk.items.map((it) => plainText(it.title || it.caption || it.type)).filter(Boolean).join(', '); if (f) rest.push(f); }
      else if (blk.title || blk.caption) rest.push(plainText(blk.title || blk.caption));
    }
  }
  let line = (boxes.length ? boxes : rest).join(' | ');
  if (!line && b.beats?.length) line = plainText(spokenText(b.beats[0].say || ''));
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/** A lesson in plain text: its question or topic, answer, facts and boards. The same lesson always reads the same. */
export function lessonRecord({ plan, solved, verified }) {
  const q = plan.source || {}, { values } = knownValues(plan);
  const facts = Object.entries(plan.facts || {}).map(([k, f]) => `  ${k} = ${fmtNum(f.value)}${f.unit ? ` ${f.unit}` : ''}${f.means ? `   (${f.means})` : ''}`);
  const derived = derivedEntries(plan).map((d) => {
    const v = values.find((x) => x.name === d.name);
    return `  ${d.name} = ${d.expr}${v ? ` = ${fmtNum(v.value)}` : ''}${d.unit ? ` ${d.unit}` : ''}`;
  });
  const boards = plan.boards.map((b, i) => { const s = summarizeBoard(b); return `Board ${i + 1} · ${b.role} · "${b.title}"${s ? ` — ${s}` : ''}`; });
  return [
    `${plan.style === 'topic' ? 'TOPIC' : 'QUESTION'}: ${q.text || plan.topic || ''}`,
    q.options?.length ? `Options: ${formatOptions(q.options)}` : '',
    q.constants ? `Data given: ${q.constants}` : '',
    verified?.option || plan.answer?.text ? `VERIFIED ANSWER (computed by code): ${[verified?.option && `option ${verified.option}`, plan.answer?.text].filter(Boolean).join(' · ')}` : '',
    solved ? ['HOW IT IS SOLVED', solved.asked && `  asked: ${solved.asked}`, solved.big_idea && `  big idea: ${solved.big_idea}`, `  steps: ${(solved.steps || []).map((x, i) => `${i + 1}. ${x}`).join('  ')}`, solved.trap && `  trap: ${solved.trap}`].filter(Boolean).join('\n') : '',
    `FACTS (computed by code; the numbers you may use)\n${facts.join('\n')}`,
    derived.length ? `DERIVED (computed from the facts)\n${derived.join('\n')}` : '',
    `KEY SENTENCE: ${plan.key_sentence || ''}`,
    `THE LESSON (${STYLES[plan.style]?.name || 'Lesson'}, ${plan.boards.length} boards)\n${boards.join('\n')}`,
  ].filter(Boolean).join('\n\n');
}

export function calcScope(plan) {
  const scope = {};
  for (const v of knownValues(plan).values) if (v.name !== 'question') scope[v.name] = v.value;
  return scope;
}

export function formatValue(v, digits = 4) {
  if (!Number.isFinite(v)) return '?';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) { const [m, e] = v.toExponential(digits - 1).split('e'); return `${+m} × 10^${Number(e)}`; }
  return String(+v.toPrecision(digits));
}

const ATTRS = String.raw`(?:\s+[a-z_]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>/]+))*`, OPEN = new RegExp(`^<([a-z]+)(${ATTRS})\\s*(/?)>`, 'i');
const OTHER_NAMES = { target: ['at', 'id'], at: ['target', 'id'], board: ['to', 'id', 'target'], expr: ['expression'], unit: ['units'], status: ['result'], kind: ['type'] };
/** A tag's attributes, also under a name close to the one it takes. */
function parseAttrs(s, name) {
  const attrs = Object.fromEntries([...s.matchAll(/([a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>/]+))/gi)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]]));
  for (const k of [...TAGS[name], 'unit']) if (attrs[k] === undefined) { const other = OTHER_NAMES[k]?.find((x) => attrs[x] !== undefined); if (other) attrs[k] = attrs[other]; }
  return attrs;
}
/** A tag still being written. */
const UNFINISHED = new RegExp(`^</?[a-z]*(?:${ATTRS}(?:\\s+[a-z_]*(?:\\s*=\\s*(?:"[^"]*|'[^']*|[^\\s"'<>]*))?|\\s*/?))?$`, 'i');

export function tagStream() {
  let buf = '';
  const take = (final) => {
    const out = [];
    for (;;) {
      const lt = buf.indexOf('<');
      if (lt < 0) {
        const m = final ? null : /[\d.,]*\d[\d.,]*$|[\d.]$/.exec(buf), cut = m ? m.index : buf.length;
        if (cut > 0) { out.push({ type: 'text', text: buf.slice(0, cut) }); buf = buf.slice(cut); }
        return out;
      }
      if (lt > 0) { out.push({ type: 'text', text: buf.slice(0, lt) }); buf = buf.slice(lt); continue; }
      const open = OPEN.exec(buf);
      if (!open) {
        if (!final && buf.length < 300 && UNFINISHED.test(buf)) return out;
        const closing = /^<\/[a-z]+>/i.exec(buf);
        if (closing) { buf = buf.slice(closing[0].length); continue; }
        out.push({ type: 'text', text: '<' }); buf = buf.slice(1); continue;
      }
      const [all, said, attrStr, selfClose] = open, name = said.toLowerCase();
      if (!TAGS[name]) { buf = buf.slice(all.length); continue; }
      const attrs = parseAttrs(attrStr, name), bodied = WITH_BODY.has(name) || (name === 'calc' && !attrs.expr);
      if (selfClose || !bodied) { out.push({ type: 'tag', name, attrs, body: name === 'note' ? attrs.text || '' : '' }); buf = buf.slice(all.length); continue; }
      const end = buf.indexOf(`</${name}>`, all.length);
      if (end < 0) {
        if (!final && buf.length < (name === 'draw' ? 4000 : 600)) return out;
        out.push({ type: 'tag', name, attrs, body: buf.slice(all.length).replace(/<[^>]*>?/g, '').trim() });
        buf = ''; continue;
      }
      const body = buf.slice(all.length, end);
      out.push({ type: 'tag', name, attrs, body: name === 'draw' ? body.replace(/^\s*\n|\s+$/g, '') : body.replace(/<[^>]*>/g, '').trim() });
      buf = buf.slice(end + name.length + 3);
    }
  };
  return { push(d) { buf += d; return take(false); }, end() { return take(true); } };
}

function parseCalcVars(raw) {
  const s = String(raw).trim();
  if (!s) return {}; // vars="": no overrides
  const parts = s.split(/[;,]/).map((p) => p.trim());
  if (parts.length > 1 && parts.at(-1) === '') parts.pop();
  if (!parts.length || parts.some((p) => !p)) throw new Error('invalid vars');
  const overrides = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 1 || part.indexOf('=', eq + 1) >= 0) throw new Error(`invalid var "${part}"`);
    const name = part.slice(0, eq).trim(), valStr = part.slice(eq + 1).trim(), num = Number(valStr);
    if (!/^[A-Za-z_]\w*$/.test(name) || !valStr || !Number.isFinite(num)) throw new Error(`invalid var "${part}"`);
    overrides[name] = num;
  }
  return overrides;
}

// A number written by hand is still computed when one arithmetic step on known values (or a small factor) gives it:
// "2 × 1.008 = 2.016", then "16.00 + 2.016 = 18.016". Each one found joins the known values, so a chain of written
// steps checks out step by step. Numbers with fewer than two significant figures are left to matchNumber.
function relevantValues(values, cap = 24) {
  const seen = new Set(), out = [];
  const push = (v) => {
    if (out.length >= cap || !Number.isFinite(v) || v === 0 || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  // Keep recent worked/calc results and facts ahead of noisy screen coordinates and timestamps.
  for (let i = values.length - 1; i >= 0 && out.length < cap; i--) {
    if (values[i].name === 'worked' || values[i].name === 'calc') push(values[i].value);
  }
  for (let i = values.length - 1; i >= 0 && out.length < cap; i--) {
    const n = values[i].name;
    if (n !== 'worked' && n !== 'calc' && n !== 'screen') push(values[i].value);
  }
  for (const k of [2, 3, 4, 10, 100, 1000]) push(k);
  for (let i = values.length - 1; i >= 0 && out.length < cap; i--) {
    if (values[i].name === 'screen') push(values[i].value);
  }
  return out;
}

function oneStep(t, values, failCache) {
  const n = Number(t), sigDigits = t.replace(/^-?0*\.?0*/, '').replace('.', '').length, digits = t.includes('.') ? t.split('.')[1].length : 0;
  if (!Number.isFinite(n) || sigDigits < 2) return false;
  if (failCache?.has(t)) return false;
  const tol = 0.5 * 10 ** -digits * 1.0001, xs = relevantValues(values, 24);
  for (const a of xs) for (const b of xs) for (const r of [a + b, a - b, a * b, a / b]) {
    if (Math.abs(Math.abs(r) - Math.abs(n)) <= tol) {
      values.push({ name: 'worked', value: n });
      failCache?.clear();
      return true;
    }
  }
  failCache?.add(t);
  return false;
}

const bare = (s) => String(s).replace(/\\(?:blue|orange|green|purple|grey|yellow|pink|text|mathrm|mathbf|vec|left|right|[,;:! ])/g, '').replace(/[\s{}$_^*]/g, '');
/** What a mark can point at: the ids on the screen, the words and symbols written there (`text`), and, once the reply has a
 *  drawing of its own (`drew`), what is in that: the page looks for it. */
export function parseValidTargets(screen) {
  const ids = new Set();
  ids.text = bare(screen || '');
  for (const line of String(screen || '').split('\n')) {
    const m = /^\s*- (\S+) \[/.exec(line);
    if (m) ids.add(m[1]);
  }
  return ids;
}

const isValidTarget = (ref, validTargets) => {
  const r = String(ref || '').trim();
  const [, id, words] = /^([\w.]+):(.+)$/.exec(r) || [];
  return Boolean(r) && (validTargets.has(r) || INK_RE.test(r) || COORD_RE.test(r) || validTargets.drew || validTargets.text.includes(bare(validTargets.has(id) ? words : r)));
};

// Angles: "cos(60°)" is in degrees, and so is trig of a whole number of degrees ("cos(60)"), which no tutor means in
// radians; any other argument is radians.
const degrees = (expr) => expr.replace(/(\d+(?:\.\d+)?)\s*°/g, '($1*pi/180)')
  .replace(/\b(sin|cos|tan)\(\s*(\d+)\s*\)/g, (m, fn, n) => (Number(n) % 5 === 0 && n >= 5 && n <= 360 ? `${fn}(${n}*pi/180)` : m));

/** Checks a piece of reply before it is shown. In a lesson (`values`: its known numbers) a number that nothing here gives is
 *  flagged, and marks must land on something on screen; outside one, only <calc> is worked out and the rest is text. */
export function vetEvents(events, { scope = {}, values = null, boardCount = 0, validTargets = null, failCache = new Set() } = {}) {
  const out = [], many = (e) => (e.type === 'tag' && MARK_TAGS.has(e.name) && /^#?[\w:]+(?:\s*,\s*#?[A-Za-z][\w:]*)+$/.test(e.attrs.target || '') ? e.attrs.target.split(',').map((t) => ({ ...e, attrs: { ...e.attrs, target: t.trim() } })) : [e]);
  for (const e of events.flatMap(many)) {
    if (e.type === 'text' && !values) { out.push(e); continue; }
    if (e.type === 'text') {
      let at = 0;
      for (const m of e.text.matchAll(/\d+(?:[.,]\d+)*/g)) {
        if (!numbersIn(m[0]).some((t) => !matchNumber(t, values).ok && !oneStep(t, values, failCache))) continue;
        if (m.index > at) out.push({ type: 'text', text: e.text.slice(at, m.index) });
        out.push({ type: 'text', text: m[0], flag: 'unverified' });
        at = m.index + m[0].length;
      }
      if (at < e.text.length) out.push({ type: 'text', text: e.text.slice(at) });
      continue;
    }
    const { name, attrs, body } = e;
    if (name === 'calc') {
      const expr = degrees(attrs.expr || body || '');
      let text, flag = 'computed';
      try {
        const localScope = attrs.vars !== undefined ? { ...scope, ...parseCalcVars(attrs.vars) } : scope;
        if (exprNames(expr).some((n) => !(n in localScope))) throw new Error('unknown var');
        const v = evalExpr(expr, localScope);
        if (!Number.isFinite(v)) throw new Error('non-finite');
        text = formatValue(v, Number(attrs.digits) || 4) + (attrs.unit ? ` ${attrs.unit}` : '');
        values?.push({ name: 'calc', value: v });
        failCache?.clear();
      } catch (err) {
        // Not computable (a name that is not a fact): the expression is shown as written, never a "?" or a guess.
        out.push({ type: 'dropped', name: 'calc', body: expr, why: err.message });
        out.push({ type: 'text', text: expr.replace(/\*/g, '·') });
        continue;
      }
      out.push({ type: 'text', text, flag, expr });
      continue;
    }
    if (name === 'draw') { if (validTargets) validTargets.drew = true; if (body) out.push({ type: 'tag', name, attrs: attrs.on ? { on: attrs.on.trim().replace(/^#/, '') } : {}, body: body.slice(0, 4000) }); continue; }
    if ((!values && name !== 'verdict') || !TAGS[name] || TAGS[name].some((k) => !attrs[k])) continue;
    if (MARK_TAGS.has(name)) for (const k of TAGS[name]) attrs[k] = attrs[k].trim().replace(/^#/, '');
    if (MARK_TAGS.has(name) && validTargets && TAGS[name].some((k) => !isValidTarget(attrs[k], validTargets))) {
      out.push({ type: 'dropped', name, body: body || TAGS[name].map((k) => attrs[k]).join('->'), why: 'unknown target' });
      continue;
    }
    if (name === 'offer') { attrs.kind = offerOf(attrs.kind); if (!attrs.kind) continue; }
    if (name === 'seek') {
      const n = Number(/\d+/.exec(attrs.board)?.[0]);
      if (Number.isInteger(n) && n >= 1 && (!boardCount || n <= boardCount)) out.push({ type: 'tag', name, attrs: { board: String(n) }, body: '' });
      continue;
    }
    if (name === 'verdict') {
      const status = /wrong|incorrect|not/i.test(attrs.status) ? 'wrong' : /partial|partly|almost/i.test(attrs.status) ? 'partial' : /right|correct/i.test(attrs.status) ? 'right' : null;
      if (status) out.push({ type: 'tag', name, attrs: { status, ...(attrs.mistake && { mistake: String(attrs.mistake).slice(0, 120) }), ...(attrs.idea && { idea: String(attrs.idea).slice(0, 80) }) }, body: '' });
      continue;
    }
    if (name === 'note' && (!body || body.length > 60 || numbersIn(body).some((t) => !matchNumber(t, values).ok && !oneStep(t, values, failCache)))) {
      out.push({ type: 'dropped', name, body, why: body.length > 60 ? 'too long' : 'a number that is not computed' });
      continue;
    }
    out.push({ type: 'tag', name, attrs: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, v.slice(0, k === 'request' ? 300 : 80)])), body: body.slice(0, 200) });
  }
  return out;
}

/** The lines of a drawing that is on the screen (they stand under it there), or null. */
export function linesOf(screen, id) {
  const all = String(screen || '').split('\n'), at = all.findIndex((l) => l.startsWith(`- ${id} [drawing]`)), lines = [];
  for (let i = at + 1; at >= 0 && all[i]?.startsWith('   | '); i++) lines.push(all[i].slice(5));
  return lines.length ? lines : null;
}

export function turnValues(plan, screen = '', message = '') {
  const { values } = knownValues(plan);
  for (const t of [...numbersIn(screen), ...numbersIn(message)]) values.push({ name: 'screen', value: Number(t) });
  return values;
}

/** The same screen twice in a conversation is sent once. */
export const hashScreen = (screen) => createHash('sha1').update(String(screen)).digest('hex').slice(0, 12);
