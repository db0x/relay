// Relay als Web-App: das Manifest, mit dem ein Browser Relay auf dem
// Startbildschirm installieren kann (eigenes Icon, ohne Adressleiste).
//
// Erzeugt statt als Datei abgelegt: Name (INSTANCE_NAME) und Pfad (BASE_PATH)
// sind je Installation verschieden. Ohne Anmeldung abrufbar — Browser holen
// das Manifest ohne Cookies; es steht nichts darin, was nicht auch die
// Anmeldeseite zeigt. Installieren laesst sich Relay nur ueber HTTPS.
//
// Die Icons stammen aus public/img/relay.svg (rsvg-convert + ImageMagick):
// "any" durchsichtig und fast formatfuellend; "maskable" auf Weiss und klein
// genug, dass jede Form des Launchers (Kreis, Squircle) das Logo ganz laesst.
const { APP_NAME, BASE } = require("./config");

const icon = (datei, groesse, purpose) => ({
  src: `${BASE}/static/img/app/${datei}`, sizes: `${groesse}x${groesse}`, type: "image/png", purpose,
});

function manifest(req, res) {
  res.setHeader("Cache-Control", "no-cache");
  res.type("application/manifest+json").send(JSON.stringify({
    id: `${BASE}/`,
    start_url: `${BASE}/`,
    scope: `${BASE}/`,
    name: APP_NAME,
    short_name: APP_NAME,
    // Ohne Status- und Navigationsleiste (ein Wisch vom Rand holt sie kurz
    // zurueck; js/vollbild.js raeumt einen Rest davon weg). Browser, die das nicht koennen, nehmen von selbst "standalone".
    display: "fullscreen",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      icon("relay-192.png", 192, "any"),
      icon("relay-512.png", 512, "any"),
      icon("relay-maskable-512.png", 512, "maskable"),
    ],
  }));
}

module.exports = { manifest };
