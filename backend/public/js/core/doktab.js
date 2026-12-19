// Dokumente in einem neuen Tab oeffnen — Schalter im Konto-Dialog.
//
// Die Wahl haengt am KONTO (POST /doc-tab, Spalte users.doc_tab) und steht
// beim Seitenaufbau als data-doc-tab am <html> (partials/head.ejs). Gilt fuer
// alles, was Euro-Office oeffnet; WO ein Dokument aufgeht, entscheidet weiter
// allein js/files/editor-view.js (oeffneDokument) und fragt dafuer hier nach.
// Vorgabe: aus — dann bleibt es bei der eingebetteten Ansicht "Dokument".
import { BASE_URL, schreibKopf } from "./base.js";

export function inNeuemTab() {
  return document.documentElement.dataset.docTab === "1";
}

function setze(an) {
  document.documentElement.dataset.docTab = an ? "1" : "0";
  var s = document.getElementById("acc-doc-tab");
  if (s) s.checked = an;
}

export function initDokTab() {
  var schalter = document.getElementById("acc-doc-tab");
  if (!schalter) return;
  schalter.addEventListener("change", function () {
    var an = schalter.checked, vorher = !an;
    setze(an);
    var kopf = schreibKopf();
    kopf["Content-Type"] = "application/x-www-form-urlencoded";
    fetch(BASE_URL + "/doc-tab", {
      method: "POST", credentials: "same-origin", headers: kopf,
      body: "an=" + (an ? "1" : "0"),
    }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
    }).catch(function () {
      setze(vorher);   // nicht gespeichert -> nicht so tun, als ob
    });
  });
}
