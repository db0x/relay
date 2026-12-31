// Express-App: Grund-Setup und Middleware, die Fachlichkeit liegt in den Modulen.
//   config.js        — Umgebungsvariablen und Konstanten
//   storage.js       — Pfad-Sicherheit und Dateisystem (Nutzer-Isolation!)
//   access.js        — zentrale Autorisierung (accessFor)
//   routes/auth.js   — Login/Logout/Passwort/Token + loginRequired
//   routes/admin.js  — Nutzerverwaltung (nur Admins)
//   routes/api.js    — Token-Datei-API fuer Sync/Voltage inkl. Forcesave
//   routes/browse.js — Startseite, Datei-/Ordner-Aktionen, Freigaben
//   routes/media.js  — Videos (eigene/freigegebene) und die geteilte Bibliothek
//   routes/mediathek.js — Media-Ansicht: Filme/Serien-Katalog, Wiedergabestand
//   routes/androidapp.js — circle fuer Android: APK und Versionsabgleich
//   circle.js        — Messenger hinter /circle/ (Proxy fuer HTTP + WebSocket)
//   routes/chatfiles.js — Dateien aus dem Chat (verschluesselt, chatfiles.js)
//   internal.js      — interne Schnittstelle fuer circle (eigener Port)
//   routes/editor.js — Euro-Office: /edit, signierte /files-Links, /callback
const crypto = require("crypto");
const path = require("path");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");

const { SESSION_SECRET, APP_NAME, BASE, VERSION, TRUST_PROXY, PUBLIC_DS } = require("./config");
const { encPath } = require("./storage");
const maintenance = require("./maintenance");
const users = require("./users");
const { SqliteStore } = require("./sessionstore");
const { csrfSchutz } = require("./csrf");
const scratch = require("./scratch");
const circle = require("./circle");
const dsDurchreichen = require("./dsdurchreichen");
const internal = require("./internal");
const nurmedia = require("./nurmedia");

const app = express();

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Hinter nginx: X-Forwarded-Proto/-For gelten (sonst haelt Express jede
// Verbindung fuer unverschluesselt und saehe als Absender nur den Proxy).
// Ohne Proxy bleibt es aus — siehe Kommentar in config.js.
if (TRUST_PROXY) app.set("trust proxy", TRUST_PROXY);

// Sprache der Oberflaeche (i18n.js): vorab aus Keks/Browser — schon die
// Wartungsseite unten spricht sie; nach der Sitzung zaehlt die Wahl am Konto.
const i18n = require("./i18n");
app.use(i18n.vorab);

// Wartungssperre waehrend eines Backups (routes/admin.js /backup/run setzt sie):
// blockiert WIRKLICH ALLES -- auch /static und die API -- damit rsync einen
// konsistenten Stand kopiert. Ganz vorn, noch vor Session/Body-Parsing.
app.use((req, res, next) => {
  if (!maintenance.isActive()) return next();
  if (req.path.startsWith(`${BASE}/api/`)) {
    return res.status(503).json({ error: "backup running" });
  }
  res.status(503).render("maintenance", { appName: APP_NAME });
});

// --- DocumentServer unter <BASE>/ds (nur mit DS_DURCHREICHEN=1) ---------
// VOR helmet: Relays Sicherheitsrichtlinie gilt nicht fuer den Editor, der
// bringt seine eigenen Kopfzeilen mit (dsdurchreichen.js erklaert das Warum).
app.use(dsDurchreichen.httpDurchreichen);

// --- Sicherheits-Kopfzeilen ---------------------------------------------
// Pro Antwort eine Einmal-Kennung (nonce) fuer die drei Inline-<script>-Bloecke
// (login.ejs und die zwei JSON-Datenbloecke in edit.ejs). Damit kann die
// Richtlinie unten auf 'unsafe-inline' verzichten — eingeschleustes Skript
// kennt die Kennung nicht und laeuft nicht.
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString("base64");
  next();
});

// Der DocumentServer liefert api.js und den Editor-iframe — seine Herkunft
// muss in der Richtlinie stehen. Bei Setups ohne gesetzten SERVER_HOST kann
// die URL unbrauchbar sein; dann bleibt es bei 'self'. Beim Durchreichen ist
// sie relativ (eigene Herkunft) — new URL wirft, und 'self' deckt sie ab.
let dsOrigin = "";
try { dsOrigin = new URL(PUBLIC_DS).origin; } catch (e) { /* egal */ }
const dsQuelle = dsOrigin ? [dsOrigin] : [];

