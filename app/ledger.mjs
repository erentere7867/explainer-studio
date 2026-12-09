// Credits, limits and the exact-question cache, in one SQLite file (node:sqlite).
//   credits   a lesson costs its explanation type (quick 1, explain 2, teach 4), an MP4 2 more. Debits are atomic
//             (the balance never goes below zero); a lesson the server failed to make is refunded.
//   limits    one lesson being made per user at a time, five uploads per user per hour, and a daily total of credits
//             for the whole server (a circuit breaker on model and GPU spend). Work no student pays for (a question
//             solved ahead of its lesson) is a "spend" of the server's own: it counts against that total only.
//   cache     a verified lesson is reused for the same question: with the same settings it is copied, with other voice or
//             pace settings only narrated again (lessonKeys); either way no model is called and nothing is charged.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SETTINGS } from '../engine/settings.mjs';

const STAGE = Object.fromEntries(SETTINGS.map((x) => [x.key, x.stage]));

export const COSTS = { quick: 1, explain: 2, teach: 4, topic: 4, narrate: 1, mp4: 2, prefetch: 1 };
/** Who the server's own spends are booked to (never a student, so never a balance anyone sees). */
const SERVER = '~server';

export function openLedger(fileOrDb, { startCredits = 100, dailyCap = Infinity, enforce = false } = {}) {
  const ownsDb = typeof fileOrDb === 'string';
  const db = ownsDb ? new DatabaseSync(fileOrDb) : fileOrDb;
  if (ownsDb) {
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000; PRAGMA mmap_size = 33554432;`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, user TEXT NOT NULL, delta INTEGER NOT NULL, ref TEXT NOT NULL,
      kind TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS entries_user ON entries (user);
    CREATE INDEX IF NOT EXISTS entries_kind_at ON entries (kind, at);
    CREATE INDEX IF NOT EXISTS entries_ref ON entries (ref);
    CREATE UNIQUE INDEX IF NOT EXISTS entries_refund ON entries (ref) WHERE kind = 'refund';
    CREATE TABLE IF NOT EXISTS uploads (user TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS uploads_user_at ON uploads (user, at);
    CREATE TABLE IF NOT EXISTS lessons (key TEXT PRIMARY KEY, dir TEXT NOT NULL, at INTEGER NOT NULL);`);
  const q = (sql) => db.prepare(sql);
  const sums = { balance: q('SELECT COALESCE(SUM(delta), 0) AS b FROM entries WHERE user = ?'),
    count: q('SELECT COUNT(*) AS n FROM entries WHERE user = ?'),
    // Debits made since then. A refund gives the student credits back; it does not unspend the model/GPU money.
    spentSince: q("SELECT COALESCE(-SUM(delta), 0) AS s FROM entries WHERE kind IN ('debit', 'spend') AND at >= ?"),
    debit: q(`SELECT delta, user FROM entries WHERE ref = ? AND kind IN ('debit', 'spend')`) };
  const add = q('INSERT INTO entries (user, delta, ref, kind, at) VALUES (?, ?, ?, ?, ?)');
  const st = {
    pruneUploads: q('DELETE FROM uploads WHERE at < ?'),
    countUploads: q('SELECT COUNT(*) AS n FROM uploads WHERE user = ? AND at >= ?'),
    insertUpload: q('INSERT INTO uploads (user, at) VALUES (?, ?)'),
    getCached: q('SELECT dir FROM lessons WHERE key = ?'),
    putCached: q('INSERT OR REPLACE INTO lessons (key, dir, at) VALUES (?, ?, ?)'),
    dropCached: q('DELETE FROM lessons WHERE dir = ?'),
  };
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const dayStart = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };
  const balanceCache = new Map();
  let spentCache = { day: -1, total: 0 };
  const invalidateSpent = () => { spentCache.day = -1; };
  const ensure = (user) => {
    if (balanceCache.has(user)) return;
    if (!sums.count.get(user).n) add.run(user, startCredits, `grant:${user}`, 'grant', Date.now());
  };
  const active = new Map(); // user -> lesson ref being made

  const readBalance = (user) => {
    if (balanceCache.has(user)) return balanceCache.get(user);
    ensure(user);
    const val = Number(sums.balance.get(user).b);
    balanceCache.set(user, val);
    return val;
  };
  const readSpentToday = () => {
    const day = dayStart();
    if (spentCache.day === day) return spentCache.total;
    const total = Number(sums.spentSince.get(day).s);
    spentCache = { day, total };
    return total;
  };

  return {
    balance(user) { return readBalance(user); },
    spentToday() { return readSpentToday(); },
    canSpend(cost) { return readSpentToday() + cost <= dailyCap; },
    /** Takes `cost` credits for `ref`, or returns why it cannot: { ok } or { ok: false, error, status }. */
    debit(user, cost, ref) {
      return tx(() => {
        ensure(user);
        const spent = readSpentToday();
        if (spent + cost > dailyCap) return { ok: false, status: 503, error: 'the server has reached its lesson limit for today; try again tomorrow' };
        const bal = Number(sums.balance.get(user).b);
        if (enforce && bal < cost) return { ok: false, status: 402, error: `not enough credits (this costs ${cost})` };
        add.run(user, -cost, ref, 'debit', Date.now());
        balanceCache.set(user, bal - cost);
        spentCache = { day: dayStart(), total: spent + cost };
        return { ok: true };
      });
    },
    /** Books `cost` credits of the server's own work against the daily total; false when that would pass it. */
    spend(ref, cost) {
      return tx(() => {
        const spent = readSpentToday();
        if (spent + cost > dailyCap) return false;
        add.run(SERVER, -cost, ref, 'spend', Date.now());
        spentCache = { day: dayStart(), total: spent + cost };
        return true;
      });
    },
    /** Gives back the credits taken (or spent) for `ref` (once). */
    refund(ref) {
      return tx(() => {
        const d = sums.debit.get(ref);
        if (!d) return false;
        try {
          add.run(d.user, -d.delta, ref, 'refund', Date.now());
          balanceCache.delete(d.user);
          invalidateSpent();
          return true;
        } catch { return false; } // already refunded
      });
    },
    start(user, ref, max = 1) {
      const mine = [...active.entries()].filter(([, v]) => v.user === user).length;
      if (mine >= max) return false;
      active.set(ref, { user });
      return true;
    },
    finish(ref) { active.delete(ref); },
    /** Records an upload; false when the user already uploaded `perHour` files in the last hour. */
    upload(user, perHour = 5) {
      return tx(() => {
        const now = Date.now();
        const since = now - 3600e3;
        st.pruneUploads.run(since - 86400e3);
        if (st.countUploads.get(user, since).n >= perHour) return false;
        st.insertUpload.run(user, now);
        return true;
      });
    },
    cached(key) { return st.getCached.get(key)?.dir || null; },
    remember(key, dir) { st.putCached.run(key, dir, Date.now()); },
    /** A folder about to hold another lesson (other settings, another profile) no longer answers for the old one. */
    forget(dir) { st.dropCached.run(dir); },
    checkpoint() { if (ownsDb) try { db.exec('PRAGMA wal_checkpoint(PASSIVE)'); } catch {} },
    close() { if (ownsDb) db.close(); },
  };
}

