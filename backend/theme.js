// Darstellung (hell / dunkel / wie das System) — die EINE Stelle, die weiss,
// was eine Wahl fuer Relay und fuer Euro-Office bedeutet.
//
// Gespeichert wird am Konto (users.theme), nicht im Browser: der Server muss
// die Wahl schon beim Ausliefern kennen — fuer <html data-bs-theme> ohne
// helles Aufblitzen und fuer die JWT-signierte Editor-Config, in der das
// Euro-Office-Theme steht.
//
// "system" kann der Server nicht aufloesen (er kennt das Betriebssystem
// nicht): Relay entscheidet dann per Skript im Seitenkopf
// (views/partials/head.ejs), Euro-Office bekommt sein eigenes "theme-system".
const { EDITOR_THEME } = require("./config");

const WAHLEN = ["system", "hell", "dunkel"];

function gueltig(t) { return WAHLEN.includes(t) ? t : "system"; }

// Wahl des angemeldeten Nutzers (Vorgabe: system)
function themeVon(req) {
  if (!req.session || !req.session.user) return "system";
  const u = require("./users").get(req.session.user);
  return gueltig(u && u.theme);
}

// Euro-Office-Theme zur Wahl. Hell bleibt beim vom Admin gesetzten
// EDITOR_THEME (Vorgabe "Modern Hell"); dunkel ist dessen Gegenstueck
// "Modern Dunkel"; system ueberlaesst es dem Editor.
//
// Die MOBIL-Editoren (`?m=1`, siehe willMobil in routes/editor.js) kennen nur
// theme-light / theme-dark (mobile/index.html: supportedThemes). Alles andere
// — auch theme-night — ignorieren sie und gehen nach prefers-color-scheme;
// fuer "system" ist genau das richtig, darum bleibt es dort beim Namen.
function editorTheme(req) {
  const t = themeVon(req);
  const mobil = req.query && req.query.m === "1";
  if (t === "dunkel") return mobil ? "theme-dark" : "theme-night";
  if (t === "system") return "theme-system";
  return mobil ? "theme-light" : (EDITOR_THEME || "theme-white");
}

// Middleware: stellt die Wahl allen Vorlagen bereit (res.locals.relayTheme)
// Mit im selben Schritt (ein Blick in users): die Wahl "Dokumente in einem
// neuen Tab" (Spalte doc_tab, Konto-Dialog) — head.ejs reicht sie als
// data-doc-tab an js/files/editor-view.js weiter.
function docTabVon(req) {
  if (!req.session || !req.session.user) return false;
  const u = require("./users").get(req.session.user);
  return !!(u && u.doc_tab);
}

// Ansicht "Media" freigeschaltet? (Spalte media, Nutzerverwaltung)
function mediaVon(req) {
  if (!req.session || !req.session.user) return false;
  const u = require("./users").get(req.session.user);
  return !!(u && u.media);
}

function themeLocals(req, res, next) {
  res.locals.relayTheme = themeVon(req);
  res.locals.docTab = docTabVon(req);
  res.locals.mediaAn = mediaVon(req);
  next();
}

module.exports = { WAHLEN, gueltig, themeVon, editorTheme, themeLocals, mediaVon };
