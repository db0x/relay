// Chat: ein Gespraech — Kopf, Verlauf, wer gerade schreibt, das Eingabefeld.
import { state, net, on, emit, chatTitle, partnerOf, member, nameOf, cachedText, sendText, withoutKey, entryOf, react } from "./zustand.js";
import { $, h, avatar, linkify, emojiOnly, uhrzeit, tagLabel, gleicherTag, statusText, hueOf, kopieren, versteckt } from "./bausteine.js";
import { artVon, UNTERSCHRIFT_MAX } from "./dateiformat.js";
import { dateiKoerper, ersteAuswahl, herunterladen, initAnhang, neuZeichnen, nimmAuswahl, oeffnen, sendDatei, standText, vergiss } from "./dateien.js";
import { frage } from "../core/confirm.js";
import { bindTips } from "../core/tooltips.js";
import { initEmoji, fillPanel, emoticonAt, EMOTICONS } from "../notes/emoji.js";
import { t } from "../core/i18n.js";

const RUN_MS = 5 * 60 * 1000;      // naeher beieinander = ein Block
let lastTypingSent = 0;
let stickToBottom = true;
let selected = null;               // seq der Nachricht, deren Aktionen offen sind
let box = null;                    // der Viewport, der den Verlauf rollt
let input, log;
let quoting = null;                // seq der Nachricht, die gerade zitiert wird
let jumpTo = null;                 // seq, zu der gerollt wird, sobald sie geladen ist

/** Was man meistens will; alles Weitere hinter dem "+". Dieselben wie in der App (ui/Reactions.kt). */
const SCHNELL = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const ich = () => t("chat.youPrefix").replace(/:$/, "");

/** Die Zeile, fuer die ein Systemeintrag steht. */
export function systemText(e) {
  const mine = e.from === state.me?.handle;
  // eigene Fassung je Satz fuer "ich" — Deutsch beugt das Verb ("hast"/"hat")
  const satz = (ich, andere) => t(mine ? ich : andere, p);
  const p = { by: nameOf(e.from), name: e.sys.name || "" };
  p.who = (e.sys.who || []).map((x) => x === state.me?.handle ? t("chat.sys.you") : nameOf(x)).join(", ");
  switch (e.sys.t) {
    case "created": return e.sys.name
      ? satz("chat.sys.createdNamed.me", "chat.sys.createdNamed.other")
      : satz("chat.sys.created.me", "chat.sys.created.other");
    case "renamed": return e.sys.name
      ? satz("chat.sys.renamed.me", "chat.sys.renamed.other")
      : satz("chat.sys.unnamed.me", "chat.sys.unnamed.other");
    case "added": return satz("chat.sys.added.me", "chat.sys.added.other");
    case "left": return satz("chat.sys.left.me", "chat.sys.left.other");
    case "gone": return t("chat.sys.gone");
    default: return "";
  }
}

export function initGespraech({ infoOeffnen, zurueck }) {
  input = $("#chat-input");
  log = $("#chat-log");
  const scroller = $("#chat-log-scroll");
  box = scroller;

  $("#chat-title").addEventListener("click", () => state.open && infoOeffnen(state.open));
  $("#chat-back").addEventListener("click", zurueck);
  $("#chat-compose").addEventListener("submit", (e) => { e.preventDefault(); senden(); });

  initEmoji({ getCM: () => null, textarea: input, button: $("#chat-emoji-btn"), panel: $("#chat-emoji-panel") });

  // Die Auswahl nimmt dem Verlauf Platz weg: wer unten war, bleibt unten
  initAnhang(() => { platzhalter(); if (stickToBottom) box.scrollTop = box.scrollHeight; });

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
  initReaktionswahl();
  $("#chat-zitat-weg").addEventListener("click", () => zitiere(null));
  $("#chat-compose").addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || quoting == null || !$("#chat-emoji-panel").hidden) return;
    e.stopPropagation();           // schmal schliesst Escape sonst das Gespraech
    zitiere(null);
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

