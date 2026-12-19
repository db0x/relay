// Ansichten: Dateien | Board | Chat | Dokument. Immer genau eine ist zu sehen,
// zwischen Kopfleiste und Fusszeile; umgeschaltet wird ueber die Knoepfe der
// Kopfleiste (data-ansicht="<id der Section>").
//
// Relay startet IMMER in den Dateien — welche Ansicht zuletzt offen war, wird
// bewusst nicht gemerkt.
//
// Module, die frueher ein Fenster bekamen (Editor, Chat, Nachrichten),
// bekommen ueber ansicht(id) dieselbe kleine Schnittstelle wie damals:
// restore() = zeigen, minimize() = zurueck in die Dateien, isMinimized() =
// gerade nicht zu sehen. So blieb ihr Code fast unveraendert.

var START = "page";
var aktiv = null;     // null bis initAnsichten(): der erste zeige() malt alles
var rollStand = {};   // Rollposition je Ansicht: der Rollbereich <main> ist geteilt

function flaeche() { return document.getElementById("ansichten"); }

/** Die Ansicht mit dieser id zeigen. */
export function zeige(id) {
  var el = document.getElementById(id);
  if (!el || !el.classList.contains("ansicht")) return;
  var main = flaeche();
  if (id === aktiv && !el.hidden) return;
  if (main && aktiv) rollStand[aktiv] = main.scrollTop;
  document.querySelectorAll("#ansichten > .ansicht").forEach(function (a) {
    a.hidden = a.id !== id;
  });
  document.querySelectorAll(".relay-nav [data-ansicht]").forEach(function (b) {
    var an = b.dataset.ansicht === id;
    b.classList.toggle("active", an);
    if (an) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  aktiv = id;
  document.body.dataset.ansicht = id;
  if (main) main.scrollTop = rollStand[id] || 0;
  document.dispatchEvent(new CustomEvent("relay:ansicht", { detail: { id: id } }));
}

export function aktiveAnsicht() { return aktiv || START; }

/** Fensterartige Schnittstelle fuer eine Ansicht (siehe Kopf der Datei). */
export function ansicht(id) {
  return {
    restore: function () { zeige(id); },
    minimize: function () { if (aktiv === id) zeige(START); },
    isMinimized: function () { return aktiveAnsicht() !== id; },
    toggle: function () { if (aktiv === id) zeige(START); else zeige(id); },
  };
}

export function initAnsichten() {
  document.querySelectorAll("[data-ansicht]").forEach(function (b) {
    b.addEventListener("click", function () { zeige(b.dataset.ansicht); });
  });
  // Tastenkuerzel Alt+1..4 in der Reihenfolge der Kopfleiste
  document.addEventListener("keydown", function (e) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    var n = Number(e.key);
    if (!(n >= 1 && n <= 9)) return;
    var knoepfe = Array.prototype.filter.call(
      document.querySelectorAll(".relay-nav [data-ansicht]"), function (b) { return !b.hidden; });
    if (!knoepfe[n - 1]) return;
    e.preventDefault();
    zeige(knoepfe[n - 1].dataset.ansicht);
  });
  zeige(START);
}
