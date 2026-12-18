// Chat: ein Gespraech — Kopf, Verlauf, wer gerade schreibt, das Eingabefeld.
import { state, net, on, emit, chatTitle, partnerOf, member, nameOf, cachedText, sendText, withoutKey } from "./zustand.js";
import { $, h, avatar, linkify, emojiOnly, uhrzeit, tagLabel, gleicherTag, statusText, hueOf, kopieren, versteckt } from "./bausteine.js";
import { attachScrollbar, scrollElement } from "../core/scrollbars.js";
import { frage } from "../core/confirm.js";
import { initEmoji, emoticonAt, EMOTICONS } from "../notes/emoji.js";

const RUN_MS = 5 * 60 * 1000;      // naeher beieinander = ein Block
let lastTypingSent = 0;
let stickToBottom = true;
let selected = null;               // seq der Nachricht, deren Aktionen offen sind
let box = null;                    // der Viewport, der den Verlauf rollt
let input, log;

/** Die Zeile, fuer die ein Systemeintrag steht. */
export function systemText(e) {
  const mine = e.from === state.me?.handle;
  const by = mine ? "Du" : nameOf(e.from);
  const hat = mine ? "hast" : "hat";
  const who = (e.sys.who || []).map((x) => x === state.me?.handle ? "dich" : nameOf(x)).join(", ");
  switch (e.sys.t) {
    case "created": return e.sys.name ? `${by} ${hat} die Gruppe „${e.sys.name}“ gegründet` : `${by} ${hat} die Gruppe gegründet`;
    case "renamed": return e.sys.name ? `${by} ${hat} die Gruppe in „${e.sys.name}“ umbenannt` : `${by} ${hat} den Gruppennamen entfernt`;
    case "added": return `${by} ${hat} ${who} hinzugefügt`;
    case "left": return `${by} ${hat} die Gruppe verlassen`;
    case "gone": return "Ein Mitglied hat sein Konto gelöscht";
    default: return "";
  }
}

export function initGespraech({ infoOeffnen, zurueck }) {
  input = $("#chat-input");
  log = $("#chat-log");
  const scroller = $("#chat-log-scroll");
  attachScrollbar(scroller);
  box = scrollElement(scroller);

  $("#chat-title").addEventListener("click", () => state.open && infoOeffnen(state.open));
  $("#chat-back").addEventListener("click", zurueck);
  $("#chat-compose").addEventListener("submit", (e) => { e.preventDefault(); senden(); });

  initEmoji({ getCM: () => null, textarea: input, button: $("#chat-emoji-btn"), panel: $("#chat-emoji-panel") });

  input.addEventListener("keydown", (e) => {
    // Mit Tastatur sendet Enter, Umschalt+Enter bricht um; am Touchscreen ist
    // Enter ein Umbruch und der Knopf sendet.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer: fine)").matches) {
      e.preventDefault();
      senden();
    }
  });
  input.addEventListener("input", (e) => {
    kuerzelErsetzen(e);
    hoehe();
    zaehler();
    const now = Date.now();
    if (input.value.trim() && state.open && net.connected && now - lastTypingSent > 3000) {
      lastTypingSent = now;
      net.send({ t: "typing", chat: state.open });
    }
  });
  box.addEventListener("scroll", () => {
    stickToBottom = amEnde();
    const l = state.logs.get(state.open);
    if (box.scrollTop < 120 && l?.more && !l.asking) {
      l.asking = true;
      net.send({ t: "more", chat: state.open, before: l.entries[0]?.seq ?? Infinity });
    }
    if (stickToBottom) markRead();
  }, { passive: true });
  log.addEventListener("click", aufNachricht);
  for (const type of ["log", "chats", "members", "key"]) {
    on(type, (id) => { if (type !== "log" || !id || id === state.open) malen(); });
  }
  on("typing", tippenMalen);
  on("sichtbar", (ja) => { if (ja) { hoehe(); markRead(); } });
  addEventListener("focus", markRead);
  setInterval(tippenMalen, 1000);
}

