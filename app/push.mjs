// Web Push: a study reminder reaches the student's devices even when no page is open (the iPad Home Screen app
// included). Production passes the VAPID key pair from env so database backups never carry the private key; without env
// keys (dev/tests), a pair is made once and kept in app.sqlite. A subscription the push service no longer knows (404 or
// 410) is dropped. Delivery never throws: a reminder that cannot be pushed still reached any open page.
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { httpError } from './http.mjs';
import { openSqlite } from './sqlite.mjs';

const MAX_PER_USER = 10;

export function openPush(dbArg, { send = sendNotification, log = console.log, vapid = null, subject = '' } = {}) {
  const { db, q } = openSqlite(dbArg);
  db.exec(`CREATE TABLE IF NOT EXISTS push_keys (id INTEGER PRIMARY KEY CHECK (id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, keys_json TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id, created_at);`);
  let keys;
  if (vapid?.publicKey && vapid?.privateKey) {
    keys = { publicKey: vapid.publicKey, privateKey: vapid.privateKey };
    q('DELETE FROM push_keys').run();
  } else {
    keys = q('SELECT public_key AS publicKey, private_key AS privateKey FROM push_keys WHERE id = 1').get();
    if (!keys) {
      keys = generateVAPIDKeys();
      q('INSERT INTO push_keys (id, public_key, private_key) VALUES (1, ?, ?)').run(keys.publicKey, keys.privateKey);
    }
  }
  const vapidDetails = { subject: subject || process.env.APP_PUSH_SUBJECT || 'mailto:noreply@grademaxx.app', publicKey: keys.publicKey, privateKey: keys.privateKey };
  const st = {
    put: q('INSERT INTO push_subscriptions (endpoint, user_id, keys_json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys_json = excluded.keys_json'),
    of: q('SELECT endpoint, keys_json FROM push_subscriptions WHERE user_id = ? ORDER BY created_at'),
    drop: q('DELETE FROM push_subscriptions WHERE endpoint = ?'),
    dropMine: q('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?'),
    oldest: q('DELETE FROM push_subscriptions WHERE endpoint IN (SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?)'),
  };

  return {
    publicKey: keys.publicKey,
    /** A browser's PushSubscription (its toJSON()) for this student; the oldest go past the per-student limit. */
    subscribe(uid, sub) {
      const endpoint = String(sub?.endpoint || ''), { p256dh, auth } = sub?.keys || {};
      if (!/^https:\/\/\S+$/.test(endpoint) || endpoint.length > 2000 || typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) throw httpError(400, 'not a push subscription');
      st.put.run(endpoint, uid, JSON.stringify({ p256dh, auth }), Date.now());
      st.oldest.run(uid, MAX_PER_USER);
    },
    unsubscribe: (uid, endpoint) => st.dropMine.run(uid, String(endpoint || '')).changes > 0,
    /** Sends `{ title, body, url, tag }` to every device of the student; resolves with how many took it. */
    async notify(uid, message) {
      const subs = st.of.all(uid);
      const sent = await Promise.all(subs.map(({ endpoint, keys_json: k }) => send({ endpoint, keys: JSON.parse(k) }, JSON.stringify(message), { vapidDetails, TTL: 12 * 3600 })
        .then(() => 1, (e) => {
          if (e.statusCode === 404 || e.statusCode === 410) st.drop.run(endpoint);
          else log(`push to ${new URL(endpoint).host} failed: ${e.statusCode || ''} ${e.body || e.message}`.trim());
          return 0;
        })));
      return sent.reduce((a, b) => a + b, 0);
    },
  };
}
