export const PLANS = {
  free: {
    id: 'free',
    name: 'Free',
    price: '$0/mo',
    monthlyLessons: 15,
    dailyTutorTurns: 30,
    monthlyVideos: 5,
    cacheEnabled: true,
    maxUploadMb: 25,
    features: ['15 lessons / month', '30 tutor turns / day', 'Instant cached lessons'],
  },
  plus: {
    id: 'plus',
    name: 'Plus',
    price: '$12/mo',
    monthlyLessons: 120,
    dailyTutorTurns: 250,
    monthlyVideos: 40,
    cacheEnabled: true,
    maxUploadMb: 50,
    features: ['120 lessons / month', '250 tutor turns / day', '50 MB PDF & photo uploads'],
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    price: '$29/mo',
    monthlyLessons: 500,
    dailyTutorTurns: 1000,
    monthlyVideos: 200,
    cacheEnabled: true,
    maxUploadMb: 100,
    features: ['500 lessons / month', '1,000 tutor turns / day', '100 MB uploads & priority MP4'],
  },
  owner: {
    id: 'owner',
    name: 'Owner',
    price: 'Owner',
    monthlyLessons: 100000,
    dailyTutorTurns: 100000,
    monthlyVideos: 100000,
    cacheEnabled: true,
    maxUploadMb: 100,
    features: ['Unlimited workspace access'],
  },
};

/** UTC month and day start timestamps used for quota aggregation. */
export function periodBounds(now = Date.now()) {
  const d = new Date(now);
  const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0);
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0);
  return { monthStart, dayStart };
}

/** Returns the plan object for a user, defaulting to Free. */
export function planOf(user) {
  return PLANS[user?.plan] || PLANS.free;
}

/**
 * Checks whether `user` is within quota and server dailyCap for `kind` ('lesson' | 'narrate' | 'video' | 'tutor').
 * Server-wide `dailyCap` is enforced for every user whenever `cost > 0`.
 */
export function quotaCheck(db, ledger, user, kind, cost = 1, { cached = false } = {}) {
  if (!user) return { ok: false, status: 401, error: 'sign in first' };
  const isOwner = user.role === 'owner' || user.id === 'owner';

  if (cost > 0 && ledger?.canSpend && !ledger.canSpend(cost)) {
    return {
      ok: false,
      status: 503,
      error: 'the server has reached its lesson limit for today; try again tomorrow',
    };
  }

  if (isOwner) {
    return { ok: true, plan: PLANS.owner };
  }

  const plan = planOf(user);
  if (cached && kind === 'lesson') {
    return { ok: true, cached: true, plan };
  }
  const usage = db.usageSummary(user.id, periodBounds());
  if ((kind === 'lesson' || kind === 'narrate') && usage.lessonsMonth >= plan.monthlyLessons) {
    return {
      ok: false,
      status: 402,
      error: `Monthly lesson limit reached (${plan.monthlyLessons} on ${plan.name} plan).`,
    };
  }
  if (kind === 'video' && (usage.videosMonth || 0) >= plan.monthlyVideos) {
    return {
      ok: false,
      status: 402,
      error: `Monthly video export limit reached (${plan.monthlyVideos} on ${plan.name} plan).`,
    };
  }
  if (kind === 'tutor' && usage.tutorDay >= plan.dailyTutorTurns) {
    return {
      ok: false,
      status: 402,
      error: `Daily tutor turn limit reached (${plan.dailyTutorTurns} on ${plan.name} plan).`,
    };
  }
  return { ok: true, plan, usage, cost };
}

/** Builds the canonical public account summary payload for `user`. */
export function accountSummary(db, ledger, user, { allowPlanSwitch = false } = {}) {
  const plan = planOf(user);
  const usage = db.usageSummary(user.id, periodBounds());
  const credits = user.id === 'owner'
    ? ledger.balance('owner')
    : Math.max(0, plan.monthlyLessons - usage.lessonsMonth);

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      plan: user.plan,
      role: user.role,
    },
    plan,
    credits,
    usage,
    canSwitchPlan: Boolean(allowPlanSwitch),
    plans: Object.values(PLANS).filter((p) => p.id !== 'owner'),
  };
}