// Kuerzel wie :) werden beim Tippen ersetzt — sobald danach ein Leerzeichen
// oder Umbruch kommt (dieselbe Tabelle wie im Notiz-Editor, js/notes/emoji.js).
function kuerzelErsetzen(e) {
  if (e.inputType !== "insertText" && e.inputType !== "insertLineBreak") return;
  const pos = input.selectionStart;
  const davor = input.value.slice(0, pos);
  const trenner = davor.slice(-1);
  if (!/\s/.test(trenner)) return;
  const k = emoticonAt(davor.slice(0, -1));
  if (!k) return;
  const start = pos - 1 - k.length;
  input.value = input.value.slice(0, start) + EMOTICONS[k] + trenner + input.value.slice(pos);
  const neu = start + EMOTICONS[k].length + 1;
  input.setSelectionRange(neu, neu);
}

function amEnde() {
  return box.scrollHeight - box.scrollTop - box.clientHeight < 80;
}

function hoehe() {
  // Versteckt gemessen kaeme das Feld null hoch heraus.
  if (!input.offsetParent) { input.style.height = ""; return; }
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 140) + "px";
}

function zaehler() {
  const left = state.limits.textMax - input.value.length;
  const el = $("#chat-counter");
  el.textContent = left < 200 ? String(left) : "";
  el.classList.toggle("chat-counter-bad", left < 0);
}

async function senden() {
  const text = input.value.replace(/\s+$/, "").replace(/^\n+/, "");
  if (!text.trim() || !state.open || !state.key) return;
  if (text.length > state.limits.textMax) return;
  input.value = "";
  hoehe();
  zaehler();
  stickToBottom = true;
  lastTypingSent = 0;
  await sendText(state.open, text);
  if (matchMedia("(pointer: fine)").matches) input.focus();
}

/** Sagt dem Server, was gesehen wurde — nur, wenn es wirklich zu sehen ist. */
export function markRead() {
  const chat = state.chats.get(state.open);
  if (!chat || !box || versteckt() || !document.hasFocus() || !amEnde()) return;
  const mine = chat.read?.[state.me.handle] || 0;
  if (chat.seq > mine || chat.unread) net.send({ t: "read", chat: chat.id, seq: chat.seq });
}

/** Oeffnet ein Gespraech: Kopf, Verlauf (wird angefragt, falls noch nicht da), Eingabe. */
export function zeigeChat(id) {
  if (state.open !== id) {
    selected = null;
    stickToBottom = true;
    input.value = "";
    zaehler();
  }
  state.open = id;
  const l = state.logs.get(id);
  if (!l?.loaded) net.send({ t: "open", chat: id });
  emit("open", id);
  malen();
  hoehe();
  if (matchMedia("(pointer: fine)").matches && !versteckt()) input.focus();
}

export function schliesseChat() {
  state.open = null;
  emit("open", null);
  malen();
}

// --- Zeichnen -------------------------------------------------------------
function malen() {
  const chat = state.chats.get(state.open);
  document.getElementById("chat")?.classList.toggle("chat-offen", !!chat);
  $("#chat-thread").hidden = !chat;
  $("#chat-none").hidden = !!chat;
  if (!chat) return;
  kopfMalen(chat);
  hinweisMalen(chat);
  verlaufMalen(chat);
  tippenMalen();
  const gesperrt = !state.key;
  input.disabled = gesperrt;
  $("#chat-send").disabled = gesperrt;
  $("#chat-emoji-btn").disabled = gesperrt;
  input.placeholder = gesperrt ? "Erst den Schlüssel öffnen (links oben)" : "Nachricht";
}

function kopfMalen(chat) {
  const title = chatTitle(chat);
  const partner = chat.kind === "direct" ? member(partnerOf(chat)) : null;
  const others = chat.members.filter((x) => x !== state.me.handle);
  $("#chat-title-avatar").replaceChildren(chat.kind === "group"
    ? h("span.chat-faces", ...others.slice(0, 3).map((x) => avatar(nameOf(x), x, { size: "mini" })))
    : avatar(title, partner?.handle || chat.id, { size: "klein" }));
  $("#chat-title-name").textContent = title;
  let sub;
  if (chat.kind === "direct") sub = statusText(partner);
  else {
    const n = chat.members.length;
    const da = others.filter((x) => member(x)?.online).length;
    sub = (n === 1 ? "1 Mitglied" : `${n} Mitglieder`) + (da ? ` · ${da} online` : "");
  }
  $("#chat-title-sub").textContent = sub;
}

