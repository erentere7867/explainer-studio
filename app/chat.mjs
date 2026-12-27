// The student's one conversation with the agent. Every message is kept; the model is shown the current window: a card about
// the student, then the messages since the last wrap-up, whose summary the next card carries.
import { safeJsonParse } from '../engine/shared/text.mjs';
import { openSqlite } from './sqlite.mjs';

const KEEP = 1500;

export function openChat(dbArg) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec(`CREATE TABLE IF NOT EXISTS chat (user TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (user, seq));
    CREATE TABLE IF NOT EXISTS chat_picture (user TEXT PRIMARY KEY, seq INTEGER NOT NULL, file TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chat_window (user TEXT PRIMARY KEY, start INTEGER NOT NULL DEFAULT 0, summary TEXT NOT NULL DEFAULT '', card TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL DEFAULT 0);`);
  const st = {
    from: q('SELECT seq, at, body FROM chat WHERE user = ? AND seq >= ? ORDER BY seq'), recent: q('SELECT seq, at, body FROM chat WHERE user = ? ORDER BY seq DESC LIMIT ?'),
    last: q('SELECT COALESCE(MAX(seq), -1) AS n FROM chat WHERE user = ?'), put: q('INSERT OR REPLACE INTO chat (user, seq, at, body) VALUES (?, ?, ?, ?)'),
    cut: q('DELETE FROM chat WHERE user = ? AND seq >= ?'), prune: q('DELETE FROM chat WHERE user = ? AND seq <= ?'), clear: q('DELETE FROM chat WHERE user = ?'),
    window: q('SELECT start, summary, card, at FROM chat_window WHERE user = ?'), clearWindow: q('DELETE FROM chat_window WHERE user = ?'),
    setWindow: q('INSERT OR REPLACE INTO chat_window (user, start, summary, card, at) VALUES (?, ?, ?, ?, ?)'),
    picture: q('SELECT seq, file FROM chat_picture WHERE user = ?'), setPicture: q('INSERT OR REPLACE INTO chat_picture (user, seq, file) VALUES (?, ?, ?)'), dropPicture: q('DELETE FROM chat_picture WHERE user = ?'),
    idle: q('SELECT w.user FROM chat_window w WHERE w.at < ? AND (SELECT COUNT(*) FROM chat c WHERE c.user = w.user AND c.seq >= w.start) >= 4'),
  };
  const read = (r) => ({ ...safeJsonParse(r.body, {}), seq: r.seq, at: r.at });
  const window = (user) => { const w = st.window.get(user) || { start: 0, summary: '', card: '', at: 0 }; return { ...w, messages: st.from.all(user, w.start).map(read) }; };
  return {
    window,
    recent: (user, n = 300) => st.recent.all(user, n).reverse().map(read),
    /** Adds messages, or writes one again in its place when it already has a `seq`. */
    save(user, messages) {
      tx(() => {
        let n = st.last.get(user).n;
        const now = Date.now(), w = st.window.get(user) || { start: 0, summary: '', card: '' };
        for (const { seq, at, ...m } of messages) st.put.run(user, seq ?? ++n, at ?? now, JSON.stringify(m));
        st.prune.run(user, n - KEEP);
        st.setWindow.run(user, w.start, w.summary, w.card, now);
      });
    },
    setWindow(user, patch) { const w = { ...window(user), ...patch }; st.setWindow.run(user, w.start, w.summary, w.card, w.at || Date.now()); },
    cut: (user, seq) => { st.cut.run(user, seq); },
    clear: (user) => tx(() => { st.clear.run(user); st.clearWindow.run(user); st.dropPicture.run(user); }),
    /** The last picture they sent, { seq, file }: the messages after it are about it too, until the window closes. */
    picture: (user) => { const r = st.picture.get(user); return r ? { seq: r.seq, file: JSON.parse(r.file) } : null; },
    setPicture: (user, seq, file) => { st.setPicture.run(user, seq, JSON.stringify(file)); }, dropPicture: (user) => { st.dropPicture.run(user); },
    /** Students who stopped writing before `at` and whose window holds something worth wrapping up. */
    idle: (at) => st.idle.all(at).map((r) => r.user),
    search(user, words, n = 6) {
      const want = [...new Set(String(words ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])];
      return st.recent.all(user, KEEP).map(read).map((m) => ({ at: m.at, who: m.role === 'user' || m.said ? 'student' : 'you', text: String(m.said || m.text || (m.role === 'tool' ? '' : m.content) || '') }))
        .map((m) => ({ ...m, hits: want.filter((w) => m.text.toLowerCase().includes(w)).length })).filter((m) => m.hits && m.hits >= Math.min(2, want.length))
        .sort((a, b) => b.hits - a.hits || b.at - a.at).slice(0, n).sort((a, b) => a.at - b.at);
    },
  };
}
