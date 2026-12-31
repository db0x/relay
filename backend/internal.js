// Interne Schnittstelle fuer circle (den Messenger hinter /circle/).
//
// Eigener Port (INTERNAL_PORT, 5002), der in docker-compose NICHT nach aussen
// veroeffentlicht wird: erreichbar ist er nur im Docker-Netz, also fuer circle.
// Zusaetzlich muss jede Anfrage CIRCLE_SECRET mitbringen — falls doch einmal
// jemand den Port freigibt, steht er nicht offen da.
//
// Was circle fragt:
//   GET  /circle/directory  wer gehoert dazu (Handle, Name, E-Mail, Avatar,
//                           gesperrt, key_epoch) und wie heisst die Instanz
//   POST /circle/verify     stimmt dieses Passwort? — fuer den ERSTEN
//                           Chat-Schluessel eines Kontos. Ohne die Pruefung
//                           koennte jemand mit offener Sitzung den Schluessel
//                           unter einem beliebigen Passwort anlegen, und der
//                           naechste Passwortwechsel koennte ihn nicht
//                           mitnehmen.
//
//   POST /circle/files/deliver, /circle/files/remove
//                           Dateien in Nachrichten: wer eine bekommt und
//                           wann sie geht (chatfiles.js)
//
// Absichtlich NICHT hier: Passwort-Hashes, Sitzungen, irgendetwas zum Aendern.
const crypto = require("crypto");
const fs = require("fs");
const express = require("express");

const users = require("./users");
const avatars = require("./avatars");
const guard = require("./loginguard");
const protokoll = require("./eventlog");
const chatfiles = require("./chatfiles");
const { db } = require("./db");
const { CIRCLE_SECRET, INTERNAL_PORT, APP_NAME } = require("./config");

function geheimStimmt(req) {
  const da = Buffer.from(String(req.get("x-circle-secret") || ""));
  const soll = Buffer.from(CIRCLE_SECRET);
  return da.length === soll.length && crypto.timingSafeEqual(da, soll);
}

// Avatar-Version = Aenderungszeit der Datei; circle haengt sie als ?v= an,
// damit ein neues Bild nicht hinter einem Cache haengen bleibt.
function avatarVersion(username) {
  const p = avatars.pathFor(username);
  try { return Math.floor(fs.statSync(p).mtimeMs); } catch (e) { return null; }
}

function verzeichnis() {
  const rows = db().prepare(
    "SELECT username, display_name, email, locked, is_admin, media_only, handle, key_epoch FROM users ORDER BY display_name"
  ).all();
  return {
    instance: APP_NAME,
    users: rows.map((r) => ({
      name: r.username,
      handle: r.handle,
      display: r.display_name,
      email: r.email || "",
      locked: !!r.locked,
      // Admins arbeiten nur administrativ und tauchen im Chat nicht auf. Sie
      // bleiben aber in der Liste: wer fehlt, gilt circle als geloescht, und
      // seine Chats gingen mit — auch wenn jemand nur zeitweise Admin ist.
      // Dasselbe gilt fuer Zugaenge, die nur Media sehen (nurmedia.js).
      hidden: !!(r.is_admin || r.media_only),
      keyEpoch: r.key_epoch,
      avatar: avatarVersion(r.username),
    })),
  };
}

function starten() {
  if (!CIRCLE_SECRET) return;
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => (geheimStimmt(req) ? next() : res.sendStatus(403)));

  app.get("/circle/directory", (req, res) => res.json(verzeichnis()));

  app.post("/circle/verify", express.json({ limit: "4kb" }), async (req, res) => {
    const name = String((req.body && req.body.name) || "");
    const pw = String((req.body && req.body.password) || "");
    // Dieselbe Bremse wie beim Anmelden — hier laesst sich genauso raten.
    // Als Adresse zaehlt die, die circle mitschickt (die des Browsers).
    const ip = String((req.body && req.body.ip) || "circle");
    const gebremst = guard.pruefe(name, ip);
    if (gebremst) return res.status(429).json({ ok: false, wait: gebremst.sekunden });
    const row = await users.verify(name, pw);
    if (!row || row.locked) {
      guard.fehlversuch(name, ip);
      protokoll.notiere("circle.verify.fail", { ip, get: () => "" }, name);
      return res.json({ ok: false });
    }
    guard.erfolg(name);
    res.json({ ok: true });
  });

  app.post("/circle/files/deliver", express.json({ limit: "16kb" }), (req, res) => {
    const { id, from, to } = req.body || {};
    // Nur an Konten, die es gibt — sonst entstuenden Ordner fuer niemanden
    const da = (Array.isArray(to) ? to : []).map(String).filter((n) => users.get(n));
    res.json({ ok: !!users.get(String(from)) && chatfiles.zustellen(id, String(from), da) });
  });

  app.post("/circle/files/remove", express.json({ limit: "64kb" }), (req, res) => {
    chatfiles.entfernen(Array.isArray(req.body && req.body.items) ? req.body.items : []);
    res.json({ ok: true });
  });

  app.use((req, res) => res.sendStatus(404));
  app.listen(INTERNAL_PORT, "0.0.0.0", () =>
    console.log(`interne Schnittstelle fuer circle auf :${INTERNAL_PORT}`));
}

module.exports = { starten, verzeichnis };
