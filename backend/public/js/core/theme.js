// Darstellung umschalten (Profilmenue -> Darstellung).
//
// Die Wahl gilt fuer das KONTO (POST /theme, theme.js im Backend) — dort
// entscheidet der Server beim naechsten Ausliefern ohne Aufblitzen, und die
// Euro-Office-Config bekommt das passende Editor-Theme. Hier wird sofort
// umgemalt, ohne die Seite neu zu laden:
//   - data-relay-theme = Wahl, data-bs-theme = was Bootstrap zeichnet
//     (bei "system" nach prefers-color-scheme; den Wechsel des
//     Betriebssystems verfolgt schon das Skript in views/partials/head.ejs)
//   - "relay:theme" am Dokument: ein offener Editor laedt sich gespeichert
//     neu (files/editor-view.js) — Euro-Office kann sein Theme nicht im
//     laufenden Betrieb wechseln.
import { BASE_URL, schreibKopf } from "./base.js";

var mq = window.matchMedia("(prefers-color-scheme: dark)");

export function aktuelleWahl() {
  return document.documentElement.dataset.relayTheme || "system";
}

function anwenden(wahl) {
  var h = document.documentElement;
  h.dataset.relayTheme = wahl;
  h.dataset.bsTheme = (wahl === "dunkel" || (wahl === "system" && mq.matches)) ? "dark" : "light";
  var meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.content = wahl === "dunkel" ? "dark" : wahl === "hell" ? "light" : "light dark";
  var leiste = document.querySelector('meta[name="theme-color"]');
  if (leiste) leiste.content = h.dataset.bsTheme === "dark" ? "#212529" : "#ffffff";
  // Farbwaehler der Notizen (Coloris) kennt nur hell/dunkel als Einstellung
  if (window.Coloris) window.Coloris({ themeMode: h.dataset.bsTheme });
  document.querySelectorAll("[data-theme-wahl]").forEach(function (b) {
    b.setAttribute("aria-checked", b.dataset.themeWahl === wahl ? "true" : "false");
  });
}

export function initTheme() {
  // capture: Menue-Panels (core/dialogs.js) stoppen Klicks in der Bubble-Phase
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-theme-wahl]");
    if (!b) return;
    var wahl = b.dataset.themeWahl, vorher = aktuelleWahl();
    if (wahl === vorher) return;
    anwenden(wahl);
    var kopf = schreibKopf();
    kopf["Content-Type"] = "application/x-www-form-urlencoded";
    fetch(BASE_URL + "/theme", {
      method: "POST", credentials: "same-origin", headers: kopf,
      body: "theme=" + encodeURIComponent(wahl),
    }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      // erst NACH dem Speichern: der Editor holt sein Theme beim Neuladen vom Server
      document.dispatchEvent(new CustomEvent("relay:theme", { detail: { wahl: wahl } }));
    }).catch(function () {
      anwenden(vorher);   // nicht gespeichert -> nicht so tun, als ob
    });
  }, true);
}
