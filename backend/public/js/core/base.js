// Pfad-Praefix der Instanz (BASE_PATH): "" oder z.B. "/relay", wenn Relay
// hinter einem Reverse Proxy unter einem Unterpfad laeuft. Alle Module bauen
// ihre URLs damit. Quelle ist <meta name="relay-base"> (partials/head.ejs).
// Frueher kam es aus dem Logo-Link "a.brand" -- seit dem neuen Kopf heisst
// der "navbar-brand", BASE_URL war still leer, und ohne Unterpfad (lokal)
// faellt das nicht auf: auf dem Server liefen /theme, /circle/ und die
// Editor-Erkennung ins Leere. Der Logo-Link bleibt nur als Rueckfall.
function basis() {
  var m = document.querySelector('meta[name="relay-base"]');
  if (m) return m.getAttribute("content").replace(/\/+$/, "");
  var brand = document.querySelector("a.navbar-brand, a.brand");
  return brand
    ? new URL(brand.getAttribute("href"), location.href).pathname.replace(/\/+$/, "")
    : "";
}
export var BASE_URL = basis();

// Nachweis gegen faelschende Fremdseiten: steht als <meta> im Kopf (csrf.js).
// Jeder aendernde fetch-Aufruf schickt ihn mit -- ohne ihn antwortet der
// Server mit 403.
export function csrfToken() {
  var m = document.querySelector('meta[name="csrf-token"]');
  return m ? m.getAttribute("content") : "";
}

// Kopfzeilen fuer einen aendernden fetch-Aufruf, inkl. Nachweis.
export function schreibKopf(weitere) {
  return Object.assign({ "X-CSRF-Token": csrfToken() }, weitere || {});
}
