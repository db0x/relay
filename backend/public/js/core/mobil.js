// Schmaler Schirm — die EINE Stelle, an der Relays Javascript das entscheidet.
//
// Der Umbruchpunkt ist Bootstraps "md" (768px): darunter gilt die
// Telefon-Ansicht, genau wie bei den Bootstrap-Klassen d-md-*, die das CSS
// benutzt. Wer ihn verschiebt, verschiebt beide.
//
// Warum die BREITE und nicht der Zeigertyp: ein schmal gezogenes Fenster am
// Rechner soll dasselbe bekommen, und (pointer:coarse) trifft Touch-Notebooks
// mit, die reichlich Platz haben.
export var MOBIL_Q = "(max-width: 767.98px)";

var mq = window.matchMedia(MOBIL_Q);

export function istMobil() { return mq.matches; }

// Ruft fn NUR beim Wechsel schmal <-> breit auf, nicht bei jedem Pixel einer
// Groessenaenderung. Auf dem Telefon feuert ein `resize` auch, wenn die
// Bildschirmtastatur auffaehrt — das ist kein Wechsel der Betriebsart.
export function beiMobilWechsel(fn) {
  mq.addEventListener("change", fn);
}

// Welche Fassung von Euro-Office? Breiter gefasst als istMobil(): auch ein
// Telefon im QUERFORMAT bekommt die Touch-Fassung. Lange 21:9-Displays
// (Sony Xperia & Co.) sind quer 900+ CSS-Pixel breit und lagen damit ueber
// der 768er-Grenze — die Desktop-Fassung ist dort mit dem Finger nicht zu
// bedienen. Erkennungsmerkmal: Touch als Hauptzeiger UND niedrige Hoehe.
// Touch-Notebooks und Tablets sind hoeher (ab ~700px) und bleiben bei der
// Desktop-Fassung; die Relay-Oberflaeche selbst behaelt ihre 768er-Grenze.
var mqEditor = window.matchMedia(MOBIL_Q + ", (pointer: coarse) and (max-height: 599.98px)");

export function editorMobil() { return mqEditor.matches; }

export function beiEditorMobilWechsel(fn) {
  mqEditor.addEventListener("change", fn);
}
