// Grademaxx Plus: what it is, what it costs here, and buying it. On the web Paddle sells it: the server opens each checkout,
// so the page never says whose plan it is or what it costs. In the phone apps the stores require their own purchase sheet,
// reached through RevenueCat. Every price shown is the seller's own, in the student's currency.
import { fill, h, icon, skel, toast } from './dom.js';
import { sheet } from './sheets.js';
import { apiJson, friendly, store, theme } from './store.js';

const cap = window.Capacitor, inApp = !!cap?.isNativePlatform?.(), platform = inApp ? cap.getPlatform() : null;
const SELLER = { paddle: 'on the Grademaxx website', apple: 'in the App Store', google: 'in Google Play', revenuecat: 'from us' }, HERE = { ios: 'apple', android: 'google' }[platform] || 'paddle';
const PERIODS = { year: { name: 'Yearly', months: 12 }, month: { name: 'Monthly', months: 1 } };
const refresh = async () => { store.account = await apiJson('/api/account/purchases', 'POST', {}); };

// ── The App Store and Google Play ──
const rc = (method, options = {}) => cap.nativePromise('Purchases', method, options);
let known = null;
async function phoneStore() {
  const { user, shop } = store.account, apiKey = shop.stores?.[platform];
  if (!apiKey) return null;
  if (!known) await rc('configure', { apiKey, appUserID: user.id }); else if (known !== user.id) await rc('logIn', { appUserID: user.id });
  known = user.id;
  return {
    async prices() {
      const { current } = await rc('getOfferings');
      return current?.monthly && current.annual && Object.fromEntries([['month', current.monthly], ['year', current.annual]].map(([k, x]) => [k, { amount: x.product.price, currency: x.product.currencyCode, text: x.product.priceString, pack: x }]));
    },
    async buy(period, { pack }) {
      const { customerInfo } = await rc('getCustomerInfo'), old = platform === 'android' && customerInfo.activeSubscriptions[0];
      try { await rc('purchasePackage', { aPackage: pack, ...(old && { storeProductChangeInfo: { oldProductIdentifier: old.split(':')[0] } }) }); } // on Google Play the new plan replaces the old one
      catch (e) { if (e?.data?.userCancelled || String(e?.code) === '1') return false; throw e; }
      await refresh();
      return 'You are on Plus.';
    },
    async restore() { await rc('restorePurchases'); await refresh(); },
    async manage() { window.open((await rc('getCustomerInfo')).customerInfo.managementURL || (platform === 'ios' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions'), '_blank'); },
  };
}

// ── The web ──
let script = null;
const loadPaddle = ({ clientToken, env }) => script ||= new Promise((resolve, reject) => {
  const s = Object.assign(document.createElement('script'), { src: 'https://cdn.paddle.com/paddle/v2/paddle.js', async: true });
  s.onload = () => {
    if (env !== 'live') window.Paddle.Environment.set('sandbox');
    window.Paddle.Initialize({ token: clientToken, eventCallback: (e) => { if (e.name === 'checkout.completed') toast('Payment received. Plus is on in a moment.', 6000); } });
    resolve(window.Paddle);
  };
  s.onerror = () => { script = null; reject(new Error('The prices did not load. Try again.')); };
  document.head.append(s);
});
async function webStore() {
  const { paddle } = store.account.shop;
  if (!paddle) return null;
  const Paddle = await loadPaddle(paddle);
  return {
    async prices() {
      const { data } = await Paddle.PricePreview({ items: Object.values(paddle.prices).map((priceId) => ({ priceId, quantity: 1 })) }), currency = data.currencyCode;
      const cents = 10 ** new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
      return Object.fromEntries(data.details.lineItems.map((x) => [x.price.id === paddle.prices.year ? 'year' : 'month', { amount: x.totals.total / cents, currency, text: x.formattedTotals.total }]));
    },
    async buy(period) {
      const r = await apiJson('/api/account/checkout', 'POST', { period });
      if (r.changed) return 'You pay by the year from now on.';
      Paddle.Checkout.open({ transactionId: r.transactionId, customer: { email: r.email }, settings: { theme: theme() === 'light' ? 'light' : 'dark' } });
      return '';
    },
    manage: async () => location.assign((await apiJson('/api/account/manage', 'POST', {})).url),
  };
}
const shop = () => (inApp ? phoneStore() : webStore());

/** A button that does something with the shop, and says so when it could not. */
const act = (label, run, cls = 'btn secondary sm') => h('button', { class: cls, onclick: async ({ currentTarget: b }) => { b.disabled = true; try { await run(); } catch (e) { toast(friendly(e), 5000); } finally { b.disabled = false; } } }, label);
const restore = () => act('Restore purchases', async () => { const s = await shop(); if (!s) throw new Error('Plus is not on sale in the app yet.'); await s.restore(); toast(store.account.subscription ? 'Restored. You are on Plus.' : 'There is no purchase to restore.'); }, 'linkish');

const money = (amount, currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
const longDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const nextCredits = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 1).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }); };

