// One-time move, safe to run again: lessons used to be written under the checkout's out/ and now live in the data
// folder (APP_DATA/out, next to the database that points at them). Moves the app's lesson folders there and points
// the lesson cache at their new place. Run with the app stopped (deploy/vps.sh does).
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../app/config.mjs';

const { ROOT, DATA, OUT } = loadConfig(), old = join(ROOT, 'out'), moved = [];
for (const name of existsSync(old) ? readdirSync(old) : []) {
  if (!/^job-[a-f0-9]{12}-/.test(name) || existsSync(join(OUT, name))) continue;
  mkdirSync(OUT, { recursive: true });
  renameSync(join(old, name), join(OUT, name));
  moved.push(name);
}
if (moved.length && existsSync(join(DATA, 'app.sqlite'))) {
  const db = new DatabaseSync(join(DATA, 'app.sqlite'));
  db.prepare('UPDATE lesson_cache SET plan_path = ? || substr(plan_path, ?) WHERE plan_path LIKE ?').run(`${OUT}/`, old.length + 2, `${old}/%`);
  db.close();
}
console.log(`lessons moved to ${OUT}: ${moved.length}`);