/** Jemand im Chat hat noch keinen Schluessel: was jetzt geschrieben wird, bleibt ihm zu. */
function hinweisMalen(chat) {
  const fehlen = withoutKey(chat);
  const el = $("#chat-notice");
  const names = fehlen.map((x) => nameOf(x)).join(", ");
  el.textContent = !fehlen.length ? ""
    : fehlen.length === 1
      ? `${names} hat sich noch nie angemeldet und hat deshalb noch keinen Schlüssel. Was du jetzt schreibst, kann ${names} nicht lesen.`
      : `${names} haben noch keinen Schlüssel (noch nie angemeldet). Was du jetzt schreibst, können sie nicht lesen.`;
  el.hidden = !fehlen.length;
}

function verlaufMalen(chat) {
  const l = state.logs.get(chat.id) || { entries: [], loaded: false };
  const before = { height: box.scrollHeight, top: box.scrollTop };
  const keepPlace = l.prepended;
  l.prepended = false;
  const frag = document.createDocumentFragment();
  if (l.more) frag.append(h("div.chat-more", "Ältere Nachrichten werden geladen …"));
  else if (l.loaded) frag.append(h("div.chat-start", "🔒 Nachrichten hier sind Ende-zu-Ende-verschlüsselt. Nur wer im Chat ist, kann sie lesen – der Server nicht."));

  const pending = [...state.pending.entries()].filter(([, p]) => p.chat === chat.id)
    .map(([ref, p]) => ({ ref, pending: true, failed: p.failed, at: p.at, from: state.me.handle, text: p.text }));
  const items = [...l.entries, ...pending];
  const me = state.me.handle;
  // Die neueste eigene Nachricht, die raus ist: sie traegt das "Gesehen".
  const lastMine = [...l.entries].reverse().find((e) => e.from === me && !e.sys && !e.deleted);

  let prev = null;
  let lastAt = null;
  for (let i = 0; i < items.length; i++) {
    const e = items[i];
    const next = items[i + 1];
    if (lastAt == null || !gleicherTag(lastAt, e.at)) frag.append(h("div.chat-day", h("span", tagLabel(e.at))));
    lastAt = e.at;
    if (e.sys) {
      frag.append(h("div.chat-sys", systemText(e)));
      prev = null;
      continue;
    }
    const joins = (a, b) => a && b && !a.sys && !b.sys && a.from === b.from && b.at - a.at < RUN_MS && gleicherTag(a.at, b.at);
    const first = !joins(prev, e);
    const last = !joins(e, next);
    frag.append(nachricht(chat, e, { first, last, seen: e === lastMine ? gesehen(chat, e) : null }));
    prev = e;
  }
  log.replaceChildren(frag);
  if (keepPlace) box.scrollTop = box.scrollHeight - before.height + before.top;
  else if (stickToBottom) box.scrollTop = box.scrollHeight;
  if (l.loaded) markRead();
}

/** "Gesehen" unter meiner neuesten Nachricht: zu zweit ja/nein, in Gruppen wie viele. */
function gesehen(chat, e) {
  const others = chat.members.filter((x) => x !== state.me.handle);
  const n = others.filter((x) => (chat.read?.[x] || 0) >= e.seq).length;
  if (!n) return null;
  if (chat.kind === "direct") return "Gesehen";
  return n === others.length ? "Von allen gesehen" : `Von ${n} gesehen`;
}

