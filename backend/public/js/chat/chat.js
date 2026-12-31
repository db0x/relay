// Chat — Relays Oberflaeche fuer den Messenger circle.
//
// Was der Server sagt, kommt in den Zustand (zustand.js), der Zustand auf den
// Schirm (liste.js, gespraech.js, dialoge.js). Hinter allem steht der
// circle-Container; Relay reicht WebSocket und /circle/api/* an ihn durch
// (backend/circle.js). circle sieht nur Geheimtext: verschluesselt und
// entschluesselt wird hier (crypto.js), mit einem Schluessel, der am
// Relay-Passwort haengt.
//
// Frueher war das circles eigene Seite im iframe; die Logik ist von dort
// uebernommen (circle/client/js/main.js), die Oberflaeche ist Relays.
import { state, verbinden, on, emit, decryptAll, fetchQuoted, readReactions, textOf, circleUrl, fehlerText, totalUnread } from "./zustand.js";
import { $, initSichtbarkeit, hinweis } from "./bausteine.js";
import { loadKey, unwrapKey, setupKey, dropKey, storeKey } from "./crypto.js";
import { initListe } from "./liste.js";
import { initGespraech, zeigeChat, schliesseChat, markRead } from "./gespraech.js";
import { initDialoge, neuerChat, chatInfo, einstellungen, dialogAuffrischen, dialogSchliessen } from "./dialoge.js";
import { angekommen, zaehlerMalen, initWorker, pushAbgleichen, beimAntippen, musterAnwenden } from "./hinweise.js";
import { initAblage } from "./ablage.js";
import { vergiss } from "./dateien.js";
import { t } from "../core/i18n.js";

let fenster = null;
let leitung = null;

// config: { chatWindow } — die Ansicht "Chat" aus core/ansichten.js (zum Zeigen)
export function initChat(config) {
  const el = document.getElementById("chat");
  if (!el) return null;            // circle aus (kein CIRCLE_SECRET): kein Chat
  fenster = config && config.chatWindow;

  if (!globalThis.crypto?.subtle) $("#chat-insecure").hidden = false;

  const net = leitung = verbinden();
  initSichtbarkeit();
  initListe(oeffneChat);
  initGespraech({ infoOeffnen: chatInfo, zurueck });
  initDialoge();
  initAnwesenheit(net);
  beimAntippen(oeffneChatFenster);
  initWorker();
  musterAnwenden();

  $("#chat-new").addEventListener("click", neuerChat);
  // Chat-Einstellungen: Eintrag im Profilmenue (js/core/status.js)
  document.addEventListener("relay:chat-einstellungen", () => {
    if (!state.me) { hinweis(fehlerText("err.offline"), true); return; }
    einstellungen();
  });
  // Status von Hand (Profilmenue, js/core/status.js): online | abwesend | dnd.
  // Gilt fuer das Konto, also auf allen Geraeten; "online" heisst: weder
  // abwesend noch Nicht stoeren — dann entscheidet wieder die Anwesenheit.
  document.addEventListener("relay:status-setzen", (e) => {
    if (!net.connected) { hinweis(fehlerText("err.offline"), true); return; }
    const z = e.detail?.zustand;
    if (z === "dnd") net.send({ t: "profile", dnd: true });
    else if (z === "abwesend") net.send({ t: "profile", away: true });
    else net.send({ t: "profile", dnd: false, away: false });
  });
  $("#chat-unlock").addEventListener("submit", entsperren);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.open && el.classList.contains("chat-schmal")) zurueck();
  });
  schmalBeobachten(el);
  serverVerdrahten(net);
  initAblage(oeffneChatFenster);

  // Aus einer Push-Mitteilung bei geschlossenem Relay: BASE/?chat=<id>
  const ziel = new URLSearchParams(location.search).get("chat");
  if (ziel && /^[a-f0-9]{16}$/.test(ziel)) {
    wartenAuf = ziel;
    const url = new URL(location.href);
    url.searchParams.delete("chat");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }
  return { open: oeffneChatFenster };
}

let wartenAuf = null;   // Chat, der geoeffnet werden soll, sobald die Liste da ist

