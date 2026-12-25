// From what the lesson code did (author.js) and when each word is said (voice.mjs) to the lesson as it is played: every thing
// with its tracks, the captions and the parts, all in seconds.
const GAP = 0.35, LEAD = 0.12, CAPTION = 84;
const r3 = (n) => Math.round(n * 1000) / 1000;

/** A track's value at t. A key is [start, end, to, easing (1: even), from (only when it cuts into the one before)]. */
export function valueAt(first, keys, t) {
  let i = -1;
  while (i + 1 < keys.length && keys[i + 1][0] <= t) i++;
  if (i < 0) return first;
  const [t0, t1, to, even, from = i ? keys[i - 1][2] : first] = keys[i];
  if (t >= t1) return to;
  const x = (t - t0) / (t1 - t0);
  return blend(from, to, even ? x : x * x * (3 - 2 * x));
}

const NUMBERS = /-?\d+(?:\.\d+)?(?:e-?\d+)?/gi, parsed = new Map();
const pathParts = (d) => { let p = parsed.get(d); if (!p) { p = { words: d.split(NUMBERS), n: (d.match(NUMBERS) || []).map(Number) }; if (parsed.size > 4000) parsed.clear(); parsed.set(d, p); } return p; };
/** Between two values of the same kind: numbers, colours, outlines with the same steps, lists of points. */
export function blend(a, b, q) {
  if (typeof b === 'number') return (a ?? 0) + (b - (a ?? 0)) * q;
  if (Array.isArray(b)) return a?.length === b.length ? b.map((x, i) => blend(a[i], x, q)) : b;
  if (typeof b !== 'string' || typeof a !== 'string') return b;
  if (b[0] === '#' && a[0] === '#') return `#${[1, 3, 5].map((i) => Math.round(blend(parseInt(a.slice(i, i + 2), 16), parseInt(b.slice(i, i + 2), 16), q)).toString(16).padStart(2, '0')).join('')}`;
  if (/^M/i.test(b) && /^M/i.test(a)) { const x = pathParts(a), y = pathParts(b); if (x.n.length === y.n.length) return y.words.map((w, i) => (i < y.n.length ? w + Math.round((x.n[i] + (y.n[i] - x.n[i]) * q) * 10) / 10 : w)).join(''); }
  return b;
}

export const nodesOf = (n) => [n, ...(n.k || []).flatMap(nodesOf), ...(n.g || []).flatMap(nodesOf)];

/** A sentence as captions of one line, each from the moment it is said. */
function captions(say, t0, t1) {
  const cut = (text) => {
    if (text.length <= CAPTION) return [text];
    const spots = [/[.?!;:] /g, /, /g, / /g].map((re) => [...text.matchAll(re)].map((m) => m.index + m[0].length).filter((i) => i > 18 && i < text.length - 18)).find((x) => x.length);
    if (!spots) return [text];
    const at = spots.reduce((a, b) => (Math.abs(b - text.length / 2) < Math.abs(a - text.length / 2) ? b : a));
    return [...cut(text.slice(0, at)), ...cut(text.slice(at))];
  };
  let at = 0;
  const list = say.shown.split(/(?<=[.?!]\s)/).flatMap(cut).map((s) => { const x = { t: t0 + (at ? say.at(at) : 0), s: s.trim() }; at += s.length; return x; });
  return list.map((x, i) => [r3(x.t), r3(list[i + 1]?.t ?? t1 + 0.25), x.s]);
}

/**
 * The lesson in seconds. `speech`: for every say() { shown, dur, at(i): when the word at character i starts }.
 * Returns { dur, parts, says, subs, things } with each thing's life (b to e) and its nodes' tracks (tr).
 */