function platzhalter() {
  const f = ersteAuswahl();
  input.placeholder = !state.key ? t("chat.inputLocked") : f && artVon(f.name) === "bild" ? t("chat.file.caption") : t("chat.input");
}

function zaehler() {
  const left = state.limits.textMax - input.value.length;
  const el = $("#chat-counter");
  el.textContent = left < 200 ? String(left) : "";
  el.classList.toggle("chat-counter-bad", left < 0);
}

async function senden() {
  const text = input.value.replace(/\s+$/, "").replace(/^\n+/, "");
  if (!state.open || !state.key) return;
  if (text.length > state.limits.textMax) return;
  const chat = state.open;
  const dateien = nimmAuswahl();
  if (!text.trim() && !dateien.length) return;
  let zitat = quoting;
  zitiere(null);
  input.value = "";
  hoehe();
  zaehler();
  stickToBottom = true;
  lastTypingSent = 0;
  if (matchMedia("(pointer: fine)").matches) input.focus();
  // Text und Dateien zusammen: er steht als Unterschrift unter der ersten
  let unter = dateien.length && text.trim().length <= UNTERSCHRIFT_MAX ? text.trim() : "";
  if (text.trim() && !unter) { await sendText(chat, text, zitat); zitat = null; }
  // Nacheinander: sie kommen in der gewaehlten Reihenfolge an. Das Zitat haengt an der ersten Nachricht
  for (const f of dateien) { await sendDatei(chat, f, zitat, unter); zitat = null; unter = ""; }
}

// --- Zitieren ---------------------------------------------------------------
// Uebertragen wird nur die Nummer der Nachricht, nicht ihr Text: so kann
// niemand jemandem etwas in den Mund legen, und was geloescht wird, ist auch
// aus den Zitaten weg.
function zitiere(seq) {
  quoting = seq;
  zitatMalen();
  if (seq != null) input.focus();
}

function zitatMalen() {
  const e = quoting != null && entryOf(state.open, quoting);
  if (quoting != null && (!e || e.deleted)) quoting = null;      // inzwischen geloescht
  $("#chat-zitat").hidden = quoting == null;
  if (quoting != null) $("#chat-zitat-inhalt").replaceChildren(...zitatInhalt(state.open, quoting));
  if (stickToBottom) box.scrollTop = box.scrollHeight;
}

function zitatInhalt(chat, seq) {
  const e = entryOf(chat, seq);
  const text = e && !e.deleted ? cachedText(chat, seq) : null;
  const wer = e ? h("strong", e.from === state.me.handle ? ich() : nameOf(e.from)) : null;
  if (wer) wer.style.setProperty("--hue", hueOf(e.from));
  return [wer, typeof text === "string" ? h("span", text.replace(/\s+/g, " ").slice(0, 300))
    : h("em", !e ? t("chat.quote.gone") : e.deleted ? t("chat.msgDeleted") : text === undefined ? "…" : "🔒 " + t("chat.unreadable"))].filter(Boolean);
}

/** Zur zitierten Nachricht; was noch nicht geladen ist, wird Seite um Seite geholt. */
function springe(seq) {
  jumpTo = seq;
  sprungWeiter();
}

function sprungWeiter() {
  if (jumpTo == null) return;
  const l = state.logs.get(state.open);
  const el = log.querySelector(`[data-seq="${jumpTo}"]`);
  if (el) {
    jumpTo = null;
    stickToBottom = false;
    el.scrollIntoView({ block: "center" });
    el.classList.add("chat-msg-blitz");
    setTimeout(() => el.classList.remove("chat-msg-blitz"), 1600);
  } else if (l?.more && l.entries[0]?.seq > jumpTo) {
    if (l.asking) return;
    l.asking = true;
    net.send({ t: "more", chat: state.open, before: l.entries[0].seq });
  } else jumpTo = null;
}

