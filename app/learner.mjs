// Student mastery model, spaced repetition scheduler, mistake radar, readiness score, and concept store.
import { spokenText } from '../engine/plan/validate.mjs';
import { safeJsonParse } from '../engine/shared/text.mjs';
import { clip, openSqlite } from './sqlite.mjs';

export const DAY = 86400e3;
const PRIOR = { p: 0.5, w: 1 }, PASS = 0.6, MAX_GAP = 60;
const SIGNALS = {
  seen: { w: 0 }, finished: { o: 0.7, w: 0.3 }, circle: { o: 0.3, w: 0.2 },
  lost: { o: 0, w: 0.4, struggle: true }, slower: { o: 0, w: 0.4, struggle: true }, detour: { o: 0.2, w: 0.3, struggle: true },
  check: { w: 0.8, graded: true }, quiz: { w: 1, graded: true }, review: { w: 1, graded: true },
};
const ACTIVE = ['finished', 'check', 'quiz', 'review'];

const halfLife = (st) => Math.max(14, 2 * (st.gap || 0));
const evidenceAt = (st, t) => {
  const f = st.at ? 0.5 ** (Math.max(0, t - st.at) / DAY / halfLife(st)) : 1;
  return { s: (st.s || 0) * f, w: (st.w || 0) * f };
};
export const mastery = (st, t) => { const e = evidenceAt(st, t); return (e.s + PRIOR.p * PRIOR.w) / (e.w + PRIOR.w); };
export const confidence = (st, t) => { const { w } = evidenceAt(st, t); return w / (w + 1.5); };
export const statusOf = (st, t) => {
  const { w } = evidenceAt(st, t), p = mastery(st, t);
  return w < 0.25 ? 'new' : p >= 0.75 && w >= 1 ? 'secure' : p < 0.5 ? 'shaky' : 'learning';
};

function schedule(st, kind, o, t) {
  const sig = SIGNALS[kind], gap = st.gap || 0;
  if (sig.graded) {
    if (o < PASS) { const next = Math.max(1, gap * 0.25); return { gap: next, sched: t, due: Math.round(t + next * DAY), lapses: (st.lapses || 0) + 1 }; }
    // Advance overdue or struggle-pulled due dates; only skip rescheduling right after a normal graded pass.
    const dueSoon = st.due != null && st.due <= t + DAY;
    if (gap && st.sched != null && t - st.sched < (gap * DAY) / 2 && !dueSoon) return {};
    const next = Math.min(MAX_GAP, Math.max(1, gap) * (1.5 + 1.5 * mastery(st, t)));
    return { gap: next, sched: t, due: Math.round(t + next * DAY) };
  }
  if (sig.struggle) return { gap: Math.min(gap || 1, 1), sched: st.sched || t, due: Math.min(st.due || Infinity, t + DAY) };
  return kind === 'finished' && !st.due ? { gap: 1, sched: t, due: t + DAY } : {};
}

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
  if (sig.graded) { st.attempts = (st.attempts || 0) + 1; if (o >= PASS) st.correct = (st.correct || 0) + 1; else st.wrong = (st.wrong || 0) + 1; }
  if (mistake) st.mistake = String(mistake).slice(0, 120);
  return { ...st, ...schedule(st, kind, o, t) };
}

export function streakOf(days, today) {
  const set = new Set(days);
  let d = set.has(today) ? today : today - 1, n = 0;
  while (set.has(d)) { n++; d--; }
  return n;
}
const dayOf = (at, tz = 0) => Math.floor((at - tz * 60e3) / DAY);

