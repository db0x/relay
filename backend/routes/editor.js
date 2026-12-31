// Euro-Office-Anbindung: Editor-Seite (/edit), signierte Datei-Links (/files)
// und der Speicher-Callback des DocumentServers (/callback).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");

const users = require("../users");
const avatars = require("../avatars");
const library = require("../library");
const scratch = require("../scratch");
const { accessFor } = require("../access");
const { secureName, secureFilename, encPath, securePath, dirFor, pathFor, walkFiles } = require("../storage");
const { editorTheme } = require("../theme");
const { PUBLIC_DS, HOST_INTERNAL, DS_INTERNAL, JWT_SECRET, FILE_SECRET, DOCTYPE, BASE, EDITOR_THEME, dsFetchUrl, dsHerkunft } = require("../config");
const { loginRequired } = require("./auth");
const { formatSize, formatDate } = require("../format");

const router = express.Router();

// Key des aktuell offenen Editors pro (uid/fid). Beim /edit gesetzt, vom /forcesave
// (routes/api.js) gebraucht: das forcesave-Kommando an den DocumentServer verlangt
// exakt den document.key der laufenden Session (haengt an der mtime beim Oeffnen und
// laesst sich spaeter nicht rekonstruieren). In-Memory reicht fuers Familien-Setup;
// nach einem Backend-Neustart faellt der Desktop-Client automatisch auf sein
// Polling zurueck (forcesave meldet dann "no-session").
const activeEditorKey = new Map();

// Forcesave: den DocumentServer bitten, die offene Session SOFORT zu speichern,
// statt auf seine Karenz nach dem Verbindungsabbau zu warten.
//
// Die Logik stand frueher in routes/api.js (nur fuer den Desktop-Client per
// Token). Seit der Editor auch in einem Dialog laeuft, braucht sie ein zweiter
// Aufrufer — und zwar mit SITZUNG statt Token, denn im Dialog schliesst ein
// angemeldeter Nutzer, der die Datei auch nur freigegeben bekommen haben kann.
// Darum liegt sie jetzt hier, bei activeEditorKey, und beide Routen rufen sie.
//
// Rueckgabe (wie bisher):
//   { saved:true }                -> es gab Aenderungen, ein status-6-Callback
//                                    schreibt die Datei gleich
//   { saved:false, no-changes }   -> nichts geaendert
//   { saved:false, no-session }   -> kein Key bekannt (z.B. nach Neustart)
// Ein Kommando an den CommandService des DocumentServers. Antwort ist das
// geparste JSON oder null (nicht erreichbar, Frist abgelaufen, kein JSON).
// FRIST: der Aufrufer sitzt in einem Web-Request. Ein DocumentServer, der
// nicht antwortet, darf weder das Oeffnen noch das Schliessen eines Dokuments
// haengen lassen — beides hat einen Rueckfall, der ohne die Antwort auskommt.
function dsKommando(cmd, frist = 5000) {
  return new Promise((fertig) => {
    const body = JSON.stringify({ ...cmd, token: jwt.sign(cmd, JWT_SECRET) });
    // Ohne DS_INTERNAL (Fehlkonfiguration) waere das eine ungueltige Adresse —
    // der Wurf im Promise wurde zur unbehandelten Ablehnung und riss den
    // ganzen Prozess mit. Das Versprechen oben gilt: nicht erreichbar -> null.
    let u;
    try { u = new URL(`${DS_INTERNAL}/coauthoring/CommandService.ashx`); }
    catch (e) { return fertig(null); }
    const dreq = http.request(
      { hostname: u.hostname, port: u.port || 80, path: u.pathname, method: "POST",
        timeout: frist,
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } },
      (dres) => {
        const chunks = [];
        dres.on("data", (c) => chunks.push(c));
        dres.on("end", () => {
          try { fertig(JSON.parse(Buffer.concat(chunks).toString())); }
          catch (e) { fertig(null); }
        });
      }
    );
    dreq.on("timeout", () => { dreq.destroy(); fertig(null); });
    dreq.on("error", () => fertig(null));
    dreq.write(body);
    dreq.end();
  });
}

// Sitzt gerade JEMAND an diesem Key?
//
// Entscheidend ist die Nutzerliste, NICHT der Fehlercode. Nachgemessen gegen
// DS 9.4.0.129:
//   unbekannter Key      -> {"key":"…","error":1}
//   offenes Dokument     -> {"key":"…","error":0,"users":["…"]}
//   ALLE wieder raus     -> {"key":"…","error":0,"users":[]}
// "error: 0" heisst also nur "der DocumentServer kennt dieses Dokument" — das
// bleibt es auch nach dem letzten Teilnehmer, solange sein Cache den Eintrag
// haelt. Wer darauf hin den alten Key wiederverwendete, bekaeme den CACHE des
// DocumentServers statt der Datei auf Platte: ein zwischenzeitlicher Upload
// oder eine Wiederherstellung aus dem Backup waere unsichtbar.
async function sitzungLaeuft(key) {
  const a = await dsKommando({ c: "info", key });
  return !!a && a.error === 0 && Array.isArray(a.users) && a.users.length > 0;
}

