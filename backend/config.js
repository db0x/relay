// Konfiguration: Umgebungsvariablen (docker-compose reicht die .env durch)
// und feste Konstanten, die mehrere Module brauchen.

// Pfad-Praefix, wenn Relay hinter einem Reverse Proxy unter einem Unterpfad
// laeuft (z.B. BASE_PATH=/relay fuer http://moria/relay). Leer = an der Wurzel.
// Normalisiert: fuehrender Slash ja, abschliessender nein.
let base = process.env.BASE_PATH || "";
if (base && !base.startsWith("/")) base = "/" + base;
base = base.replace(/\/+$/, "");

// harte Datei-Obergrenze (MB): gilt fuer die Datei-API und wird beim
// DS-Start als maxDownloadBytes gesetzt; MAX_UPLOAD_MB wird daran gekappt
const maxFileMb = Math.max(1, parseInt(process.env.MAX_FILE_MB, 10) || 512);

// oeffentliche DocumentServer-URL (Browser/Editor/Cache-Links); hinter nginx
// mit Pfad-Praefix (z.B. http://moria/ds)
//
// DS_DURCHREICHEN=1 (ohne PUBLIC_DS_URL): Relay reicht den DocumentServer
// selbst unter <BASE>/ds durch (dsdurchreichen.js) — dasselbe, was nginx auf
// black tut, fuer Installationen OHNE Reverse Proxy (z.B. lokal). Die Adresse
// ist dann RELATIV: sie gilt unter jedem Host, unter dem Relay aufgerufen wird
// (localhost, LAN-IP), und Relay und Editor teilen sich eine Herkunft.
const dsDurchreichen = !process.env.PUBLIC_DS_URL && process.env.DS_DURCHREICHEN === "1";
const publicDs = process.env.PUBLIC_DS_URL
  || (dsDurchreichen ? `${base}/ds`
    : `http://${process.env.SERVER_HOST}:${process.env.DS_PORT || 5000}`);
// Pfad-Praefix des DS (z.B. "/ds") — intern serviert der DS OHNE diesen Praefix
let dsPrefix = "";
try { dsPrefix = new URL(publicDs, "http://relay.invalid").pathname.replace(/\/+$/, ""); } catch (e) { /* leer */ }

// Herkunft des DocumentServers aus Sicht DIESER Anfrage. Bei relativer
// Adresse (Durchreichen) ist es die eigene — fuer edit.js, das nur dann den
// Speicher des Editors setzen kann.
function dsHerkunft(req) {
  try { return new URL(publicDs, `${req.protocol}://${req.get("host")}`).origin; } catch (e) { return ""; }
}

// Eine DS-Cache-/Callback-URL (oeffentlich) in die intern erreichbare URL
// umschreiben: Host durch DS_INTERNAL ersetzen UND den oeffentlichen
// Pfad-Praefix entfernen. WICHTIG fuer den Speicher-Callback: bliebe der
// Praefix drin (z.B. /ds/cache/...), liefe der interne Abruf ins 404 — und die
// Express-Fehlerseite ("Cannot GET ...") landete frueher als Dateiinhalt
// (Datenverlust). Der Aufrufer MUSS zusaetzlich den HTTP-Status pruefen.
function dsFetchUrl(dsUrl) {
  const u = new URL(dsUrl);
  let p = u.pathname;
  if (dsPrefix && (p === dsPrefix || p.startsWith(dsPrefix + "/"))) {
    p = p.slice(dsPrefix.length) || "/";
  }
  return process.env.DS_INTERNAL + p + (u.search || "");
}

// Steht ein Reverse Proxy davor? Dann darf Express X-Forwarded-Proto/-For
// glauben — und nur dann. Ohne Proxy waeren diese Kopfzeilen frei erfunden:
// jeder Absender koennte sich eine beliebige IP andichten (und damit die
// Anmeldebremse umgehen) oder eine sichere Verbindung vortaeuschen.
// Wert: Anzahl der vertrauenswuerdigen Zwischenstationen (hinter einem nginx
// auf demselben Rechner also 1), leer/0 = keiner.
const trustProxy = Math.max(0, parseInt(process.env.TRUST_PROXY, 10) || 0);

