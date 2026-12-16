// Notifications while circle is closed - the page's side of Web Push. It
// registers the service worker (sw.js) and, if this device wants
// notifications, subscribes it at the browser's push service and tells the
// server (WebSocket message `push`). Turned off, signed out: unsubscribed.
//
// Without a service worker or push support (http, some browsers) the old
// way stays: a notification only while the page is open in the background
// (ui/notify.js).
import { state, net } from './state.js';
import { getLocale } from '../shared/i18n.js';
import { prefs } from './ui/notify.js';

let registration = null;
/** True while this device has a push subscription the server knows. */
export let pushOn = false;

export const canPush = () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis;

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function unb64u(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

/** Registers the service worker; a tap on a notification lands here as a message. */
export async function initWorker(openChat) {
  if (!('serviceWorker' in navigator) || !isSecureContext) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.t === 'open' && typeof e.data.chat === 'string') openChat(e.data.chat);
  });
  try {
    registration = await navigator.serviceWorker.register('sw.js', { type: 'module' });
  } catch { /* no worker - notifications only while open */ }
}

/**
 * Brings the subscription in line with the settings: on (permission given) -
 * subscribed and known to the server; off - unsubscribed. Called after every
 * greeting from the server and after every change in the settings.
 */
export async function syncPush() {
  pushOn = false;
  if (!canPush() || !state.pushKey) return;
  const reg = registration || await navigator.serviceWorker.ready.catch(() => null);
  if (!reg) return;
  try {
    let sub = await reg.pushManager.getSubscription();
    const want = prefs().notify && Notification.permission === 'granted';
    if (!want) {
      if (sub) { net.send({ t: 'push', off: sub.endpoint }); await sub.unsubscribe(); }
      return;
    }
    // Made for another server key (new data directory): subscribe anew.
    const key = sub?.options?.applicationServerKey;
    if (sub && key && b64u(key) !== state.pushKey) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(state.pushKey) });
    net.send({ t: 'push', sub: sub.toJSON(), lang: getLocale(), preview: prefs().preview });
    pushOn = true;
  } catch { /* refused or no push service reachable - notifications only while open */ }
}

/** Before signing out: this device gets no more notes. */
export async function stopPush() {
  pushOn = false;
  try {
    const sub = await (registration || await navigator.serviceWorker?.ready)?.pushManager.getSubscription();
    if (sub) { net.send({ t: 'push', off: sub.endpoint }); await sub.unsubscribe(); }
  } catch { /* nothing to undo */ }
}