app.use(helmet({
  // deckungsgleich mit frameAncestors unten; die alte Kopfzeile ist fuer
  // Browser gedacht, die noch kein CSP frame-ancestors auswerten
  xFrameOptions: { action: "sameorigin" },
  // HSTS gehoert dorthin, wo TLS endet — in den nginx. Von hier gesendet
  // wuerde es auch fuer reine LAN-Installationen ohne TLS gelten.
  strictTransportSecurity: false,
  // Nicht senden: der Editor-iframe laeuft je nach Setup auf einer anderen
  // Herkunft und laedt von uns Avatare; "same-origin" wuerde das abwuergen.
  crossOriginResourcePolicy: false,
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      // Skripte nur von uns bzw. vom DocumentServer, inline nur mit Kennung
      scriptSrc: ["'self'", ...dsQuelle, (req, res) => `'nonce-${res.locals.nonce}'`],
      // Stile bleiben bei 'unsafe-inline': die Vorlagen und mehrere Bibliotheken
      // (CodeMirror, Coloris, OverlayScrollbars) setzen style-Attribute. Fuer
      // die hier abgewehrte Klasse von Angriffen ist das nicht der Hebel.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:", ...dsQuelle],
      // blob: — Videos und Ton aus dem Chat, im Browser entschluesselt
      mediaSrc: ["'self'", "blob:"],
      fontSrc: ["'self'", "data:", ...dsQuelle],
      connectSrc: ["'self'", ...dsQuelle],
      // der Editor haengt als iframe darin
      frameSrc: ["'self'", ...dsQuelle],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      // Relay darf nur von RELAY SELBST eingebettet werden: der Editor-Dialog
      // haengt die Seite /edit/... in einen iframe, damit das Bearbeiten eines
      // Dokuments die Anwendung nicht mehr verlaesst (js/files/editor-view.js).
      // Gegen Clickjacking schuetzt das unveraendert — eine FREMDE Seite kann
      // Relay weiterhin nicht einbetten, und genau darum ging es. Vorher stand
      // hier 'none', was auch das Einbetten durch uns selbst verbot.
      // ACHTUNG: bettet ein Wrapper (Voltage) Relay in einen iframe, muss das
      // hier auf die Herkunft des Wrappers erweitert werden.
      frameAncestors: ["'self'"],
    },
  },
}));
app.disable("x-powered-by");

// statische Assets (SVGs, Bilder, CSS) aus backend/public/ unter /static.
// no-cache + ETag: Browser/Voltage revalidieren immer (billiges 304), holen aber
// nach einem Deploy garantiert die neue Datei — kein Stale-Cache.
app.use(`${BASE}/static`, express.static(path.join(__dirname, "public"), {
  etag: true,
  setHeaders(res) { res.setHeader("Cache-Control", "no-cache"); },
}));

// Service Worker fuer Chat-Mitteilungen (public/js/chat/sw.js). Er muss an
// der Wurzel liegen, damit sein Bereich ganz Relay ist — und ohne Anmeldung
// abrufbar sein: der Browser prueft ihn auch, wenn niemand angemeldet ist.
// Er enthaelt nichts Geheimes.
app.get(`${BASE}/sw.js`, (req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.type("text/javascript");
  res.sendFile(path.join(__dirname, "public", "js", "chat", "sw.js"));
});

// Manifest der installierbaren Web-App — ebenfalls ohne Anmeldung (webapp.js)
app.get(`${BASE}/manifest.webmanifest`, require("./webapp").manifest);

// Asset-Version (aendert sich bei jedem Container-Start) -> Cache-Busting per ?v=
app.locals.v = Date.now().toString(36);
// Anzeigename der Instanz (INSTANCE_NAME aus .env), Default "Relay"
app.locals.appName = APP_NAME;
// Version aus package.json — sichtbar auf Login-Seite und im Menue (Fehlersuche)
app.locals.version = VERSION;
// Pfad-Encoding fuer Links in den Templates (Dateien in Unterordnern)
app.locals.encPath = encPath;
// Pfad-Praefix hinter dem Reverse Proxy (BASE_PATH, z.B. "/relay"); "" = Wurzel.
// Templates praefixen damit ALLE Links und Formular-Actions.
app.locals.base = BASE;
// Endungen und Namen fuer den Text-Editor (partials/head.ejs)
app.locals.textTypen = require("./texttypen");
// Sprachwahl in den Vorlagen (Anmeldeseite, Profilmenue)
app.locals.sprachen = i18n.SPRACHEN;
app.locals.sprachNamen = i18n.NAMEN;
// fuer Texte mit eingebettetem Markup (<%- t(…, { x: "<strong>" + escapeHtml(…) }) %>)
app.locals.escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Formulare parsen (Login, Create, ...), aber rohe API-Uploads NICHT anfassen:
// dort liest express.raw den Body — egal welchen (evtl. falschen) Content-Type der Client setzt
const urlencoded = express.urlencoded({ extended: false });
app.use((req, res, next) => {
  if (req.method === "PUT" && req.path.startsWith(`${BASE}/api/files/`)) return next();
  // Der Messenger bekommt seine Anfragen unangetastet durchgereicht (circle.js)
  if (circle.istCirclePfad(req.path)) return next();
  urlencoded(req, res, next);
});

