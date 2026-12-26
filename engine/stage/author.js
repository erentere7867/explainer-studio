// What lesson code calls. It runs in a closed browser page while a lesson is built: things are laid out and measured for
// real, and every action is written down as "this property goes to that value, from this moment, for this long". Only that
// record leaves the page (timeline.mjs turns it into a lesson, player.js plays it), never the code.
const W = 1920, H = 1080, FLOOR = 960; // captions live below the floor
const COLORS = { ink: '#f2f2ee', grey: '#a9a9a4', faint: '#4a4a47', blue: '#4cb4ff', orange: '#ff9a3d', green: '#3fe29b', purple: '#cf8cff', yellow: '#ffd84a', pink: '#ff6b98', panel: '#1b1b1a', black: '#000000' };
const FONTS = { text: 'Inter', hand: 'Caveat', mono: 'JetBrains Mono' };
const macros = Object.fromEntries(Object.entries(COLORS).map(([k, v]) => [`\\${k}`, `\\textcolor{#${v}}{#1}`]));

let all, made, acts, anchors, says, parts, sweeps, cur, mode, kept, focused, faults;
function reset() {
  faults = []; all = []; made = 0; acts = []; anchors = [{ kind: 'start' }]; says = []; parts = []; sweeps = []; cur = { a: 0, o: 0 }; mode = null; kept = {}; focused = new Map();
}
reset();

