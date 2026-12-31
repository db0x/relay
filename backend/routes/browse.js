// Browser-UI: Startseite (Dateiliste mit Ordnernavigation) und alle
// Datei-/Ordner-Aktionen des eingeloggten Nutzers inkl. Freigaben.
const fs = require("fs");
const path = require("path");
const express = require("express");
const multer = require("multer");

const users = require("../users");
const avatars = require("../avatars");
const doclang = require("../doclang");
const settings = require("../settings");
const shares = require("../shares");
const notemeta = require("../notemeta");
const twofactor = require("../twofactor");
const protokoll = require("../eventlog");
const notifications = require("../notifications");
const noteicon = require("../noteicon");
const mimeicons = require("../mimeicons");
const texttypen = require("../texttypen");
const library = require("../library");
const mediathek = require("../mediathek");
const nurmedia = require("../nurmedia");
const circle = require("../circle");
const foldersort = require("../foldersort");
const vorschau = require("../vorschau");
const { accessFor } = require("../access");
const chatfiles = require("../chatfiles");
const { CHAT_DIR, secureFilename, securePath, encPath, dirFor, pathFor, walkDirs, walkFiles } = require("../storage");
const { BLANKS, BASE, DOCTYPE, IMAGE_TYPES, VIDEO_TYPES, AUDIO_TYPES, MAX_UPLOAD_MB } = require("../config");
const { formatDate, formatDay, formatRelative, formatDuration, formatSize, NOTE_RE, labelFromName } = require("../format");
const { loginRequired } = require("./auth");
const androidapp = require("./androidapp");

const router = express.Router();

// Obergrenze fuer die Anzahl Dateien je Upload-Vorgang. multer haelt sie im
// ARBEITSSPEICHER (memoryStorage) — das ist darum keine Bequemlichkeits-,
// sondern eine echte Grenze: 50 x MAX_UPLOAD_MB waeren im schlimmsten Fall
// mehrere Gigabyte. Wer mehr auf einmal braucht, laedt zweimal. Die
// Oberflaeche kennt den Wert ueber data-max-files und prueft schon vorab.
const MAX_UPLOAD_FILES = 50;

// Marke am ?p=-Parameter, die einen Pfad IN DER BIBLIOTHEK kennzeichnet
// ("?p=lib:Filme/2024"). Eigene Ordner und Bibliotheksordner teilen sich
// denselben Parameter — dadurch funktionieren Sortierlinks, Brotkrumen und
// die AJAX-Ordnernavigation (js/folder-nav.js) ohne jede Sonderbehandlung.
// Ein Doppelpunkt kann in einem eigenen Ordnernamen nicht vorkommen
// (secureFilename laesst ihn nicht durch), die Marke ist also eindeutig.
const LIB_P = "lib:";
// Dieselbe Idee fuer die Dateien aus dem Chat: "?p=chat:" (chatfiles.js)
const CHAT_P = "chat:";

// Dateiendung -> Typ-Icon, als Pfad unterhalb von /static/img/ und OHNE die
// Endung ".svg" (die haengen alle Aufrufstellen selbst an).
//
// Zwei Stufen, in dieser Reihenfolge:
//  1. Die Typen, die Relay selbst fuehrt, behalten ihr EIGENES Icon — die
//     Bueroformate, PDF, Bild, Video, Notiz. Die sind bewusst ausgesucht und
//     sollen nicht gegen ein Fremdsymbol getauscht werden. Sie kommen aus
//     DOCTYPE/IMAGE_TYPES/VIDEO_TYPES statt aus eigenen Listen — so bleibt
//     die Zuordnung automatisch synchron, wenn dort eine Endung dazukommt.
//  2. Alles Uebrige holt sich sein Icon aus dem mitgelieferten Symbolsatz
//     (mimeicons.js: Endung -> MIME-Typ -> public/img/mimetypes/…). Frueher
//     bekam das ausnahmslos das neutrale Fragezeichen — ein .zip sah aus wie
//     ein .mp3. Das Fragezeichen bleibt der letzte Rueckfall: was wir nicht
//     kennen, gibt sich auch weiterhin nicht als etwas anderes aus.
//
// ACHTUNG: Zwilling im Browser — iconFuer() in js/notes/doclinks.js faerbt die
// Verweise im Notiztext. Der kennt die MIME-Zuordnung nicht und fragt dafuer
// die Route /fileicon/:ext (weiter unten).
function iconFor(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (ext === "md") return "note";
  if (VIDEO_TYPES[ext]) return "video";
  if (IMAGE_TYPES[ext]) return "image"; // nur Rueckfall, sonst zeigt die Liste
  // Text (auch .txt) oeffnet im Text-Editor und sieht darum nicht wie ein
  // Word-Dokument aus
  const typ = texttypen.istText(name) ? null : DOCTYPE[ext];
  if (typ === "cell") return "xlsx";
  if (typ === "slide") return "pptx";
  if (typ === "pdf") return "pdf";
  if (typ === "word") return "docx";
  return mimeicons.iconFor(name) || "unknown";
}

// Bilder bekommen in der Liste ein echtes Vorschaubild und oeffnen einen
// Vorschau-Dialog statt Euro-Office (das kann mit Bildern nichts anfangen).
function isImageName(name) {
  return !!IMAGE_TYPES[(name.split(".").pop() || "").toLowerCase()];
}

// Videos oeffnen einen eigenen Dialog mit dem <video> des Browsers
// (js/files/video-view.js) — Euro-Office kann damit nichts anfangen.
function isVideoName(name) {
  return !!VIDEO_TYPES[(name.split(".").pop() || "").toLowerCase()];
}

// Tondateien oeffnen einen eigenen Dialog mit dem <audio> des Browsers
// (js/files/audio-view.js). Ohne diese Kategorie fiel eine MP3 durch bis zum
// Herunterladen — obwohl der Browser sie ohne Weiteres abspielt.
function isAudioName(name) {
  return !!AUDIO_TYPES[(name.split(".").pop() || "").toLowerCase()];
}

// Formate, die Euro-Office oeffnet (Dokumente, Tabellen, Praesentationen, PDF).
// Fuer Nutzerdateien steckt das im /edit-Link; die Bibliothek braucht die
// Unterscheidung ausdruecklich, um nicht alles zum Herunterladen zu machen.
function isDocName(name) {
  return !!DOCTYPE[(name.split(".").pop() || "").toLowerCase()];
}

// NOTE_RE/labelFromName stehen in ../format.js — das Notiz-Netz braucht
// dieselbe Ableitung (routes/notes.js).

// Anzeigename einer Notiz. Der Dateiname ist bereinigt (secureFilename: keine
// Emojis, Leerzeichen als _), darum steht der echte Titel in note_meta.title.
// Ohne gespeicherten Titel (Notizen von vor dieser Spalte) faellt es auf den
// Dateinamen zurueck, so bleibt Altbestand lesbar.
// metaTitle ist optional: wer das Meta ohnehin schon geladen hat, reicht es
// durch und spart den zweiten Datenbankzugriff.
function labelFor(name, owner, metaTitle) {
  if (metaTitle) return metaTitle;
  if (owner !== undefined && /\.md$/i.test(name)) {
    const t = notemeta.get(owner, name).title;
    if (t) return t;
  }
  return labelFromName(name);
}

// Anzeigename eines eigenen Ordners: der Notizordner (routes/notes.js legt ihn
// auf oberster Ebene fest deutsch als "Notizen" an) heisst in der Sprache der
// Oberflaeche; alles andere so, wie es auf der Platte steht.
function ordnerLabel(rel, t) {
  return rel === "Notizen" ? t("note.folder") : path.basename(rel);
}

// "12 Elemente" / "1 Element" / "leer" — fuer Ordner statt einer Groesse
function anzahlElemente(abs, t) {
  let n = 0;
  try { n = fs.readdirSync(abs).length; } catch (e) { return ""; }
  return n === 0 ? t("files.folderEmpty") : t("files.items", { n });
}

