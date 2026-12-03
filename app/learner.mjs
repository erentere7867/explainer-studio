// The learner model: what one student can do with each idea, from what they did, so the tutor, the lesson writer and
// the daily review can build on it. One SQLite file (node:sqlite, DATA/learner.sqlite), its schema made on open:
//   events    every signal as it happened (kind, time, lesson, concepts, details): the history behind the numbers. A
//             signal that can arrive twice (a lesson finished, a question answered) carries a ref and counts once.
//   concepts  per student and concept: the evidence, attempts, struggles, the last diagnosed mistake, the review gap
//             and the due date
//   sources   the lessons that taught each concept (a review question is written from that lesson's own plan)
//   rounds    review questions: written ahead per lesson (ready, then used), and the rounds served from them
//
// The model, as a teacher would put it: every signal is a piece of evidence that the student can (1) or cannot (0) use
// an idea, and each kind of signal has a set weight. An answer marked against a value computed by code counts fully;
// the tutor's ticks and crosses on their written work almost as much; "I didn't understand here" or asking for a board
// again more slowly less; finishing a lesson a little. Mastery is the weighted share of successes, started cautiously
// (as if one answer had been half right), with older evidence counting less: half after two weeks plus twice the
// current review gap, so what has been practised fades more slowly. Reviews are spaced: a lesson's ideas come back the
// next day; a right answer after a real gap stretches the gap 1.5 to 3 times (more when mastery is high, at most 60
// days), a wrong one cuts it to a quarter (at least a day), and a struggle in a lesson brings the idea back within a day.
import { DatabaseSync } from 'node:sqlite';
import { spokenText } from '../engine/plan/validate.mjs';

export const DAY = 86400e3;
/** The cautious start: one imagined answer, half right. */
const PRIOR = { p: 0.5, w: 1 };
/** An outcome at least this good counts as a success (a right answer at the second try is 0.6). */
const PASS = 0.6;
const MAX_GAP = 60;

/**
 * What each signal says (o: 1 can use the idea, 0 cannot) and how much it counts (w). Graded signals (answers marked
 * against computed values, written work the tutor checked) carry their own o and move the review schedule; struggles
 * bring the next review forward; a lesson's ideas are first scheduled when it is finished.
 */
export const SIGNALS = {
  seen: { w: 0 }, // a lesson was opened: the idea has been met, nothing more is known
  finished: { o: 0.7, w: 0.3 }, // watched to the end
  circle: { o: 0.3, w: 0.2 }, // asked about something on the board
  lost: { o: 0, w: 0.4, struggle: true }, // "I didn't understand here"
  slower: { o: 0, w: 0.4, struggle: true }, // this board again, more slowly
  detour: { o: 0.2, w: 0.3, struggle: true }, // this board another way
  check: { w: 0.8, graded: true }, // check my work: o = ticks / (ticks + crosses)
  quiz: { w: 1, graded: true }, // a practice answer: o = 1 right, 0.6 right at the second try, 0 wrong
  review: { w: 1, graded: true }, // the same, in the daily review
};
/** Kinds that show the student was learning that day (the streak). */
const ACTIVE = ['finished', 'check', 'quiz', 'review'];

// ── the maths (pure, so it can be tested and explained) ───────────────────────────────────────────────────────
/** Days after which a concept's evidence counts half: two weeks, plus twice its review gap. */
export const halfLife = (st) => 14 + 2 * (st.gap || 0);
/** The evidence { s: successes, w: weight } as it counts at time t. */
export function evidenceAt(st, t) {
  const f = st.at ? 0.5 ** (Math.max(0, t - st.at) / DAY / halfLife(st)) : 1;
  return { s: (st.s || 0) * f, w: (st.w || 0) * f };
}
/** Mastery at time t, 0–1: the weighted share of successes, the prior included. */
export function mastery(st, t) {
  const e = evidenceAt(st, t);
  return (e.s + PRIOR.p * PRIOR.w) / (e.w + PRIOR.w);
}
/** How sure the estimate is, 0–1: 0.4 after one full answer, 0.77 after five. */
export const confidence = (st, t) => { const { w } = evidenceAt(st, t); return w / (w + 1.5); };