function nachricht(chat, e, { first, last, seen }) {
  const mine = e.from === state.me.handle;
  const cls = ["chat-msg", mine ? "chat-msg-mine" : "chat-msg-theirs", first && "chat-msg-first", last && "chat-msg-last",
    e.pending && "chat-msg-pending", e.failed && "chat-msg-failed",
    selected != null && selected === e.seq && "chat-msg-selected"].filter(Boolean).join(".");
  let body;
  let big = false;
  if (e.deleted) body = h("em.chat-note", "Nachricht gelöscht");
  else {
    const text = e.pending ? e.text : cachedText(chat.id, e.seq);
    if (text === undefined) body = h("em.chat-note", state.key ? "…" : "🔒 Schlüssel nicht geöffnet");
    else if (text === null) body = h("em.chat-note", "🔒 Für dich nicht lesbar – geschrieben, bevor du dabei warst oder einen Schlüssel hattest.");
    else { body = h("span.chat-text", linkify(text)); big = emojiOnly(text); }
  }
  const status = e.pending ? (e.failed ? "nicht gesendet – antippen für neuen Versuch" : "wird gesendet") : "";
  const el = h("div." + cls, { dataset: e.pending ? { ref: e.ref } : { seq: e.seq } },
    chat.kind === "group" && !mine && first ? absender(e.from) : null,
    h("div.chat-bubble" + (big ? ".chat-bubble-big" : ""), body,
      h("span.chat-meta", uhrzeit(e.at), status ? h("span.chat-status", " · " + status) : null)),
    seen && last ? h("div.chat-seen", seen) : null);
  if (selected === e.seq && !e.pending) el.append(aktionen(chat, e, mine));
  return el;
}

function absender(handle) {
  const el = h("div.chat-sender", nameOf(handle));
  el.style.setProperty("--hue", hueOf(handle));
  return el;
}

function aktionen(chat, e, mine) {
  const text = cachedText(chat.id, e.seq);
  return h("div.chat-msg-actions",
    typeof text === "string" ? h("button.btn.btn-sm.btn-secondary", { type: "button", dataset: { act: "copy" } }, "Kopieren") : null,
    mine && !e.deleted ? h("button.btn.btn-sm.btn-danger", { type: "button", dataset: { act: "delete" } }, "Löschen") : null);
}

async function aufNachricht(e) {
  if (e.target.closest("a")) return;
  const el = e.target.closest(".chat-msg");
  if (!el) return;
  if (el.classList.contains("chat-msg-failed")) return nochmal(el.dataset.ref);
  if (el.classList.contains("chat-msg-pending")) return;
  const seq = Number(el.dataset.seq);
  const act = e.target.closest("[data-act]")?.dataset.act;
  const chat = state.chats.get(state.open);
  if (act === "copy") { kopieren(cachedText(chat.id, seq) || ""); selected = null; malen(); return; }
  if (act === "delete") {
    if (await frage("Diese Nachricht für alle löschen?", "Löschen")) net.send({ t: "del", chat: chat.id, seq });
    selected = null;
    malen();
    return;
  }
  // Wer Text markiert, will nicht die Aktionen umschalten.
  if (String(getSelection?.() || "").length) return;
  selected = selected === seq ? null : seq;
  const keep = box.scrollTop;
  malen();
  box.scrollTop = keep;
}

/** Eine Nachricht, die nicht rausging: noch einmal, als neue. */
function nochmal(ref) {
  const p = state.pending.get(ref);
  if (!p || !state.key) return;
  state.pending.delete(ref);
  sendText(p.chat, p.text);
}

function tippenMalen() {
  const el = $("#chat-typing");
  const chat = state.chats.get(state.open);
  const now = Date.now();
  let changed = false;
  for (const [, who] of state.typing) {
    for (const [handle, until] of who) if (until < now) { who.delete(handle); changed = true; }
  }
  if (changed) emit("typing");
  const who = chat ? [...(state.typing.get(chat.id)?.keys() || [])] : [];
  el.textContent = !who.length ? ""
    : who.length === 1 ? `${nameOf(who[0])} schreibt …`
      : who.length === 2 ? `${nameOf(who[0])} und ${nameOf(who[1])} schreiben …`
        : "Mehrere schreiben …";
}
