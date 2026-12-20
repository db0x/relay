// Sprache der Oberflaeche — serverseitig.
//
// Welche Sprache gilt (erste Antwort gewinnt):
//   1. die Wahl am Konto (users.lang, Profilmenue) — gilt auf allen Geraeten
//   2. das Keks relay_lang — gesetzt bei jeder Wahl, auch auf der
//      Anmeldeseite; so spricht der Login nach dem Abmelden weiter dieselbe
//      Sprache
//   3. die Sprache des Browsers (Accept-Language)
//   4. Deutsch
//
// Die Middleware stellt req.lang/req.t und fuer alle Vorlagen lang, locale
// und t bereit. Meldungen (req.flash, Fehlertexte) werden beim Entstehen
// uebersetzt — sie gehen an denselben Nutzer, der sie ausgeloest hat.
//
// Den Kern (Platzhalter, Mehrzahl) teilt sich der Server mit dem Browser:
// public/js/core/i18n-kern.js.
const fs = require("fs");
const path = require("path");
const kern = require("./public/js/core/i18n-kern.js");

const { SPRACHEN, VORGABE, LOCALE, NAMEN, gueltig } = kern;
const KEKS = "relay_lang";

const ORDNER = path.join(__dirname, "public", "locales");
const woerter = {};
for (const l of SPRACHEN) {
  woerter[l] = JSON.parse(fs.readFileSync(path.join(ORDNER, `${l}.json`), "utf8"));
}

const uebersetzer = {};
for (const l of SPRACHEN) {
  uebersetzer[l] = kern.uebersetzer(l, woerter[l], l === VORGABE ? null : woerter[VORGABE]);
}

function tFuer(lang) {
  return uebersetzer[gueltig(lang) || VORGABE];
}

function keks(req) {
  const m = /(?:^|;\s*)relay_lang=([a-z]{2})/.exec(req.headers.cookie || "");
  return m ? gueltig(m[1]) : null;
}

function ohneKonto(req) {
  return keks(req) || kern.ausAcceptLanguage(req.get("accept-language")) || VORGABE;
}

function setzen(req, res, lang) {
  req.lang = lang;
  req.t = tFuer(lang);
  res.locals.lang = lang;
  res.locals.locale = LOCALE[lang];
  res.locals.t = req.t;
}

// Ganz vorn (vor der Sitzung, fuer die Wartungsseite): nur Keks und Browser
function vorab(req, res, next) {
  setzen(req, res, ohneKonto(req));
  next();
}

// Nach der Sitzung: die Wahl am Konto hat Vorrang
function konto(req, res, next) {
  if (req.session && req.session.user) {
    const u = require("./users").get(req.session.user);
    const l = u && gueltig(u.lang);
    if (l) setzen(req, res, l);
  }
  next();
}

function keksSetzen(req, res, lang) {
  res.cookie(KEKS, lang, {
    path: require("./config").BASE || "/",
    maxAge: 400 * 24 * 3600 * 1000, // so lange, wie Browser es zulassen
    sameSite: "lax",
    httpOnly: true,
    secure: req.secure,
  });
}

module.exports = { SPRACHEN, VORGABE, LOCALE, NAMEN, gueltig, tFuer, vorab, konto, keksSetzen, woerter };
