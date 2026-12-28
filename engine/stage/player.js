// Plays a lesson (lesson.json, made by timeline.mjs) in an SVG of 1920×1080. Any moment can be shown at once, so the same
// code draws a playing lesson, a jump on the scrub bar, a thumbnail and the pictures the lesson's writer looks at.
import { projector } from './space.mjs';
import { nodesOf, stills, valueAt } from './timeline.mjs';

const NS = 'http://www.w3.org/2000/svg', FIRST = { x: 0, y: 0, s: 1, r: 0, o: 1, v: 1, q: 0 }, OVERLAP = 5;
let edges = 0;
const el = (name, attrs = {}) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v); return e; };
const clamp = (x) => Math.max(0, Math.min(1, x)), ease = (x) => x * x * (3 - 2 * x), r1 = (x) => Math.round(x * 10) / 10;

const middle = (pts) => pts.reduce((s, p) => s.map((v, i) => v + p[i] / pts.length), [0, 0, 0]);
const poly = (pts, closed) => `M${pts.map((p) => `${r1(p[0])} ${r1(p[1])}`).join('L')}${closed ? 'Z' : ''}`;

/** An arrow along these points as far as `v` of its way: its shaft and its head. */
function arrowPaths(pts, width, v, both) {
  const len = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])), total = len.reduce((a, b) => a + b, 0), way = total * v, head = Math.min(width * 4.2, total * 0.45);
  const at = (d) => { let k = 0; while (k < len.length - 1 && d > len[k]) d -= len[k++]; const q = len[k] ? Math.min(1, d / len[k]) : 0; return [0, 1].map((i) => pts[k][i] + (pts[k + 1][i] - pts[k][i]) * q); };
  const tip = at(way), neck = at(Math.max(0, way - head)), shaft = [at(both ? Math.min(head, way) : 0)];
  let d = 0; pts.slice(1, -1).forEach((p, i) => { d += len[i]; if (d < way - head * 0.8 && d > (both ? head : 0)) shaft.push(p); });
  const cone = (a, b) => { const dx = a[0] - b[0], dy = a[1] - b[1], n = Math.hypot(dx, dy) || 1, w = head * 0.42; return poly([a, [b[0] - (dy / n) * w, b[1] + (dx / n) * w], [b[0] + (dy / n) * w, b[1] - (dx / n) * w]], true); };
  return [poly([...shaft, at(Math.max(0, way - head * 0.8))]), cone(tip, neck) + (both && way > head * 2 ? cone(at(0), at(head)) : '')];
}

