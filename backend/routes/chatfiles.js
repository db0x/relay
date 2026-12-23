// Dateien aus dem Chat: verschluesselt herauf, verschluesselt herunter.
//   PUT /chatfiles/:id   der Absender legt den Geheimtext ab; zugestellt wird
//                        er erst mit der Nachricht (chatfiles.js, internal.js)
//   GET /chatfiles/:id   die eigene Kopie — wer keine hat, bekommt 404
//   GET /chatfiles       die Groessengrenze {maxMb} (Android-App)
//
//   POST /chatfiles/ansicht  ENTSCHLUESSELT herauf, damit Euro-Office die Datei
//                        zeigen kann: Arbeitskopie zum Lesen (scratch.js), weg
//                        mit dem Schliessen. Nur auf Klick, nur Dokumente.
//   POST /chatfiles/kopie    ENTSCHLUESSELT herauf als normale Datei des Nutzers
//                        ("In meine Dateien kopieren")
//
// Antworten sind immer JSON oder Bytes, nie eine Umleitung zur Anmeldung:
// hier fragen nur Skript und App.
const crypto = require("crypto");
const fs = require("fs");
const { Transform } = require("stream");
const { pipeline } = require("stream/promises");
const express = require("express");

const chatfiles = require("../chatfiles");
const scratch = require("../scratch");
const { pathFor, secureFilename, encPath } = require("../storage");
const circle = require("../circle");
const { MAX_UPLOAD_MB, DOCTYPE, BASE } = require("../config");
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

// --- Klartext, auf ausdruecklichen Klick ------------------------------------
// Der Name kommt in einer Kopfzeile: in der Adresse stuende er in den
// Protokollen des Proxys.
function klartext(req, res, next) {
  const row = vollAngemeldet(req);
  if (!row) return res.status(401).json({ error: "session" });
  if (!circle.AN || row.is_admin) return res.status(404).json({ error: "not found" });
  req.chatUser = row.username;
  try { req.dateiName = decodeURIComponent(req.get("X-Datei-Name") || ""); } catch { req.dateiName = ""; }
  next();
}
const roh = express.raw({ type: () => true, limit: `${MAX_UPLOAD_MB}mb` });
const inhalt = (req) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));

router.post("/chatfiles/ansicht", klartext, roh, (req, res) => {
  const name = req.dateiName.replace(/[/\\]/g, "_").slice(0, 255);
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (!Object.hasOwn(DOCTYPE, ext)) return res.status(415).json({ error: "type" });
  const kennung = scratch.anlegen(req.chatUser, name, inhalt(req), { ansicht: true });
  if (!kennung) return res.status(500).json({ error: "failed" });
  res.status(201).json({ url: `${BASE}/scratch/edit/${kennung}/datei.${ext}` });
});

router.post("/chatfiles/kopie", klartext, roh, (req, res) => {
  const sauber = secureFilename(req.dateiName) || "datei";
  const punkt = sauber.lastIndexOf(".");
  const [stamm, endung] = punkt > 0 ? [sauber.slice(0, punkt), sauber.slice(punkt)] : [sauber, ""];
  // Nie etwas ueberschreiben: "Angebot.pdf", "Angebot-2.pdf", ...
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? sauber : secureFilename(`${stamm.slice(0, 180)}-${n}${endung}`);
    try {
      fs.writeFileSync(pathFor(req.chatUser, name), inhalt(req), { flag: "wx" });
    } catch (e) {
      if (e.code === "EEXIST") continue;
      console.error("Chat-Datei nicht kopiert:", e.message);
      break;
    }
    return res.status(201).json({ name, url: `${BASE}/edit/${encodeURIComponent(req.chatUser)}/${encPath(name)}` });
  }
  res.status(500).json({ error: "failed" });
});

// Zu gross: JSON statt der allgemeinen Fehlerseite
router.use("/chatfiles", (e, req, res, next) => {
  if (e.type !== "entity.too.large") return next(e);
  res.status(413).json({ error: "too big" });
});

module.exports = { router };
