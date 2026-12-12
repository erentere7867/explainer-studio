# Billing and mobile shipping research for a Turkey-based solo developer (as of 12 Dec 2026)

## Headline findings
- **Lemon Squeezy is closed to new sign-ups and shuts down on 31 Mar 2027**, so it is ruled out. Its successor, Stripe Managed Payments, **does not list Türkiye** as a supported business location. Stripe itself is not available to Turkey-based businesses either.
- These merchant-of-record (MoR) providers do accept Turkey-based sellers: **Paddle, Polar, Creem and Gumroad**. Each one handles VAT and sales tax worldwide for you.
- Local Turkish processors (**iyzico, PayTR, Param**) are **not MoR**. They are the only way to offer TRY pricing, Troy cards and taksit (installments), but they need a registered business.
- On phones, **iOS requires Apple In-App Purchase (IAP) for digital subscriptions in every storefront except the US.** Google Play requires Play Billing in Turkey. Its alternative "billing choice" program covers only the US, EEA, UK, Australia and Japan.

## Part A: Subscription payment providers

| Provider | MoR? | Fees (official) | Payout to Turkey | Individual OK? | TRY / Troy / taksit | Notes |
|---|---|---|---|---|---|---|
| **Paddle** | Yes | 5% + 50¢, no monthly fee | SWIFT wire (flat 15 USD/EUR/GBP fee, plus any intermediary bank fees) or Payoneer (Payoneer's own fees). Up to 1.5% FX margin if the payout currency differs from your balance currency | Yes. Its business-ID step "is not required for individuals or sole traders". A domain review comes first | TRY not confirmed. No Troy or taksit found | Turkish companies HubX, Codeway and AppNation use it. Trials, proration, dunning, customer portal and signed webhooks are mature. Integrates with RevenueCat |
| **Lemon Squeezy** | Yes | Was 5% + 50¢ | Listed Turkey for bank payouts | — | — | **No new sign-ups. Shuts down 31 Mar 2027.** Migration goes to Stripe Managed Payments, which is not available in TR |
| **Polar.sh** | Yes | New organisations: Starter 5% + 50¢, or Pro $20/mo at 3.8% + 40¢. **+1.5% on non-US cards.** Stripe payout fees passed on. $15 per dispute | Turkey listed. Pays out through Stripe Connect Express (cross-border) | Uncertain for TR individuals; check Stripe's Express "recipient" requirements for TR | No | Developer-friendly API and webhooks. Fees are charged on the tax-inclusive total |
| **Creem** | Yes | 3.9% + 40¢, no monthly fee | Bank transfer (greater of 1% or 7 USD/EUR) or USDC (2%). Paid on the 1st and 15th. $50 minimum. 7–12 day risk hold | Turkey listed (143 countries). Individuals not confirmed | No | Cheapest MoR on paper. Younger company, so it carries more counterparty risk |
| **FastSpring** | Yes | No public rate; quote only, by volume | — | Quote form asks for a company and a work email | — | Aimed at larger software sellers. Poor fit at this stage |
| **Gumroad** | Yes, since 1 Jan 2025 | 10% + 50¢ on direct sales (30% via Discover) | **Bank payout in TRY**, paid on Tuesdays | Yes (creator platform) | Pays out in TRY; no Troy or taksit | Expensive. Basic subscription features, weak SaaS webhooks and billing control |
| **iyzico (Abonelik)** | No | From ~2.49% + 0.25 TL (company rate, Oct 2025). Subscription package ₺199/mo after the first 3 months. Multi-currency add-on 99 TL/yr | Settles in TRY. Foreign-currency payments are converted at the Central Bank rate minus a fee | Sole proprietorship (şahıs şirketi) or Ltd. Individuals only get "pay by link" | **TRY, Troy, taksit: yes** | Supports trials and recurring charges on daily/weekly/monthly/yearly periods. Dunning and card-update features not documented. **You issue invoices (e-Arşiv) and handle KDV and foreign VAT yourself** |
| **PayTR** | No | Quote | TRY | Company | TRY, Troy, taksit | Recurring charges use stored cards: **you schedule and retry charges** (non-3D, must be enabled by PayTR). Accepts TL, EUR and USD |
| **Param** | No | Virtual POS at 2.29% (page also shows 1.29%) | TRY | Company | TRY, Troy | **Its parent (TURK Elektronik Para) is under TMSF trusteeship**, a red flag. No subscription product documented |
| **Stripe** | — | — | — | — | — | **Türkiye is not on stripe.com/global.** The route is a Stripe Atlas US LLC (about $500 plus a registered agent and US filings such as Form 5472). Managed Payments costs Stripe fees + 3.5%, with Billing billed separately |
| **RevenueCat** | No (a layer on top) | Free up to $2.5k monthly tracked revenue, then 1% | — | — | — | Unifies App Store, Play and web. Supports **Paddle Billing**, Stripe Billing and its own Web Billing (which needs Stripe) |

**KYC caveats.** I found no official statement about how hard KYC is for Turkish sellers. In practice, MoRs review your domain: they expect a live site with pricing, Terms, Privacy and Refund pages, and they may question "AI wrapper" products. Polar and Creem pay out through Stripe Connect and banking partners, and whether they accept TR individuals is **unverified**. I could not confirm that Paddle supports TRY as a currency. I also could not confirm Wise USD account availability for Turkish residents.

## Part B: Shipping on phones

| Path | Effort | Store billing rules | Notes |
|---|---|---|---|
| **1. Improve the PWA** | Low | None, so you can use any web provider | Android: installable with an install prompt and full push. iOS: no install prompt (users add it manually via Share), Web Push only on iOS 16.4+ **after adding to the Home Screen**, storage evicted after about 7 days unused, no background sync. **In the EU, iOS 17.4+ opens home-screen web apps as Safari tabs, with no push.** No store presence |
| **2a. TWA / Bubblewrap (Android only)** | Low | Play Billing required for digital subscriptions in TR (TWAs can use the Digital Goods API) | Needs assetlinks.json signed with the Play app-signing key. **New personal Play accounts need 12 testers opted in for 14 days** before production |
| **2b. Capacitor (iOS + Android)** | Medium: reuses the web code base | iOS: IAP. Android: Play Billing. RevenueCat has a Capacitor SDK | To pass Apple 4.2 (no "repackaged website"; 4.2.7(e) bars thin clients), add native value: push, offline, haptics, share, widgets. Also add native sign-in |
| **3. React Native / native** | High: rewrite the UI | Same rules as Capacitor | Best UX. Overkill for a solo developer right now |

### Apple rules
- **3.1.1:** Unlocking features or subscriptions "must use in-app purchase."
- **3.1.1(a) and 3.1.3(a):** External-link entitlements are limited to specific storefronts. Reader apps cover only magazines, news, books, audio, music and video, so **a study app does not qualify**.
- **US storefront:** After the Epic contempt order (30 Apr 2025), apps may include buttons and links to web checkout with no entitlement. The Ninth Circuit (11 Dec 2025) upheld the contempt finding but said Apple may charge a "reasonable" commission on linked purchases, with the rate sent back to the district court. **The Supreme Court granted cert on 30 Jun 2026; argument is set for 11 Jan 2027.** Assume the US 0% link-out could change.
- **3.1.3(b) Multiplatform:** Web subscribers can sign in and use what they paid for, provided the subscription **is also offered as IAP in the app**. Outside the US, you must not point users to web pricing from inside the app.
- **Commission:** The Small Business Program (under $1M in proceeds) charges **15%**. Subscriptions also drop to 15% after a subscriber's first year.
- **4.8 Login:** If you offer Google sign-in, you must also offer an equivalent privacy-preserving login. In practice that is **Sign in with Apple**. It is exempt if you use only your own email/password accounts.
- **Account deletion** inside the app is required (Apple 5.1.1(v); Play also requires it). This is from my own knowledge; I did not re-check it this session.

### Google rules
- Play Billing is required for digital goods. The **billing choice program** (alternative billing or external links) covers only the US, EEA, UK, Australia and Japan. **Not Turkey.**
- **Fees:** Rest-of-world subscriptions pay **15%**. In the US, EEA and UK since 30 Jun 2026, subscriptions pay a 10% service fee plus a 5% billing fee. The new structure reaches the rest of the world by 30 Sep 2027. Google says it has resolved its disputes with Epic worldwide.

### Web and store coexistence
Use your own account system as the source of truth, keyed to your user ID.
- Feed RevenueCat from App Store, Play and Paddle (natively supported), or handle webhooks from each into your database yourself.
- Web subscribers sign in on mobile and get access. In-app purchasers get the same entitlement on web.

## Recommendation

**(a) Web provider: Paddle**, with **Creem** as the cheaper alternative.
- Paddle is an established MoR, accepts individuals and Turkish sellers (with Turkish customers on record), pays out by Payoneer or SWIFT, has complete subscription tooling, and integrates natively with RevenueCat.
- Creem is about 20¢ cheaper per sale, but the company is younger.
- Avoid Lemon Squeezy (shutting down), Gumroad (10%) and the Stripe/Atlas route (US LLC overhead).
- **Optional later:** once you form a şahıs şirketi, add **iyzico Abonelik for Turkish customers only**, to offer TRY prices, Troy and taksit. You would then handle KDV and e-invoicing yourself (get a mali müşavir, i.e. an accountant).

**(b) Mobile path:**
1. Polish the PWA now. This is free and works best on Android.
2. Then ship with **Capacitor** to both stores, using **RevenueCat** for IAP and Play Billing, plus Sign in with Apple, push and in-app account deletion, so the app clears guideline 4.2.
3. Offer the web subscription in parallel and sync entitlements by account. On the US iOS storefront you may add a link-out to web checkout.

Capacitor reuses the existing code base, which suits a solo developer. TWA alone doesn't cover iOS, and React Native means a rewrite.

## Net per $9.99/month subscription
Fees are calculated on $9.99. Real net is lower when prices include VAT, because MoRs and the stores charge on the tax-inclusive total and remit tax out of it.

| Channel | Fee per sale | Net to developer | Extra costs |
|---|---|---|---|
| Creem | 3.9% + 0.40 = $0.79 | **$9.20** | Payout fee: 1%, minimum $7 |
| Paddle | 5% + 0.50 = $1.00 | **$8.99** | $15 per SWIFT payout or Payoneer fees; FX margin up to 1.5% |
| Polar Starter (non-US card) | 6.5% + 0.50 = $1.15 | **$8.84** ($8.99 with a US card) | Stripe payout fees |
| Gumroad | 10% + 0.50 = $1.50 | **$8.49** | — |
| iyzico (TR, not MoR) | ~2.49% + ~₺0.25 ≈ $0.26 | **≈ $9.73** before KDV | ₺199/mo; you remit 20% KDV and file taxes yourself |
| Stripe via US LLC + Managed Payments (US card) | 2.9% + 0.30 + 3.5% + 0.7% Billing ≈ $1.01 | **≈ $8.98** | LLC costs; +1.5% on international cards |
| Lemon Squeezy | — | n/a | Closed |
| Apple IAP (Small Business Program) | 15% = $1.50 | **$8.49** | $99/yr developer fee |
| Google Play (subscription) | 15% = $1.50 | **$8.49** | $25 one-time |
| RevenueCat layer | 0% under $2.5k MTR, then 1% | about −$0.10 above the threshold | — |

## Sources
- Lemon Squeezy shutdown: https://www.lemonsqueezy.com/blog/2026-update ; https://docs.lemonsqueezy.com/help/getting-started/supported-countries
- Stripe: https://stripe.com/global ; https://docs.stripe.com/payments/managed-payments/eligibility ; https://stripe.com/managed-payments
- Paddle: https://paddle.com/pricing ; https://www.paddle.com/help/manage/get-paid/is-there-a-fee-taken-for-payouts ; https://www.paddle.com/help/legal/sanctions/which-countries-are-supported-by-paddle ; https://www.paddle.com/help/start/account-verification/what-is-business-verification ; https://www.paddle.com/billing/turkey ; https://www.paddle.com/blog/payments-in-turkey
- Polar: https://polar.sh/docs/fees ; https://polar.sh/docs/merchant-of-record/supported-countries
- Creem: https://creem.io/pricing ; https://docs.creem.io/merchant-of-record/finance/payouts ; https://docs.creem.io/merchant-of-record/supported-countries
- FastSpring: https://fastspring.com/pricing/
- Gumroad: https://gumroad.com/taxes ; https://gumroad.com/help/article/13-getting-paid
- iyzico: https://www.iyzico.com/en/business/subscription-system ; https://iyzico.com/en/help-center/application ; https://www.ticimax.com/blog/iyzico-komisyon-oranlari
- PayTR: https://dev.paytr.com/en/direkt-api/kart-saklama-api/kayitli-kart-tekrarlayan-odeme
- Param: https://param.com.tr/en/faq-business
- RevenueCat: https://revenuecat.com/pricing ; https://www.revenuecat.com/docs/web/overview.md ; https://www.revenuecat.com/blog/engineering/app-store-fees.md
- Apple: https://developer.apple.com/app-store/review/guidelines/ ; https://developer.apple.com/app-store/small-business-program/
- Epic v. Apple: https://finance.yahoo.com/news/appeals-court-backs-contempt-finding-011715250.html ; https://www.macrumors.com/2026/04/29/epic-games-wins-reversal-app-store-fee-battle/ ; https://www.supremecourt.gov/docket/docketfiles/html/public/25-1311.html
- Google Play: https://support.google.com/googleplay/android-developer/answer/17161464?hl=en ; https://support.google.com/googleplay/android-developer/answer/112622?hl=en ; https://android-developers.googleblog.com/2026/06/play-expanded-billing.html ; https://android-developers.googleblog.com/2026/03/a-new-era-for-choice-and-openness.html
- iOS PWA limits: https://www.magicbell.com/blog/pwa-ios-limitations-safari-support-complete-guide
- TWA notes: https://dev.to/markusbnet/how-i-shipped-my-pwa-to-google-play-as-a-twa-and-what-actually-went-wrong-392j