/** secure (mastery 0.75 or more, on at least one full answer's evidence) | learning | shaky (under 0.5) | new (met, but
 * nothing known yet). */
export function statusOf(st, t) {
  const { w } = evidenceAt(st, t), p = mastery(st, t);
  if (w < 0.25) return 'new';
  if (p >= 0.75 && w >= 1) return 'secure';
  return p < 0.5 ? 'shaky' : 'learning';
}

/** The review schedule after a signal (st already holds its evidence): the fields that change. */
export function schedule(st, kind, o, t) {
  const sig = SIGNALS[kind], gap = st.gap || 0;
  if (sig.graded) {
    if (o < PASS) { const next = Math.max(1, gap * 0.25); return { gap: next, sched: t, due: Math.round(t + next * DAY), lapses: (st.lapses || 0) + 1 }; }
    // Right again soon after proves little: the gap grows only once half of it has passed.
    if (gap && t - st.sched < (gap * DAY) / 2) return {};
    const next = Math.min(MAX_GAP, Math.max(1, gap) * (1.5 + 1.5 * mastery(st, t)));
    return { gap: next, sched: t, due: Math.round(t + next * DAY) };
  }
  if (sig.struggle) return { gap: Math.min(gap || 1, 1), sched: st.sched || t, due: Math.min(st.due || Infinity, t + DAY) };
  if (kind === 'finished' && !st.due) return { gap: 1, sched: t, due: t + DAY };
  return {};
}

/** A concept's state after one signal: { kind, o (graded signals), mistake (a diagnosed one) } at time t. */
export function applySignal(st0, { kind, o, mistake }, t) {
  const sig = SIGNALS[kind];
  if (!sig) throw new Error(`unknown signal "${kind}"`);
  const st = { ...st0, met: st0.met ?? t, seen: t };
  if (!sig.w) return st;
  o = o ?? sig.o;
  if (!Number.isFinite(o)) throw new Error(`a ${kind} signal needs its outcome`);
  o = Math.min(1, Math.max(0, o));
  const e = evidenceAt(st, t);
  Object.assign(st, { s: e.s + sig.w * o, w: e.w + sig.w, at: t });
  if (kind === 'lost') st.lost = (st.lost || 0) + 1;
  if (sig.graded) {
    st.attempts = (st.attempts || 0) + 1;
    if (o >= PASS) st.correct = (st.correct || 0) + 1; else st.wrong = (st.wrong || 0) + 1;
  }
  if (mistake) st.mistake = String(mistake).slice(0, 120);
  return { ...st, ...schedule(st, kind, o, t) };
}

/** Days in a row with learning in them, up to today (a streak lives until the end of the next day). */
export function streakOf(days, today) {
  const set = new Set(days);
  let d = set.has(today) ? today : today - 1, n = 0;
  while (set.has(d)) { n++; d--; }
  return n;
}
/** The day number of a time, in the student's time zone (tz: minutes behind UTC, as Date#getTimezoneOffset). */
export const dayOf = (at, tz = 0) => Math.floor((at - tz * 60e3) / DAY);