function forcesave(uid, fid) {
  const key = activeEditorKey.get(`${uid}/${fid}`);
  if (!key) return Promise.resolve({ saved: false, reason: "no-session" });
  return dsKommando({ c: "forcesave", key }).then((a) => {
    if (!a) return { saved: false, reason: "unreachable" };
    // 0 = forcesave gestartet; 4 = nichts zu speichern; sonst DS-Fehler.
    if (a.error === 0) return { saved: true };
    if (a.error === 4) return { saved: false, reason: "no-changes" };
    return { saved: false, reason: "ds-error", error: a.error };
  });
}

// Besitzer ist Teil der Signatur: ein Link fuer Nutzer A oeffnet nie Dateien von B
function fileToken(uid, fid, expires) {
  return crypto.createHmac("sha256", FILE_SECRET)
    .update(`${uid}:${fid}:${expires}`).digest("base64url");
}

// Dasselbe fuer die Arbeitsablage. Wieder ein eigener Namensraum: eine
// Kennung aus der Arbeitsablage darf nie als Nutzerdatei- oder
// Bibliotheks-Link durchgehen. Der Besitzer steht mit in der Signatur, damit
// ein Link fuer A nie eine Arbeitskopie von B oeffnet.
function scratchFileToken(besitzer, kennung, expires) {
  return crypto.createHmac("sha256", FILE_SECRET)
    .update(`scratch:${besitzer}:${kennung}:${expires}`).digest("base64url");
}

// Dasselbe fuer die Bibliothek. Eigener Namensraum ("lib") in der Signatur:
// ein Bibliotheks-Link darf nie als Nutzerdatei-Link durchgehen und umgekehrt —
// die Pfade koennten sich sonst ueberschneiden.
function libFileToken(rel, expires) {
  return crypto.createHmac("sha256", FILE_SECRET)
    .update(`lib:${rel}:${expires}`).digest("base64url");
}

// Gueltigkeitsdauer der signierten Links (der DocumentServer holt die Datei
// damit ohne Login-Cookie)
const LINK_STUNDEN = 12;

// Soll der Editor in seiner MOBILEN Fassung starten?
//
// Der DocumentServer bringt eigene, beruehrungstaugliche Editoren mit
// (web-apps/apps/*/mobile, Framework7) — aber `api.js` erkennt das Geraet
// NICHT von selbst, nachgemessen: dort steht keine Zeile, die den User-Agent
// oder Beruehrungsfaehigkeiten auswertet. Wer `type` nicht setzt, bekommt
// immer die Desktop-Fassung.
//
// Entschieden wird im BROWSER und in der Adresse weitergereicht (`?m=1`),
// nicht serverseitig am User-Agent:
//   - User-Agent-Raten ist seit Jahren unzuverlaessig (Tablets, Desktop-Modus,
//     Voltage mit eigener Kennung — siehe [[voltage-relay]]),
//   - die Config ist JWT-SIGNIERT, der Wert muss also VOR dem Signieren
//     feststehen; im Browser nachtraeglich zu biegen bricht die Signatur,
//   - und `(pointer: coarse)` im Browser weiss es ohnehin genauer als jede
//     Zeichenkette.
// Die Oberflaeche haengt das Kuerzel an, wenn sie den Editor oeffnet.
function willMobil(req) {
  return req.query.m === "1";
}

// Vergroesserung der BEDIENELEMENTE (`?z=125` usw.), gewaehlt in der Kopfleiste
// der Dokument-Ansicht und je Geraet gemerkt (js/files/editor-view.js).
//
// Euro-Office hat dafuer keine eigene Einstellung — es richtet sich nach dem
// devicePixelRatio. Den hebt js/edit.js per CSS-`zoom` auf dem Editor an; dann
// zeichnet der Editor seine Leisten wie auf einem hochaufloesenden Schirm:
// groesser UND scharf. Nur waechst dabei das Dokument mit. Das gleicht der
// Start-Zoom hier aus: bei 125 % Bedienung startet das Dokument mit 80 % und
// erscheint damit genau so gross wie vorher.
// Er muss in der signierten Config stehen, darum wie `m` ueber die Adresse.
const BEDIEN_ZOOM = [100, 110, 125, 150, 175, 200];
function bedienZoom(req) {
  const z = parseInt(req.query.z, 10);
  return BEDIEN_ZOOM.includes(z) ? z : 100;
}
// Start-Zoom des Dokuments; ohne Vergroesserung bleibt es bei der Vorgabe
function dokumentZoom(req) {
  const z = bedienZoom(req);
  return z === 100 ? {} : { zoom: Math.round(10000 / z) };
}

// Oben links im Editor zeigt Euro-Office sein eigenes Dokumenttyp-Symbol.
// Stattdessen Relays Symbol fuer diese Endung — dasselbe wie in der
// Dateiliste (mimeicons.js ueber /fileicon/<endung>). Absolute Adresse: der
// Editor laeuft je nach Setup auf eigener Herkunft. url "" = kein Link (sonst
// fuehrt ein Klick darauf den Editor-iframe auf die Seite des Herstellers).
function relayLogo(req, ext) {
  const bild = `${req.protocol}://${req.get("host")}${BASE}/fileicon/${encodeURIComponent(ext || "bin")}`;
  return { logo: { image: bild, imageDark: bild, imageLight: bild, url: "" } };
}

