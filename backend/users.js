// Nutzerdatenbank. Passwoerter gehasht (bcrypt).
//
// bcrypt laeuft hier durchgaengig ASYNCHRON. Das ist keine Stilfrage: mit
// Kostenfaktor 12 braucht ein Durchlauf ~250ms, und die synchrone Variante
// belegt dabei den einzigen Node-Thread. Gemessen legten 60 gleichzeitige
// Anmeldeversuche Relay ueber 16 Sekunden lang fuer ALLE lahm — ein
// Denial-of-Service, der kein einziges Passwort erraten muss.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { db, neuesHandle } = require("./db");

const COST = 12;

// Jede Aenderung, die der Messenger sehen muss (Name, E-Mail, Sperre, Loeschen,
// Passwort-Reset), meldet sich bei circle. Lazy, damit kein Ladezyklus entsteht
// (circle.js braucht users.js fuer das Verzeichnis).
function gemeldet() { require("./circle").verzeichnisGeaendert(); }

// mustChange: der Nutzer kommt nur bis zur Passwort-Seite, bis er ein eigenes
// Passwort gesetzt hat (routes/auth.js). Gedacht fuer den Bootstrap-Admin.
async function addUser(username, displayName, password, isAdmin = false, mustChange = false) {
  const hash = await bcrypt.hash(password, COST);
  db().prepare(
    "INSERT INTO users (username, display_name, pw_hash, is_admin, must_change, handle) VALUES (?,?,?,?,?,?)"
  ).run(username, displayName, hash, isAdmin ? 1 : 0, mustChange ? 1 : 0, neuesHandle());
  gemeldet();
}

// Admin-Rechte geben oder entziehen. Gesperrte Nutzer koennen keine Admins
// werden (erst entsperren) — gilt auch fuer die CLI.
function setAdmin(username, isAdmin) {
  const row = get(username);
  if (!row) throw new Error(`Unbekannter Nutzer: ${username}`);
  if (isAdmin && row.locked)
    throw new Error(`'${username}' ist gesperrt — erst entsperren, dann Admin machen.`);
  if (isAdmin && row.media_only)
    throw new Error(`'${username}' ist ein Zugang „Nur Media“ — erst das ausschalten, dann Admin machen.`);
  db().prepare("UPDATE users SET is_admin=? WHERE username=?")
    .run(isAdmin ? 1 : 0, username);
  gemeldet(); // Admins sind im Chat unsichtbar (internal.js)
}

// Nutzer sperren/entsperren: gesperrt = kein Login, keine Session, keine Datei-API.
// Admins koennen nicht gesperrt werden (erst Admin-Rechte entziehen) — auch per CLI.
function setLocked(username, locked) {
  const row = get(username);
  if (!row) throw new Error(`Unbekannter Nutzer: ${username}`);
  if (locked && row.is_admin)
    throw new Error(`'${username}' ist Admin — erst die Admin-Rechte entziehen, dann sperren.`);
  db().prepare("UPDATE users SET locked=? WHERE username=?")
    .run(locked ? 1 : 0, username);
  gemeldet();
}

// Nutzerzeile, wenn Name+Passwort stimmen, sonst null.
// Auch fuer einen unbekannten Namen wird ein Hash geprueft (gegen einen
// Wegwerf-Hash), damit die Antwortzeit nicht verraet, ob es den Zugang gibt.
const DUMMY_HASH = bcrypt.hashSync("nicht-vergeben", 10);
async function verify(username, password) {
  const row = db().prepare("SELECT * FROM users WHERE username=?").get(username);
  const ok = await bcrypt.compare(password || "", row ? row.pw_hash : DUMMY_HASH);
  return row && ok ? row : null;
}

function get(username) {
  return db().prepare("SELECT * FROM users WHERE username=?").get(username) || null;
}

function getByHandle(handle) {
  return db().prepare("SELECT * FROM users WHERE handle=?").get(String(handle || "")) || null;
}

