// Chat: Verbindung zu circle und was die Seite weiss.
//
// circle ist der Server hinter dem Chat (eigener Container, nur ueber Relays
// Proxy erreichbar: backend/circle.js). Gesprochen wird ueber EINEN WebSocket
// auf BASE/circle/ — JSON-Nachrichten mit `t` als Art (Protokoll siehe
// circle/doc/development.de.md). Uebernommen aus circles eigener Oberflaeche
// (circle/client/js/net.js + state.js), die Texte jetzt fest deutsch.
//
// Was die Seite weiss: wer ich bin, wer im Kreis ist, die Chats, die bisher
// geladenen Nachrichten und deren Klartext — Letzterer NUR hier im Speicher,
// nirgends abgelegt.
import { BASE_URL } from "../core/base.js";
import { decryptReaction, encrypt, encryptReaction, open } from "./crypto.js";
import { dateiLesen, dateiZeile } from "./dateiformat.js";
import { t } from "../core/i18n.js";

// --- Verbindung -----------------------------------------------------------
// Mit Wiederanlauf; was bei getrennter Leitung gesendet wird, wartet in einer
// Schlange und geht raus, sobald sie wieder steht.
class Verbindung {
  constructor() {
    this.handlers = new Map();
    this.queue = [];
    this.ws = null;
    this.failures = 0;
    this.connect();
    // Ein Telefon wacht aus der Tasche auf: sofort neu versuchen statt die
    // Wartezeit abzusitzen.
    addEventListener("online", () => this.retryNow());
    document.addEventListener("visibilitychange", () => { if (!document.hidden) this.retryNow(); });
  }

  get connected() { return this.ws?.readyState === 1; }

  connect() {
    const url = new URL(BASE_URL + "/circle/", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = this.ws = new WebSocket(url);
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.failures = 0;
      for (const m of this.queue.splice(0)) ws.send(JSON.stringify(m));
      this.emit("open");
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this.emit(msg.t, msg);
    };
    ws.onclose = (ev) => {
      if (ws !== this.ws) return;
      if (opened) this.emit("close");
      else this.failures++;
      if (!opened || ev.code === 4001) this.checkSession();
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.connect(), 1000 * 2 ** Math.min(this.failures, 4));
    };
    ws.onerror = () => {};
  }

  retryNow() {
    if (this.ws && this.ws.readyState <= 1) return;
    clearTimeout(this.retry);
    this.connect();
  }

  // Ohne gueltige Sitzung (abgemeldet, abgelaufen, gesperrt) lehnt Relay den
  // WebSocket ab — und ein WebSocket erfaehrt nicht, warum. Eine Seitenanfrage
  // schon: Relay leitet sie dann zur Anmeldung um. Neu verbinden haelfe nie.
  async checkSession() {
    try {
      const res = await fetch(BASE_URL + "/", { cache: "no-store", headers: { accept: "text/html" } });
      if (res.redirected && /\/login\b/.test(new URL(res.url).pathname)) location.replace(res.url);
    } catch { /* Server nicht erreichbar — weiter versuchen */ }
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return this;
  }

  emit(type, msg) {
    for (const fn of this.handlers.get(type) || []) fn(msg);
  }

  send(msg) {
    if (this.connected) this.ws.send(JSON.stringify(msg));
    else this.queue.push(msg);
  }
}

// Erst auf Zuruf: ohne Chat-Fenster (circle aus) baut niemand eine Leitung auf.
export let net = null;
export function verbinden() {
  net ||= new Verbindung();
  return net;
}

// circles Adressen (Profilbilder, api/...) sind relativ zu BASE/circle/ gemeint.
export const CIRCLE = new URL(BASE_URL + "/circle/", location.href).href;
export const circleUrl = (rel) => new URL(rel, CIRCLE).href;

