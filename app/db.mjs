// Unified SQLite store: users, sessions, jobs, resumes, lesson cache, question bank, and usage rollups.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sameQuestion } from '../engine/shared/question.mjs';
import { safeJsonParse } from '../engine/shared/text.mjs';
import { openSqlite } from './sqlite.mjs';

const normEmail = (e) => String(e || '').trim().toLowerCase();
const normConcepts = (list) => [...new Set((list || []).map((c) => String(c || '').trim().toLowerCase()).filter(Boolean))];
const FALLBACK_LESSON_USD = 0.015, FALLBACK_QUIZ_USD = 0.002;

const pct = (xs, p, digits = 2) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(digits) : null; };
/** Lesson health over finished lessons: when students got the first and last board, how often they waited mid-lesson,
 * how often a board was held back, dropped, replaced or went out unread by the check, and what a lesson cost. Overall and per style. */
function lessonHealth(rows) {
  const sum = (list) => ({
    lessons: list.length,
    firstBoard: { p50: pct(list.map((r) => r.first_board), 0.5), p90: pct(list.map((r) => r.first_board), 0.9) },
    lastBoard: { p50: pct(list.map((r) => r.last_board), 0.5), p90: pct(list.map((r) => r.last_board), 0.9) },
    stalled: list.filter((r) => r.stall > 0.5).length,
    held: list.reduce((a, r) => a + (r.held || 0), 0), dropped: list.reduce((a, r) => a + (r.dropped || 0), 0), fallbacks: list.reduce((a, r) => a + (r.fallbacks || 0), 0),
    repairs: list.reduce((a, r) => a + (r.repairs || 0), 0), checks: list.reduce((a, r) => a + (r.checks || 0), 0), unchecked: list.reduce((a, r) => a + (r.unchecked || 0), 0),
    usd: { p50: pct(list.map((r) => r.usd), 0.5, 5), p90: pct(list.map((r) => r.usd), 0.9, 5) },
  });
  const styles = [...new Set(rows.map((r) => r.style || 'unknown'))];
  return { ...sum(rows), byStyle: Object.fromEntries(styles.map((s) => [s, sum(rows.filter((r) => (r.style || 'unknown') === s))])) };
}

