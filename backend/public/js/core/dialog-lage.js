// Grosse Editor-Dialoge verschieben (am Kopf) und skalieren (Griffecke unten
// rechts), Groesse merken. Benutzt vom Notiz- und vom Text-Editor
// (js/notes/note-dialog.js, js/files/text-editor.js) — beide tragen dieselbe
// Klasse .dialog-note und verhalten sich gleich.
import { istMobil } from "./mobil.js";

// opt: {
//   griff       die Griffecke (.note-resize)
//   key()       localStorage-Schluessel der Groesse (darf je Modus wechseln)
//   vorZiehen() optional, bevor der Dialog festgesteckt wird
//   beiGroesse() optional, nach jeder Groessenaenderung (CodeMirror messen)
// }
// Rueckgabe: { setze } — gemerkte Groesse anwenden, Lage wieder zentrieren.
export function bindDialogLage(dlg, opt) {
  function setze() {
    // evtl. beim Resizen eingefrorene Position aufheben -> wieder zentriert
    dlg.style.left = dlg.style.top = dlg.style.margin = "";
    // Gemerkte Groesse anwenden, aber nie groesser als das Fenster. Ohne
    // gemerkte Groesse gilt die CSS-Vorgabe.
    // Auf dem Telefon fuellt der Dialog den Schirm (Abschnitt MOBIL in
    // index.css). Die am Rechner gezogene Groesse darf hier nicht angewendet
    // werden — sie stuende als Inline-Mass vor der CSS-Regel und machte aus
    // dem formatfuellenden Dialog wieder ein 900px breites Fenster, von dem
    // man ein Drittel saehe. Gemerkt bleibt sie; am Rechner gilt sie weiter.
    var s = istMobil() ? [] : (localStorage.getItem(opt.key()) || "").split("x");
    if (s.length === 2 && +s[0] && +s[1]) {
      dlg.style.width = Math.min(+s[0], window.innerWidth - 24) + "px";
      dlg.style.height = Math.min(+s[1], window.innerHeight - 24) + "px";
    } else {
      dlg.style.width = dlg.style.height = "";
    }
  }

  // Beides wandelt die zentrierte Lage (inset:0 + margin:auto) zuerst in feste
  // left/top-Koordinaten um — beim Skalieren wuerde der Dialog sonst
  // symmetrisch wachsen und der Griff der Maus davonlaufen. Kein Sprung:
  // left/top = aktuelle Position; setze() zentriert wieder.
  function feststecken() {
    if (opt.vorZiehen) opt.vorZiehen();
    var r = dlg.getBoundingClientRect();
    dlg.style.left = r.left + "px";
    dlg.style.top = r.top + "px";
    dlg.style.margin = "0";
    return r;
  }

  function ziehen(handle, onMove) {
    handle.addEventListener("pointerdown", function (e) {
      // Auf dem Telefon ist der Dialog formatfuellend, und formatfuellend
      // heisst weder verschiebbar noch skalierbar. Wichtiger als die fehlende
      // Wirkung ist das preventDefault am Ende — ohne diesen Ausstieg wuerde
      // jeder Wisch ueber die Kopfzeile abgefangen statt zu rollen.
      if (istMobil()) return;
      if (e.button !== 0) return;
      // Klicks auf Bedienelemente im Kopf (×) nicht kapern
      if (e.target.closest("button,a,input")) return;
      var r = feststecken();
      var sx = e.clientX, sy = e.clientY;
      function move(ev) { onMove(r, ev.clientX - sx, ev.clientY - sy); }
      function stop() {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", stop);
        handle.removeEventListener("pointercancel", stop);
      }
      handle.setPointerCapture(e.pointerId);
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", stop);
      handle.addEventListener("pointercancel", stop);
      e.preventDefault(); // sonst wuerde der Titeltext beim Ziehen markiert
    });
  }

  ziehen(dlg.querySelector(".dialog-head"), function (r, dx, dy) {
    // Kopfzeile bleibt immer erreichbar: nie ganz aus dem Fenster schieben
    dlg.style.left = Math.max(80 - r.width,
      Math.min(r.left + dx, window.innerWidth - 80)) + "px";
    dlg.style.top = Math.max(8,
      Math.min(r.top + dy, window.innerHeight - 48)) + "px";
  });
  if (opt.griff) ziehen(opt.griff, function (r, dx, dy) {
    // Untergrenzen zieht das CSS ein (min-width/min-height)
    dlg.style.width = (r.width + dx) + "px";
    dlg.style.height = (r.height + dy) + "px";
  });

  // Bei jeder Groessenaenderung: Editor neu vermessen lassen und die vom
  // Nutzer gewaehlte Groesse merken (Inline-width steht nur nach dem Ziehen
  // bzw. aus dem gemerkten Wert — CSS-Groessen nicht speichern)
  if (window.ResizeObserver) {
    new ResizeObserver(function () {
      if (!dlg.open) return;
      if (opt.beiGroesse) opt.beiGroesse();
      // offsetWidth/-Height, NICHT getBoundingClientRect: der Dialog faehrt mit
      // transform:scale(.97) auf (siehe .dialog im CSS), und das Rechteck
      // enthaelt diese Skalierung. Waehrend der Oeffnen-Animation gemessen,
      // wanderten so bei JEDEM Oeffnen 3% Groesse in den Speicher — der Dialog
      // schrumpfte mit der Zeit. Die Layout-Masse kennen kein transform.
      // Im Mobilmodus steht kein Inline-Mass mehr (siehe oben) — die Bedingung
      // traegt also schon. Die zweite Haelfte ist das Netz darunter, fuer den
      // Moment des Umschaltens zwischen breit und schmal.
      if (dlg.style.width && !istMobil()) {
        localStorage.setItem(opt.key(), dlg.offsetWidth + "x" + dlg.offsetHeight);
      }
    }).observe(dlg);
  }

  return { setze: setze };
}