// Adresse des Vorschaubilds fuer die Kachelansicht, "" wenn es keins gibt.
// owner null = Bibliothek. Der Stand (mtime) in der Adresse macht sie lange
// cachebar: eine geaenderte Datei hat eine neue.
function vorschauUrl(owner, rel, mtime) {
  if (!vorschau.kann(rel)) return "";
  const wo = owner === null ? "lib/vorschau" : `vorschau/${encodeURIComponent(owner)}`;
  return `${BASE}/${wo}/${encPath(rel)}?v=${Math.round(mtime).toString(36)}`;
}

// Notiz-Angaben fuer die Dateiliste, aus EINEM Meta-Zugriff: das ToDo-Badge
// (nur bei aktivem Schalter) und die Icon-Farbe (dieselbe wie auf dem
// Desktop — eine Notiz sieht ueberall gleich aus). "" = Standardfarbe.
function noteInfoFor(owner, relpath, isNote, lang) {
  if (!isNote) return { todo: null, noteColor: "" };
  const m = notemeta.get(owner, relpath);
  return {
    todo: m.isTodo ? {
      dueLabel: formatDay(m.dueDate, lang),
      overdue: !!m.dueDate && m.dueDate < new Date().toISOString().slice(0, 10),
    } : null,
    noteColor: m.color || "",
    noteDark: notemeta.isDark(m.color),
  };
}

// Notizen fuers Board: ALLE sichtbaren (eigene + freigegebene), unabhaengig
// vom ToDo-Schalter — jede Notiz hat einen Bearbeitungsstand. Gruppiert nach
// Status, damit das Template nur noch ausgeben muss.
//
// Sortierung je Spalte: faellige ToDos zuerst (naechster Termin oben), dann
// alles uebrige alphabetisch. So springt das Dringende ins Auge.
function boardNotesFor(me, lang) {
  const seen = new Set();
  const cols = { open: [], wip: [], closed: [] };
  const add = (owner, filename, canedit) => {
    const key = `${owner}/${filename}`;
    if (seen.has(key)) return;                              // Doppel vermeiden
    if (!/\.md$/i.test(filename)) return;
    if (!fs.existsSync(pathFor(owner, filename))) return;   // verwaiste Freigabe
    seen.add(key);
    const m = notemeta.get(owner, filename);
    cols[m.status].push({
      owner, relpath: filename, label: labelFor(filename, owner, m.title), canedit,
      isOwner: owner === me, // fuer den Filter "Nur eigene Notizen"
      color: m.color || "", dark: notemeta.isDark(m.color), status: m.status,
      isTodo: m.isTodo, dueDate: m.dueDate || "",
      dueLabel: formatDay(m.dueDate, lang),
      overdue: !!m.dueDate && m.dueDate < new Date().toISOString().slice(0, 10),
    });
  };
  // eigene Notizen: ueber alle Ordner hinweg (das Board ist ordnerunabhaengig)
  walkFiles(dirFor(me)).forEach((rel) => add(me, rel, true));
  // an mich freigegebene Notizen
  shares.listForUser(me).forEach((s) => add(s.owner, s.filename, s.perm === "edit"));

  const byName = (a, b) => a.label.localeCompare(b.label, "de", { sensitivity: "base" });
  Object.values(cols).forEach((list) => list.sort((a, b) => {
    // datierte ToDos ganz nach oben, nach Termin; danach der Rest nach Titel
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate) || byName(a, b);
    if (a.dueDate) return -1;
    if (b.dueDate) return 1;
    return byName(a, b);
  }));
  return cols;
}

// Offene Nachrichten fuer die Kopfzeile: wer hat mir was wann freigegeben.
// Zeigt eine Nachricht auf etwas, das es nicht mehr gibt oder worauf der
// Zugriff entzogen wurde, wird sie hier gleich entsorgt — so bleibt die Liste
// auch dann sauber, wenn eine Aufraeum-Stelle einmal vergessen wird.
function notificationsFor(me, lang) {
  return notifications.listFor(me).map((n) => {
    const u = users.get(n.owner);
    if (!accessFor(me, n.owner, n.filename)) {
      notifications.markRead(me, n.id);
      return null;
    }
    return {
      id: n.id, kind: "share", owner: n.owner, relpath: n.filename,
      ownerName: u ? u.display_name : n.owner,
      label: labelFor(n.filename, n.owner),
      perm: n.perm,
      when: formatDate(n.created, lang),
    };
  }).filter(Boolean);
}

// Nimmt dieses Konto am Chat teil? (Admins nicht, und ohne circle niemand.)
function chatDabei(row) {
  return circle.AN && !!row && !row.is_admin;
}

// zurueck in den Ordner, aus dem eine Aktion kam (Formulare schicken `dir` mit)
function redirectDir(req, res) {
  const d = securePath(req.body && req.body.dir || "");
  res.redirect(d ? `${BASE}/?p=${encodeURIComponent(d)}` : `${BASE}/`);
}

// Was der Konto-Dialog braucht. Die Fehlermarken gelten fuer genau einen Aufbau.
function kontoFelder(req, row) {
  const { pwError = null, emailError = false } = req.session;
  delete req.session.pwError;
  delete req.session.emailError;
  return { pwError, emailError, email: row.email || "" };
}