// --- Zustand --------------------------------------------------------------
export const state = {
  me: null,                 // {handle, name, key, kem, avatar, dnd}
  key: null,                // eigenes Schluesselpaar aus der IndexedDB, null solange gesperrt
  members: new Map(),       // handle -> {handle, name, key, kem, avatar, online, status, seen}
  chats: new Map(),         // id -> Chat, wie der Server ihn beschreibt
  open: null,               // id des Chats, der gerade zu sehen ist
  logs: new Map(),          // id -> {entries: [], more, loaded}
  texts: new Map(),         // `${chat}:${seq}` -> Klartext, oder null, wenn er sich nicht oeffnen laesst
  files: new Map(),         // `${chat}:${seq}` -> Dateiangabe (dateiformat.js), wenn die Nachricht eine traegt
  quotes: new Map(),        // `${chat}:${seq}` -> Nummer der Nachricht, auf die diese antwortet
  reactions: new Map(),     // `${chat}:${seq}` -> Map(handle -> Emoji)
  extra: new Map(),         // `${chat}:${seq}` -> zitierte Nachricht ausserhalb des Geladenen; null = angefragt oder nicht mehr da
  pending: new Map(),       // ref -> {chat, text, at, failed} — bei Dateien dazu {datei, file, laedt, anteil} (dateien.js)
  typing: new Map(),        // id -> Map(handle -> bis wann)
  limits: { textMax: 4000, groupMax: 32, keepDays: 0 },
  pushKey: null,            // oeffentlicher VAPID-Schluessel des Servers
};

// Kleiner Ereignisbus zwischen den Teilen: 'chats', 'members', 'log',
// 'typing', 'key', 'me', 'open', 'sichtbar'.
const listeners = new Map();
export function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
}
export function emit(type, arg) {
  for (const fn of listeners.get(type) || []) fn(arg);
}

// --- Namen ----------------------------------------------------------------
export function member(handle) {
  return state.members.get(handle) || null;
}

/** Jemandes Name — "Du" fuer mich, ein Platzhalter fuer ein geloeschtes Konto. */
export function nameOf(handle, { you = false } = {}) {
  if (you && handle === state.me?.handle) return "Du";
  return member(handle)?.name || (handle === state.me?.handle ? state.me.name : t("chat.formerMember"));
}

/** Der andere in einem Chat zu zweit. */
export function partnerOf(chat) {
  return chat.members.find((h) => h !== state.me?.handle) || null;
}

/** Wie ein Chat heisst: der Name des Gegenuebers, der Gruppe oder ihre Mitglieder. */
export function chatTitle(chat) {
  if (chat.kind === "direct") return nameOf(partnerOf(chat));
  if (chat.name) return chat.name;
  const others = chat.members.filter((h) => h !== state.me?.handle).map((h) => nameOf(h));
  return others.length ? others.join(", ") : t("chat.unnamedGroup");
}

export function totalUnread() {
  let n = 0;
  for (const c of state.chats.values()) n += c.unread || 0;
  return n;
}

/** Mitglieder eines Chats, die nicht lesen koennen, was jetzt geschrieben wird. */
export function withoutKey(chat) {
  return chat.members.filter((h) => h !== state.me?.handle && !member(h)?.key);
}

// --- Nachrichten ----------------------------------------------------------
const textKey = (chat, seq) => `${chat}:${seq}`;

/**
 * Klartext eines Eintrags: aus dem Zwischenspeicher, sonst jetzt
 * entschluesselt. null, wenn er sich nicht oeffnen laesst (vor meinem
 * Schluessel geschrieben, oder ich war noch nicht dabei); undefined, solange
 * der Schluessel gesperrt ist. Traegt die Nachricht eine Datei, ist der Text
 * eine Zeile dafuer ("📎 Name") und die Angaben stehen in state.files.
 */
export async function textOf(chat, entry) {
  if (!entry?.env) return null;
  const k = textKey(chat, entry.seq);
  if (state.texts.has(k)) return state.texts.get(k);
  if (!state.key) return undefined;
  const auf = await open(state.key, chat, entry.env);
  let text = auf ? auf.text : null;
  if (auf?.quote) state.quotes.set(k, auf.quote);
  if (text !== null && entry.env.f) {
    const d = dateiLesen(text, entry.env.f);
    if (d) state.files.set(k, d);
    text = d && dateiZeile(d);
  }
  state.texts.set(k, text);
  return text;
}

/** Synchroner Blick in den Zwischenspeicher — zum Zeichnen. */
export function cachedText(chat, seq) {
  return state.texts.get(textKey(chat, seq));
}

export async function decryptAll(chat, entries) {
  for (const e of entries) if (e.env) { await textOf(chat, e); await readReactions(chat, e); }
  fetchQuoted(chat);
}

