// Credits, limits and the exact-question cache, in one SQLite file (node:sqlite).
//   credits   a lesson costs its explanation type (quick 1, explain 2, teach 4), an MP4 2 more. Debits are atomic
//             (the balance never goes below zero); a lesson the server failed to make is refunded.
//   limits    one lesson being made per user at a time, five uploads per user per hour, and a daily total of credits
//             for the whole server (a circuit breaker on model and GPU spend).
//   cache     a verified lesson is reused for the exact same question and settings, at no cost.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const COSTS = { quick: 1, explain: 2, teach: 4, mp4: 2 };

export function openLedger(file, { startCredits = 100, dailyCap = Infinity, enforce = false } = {}) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, user TEXT NOT NULL, delta INTEGER NOT NULL, ref TEXT NOT NULL,
      kind TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS entries_user ON entries (user);
    CREATE UNIQUE INDEX IF NOT EXISTS entries_refund ON entries (ref) WHERE kind = 'refund';
    CREATE TABLE IF NOT EXISTS uploads (user TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS lessons (key TEXT PRIMARY KEY, dir TEXT NOT NULL, at INTEGER NOT NULL);`);
  const q = (sql) => db.prepare(sql);
  const sums = { balance: q('SELECT COALESCE(SUM(delta), 0) AS b FROM entries WHERE user = ?'),
    count: q('SELECT COUNT(*) AS n FROM entries WHERE user = ?'),
    // Debits made since then and not refunded (a refund after midnight gives back an earlier day's credits).
    spentSince: q(`SELECT COALESCE(-SUM(delta), 0) AS s FROM entries WHERE kind = 'debit' AND at >= ?
      AND ref NOT IN (SELECT ref FROM entries WHERE kind = 'refund')`),
    debit: q(`SELECT delta, user FROM entries WHERE ref = ? AND kind = 'debit'`) };
  const add = q('INSERT INTO entries (user, delta, ref, kind, at) VALUES (?, ?, ?, ?, ?)');
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const dayStart = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };
  const ensure = (user) => { if (!sums.count.get(user).n) add.run(user, startCredits, `grant:${user}`, 'grant', Date.now()); };
  const active = new Map(); // user -> lesson ref being made

  return {
    balance(user) { ensure(user); return Number(sums.balance.get(user).b); },
    spentToday() { return Number(sums.spentSince.get(dayStart()).s); },
    /** Takes `cost` credits for `ref`, or returns why it cannot: { ok } or { ok: false, error, status }. */
    debit(user, cost, ref) {
      return tx(() => {
        ensure(user);
        if (this.spentToday() + cost > dailyCap) return { ok: false, status: 503, error: 'the server has reached its lesson limit for today; try again tomorrow' };
        if (enforce && Number(sums.balance.get(user).b) < cost) return { ok: false, status: 402, error: `not enough credits (this costs ${cost})` };
        add.run(user, -cost, ref, 'debit', Date.now());
        return { ok: true };
      });
    },
    /** Gives back the credits taken for `ref` (once). */
    refund(ref) {
      return tx(() => {
        const d = sums.debit.get(ref);
        if (!d) return false;
        try { add.run(d.user, -d.delta, ref, 'refund', Date.now()); return true; } catch { return false; } // already refunded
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
        const since = Date.now() - 3600e3;
        q('DELETE FROM uploads WHERE at < ?').run(since - 86400e3);
        if (q('SELECT COUNT(*) AS n FROM uploads WHERE user = ? AND at >= ?').get(user, since).n >= perHour) return false;
        q('INSERT INTO uploads (user, at) VALUES (?, ?)').run(user, Date.now());
        return true;
      });
    },
    cached(key) { return q('SELECT dir FROM lessons WHERE key = ?').get(key)?.dir || null; },
    remember(key, dir) { q('INSERT OR REPLACE INTO lessons (key, dir, at) VALUES (?, ?, ?)').run(key, dir, Date.now()); },
    close() { db.close(); },
  };
}

/** The cache key of a lesson: the question as written (spacing and punctuation runs ignored; case kept, since mL and
 * ML differ), its options, answer key and given constants, and every setting that changes the lesson or its narration. */
export function lessonKey(q, settings, models, constants = '') {
  const norm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').replace(/([.,;:!?])\1+/g, '$1').trim();
  const s = Object.fromEntries(Object.entries(settings || {}).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha256').update(JSON.stringify([norm(q.text), (q.options || []).map(norm), q.key || null, norm(constants), s, models]))
    .digest('hex');
}
