// Gemeinsame Umgebung von Setup, Teardown und Playwright-Konfiguration.
//
// RELAY_TEST_BASE_URL: gegen eine bereits laufende Instanz testen (Debugging) --
//   dann startet die Suite selbst keinen Container.
// RELAY_TEST_PORT:     Host-Port des Wegwerf-Containers (Default 5998; bewusst
//   neben 5001 der Dev-Instanz, damit beide parallel laufen koennen).
// RELAY_TEST_CHROMIUM: Pfad zu einem vorhandenen Chromium. Ohne diese Variable
//   nimmt Playwright seinen eigenen Browser (so laeuft es in der CI).
const PORT = process.env.RELAY_TEST_PORT || "5998";
const EXTERNAL = !!process.env.RELAY_TEST_BASE_URL;

module.exports = {
  CONTAINER: "relay-e2e",
  IMAGE: "relay-e2e",
  // Der Messenger circle laeuft neben dem Backend, wie in docker-compose.yml:
  // eigenes Netz, Relay erreicht ihn als "circle", er Relay als "backend".
  CIRCLE_CONTAINER: "relay-e2e-circle",
  CIRCLE_IMAGE: "relay-e2e-circle",
  NETWORK: "relay-e2e",
  // Zweites Backend mit BASE_PATH (unterpfad.spec.js startet und stoppt es
  // selbst; Setup/Teardown raeumen nur Reste eines abgebrochenen Laufs weg).
  BASEPATH_CONTAINER: "relay-e2e-unterpfad",
  BASEPATH_PORT: process.env.RELAY_TEST_BASEPATH_PORT || "5996",
  CIRCLE_SECRET: "e2e-circle-secret-e2e-circle-secret",
  PORT,
  EXTERNAL,
  BASE_URL: process.env.RELAY_TEST_BASE_URL || `http://localhost:${PORT}`,
  CHROMIUM: process.env.RELAY_TEST_CHROMIUM || undefined,
};
