// Shared SQLite helper (node:sqlite) and text clipper used across app stores.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openSqlite(fileOrDb, { cacheKb = 8000, mmapMb = 32, foreignKeys = false } = {}) {
  const ownsDb = typeof fileOrDb === 'string';
  if (ownsDb && fileOrDb !== ':memory:') mkdirSync(dirname(fileOrDb), { recursive: true });
  const db = ownsDb ? new DatabaseSync(fileOrDb) : fileOrDb;
  if (ownsDb) {
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY; PRAGMA cache_size = -${cacheKb}; PRAGMA mmap_size = ${mmapMb * 1048576};${foreignKeys ? ' PRAGMA foreign_keys = ON;' : ''}`);
  }
  const q = (sql) => db.prepare(sql);
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const checkpoint = () => { if (ownsDb) try { db.exec('PRAGMA wal_checkpoint(PASSIVE)'); } catch {} };
  const close = () => { if (ownsDb) db.close(); };
  return { db, ownsDb, q, tx, checkpoint, close };
}

export const clip = (s, max, ellipsis = false) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return ellipsis && t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t.slice(0, max);
};
