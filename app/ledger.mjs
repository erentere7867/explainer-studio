// Credits, rate limits, daily circuit-breaker, and exact lesson cache keys in SQLite.
import { createHash } from 'node:crypto';
import { SETTINGS } from '../engine/settings.mjs';
import { openSqlite } from './sqlite.mjs';

const STAGE = Object.fromEntries(SETTINGS.map((x) => [x.key, x.stage]));
export const COSTS = { quick: 1, explain: 2, teach: 4, topic: 4, narrate: 1, mp4: 2, prefetch: 1 };
export const CACHE_VERSION = 2;
export const TOPIC_VERSION = 3;
const SERVER = '~server';

export function openLedger(fileOrDb, { startCredits = 100, dailyCap = Infinity, enforce = false } = {}) {
  const { db, q, tx, close } = openSqlite(fileOrDb);
  db.exec(`
    CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, user TEXT NOT NULL, delta INTEGER NOT NULL, ref TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS entries_user ON entries (user);
    CREATE INDEX IF NOT EXISTS entries_kind_at ON entries (kind, at);
    CREATE INDEX IF NOT EXISTS entries_ref ON entries (ref);
    CREATE UNIQUE INDEX IF NOT EXISTS entries_refund ON entries (ref) WHERE kind = 'refund';
    CREATE TABLE IF NOT EXISTS uploads (user TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS uploads_user_at ON uploads (user, at);
    CREATE TABLE IF NOT EXISTS lessons (key TEXT PRIMARY KEY, dir TEXT NOT NULL, at INTEGER NOT NULL);`);
  const st = {
    balance: q('SELECT COALESCE(SUM(delta), 0) AS b FROM entries WHERE user = ?'),
    count: q('SELECT COUNT(*) AS n FROM entries WHERE user = ?'),
    spentSince: q("SELECT COALESCE(-SUM(delta), 0) AS s FROM entries WHERE kind IN ('debit', 'spend') AND at >= ?"),
    debit: q("SELECT delta, user FROM entries WHERE ref = ? AND kind IN ('debit', 'spend')"),
    add: q('INSERT INTO entries (user, delta, ref, kind, at) VALUES (?, ?, ?, ?, ?)'),
    pruneUploads: q('DELETE FROM uploads WHERE at < ?'),
    countUploads: q('SELECT COUNT(*) AS n FROM uploads WHERE user = ? AND at >= ?'),
    insertUpload: q('INSERT INTO uploads (user, at) VALUES (?, ?)'),
    getCached: q('SELECT dir FROM lessons WHERE key = ?'),
    putCached: q('INSERT OR REPLACE INTO lessons (key, dir, at) VALUES (?, ?, ?)'),
    dropCached: q('DELETE FROM lessons WHERE dir = ?'),
  };
  const dayStart = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };
  const balanceCache = new Map(), active = new Map();
  let spentCache = { day: -1, total: 0 };
  const ensure = (user) => { if (!balanceCache.has(user) && !st.count.get(user).n) st.add.run(user, startCredits, `grant:${user}`, 'grant', Date.now()); };
  const readSpentToday = () => {
    const day = dayStart();
    if (spentCache.day !== day) spentCache = { day, total: Number(st.spentSince.get(day).s) };
    return spentCache.total;
  };

  return {
    close,
    balance(user) {
      if (balanceCache.has(user)) return balanceCache.get(user);
      ensure(user);
      const val = Number(st.balance.get(user).b);
      balanceCache.set(user, val);
      return val;
    },
    canSpend: (cost) => readSpentToday() + cost <= dailyCap,
    debit: (user, cost, ref) => tx(() => {
      ensure(user);
      const spent = readSpentToday();
      if (spent + cost > dailyCap) return { ok: false, status: 503, error: 'the server has reached its lesson limit for today; try again tomorrow' };
      const bal = Number(st.balance.get(user).b);
      if (enforce && bal < cost) return { ok: false, status: 402, error: `not enough credits (this costs ${cost})` };
      st.add.run(user, -cost, ref, 'debit', Date.now());
      balanceCache.set(user, bal - cost);
      spentCache = { day: dayStart(), total: spent + cost };
      return { ok: true };
    }),
    spend: (ref, cost) => tx(() => {
      const spent = readSpentToday();
      if (spent + cost > dailyCap) return false;
      st.add.run(SERVER, -cost, ref, 'spend', Date.now());
      spentCache = { day: dayStart(), total: spent + cost };
      return true;
    }),
    refund: (ref) => tx(() => {
      const d = st.debit.get(ref);
      if (!d) return false;
      try { st.add.run(d.user, -d.delta, ref, 'refund', Date.now()); balanceCache.delete(d.user); spentCache.day = -1; return true; }
      catch { return false; }
    }),
    start(user, ref, max = 1) {
      if ([...active.values()].filter((v) => v.user === user).length >= max) return false;
      active.set(ref, { user });
      return true;
    },
    finish: (ref) => active.delete(ref),
    upload: (user, perHour = 5) => tx(() => {
      const now = Date.now(), since = now - 3600e3;
      st.pruneUploads.run(since - 86400e3);
      if (st.countUploads.get(user, since).n >= perHour) return false;
      st.insertUpload.run(user, now);
      return true;
    }),
    cached: (key) => st.getCached.get(key)?.dir || null,
    remember: (key, dir) => st.putCached.run(key, dir, Date.now()),
    forget: (dir) => st.dropCached.run(dir),
  };
}

const normText = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').replace(/([.,;:!?])\1+/g, '$1').trim();
const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

export function lessonKeys(q, settings = {}, constants = '', narrator = null, variant = '') {
  const pick = (stages) => sorted(Object.fromEntries(Object.entries(settings || {}).filter(([k]) => stages.includes(STAGE[k] || 'plan'))));
  const plan = hash([CACHE_VERSION, normText(q.text), (q.options || []).map(normText), q.key || null, normText(constants), pick(['plan']), ...(variant ? [variant] : [])]);
  return { plan, full: hash([plan, pick(['narration', 'build', 'render']), narrator]) };
}
