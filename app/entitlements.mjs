// Entitlements: what a student's plan lets them do, and which plan their subscriptions grant. Provider-neutral: a
// billing provider (web checkout or an app store) only reports subscription events through an adapter; nothing here
// knows its name. Prices live in the provider's catalogue, so a plan here holds limits, not money.

/** monthlyUsd caps what one student's AI calls may cost in a month, whatever the lesson count says. */
export const PLANS = {
  free: { id: 'free', name: 'Free', rank: 0, monthlyLessons: 15, dailyTurns: 30, monthlyUsd: 0.75, maxUploadMb: 25, features: ['15 lessons made for you a month', 'Every lesson that is already there, without limit', '30 tutor messages a day', 'Practice and review'] },
  plus: { id: 'plus', name: 'Plus', rank: 1, monthlyLessons: 120, dailyTurns: 250, monthlyUsd: 5, maxUploadMb: 50, features: ['120 lessons made for you a month', '250 tutor messages a day', '50 MB uploads'] },
  pro: { id: 'pro', name: 'Pro', rank: 2, monthlyLessons: 500, dailyTurns: 1000, monthlyUsd: 12, maxUploadMb: 100, features: ['500 lessons made for you a month', '1,000 tutor messages a day', '100 MB uploads'] },
  owner: { id: 'owner', name: 'Owner', rank: 9, monthlyLessons: Infinity, dailyTurns: Infinity, monthlyUsd: Infinity, maxUploadMb: 100, features: ['Unlimited'] },
};
export const PAID = ['plus', 'pro'];
const STATUSES = ['active', 'trialing', 'past_due', 'canceled', 'expired', 'refunded'];
/** Statuses that keep access; a failed renewal (past_due) keeps it while the provider retries the card. */
const GRANTS = new Set(['active', 'trialing', 'past_due']);

function periodBounds(now = Date.now()) {
  const d = new Date(now);
  return { monthStart: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), dayStart: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) };
}

export const isOwner = (user) => user?.role === 'owner' || user?.id === 'owner';

/** The plan in force: a paid plan until its period ends (plan_until), then Free. */
export function planOf(user, now = Date.now()) {
  if (isOwner(user)) return PLANS.owner;
  const plan = PAID.includes(user?.plan) && Number(user.plan_until) > now ? PLANS[user.plan] : null;
  return plan || PLANS.free;
}

/** Which plan a student's subscriptions grant, until when, and from which subscription: the best one still paid up. */
export function grantOf(subscriptions, now = Date.now()) {
  let best = { plan: 'free', until: null };
  for (const s of subscriptions) {
    if (!PAID.includes(s.plan) || !GRANTS.has(s.status) || !(Number(s.periodEnd) > now)) continue;
    const better = PLANS[s.plan].rank - PLANS[best.plan].rank;
    if (better > 0 || (better === 0 && Number(s.periodEnd) > best.until)) best = { plan: s.plan, until: Number(s.periodEnd), provider: s.provider, ref: s.ref, status: s.status };
  }
  return best;
}

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
/** One provider event in the one shape every adapter must produce; anything else is refused before it is stored. */
export function normalizeEvent(e) {
  const out = { provider: String(e?.provider || ''), ref: String(e?.ref || ''), userId: String(e?.userId || ''), plan: String(e?.plan || ''),
    status: String(e?.status || ''), periodEnd: Number(e?.periodEnd) || 0, at: Number(e?.at) || Date.now() };
  if (!/^[a-z0-9_-]{2,32}$/.test(out.provider) || !out.ref || !out.userId) throw bad('incomplete subscription event');
  if (!PAID.includes(out.plan)) throw bad(`unknown plan ${out.plan}`);
  if (!STATUSES.includes(out.status)) throw bad(`unknown status ${out.status}`);
  return out;
}

/** Can a student on `plan` with this month's `usage` (db.usageSummary) start this kind of work: 'lesson', 'turn' (a message
 * to the tutor) or 'practice' (new questions)? Reading an upload and anything already made only needs money left. */
export function allows(plan, usage, kind) {
  if (plan.id === 'owner') return { ok: true };
  const over = (msg) => ({ ok: false, status: 402, error: `${msg} on the ${plan.name} plan.`, upgrade: plan.id !== 'pro' });
  if ((usage.usdMonth || 0) >= plan.monthlyUsd) return over('This month\'s allowance is used up');
  if (kind === 'lesson' && usage.lessonsMonth >= plan.monthlyLessons) return over(`You have used your ${plan.monthlyLessons} new lessons this month`);
  if (kind === 'turn' && usage.turnsDay >= plan.dailyTurns) return over(`You have used your ${plan.dailyTurns} tutor messages for today`);
  return { ok: true };
}

export function quotaCheck(db, user, kind) {
  if (!user) return { ok: false, status: 401, error: 'sign in first' };
  const plan = planOf(user);
  if (plan.id === 'owner') return { ok: true };
  if (db.overDailyBudget()) return { ok: false, status: 503, error: 'the server has reached its limit for today; try again tomorrow' };
  return allows(plan, db.usageSummary(user.id, periodBounds()), kind);
}

const shown = ({ monthlyUsd, rank, ...plan }) => plan;
/** extra: what the server adds, such as whether web checkout is set up. */
export function accountSummary(db, user, extra = {}) {
  const plan = planOf(user), { usdMonth, ...usage } = db.usageSummary(user.id, periodBounds());
  const sub = plan.id === 'owner' ? null : grantOf(db.subscriptionsOf(user.id));
  return {
    ...extra, subscription: sub?.provider ? { provider: sub.provider, status: sub.status } : null,
    user: { id: user.id, email: user.email, name: user.name, plan: plan.id, role: user.role, hasPassword: Boolean(user.has_password || user.password_hash) },
    plan: shown(plan), usage, planUntil: plan.id === user.plan ? user.plan_until || null : null,
    credits: plan.id === 'owner' ? null : Math.max(0, plan.monthlyLessons - usage.lessonsMonth),  // lessons left this month
    plans: ['free', ...PAID].map((id) => shown(PLANS[id])),
  };
}