// Namen und Avatare, die der Editor braucht — als { avatarUrl, teilnehmer }.
//
// WOFUER GENAU: Der Editor fragt ueber onRequestUsers (js/edit.js) Name und
// Bild zu NUTZER-IDs nach, die er im DOKUMENT findet. Das betrifft nicht nur
// die, die gerade mitschreiben, sondern vor allem KOMMENTARE, nachverfolgte
// Aenderungen und die Versionshistorie — die stehen in der Datei und stammen
// aus der Vergangenheit. Bleibt die Liste leer, findet der Editor zu keiner
// ID etwas und malt statt des Avatars den Anfangsbuchstaben in einen Kreis.
//
// Absolute, signierte Avatar-URLs: der Editor-iframe laeuft je nach Setup auf
// fremder Origin (Port-Setup), dorthin schickt der Browser keine
// Sitzungs-Cookies. Der Host kommt aus dem Request — darueber hat der Browser
// uns ja erreicht.
//
// Ohne Admins: die bearbeiten keine Dokumente, sollen aber vor allem nicht in
// einer Liste stehen, die im Quelltext JEDER Editor-Seite steht — sonst waeren
// alle Verwaltungszugaenge fuer jeden Angemeldeten einsehbar.
function editorNutzer(req, exp) {
  const pub = `${req.protocol}://${req.get("host")}`;
  const avatarUrl = (u) => (avatars.has(u) ? pub + avatars.signedUrl(u, exp) : undefined);
  const teilnehmer = users.listUsers().filter((u) => !u.is_admin && !u.media_only).map((u) => ({
    id: u.username, name: u.display_name, image: avatarUrl(u.username),
  }));
  return { avatarUrl, teilnehmer };
}

// Dateiansicht fuer Formate ohne Editor: Icon, Name, Groesse, Datum, Knopf.
// Laeuft im selben Rahmen wie die Editoren (Ansicht #editor-win), also eine
// eigene kleine Seite mit Bootstrap und Relays Darstellung (hell/dunkel).
function dateiAnsicht(req, res, uid, fid) {
  const p = pathFor(uid, fid);
  let st;
  try { st = fs.statSync(p); } catch { return res.sendStatus(404); }
  if (!st.isFile()) return res.sendStatus(404);
  const name = path.basename(fid);
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  res.render("datei", {
    name,
    ext: ext.toUpperCase(),
    groesse: formatSize(st.size, req.lang),
    geaendert: formatDate(st.mtimeMs, req.lang),
    icon: `${BASE}/fileicon/${encodeURIComponent(ext || "bin")}`,
    download: `${BASE}/download/${encodeURIComponent(uid)}/${encPath(fid)}`,
    vonName: uid === req.session.user ? "" : ((users.get(uid) || {}).display_name || uid),
  });
}

// Datei aus dem Chat (scratch.js, `ansicht`). Unter /edit/, weil Voltage nur
// solchen Adressen ein eigenes Fenster gibt, und mit der Endung am Schluss,
// weil es daran die App waehlt. "~chat" kann kein Nutzername sein (secureName).
// Der echte Dateiname fehlt mit Absicht: er stuende sonst in den Protokollen.
router.get("/edit/~chat/:kennung/:datei", loginRequired, arbeitskopieSeite);

// Bibliothek, aus demselben Grund unter /edit/: ein PDF von dort soll aufgehen
// wie jedes andere, in Voltage also im eigenen Fenster. /lib/edit ist die
// fruehere Adresse und bleibt fuer Lesezeichen gueltig.
router.get(["/edit/~lib/*", "/lib/edit/*"], loginRequired, bibliothekSeite);

