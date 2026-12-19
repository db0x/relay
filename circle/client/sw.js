// The service worker: what runs while circle is closed. It makes circle
// installable as an app and shows the notifications that arrive by Web Push
// (server/push.js).
//
// A note from the server only says which chat and which message, and from
// whom. The text itself stays end-to-end encrypted: the worker fetches the
// message (api/push/msg, with the session's cookie) and opens it with the key
// this browser keeps (IndexedDB, js/e2e.js) - neither the server nor the push
// service ever sees it. Without a key, without a session or with "show text"
// off, the notification only says who wrote.
//
// A module worker: no import map here - the server delivers the @noble
// imports as relative paths (server/index.js, withBareImports).
import { loadKey, decrypt } from './js/e2e.js';
import { registerLocale, setLocale, hasLocale, t } from './shared/i18n.js';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** The catalog of the device's language, fetched once. */
async function useLanguage(code) {
  const lang = /^[a-z]{2}$/.test(code || '') ? code : 'en';
  if (!hasLocale(lang)) {
    try {
      const res = await fetch(`i18n/${lang}.json`);
      if (res.ok) registerLocale(lang, await res.json());
    } catch { /* offline - the key itself shows */ }
  }
  setLocale(hasLocale(lang) ? lang : 'en');
}

/** The text of the message the note points to - or null. */
async function openText(note) {
  try {
    const res = await fetch(`api/push/msg?c=${encodeURIComponent(note.c)}&s=${Number(note.s)}`, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const entry = await res.json();
    const key = await loadKey(note.h);
    if (!key) return null;
    const text = await decrypt(key, note.c, entry.env);
    return typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : null;
  } catch {
    return null;
  }
}

self.addEventListener('push', (event) => event.waitUntil((async () => {
  let note;
  try { note = event.data.json(); } catch { return; }
  if (!note?.c) return;
  // Someone is looking at circle right now: the page shows it itself.
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (windows.some(w => w.focused && w.visibilityState === 'visible')) return;
  await useLanguage(note.l);
  const text = note.p ? await openText(note) : null;
  const group = typeof note.g === 'string';
  const title = group ? (note.g || note.f) : note.f;
  const body = text
    ? (group ? `${note.f}: ${text}` : text)
    : (group ? t('push.from', { name: note.f }) : t('notify.hidden'));
  await self.registration.showNotification(title, {
    body: body.length > 180 ? body.slice(0, 179) + '…' : body,
    tag: note.c,                 // one notification per chat, the newest wins
    renotify: true,
    icon: 'img/icon-192.png',
    badge: 'img/badge-96.png',
    data: { chat: note.c }
  });
})()));

// A tap on the notification: to the chat - in the open window if there is one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const chat = event.notification.data?.chat;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = windows[0];
    if (win) {
      await win.focus();
      if (chat) win.postMessage({ t: 'open', chat });
      return;
    }
    await self.clients.openWindow(chat ? `./#/c/${encodeURIComponent(chat)}` : './');
  })());
});
