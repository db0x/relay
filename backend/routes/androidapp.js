// circle fuer Android: die APK ausliefern und wissen, ob sie aktuell ist.
//
// Die App steht in keinem Store. Relay gibt sie selbst heraus, aus
// STATE_DIR/app/ — dorthin legt android/tools/release.sh zwei Dateien:
//   circle.apk            die signierte App
//   output-metadata.json  schreibt Gradle neben die APK, darin die Version
// Fehlt eine davon, gibt es hier nichts und der Menuepunkt erscheint nicht.
//
// Welche Version installiert ist, kann ein Browser nicht nachsehen. Die App
// sagt es selbst: sie fragt beim Verbinden /app/version und nennt dabei ihre
// eigene (Kopfzeile X-Circle-App). Gemerkt wird das an IHRER Sitzung — meldet
// sie sich ab oder laeuft die Sitzung aus, ist auch die Angabe weg.
const express = require("express");
const fs = require("fs");
const path = require("path");

const { STATE_DIR } = require("../config");
const circle = require("../circle");
const { sitzungenVon } = require("../sessionstore");
const { loginRequired } = require("./auth");

const router = express.Router();
const DIR = path.join(STATE_DIR, "app");
const APK = path.join(DIR, "circle.apk");

// Die bereitliegende Version {code, name} oder null. Jedes Mal frisch gelesen:
// eine neue APK gilt sofort, ohne Neustart.
function bereit() {
  if (!circle.AN) return null;
  try {
    const e = JSON.parse(fs.readFileSync(path.join(DIR, "output-metadata.json"), "utf8")).elements[0];
    if (!Number.isInteger(e.versionCode) || !fs.existsSync(APK)) return null;
    return { code: e.versionCode, name: String(e.versionName) };
  } catch (e) {
    return null;
  }
}

// Fuers Profilmenue: null (kein Android, keine APK) oder
// {name, installiert: Name|null, aktuell: bool}. Bei mehreren Geraeten zaehlt
// das, dessen App sich zuletzt gemeldet hat.
function fuerMenue(req) {
  if (!/Android/i.test(req.get("user-agent") || "")) return null;
  const neu = bereit();
  if (!neu) return null;
  const app = sitzungenVon(req.session.user).map((s) => s.circleApp).filter(Boolean)
    .sort((a, b) => b.at - a.at)[0];
  return { name: neu.name, installiert: app ? app.name : null, aktuell: !!app && app.code >= neu.code };
}

router.get("/app/version", loginRequired, (req, res) => {
  const m = /^(\d{1,9}) ([\w.-]{1,32})$/.exec(req.get("x-circle-app") || "");
  if (m) req.session.circleApp = { code: Number(m[1]), name: m[2], at: Date.now() };
  res.setHeader("Cache-Control", "no-store");
  res.json(bereit() || {});
});

router.get("/app/circle.apk", loginRequired, (req, res) => {
  const v = bereit();
  if (!v) return res.status(404).type("text/plain; charset=utf-8").send(req.t("androidApp.none"));
  res.download(APK, `circle-${v.name}.apk`, {
    cacheControl: false,
    headers: { "Content-Type": "application/vnd.android.package-archive", "Cache-Control": "private, no-cache" },
  });
});

module.exports = { router, fuerMenue };