// --- Startseite -------------------------------------------------------
// ?p=<unterordner> navigiert in den eigenen Unterordner; freigegebene Dateien
// anderer Nutzer erscheinen nur auf der obersten Ebene.
router.get("/", loginRequired, (req, res) => {
  // Zurueck-Navigation soll die Liste frisch vom Server holen, nicht aus dem
  // HTTP-Cache — sonst fehlen gerade erstellte/geloeschte Dateien
  res.set("Cache-Control", "no-store");
  const me = req.session.user;
  const row = users.get(me);
  // Zugang "nur Media": eigene, kleine Seite — und keine der Daten von unten
  if (nurmedia.istNurMedia(row)) {
    return res.render("media-nur", {
      user: req.session.name, me, hasAvatar: avatars.has(me),
      flashes: res.holeMeldungen(), zweiFaktor: null, ...kontoFelder(req, row),
    });
  }
  const userDir = dirFor(me);
  // Admin-Zugaenge arbeiten ausschliesslich administrativ — sie sind keine
  // Empfaenger von Freigaben und tauchen deshalb in keiner Auswahl auf.
  // Dieselbe Regel serverseitig in POST /share (Auswahl allein waere nur eine
  // ausgeblendete Schaltflaeche).
  const otherUsers = users.listUsers()
    .filter((u) => u.username !== me && !u.is_admin && !u.media_only);
  const hiddenLangs = settings.get("hidden_langs", []);

  // ?p= zeigt entweder in einen eigenen Unterordner oder — mit der Marke
  // "lib:" — in die geteilte Bibliothek. Fehlt das Leserecht oder gibt es den
  // Ordner nicht (mehr), geht es kommentarlos zurueck auf die oberste Ebene;
  // eine eigene Fehlermeldung wuerde nur verraten, was es alles gibt.
  const ort = ordnerAusP(me, req.query.p);
  if (!ort) return res.redirect(`${BASE}/`);
  const { inLib, inChat, libRel, cur, curAbs } = ort;

  // owner + relpath werden fuer den Anzeigenamen gebraucht: der echte Titel
  // einer Notiz steht in note_meta, und der Schluessel dort ist der Pfad
  // RELATIV zum Nutzerordner — nicht der blosse Dateiname.
  const meta = (name, p, owner, relpath) => {
    const st = fs.statSync(p);
    return {
      name, label: labelFor(relpath, owner), isNote: /\.md$/i.test(name),
      isImage: isImageName(name), isVideo: isVideoName(name), isAudio: isAudioName(name),
      icon: iconFor(name), sizeBytes: st.size, mtime: st.mtimeMs,
      size: formatSize(st.size, req.lang), modified: formatRelative(st.mtimeMs, req.lang), modifiedFull: formatDate(st.mtimeMs, req.lang),
    };
  };

  // In der Bibliothek wird nichts Eigenes gezeigt — die Liste besteht dort
  // ausschliesslich aus deren Inhalt (weiter unten).
  const entries = (inLib || inChat) ? [] : fs.readdirSync(curAbs, { withFileTypes: true })
    .filter((e) => cur || e.name !== CHAT_DIR);

  // Unterordner im aktuellen Ordner
  const folders = entries.filter((e) => e.isDirectory()).map((e) => {
    const abs = path.join(curAbs, e.name);
    const st = fs.statSync(abs);
    return {
      name: e.name, label: ordnerLabel(cur ? `${cur}/${e.name}` : e.name, req.t), relpath: cur ? `${cur}/${e.name}` : e.name, isDir: true,
      // Statt "—": was drinliegt. Ein readdir je Unterordner, ohne Rekursion.
      icon: "folder", sizeBytes: -1, size: anzahlElemente(abs, req.t), mtime: st.mtimeMs,
      modified: formatRelative(st.mtimeMs, req.lang), modifiedFull: formatDate(st.mtimeMs, req.lang),
      owner: me, ownerName: req.session.name, isOwner: true, perm: "owner",
      shares: [], availableUsers: [],
    };
  });

  // Dateien aus dem Chat als eigener Ordner, sobald es welche gibt. Relay weiss
  // nur, WIE VIELE — Namen und Inhalt oeffnet der Browser (js/chat/ablage.js).
  const chatStand = chatfiles.stand(me);
  const chatOrdner = (cur === "" && !inLib && !inChat && chatDabei(row) && chatStand.anzahl) ? [{
    name: req.t("chat.files.folder"), label: req.t("chat.files.folder"), relpath: "", isDir: true, isChat: true,
    href: `${BASE}/?p=${CHAT_P}`, icon: "folder", sizeBytes: -1, size: req.t("files.items", { n: chatStand.anzahl }),
    ...(() => {
      const zeit = fs.statSync(chatfiles.ordner(me)).mtimeMs;
      return { mtime: zeit, modified: formatRelative(zeit, req.lang), modifiedFull: formatDate(zeit, req.lang) };
    })(),
    owner: me, ownerName: req.session.name, isOwner: true, perm: "owner", shares: [], availableUsers: [],
  }] : [];

  // eigene Dateien im aktuellen Ordner (mit ihren Freigaben) ...
  const own = entries.filter((e) => e.isFile()).map((e) => {
    const relpath = cur ? `${cur}/${e.name}` : e.name;
    // hasAvatar je Empfaenger: der Freigabe-Tooltip zeigt Avatar + Name + Recht
    const sh = shares.listForFile(me, relpath)
      .map((s) => ({ ...s, hasAvatar: avatars.has(s.target) }));
    const m = meta(e.name, path.join(curAbs, e.name), me, relpath);
    return {
      ...m,
      relpath, isDir: false, vorschau: vorschauUrl(me, relpath, m.mtime),
      owner: me, ownerName: req.session.name, isOwner: true, perm: "owner",
      shares: sh,
      availableUsers: otherUsers.filter((u) => !sh.some((s) => s.target === u.username)),
      ...noteInfoFor(me, relpath, m.isNote, req.lang),
    };
  });

  // ... plus die mir freigegebenen (liegen physisch beim Besitzer) — nur auf
  // der obersten Ebene der EIGENEN Dateien. In der Bibliothek gehoeren sie
  // nicht hin: dort steht ausschliesslich deren Inhalt (inLib laesst cur auf
  // "", der Ordnervergleich allein wuerde sie also durchlassen).
  const shared = (cur || inLib || inChat) ? [] : shares.listForUser(me).map((s) => {
    const p = pathFor(s.owner, s.filename);
    if (!fs.existsSync(p)) return null;   // Karteileiche: Datei wurde geloescht
    const m = meta(s.filename, p, s.owner, s.filename);
    return {
      ...m,
      relpath: s.filename, isDir: false, vorschau: vorschauUrl(s.owner, s.filename, m.mtime),
      owner: s.owner, ownerName: s.owner_name, isOwner: false, perm: s.perm,
      shares: [], availableUsers: [],
      ...noteInfoFor(s.owner, s.filename, m.isNote, req.lang),
    };
  }).filter(Boolean);

  // --- Bibliothek ------------------------------------------------------
  // Oberste Ebene: die freigeschalteten Ordner stehen neben den eigenen.
  // Innerhalb der Bibliothek: ihr Inhalt. Jede Bibliothekszeile gilt als
  // FREMD (isOwner false) — damit greifen die bestehenden Regeln von selbst:
  // keine Zeilen-Dialoge zum Freigeben/Verschieben (row-dialogs.ejs), kein
  // Loeschen, und der Filter "Nur eigene Dateien" blendet sie aus.
  const libRow = (name, rel, isDir, sizeBytes, mtime) => ({
    name, label: name, relpath: rel, isDir, isLib: true, libHint: "",
    icon: isDir ? "library" : iconFor(name),
    isNote: false,
    isImage: !isDir && isImageName(name),
    isVideo: !isDir && isVideoName(name),
    isAudio: !isDir && isAudioName(name),
    // Dokumente/Tabellen/PDF gehen in die Euro-Office-ANSICHT, nicht in den
    // Download — genau wie eigene Dateien, nur ohne Bearbeiten
    isDoc: !isDir && isDocName(name),
    // Text: Text-Editor, nur lesend (js/files/text-editor.js)
    isText: !isDir && texttypen.istText(name),
    sizeBytes: isDir ? -1 : sizeBytes,
    // Bibliotheksordner: kein Zaehlen (liegt oft auf dem NAS, jeder Blick kostet)
    size: isDir ? "" : formatSize(sizeBytes, req.lang),
    mtime, modified: formatRelative(mtime, req.lang), modifiedFull: formatDate(mtime, req.lang),
    owner: "", ownerName: "", isOwner: false, perm: "view",
    shares: [], availableUsers: [], todo: null, noteColor: "", noteDark: false,
    // Fertige Links: die Bibliothek haengt an eigenen Routen (routes/media.js),
    // das Template greift ueber isLib darauf zu.
    href: isDir ? `${BASE}/?p=${encodeURIComponent(LIB_P + rel)}` : "",
    src: isDir ? "" : `${BASE}/lib/media/${encPath(rel)}`,
    download: isDir ? "" : `${BASE}/lib/download/${encPath(rel)}`,
    vorschau: isDir ? "" : vorschauUrl(null, rel, mtime),
    edit: isDir ? "" : `${BASE}/edit/~lib/${encPath(rel)}`,
  });

  // Die freigeschalteten Ordner sind zugleich die EINSTIEGE — sie koennen auf
  // jeder Ebene liegen ("Doku" ebenso wie "fsk6/Konzerte/2024"). Angezeigt
  // wird nur ihr eigener Name; woher in der Bibliothek sie stammen, steht im
  // Abzeichen (libHint) — zwei Freigaben koennen gleich heissen.
  // Inzwischen verschwundene fallen still heraus: das Recht bleibt, es zeigt
  // nur ins Leere.
  const libTop = (!inLib && !inChat && cur === "")
    ? library.grants(me)
      .map((g) => ({ ...g, abs: library.absOf(g.folder) }))
      .filter((e) => e.abs && library.isDir(e.abs))
      .map((e) => {
        const eltern = path.dirname(e.folder);
        return {
          ...libRow(library.labelOf(e), e.folder, true, -1, fs.statSync(e.abs).mtimeMs),
          // Der Herkunftshinweis nennt den Ort im DATEISYSTEM. Bei einem
          // eigenen Anzeigenamen bleibt er weg — er wuerde genau den Namen
          // wieder zeigen, von dem der Nutzer entkoppelt werden soll.
          libHint: (e.label || eltern === ".") ? "" : eltern,
        };
      })
    : [];
  const libEntries = inLib ? library.entries(libRel) : [];
  const libFolders = libTop.concat(libEntries.filter((e) => e.isDir)
    .map((e) => libRow(e.name, `${libRel}/${e.name}`, true, -1, e.mtime)));
  const libFiles = libEntries.filter((e) => !e.isDir)
    .map((e) => libRow(e.name, `${libRel}/${e.name}`, false, e.size, e.mtime));

  const files = own.concat(shared).concat(libFiles);

  // Sortierung: was in der URL steht, ist eine frische Wahl des Nutzers — die
  // merken wir uns fuer DIESEN Ordner (foldersort.js) und wenden sie beim
  // naechsten Besuch wieder an. Ohne beides bleibt es beim Änderungsdatum
  // absteigend. Ordner stehen immer vor den Dateien, beide Gruppen sortieren
  // gleich.
  // Schluessel ist der Ordner, wie ihn auch ?p= benennt — die Bibliothek mit
  // ihrer Marke, damit "filme" dort nicht mit einem eigenen Ordner gleichen
  // Namens zusammenfaellt.
  const sortKey = inLib ? LIB_P + libRel : cur;
  const gewaehlt = ["name", "size", "date"].includes(req.query.sort);
  const gemerkt = gewaehlt ? null : foldersort.get(me, sortKey);
  const sort = gewaehlt ? req.query.sort : (gemerkt ? gemerkt.sort : "date");
  const dir = gewaehlt ? (req.query.dir === "asc" ? "asc" : "desc")
    : (gemerkt ? gemerkt.dir : "desc");
  if (gewaehlt) foldersort.set(me, sortKey, sort, dir);
  // Liste oder Kacheln: genauso gemerkt, ?ansicht= ist die frische Wahl
  if (["liste", "kacheln"].includes(req.query.ansicht) && !inChat) {
    foldersort.setKacheln(me, sortKey, req.query.ansicht === "kacheln");
  }
  const kacheln = !inChat && files.length > 0 && foldersort.kacheln(me, sortKey);
  const cmp = {
    // nach dem ANGEZEIGTEN Namen sortieren — Notizen also nach Titel, nicht UUID
    name: (a, b) => a.label.localeCompare(b.label, "de", { sensitivity: "base" }),
    size: (a, b) => a.sizeBytes - b.sizeBytes,
    date: (a, b) => a.mtime - b.mtime,
  }[sort];
  folders.push(...chatOrdner);
  for (const list of [folders, libFolders, files]) {
    list.sort(cmp);
    if (dir === "desc") list.reverse();
  }

  // Spaltenköpfe als Sortier-Links aufbereiten (nächste Richtung + Pfeil)
  const pParam = inLib ? `&p=${encodeURIComponent(LIB_P + libRel)}`
    : (cur ? `&p=${encodeURIComponent(cur)}` : "");
  const defaultDir = { name: "asc", size: "desc", date: "desc" };
  const columns = [
    { key: "name", label: req.t("files.col.name"), cls: "" },
    { key: "size", label: req.t("files.col.size"), cls: "col-size" },
    { key: "date", label: req.t("files.col.date"), cls: "col-date" },
  ].map((c) => {
    const active = sort === c.key;
    const nextDir = active ? (dir === "asc" ? "desc" : "asc") : defaultDir[c.key];
    return {
      label: c.label, cls: c.cls, active,
      href: `${BASE}/?sort=${c.key}&dir=${nextDir}${pParam}`,
      arrow: active ? (dir === "asc" ? "▲" : "▼") : "",
    };
  });

  // Brotkrumen: "Meine Dateien / steuern / 2026"
  const crumbs = [{ label: req.t("files.mine"), href: `${BASE}/` }];
  if (inChat) {
    crumbs.push({ label: req.t("chat.files.folder"), href: `${BASE}/?p=${CHAT_P}` });
  } else if (inLib) {
    // Der freigeschaltete Ordner ist der Einstieg: OBERHALB davon darf keine
    // Brotkrume stehen. Liegt die Freigabe auf "fsk6/Filme", waere ein Link
    // auf "fsk6" ein Sackgassen-Klick — dorthin kommt der Nutzer nicht.
    const wurzel = library.grantFor(me, libRel);
    crumbs.push({
      // wie in der Liste: der Anzeigename der Freigabe, nicht der Ordnername
      label: library.labelOf(library.grants(me).find((g) => g.folder === wurzel) || { folder: wurzel }),
      href: `${BASE}/?p=${encodeURIComponent(LIB_P + wurzel)}`,
    });
    libRel.slice(wurzel.length).split("/").filter(Boolean).reduce((prefix, seg) => {
      const rel = `${prefix}/${seg}`;
      crumbs.push({ label: seg, href: `${BASE}/?p=${encodeURIComponent(LIB_P + rel)}` });
      return rel;
    }, wurzel);
  } else {
    cur.split("/").filter(Boolean).reduce((prefix, seg) => {
      const rel = prefix ? `${prefix}/${seg}` : seg;
      crumbs.push({ label: ordnerLabel(rel, req.t), href: `${BASE}/?p=${encodeURIComponent(rel)}` });
      return rel;
    }, "");
  }

  res.render("index", {
    // Statusmeldungen erst HIER abholen, nicht schon in der Middleware: nur
    // diese Seite zeigt sie (partials/flash-tray.ejs). Holte jede Anfrage
    // sie ab, verschluckte sie der naechste Hintergrund-Aufruf (app.js).
    flashes: res.holeMeldungen(),
    // Reihenfolge: eigene Ordner, Bibliotheksordner, dann alle Dateien
    // mediaKind: als Filme/Serien in der Media-Ansicht markiert (Zeilenmenue)
    files: (() => {
      const markiert = mediathek.ordnerMap(me);
      return folders.concat(libFolders)
        .map((f) => ({ ...f, mediaKind: markiert.get(`${f.isLib ? "lib" : "own"}:${f.relpath}`) || "" }))
        .concat(files);
    })(),
    // Fingerabdruck DIESES Standes — die Oberflaeche vergleicht ihn im Takt
    // gegen GET /changed und laedt nur bei Abweichung nach (js/folder-nav.js)
    listFp: listFingerprint(me, ort),
    columns,
    // Umschalter Liste/Kacheln; ohne Dateien gibt es nichts umzuschalten
    kacheln,
    ansichten: files.length && !inChat ? ["liste", "kacheln"].map((a) => (
      { name: a, aktiv: (a === "kacheln") === kacheln, href: `${BASE}/?ansicht=${a}${pParam}` })) : [],
    crumbs,
    curDir: cur,
    // Wir stehen IN der Bibliothek: dort gibt es nichts hochzuladen und
    // keinen Ordner anzulegen (file-list.ejs blendet die Aktionen aus).
    libMode: inLib,
    // Dateien aus dem Chat: die Liste zeichnet der Browser (js/chat/ablage.js)
    chatMode: inChat,
    // <symbol> der Notiz-Icons, erzeugt aus public/img/note.svg
    noteSymbol: noteicon.symbolMarkup(),
    // Notiz-Board: alle sichtbaren Notizen nach Bearbeitungsstand gruppiert
    boardNotes: boardNotesFor(me, req.lang),
    // Chat (circle). Ohne CIRCLE_SECRET gibt es ihn nicht — dann weder
    // Ansicht noch Knopf. Admins auch nicht: sie nehmen am Chat nicht teil
    // (internal.js: hidden).
    circleAn: chatDabei(row),
    // Android-App im Profilmenue — nur auf Android und wenn eine APK bereitliegt
    androidApp: row.is_admin ? null : androidapp.fuerMenue(req),
    // offene Benachrichtigungen (Glocke am Avatar + Uebersicht)
    notifications: notificationsFor(me, req.lang),
    // Fusszeile: was die eigenen Dateien insgesamt belegen (Familienmassstab,
    // das rekursive Aufsummieren ist billig genug — wie in der Nutzerverwaltung)
    speicherBelegt: formatSize(walkFiles(userDir)
      .reduce((sum, rel) => sum + fs.statSync(path.join(userDir, rel)).size, chatStand.bytes), req.lang),
    allDirs: walkDirs(userDir).sort((a, b) => a.localeCompare(b, "de", { sensitivity: "base" })),
    user: req.session.name,
    me,
    hasAvatar: avatars.has(me),
    // eigenes Handle (Chat) fuers Profilmenue — dort mit Kopieren-Knopf
    meinHandle: (users.get(me) || {}).handle || "",
    // Personen-Auswahl im Notiz-Dialog: alle Nutzer AUSSER Admins (die
    // arbeiten nur administrativ) — anders als bei otherUsers ist man selbst
    // hier dabei. hasAvatar fuer die minimalistische Lese-Ansicht.
    knownUsers: users.listUsers().filter((u) => !u.is_admin && !u.media_only).map((u) => (
      { username: u.username, display_name: u.display_name, hasAvatar: avatars.has(u.username) }
    )),
    // Dateiauswahl beim Hochladen auf die Formate begrenzen, die der Editor
    // oeffnen kann — abgeleitet aus DOCTYPE, bleibt also automatisch synchron
    uploadAccept: [...Object.keys(DOCTYPE), ...Object.keys(IMAGE_TYPES), ...texttypen.ENDUNGEN]
      .map((e) => "." + e).join(","),
    maxUploadMb: MAX_UPLOAD_MB,
    // Obergrenze der Anzahl je Vorgang; die Oberflaeche prueft damit vorab
    maxUploadFiles: MAX_UPLOAD_FILES,
    // Sprachauswahl im "Neue Datei"-Dialog: Woerterbuch-Sprachen des DS,
    // minus die vom Admin ausgeblendeten (Einstellungen-Dialog)
    docLangs: doclang.liste(req.lang).filter((l) => !hiddenLangs.includes(l.code)),
    // Vorgabe: die Sprache der Oberflaeche (de-DE, en-GB, uk-UA), sofern der
    // Admin sie nicht ausgeblendet hat
    docLangDefault: doclang.isValid(res.locals.locale) && !hiddenLangs.includes(res.locals.locale)
      ? res.locals.locale : doclang.DEFAULT,
    // fuer den Einstellungen-Dialog (nur Admins): komplette Liste + Status
    settingsLangs: row.is_admin
      ? doclang.liste(req.lang).map((l) => ({ ...l, hidden: hiddenLangs.includes(l.code) }))
      : [],
    // einmalig: fehlgeschlagene Passwort-Aenderung -> Feld markieren,
    // Dialog + Abschnitt wieder oeffnen (index.ejs/index.js)
    ...kontoFelder(req, row),
    isAdmin: !!row.is_admin,
    // Ereignisprotokoll fuer den Admin-Dialog (eventlog.js). Zeit hier schon
    // formatiert, damit die Vorlage nichts rechnen muss.
    events: row.is_admin
      ? protokoll.letzte(200).map((e) => ({ ...e, zeit: formatDate(e.at, req.lang) }))
      : [],
    eventTage: protokoll.TAGE,
    // Zustand der zweiten Stufe fuer den Konto-Dialog (nur Admins betroffen)
    zweiFaktor: row.is_admin ? {
      aktiv: !!row.totp_active,
      codes: row.totp_active ? twofactor.offeneCodes(me) : 0,
      geraete: row.totp_active ? twofactor.geraeteZahl(me) : 0,
      tage: twofactor.TAGE_VERTRAUEN,
    } : null,
    // letzter Backup-Lauf (nur Admins) fuer den Backup-Dialog: Zeitpunkt,
    // Dauer, Erfolg + rsync-Log (routes/admin.js /backup/run)
    lastBackup: (() => {
      if (!row.is_admin) return null;
      const b = settings.get("last_backup", null);
      return b && { ...b, atStr: formatDate(b.at, req.lang), durationStr: formatDuration(b.durationMs, req.lang) };
    })(),
    // Nutzerverwaltung (nur Admins): Avatar-Flag und belegter Speicherplatz je
    // Nutzer — Familienmassstab, das rekursive Aufsummieren ist billig genug
    allUsers: !row.is_admin ? [] : users.listUsers().map((u) => {
      const dir = dirFor(u.username);
      const bytes = walkFiles(dir)
        .reduce((sum, rel) => sum + fs.statSync(path.join(dir, rel)).size, chatfiles.stand(u.username).bytes);
      return {
        ...u, hasAvatar: avatars.has(u.username), size: formatSize(bytes, req.lang),
        // Leserechte auf die Bibliothek inkl. Anzeigename ([{folder,label}]) —
        // Nutzerverwaltung, ein Dialog je Nutzer
        libGrants: library.grants(u.username),
        // als was sie in Media erscheinen: Ordner -> "filme" | "serien"
        libArten: Object.fromEntries(mediathek.ordner(u.username)
          .filter((o) => o.src === "lib").map((o) => [o.folder, o.kind])),
      };
    }),
    // Auswahl im Bibliotheks-Dialog: der komplette Ordnerbaum ({rel,name,tiefe}),
    // damit sich auf jeder Ebene einzelne Ordner freigeben lassen.
    // libConfigured unterscheidet "SHARED_LIB nicht gesetzt" von "gesetzt,
    // aber leer" — sonst raetselt der Admin an einer leeren Liste.
    libAll: row.is_admin ? library.folderTree() : [],
    libConfigured: library.configured(),
  });
});

