// Die Fusszeile: Status (views/partials/statusbar.ejs).
//
//   links   was die gezeigte Ansicht betrifft (Ordnerinhalt, Notizen, Dokument)
//           und der belegte Speicher
//   Mitte   laufende Vorgaenge — wer etwas Laengeres startet, meldet es mit
//           aufgabe("Lädt hoch …") an und ruft danach fertig() auf
//   rechts  Chat: Verbindung, eigener Zustand, Ungelesenes
//
// Die Zahlen kommen aus den Ansichten selbst (data-* an #page) und aus
// Ereignissen am Dokument: relay:ansicht (core/ansichten.js), relay:ordner
// (js/folder-nav.js nach einem Ordnerwechsel), relay:chat (js/chat/chat.js).
import { aktiveAnsicht } from "./ansichten.js";
import { closeMenus } from "./dialogs.js";

var el = {};

function groesse(bytes) {
  var n = Number(bytes) || 0;
  var fmt = function (v) { return v.toLocaleString("de-DE", { maximumFractionDigits: 1 }); };
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return fmt(n / 1024) + " KB";
  if (n < 1024 * 1024 * 1024) return fmt(n / 1024 / 1024) + " MB";
  return fmt(n / 1024 / 1024 / 1024) + " GB";
}

function anzahl(n, eins, viele) { return n + " " + (n === 1 ? eins : viele); }

function ansichtMalen() {
  if (!el.ansicht) return;
  var id = aktiveAnsicht();
  var text = "";
  if (id === "page") {
    var p = document.getElementById("page");
    if (p) {
      var teile = [];
      var o = Number(p.dataset.ordner) || 0, d = Number(p.dataset.dateien) || 0;
      if (o) teile.push(anzahl(o, "Ordner", "Ordner"));
      teile.push(anzahl(d, "Datei", "Dateien"));
      if (d) teile.push(groesse(p.dataset.groesse));
      text = teile.join(" · ");
    }
  } else if (id === "board") {
    var karten = document.querySelectorAll("#board .board-card:not([hidden])").length;
    var offen = document.querySelectorAll('#board .board-col:not([data-status="closed"]) .board-card:not([hidden])').length;
    text = anzahl(karten, "Notiz", "Notizen") + (karten ? " · " + offen + " offen" : "");
  } else if (id === "media") {
    var m = document.getElementById("media");
    var z = m && m.mediaZahlen && m.mediaZahlen();
    text = z ? anzahl(z.filme, "Film", "Filme") + " · " + anzahl(z.serien, "Serie", "Serien") : "";
  } else if (id === "chat") {
    text = "Ende-zu-Ende-verschlüsselt";
  } else if (id === "editor-win") {
    var t = document.getElementById("editor-win-title");
    text = t ? t.textContent : "";
  }
  el.ansicht.textContent = text;
  var seite = document.getElementById("page");
  if (el.speicher) {
    el.speicher.textContent = seite && seite.dataset.speicher ? seite.dataset.speicher + " belegt" : "";
  }
}

// --- laufende Vorgaenge -----------------------------------------------------
var naechste = 0;

/** Einen laufenden Vorgang anzeigen. Rueckgabe: { fertig(), text(neu) }. */
export function aufgabe(text) {
  if (!el.aufgaben) return { fertig: function () {}, text: function () {} };
  var id = "aufgabe-" + (++naechste);
  var zeile = document.createElement("span");
  zeile.className = "fuss-aufgabe";
  zeile.id = id;
  var kreisel = document.createElement("span");
  kreisel.className = "spinner-border spinner-border-sm";
  kreisel.setAttribute("aria-hidden", "true");
  var t = document.createElement("span");
  t.textContent = text;
  zeile.append(kreisel, t);
  el.aufgaben.append(zeile);
  return {
    fertig: function () { zeile.remove(); },
    text: function (neu) { t.textContent = neu; },
  };
}

// --- Chat -------------------------------------------------------------------
function chatMalen(s) {
  if (!el.chat) return;
  var zustand, text;
  if (!s.verbunden) { zustand = "aus"; text = "Chat getrennt"; }
  else if (s.gesperrt) { zustand = "gesperrt"; text = "Chat gesperrt"; }
  else if (s.dnd) { zustand = "dnd"; text = "Nicht stören"; }
  else if (s.abwesend) { zustand = "idle"; text = "Abwesend"; }
  else { zustand = "online"; text = "Online"; }
  if (s.ungelesen) text += " · " + anzahl(s.ungelesen, "ungelesen", "ungelesen");
  el.chat.dataset.zustand = zustand;
  el.chat.querySelector(".fuss-chat-text").textContent = text;
  el.chat.setAttribute("aria-label", text + " – zum Chat");
  profilMalen(s);
}

