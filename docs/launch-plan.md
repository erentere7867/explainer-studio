# Launch plan: accounts, data, media, billing, phones

Written 12 Dec 2026 from the code on `claude/finish-measured`. Decisions marked **(Ali)** are open.

## 1. What the app has today

The base is better than a placeholder: one SQLite file (`app-data/app.sqlite`, `node:sqlite`) holds users, sessions,
lessons (jobs), practice history, memory, reminders, agent threads, push subscriptions and usage. Email/password
accounts exist (scrypt hashes), and every per-student table is keyed by user id; lesson routes check ownership.

What blocks a public launch:

| Area | Today | Needed |
|---|---|---|
| Open mode | With no `APP_PASSWORD`, every visitor is signed in as the owner | Never open; owner is a normal account with an owner role |
| Owner sign-in | A shared passcode; owner data sits under the id `owner` | Owner signs in like everyone else (bound by `APP_OWNER_EMAIL`) |
| Sign-in | Email + password only, 6 characters, no email check, no reset | Google and Apple sign-in, verified email, password reset, 8+ characters |
| Sessions | Tokens stored in plain text in the database | Store only a hash; sign out everywhere on password change |
| Abuse | Login limit per IP only, in memory | Per IP and per account; per-user request limits on AI routes |
| AI spend | Plan limits count lessons; daily server cap is off unless `APP_DAILY_CAP` is set | A monthly dollar cap per plan, and a server-wide daily dollar cap on by default |
| Plans | `APP_ALLOW_PLAN_SWITCH=1` lets anyone pick Pro free; no subscription record | Plans come only from a verified subscription (entitlement layer) |
| Your data | No account deletion, no export (both stores and KVKK/GDPR need them) | Delete everything for a user in one step; JSON export |
| Schema | `CREATE TABLE IF NOT EXISTS` plus column checks spread over 8 files | Numbered migrations with `PRAGMA user_version` |
| Backups | None | Continuous copy of the database off the server |
| Media | Uploads, page images, narration and videos on the VPS disk | Object storage (section 3) |
| Deploy | `nohup` on a raw port opened in the firewall, plain HTTP | systemd service behind Caddy (HTTPS), app bound to localhost |
| Secrets | `.env`; the push private key lives inside the database | `.env` with mode 600; push keys from env so backups don't carry them |

## 2. Database: keep SQLite, or move to Supabase (Postgres)? **(Ali)**

**Recommendation: keep SQLite on the VPS, with Litestream streaming every change to Cloudflare R2.**

- The app makes 119 prepared SQLite calls across 8 modules, all synchronous, in the request path. Postgres means
  turning every one of them and their callers async: a rewrite of the whole data layer, with a network hop per query.
- One VPS with SQLite (WAL) comfortably serves thousands of active students. The heavy work here is DeepSeek and
  narration, not the database.
- Litestream gives point-in-time restore from R2 within seconds of loss, for about the price of the storage.
- Supabase earns its place when you need several app servers, or its hosted auth. Its auth would save little here:
  Google and Apple sign-in are about 60 lines of token checking, and we still need our own users table and sessions.
  It adds a second system to keep in sync, $25/month once past the free tier (free projects pause when idle).

Move to Postgres later only if one server stops being enough; the migrations make that a contained job.

## 3. Media: where videos and audio go

What a lesson stores (from `engine/build.mjs`): narration is mono AAC at 64 kbps, about 0.5 MB per minute, so a
5-minute lesson is roughly 2.5–5 MB with its segment files. The board itself is JSON. MP4 video is made only on
export (H.264 + 160 kbps audio), tens of MB each. Uploads (PDFs, photos) can be up to 100 MB on Pro.
Cached lessons are reused across students, which keeps growth down.

**Recommendation: Cloudflare R2**, bucket location hint Eastern Europe.
- No egress fees, which matters because students stream the audio over and over.
- Rough cost: 1,000 active students × 15 lessons a month × 5 MB ≈ 75 GB a month added ≈ $1.10/month per month of growth.
- The VPS keeps only a working folder while a lesson is built; finished files go to R2 and are served by short-lived
  signed URLs (lesson audio, video, uploads). The narration cache and old MP4 exports can expire by rule.
- R2 is switched off on your Cloudflare account today; turning it on needs a payment method.

## 4. Subscriptions **(Ali: provider, plans, prices)**

Full comparison: `docs/billing-and-mobile-research.md`. Short version:
- Stripe and Lemon Squeezy are out (Stripe is closed to Turkey; Lemon Squeezy shuts down 31 Mar 2027).
- **Recommendation: Paddle** (merchant of record: it collects and pays VAT worldwide, accepts individuals, pays to
  Turkey by SWIFT or Payoneer, 5% + 50¢). Creem is cheaper (3.9% + 40¢) but younger.
