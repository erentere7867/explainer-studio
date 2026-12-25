// Questions to a model whose answer is the same for everybody: asked once, then kept in the database.
import { complete, parseJsonAnswer } from '../engine/ai/provider.mjs';
import { safeJsonParse } from '../engine/shared/text.mjs';
import { openSqlite } from './sqlite.mjs';

export function openKept(dbArg, { llm, onUsage = () => {} }) {
  const { db, q } = openSqlite(dbArg);
  db.exec('CREATE TABLE IF NOT EXISTS curriculum (key TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL);');
  const st = { get: q('SELECT body FROM curriculum WHERE key = ?'), put: q('INSERT OR REPLACE INTO curriculum (key, body, at) VALUES (?, ?, ?)') }, flights = new Map();
  const get = (key) => safeJsonParse(st.get.get(key)?.body, null), put = (key, body) => st.put.run(key, JSON.stringify(body), Date.now());
  return {
    get, put,
    /** One question to the model, answered with a JSON object. */
    async ask(uid, stage, system, content, effort = 'none') {
      const r = await complete(llm, { stage, system, json: true, effort, maxTokens: effort === 'none' ? 3000 : 8000, messages: [{ role: 'user', content }] });
      onUsage({ userId: uid, kind: stage, model: llm, usage: r.usage, ms: r.ms });
      return parseJsonAnswer(r.text);
    },
    /** What is kept under this key; the first to want it has it made. Two who ask at once wait for the same answer. */
    once(key, make) {
      const had = get(key);
      if (had) return Promise.resolve(had);
      if (!flights.has(key)) flights.set(key, make().then((body) => { if (body) put(key, body); return body; }).finally(() => flights.delete(key)));
      return flights.get(key);
    },
  };
}