router.get("/edit/:owner/*", loginRequired, async (req, res) => {
  const uid = req.params.owner, fid = req.params[0];
  const acc = accessFor(req.session.user, uid, fid);
  if (!acc) return res.sendStatus(404);
  const ext = fid.split(".").pop().toLowerCase();
  // Nur Formate, die Euro-Office ueberhaupt oeffnet. Frueher gab es fuer JEDE
  // vorhandene Datei einen Editor — und damit auch einen signierten /files-Link
  // auf beliebige Inhalte. Alles andere (zip, exe, ...) bekommt eine schlichte
  // Dateiansicht mit Herunterladen — kein DS, kein Token, nur der normale
  // /download-Weg mit Sitzungspruefung.
  if (!DOCTYPE[ext]) return dateiAnsicht(req, res, uid, fid);
  // PDFs sind reine Ansicht (Viewer): kein Bearbeiten, kein Speichern-Callback —
  // unabhaengig davon, ob Besitzer oder Freigabe mit Bearbeiten-Recht
  const canEdit = (acc === "owner" || acc === "edit") && ext !== "pdf";
  const p = pathFor(uid, fid);
  const mtime = Math.floor(fs.statSync(p).mtimeMs / 1000);
  // signierter Download-Link, damit nur vom Backend ausgegebene URLs ziehen
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  // BASE auch hier: die Routen sind unter BASE gemountet, auch fuer den
  // internen Direktzugriff des DocumentServers (der laeuft NICHT ueber nginx)
  const src = `${HOST_INTERNAL}${BASE}/files/${encodeURIComponent(uid)}/${encPath(fid)}`
    + `?expires=${exp}&token=${fileToken(uid, fid, exp)}`;
  // fid als kurzer Hash: der Key erlaubt kein "/", und Pfad + Nutzer + mtime
  // koennten die 128-Zeichen-Grenze des DocumentServers sprengen
  const fidHash = crypto.createHash("sha256").update(fid).digest("hex").slice(0, 16);
  // Retry nach einem Ladehaenger (edit.js haengt "?relay-retry" an): FRISCHER,
  // einmaliger Key -> umgeht den evtl. kaputten DS-Cache/Session-Zustand des
  // normalen mtime-Keys. Erst nach dem ~5s-Speicherfenster (Watchdog wartet
  // laenger) -> die Datei hat dann den aktuellen Stand, kein Datenverlust.
  const retrySuffix = req.query["relay-retry"] ? "-r" + crypto.randomBytes(4).toString("hex") : "";
  const { avatarUrl, teilnehmer } = editorNutzer(req, exp);
  const mobil = willMobil(req);
  // --- Dokument-Key ----------------------------------------------------
  // Grundform: Nutzer + Datei + mtime. Gleichzeitige Editoren bekommen so
  // denselben Key und teilen die DS-Sitzung (Co-Editing); nach einem Speichern
  // aendert er sich, damit der DS die neue Fassung laedt statt seiner alten.
  //
  // ABER: seit der Editor bei Strg+S durchschlaegt (customization.forcesave,
  // Callback-Status 6) und der DocumentServer zusaetzlich alle fuenf Minuten
  // von sich aus speichert (autoAssembly in documentserver/local.json),
  // aendert sich die mtime MITTEN IN EINER LAUFENDEN SITZUNG. Wer danach
  // dieselbe Datei oeffnete, bekam einen anderen Key — also eine ZWEITE,
  // unabhaengige Sitzung auf derselben Datei. Beide sahen einander nicht, und
  // wer zuletzt speicherte, ueberschrieb den anderen. Genau das Gegenteil von
  // Co-Editing.
  //
  // Darum: existiert zu dieser Datei noch eine LEBENDE Sitzung, wird deren Key
  // uebernommen. Die Pruefung fragt den DS ("info"), statt activeEditorKey zu
  // glauben — die Map merkt sich nur den zuletzt ausgegebenen Key und wird nie
  // geleert. Blind wiederverwendet lieferte sie nach dem Ende einer Sitzung
  // den DS-CACHE statt der Datei auf Platte, und ein zwischenzeitlicher Upload
  // waere unsichtbar.
  // Beim Retry (?relay-retry) bleibt es ausdruecklich beim frischen Key: dort
  // ist die alte Sitzung ja gerade das Problem (siehe oben).
  const mtimeKey = `${secureName(uid)}-${fidHash}-${mtime}${retrySuffix}`;
  let key = mtimeKey;
  if (!retrySuffix) {
    const offen = activeEditorKey.get(`${uid}/${fid}`);
    if (offen && offen !== mtimeKey && await sitzungLaeuft(offen)) key = offen;
  }

  const config = {
    document: {
      fileType: ext,
      key,
      title: path.basename(fid),
      url: src,
      // Nur-Lesen-Freigaben: der DocumentServer erzwingt das, weil die ganze
      // Config JWT-signiert ist und clientseitig nicht manipuliert werden kann
      permissions: { edit: canEdit, download: true, print: true, comment: canEdit },
    },
    documentType: DOCTYPE[ext] || "word",
    // "mobile" laedt die beruehrungstaugliche Fassung des Editors und setzt
    // den iframe auf position:fixed (api.js). Ohne Angabe: Desktop.
    type: mobil ? "mobile" : "desktop",
    editorConfig: {
      mode: canEdit ? "edit" : "view",
      lang: req.lang,
      region: res.locals.locale,
      callbackUrl: `${HOST_INTERNAL}${BASE}/callback/${encodeURIComponent(uid)}/${encPath(fid)}`,
      // id = EINGELOGGTER Nutzer (nicht der Datei-Besitzer!) — sonst waeren
      // beim Co-Editing einer Freigabe beide Teilnehmer dieselbe Person
      user: { id: req.session.user, name: req.session.name, image: avatarUrl(req.session.user) },
      // uiTheme/tabStyle sind nur Startwerte (eine im Browser gespeicherte
      // Wahl gewinnt) — edit.js ueberschreibt den Speicher deshalb bei jedem Start
      customization: {
        forcesave: true, autosave: true,
        uiTheme: editorTheme(req),
        features: { tabStyle: "fill" },
        ...dokumentZoom(req),
        ...relayLogo(req, ext),
        // Auf dem Telefon startet der Editor sonst im LESEMODUS
        // (forceView ist dort standardmaessig an). Wer eine Datei zum
        // Bearbeiten oeffnet, will nicht erst einen Modus umschalten —
        // und ob er ueberhaupt darf, steht schon in `permissions`.
        mobile: { forceView: !canEdit },
      },
    },
  };
  config.token = jwt.sign(config, JWT_SECRET, { algorithm: "HS256", noTimestamp: true });
  // Session-Key merken, damit /forcesave ihn spaeter dem DocumentServer geben kann.
  activeEditorKey.set(`${uid}/${fid}`, config.document.key);
  // "<" escapen: die JSONs landen roh in <script>-Tags der Editor-Seite —
  // ein "</script>" in einem Anzeigenamen darf dort nicht ausbrechen
  const embed = (o) => JSON.stringify(o).replace(/</g, "\\u003c");
  res.render("edit", {
    ds_api: `${PUBLIC_DS}/web-apps/apps/api/documents/api.js`,
    config: embed(config),
    usersJson: embed(teilnehmer),
    // fuer edit.js: Editor-Einstellungen liegen im localStorage der DS-Origin —
    // nur wenn sie mit unserer identisch ist (nginx-Setup), kann er sie setzen
    dsOrigin: dsHerkunft(req),
    zoom: bedienZoom(req),            // js/edit.js vergroessert damit die Bedienelemente
    theme: editorTheme(req),
  });
});

