// The tutor's reply is a stream of text with small tags in it. Here they are taken out of it, sums are worked out, and a mark is
// kept only when it lands on something that is on the screen.
import { createHash } from 'node:crypto';
import { evalExpr, exprNames } from '../shared/expr.mjs';

const TAGS = {
  circle: ['target'], underline: ['target'], box: ['target'], highlight: ['target'], arrow: ['from', 'to'],
  tick: ['at'], cross: ['at'], note: ['at'], clear: [], calc: ['expr'], seek: ['part'], verdict: ['status'], draw: [],
};
const WITH_BODY = new Set(['note', 'draw']);
const MARK_TAGS = new Set(['circle', 'underline', 'box', 'highlight', 'arrow', 'tick', 'cross', 'note']);
const COORD_RE = /^\d{1,4}\s*,\s*\d{1,4}$/;
const INK_RE = /^ink:\d+$/;

export function formatValue(v, digits = 4) {
  if (!Number.isFinite(v)) return '?';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) { const [m, e] = v.toExponential(digits - 1).split('e'); return `${+m} × 10^${Number(e)}`; }
  return String(+v.toPrecision(digits));
}

const ATTRS = String.raw`(?:\s+[a-z_]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>/]+))*`, OPEN = new RegExp(`^<([a-z]+)(${ATTRS})\\s*(/?)>`, 'i');
const OTHER_NAMES = { target: ['at', 'id'], at: ['target', 'id'], part: ['to', 'id', 'target', 'board'], expr: ['expression'], unit: ['units'], status: ['result'], kind: ['type'] };
/** A tag's attributes, also under a name close to the one it takes. */
function parseAttrs(s, name) {
  const attrs = Object.fromEntries([...s.matchAll(/([a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>/]+))/gi)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]]));
  for (const k of [...TAGS[name], 'unit']) if (attrs[k] === undefined) { const other = OTHER_NAMES[k]?.find((x) => attrs[x] !== undefined); if (other) attrs[k] = attrs[other]; }
  return attrs;
}
/** A tag still being written. */
const UNFINISHED = new RegExp(`^</?[a-z]*(?:${ATTRS}(?:\\s+[a-z_]*(?:\\s*=\\s*(?:"[^"]*|'[^']*|[^\\s"'<>]*))?|\\s*/?))?$`, 'i');

export function tagStream() {
  let buf = '', code = ''; // the backticks that opened the code we are in: a "<" in there is part of it
  const take = (final) => {
    const out = [], say = (text) => {
      for (const [run] of text.matchAll(/`+|\n/g)) if (run === '\n') code = code.length < 3 ? '' : code; else if (!code) code = run; else if (run === code) code = '';
      out.push({ type: 'text', text });
    };
    for (;;) {
      const lt = buf.indexOf('<');
      if (lt < 0) {
        const m = final ? null : /[\d.,]*\d[\d.,]*$|[\d.]$|`+$/.exec(buf), cut = m ? m.index : buf.length;
        if (cut > 0) { say(buf.slice(0, cut)); buf = buf.slice(cut); }
        return out;
      }
      if (lt > 0) { say(buf.slice(0, lt)); buf = buf.slice(lt); continue; }
      if (code) { say('<'); buf = buf.slice(1); continue; }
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

/** What of a piece of reply is shown. Beside a lesson (`screen`: what is on it, `parts`: how many it has) marks must land on
 *  something there; outside one, sums are worked out, drawings drawn, and the rest is text. */
export function vetEvents(events, { screen = null, parts = 0 } = {}) {
  const out = [], drop = (name, body, why) => out.push({ type: 'dropped', name, body, why });
  const many = (e) => (e.type === 'tag' && MARK_TAGS.has(e.name) && /^#?[\w:]+(?:\s*,\s*#?[A-Za-z][\w:]*)+$/.test(e.attrs.target || '') ? e.attrs.target.split(',').map((t) => ({ ...e, attrs: { ...e.attrs, target: t.trim() } })) : [e]);
  for (const e of events.flatMap(many)) {
    if (e.type === 'text') { out.push(e); continue; }
    const { name, attrs, body } = e;
    if (name === 'calc') {
      const expr = degrees(attrs.expr || body || '');
      try {
        if (exprNames(expr).length) throw new Error('a name in it');
        const v = evalExpr(expr, {});
        if (!Number.isFinite(v)) throw new Error('no number');
        out.push({ type: 'text', text: formatValue(v, Number(attrs.digits) || 4) + (attrs.unit ? ` ${attrs.unit}` : ''), flag: 'computed', expr });
      } catch (err) { drop(name, expr, err.message); out.push({ type: 'text', text: expr.replace(/\*/g, '·') }); } // as it was written, never a guess
      continue;
    }
    if (name === 'draw') { if (screen) screen.drew = true; if (body) out.push({ type: 'tag', name, attrs: {}, body: body.slice(0, 4000) }); continue; }
    if ((!screen && name !== 'verdict') || TAGS[name].some((k) => !attrs[k])) continue;
    if (name === 'seek') { const n = Number(/\d+/.exec(attrs.part)?.[0]); if (n >= 1 && n <= parts) out.push({ type: 'tag', name, attrs: { part: String(n) }, body: '' }); continue; }
    if (name === 'verdict') {
      const status = /wrong|incorrect|not/i.test(attrs.status) ? 'wrong' : /partial|partly|almost/i.test(attrs.status) ? 'partial' : /right|correct/i.test(attrs.status) ? 'right' : null;
      if (status) out.push({ type: 'tag', name, attrs: { status, ...(attrs.mistake && { mistake: String(attrs.mistake).slice(0, 120) }), ...(attrs.idea && { idea: String(attrs.idea).slice(0, 80) }) }, body: '' });
      continue;
    }
    for (const k of TAGS[name]) attrs[k] = attrs[k].trim().replace(/^#/, '');
    if (TAGS[name].some((k) => !isValidTarget(attrs[k], screen))) { drop(name, body || TAGS[name].map((k) => attrs[k]).join('->'), 'it is not on the screen'); continue; }
    if (name === 'note' && (!body || body.length > 60)) { drop(name, body, body ? 'too long' : 'empty'); continue; }
    out.push({ type: 'tag', name, attrs: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, v.slice(0, 80)])), body: body.slice(0, 200) });
  }
  return out;
}

/** The same screen twice in a conversation is sent once. */
export const hashScreen = (screen) => createHash('sha1').update(String(screen)).digest('hex').slice(0, 12);
