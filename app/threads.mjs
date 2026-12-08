// The conversations with the study agent: each a thread of one student, holding its messages in the order they were
// said, exactly as the model was sent them (so the next request repeats the last one's start and is billed as cached),
// with what was shown beside them (cards, a question's choices) kept on the message.
import { randomBytes } from 'node:crypto';

export const MAX_THREADS = 40;
const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function openThreads(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_threads (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
      model_from INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_threads_user ON agent_threads(user_id, updated_at);
    CREATE TABLE IF NOT EXISTS agent_messages (
      thread_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread_id, seq)
    );
  `);
  const q = (sql) => db.prepare(sql);
  const st = {
    list: q('SELECT id, title, updated_at AS at FROM agent_threads WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?'),
    get: q('SELECT id, title, summary, model_from AS modelFrom, created_at AS created, updated_at AS at FROM agent_threads WHERE user_id = ? AND id = ?'),
    add: q('INSERT INTO agent_threads (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'),
    touch: q('UPDATE agent_threads SET updated_at = ? WHERE id = ?'),
    window: q('UPDATE agent_threads SET model_from = ?, summary = ? WHERE id = ?'),
    drop: q('DELETE FROM agent_threads WHERE user_id = ? AND id = ?'),
    dropMessages: q('DELETE FROM agent_messages WHERE thread_id = ?'),
    old: q('SELECT id FROM agent_threads WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ?'),
    messages: q('SELECT seq, body, at FROM agent_messages WHERE thread_id = ? ORDER BY seq'),
    cut: q('DELETE FROM agent_messages WHERE thread_id = ? AND seq >= ?'),
    last: q('SELECT COALESCE(MAX(seq), -1) AS n FROM agent_messages WHERE thread_id = ?'),
    put: q('INSERT OR REPLACE INTO agent_messages (thread_id, seq, body, at) VALUES (?, ?, ?, ?)'),
  };
  const tx = (f) => { db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const remove = (uid, id) => tx(() => { if (!st.drop.run(uid, id).changes) return false; st.dropMessages.run(id); return true; });

  return {
    /** The student's threads, the one last used first: [{ id, title, at }]. */
    list: (uid, limit = 20) => st.list.all(uid, limit),
    /** A new thread, named after what the student first said. */
    create(uid, title) {
      const id = randomBytes(6).toString('hex'), now = Date.now();
      st.add.run(id, uid, line(title, 80), now, now);
      return st.get.get(uid, id);
    },
    /** Drops the student's oldest threads once there are more than MAX_THREADS. */
    prune(uid) { for (const old of st.old.all(uid, MAX_THREADS)) remove(uid, old.id); },
    /** A thread with its messages ([{ seq, at, ...message }]); null when it is not this student's. */
    get(uid, id) {
      const thread = st.get.get(uid, id);
      return thread ? { ...thread, messages: st.messages.all(id).map((r) => ({ ...JSON.parse(r.body), seq: r.seq, at: r.at })) } : null;
    },
    /** Adds messages to the end of a thread, and writes again the ones given with a `seq` (a question now answered). */
    save(id, messages) {
      if (!messages.length) return;
      tx(() => {
        let n = st.last.get(id).n;
        const now = Date.now();
        for (const { seq, at, ...m } of messages) st.put.run(id, seq ?? ++n, JSON.stringify(m), now);
        st.touch.run(now, id);
      });
    },
    /** From which message on the model is sent the thread, and the summary of what came before. */
    setWindow: (id, modelFrom, summary) => { st.window.run(modelFrom, line(summary, 1200), id); },
    /** Takes back the messages from `seq` on (a message the model never answered). */
    cut: (id, seq) => { st.cut.run(id, seq); },
    remove,
  };
}