// Speichern erzwingen aus der Oberflaeche: der Editor-Dialog ruft das beim
// Schliessen (js/files/editor-view.js). Anders als /api/files/*/forcesave
// laeuft es ueber die SITZUNG — und deshalb muss hier geprueft werden, ob der
// Angemeldete diese Datei ueberhaupt bearbeiten darf. Ohne die Pruefung
// koennte jeder das Speichern fremder Sitzungen ausloesen.
router.post("/forcesave/:owner/*", loginRequired, async (req, res) => {
  const uid = req.params.owner, fid = req.params[0];
  const acc = accessFor(req.session.user, uid, fid);
  if (acc !== "owner" && acc !== "edit") return res.sendStatus(403);
  res.json(await forcesave(uid, fid));
});

// Kompatibilitaet fuer Voltage: die aeltere URL-Form ohne Besitzer
// (/edit/<datei>) meint die eigene Datei — Voltage kennt keinen Nutzernamen,
// nur den Dateinamen. Wer angemeldet ist, sagt die Sitzung; nicht Angemeldete
// schickt loginRequired auf /login?next=, und nach dem Anmelden geht es hier
// weiter.
//
// Frueher stand davor ein Token-Bootstrap: Voltage schickte sein API-Token,
// daraus wurde eine Sitzung gebaut. Das ist mit dem Token entfallen — die App
// meldet sich jetzt einmal ganz normal im eigenen Fenster an und behaelt die
// Sitzung im Profil.
//
// Liegt die Datei inzwischen in einem Unterordner, wird sie ueber den
// Dateinamen gesucht — bei genau einem Treffer wird dorthin umgeleitet.
// Muss NACH /edit/:owner/* stehen; greift nur bei einem einzigen Segment.
router.get("/edit/:fid", loginRequired, (req, res) => {
  const me = req.session.user;
  const fid = req.params.fid;
  if (secureFilename(fid) !== fid) return res.sendStatus(404);
  const hits = walkFiles(dirFor(me)).filter((p) => path.basename(p) === fid);
  const target = hits.includes(fid) ? fid : (hits.length === 1 ? hits[0] : null);
  if (!target) return res.sendStatus(404);
  res.redirect(`${BASE}/edit/${encodeURIComponent(me)}/${encPath(target)}`);
});

// --- Bibliothek: Dokumente ANSEHEN --------------------------------------
// Dieselbe Euro-Office-Ansicht wie fuer eigene Dateien, aber ohne jeden Weg
// zurueck: Ansichtsmodus, keine Bearbeitungsrechte und vor allem KEIN
// callbackUrl — waere er da, koennte der DocumentServer die Datei
// zurueckschreiben. Die Bibliothek wird nur gelesen; sie ist ausserdem
// schreibgeschuetzt eingehaengt, ein Schreibversuch scheiterte also ohnehin.
//
// Adresse /edit/~lib/<pfad>, eingetragen weiter oben VOR /edit/:owner/*.
// Die Tilde, weil "lib" ein zulaessiger Nutzername waere.
function bibliothekSeite(req, res) {
  const rel = req.params[0];
  if (!library.mayRead(req.session.user, rel)) return res.sendStatus(404);
  const abs = library.absOf(rel);
  if (!abs || library.isDir(abs)) return res.sendStatus(404);
  const ext = (rel.split(".").pop() || "").toLowerCase();
  // wie bei den Nutzerdateien: nur Formate, die Euro-Office oeffnet — sonst
  // gaebe es einen signierten Link auf beliebige Inhalte
  if (!DOCTYPE[ext]) return res.sendStatus(404);

  const mtime = Math.floor(fs.statSync(abs).mtimeMs / 1000);
  const exp = Math.floor(Date.now() / 1000) + LINK_STUNDEN * 3600;
  const src = `${HOST_INTERNAL}${BASE}/lib/files/${encPath(rel)}`
    + `?expires=${exp}&token=${libFileToken(rel, exp)}`;
  const relHash = crypto.createHash("sha256").update(rel).digest("hex").slice(0, 16);
  const config = {
    document: {
      fileType: ext,
      // "lib-" im Key: Bibliothek und Nutzerdateien duerfen sich im Cache des
      // DocumentServers nicht vermischen
      key: `lib-${relHash}-${mtime}`,
      title: path.basename(rel),
      url: src,
      permissions: { edit: false, download: true, print: true, comment: false },
    },
    documentType: DOCTYPE[ext] || "word",
    // Dieselbe Weiche wie bei den Nutzerdateien (siehe willMobil): ein
    // Hoerbuch-Begleitheft oder ein Arbeitsblatt aus der Bibliothek wird
    // unterwegs genauso gelesen wie ein eigenes Dokument.
    type: willMobil(req) ? "mobile" : "desktop",
    editorConfig: {
      mode: "view",
      lang: req.lang,
      region: res.locals.locale,
      user: { id: req.session.user, name: req.session.name },
      customization: {
        uiTheme: editorTheme(req),
        features: { tabStyle: "fill" },
        ...dokumentZoom(req),
        ...relayLogo(req, ext),
        // Hier IMMER true, anders als bei den Nutzerdateien: die Bibliothek
        // ist schreibgeschuetzt eingehaengt und hat keinen callbackUrl —
        // ein Bearbeitungsmodus waere ein Versprechen, das niemand einloest.
        mobile: { forceView: true },
      },
    },
  };
  config.token = jwt.sign(config, JWT_SECRET, { algorithm: "HS256", noTimestamp: true });
  const embed = (o) => JSON.stringify(o).replace(/</g, "\\u003c");
  res.render("edit", {
    ds_api: `${PUBLIC_DS}/web-apps/apps/api/documents/api.js`,
    config: embed(config),
    // Leere Teilnehmerliste: hier wird nichts gemeinsam bearbeitet, also
    // braucht der Editor keine Namen — und sie stehen dann auch nicht im
    // Quelltext der Seite.
    usersJson: embed([]),
    dsOrigin: dsHerkunft(req),
    zoom: bedienZoom(req),            // js/edit.js vergroessert damit die Bedienelemente
    theme: editorTheme(req),
  });
}


