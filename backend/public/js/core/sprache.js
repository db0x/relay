// Sprache umschalten (Profilmenue -> Sprache).
//
// Gespeichert am KONTO (POST /lang, i18n.js) — die Seite ist serverseitig
// gerendert, darum danach einmal neu laden. Ein offener Editor geht dabei
// mit; Euro-Office speichert beim Verlassen ohnehin (forcesave).
import { BASE_URL, schreibKopf } from "./base.js";
import { LANG } from "./i18n.js";

export function initSprache() {
  // capture: Menue-Panels (core/dialogs.js) stoppen Klicks in der Bubble-Phase
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-sprach-wahl]");
    if (!b) return;
    var wahl = b.dataset.sprachWahl;
    if (wahl === LANG) return;
    var kopf = schreibKopf();
    kopf["Content-Type"] = "application/x-www-form-urlencoded";
    fetch(BASE_URL + "/lang", {
      method: "POST", credentials: "same-origin", headers: kopf,
      body: "lang=" + encodeURIComponent(wahl),
    }).then(function (r) {
      if (r.ok) location.reload();
    });
  }, true);
}
