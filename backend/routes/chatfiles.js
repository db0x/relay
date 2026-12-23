// Dateien aus dem Chat: verschluesselt herauf, verschluesselt herunter.
//   PUT /chatfiles/:id   der Absender legt den Geheimtext ab; zugestellt wird
//                        er erst mit der Nachricht (chatfiles.js, internal.js)
//   GET /chatfiles/:id   die eigene Kopie — wer keine hat, bekommt 404
//   GET /chatfiles       die Groessengrenze {maxMb} (Android-App)
//
// Antworten sind immer JSON oder Bytes, nie eine Umleitung zur Anmeldung:
// hier fragen nur Skript und App.
const crypto = require("crypto");
const fs = require("fs");
const { Transform } = require("stream");
const { pipeline } = require("stream/promises");
const express = require("express");

const chatfiles = require("../chatfiles");
const circle = require("../circle");
const { MAX_UPLOAD_MB } = require("../config");
const { vollAngemeldet } = require("./auth");

const router = express.Router();

// Der Geheimtext ist etwas groesser als die Datei: 16 Byte je angefangenes MB
const MAX_BYTES = MAX_UPLOAD_MB * 1024 * 1024 + (MAX_UPLOAD_MB + 1) * 16;

function darf(req, res, next) {
  const row = vollAngemeldet(req);
  if (!row) return res.status(401).json({ error: "session" });
  if (!circle.AN || row.is_admin || !chatfiles.gueltig(req.params.id)) return res.status(404).json({ error: "not found" });
  req.chatUser = row.username;
  next();
}

// Fuer die App: die Weboberflaeche bekommt die Grenze mit der Seite
router.get("/chatfiles", (req, res) => {
  if (!vollAngemeldet(req)) return res.status(401).json({ error: "session" });
  res.json({ maxMb: MAX_UPLOAD_MB });
});

router.put("/chatfiles/:id", darf, async (req, res) => {
  const { id } = req.params;
  const zuGross = () => res.status(413).set("Connection", "close").json({ error: "too big" });
  if (Number(req.get("content-length")) > MAX_BYTES) return zuGross();
  const ziel = chatfiles.wartend(req.chatUser, id);
  if (fs.existsSync(ziel) || fs.existsSync(chatfiles.pfad(req.chatUser, id))) return res.status(409).json({ error: "exists" });

  // Erst daneben schreiben: ein abgebrochener Upload ist nie eine halbe Datei
  const tmp = `${ziel}.${crypto.randomBytes(4).toString("hex")}`;
  let bytes = 0;
  const waage = new Transform({
    transform(stueck, enc, weiter) {
      bytes += stueck.length;
      weiter(bytes > MAX_BYTES ? Object.assign(new Error("too big"), { zuGross: true }) : null, stueck);
    },
  });
  try {
    fs.mkdirSync(chatfiles.ordner(req.chatUser), { recursive: true });
    await pipeline(req, waage, fs.createWriteStream(tmp, { flags: "wx" }));
    fs.renameSync(tmp, ziel);
    res.json({ ok: true });
  } catch (e) {
    fs.rm(tmp, { force: true }, () => {});
    if (e.zuGross) return res.destroyed ? undefined : zuGross();
    if (e.code !== "ERR_STREAM_PREMATURE_CLOSE" && e.code !== "ECONNRESET") console.error("Chat-Datei nicht abgelegt:", e.message);
    if (!res.headersSent && !res.destroyed) res.status(500).json({ error: "failed" });
  }
});

router.get("/chatfiles/:id", darf, (req, res) => {
  res.sendFile(chatfiles.pfad(req.chatUser, req.params.id), {
    dotfiles: "allow",
    cacheControl: false,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      // Aendert sich nie, und im Cache liegt auch nur Geheimtext
      "Cache-Control": "private, max-age=604800, immutable",
    },
  }, (e) => {
    if (e && !res.headersSent) res.status(404).set("Cache-Control", "no-store").json({ error: "not found" });
  });
});

module.exports = { router };