// --- Arbeitsablage: eine Datei bearbeiten, die Relay nicht gehoert ------
// Voltage reicht eine Datei vom lokalen Rechner herauf (POST /api/scratch),
// bearbeitet sie hier und zieht sie beim Schliessen zurueck; danach wird die
// Arbeitskopie geloescht. Siehe scratch.js fuer das Warum.
//
// Eigener Pfad (/scratch/edit) statt /edit/...: die Arbeitsablage hat keinen
// Besitzer-plus-Pfad, sondern eine Kennung — und ein Nutzer namens "scratch"
// waere sonst nicht von ihr zu unterscheiden (dieselbe Ueberlegung wie bei
// /lib/edit).
//
// Zweiter Fall: eine Datei aus dem Chat, zum ANSEHEN (a.ansicht). Wie bei der
// Bibliothek ohne callbackUrl und ohne Bearbeiten. Ihre Adresse steht weiter
// oben (/edit/~chat/...).
router.get("/scratch/edit/:kennung", loginRequired, arbeitskopieSeite);

async function arbeitskopieSeite(req, res) {
  const me = req.session.user;
  const a = scratch.lies(me, req.params.kennung);
  // Eine fremde oder abgelaufene Kennung ist schlicht nicht da. 404 statt 403:
  // ob es sie gibt, geht niemanden etwas an.
  if (!a) return res.sendStatus(404);
  if (!DOCTYPE[a.ext]) return res.sendStatus(404);

  const mtime = Math.floor(fs.statSync(a.datei).mtimeMs / 1000);
  const exp = Math.floor(Date.now() / 1000) + LINK_STUNDEN * 3600;
  const { avatarUrl, teilnehmer } = editorNutzer(req, exp);
  const src = `${HOST_INTERNAL}${BASE}/scratch/files/${a.kennung}`
    + `?u=${encodeURIComponent(me)}&expires=${exp}&token=${scratchFileToken(me, a.kennung, exp)}`;

  // Key wie bei den Nutzerdateien, inklusive der Regel, dass eine LAUFENDE
  // Sitzung ihren Key behaelt (sonst spaltete jedes Durchschlag-Speichern die
  // Sitzung — ausfuehrlich begruendet bei /edit). Die Kennung ist bereits
  // eindeutig, ein Hash ueber den Namen waere hier ueberfluessig.
  const mtimeKey = `scratch-${a.kennung}-${mtime}`;
  let key = mtimeKey;
  const offen = activeEditorKey.get(`scratch:${me}/${a.kennung}`);
  if (offen && offen !== mtimeKey && await sitzungLaeuft(offen)) key = offen;

  const config = {
    document: {
      fileType: a.ext,
      key,
      // Der Name, unter dem die Datei beim Nutzer liegt — nicht die Kennung.
      title: a.name,
      url: src,
      // Die Kopie von Voltage entsteht, WEIL jemand sie bearbeiten will; die
      // aus dem Chat gehoert zu einer verschickten Nachricht.
      permissions: { edit: !a.ansicht, download: true, print: true, comment: !a.ansicht },
    },
    documentType: DOCTYPE[a.ext] || "word",
    type: willMobil(req) ? "mobile" : "desktop",
    editorConfig: {
      mode: a.ansicht ? "view" : "edit",
      lang: req.lang,
      region: res.locals.locale,
      ...(a.ansicht ? {} : { callbackUrl: `${HOST_INTERNAL}${BASE}/scratch/callback/${a.kennung}?u=${encodeURIComponent(me)}` }),
      user: { id: me, name: req.session.name, image: avatarUrl(me) },
      customization: {
        ...(a.ansicht ? { mobile: { forceView: true } } : { forcesave: true, autosave: true }),
        uiTheme: editorTheme(req),
        features: { tabStyle: "fill" },
        ...dokumentZoom(req),
        ...relayLogo(req, a.ext),
      },
    },
  };
  config.token = jwt.sign(config, JWT_SECRET, { algorithm: "HS256", noTimestamp: true });
  if (a.ansicht) scratch.geoeffnet(a.kennung);
  else activeEditorKey.set(`scratch:${me}/${a.kennung}`, config.document.key);

  const embed = (o) => JSON.stringify(o).replace(/</g, "\\u003c");
  res.render("edit", {
    ds_api: `${PUBLIC_DS}/web-apps/apps/api/documents/api.js`,
    config: embed(config),
    // Die Teilnehmerliste gehoert auch hierher — anfangs stand hier bewusst
    // eine leere, mit der Begruendung "an einer Arbeitskopie sitzt ja nur
    // einer". Das war ein Trugschluss: der Editor braucht die Liste nicht fuer
    // das gleichzeitige Schreiben, sondern um die NAMEN IM DOKUMENT
    // aufzuloesen — Kommentare, nachverfolgte Aenderungen, Versionshistorie.
    // Die stammen aus der Vergangenheit und kennen die Arbeitsablage nicht.
    // Mit der leeren Liste fand der Editor zu keiner ID etwas und zeichnete
    // statt der Avatare Buchstabenkreise (beobachtet an einem Kommentar von
    // Thomas mit Antwort von Maryna).
    usersJson: embed(teilnehmer),
    dsOrigin: dsHerkunft(req),
    zoom: bedienZoom(req),            // js/edit.js vergroessert damit die Bedienelemente
    theme: editorTheme(req),
    // js/edit.js meldet sich dort ab, wenn die Seite geht
    abmelden: a.ansicht ? `${BASE}/scratch/verlassen/${a.kennung}` : "",
  });
}