function oeffneChat(id) {
  if (!state.chats.has(id)) return;
  zeigeChat(id);
}

/** In die Ansicht "Chat" wechseln und den Chat zeigen (Mitteilung angetippt). */
export function oeffneChatFenster(id) {
  if (fenster) fenster.restore();
  if (id && state.chats.has(id)) zeigeChat(id);
  else if (id) wartenAuf = id;
}

function zurueck() {
  schliesseChat();
  $("#chat-filter").focus({ preventScroll: true });
}

// Schmal (Telefon oder kleines Browserfenster): nur eine Flaeche auf einmal.
// Gemessen an der Ansicht selbst. Die Klasse schaltet das CSS um.
function schmalBeobachten(el) {
  const body = $("#chat-body");
  const ro = new ResizeObserver(() => {
    if (!body.offsetWidth) return;     // Ansicht verborgen: nichts zu messen
    el.classList.toggle("chat-schmal", body.offsetWidth < 620);
  });
  ro.observe(body);
}

// --- Server ---------------------------------------------------------------
function serverVerdrahten(net) {
  let lostAt = 0;

  net.on("hello", async (msg) => {
    const first = !state.me;
    state.me = msg.me;
    state.pushKey = msg.push || null;
    state.limits = { textMax: msg.textMax, groupMax: msg.groupMax, keepDays: msg.keepDays };
    setMembers(msg.members);
    sendePresence(net);
    state.chats = new Map(msg.chats.map((c) => [c.id, c]));
    // Nach einem Wiederanlauf koennte etwas gefehlt haben: Verlaeufe neu holen.
    for (const l of state.logs.values()) l.loaded = false;
    state.extra.clear();
    if (first) await schluesselAusBrowser();
    ichMalen();
    emit("chats");
    zaehlerMalen();
    statusMelden();
    if (state.open) {
      if (state.chats.has(state.open)) net.send({ t: "open", chat: state.open });
      else schliesseChat();
    }
    if (wartenAuf && state.chats.has(wartenAuf)) { const id = wartenAuf; wartenAuf = null; oeffneChatFenster(id); }
    // Was beim Abreissen unterwegs war, kam womoeglich nie an: markiert,
    // ein Antippen schickt es noch einmal.
    if (!first) {
      for (const p of state.pending.values()) if (!p.laedt && p.at < lostAt) { p.failed = true; emit("log", p.chat); }
    }
    $("#chat-conn").hidden = true;
    statusMelden();
    pushAbgleichen();
  });

  net.on("close", () => { lostAt = Date.now(); $("#chat-conn").hidden = false; statusMelden(); });

  net.on("members", (msg) => {
    setMembers(msg.members);
    ichMalen();
    emit("members");
  });

  net.on("chats", (msg) => {
    state.chats = new Map(msg.chats.map((c) => [c.id, c]));
    emit("chats");
    zaehlerMalen();
    statusMelden();
    if (state.open && !state.chats.has(state.open)) schliesseChat();
  });

  net.on("chat", (msg) => {
    state.chats.set(msg.chat.id, msg.chat);
    emit("chats");
    zaehlerMalen();
    statusMelden();
    dialogAuffrischen();
  });

  net.on("chatGone", (msg) => {
    state.chats.delete(msg.chat);
    state.logs.delete(msg.chat);
    if (state.open === msg.chat) { dialogSchliessen(); schliesseChat(); }
    emit("chats");
    zaehlerMalen();
    statusMelden();
  });

  // Ein neuer Chat ist da (eben selbst angelegt): gleich hinein.
  net.on("opened", (msg) => oeffneChat(msg.chat));

  net.on("history", async (msg) => {
    const l = state.logs.get(msg.chat) || { entries: [] };
    l.asking = false;
    if (msg.older) {
      const known = new Set(l.entries.map((e) => e.seq));
      l.entries = [...msg.messages.filter((e) => !known.has(e.seq)), ...l.entries];
      l.prepended = true;
    } else {
      l.entries = msg.messages;
    }
    l.more = msg.more;
    l.loaded = true;
    state.logs.set(msg.chat, l);
    await decryptAll(msg.chat, msg.messages);
    emit("log", msg.chat);
  });

  net.on("msg", async (msg) => {
    const l = state.logs.get(msg.chat);
    const entry = msg.msg;
    if (msg.ref) state.pending.delete(msg.ref);
    if (state.typing.get(msg.chat)?.delete(entry.from)) emit("typing");
    const text = await textOf(msg.chat, entry);
    if (l?.loaded && !l.entries.some((e) => e.seq === entry.seq)) l.entries.push(entry);
    fetchQuoted(msg.chat);
    emit("log", msg.chat);
    const chat = state.chats.get(msg.chat);
    if (chat && entry.from !== state.me.handle && !entry.sys) angekommen(chat, entry, text);
  });

  net.on("deleted", (msg) => {
    const l = state.logs.get(msg.chat);
    const e = l?.entries.find((x) => x.seq === msg.seq);
    const k = `${msg.chat}:${msg.seq}`;
    for (const x of [e, state.extra.get(k)]) if (x) { delete x.env; delete x.re; x.deleted = true; }
    state.reactions.delete(k);
    if (state.files.has(k)) { vergiss(state.files.get(k).id); state.files.delete(k); }
    emit("log", msg.chat);
  });

  net.on("reaction", async (msg) => {
    const e = state.logs.get(msg.chat)?.entries.find((x) => x.seq === msg.seq);
    if (!e || e.deleted) return;
    const { [msg.from]: _alt, ...re } = e.re || {};
    e.re = msg.env ? { ...re, [msg.from]: msg.env } : re;
    await readReactions(msg.chat, e);
    emit("log", msg.chat);
  });

  net.on("entries", async (msg) => {
    for (const e of msg.messages) {
      state.extra.set(`${msg.chat}:${e.seq}`, e);
      await textOf(msg.chat, e);
    }
    emit("log", msg.chat);
  });

  net.on("typing", (msg) => {
    if (!state.typing.has(msg.chat)) state.typing.set(msg.chat, new Map());
    state.typing.get(msg.chat).set(msg.from, Date.now() + 5000);
    emit("typing");
  });

  net.on("profile", (msg) => {
    if (!!msg.dnd !== !!state.me.dnd) {
      hinweis(msg.dnd ? t("chat.dndOn") : t("chat.dndOff"));
    }
    state.me.name = msg.name;
    state.me.avatar = msg.avatar;
    state.me.dnd = msg.dnd;
    state.me.away = msg.away;
    const mine = state.members.get(state.me.handle);
    if (mine) { mine.name = msg.name; mine.avatar = msg.avatar; }
    ichMalen();
    emit("members");
  });

  net.on("error", (msg) => {
    // Eine Nachricht, die nicht durchkam, bleibt stehen — markiert.
    if (msg.ref && state.pending.has(msg.ref)) {
      state.pending.get(msg.ref).failed = true;
      emit("log", state.pending.get(msg.ref).chat);
    }
    hinweis(fehlerText(msg.key), true);
  });

  on("chats", markRead);
}

