// Seitenmenue: unter Bootstraps "lg" (992px) passen Ansichten und "Neu" nicht
// mehr in die Kopfleiste. Sie liegen dann in einer Schublade am linken Rand,
// die das Relay-Icon oeffnet; oben bleiben Icon (ab md mit Namen), Suche und
// Avatar. Darueber ist das Icon wieder der Link zur Uebersicht.
//
// Es gibt die Knoepfe nur EINMAL: die Navigation wird allein vom CSS umgestellt
// (#seitenmenue ist breit display:contents), "Neu" wandert als Knoten hinein
// und zurueck. Zaehler, aktive Ansicht, Alt+Ziffer und die Handler von
// create-file.js/note-dialog.js laufen darum unveraendert weiter.
//
// Die Grenze steht zweimal: hier und im Abschnitt "Seitenmenue" in index.css.
import { t } from "./i18n.js";
import { closeMenus } from "./dialogs.js";

var mq = window.matchMedia("(max-width: 991.98px)");

// Das Profil rechts bleibt ein normales Menue (.menu-panel, core/dialogs.js
// oeffnet und schliesst es); schmal zeichnet es das CSS als Schublade. Hier nur,
// was eine Schublade mehr braucht: Kreuz, Fokus hinein und wieder zurueck.
function initProfilSchublade() {
  var knopf = document.getElementById("notif-btn");
  var panel = document.getElementById("notif-panel");
  var kreuz = document.getElementById("profil-zu");
  if (!knopf || !panel || !kreuz) return;
  function offen() { return mq.matches && !panel.hidden; }
  function zu() { closeMenus(); knopf.focus({ preventScroll: true }); }

  // laeuft nach dem Handler aus bindMenuButtons (frueher gebunden)
  knopf.addEventListener("click", function () {
    if (offen()) kreuz.focus({ preventScroll: true });
  });
  kreuz.addEventListener("click", zu);
  document.getElementById("profil-grund").addEventListener("click", zu);
  panel.addEventListener("focusout", function (e) {
    if (offen() && e.relatedTarget && !panel.contains(e.relatedTarget)) closeMenus();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || !offen()) return;
    e.stopPropagation();
    zu();
  }, true);
  mq.addEventListener("change", closeMenus);
}

export function initSeitenmenue() {
  initProfilSchublade();
  var menue = document.getElementById("seitenmenue");
  var grund = document.getElementById("seitenmenue-grund");
  var marke = document.querySelector(".relay-kopf a.navbar-brand");
  var neu = document.getElementById("neu-menue");
  if (!menue || !grund || !marke || !neu) return;
  var platz = document.createComment("neu"); // hierhin kehrt "Neu" zurueck
  neu.before(platz);
  var breit = { tip: marke.dataset.tip, label: marke.getAttribute("aria-label") };

  function istAuf() { return menue.classList.contains("auf"); }

  // In Media ist die Kopfleiste weg; dort uebernimmt das Icon im Media-Kopf
  var raus = document.querySelector("#media .mt-raus"); // nur mit Media-Recht da
  var ausloeser = marke; // wer geoeffnet hat, bekommt den Fokus zurueck

  function auf(von) {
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

  // zurueck: den Fokus wieder auf das Icon legen (Abbruch ohne Auswahl)
  function zu(zurueck) {
    if (!istAuf()) return;
    menue.classList.remove("auf");
    grund.classList.remove("auf");
    if (mq.matches) ausloeser.setAttribute("aria-expanded", "false");
    if (zurueck) ausloeser.focus({ preventScroll: true });
  }

  function alsMenueknopf(k) {
    k.setAttribute("aria-expanded", "false");
    k.setAttribute("aria-controls", "seitenmenue");
    k.setAttribute("aria-label", t("nav.menuOpen"));
    k.dataset.tip = t("nav.menuOpen");
  }
  function alsLink(k, text) {
    k.removeAttribute("aria-expanded");
    k.removeAttribute("aria-controls");
    k.setAttribute("aria-label", text.label);
    k.dataset.tip = text.tip;
  }

  function stellen() {
    zu(false);
    if (mq.matches) {
      menue.appendChild(neu);
      marke.setAttribute("role", "button");
      alsMenueknopf(marke);
      if (raus) alsMenueknopf(raus);
    } else {
      platz.after(neu);
      marke.removeAttribute("role");
      alsLink(marke, breit);
      if (raus) alsLink(raus, { tip: t("nav.home"), label: t("nav.home") });
    }
  }

  marke.addEventListener("click", function (e) {
    // Strg/Mitte-Klick bleibt ein Link (neuer Tab)
    if (!mq.matches || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (istAuf()) zu(true); else auf(marke);
  });
  // capture: vor dem Umschalten auf die Dateien (data-ansicht, core/ansichten.js)
  if (raus) raus.addEventListener("click", function (e) {
    if (!mq.matches) return;
    e.stopImmediatePropagation();
    closeMenus();
    auf(raus);
  }, true);
  // role="button" verspricht auch die Leertaste
  marke.addEventListener("keydown", function (e) {
    if (e.key === " " && mq.matches) { e.preventDefault(); marke.click(); }
  });
  document.getElementById("seitenmenue-zu").addEventListener("click", function () { zu(true); });
  grund.addEventListener("click", function () { zu(true); });
  // Auswahl getroffen: zuerst zu, dann laeuft der Handler des Knopfs (capture)
  menue.addEventListener("click", function (e) {
    // nicht [data-ansicht]: die Marke traegt auch <body>
    if (e.target.closest(".nav-link, .menu-item")) zu(false);
  }, true);
  // Mit Tab hinaus: die Seite dahinter ist verdeckt, also schliessen
  menue.addEventListener("focusout", function (e) {
    if (e.relatedTarget && !menue.contains(e.relatedTarget)) zu(false);
  });
  // capture + stopPropagation: Escape gilt nur dem Menue, nicht einem Dialog
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || !istAuf()) return;
    e.stopPropagation();
    zu(true);
  }, true);

  mq.addEventListener("change", stellen);
  stellen();
}
