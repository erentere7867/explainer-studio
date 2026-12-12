// Sends the sign-in code. 'outbox' (the default, for development and tests) writes each code to app-data/outbox.jsonl
// and the console instead of mailing it; a real sender is added here once one is chosen.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function createMailer({ mode = 'outbox', dataDir }) {
  if (mode === 'outbox') {
    return {
      real: false,
      async sendCode(to, code) {
        appendFileSync(join(dataDir, 'outbox.jsonl'), JSON.stringify({ to, code, at: Date.now() }) + '\n');
        console.log(`sign-in code for ${to}: ${code} (not mailed: APP_MAIL=outbox)`);
      },
    };
  }
  throw new Error(`APP_MAIL=${mode}: no such mail sender`);
}