// Admin-Zugaenge nur aus dem Heimnetz? Standard AUS — wer das einschaltet,
// ohne die Zonen im nginx zu setzen, sperrt seine Admins aus der Oberflaeche
// aus (Notausgang bleibt manage.js auf dem Server). Also: erst nginx, dann
// diesen Schalter. Wie die Zone bestimmt wird, steht in zone.js.
const adminLanOnly = /^(1|true|yes|on)$/i.test(process.env.ADMIN_LAN_ONLY || "");

// Zweite Stufe fuer Admins ERZWINGEN? Standard aus. Aus heisst nicht "geht
// nicht": Einrichten kann jeder Admin jederzeit, und wer eingerichtet hat,
// muss den Code auch immer eingeben. Der Schalter entscheidet nur, ob ein
// Admin OHNE zweite Stufe noch hereinkommt.
const admin2fa = /^(1|true|yes|on)$/i.test(process.env.ADMIN_2FA || "");

module.exports = {
  BASE: base,
  TRUST_PROXY: trustProxy,
  ADMIN_LAN_ONLY: adminLanOnly,
  ADMIN_2FA: admin2fa,
  DOCS: "/data/documents",                        // Wurzel der Nutzer-Dateien
  // Wurzel der geteilten Bibliothek. Der Host-Pfad steht in der .env
  // (SHARED_LIB) und wird von docker-compose NUR LESEND (:ro) hierher
  // eingehaengt — die Bibliothek gehoert nicht Relay, sie wird nur gezeigt.
  LIB_DIR: "/data/library",
  // derselbe Host-Pfad im Klartext, ausschliesslich fuer den Hinweis im
  // Admin-Dialog ("ist ueberhaupt eine Bibliothek konfiguriert?").
  SHARED_LIB: process.env.SHARED_LIB || "",
  STATE_DIR: process.env.STATE_DIR || "/data/state", // Nutzerdatenbank + Avatare
  // Arbeitsablage fuer Dateien, die Relay nur voruebergehend haelt (scratch.js).
  // BEWUSST eine eigene Wurzel neben DOCS und STATE_DIR: was hier liegt, gehoert
  // niemandem dauerhaft, darf nicht in der Dateiliste auftauchen und nicht ins
  // Backup (das spiegelt DOCS/ und STATE_DIR/ — diesen Pfad sieht es nie).
  SCRATCH_DIR: process.env.SCRATCH_DIR || "/data/scratch",
  BACKUP_DIR: "/data/backup",                     // Ziel fuer "Backup ausfuehren" (rsync)
  PUBLIC_DS: publicDs,
  DS_DURCHREICHEN: dsDurchreichen,
  DS_PREFIX: dsPrefix,
  dsHerkunft,
  dsFetchUrl,
  HOST_INTERNAL: process.env.HOST_INTERNAL,       // DocumentServer -> uns
  DS_INTERNAL: process.env.DS_INTERNAL,           // uns -> DocumentServer (Cache)
  JWT_SECRET: process.env.JWT_SECRET,             // Euro-Office-Config/Callback signieren
  FILE_SECRET: process.env.FILE_SECRET,           // signierte /files-Links
  SESSION_SECRET: process.env.SESSION_SECRET,     // signiert Login-Session-Cookies
  APP_NAME: process.env.INSTANCE_NAME || "Relay", // Anzeigename der Instanz in der UI
  // harte Obergrenze fuer Dateien insgesamt (Datei-API-Upload; der
  // DocumentServer bekommt denselben Wert als maxDownloadBytes — relay-entry.sh)
  MAX_FILE_MB: maxFileMb,
  // maximale Groesse fuer Browser-Uploads in MB (Client prueft VOR dem Upload,
  // der Server setzt es durch); nie groesser als die harte Obergrenze
  MAX_UPLOAD_MB: Math.min(Math.max(1, parseInt(process.env.MAX_UPLOAD_MB, 10) || 128), maxFileMb),
  VERSION: require("./package.json").version,     // Relay-Version, in der UI sichtbar
  // Editor-Theme, das jeder Editor-Start bekommt (uiTheme in der Config;
  // edit.js setzt zusaetzlich die im Browser gespeicherte Wahl hart darauf).
  // "theme-white" = "Modern Hell" in der Editor-Oberflaeche.
  EDITOR_THEME: process.env.EDITOR_THEME || "theme-white",

  // circle — der Messenger, der hinter /circle/ laeuft (circle.js).
  // Ohne CIRCLE_SECRET bleibt er aus: kein Proxy, keine interne Schnittstelle.
  // Das Geheimnis beweist circle, dass eine Anfrage von UNS kommt (und uns,
  // dass eine Frage an die interne Schnittstelle von circle kommt).
  CIRCLE_SECRET: process.env.CIRCLE_SECRET || "",
  CIRCLE_URL: process.env.CIRCLE_URL || "http://circle:8090",                   // Browser-Verkehr
  CIRCLE_INTERNAL_URL: process.env.CIRCLE_INTERNAL_URL || "http://circle:8091", // "Verzeichnis neu laden"
  // Port der internen Schnittstelle (internal.js). Wird NICHT nach aussen
  // veroeffentlicht — nur circle im Docker-Netz erreicht ihn.
  INTERNAL_PORT: parseInt(process.env.INTERNAL_PORT, 10) || 5002,

  // Dateiendung -> Euro-Office-Dokumenttyp
  DOCTYPE: {
    docx: "word", doc: "word", odt: "word", rtf: "word", txt: "word",
    xlsx: "cell", xls: "cell", ods: "cell", csv: "cell",
    pptx: "slide", ppt: "slide", odp: "slide",
    pdf: "pdf", // Ansicht im Euro-Office-PDF-Viewer; Upload ja, Erstellen nein
  },

  // Bilddateien: Endung -> MIME-Typ. Bewusst eine WHITELIST mit festen Typen —
  // ausgeliefert wird nur mit genau diesem Content-Type plus nosniff, damit
  // eine als .png getarnte HTML-Datei nicht doch als Seite ausgefuehrt wird.
  // SVG fehlt absichtlich: es ist XML und kann Skripte enthalten, die im
  // Browser unter UNSERER Herkunft liefen (siehe routes/images.js).
  IMAGE_TYPES: {
    png: "image/png",
    jpg: "image/jpeg", jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
  },

  // Videodateien: Endung -> MIME-Typ. Wie IMAGE_TYPES eine WHITELIST — der
  // Content-Type kommt NIE aus der Datei selbst, und zusammen mit nosniff kann
  // eine als .mp4 getarnte HTML-Datei nicht als Seite ausgefuehrt werden.
  // Abgespielt wird mit dem eingebauten <video> des Browsers, ganz ohne
  // Bibliothek; mkv/avi sind mit aufgefuehrt, weil sie in Filmsammlungen die
  // Regel sind — ob der Browser sie kann, haengt am Codec (der Dialog faengt
  // den Fehlschlag ab und bietet stattdessen das Herunterladen an).
  VIDEO_TYPES: {
    mp4: "video/mp4", m4v: "video/mp4",
    webm: "video/webm",
    ogv: "video/ogg",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
  },

  // Tondateien: Endung -> MIME-Typ. Wieder eine WHITELIST aus denselben
  // Gruenden wie oben — der Content-Type kommt nie aus der Datei.
  // Anders als bei Video ist hier kaum mit Fehlschlaegen zu rechnen: MP3,
  // AAC/M4A, Ogg/Opus, FLAC und WAV spielt praktisch jeder Browser von sich
  // aus. Ton braucht darum KEINE Umwandlung, es fehlte nur die Kategorie.
  // ogg gilt als TON: die Videovariante heisst .ogv und steht oben.
  AUDIO_TYPES: {
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
    flac: "audio/flac",
    wav: "audio/wav",
  },

  // leere Vorlagen (im Image mitgeliefert) fuer "Neue Datei"
  BLANKS: {
    docx: "/app/blank/blank.docx",
    xlsx: "/app/blank/blank.xlsx",
    pptx: "/app/blank/blank.pptx",
  },
};
