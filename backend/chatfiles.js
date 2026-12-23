// Dateien aus dem Chat (circle) — Ende-zu-Ende verschluesselt.
//
// Sie liegen in den Nutzerordnern, neben den uebrigen Dateien und damit auch
// im Backup: documents/<nutzer>/.chat/<id>.enc. Jeder, der die Nachricht lesen
// kann, hat eine — als harter Link, also nur EINMAL auf der Platte. Relay
// kennt weder Name noch Art noch Schluessel: die stehen in der Nachricht, und
// die oeffnet nur der Browser (js/chat/dateien.js) oder die App.
//
// Der Punkt im Ordnernamen ist Absicht: secureFilename laesst keinen
// fuehrenden Punkt zu, also weist jede Route, die einen Pfad annimmt
// (Teilen, Verschieben, Loeschen, Herunterladen, Datei-API, ...), diese
// Dateien von selbst ab. Es gibt sie nur ueber routes/chatfiles.js.
//
// Ein Leben wie eine Textnachricht: circle sagt, wer eine Datei bekommt
// (zustellen) und wann sie geht (entfernen) — Nachricht geloescht, abgelaufen,
// Gruppe verlassen, Konto weg. Siehe circle/server/files.js.
const fs = require("fs");
const path = require("path");

const { DOCS } = require("./config");
const { CHAT_DIR, secureName } = require("./storage");

const ID_RE = /^[a-f0-9]{32}$/;
// So lange wartet eine hochgeladene Datei auf ihre Nachricht
const WARTE_MS = 24 * 3600 * 1000;

const gueltig = (id) => typeof id === "string" && ID_RE.test(id);
// NICHT dirFor: das legte fuer ein geloeschtes Konto den Ordner wieder an
const ordner = (user) => path.join(DOCS, secureName(user), CHAT_DIR);
const pfad = (user, id) => path.join(ordner(user), `${id}.enc`);     // zugestellt
const wartend = (user, id) => path.join(ordner(user), `${id}.part`); // hochgeladen, noch ohne Nachricht

function weg(p) {
  try { fs.unlinkSync(p); return true; } catch (e) {
    if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
    return false;
  }
}

// Kann das Dateisystem keine harten Links (manche Netzlaufwerke), wird kopiert.
// Beide Wege scheitern, wenn es das Ziel schon gibt — eine fremde Datei
// gleicher Kennung laesst sich so nicht ueberschreiben.
function verteilen(von, nach) {
  fs.mkdirSync(path.dirname(nach), { recursive: true });
  try { fs.linkSync(von, nach); } catch (e) {
    if (e.code === "EEXIST" || e.code === "ENOENT") throw e;
    fs.copyFileSync(von, nach, fs.constants.COPYFILE_EXCL);
  }
}

// `from` hat die Datei hochgeladen, `to` (samt ihm selbst) bekommt sie.
// false: es gibt keine solche hochgeladene Datei.
function zustellen(id, from, to) {
  if (!gueltig(id) || !Array.isArray(to)) return false;
  const quelle = wartend(from, id);
  if (!fs.existsSync(quelle)) return false;
  const da = [];
  try {
    for (const user of new Set([from, ...to])) {
      const ziel = pfad(user, id);
      verteilen(quelle, ziel);
      da.push(ziel);
    }
  } catch (e) {
    da.forEach(weg);
    console.error("Chat-Datei nicht zugestellt:", e.message);
    return false;
  }
  weg(quelle);
  return true;
}

function nutzerOrdner() {
  return fs.readdirSync(DOCS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

// [{id}] = ueberall, [{id, user}] = nur dessen Kopie
function entfernen(items) {
  const alle = nutzerOrdner();
  for (const { id, user } of items) {
    if (!gueltig(id)) continue;
    for (const u of user ? [String(user)] : alle) weg(pfad(u, id));
  }
}

// Was in jemandes Chat-Ordner liegt: { anzahl, bytes }
function stand(user) {
  let anzahl = 0, bytes = 0, namen = [];
  try { namen = fs.readdirSync(ordner(user)); } catch (e) { /* noch nichts */ }
  for (const n of namen) {
    try { bytes += fs.statSync(path.join(ordner(user), n)).size; } catch (e) { continue; }
    if (n.endsWith(".enc")) anzahl++;
  }
  return { anzahl, bytes };
}

// Hochgeladenes, dessen Nachricht nie kam (Tab zu, Netz weg)
function aufraeumen() {
  for (const u of nutzerOrdner()) {
    let namen;
    try { namen = fs.readdirSync(ordner(u)); } catch (e) { continue; }
    for (const n of namen) {
      if (n.endsWith(".enc")) continue;
      const p = path.join(ordner(u), n);
      try { if (Date.now() - fs.statSync(p).mtimeMs > WARTE_MS) weg(p); } catch (e) { /* schon weg */ }
    }
  }
}

function starteWaechter() {
  const lauf = () => { try { aufraeumen(); } catch (e) { console.error("Chat-Dateien:", e.message); } };
  lauf();
  setInterval(lauf, 3600 * 1000).unref();
}

module.exports = { gueltig, ordner, pfad, wartend, zustellen, entfernen, stand, starteWaechter };