// --- Reagieren ----------------------------------------------------------------
let reaktionAuf = null;            // seq, fuer die die grosse Auswahl offen ist

function initReaktionswahl() {
  const panel = $("#chat-reaktion-panel");
  fillPanel(panel.firstElementChild, (emoji) => reagiere(reaktionAuf, emoji));
  // Tastatur: die Palette selbst hoert nur auf mousedown (siehe notes/emoji.js)
  panel.addEventListener("click", (e) => {
    const b = e.target.closest(".emoji-btn");
    if (b && e.detail === 0) reagiere(reaktionAuf, b.textContent);
  });
}

function auswahlOeffnen(seq, knopf) {
  const panel = $("#chat-reaktion-panel");
  reaktionAuf = seq;
  panel.showPopover();
  const k = knopf.getBoundingClientRect(), p = panel.getBoundingClientRect();
  const oben = k.top - p.height - 6;
  panel.style.left = Math.max(8, Math.min(k.left, innerWidth - p.width - 8)) + "px";
  panel.style.top = Math.max(8, oben >= 8 ? oben : Math.min(k.bottom + 6, innerHeight - p.height - 8)) + "px";
}

function reagiere(seq, emoji) {
  $("#chat-reaktion-panel").hidePopover();
  react(state.open, seq, emoji);
  selected = null;
  malen();
}

/** Die Emojis unter einer Nachricht, gleiche zusammengefasst. */
function reaktionen(chat, e) {
  const alle = state.reactions.get(`${chat.id}:${e.seq}`);
  if (!alle?.size) return null;
  const je = new Map();
  for (const [handle, emoji] of alle) je.set(emoji, [...(je.get(emoji) || []), handle]);
  return h("div.chat-reaktionen", [...je].map(([emoji, wer]) => {
    const meine = wer.includes(state.me.handle);
    const namen = wer.map((x) => (x === state.me.handle ? ich() : nameOf(x))).join(", ");
    return h("button.chat-reaktion" + (meine ? ".chat-reaktion-meine" : ""),
      { type: "button", "aria-pressed": String(meine), "aria-label": `${emoji} ${namen}`, dataset: { reaktion: emoji, tip: namen } },
      h("span.chat-emoji", emoji), wer.length > 1 ? h("small", String(wer.length)) : null);
  }));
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
    quoting = jumpTo = null;
    nimmAuswahl();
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
  zitatMalen();
  tippenMalen();
  const gesperrt = !state.key;
  input.disabled = gesperrt;
  $("#chat-send").disabled = gesperrt;
  $("#chat-emoji-btn").disabled = gesperrt;
  $("#chat-attach").disabled = gesperrt;
  platzhalter();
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
    sub = t("chat.members", { n: n }) + (da ? " · " + t("chat.onlineCount", { n: da }) : "");
  }
  $("#chat-title-sub").textContent = sub;
}

/** Jemand im Chat hat noch keinen Schluessel: was jetzt geschrieben wird, bleibt ihm zu. */
function hinweisMalen(chat) {
  const fehlen = withoutKey(chat);
  const el = $("#chat-notice");
  const names = fehlen.map((x) => nameOf(x)).join(", ");
  el.textContent = !fehlen.length ? ""
    : fehlen.length === 1 ? t("chat.noKeyOne", { name: names }) : t("chat.noKeyMany", { names: names });
  el.hidden = !fehlen.length;
}

