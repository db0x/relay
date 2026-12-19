// Die GANZE Zeile der Dateiliste (und die ganze Ordner-Kachel) oeffnet den
// Eintrag — nicht nur der Name. Ein Klick irgendwo in die Zeile wird an deren
// .fname weitergereicht; damit greift derselbe Weg wie beim Klick auf den
// Namen selbst (Editor-Ansicht, Notiz-, Bild-, Video-Dialog, Ordnerwechsel
// per AJAX), ohne dass dieses Modul die Arten kennen muss.
//
// DELEGIERT am Dokument: die Liste wird beim Ordnerwechsel ausgetauscht
// (js/folder-nav.js), ein Handler am Dokument ueberlebt das.
//
// Ausgenommen ist alles, was selbst bedienbar ist: Links, Knoepfe,
// Formulare, das Zeilenmenue, die Freigabe-Abzeichen (Tooltip per Fokus) —
// und ein Klick, der eigentlich eine Textauswahl beendet.
var EIGENE_ZIELE = "a, button, input, select, textarea, label, form, .row-menu, .share-badge";

export function initZeilenklick() {
  document.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0) return;
    var zeile = e.target.closest("#page .files tbody tr, #page .ordner-kachel");
    if (!zeile || e.target.closest(EIGENE_ZIELE)) return;
    var sel = window.getSelection && window.getSelection();
    if (sel && String(sel).length) return;
    var ziel = zeile.querySelector(".fname");
    if (!ziel) return;
    // Modifikatortasten mitgeben: Strg/Cmd-Klick auf die Zeile soll wie
    // Strg/Cmd-Klick auf den Namen in einem neuen Tab oeffnen.
    ziel.dispatchEvent(new MouseEvent("click", {
      bubbles: true, cancelable: true, view: window,
      ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey,
    }));
  });
}
