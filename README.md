# Grademaxx

An all-in-one STEM study app: narrated lessons that build themselves live on a board, practice with checked answers, courses with a plan that follows from the exam dates and what the student knows, and one tutor that sees the board, remembers the student and does things for them. `PRODUCT.md` says what it is for, `docs/agents/map.md` how the code is laid out.

Every number in a lesson, a tutor's reply or a practice question is worked out by sandboxed Python, never written by the model.

## Setup

```bash
npm install                     # KaTeX, three.js, perfect-freehand, fonts, playwright
export DEEPSEEK_API_KEY=...     # the model for every stage
# Narration, one of:
#   GPU (Modal L4, Libra-TTS):  export TTS_PROVIDER=modal TTS_WORKER_URL=... TTS_WORKER_TOKEN=...
#   CPU (Kokoro-82M):           export APP_TTS_MODEL=kokoro KOKORO_WORKER_URL=http://127.0.0.1:8791 KOKORO_WORKER_TOKEN=...
#   Gemini:                     export GEMINI_API_KEY=...
# System tools: ffmpeg, poppler-utils (pdftoppm), bubblewrap or Docker, Chromium
```

## Commands

```bash
APP_OWNER_EMAIL='you@example.com' node app/server.mjs     # the app (with no APP_MAIL, sign-in codes are printed to the log)
npm run try                                               # the whole app with a pretend model: free, on port 8890
npm test                                                  # every test: free, offline
node --env-file=.env bench/run.mjs --only chain-rule      # measure lessons, practice and the agent with the real model (paid)
bash deploy/vps.sh                                        # install on a Debian or Ubuntu server
```

## Environment

- **Models**: `APP_MODEL` sets the model for everything (default DeepSeek Flash; `openai:<model>@<url>` for any OpenAI-compatible server, `replay:<dir>` for recorded answers). `APP_SOLVER`, `APP_PLANNER` (writes lessons), `APP_AGENT` and `APP_EXTRACT` (reads uploads) override one stage.
- **Data**: `APP_DATA` holds the database, uploads, lessons and shared lessons. `APP_DAILY_USD_CAP` (default 20) stops new AI work for students once the server has spent that many dollars today.
- **Narration**: `TTS_PROVIDER=modal|gemini`, `TTS_WORKER_URL`, `TTS_WORKER_TOKEN`, `APP_TTS_MODEL=libra-tts|kokoro|gemini-...|fake`, `KOKORO_WORKER_URL`, `KOKORO_WORKER_TOKEN`, `APP_TTS_CACHE_DAYS=14`.
- **Accounts**: students sign in with a 6-digit code sent to their email, or with Google or Apple; there are no passwords. `APP_OWNER_EMAIL` is the owner's email (unlimited plan, owner metrics). `APP_MAIL=outbox` (the default) writes codes to `APP_DATA/outbox.jsonl` and the console instead of mailing them, so a server with an `https://` `APP_PUBLIC_URL` refuses to start until a real sender is set. Google and Apple sign-in turn on with `APP_PUBLIC_URL` and `GOOGLE_CLIENT_IDS` / `APPLE_CLIENT_IDS` (comma-separated); add `<APP_PUBLIC_URL>/auth/google/callback` and `/auth/apple/callback` as redirect URLs at each provider. Plans come only from subscriptions (`app/billing.mjs`). Paddle web checkout turns on with `PADDLE_WEBHOOK_SECRET`, `PADDLE_API_KEY`, `PADDLE_CLIENT_TOKEN`, `PADDLE_PRICES` (`pri_…:plus,pri_…:pro`) and `PADDLE_ENV` (`sandbox` or `live`); its webhook is `<APP_PUBLIC_URL>/api/billing/paddle` (setup in `docs/launch-plan.md`, section 8). App Store and Google Play subscriptions arrive through RevenueCat at `<APP_PUBLIC_URL>/api/billing/revenuecat`, signed with `REVENUECAT_WEBHOOK_SECRET`; a student can download their data and delete their account from the account sheet. The phone apps live in `mobile/` (Capacitor); they sign in natively (`GOOGLE_IOS_CLIENT_ID`, the bundle id in `APPLE_CLIENT_IDS`) and sell plans through RevenueCat once `REVENUECAT_IOS_KEY` / `REVENUECAT_ANDROID_KEY` are set (`docs/launch-plan.md`, section 9).
- **App and security**: `PORT` (default 8788), `TRUST_PROXY=1` (only behind a trusted reverse proxy), `APP_PUSH_SUBJECT` (a contact URL or `mailto:` for reminder notifications), `EXPLAINER_PYTHON_SANDBOX=docker` (run Python in the Docker image instead of Bubblewrap; it is never run outside a sandbox).
