// Study agent conversation threads and message history in SQLite.
import { randomBytes } from 'node:crypto';
import { clip, openSqlite } from './sqlite.mjs';

export const MAX_THREADS = 40;

export function openThreads(dbArg) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_threads (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', context_snapshot TEXT NOT NULL DEFAULT '', model_from INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_agent_threads_user ON agent_threads(user_id, updated_at);
    CREATE TABLE IF NOT EXISTS agent_messages (thread_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread_id, seq));`);
  if (!q('PRAGMA table_info(agent_threads)').all().some((c) => c.name === 'context_snapshot')) {
    db.exec("ALTER TABLE agent_threads ADD COLUMN context_snapshot TEXT NOT NULL DEFAULT ''");
  }
  const st = {
    list: q('SELECT id, title, updated_at AS at FROM agent_threads WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?'),
    get: q('SELECT id, title, summary, context_snapshot AS contextSnapshot, model_from AS modelFrom, created_at AS created, updated_at AS at FROM agent_threads WHERE user_id = ? AND id = ?'),
    add: q("INSERT INTO agent_threads (id, user_id, title, context_snapshot, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)"),
    touch: q('UPDATE agent_threads SET updated_at = ? WHERE id = ?'),
    window: q("UPDATE agent_threads SET model_from = ?, summary = ?, context_snapshot = '' WHERE id = ?"),
    setContext: q('UPDATE agent_threads SET context_snapshot = ? WHERE id = ?'),
    drop: q('DELETE FROM agent_threads WHERE user_id = ? AND id = ?'),
    dropMessages: q('DELETE FROM agent_messages WHERE thread_id = ?'),
    old: q('SELECT id FROM agent_threads WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ?'),
    messages: q('SELECT seq, body, at FROM agent_messages WHERE thread_id = ? ORDER BY seq'),
    cut: q('DELETE FROM agent_messages WHERE thread_id = ? AND seq >= ?'),
    last: q('SELECT COALESCE(MAX(seq), -1) AS n FROM agent_messages WHERE thread_id = ?'),
    put: q('INSERT OR REPLACE INTO agent_messages (thread_id, seq, body, at) VALUES (?, ?, ?, ?)'),
  };
  const remove = (uid, id) => tx(() => { if (!st.drop.run(uid, id).changes) return false; st.dropMessages.run(id); return true; });

  return {
    list: (uid, limit = 20) => st.list.all(uid, limit),
    create(uid, title) {
      const id = randomBytes(6).toString('hex'), now = Date.now();
      st.add.run(id, uid, clip(title, 80), now, now);
      return st.get.get(uid, id);
    },
    prune(uid) { for (const old of st.old.all(uid, MAX_THREADS)) remove(uid, old.id); },
    get(uid, id) {
      const t = st.get.get(uid, id);
      return t ? { ...t, messages: st.messages.all(id).map((r) => ({ ...JSON.parse(r.body), seq: r.seq, at: r.at })) } : null;
    },
    save(id, messages) {
      if (!messages.length) return;
      tx(() => {
        let n = st.last.get(id).n, now = Date.now();
        for (const { seq, at, ...m } of messages) st.put.run(id, seq ?? ++n, JSON.stringify(m), now);
        st.touch.run(now, id);
      });
    },
    setWindow: (id, modelFrom, summary) => { st.window.run(modelFrom, clip(summary, 1200), id); },
    setContext: (id, snapshot) => { st.setContext.run(String(snapshot || ''), id); },
    cut: (id, seq) => { st.cut.run(id, seq); },
    remove,
  };
}
