// Uebersetzung im Browser: t(key, { name: "…" }).
//
// Die Sprache entscheidet der Server (i18n.js) und schreibt sie in
// <meta name="relay-lang"> (partials/head.ejs), dazu die Bau-Kennung fuer den
// Cache. Die Texte holt dieses Modul EINMAL mit top-level await — jedes Modul,
// das t importiert, wartet darauf, bevor es selbst laeuft. Bewusst kein
// Einbetten in die Seite: der Ordnerwechsel (folder-nav.js) holt die ganze
// Seite per fetch, die Texte kaemen sonst bei jedem Klick mit.
import { uebersetzer, LOCALE, VORGABE } from "./i18n-kern.js";
import { BASE_URL } from "./base.js";

var meta = document.querySelector('meta[name="relay-lang"]');
export var LANG = (meta && meta.getAttribute("content")) || VORGABE;
// Gebietsschema fuer toLocaleString & Co. ("de-DE", "en-GB", "uk-UA")
export var LOC = LOCALE[LANG] || LOCALE[VORGABE];

var v = (meta && meta.dataset.v) || "";

async function laden(l) {
  try {
    var r = await fetch(BASE_URL + "/static/locales/" + l + ".json?v=" + v);
    return r.ok ? await r.json() : {};
  } catch (e) {
    return {};
  }
}

var geladen = await Promise.all([laden(LANG), LANG === VORGABE ? null : laden(VORGABE)]);

export var t = uebersetzer(LANG, geladen[0], geladen[1]);