const SYNONYMS = {
  // Chemistry
  'limiting reactant': 'limiting reagent', 'molecular weight': 'molar mass', 'molar weight': 'molar mass', 'molecular mass': 'molar mass',
  'formula mass': 'molar mass', 'formula weight': 'molar mass', 'oxidation number': 'oxidation state', 'ideal gas equation': 'ideal gas law',
  'pv nrt': 'ideal gas law', 'converting unit': 'unit conversion', 'conversion of unit': 'unit conversion', 'percentage yield': 'percent yield',
  'percent by mass': 'mass percent', 'mass percentage': 'mass percent', 'molar concentration': 'molarity', kc: 'equilibrium constant',
  keq: 'equilibrium constant', 'first law': 'first law of thermodynamics', 'δh': 'enthalpy change', 'δu': 'internal energy change',
  'δg': 'gibbs energy change', 'δs': 'entropy change',
  // Calculus & Linear Algebra
  'u substitution': 'integration by substitution', 'u-substitution': 'integration by substitution', 'product rule of differentiation': 'product rule',
  'chain rule of differentiation': 'chain rule', 'ibp': 'integration by parts', 'eigen value': 'eigenvalue', 'eigen vector': 'eigenvector',
  'dot product': 'scalar product', 'cross product': 'vector product', 'l hopital rule': 'lhopitals rule', "l'hopital's rule": 'lhopitals rule',
  // Physics, Circuits & Statistics
  'newton second law': 'newtons second law', "newton's 2nd law": 'newtons second law', 'f ma': 'newtons second law',
  'conservation of mechanical energy': 'conservation of energy', 'kvl': 'kirchhoffs voltage law', 'kcl': 'kirchhoffs current law',
  'ohms law': 'ohm law', "ohm's law": 'ohm law', 'normal distribution': 'gaussian distribution', 'conditional prob': 'conditional probability',
  'bayes rule': 'bayes theorem', "bayes' theorem": 'bayes theorem',
};
const PLURAL = { gases: 'gas', series: 'series', species: 'species' };
const singular = (w) => PLURAL[w] ?? (w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y`
  : /(ss|sh|ch|x|z)es$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !/(ss|us|is|ics|as|os)$/.test(w) ? w.slice(0, -1) : w);

export function normalizeConcept(name) {
  const words = String(name || '').normalize('NFKC').toLowerCase().replace(/[‐‑–—_]/g, ' ').replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/isation\b/g, 'ization').trim().split(/\s+/).filter(Boolean);
  while (['the', 'a', 'an'].includes(words[0])) words.shift();
  if (!words.length) return '';
  words.push(singular(words.pop()));
  const c = words.join(' ').slice(0, 60);
  return SYNONYMS[c] || c;
}

export function conceptsFromTopic(topic) {
  const parts = String(topic || '').split(/:\s/)[0].split(/\s*(?:[,;&/+]|\band\b|\bvs\.?(?=\s)|\bversus\b)\s*/i)
    .map((p) => normalizeConcept(p.replace(/\s+(?:(?:of|in|for) an?|from)\s.*$/i, '')));
  return [...new Set(parts.filter((c) => c.length >= 3 && c.split(' ').length <= 6))].slice(0, 3);
}

export function lessonConcepts({ plan, question } = {}) {
  const named = [plan?.concepts, question?.concepts].find((c) => Array.isArray(c) && c.length);
  let list = named ? named.map(normalizeConcept) : conceptsFromTopic(plan?.topic || question?.topic);
  if (!list.length) list = (plan?.boards || []).filter((b) => b.role === 'concept').map((b) => normalizeConcept(String(b.title).split(/:\s/).pop()));
  return [...new Set(list.filter(Boolean))].slice(0, 5);
}

const STOP = new Set('the and for with from that this what which into onto how why does its are was were has have our your one two of to in on at by is it'.split(' '));
const wordsOf = (s) => normalizeConcept(s).split(' ').map(singular).filter((w) => w.length > 2 && !STOP.has(w));
const WHOLE = new Set(['question', 'answer', 'recap', 'spot']);

export function boardConcepts(plan, bi, concepts) {
  const b = plan?.boards?.[bi];
  if (!b || concepts.length < 2 || WHOLE.has(b.role)) return concepts;
  const words = new Set(wordsOf(`${b.title || ''} ${(b.beats || []).map((k) => spokenText(k.say || '')).join(' ')}`));
  const score = concepts.map((c) => { const w = wordsOf(c); return w.length ? w.filter((x) => words.has(x)).length / w.length : 0; });
  const best = Math.max(...score);
  return best >= 0.5 ? concepts.filter((_, i) => score[i] === best) : concepts;
}

export const tokens = (s) => Math.ceil(String(s).length / 3.5);
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const detail = (x, quoted) => {
  const slip = x.mistake && clip(x.mistake.replace(/\s*\([^)]*\)/g, ''), 70, true);
  const why = [x.lost && `lost ${times(x.lost)}`, x.wrong && `wrong ${times(x.wrong)}`, slip && !quoted.has(slip) && `quiz: ${slip}`].filter(Boolean);
  if (slip) quoted.add(slip);
  return why.length ? `${x.concept} (${why.join(', ')})` : x.concept;
};
const GROUPS = [['secure', (x) => x.concept], ['shaky', detail], ['learning', (x) => x.concept], ['new', (x) => x.concept]];
function renderProfile(items, slips = []) {
  const quoted = new Set();
  return [
    ...GROUPS.map(([k, f]) => [k, items.filter((x) => x.status === k).map((x) => f(x, quoted))])
      .filter(([, l]) => l.length).map(([k, l]) => `${k[0].toUpperCase() + k.slice(1)}: ${l.join(', ')}.`),
    slips.length ? `Recurring slips: ${slips.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
}
export function profileText(items, max = 120, slips = []) {
  const list = [...items];
  while (list.length && tokens(renderProfile(list, slips)) > max) list.pop();
  const out = renderProfile(list, slips);
  return tokens(out) > max ? renderProfile(list) : out;
}

const MISTAKE_RULES = [
  ['Sign / Direction', /\b(sign|negative|positive|direction|opposite|exothermic|endothermic|reversed?|flipped|minus|plus instead|counterclockwise|clockwise)\b/i],
  ['Unit Conversion', /\b(unit\s*conver\w*|convert(?:ed|ing|sion)?\b|wrong\s*unit|not\s*converted|radian|degree|mL\s*(?:to|instead|not)\s*L|L\s*(?:to|instead|not)\s*mL|°C\s*(?:to|instead|not)\s*K|celsius\s*(?:to|instead|not)\s*kelvin|kelvin\s*(?:not|instead)|kJ\s*(?:to|instead|not)\s*J|J\s*(?:to|instead|not)\s*kJ)\b/i],
  ['Calculus / Differentiation & Integration', /\b(chain\s*rule|product\s*rule|quotient\s*rule|derivative|integrat\w*|antiderivative|bounds?|limits?\s*of\s*integration|du\b|dx\b|inner\s*derivative|power\s*rule)\b/i],
  ['Circuits / Kirchhoff / Resistance', /\b(series|parallel\s*(?:resistor|circuit|branch|capacit\w*)|resistor|capacitor|kirchhoff|voltage\s*drop|current\s*divider|ohm|impedance|kvl|kcl)\b/i],
  ['Vector / Trig / Components', /\b(sin|cos|tan|component|angle|theta|θ|projection|perpendicular|parallel|vector|dot\s*product|cross\s*product|incline|friction|normal\s*force)\b/i],
  ['Stoichiometry / Mole Ratio', /\b(stoich\w*|mole\s*ratio|limiting|excess|coefficient|molar\s*mass|avogadro|1\s*:\s*\d+)\b/i],
  ['Probability / Statistics', /\b(bayes|conditional|independent|mutually\s*exclusive|variance|std\s*dev|standard\s*deviation|permutation|combination|complement|1\s*-\s*p|z-score)\b/i],
  ['Constants / Ideal Gas', /\b(ideal\s*gas|gas\s*constant|R\s*=|0\.082\d*|8\.314\d*|STP|PV\s*=\s*nRT|Faraday|Planck|Boltzmann|gravity|9\.8)\b/i],
  ['Power of 10 / Rounding', /\b(power\s*of\s*10|exponent|10\^|scientific|round(?:ed|ing)?|decimal|sig\s*fig|percent(?:age)?|factor\s*of\s*10|off\s*by\s*10)\b/i],
  ['Algebra / Rearranging', /\b(algebra|rearrang\w*|invert(?:ed)?|reciprocal|divided?\s*instead|multipl(?:y|ied)\s*instead|solved?\s*for|quadratic|square\s*root|matrix|determinant|transpose)\b/i],
  ['Formula / Substitution', /\b(formula|substitut\w*|equation|missing\s*term|forgot\s*(?:the\s*)?(?:factor|half|2|square)|left\s*out|wrong\s*formula)\b/i],
  ['Concept / Definition', /\b(concept|defin\w*|oxid\w*|reduc\w*|acid|base|conjugate|equilibrium|entropy|enthalpy|gibbs|le\s*chatelier|eigen|momentum|impulse|work-energy)\b/i],
  ['Unit Conversion', /\b(unit|mL|dL|cm|mm|km|kg|mg|μg|kJ|atm|kPa|MPa|Pa|torr|mmHg|kelvin|celsius|°C|litres?|liters?|rad|deg|mA|kΩ|μF)\b/i],
];
export const classifyMistake = (s) => {
  const t = String(s || '').trim();
  return (t && MISTAKE_RULES.find(([, re]) => re.test(t))?.[0]) || 'Calculation Slip';
};

export const two = (x) => Math.round(x * 100) / 100;
export const jobEntries = (jobs) => (!jobs ? [] : jobs instanceof Map ? [...jobs.values()] : Array.isArray(jobs) ? jobs : typeof jobs[Symbol.iterator] === 'function' ? [...jobs] : jobs.id ? [jobs] : []);
export const lookupJob = (jobs, id) => (!jobs || !id ? null : typeof jobs.get === 'function' ? jobs.get(id) || null : jobEntries(jobs).find((j) => j?.id === id) || null);

const FIELDS = ['s', 'w', 'at', 'met', 'seen', 'attempts', 'correct', 'lost', 'wrong', 'mistake', 'gap', 'sched', 'due', 'lapses'];
const ZERO = { s: 0, w: 0, attempts: 0, correct: 0, lost: 0, wrong: 0, gap: 0, lapses: 0 };

export function openLearner(fileOrDb) {
  const { db, q, tx, checkpoint, close } = openSqlite(fileOrDb);
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, user TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, job TEXT, part TEXT, concepts TEXT NOT NULL, data TEXT, ref TEXT);
    CREATE INDEX IF NOT EXISTS events_user ON events (user, at);
    CREATE UNIQUE INDEX IF NOT EXISTS events_once ON events (user, kind, ref) WHERE ref IS NOT NULL;
    CREATE TABLE IF NOT EXISTS concepts (user TEXT NOT NULL, concept TEXT NOT NULL, s REAL NOT NULL DEFAULT 0, w REAL NOT NULL DEFAULT 0, at INTEGER, met INTEGER, seen INTEGER, attempts INTEGER NOT NULL DEFAULT 0, correct INTEGER NOT NULL DEFAULT 0, lost INTEGER NOT NULL DEFAULT 0, wrong INTEGER NOT NULL DEFAULT 0, mistake TEXT, gap REAL NOT NULL DEFAULT 0, sched INTEGER, due INTEGER, lapses INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user, concept));
    CREATE INDEX IF NOT EXISTS concepts_user_due ON concepts (user, due) WHERE due IS NOT NULL;
    CREATE TABLE IF NOT EXISTS sources (user TEXT NOT NULL, concept TEXT NOT NULL, job TEXT NOT NULL DEFAULT '', part TEXT NOT NULL DEFAULT '', course_id TEXT, at INTEGER NOT NULL, PRIMARY KEY (user, concept, job, part));
    CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY, user TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, lesson TEXT, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS rounds_user ON rounds (user, status, lesson, at);`);
  if (!q('PRAGMA table_info(sources)').all().some((c) => c.name === 'course_id')) db.exec('ALTER TABLE sources ADD COLUMN course_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS sources_user_course ON sources (user, course_id) WHERE course_id IS NOT NULL');
  const st = {
    event: q('INSERT INTO events (user, kind, at, job, part, concepts, data, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'),
    get: q('SELECT * FROM concepts WHERE user = ? AND concept = ?'),
    all: q('SELECT * FROM concepts WHERE user = ? ORDER BY seen DESC'),
    put: q(`INSERT OR REPLACE INTO concepts (user, concept, ${FIELDS.join(', ')}) VALUES (?, ?, ${FIELDS.map(() => '?').join(', ')})`),
    source: q('INSERT OR REPLACE INTO sources (user, concept, job, part, course_id, at) VALUES (?, ?, ?, ?, ?, ?)'),
    sources: q('SELECT job, part, course_id, at FROM sources WHERE user = ? AND concept = ? ORDER BY at DESC'),
    allSources: q('SELECT concept, job, part, course_id, at FROM sources WHERE user = ? ORDER BY at DESC'),
    sourcesForJob: q('SELECT DISTINCT concept FROM sources WHERE user = ? AND job = ?'),
    eventsForJob: q('SELECT concepts FROM events WHERE user = ? AND job = ?'),
    deleteSourcesByJob: q('DELETE FROM sources WHERE user = ? AND job = ?'),
    deleteEventsByJob: q('DELETE FROM events WHERE user = ? AND job = ?'),
    deleteRoundsByJob: q('DELETE FROM rounds WHERE user = ? AND (lesson LIKE ? OR body LIKE ?)'),
    remainingEvents: q('SELECT kind, at, concepts, data FROM events WHERE user = ? ORDER BY at ASC, id ASC'),
    deleteConcept: q('DELETE FROM concepts WHERE user = ? AND concept = ?'),
    hasSource: q('SELECT 1 FROM sources WHERE user = ? AND concept = ? LIMIT 1'),
    had: q('SELECT 1 FROM events WHERE user = ? AND kind = ? AND ref = ?'),
    active: q(`SELECT at FROM events WHERE user = ? AND at >= ? AND kind IN (${ACTIVE.map(() => '?').join(', ')})`),
    mistakeEvents: q("SELECT kind, at, job, part, concepts, data, ref FROM events WHERE user = ? AND kind IN ('quiz', 'review', 'check') ORDER BY at DESC, id DESC LIMIT 200"),
    saveRound: q('INSERT OR REPLACE INTO rounds (id, user, at, status, lesson, body) VALUES (?, ?, ?, ?, ?, ?)'),
    round: q('SELECT body FROM rounds WHERE user = ? AND id = ?'),
    recent: q("SELECT body FROM rounds WHERE user = ? AND status = 'served' ORDER BY at DESC LIMIT ?"),
  };
  const row = (r) => r && { ...r };
  const mapSource = (r) => ({ job: r.job || null, part: r.job && r.part ? r.part : null, courseId: r.course_id || null, at: r.at });
  const states = (user) => st.all.all(user).map(row);
  const allSources = (user) => {
    const map = new Map();
    for (const r of st.allSources.all(user)) (map.get(r.concept) || (map.set(r.concept, []), map.get(r.concept))).push(mapSource(r));
    return map;
  };
  const lessonsForConcept = (user, concept, jobs, sourcesMap = null, limit = 5) => {
    const key = normalizeConcept(concept), srcs = sourcesMap ? (sourcesMap.get(key) || []) : st.sources.all(user, key).map(mapSource);
    return srcs.filter((s) => s.job && s.part).map(({ job: id, part }) => {
      const j = lookupJob(jobs, id), l = j?.lessons?.[part];
      if (!l) return null;
      const qItem = j.questions?.find((x) => x.id === l.qid);
      return { job: id, part, qid: l.qid, explanation: l.explanation, title: (qItem?.text || j.title || j.name || '').split('\n')[0].slice(0, 90) };
    }).filter(Boolean).slice(0, limit);
  };

  const isCleanPass = (ev, data) => {
    if (data?.mistake) return false;
    if (ev.kind === 'quiz' || ev.kind === 'review') return data?.correct === true && !(data?.hintsUsed > 0) && (data?.tries ?? 1) <= 1;
    if (ev.kind === 'check') return data?.status === 'right' || ((data?.ticks || 0) > 0 && !(data?.crosses || 0));
    return false;
  };

  const parseMistakeEvents = (user) => st.mistakeEvents.all(user).map((ev) => ({
    kind: ev.kind, at: ev.at || 0, concepts: safeJsonParse(ev.concepts, []).map(normalizeConcept).filter(Boolean), data: safeJsonParse(ev.data, {}),
  }));

  const mistakeRadar = (user, limit = 5, { states: preStates = null, events: preEvents = null, filterConcepts = null, now = Date.now() } = {}) => {
    const scope = filterConcepts ? new Set([...filterConcepts].map(normalizeConcept).filter(Boolean)) : null;
    const events = preEvents || parseMistakeEvents(user);
    const buckets = new Map(), seen = new Set();
    const add = (mistakeText, normList = [], at = 0) => {
      const text = String(mistakeText || '').trim();
      if (!text) return;
      if (scope && !normList.some((c) => scope.has(c))) return;
      const category = classifyMistake(text);
      const decay = 0.5 ** (Math.max(0, now - at) / DAY / 14);
      const entry = buckets.get(category) || { category, count: 0, weight: 0, example: text, concepts: new Set(), latestAt: at };
      buckets.set(category, entry);
      entry.count++;
      entry.weight += decay;
      if (at > entry.latestAt) { entry.latestAt = at; entry.example = text; }
      for (const nc of normList) { entry.concepts.add(nc); seen.add(`${nc}::${text}`); }
    };
    for (const ev of events) if (ev.data?.mistake) add(ev.data.mistake, ev.concepts, ev.at);
    for (const s of (preStates || states(user))) if (s.mistake && !seen.has(`${s.concept}::${s.mistake}`)) add(s.mistake, [s.concept], s.at || s.seen || 0);
    const active = [];
    for (const entry of buckets.values()) {
      // Count consecutive clean graded passes on this category's concepts after the latest slip.
      let cleanStreak = 0;
      for (const ev of events) {
        if (ev.at <= entry.latestAt) break;
        if (!ev.concepts.some((c) => entry.concepts.has(c))) continue;
        if (isCleanPass(ev, ev.data)) cleanStreak++;
        else break;
      }
      if (cleanStreak >= 2) continue;
      const weight = entry.weight * (cleanStreak === 1 ? 0.5 : 1);
      if (weight < 0.25) continue;
      active.push({ category: entry.category, count: entry.count, weight: two(weight), example: entry.example, concepts: [...entry.concepts], latestAt: entry.latestAt });
    }
    return active.sort((a, b) => (b.weight - a.weight) || (b.latestAt - a.latestAt)).slice(0, Math.max(1, limit))
      .map(({ category, count, weight, example, concepts }) => ({ category, count, weight, example, concepts }));
  };

  const examReadiness = (user, jobs, now = Date.now(), { scopeJob = null, courseId = null, conceptSet = null, states: preStates = null, sourcesMap = null } = {}) => {
    const allStates = preStates || states(user), breakdown = { secure: 0, learning: 0, shaky: 0, new: 0 };
    if (!allStates.length) return { pct: 0, percent: 0, label: 'Needs practice', breakdown };
    const targetJob = scopeJob || (!Array.isArray(jobs) && !(jobs instanceof Map) && jobs?.id ? jobs : null);
    let scoped = allStates;
    if (courseId) {
      const srcMap = sourcesMap || allSources(user);
      const jobIds = new Set(jobEntries(jobs).filter((j) => j.courseId === courseId && !j.deleting).map((j) => j.id));
      const wanted = new Set([...(conceptSet || [])].map(normalizeConcept).filter(Boolean));
      scoped = allStates.filter((s) => wanted.has(s.concept) || (srcMap.get(s.concept) || []).some((src) => src.courseId === courseId || (src.job && jobIds.has(src.job))));
      if (!scoped.length) return null;
    } else if (targetJob) {
      const srcMap = sourcesMap || allSources(user), jobConcepts = new Set((targetJob.questions || []).flatMap((x) => lessonConcepts({ question: x })));
      const filtered = allStates.filter((s) => jobConcepts.has(s.concept) || (srcMap.get(s.concept) || []).some((src) => src.job === targetJob.id));
      if (filtered.length) scoped = filtered;
    }
    let weightedSum = 0, totalWeight = 0;
    for (const s of scoped) {
      const status = statusOf(s, now), m = mastery(s, now), w = 0.25 + 0.75 * confidence(s, now);
      breakdown[status] = (breakdown[status] || 0) + 1;
      weightedSum += (status === 'new' ? 0.25 : status === 'secure' ? Math.max(m, 0.85) : m) * w;
      totalWeight += w;
    }
    const pct = totalWeight > 0 ? Math.max(0, Math.min(100, Math.round((weightedSum / totalWeight) * 100))) : 0;
    return { pct, percent: pct, label: pct >= 80 ? 'Exam ready' : pct >= 55 ? 'Building momentum' : 'Needs practice', breakdown };
  };

  const recommendedNext = (user, jobs, now = Date.now(), { states: preStates = null, sourcesMap = null, radar: preRadar = null } = {}) => {
    const allStates = preStates || states(user), srcMap = sourcesMap || allSources(user);
    const due = allStates.filter((s) => s.due && s.due <= now)
      .sort((a, b) => a.due - b.due || mastery(a, now) - mastery(b, now));
    if (due.length) return { title: `Review ${due.length} due ${due.length === 1 ? 'concept' : 'concepts'}`, subtitle: due.slice(0, 3).map((s) => s.concept).join(' · '), route: '/review', cta: 'Start review' };
    const radar = preRadar || mistakeRadar(user, 3, { states: allStates, now });
    if (radar[0]?.count >= 2 && (radar[0].weight ?? radar[0].count) >= 1.5) return { title: `Drill: ${radar[0].category}`, subtitle: radar[0].example || `${radar[0].count} recurring slips`, route: `/review?mistake=${encodeURIComponent(radar[0].category)}`, cta: 'Drill now' };
    const shaky = allStates.filter((s) => statusOf(s, now) === 'shaky').sort((a, b) => mastery(a, now) - mastery(b, now));
    if (shaky.length) {
      const s = shaky[0], lessons = lessonsForConcept(user, s.concept, jobs, srcMap);
      return lessons.length
        ? { title: `Strengthen ${s.concept}`, subtitle: s.mistake || 'Revisit the lesson and practise this concept', route: `/l/${lessons[0].job}/${lessons[0].part}`, cta: 'Open lesson' }
        : { title: `Practise ${s.concept}`, subtitle: s.mistake || 'Build confidence with a quick drill', route: `/review?concept=${encodeURIComponent(s.concept)}`, cta: 'Drill now' };
    }
    const jobList = jobEntries(jobs).sort((a, b) => (b.created || 0) - (a.created || 0));
    for (const j of jobList) {
      if (j.status !== 'ready') continue;
      for (const [part, l] of Object.entries(j.lessons || {})) {
        if (l.status !== 'done' || l.resume?.done) continue;
        const qItem = j.questions?.find((x) => x.id === l.qid);
        return {
          title: j.kind === 'topic' ? `Continue ${(j.title || j.name || 'your lesson').slice(0, 60)}` : `Continue ${l.qid.toUpperCase()} · ${(qItem?.text || j.title || j.name || '').split('\n')[0].slice(0, 50)}`,
          subtitle: l.resume?.t ? 'Pick up where you left off' : 'Ready to watch', route: `/l/${j.id}/${part}`, cta: 'Continue',
        };
      }
    }
    for (const j of jobList) {
      if (j.status !== 'ready' || !Array.isArray(j.questions)) continue;
      const started = new Set(Object.values(j.lessons || {}).map((l) => l.qid));
      const untouched = j.questions.find((x) => !started.has(x.id));
      if (untouched) return { title: `Explain ${untouched.id.toUpperCase()}`, subtitle: untouched.text.split('\n')[0].slice(0, 70), route: `/u/${j.id}`, cta: 'Open upload' };
    }
    return null;
  };

  const personalFocusContext = (user, now = Date.now()) => {
    const allStates = states(user), events = parseMistakeEvents(user);
    return { states: allStates, events, radar: mistakeRadar(user, 2, { states: allStates, events, now }), now };
  };

  const personalFocus = (user, concepts = [], nowOrCached = Date.now()) => {
    const cached = nowOrCached && typeof nowOrCached === 'object' ? nowOrCached : null;
    const now = cached ? (cached.now ?? Date.now()) : (nowOrCached ?? Date.now());
    const scope = new Set((Array.isArray(concepts) ? concepts : [concepts]).map(normalizeConcept).filter(Boolean));
    const allStates = cached?.states ?? states(user);
    const inScope = scope.size ? allStates.filter((s) => scope.has(s.concept)) : allStates;
    const shaky = inScope.filter((s) => statusOf(s, now) === 'shaky').sort((a, b) => mastery(a, now) - mastery(b, now))[0];
    if (shaky) {
      return {
        label: `Focus: ${shaky.concept}`,
        tip: shaky.mistake ? `Watch out: ${clip(shaky.mistake, 90, true)}` : `You've found ${shaky.concept} tricky — take those steps slowly.`,
        concept: shaky.concept,
      };
    }
    const cachedRadar = cached?.radar;
    const scopedRadar = scope.size
      ? (cached?.events
        ? mistakeRadar(user, 2, { states: allStates, events: cached.events, filterConcepts: scope, now })
        : cachedRadar
          ? cachedRadar.filter((m) => (m.concepts || []).some((c) => scope.has(normalizeConcept(c)))).slice(0, 2)
          : mistakeRadar(user, 2, { states: allStates, filterConcepts: scope, now }))
      : [];
    const baseRadar = cachedRadar || mistakeRadar(user, 2, { states: allStates, events: cached?.events, now });
    const topSlip = scopedRadar.find((m) => m.weight >= 1 || m.count >= 2)
      || baseRadar.find((m) => m.count >= 2 && m.weight >= 1)
      || null;
    if (topSlip) {
      return {
        label: `Watch for: ${topSlip.category}`,
        tip: topSlip.example ? `Recent slip: ${clip(topSlip.example, 90, true)}` : `Double-check ${topSlip.category.toLowerCase()} on each step.`,
        ...(topSlip.concepts?.[0] && { concept: topSlip.concepts[0] }),
      };
    }
    return null;
  };

  const conceptDetail = (user, conceptName, jobs, now = Date.now()) => {
    const canonical = normalizeConcept(conceptName), s = row(st.get.get(user, canonical)), stObj = s || { ...ZERO }, mistakeMap = new Map();
    for (const ev of st.mistakeEvents.all(user)) {
      if (!safeJsonParse(ev.concepts, []).map(normalizeConcept).includes(canonical)) continue;
      const m = String(safeJsonParse(ev.data, {})?.mistake || '').trim();
      if (!m) continue;
      const cur = mistakeMap.get(m) || { mistake: m, category: classifyMistake(m), count: 0, at: ev.at || 0 };
      cur.count++; if ((ev.at || 0) > cur.at) cur.at = ev.at || 0;
      mistakeMap.set(m, cur);
    }
    if (s?.mistake && !mistakeMap.has(s.mistake)) mistakeMap.set(s.mistake, { mistake: s.mistake, category: classifyMistake(s.mistake), count: 1, at: s.at || s.seen || 0 });
    return {
      concept: canonical, mastery: two(mastery(stObj, now)), confidence: two(confidence(stObj, now)), status: s ? statusOf(stObj, now) : 'new',
      due: s?.due ?? null, attempts: s?.attempts || 0, correct: s?.correct || 0, lost: s?.lost || 0, lapses: s?.lapses || 0,
      mistake: s?.mistake || null, mistakes: [...mistakeMap.values()].sort((a, b) => (b.count - a.count) || (b.at - a.at)),
      lessons: lessonsForConcept(user, canonical, jobs),
    };
  };

  return {
    record(user, { kind, at = Date.now(), job = null, part = null, courseId = null, concepts = [], o, data = null, ref = null }) {
      if (!SIGNALS[kind]) throw new Error(`unknown signal "${kind}"`);
      const list = [...new Set(concepts.map(normalizeConcept).filter(Boolean))];
      return tx(() => {
        if (!st.event.run(user, kind, at, job, part, JSON.stringify(list), data ? JSON.stringify(data) : null, ref).changes) return null;
        return list.map((concept) => {
          const before = row(st.get.get(user, concept)), after = applySignal(before || {}, { kind, o, mistake: data?.mistake }, at);
          st.put.run(user, concept, ...FIELDS.map((f) => after[f] ?? ZERO[f] ?? null));
          if (job && part) st.source.run(user, concept, job, part, courseId || null, at);
          else if (courseId) st.source.run(user, concept, '', `course:${courseId}`, courseId, at);
          return { concept, before: before ? mastery(before, at) : null, after: mastery(after, at), status: statusOf(after, at), due: after.due ?? null };
        });
      });
    },
    had: (user, kind, ref) => !!st.had.get(user, kind, ref),
    state: (user, concept) => row(st.get.get(user, normalizeConcept(concept))) || null,
    states, sources: (user, concept) => st.sources.all(user, normalizeConcept(concept)).map(mapSource),
    allSources, lessonsForConcept,
    purgeJob(user, jobId) {
      const jid = String(jobId || '');
      if (!jid) return;
      tx(() => {
        const affected = new Set();
        for (const r of st.sourcesForJob.all(user, jid)) affected.add(r.concept);
        for (const r of st.eventsForJob.all(user, jid)) for (const c of safeJsonParse(r.concepts, [])) affected.add(normalizeConcept(c));
        st.deleteSourcesByJob.run(user, jid); st.deleteEventsByJob.run(user, jid); st.deleteRoundsByJob.run(user, `${jid}/%`, `%"job":"${jid}"%`);
        if (!affected.size) return;
        const rebuilt = new Map();
        for (const ev of st.remainingEvents.all(user)) {
          const cs = safeJsonParse(ev.concepts, []).map(normalizeConcept).filter((c) => affected.has(c));
          if (!cs.length) continue;
          const data = safeJsonParse(ev.data, {});
          const o = ev.kind === 'quiz' || ev.kind === 'review' ? (data?.correct ? (data.tries > 1 ? 0.6 : data.hintsUsed > 0 ? 0.7 : 1) : 0)
            : ev.kind === 'check' ? (data?.status === 'right' ? 1 : data?.status === 'partial' ? 0.5 : data?.status === 'wrong' ? 0
              : (data?.ticks != null || data?.crosses != null ? (data.ticks || 0) / Math.max(1, (data.ticks || 0) + (data.crosses || 0)) : undefined)) : undefined;
          for (const c of cs) rebuilt.set(c, applySignal(rebuilt.get(c) || {}, { kind: ev.kind, o, mistake: data?.mistake }, ev.at));
        }
        for (const c of affected) {
          const next = rebuilt.get(c);
          if (next) st.put.run(user, c, ...FIELDS.map((f) => next[f] ?? ZERO[f] ?? null));
          else if (!st.hasSource.get(user, c)) st.deleteConcept.run(user, c);
        }
      });
    },
    streak: (user, { t = Date.now(), tz = 0 } = {}) => streakOf(st.active.all(user, t - 400 * DAY, ...ACTIVE).map((r) => dayOf(r.at, tz)), dayOf(t, tz)),
    learnerProfile(user, concepts = [], t = Date.now()) {
      const allStates = states(user), all = new Map(allStates.map((s) => [s.concept, s]));
      const item = (concept) => { const s = all.get(concept); return s ? { ...s, status: statusOf(s, t) } : { concept, status: 'new' }; };
      const here = [...new Set(concepts.map(normalizeConcept).filter(Boolean))];
      const rest = [...all.keys()].filter((c) => !here.includes(c)).map(item).filter((x) => x.status !== 'new');
      const rank = { shaky: 0, secure: 1, learning: 2 };
      const slips = mistakeRadar(user, 2, { states: allStates, now: t }).filter((m) => m.count >= 2 && m.weight >= 0.75).map((m) => m.category);
      return profileText([...here.map(item), ...rest.sort((a, b) => rank[a.status] - rank[b.status])], 120, slips);
    },
    mistakeRadar, examReadiness, recommendedNext, conceptDetail, personalFocus, personalFocusContext,
    saveRound: (user, round, status, lesson = null) => st.saveRound.run(round.id, user, round.at, status, lesson, JSON.stringify(round)),
    round: (user, id) => { const r = st.round.get(user, String(id)); return r ? JSON.parse(r.body) : null; },
    asked: (user, n = 20) => st.recent.all(user, n).flatMap((r) => JSON.parse(r.body).questions.map(({ job, part, text }) => ({ job, part, text }))),
    rounds: (user, n = 20) => st.recent.all(user, n).map((r) => JSON.parse(r.body)),
    mistakeEvents: (user) => st.mistakeEvents.all(user).map((ev) => ({
      kind: ev.kind, at: ev.at || 0, job: ev.job || null, part: ev.part || null, ref: ev.ref || null,
      concepts: safeJsonParse(ev.concepts, []), data: safeJsonParse(ev.data, {}),
    })),
    checkpoint, close,
  };
}
