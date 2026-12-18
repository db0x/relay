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
import { decrypt, encrypt } from "./crypto.js";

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
  pending: new Map(),       // ref -> {chat, text, at, failed}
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
  return member(handle)?.name || (handle === state.me?.handle ? state.me.name : "Ehemaliges Mitglied");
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
  return others.length ? others.join(", ") : "Gruppe ohne Namen";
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
 * der Schluessel gesperrt ist.
 */
export async function textOf(chat, entry) {
  if (!entry?.env) return null;
  const k = textKey(chat, entry.seq);
  if (state.texts.has(k)) return state.texts.get(k);
  if (!state.key) return undefined;
  const text = await decrypt(state.key, chat, entry.env);
  state.texts.set(k, text);
  return text;
}

/** Synchroner Blick in den Zwischenspeicher — zum Zeichnen. */
export function cachedText(chat, seq) {
  return state.texts.get(textKey(chat, seq));
}

export async function decryptAll(chat, entries) {
  for (const e of entries) if (e.env) await textOf(chat, e);
}

/** Verschluesselt fuer jedes Mitglied mit Schluessel und sendet. */
export async function sendText(chatId, text) {
  const chat = state.chats.get(chatId);
  if (!chat || !state.key) return null;
  const keys = chat.members.map(member).filter((m) => m?.key && m.kem).map((m) => ({ pub: m.key, kem: m.kem }));
  const ref = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
  state.pending.set(ref, { chat: chatId, text, at: Date.now() });
  emit("log", chatId);
  const env = await encrypt(state.key, chatId, text, keys);
  net.send({ t: "send", chat: chatId, env, ref });
  return ref;
}

// Fehlerschluessel des Servers -> Satz (circles Texte). Unbekannte zeigen
// einen allgemeinen.
const FEHLER = {
  "err.server": "Da ist auf dem Server etwas schiefgegangen.",
  "err.slowDown": "Langsam – das war zu viel auf einmal. Tippe die Nachricht an, um sie noch einmal zu senden.",
  "err.offline": "Gerade keine Verbindung – versuch es gleich noch einmal.",
  "auth.err.badLogin": "Das Passwort stimmt nicht.",
  "auth.err.network": "Der Server ist gerade nicht erreichbar.",
  "auth.err.server": "Da ist auf dem Server etwas schiefgegangen.",
  "auth.err.badRequest": "Die Anfrage kam nicht richtig an.",
  "auth.err.noSession": "Bitte melde dich neu an.",
  "chat.err.unknown": "Diesen Chat gibt es nicht (mehr).",
  "chat.err.unknownMember": "Jemanden davon gibt es nicht mehr.",
  "chat.err.nobody": "Wähle mindestens eine Person.",
  "chat.err.tooMany": "So viele passen nicht in eine Gruppe.",
  "chat.err.notGroup": "Das geht nur in Gruppen.",
  "chat.err.notYours": "Löschen kannst du nur deine eigenen Nachrichten.",
  "chat.err.badMessage": "Die Nachricht kam nicht richtig verschlüsselt an. Lade die Seite neu und versuch es noch einmal.",
};
export function fehlerText(key) {
  return FEHLER[key] || FEHLER["err.server"];
}
