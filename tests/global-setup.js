// Startet einen Wegwerf-Backend-Container fuer die Testsuite.
//
// Bewusst OHNE Volumes: die SQLite liegt nur im Container-Dateisystem, jeder
// Lauf startet also mit leerer Datenbank -- und users.js legt dann den
// Bootstrap-Admin an, ueber den die Tests ihre eigenen Nutzer erzeugen. Sein
// Passwort kommt hier per ADMIN_PASSWORD (sonst waere es zufaellig, siehe
// unten). Nach dem Lauf ist alles wieder weg (global-teardown.js).
//
// Getestet wird exakt das Image, das auch deployt wird (backend/Dockerfile);
// der DocumentServer wird NICHT gebraucht, weil die Suite nur die von uns
// gebauten Bereiche abdeckt (Anmelden, Nutzerverwaltung, Freigaben).
const { execFileSync } = require("child_process");
const path = require("path");

const {
  CONTAINER, IMAGE, PORT, BASE_URL, EXTERNAL,
  CIRCLE_CONTAINER, CIRCLE_IMAGE, NETWORK, CIRCLE_SECRET, BASEPATH_CONTAINER,
} = require("./test-env");

const REPO_ROOT = path.join(__dirname, "..");

function docker(args, opts = {}) {
  return execFileSync("docker", args, { stdio: "pipe", encoding: "utf8", ...opts });
}

// Wartet, bis die Login-Seite antwortet. Der erste Start dauert etwas laenger,
// weil app.js die Datenbank anlegt und den Bootstrap-Admin schreibt (bcrypt).
async function waitForApp(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/login`);
      if (res.ok) return;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Backend unter ${BASE_URL} nicht erreichbar: ${lastErr}`);
}

module.exports = async () => {
  if (EXTERNAL) {
    // RELAY_TEST_BASE_URL gesetzt -> gegen eine bereits laufende Instanz testen
    // (z.B. zum Debuggen). Dann kuemmert sich die Suite nicht um Docker.
    console.log(`[e2e] nutze laufende Instanz unter ${BASE_URL}`);
    await waitForApp();
    return;
  }

  console.log("[e2e] baue Backend-Image …");
  docker(["build", "-t", IMAGE, path.join(REPO_ROOT, "backend")], { stdio: "inherit" });
  console.log("[e2e] baue circle-Image …");
  docker(["build", "-t", CIRCLE_IMAGE, path.join(REPO_ROOT, "circle")], { stdio: "inherit" });

  // Reste eines abgebrochenen Laufs wegraeumen (rm -f meckert nicht, wenn nichts da ist)
  try { docker(["rm", "-f", "-v", CONTAINER, CIRCLE_CONTAINER, BASEPATH_CONTAINER]); } catch (e) { /* war nicht da */ }
  try { docker(["network", "rm", NETWORK]); } catch (e) { /* war nicht da */ }
  docker(["network", "create", NETWORK]);

  console.log(`[e2e] starte Container ${CONTAINER} auf Port ${PORT} …`);
  docker([
    "run", "-d", "--name", CONTAINER,
    "-p", `${PORT}:5000`,
    "--network", NETWORK, "--network-alias", "backend",
    // Messenger an (backend/circle.js); ohne das gaebe es kein Chat-Fenster
    "-e", `CIRCLE_SECRET=${CIRCLE_SECRET}`,
    // Dummy-Secrets: die Suite testet weder JWT-Signaturen noch signierte
    // Datei-Links -- beides gehoert zur Euro-Office-Anbindung.
    "-e", "SERVER_HOST=localhost",
    "-e", "JWT_SECRET=e2e-dummy-secret-e2e-dummy-secret",
    "-e", "FILE_SECRET=e2e-dummy-secret-e2e-dummy-secret",
    "-e", "SESSION_SECRET=e2e-dummy-secret-e2e-dummy-secret",
    "-e", `HOST_INTERNAL=${BASE_URL}`,
    "-e", "DS_INTERNAL=http://documentserver",
    // Der Bootstrap-Admin bekommt sonst ein ZUFALLSPASSWORT (steht im Log) und
    // muss es beim ersten Anmelden aendern -- richtig so fuer echte
    // Installationen, aber die Suite braucht einen festen Zugang.
    "-e", "ADMIN_PASSWORD=admin",
    // Wie in einer echten Installation hinter nginx: nur damit gelten
    // X-Forwarded-Proto (Secure-Marke am Cookie) und X-Forwarded-For
    // (Absender-Adresse fuer die Anmeldebremse) -- security.spec.js prueft beides.
    "-e", "TRUST_PROXY=1",
    // Admin-Zugaenge nur aus dem Heimnetz -- die Suite schickt dazu global
    // X-Relay-Zone: lan (playwright.config.js), einzelne Tests ueberschreiben
    // das gezielt mit "wan".
    "-e", "ADMIN_LAN_ONLY=1",
    // Kleine Obergrenze fuer Uploads. folder-actions.spec.js prueft, dass zu
    // grosse Dateien aussortiert werden, und muss dafuer eine Datei ueber der
    // Grenze bauen. Mit der Vorgabe (128 MB) waere das ein 129-MB-Puffer --
    // den nimmt Playwright gar nicht erst an ("Cannot set buffer larger than
    // 50Mb"). Der Test liest die Grenze aus dem Formular, hier steht sie.
    "-e", "MAX_UPLOAD_MB=2",
    IMAGE,
  ]);

  try {
    await waitForApp();
  } catch (e) {
    // Ohne Container-Log ist ein Startfehler in CI kaum zu deuten
    let log = "";
    try { log = docker(["logs", CONTAINER]); } catch (_) { /* egal */ }
    throw new Error(`${e.message}\n--- docker logs ${CONTAINER} ---\n${log}`);
  }
  console.log(`[e2e] Backend bereit unter ${BASE_URL}`);

  // circle erst jetzt: beim Start holt er sich die Nutzerliste von Relays
  // interner Schnittstelle (:5002) — die muss dann schon antworten.
  // Ohne Volume: /data ist ein anonymes Volume, das rm -v wieder mitnimmt.
  console.log(`[e2e] starte circle (${CIRCLE_CONTAINER}) …`);
  docker([
    "run", "-d", "--name", CIRCLE_CONTAINER,
    "--network", NETWORK, "--network-alias", "circle",
    "-e", `CIRCLE_SECRET=${CIRCLE_SECRET}`,
    "-e", "CIRCLE_RELAY_URL=http://backend:5002",
    CIRCLE_IMAGE,
  ]);
  try {
    await waitForCircle();
  } catch (e) {
    let log = "";
    try { log = docker(["logs", CIRCLE_CONTAINER]); } catch (_) { /* egal */ }
    throw new Error(`${e.message}\n--- docker logs ${CIRCLE_CONTAINER} ---\n${log}`);
  }
  console.log("[e2e] circle bereit");
};

// Bereit ist circle, wenn es seinen Start meldet ("running on :8090"). Nicht
// ueber eine Datei hinter /circle/ geprueft: circle hat bald keine eigene
// Oberflaeche mehr, und ohne Anmeldung reicht Relay sonst nichts durch.
async function waitForCircle(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let log = "";
    try { log = docker(["logs", CIRCLE_CONTAINER]); } catch (_) { /* startet noch */ }
    if (/running on :\d+/.test(log)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`circle meldet sich nicht (${CIRCLE_CONTAINER})`);
}