// --- Icon zu einer Dateiendung ----------------------------------------
// Fuer die Stellen, die erst im BROWSER entstehen und die MIME-Zuordnung
// nicht kennen koennen: Verweise im Notiztext (js/notes/doclinks.js) und der
// Upload-Dialog. Die Antwort haengt allein an der Endung und ist darum gut
// cachebar. Weitergeleitet statt ausgeliefert: die Datei kommt weiterhin aus
// /static — ein Ort, eine Cache-Regel.
router.get("/fileicon/:ext", loginRequired, (req, res) => {
  // Nur Buchstaben und Ziffern durchlassen: der Wert landet in einem Pfad.
  const ext = String(req.params.ext || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16);
  res.set("Cache-Control", "public, max-age=86400");
  res.redirect(`${BASE}/static/img/${iconFor(`x.${ext}`)}.svg`);
});

// --- Benachrichtigungen ----------------------------------------------
// Gelesen = geloescht (Nutzerwunsch). Beide Routen wirken ausschliesslich auf
// die Nachrichten des angemeldeten Nutzers — die Pruefung steckt in
// notifications.js (username im WHERE).
router.post("/notifications/read", loginRequired, express.json(), (req, res) => {
  const id = Number((req.body || {}).id);
  if (!Number.isInteger(id)) return res.sendStatus(400);
  notifications.markRead(req.session.user, id);
  res.sendStatus(204);
});

