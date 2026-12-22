// Text-Editor (js/files/text-editor.js): Inhalt lesen und speichern.
//
// Ausgeliefert wird JSON, nie die Datei selbst — ein .html oder .svg kann so
// nicht als Seite unter unserer Herkunft laufen. Welche Dateien es gibt,
// entscheidet texttypen.js; Notizen (.md) gehoeren nicht dazu, die haben
// Metadaten und ihren eigenen Weg (routes/notes.js).
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");

const library = require("../library");
const texttypen = require("../texttypen");
const { accessFor } = require("../access");
const { pathFor } = require("../storage");
const { loginRequired } = require("./auth");

const router = express.Router();

// Mehr macht im Browser-Editor keinen Spass mehr. Groessere Dateien gehen den
// bisherigen Weg (Euro-Office bzw. Herunterladen).
const MAX_BYTES = 2 * 1024 * 1024;

// Stand der Datei auf der Platte. Der Editor schickt ihn beim Speichern mit;
// passt er nicht mehr, hat inzwischen jemand anders gespeichert.
const standVon = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 32);

function ausliefern(res, abs, schreibbar) {
  if (fs.statSync(abs).size > MAX_BYTES) return res.status(413).json({ error: "too big" });
  const buf = fs.readFileSync(abs);
  const inhalt = texttypen.lies(buf);
  if (!inhalt) return res.status(415).json({ error: "not text" });
  res.set("Cache-Control", "no-store");
  res.json({
    text: inhalt.text, kodierung: inhalt.kodierung, ende: inhalt.ende,
    stand: standVon(buf), schreibbar,
  });
}

// Besitzer und Freigaben (auch nur-lesen)
router.get("/text/:owner/*", loginRequired, (req, res) => {
  const owner = req.params.owner, fid = req.params[0];
  const acc = accessFor(req.session.user, owner, fid);
  if (!acc || !texttypen.istText(fid)) return res.sendStatus(404);
  ausliefern(res, pathFor(owner, fid), acc === "owner" || acc === "edit");
});

// Bibliothek: nur lesen
router.get("/lib/text/*", loginRequired, (req, res) => {
  const rel = req.params[0];
  if (!texttypen.istText(rel) || !library.mayRead(req.session.user, rel)) return res.sendStatus(404);
  const abs = library.absOf(rel);
  if (!abs || library.isDir(abs)) return res.sendStatus(404);
  ausliefern(res, abs, false);
});

// Speichern: { text, stand }. Der Rumpf darf groesser sein als die Datei —
// JSON maskiert Anfuehrungszeichen und Zeilenumbrueche.
router.post("/text/:owner/*", loginRequired, express.json({ limit: MAX_BYTES * 3 }), (req, res) => {
  const owner = req.params.owner, fid = req.params[0];
  const acc = accessFor(req.session.user, owner, fid);
  if (!acc || !texttypen.istText(fid)) return res.sendStatus(404);
  if (acc !== "owner" && acc !== "edit") return res.sendStatus(403);
  const b = req.body || {};
  if (typeof b.text !== "string") return res.sendStatus(400);

  const p = pathFor(owner, fid);
  const alt = fs.readFileSync(p);
  const inhalt = texttypen.lies(alt);
  if (!inhalt) return res.status(415).json({ error: "not text" });
  // Der neue Stand geht mit zurueck: speichert der Nutzer nach dem Hinweis
  // noch einmal, ist das Ueberschreiben seine Entscheidung.
  if (b.stand !== standVon(alt)) return res.status(409).json({ error: "changed", stand: standVon(alt) });

  const neu = texttypen.schreibform(b.text, inhalt);
  if (neu.length > MAX_BYTES) return res.status(413).json({ error: "too big" });
  fs.writeFileSync(p, neu);
  res.json({ stand: standVon(neu), kodierung: texttypen.lies(neu).kodierung });
});

module.exports = { router };
