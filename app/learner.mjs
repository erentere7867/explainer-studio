// What a student knows, from what they did. Everything is in the event log; a student's standing is worked out from it,
// so a better rule here re-reads the past. Two things are kept apart: whether an idea was ever understood (`know`, moved
// only by evidence) and whether it is still in reach (`recall`, which fades). Not studying never makes a weak idea better.
import { safeJsonParse } from '../engine/shared/text.mjs';
import { clip, openSqlite } from './sqlite.mjs';

export const DAY = 864e5;
const HELD = 5e5; // events kept in memory over all students, about 120 MB
const START = 0.2, WATCHED = 0.35, MET = 0.5, SLIP = 0.1, LEARN = 0.1, ACTIVE = new Set(['watched', 'answer', 'work']);

/** One event on an idea: met (on: their class has covered it; nobody has checked what stuck), watched a lesson, answer (o: 0..1, mc), work (checked handwriting), stuck, says (o: knows or not),
 *  level (zero, basics or solid: asked before a lesson until every topic had one lesson; still in the log). */
export function step(s0, e) {
  const s = s0 || { know: START, stability: 0, last: 0, tries: 0, right: 0, watched: 0, stuck: 0, slips: [], seen: 0 };
  const n = { ...s, seen: e.at };
  if (e.kind === 'watched') return { ...n, watched: s.watched + 1, know: Math.max(s.know, WATCHED), lacks: false, last: s.last || e.at, stability: s.stability || 1 };
  if (e.kind === 'met') return { ...n, met: Boolean(e.on), know: e.on ? Math.max(s.know, MET) : s.watched || s.tries ? s.know : START, lacks: false };
  if (e.kind === 'stuck') return { ...n, stuck: s.stuck + 1, know: s.know * 0.85 };
  if (e.kind === 'level') return { ...n, level: e.level, know: e.level === 'solid' ? Math.max(s.know, 0.7) : e.level === 'zero' ? Math.min(s.know, 0.1) : s.know, lacks: e.level === 'zero' };
  if (e.kind === 'says') return { ...n, know: e.o ? Math.max(s.know, 0.7) : Math.min(s.know, 0.1), lacks: !e.o };
  if (e.kind !== 'answer' && e.kind !== 'work') return n;
  const o = Math.min(1, Math.max(0, Number(e.o) || 0)), guess = e.mc ? 0.25 : 0.05, k = s.know, passed = o >= 0.6;
  const right = (k * (1 - SLIP)) / (k * (1 - SLIP) + (1 - k) * guess), wrong = (k * SLIP) / (k * SLIP + (1 - k) * (1 - guess));
  const after = o * right + (1 - o) * wrong;
  return { ...n, know: after + (1 - after) * LEARN, tries: s.tries + 1, right: s.right + (passed ? 1 : 0), last: e.at, lacks: false,
    // Each success after a gap makes the memory last longer; more, the closer it was to being lost.
    stability: passed ? Math.min(180, s.stability ? s.stability * (1.3 + 2.5 * (1 - recall(s, e.at))) + 1 : 2) : Math.max(0.5, s.stability * 0.3),
    slips: e.says ? [{ says: e.says, at: e.at }, ...s.slips].slice(0, 8) : s.slips };
}
export const recall = (s, t) => (s?.last && s.stability ? 1 / (1 + Math.max(0, t - s.last) / (9 * s.stability * DAY)) : 1);
export const mastery = (s, t) => (s ? s.know * recall(s, t) : START);
export const dueAt = (s) => (s?.last && (s.tries || s.watched) ? s.last + s.stability * DAY : null);
export function statusOf(s, t) {
  if (!s || (!s.tries && !s.watched && !s.lacks && !s.met)) return 'new';
  if (s.know >= 0.85 && s.right >= 2) return recall(s, t) < 0.8 ? 'fading' : 'secure';
  return s.lacks || (s.tries && s.know < 0.4) ? 'weak' : 'learning';
}

