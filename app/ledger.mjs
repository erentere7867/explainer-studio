// Lessons in the making, upload rate limits, and canonical lesson-plan cache style keys.
import { SETTINGS } from '../engine/settings.mjs';
import { openSqlite } from './sqlite.mjs';

const STAGE = Object.fromEntries(SETTINGS.map((x) => [x.key, x.stage]));
export const CACHE_VERSION = 3;
export const TOPIC_VERSION = 4;

/** How many lessons a student has in the making at once, and how often they upload. Plans and the server's dollar
 * cap (app/entitlements.mjs) decide what a student may spend. */
export function openLedger(fileOrDb) {
  const { db, q, tx, close } = openSqlite(fileOrDb);
  db.exec(`
    CREATE TABLE IF NOT EXISTS uploads (user TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS uploads_user_at ON uploads (user, at);
    CREATE INDEX IF NOT EXISTS uploads_at ON uploads (at);`);
  const st = {
    pruneUploads: q('DELETE FROM uploads WHERE at < ?'),
    countUploads: q('SELECT COUNT(*) AS n FROM uploads WHERE user = ? AND at >= ?'),
    insertUpload: q('INSERT INTO uploads (user, at) VALUES (?, ?)'),
  };
  const active = new Map();
  let lastPrune = 0;
  return {
    close,
    canStart: (user, max = 1) => [...active.values()].filter((v) => v.user === user).length < max,
    start(user, ref, max = 1) {
      if ([...active.values()].filter((v) => v.user === user).length >= max) return false;
      active.set(ref, { user });
      return true;
    },
    finish: (ref) => active.delete(ref),
    canUpload: (user, perHour = 5) => st.countUploads.get(user, Date.now() - 3600e3).n < perHour,
    upload: (user, perHour = 5) => tx(() => {
      const now = Date.now(), since = now - 3600e3;
      if (now - lastPrune >= 600e3) { st.pruneUploads.run(since - 86400e3); lastPrune = now; }
      if (st.countUploads.get(user, since).n >= perHour) return false;
      st.insertUpload.run(user, now);
      return true;
    }),
  };
}

const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

export function planStyleKey(explanation = 'teach', settings = {}, key = null, variant = '') {
  const planOpts = sorted(Object.fromEntries(Object.entries(settings || {}).filter(([k]) => (STAGE[k] || 'plan') === 'plan' && k !== 'explanation')));
  return [
    explanation || 'teach',
    key ? `k:${key}` : '',
    Object.keys(planOpts).length ? JSON.stringify(planOpts) : '',
    variant,
    explanation === 'topic' ? `v${TOPIC_VERSION}` : '',
  ].filter(Boolean).join('|');
}
