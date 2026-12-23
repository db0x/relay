// Service Worker — nur fuer Chat-Mitteilungen per Web Push, wenn Relay zu ist.
// Kein Cache, kein Abfangen von Anfragen: Relay laeuft weiter wie ohne ihn.
// Ausgeliefert unter BASE/sw.js (app.js), damit sein Bereich ganz Relay ist.
//
// Eine Meldung von circle sagt nur, welcher Chat, welche Nachricht, von wem.
// Der Text bleibt Ende-zu-Ende verschluesselt: der Worker holt die Nachricht
// (circle/api/push/msg, mit dem Sitzungs-Cookie) und oeffnet sie mit dem
// Schluessel dieses Browsers (IndexedDB, crypto.js) — weder circle noch der
// Push-Dienst sehen ihn je. Ohne Schluessel, ohne Sitzung oder mit
// ausgeschalteter Vorschau sagt die Mitteilung nur, wer geschrieben hat.
//
// Adressen sind relativ zum Ort des Workers, also zu BASE/.
import { loadKey, decrypt } from "./static/js/chat/crypto.js";
import { dateiLesen, dateiZeile } from "./static/js/chat/dateiformat.js";
import { uebersetzer, gueltig, VORGABE } from "./static/js/core/i18n-kern.js";

// Sprache: die Seite meldet den Worker als sw.js?lang=xx an (hinweise.js).
// Die Texte holt er erst bei der ersten Mitteilung und behaelt sie.
const LANG = gueltig(new URL(self.location.href).searchParams.get("lang")) || VORGABE;
let tPromise = null;
function texte() {
  const laden = (l) => fetch(`static/locales/${l}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  tPromise ??= Promise.all([laden(LANG), LANG === VORGABE ? null : laden(VORGABE)])
    .then(([dict, ersatz]) => uebersetzer(LANG, dict, ersatz));
  return tPromise;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** Der Text der Nachricht, auf die die Meldung zeigt — oder null. */
async function textHolen(note) {
  try {
    const res = await fetch(`circle/api/push/msg?c=${encodeURIComponent(note.c)}&s=${Number(note.s)}`,
      { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return null;
    const entry = await res.json();
    const key = await loadKey(note.h);
    if (!key) return null;
    let text = await decrypt(key, note.c, entry.env);
    if (text !== null && entry.env.f) {
      const d = dateiLesen(text, entry.env.f);
      text = d && dateiZeile(d);
    }
    return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : null;
  } catch {
    return null;
  }
}

self.addEventListener("push", (event) => event.waitUntil((async () => {
  let note;
  try { note = event.data.json(); } catch { return; }
  if (!note?.c) return;
  // Relay ist gerade vorn: die Seite meldet es selbst (Ton, Zaehler).
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (windows.some((w) => w.focused && w.visibilityState === "visible")) return;
  const text = note.p ? await textHolen(note) : null;
  const group = typeof note.g === "string";
  const title = group ? (note.g || note.f) : note.f;
  const t = await texte();
  const body = text
    ? (group ? `${note.f}: ${text}` : text)
    : (group ? t("chat.newMessageFrom", { name: note.f }) : t("chat.newMessage"));
  await self.registration.showNotification(title, {
    body: body.length > 180 ? body.slice(0, 179) + "…" : body,
    tag: note.c,                 // eine Mitteilung je Chat, die neueste gilt
    renotify: true,
    icon: "static/img/apple-touch-icon.png",
    data: { chat: note.c },
  });
})()));

// Angetippt: zum Chat — im offenen Relay, wenn es eins gibt.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const chat = event.notification.data?.chat;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = windows.find((w) => w.focused) || windows[0];
    if (win) {
      await win.focus();
      if (chat) win.postMessage({ t: "open", chat });
      return;
    }
    await self.clients.openWindow(chat ? `./?chat=${encodeURIComponent(chat)}` : "./");
  })());
});