router.post("/notifications/read-all", loginRequired, (req, res) => {
  const n = notifications.markAllRead(req.session.user);
  req.flash("ok", n ? req.t("notif.ok.readAll", { n }) : req.t("notif.none"));
  res.redirect(`${BASE}/`);
});

// --- Freigaben verwalten (nur eigene Dateien) ------------------------
router.post("/share/*", loginRequired, (req, res) => {
  const me = req.session.user;
  const fid = req.params[0];
  const target = (req.body.target || "").trim();
  const perm = req.body.perm === "view" ? "view" : "edit";

  if (accessFor(me, me, fid) !== "owner") {
    req.flash("err", req.t("files.err.notFound"));
  } else if (!target || target === me || !users.get(target)) {
    req.flash("err", req.t("share.err.unknownUser"));
  } else if (users.get(target).is_admin) {
    // Nicht "Unbekannter Nutzer": der Absender kennt den Namen ja: er hat ihn
    // eingetragen. Eine klare Auskunft ist hier hilfreicher als Nebel.
    req.flash("err", req.t("share.err.admin"));
  } else if (users.get(target).media_only) {
    req.flash("err", req.t("share.err.mediaOnly"));
  } else {
    shares.share(me, fid, target, perm);
    // Empfaenger beim naechsten Laden darueber informieren
    notifications.add(target, me, fid, perm);
    const who = users.get(target).display_name;
    req.flash("ok", req.t(perm === "edit" ? "share.ok.edit" : "share.ok.view", { name: fid, user: who }));
  }
  redirectDir(req, res);
});

