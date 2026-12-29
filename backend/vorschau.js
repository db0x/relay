// Vorschaubilder fuer die Kachelansicht der Dateiliste: erste Seite eines PDFs
// oder ein verkleinertes Bild, als WebP auf der Platte abgelegt.
//
// ABLAGE: SCRATCH_DIR/.vorschau/<besitzer>/<sha256 des Pfads>.webp — damit von
// selbst ausserhalb des Backups (das spiegelt nur DOCS und STATE_DIR), aber
// ueber Neubauten hinweg da. Alles hier laesst sich jederzeit neu erzeugen.
// Je Quelldatei gibt es genau EIN Bild. Seine mtime ist die der Quelle: weicht
// sie ab, ist das Bild veraltet und wird ueberschrieben. Seine atime sagt,
// wann es zuletzt gebraucht wurde (kehren()).
//
// ZUGRIFF prueft dieses Modul NICHT, das tun die Routen (routes/images.js).
//
// PDFs sind fremder Inhalt: pdftoppm laeuft als eigener Prozess mit begrenztem
// Speicher, begrenzter Rechenzeit und hartem Abbruch.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
const execFile = promisify(require("child_process").execFile);
const sharp = require("sharp");

const { SCRATCH_DIR, IMAGE_TYPES } = require("./config");
const { secureName } = require("./storage");

const DIR = path.join(SCRATCH_DIR, ".vorschau");
const BIB = ".bibliothek";            // kein Nutzername faengt mit einem Punkt an (secureName)
const KANTE = 480;                    // doppelte Kachelbreite, scharf auf dichten Bildschirmen
const GLEICHZEITIG = 2;               // ein voller Ordner soll den Server nicht auslasten
const UNBENUTZT_MS = 60 * 24 * 60 * 60 * 1000;
const TAG_MS = 24 * 60 * 60 * 1000;

const endung = (name) => (name.split(".").pop() || "").toLowerCase();
const istPdf = (name) => endung(name) === "pdf";
const kann = (name) => istPdf(name) || !!IMAGE_TYPES[endung(name)];

const ordner = (besitzer) => path.join(DIR, besitzer === null ? BIB : secureName(besitzer) || "_");
const ziel = (besitzer, abs) =>
  path.join(ordner(besitzer), crypto.createHash("sha256").update(abs).digest("hex") + ".webp");

// --- Erzeugen ---------------------------------------------------------
async function ersteSeite(abs) {
  const { stdout } = await execFile("prlimit", [
    "--as=1500000000", "--cpu=15",
    "pdftoppm", "-f", "1", "-l", "1", "-singlefile", "-scale-to", "1000", "-png", abs,
  ], { encoding: "buffer", timeout: 20000, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024 });
  return stdout;
}

// Die Kachel ist quadratisch. Hochformat (Brief, Rechnung) zeigt den oberen
// Teil der Seite, da steht das Erkennbare; Querformat (Folien) die ganze Seite.
// Bilder fuellen die Kachel.
async function rechnen(abs) {
  if (!istPdf(abs)) {
    return sharp(abs).rotate().resize(KANTE, KANTE, { fit: "cover" }).webp({ quality: 78 }).toBuffer();
  }
  const seite = await ersteSeite(abs);
  const { width, height } = await sharp(seite).metadata();
  const bild = sharp(seite).flatten({ background: "#fff" });
  return (height >= width
    ? bild.resize(KANTE, KANTE, { fit: "cover", position: "top" })
    : bild.resize(KANTE, KANTE, { fit: "inside" })).webp({ quality: 82 }).toBuffer();
}

let laufend = 0;
const warten = [];
async function anstellen(arbeit) {
  if (laufend >= GLEICHZEITIG) await new Promise((r) => warten.push(r));
  else laufend += 1;
  try { return await arbeit(); }
  finally {
    const naechster = warten.shift();   // der Platz geht direkt weiter
    if (naechster) naechster(); else laufend -= 1;
  }
}

const unterwegs = new Map();   // Datei + Stand -> laufende Erzeugung
const gehtNicht = new Map();  // Datei -> Stand, der sich nicht zeichnen laesst (kaputt, Passwort)

// Pfad des Vorschaubildes, oder null wenn es keins geben kann.
// besitzer null = Bibliothek.
async function hole(besitzer, abs) {
  let st;
  try { st = fs.statSync(abs); } catch (e) { return null; }
  if (!st.isFile() || !kann(abs)) return null;
  const datei = ziel(besitzer, abs);
  try {
    const v = fs.statSync(datei);
    if (Math.abs(v.mtimeMs - st.mtimeMs) < 5) {
      if (Date.now() - v.atimeMs > TAG_MS) fs.utimesSync(datei, new Date(), st.mtimeMs / 1000);
      return datei;
    }
  } catch (e) { /* noch keins */ }
  if (gehtNicht.get(abs) === st.mtimeMs) return null;

  const key = `${datei}/${st.mtimeMs}`;
  if (!unterwegs.has(key)) {
    unterwegs.set(key, anstellen(async () => {
      try {
        const buf = await rechnen(abs);
        // Inzwischen geloescht oder ersetzt? Dann kein Bild zuruecklassen.
        if (fs.statSync(abs).mtimeMs !== st.mtimeMs) return null;
        fs.mkdirSync(path.dirname(datei), { recursive: true });
        const neu = `${datei}.${crypto.randomBytes(4).toString("hex")}`;
        fs.writeFileSync(neu, buf);
        fs.utimesSync(neu, new Date(), st.mtimeMs / 1000);
        fs.renameSync(neu, datei);
        return datei;
      } catch (e) {
        if (gehtNicht.size > 2000) gehtNicht.clear();
        gehtNicht.set(abs, st.mtimeMs);
        return null;
      }
    }).finally(() => unterwegs.delete(key)));
  }
  return unterwegs.get(key);
}

// --- Aufraeumen -------------------------------------------------------
// Datei geloescht oder verschoben: ihr Bild soll sie nicht ueberleben.
function entfernen(besitzer, abs) {
  fs.rmSync(ziel(besitzer, abs), { force: true });
}

function nutzerWeg(besitzer) {
  fs.rmSync(ordner(besitzer), { recursive: true, force: true });
}

// Was niemand mehr ansieht, faellt weg (auch Reste von Dateien, die an Relay
// vorbei verschwunden sind).
function kehren(jetzt = Date.now()) {
  let wer = [];
  try { wer = fs.readdirSync(DIR); } catch (e) { return; }
  for (const w of wer) {
    let bilder = [];
    try { bilder = fs.readdirSync(path.join(DIR, w)); } catch (e) { continue; }
    for (const b of bilder) {
      const p = path.join(DIR, w, b);
      try { if (jetzt - fs.statSync(p).atimeMs > UNBENUTZT_MS) fs.rmSync(p); } catch (e) { /* weg */ }
    }
  }
}

function starteWaechter() {
  kehren();
  const uhr = setInterval(() => kehren(), TAG_MS);
  if (uhr.unref) uhr.unref();
}

module.exports = { kann, hole, entfernen, nutzerWeg, kehren, starteWaechter };