// --- Reaktionen und Zitate --------------------------------------------------
/** Ein Emoji und nichts anderes — was jemand schickt, steht sonst ungeprueft unter fremden Nachrichten. */
const isEmoji = (s) => typeof s === "string" && s.length <= 32
  && /^[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]+$/u.test(s) && !/^[\d#*]+$/.test(s);

const opened = new WeakMap();   // Umschlag -> Emoji: beim naechsten Mal nicht noch einmal entschluesseln

/** Entschluesselt die Reaktionen an einem Eintrag (entry.re: handle -> Umschlag). */
export async function readReactions(chat, entry) {
  const k = textKey(chat, entry.seq), re = entry.re;
  if (!state.key) return;
  const found = new Map();
  for (const [handle, env] of Object.entries(re || {})) {
    if (!opened.has(env)) {
      const emoji = await decryptReaction(state.key, chat, entry.seq, env);
      if (isEmoji(emoji)) opened.set(env, emoji);
    }
    if (opened.has(env)) found.set(handle, opened.get(env));
  }
  if (entry.re !== re) return;      // inzwischen kam eine neuere; die malt selbst
  if (found.size) state.reactions.set(k, found); else state.reactions.delete(k);
}

/** Reagiert auf eine Nachricht; dasselbe Emoji noch einmal nimmt die Reaktion zurueck. */
export async function react(chatId, seq, emoji) {
  const chat = state.chats.get(chatId);
  if (!chat || !state.key) return;
  const weg = state.reactions.get(textKey(chatId, seq))?.get(state.me.handle) === emoji;
  const env = weg ? null : await encryptReaction(state.key, chatId, seq, emoji, empfaenger(chat));
  net.send({ t: "react", chat: chatId, seq, env });
}

export const entryOf = (chat, seq) =>
  state.logs.get(chat)?.entries.find((e) => e.seq === seq) || state.extra.get(textKey(chat, seq)) || null;

/** Zitierte Nachrichten, die weiter oben stehen als geladen, einzeln holen. */
export function fetchQuoted(chat) {
  const seqs = new Set();
  for (const e of state.logs.get(chat)?.entries || []) {
    const q = state.quotes.get(textKey(chat, e.seq));
    if (q && !entryOf(chat, q) && !state.extra.has(textKey(chat, q))) seqs.add(q);
  }
  if (!seqs.size) return;
  for (const q of seqs) state.extra.set(textKey(chat, q), null);
  const alle = [...seqs];
  while (alle.length) net.send({ t: "get", chat, seqs: alle.splice(0, 60) });
}

/** Fuer wen in diesem Chat verschluesselt wird: jedes Mitglied mit Schluessel. */
export function empfaenger(chat) {
  return chat.members.map(member).filter((m) => m?.key && m.kem).map((m) => ({ pub: m.key, kem: m.kem }));
}

export function zufall(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Verschluesselt fuer jedes Mitglied mit Schluessel und sendet. */
export async function sendText(chatId, text, quote = null) {
  const chat = state.chats.get(chatId);
  if (!chat || !state.key) return null;
  const ref = zufall(12);
  state.pending.set(ref, { chat: chatId, text, quote, at: Date.now() });
  emit("log", chatId);
  const env = await encrypt(state.key, chatId, text, empfaenger(chat), null, quote);
  net.send({ t: "send", chat: chatId, env, ref });
  return ref;
}

// Fehlerschluessel des Servers -> Uebersetzungsschluessel (circles Texte). Unbekannte zeigen
// einen allgemeinen.
const FEHLER = {
  "err.server": "chat.srv.server",
  "err.slowDown": "chat.srv.slowDown",
  "err.offline": "chat.srv.offline",
  "auth.err.badLogin": "chat.srv.badLogin",
  "auth.err.network": "chat.srv.network",
  "auth.err.server": "chat.srv.server",
  "auth.err.badRequest": "chat.srv.badRequest",
  "auth.err.noSession": "chat.srv.noSession",
  "chat.err.unknown": "chat.srv.unknown",
  "chat.err.unknownMember": "chat.srv.unknownMember",
  "chat.err.nobody": "chat.srv.nobody",
  "chat.err.tooMany": "chat.srv.tooMany",
  "chat.err.notGroup": "chat.srv.notGroup",
  "chat.err.notYours": "chat.srv.notYours",
  "chat.err.badMessage": "chat.srv.badMessage",
  "chat.err.file": "chat.srv.file",
};
export function fehlerText(key) {
  return t(FEHLER[key] || FEHLER["err.server"]);
}
