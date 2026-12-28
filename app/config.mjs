import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function loadConfig(env = process.env) {
  const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const DATA = resolve(env.APP_DATA || join(ROOT, 'app-data'));
  const DEFAULT_LLM = env.APP_MODEL || 'deepseek:deepseek-flash';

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
    APPLE_CLIENT_IDS: (env.APPLE_CLIENT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
    /** Where students write to; the terms, privacy and refund pages show it. The stores and Paddle require one. */
    CONTACT_EMAIL: (env.APP_CONTACT_EMAIL || '').trim(),
    PUSH_SUBJECT: (env.APP_PUSH_SUBJECT || (env.APP_CONTACT_EMAIL ? `mailto:${env.APP_CONTACT_EMAIL.trim()}` : '')).trim(),
    VAPID: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? { publicKey: env.VAPID_PUBLIC_KEY.trim(), privateKey: env.VAPID_PRIVATE_KEY.trim() } : null,
    MAIL: env.APP_MAIL || 'outbox',
    MAIL_FROM: env.APP_MAIL_FROM || '',
    /** What the whole server may spend on AI calls in a day, in dollars; students are told to come back tomorrow past it. */
    DAILY_USD_CAP: env.APP_DAILY_USD_CAP != null ? Number(env.APP_DAILY_USD_CAP) : 20,
    /** Paddle sells Plus on the web once its secrets are set; PADDLE_PRICES says which price is which ("pri_a:month,pri_b:year"). */
    PADDLE: env.PADDLE_WEBHOOK_SECRET && env.PADDLE_API_KEY && env.PADDLE_CLIENT_TOKEN && env.PADDLE_PRICES ? {
      secret: env.PADDLE_WEBHOOK_SECRET, apiKey: env.PADDLE_API_KEY, clientToken: env.PADDLE_CLIENT_TOKEN,
      prices: env.PADDLE_PRICES, env: env.PADDLE_ENV === 'live' ? 'live' : 'sandbox' } : null,
    /** RevenueCat sells it in the phone apps; keys are its public SDK keys (appl_… and goog_…), safe to send to the app. */
    REVENUECAT: env.REVENUECAT_WEBHOOK_SECRET && env.REVENUECAT_API_KEY ? { secret: env.REVENUECAT_WEBHOOK_SECRET, apiKey: env.REVENUECAT_API_KEY,
      keys: { ios: env.REVENUECAT_IOS_KEY || '', android: env.REVENUECAT_ANDROID_KEY || '' } } : null,
    TRUST_PROXY: env.TRUST_PROXY === '1',
    ENGINE: env.APP_ENGINE || 'engine/open/cli.mjs',
    WATCHDOG_MS: (Number(env.APP_WATCHDOG_MINUTES) || 10) * 60e3,

    // One model for everything unless a variable says otherwise: the maker of lessons, the tutor (which also writes practice
    // and files ideas) and the reader of uploads.
    LESSON_MODEL: env.APP_LESSON || DEFAULT_LLM,
    AGENT_MODEL: env.APP_AGENT || DEFAULT_LLM, // no effort written into it: that would win over what a call asks for
    EXTRACT_MODEL: env.APP_EXTRACT || DEFAULT_LLM,
    AGENT_STEPS: Math.max(2, Number(env.APP_AGENT_STEPS) || 12),
    AGENT_IDLE_MS: Math.max(1, Number(env.APP_AGENT_IDLE_MIN) || 90) * 60e3,
    /** The voice every lesson is recorded with: a name from engine/tts.mjs. `fake` as the model makes silent lessons. */
    VOICE: { model: env.APP_TTS_MODEL || 'elevenlabs', name: env.APP_VOICE || 'lauren' },

    /** Lessons made at the same time, if the machine has the memory (app/lessons.mjs). Nearly all of a lesson's time is
     *  waiting for the model; more than this at once would crowd a server of four cores and the voice service. */
    PARALLEL: Math.max(1, Number(env.APP_PARALLEL) || 3),
    UPLOADS_PER_HOUR: Math.max(1, Number(env.APP_UPLOADS_PER_HOUR) || 12),
    TTS_CACHE_DAYS: Number(env.APP_TTS_CACHE_DAYS || 14),
    TTS_CACHE_MB: Number(env.APP_TTS_CACHE_MB || 500),
  };
}