const round = (n, k = 100) => Math.round(n * k) / k;
function color(c) {
  const hex = COLORS[c] || (/^#[0-9a-f]{3}$/i.test(c) ? `#${[...c.slice(1)].map((x) => x + x).join('')}` : c);
  if (/^#[0-9a-f]{6}$/i.test(hex || '')) return hex.toLowerCase();
  fault(`"${c}" is not a colour here: use ${Object.keys(COLORS).join(', ')} or #rrggbb`);
  return COLORS.ink;
}
const num = (v, what) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${what} must be a number, not ${v}`); return v; };
const flat = (list) => list.flat(Infinity).filter((x) => x || x === 0); // cascade() may count from 0
Error.stackTraceLimit = 40; // a mistake is told with the line it was made on, however deep in here it is found
/** A mistake the code can go on after: it is noted, so that everything that is wrong is told at once. */
const fault = (message) => { faults.push(new Error(message)); };

// ── Time ──────────────────────────────────────────────────────────────────────────────────────
// Nobody knows how long the voice takes until it has spoken, so a moment is an anchor (a word, the end of a sentence) and
// seconds after it. Code runs down the page and so does time.
const anchor = (x) => anchors.push(x) - 1;
/** Writes an action down at the cursor and moves the cursor past it (inside together(), past the longest). */
function act(node, prop, to, { dur = 0.6, delay = 0, ease = 'smooth' } = {}) {
  num(dur, 'dur');
  const at = mode?.sample ? { a: cur.a, o: Math.max(0, cur.o - mode.sample), d: mode.k ? mode.sample : 0, e: 'linear' } : { a: cur.a, o: cur.o + delay, d: dur, e: ease };
  acts.push({ n: node.id, p: prop, to, ...at, o: round(at.o, 1000), d: round(at.d, 1000) });
}
/** Runs `write`, whose acts happen at once, and moves on by `dur`. */
function step(opts, dur, write) {
  const o = { ease: 'smooth', delay: 0, ...opts, dur: mode?.sample ? 0 : opts?.dur ?? dur };
  const end = cur.o + o.delay + o.dur;
  write(o);
  if (!mode?.sample) until(end);
}
/** Runs `fn` as a sequence of its own from a moment, without moving the cursor. Returns when it ended. */
function branch(from, fn) {
  const base = cur, was = mode;
  cur = { ...from }; mode = null;
  try { fn(); alone(from); return cur.o; } finally { cur = base; mode = was; }
}
const alone = (from) => { if (cur.a !== from.a) throw new Error('say() cannot be used inside together(), cascade() or over(): the voice says one thing at a time'); };
const until = (end) => { if (mode?.together) mode.end = Math.max(mode.end, end); else cur = { a: cur.a, o: Math.max(cur.o, end) }; };

/** together(() => { a.show(); b.show(); }): all of it at once. With several functions, each is a sequence and they run side by side. */
function together(...fns) {
  if (mode?.sample) return fns.forEach((fn) => fn());
  if (fns.length > 1) return until(Math.max(...fns.map((fn) => branch(cur, fn))));
  const base = cur, was = mode, now = (mode = { together: true, end: base.o });
  try { fns[0](); alone(base); } finally { mode = was; }
  until(now.end);
}
/** One after the other, `gap` seconds apart. */
const cascade = (things, fn = (t) => t.show(), gap = 0.12) => mode?.sample || until(Math.max(...flat([things]).flatMap((t) => t.pieces || [t]).map((t, i) => branch({ a: cur.a, o: cur.o + i * gap }, () => fn(t, i)))));
const EASE = { smooth: (x) => x * x * (3 - 2 * x), linear: (x) => x };
/** What something was when the over() around it began (outside of one: what it is `now`): a change in there counts from the beginning, not from the frame before. */
const began = (key, now) => { const first = mode?.first; if (!first) return now; if (!first.has(key)) first.set(key, now); return first.get(key); };
/** Something that changes all the time: fn(p) is called for p from 0 to 1 and what it sets is played back smoothly. */
function over(dur, fn, { ease = 'smooth' } = {}) {
  if (mode?.sample) throw new Error('over() cannot be used inside over()');
  const n = Math.max(2, Math.min(240, Math.round(num(dur, 'over(seconds, …)') * 20))), base = cur, was = mode, before = all.length, first = new Map();
  try {
    for (let k = 0; k <= n; k++) {
      cur = { a: base.a, o: base.o + (dur * k) / n };
      mode = { sample: dur / n, k, first };
      fn(EASE[ease](k / n), k);
      alone(base);
      if (all.length - before > 40) throw new Error('over() makes new things on every frame: make them before it, and only change them inside it');
    }
  } finally { cur = base; mode = was; }
  until(base.o + dur);
}
const wait = (s = 1) => until(cur.o + num(s, 'wait'));

/** Where these words begin in a sentence, also when a comma or a dash stands between them there; -1: nowhere. */
function placeOf(words, sentence) {
  const plain = sentence.toLowerCase().indexOf(words.toLowerCase().trim());
  if (plain >= 0) return plain;
  const letters = (s) => [...s.matchAll(/[\p{L}\p{N}]/gu)], all = letters(sentence), low = (list) => list.map((m) => m[0].toLowerCase()[0]).join(''), want = low(letters(words));
  for (let i = -1; want && (i = low(all).indexOf(want, i + 1)) >= 0;) if (!i || all[i].index > all[i - 1].index + 1) return all[i].index;
  return -1;
}
/** The voice. What happens while it speaks goes in `during`: a function (from the first word), or { "words said": function }. */
function say(text, during = null) {
  if (!parts.length) throw new Error('begin the file with part("title")');
  if (mode) throw new Error('say() cannot be used inside together() or over()');
  const words = String(text ?? '').replace(/\s+/g, ' ').trim(), shown = words.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$1'), i = says.length;
  if (!shown) throw new Error('say() needs words');
  const odd = /[^\p{L}0-9\s.,;:!?'’"“”()…—–%-]|\p{Script=Greek}|(?<![\p{L}0-9])-(?=[\p{L}0-9])/u.exec(words.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$2'));
  if (odd) fault(`the voice reads words, not "${odd[0]}": write "${shown.slice(0, 60)}" as it is spoken, or [[v₀|v zero]] where the caption should show the symbol`);
  const a = anchor({ kind: 'say', say: i, from: cur }), first = acts.length;
  says.push({ text: words, a, part: parts.length - 1 });
  if (typeof during === 'function') during = { '': during };
  const cues = Object.entries(during || {}).map(([w, fn]) => {
    const at = w ? placeOf(w, shown) : 0;
    if (at < 0) fault(`the cue "${w}" is not in what is said: "${shown}"`);
    return { at: Math.max(0, at), w, fn };
  }).sort((x, y) => x.at - y.at);
  for (const { at, w, fn } of cues) { cur = { a: w ? anchor({ kind: 'word', say: i, at }) : a, o: 0 }; fn(); }
  cur = { a: anchor({ kind: 'end', say: i, acts: [first, acts.length] }), o: 0 };
}
/** Opens a part of the lesson. What the last one left on the stage goes, except what it kept. */
function part(title) {
  if (!String(title ?? '').trim()) throw new Error('part() needs a title');
  if (parts.length) sweep(new Set(Object.values(kept).flatMap((x) => roots(x))));
  kept = {};
  focused.clear();
  parts.push({ title: String(title).trim(), a: anchor({ kind: 'part', from: cur }) });
  cur = { a: parts.at(-1).a, o: 0 };
}
function sweep(stay = new Set()) {
  const gone = all.filter((t) => !t.parent && t.any && !stay.has(t));
  sweeps.push(cur);
  if (gone.length) step({}, 0.4, (o) => gone.forEach((t) => t.leave(o)));
}
/** clear(): empties the stage; clear(a, b): all but these. */
const clear = (...stay) => sweep(new Set(flat(stay).flatMap((x) => roots(x))));
const roots = (x) => flat([x]).flatMap((y) => y.list.map((t) => t.root));
/** keep({ A, arrows }): what the next part goes on with, things or lists of them. */
function keep(things) {
  for (const [k, v] of Object.entries(things)) if (!flat([v]).length || flat([v]).some((x) => !x?.isThing)) throw new Error(`keep({ ${k} }) is not a thing on the stage, or a list of them`);
  kept = { ...things };
}

// ── Places ────────────────────────────────────────────────────────────────────────────────────
const PLACE = ['at', 'near', 'left', 'right', 'top', 'bottom', 'cx', 'cy', 'below', 'above', 'rightOf', 'leftOf', 'inside', 'dx', 'dy', 'gap', 'align'];
/** What is left of the options once a maker took its own has to be a place. */
function only(w, who, takes = '') {
  const odd = Object.keys(w).find((k) => !PLACE.includes(k) && !takes.split(', ').includes(k));
  if (odd) fault(`${who} does not know the option "${odd}": it takes ${takes ? `${takes}, and ` : ''}a place (${PLACE.join(', ')})`);
}
const placed = (w) => w && PLACE.some((k) => k in w && k !== 'gap' && k !== 'align');
const pointOf = (p, what = 'a point') => { if (p?.isThing) return [p.cx, p.cy]; if (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) return p; throw new Error(`${what} is [x, y] or a thing, not ${JSON.stringify(p)}`); };
/** A place to stand in: a thing, or [left, top, right, bottom]. */
const regionOf = (r) => (Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) ? { isThing: true, box: { left: r[0], top: r[1], right: r[2], bottom: r[3] } } : r);
/** How far a box has to go to stand where `w` says. */
function offset(b, w) {
  const gap = w.gap ?? 28, bw = b.right - b.left, bh = b.bottom - b.top;
  let l = b.left, t = b.top;
  const next = w.below || w.above || w.rightOf || w.leftOf || (w.inside && regionOf(w.inside));
  if (next !== undefined && !next?.isThing) throw new Error('below, above, rightOf, leftOf and inside need a thing');
  if (next) {
    const n = next.box, mid = { l: (n.left + n.right - bw) / 2, t: (n.top + n.bottom - bh) / 2 };
    const across = { left: n.left, center: mid.l, right: n.right - bw }[w.align || 'left'] ?? mid.l, along = { top: n.top, center: mid.t, bottom: n.bottom - bh }[w.align || 'center'] ?? mid.t;
    if (w.below) { l = across; t = n.bottom + gap; } else if (w.above) { l = across; t = n.top - gap - bh; }
    else if (w.rightOf) { l = n.right + gap; t = along; } else if (w.leftOf) { l = n.left - gap - bw; t = along; } else { l = w.align ? across : mid.l; t = mid.t; }
  }
  if (w.at || w.near) { const [x, y] = pointOf(w.at || w.near, 'at'); l = x - bw / 2; t = y - bh / 2; }
  if (w.left != null) l = num(w.left, 'left'); if (w.right != null) l = num(w.right, 'right') - bw; if (w.cx != null) l = num(w.cx, 'cx') - bw / 2;
  if (w.top != null) t = num(w.top, 'top'); if (w.bottom != null) t = num(w.bottom, 'bottom') - bh; if (w.cy != null) t = num(w.cy, 'cy') - bh / 2;
  return [l - b.left + (w.dx || 0), t - b.top + (w.dy || 0)];
}
/** Where the lines that are seen go, as points on the stage close enough together that no word fits between them. */
const traces = new Map();
function pointsOf(t) {
  const d = t.type === 'a' ? pathOf(t.p.pts || t.attrs.pts) : t.p.d ?? t.attrs.d;
  if (!traces.has(d)) traces.set(d, onPath(d, (p) => { const long = p.getTotalLength(), n = Math.min(4000, Math.ceil(long / 12)) || 1; return Array.from({ length: n + 1 }, (_, i) => { const q = p.getPointAtLength((long * i) / n); return [q.x, q.y]; }); }));
  const f = t.attrs.cut && t.parent?.attrs.frame; // what is cut off at the edge of its graph is not there
  return (f ? traces.get(d).filter(([x, y]) => x >= 0 && x <= f[0] && y >= 0 && y <= f[1]) : traces.get(d)).map((q) => t.out(q));
}
const clearness = (t) => t.p.o * (t.parent ? clearness(t.parent) : 1);
/** Puts words beside what they belong to where there is room: not on other words, not on a line, not off the stage. */
function settleNear(t) {
  const { near } = t, [x, y] = near.isThing ? [near.cx, near.cy] : near.at(), n = near.isThing ? near.box : { left: x, right: x, top: y, bottom: y }, w = t.width, h = t.height;
  const there = all.filter((o) => o !== t && o.seen && clearness(o) > 0.3 && !(near.isThing && near.list.some((z) => z === o || z.kids.includes(o)))), words = there.filter((o) => o.source).map((o) => o.box);
  const lines = there.filter((o) => (o.type === 'a' || (o.type === 'p' && !o.attrs.solid && o.p.c)) && o.p.c !== COLORS.faint && o.role !== 'mark' && !o.attrs.q3).flatMap(pointsOf);
  let best = null;
  for (const gap of [16, 30, 48]) for (const [i, [dx, dy]] of [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]].entries()) {
    const k = dx && dy ? 0.6 : 1, l = dx > 0 ? n.right + gap * k : dx < 0 ? n.left - gap * k - w : (n.left + n.right - w) / 2, u = dy > 0 ? n.bottom + gap * k : dy < 0 ? n.top - gap * k - h : (n.top + n.bottom - h) / 2, b = { left: l - 8, right: l + w + 8, top: u - 6, bottom: u + h + 6 };
    const cost = gap / 40 + i / 20 + (b.left < 16 || b.right > W - 16 || b.top < 16 || b.bottom > FLOOR ? 500 : 0) + 60 * words.filter((o) => o.left < b.right && o.right > b.left && o.top < b.bottom && o.bottom > b.top).length + 4 * lines.filter(([a, c]) => a > b.left && a < b.right && c > b.top && c < b.bottom).length;
    if (!best || cost < best.cost) best = { cost, l, u };
  }
  t.near = null; t.place({ left: best.l, top: best.u });
}
function union(boxes) {
  if (!boxes.length) return { left: 0, top: 0, right: 0, bottom: 0 };
  const least = (k) => Math.min(...boxes.map((b) => b[k])), most = (k) => Math.max(...boxes.map((b) => b[k]));
  return { left: least('left'), top: least('top'), right: most('right'), bottom: most('bottom') };
}
const boxOf = (pts) => ({ left: Math.min(...pts.map((p) => p[0])), right: Math.max(...pts.map((p) => p[0])), top: Math.min(...pts.map((p) => p[1])), bottom: Math.max(...pts.map((p) => p[1])) });

// ── Things ────────────────────────────────────────────────────────────────────────────────────
/** What a thing and a group of things have in common. */
class Shown {
  get isThing() { return true; }
  get left() { return this.box.left; } get right() { return this.box.right; } get top() { return this.box.top; } get bottom() { return this.box.bottom; }
  get width() { return this.box.right - this.box.left; } get height() { return this.box.bottom - this.box.top; }
  get cx() { return (this.box.left + this.box.right) / 2; } get cy() { return (this.box.top + this.box.bottom) / 2; }
  /** Whether it was ever on the stage: until then it can be put anywhere without that being seen or taking time. */
  get born() { return this.list.some((t) => t.live || (t.part && t.root.live)); }
  /** How far it has to go to stand where `w` says. */
  way(w) {
    const [dx, dy] = offset(this.box, w);
    if (PLACE.some((k) => k in w && !['dx', 'dy', 'gap', 'align'].includes(k))) return [dx, dy];
    const t = this.list[0], k = t.parent ? t.parent.scale() : 1, [x, y] = began(`${t.id} at`, [t.p.x, t.p.y]);
    return [dx - (t.p.x - x) * k, dy - (t.p.y - y) * k];
  }
  place(w) {
    if (w.near && !this.born && this.list.length === 1) this.list[0].near = w.near.isThing ? w.near : { at: () => pointOf(w.near, 'near') };
    if (w.inside) this.shrinkInto(regionOf(w.inside).box);
    const [dx, dy] = this.way(w);
    if (w.at || w.cx != null || w.align === 'center') this.hold = 'center';
    if (this.born) step({ dur: 0 }, 0, (o) => this.shift(dx, dy, o));
    else for (const t of this.list) { const k = t.parent ? 1 / t.parent.scale() : 1; t.p.x += dx * k; t.p.y += dy * k; t.start.x += dx * k; t.start.y += dy * k; }
    return this;
  }
  /** Smaller, when it does not fit in there. */
  shrinkInto(room) {
    const k = room && Math.min((room.right - room.left) / this.width, (room.bottom - room.top) / this.height);
    if (k < 1) this.set({ scale: this.list[0].p.s * k });
  }
  shift(dx, dy, o) { for (const t of this.list) { const k = t.parent ? 1 / t.parent.scale() : 1; t.go('x', t.p.x + dx * k, o); t.go('y', t.p.y + dy * k, o); } }
  /** Goes somewhere else. Before it is shown that takes no time. */
  move(w, opts) {
    only(w || {}, 'move()');
    if (!placed(w)) throw new Error('move() needs a place: { at: [x, y] }, { below: thing }, { dx: 40 } …');
    if (!this.seen) return this.place(w);
    const [dx, dy] = this.way(w);
    step(opts, 0.8, (o) => this.shift(dx, dy, o));
    return this;
  }
  /** Changes how it looks: { color, fill, opacity, scale, rotate, width }. */
  set(props, opts) {
    const known = ['color', 'fill', 'opacity', 'scale', 'rotate', 'width'], odd = Object.keys(props || {}).find((k) => !known.includes(k));
    if (odd) fault(`set() does not know "${odd}": it takes ${known.join(', ')}. To put it somewhere use move()`);
    const c = this.pieces ? [this.cx, this.cy] : null, write = (o) => { for (const t of this.list) t.look(props, o, c); };
    if (this.born) step(this.seen ? opts : { dur: 0 }, 0.5, write);
    else { const n = acts.length; write({ dur: 0 }); acts.length = n; for (const t of this.list) t.settle(); }
    return this;
  }
  show(opts) {
    const o = typeof opts === 'string' ? { how: opts } : { ...opts }, fresh = this.list.filter((t) => !t.p.v);
    if (!fresh.length) return this;
    fresh.forEach((t) => t.near && settleNear(t));
    step(o.how === 'now' ? { ...o, dur: 0 } : o, Math.max(...fresh.map((t) => t.pace)), (x) => fresh.forEach((t) => t.enter(x, o.how)));
    return this;
  }
  hide(opts) { const there = this.list.filter((t) => t.any); if (there.length) step(opts, 0.35, (o) => there.forEach((t) => t.leave(o))); return this; }
  dim(opts) { return this.set({ opacity: 0.25 }, opts); }
  undim(opts) { return this.set({ opacity: 1 }, opts); }
  /** A short beat of attention: it swells and lights up, then is as before. */
  pulse({ color: c = 'yellow', dur = 0.9 } = {}) {
    if (!this.seen) { fault('pulse() is for something on the stage: show it first'); return this; }
    const at = [this.cx, this.cy], half = dur / 2;
    step({ dur }, dur, (o) => { for (const t of this.list) {
      const was = t.p.s, [x, y] = [t.p.x, t.p.y], k = 1.14, [dx, dy] = t.drift(at, k);
      for (const [prop, up, back] of [['s', was * k, was], ['x', x + dx, x], ['y', y + dy, y]]) { t.go(prop, up, { ...o, dur: half }); t.go(prop, back, { ...o, dur: half, delay: o.delay + half }); }
      for (const leaf of t.leaves()) if (leaf.p.c) { const old = leaf.p.c; leaf.go('c', color(c), { ...o, dur: half }); leaf.go('c', old, { ...o, dur: half, delay: o.delay + half }); }
    } });
    return this;
  }
  /** Marks around it, each a thing of its own (hide it when it has done its work). They move with it. */
  mark(c = 'yellow', o = {}) { return this.around((b, p) => rounded(b, p, 12), { fill: c, opacity: 0.2, stroke: null, behind: true, pad: 10, how: 'fade', ...o }); }
  frame(c = 'yellow', o = {}) { return this.around((b, p) => rounded(b, p, 12), { color: c, pad: 12, ...o }); }
  circle(c = 'yellow', o = {}) { return this.around((b, p) => ellipsePath((b.left + b.right) / 2, (b.top + b.bottom) / 2, ((b.right - b.left) / 2) * 1.15 + p, ((b.bottom - b.top) / 2) * 1.15 + p), { color: c, pad: 12, ...o }); }
  underline(c = 'yellow', o = {}) { return this.around((b, p) => `M ${b.left} ${b.bottom + p} L ${b.right} ${b.bottom + p}`, { color: c, pad: 8, ...o }); }
  strike(c = 'pink', o = {}) { return this.around((b) => `M ${b.left - 8} ${b.bottom} L ${b.right + 8} ${b.top}`, { color: c, ...o }); }
  around(draw, { pad = 10, how, ...o }) { const home = this.list[0], t = shape(draw(this.box, pad), { stroke: 5, ...o }); if (this.list.length === 1 && home.type === 'g') home.host(t); t.role = 'mark'; return t.show(how); }
  /** A copy of it, lying exactly on it and already visible when it is: to send somewhere. */
  copy() { const seen = this.seen, list = this.list.map(twin), c = list.length === 1 ? list[0] : group(list); return seen ? c.show('now') : c; }
  toString() { return this.list.map((t) => t.said).join(' '); }
}

class Thing extends Shown {
  constructor(type, attrs = {}, { kind = 'shape', said = '', behind = false } = {}) {
    super();
    Object.assign(this, { id: `n${made++}`, type, attrs, kind, said, kids: [], guests: [], parent: null, z: behind ? -1 : 0, pace: 0.6 });
    this.base = { left: 0, top: 0, right: 0, bottom: 0 };
    this.p = { x: 0, y: 0, s: 1, r: 0, o: 1, v: 0 };
    this.start = { ...this.p };
    all.push(this);
  }
  get list() { return [this]; }
  /** The box it was drawn in, in its own drawing. */
  get base() { return this.drawn0; }
  set base(b) { this.drawn0 = b; if (!this.born) this.hub = null; }
  get root() { let t = this; while (t.parent) t = t.parent; return t; }
  get part() { return this.parent && !this.parent.guests.includes(this); }
  /** Whether the student can see it at this moment. */
  get seen() { return this.p.v > 0 && (!this.part || this.parent.seen); }
  /** Whether it, or something that lies in it, is there to be taken away. */
  get any() { return this.seen || this.lodgers.some((t) => t.any); }
  get lodgers() { return [...this.guests, ...this.kids.flatMap((k) => k.lodgers)]; }
  /** What it turns and swells about: the middle it was made with. */
  get pivot() { return (this.hub ||= [(this.base.left + this.base.right) / 2, (this.base.top + this.base.bottom) / 2]); }
  /** Something pinned to a point in space goes where that point is seen. */
  get lift() { return this.attrs.pin && this.parent?.see ? this.parent.see(this.p.pin || this.attrs.pin) : [0, 0]; }
  /** A point of its own drawing, on the stage. */
  out([x, y]) {
    const [px, py] = this.pivot, [lx, ly] = this.lift, { s, r } = this.p, a = (r * Math.PI) / 180, dx = (x - px) * s, dy = (y - py) * s;
    const q = [px + lx + this.p.x + dx * Math.cos(a) - dy * Math.sin(a), py + ly + this.p.y + dx * Math.sin(a) + dy * Math.cos(a)];
    return this.parent ? this.parent.out(q) : q;
  }
  /** A point of the stage, in its own drawing. */
  in(q) {
    const [x, y] = this.parent ? this.parent.in(q) : q, [px, py] = this.pivot, [lx, ly] = this.lift, { s, r } = this.p, a = (-r * Math.PI) / 180, dx = (x - px - lx - this.p.x) / s, dy = (y - py - ly - this.p.y) / s;
    return [px + dx * Math.cos(a) - dy * Math.sin(a), py + dx * Math.sin(a) + dy * Math.cos(a)];
  }
  /** How far it goes, in the drawing it lies in, when what it belongs to grows k times about a point of the stage. */
  drift([x, y], k) { const [cx, cy] = this.out(this.pivot), s = this.parent ? this.parent.scale() : 1; return [((cx - x) * (k - 1)) / s, ((cy - y) * (k - 1)) / s]; }
  get box() { const b = this.base; return boxOf([[b.left, b.top], [b.right, b.top], [b.right, b.bottom], [b.left, b.bottom]].map((q) => this.out(q))); }
  leaves() { return this.kids.length ? this.kids.flatMap((k) => k.leaves()) : [this]; }
  add(kid) { kid.parent = this; kid.p.v = kid.start.v = 1; this.kids.push(kid); return kid; }
  /** Takes in a thing that lies on the stage: it stays where it is, and goes along from now on. */
  host(t) {
    const from = t.box, k = 1 / this.scale();
    if (k !== 1) { t.p.s *= k; t.start.s *= k; }
    t.parent = this; this.guests.push(t);
    const now = t.box, a = this.in([now.left, now.top]), b = this.in([from.left, from.top]);
    t.p.x += b[0] - a[0]; t.p.y += b[1] - a[1]; Object.assign(t.start, { x: t.p.x, y: t.p.y });
    return t;
  }
  scale() { return this.p.s * (this.parent ? this.parent.scale() : 1); }
  go(prop, to, o) { if (this.p[prop] === to && !mode?.sample) return; act(this, prop, typeof to === 'number' ? round(to) : to, o); this.p[prop] = to; }
  settle() { this.start = { ...this.p, v: this.start.v }; for (const k of [...this.kids, ...this.guests]) k.settle(); }
  look({ color: c, fill, opacity, scale, rotate, width }, o, pivot = null) {
    if (c != null) for (const l of this.leaves()) if (l.p.c) l.go('c', color(c), o);
    if (fill != null) for (const l of this.leaves()) if ('f' in l.p) l.go('f', color(fill), o);
    if (width != null) for (const l of this.leaves()) if ('w' in l.p) l.go('w', num(width, 'width'), o);
    if (opacity != null) this.go('o', num(opacity, 'opacity'), o);
    if (rotate != null) this.go('r', num(rotate, 'rotate'), o);
    if (scale != null) {
      num(scale, 'scale');
      if (pivot) { const [dx, dy] = this.drift(pivot, scale / this.p.s); this.go('x', this.p.x + dx, o); this.go('y', this.p.y + dy, o); }
      this.go('s', scale, o);
    }
  }
  enter(o, how) {
    this.live = true;
    const style = how || this.how || 'write';
    if (!['write', 'draw', 'fade', 'pop', 'now'].includes(style)) throw new Error(`show("${how}"): how is write, draw, fade, pop or now`);
    if (style === 'fade' || style === 'pop') this.go('q', style === 'pop' ? 2 : 1, { ...o, dur: 0 }); else if (this.p.q) this.go('q', 0, { ...o, dur: 0 });
    this.go('v', 1, { ...o, ease: style === 'write' || style === 'draw' ? 'linear' : o.ease });
  }
  leave(o) {
    for (const g of this.lodgers) if (g.any) g.leave(o);
    if (!this.p.v) return;
    if (this.p.q !== 1) this.go('q', 1, { ...o, dur: 0 });
    this.go('v', 0, o);
  }
  /** Turns into something else: new TeX or words for a formula or text, a new outline for a shape, or another thing. */
  become(next, opts) {
    if (this.kind === 'text' || this.kind === 'math') return this.rewrite(next, opts);
    if (this.type === 'p' || this.type === 'a') return this.reshape(next?.isThing ? next : shape(next), opts);
    throw new Error('become() is for text, formulas and shapes; for the rest hide one and show the other');
  }
  rewrite(next, opts) {
    const src = next?.isThing ? next.source : { ...this.source, str: String(next) }, fresh = glyphs(src), b = this.base, f = fresh.box;
    const dx = this.hold === 'center' ? (b.left + b.right - f.left - f.right) / 2 : b.left - f.left, dy = (b.top + b.bottom - f.top - f.bottom) / 2;
    const put = (g, p) => { const t = leafOf(g); t.parent = this; Object.assign(t.p, { x: dx, y: dy, ...p }); t.start = { ...t.p }; return t; };
    if (!this.born) this.kids = fresh.list.map((g) => put(g, { v: 1 }));
    else step(this.seen ? opts : { dur: 0 }, 0.9, (o) => {
      const old = this.kids.filter((k) => k.p.v > 0), stays = new Map(matching(old.map((k) => glyphKey(k.attrs)), fresh.list.map((g) => glyphKey(g.attrs))).map(([i, j]) => [j, old[i]])), used = new Set(stays.values());
      for (const k of old) if (!used.has(k)) { k.go('v', 0, { ...o, dur: o.dur * 0.4 }); (this.lost ||= []).push(k); }
      this.kids = fresh.list.map((g, j) => {
        const k = stays.get(j);
        if (!k) { const t = put(g, { v: 0, q: 1 }); t.go('v', 1, { ...o, dur: o.dur * 0.55, delay: (o.delay || 0) + o.dur * 0.45 }); return t; }
        const [cx, cy] = k.pivot;
        k.go('x', (g.box.left + g.box.right) / 2 + dx - cx, o); k.go('y', (g.box.top + g.box.bottom) / 2 + dy - cy, o); k.go('s', g.attrs.z ? round(g.attrs.z / k.attrs.z, 1000) : 1, o);
        if (k.p.c !== g.c) k.go('c', g.c, o);
        return k;
      });
      this.go('said', src.str, { ...o, dur: 0 });
    });
    if (this.born) this.opening ??= this.said;
    this.source = src; this.said = src.str;
    this.base = { left: f.left + dx, right: f.right + dx, top: f.top + dy, bottom: f.bottom + dy };
    return this;
  }
  /** A shape's outline goes over into another one's. */
  reshape(next, opts) {
    const arrow = this.type === 'a', prop = arrow ? 'pts' : 'd', to = { ...next.attrs };
    if (next.isThing) { // it goes where the other one stands, seen from its own place
      const [x, y] = next.pivot, [X, Y] = this.in(next.out([x, y])), by = [X - x, Y - y];
      if (Math.hypot(...by) > 0.05) { if (to.pts) to.pts = to.pts.map((p) => p.map((v, i) => v + by[i])); else to.d = shifted(to.d, by); }
    } else to.d = next;
    if (next.isThing) { all.splice(all.indexOf(next), 1); if (next.parent) next.parent.guests = next.parent.guests.filter((g) => g !== next); }
    const d = to.d ?? pathOf(to.pts), was = arrow ? pathOf(this.p.pts ?? this.attrs.pts) : this.p.d ?? this.attrs.d, same = skeleton(was) === skeleton(d) && (!arrow || to.pts);
    const write = (o) => {
      if (same) return this.go(prop, arrow ? to.pts : d, o);
      // Two outlines drawn in different steps: both as points, all the way round, each going to the nearest one of the other.
      const closed = [was, d].every((x) => /z\s*$/i.test(x)), from = samples(was), into = samples(d);
      const own = (pts) => (arrow ? pts.map((p) => p.map((v) => round(v, 10))) : pathOf(closed ? pts.slice(1) : pts, closed));
      if (!mode?.sample) this.go(prop, own(from), { ...o, dur: 0 });
      this.go(prop, own(closed ? alongside(from, into) : into), o);
      if (!mode?.sample) this.go(prop, arrow ? to.pts || samples(d) : d, { ...o, dur: 0, delay: (o.delay || 0) + o.dur }); // with its corners
    };
    if (this.born) step(this.seen ? opts : { dur: 0 }, 0.8, write); else this.attrs[prop] = arrow ? to.pts || samples(d) : d;
    this.base = pathBox(d, arrow);
    return this;
  }
  /** A piece of a formula or text, by how it is written: find("x^2"), find("3", 2) the second 3, find("3", -1) the last. */
  find(query, nth = 1) {
    if (!this.source) throw new Error('find() is for text and formulas');
    const kids = this.kids.filter((k) => k.p.v > 0), want = glyphs({ ...this.source, str: String(query) }).list.map((g) => g.attrs.s ?? '|'), have = kids.map((k) => k.attrs.s ?? '|');
    const same = (i) => want.every((s, j) => (this.kind === 'text' ? String(have[i + j] ?? '').toLowerCase().includes(s.toLowerCase()) : have[i + j] === s)), at = have.flatMap((_, i) => (same(i) ? [i] : [])), i = nth < 0 ? at.at(nth) : at[nth - 1];
    if (i === undefined) throw new Error(at.length ? `find("${query}", ${nth}): there are only ${at.length} in "${this.said}"` : `find("${query}"): that is not in "${this.said}"`);
    return group(kids.slice(i, i + want.length));
  }
}

/** A copy of a thing, taken out of whatever it lies in and onto the stage. */
function twin(x) {
  const make = (n) => {
    const { d, pts, said, ...p } = n.p, t = new Thing(n.type, { ...n.attrs, ...(d && { d }), ...(pts && { pts }) }, { kind: n.kind, said: n.said });
    Object.assign(t, { base: { ...n.base }, hub: [...n.pivot], how: n.how, pace: n.pace, source: n.source, hold: n.hold });
    for (const k of n.kids) if (k.p.v > 0) t.add(make(k));
    t.p = { ...p, v: 1 }; t.start = { ...t.p };
    return t;
  };
  const t = make(x), [cx, cy] = x.out(x.pivot);
  Object.assign(t.p, { x: cx - x.pivot[0], y: cy - x.pivot[1], s: x.scale(), v: 0 }); t.start = { ...t.p };
  return t;
}

/** Several things handled as one. They stay what they are. */
class Group extends Shown {
  constructor(pieces) { super(); this.pieces = pieces; }
  get list() { return this.pieces.flatMap((p) => p.list); }
  get seen() { return this.list.some((t) => t.seen); }
  get box() { return union(this.list.map((t) => t.box)); }
}
const group = (...things) => { const list = flat(things); if (!list.length) throw new Error('group() needs things'); if (list.some((t) => !t.isThing)) throw new Error('group() takes things on the stage'); return new Group(list); };
function lay(list, along, { gap = 28, align = 'center', ...w } = {}) {
  const g = group(list);
  g.pieces.forEach((t, i) => { if (i) t.place({ [along === 'x' ? 'rightOf' : 'below']: g.pieces[i - 1], gap, align }); });
  return g.place(placed(w) ? w : { at: [W / 2, FLOOR / 2] });
}
const row = (things, opts) => lay(flat([things]), 'x', opts);
const column = (things, opts) => lay(flat([things]), 'y', { align: 'left', ...opts });

/** Everything but these steps back; unfocus() brings it all forward again. */
function focus(...things) {
  const want = new Set(flat(things).flatMap((x) => x.list)), holds = (t) => want.has(t) || [...t.kids, ...t.guests].some(holds), back = [], fore = [];
  const walk = (t) => { if (!t.seen) return; if (want.has(t) || !holds(t)) { (want.has(t) ? fore : back).push(t); return; } [...t.kids, ...t.guests].forEach(walk); };
  all.filter((t) => !t.parent).forEach(walk);
  step({}, 0.5, (o) => { for (const t of back) if (!focused.has(t)) { focused.set(t, t.p.o); t.look({ opacity: Math.min(t.p.o, 0.2) }, o); } fore.forEach((t) => bring(t, o)); });
}
const bring = (t, o) => { if (focused.has(t)) { const was = focused.get(t); focused.delete(t); t.look({ opacity: was }, o); } };
const unfocus = () => { if (focused.size) step({}, 0.5, (o) => [...focused.keys()].forEach((t) => bring(t, o))); };

// ── Words and formulas ────────────────────────────────────────────────────────────────────────
// The browser sets them once, here; what is kept is every word and symbol with its place. So a formula looks the same on every
// device, each symbol can move, and one formula can turn into another.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function texHtml(s, displayMode) {
  if (/[\t\f\v\b\r]/.test(s)) throw new Error(`this TeX lost its backslashes (${JSON.stringify(s.slice(0, 50))}): write TeX as tex\`\\frac{a}{b}\``);
  try { return katex.renderToString(s, { displayMode, throwOnError: true, strict: false, macros: { ...macros } }); } catch (e) {
    throw new Error(`this TeX does not work: ${s} (${e.message.replace(/^KaTeX parse error: /, '').slice(0, 160)})`);
  }
}
function richHtml(s) {
  return s.split(/(\$[^$]+\$)/).map((p, i) => (i % 2 ? texHtml(p.slice(1, -1), false)
    : esc(p).replace(/\{([a-z]+)\|([^{}]*)\}/g, (m, c, t) => (COLORS[c] ? `<span style="color:${COLORS[c]}">${t}</span>` : m)).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>'))).join('');
}
const drops = new Map();
/** From the top of a line of this font to its baseline. */
function dropOf(style) {
  const key = [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle].join('|');
  if (!drops.has(key)) {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;line-height:normal'; Object.assign(d.style, { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, fontStyle: style.fontStyle });
    d.innerHTML = '<span>x</span><span style="display:inline-block;width:0;height:0"></span>'; document.body.append(d);
    const r = document.createRange(); r.selectNodeContents(d.firstChild.firstChild);
    drops.set(key, d.lastChild.getBoundingClientRect().bottom - r.getClientRects()[0].top); d.remove();
  }
  return drops.get(key);
}
const hexOf = (rgb) => `#${rgb.match(/\d+/g).slice(0, 3).map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`;
function glyphs({ str, math, plain, size, color: c, weight, font, width, align, leading }) {
  const d = document.createElement('div');
  d.style.cssText = `position:absolute;left:0;top:0;font:${weight || 400} ${size}px ${FONTS[font] || FONTS.text};color:${color(c)};line-height:${leading || 1.35};text-align:${align || 'left'};${width ? `width:${width}px` : 'white-space:pre'}`;
  d.innerHTML = math ? texHtml(str, true).replace('katex-display', '') : plain ? esc(str) : richHtml(str);
  document.body.append(d);
  const list = [], walk = document.createTreeWalker(d, NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest('.katex-mathml') ? 2 : 1)), range = document.createRange();
  for (let n; (n = walk.nextNode());) {
    const el = n.parentElement, style = getComputedStyle(el), inMath = Boolean(el.closest('.katex')), drop = dropOf(style), text = n.textContent;
    for (const m of text.matchAll(inMath ? /[^\s\u200b]/gu : /\S+/g)) {
      range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
      const r = range.getClientRects()[0];
      if (!r || !r.width) continue;
      const z = parseFloat(style.fontSize), base = r.top + drop, font = style.fontFamily.split(',')[0].replace(/["']/g, '');
      const attrs = { s: m[0], x: round(r.left), y: round(base), z: round(z), ...(style.fontWeight !== '400' && { w: Number(style.fontWeight) }), ...(style.fontStyle === 'italic' && { i: 1 }), f: font };
      list.push({ c: hexOf(style.color), attrs, box: { left: r.left, right: r.right, top: base - z * 0.74, bottom: base + z * 0.2 } });
    }
  }
  for (const el of d.querySelectorAll('.katex .frac-line, .katex .rule, .katex .overline-line, .katex .underline-line, .katex .hline, .katex .hdashline, .katex .vertical-separator')) {
    const r = el.getBoundingClientRect(); if (r.width < 0.5 || r.height < 0.5) continue;
    list.push({ c: hexOf(getComputedStyle(el).color), attrs: { d: `M ${round(r.left)} ${round(r.top)} H ${round(r.right)} V ${round(r.bottom)} H ${round(r.left)} Z` }, box: r, solid: true });
  }
  for (const svg of d.querySelectorAll('.katex svg')) {
    const m = svg.getScreenCTM(), r = svg.getBoundingClientRect(), hide = svg.closest('.hide-tail')?.getBoundingClientRect() || r, fill = hexOf(getComputedStyle(svg).color);
    const box = { left: Math.max(r.left, hide.left), top: Math.max(r.top, hide.top), right: Math.min(r.right, hide.right), bottom: Math.min(r.bottom, hide.bottom) };
    const matrix = [m.a, m.b, m.c, m.d, m.e, m.f].map((x) => round(x, 1e4)), clip = [box.left, box.top, box.right - box.left, box.bottom - box.top].map((x) => round(x));
    for (const path of svg.querySelectorAll('path')) list.push({ c: fill, attrs: { d: path.getAttribute('d'), m: matrix, clip }, box, solid: true });
  }
  d.remove();
  if (!list.length) throw new Error('there is nothing to write');
  return { list, box: union(list.map((g) => g.box)) };
}
const glyphKey = (a) => (a.s != null ? `${a.s}|${a.f}` : a.clip ? 'svg' : 'rule');
function leafOf(g) {
  const t = new Thing(g.attrs.s != null ? 't' : 'p', g.attrs, { kind: 'glyph' });
  t.p.c = t.start.c = g.c;
  if (g.solid) t.attrs.solid = 1;
  t.base = { left: g.box.left, right: g.box.right, top: g.box.top, bottom: g.box.bottom };
  return t;
}
/** The symbols two formulas have in common, in order: [[index in a, index in b], …]. */
function matching(a, b) {
  const n = a.length, m = b.length, dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)), out = [];
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  for (let i = 0, j = 0; i < n && j < m;) if (a[i] === b[j]) out.push([i++, j++]); else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  return out;
}
function written(kind, str, { size, color: c = 'ink', weight, bold, font, width, textAlign, leading, plain, name, ...w }) {
  only(w, `${kind}()`, 'size, color, bold, weight, font, width, textAlign, leading, name');
  const source = { str: String(str), math: kind === 'math', plain, size, color: c, weight: weight || (bold ? 700 : 400), font, width, align: textAlign, leading };
  let g = glyphs(source);
  if (kind === 'text' && !width && g.box.right - g.box.left > W - 200) g = glyphs({ ...source, width: W - 200 });
  const t = new Thing('g', {}, { kind, said: String(str) });
  g.list.forEach((x) => t.add(leafOf(x)));
  Object.assign(t, { base: g.box, source, name, pace: Math.min(1.6, 0.3 + g.list.length * (kind === 'math' ? 0.03 : 0.05)) });
  t.place(placed(w) ? w : { at: [W / 2, FLOOR / 2] });
  // What would run off to the right is made a little smaller instead, as long as it can still be read.
  const k = (W - 40 - t.left) / t.width;
  if (k < 1 && t.left > 0 && size * k >= 34) { t.set({ scale: k }); t.place(w); }
  return t;
}
const text = (str, o = {}) => written('text', str, { size: 42, ...o });
const math = (str, o = {}) => written('math', str, { size: 60, ...o });

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────
const skeleton = (d) => d.replace(/-?[\d.]+(e-?\d+)?/gi, '#').replace(/[\s,]+/g, ' ').trim();
const svgNs = 'http://www.w3.org/2000/svg';
function probe() {
  let s = document.getElementById('probe');
  if (!s) {
    s = document.createElementNS(svgNs, 'svg'); s.id = 'probe';
    s.setAttribute('style', 'position:absolute;left:0;top:0;width:1920px;height:1080px;visibility:hidden;overflow:visible');
    document.body.append(s);
  }
  return s;
}
function onPath(d, fn) { const p = document.createElementNS(svgNs, 'path'); p.setAttribute('d', d); probe().append(p); try { return fn(p); } finally { p.remove(); } }
const pathBox = (d, thick) => onPath(d, (p) => { const b = p.getBBox(), k = thick ? 6 : 0; return { left: b.x - k, top: b.y - k, right: b.x + b.width + k, bottom: b.y + b.height + k }; });
const samples = (d, n = 72) => onPath(d, (p) => { const len = p.getTotalLength(); return Array.from({ length: n + 1 }, (_, i) => { const q = p.getPointAtLength((len * i) / n); return [q.x, q.y]; }); });
/** An outline somewhere else. */
const shifted = (d, [dx, dy]) => (/[^MLCQZ\d\s.,e-]/.test(d) ? pathOf(samples(d).map(([x, y]) => [x + dx, y + dy]), /z\s*$/i.test(d))
  : d.replace(/(-?[\d.]+(?:e-?\d+)?)[\s,]+(-?[\d.]+(?:e-?\d+)?)/g, (_, x, y) => `${round(Number(x) + dx, 10)} ${round(Number(y) + dy, 10)}`));
/** The points of a closed outline, begun and gone round so that they lie nearest to those of another. */
function alongside(from, ring) {
  const n = ring.length - 1, ways = [ring.slice(0, n), ring.slice(0, n).reverse()].flatMap((r) => r.map((_, k) => [...r.slice(k), ...r.slice(0, k)]));
  const far = (r) => r.reduce((sum, p, i) => sum + (p[0] - from[i][0]) ** 2 + (p[1] - from[i][1]) ** 2, 0), best = ways.map(far).reduce((b, x, i, all) => (x < all[b] ? i : b), 0);
  return [...ways[best], ways[best][0]];
}
const pathOf = (pts, closed) => `M ${pts.map((p) => `${round(p[0], 10)} ${round(p[1], 10)}`).join(' L ')}${closed ? ' Z' : ''}`;
/** A smooth line through points. */
function smoothPath(pts, closed) {
  if (pts.length < 3) return pathOf(pts, closed);
  const at = (i) => (closed ? pts[(i + pts.length) % pts.length] : pts[Math.max(0, Math.min(pts.length - 1, i))]), n = closed ? pts.length : pts.length - 1;
  let d = `M ${round(pts[0][0], 10)} ${round(pts[0][1], 10)}`;
  for (let i = 0; i < n; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += ` C ${[b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6, c[0], c[1]].map((v) => round(v, 10)).join(' ')}`;
  }
  return d + (closed ? ' Z' : '');
}
function ellipsePath(x, y, rx, ry) {
  const c = (...v) => v.map((n) => round(n, 10)).join(' '), a = rx * 0.5523, b = ry * 0.5523;
  return [`M ${c(x + rx, y)}`, `C ${c(x + rx, y + b, x + a, y + ry, x, y + ry)}`, `C ${c(x - a, y + ry, x - rx, y + b, x - rx, y)}`,
    `C ${c(x - rx, y - b, x - a, y - ry, x, y - ry)}`, `C ${c(x + a, y - ry, x + rx, y - b, x + rx, y)} Z`].join(' ');
}
function rounded(b, p = 0, r = 0) {
  const [x, y, X, Y] = [b.left - p, b.top - p, b.right + p, b.bottom + p].map((v) => round(v, 10)), q = Math.min(r, (X - x) / 2, (Y - y) / 2);
  if (!q) return `M ${x} ${y} L ${X} ${y} L ${X} ${Y} L ${x} ${Y} Z`;
  return [`M ${x + q} ${y} L ${X - q} ${y} Q ${X} ${y} ${X} ${y + q}`, `L ${X} ${Y - q} Q ${X} ${Y} ${X - q} ${Y}`, `L ${x + q} ${Y} Q ${x} ${Y} ${x} ${Y - q}`, `L ${x} ${y + q} Q ${x} ${y} ${x + q} ${y} Z`].join(' ');
}

/** Any outline, as an SVG path in stage pixels. color: the line; fill: the inside; stroke: how thick the line is. */
function shape(d, { color: c = 'ink', fill = null, stroke = 4, dashed = false, opacity = 1, behind = false, name, said = '', kind = 'shape', ...w } = {}) {
  only(w, `a ${kind}`, `color, fill, stroke, dashed, opacity, behind, name, ${kind === 'dot' ? 'r' : 'closed'}`);
  if (typeof d !== 'string' || !/^\s*M/i.test(d)) throw new Error('shape() needs an SVG path that starts with M');
  const t = new Thing('p', { d, ...(dashed && { dash: 1 }) }, { kind, behind, said });
  t.base = pathBox(d); t.name = name; t.how = 'draw'; t.pace = 0.7;
  if (stroke) { t.p.c = color(c); t.p.w = stroke; } if (fill) t.p.f = color(fill);
  t.p.o = opacity; t.start = { ...t.p };
  return placed(w) ? t.place(w) : t;
}
const ends = (a, b, pad) => {
  const edge = (t, to) => {
    if (!t?.isThing) return pointOf(t);
    const dx = to[0] - t.cx, dy = to[1] - t.cy, k = Math.min(1, 1 / Math.max(Math.abs(dx) / (t.width / 2 + pad), Math.abs(dy) / (t.height / 2 + pad), 1e-9));
    return [t.cx + dx * k, t.cy + dy * k];
  };
  return [edge(a, pointOf(b)), edge(b, pointOf(a))];
};
function line(...pts) {
  const last = pts.at(-1), o = last && !Array.isArray(last) && !last.isThing ? pts.pop() : {}, p = pts.length === 1 ? pts[0] : pts;
  return shape(pathOf(p.length === 2 ? ends(p[0], p[1], 8) : p.map((x) => pointOf(x)), o.closed), o);
}
/** An arrow between two points or things. bend: how far it bows to its left, as a share of its length (0.3). */
function arrow(a, b, { bend = 0, color: c = 'ink', stroke = 6, opacity = 1, both = false, dashed = false, name, behind = false, pad = 14, ...w } = {}) {
  only(w, 'arrow()', 'bend, color, stroke, opacity, both, dashed, behind, pad, name');
  const [p, q] = ends(a, b, pad), dx = q[0] - p[0], dy = q[1] - p[1];
  if (Math.hypot(dx, dy) < 2) fault('arrow() needs two different places');
  if (Math.abs(num(bend, 'bend')) > 2) { fault(`bend is a share of the arrow's length, like 0.3 or -0.3, not ${bend}`); bend = 0; }
  const pts = bend ? Array.from({ length: 25 }, (_, i) => { const t = i / 24, k = 4 * t * (1 - t) * bend; return [round(p[0] + dx * t + dy * k, 10), round(p[1] + dy * t - dx * k, 10)]; }) : [p, q].map((v) => v.map((x) => round(x, 10)));
  const t = new Thing('a', { pts, ...(both && { both: 1 }), ...(dashed && { dash: 1 }) }, { kind: 'arrow', behind });
  t.base = pathBox(pathOf(pts), true); Object.assign(t.p, { c: color(c), w: stroke, o: opacity }); t.start = { ...t.p }; t.name = name; t.how = 'draw'; t.pace = 0.6;
  return t;
}
const rect = (w, h, { radius = 0, ...o } = {}) => shape(rounded({ left: 0, top: 0, right: num(w, 'width'), bottom: num(h, 'height') }, 0, radius), { ...o, ...(!placed(o) && { at: [W / 2, FLOOR / 2] }) });
const circle = (r, o = {}) => shape(ellipsePath(0, 0, num(r, 'radius'), r), { ...o, ...(!placed(o) && { at: [W / 2, FLOOR / 2] }) });
const ellipse = (rx, ry, o = {}) => shape(ellipsePath(0, 0, rx, ry), { ...o, ...(!placed(o) && { at: [W / 2, FLOOR / 2] }) });
/** A number that counts: to(5) goes there, and inside over() set it with to(v) for every moment. */
function counter(value, { size = 90, color: c = 'yellow', decimals = 0, name, ...w } = {}) {
  only(w, 'counter()', 'size, color, decimals, name');
  const say = (v) => { const s = num(v, 'counter()').toFixed(decimals); return Number(s) === 0 ? (0).toFixed(decimals) : s.replace('-', '−'); };
  const widest = glyphs({ str: `−00${decimals ? `.${'0'.repeat(decimals)}` : ''}`, size, color: c, weight: 700, font: 'text' }), g = widest.list[0], x = (g.box.left + g.box.right) / 2;
  const t = new Thing('t', { s: say(value), x: round(x), y: g.attrs.y, z: size, w: 700, f: g.attrs.f, dec: decimals }, { kind: 'text', said: say(value) });
  Object.assign(t.p, { c: color(c), n: value }); t.start = { ...t.p }; t.base = g.box; t.name = name; t.how = 'fade'; t.pace = 0.4;
  t.to = (v, opts) => { step(t.seen ? opts : { dur: 0 }, 1, (o) => { t.go('n', num(v, 'to()'), o); t.go('said', say(v), { ...o, dur: 0 }); }); t.opening ??= t.said; t.said = say(v); return t; };
  return t.place(placed(w) ? w : { at: [W / 2, FLOOR / 2] });
}
const dot = (at, { r = 10, color: c = 'ink', ...o } = {}) => { const t = shape(ellipsePath(...pointOf(at), r, r), { fill: c, stroke: 0, kind: 'dot', ...o }); t.how = 'pop'; t.pace = 0.3; return t; };
const polygon = (pts, o = {}) => shape(pathOf(pts.map((p) => pointOf(p)), true), o);
const curve = (pts, o = {}) => shape(smoothPath(pts.map((p) => pointOf(p)), o.closed), o);
/** A curly brace along a side of something, with words or a formula at its point. */
function brace(thing, side = 'below', label = null, { color: c = 'grey', gap = 14, size = 40 } = {}) {
  const b = thing.box, down = side === 'below' || side === 'above', [a, z] = down ? [b.left, b.right] : [b.top, b.bottom], m = (a + z) / 2, q = Math.min(16, (z - a) / 4);
  const at = { below: b.bottom + gap, above: b.top - gap, right: b.right + gap, left: b.left - gap }[side], s = side === 'below' || side === 'right' ? 1 : -1;
  if (at === undefined) throw new Error('brace(thing, side): side is below, above, left or right');
  const P = (u, v) => (down ? `${round(u, 10)} ${round(at + v * s, 10)}` : `${round(at + v * s, 10)} ${round(u, 10)}`);
  const t = shape(`M ${P(a, 0)} Q ${P(a, q)} ${P(a + q, q)} L ${P(m - q, q)} Q ${P(m, q)} ${P(m, 2 * q)} Q ${P(m, q)} ${P(m + q, q)} L ${P(z - q, q)} Q ${P(z, q)} ${P(z, 0)}`, { color: c });
  if (label == null) return t;
  const l = label.isThing ? label : text(label, { size, color: c });
  l.place({ below: { below: t, align: 'center', gap: 12 }, above: { above: t, align: 'center', gap: 12 }, right: { rightOf: t, gap: 14 }, left: { leftOf: t, gap: 14 } }[side]);
  return group(t, l);
}

Object.assign(globalThis, { W, H, FLOOR, tex: String.raw, part, say, wait, together, over, cascade, clear, keep, focus, unfocus, group, row, column, text, math, shape, line, arrow, rect, circle, ellipse, dot, polygon, curve, brace, counter });
/** For stage/kit.js, which builds matrices, axes and space out of these. */
export const core = { only, began, Thing, step, together, color, num, round, placed, pointOf, union, boxOf, written, shape, arrow, dot, pathOf, ellipsePath, group, W, FLOOR };

// ── What the builder asks for ─────────────────────────────────────────────────────────────────
/** Runs the parts of a lesson in order and returns what they did, and everything that went wrong: `errors`, each { file, line, by, message }.
 *  A part that breaks is there as far as it went, so that the others can be looked at meanwhile. */
globalThis.record = (files) => {
  reset();
  const shared = files.find((f) => f.name === 'shared.js')?.code || '', above = shared.split('\n').length, errors = new Map();
  const note = (name, { message, stack }) => {
    const at = [...String(stack).matchAll(/parts\/[^:)]+:(\d+)/g)].map((m) => Number(m[1])), line = at.find((n) => n > above) - above || null;
    const e = shared && at[0] <= above ? { file: 'shared.js', line: at[0], message, ...(line && { by: `${name}, line ${line}` }) } : { file: name, line, message };
    errors.set([e.file, e.line, message].join(), errors.get([e.file, e.line, message].join()) || e);
  };
  let broken = false;
  for (const { name, code } of files.filter((f) => f.name !== 'shared.js')) {
    const n = parts.length; faults = [];
    if (broken && /\bkept\b/.test(code)) { part(name); continue; } // what it goes on with was never made
    try {
      (0, eval)(`(function (kept) { 'use strict'; ${shared}\n{${code}\n}})\n//# sourceURL=parts/${name}`)(kept);
      if (parts.length !== n + 1) throw new Error('a file begins with part("title"), and has only one');
    } catch (e) { broken = true; faults.push(e); mode = null; if (parts.length === n) part(name); }
    faults.forEach((e) => note(name, e));
  }
  const turns = new Set(acts.filter((x) => x.p === 's' || x.p === 'r').map((x) => x.n));
  const node = (t) => {
    const kids = [...t.kids, ...(t.lost || [])], turned = turns.has(t.id) || t.start.s !== 1 || t.start.r;
    return { id: t.id, t: t.type, ...t.attrs, ...(t.z && { deep: t.z }), p: strip(t.start), ...(turned && { c: t.pivot.map((v) => round(v)) }), ...(kids.length && { k: kids.map(node) }), ...(t.guests.length && { g: t.guests.map(node) }) };
  };
  const strip = (p) => Object.fromEntries(Object.entries(p).filter(([k, v]) => v !== { x: 0, y: 0, s: 1, r: 0, o: 1, v: 1, q: 0 }[k]).map(([k, v]) => [k, typeof v === 'number' ? round(v) : v]));
  const tops = all.filter((t) => !t.parent), shown = new Set(acts.map((a) => a.n));
  const top = (t) => { const said = t.opening ?? t.said; return { ...node(t), kind: t.kind, ...(said && { said }), ...(t.name && { name: t.name }), ...(t.role && { role: t.role }), ...t.extra }; };
  return { errors: [...errors.values()], things: tops.filter((t) => shown.has(t.id) || t.start.v).map(top), acts, anchors, says, parts, sweeps,
    never: tops.filter((t) => !shown.has(t.id) && t.said).map((t) => `${t.kind} "${t.said.slice(0, 40)}"`) };
};