export const dayOf = (tz = 0, at = Date.now()) => new Date(at - (Number(tz) || 0) * 60e3).toISOString().slice(0, 10);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export function openLearner(dbArg) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec(`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, user TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, job TEXT, part TEXT, idea TEXT, data TEXT, ref TEXT);
    CREATE INDEX IF NOT EXISTS events_user ON events (user, at);
    DROP INDEX IF EXISTS events_stuck;
    CREATE UNIQUE INDEX IF NOT EXISTS events_once ON events (user, kind, ref) WHERE ref IS NOT NULL;`);
  const st = {
    add: q('INSERT INTO events (user, kind, at, job, part, idea, data, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING kind, at, job, part, idea, data, ref'),
    all: q('SELECT kind, at, job, part, idea, data, ref FROM events WHERE user = ? ORDER BY at, id'),
  };
  const cache = new Map(); // user → { events, states }, the one read last at the end
  let held = 0; // events in it
  const drop = (user) => { held -= cache.get(user).events.length; cache.delete(user); };
  const put = (c, { data, ...row }) => {
    const e = { ...safeJsonParse(data, {}), ...row };
    c.events.push(e); held++;
    if (e.idea) c.states.set(e.idea, step(c.states.get(e.idea), e));
  };
  const read = (user) => {
    let c = cache.get(user);
    cache.delete(user);
    if (!c) { c = { events: [], states: new Map() }; for (const row of st.all.iterate(user)) put(c, row); }
    cache.set(user, c);
    for (const other of cache.keys()) { if (other === user || (held <= HELD && cache.size <= 500)) break; drop(other); }
    return c;
  };
  return {
    /** Records what happened to these ideas (the first is the one it was about). Returns the first's before and after, or null when `ref` was already counted. */
    record(user, { kind, ideas = [], at = Date.now(), job = null, part = null, ref = null, ...data }) {
      const list = [...new Set(ideas.filter(Boolean))], log = read(user), before = log.states.get(list[0]);
      const added = tx(() => (list.length ? list : [null]).map((idea, i) => st.add.get(user, kind, at, job, part, idea, Object.keys(data).length ? JSON.stringify(data) : null, ref && (i ? `${ref}#${i}` : ref))));
      // Only an event dated before the last one needs the log read again: the order counts.
      if (at < log.events.at(-1)?.at) drop(user); else for (const row of added) if (row) put(log, row);
      if (!added[0]) return null;
      const after = read(user).states.get(list[0]);
      return list[0] ? { idea: list[0], before: mastery(before, at), after: mastery(after, at), status: statusOf(after, at) } : null;
    },
    states: (user) => read(user).states,
    events: (user) => read(user).events,
    /** The days with something learned. */
    daysOf(user, tz = 0) {
      const off = (Number(tz) || 0) * 60e3, days = new Set(); // as numbers first: writing a date is slow, and there are far fewer days than events
      for (const e of read(user).events) if (ACTIVE.has(e.kind)) days.add(Math.floor((e.at - off) / DAY));
      return new Set([...days].map((d) => dayOf(0, d * DAY)));
    },
    /** Days in a row with something learned, today or yesterday included. */
    streak(user, tz = 0, now = Date.now()) {
      const days = this.daysOf(user, tz);
      let day = dayOf(tz, now), n = 0;
      if (!days.has(day)) day = addDays(day, -1);
      for (; days.has(day); day = addDays(day, -1)) n++;
      return n;
    },
    /** The slips a student keeps making, in their own words ("forgot the 4π"), newest first, until answered right twice since. */
    slips(user, max = 5) {
      const { events } = read(user), out = new Map(), right = new Map(); // idea → right answers since
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i], since = right.get(e.idea) || 0, key = `${e.idea}:${e.says}`;
        if (e.kind === 'answer' && e.o >= 0.6) right.set(e.idea, since + 1);
        if (!e.says) continue;
        if (out.has(key)) out.get(key).count++; else out.set(key, { idea: e.idea, says: e.says, count: 1, at: e.at, over: since >= 2 });
      }
      return [...out.values()].filter((s) => !s.over).slice(0, max).map(({ over, ...s }) => s);
    },
  };
}

