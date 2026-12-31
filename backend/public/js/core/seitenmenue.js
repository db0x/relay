// Seitenmenues: links Ansichten und "Neu" (hinter dem Relay-Icon), rechts das
// Profil (hinter dem Avatar). Beide sind Schubladen, auf jeder Breite; oben
// bleiben Icon mit Namen, Suche und Avatar.
import { closeMenus } from "./dialogs.js";

// Schliessen per Taste. Backspace & Co. sind die Zurueck-Tasten einer
// Fernbedienung (js/media/media.js) — in den Schubladen gibt es keine Felder.
var ZU = ["Escape", "Backspace", "BrowserBack", "GoBack"];

// Pfeile hoch/runter wandern durch die Eintraege, links/rechts innerhalb einer
// Auswahlleiste (Sprache, Darstellung)
function pfeile(e, huelle) {
  var gruppe = document.activeElement.closest("[role=radiogroup]");
  if (gruppe && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    var nachbar = document.activeElement[e.key === "ArrowRight" ? "nextElementSibling" : "previousElementSibling"];
    e.preventDefault();
    if (nachbar) nachbar.focus();
    return;
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  var ziele = Array.prototype.filter.call(huelle.querySelectorAll("button, a[href]"), function (k) {
    return !k.disabled && k.getClientRects().length > 0;
  });
  var i = ziele.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1);
  e.preventDefault();
  if (ziele[i]) ziele[i].focus();
}

// Tasten gelten nur der offenen Schublade: capture + stopPropagation, sonst
// schloesse Escape zugleich einen Dialog und die Pfeile bewegten Media
function tasten(huelle, offen, zu) {
  document.addEventListener("keydown", function (e) {
    if (!offen() || e.altKey || e.ctrlKey || e.metaKey) return;
    if (ZU.indexOf(e.key) !== -1) { e.preventDefault(); e.stopPropagation(); zu(); }
    else pfeile(e, huelle);
  }, true);
  // Mit Tab hinaus: die Seite dahinter ist verdeckt, also schliessen
  huelle.addEventListener("focusout", function (e) {
    if (offen() && e.relatedTarget && !huelle.contains(e.relatedTarget)) zu(true);
  });
}

// Das Profil bleibt in der Mechanik ein Menue (.menu-panel, core/dialogs.js
// oeffnet und schliesst es), das CSS zeichnet es als Schublade. Hier nur, was
// eine Schublade mehr braucht: Kreuz, Fokus hinein und wieder zurueck.
// (Auch fuer das Konto eines "Nur Media"-Zugangs: js/media/konto.js.)
export function initProfil(knopfId, panelId) {
  var knopf = document.getElementById(knopfId);
  var panel = document.getElementById(panelId);
  var kreuz = document.getElementById("profil-zu");
  if (!knopf || !panel || !kreuz) return;
  function offen() { return !panel.hidden; }
  function zu(ohneFokus) {
    closeMenus();
    if (ohneFokus !== true) knopf.focus({ preventScroll: true });
  }
  // laeuft nach dem Handler aus bindMenuButtons (frueher gebunden)
  knopf.addEventListener("click", function () {
    if (offen()) kreuz.focus({ preventScroll: true });
  });
  kreuz.addEventListener("click", zu);
  document.getElementById("profil-grund").addEventListener("click", zu);
  tasten(panel, offen, zu);
}

export function initSeitenmenue() {
  initProfil("notif-btn", "notif-panel");
  var menue = document.getElementById("seitenmenue");
  var grund = document.getElementById("seitenmenue-grund");
  var marke = document.querySelector(".relay-kopf a.navbar-brand");
  // In Media ist die Kopfleiste weg; dort uebernimmt das Icon im Media-Kopf
  var raus = document.querySelector("#media .mt-raus"); // nur mit Media-Recht da
  if (!menue || !grund || !marke) return;
  var ausloeser = marke; // wer geoeffnet hat, bekommt den Fokus zurueck

  function istAuf() { return menue.classList.contains("auf"); }

  function auf(von) {
    closeMenus();
    ausloeser = von;
    // Media ist immer dunkel, egal welches Thema Relay traegt
    if (von === raus) menue.dataset.bsTheme = "dark";
    else delete menue.dataset.bsTheme;
    menue.classList.add("auf");
    grund.classList.add("auf");
    ausloeser.setAttribute("aria-expanded", "true");
    var ziel = menue.querySelector(".relay-nav .active") || menue.querySelector("button");
    ziel.focus({ preventScroll: true });
  }

  // ohneFokus: Auswahl getroffen oder hinausgewandert — der Fokus gehoert
  // woanders hin. Sonst geht er zurueck auf das Icon.
  function zu(ohneFokus) {
    if (!istAuf()) return;
    menue.classList.remove("auf");
    grund.classList.remove("auf");
    ausloeser.setAttribute("aria-expanded", "false");
    if (ohneFokus !== true) ausloeser.focus({ preventScroll: true });
  }

  marke.addEventListener("click", function (e) {
    // Strg/Umschalt-Klick bleibt ein Link (neuer Tab, neues Fenster)
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    auf(marke);
  });
  // role="button" verspricht auch die Leertaste
  marke.addEventListener("keydown", function (e) {
    if (e.key === " ") { e.preventDefault(); marke.click(); }
  });
  if (raus) raus.addEventListener("click", function () { auf(raus); });
  document.getElementById("seitenmenue-zu").addEventListener("click", zu);
  grund.addEventListener("click", zu);
  // Auswahl getroffen: zuerst zu, dann laeuft der Handler des Knopfs (capture)
  menue.addEventListener("click", function (e) {
    // nicht [data-ansicht]: die Marke traegt auch <body>
    if (e.target.closest(".nav-link, .menu-item")) zu(true);
  }, true);
  tasten(menue, istAuf, zu);
}
