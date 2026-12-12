// For tests and benchmarks: signs in to a running server by email code, reading the code from its outbox (APP_MAIL=outbox).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export async function signIn(base, email, dataDir) {
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const started = await post('/api/auth/email/start', { email });
  if (!started.ok) throw new Error(`sign-in code for ${email}: ${started.status} ${await started.text()}`);
  const mail = readFileSync(join(dataDir, 'outbox.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).findLast((m) => m.to === email.toLowerCase());
  const done = await post('/api/auth/email/verify', { email, code: mail?.code });
  if (!done.ok) throw new Error(`sign in as ${email}: ${done.status} ${await done.text()}`);
  return done.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
}
