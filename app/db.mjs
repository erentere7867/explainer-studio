import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sameQuestion } from '../engine/ai/solve.mjs';
import { safeJsonParse } from '../engine/shared/text.mjs';

const normEmail = (e) => String(e || '').trim().toLowerCase();
const normConcepts = (list) => [...new Set((list || []).map((c) => String(c || '').trim().toLowerCase()).filter(Boolean))];
const FALLBACK_LESSON_USD = 0.015, FALLBACK_QUIZ_USD = 0.002;

/** Opens and initializes the SQLite application database (users, sessions, jobs, resumes, cache, bank, usage rollups). */
export function openAppDb(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, password_hash TEXT, salt TEXT,
      plan TEXT NOT NULL DEFAULT 'free', role TEXT NOT NULL DEFAULT 'student',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, password_sig TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, name TEXT, subject TEXT, status TEXT,
      rev INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS lesson_resume (
      job_id TEXT NOT NULL, part TEXT NOT NULL, t REAL NOT NULL, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (job_id, part)
    );
    CREATE TABLE IF NOT EXISTS lesson_cache (
      key TEXT PRIMARY KEY, exact_fp TEXT NOT NULL, loose_fp TEXT NOT NULL, words_json TEXT NOT NULL,
      style TEXT NOT NULL, cache_version INTEGER NOT NULL, source_job TEXT NOT NULL, source_part TEXT NOT NULL,
      plan_path TEXT NOT NULL, audio_path TEXT, audio_sig TEXT, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_exact ON lesson_cache(exact_fp, style, cache_version);
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_loose ON lesson_cache(loose_fp, style, cache_version);
    CREATE INDEX IF NOT EXISTS idx_lesson_cache_source ON lesson_cache(source_job);

    CREATE TABLE IF NOT EXISTS question_bank (
      id TEXT PRIMARY KEY, source_key TEXT NOT NULL, concepts_json TEXT NOT NULL, level INTEGER NOT NULL,
      kind TEXT NOT NULL, template_json TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_question_bank_source ON question_bank(source_key);
    CREATE INDEX IF NOT EXISTS idx_question_bank_level_uses ON question_bank(level, uses ASC, created_at DESC);

    CREATE TABLE IF NOT EXISTS question_bank_concepts (
      template_id TEXT NOT NULL, concept TEXT NOT NULL, PRIMARY KEY (template_id, concept),
      FOREIGN KEY(template_id) REFERENCES question_bank(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_qbc_concept ON question_bank_concepts(concept, template_id);

    CREATE TABLE IF NOT EXISTS usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL, job_id TEXT, part TEXT, model TEXT,
      input_tokens INTEGER DEFAULT 0, cached_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, thinking_tokens INTEGER DEFAULT 0,
      usd REAL DEFAULT 0, credits INTEGER DEFAULT 0, from_cache INTEGER DEFAULT 0, ms INTEGER DEFAULT 0, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_usage_user_at ON usage_events(user_id, at);
    CREATE INDEX IF NOT EXISTS idx_usage_user_kind_at ON usage_events(user_id, kind, at);
    CREATE INDEX IF NOT EXISTS idx_usage_job ON usage_events(job_id);

    CREATE TABLE IF NOT EXISTS usage_rollups (
      user_id TEXT PRIMARY KEY, total_usd REAL NOT NULL DEFAULT 0, lesson_usd_sum REAL NOT NULL DEFAULT 0,
      lesson_paid_count INTEGER NOT NULL DEFAULT 0, quiz_usd_sum REAL NOT NULL DEFAULT 0, quiz_paid_count INTEGER NOT NULL DEFAULT 0,
      cache_lessons INTEGER NOT NULL DEFAULT 0, cache_quizzes INTEGER NOT NULL DEFAULT 0, saved_usd_explicit REAL NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0, cached_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, thinking_tokens INTEGER NOT NULL DEFAULT 0
    );
  `);

  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  if (!db.prepare('PRAGMA table_info(lesson_cache)').all().some((c) => c.name === 'audio_sig')) {
    db.exec('ALTER TABLE lesson_cache ADD COLUMN audio_sig TEXT');
  }

  // One-time backfills for existing DBs created before question_bank_concepts / usage_rollups existed.
  const missingQbc = db.prepare(`SELECT qb.id, qb.concepts_json FROM question_bank qb LEFT JOIN question_bank_concepts qbc ON qbc.template_id = qb.id WHERE qbc.template_id IS NULL`).all();
  if (missingQbc.length) {
    const ins = db.prepare('INSERT OR IGNORE INTO question_bank_concepts (template_id, concept) VALUES (?, ?)');
    tx(() => { for (const r of missingQbc) for (const c of normConcepts(safeJsonParse(r.concepts_json, []))) ins.run(r.id, c); });
  }
  db.exec(`
    INSERT OR IGNORE INTO usage_rollups
      (user_id, total_usd, lesson_usd_sum, lesson_paid_count, quiz_usd_sum, quiz_paid_count,
       cache_lessons, cache_quizzes, saved_usd_explicit, input_tokens, cached_tokens, output_tokens, thinking_tokens)
    SELECT user_id,
      COALESCE(SUM(CASE WHEN from_cache = 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 0 AND usd > 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 0 AND usd > 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind IN ('quiz', 'review') AND from_cache = 0 AND usd > 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind IN ('quiz', 'review') AND from_cache = 0 AND usd > 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 1 AND usd <= 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN (kind = 'quiz_bank' OR (kind IN ('quiz', 'review') AND from_cache = 1)) AND usd <= 0 THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN from_cache = 1 AND usd > 0 THEN usd ELSE 0 END), 0),
      COALESCE(SUM(input_tokens), 0), COALESCE(SUM(cached_tokens), 0), COALESCE(SUM(output_tokens), 0), COALESCE(SUM(thinking_tokens), 0)
    FROM usage_events WHERE user_id NOT IN (SELECT user_id FROM usage_rollups) GROUP BY user_id;
  `);

  const q = (sql) => db.prepare(sql);
  const usageCache = new Map();
  const stmts = {
    upsertOwner: q(`INSERT INTO users (id, email, name, password_hash, salt, plan, role, created_at, updated_at) VALUES ('owner', 'owner@local', 'Owner', NULL, NULL, 'owner', 'owner', ?, ?) ON CONFLICT(id) DO UPDATE SET email = 'owner@local', name = 'Owner', plan = 'owner', role = 'owner', updated_at = excluded.updated_at`),
    revokeStaleOwnerSessions: q(`DELETE FROM sessions WHERE user_id = 'owner' AND password_sig != ?`),
    getUserById: q(`SELECT * FROM users WHERE id = ?`),
    getUserByEmail: q(`SELECT * FROM users WHERE email = ?`),
    insertUser: q(`INSERT INTO users (id, email, name, password_hash, salt, plan, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    setUserPlan: q(`UPDATE users SET plan = ?, updated_at = ? WHERE id = ?`),

    insertSession: q(`INSERT OR REPLACE INTO sessions (token, user_id, created_at, expires_at, password_sig) VALUES (?, ?, ?, ?, ?)`),
    insertSessionIgnore: q(`INSERT OR IGNORE INTO sessions (token, user_id, created_at, expires_at, password_sig) VALUES (?, ?, ?, ?, ?)`),
    getSessionJoined: q(`SELECT s.token, s.user_id, s.created_at AS session_created_at, s.expires_at, s.password_sig, u.id, u.email, u.name, u.plan, u.role, u.created_at AS user_created_at, u.updated_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`),
    deleteSession: q(`DELETE FROM sessions WHERE token = ?`),
    deleteUserSessions: q(`DELETE FROM sessions WHERE user_id = ?`),
    pruneSessions: q(`DELETE FROM sessions WHERE expires_at <= ?`),

    upsertJob: q(`INSERT INTO jobs (id, user_id, title, name, subject, status, rev, created_at, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET user_id = COALESCE(NULLIF(jobs.user_id, ''), excluded.user_id), title = excluded.title, name = excluded.name, subject = excluded.subject, status = excluded.status, rev = excluded.rev, updated_at = excluded.updated_at, data_json = excluded.data_json`),
    hasJob: q(`SELECT 1 AS ok FROM jobs WHERE id = ?`),
    getJob: q(`SELECT user_id, data_json FROM jobs WHERE id = ?`),
    listJobsByUser: q(`SELECT user_id, data_json FROM jobs WHERE user_id = ? ORDER BY created_at DESC`),
    listAllJobs: q(`SELECT user_id, data_json FROM jobs ORDER BY created_at DESC`),
    deleteJob: q(`DELETE FROM jobs WHERE id = ?`),

    upsertResume: q(`INSERT INTO lesson_resume (job_id, part, t, at, done) VALUES (?, ?, ?, ?, ?) ON CONFLICT(job_id, part) DO UPDATE SET t = excluded.t, at = excluded.at, done = excluded.done`),
    allResumes: q(`SELECT job_id, part, t, at, done FROM lesson_resume`),
    deleteResumesByJob: q(`DELETE FROM lesson_resume WHERE job_id = ?`),

    putLessonCache: q(`INSERT OR REPLACE INTO lesson_cache (key, exact_fp, loose_fp, words_json, style, cache_version, source_job, source_part, plan_path, audio_path, audio_sig, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    findExactLessonCache: q(`SELECT * FROM lesson_cache WHERE exact_fp = ? AND style = ? AND cache_version = ? ORDER BY created_at DESC`),
    findLooseLessonCache: q(`SELECT * FROM lesson_cache WHERE loose_fp = ? AND style = ? AND cache_version = ? ORDER BY created_at DESC`),
    deleteLessonCacheByJob: q(`DELETE FROM lesson_cache WHERE source_job = ?`),

    putQuestionTemplate: q(`INSERT INTO question_bank (id, source_key, concepts_json, level, kind, template_json, uses, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT(id) DO UPDATE SET source_key = excluded.source_key, concepts_json = excluded.concepts_json, level = excluded.level, kind = excluded.kind, template_json = excluded.template_json`),
    deleteTemplateConcepts: q(`DELETE FROM question_bank_concepts WHERE template_id = ?`),
    insertTemplateConcept: q(`INSERT OR IGNORE INTO question_bank_concepts (template_id, concept) VALUES (?, ?)`),
    deleteQuestionBankByJob: q(`DELETE FROM question_bank WHERE source_key = ? OR source_key LIKE ?`),
    bumpTemplateUse: q(`UPDATE question_bank SET uses = uses + 1 WHERE id = ?`),

    recordUsage: q(`INSERT INTO usage_events (user_id, kind, job_id, part, model, input_tokens, cached_tokens, output_tokens, thinking_tokens, usd, credits, from_cache, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    upsertRollup: q(`INSERT INTO usage_rollups (user_id, total_usd, lesson_usd_sum, lesson_paid_count, quiz_usd_sum, quiz_paid_count, cache_lessons, cache_quizzes, saved_usd_explicit, input_tokens, cached_tokens, output_tokens, thinking_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET total_usd = total_usd + excluded.total_usd, lesson_usd_sum = lesson_usd_sum + excluded.lesson_usd_sum, lesson_paid_count = lesson_paid_count + excluded.lesson_paid_count, quiz_usd_sum = quiz_usd_sum + excluded.quiz_usd_sum, quiz_paid_count = quiz_paid_count + excluded.quiz_paid_count, cache_lessons = cache_lessons + excluded.cache_lessons, cache_quizzes = cache_quizzes + excluded.cache_quizzes, saved_usd_explicit = saved_usd_explicit + excluded.saved_usd_explicit, input_tokens = input_tokens + excluded.input_tokens, cached_tokens = cached_tokens + excluded.cached_tokens, output_tokens = output_tokens + excluded.output_tokens, thinking_tokens = thinking_tokens + excluded.thinking_tokens`),
    getRollup: q(`SELECT * FROM usage_rollups WHERE user_id = ?`),
    globalAverages: q(`SELECT COALESCE(SUM(lesson_usd_sum), 0) AS lessonUsd, COALESCE(SUM(lesson_paid_count), 0) AS lessonCount, COALESCE(SUM(quiz_usd_sum), 0) AS quizUsd, COALESCE(SUM(quiz_paid_count), 0) AS quizCount FROM usage_rollups`),
    usageWindowCounts: q(`SELECT COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 0 AND at >= ? THEN 1 ELSE 0 END), 0) AS lessonsMonth, COALESCE(SUM(CASE WHEN kind = 'lesson' AND from_cache = 1 AND at >= ? THEN 1 ELSE 0 END), 0) AS lessonsCachedMonth, COALESCE(SUM(CASE WHEN kind = 'video' AND at >= ? THEN 1 ELSE 0 END), 0) AS videosMonth, COALESCE(SUM(CASE WHEN kind IN ('tutor', 'agent') AND at >= ? THEN 1 ELSE 0 END), 0) AS tutorDay, COALESCE(SUM(CASE WHEN (kind = 'quiz_bank' OR (kind IN ('quiz', 'review') AND from_cache = 1)) AND at >= ? THEN 1 ELSE 0 END), 0) AS bankHitsMonth FROM usage_events WHERE user_id = ? AND at >= ?`),
    anonymizeUsageByJob: q(`UPDATE usage_events SET job_id = NULL, part = NULL WHERE job_id = ?`),
    listUsageEvents: q(`SELECT id, user_id, kind, job_id, part, model, input_tokens, cached_tokens, output_tokens, thinking_tokens, usd, credits, from_cache, ms, at FROM usage_events WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ?`),
  };

  const mapJobRow = (row) => {
    const data = row && safeJsonParse(row.data_json, null);
    return data && typeof data === 'object' ? { ...data, userId: row.user_id } : null;
  };

  return {
    db,
    ensureOwner(passwordSig = '') {
      const now = Date.now();
      stmts.upsertOwner.run(now, now);
      stmts.revokeStaleOwnerSessions.run(String(passwordSig || ''));
      return stmts.getUserById.get('owner');
    },
    getUserById: (id) => stmts.getUserById.get(String(id || '')) || null,
    getUserByEmail: (email) => { const c = normEmail(email); return c ? (stmts.getUserByEmail.get(c) || null) : null; },
    createUser({ id = randomBytes(8).toString('hex'), email, name, passwordHash, salt, plan = 'free', role = 'student' }) {
      const now = Date.now(), clean = normEmail(email);
      stmts.insertUser.run(id, clean, name || clean.split('@')[0], passwordHash || null, salt || null, plan, role, now, now);
      return stmts.getUserById.get(id);
    },
    setUserPlan: (id, plan) => { stmts.setUserPlan.run(plan, Date.now(), id); return stmts.getUserById.get(id) || null; },

    createSession({ token, userId, expiresAt, passwordSig = '' }) {
      const now = Date.now(), sig = String(passwordSig || '');
      stmts.insertSession.run(token, userId, now, expiresAt, sig);
      return { token, userId, createdAt: now, expiresAt, passwordSig: sig };
    },
    getSession(token) {
      if (!token) return null;
      const row = stmts.getSessionJoined.get(String(token));
      if (!row) return null;
      if (row.expires_at <= Date.now()) { stmts.deleteSession.run(row.token); return null; }
      return {
        token: row.token, userId: row.user_id, createdAt: row.session_created_at, expiresAt: row.expires_at, passwordSig: row.password_sig,
        user: { id: row.id, email: row.email, name: row.name, plan: row.plan, role: row.role, created_at: row.user_created_at, updated_at: row.updated_at },
      };
    },
    deleteSession: (token) => { if (token) stmts.deleteSession.run(String(token)); },
    deleteUserSessions: (userId) => stmts.deleteUserSessions.run(String(userId)),
    pruneSessions: () => stmts.pruneSessions.run(Date.now()),

    upsertJob(userId, job) {
      if (!job?.id) throw new Error('job.id is required');
      const now = Date.now();
      stmts.upsertJob.run(job.id, userId || job.userId || 'owner', job.title ?? null, job.name ?? null, job.subject ?? null, job.status ?? null, Number(job.rev) || 1, Number(job.created) || now, now, JSON.stringify(job));
    },
    getJob: (id) => mapJobRow(stmts.getJob.get(String(id || ''))),
    listJobs: (userId) => stmts.listJobsByUser.all(String(userId || 'owner')).map(mapJobRow).filter(Boolean),
    listAllJobs: () => stmts.listAllJobs.all().map(mapJobRow).filter(Boolean),
    deleteJob: (id) => stmts.deleteJob.run(String(id || '')),

    /** Purges a job and its derived cache/bank/resume rows while anonymizing usage_events (preserves quota integrity). */
    purgeJobData(jobId) {
      const id = String(jobId || '');
      if (!id) return;
      tx(() => {
        stmts.deleteJob.run(id);
        stmts.deleteResumesByJob.run(id);
        stmts.deleteLessonCacheByJob.run(id);
        stmts.deleteQuestionBankByJob.run(id, `${id}/%`);
        stmts.anonymizeUsageByJob.run(id);
      });
    },

    upsertResume: (jobId, part, { t = 0, at = Date.now(), done = false }) =>
      stmts.upsertResume.run(String(jobId), String(part), Number(t) || 0, Number(at) || Date.now(), done ? 1 : 0),
    getAllResumes() {
      const map = new Map();
      for (const r of stmts.allResumes.all()) {
        const byPart = map.get(r.job_id) || (map.set(r.job_id, {}), map.get(r.job_id));
        byPart[r.part] = { t: r.t, at: r.at, done: Boolean(r.done) };
      }
      return map;
    },

    putLessonCache({ key, fp, style, cacheVersion, sourceJob, sourcePart, planPath, audioPath = null, audioSig = null }) {
      stmts.putLessonCache.run(key, fp.exact, fp.loose, JSON.stringify(fp.words || []), style, Number(cacheVersion), sourceJob, sourcePart, planPath, audioPath, audioSig, Date.now());
    },
    findLessonCache({ fp, style, cacheVersion, audioSig = null }) {
      if (!fp?.exact) return null;
      const version = Number(cacheVersion);
      const exactRows = stmts.findExactLessonCache.all(fp.exact, style, version);
      if (exactRows.length) {
        const picked = (audioSig && exactRows.find((r) => r.audio_sig === audioSig)) || exactRows[0];
        return { ...picked, words: safeJsonParse(picked.words_json, []), match: 'exact' };
      }
      if (!fp.loose) return null;
      let firstMatch = null;
      for (const row of stmts.findLooseLessonCache.all(fp.loose, style, version)) {
        const words = safeJsonParse(row.words_json, []);
        if (!sameQuestion(fp, { exact: row.exact_fp, loose: row.loose_fp, words })) continue;
        const hit = { ...row, words, match: 'fuzzy' };
        if (!audioSig || row.audio_sig === audioSig) return hit;
        if (!firstMatch) firstMatch = hit;
      }
      return firstMatch;
    },

    putQuestionTemplate({ id = null, sourceKey = '', concepts = [], level = 1, kind = 'mc', template }) {
      const cleanLevel = Number(level) || 1, cleanKind = String(kind || 'mc'), cleanConcepts = normConcepts(concepts), tpl = template ?? {};
      const finalId = id || createHash('sha256')
        .update(JSON.stringify([cleanLevel, cleanKind, String(tpl.text_tpl || tpl.text || '').replace(/\s+/g, ' ').trim(), String(tpl.python || '').trim()]))
        .digest('hex').slice(0, 16);
      tx(() => {
        stmts.putQuestionTemplate.run(finalId, String(sourceKey || ''), JSON.stringify(cleanConcepts), cleanLevel, cleanKind, JSON.stringify(tpl), Date.now());
        stmts.deleteTemplateConcepts.run(finalId);
        for (const c of cleanConcepts) stmts.insertTemplateConcept.run(finalId, c);
      });
      return finalId;
    },
    findQuestionTemplates({ sourceKey = '', concepts = [], level = null, limit = 10 } = {}) {
      const wanted = normConcepts(concepts), key = String(sourceKey || ''), cap = Math.max(1, Number(limit) || 10);
      const where = [], params = [];
      if (level != null) { where.push('qb.level = ?'); params.push(Number(level)); }
      if (key || wanted.length) {
        const or = [];
        if (key) { or.push('qb.source_key = ?'); params.push(key); }
        if (wanted.length) { or.push(`qb.id IN (SELECT template_id FROM question_bank_concepts WHERE concept IN (${wanted.map(() => '?').join(', ')}))`); params.push(...wanted); }
        where.push(`(${or.join(' OR ')})`);
      }
      params.push(Math.max(cap * 4, 40));
      const rows = db.prepare(`SELECT qb.* FROM question_bank qb${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY qb.uses ASC, qb.created_at DESC LIMIT ?`).all(...params);
      return rows.map((r) => {
        const rowConcepts = safeJsonParse(r.concepts_json, []);
        const score = (key && r.source_key === key ? 1000 : 0) + wanted.filter((c) => rowConcepts.includes(c)).length;
        return { score, item: { id: r.id, sourceKey: r.source_key, concepts: rowConcepts, level: r.level, kind: r.kind, template: safeJsonParse(r.template_json, {}), uses: r.uses, createdAt: r.created_at } };
      }).sort((a, b) => (b.score - a.score) || (a.item.uses - b.item.uses) || (b.item.createdAt - a.item.createdAt)).slice(0, cap).map((m) => m.item);
    },
    bumpTemplateUse: (id) => stmts.bumpTemplateUse.run(String(id || '')),

    recordUsage({ userId, kind, jobId = null, part = null, model = null, usage = null, inputTokens, cachedTokens, outputTokens, thinkingTokens, usd, credits = 0, fromCache = 0, ms = 0, at = Date.now() }) {
      const uid = String(userId || 'owner'), k = String(kind || 'other'), fc = fromCache ? 1 : 0;
      const inTok = Number(inputTokens ?? usage?.input) || 0;
      const cacheTok = Number(cachedTokens ?? usage?.cached) || 0;
      const outTok = Number(outputTokens ?? usage?.output) || 0;
      const thinkTok = Number(thinkingTokens ?? usage?.thinking) || 0;
      const u = Number(usd ?? usage?.usd ?? usage?.cost) || 0;
      const isQuiz = k === 'quiz' || k === 'review';
      tx(() => {
        stmts.recordUsage.run(uid, k, jobId, part, model, inTok, cacheTok, outTok, thinkTok, u, Number(credits) || 0, fc, Number(ms) || 0, Number(at) || Date.now());
        stmts.upsertRollup.run(
          uid, fc === 0 ? u : 0,
          k === 'lesson' && fc === 0 && u > 0 ? u : 0, k === 'lesson' && fc === 0 && u > 0 ? 1 : 0,
          isQuiz && fc === 0 && u > 0 ? u : 0, isQuiz && fc === 0 && u > 0 ? 1 : 0,
          k === 'lesson' && fc === 1 && u <= 0 ? 1 : 0, (k === 'quiz_bank' || (isQuiz && fc === 1)) && u <= 0 ? 1 : 0,
          fc === 1 && u > 0 ? u : 0, inTok, cacheTok, outTok, thinkTok,
        );
      });
      usageCache.delete(uid);
    },

    usageSummary(userId, { monthStart = 0, dayStart = 0 } = {}) {
      const uid = String(userId || 'owner'), cached = usageCache.get(uid);
      if (cached && cached.monthStart === monthStart && cached.dayStart === dayStart) return cached.summary;
      const win = stmts.usageWindowCounts.get(monthStart, monthStart, monthStart, dayStart, monthStart, uid, Math.min(monthStart, dayStart)) || {};
      const roll = stmts.getRollup.get(uid) || {};
      let avgL = roll.lesson_paid_count > 0 ? roll.lesson_usd_sum / roll.lesson_paid_count : null;
      let avgQ = roll.quiz_paid_count > 0 ? roll.quiz_usd_sum / roll.quiz_paid_count : null;
      if ((roll.cache_lessons > 0 && avgL == null) || (roll.cache_quizzes > 0 && avgQ == null)) {
        const g = stmts.globalAverages.get() || {};
        avgL ??= g.lessonCount > 0 ? g.lessonUsd / g.lessonCount : FALLBACK_LESSON_USD;
        avgQ ??= g.quizCount > 0 ? g.quizUsd / g.quizCount : FALLBACK_QUIZ_USD;
      }
      const savedUsd = (roll.saved_usd_explicit || 0) + (roll.cache_lessons || 0) * (avgL ?? FALLBACK_LESSON_USD) + (roll.cache_quizzes || 0) * (avgQ ?? FALLBACK_QUIZ_USD);
      const summary = {
        lessonsMonth: Number(win.lessonsMonth || 0), lessonsCachedMonth: Number(win.lessonsCachedMonth || 0),
        videosMonth: Number(win.videosMonth || 0), tutorDay: Number(win.tutorDay || 0), bankHitsMonth: Number(win.bankHitsMonth || 0),
        totalUsd: Number((roll.total_usd || 0).toFixed(6)), savedUsd: Number(savedUsd.toFixed(6)), savedEstimated: true,
        totalInputTokens: Number(roll.input_tokens || 0), totalCachedTokens: Number(roll.cached_tokens || 0),
        totalOutputTokens: Number(roll.output_tokens || 0), totalThinkingTokens: Number(roll.thinking_tokens || 0),
      };
      usageCache.set(uid, { monthStart, dayStart, summary });
      return summary;
    },
    listUsageEvents: (userId, limit = 50) => stmts.listUsageEvents.all(String(userId || 'owner'), Math.max(1, Number(limit) || 50)),

    migrateLegacy({ dataDir, ownerPasswordSig = '', ownerPassword = '' } = {}) {
      let jobsImported = 0, sessionsImported = 0;
      if (!dataDir || !existsSync(dataDir)) return { jobsImported, sessionsImported };
      const jobsDir = join(dataDir, 'jobs');
      if (existsSync(jobsDir)) {
        for (const id of readdirSync(jobsDir)) {
          const jf = join(jobsDir, id, 'job.json');
          if (!existsSync(jf) || stmts.hasJob.get(id)) continue;
          const job = safeJsonParse(readFileSync(jf, 'utf8'), null);
          if (!job || typeof job !== 'object') continue;
          this.upsertJob(job.userId || 'owner', { id, ...job });
          jobsImported++;
        }
      }
      const sf = join(dataDir, 'sessions.json');
      const saved = existsSync(sf) ? safeJsonParse(readFileSync(sf, 'utf8'), null) : null;
      if (saved && typeof saved === 'object') {
        const sig = String(ownerPasswordSig || '');
        const tokens = saved.salt && saved.passwordVersion && Array.isArray(saved.ids)
          ? ((ownerPassword ? scryptSync(String(ownerPassword), String(saved.salt), 32).toString('hex') === saved.passwordVersion : sig && saved.passwordVersion === sig) ? saved.ids : [])
          : (sig && (saved.hash || saved.passwordHash || '') === sig
            ? (Array.isArray(saved.tokens) ? saved.tokens : Array.isArray(saved.ids) ? saved.ids : saved.tokens && typeof saved.tokens === 'object' ? Object.keys(saved.tokens) : [])
            : []);
        if (tokens.length) {
          this.ensureOwner(sig);
          const now = Date.now(), exp = now + 30 * 86400e3;
          for (const tok of tokens) if (typeof tok === 'string' && tok && stmts.insertSessionIgnore.run(tok, 'owner', now, exp, sig).changes) sessionsImported++;
        }
      }
      return { jobsImported, sessionsImported };
    },

    checkpoint: () => { try { db.exec('PRAGMA wal_checkpoint(PASSIVE)'); } catch {} },
    close: () => db.close(),
  };
}

export const passwordSignature = (password) => createHash('sha256').update(String(password || '')).digest('hex').slice(0, 16);
