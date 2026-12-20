// Media-Ansicht (public/js/media/*): Katalog, Ordner-Zuordnung, Wiedergabestand.
// Die Videos selbst kommen ueber routes/media.js — hier nur JSON.
const express = require("express");

const mediathek = require("../mediathek");
const tmdb = require("../tmdb");
const users = require("../users");
const protokoll = require("../eventlog");
const { loginRequired } = require("./auth");
const { mediaVon } = require("../theme");

const router = express.Router();

// Nur fuer Nutzer, denen der Admin die Ansicht eingeschaltet hat — sonst 404,
// als gaebe es die Routen nicht.
router.use("/mediathek", loginRequired, (req, res, next) => {
  if (!mediaVon(req)) return res.sendStatus(404);
  next();
});

// Alles, was die Ansicht braucht, in einem Abruf
router.get("/mediathek/katalog", loginRequired, (req, res) => {
  res.set("Cache-Control", "no-store");
  const k = mediathek.katalog(req.session.user);
  k.tmdb.korrigieren = k.tmdb.aktiv && istAdmin(req);
  res.json(k);
});

// --- TMDB-Treffer von Hand korrigieren: nur Admins, gilt fuer alle Nutzer ---
function istAdmin(req) {
  const row = users.get(req.session.user);
  return !!(row && row.is_admin);
}
const nurAdmin = (req, res, next) => (tmdb.aktiv() && istAdmin(req) ? next() : res.sendStatus(404));
const ART = (a) => (a === "film" || a === "serie" ? a : null);
const JAHR = (j) => (/^(19|20)\d\d$/.test(String(j || "")) ? Number(j) : null);

// Trefferliste fuer die Auswahl
router.get("/mediathek/tmdb-suche", loginRequired, nurAdmin, async (req, res) => {
  const art = ART(req.query.art);
  const q = String(req.query.q || "").trim().slice(0, 200);
  if (!art || !q) return res.sendStatus(400);
  res.set("Cache-Control", "no-store");
  try {
    const titel = String(req.query.titel || "");
    res.json({
      treffer: await tmdb.kandidaten(art, q, JAHR(req.query.jahr)),
      stand: titel ? tmdb.stand(art, titel, JAHR(req.query.namensJahr)) : null,
    });
  } catch (e) {
    res.status(502).json({ fehler: e.message });
  }
});

// Vorschaubild eines Treffers, ueber Relay durchgereicht (der Browser spricht
// nie selbst mit TMDB). Pfad wie TMDB ihn liefert: "/abc123.jpg".
router.get("/mediathek/tmdb-vorschau/:datei", loginRequired, nurAdmin, async (req, res) => {
  try {
    const b = await tmdb.vorschau("/" + req.params.datei);
    if (!b) return res.sendStatus(404);
    res.set("Cache-Control", "private, max-age=86400");
    res.type(b.typ).send(b.buf);
  } catch (e) {
    res.sendStatus(502);
  }
});

// Wahl speichern. tmdb = ID | "aus" | "auto"; titel + namensJahr wie im Katalog.
router.post("/mediathek/tmdb-wahl", loginRequired, nurAdmin, async (req, res) => {
  const art = ART(req.body.art);
  const titel = String(req.body.titel || "");
  const wahl = String(req.body.tmdb || "");
  if (!art || !titel || !(wahl === "aus" || wahl === "auto" || /^\d+$/.test(wahl))) return res.sendStatus(400);
  try {
    if (!(await tmdb.festlegen(art, titel, JAHR(req.body.namensJahr), wahl))) return res.sendStatus(400);
    protokoll.notiere("media.tmdb", req, req.session.user, `${art} "${titel}" -> ${wahl}`);
    res.sendStatus(204);
  } catch (e) {
    res.status(502).json({ fehler: e.message });
  }
});

// Bilder von TMDB, einmal geladen und unter STATE_DIR/tmdb abgelegt. Der
// Name traegt die TMDB-ID, aendert sich also nie: lange zwischenspeichern.
router.get("/mediathek/tmdb/:datei", loginRequired, (req, res) => {
  const p = tmdb.bildPfad(req.params.datei);
  if (!p) return res.sendStatus(404);
  res.set("Cache-Control", "private, max-age=2592000, immutable");
  res.sendFile(p, { cacheControl: false, headers: { "Content-Type": "image/jpeg" } }, (err) => {
    if (err && !res.headersSent) res.sendStatus(404);
  });
});

// Ordner als Filme/Serien markieren; kind leer = Markierung entfernen.
// Aufgerufen aus dem Zeilenmenue der Dateiliste und der Ordnerliste der Ansicht.
router.post("/mediathek/ordner", loginRequired, (req, res) => {
  const { src, folder } = req.body;
  const kind = req.body.kind || "";
  if (!mediathek.setzen(req.session.user, src, folder, kind)) return res.sendStatus(400);
  mediathek.cacheLeeren(req.session.user);
  res.sendStatus(204);
});

// Wiedergabestand — der Player meldet ihn im Takt und beim Schliessen
router.post("/mediathek/stand", loginRequired, (req, res) => {
  const { item, pos, dauer } = req.body;
  if (!mediathek.merken(req.session.user, item, pos, dauer)) return res.sendStatus(400);
  res.sendStatus(204);
});

// "Aus Weiterschauen entfernen"
router.post("/mediathek/vergessen", loginRequired, (req, res) => {
  if (typeof req.body.item !== "string") return res.sendStatus(400);
  mediathek.vergessen(req.session.user, req.body.item);
  res.sendStatus(204);
});

module.exports = { router };
