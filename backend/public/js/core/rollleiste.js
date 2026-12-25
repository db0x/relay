// Schmale Bildlaufleiste statt der des Systems (OverlayScrollbars): liegt ueber
// dem Inhalt, blendet sich ohne Bewegung aus und haelt oben und unten Abstand.
// Aussehen in index.css (.os-theme-relay, .os-theme-media).
//
// Ohne Bibliothek bleibt die native Leiste — funktioniert trotzdem.
export function rollleiste(ziel, thema) {
  var g = window.OverlayScrollbarsGlobal;
  if (!g || !ziel) return null;
  return g.OverlayScrollbars(ziel, {
    overflow: { x: "hidden" },
    // Relay blendet ueber [hidden] ein und aus — das beobachtet sie sonst nicht
    update: { attributes: ["hidden"] },
    scrollbars: { theme: thema, autoHide: "move", autoHideDelay: 900, clickScroll: true },
  });
}

// Der Mittelteil, in dem Dateien und Board rollen. <main> bleibt selbst der
// Rollbereich (elements.viewport): ansichten.js, folder-nav.js und die
// Dateiliste lesen und setzen weiter main.scrollTop. Die Leiste haengt in der
// Huelle darum, sonst rollte sie mit.
export function initRollleiste() {
  var g = window.OverlayScrollbarsGlobal;
  var main = document.getElementById("ansichten");
  if (!g || !main) return;
  rollleiste({ target: main, elements: { viewport: main }, scrollbars: { slot: main.parentElement } },
    "os-theme-relay");
}
