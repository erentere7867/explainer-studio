// Study reminders as notifications on this device: Web Push through the app's service worker (/sw.js).
import { api, apiJson } from './store.js';

export const canNotify = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = (b64) => Uint8Array.from(atob(`${b64}${'==='.slice((b64.length + 3) % 4)}`.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const subscription = async () => (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription() ?? null;

/** Whether this device gets the student's reminders as notifications. */
export const notifying = async () => canNotify() && Notification.permission === 'granted' && Boolean(await subscription());

/** Turns notifications on (from a tap: asking for permission needs one) or off. Resolves with why it could not, or null. */
export async function setNotifying(on) {
  if (!canNotify()) return 'This browser cannot show notifications here. On iPad and iPhone, add the app to the Home Screen first.';
  if (!on) {
    const sub = await subscription();
    if (sub) { try { await apiJson('/api/push/subscription', 'DELETE', { endpoint: sub.endpoint }); } finally { await sub.unsubscribe().catch(() => {}); } }
    return null;
  }
  if (await Notification.requestPermission() !== 'granted') return 'Notifications are blocked for this app. Allow them in the device settings, then try again.';
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { publicKey } = await api('/api/push/key');
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await apiJson('/api/push/subscription', 'POST', { subscription: sub.toJSON() });
  return null;
}
