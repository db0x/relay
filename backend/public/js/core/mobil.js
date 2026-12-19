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
