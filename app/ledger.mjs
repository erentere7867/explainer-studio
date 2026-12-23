// How often a student uploads. Plans and the server's dollar cap (app/entitlements.mjs) decide what a student may spend.
import { openSqlite } from './sqlite.mjs';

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
  let lastPrune = 0;
  return {
    close,
    upload: (user, perHour = 5) => tx(() => {
      const now = Date.now(), since = now - 3600e3;
      if (now - lastPrune >= 600e3) { st.pruneUploads.run(since - 86400e3); lastPrune = now; }
      if (st.countUploads.get(user, since).n >= perHour) return false;
      st.insertUpload.run(user, now);
      return true;
    }),
  };
}