export function layOut(raw, speech, { title = '' } = {}) {
  const time = [];
  raw.anchors.forEach((a, i) => {
    const from = a.from && time[a.from.a] + a.from.o, idle = a.from && raw.anchors[a.from.a].kind === 'end' && !a.from.o;
    if (a.kind === 'start') time[i] = 0.2;
    else if (a.kind === 'part') time[i] = from;
    else if (a.kind === 'say') time[i] = from + (idle ? GAP : LEAD);
    else if (a.kind === 'word') time[i] = time[raw.says[a.say].a] + Math.max(0, speech[a.say].at(a.at) - 0.08);
    else time[i] = Math.max(time[raw.says[a.say].a] + speech[a.say].dur, ...raw.acts.slice(...a.acts).map((x) => time[x.a] + x.o + x.d));
  });
  const things = structuredClone(raw.things), nodes = new Map(things.flatMap(nodesOf).map((n) => [n.id, n])), tracks = new Map();
  raw.acts.forEach((x, i) => { if (!nodes.has(x.n)) return; const key = `${x.n} ${x.p}`, t0 = time[x.a] + x.o; (tracks.get(key) || tracks.set(key, []).get(key)).push({ t0, t1: t0 + x.d, to: x.to, even: x.e === 'linear', i }); });
  let end = 0;
  for (const [key, list] of tracks) {
    const [id, prop] = key.split(' '), n = nodes.get(id), first = n.p[prop] ?? n[prop] ?? { s: 1, o: 1, v: 1 }[prop] ?? 0, keys = [];
    list.sort((a, b) => a.t0 - b.t0 || a.i - b.i);
    for (const x of list) {
      const before = keys.at(-1), key = [r3(x.t0), r3(x.t1), x.to, ...(x.even ? [1] : [])];
      if (before && before[1] > key[0] && before[1] > before[0]) { while (key.length < 4) key.push(0); key.push(valueAt(first, keys, key[0])); }
      if (before && before[0] === key[0] && before[1] === key[0] && key[1] === key[0]) keys.pop(); // set again at the same moment
      keys.push(key); end = Math.max(end, key[1]);
    }
    (n.tr ||= {})[prop] = keys;
  }
  const dur = r3(Math.max(end, ...raw.says.slice(-1).map((s) => time[s.a] + speech.at(-1).dur)) + 0.6);
  for (const t of things) {
    const lives = nodesOf(t).filter((n) => n === t || n.p.v !== undefined).map((n) => n.tr?.v || []), shows = lives.flat(), own = lives[0].at(-1);
    t.b = Math.min(...shows.filter((k) => k[2] > 0).map((k) => k[0]));
    t.e = own?.[2] === 0 || !lives.some((l) => l.at(-1)?.[2] > 0) ? r3(Math.max(...shows.map((k) => k[1]))) : dur + 1; // what never leaves outlives the lesson
  }
  const at = (c) => time[c.a] + c.o, parts = raw.parts.map((p) => ({ title: p.title, t: r3(time[p.a]) })), sweeps = raw.sweeps.map(at);
  // `rest`: the last moment that belongs to a sentence, when everything it brought is there.
  const says = raw.says.map((s, i) => {
    const t0 = time[s.a], next = raw.says[i + 1], over = Math.min(next ? time[next.a] : dur, sweeps.find((x) => x > t0 + 0.05) ?? dur);
    return { t0: r3(t0), t1: r3(t0 + speech[i].dur), rest: r3(over - 0.02), text: speech[i].shown, part: s.part };
  });
  return { v: 1, title, dur, parts, says,
    subs: raw.says.flatMap((s, i) => captions(speech[i], says[i].t0, says[i].t1)), things: things.filter((t) => Number.isFinite(t.b)).sort((a, b) => (a.deep || 0) - (b.deep || 0)) };
}

/** Where nothing on the stage changes for longer than this: [{ from, to }]. */
export function stills(lesson, seconds) {
  const moves = lesson.things.flatMap(nodesOf).flatMap((n) => Object.values(n.tr || {}).flat()).sort((a, b) => a[0] - b[0]), out = [];
  let from = lesson.parts[0].t;
  for (const [t0, t1] of [...moves, [lesson.dur, lesson.dur]]) { if (t0 - from > seconds) out.push({ from, to: t0 }); from = Math.max(from, t1); }
  return out;
}

const MOVES = new Set(['x', 'y', 's', 'r', 'd', 'pts', 'pin', 'q3', 'az', 'el', 'n']);
/** The longest stretch of this sentence in which something moves or changes its form, { from, to }, when it goes on long enough to be followed. */
export function movement(lesson, { t0, rest }, least = 1.2) {
  const spans = lesson.things.flatMap(nodesOf).flatMap((n) => Object.entries(n.tr || {}).flatMap(([prop, keys]) => (MOVES.has(prop) ? keys : []))).filter(([a, b]) => b > a && b > t0 && a < rest).sort((a, b) => a[0] - b[0]);
  let best = null, now = null;
  for (const [a, b] of spans) { if (now && a <= now.to + 0.05) now.to = Math.max(now.to, b); else now = { from: a, to: b }; if (!best || now.to - now.from > best.to - best.from) best = now; }
  return best && best.to - best.from >= least ? best : null;
}

/** The moment with the most on the stage (of one part): what a lesson or a part looks like at a glance. */
export function fullest(lesson, part = null) {
  const count = (t) => lesson.things.filter((x) => t >= x.b && t < x.e).length;
  return lesson.says.filter((s) => part === null || s.part === part).reduce((best, s) => (count(s.rest) > best.n ? { t: s.rest, n: count(s.rest) } : best), { t: lesson.parts[part ?? 0].t, n: -1 }).t;
}
/** What stands on the stage at a moment, as words: for the tutor, the checkers and the notes on a picture. */
export const onStage = (lesson, t) => lesson.things.filter((x) => t >= x.b && t < x.e && x.role !== 'mark').map((x) => ({ id: x.id, kind: x.kind, name: x.name, said: valueAt(x.said || '', x.tr?.said || [], t) }));
