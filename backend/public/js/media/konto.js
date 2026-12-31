// Konto im "Nur Media"-Zugang: Schublade am rechten Rand und Konto-Dialog.
//
// Konto-Dialog im "Nur Media"-Zugang: derselbe wie in Relay
// (js/account/account-dialog.js), hier zusaetzlich per Fernbedienung —
// hoch/runter durch die Felder, Zurueck schliesst, danach steht die Auswahl
// wieder auf dem Konto-Knopf.
import { schliesseDlg } from "../core/dialogs.js";
import { initProfil } from "../core/seitenmenue.js";

var ZURUECK = ["Backspace", "BrowserBack", "GoBack"]; // Escape: core/dialogs.js

// Knopf und Schublade liegen hier nicht im selben .menu (siehe
// partials/media-konto.ejs), darum oeffnet sie dieses Modul selbst;
// geschlossen wird sie wie jedes Menue (closeMenus).
export function initKontoMenue() {
  var knopf = document.getElementById("mt-konto");
  var panel = document.getElementById("mt-konto-panel");
  if (!knopf || !panel) return;
  knopf.addEventListener("click", function (e) {
    e.stopPropagation();       // sonst schliesst der Klick auf die Seite sie gleich wieder
    panel.hidden = false;
    knopf.setAttribute("aria-expanded", "true");
  });
  panel.addEventListener("click", function (e) { e.stopPropagation(); });
  initProfil("mt-konto", "mt-konto-panel");
}

export function initKontoDialog() {
  var dlg = document.getElementById("dlg-account");
  var knopf = document.getElementById("mt-konto");
  if (!dlg || !knopf) return;

  // show() waehlt das ×; die Einstellungen beginnen beim Profilbild
  document.querySelector('#mt-konto-panel [data-dialog="dlg-account"]').addEventListener("click", function () {
    dlg.querySelector(".avatar-edit").focus();
  });
  dlg.addEventListener("close", function () { knopf.focus({ preventScroll: true }); });

  document.addEventListener("keydown", function (e) {
    if (!dlg.open || e.altKey || e.ctrlKey || e.metaKey) return;
    var feld = e.target.matches("input") ? e.target : null;
    if (ZURUECK.indexOf(e.key) !== -1) {
      if (feld && e.key === "Backspace" && (feld.value || e.repeat)) return; // loescht
      e.preventDefault();
      schliesseDlg(dlg);
      return;
    }
    var vor = e.key === "ArrowDown" || (!feld && e.key === "ArrowRight");
    if (!vor && e.key !== "ArrowUp" && (feld || e.key !== "ArrowLeft")) return;
    e.preventDefault();
    var alle = Array.prototype.filter.call(
      dlg.querySelectorAll("button, summary, input:not([type=hidden]):not([type=file])"),
      function (x) { return !x.disabled && x.checkVisibility(); });
    var i = alle.indexOf(document.activeElement);
    var ziel = i === -1 ? alle[0] : alle[i + (vor ? 1 : -1)];
    if (ziel) ziel.focus();
  });
}