function setMembers(list) {
  state.members = new Map(list.map((m) => [m.handle, m]));
  const me = state.members.get(state.me.handle);
  if (me) { state.me.name = me.name; state.me.key = me.key; state.me.kem = me.kem; state.me.avatar = me.avatar; }
}

function ichMalen() {
  statusMelden();
}

// --- Schluessel -----------------------------------------------------------
/** Der Schluessel aus diesem Browser — wenn er da ist und noch zum Konto gehoert. */
async function schluesselAusBrowser() {
  const key = await loadKey(state.me.handle);
  if (key && key.pub === state.me.key && key.kem === state.me.kem) setKey(key);
  else {
    if (key) await dropKey(state.me.handle);
    zeigeEntsperren();
  }
}

function setKey(key) {
  state.key = key;
  statusMelden();
  state.texts.clear();
  state.quotes.clear();
  state.reactions.clear();
  $("#chat-unlock").hidden = true;
  emit("key");
  // Alles bisher Geladene laesst sich jetzt lesen.
  for (const [k, e] of state.extra) if (e) textOf(k.split(":")[0], e);
  for (const [id, l] of state.logs) decryptAll(id, l.entries).then(() => emit("log", id));
}

function zeigeEntsperren() {
  $("#chat-unlock").hidden = false;
  $("#chat-unlock-text").textContent = state.me.key
    ? t("chat.unlockExisting")
    : t("chat.unlockNew");
}