// signiert das Session-Cookie; lange Sessions (90 Tage), damit Voltage-Profile eingeloggt bleiben.
// secure:"auto" — das Cookie bekommt die Secure-Marke genau dann, wenn die
// Verbindung verschluesselt ist. Hinter nginx haengt das an TRUST_PROXY (sonst
// sieht Express nur die unverschluesselte Strecke Proxy->Backend und liesse
// die Marke weg); im LAN ohne TLS bleibt alles wie gehabt.
const sitzung = session({
  // Sitzungen liegen in SQLite (sessionstore.js) — sie ueberleben damit einen
  // Neustart und lassen sich gezielt beenden.
  store: new SqliteStore(),
  secret: SESSION_SECRET,
  resave: false,
  // rolling: jede Anfrage schiebt das Cookie wieder um die volle Laufzeit vor.
  // Ohne das schickt express-session bei einer unveraenderten Sitzung KEIN
  // Set-Cookie nach (shouldSetCookie), und der Browser behaelt das Ablaufdatum
  // vom Login-Tag — ein taeglich genutztes Voltage-Profil floege nach 90 Tagen
  // trotzdem raus. Seit die Datei-API an der Sitzung haengt, ist das der
  // Unterschied zwischen "einmal anmelden" und "viermal im Jahr mitten im
  // Dokumentstart ein Login-Formular".
  rolling: true,
  saveUninitialized: false,
  cookie: {
    maxAge: 90 * 24 * 3600 * 1000,
    sameSite: "lax",
    httpOnly: true,
    secure: "auto",
  },
});
app.use(sitzung);

// minimale Flash-Nachrichten ueber die Session (ok/err), einmalig angezeigt
//
// Abgeholt werden sie NUR von der Seite, die sie auch zeigt (views/index.ejs
// ueber res.holeMeldungen()). Frueher raeumte diese Stelle sie bei JEDER
// Anfrage ab — und damit schluckte sie der erstbeste Hintergrund-Aufruf, der
// zufaellig zwischen der aendernden Anfrage und dem Neuladen lag: der
// Ordner-Takt alle 10 s (js/folder-nav.js), der Chat-Strom, die Glocke. Die
// Meldung "… freigegeben" war dann einfach weg, ohne dass jemand sie gesehen
// haette. Das war kein Testproblem, sondern eines fuer jeden Nutzer.
app.use((req, res, next) => {
  res.locals.flashes = [];
  req.flash = (cat, msg) => { (req.session.flashes ||= []).push([cat, msg]); };
  res.holeMeldungen = () => {
    // Nur ein echter Seitenaufruf im Browser zeigt den Meldungsstreifen.
    // Der Ordnerwechsel holt dieselbe Seite per fetch, uebernimmt daraus aber
    // nur die Liste (js/folder-nav.js: swapFolder) — er darf die Meldungen
    // also nicht abraeumen, sie kaemen sonst nie an.
    if (req.get("X-Requested-With") === "fetch") return [];
    if (!(req.get("accept") || "").includes("text/html")) return [];
    const offen = req.session.flashes || [];
    if (offen.length) req.session.flashes = [];
    return offen;
  };
  next();
});

// Darstellung (hell/dunkel/system) fuer alle Vorlagen — braucht die Sitzung
app.use(require("./theme").themeLocals);
app.use(i18n.konto);

// Messenger: NACH der Session (er braucht den angemeldeten Nutzer), aber VOR
// dem CSRF-Schutz — circle schuetzt sich selbst: er nimmt nur JSON an, und
// das kann eine fremde Seite ohne CORS-Freigabe nicht schicken.
// Zugaenge "nur Media" nehmen am Chat nicht teil; das gilt auch fuer den
// WebSocket, der nicht durch das Tor unten kommt.
circle.einrichten({ app, sitzung, angemeldet: (req) => {
  const row = require("./routes/auth").vollAngemeldet(req);
  return nurmedia.istNurMedia(row) ? null : row;
} });
// Alles, was ein solcher Zugang nicht darf — VOR Chat und allen Routern
app.use(nurmedia.tor);
app.use(circle.httpDurchreichen);

