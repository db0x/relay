// Ansichten: Dateien | Board | Chat | Dokument. Immer genau eine ist zu sehen,
// zwischen Kopfleiste und Fusszeile; umgeschaltet wird ueber die Knoepfe der
// Kopfleiste (data-ansicht="<id der Section>").
//
// Welche Ansicht offen ist, merkt sich der Tab (sessionStorage): F5 und die
// Weiterleitung nach einem Formular-POST (Notiz im Board speichern ...)
// fuehren dorthin zurueck. Ein neuer Tab oder eine neue Anmeldung startet in
// den Dateien. Wiederhergestellt wird nur, was die Kopfleiste beim Laden
// auch anbietet — die Ansicht "Dokument" z. B. nicht, ihr fehlt nach dem
// Neuladen das Dokument.

var START = "page";
var MERK = "relay.ansicht";
var aktiv = null;     // null bis initAnsichten(): der erste zeige() malt alles
var vorher = null;    // Ansicht davor — dorthin fuehrt minimize() zurueck
var rollStand = {};   // Rollposition je Ansicht: der Rollbereich <main> ist geteilt

function flaeche() { return document.getElementById("ansichten"); }

/** Die Ansicht mit dieser id zeigen. */
export function zeige(id) {
  var el = document.getElementById(id);
  if (!el || !el.classList.contains("ansicht")) return;
  var main = flaeche();
  if (id === aktiv && !el.hidden) return;
  if (main && aktiv) rollStand[aktiv] = main.scrollTop;
  if (aktiv && aktiv !== id) vorher = aktiv;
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
  try { sessionStorage.setItem(MERK, id); } catch (e) { /* privat/gesperrt */ }
  if (main) main.scrollTop = rollStand[id] || 0;
  document.dispatchEvent(new CustomEvent("relay:ansicht", { detail: { id: id } }));
}

export function aktiveAnsicht() { return aktiv || START; }

/** Fensterartige Schnittstelle fuer eine Ansicht (siehe Kopf der Datei). */
export function ansicht(id) {
  return {
    restore: function () { zeige(id); },
    // zurueck, woher man kam (Dokument aus dem Board geoeffnet -> Board),
    // sofern die Kopfleiste diese Ansicht noch anbietet; sonst Dateien
    minimize: function () {
      if (aktiv !== id) return;
      zeige(vorher && vorher !== id && angeboten(vorher) ? vorher : START);
    },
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
  zeige(gemerkteAnsicht() || START);
  // Vorab-Marke aus head.ejs: jetzt steht die richtige Ansicht, die Flaeche
  // darf sichtbar werden
  delete document.documentElement.dataset.ansichtVorab;
}

function gemerkteAnsicht() {
  var id;
  try { id = sessionStorage.getItem(MERK); } catch (e) { return null; }
  return id && angeboten(id) ? id : null;
}

// Hat die Kopfleiste fuer diese Ansicht gerade einen sichtbaren Knopf?
function angeboten(id) {
  var knopf = document.querySelector('.relay-nav [data-ansicht="' + CSS.escape(id) + '"]');
  var el = document.getElementById(id);
  return !!(knopf && !knopf.hidden && el && el.classList.contains("ansicht"));
}