router.post("/unshare/*", loginRequired, (req, res) => {
  const me = req.session.user;
  const fid = req.params[0];
  const target = (req.body.target || "").trim();
  // Nachricht zuerst weg: sie zeigte sonst auf etwas, das der Empfaenger
  // nicht mehr sehen darf
  notifications.removeForShare(me, fid, target);
  if (shares.unshare(me, fid, target)) {
    const u = users.get(target);
    req.flash("ok", req.t("share.ok.removed", { name: fid, user: u ? u.display_name : target }));
  } else {
    req.flash("err", req.t("share.err.notFound"));
  }
  redirectDir(req, res);
});

// --- Dateien und Ordner ----------------------------------------------
router.post("/create", loginRequired, (req, res) => {
  const name = (req.body.name || "").trim();
  const ext = req.body.ext;
  const cur = securePath(req.body.dir || "");
  const istTxt = ext === "txt"; // Textdatei: leer, ohne Vorlage
  if ((!istTxt && !BLANKS[ext]) || cur === null) return res.sendStatus(400);
  // Der Zielordner kommt aus einer Auswahl im Dialog und muss darum nicht mehr
  // der Ordner sein, den man gerade ansieht — er kann inzwischen geloescht
  // worden sein (anderer Tab, anderes Geraet). Ohne diese Pruefung liefe das
  // copyFileSync unten in ENOENT und der Nutzer saehe einen Serverfehler.
  if (cur && !fs.existsSync(pathFor(req.session.user, cur))) {
    req.flash("err", req.t("files.err.folderGone", { name: cur }));
    return res.redirect(`${BASE}/`);
  }
  // Bei Textdateien darf der Name die Endung schon mitbringen
  // ("config.json", "Dockerfile"); sonst wird es ein .txt.
  const roh = secureFilename(name);
  const base = istTxt && texttypen.istText(roh) ? roh : secureFilename(`${name}.${ext}`);
  if (!name || base === `.${ext}` || base === ext) {
    req.flash("err", req.t("files.err.noFileName"));
    return redirectDir(req, res);
  }
  const fid = cur ? `${cur}/${base}` : base;
  const p = pathFor(req.session.user, fid);
  if (fs.existsSync(p)) {
    req.flash("err", req.t("files.err.exists", { name: base }));
    return redirectDir(req, res);
  }
  if (istTxt) fs.writeFileSync(p, "");
  else fs.copyFileSync(BLANKS[ext], p);
  // gewaehlte Dokumentsprache in die Kopie schreiben (Blanks sind de-DE);
  // unbekannte Codes ignoriert doclang.apply — dann bleibt es bei Deutsch.
  // Vom Admin ausgeblendete Sprachen zaehlen serverseitig ebenfalls nicht.
  const lang = req.body.lang || "";
  if (!istTxt) doclang.apply(p, ext, settings.get("hidden_langs", []).includes(lang) ? "" : lang);
  // Zurueck in die Liste — mit einer Marke, welche Datei sofort aufgehen soll.
  // Frueher ging es von hier direkt auf die Editor-VOLLSEITE; seit der Editor
  // in einem Dialog laeuft (js/files/editor-view.js), waere das genau der
  // Sprung aus der Anwendung heraus, den wir loswerden wollten. Dasselbe
  // Muster wie ?hl= bei den Benachrichtigungen: die Oberflaeche liest die
  // Marke aus und nimmt sie danach aus der Adresse.
  // Ohne JavaScript landet man in der Liste statt im Editor — die Datei ist
  // angelegt, ein Klick darauf fuehrt weiter.
  // Wer den Dialog ueber ?neu= erreicht hat, kommt aus einer Anwendung, die GENAU
  // ein Dokument zeigt (eine Voltage-App fuer diesen Dateityp, ohne Datei gestartet).
  // Dort waere die Dateiliste mit einem gezeichneten Fenster darin der falsche Ort:
  // es geht ganzseitig in den Editor. Im Browser bleibt es beim bisherigen Weg.
  // m=1: die Oberflaeche sitzt auf einem Telefon -> Touch-Fassung des Editors
  // (js/core/mobil.js editorMobil, routes/editor.js willMobil)
  // Textdateien kennen keine Vollseite: der Text-Editor ist ein Dialog.
  if (req.body.ganzseitig === "1" && !istTxt) {
    const mobil = req.body.m === "1" ? "?m=1" : "";
    return res.redirect(`${BASE}/edit/${encodeURIComponent(req.session.user)}/${encPath(fid)}${mobil}`);
  }
  const ziel = cur ? `${BASE}/?p=${encodeURIComponent(cur)}&` : `${BASE}/?`;
  res.redirect(`${ziel}open=${encodeURIComponent(`${req.session.user}/${fid}`)}`);
});

// --- Angezeigter Ordner + sein Fingerabdruck ---------------------------
// ?p= zeigt entweder in einen eigenen Unterordner oder — mit der Marke "lib:" —
// in die geteilte Bibliothek. Die Aufloesung steht hier EINMAL, weil zwei
// Stellen sie brauchen: die Liste selbst (GET /) und die Aenderungsabfrage
// (GET /changed). Waeren es zwei Fassungen, koennten sie auseinanderlaufen —
// und dann meldete die eine Aenderungen an einem Ordner, den die andere gar
// nicht zeigt.
//
// null = kein zulaessiger Ordner (fehlendes Leserecht, geloescht, Pfadtrick).
// Der Aufrufer schickt den Nutzer dann auf die oberste Ebene; eine eigene
// Fehlermeldung wuerde nur verraten, was es alles gibt.
function ordnerAusP(me, rawP) {
  if (rawP === CHAT_P) {
    if (!chatDabei(users.get(me))) return null;
    return { inLib: false, inChat: true, libRel: "", cur: "", curAbs: chatfiles.ordner(me) };
  }
  const inLib = String(rawP || "").startsWith(LIB_P);
  if (inLib) {
    const libRel = library.safeRel(String(rawP).slice(LIB_P.length));
    const libAbs = libRel && library.mayRead(me, libRel) ? library.absOf(libRel) : null;
    if (!libAbs || !library.isDir(libAbs)) return null;
    return { inLib: true, libRel, cur: "", curAbs: libAbs };
  }
  const cur = securePath(String(rawP || ""));
  if (cur === null) return null;
  const userDir = dirFor(me);
  const curAbs = cur ? path.join(userDir, cur) : userDir;
  if (!fs.existsSync(curAbs) || !fs.statSync(curAbs).isDirectory()) return null;
  return { inLib: false, libRel: "", cur, curAbs };
}

// Kurzer Wert, der sich genau dann aendert, wenn sich die angezeigte Liste
// aendert. Gedacht fuer den Takt-Abruf aus der Oberflaeche (js/folder-nav.js):
// die Liste neu zu bauen kostet Millisekunden und zig Kilobyte, das hier
// kostet ein readdir und ein paar Byte. Die teure Arbeit laeuft erst, wenn
// dieser Wert wirklich abweicht.
//
// Was hineingeht:
//   - die mtime des Ordners selbst — sie springt bei Anlegen, Loeschen und
//     Umbenennen,
//   - Anzahl, juengste mtime und Groessensumme der Eintraege — denn eine
//     GEAENDERTE Datei ruehrt die mtime ihres Ordners nicht an,
//   - auf der obersten Ebene zusaetzlich die Freigaben an mich und die Zahl
//     meiner Bibliotheksrechte: die aendert jemand ANDERS, ohne dass sich im
//     Dateisystem hier etwas ruehrt.
function listFingerprint(me, ort) {
  let anzahl = 0, juengste = 0, summe = 0, ordner = 0;
  if (ort.inLib) {
    // dieselbe Quelle wie die Liste — library.entries filtert Punktdateien und
    // hinausfuehrende Symlinks schon weg
    for (const e of library.entries(ort.libRel)) {
      anzahl++;
      if (!e.isDir) summe += e.size;
      if (e.mtime > juengste) juengste = e.mtime;
    }
  } else {
    try { ordner = fs.statSync(ort.curAbs).mtimeMs; } catch (e) { return "weg"; }
    let ents = [];
    try { ents = fs.readdirSync(ort.curAbs, { withFileTypes: true }); } catch (e) { return "weg"; }
    for (const e of ents) {
      let st;
      try { st = fs.statSync(path.join(ort.curAbs, e.name)); } catch (err) { continue; }
      anzahl++;
      if (!st.isDirectory()) summe += st.size;
      if (st.mtimeMs > juengste) juengste = st.mtimeMs;
    }
  }
  const teile = [ordner, anzahl, juengste, summe];
  if (!ort.inLib && !ort.inChat && ort.cur === "") {
    const fs2 = shares.fingerprintFor(me);
    teile.push(fs2.anzahl, fs2.letzte, library.grants(me).length);
  }
  return teile.join("-");
}