// Setzt das Passwort. Ohne zweites Argument faellt damit auch der Zwang, es
// zu aendern (der Nutzer hat es ja selbst gewaehlt).
// mustChange=true ist der Admin-Fall: ein von jemand anderem gesetztes Passwort
// ist ein Einmal-Passwort — der Nutzer muss beim naechsten Anmelden sein
// eigenes waehlen, sonst kennt der Admin es dauerhaft mit.
//
// Im Admin-Fall zaehlt key_epoch hoch: der Chat-Schluessel des Nutzers ist mit
// dem ALTEN Passwort verpackt, das niemand mehr eingibt. circle verwirft ihn
// daraufhin; beim naechsten Entsperren entsteht ein neuer.
async function setPassword(username, password, mustChange = false) {
  const hash = await bcrypt.hash(password, COST);
  const r = db().prepare(
    "UPDATE users SET pw_hash=?, must_change=?, key_epoch=key_epoch+? WHERE username=?"
  ).run(hash, mustChange ? 1 : 0, mustChange ? 1 : 0, username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
  if (mustChange) gemeldet();
}

// Der Chat-Schluessel (circle) haengt am alten Passwort und ist nach einem
// Zuruecksetzen von aussen fuer niemanden mehr zu oeffnen. key_epoch hochzaehlen
// = circle verwirft ihn, beim naechsten Entsperren entsteht ein neuer.
// setPassword(..., mustChange=true) tut das selbst; das hier ist fuer
// manage.js passwd, das ein endgueltiges Passwort setzt.
function schluesselVerwerfen(username) {
  db().prepare("UPDATE users SET key_epoch=key_epoch+1 WHERE username=?").run(username);
  gemeldet();
}

// Zwang zum Passwortwechsel OHNE neues Passwort — fuer Bestandszugaenge, deren
// Passwort die (strengere) Regel nicht erfuellt (routes/auth.js beim Login).
// Der Chat-Schluessel bleibt: der Nutzer kennt sein Passwort ja noch, der
// Wechsel nimmt den Schluessel mit.
function setMustChange(username) {
  db().prepare("UPDATE users SET must_change=1 WHERE username=?").run(username);
}

function setDisplayName(username, displayName) {
  const r = db().prepare("UPDATE users SET display_name=? WHERE username=?")
    .run(displayName, username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
  gemeldet();
}

// Darstellung (theme.js prueft den Wert vorher)
function setTheme(username, theme) {
  const r = db().prepare("UPDATE users SET theme=? WHERE username=?").run(theme, username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
}

// Dokumente in einem neuen Tab oeffnen (Konto-Dialog, js/core/doktab.js)
function setLang(username, lang) {
  const r = db().prepare("UPDATE users SET lang=? WHERE username=?").run(lang, username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
}

function setDocTab(username, an) {
  const r = db().prepare("UPDATE users SET doc_tab=? WHERE username=?").run(an ? 1 : 0, username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
}

// Ansicht "Media" fuer diesen Nutzer an/aus (Nutzerverwaltung, Admin)
function setMedia(username, an) {
  const r = db().prepare("UPDATE users SET media=? WHERE username=?").run(an ? 1 : 0, username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
}

// Zugang auf die Media-Ansicht beschraenken (nurmedia.js) oder wieder oeffnen.
// Eingeschaltet gehoert die Ansicht selbst dazu; beim Ausschalten bleibt sie an.
// Dateien, Freigaben und Chat-Verlauf bleiben liegen und sind danach wieder da.
function setMediaOnly(username, an) {
  const row = get(username);
  if (!row) throw new Error(`Unbekannter Nutzer: ${username}`);
  if (an && row.is_admin)
    throw new Error(`'${username}' ist Admin — erst die Admin-Rechte entziehen.`);
  db().prepare("UPDATE users SET media_only=?, media=MAX(media, ?) WHERE username=?")
    .run(an ? 1 : 0, an ? 1 : 0, username);
  if (an) require("./circle").trenneNutzer(username); // offener Chat endet sofort
  gemeldet(); // im Chat unsichtbar (internal.js)
}

// optionale E-Mail-Adresse; null loescht sie wieder
function setEmail(username, email) {
  const r = db().prepare("UPDATE users SET email=? WHERE username=?")
    .run(email, username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
  gemeldet();
}

function del(username) {
  const r = db().prepare("DELETE FROM users WHERE username=?").run(username);
  if (r.changes === 0) throw new Error(`Unbekannter Nutzer: ${username}`);
  // Freigaben des/an den Nutzer mit entfernen, sonst bleiben Karteileichen
  db().prepare("DELETE FROM shares WHERE owner=? OR target=?").run(username, username);
  // ebenso die Leserechte auf die Bibliothek (library.js)
  db().prepare("DELETE FROM library_access WHERE username=?").run(username);
  // und die gemerkten Sortierungen seiner Ordner (foldersort.js)
  db().prepare("DELETE FROM folder_sort WHERE username=?").run(username);
  db().prepare("DELETE FROM folder_tiles WHERE username=?").run(username);
  // und seine Media-Zuordnungen samt Wiedergabestand (mediathek.js)
  db().prepare("DELETE FROM media_folders WHERE username=?").run(username);
  db().prepare("DELETE FROM media_progress WHERE username=?").run(username);
  require("./vorschau").nutzerWeg(username); // Vorschaubilder seiner Dateien
  require("./avatars").remove(username); // lazy: vermeidet Zyklus beim Modul-Laden
  gemeldet();
}

function listUsers() {
  return db().prepare(
    "SELECT username, display_name, is_admin, locked, media, media_only FROM users ORDER BY display_name").all();
}

// Bootstrap: gibt es ueberhaupt keinen Nutzer (Erstinstallation oder alle
// geloescht), wird ein Admin-Zugang angelegt, damit man sich anmelden und die
// ersten Nutzer erzeugen kann.
//
// Das Passwort ist ZUFAELLIG und steht einmalig im Container-Log. Frueher war
// es "admin" — eine bekannte Vorgabe ist im Internet keine Huerde, sondern die
// erste Kombination, die jeder Scanner probiert. Zusaetzlich steht der Zugang
// auf must_change: bis ein eigenes Passwort gesetzt ist, kommt er nur bis zur
// Passwort-Seite.
//
// ADMIN_PASSWORD setzt das Passwort stattdessen fest (Erstinstallation per
// .env, automatisierte Tests). Dann ist es eine bewusste Wahl des Betreibers
// und der Aenderungszwang entfaellt.
async function bootstrap() {
  if (db().prepare("SELECT COUNT(*) AS c FROM users").get().c > 0) return;
  const fest = process.env.ADMIN_PASSWORD || "";
  const pw = fest || crypto.randomBytes(18).toString("base64url");
  await addUser("admin", "Admin", pw, true, !fest);
  if (fest) {
    console.log('Kein Nutzer vorhanden — Admin "admin" mit dem Passwort aus ADMIN_PASSWORD angelegt.');
  } else {
    console.log("\n" + "=".repeat(66));
    console.log('  Kein Nutzer vorhanden — Admin-Zugang "admin" angelegt.');
    console.log(`  Einmal-Passwort: ${pw}`);
    console.log("  Beim ersten Anmelden muss ein eigenes Passwort gesetzt werden.");
    console.log("=".repeat(66) + "\n");
  }
}
// Beim Modul-Laden angestossen; app.js wartet darauf (ready), bevor es lauscht.
const ready = bootstrap();

module.exports = {
  schluesselVerwerfen,
  ready,
  addUser, setAdmin, setLocked, verify, get, getByHandle, setPassword, setMustChange,
  setDisplayName, setEmail, setTheme, setLang, setDocTab, setMedia, setMediaOnly, del, listUsers,
};