// --- Profil (Avatar rechts oben) ---------------------------------------------
// In die Zwischenablage. navigator.clipboard gibt es nur in sicherer Umgebung
// (HTTPS oder localhost) — im LAN ueber http also nicht; dann der alte Weg
// ueber ein markiertes Textfeld.
function kopiereText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return altKopieren(text); });
  }
  return Promise.resolve(altKopieren(text));
}
function altKopieren(text) {
  var ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed"; ta.style.opacity = "0"; ta.style.pointerEvents = "none";
  document.body.append(ta);
  ta.select();
  var ok = false;
  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}

// Der Ring am Avatar ist derselbe wie im Chat (circle): Klasse chat-ring-*
// nach dem Zustand, den die anderen von mir sehen. Ein gesperrter Schluessel
// aendert daran nichts — verbunden ist man trotzdem.
var RING = ["chat-ring-offline", "chat-ring-active", "chat-ring-idle", "chat-ring-dnd"];

function profilMalen(s) {
  var ring, text;
  if (!s.verbunden) { ring = "offline"; text = "Offline"; }
  else if (s.dnd) { ring = "dnd"; text = "Nicht stören"; }
  else if (s.abwesend) { ring = "idle"; text = "Abwesend"; }
  else { ring = "active"; text = "Online"; }
  document.querySelectorAll("[data-profil-ring], #profil-status").forEach(function (r) {
    r.classList.remove.apply(r.classList, RING);
    r.classList.add("chat-ring-" + ring);
  });
  var t = document.getElementById("profil-status-text");
  if (t) t.textContent = text;
  // Auswahl im Menue: was von Hand gesetzt ist. Von selbst abwesend (Tab
  // hinten) ist KEINE Wahl — dann steht der Haken weiter bei "Online".
  var gewaehlt = s.dnd ? "dnd" : s.abwesendGesetzt ? "abwesend" : "online";
  document.querySelectorAll(".profil-zustand").forEach(function (b) {
    b.setAttribute("aria-checked", String(b.dataset.zustand === gewaehlt));
    b.disabled = !s.verbunden;
  });
  var btn = document.getElementById("notif-btn");
  if (btn && btn.dataset.name) btn.dataset.tip = btn.dataset.name + " · " + text;
}

export function initStatus() {
  el = {
    ansicht: document.getElementById("fuss-ansicht"),
    speicher: document.getElementById("fuss-speicher"),
    aufgaben: document.getElementById("fuss-aufgaben"),
    chat: document.getElementById("fuss-chat"),
  };
  document.addEventListener("relay:ansicht", ansichtMalen);
  document.addEventListener("relay:ordner", ansichtMalen);
  document.addEventListener("relay:board", ansichtMalen);
  document.addEventListener("relay:media", ansichtMalen);
  document.addEventListener("relay:chat", function (e) { chatMalen(e.detail || {}); });
  // Status im Profilmenue: js/chat/chat.js setzt ihn — eine Stelle spricht
  // mit circle. Als Ereignis, damit status.js nichts vom Chat wissen muss.
  var kopier = document.getElementById("profil-handle-kopieren");
  if (kopier) kopier.addEventListener("click", function () {
    kopiereText(kopier.dataset.handle).then(function (ok) {
      if (!ok) return;
      kopier.classList.add("kopiert");
      kopier.dataset.tip = "Kopiert";
      setTimeout(function () {
        kopier.classList.remove("kopiert");
        kopier.dataset.tip = "Handle kopieren";
      }, 1600);
    });
  });
  var einst = document.getElementById("profil-chat-einstellungen");
  if (einst) einst.addEventListener("click", function () {
    closeMenus();
    document.dispatchEvent(new CustomEvent("relay:chat-einstellungen"));
  });
  document.querySelectorAll(".profil-zustand").forEach(function (b) {
    b.addEventListener("click", function () {
      document.dispatchEvent(new CustomEvent("relay:status-setzen", { detail: { zustand: b.dataset.zustand } }));
    });
  });
  var btn = document.getElementById("notif-btn");
  if (btn) btn.dataset.name = btn.dataset.tip || "";
  if (el.chat) chatMalen({ verbunden: false });
  else profilMalen({ verbunden: false });
  ansichtMalen();
}