export function openAppDb(file, { dailyUsdCap = Infinity } = {}) {
  const { db, q, tx, checkpoint, close } = openSqlite(file, { cacheKb: 16000, mmapMb: 64, foreignKeys: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, password_hash TEXT, salt TEXT, plan TEXT NOT NULL DEFAULT 'free', role TEXT NOT NULL DEFAULT 'student', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, name TEXT, subject TEXT, status TEXT, rev INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, data_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS lesson_resume (job_id TEXT NOT NULL, part TEXT NOT NULL, t REAL NOT NULL, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (job_id, part));
    CREATE TABLE IF NOT EXISTS lesson_cache (key TEXT PRIMARY KEY, exact_fp TEXT NOT NULL, loose_fp TEXT NOT NULL, words_json TEXT NOT NULL, style TEXT NOT NULL, cache_version INTEGER NOT NULL, source_job TEXT NOT NULL, source_part TEXT NOT NULL, plan_path TEXT NOT NULL, audio_sig TEXT, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_exact ON lesson_cache(exact_fp, style, cache_version);
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_loose ON lesson_cache(loose_fp, style, cache_version);
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_source ON lesson_cache(source_job);
    CREATE TABLE IF NOT EXISTS question_bank (id TEXT PRIMARY KEY, source_key TEXT NOT NULL, concepts_json TEXT NOT NULL, level INTEGER NOT NULL, kind TEXT NOT NULL, language TEXT NOT NULL DEFAULT '', template_json TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_question_bank_source ON question_bank(source_key);
    CREATE INDEX IF NOT EXISTS idx_question_bank_level_uses ON question_bank(level, uses ASC, created_at DESC);
    CREATE TABLE IF NOT EXISTS question_bank_concepts (template_id TEXT NOT NULL, concept TEXT NOT NULL, PRIMARY KEY (template_id, concept), FOREIGN KEY(template_id) REFERENCES question_bank(id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS idx_qbc_concept ON question_bank_concepts(concept, template_id);
    CREATE TABLE IF NOT EXISTS usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL, job_id TEXT, part TEXT, model TEXT, input_tokens INTEGER DEFAULT 0, cached_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, thinking_tokens INTEGER DEFAULT 0, usd REAL DEFAULT 0, credits INTEGER DEFAULT 0, from_cache INTEGER DEFAULT 0, ms INTEGER DEFAULT 0, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_usage_user_at ON usage_events(user_id, at);
    CREATE INDEX IF NOT EXISTS idx_usage_user_kind_at ON usage_events(user_id, kind, at);
    CREATE INDEX IF NOT EXISTS idx_usage_job ON usage_events(job_id);
    CREATE TABLE IF NOT EXISTS lesson_runs (job_id TEXT NOT NULL, part TEXT NOT NULL, user_id TEXT NOT NULL, style TEXT, first_board REAL, last_board REAL, stall REAL, boards INTEGER, held INTEGER, dropped INTEGER, fallbacks INTEGER, repairs INTEGER, checks INTEGER, unchecked INTEGER, usd REAL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_lesson_runs_at ON lesson_runs(at);
    CREATE TABLE IF NOT EXISTS extract_cache (sha256 TEXT PRIMARY KEY, data_json TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS usage_rollups (user_id TEXT PRIMARY KEY, total_usd REAL NOT NULL DEFAULT 0, lesson_usd_sum REAL NOT NULL DEFAULT 0, lesson_paid_count INTEGER NOT NULL DEFAULT 0, quiz_usd_sum REAL NOT NULL DEFAULT 0, quiz_paid_count INTEGER NOT NULL DEFAULT 0, cache_lessons INTEGER NOT NULL DEFAULT 0, cache_quizzes INTEGER NOT NULL DEFAULT 0, saved_usd_explicit REAL NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, cached_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, thinking_tokens INTEGER NOT NULL DEFAULT 0);
  `);
  const hasColumn = (table, column) => q(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!hasColumn('lesson_cache', 'audio_sig')) db.exec('ALTER TABLE lesson_cache ADD COLUMN audio_sig TEXT');
  if (!hasColumn('lesson_runs', 'unchecked')) db.exec('ALTER TABLE lesson_runs ADD COLUMN unchecked INTEGER');
  if (!hasColumn('question_bank', 'language')) db.exec("ALTER TABLE question_bank ADD COLUMN language TEXT NOT NULL DEFAULT ''");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_question_bank_lang_level ON question_bank(language, level, uses ASC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_usage_events_daily ON usage_events(at, from_cache, usd);
    CREATE INDEX IF NOT EXISTS idx_usage_events_user_at_id ON usage_events(user_id, at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_exact_audio ON lesson_cache(exact_fp, style, cache_version, audio_sig, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_loose_audio ON lesson_cache(loose_fp, style, cache_version, audio_sig, created_at DESC);
  `);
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
  ];
  for (let v = q('PRAGMA user_version').get().user_version; v < MIGRATIONS.length; v++) tx(() => { db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); });

  const missingQbc = q('SELECT qb.id, qb.concepts_json FROM question_bank qb LEFT JOIN question_bank_concepts qbc ON qbc.template_id = qb.id WHERE qbc.template_id IS NULL').all();
  if (missingQbc.length) {
    const ins = q('INSERT OR IGNORE INTO question_bank_concepts (template_id, concept) VALUES (?, ?)');
    tx(() => { for (const r of missingQbc) for (const c of normConcepts(safeJsonParse(r.concepts_json, []))) ins.run(r.id, c); });
  }
  db.exec(`INSERT OR IGNORE INTO usage_rollups
    (user_id, total_usd, lesson_usd_sum, lesson_paid_count, quiz_usd_sum, quiz_paid_count, cache_lessons, cache_quizzes, saved_usd_explicit, input_tokens, cached_tokens, output_tokens, thinking_tokens)
    SELECT user_id,
      COALESCE(SUM(CASE WHEN from_cache = 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 0 AND usd > 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 0 AND usd > 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind IN ('quiz', 'review', 'quiz_spare', 'review_spare') AND from_cache = 0 AND usd > 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind IN ('quiz', 'review') AND from_cache = 0 AND usd > 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 1 AND usd <= 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN (kind = 'quiz_bank' OR (kind IN ('quiz', 'review') AND from_cache = 1)) AND usd <= 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN from_cache = 1 AND usd > 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(input_tokens), 0), COALESCE(SUM(cached_tokens), 0), COALESCE(SUM(output_tokens), 0), COALESCE(SUM(thinking_tokens), 0)
    FROM usage_events WHERE user_id NOT IN (SELECT user_id FROM usage_rollups) GROUP BY user_id;`);

  const usageCache = new Map();
  let dailyDayStart = -1, dailyUsd = 0;
  const utcDayStart = (ms = Date.now()) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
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
    serverUsdSince: q('SELECT COALESCE(SUM(usd), 0) AS usd FROM usage_events WHERE from_cache = 0 AND at >= ?'),
    pruneSessions: q('DELETE FROM sessions WHERE expires_at <= ?'),
    upsertJob: q("INSERT INTO jobs (id, user_id, title, name, subject, status, rev, created_at, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET user_id=COALESCE(NULLIF(jobs.user_id, ''), excluded.user_id), title=excluded.title, name=excluded.name, subject=excluded.subject, status=excluded.status, rev=excluded.rev, updated_at=excluded.updated_at, data_json=excluded.data_json"),
    hasJob: q('SELECT 1 AS ok FROM jobs WHERE id = ?'),
    getJob: q('SELECT user_id, data_json FROM jobs WHERE id = ?'),
    listAllJobs: q('SELECT user_id, data_json FROM jobs ORDER BY created_at DESC'),
    deleteJob: q('DELETE FROM jobs WHERE id = ?'),
    upsertResume: q('INSERT INTO lesson_resume (job_id, part, t, at, done) VALUES (?, ?, ?, ?, ?) ON CONFLICT(job_id, part) DO UPDATE SET t=excluded.t, at=excluded.at, done=excluded.done'),
    allResumes: q('SELECT job_id, part, t, at, done FROM lesson_resume'),
    deleteResumesByJob: q('DELETE FROM lesson_resume WHERE job_id = ?'),
    putLessonCache: q('INSERT OR REPLACE INTO lesson_cache (key, exact_fp, loose_fp, words_json, style, cache_version, source_job, source_part, plan_path, audio_sig, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    findExactCache: q('SELECT * FROM lesson_cache WHERE exact_fp = ? AND style = ? AND cache_version = ? ORDER BY created_at DESC'),
    findLooseCache: q('SELECT * FROM lesson_cache WHERE loose_fp = ? AND style = ? AND cache_version = ? ORDER BY created_at DESC'),
    deleteCacheByKey: q('DELETE FROM lesson_cache WHERE key = ?'),
    getExtractCache: q('SELECT data_json FROM extract_cache WHERE sha256 = ?'),
    putExtractCache: q('INSERT OR REPLACE INTO extract_cache (sha256, data_json, created_at) VALUES (?, ?, ?)'),
    getMeta: q('SELECT value FROM meta WHERE key = ?'),
    setMeta: q('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)'),
    putTemplate: q('INSERT INTO question_bank (id, source_key, concepts_json, level, kind, language, template_json, uses, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT(id) DO UPDATE SET source_key=excluded.source_key, concepts_json=excluded.concepts_json, level=excluded.level, kind=excluded.kind, language=excluded.language, template_json=excluded.template_json'),
    getTemplate: q('SELECT * FROM question_bank WHERE id = ?'),
    deleteTplConcepts: q('DELETE FROM question_bank_concepts WHERE template_id = ?'),
    insertTplConcept: q('INSERT OR IGNORE INTO question_bank_concepts (template_id, concept) VALUES (?, ?)'),
    bumpTemplateUse: q('UPDATE question_bank SET uses = uses + 1 WHERE id = ?'),
    recordUsage: q('INSERT INTO usage_events (user_id, kind, job_id, part, model, input_tokens, cached_tokens, output_tokens, thinking_tokens, usd, credits, from_cache, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    upsertRollup: q('INSERT INTO usage_rollups (user_id, total_usd, lesson_usd_sum, lesson_paid_count, quiz_usd_sum, quiz_paid_count, cache_lessons, cache_quizzes, saved_usd_explicit, input_tokens, cached_tokens, output_tokens, thinking_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET total_usd=total_usd+excluded.total_usd, lesson_usd_sum=lesson_usd_sum+excluded.lesson_usd_sum, lesson_paid_count=lesson_paid_count+excluded.lesson_paid_count, quiz_usd_sum=quiz_usd_sum+excluded.quiz_usd_sum, quiz_paid_count=quiz_paid_count+excluded.quiz_paid_count, cache_lessons=cache_lessons+excluded.cache_lessons, cache_quizzes=cache_quizzes+excluded.cache_quizzes, saved_usd_explicit=saved_usd_explicit+excluded.saved_usd_explicit, input_tokens=input_tokens+excluded.input_tokens, cached_tokens=cached_tokens+excluded.cached_tokens, output_tokens=output_tokens+excluded.output_tokens, thinking_tokens=thinking_tokens+excluded.thinking_tokens'),
    getRollup: q('SELECT * FROM usage_rollups WHERE user_id = ?'),
    globalAverages: q('SELECT COALESCE(SUM(lesson_usd_sum), 0) AS lessonUsd, COALESCE(SUM(lesson_paid_count), 0) AS lessonCount, COALESCE(SUM(quiz_usd_sum), 0) AS quizUsd, COALESCE(SUM(quiz_paid_count), 0) AS quizCount FROM usage_rollups'),
    usageWindowCounts: q("SELECT COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 0 AND at >= ? THEN 1 ELSE 0 END), 0) AS lessonsMonth, COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 1 AND at >= ? THEN 1 ELSE 0 END), 0) AS lessonsCachedMonth, COALESCE(SUM(CASE WHEN kind = 'video' AND at >= ? THEN 1 ELSE 0 END), 0) AS videosMonth, COALESCE(SUM(CASE WHEN kind IN ('tutor', 'agent') AND from_cache = 0 AND at >= ? THEN 1 ELSE 0 END), 0) AS tutorDay, COALESCE(SUM(CASE WHEN (kind = 'quiz_bank' OR (kind IN ('quiz', 'review') AND from_cache = 1)) AND at >= ? THEN 1 ELSE 0 END), 0) AS bankHitsMonth, COALESCE(SUM(CASE WHEN from_cache = 0 AND at >= ? THEN usd ELSE 0 END), 0) AS usdMonth FROM usage_events WHERE user_id = ? AND at >= ?"),
    anonymizeUsageByJob: q('UPDATE usage_events SET job_id = NULL, part = NULL WHERE job_id = ?'),
    listUsageEvents: q('SELECT id, user_id, kind, job_id, part, model, input_tokens, cached_tokens, output_tokens, thinking_tokens, usd, credits, from_cache, ms, at FROM usage_events WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ?'),
    insertLessonRun: q('INSERT INTO lesson_runs (job_id, part, user_id, style, first_board, last_board, stall, boards, held, dropped, fallbacks, repairs, checks, unchecked, usd, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    lessonRuns: q('SELECT style, first_board, last_board, stall, held, dropped, fallbacks, repairs, checks, unchecked, usd FROM lesson_runs WHERE at >= ? ORDER BY at DESC LIMIT 5000'),
    stageMetrics: q('SELECT kind, COUNT(*) AS calls, SUM(CASE WHEN from_cache = 1 THEN 1 ELSE 0 END) AS cache_hits, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(cached_tokens), 0) AS cached_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens, COALESCE(SUM(thinking_tokens), 0) AS thinking_tokens, COALESCE(SUM(usd), 0) AS usd, COALESCE(AVG(ms), 0) AS avg_ms FROM usage_events WHERE at >= ? GROUP BY kind ORDER BY usd DESC'),
    bankStats: q('SELECT COUNT(*) AS templates, COALESCE(SUM(uses), 0) AS uses FROM question_bank'),
    cacheStats: q('SELECT COUNT(*) AS lessons FROM lesson_cache'),
  };
  const mapJob = (row) => { const d = row && safeJsonParse(row.data_json, null); return d && typeof d === 'object' ? { ...d, userId: row.user_id } : null; };
  const mapTemplate = (r) => (r ? { id: r.id, sourceKey: r.source_key, concepts: safeJsonParse(r.concepts_json, []), level: r.level, kind: r.kind, language: r.language || 'en', template: safeJsonParse(r.template_json, {}), uses: r.uses, createdAt: r.created_at } : null);
  const normLang = (l) => String(l || '').trim().toLowerCase().slice(0, 16);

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
    createUser({ id = randomBytes(8).toString('hex'), email, name, passwordHash = null, salt = null }) {
      const now = Date.now(), clean = normEmail(email);
      st.insertUser.run(id, clean, String(name || '').trim().slice(0, 60) || clean.split('@')[0], passwordHash, salt, 'free', 'student', now, now);
      return st.getUserById.get(id);
    },
    userByIdentity: (provider, subject) => st.getIdentity.get(provider, subject) || null,
    addIdentity: (provider, subject, userId) => st.addIdentity.run(provider, subject, userId, Date.now()),
    upsertSubscription: (e) => st.upsertSubscription.run(e.provider, e.ref, e.userId, e.plan, e.status, e.periodEnd, e.at),
    subscriptionsOf: (userId) => st.subscriptionsOf.all(userId),
    /** Has the whole server spent its daily AI budget (dollars, since UTC midnight)? */
    overDailyBudget() {
      if (!(dailyUsdCap < Infinity)) return false;
      const ds = utcDayStart();
      if (ds !== dailyDayStart) { dailyUsd = Number(st.serverUsdSince.get(ds).usd) || 0; dailyDayStart = ds; }
      return dailyUsd >= dailyUsdCap;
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
      if (out.agent_threads) out.agent_messages = q('SELECT m.* FROM agent_messages m JOIN agent_threads t ON t.id = m.thread_id WHERE t.user_id = ?').all(userId);
      return out;
    },
    /** Removes a student and every row of theirs (their uploads' files are removed by the job manager first). */
    deleteUser(userId) {
      if (userId === 'owner') throw Object.assign(new Error('the owner account cannot be deleted'), { status: 400 });
      const tables = this.userTables();
      tx(() => {
        if (tables.some((t) => t.name === 'agent_threads')) q('DELETE FROM agent_messages WHERE thread_id IN (SELECT id FROM agent_threads WHERE user_id = ?)').run(userId);
        for (const t of tables) q(`DELETE FROM ${t.name} WHERE ${t.col} = ?`).run(userId);
        q('DELETE FROM users WHERE id = ?').run(userId);
      });
      usageCache.delete(userId);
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

    upsertJob(userId, job) {
      if (!job?.id) throw new Error('job.id is required');
      const now = Date.now();
      st.upsertJob.run(job.id, userId || job.userId || 'owner', job.title ?? null, job.name ?? null, job.subject ?? null, job.status ?? null, Number(job.rev) || 1, Number(job.created) || now, now, JSON.stringify(job));
    },
    getJob: (id) => mapJob(st.getJob.get(String(id || ''))),
    listAllJobs: () => st.listAllJobs.all().map(mapJob).filter(Boolean),
    purgeJobData(jobId) {
      const id = String(jobId || '');
      if (id) tx(() => { st.deleteJob.run(id); st.deleteResumesByJob.run(id); st.anonymizeUsageByJob.run(id); });
    },

    getExtractCache(sha256) {
      const row = sha256 && st.getExtractCache.get(String(sha256));
      return row ? safeJsonParse(row.data_json, null) : null;
    },
    putExtractCache(sha256, data) {
      if (sha256 && data && typeof data === 'object') st.putExtractCache.run(String(sha256), JSON.stringify(data), Date.now());
    },

    upsertResume: (jobId, part, { t = 0, at = Date.now(), done = false }) => st.upsertResume.run(String(jobId), String(part), Number(t) || 0, Number(at) || Date.now(), done ? 1 : 0),
    getAllResumes() {
      const map = new Map();
      for (const r of st.allResumes.all()) (map.get(r.job_id) || (map.set(r.job_id, {}), map.get(r.job_id)))[r.part] = { t: r.t, at: r.at, done: Boolean(r.done) };
      return map;
    },

    putLessonCache({ key, fp, style, cacheVersion, sourceJob, sourcePart, planPath, audioSig = null }) {
      st.putLessonCache.run(key, fp.exact, fp.loose, JSON.stringify(fp.words || []), style, Number(cacheVersion), sourceJob, sourcePart, planPath, audioSig, Date.now());
    },
    deleteLessonCache: (key) => st.deleteCacheByKey.run(String(key || '')),
    listLessonCacheKeys: () => new Set(q('SELECT key FROM lesson_cache').all().map((r) => r.key)),
    deleteLessonCacheByJobs(jobIds) {
      const ids = [...new Set((jobIds || []).map(String).filter(Boolean))];
      if (!ids.length) return [];
      const marks = ids.map(() => '?').join(', ');
      let keys = [];
      tx(() => {
        keys = q(`SELECT key FROM lesson_cache WHERE source_job IN (${marks})`).all(...ids).map((r) => r.key);
        if (keys.length) q(`DELETE FROM lesson_cache WHERE source_job IN (${marks})`).run(...ids);
      });
      return keys;
    },
    pruneCaches({ maxLessons = 500, maxExtracts = 500, maxAgeMs = 30 * 86400e3 } = {}) {
      const cutoff = Date.now() - maxAgeMs;
      let removedKeys = [], extractsRemoved = 0;
      tx(() => {
        removedKeys = q(`
          SELECT key FROM lesson_cache
          WHERE created_at < ?1
             OR key NOT IN (SELECT key FROM lesson_cache ORDER BY created_at DESC, rowid DESC LIMIT ?2)
        `).all(cutoff, Math.max(0, maxLessons)).map((r) => r.key);
        if (removedKeys.length) for (const k of removedKeys) st.deleteCacheByKey.run(k);
        extractsRemoved = q(`
          DELETE FROM extract_cache
          WHERE created_at < ?1
             OR sha256 NOT IN (SELECT sha256 FROM extract_cache ORDER BY created_at DESC, rowid DESC LIMIT ?2)
        `).run(cutoff, Math.max(0, maxExtracts)).changes || 0;
      });
      return { removedKeys, lessonsRemoved: removedKeys.length, extractsRemoved };
    },
    findLessonCache({ fp, style, cacheVersion, audioSig = null, accept = null }) {
      if (!fp?.exact) return null;
      const version = Number(cacheVersion), exactRows = st.findExactCache.all(fp.exact, style, version);
      const validExact = accept ? exactRows.filter(accept) : exactRows;
      if (validExact.length) {
        const picked = (audioSig && validExact.find((r) => r.audio_sig === audioSig)) || validExact[0];
        return { ...picked, words: safeJsonParse(picked.words_json, []), match: 'exact' };
      }
      if (!fp.loose) return null;
      let firstMatch = null;
      for (const row of st.findLooseCache.all(fp.loose, style, version)) {
        const words = safeJsonParse(row.words_json, []);
        if (!sameQuestion(fp, { exact: row.exact_fp, loose: row.loose_fp, words })) continue;
        if (accept && !accept(row)) continue;
        const hit = { ...row, words, match: 'fuzzy' };
        if (!audioSig || row.audio_sig === audioSig) return hit;
        firstMatch ||= hit;
      }
      return firstMatch;
    },

    putQuestionTemplate({ id = null, sourceKey = '', concepts = [], level = 1, kind = 'mc', language = 'en', template }) {
      const cleanLevel = Number(level) || 1, cleanKind = String(kind || 'mc'), cleanLang = normLang(language) || 'en', cleanConcepts = normConcepts(concepts), tpl = template ?? {};
      const finalId = id || createHash('sha256').update(JSON.stringify([cleanLevel, cleanKind, cleanLang, String(tpl.text_tpl || tpl.text || '').replace(/\s+/g, ' ').trim(), String(tpl.python || '').trim()])).digest('hex').slice(0, 16);
      tx(() => {
        st.putTemplate.run(finalId, String(sourceKey || ''), JSON.stringify(cleanConcepts), cleanLevel, cleanKind, cleanLang, JSON.stringify(tpl), Date.now());
        st.deleteTplConcepts.run(finalId);
        for (const c of cleanConcepts) st.insertTplConcept.run(finalId, c);
      });
      return finalId;
    },
    getQuestionTemplate: (id) => mapTemplate(st.getTemplate.get(String(id || ''))),
    findQuestionTemplates({ sourceKey = '', concepts = [], level = null, fallbackLevel = false, language = null, limit = 10 } = {}) {
      const wanted = normConcepts(concepts), key = String(sourceKey || ''), cap = Math.max(1, Number(limit) || 10);
      const where = [], params = [];
      const hasLevel = level != null, lvl = hasLevel ? Number(level) : null;
      if (hasLevel && !fallbackLevel) { where.push('qb.level = ?'); params.push(lvl); }
      if (language != null && String(language).trim() !== '') {
        const lang = normLang(language);
        if (lang === 'en') where.push("qb.language IN ('en', '')");
        else { where.push('qb.language = ?'); params.push(lang); }
      }
      if (key || wanted.length) {
        const or = [];
        if (key) { or.push('qb.source_key = ?'); params.push(key); }
        if (wanted.length) { or.push(`qb.id IN (SELECT template_id FROM question_bank_concepts WHERE concept IN (${wanted.map(() => '?').join(', ')}))`); params.push(...wanted); }
        where.push(`(${or.join(' OR ')})`);
      }
      const orderBy = hasLevel && fallbackLevel ? 'ABS(qb.level - ?) ASC, qb.uses ASC, qb.created_at DESC' : 'qb.uses ASC, qb.created_at DESC';
      if (hasLevel && fallbackLevel) params.push(lvl);
      params.push(Math.max(cap * 4, 40));
      return q(`SELECT qb.* FROM question_bank qb${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${orderBy} LIMIT ?`).all(...params)
        .map((r) => {
          const item = mapTemplate(r);
          const score = (key && r.source_key === key ? 1000 : 0) + wanted.filter((c) => item.concepts.includes(c)).length;
          return { score, levelDist: hasLevel ? Math.abs(r.level - lvl) : 0, item };
        }).sort((a, b) => (b.score - a.score) || (a.levelDist - b.levelDist) || (a.item.uses - b.item.uses) || (b.item.createdAt - a.item.createdAt)).slice(0, cap).map((m) => m.item);
    },
    bumpTemplateUse: (id) => st.bumpTemplateUse.run(String(id || '')),

    recordUsage({ userId, kind, jobId = null, part = null, model = null, usage = null, inputTokens, cachedTokens, outputTokens, thinkingTokens, usd, credits = 0, fromCache = 0, ms = 0, at = Date.now() }) {
      const uid = String(userId || 'owner'), k = String(kind || 'other'), fc = fromCache ? 1 : 0, ts = Number(at) || Date.now();
      const inTok = Number(inputTokens ?? usage?.input) || 0, cacheTok = Number(cachedTokens ?? usage?.cached) || 0;
      const outTok = Number(outputTokens ?? usage?.output) || 0, thinkTok = Number(thinkingTokens ?? usage?.thinking) || 0;
      const u = Number(usd ?? usage?.usd ?? usage?.cost) || 0, isQuiz = k === 'quiz' || k === 'review', isQuizSpare = k === 'quiz_spare' || k === 'review_spare';
      tx(() => {
        st.recordUsage.run(uid, k, jobId, part, model, inTok, cacheTok, outTok, thinkTok, u, Number(credits) || 0, fc, Number(ms) || 0, ts);
        st.upsertRollup.run(
          uid, fc === 0 ? u : 0, k === 'lesson' && fc === 0 && u > 0 ? u : 0, k === 'lesson' && fc === 0 && u > 0 ? 1 : 0,
          (isQuiz || isQuizSpare) && fc === 0 && u > 0 ? u : 0, isQuiz && fc === 0 && u > 0 ? 1 : 0,
          k === 'lesson' && fc === 1 && u <= 0 ? 1 : 0, (k === 'quiz_bank' || (isQuiz && fc === 1)) && u <= 0 ? 1 : 0,
          fc === 1 && u > 0 ? u : 0, inTok, cacheTok, outTok, thinkTok,
        );
      });
      if (fc === 0 && u > 0 && dailyDayStart === utcDayStart() && ts >= dailyDayStart) dailyUsd += u;
      usageCache.delete(uid);
    },
    usageSummary(userId, { monthStart = 0, dayStart = 0 } = {}) {
      const uid = String(userId || 'owner'), cached = usageCache.get(uid);
      if (cached && cached.monthStart === monthStart && cached.dayStart === dayStart) return cached.summary;
      const win = st.usageWindowCounts.get(monthStart, monthStart, monthStart, dayStart, monthStart, monthStart, uid, Math.min(monthStart, dayStart)) || {};
      const roll = st.getRollup.get(uid) || {};
      let avgL = roll.lesson_paid_count > 0 ? roll.lesson_usd_sum / roll.lesson_paid_count : null;
      let avgQ = roll.quiz_paid_count > 0 ? roll.quiz_usd_sum / roll.quiz_paid_count : null;
      if ((roll.cache_lessons > 0 && avgL == null) || (roll.cache_quizzes > 0 && avgQ == null)) {
        const g = st.globalAverages.get() || {};
        avgL ??= g.lessonCount > 0 ? g.lessonUsd / g.lessonCount : FALLBACK_LESSON_USD;
        avgQ ??= g.quizCount > 0 ? g.quizUsd / g.quizCount : FALLBACK_QUIZ_USD;
      }
      const savedUsd = (roll.saved_usd_explicit || 0) + (roll.cache_lessons || 0) * (avgL ?? FALLBACK_LESSON_USD) + (roll.cache_quizzes || 0) * (avgQ ?? FALLBACK_QUIZ_USD);
      const summary = {
        lessonsMonth: Number(win.lessonsMonth || 0), lessonsCachedMonth: Number(win.lessonsCachedMonth || 0),
        videosMonth: Number(win.videosMonth || 0), tutorDay: Number(win.tutorDay || 0), bankHitsMonth: Number(win.bankHitsMonth || 0), usdMonth: Number(win.usdMonth || 0),
        totalUsd: Number((roll.total_usd || 0).toFixed(6)), savedUsd: Number(savedUsd.toFixed(6)), savedEstimated: true,
        totalInputTokens: Number(roll.input_tokens || 0), totalCachedTokens: Number(roll.cached_tokens || 0),
        totalOutputTokens: Number(roll.output_tokens || 0), totalThinkingTokens: Number(roll.thinking_tokens || 0),
      };
      usageCache.set(uid, { monthStart, dayStart, summary });
      return summary;
    },
    listUsageEvents: (userId, limit = 50) => st.listUsageEvents.all(String(userId || 'owner'), Math.max(1, Number(limit) || 50)),
    harnessMetrics(since = 0) {
      const stages = st.stageMetrics.all(Number(since) || 0).map((r) => ({
        kind: r.kind, calls: r.calls, cacheHits: r.cache_hits,
        inputTokens: r.input_tokens, cachedTokens: r.cached_tokens,
        promptCachePct: r.input_tokens > 0 ? Math.round((r.cached_tokens / r.input_tokens) * 1000) / 10 : 0,
        outputTokens: r.output_tokens, thinkingTokens: r.thinking_tokens,
        usd: Number((r.usd || 0).toFixed(5)), avgMs: Math.round(r.avg_ms || 0),
      }));
      const totalIn = stages.reduce((a, s) => a + s.inputTokens, 0), totalCached = stages.reduce((a, s) => a + s.cachedTokens, 0);
      const totalUsd = Number(stages.reduce((a, s) => a + s.usd, 0).toFixed(5));
      return {
        promptCachePct: totalIn > 0 ? Math.round((totalCached / totalIn) * 1000) / 10 : 0,
        totalInputTokens: totalIn, totalCachedTokens: totalCached, totalUsd,
        bank: st.bankStats.get() || { templates: 0, uses: 0 },
        lessonCache: st.cacheStats.get() || { lessons: 0 },
        stages,
        lessons: lessonHealth(st.lessonRuns.all(Number(since) || 0)),
      };
    },

    /** How a finished lesson went, from its pipeline summary: what a student waited for and what it took to make. */
    recordLessonRun({ jobId, part, userId, style, firstBoard = null, summary, at = Date.now() }) {
      const boards = (summary.boards || []).filter(Boolean), stages = (summary.calls || []).map((c) => c.stage), n = (k) => (summary[k] || []).length;
      st.insertLessonRun.run(jobId, part, String(userId || 'owner'), style || null, firstBoard, boards.at(-1)?.ready ?? null, summary.stall?.midLesson ?? null, boards.length,
        n('held'), n('dropped'), n('fallback'), stages.filter((s) => /repair$/.test(s)).length, stages.filter((s) => s === 'check').length, n('unchecked'), summary.cost?.total ?? null, at);
    },

    migrateLegacy({ dataDir } = {}) {
      if (st.getMeta.get('legacy_jobs_migrated')?.value === '1') return { jobsImported: 0 };
      let jobsImported = 0;
      const jobsDir = dataDir && join(dataDir, 'jobs');
      if (jobsDir && existsSync(jobsDir)) {
        for (const id of readdirSync(jobsDir)) {
          const jf = join(jobsDir, id, 'job.json');
          if (!existsSync(jf) || st.hasJob.get(id)) continue;
          const job = safeJsonParse(readFileSync(jf, 'utf8'), null);
          if (job && typeof job === 'object') { this.upsertJob(job.userId || 'owner', { id, ...job }); jobsImported++; }
        }
      }
      st.setMeta.run('legacy_jobs_migrated', '1');
      return { jobsImported };
    },
  };
}
