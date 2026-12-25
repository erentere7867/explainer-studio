// Entitlements: what a student's plan lets them do, and whether a subscription of theirs is paid up. Provider-neutral: a
// billing provider (web checkout or an app store) only reports subscriptions through an adapter; nothing here knows its
// name. Prices live in the provider's catalogue, so a plan here holds limits, not money.

/** A credit is one new lesson made for the student; lessons that are already there cost nothing. monthlyUsd is the
 * backstop: what a student's own AI calls may cost in a month, whatever the counts say. */
export const PLANS = {
  free: { id: 'free', name: 'Free', monthlyCredits: 5, dailyTurns: 30, monthlyUsd: 1, maxUploadMb: 25 },
  plus: { id: 'plus', name: 'Plus', monthlyCredits: 30, dailyTurns: 250, monthlyUsd: 6, maxUploadMb: 100 },
  unlimited: { id: 'unlimited', name: 'Unlimited', monthlyCredits: Infinity, dailyTurns: Infinity, monthlyUsd: Infinity, maxUploadMb: 100 },
  owner: { id: 'owner', name: 'Owner', monthlyCredits: Infinity, dailyTurns: Infinity, monthlyUsd: Infinity, maxUploadMb: 100 },
};
/** A renewal is reported a little after the period it extends has ended; nobody loses Plus in between. */
const LATE = 864e5;

function periodBounds(now = Date.now()) {
  const d = new Date(now);
  return { monthStart: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), dayStart: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) };
}

export const isOwner = (user) => user?.role === 'owner' || user?.id === 'owner';

/** The plan in force: Unlimited for an account granted it (its role, which billing never writes), else Plus until its paid time ends (plan_until), then Free. */
export function planOf(user, now = Date.now()) {
  if (isOwner(user)) return PLANS.owner;
  if (user?.role === 'unlimited') return PLANS.unlimited;
  return user?.plan === 'plus' && Number(user.plan_until) > now ? PLANS.plus : PLANS.free;
}

/** Until when a subscription gives Plus. One whose last payment failed (past_due) counts while the provider tries again. */
export const paidUntil = (s) => (s.status === 'ended' ? 0 : s.periodEnd + (s.renews && s.status === 'active' ? LATE : 0));
/** The subscription a student is on: of those still paid up, the one that lasts longest. */
export const currentOf = (subscriptions, now = Date.now()) =>
  subscriptions.filter((s) => paidUntil(s) > now).sort((a, b) => paidUntil(b) - paidUntil(a))[0] || null;

/** Can a student on `plan` with this month's `usage` (db.usageSummary) start this kind of work: 'lesson', 'turn' (a message
 * to the tutor) or 'practice' (new questions)? Reading an upload and anything already made only needs money left. A limit is a 402: the page shows the plans. */
export function allows(plan, usage, kind) {
  if (plan.id === 'owner') return { ok: true };
  const over = (error) => ({ ok: false, status: 402, error });
  if (kind === 'lesson' && usage.lessonsMonth >= plan.monthlyCredits) return over(`You have used all ${plan.monthlyCredits} of your credits for this month. New ones come on the 1st.`);
  if (kind === 'turn' && usage.turnsDay >= plan.dailyTurns) return over(`You have sent all ${plan.dailyTurns} of today's messages to your tutor. You can go on tomorrow.`);
  if ((usage.usdMonth || 0) >= plan.monthlyUsd) return over('You have used up what your plan includes this month. It starts again on the 1st.');
  return { ok: true };
}

export function quotaCheck(db, user, kind) {
  if (!user) return { ok: false, status: 401, error: 'sign in first' };
  const plan = planOf(user);
  if (plan.id === 'owner') return { ok: true };
  if (db.overDailyBudget()) return { ok: false, status: 503, error: 'the server has reached its limit for today; try again tomorrow' };
  return allows(plan, db.usageSummary(user.id, periodBounds()), kind);
}

const shown = ({ monthlyUsd, ...plan }) => plan;
/** `shop` is where Plus can be bought (billing.shop); without it the page keeps what it already knows. */
export function accountSummary(db, user, shop) {
  const plan = planOf(user), { usdMonth, ...usage } = db.usageSummary(user.id, periodBounds());
  const sub = plan.id === 'owner' ? null : currentOf(db.subscriptionsOf(user.id));
  return {
    ...(shop && { shop }),
    user: { id: user.id, email: user.email, name: user.name, plan: plan.id, role: user.role, hasPassword: Boolean(user.has_password || user.password_hash) },
    plan: shown(plan), usage, plans: { free: shown(PLANS.free), plus: shown(PLANS.plus) },
    subscription: sub && { provider: sub.provider, status: sub.status, period: sub.period, periodEnd: sub.periodEnd, renews: Boolean(sub.renews) },
    credits: plan.monthlyCredits === Infinity ? null : Math.max(0, plan.monthlyCredits - usage.lessonsMonth),  // left this month
  };
}