- iyzico is the only way to get lira prices, Troy and installments, but needs a company and you handle KDV yourself.
- The app gets a provider-neutral entitlement layer, so any of these plugs in through one webhook adapter.

## 5. Phones **(Ali)**

- iOS requires Apple In-App Purchase for subscriptions bought inside the app (outside the US storefront);
  Google Play requires Play Billing in Turkey. Both take 15% at your size.
- Web subscribers can sign in to the phone apps and use what they paid for, as long as the app also sells the plan.
- **Recommendation:** make the web app excellent on phones now (installable PWA, mobile-first screens), then wrap
  it with Capacitor for both stores, with RevenueCat joining App Store, Play and Paddle into one entitlement, plus
  Sign in with Apple (required once Google sign-in is offered) and in-app account deletion.

## 6. Build order

Done on `claude/launch-accounts` (12 Dec 2026), with tests:
1. Accounts: no passwords. A 6-digit emailed code, or Google / Apple (OpenID Connect, form_post, no secrets, no
   third-party script). Sessions stored as hashes, codes rate limited per address and per email, five tries a code.
   The owner is whoever signs in with `APP_OWNER_EMAIL`. Numbered migrations (`PRAGMA user_version`).
   Download my data and Delete account in the account sheet.
2. Entitlements: plans with lesson, tutor, video and monthly dollar caps; a server-wide daily dollar cap
   (`APP_DAILY_USD_CAP`, default $20); a subscriptions table and `app/billing.mjs`, which takes events from any
   provider adapter. A student's plan is the best paid-up subscription from any provider.
6. Paddle web checkout (`app/billing-paddle.mjs`): signed webhooks, server-opened checkout, plan change, Paddle's
   portal for cancelling. Buttons in the account sheet. See section 8.
7. RevenueCat webhook (`app/billing-revenuecat.mjs`) for App Store and Google Play subscriptions, stored under
   `apple` or `google` so a student is told where to manage them. The app-side SDK comes with the Capacitor apps.
3. Mobile-first sign-in page and first-run onboarding.
4. Sign-in mail: `APP_MAIL=cloudflare` sends codes through Cloudflare Email Service (Workers Paid, 3,000 a month
   included, then $0.35 per 1,000). Needs a sending domain set up in Cloudflare.
5. `deploy/litestream.yml` for streaming the database to R2.

