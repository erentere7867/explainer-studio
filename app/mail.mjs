// Sends the sign-in code. 'outbox' (the default, for development and tests) writes each code to app-data/outbox.jsonl
// and the console instead of mailing it. 'cloudflare' sends through Cloudflare Email Service (CF_ACCOUNT_ID,
// CF_EMAIL_TOKEN, and APP_MAIL_FROM on a domain set up for sending there).
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function createMailer({ mode = 'outbox', dataDir, from = '', env = process.env }) {
  if (mode === 'outbox') {
    return {
      real: false,
      async sendCode(to, code) {
        appendFileSync(join(dataDir, 'outbox.jsonl'), JSON.stringify({ to, code, at: Date.now() }) + '\n');
        console.log(`sign-in code for ${to}: ${code} (not mailed: APP_MAIL=outbox)`);
      },
    };
  }
  if (mode === 'cloudflare') {
    const { CF_ACCOUNT_ID: account, CF_EMAIL_TOKEN: token } = env;
    if (!account || !token || !from) throw new Error('APP_MAIL=cloudflare needs CF_ACCOUNT_ID, CF_EMAIL_TOKEN and APP_MAIL_FROM');
    return {
      real: true,
      async sendCode(to, code) {
        const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15e3),
          body: JSON.stringify({ from, to, subject: `${code} is your Explainer Studio code`,
            text: `Your sign-in code is ${code}. It works for 10 minutes.\n\nIf you didn't ask for it, you can ignore this email.` }),
        });
        if (!res.ok) throw Object.assign(new Error('The code could not be sent. Try again in a minute.'), { status: 502, detail: await res.text().catch(() => '') });
      },
    };
  }
  throw new Error(`APP_MAIL=${mode}: no such mail sender`);
}