/** One node on the page. Nodes hold nodes: a formula its symbols, a matrix its entries, axes the graphs drawn in them. */
class View {
  constructor(n, stage, space = null) {
    Object.assign(this, { n, stage, tracks: Object.entries(n.tr || {}), was: {}, last: null });
    const flat = n.t === 'g' || n.t === 's';
    this.space = n.t === 's' ? this : space;
    this.kids = (n.k || []).map((k) => new View(k, stage, this.space));
    this.guests = (n.g || []).map((k) => new View(k, stage, this.space));
    this.still = !this.tracks.length && n.t !== 's' && [...this.kids, ...this.guests].every((k) => k.still);
    if (n.t === 't') { this.el = el('text', { x: n.x, y: n.y, 'font-size': n.z, 'font-family': n.f, 'font-weight': n.w, 'font-style': n.i ? 'italic' : null }); this.el.textContent = n.s; if (n.dec != null) this.el.setAttribute('text-anchor', 'middle'); }
    else if (n.t === 'a') {
      this.el = el('g');
      this.shaft = el('path', { fill: 'none', 'pointer-events': 'stroke', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      this.head = el('path', { 'stroke-width': 1.5, 'stroke-linejoin': 'round' });
      this.el.append(this.shaft, this.head);
    }
    else if (!flat) {
      this.el = el('path', n.solid ? { transform: n.m ? `matrix(${n.m})` : null } : { 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-dasharray': n.dash ? '14 12' : null, 'pointer-events': n.p.f ? null : 'stroke' });
      if (n.d) this.el.setAttribute('d', n.d);
      if (n.clip) {
        const id = `clip-${n.id}`, c = el('clipPath', { id }), [x, y, width, height] = n.clip;
        c.append(el('rect', { x, y, width, height }));
        this.shape = this.el; this.el = el('g', { 'clip-path': `url(#${id})` }); this.el.append(c, this.shape);
      }
    } else {
      this.el = el('g');
      this.body = this.guests.length ? el('g') : this.el;
      this.kids.forEach((k) => this.body.append(k.el));
      if (this.guests.length) { const back = this.guests.filter((g) => g.n.deep < 0); this.el.append(...this.within(back), this.body, ...this.within(this.guests.filter((g) => !back.includes(g)))); }
    }
    this.el.dataset.id = n.id;
    if (n.quiet) this.el.dataset.quiet = '';
    stage.views.set(n.id, this);
  }
  /** The pages of what is drawn in this one, with a frame around the lines of a graph that end at its edge. */
  within(guests) {
    if (!this.n.frame) return guests.map((g) => g.el);
    const [width, height] = this.n.frame, id = `edge-${++edges}`, clip = el('clipPath', { id }), out = [clip];
    clip.append(el('rect', { x: -4, y: -4, width: width + 8, height: height + 8 }));
    for (const g of guests) {
      if (!g.n.cut) out.push(g.el);
      else { if (!out.at(-1).dataset.edge) out.push(el('g', { 'clip-path': `url(#${id})`, 'data-edge': `${width} ${height}` })); out.at(-1).append(g.el); }
    }
    return out;
  }
  attr(key, value, on = this.el) { const k = on === this.el ? key : `${key}~${on === this.head ? 'h' : 's'}`; if (this.was[k] !== value) { this.was[k] = value; if (value == null) on.removeAttribute(key); else on.setAttribute(key, value); } }
  /** `share`: how far what it belongs to has been brought out (1: whole), and `way` how (0 written or drawn, 1 faded, 2 popped). */
  draw(t, share = 1, way = 0) {
    const eye = this.space !== this ? this.space?.see : null;
    if (this.still && share === this.share && way === this.way && eye === this.eye) return;
    Object.assign(this, { share, way, eye });
    const { n } = this, p = { ...FIRST, ...n.p };
    for (const [prop, keys] of this.tracks) p[prop] = valueAt(p[prop] ?? n[prop], keys, t);
    if (p.v < 1) way = p.q;
    const out = clamp(share * p.v), see = this.space?.see;
    let { x, y, s } = p;
    if (way === 2) s *= 0.7 + 0.3 * ease(out);
    if (n.pin && see) { const at = see(p.pin || n.pin); x += at[0]; y += at[1]; }
    const [cx, cy] = n.c || (s !== 1 ? this.centre() : [0, 0]);
    this.attr('transform', x || y || s !== 1 || p.r ? `translate(${r1(x + cx)} ${r1(y + cy)})${p.r ? ` rotate(${r1(p.r)})` : ''}${s !== 1 ? ` scale(${Math.round(s * 1000) / 1000})` : ''}${cx || cy ? ` translate(${r1(-cx)} ${r1(-cy)})` : ''}` : null);
    if (this.body) {
      const fade = way ? ease(out) : 1, one = this.body === this.el;
      this.attr('opacity', one ? num(p.o * fade) : num(p.o));
      if (!one) { const o = num(fade); if (this.bodyO !== o) { this.bodyO = o; if (o == null) this.body.removeAttribute('opacity'); else this.body.setAttribute('opacity', o); } }
      this.attr('visibility', out || this.guests.length ? null : 'hidden');
      if (n.t === 's') this.look(p);
      const m = this.kids.length - 1 + OVERLAP;
      this.kids.forEach((k, i) => k.draw(t, way || out === 1 ? (out ? 1 : 0) : clamp((out * m - i) / OVERLAP), way ? 1 : 0));
      this.guests.forEach((g) => g.draw(t));
      if (this.sorting) this.sort();
      return;
    }
    if (n.t === 't') {
      if (n.dec != null) { const s = p.n.toFixed(n.dec), said = Number(s) === 0 ? (0).toFixed(n.dec) : s.replace('-', '−'); if (this.text !== said) this.el.textContent = this.text = said; }
      this.attr('fill', p.c); this.attr('opacity', num(ease(out) * p.o)); return;
    }
    const pts = (p.q3 || n.q3) && see ? (p.q3 || n.q3).map(see) : null;
    if (n.t === 'a') {
      const drawn = way ? 1 : ease(out), [shaft, head] = arrowPaths(pts || p.pts || n.pts, p.w, Math.max(0.001, drawn), n.both);
      this.attr('d', shaft, this.shaft); this.attr('stroke', p.c, this.shaft); this.attr('stroke-width', r1(p.w), this.shaft);
      if (n.dash) this.attr('stroke-dasharray', `${r1(p.w * 1.6)} ${r1(p.w * 2.2)}`, this.shaft);
      this.attr('d', head, this.head); this.attr('fill', p.c, this.head); this.attr('stroke', p.c, this.head);
      this.attr('opacity', num(p.o * (way ? ease(out) : clamp(out * 12))));
      return;
    }
    const d = pts ? poly(pts, n.closed) : p.d || n.d;
    if (this.path !== d) { this.path = d; (this.shape || this.el).setAttribute('d', d); }
    if (n.solid) { this.attr('fill', p.c); this.attr('opacity', num(ease(out) * p.o)); return; }
    const draws = !way && !n.dash && p.c && out < 1;
    this.attr('stroke', p.c ?? 'none'); this.attr('stroke-width', p.c ? r1(p.w) : null); this.attr('fill', p.f ? (n.ball ? this.stage.ball(p.f) : p.f) : 'none');
    if (!n.dash) { this.attr('pathLength', draws ? 1 : null); this.attr('stroke-dasharray', draws ? '1 1' : null); this.attr('stroke-dashoffset', draws ? 1 - ease(out) : null); }
    this.attr('fill-opacity', draws ? num(clamp((out - 0.4) / 0.6)) : null);
    this.attr('opacity', num(p.o * (draws ? clamp(out * 20) : ease(out))));
  }
  centre() { if (!this.mid) { try { const b = this.el.getBBox(); this.mid = [b.x + b.width / 2, b.y + b.height / 2]; } catch { this.mid = [0, 0]; } } return this.mid; }
  // ── Space: a camera that can turn, by itself or under a finger ──
  look(p) {
    const az = p.az + (this.spin?.[0] || 0), up = Math.max(-89, Math.min(89, p.el + (this.spin?.[1] || 0))), key = `${r1(az)} ${r1(up)}`;
    if (key === this.view) return;
    this.see = projector({ az, el: up, at: this.n.at, unit: this.n.unit }); this.view = key; this.sorting = true;
  }
  sort() {
    this.sorting = false;
    const far = (g) => (g.n.front ? 1e6 : this.see.depth(g.n.pin || middle(g.n.q3 || [[0, 0, 0]]))), order = [...this.guests].sort((a, b) => far(a) - far(b));
    if (order.some((g, i) => g !== this.order?.[i])) { this.order = order; this.el.append(...order.map((g) => g.el)); }
  }
}
const num = (o) => (o >= 0.999 ? null : Math.round(o * 1000) / 1000);

/** Loads the faces a lesson is written in, so nothing on it is first seen in another one. */
export const loadFaces = (lesson) => Promise.all([...new Set(lesson.things.flatMap(nodesOf).filter((n) => n.t === 't').map((n) => `${n.i ? 'italic ' : ''}${n.w || 400} 1em ${n.f}`))].map((f) => document.fonts.load(f))).catch(() => {});

/** Draws a lesson into `svg`: show(t) puts any moment on it. Only what is there at that moment is in the page. */
export function stageOf(svg, lesson) {
  const defs = el('defs'), stage = { views: new Map(), on: new Map(), ball(c) {
    const id = `ball-${c.slice(1)}`;
    if (!defs.querySelector(`#${id}`)) {
      const g = el('radialGradient', { id, cx: 0.36, cy: 0.32, r: 0.75 });
      g.append(...[[0, '#ffffff', 0.8], [0.4, c, 1], [1, c, 0.6]].map(([offset, k, o]) => el('stop', { offset, 'stop-color': k, 'stop-opacity': o })));
      defs.append(g);
    }
    return `url(#${id})`;
  } };
  svg.setAttribute('viewBox', '0 0 1920 1080'); svg.setAttribute('text-rendering', 'geometricPrecision');
  svg.replaceChildren(defs);
  // Between two moves every moment looks the same, so one drawing serves the whole stretch, from whichever side it is reached.
  const rests = stills(lesson, 0);
  let now = -1, rest = null; // `rest`: the stretch the drawn picture stands for, if it is in one
  const show = (t) => {
    now = t;
    if (rest && t >= rest.from && t < rest.to) return;
    rest = rests.find((r) => t >= r.from && t < r.to);
    lesson.things.forEach((x, i) => {
      const there = t >= x.b && t < x.e, v = stage.on.get(i);
      if (!there) { if (v) { v.el.remove(); stage.on.delete(i); } return; }
      if (v) { v.draw(t); return; }
      const made = new View(x, stage), after = [...stage.on.keys()].filter((k) => k > i).sort((a, b) => a - b)[0];
      stage.on.set(i, made); svg.insertBefore(made.el, after === undefined ? null : stage.on.get(after).el); made.draw(t);
    });
  };
  return {
    show, svg, get t() { return now; },
    /** The things on the stage now: [{ thing, el }], back to front. */
    things: () => [...stage.on].sort((a, b) => a[0] - b[0]).map(([i, v]) => ({ thing: lesson.things[i], el: v.el })),
    el: (id) => { const v = stage.views.get(id); return v?.el.isConnected ? v.el : null; },
    /** Turns the space under this element (degrees), as a finger drags it. False when there is none. */
    turn(target, daz, dup) {
      const id = target?.closest?.('[data-id]')?.dataset.id; let v = id && stage.views.get(id); v = v?.space;
      if (!v) return false;
      v.spin = [(v.spin?.[0] || 0) + daz, Math.max(-80, Math.min(80, (v.spin?.[1] || 0) + dup))];
      rest = null; show(now); return true;
    },
    unturn() { for (const v of stage.views.values()) if (v.spin) v.spin = null; rest = null; if (now >= 0) show(now); },
  };
}

/** The lesson with its voice: play, pause, seek, speed. `onState` gets { t, dur, playing, rate, said, part, ended } as it changes. */
export function createPlayer({ svg, lesson, src, onState = () => {} }) {
  const stage = stageOf(svg, lesson), audio = new Audio();
  let playing = false, rate = 1, t = 0, stamp = 0, frame = 0, gone = false, wanted = null;
  Object.assign(audio, { preload: 'auto', src });
  const lineAt = (list, at) => list.find((x) => at >= x[0] && at < x[1])?.[2] || '';
  const partAt = (at) => Math.max(0, lesson.parts.findLastIndex((p) => at >= p.t - 0.01));
  const state = () => ({ t, dur: lesson.dur, playing, rate, said: lineAt(lesson.subs, t), part: partAt(t), ended: t >= lesson.dur - 0.1, waiting: playing && audio.readyState < 3 });
  const tell = () => { if (!gone) onState(state()); };
  const draw = () => stage.show(t);
  const tick = (at) => {
    if (gone || !playing) return;
    // A phone's audio clock moves in steps: time runs on between them and is drawn towards it, so motion stays smooth.
    const dt = Math.min(0.1, (at - stamp) / 1000) * (audio.paused || audio.readyState < 3 ? 0 : rate), drift = audio.currentTime - (t + dt);
    stamp = at; t = Math.abs(drift) > 0.2 ? audio.currentTime : t + dt + drift * 0.08;
    if (audio.ended || t >= lesson.dur) { t = lesson.dur; playing = false; audio.pause(); }
    draw(); tell();
    frame = requestAnimationFrame(tick);
  };
  const seekAudio = (to) => { wanted = to; if (audio.readyState >= 1) { audio.currentTime = to; wanted = null; } };
  audio.addEventListener('loadedmetadata', () => { if (wanted != null) seekAudio(wanted); });
  audio.addEventListener('pause', () => { if (playing && !audio.ended) { playing = false; tell(); } }); // the system took the sound away
  const player = {
    stage, state,
    play() {
      if (playing) return;
      if (t >= lesson.dur - 0.1) player.seek(0);
      playing = true; stage.unturn(); audio.playbackRate = rate;
      audio.play().catch(() => { playing = false; tell(); });
      stamp = performance.now(); cancelAnimationFrame(frame); frame = requestAnimationFrame(tick); tell();
    },
    pause() { if (!playing) return; playing = false; audio.pause(); tell(); },
    toggle: () => (playing ? player.pause() : player.play()),
    seek(to) { t = Math.max(0, Math.min(lesson.dur, to)); seekAudio(t); draw(); tell(); },
    setRate(r) { rate = r; audio.playbackRate = r; tell(); },
    destroy() { gone = true; playing = false; cancelAnimationFrame(frame); audio.pause(); audio.removeAttribute('src'); audio.load(); },
  };
  draw();
  return player;
}
