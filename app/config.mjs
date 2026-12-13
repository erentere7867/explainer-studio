import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS } from '../engine/settings.mjs';

export function loadConfig(env = process.env) {
  const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const DATA = resolve(env.APP_DATA || join(ROOT, 'app-data'));
  const DEFAULT_LLM = 'deepseek:deepseek-flash';
  const defaultNarrator = SETTINGS.find((x) => x.key === 'ttsModel')?.default || null;
  const startCredits = env.APP_START_CREDITS != null ? Number(env.APP_START_CREDITS)
    : env.APP_CREDITS === '1' ? 100 : (env.APP_CREDITS != null ? Number(env.APP_CREDITS) : 100);
  const dailyCap = env.APP_DAILY_CREDITS != null ? Number(env.APP_DAILY_CREDITS)
    : env.APP_DAILY_CAP != null ? Number(env.APP_DAILY_CAP) : Infinity;

  return {
    ROOT, DATA,
    PORT: env.PORT !== undefined && env.PORT !== '' ? Number(env.PORT) : (env.PORT === '' ? 0 : 8788),
    HOST: env.HOST || '0.0.0.0',
    // Accounts: the owner is whoever signs in with OWNER_EMAIL; Google and Apple sign-in turn on with their client ids
    // (comma-separated, so the phone apps' ids can sit beside the web one) and the address the providers send students back to.
    OWNER_EMAIL: (env.APP_OWNER_EMAIL || '').trim().toLowerCase(),
    PUBLIC_URL: (env.APP_PUBLIC_URL || '').replace(/\/+$/, ''),
    GOOGLE_CLIENT_IDS: (env.GOOGLE_CLIENT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
    /** The iOS app's own Google client id; its reversed form is the URL scheme in the iOS app (docs/launch-plan.md, section 9). */
    GOOGLE_IOS_CLIENT_ID: (env.GOOGLE_IOS_CLIENT_ID || '').trim(),
    /** RevenueCat's public SDK keys for the phone apps (appl_… and goog_…); safe to send to the app. */
    REVENUECAT_KEYS: { ios: env.REVENUECAT_IOS_KEY || '', android: env.REVENUECAT_ANDROID_KEY || '' },
    APPLE_CLIENT_IDS: (env.APPLE_CLIENT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
    MAIL: env.APP_MAIL || 'outbox',
    MAIL_FROM: env.APP_MAIL_FROM || '',
    /** What the whole server may spend on AI calls in a day, in dollars; students are told to come back tomorrow past it. */
    DAILY_USD_CAP: env.APP_DAILY_USD_CAP != null ? Number(env.APP_DAILY_USD_CAP) : 20,
    /** Paddle web checkout turns on when all three secrets are set; PADDLE_PRICES maps price ids to plans ("pri_a:plus,pri_b:pro"). */
    PADDLE: env.PADDLE_WEBHOOK_SECRET && env.PADDLE_API_KEY && env.PADDLE_CLIENT_TOKEN ? {
      secret: env.PADDLE_WEBHOOK_SECRET, apiKey: env.PADDLE_API_KEY, clientToken: env.PADDLE_CLIENT_TOKEN,
      prices: env.PADDLE_PRICES || '', env: env.PADDLE_ENV === 'live' ? 'live' : 'sandbox' } : null,
    /** App Store and Google Play subscriptions arrive through RevenueCat's signed webhook. */
    REVENUECAT: env.REVENUECAT_WEBHOOK_SECRET ? { secret: env.REVENUECAT_WEBHOOK_SECRET } : null,
    TRUST_PROXY: env.TRUST_PROXY === '1',
    ENGINE: env.APP_ENGINE || 'engine/cli.mjs',
    WATCHDOG_MS: (Number(env.APP_WATCHDOG_MINUTES) || 10) * 60e3,
    SAVE_MS: env.APP_SAVE_MS != null ? Number(env.APP_SAVE_MS) : 2000,
    START_CREDITS: startCredits,
    DAILY_CAP: dailyCap,
    ENFORCE_CREDITS: env.APP_CREDITS === '1' || env.APP_LIMITS === '1' || env.APP_DAILY_CAP != null,

    DEFAULT_LLM,
    SOLVER_MODEL: env.APP_SOLVER || env.APP_LLM || env.APP_MODEL || DEFAULT_LLM,
    PLANNER_MODEL: env.APP_PLANNER || env.APP_LLM || env.APP_MODEL || DEFAULT_LLM,
    TUTOR_MODEL: env.APP_TUTOR || env.APP_MODEL || `${DEFAULT_LLM}#none`,
    AGENT_MODEL: env.APP_AGENT || env.APP_TUTOR || env.APP_MODEL || `${DEFAULT_LLM}#none`,
    AGENT_STEPS: Math.max(2, Number(env.APP_AGENT_STEPS) || 6),
    AGENT_IDLE_MS: Math.max(1, Number(env.APP_AGENT_IDLE_MIN) || 180) * 60e3,
    QUIZ_MODEL: env.APP_QUIZ || env.APP_TUTOR || env.APP_MODEL || `${DEFAULT_LLM}#none`,
    EXTRACT_MODEL: env.APP_EXTRACT || env.APP_READ_LLM || env.APP_EXTRACT_LLM || env.APP_MODEL || env.APP_LLM || DEFAULT_LLM,
    TTS_MODEL: env.APP_TTS_MODEL || '',
    NARRATOR: env.APP_TTS_MODEL || defaultNarrator,

    SHARED_SOLVED: join(DATA, 'solved'),
    OUT: join(DATA, 'out'),
    PARALLEL: Math.max(1, Number(env.APP_PARALLEL) || 3),
    UPLOADS_PER_HOUR: Math.max(1, Number(env.APP_UPLOADS_PER_HOUR) || 5),
    ACTIVE_LESSONS: Math.max(1, Number(env.APP_ACTIVE_LESSONS) || 10),
    FREE_TEXT_SETTINGS: env.APP_FREE_TEXT_SETTINGS === '1',
    TTS_CACHE_DAYS: Number(env.APP_TTS_CACHE_DAYS || 14),
    TTS_CACHE_MB: Number(env.APP_TTS_CACHE_MB || 500),
  };
}