// Nachweis gegen faelschende Fremdseiten. NACH der Session (braucht sie) und
// VOR allen Routern; /api/ und /callback/ sind ausgenommen (siehe csrf.js).
app.use(csrfSchutz);

// Router: /edit/:owner/* (editor) muss vor /edit/:fid (Voltage-Kompat, ebenfalls
// editor) liegen — die Reihenfolge innerhalb des Editor-Routers regelt das.
// Alles unter BASE gemountet (Reverse Proxy mit Unterpfad); "" = Wurzel.
const mount = BASE || "/";
app.use(mount, require("./routes/auth").router);
app.use(mount, require("./routes/twofactor").router);
app.use(mount, require("./routes/avatar").router);
app.use(mount, require("./routes/admin").router);
app.use(mount, require("./routes/api").router);
app.use(mount, require("./routes/androidapp").router);
app.use(mount, require("./routes/chatfiles").router);
app.use(mount, require("./routes/browse").router);
app.use(mount, require("./routes/images").router);
app.use(mount, require("./routes/media").router);
app.use(mount, require("./routes/mediathek").router);
app.use(mount, require("./routes/notes").router);
app.use(mount, require("./routes/text").router);
app.use(mount, require("./routes/editor").router);

// Komfort: wer die Wurzel trifft, obwohl Relay unter BASE laeuft, wird hingefuehrt
if (BASE) app.get("/", (req, res) => res.redirect(`${BASE}/`));

// Letzte Instanz fuer alles, was durchrutscht. WICHTIG: Express' eingebauter
// Handler schickt im Entwicklungsmodus die komplette Stapelspur an den Client
// (inklusive Pfaden aus dem Container). Hier wird sie protokolliert und dem
// Aufrufer nur eine neutrale Meldung gezeigt.
// Die vier Parameter sind Pflicht — daran erkennt Express einen Fehler-Handler.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`Fehler bei ${req.method} ${req.originalUrl}:`, err.stack || err);
  if (res.headersSent) return;
  const status = err.status || err.statusCode || 500;
  if (req.path.startsWith(`${BASE}/api/`) || req.get("X-Requested-With") === "fetch") {
    return res.status(status).json({ error: "request failed" });
  }
  res.status(status).type("text/plain; charset=utf-8")
    .send(status === 400 ? req.t("err.badRequest") : req.t("err.generic"));
});

// circles Daten liegen unter STATE_DIR/circle (docker-compose haengt den
// Ordner dort ein) und fallen damit ins Backup. circle laeuft aber NICHT als
// root, sondern als node (uid 1000) — ein Ordner, den Docker beim Einhaengen
// selbst anlegt, gehoert root, und circle koennte nicht hineinschreiben.
// Relay laeuft als root und raeumt ihm den Ordner ein.
function circleAblageVorbereiten() {
  if (!circle.AN) return;
  const fs = require("fs");
  const dir = path.join(require("./config").STATE_DIR, "circle");
  try {
    fs.mkdirSync(dir, { recursive: true });
    const st = fs.statSync(dir);
    if (st.uid !== 1000) fs.chownSync(dir, 1000, 1000);
  } catch (e) {
    console.error("circle: Datenordner nicht vorbereitet:", e.message);
  }
}

// Erst lauschen, wenn der Bootstrap-Admin steht (bcrypt laeuft asynchron) —
// sonst koennte die erste Anfrage auf eine leere Nutzertabelle treffen.
users.ready.then(() => {
  // Waechter der Arbeitsablage: raeumt Arbeitskopien weg, die der Client nicht
  // mehr selbst loeschen konnte (Absturz, Netzabbruch, Rechner aus). Laeuft
  // einmal beim Hochfahren und danach stuendlich — siehe scratch.js.
  scratch.starteWaechter();
  require("./vorschau").starteWaechter();
  circleAblageVorbereiten();
  require("./chatfiles").starteWaechter();
  internal.starten();
  const server = app.listen(5000, "0.0.0.0", () => console.log(`backend listening on :5000 (base "${BASE || "/"}")`));
  // WebSockets laufen an Express vorbei: erst der DocumentServer (nur mit
  // DS_DURCHREICHEN), alles andere nimmt circle.js an.
  server.on("upgrade", (req, socket, head) => {
    if (dsDurchreichen.upgrade(req, socket, head)) return;
    circle.upgrade(req, socket, head);
  });
});
