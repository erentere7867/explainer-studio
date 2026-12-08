import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS } from '../engine/settings.mjs';

/**
 * Loads normalized application configuration from environment variables.
 * Preserves existing single-user env vars and supports multi-user / SQLite options.
 */
export function loadConfig(env = process.env) {
  const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const DATA = resolve(env.APP_DATA || join(ROOT, 'app-data'));
  const DEFAULT_LLM = 'deepseek:deepseek-flash';
  const defaultNarrator = SETTINGS.find((x) => x.key === 'ttsModel')?.default || null;

  return {
    ROOT,
    DATA,
    LEGACY_LESSONS: join(ROOT, 'lessons'),
    PORT: env.PORT !== undefined && env.PORT !== '' ? Number(env.PORT) : (env.PORT === '' ? 0 : 8788),
    HOST: env.HOST || '0.0.0.0',
    PASSWORD: env.APP_PASSWORD || '',
    ALLOW_SIGNUP: env.APP_ALLOW_SIGNUP !== '0',
    ALLOW_PLAN_SWITCH: env.APP_ALLOW_PLAN_SWITCH === '1',
    TRUST_PROXY: env.TRUST_PROXY === '1',
    ENGINE: env.APP_ENGINE || 'engine/cli.mjs',
    WATCHDOG_MS: (Number(env.APP_WATCHDOG_MINUTES) || 10) * 60e3,
    SAVE_MS: env.APP_SAVE_MS != null ? Number(env.APP_SAVE_MS) : 2000,
    START_CREDITS: env.APP_CREDITS != null ? Number(env.APP_CREDITS) : 100,
    DAILY_CAP: env.APP_DAILY_CAP != null ? Number(env.APP_DAILY_CAP) : 500,

    DEFAULT_LLM,
    SOLVER_MODEL: env.APP_SOLVER || env.APP_LLM || env.APP_MODEL || DEFAULT_LLM,
    PLANNER_MODEL: env.APP_PLANNER || env.APP_LLM || env.APP_MODEL || DEFAULT_LLM,
    TUTOR_MODEL: env.APP_TUTOR || env.APP_MODEL || `${DEFAULT_LLM}#low`,
    // The study agent behind the ask box: a cheap, fast model (what it starts, a lesson for one, uses its own).
    AGENT_MODEL: env.APP_AGENT || env.APP_TUTOR || env.APP_MODEL || `${DEFAULT_LLM}#low`,
    AGENT_STEPS: Math.max(2, Number(env.APP_AGENT_STEPS) || 6),
    // A conversation left alone this long starts the agent on a fresh context, with notes of what was said before.
    AGENT_IDLE_MS: Math.max(1, Number(env.APP_AGENT_IDLE_MIN) || 180) * 60e3,
    QUIZ_MODEL: env.APP_QUIZ || env.APP_TUTOR || env.APP_MODEL || `${DEFAULT_LLM}#low`,
    EXTRACT_MODEL: env.APP_EXTRACT || env.APP_READ_LLM || env.APP_EXTRACT_LLM || env.APP_MODEL || env.APP_LLM || DEFAULT_LLM,
    TTS_MODEL: env.APP_TTS_MODEL || '',
    NARRATOR: env.APP_TTS_MODEL || defaultNarrator,

    SHARED_SOLVED: join(DATA, 'solved'),
    OUT_PREFIX: DATA === join(ROOT, 'app-data') ? '' : `${createHash('sha256').update(DATA).digest('hex').slice(0, 8)}-`,
    PARALLEL: Math.max(1, Number(env.APP_PARALLEL) || 3),
    PREFETCH_PARALLEL: Math.max(1, Number(env.APP_PREFETCH_PARALLEL) || 3),
    PREFETCH_TOTAL: Math.max(1, Number(env.APP_PREFETCH_PER_UPLOAD) || 15),
    UPLOADS_PER_HOUR: Math.max(1, Number(env.APP_UPLOADS_PER_HOUR) || 5),
    ACTIVE_LESSONS: Math.max(1, Number(env.APP_ACTIVE_LESSONS) || 10),
    FREE_TEXT_SETTINGS: env.APP_FREE_TEXT_SETTINGS === '1',
    TTS_CACHE_DAYS: Number(env.APP_TTS_CACHE_DAYS || 14),
    TTS_CACHE_MB: Number(env.APP_TTS_CACHE_MB || 500),
  };
}