async function entsperren(e) {
  e.preventDefault();
  const pwField = $("#chat-unlock-pw");
  const err = $("#chat-unlock-err");
  const password = pwField.value;
  if (!password) return;
  const button = $("#chat-unlock-go");
  const fehler = (key) => { err.textContent = fehlerText(key); err.hidden = false; };
  button.disabled = true;
  err.hidden = true;
  try {
    const r = await fetch(circleUrl("api/auth/key"), { cache: "no-store" }).then((r) => r.json());
    let key;
    if (r.e2e) key = await unwrapKey(r.e2e, password);
    else {
      key = await setupKey(state.me.handle, password, null, async (e2e) => {
        const res = await fetch(circleUrl("api/auth/key"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password, e2e }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "auth.err.server");
        return body.e2e;
      }).catch((x) => { fehler(x.message === "wrong" ? "auth.err.badLogin" : x.message); return null; });
    }
    if (!key) {
      if (err.hidden) fehler("auth.err.badLogin");
      return;
    }
    pwField.value = "";
    // setupKey hat ihn schon abgelegt; ein geoeffneter kommt jetzt hinein.
    setKey(key.stored ? key : await storeKey(state.me.handle, key));
  } catch {
    fehler("auth.err.network");
  } finally {
    button.disabled = false;
  }
}

// --- Anwesenheit ----------------------------------------------------------
// Aktiv oder abwesend: abwesend ist, wessen Relay-Tab im Hintergrund liegt oder
// wer 5 Minuten nichts getan hat. Eine andere Ansicht vorn (Dateien, Board)
// zaehlt NICHT als abwesend — der Status steht am eigenen Avatar, und wer in
// Relay arbeitet, ist da. (Gelesen-Markierung und Hinweise haengen weiter an
// der Chat-Ansicht, siehe versteckt() in bausteine.js.) Nur
// Wechsel gehen raus — und nach jedem Wiederanlauf einmal, weil der Server
// eine neue Verbindung als aktiv beginnt.
const IDLE_MS = 5 * 60 * 1000;
let idle = false;
let idleTimer = null;

function initAnwesenheit(net) {
  const setze = (jetzt) => {
    if (jetzt === idle) return;
    idle = jetzt;
    statusMelden();
    if (net.connected) net.send({ t: "presence", idle });
  };
  const beruehrt = () => {
    if (document.hidden) return;
    setze(false);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => setze(true), IDLE_MS);
  };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart", "focus"]) {
    addEventListener(type, beruehrt, { passive: true, capture: true });
  }
  let moved = 0;
  addEventListener("pointermove", () => {
    const now = Date.now();
    if (now - moved > 10000) { moved = now; beruehrt(); }
  }, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) beruehrt(); else { clearTimeout(idleTimer); setze(true); }
  });
  if (document.hidden) setze(true); else beruehrt();
}

function sendePresence(net) {
  if (idle) net.send({ t: "presence", idle: true });
}

// --- Status fuer die Fusszeile ---------------------------------------------
// Verbindung, eigener Zustand, Ungelesenes — als Ereignis am Dokument, damit
// die Fusszeile (js/core/status.js) nichts vom Chat-Innenleben wissen muss.
function statusMelden() {
  document.dispatchEvent(new CustomEvent("relay:chat", { detail: {
    verbunden: !!leitung?.connected && !!state.me,
    dnd: !!state.me?.dnd,
    // von Hand gesetzt (gilt ueberall) oder von selbst (Tab hinten, 5 Minuten still)
    abwesend: idle || !!state.me?.away,
    abwesendGesetzt: !!state.me?.away,
    gesperrt: !!state.me && !state.key,
    ungelesen: state.me ? totalUnread() : 0,
  } }));
}