// Takt-Abruf der Oberflaeche: nur der Fingerabdruck, sonst nichts. Weicht er
// vom mitgelieferten Wert ab (data-fp an #page), holt der Client die Liste
// ueber den vorhandenen AJAX-Weg nach.
router.get("/changed", loginRequired, (req, res) => {
  const me = req.session.user;
  const ort = ordnerAusP(me, req.query.p);
  res.set("Cache-Control", "no-store");
  // Ordner weg oder nie erlaubt: ein Wert, der garantiert abweicht — dann
  // laedt der Client nach und landet ueber GET / auf der obersten Ebene.
  res.json({ fp: ort ? listFingerprint(me, ort) : "weg" });
});

// --- Suche ------------------------------------------------------------
// Autovervollstaendigung im Anwendungs-Menue: sucht in den ANZEIGENAMEN aller
// Dateien, die der Anfragende sehen darf — eigene (ueber alle Ordner hinweg)
// plus die ihm freigegebenen. Nie darueber hinaus: die Liste wird aus
// dirFor(me) und shares.listForUser(me) gebaut, ein fremder Pfad kann also gar
// nicht erst hineingeraten.
//
// Die Antwort traegt je Treffer schon alles, was die Oberflaeche zum Oeffnen
// braucht — und zwar in denselben Feldern, die auch die Dateiliste benutzt
// (js/search.js haengt daraus .note-open/.image-open bzw. einen /edit-Link).

// Vergleichsform: Kleinschreibung ohne diakritische Zeichen, damit
// "prasentation" auch "Präsentation" findet.
function searchNorm(s) {
  return s.normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // zerlegte Akzente wegwerfen: ä -> a
    .replace(/ß/g, "ss")            // wird nicht zerlegt, aber gerne "ss" getippt
    .toLowerCase();
}

const SEARCH_MAX = 12;

router.get("/search", loginRequired, (req, res) => {
  const me = req.session.user;
  const q = searchNorm(String(req.query.q || "").trim());
  if (!q) return res.json([]);

  const hits = [];
  const seen = new Set();
  const add = (owner, relpath, ownerName, canedit) => {
    const key = `${owner}/${relpath}`;
    if (seen.has(key)) return;
    const abs = pathFor(owner, relpath);
    if (!fs.existsSync(abs)) return;          // verwaiste Freigabe
    const name = path.basename(relpath);
    const label = labelFor(relpath, owner);
    const pos = searchNorm(label).indexOf(q);
    if (pos === -1) return;
    seen.add(key);
    const dir = path.dirname(relpath);
    hits.push({
      owner, relpath, label,
      isNote: /\.md$/i.test(name),
      isImage: isImageName(name),
      isVideo: isVideoName(name),
      isAudio: isAudioName(name),
      icon: iconFor(name),
      canedit,
      // Woher stammt der Treffer? Bei eigenen der Ordner, bei fremden der
      // Besitzer — beides beantwortet "welches von den gleichnamigen ist es?"
      hint: ownerName || (dir === "." ? "" : dir),
      // Treffer am Wortanfang zuerst, dann alphabetisch
      _pos: pos,
    });
  };

  // Dateien der Bibliothek — nur aus den freigeschalteten Baeumen
  // (grantedFolders), nie darueber hinaus. Anders als eigene Dateien haben sie
  // keinen Besitzer; die Links stehen weiter unten.
  // Ordner sind bewusst KEIN Treffer: gesucht wird nach Dokumenten, ein
  // Verzeichnis waere nur ein Umweg dorthin.
  // wurzel/wurzelName: die Freigabe, unter der der Treffer liegt. Angezeigt
  // wird ihr Anzeigename im Herkunftshinweis, sonst stuende dort wieder der
  // Ordnername aus dem Dateisystem.
  const addLib = (rel, wurzel, wurzelName) => {
    const name = path.basename(rel);
    const pos = searchNorm(name).indexOf(q);
    if (pos === -1) return;
    const ordner = path.dirname(wurzelName + rel.slice(wurzel.length));
    hits.push({
      owner: "", relpath: rel, label: name, isLib: true,
      isNote: false,
      isImage: isImageName(name),
      isVideo: isVideoName(name),
      isAudio: isAudioName(name),
      isDoc: isDocName(name),
      isText: texttypen.istText(name),
      icon: iconFor(name),
      canedit: false,
      // Herkunft wie bei den uebrigen Treffern: die Antwort auf "welches von
      // den gleichnamigen ist es?" — hier der Weg innerhalb der Bibliothek
      hint: ordner === "." ? req.t("files.library") : `${req.t("files.library")} · ${ordner}`,
      _pos: pos,
    });
  };

  walkFiles(dirFor(me)).forEach((rel) => add(me, rel, "", true));
  shares.listForUser(me).forEach((s) => add(s.owner, s.filename, s.owner_name, s.perm === "edit"));
  // lib=0 blendet die Bibliothek aus: die @-Verlinkung im Notiz-Editor
  // (js/notes/mention.js) baut ihre Verweise aus owner+relpath — beides hat
  // eine Bibliotheksdatei nicht, der Verweis liefe ins Leere.
  if (req.query.lib !== "0") {
    for (const g of library.grants(me)) {
      const name = library.labelOf(g);
      for (const e of library.walkUnder(g.folder)) {
        if (!e.isDir) addLib(e.rel, g.folder, name);
      }
    }
  }

  hits.sort((a, b) => a._pos - b._pos
    || a.label.localeCompare(b.label, "de", { sensitivity: "base" }));
  res.json(hits.slice(0, SEARCH_MAX).map((h) => {
    delete h._pos;
    // Links erst hier bauen — so steht die Pfadkodierung an genau einer Stelle
    if (h.isLib) {
      const lp = encPath(h.relpath);
      // href ist der Weg fuer alles, was kein Video/Bild ist: Dokumente in die
      // Euro-Office-Ansicht, der Rest in den Download.
      return { ...h, src: `${BASE}/lib/media/${lp}`, download: `${BASE}/lib/download/${lp}`,
        href: h.isDoc ? `${BASE}/edit/~lib/${lp}` : `${BASE}/lib/download/${lp}` };
    }
    const p = `${encodeURIComponent(h.owner)}/${encPath(h.relpath)}`;
    if (h.isImage) return { ...h, src: `${BASE}/image/${p}`, download: `${BASE}/download/${p}` };
    // Videos oeffnen denselben Abspiel-Dialog wie in der Liste — ein
    // /edit-Link liefe in einen Euro-Office-Editor, der damit nichts anfangen kann
    if (h.isVideo) return { ...h, src: `${BASE}/video/${p}`, download: `${BASE}/download/${p}` };
    // Ton ebenso — eigene Route, damit der Content-Type aus AUDIO_TYPES kommt
    if (h.isAudio) return { ...h, src: `${BASE}/audio/${p}`, download: `${BASE}/download/${p}` };
    return h.isNote ? h : { ...h, href: `${BASE}/edit/${p}` };
  }));
});