// Die Editor-Seite einer Ansichtskopie wurde verlassen (sendBeacon in edit.js).
router.post("/scratch/verlassen/:kennung", loginRequired, (req, res) => {
  scratch.verlassen(req.session.user, req.params.kennung);
  res.sendStatus(204);
});


// Forcesave fuer eine Arbeitskopie (Voltage ruft das beim Schliessen).
function forcesaveScratch(besitzer, kennung) {
  const key = activeEditorKey.get(`scratch:${besitzer}/${kennung}`);
  if (!key) return Promise.resolve({ saved: false, reason: "no-session" });
  return dsKommando({ c: "forcesave", key }).then((a) => {
    if (!a) return { saved: false, reason: "unreachable" };
    if (a.error === 0) return { saved: true };
    if (a.error === 4) return { saved: false, reason: "no-changes" };
    return { saved: false, reason: "ds-error", error: a.error };
  });
}

// Arbeitskopie fuer den DocumentServer. Wie /files und /lib/files: kein Login,
// es zaehlt allein die Signatur — und immer als ANHANG mit nosniff.
router.get("/scratch/files/:kennung", (req, res) => {
  const kennung = req.params.kennung;
  const besitzer = req.query.u || "";
  const exp = parseInt(req.query.expires, 10) || 0;
  const tok = req.query.token || "";
  const good = scratchFileToken(besitzer, kennung, exp);
  const ok = exp >= Math.floor(Date.now() / 1000)
    && tok.length === good.length
    && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(good));
  if (!ok) return res.sendStatus(403);
  const a = scratch.lies(besitzer, kennung);
  if (!a) return res.sendStatus(404);
  res.set("X-Content-Type-Options", "nosniff");
  res.download(a.datei, a.name);
});

// Speicher-Callback des DocumentServers fuer eine Arbeitskopie. Gleiche Regeln
// wie beim Callback der Nutzerdateien: JWT pflicht, und geschrieben wird NUR
// bei HTTP 200 — sonst landete eine Fehlerseite als Dateiinhalt.
router.post("/scratch/callback/:kennung", express.json(), (req, res) => {
  const kennung = req.params.kennung;
  const besitzer = req.query.u || "";
  let data = null;
  const auth = req.get("Authorization") || "";
  try {
    if (auth.startsWith("Bearer ")) {
      const dec = jwt.verify(auth.slice(7), JWT_SECRET);
      data = dec.payload || dec;
    } else if (req.body && req.body.token) {
      data = jwt.verify(req.body.token, JWT_SECRET);
    }
  } catch (e) { return res.sendStatus(403); }
  if (data === null) return res.sendStatus(403);
  if (!scratch.lies(besitzer, kennung)) return res.sendStatus(404);

  const status = data.status;
  // 2 = alle raus, speichern;  6 = ForceSave/Autosave waehrend Bearbeitung
  if (status === 2 || status === 6) {
    const fetchUrl = dsFetchUrl(data.url);
    http.get(fetchUrl, (r) => {
      if (r.statusCode !== 200) {
        r.resume();
        console.error("scratch-callback: DS-Download HTTP", r.statusCode, "-", fetchUrl);
        return res.json({ error: 1 });
      }
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        // Die Arbeitskopie kann inzwischen geloescht sein (Client war
        // schneller, oder der Waechter hat geraeumt). Dann ist nichts mehr zu
        // tun — error:0, sonst hielte der DocumentServer die Sitzung offen und
        // versuchte es endlos weiter.
        if (scratch.schreiben(besitzer, kennung, Buffer.concat(chunks))) res.json({ error: 0 });
        else { console.warn("scratch-callback: Arbeitskopie ist weg —", kennung); res.json({ error: 0 }); }
      });
    }).on("error", (e) => { console.error("scratch-callback fetch error:", e.message); res.json({ error: 1 }); });
    return;
  }
  res.json({ error: 0 });
});