/** What Free and Plus give, and the two ways to pay. `why` is the limit that was just reached, if that is what opened it. */
export function openPlus(why = '') {
  const { plans, plan, subscription } = store.account || {};
  if (!plans || (plan.id !== 'free' && subscription?.period !== 'month')) return toast(why, 6000);
  const { free, plus } = plans, row = (label, a, b) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, a), h('td', {}, b)), yes = () => icon('check');
  let period = 'year', price = null, seller = null;
  const ways = h('div', { class: 'periods', role: 'radiogroup', 'aria-label': 'How to pay' }, skel(68), skel(68)), fine = h('p', { class: 'fine' }), buy = h('button', { class: 'btn primary block', disabled: true }, 'Get Plus');
  const switching = Boolean(subscription), offered = switching ? ['year'] : ['year', 'month'];
  function draw() {
    const saved = Math.round(100 * (1 - price.year.amount / 12 / price.month.amount));
    fill(ways, offered.map((k) => { const { text, amount, currency } = price[k]; return h('button', { class: 'period', role: 'radio', 'aria-checked': String(k === period), onclick: () => { period = k; draw(); } },
      h('b', {}, PERIODS[k].name), h('span', { class: 'price' }, `${text} a ${k}`), h('small', {}, k === 'year' ? `${saved}% less than monthly` : 'Stop any month'), k === 'year' ? h('small', { class: 'per' }, `${money(amount / 12, currency)} a month`) : null); }));
    fill(fine, switching ? `You pay ${price.year.text} today, less what is left of this month. ` : '', `It renews every ${period} until you cancel, which you can do any time ${inApp ? SELLER[HERE] : 'under Your account'}. `, h('a', { href: '/terms', target: '_blank' }, 'Terms'), ', ', h('a', { href: '/privacy', target: '_blank' }, 'privacy'), ' and ', h('a', { href: '/refunds', target: '_blank' }, 'refunds'), '.');
    buy.disabled = false; buy.textContent = switching ? 'Switch to yearly' : `Get Plus for ${price[period].text}`;
  }
  buy.onclick = async () => {
    buy.disabled = true;
    try { const said = await seller.buy(period, price[period]); if (said !== false) { close(); if (said) toast(said, 5000); } } catch (e) { toast(friendly(e), 5000); } finally { buy.disabled = false; }
  };
  const close = sheet({ title: switching ? 'Pay by the year' : 'Grademaxx Plus', body: h('div', { class: 'plus' }, why ? h('p', {}, why) : null,
    switching ? null : h('table', {}, h('thead', {}, h('tr', {}, h('th', {}), h('th', { scope: 'col' }, 'Free'), h('th', { scope: 'col' }, 'Plus'))), h('tbody', {},
      row('New lessons made for you, a month', free.monthlyCredits, plus.monthlyCredits), row('Messages to your tutor, a day', free.dailyTurns, plus.dailyTurns), row('Largest file you can send', `${free.maxUploadMb} MB`, `${plus.maxUploadMb} MB`),
      row('Every lesson already made', yes(), yes()), row('Practice, mock exams and your plan', yes(), yes()))),
    ways, fine), foot: [inApp && !switching ? restore() : null, buy] });
  shop().then(async (s) => { seller = s; price = s && await s.prices(); if (!price) throw new Error('Plus is not on sale yet.'); draw(); })
    .catch((e) => { fill(ways, h('p', { class: 'muted' }, friendly(e))); });
}

/** The student's plan in the account sheet: what it is, what is left of it, and where it is changed. */
export function planPart({ plan, usage, credits, subscription: sub }, leave) {
  const use = (label, left, of, note) => h('div', { class: 'plan-use' }, h('span', {}, h('span', {}, label), h('span', { class: 'muted tabular' }, `${left} of ${of} left`)), h('span', { class: 'meter' }, h('i', { style: { width: `${(100 * left) / of}%` } })), note ? h('small', { class: 'muted small' }, note) : null);
  if (plan.id === 'unlimited') return h('div', { class: 'group' }, h('h3', {}, 'Plan'), h('div', {}, h('b', {}, plan.name), h('p', { class: 'muted small' }, 'New lessons and tutor messages have no limit on your account.')));
  const line = !sub ? null : sub.status === 'past_due' ? 'The last payment did not go through. Update how you pay to keep Plus.' : `${sub.period === 'year' ? 'Yearly' : 'Monthly'}. ${sub.renews ? 'Renews' : 'Ends'} on ${longDate(sub.periodEnd)}.`, here = sub?.provider === HERE, more = () => { leave(); openPlus(); };
  return h('div', { class: 'group' }, h('h3', {}, 'Plan'), h('div', {}, h('b', {}, plan.name), line ? h('p', { class: 'muted small' }, line) : null),
    use('Credits this month', credits, plan.monthlyCredits, `One credit is one new lesson. New ones come on ${nextCredits()}.`), use('Messages to your tutor today', Math.max(0, plan.dailyTurns - usage.turnsDay), plan.dailyTurns),
    h('div', { class: 'row-actions' }, sub ? null : h('button', { class: 'btn primary sm', onclick: more }, 'Get Plus'),
      here ? act(sub.status === 'past_due' ? 'Update how you pay' : 'Change or cancel', async () => (await shop()).manage()) : null, here && sub.period === 'month' && sub.renews && sub.status === 'active' ? h('button', { class: 'btn secondary sm', onclick: more }, 'Pay by the year and save') : null,
      inApp && !sub ? restore() : null), sub && !here ? h('p', { class: 'muted small' }, `You got Plus ${SELLER[sub.provider]}. Change or cancel it there.`) : null);
}
