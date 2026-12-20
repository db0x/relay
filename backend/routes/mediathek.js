// Media-Ansicht (public/js/media/*): Katalog, Ordner-Zuordnung, Wiedergabestand.
// Die Videos selbst kommen ueber routes/media.js — hier nur JSON.
const express = require("express");

const mediathek = require("../mediathek");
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
  res.json(mediathek.katalog(req.session.user));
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
