// Chat: sagen, dass etwas angekommen ist — ein leiser Gong (im Browser
// erzeugt, keine Tondatei), eine Mitteilung des Systems, die Zahl am
// Chat-Knopf — und Web Push, damit Mitteilungen auch kommen, wenn Relay zu ist.
//
// Push: Relays Service Worker (js/chat/sw.js, ausgeliefert unter BASE/sw.js)
// meldet sich beim Push-Dienst des Browsers an; die Adresse bekommt circle
// ueber den WebSocket (`push`). circle schickt dann nur eine Notiz (welcher
// Chat, welche Nachricht, von wem) — den Text holt und oeffnet der Worker
// selbst mit dem Schluessel dieses Browsers.
import { BASE_URL } from "../core/base.js";
import { state, net, chatTitle, nameOf, totalUnread } from "./zustand.js";
import { versteckt } from "./bausteine.js";
import { t, LANG } from "../core/i18n.js";

const PREFS_KEY = "relay-chat-prefs";
const defaults = { sound: true, notify: false, preview: true, muster: false };

export function prefs() {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") }; }
  catch { return { ...defaults }; }
}

export function setPref(name, value) {
  const p = { ...prefs(), [name]: value };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* privates Fenster */ }
  return p;
}

/** Dezentes Muster hinter dem Gespraech (index.css, .chat-muster) — nach Wunsch dieses Geraets. */
export function musterAnwenden() {
  document.getElementById("chat")?.classList.toggle("chat-muster", prefs().muster);
}

export const canNotify = () => "Notification" in globalThis;
export const canPush = () => isSecureContext && "serviceWorker" in navigator
  && "PushManager" in globalThis && "Notification" in globalThis;

/** Fragt den Browser um Erlaubnis; true, wenn erteilt. */
export async function askPermission() {
  if (!canNotify()) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  return (await Notification.requestPermission()) === "granted";
}

// --- Ton ------------------------------------------------------------------
let audio = null;
let idleTimer = null;

/** Zwei kurze Sinustoene eine Quinte auseinander — hoerbar, nicht alarmierend. */
export function gong() {
  if (!prefs().sound) return;
  try {
    audio ||= new AudioContext();
    if (audio.state === "suspended") audio.resume();
    const now = audio.currentTime;
    for (const [i, freq] of [[0, 784], [1, 1175]]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + i * 0.09;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.12, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
      osc.connect(gain).connect(audio.destination);
      osc.start(start);
      osc.stop(start + 0.5);
    }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => audio?.suspend(), 5000);
  } catch { /* kein Ton — macht nichts */ }
}

// --- Mitteilung -----------------------------------------------------------
let oeffne = () => {};
export function beimAntippen(fn) { oeffne = fn; }

/** Eine Nachricht von jemand anderem ist in `chat` angekommen. */
export function angekommen(chat, entry, text) {
  const schautHin = state.open === chat.id && !versteckt() && document.hasFocus();
  // "Nicht stören": gezaehlt und markiert, aber kein Ton, keine Mitteilung.
  if (schautHin || state.me?.dnd) return;
  // Im Hintergrund mit Web Push: der Worker zeigt sie — die Seite schweigt,
  // damit nichts doppelt kommt.
  if (pushAn && document.hidden) return;
  gong();
  const p = prefs();
  if (!p.notify || !document.hidden || !canNotify() || Notification.permission !== "granted") return;
  const title = chat.kind === "group" ? chatTitle(chat) : nameOf(entry.from);
  const who = chat.kind === "group" ? nameOf(entry.from) + ": " : "";
  const body = p.preview && typeof text === "string" ? who + text : t("chat.newMessage");
  try {
    const n = new Notification(title, { body: body.slice(0, 180), tag: chat.id, icon: ICON, silent: true });
    n.onclick = () => { focus(); oeffne(chat.id); n.close(); };
  } catch { /* manche Telefone erlauben es nur aus einem Service Worker */ }
}

const ICON = BASE_URL + "/static/img/apple-touch-icon.png";

/** Die Zahl ungelesener Nachrichten: am Chat-Knopf und am App-Symbol. */
export function zaehlerMalen() {
  const n = totalUnread();
  const btn = document.getElementById("chat-toggle");
  if (btn) {
    let badge = btn.querySelector(".view-badge");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "view-badge";
      btn.append(badge);
    }
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.hidden = n === 0;
    btn.setAttribute("aria-label", n
      ? t("chat.toggleUnread", { n: n })
      : t("chat.toggle"));
  }
  try { if (n) navigator.setAppBadge?.(n); else navigator.clearAppBadge?.(); } catch { /* nicht unterstuetzt */ }
}

// --- Web Push -------------------------------------------------------------
let registration = null;
/** true, solange dieses Geraet ein Push-Abo hat, das circle kennt. */
export let pushAn = false;

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function unb64u(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Meldet den Service Worker an; ein Antippen einer Mitteilung kommt hier an. */
export async function initWorker() {
  if (!("serviceWorker" in navigator) || !isSecureContext) return;
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.t === "open" && typeof e.data.chat === "string") oeffne(e.data.chat);
  });
  try {
    // Reste von circles eigener Seite: deren Worker sass unter BASE/circle/
    // und kaeme sonst doppelt mit Mitteilungen.
    for (const r of await navigator.serviceWorker.getRegistrations()) {
      if (/\/circle\/$/.test(new URL(r.scope).pathname)) r.unregister();
    }
    registration = await // die Sprache steht in der Adresse: wechselt sie, meldet der Browser den
    // Worker neu an, und die Mitteilungen sprechen die neue
    navigator.serviceWorker.register(BASE_URL + "/sw.js?lang=" + LANG,
      { type: "module", scope: BASE_URL + "/" });
  } catch { /* kein Worker — Mitteilungen nur, solange Relay offen ist */ }
}

/**
 * Bringt das Abo mit den Einstellungen in Einklang: an (Erlaubnis da) —
 * angemeldet und circle bekannt; aus — abgemeldet. Nach jedem hello und nach
 * jeder Aenderung in den Einstellungen.
 */
export async function pushAbgleichen() {
  pushAn = false;
  if (!canPush() || !state.pushKey) return;
  const reg = registration || await navigator.serviceWorker.ready.catch(() => null);
  if (!reg) return;
  try {
    let sub = await reg.pushManager.getSubscription();
    const want = prefs().notify && Notification.permission === "granted";
    if (!want) {
      if (sub) { net.send({ t: "push", off: sub.endpoint }); await sub.unsubscribe(); }
      return;
    }
    // Fuer einen anderen Server-Schluessel gemacht (neues Datenverzeichnis): neu.
    const key = sub?.options?.applicationServerKey;
    if (sub && key && b64u(key) !== state.pushKey) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(state.pushKey) });
    net.send({ t: "push", sub: sub.toJSON(), lang: "de", preview: prefs().preview });
    pushAn = true;
  } catch { /* abgelehnt oder kein Push-Dienst erreichbar */ }
}