/** Bumped when a change makes earlier cached lessons unfit to reuse (the plan format, the checks); models are not in the
 * key, since a lesson that passed every check stays a good lesson when the default model changes. */
export const CACHE_VERSION = 2;
/** Bumped when topic lessons are taught differently, so a request made before is written again instead of reusing the old lesson. */
export const TOPIC_VERSION = 3;

const normText = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').replace(/([.,;:!?])\1+/g, '$1').trim();
const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/**
 * The cache keys of a lesson, one per stage a setting changes (engine/settings.mjs `stage`):
 *   plan   the question as written (spacing and punctuation runs ignored; case kept, since mL and ML differ), its
 *          options, answer key and given constants, and the settings that change what the lesson says. A hit reuses
 *          the written lesson: only the narration and the page are made again (no model call).
 *   full   the plan key, the voice settings, the build and render settings and the narration model. A hit copies the
 *          finished lesson.
 * Settings not in the list count as plan settings (the safe side). `variant` is the part of the student's profile the
 * lesson is written for (app/memory.mjs lessonVariant): '' leaves the key as it was before profiles existed.
 */
export function lessonKeys(q, settings = {}, constants = '', narrator = null, variant = '') {
  const pick = (stages) => sorted(Object.fromEntries(Object.entries(settings || {}).filter(([k]) => stages.includes(STAGE[k] || 'plan'))));
  const plan = hash([CACHE_VERSION, normText(q.text), (q.options || []).map(normText), q.key || null, normText(constants), pick(['plan']), ...(variant ? [variant] : [])]);
  return { plan, full: hash([plan, pick(['narration', 'build', 'render']), narrator]) };
}
