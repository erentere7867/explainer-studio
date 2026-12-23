// The database file and what the server itself keeps in it: accounts, uploads and their lessons, shared lessons, and what
// every model call cost. The student's memory, ideas, practice and conversation keep their own tables (their modules).
import { randomBytes } from 'node:crypto';
import { sameQuestion } from '../engine/shared/question.mjs';
import { safeJsonParse } from '../engine/shared/text.mjs';
import { openSqlite } from './sqlite.mjs';

const normEmail = (e) => String(e || '').trim().toLowerCase();
const utcDay = (ms = Date.now()) => Date.parse(new Date(ms).toISOString().slice(0, 10));
const pct = (xs, p, digits = 1) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(v.length * p))].toFixed(digits) : null; };

export function openAppDb(file, { dailyUsdCap = Infinity } = {}) {
  const { db, q, tx, checkpoint, close } = openSqlite(file, { cacheKb: 16000, mmapMb: 64, foreignKeys: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, password_hash TEXT, salt TEXT, plan TEXT NOT NULL DEFAULT 'free', role TEXT NOT NULL DEFAULT 'student', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, name TEXT, subject TEXT, status TEXT, rev INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, data_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS lesson_resume (job_id TEXT NOT NULL, part TEXT NOT NULL, t REAL NOT NULL, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (job_id, part));
    CREATE TABLE IF NOT EXISTS shared_lessons (key TEXT PRIMARY KEY, exact TEXT NOT NULL, loose TEXT NOT NULL, words TEXT NOT NULL, style TEXT NOT NULL, voice TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', job TEXT NOT NULL DEFAULT '', private INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 1, used_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_shared_exact ON shared_lessons(exact, style);
    CREATE INDEX IF NOT EXISTS idx_shared_loose ON shared_lessons(loose, style);
    CREATE TABLE IF NOT EXISTS usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL, job_id TEXT, part TEXT, model TEXT, input_tokens INTEGER DEFAULT 0, cached_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, thinking_tokens INTEGER DEFAULT 0, usd REAL DEFAULT 0, from_cache INTEGER DEFAULT 0, ms INTEGER DEFAULT 0, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_usage_user_at ON usage_events(user_id, at);
    CREATE TABLE IF NOT EXISTS lesson_runs (job_id TEXT NOT NULL, part TEXT NOT NULL, user_id TEXT NOT NULL, style TEXT, first_board REAL, last_board REAL, stall REAL, boards INTEGER, held INTEGER, dropped INTEGER, fallbacks INTEGER, repairs INTEGER, checks INTEGER, unchecked INTEGER, usd REAL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS extract_cache (sha256 TEXT PRIMARY KEY, data_json TEXT NOT NULL, created_at INTEGER NOT NULL);`);
  // Numbered schema changes, each run once in order; PRAGMA user_version records how many have run.
  const MIGRATIONS = [
    // 1. Sessions keep only a hash of their token (and every old session ends); sign-in by email code, Google or Apple;
    //    plans come from subscriptions, cached on the user with the paid period's end.
    `DROP TABLE IF EXISTS sessions;
     CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
     CREATE INDEX idx_sessions_user ON sessions(user_id);
     CREATE INDEX idx_sessions_expires ON sessions(expires_at);
     CREATE TABLE identities (provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, PRIMARY KEY (provider, subject));
     CREATE INDEX idx_identities_user ON identities(user_id);
     ALTER TABLE users ADD COLUMN plan_until INTEGER;
     UPDATE users SET plan = 'free' WHERE role != 'owner';
     CREATE TABLE subscriptions (provider TEXT NOT NULL, ref TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, plan TEXT NOT NULL, status TEXT NOT NULL, period_end INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (provider, ref));
     CREATE INDEX idx_subscriptions_user ON subscriptions(user_id);
     CREATE INDEX idx_usage_at ON usage_events(at);`,
    // 2. What a student studies for, how long a day, and the weekdays they take off. The table is memory.mjs's own.
    `CREATE TABLE IF NOT EXISTS student_profile (user_id TEXT PRIMARY KEY, level TEXT NOT NULL DEFAULT '', year INTEGER, major TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'en', onboarded_at INTEGER, updated_at INTEGER NOT NULL);
     ALTER TABLE student_profile ADD COLUMN goal TEXT NOT NULL DEFAULT '';
     ALTER TABLE student_profile ADD COLUMN minutes INTEGER;
     ALTER TABLE student_profile ADD COLUMN rest TEXT NOT NULL DEFAULT '';`,
  ];
  for (let v = q('PRAGMA user_version').get().user_version; v < MIGRATIONS.length; v++) tx(() => { db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); });

  let day = -1, dayUsd = 0; // what the whole server has spent since UTC midnight
  const st = {
    upsertOwner: q("INSERT INTO users (id, email, name, plan, role, created_at, updated_at) VALUES ('owner', ?1, 'Owner', 'owner', 'owner', ?2, ?2) ON CONFLICT(id) DO UPDATE SET email = ?1, plan = 'owner', role = 'owner', updated_at = ?2"),
    endOwnerSessions: q("DELETE FROM sessions WHERE user_id = 'owner'"),
    getUserById: q('SELECT * FROM users WHERE id = ?'),
    getUserByEmail: q('SELECT * FROM users WHERE email = ?'),
    insertUser: q('INSERT INTO users (id, email, name, password_hash, salt, plan, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    setUserPlan: q('UPDATE users SET plan = ?, plan_until = ?, updated_at = ? WHERE id = ?'),
    setUserName: q('UPDATE users SET name = ?, updated_at = ? WHERE id = ?'),
    setUserPassword: q('UPDATE users SET password_hash = ?, salt = ?, updated_at = ? WHERE id = ?'),
    insertSession: q('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    getSession: q('SELECT s.expires_at, u.id, u.email, u.name, u.plan, u.plan_until, u.role, (u.password_hash IS NOT NULL) AS has_password, u.created_at, u.updated_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'),
    deleteSession: q('DELETE FROM sessions WHERE token_hash = ?'),
    deleteOtherSessions: q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?'),
    getIdentity: q('SELECT u.* FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.subject = ?'),
    addIdentity: q('INSERT OR IGNORE INTO identities (provider, subject, user_id, created_at) VALUES (?, ?, ?, ?)'),
    // A provider's events can arrive late or twice: an older one never overwrites a newer one.
    upsertSubscription: q('INSERT INTO subscriptions (provider, ref, user_id, plan, status, period_end, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(provider, ref) DO UPDATE SET plan = excluded.plan, status = excluded.status, period_end = excluded.period_end, updated_at = excluded.updated_at WHERE excluded.updated_at >= subscriptions.updated_at'),
    subscriptionsOf: q('SELECT provider, ref, plan, status, period_end AS periodEnd, updated_at AS updatedAt FROM subscriptions WHERE user_id = ?'),
    spentSince: q('SELECT COALESCE(SUM(usd), 0) AS usd FROM usage_events WHERE from_cache = 0 AND at >= ?'),
    pruneSessions: q('DELETE FROM sessions WHERE expires_at <= ?'),
    putJob: q("INSERT INTO jobs (id, user_id, title, name, subject, status, rev, created_at, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, name=excluded.name, subject=excluded.subject, status=excluded.status, rev=excluded.rev, updated_at=excluded.updated_at, data_json=excluded.data_json"),
    jobs: q('SELECT user_id, data_json FROM jobs ORDER BY created_at DESC'), dropJob: q('DELETE FROM jobs WHERE id = ?'),
    putResume: q('INSERT INTO lesson_resume (job_id, part, t, at, done) VALUES (?, ?, ?, ?, ?) ON CONFLICT(job_id, part) DO UPDATE SET t=excluded.t, at=excluded.at, done=excluded.done'),
    resumes: q('SELECT job_id, part, t, at, done FROM lesson_resume'), dropResumes: q('DELETE FROM lesson_resume WHERE job_id = ?'),
    share: q('INSERT OR REPLACE INTO shared_lessons (key, exact, loose, words, style, voice, title, job, private, uses, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)'),
    sharedExact: q('SELECT * FROM shared_lessons WHERE exact = ? AND style = ? ORDER BY uses DESC'), sharedLoose: q("SELECT * FROM shared_lessons WHERE loose = ? AND loose != '' AND style = ? ORDER BY uses DESC"),
    sharedUsed: q('UPDATE shared_lessons SET uses = uses + 1, used_at = ? WHERE key = ?'), sharedGet: q('SELECT * FROM shared_lessons WHERE key = ?'), sharedKeys: q('SELECT key FROM shared_lessons'), sharedDrop: q('DELETE FROM shared_lessons WHERE key = ?'),
    sharedOld: q('SELECT key FROM shared_lessons ORDER BY used_at DESC LIMIT -1 OFFSET ?'), sharedPrivate: q('SELECT key FROM shared_lessons WHERE job = ? AND private = 1'),
    getRead: q('SELECT data_json FROM extract_cache WHERE sha256 = ?'), putRead: q('INSERT OR REPLACE INTO extract_cache (sha256, data_json, created_at) VALUES (?, ?, ?)'),
    pruneReads: q('DELETE FROM extract_cache WHERE created_at < ? OR sha256 NOT IN (SELECT sha256 FROM extract_cache ORDER BY created_at DESC LIMIT 500)'),
    use: q('INSERT INTO usage_events (user_id, kind, job_id, part, model, input_tokens, cached_tokens, output_tokens, thinking_tokens, usd, from_cache, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    month: q("SELECT COALESCE(SUM(usd), 0) AS usd, COALESCE(SUM(kind = 'lesson' AND from_cache = 0), 0) AS lessons, COALESCE(SUM(kind = 'lesson' AND from_cache = 1), 0) AS shared, COALESCE(SUM(kind = 'agent' AND at >= ?), 0) AS turns FROM usage_events WHERE user_id = ? AND at >= ?"),
    unlinkUsage: q('UPDATE usage_events SET job_id = NULL, part = NULL WHERE job_id = ?'),
    usageOf: q('SELECT kind, model, input_tokens, cached_tokens, output_tokens, usd, from_cache, ms, at FROM usage_events WHERE user_id = ? ORDER BY id DESC LIMIT ?'),
    run: q('INSERT INTO lesson_runs (job_id, part, user_id, style, first_board, last_board, stall, boards, held, dropped, fallbacks, repairs, checks, unchecked, usd, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    runs: q('SELECT * FROM lesson_runs WHERE at >= ? ORDER BY at DESC LIMIT 5000'),
    stages: q('SELECT kind, COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(cached_tokens) AS cached, SUM(output_tokens) AS output, SUM(usd) AS usd, AVG(ms) AS ms FROM usage_events WHERE at >= ? AND from_cache = 0 GROUP BY kind ORDER BY usd DESC'),
  };

  return {
    db, checkpoint, close,
    /** The owner account belongs to whoever signs in with ownerEmail; with none set, nobody can sign in as the owner. */
    ensureOwner(ownerEmail = '') {
      const email = normEmail(ownerEmail) || null, before = st.getUserById.get('owner');
      const taken = email && st.getUserByEmail.get(email);
      if (taken && taken.id !== 'owner') throw new Error(`${email} already belongs to a student account; pick another owner email`);
      st.upsertOwner.run(email, Date.now());
      if (before && before.email !== email) st.endOwnerSessions.run();
      return st.getUserById.get('owner');
    },
    getUserById: (id) => st.getUserById.get(String(id || '')) || null,
    getUserByEmail: (email) => { const c = normEmail(email); return c ? st.getUserByEmail.get(c) || null : null; },
    createUser({ id = randomBytes(8).toString('hex'), email, name }) {
      const now = Date.now(), clean = normEmail(email);
      st.insertUser.run(id, clean, String(name || '').trim().slice(0, 60) || clean.split('@')[0], null, null, 'free', 'student', now, now);
      return st.getUserById.get(id);
    },
    userByIdentity: (provider, subject) => st.getIdentity.get(provider, subject) || null,
    addIdentity: (provider, subject, userId) => st.addIdentity.run(provider, subject, userId, Date.now()),
    upsertSubscription: (e) => st.upsertSubscription.run(e.provider, e.ref, e.userId, e.plan, e.status, e.periodEnd, e.at),
    subscriptionsOf: (userId) => st.subscriptionsOf.all(userId),
    /** Has the whole server spent its daily AI budget (dollars, since UTC midnight)? */
    overDailyBudget() {
      if (utcDay() !== day) { day = utcDay(); dayUsd = Number(st.spentSince.get(day).usd) || 0; }
      return dayUsd >= dailyUsdCap;
    },

    /** Every table that keeps a student's rows (by a user_id or user column), found from the schema so none is missed. */
    userTables() {
      return q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
        .map(({ name }) => ({ name, col: q(`PRAGMA table_info(${name})`).all().find((c) => c.name === 'user_id' || c.name === 'user')?.name }))
        .filter((t) => t.col && t.name !== 'users');
    },
    exportUser(userId) {
      const out = { user: st.getUserById.get(userId) };
      delete out.user?.password_hash; delete out.user?.salt;
      for (const t of this.userTables()) if (t.name !== 'sessions') out[t.name] = q(`SELECT * FROM ${t.name} WHERE ${t.col} = ?`).all(userId);
      return out;
    },
    /** Removes a student and every row of theirs (their uploads' files are removed by the job manager first). */
    deleteUser(userId) {
      if (userId === 'owner') throw Object.assign(new Error('the owner account cannot be deleted'), { status: 400 });
      const tables = this.userTables();
      tx(() => {
        for (const t of tables) q(`DELETE FROM ${t.name} WHERE ${t.col} = ?`).run(userId);
        q('DELETE FROM users WHERE id = ?').run(userId);
      });
    },
    /** The plan cache that entitlements read; only the billing layer writes it, with the paid period's end. */
    setUserPlan: (id, plan, until = null) => { st.setUserPlan.run(plan, until, Date.now(), id); return st.getUserById.get(id) || null; },
    setUserName: (id, name) => { st.setUserName.run(name, Date.now(), id); return st.getUserById.get(id) || null; },
    setUserPassword: (id, passwordHash, salt) => { st.setUserPassword.run(passwordHash, salt, Date.now(), id); return st.getUserById.get(id) || null; },

    createSession: ({ tokenHash, userId, expiresAt }) => st.insertSession.run(tokenHash, userId, Date.now(), expiresAt),
    /** The signed-in user for a session, or null once it has expired. */
    sessionUser(tokenHash) {
      const row = tokenHash && st.getSession.get(tokenHash);
      if (!row) return null;
      if (row.expires_at <= Date.now()) { st.deleteSession.run(tokenHash); return null; }
      const { expires_at, ...user } = row;
      return user;
    },
    deleteSession: (tokenHash) => { if (tokenHash) st.deleteSession.run(tokenHash); },
    deleteOtherSessions: (userId, keepTokenHash) => st.deleteOtherSessions.run(userId, keepTokenHash || ''),
    pruneSessions: () => st.pruneSessions.run(Date.now()),

    putJob(job) {
      const now = Date.now();
      st.putJob.run(job.id, job.userId || 'owner', job.title ?? null, job.name ?? null, job.subject ?? null, job.status ?? null, Number(job.rev) || 1, Number(job.created) || now, now, JSON.stringify(job));
    },
    jobs: () => st.jobs.all().map((r) => ({ ...safeJsonParse(r.data_json, {}), userId: r.user_id })).filter((j) => j.id),
    dropJob: (id) => tx(() => { st.dropJob.run(id); st.dropResumes.run(id); st.unlinkUsage.run(id); }),
    putResume: (job, part, { t = 0, at = Date.now(), done = false }) => st.putResume.run(job, part, t, at, done ? 1 : 0),
    resumes: () => st.resumes.all(),

    /** What reading an upload gave, by the hash of its bytes. */
    readBefore: (sha) => safeJsonParse(st.getRead.get(sha)?.data_json, null),
    keepRead: (sha, data) => st.putRead.run(sha, JSON.stringify(data), Date.now()),

    /** A finished lesson every student at its level can be given. `private`: made from an upload, dropped with it. */
    share: ({ key, fp, style, voice, title = '', job = '', isPrivate = false }) => st.share.run(key, fp.exact, fp.loose || '', JSON.stringify(fp.words || []), style, voice, title, job, isPrivate ? 1 : 0, Date.now()),
    /** Shared lessons for this question or idea at this style, the asked voice first. */
    sharedFor({ fp, style, voice }) {
      let rows = st.sharedExact.all(fp.exact, style);
      if (!rows.length && fp.loose) rows = st.sharedLoose.all(fp.loose, style).filter((r) => sameQuestion(fp, { exact: r.exact, loose: r.loose, words: safeJsonParse(r.words, []) }));
      return rows.sort((a, b) => (b.voice === voice) - (a.voice === voice));
    },
    shared: (key) => st.sharedGet.get(key),
    sharedUsed: (key) => st.sharedUsed.run(Date.now(), key),
    sharedKeys: () => new Set(st.sharedKeys.all().map((r) => r.key)),
    dropPrivateShares(jobs) { const keys = jobs.flatMap((id) => st.sharedPrivate.all(id).map((r) => r.key)); for (const k of keys) st.sharedDrop.run(k); return keys; },
    /** Keeps the shared lessons used most recently, and a month of reads. */
    pruneCaches(maxLessons = 3000) { const old = st.sharedOld.all(maxLessons); for (const { key } of old) st.sharedDrop.run(key); st.pruneReads.run(Date.now() - 30 * 86400e3); },

    recordUsage({ userId, kind, jobId = null, part = null, model = null, usage = null, fromCache = 0, ms = 0, at = Date.now() }) {
      const u = usage || {}, usd = Number(u.cost ?? u.usd) || 0;
      st.use.run(String(userId || 'owner'), kind, jobId, part, model, u.input || 0, u.cached || 0, u.output || 0, u.thinking || 0, usd, fromCache ? 1 : 0, Math.round(ms) || 0, at);
      if (utcDay(at) === day) dayUsd += usd;
    },
    /** This month's lessons, turns today and spend: what a plan's limits are checked against. */
    usageSummary(userId, { monthStart = 0, dayStart = 0 } = {}) {
      const r = st.month.get(dayStart, String(userId), monthStart);
      return { lessonsMonth: r.lessons, sharedMonth: r.shared, turnsDay: r.turns, usdMonth: r.usd };
    },
    listUsageEvents: (userId, limit = 50) => st.usageOf.all(String(userId), limit),
    recordLessonRun({ jobId, part, userId, style, firstBoard = null, summary, at = Date.now() }) {
      const boards = (summary.boards || []).filter(Boolean), stages = (summary.calls || []).map((c) => c.stage), n = (k) => (summary[k] || []).length;
      st.run.run(jobId, part, userId, style || null, firstBoard, boards.at(-1)?.ready ?? null, summary.stall?.midLesson ?? null, boards.length, n('held'), n('dropped'), n('fallback'),
        stages.filter((s) => /repair$/.test(s)).length, stages.filter((s) => s === 'check').length, n('unchecked'), summary.cost?.total ?? null, at);
    },
    /** For the owner: what each kind of call costs, how lessons went, and the boards where students get stuck. */
    metrics(since = 0) {
      const stages = st.stages.all(since).map((r) => ({ ...r, cachedPct: r.input ? Math.round((100 * r.cached) / r.input) : 0, usd: +r.usd.toFixed(5), ms: Math.round(r.ms) })), runs = st.runs.all(since), sum = (k) => runs.reduce((a, r) => a + (r[k] || 0), 0);
      return { usd: +stages.reduce((a, s) => a + s.usd, 0).toFixed(5), stages, shared: st.sharedKeys.all().length,
        lessons: { made: runs.length, firstBoard: pct(runs.map((r) => r.first_board), 0.5), waited: runs.filter((r) => r.stall > 0.5).length, usd: pct(runs.map((r) => r.usd), 0.5, 5), repairs: sum('repairs'), dropped: sum('dropped') },
        stuck: q("SELECT json_extract(data, '$.lesson') AS lesson, json_extract(data, '$.board') AS board, COUNT(DISTINCT user) AS students FROM events WHERE kind = 'stuck' AND at >= ? AND json_extract(data, '$.lesson') IS NOT NULL GROUP BY 1, 2 ORDER BY students DESC LIMIT 10").all(since) };
    },
  };
}
