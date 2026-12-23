// Chat: Bausteine fuer die Ansicht — Elemente ohne innerHTML fuer alles, was
// Menschen schreiben, Profilbilder mit Statusring, Links im Text, Zeiten,
// kurze Hinweise. Und die eine Frage, die mehrere Teile stellen: sieht
// gerade jemand hin?
import { state, circleUrl, emit } from "./zustand.js";
import { t, LOC } from "../core/i18n.js";

export const $ = (s, root = document) => root.querySelector(s);

/**
 * Baut ein Element: h('button.chat-row', {onclick, title}, 'Text', kind).
 * Strings werden Textknoten — was jemand schreibt, wird nie zu Markup.
 */
export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el[k] = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "text") el.textContent = v;
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// --- Sieht jemand hin? ----------------------------------------------------
// "Ausgewaehlt" ist nicht "gesehen": eine andere Ansicht kann vorn und der
// Tab im Hintergrund sein, waehrend ein Gespraech offen ist. Gelesen wird nur,
// was wirklich vor jemandem steht.
const fenster = () => document.getElementById("chat");
export function versteckt() {
  const w = fenster();
  return document.hidden || !w || w.hidden;
}
export function initSichtbarkeit() {
  const w = fenster();
  let vorher = versteckt();
  const melde = () => {
    const jetzt = versteckt();
    if (jetzt === vorher) return;
    vorher = jetzt;
    emit("sichtbar", !jetzt);
  };
  if (w) new MutationObserver(melde).observe(w, { attributes: true, attributeFilter: ["hidden"] });
  document.addEventListener("visibilitychange", melde);
}

// --- Profilbilder ---------------------------------------------------------
/** Ein Farbton, der fuer dasselbe Handle gleich bleibt — auf jedem Geraet. */
export function hueOf(handle) {
  let x = 0;
  for (const ch of String(handle || "")) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return x % 360;
}

export function initials(name) {
  const words = String(name || "?").trim().split(/\s+/).filter(Boolean);
  const first = [...(words[0] || "?")][0];
  const second = words.length > 1 ? [...words[words.length - 1]][0] : "";
  return (first + second).toUpperCase();
}

const STATUS = ["offline", "active", "idle", "dnd"];

/**
 * Rundes Profilbild: das Bild aus Relay, sonst die Initialen. Drumherum der
 * Status als farbiger Ring — fuer Menschen, nicht fuer Gruppen und nicht fuer
 * geloeschte Konten. size: '' | 'klein' | 'mini' | 'gross'.
 */
export function avatar(name, handle, { group = false, size = "" } = {}) {
  const m = group ? null : state.members.get(handle);
  const src = m?.avatar ? circleUrl(m.avatar) : null;
  const status = group ? null : m?.status || (m?.online ? "active" : m ? "offline" : null);
  const inner = group ? gruppenBild() : src
    ? h("img", { src, alt: "", loading: "lazy", decoding: "async" })
    : h("span.chat-av-ini", initials(name));
  const el = h(`span.chat-av${size ? ".chat-av-" + size : ""}${group ? ".chat-av-gruppe" : ""}`,
    { "aria-hidden": "true" },
    STATUS.includes(status) ? h("span.chat-av-ring.chat-ring-" + status) : null,
    h("span.chat-av-face", inner));
  el.style.setProperty("--hue", hueOf(handle));
  return el;
}

function gruppenBild() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  for (const [cx, cy, r] of [[8, 9, 3.2], [16, 9, 3.2]]) {
    const c = document.createElementNS(ns, "circle");
    c.setAttribute("cx", cx); c.setAttribute("cy", cy); c.setAttribute("r", r);
    svg.append(c);
  }
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", "M2.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M10.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5");
  svg.append(p);
  return svg;
}

/** "online", "abwesend", "nicht stören" oder "zuletzt online vor …". */
export function statusText(m) {
  if (!m) return t("chat.formerMember");
  if (m.status === "dnd") return t("chat.st.dnd");
  if (m.status === "idle") return t("chat.st.away");
  if (m.status === "active" || (m.online && !m.status)) return t("chat.st.online");
  return zuletztDa(m.seen);
}

// --- Text -----------------------------------------------------------------
const URL_RE = /\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'’”]/gi;

/** Text mit klickbaren Links — Links als Elemente, der Rest als Text. */
export function linkify(text) {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    frag.append(h("a", { href: m[0], target: "_blank", rel: "noopener noreferrer" }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

/** Nur Emoji, und wenige davon: gross gezeigt. */
export function emojiOnly(text) {
  return /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s){1,16}$/u.test(text)
    && /\p{Extended_Pictographic}/u.test(text) && !/\d/.test(text);
}

// --- Zeiten ---------------------------------------------------------------
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "14:05" heute, "gestern", ein Wochentag in dieser Woche, sonst ein Datum. */
export function kurzeZeit(at) {
  const d = new Date(at), now = new Date();
  const days = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (days === 0) return d.toLocaleTimeString(LOC, { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return t("chat.yesterdayShort");
  if (days < 7) return d.toLocaleDateString(LOC, { weekday: "short" });
  return d.toLocaleDateString(LOC, { day: "numeric", month: "numeric", year: "2-digit" });
}

export function uhrzeit(at) {
  return new Date(at).toLocaleTimeString(LOC, { hour: "2-digit", minute: "2-digit" });
}

/** Die Ueberschrift zwischen Tagen im Verlauf. */
export function tagLabel(at) {
  const d = new Date(at), now = new Date();
  const days = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (days === 0) return t("chat.day.today");
  if (days === 1) return t("chat.day.yesterday");
  return d.toLocaleDateString(LOC, {
    weekday: "long", day: "numeric", month: "long",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export function gleicherTag(a, b) {
  return dayStart(new Date(a)) === dayStart(new Date(b));
}

/** "zuletzt online vor 5 Min." */
export function zuletztDa(seen) {
  if (!seen) return t("chat.st.offline");
  const s = Math.round((seen - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(LOC, { numeric: "auto", style: "short" });
  const abs = Math.abs(s);
  const ago = abs < 60 ? t("chat.st.justNow")
    : abs < 3600 ? rtf.format(Math.round(s / 60), "minute")
      : abs < 86400 ? rtf.format(Math.round(s / 3600), "hour")
        : rtf.format(Math.round(s / 86400), "day");
  return t("chat.st.lastSeen", { zeit: ago });
}

// --- Kurze Hinweise -------------------------------------------------------
// Unten im Chat-Fenster, nicht in Relays Statusleiste: die gehoert zum
// Seitenaufbau und verschwindet nach dem Laden.
let toastTimer;
export function hinweis(text, schlecht = false) {
  let el = document.getElementById("chat-toast");
  if (!el) el = h("div.chat-toast", { id: "chat-toast", role: "status" });
  // Aus dem Ordner "Chat" gerufen ist die Chat-Ansicht ausgeblendet
  const chat = document.getElementById("chat");
  const ort = chat && !chat.hidden ? document.getElementById("chat-body") : document.body;
  if (el.parentNode !== ort) ort.append(el);
  el.textContent = text;
  el.classList.toggle("chat-toast-bad", schlecht);
  el.classList.add("chat-toast-show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("chat-toast-show"), 3200);
}

export async function kopieren(text) {
  try { await navigator.clipboard.writeText(text); hinweis(t("chat.copied")); }
  catch { hinweis(t("chat.copyFailed"), true); }
}
