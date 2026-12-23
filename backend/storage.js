// Pfad-Sicherheit und Dateisystem-Zugriff auf die Nutzer-Ordner.
// Die Nutzer-Isolation haengt komplett an secureFilename/securePath —
// jede Route, die einen Datei- oder Ordnerpfad annimmt, geht hier durch.
const fs = require("fs");
const path = require("path");

const { DOCS } = require("./config");

fs.mkdirSync(DOCS, { recursive: true });

// --- Namen bereinigen: Pfad-Tricks entfernen ---------------------------
//
// ZWEI Regeln, mit Absicht getrennt:
//
// secureName — nur ASCII (Verhalten wie werkzeug). Fuer BENUTZERNAMEN: die
//   werden Ordner, Avatar-Datei, Teil von URLs und des Dokument-Schluessels
//   fuer Euro-Office (der nur [0-9a-zA-Z.=_-] kennt).
//
// secureFilename — Datei- und Ordnernamen. Buchstaben, Zeichen und Ziffern
//   ALLER Schriften (Kyrillisch, Umlaute, ...), dazu _ . -. Kam mit der
//   ukrainischen Oberflaeche: vorher wurde aus "Звіт.docx" ein leerer Name
//   (Upload still verworfen) und aus "Präsentation" "Prasentation".
//   Was die Sicherheit traegt, bleibt gleich: kein / oder \ (Pfadtrenner werden
//   Leerzeichen -> _), kein fuehrender Punkt (also kein ".." und keine
//   versteckten Dateien), keine Steuer-/Format-Zeichen (\p{C}, darunter die
//   Richtungsumkehr U+202E, mit der sich "exe.txt" als "txt.exe" tarnen
//   liesse), kein Null-Byte. NFC, damit dieselbe Schreibweise auch dieselben
//   Bytes hat — securePath(x) !== x bleibt so als Pruefung tauglich.
//   Laenge: hoechstens 200 Bytes UTF-8 (Dateisysteme erlauben 255; Kyrillisch
//   braucht zwei Bytes je Buchstabe), gekuerzt wird der Stamm, die Endung bleibt.
const MAX_NAME_BYTES = 200;

function secureName(name) {
  let s = String(name || "").normalize("NFKD").replace(/[^\x00-\x7F]/g, ""); // nur ASCII
  s = s.replace(/[/\\]/g, " ");            // Pfadtrenner -> Leerzeichen
  s = s.trim().split(/\s+/).join("_");     // Whitespace -> genau ein Unterstrich
  s = s.replace(/[^A-Za-z0-9_.-]/g, "");   // nur erlaubte Zeichen
  s = s.replace(/^[._]+|[._]+$/g, "");     // fuehrende/abschliessende . und _ weg
  return s;
}

function kuerzen(s) {
  if (Buffer.byteLength(s) <= MAX_NAME_BYTES) return s;
  const m = /(\.[\p{L}\p{N}]{1,10})$/u.exec(s);
  const endung = m ? m[1] : "";
  const stamm = Array.from(endung ? s.slice(0, -endung.length) : s);
  while (stamm.length && Buffer.byteLength(stamm.join("") + endung) > MAX_NAME_BYTES) stamm.pop();
  return (stamm.join("").replace(/[._]+$/, "") + endung).replace(/^[._]+|[._]+$/g, "");
}

function secureFilename(name) {
  let s = String(name || "").normalize("NFC");
  s = s.replace(/[/\\]/g, " ");                  // Pfadtrenner -> Leerzeichen
  s = s.trim().split(/\s+/u).join("_");          // Whitespace -> genau ein Unterstrich
  s = s.replace(/[^\p{L}\p{M}\p{N}_.-]/gu, "");   // Buchstaben, Zeichen, Ziffern, _ . -
  s = s.replace(/^[._]+|[._]+$/g, "");           // fuehrende/abschliessende . und _ weg
  return kuerzen(s);
}

// Relativer Pfad mit Unterordnern ("steuern/2026.xlsx"): jedes Segment einzeln
// durch secureFilename. Ungueltig (leeres Segment, "..", Pfad-Tricks) -> null,
// damit `securePath(x) !== x` als Validierung ueberall funktioniert.
// "" ist gueltig und meint den Nutzer-Wurzelordner.
function securePath(p) {
  if (p == null || p === "") return "";
  const parts = String(p).split("/").map(secureFilename);
  return parts.every(Boolean) ? parts.join("/") : null;
}

// Pfad-Segmente einzeln URL-kodieren, Trenner "/" erhalten (fuer Links auf Dateien in Unterordnern)
function encPath(p) {
  return p.split("/").map(encodeURIComponent).join("/");
}

// jeder Nutzer hat seinen eigenen Unterordner unter /data/documents
function dirFor(uid) {
  const d = path.join(DOCS, secureName(uid));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// fid darf ein relativer Pfad sein ("steuern/2026.xlsx"); ungueltige
// fids landen auf einem nie existierenden Pfad -> existsSync false -> 404
function pathFor(uid, fid) {
  const rel = securePath(fid);
  return path.join(dirFor(uid), rel === null ? "\0invalid" : rel);
}

// Verschluesselte Dateien aus dem Chat (chatfiles.js). Fuer alles, was hier
// durchlaeuft, gibt es den Ordner nicht: ueber secureFilename ist er nicht
// erreichbar, und die beiden Laeufe unten lassen ihn aus — sonst stuenden
// lauter Kennungen in Suche, Board und Datei-API.
const CHAT_DIR = ".chat";

// rekursiv alle Dateien unter root als relative Pfade (fuer die API-Liste)
function walkFiles(root, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (!rel && e.name === CHAT_DIR) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkFiles(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// rekursiv alle Unterordner als relative Pfade (fuers Verschieben-Dropdown)
function walkDirs(root, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (!e.isDirectory() || (!rel && e.name === CHAT_DIR)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    out.push(r, ...walkDirs(root, r));
  }
  return out;
}

module.exports = {
  CHAT_DIR,
  secureName, secureFilename, securePath, encPath, dirFor, pathFor, walkFiles, walkDirs,
};