// Kurzinfo zu EINER Datei — fuer das Hover-Kaertchen an Verweisen im Notiztext
// (public/js/files/file-tip.js). Notizen brauchen das nicht: die zeigen dort
// ihre gewohnte Inhaltsvorschau ueber /notes/raw + /notes/meta.
router.get("/fileinfo/:owner/*", loginRequired, (req, res) => {
  const me = req.session.user;
  const owner = req.params.owner, fid = req.params[0];
  const acc = accessFor(me, owner, fid);
  if (!acc) return res.sendStatus(404);
  const abs = pathFor(owner, fid);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return res.sendStatus(404);

  const st = fs.statSync(abs);
  const name = path.basename(fid);
  const info = {
    label: labelFor(fid, owner), icon: iconFor(name),
    size: formatSize(st.size, req.lang), modified: formatDate(st.mtimeMs, req.lang),
    isOwner: owner === me,
  };
  // Wer die Datei nicht besitzt, erfaehrt nur, VON WEM er sie hat — nicht, wer
  // sie sonst noch bekommen hat. Die Empfaengerliste gehoert dem Besitzer;
  // dieselbe Aufteilung wie bei den Badges der Dateiliste.
  if (info.isOwner) {
    info.shares = shares.listForFile(owner, fid).map((s) => ({
      username: s.target, name: s.display_name, perm: s.perm,
      hasAvatar: avatars.has(s.target),
    }));
  } else {
    const u = users.get(owner);
    info.sharedBy = {
      username: owner, name: u ? u.display_name : owner, perm: acc,
      hasAvatar: avatars.has(owner),
    };
  }
  res.json(info);
});

// neuer Unterordner im aktuellen Ordner
router.post("/mkdir", loginRequired, (req, res) => {
  const cur = securePath(req.body.dir || "");
  const name = secureFilename((req.body.name || "").trim());
  if (cur === null) return res.sendStatus(400);
  if (!name) {
    req.flash("err", req.t("files.err.noFolderName"));
    return redirectDir(req, res);
  }
  const rel = cur ? `${cur}/${name}` : name;
  const p = path.join(dirFor(req.session.user), rel);
  if (fs.existsSync(p)) req.flash("err", req.t("files.err.exists", { name }));
  else { fs.mkdirSync(p); req.flash("ok", req.t("files.ok.mkdir", { name })); }
  redirectDir(req, res);
});

// Ordner loeschen — nur eigene und nur, wenn er leer ist
router.post("/rmdir/*", loginRequired, (req, res) => {
  const rel = req.params[0];
  const p = path.join(dirFor(req.session.user), rel);
  if (securePath(rel) !== rel || rel === "" ||
      !fs.existsSync(p) || !fs.statSync(p).isDirectory()) {
    req.flash("err", req.t("files.err.folderNotFound"));
  } else if (fs.readdirSync(p).length > 0) {
    req.flash("err", req.t("files.err.notEmpty", { name: path.basename(rel) }));
  } else {
    fs.rmdirSync(p);
    // die gemerkte Sortierung mit weg — sonst erbte sie ein spaeter gleich
    // benannter Ordner
    foldersort.remove(req.session.user, rel);
    foldersort.setKacheln(req.session.user, rel, false);
    req.flash("ok", req.t("files.ok.rmdir", { name: path.basename(rel) }));
  }
  redirectDir(req, res);
});

// Datei in einen anderen eigenen Ordner verschieben ("" = oberste Ebene).
// Nur eigene Dateien; Freigaben haengen am Pfad und wandern mit.
router.post("/move/*", loginRequired, (req, res) => {
  const me = req.session.user;
  const fid = req.params[0];
  const to = securePath((req.body.to || "").trim());
  const base = path.basename(fid || "");
  const dest = to ? `${to}/${base}` : base;
  const destDirAbs = to ? path.join(dirFor(me), to) : dirFor(me);

  if (accessFor(me, me, fid) !== "owner" || to === null) {
    req.flash("err", req.t("files.err.notFound"));
  } else if (!fs.existsSync(destDirAbs) || !fs.statSync(destDirAbs).isDirectory()) {
    req.flash("err", req.t("files.err.targetNotFound"));
  } else if (dest === fid) {
    req.flash("err", req.t("files.err.alreadyThere"));
  } else if (fs.existsSync(pathFor(me, dest))) {
    req.flash("err", req.t("files.err.existsInTarget", { name: base }));
  } else {
    fs.renameSync(pathFor(me, fid), pathFor(me, dest));
    vorschau.entfernen(me, pathFor(me, fid)); // entsteht am neuen Ort neu
    shares.rename(me, fid, dest);
    notifications.rename(me, fid, dest);
    notemeta.rename(me, fid, dest);
    req.flash("ok", req.t("files.ok.moved", { name: base, target: to || req.t("files.mine") }));
  }
  redirectDir(req, res);
});

const upload = multer({
  storage: multer.memoryStorage(),
  // Dateinamen als UTF-8 lesen. Browser schicken sie so, multer nimmt ohne
  // diese Angabe Latin-1 an — aus "Звіт.txt" wurde dann Zeichensalat.
  defParamCharset: "utf8",
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: MAX_UPLOAD_FILES },
});
router.post("/upload", loginRequired, (req, res) => {
  // multer manuell aufrufen: eine zu grosse Datei bzw. zu viele auf einmal
  // (am Client vorbeigemogelt) sollen ein sauberer Flash sein, kein 500er
  upload.array("file", MAX_UPLOAD_FILES)(req, res, (err) => {
    if (err) {
      req.flash("err", err.code === "LIMIT_FILE_COUNT"
        ? req.t("upload.err.tooMany", { n: MAX_UPLOAD_FILES })
        : req.t("upload.err.tooBig", { n: MAX_UPLOAD_MB }));
      return redirectDir(req, res);
    }
    const cur = securePath(req.body.dir || "");
    const dateien = req.files || [];
    let geschrieben = 0;
    if (cur !== null) {
      for (const f of dateien) {
        if (!f.originalname) continue;
        // secureFilename kann leer zurueckgeben (Name besteht nur aus
        // unzulaessigen Zeichen) — solche werden still uebersprungen, wie
        // vorher auch bei der einzelnen Datei.
        const base = secureFilename(f.originalname);
        if (!base) continue;
        fs.writeFileSync(pathFor(req.session.user, cur ? `${cur}/${base}` : base), f.buffer);
        geschrieben += 1;
      }
    }
    // Rueckmeldung nur bei mehreren: bei einer einzelnen sieht man das
    // Ergebnis unmittelbar in der Liste, ein Flash waere dort nur Laerm.
    if (geschrieben > 1) req.flash("ok", req.t("upload.ok", { n: geschrieben }));
    else if (!geschrieben && dateien.length) req.flash("err", req.t("upload.err.nothing"));
    redirectDir(req, res);
  });
});

// Besitzer und Nur-Lesende duerfen herunterladen
router.get("/download/:owner/*", loginRequired, (req, res) => {
  const owner = req.params.owner, fid = req.params[0];
  if (!accessFor(req.session.user, owner, fid)) return res.sendStatus(404);
  res.download(pathFor(owner, fid), path.basename(fid));
});

// POST (nicht GET), damit kein Link-Prefetch versehentlich loescht.
// Loeschen darf ausschliesslich der Besitzer.
router.post("/delete/:owner/*", loginRequired, (req, res) => {
  const owner = req.params.owner, fid = req.params[0];
  if (accessFor(req.session.user, owner, fid) !== "owner") {
    req.flash("err", req.t("files.err.ownerOnly"));
    return redirectDir(req, res);
  }
  fs.unlinkSync(pathFor(owner, fid));
  vorschau.entfernen(owner, pathFor(owner, fid));
  shares.unshareAll(owner, fid);        // Freigaben mit entfernen
  notifications.removeForFile(owner, fid); // und die Nachrichten dazu
  notemeta.remove(owner, fid);     // Notiz-Metadaten mit entfernen
  req.flash("ok", req.t("files.ok.deleted", { name: path.basename(fid) }));
  redirectDir(req, res);
});

module.exports = { router };