// ── concepts ──────────────────────────────────────────────────────────────────────────────────────────────────
// Concept names are compared as written by different models and readers: lower case, one spelling, singular, and a
// few names that mean the same thing merged.
const SYNONYMS = {
  'limiting reactant': 'limiting reagent', 'molecular weight': 'molar mass', 'molar weight': 'molar mass', 'molecular mass': 'molar mass',
  'formula mass': 'molar mass', 'formula weight': 'molar mass', 'oxidation number': 'oxidation state', 'ideal gas equation': 'ideal gas law',
  'pv nrt': 'ideal gas law', 'converting unit': 'unit conversion', 'conversion of unit': 'unit conversion', 'percentage yield': 'percent yield',
  'percent by mass': 'mass percent', 'mass percentage': 'mass percent', 'molar concentration': 'molarity', kc: 'equilibrium constant',
  keq: 'equilibrium constant', 'first law': 'first law of thermodynamics', 'δh': 'enthalpy change', 'δu': 'internal energy change',
  'δg': 'gibbs energy change', 'δs': 'entropy change',
};
const PLURAL = { gases: 'gas', series: 'series', species: 'species' };
const singular = (w) => PLURAL[w] ?? (w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y`
  : /(ss|sh|ch|x|z)es$/.test(w) ? w.slice(0, -2)
    : w.length > 3 && w.endsWith('s') && !/(ss|us|is|ics|as|os)$/.test(w) ? w.slice(0, -1) : w);

/** One canonical name: "Limiting Reactants" and "limiting reagent" are the same concept. */
export function normalizeConcept(name) {
  const words = String(name || '').normalize('NFKC').toLowerCase().replace(/[‐‑–—_]/g, ' ').replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/isation\b/g, 'ization').trim().split(/\s+/).filter(Boolean);
  while (['the', 'a', 'an'].includes(words[0])) words.shift();
  if (!words.length) return '';
  words.push(singular(words.pop()));
  const c = words.join(' ').slice(0, 60);
  return SYNONYMS[c] || c;
}

/** 1–3 concepts from a lesson's topic, when neither the lesson nor the question names its own: "Heat, work and ΔU"
 * -> heat, work, internal energy change. After a colon comes the case, not the idea ("Net ionic equations: carbonates"),
 * and so after "of a", "from" or "in a" ("Titration of a mixture", "Empirical formula from combustion data"). */
export function conceptsFromTopic(topic) {
  const head = String(topic || '').split(/:\s/)[0];
  const parts = head.split(/\s*(?:[,;&/+]|\band\b|\bvs\.?(?=\s)|\bversus\b)\s*/i)
    .map((p) => normalizeConcept(p.replace(/\s+(?:(?:of|in|for) an?|from)\s.*$/i, '')));
  return [...new Set(parts.filter((c) => c.length >= 3 && c.split(' ').length <= 6))].slice(0, 3);
}

/** A lesson's concepts (2–5, normalized): the lesson header's, else the question's (the reader's), else its topic's,
 * else its concept boards' titles. */
export function lessonConcepts({ plan, question } = {}) {
  const named = [plan?.concepts, question?.concepts].find((c) => Array.isArray(c) && c.length);
  let list = named ? named.map(normalizeConcept) : conceptsFromTopic(plan?.topic || question?.topic);
  if (!list.length) list = (plan?.boards || []).filter((b) => b.role === 'concept').map((b) => normalizeConcept(String(b.title).split(/:\s/).pop()));
  return [...new Set(list.filter(Boolean))].slice(0, 5);
}

const STOP = new Set('the and for with from that this what which into onto how why does its are was were has have our your one two of to in on at by is it'.split(' '));
const wordsOf = (s) => normalizeConcept(s).split(' ').map(singular).filter((w) => w.length > 2 && !STOP.has(w));
/** The boards about the whole question (it, its answer, the recap): a signal there is about every concept. */
const WHOLE = new Set(['question', 'answer', 'recap', 'spot', 'your_turn']);
/** Which of a lesson's concepts board `bi` is about: the ones whose words its title and narration use most, or all. */
export function boardConcepts(plan, bi, concepts) {
  const b = plan?.boards?.[bi];
  if (!b || concepts.length < 2 || WHOLE.has(b.role)) return concepts;
  const words = new Set(wordsOf(`${b.title || ''} ${(b.beats || []).map((k) => spokenText(k.say || '')).join(' ')}`));
  const score = concepts.map((c) => { const w = wordsOf(c); return w.length ? w.filter((x) => words.has(x)).length / w.length : 0; });
  const best = Math.max(...score);
  return best >= 0.5 ? concepts.filter((_, i) => score[i] === best) : concepts;
}

// ── the profile the tutor and the lesson writer get ─────────────────────────────────────────────────────────
/** A rough token count (English runs about four characters a token; this errs long). */
export const tokens = (s) => Math.ceil(String(s).length / 3.5);
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** A shaky concept with what happened: "titration (lost twice, quiz: the 25.0 mL is not converted to litres)"; a slip
 * already quoted for another concept (one question tests several) is not quoted again. */
const detail = (x, quoted) => {
  const slip = x.mistake && clip(x.mistake.replace(/\s*\([^)]*\)/g, ''), 70);
  const why = [x.lost && `lost ${times(x.lost)}`, x.wrong && `wrong ${times(x.wrong)}`, slip && !quoted.has(slip) && `quiz: ${slip}`].filter(Boolean);
  if (slip) quoted.add(slip);
  return why.length ? `${x.concept} (${why.join(', ')})` : x.concept;
};
const GROUPS = [['secure', (x) => x.concept], ['shaky', detail], ['learning', (x) => x.concept], ['new', (x) => x.concept]];
function render(items) {
  const quoted = new Set();
  const parts = GROUPS.map(([k, f]) => [k, items.filter((x) => x.status === k).map((x) => f(x, quoted))]).filter(([, l]) => l.length);
  return parts.length ? `STUDENT: ${parts.map(([k, l], i) => `${i ? k[0].toUpperCase() + k.slice(1) : k}: ${l.join(', ')}.`).join(' ')}` : '';
}
/**
 * The profile text (at most `max` tokens): items { concept, status, lost, wrong, mistake } in order of relevance; the
 * least relevant go first when it is too long. "STUDENT: secure: molar mass. Shaky: limiting reagent (lost twice,
 * quiz: the 25.0 mL is not converted to litres). New: equilibrium constant."
 */
export function profileText(items, max = 120) {
  const list = [...items];
  while (list.length && tokens(render(list)) > max) list.pop();
  return render(list);
}

// ── the store ─────────────────────────────────────────────────────────────────────────────────────────────────
const FIELDS = ['s', 'w', 'at', 'met', 'seen', 'attempts', 'correct', 'lost', 'wrong', 'mistake', 'gap', 'sched', 'due', 'lapses'];
const ZERO = { s: 0, w: 0, attempts: 0, correct: 0, lost: 0, wrong: 0, gap: 0, lapses: 0 };

export function openLearner(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, user TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, job TEXT,
      part TEXT, concepts TEXT NOT NULL, data TEXT, ref TEXT);
    CREATE INDEX IF NOT EXISTS events_user ON events (user, at);
    CREATE UNIQUE INDEX IF NOT EXISTS events_once ON events (user, kind, ref) WHERE ref IS NOT NULL;
    CREATE TABLE IF NOT EXISTS concepts (user TEXT NOT NULL, concept TEXT NOT NULL, s REAL NOT NULL DEFAULT 0, w REAL NOT NULL DEFAULT 0,
      at INTEGER, met INTEGER, seen INTEGER, attempts INTEGER NOT NULL DEFAULT 0, correct INTEGER NOT NULL DEFAULT 0,
      lost INTEGER NOT NULL DEFAULT 0, wrong INTEGER NOT NULL DEFAULT 0, mistake TEXT, gap REAL NOT NULL DEFAULT 0, sched INTEGER,
      due INTEGER, lapses INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user, concept));
    CREATE TABLE IF NOT EXISTS sources (user TEXT NOT NULL, concept TEXT NOT NULL, job TEXT NOT NULL, part TEXT NOT NULL,
      at INTEGER NOT NULL, PRIMARY KEY (user, concept, job, part));
    CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY, user TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, lesson TEXT,
      body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS rounds_user ON rounds (user, status, lesson, at);`);
  const q = (sql) => db.prepare(sql);
  const st = {
    event: q('INSERT INTO events (user, kind, at, job, part, concepts, data, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'),
    get: q('SELECT * FROM concepts WHERE user = ? AND concept = ?'),
    all: q('SELECT * FROM concepts WHERE user = ? ORDER BY seen DESC'),
    put: q(`INSERT OR REPLACE INTO concepts (user, concept, ${FIELDS.join(', ')}) VALUES (?, ?, ${FIELDS.map(() => '?').join(', ')})`),
    source: q('INSERT OR REPLACE INTO sources (user, concept, job, part, at) VALUES (?, ?, ?, ?, ?)'),
    sources: q('SELECT job, part, at FROM sources WHERE user = ? AND concept = ? ORDER BY at DESC'),
    had: q('SELECT 1 FROM events WHERE user = ? AND kind = ? AND ref = ?'),
    active: q(`SELECT at FROM events WHERE user = ? AND at >= ? AND kind IN (${ACTIVE.map(() => '?').join(', ')})`),
    saveRound: q('INSERT OR REPLACE INTO rounds (id, user, at, status, lesson, body) VALUES (?, ?, ?, ?, ?, ?)'),
    round: q('SELECT body FROM rounds WHERE user = ? AND id = ?'),
    ready: q(`SELECT body FROM rounds WHERE user = ? AND status = 'ready' AND lesson = ? AND at >= ? ORDER BY at DESC LIMIT 1`),
    recent: q(`SELECT body FROM rounds WHERE user = ? AND status = 'served' ORDER BY at DESC LIMIT ?`),
  };
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const row = (r) => r && { ...r }; // node:sqlite rows have no prototype
  const states = (user) => st.all.all(user).map(row);

  return {
    /**
     * One signal: { kind, at, job, part, concepts, o, data, ref }. Updates each concept and returns, per concept,
     * { concept, before, after (mastery), status, due }; null when a signal with this ref was counted already.
     */
    record(user, { kind, at = Date.now(), job = null, part = null, concepts = [], o, data = null, ref = null }) {
      if (!SIGNALS[kind]) throw new Error(`unknown signal "${kind}"`);
      const list = [...new Set(concepts.map(normalizeConcept).filter(Boolean))];
      return tx(() => {
        if (!st.event.run(user, kind, at, job, part, JSON.stringify(list), data ? JSON.stringify(data) : null, ref).changes) return null;
        return list.map((concept) => {
          const before = row(st.get.get(user, concept));
          const after = applySignal(before || {}, { kind, o, mistake: data?.mistake }, at);
          st.put.run(user, concept, ...FIELDS.map((f) => after[f] ?? ZERO[f] ?? null));
          if (job && part) st.source.run(user, concept, job, part, at);
          return { concept, before: before ? mastery(before, at) : null, after: mastery(after, at), status: statusOf(after, at), due: after.due ?? null };
        });
      });
    },
    had: (user, kind, ref) => !!st.had.get(user, kind, ref),
    state: (user, concept) => row(st.get.get(user, normalizeConcept(concept))) || null,
    states,
    /** The lessons that taught a concept, newest first. */
    sources: (user, concept) => st.sources.all(user, normalizeConcept(concept)).map(row),
    /** Days in a row with learning in them. */
    streak(user, { t = Date.now(), tz = 0 } = {}) {
      return streakOf(st.active.all(user, t - 400 * DAY, ...ACTIVE).map((r) => dayOf(r.at, tz)), dayOf(t, tz));
    },
    /** The profile for a lesson about `concepts` (≤120 tokens): those first, then what is shaky or secure elsewhere. */
    learnerProfile(user, concepts = [], t = Date.now()) {
      const all = new Map(states(user).map((s) => [s.concept, s]));
      const item = (concept) => { const s = all.get(concept); return s ? { ...s, status: statusOf(s, t) } : { concept, status: 'new' }; };
      const here = [...new Set(concepts.map(normalizeConcept).filter(Boolean))];
      const rest = [...all.keys()].filter((c) => !here.includes(c)).map(item).filter((x) => x.status !== 'new');
      const rank = { shaky: 0, secure: 1, learning: 2 };
      return profileText([...here.map(item), ...rest.sort((a, b) => rank[a.status] - rank[b.status])]);
    },
    /** Keeps questions with their answers and mistakes (server side only): a lesson's set written ahead ('ready', then
     * 'used'), or a round served to the student ('served', lesson null). */
    saveRound(user, round, status, lesson = null) { st.saveRound.run(round.id, user, round.at, status, lesson, JSON.stringify(round)); },
    round(user, id) { const r = st.round.get(user, String(id)); return r ? JSON.parse(r.body) : null; },
    /** A lesson's newest set written ahead and not used yet (written since `since`). */
    readyRound(user, lesson, since) { const r = st.ready.get(user, lesson, since); return r ? JSON.parse(r.body) : null; },
    /** Questions served in recent rounds, with their lessons: [{ job, part, text }] (new questions do not repeat them). */
    asked(user, n = 20) { return st.recent.all(user, n).flatMap((r) => JSON.parse(r.body).questions.map(({ job, part, text }) => ({ job, part, text }))); },
    close() { db.close(); },
  };
}