Still to do:
- The RevenueCat SDK in the Capacitor apps (`@revenuecat/purchases-capacitor`, logged in with the student's id).
- Media to R2 (after R2 is switched on).
- Capacitor apps; iOS through xtool if it can build a Capacitor project (see below).
- Deploy: systemd + Caddy + Litestream, new env variables, `deploy/vps.sh` rewritten (it still expects the old
  `APP_PASSWORD`). Deploy it once Ali says yes.

## 7. iOS without a Mac (xtool)

xtool builds SwiftPM packages into iOS apps on Linux and signs and installs them on devices; recent releases added
Sign in with Apple entitlements and generating Xcode projects. A Capacitor iOS app is an Xcode project, so it needs
xtool's Xcode-project build (2.0 beta), which is still to be tried. Neither xtool's README nor its release notes
mention App Store or TestFlight upload. Apple's Transporter command-line tool runs on Linux and can upload a signed
.ipa, so the likely path is xtool to build and sign with a distribution certificate, then Transporter to upload.
This gets a real test at the Capacitor step.

## 8. Billing: Paddle on the web, the stores in the apps

One plan per student, whatever they paid with. Each provider reports subscription changes to `/api/billing/<name>`;
`app/billing.mjs` stores them in `subscriptions` and the best paid-up one sets the plan. A plan bought in one place
is changed or cancelled there: the web refuses a second subscription for a student who pays through a store, and the
account sheet tells them where to manage it.

### Paddle (built)

Env: `PADDLE_WEBHOOK_SECRET`, `PADDLE_API_KEY`, `PADDLE_CLIENT_TOKEN`, `PADDLE_PRICES` (`pri_…:plus,pri_…:pro`),
`PADDLE_ENV` (`sandbox` until launch, then `live`). Checkout turns on only when the three secrets are set.

Ali sets up, in the sandbox first (sandbox-login.paddle.com), then again in live:
1. Products Plus and Pro, each with a monthly price (yearly too if wanted). Their `pri_` ids go in `PADDLE_PRICES`.
2. A notification destination: URL `<APP_PUBLIC_URL>/api/billing/paddle`, events `subscription.created`,
   `subscription.updated`, `subscription.canceled`, `subscription.past_due`, `subscription.paused`. Its secret key
   is `PADDLE_WEBHOOK_SECRET`.
3. An API key with transaction write, subscription read and write, and customer portal session write.
4. A client-side token (`PADDLE_CLIENT_TOKEN`).
5. Live only: website approval (domain, terms, privacy and refund pages) and a default payment link.

How it works: the server creates a Paddle transaction with the student's id in `custom_data` and the price from
`PADDLE_PRICES`; the browser opens it with Paddle.js. The webhook signature (`Paddle-Signature`, HMAC-SHA256 over
`ts:body`, 5-minute window, several `h1` allowed while a secret rotates) is checked before anything is read. Plan
changes use proration now (`prorated_immediately`); Ali can pick another mode. The CSP allows `cdn.paddle.com`
scripts and Paddle's checkout frames.

### App Store and Google Play: RevenueCat (Ali's choice; server side built)

Both stores make in-app purchase the only way to sell a digital subscription inside the app in Turkey. Fees at
Ali's size:
- **Apple:** 15% with the App Store Small Business Program (under $1M a year; you must enrol). Apple's page also
  names 10% for some cases (EU alternative terms, subscriptions after their first year); not confirmed for Turkey.
- **Google:** 15% on auto-renewing subscriptions in Turkey and most countries. In the US, UK, EEA, Australia and
  Japan since mid 2026 it is 10% plus a 5% billing fee, the same 15% in total.
- **Paddle on the web:** 5% + 50¢.

Two ways to check store purchases on the server:

| | Direct (StoreKit 2 and Play Billing) | RevenueCat |
|---|---|---|
| App side | A Capacitor purchase plugin per store, restore, upgrades, pending and deferred purchases | `@revenuecat/purchases-capacitor`, one API for both stores |
| Server side | Apple: App Store Server Notifications v2 (signed JWS, verify the chain to Apple's root) plus the App Store Server API. Google: Real-time developer notifications through Google Cloud Pub/Sub, then `purchases.subscriptionsv2` with a service account; purchases must be acknowledged within 3 days | One webhook adapter (about 40 lines): HMAC-signed (`X-RevenueCat-Webhook-Signature`) or a shared Authorization header |
| Linking to the student | `appAccountToken` (Apple) and `obfuscatedAccountId` (Google) | The app logs in with our user id (`app_user_id`) |
| Cost | Free | Free up to $2,500 tracked revenue a month, then 1% |
| Code to keep | Several hundred lines on two APIs that change | Small |

Ali chose RevenueCat for the two stores; Paddle goes straight to our server for the web and is not connected to
RevenueCat, so RevenueCat tracks store revenue only. The store subscriptions stay Apple's and Google's, so moving to
direct checks later loses no subscriber.

How the adapter reads RevenueCat's events (`REVENUECAT_WEBHOOK_SECRET`, URL `<APP_PUBLIC_URL>/api/billing/revenuecat`):
- The signature (`X-RevenueCat-Webhook-Signature: t=…,v1=…`, HMAC-SHA256 over `t.body`, 5-minute window) is checked first.
- `app_user_id` is the student's id; anonymous RevenueCat ids are ignored.
- Plan from entitlements: `pro` wins over `plus`. An event with neither is refused, so RevenueCat retries and shows it.
- Purchase, renewal, plan change, extension and an auto-renew cancellation keep access until `expiration_at_ms`.
  A billing issue keeps it until the grace period ends. Expiration ends it; a refund (cancel reason
  `CUSTOMER_SUPPORT`) ends it at once.
- Transfers are ignored, so set the project's restore behaviour to keep purchases with the original App User ID.

What Ali sets up for the stores:
- **App Store Connect:** Apple Developer Program ($99 a year); accept the Paid Apps agreement and add bank and tax
  details; enrol in the Small Business Program; create the app and a subscription group with Plus and Pro (prices
  per country, TRY for Turkey); an In-App Purchase key (.p8) and issuer id for server checks; the App Store Server
  Notifications URL (v2), which is RevenueCat's if RevenueCat is used.
- **Play Console:** developer account ($25 once) and identity check; a payments profile; the app with Plus and Pro
  subscriptions and base plans; a Google Cloud Pub/Sub topic for real-time notifications; a service account with
  financial access invited to Play Console. A personal account needs a closed test with 12 testers opted in for 14
  days in a row before it can publish to production.
- **RevenueCat:** a project with both apps, the keys above, entitlements `plus` and `pro`, and a webhook
  to `<APP_PUBLIC_URL>/api/billing/revenuecat` with HMAC signing on (its secret is `REVENUECAT_WEBHOOK_SECRET`);
  restore behaviour set to keep purchases with the original App User ID. Free up to $2,500 tracked revenue a month,
  then 1%.