// ── What to do next ─────────────────────────────────────────────────────────────────────────────
const NEAR = 14, CHECKED = 6, MINUTES = { mixed: 20, lesson: 10, practice: 5, mock: 20, sheet: 5 };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * The one answer to "what should I do": worked out from what the student knows, what their exams need and the time
 * left, never stored. `courses`: [{ id, name, exam: { date, label }, ideas: [ids in syllabus order] }]. Every course is planned
 * whole, in that order, and beside the others: each has its share of a day, and mixed practice takes what they leave. A day has the student's own `minutes`, never on a weekday in `rest`; without them it has 45, and more
 * close to an exam when there is more to do. Returns the days ahead, each a short list of steps, what does not fit before an
 * exam (`left`), and how ready each course is.
 */
export function nextSteps({ courses = [], states = new Map(), nameOf, lessonOf = () => null, slips = [], today, now = Date.now(), minutes: own = null, rest = [], horizon = 180 }) {
  const perDay = own || 45, weekday = new Date(`${today}T12:00Z`).getUTCDay(), off = (i) => rest.includes((weekday + i) % 7);
  const days = Array.from({ length: horizon }, (_, i) => ({ date: addDays(today, i), minutes: 0, steps: [] })), left = [], ready = {};
  const spent = days.map(() => ({})); // course → its minutes on that day
  /** On the first day with room for it: `most` minutes in all, `share` of them for its course, and one step fits always. */
  const put = (from, to, s, most = perDay, share = Infinity) => {
    for (let i = Math.max(0, from); i <= Math.min(to, days.length - 1); i++) {
      const day = days[i], own = spent[i][s.course] || 0;
      if ((off(i) && most !== Infinity) || (day.steps.length && day.minutes + s.minutes > most) || (own && own + s.minutes > share)) continue;
      day.steps.push(s); day.minutes += s.minutes; spent[i][s.course] = own + s.minutes;
      return i;
    }
    return -1;
  };
  const about = (id) => {
    const s = states.get(id), slip = slips.find((x) => x.idea === id);
    if (slip) return slip.count > 1 ? `${plural(slip.count, 'time')}: ${slip.says}` : `last slip: ${slip.says}`;
    if (s?.tries) return `${s.right} of ${s.tries} right so far`;
    return s?.watched ? 'watched, not practised yet' : s?.lacks ? 'you said this is not clear yet' : s?.met ? 'covered in class' : 'not started';
  };
  // A lesson that is made says how long it is; one to come is taken to be as long as most.
  const lessonFor = (id, course) => { const made = lessonOf(id, course); return { made, takes: { ...MINUTES, ...(made?.dur && { lesson: Math.ceil(made.dur / 60) }) } }; };
  const stepOn = (kind, id, course, takes, made) => ({ kind, course, ideas: [id], minutes: takes[kind], title: `${kind === 'lesson' ? 'Learn' : 'Practise'} ${nameOf(id)}`, why: about(id), ...(kind === 'lesson' && made && { lesson: { id: made.id, status: made.status, goal: made.goal } }) });
  const placed = new Set(), mixes = [], sheets = [], open = courses.filter((c) => !c.exam && c.ideas.length).length, sorted = [...courses].sort((a, b) => (a.exam?.date || '9').localeCompare(b.exam?.date || '9'));

  // An exam within two days has the time to itself: what belongs to other courses waits until it is over.
  const daysTo = (c) => Math.round((Date.parse(c.exam.date) - Date.parse(today)) / DAY), close = courses.filter((c) => c.exam && daysTo(c) >= 0 && daysTo(c) <= 2);
  const free = (id) => (!close.length || close.some((c) => c.ideas.includes(id)) ? 0 : Math.max(...close.map(daysTo)) + 1);
  // What is fading comes first, on the day it is due: a few minutes keeps what took hours.
  const due = [...states].filter(([, s]) => s.tries && s.know >= 0.4).sort((a, b) => mastery(a[1], now) - mastery(b[1], now)).map(([id, s]) => ({ id, day: Math.max(free(id), Math.ceil((dueAt(s) - now) / DAY)) }));
  for (let i = 0; i < horizon; i++) {
    const on = due.filter((x) => x.day === i).map((x) => x.id).slice(0, 5);
    if (on.length) put(i, i + 6, { kind: 'review', ideas: on, minutes: Math.max(3, on.length * 2), title: `Review ${on.length === 1 ? nameOf(on[0]) : plural(on.length, 'idea')}`, why: 'before you forget' });
    if (!i) on.forEach((id) => placed.add(id));
  }

  for (const c of sorted) {
    const until = c.exam ? daysTo(c) : horizon, last = Math.min(Math.max(0, until - 1), horizon - 1), order = c.ideas;
    ready[c.id] = order.length ? Math.round((100 * order.reduce((sum, id) => sum + (states.has(id) ? mastery(states.get(id), now) : 0), 0)) / order.length) : null;
    const mock = c.exam && until >= 3 && order.length >= 3 ? { kind: 'mock', course: c.id, ideas: order, minutes: MINUTES.mock, title: 'Timed mock exam', why: `like the real ${c.exam.label.toLowerCase()}` } : null;
    if (mock && until - 2 < horizon) put(until - 2, last, mock);
    // The day of the exam is for what was already learned, starting from its sheet; the evening before ends with it.
    const seen = (id) => Boolean(states.get(id)?.watched || states.get(id)?.tries || states.get(id)?.met), final = c.exam && until <= 1 && order.some(seen), examDay = final && until <= 0;
    const sheet = () => final && put(0, 0, { kind: 'sheet', course: c.id, ideas: [], minutes: MINUTES.sheet, title: 'Read the cheat sheet', why: 'what the course comes down to' }, Infinity);
    if (examDay) sheet();
    // What they say they do not understand is taught before anything else, also when their class has had it.
    for (const id of order.filter((x) => states.get(x)?.lacks && !placed.has(x))) {
      const { made, takes } = lessonFor(id, c.id);
      let on = 0; // its practice may fit into an earlier day than its lesson, and still comes after it
      for (const kind of ['lesson', 'practice']) if ((on = put(on, last, stepOn(kind, id, c.id, takes, made))) < 0) { left.push({ idea: id, course: c.id }); break; }
      placed.add(id);
    }
    // What their class has covered is not taught again before it is known what stuck: a few questions on all of it come first.
    const unchecked = order.filter((id) => { const s = states.get(id); return s?.met && !s.tries && !s.watched && !placed.has(id); });
    for (let i = 0; i < unchecked.length; i += CHECKED) {
      const ids = unchecked.slice(i, i + CHECKED);
      put(0, last, { kind: 'practice', check: true, course: c.id, ideas: ids, minutes: Math.max(MINUTES.practice, 2 * ids.length), title: 'Check what you know', why: `what your class has covered: ${ids.map(nameOf).join(', ')}` });
      ids.forEach((id) => placed.add(id));
    }
    const work = order.filter((id) => !placed.has(id) && !['secure'].includes(statusOf(states.get(id), now))).map((id, pos) => {
      const s = states.get(id), taught = seen(id), k = mastery(s, now), steps = [];
      if (!taught || (s.tries >= (s.met && !s.watched ? 1 : 2) && k < 0.25 && s.watched < 2)) steps.push({ kind: 'lesson', gain: 0.45 * (1 - k) });
      steps.push({ kind: 'practice', gain: 0.35 * (1 - k) });
      const { made, takes } = lessonFor(id, c.id), minutes = steps.reduce((n, x) => n + takes[x.kind], 0);
      return { id, pos, steps, made, takes, minutes, worth: steps.reduce((n, x) => n + x.gain, 0) / minutes };
    });
    // More to do than time: what earns the most in the time left stays, in teaching order; the rest is named, not crammed.
    const most = own || !c.exam || until > 7 ? perDay : until > 2 ? 90 : 150, usable = days.slice(0, last + 1).filter((_, i) => !off(i)).length, soon = Math.min(last, NEAR - 1);
    let room = usable * most - days.slice(0, last + 1).reduce((n, d) => n + d.minutes, 0);
    const kept = new Set();
    for (const w of c.exam ? [...work].sort((a, b) => b.worth - a.worth || a.pos - b.pos) : work) if (w.minutes <= room && (!examDay || seen(w.id))) { kept.add(w); room -= w.minutes; }
    // Time to spare is spread over the days instead of spent on the first one.
    // A student who gave a time meets everything in the first half of it, and mixed practice fills the rest of each day. Without an
    // exam to spread it towards, two weeks set the pace, and what is left of the course goes on after them.
    const towards = c.exam ? usable : days.slice(0, NEAR).filter((_, i) => !off(i)).length, span = own ? Math.ceil(towards / 2) : towards;
    const pace = Math.min(c.exam ? most : most / open, Math.max(20, Math.ceil([...kept].reduce((n, w) => n + w.minutes, 0) / Math.max(1, span))));
    const met = new Map(order.filter(seen).map((id) => [id, -1]));
    let from = 0;
    for (const w of work) {
      if (!kept.has(w)) { left.push({ idea: w.id, course: c.id }); continue; }
      for (const x of w.steps) {
        const step = stepOn(x.kind, w.id, c.id, w.takes, w.made);
        const paced = put(from, last, step, most, pace), at = paced < 0 ? put(from, last, step, most) : paced;
        if (at < 0) { left.push({ idea: w.id, course: c.id }); break; }
        if (x.kind === 'lesson') { from = Math.max(from, at); met.set(w.id, at); }
      }
      placed.add(w.id);
    }
    if (own && !examDay) mixes.push({ course: c.id, until: c.exam ? last : soon, met, turn: 0 });
    if (!examDay) sheets.push(sheet);
  }
  // What the courses leave of a day is mixed practice, a course in turn.
  for (let i = 0; i < horizon; i++) for (let n = 0; n < 3; n++) for (const x of mixes) {
    const known = i > x.until ? [] : [...x.met].filter(([, at]) => at <= i).map(([id]) => id), ids = known.map((_, k) => known[(x.turn + k) % known.length]).slice(0, 4);
    if (known.length < 2 * (n + 1) || days[i].minutes + MINUTES.mixed > own || put(i, i, { kind: 'practice', course: x.course, ideas: ids, minutes: MINUTES.mixed, title: 'Mixed practice', why: ids.map(nameOf).join(', ') }) < 0) continue;
    x.turn += ids.length;
  }
  for (const sheet of sheets) sheet();
  // Nothing planned for a course: what is weakest anywhere still deserves a few minutes.
  if (!days[0].steps.length) for (const [id] of [...states].filter(([id, s]) => !placed.has(id) && ['weak', 'learning', 'fading'].includes(statusOf(s, now))).sort((a, b) => mastery(a[1], now) - mastery(b[1], now)).slice(0, 3)) {
    put(0, 0, { kind: 'practice', ideas: [id], minutes: MINUTES.practice, title: `Practise ${nameOf(id)}`, why: about(id) });
  }
  return { days: days.filter((d, i) => !i || d.steps.length), left, ready };
}

/** A student in a few plain lines, for the agent and for the writer of practice: only what is known, worst first. */
export function standing({ states, slips, nameOf, now = Date.now() }) {
  const by = { weak: [], learning: [], fading: [], secure: [] };
  for (const [id, s] of [...states].sort((a, b) => mastery(a[1], now) - mastery(b[1], now))) by[statusOf(s, now)]?.push(nameOf(id));
  const line = (k, label, n) => (by[k].length ? `${label}: ${by[k].slice(0, n).join(', ')}${by[k].length > n ? ` and ${by[k].length - n} more` : ''}.` : '');
  return [line('weak', 'Weak', 6), line('learning', 'Learning', 5), line('fading', 'Fading', 4), line('secure', 'Secure', 8),
    slips.length ? `Slips they make: ${slips.slice(0, 3).map((s) => `${clip(s.says, 80, true)} (${nameOf(s.idea)}${s.count > 1 ? `, ${s.count} times` : ''})`).join('; ')}.` : ''].filter(Boolean).join(' ');
}