function verlaufMalen(chat) {
  neuZeichnen();
  const l = state.logs.get(chat.id) || { entries: [], loaded: false };
  const before = { height: box.scrollHeight, top: box.scrollTop };
  const keepPlace = l.prepended;
  l.prepended = false;
  const frag = document.createDocumentFragment();
  if (l.more) frag.append(h("div.chat-more", t("chat.loadingOlder")));
  else if (l.loaded) frag.append(h("div.chat-start", "🔒 " + t("chat.e2eStart")));

  const pending = [...state.pending.entries()].filter(([, p]) => p.chat === chat.id)
    .map(([ref, p]) => ({ ref, pending: true, failed: p.failed, at: p.at, from: state.me.handle, text: p.text, quote: p.quote, datei: p.datei, laedt: p.laedt, anteil: p.anteil }));
  const items = [...l.entries, ...pending];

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
    frag.append(nachricht(chat, e, { first, last }));
    prev = e;
  }
  log.replaceChildren(frag);
  bindTips(log);
  if (keepPlace) box.scrollTop = box.scrollHeight - before.height + before.top;
  else if (stickToBottom) box.scrollTop = box.scrollHeight;
  sprungWeiter();
  if (l.loaded) markRead();
}

/**
 * Wie weit eine eigene Nachricht ist: gesendet (ein Haken), bei allen anderen
 * angekommen (zwei) oder von allen gelesen (zwei gruene). In Gruppen sagt der
 * Tooltip, wie viele schon gelesen haben.
 */
export function haken(chat, e) {
  const others = chat.members.filter((x) => x !== state.me.handle);
  const read = others.filter((x) => (chat.read?.[x] || 0) >= e.seq).length;
  const got = others.filter((x) => Math.max(chat.got?.[x] || 0, chat.read?.[x] || 0) >= e.seq).length;
  let stufe = "sent";
  if (read === others.length) stufe = "read";
  else if (got === others.length) stufe = "got";
  let tip = t("chat.tick." + stufe);
  if (chat.kind === "group" && stufe !== "read" && read) tip += " · " + t("chat.seenBy", { n: read });
  return h("span.chat-haken.chat-haken-" + stufe, { role: "img", "aria-label": tip, dataset: { tip } });
}

