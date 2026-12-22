// Web-App im Vollbild (webapp.js: display "fullscreen"): den leeren Streifen
// am oberen Rand vertreiben.
//
// Chrome auf Android (gesehen mit Android 16) blendet beim Start die
// Statusleiste aus, haelt ihren Platz aber frei: oben bleibt ein leerer
// Streifen von 24px, je nach Geraet schwarz oder weiss. Er verschwindet erst,
// wenn sich am Fenster etwas aendert (Tastatur, App-Wechsel). Mit einer
// Kamera-Aussparung hat er nichts zu tun. viewport-fit kurz umzuschalten
// laesst Chrome das Fenster neu vermessen — mehr passiert hier nicht.
//
// Klassisches Skript, eingebunden in partials/favicon.ejs: die Anmeldeseiten
// laden keine Module der Anwendung.
(function () {
  var fuell = "viewport-fit=cover";
  var vp = document.querySelector('meta[name="viewport"]');
  if (window !== window.top || !vp || vp.content.indexOf(fuell) < 0) return;
  if (!matchMedia("(display-mode: fullscreen)").matches) return;

  // Ein paar Versuche: beim Kaltstart ist das Fenster nicht sofort fertig
  var rest = 5;
  function pruefen() {
    if (innerHeight + 1 >= screen.height || rest-- <= 0) return;
    vp.content = vp.content.replace(fuell, "viewport-fit=auto");
    setTimeout(function () {
      vp.content = vp.content.replace("viewport-fit=auto", fuell);
      setTimeout(pruefen, 700);
    }, 150);
  }
  setTimeout(pruefen, 300);
})();