// --- DocumentServer-Schnittstelle (kein Login-Cookie, daher signiert) ----

// Bibliotheksdatei fuer den DocumentServer. Wie /files: kein Login, es zaehlt
// allein die Signatur — und immer als ANHANG mit nosniff, damit ein
// weitergegebener Link keine Datei unter unserer Herkunft ausfuehren kann.
router.get("/lib/files/*", (req, res) => {
  const rel = req.params[0];
  const exp = parseInt(req.query.expires, 10) || 0;
  const tok = req.query.token || "";
  const good = libFileToken(rel, exp);
  const ok = exp >= Math.floor(Date.now() / 1000)
    && tok.length === good.length
    && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(good));
  if (!ok) return res.sendStatus(403);
  // Zweiter Boden: die Signatur allein wuerde auch einen Pfad AUSSERHALB der
  // Bibliothek beglaubigen, wenn er je einmal signiert wurde.
  const abs = library.absOf(rel);
  if (!abs || library.isDir(abs)) return res.sendStatus(404);
  res.set("X-Content-Type-Options", "nosniff");
  res.download(abs, path.basename(rel));
});
router.get("/files/:uid/*", (req, res) => {
  const uid = req.params.uid, fid = req.params[0];
  const exp = parseInt(req.query.expires, 10) || 0;
  const tok = req.query.token || "";
  const good = fileToken(uid, fid, exp);
  const ok = exp >= Math.floor(Date.now() / 1000) &&
    tok.length === good.length &&
    crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(good));
  if (!ok) return res.sendStatus(403);
  // Immer als ANHANG ausliefern, nie eingebettet: hier landen ungeprueft
  // hochgeladene Dateien, und diese Route braucht kein Login — es zaehlt nur
  // die Signatur. Ohne diese beiden Kopfzeilen liesse sich eine hochgeladene
  // HTML-Datei ueber einen weitergegebenen Link als Seite UNTER UNSERER
  // HERKUNFT ausfuehren (Sitzungsklau). Der DocumentServer stoert sich nicht
  // daran, er liest den Rumpf.
  res.set("X-Content-Type-Options", "nosniff");
  res.download(pathFor(uid, fid), path.basename(fid));
});

// Callback verlangt JWT (Body oder Authorization-Header) -> muss roh gelesen werden
router.post("/callback/:uid/*", express.json(), (req, res) => {
  const uid = req.params.uid, fid = req.params[0];
  let data = null;
  const auth = req.get("Authorization") || "";
  try {
    if (auth.startsWith("Bearer ")) {
      const dec = jwt.verify(auth.slice(7), JWT_SECRET);
      data = dec.payload || dec;
    } else if (req.body && req.body.token) {
      data = jwt.verify(req.body.token, JWT_SECRET);
    }
  } catch (e) {
    return res.sendStatus(403);
  }
  if (data === null) return res.sendStatus(403);

  if (securePath(fid) !== fid || fid === "") return res.sendStatus(403);

  const status = data.status;
  // 2 = alle raus, speichern;  6 = ForceSave/Autosave waehrend Bearbeitung
  if (status === 2 || status === 6) {
    const fetchUrl = dsFetchUrl(data.url); // Host->DS_INTERNAL, "/ds"-Praefix weg
    http.get(fetchUrl, (r) => {
      // KRITISCH: nur bei 200 speichern. Sonst (z.B. 404 "Cannot GET ...")
      // die Datei NICHT ueberschreiben — sonst landet die Fehlerseite als
      // Inhalt (Datenverlust). error:1 -> der DS behaelt die Session/versucht
      // erneut, der Inhalt geht nicht verloren.
      if (r.statusCode !== 200) {
        r.resume(); // Body verwerfen
        console.error("callback: DS-Download HTTP", r.statusCode, "-", fetchUrl);
        return res.json({ error: 1 });
      }
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        try {
          const p = pathFor(uid, fid);
          // Unterordner koennte waehrend der Session geloescht worden sein
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, Buffer.concat(chunks));
          res.json({ error: 0 });
        } catch (e) {
          console.error("callback save failed:", e.message);
          res.json({ error: 1 });
        }
      });
    }).on("error", (e) => { console.error("callback fetch error:", e.message); res.json({ error: 1 }); });
    return;
  }
  res.json({ error: 0 });
});

// willMobil/dokumentZoom/relayLogo auch fuer den PDF-Viewer der Notizen (routes/notes.js)
module.exports = { router, activeEditorKey, forcesave, forcesaveScratch, willMobil, dokumentZoom, relayLogo, bedienZoom };