function nachricht(chat, e, { first, last }) {
  const mine = e.from === state.me.handle;
  const cls = ["chat-msg", mine ? "chat-msg-mine" : "chat-msg-theirs", first && "chat-msg-first", last && "chat-msg-last",
    e.pending && "chat-msg-pending", e.failed && "chat-msg-failed",
    selected != null && selected === e.seq && "chat-msg-selected"].filter(Boolean).join(".");
  let body;
  let big = false;
  const zitat = e.deleted ? null : e.pending ? e.quote : state.quotes.get(`${chat.id}:${e.seq}`);
  const datei = e.deleted ? null : e.pending ? e.datei : state.files.get(`${chat.id}:${e.seq}`);
  if (e.deleted) body = h("em.chat-note", t("chat.msgDeleted"));
  else if (datei) body = dateiKoerper(chat.id, datei);
  else {
    const text = e.pending ? e.text : cachedText(chat.id, e.seq);
    if (text === undefined) body = h("em.chat-note", state.key ? "…" : "🔒 " + t("chat.keyLocked"));
    else if (text === null) body = h("em.chat-note", "🔒 " + t("chat.notForYou"));
    else { body = h("span.chat-text", linkify(text)); big = !zitat && emojiOnly(text); }
  }
  const status = e.pending ? (e.failed ? t("chat.failed") : standText(e)) : "";
  const el = h("div." + cls, { dataset: e.pending ? { ref: e.ref } : { seq: e.seq } },
    chat.kind === "group" && !mine && first ? absender(e.from) : null,
    h("div.chat-bubble" + (big ? ".chat-bubble-big" : "") + (datei ? ".chat-bubble-datei" : ""),
      zitat ? h("button.chat-zitat", { type: "button", "aria-label": t("chat.quote.show"), dataset: { zitat } }, zitatInhalt(chat.id, zitat)) : null,
      body,
      datei?.unter ? h("span.chat-text.chat-unterschrift", linkify(datei.unter)) : null,
      h("span.chat-meta", uhrzeit(e.at), status ? h("span.chat-status", " · " + status) : null,
        mine && !e.pending && !e.deleted ? haken(chat, e) : null)));
  const re = e.pending || e.deleted ? null : reaktionen(chat, e);
  if (re) el.append(re);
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
  const datei = e.deleted ? null : state.files.get(`${chat.id}:${e.seq}`);
  const lesbar = !e.deleted && typeof text === "string" && !!state.key;
  const meine = state.reactions.get(`${chat.id}:${e.seq}`)?.get(state.me.handle);
  return h("div.chat-msg-aktionen",
    lesbar ? h("div.chat-schnell", { role: "group", "aria-label": t("chat.react") },
      SCHNELL.map((x) => h("button.chat-schnell-knopf.chat-emoji", { type: "button", "aria-pressed": String(x === meine), "aria-label": x, dataset: { reaktion: x } }, x)),
      h("button.chat-schnell-knopf.chat-schnell-mehr", { type: "button", "aria-label": t("chat.react.more"), dataset: { act: "react", tip: t("chat.react.more") } }, "+")) : null,
    h("div.chat-msg-actions",
    lesbar ? h("button.btn.btn-sm.btn-outline-secondary", { type: "button", dataset: { act: "quote" } }, t("chat.quote")) : null,
    datei ? h("button.btn.btn-sm.btn-outline-secondary", { type: "button", dataset: { act: "download" } }, t("common.download")) : null,
    typeof text === "string" && (!datei || datei.unter) ? h("button.btn.btn-sm.btn-outline-secondary", { type: "button", dataset: { act: "copy" } }, t("chat.copy")) : null,
    mine && !e.deleted ? h("button.btn.btn-sm.btn-danger", { type: "button", dataset: { act: "delete" } }, t("common.delete")) : null));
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
  const emoji = e.target.closest("[data-reaktion]")?.dataset.reaktion;
  if (emoji) return reagiere(seq, emoji);
  if (act === "react") return auswahlOeffnen(seq, e.target.closest("button"));
  if (act === "quote") { selected = null; malen(); return zitiere(seq); }
  const zu = e.target.closest("[data-zitat]")?.dataset.zitat;
  if (zu) return springe(Number(zu));
  if (act === "copy") { kopieren(state.files.get(`${chat.id}:${seq}`)?.unter || cachedText(chat.id, seq) || ""); selected = null; malen(); return; }
  const datei = state.files.get(`${chat.id}:${seq}`);
  if (act === "download") { herunterladen(chat.id, datei); return; }
  // Auf die Datei selbst: oeffnen — und die Aktionen (Herunterladen, Loeschen) dazu zeigen
  if (datei && e.target.closest("[data-datei]")) {
    oeffnen(chat.id, datei);
    waehle(seq);
    return;
  }
  if (act === "delete") {
    if (await frage(t("chat.deleteAsk"), t("common.delete"))) net.send({ t: "del", chat: chat.id, seq });
    selected = null;
    malen();
    return;
  }
  // Wer Text markiert, will nicht die Aktionen umschalten.
  if (String(getSelection?.() || "").length) return;
  waehle(selected === seq ? null : seq);
}

function waehle(seq) {
  selected = seq;
  const keep = box.scrollTop;
  malen();
  box.scrollTop = keep;
  // Bei der untersten Nachricht laegen die Aktionen sonst unter dem Rand
  log.querySelector(".chat-msg-aktionen")?.scrollIntoView({ block: "nearest" });
}

/** Eine Nachricht, die nicht rausging: noch einmal, als neue. */
function nochmal(ref) {
  const p = state.pending.get(ref);
  if (!p || !state.key) return;
  state.pending.delete(ref);
  if (p.file) { vergiss(p.datei.id); sendDatei(p.chat, p.file, p.quote, p.datei.unter); }
  else sendText(p.chat, p.text, p.quote);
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
    : who.length === 1 ? t("chat.typingOne", { name: nameOf(who[0]) })
      : who.length === 2 ? t("chat.typingTwo", { a: nameOf(who[0]), b: nameOf(who[1]) })
        : t("chat.typingMany");
}
