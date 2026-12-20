// Media-Ansicht: aus Ordnern, die ein Nutzer als "Filme" oder "Serien"
// markiert hat, einen Katalog bauen — Filme als einzelne Titel, Serien
// gegliedert nach Staffel und Folge.
//
// Quellen sind die geteilte Bibliothek (src 'lib', Pfade relativ zu
// SHARED_LIB, Leserecht ueber library.mayRead) und die eigene Ablage
// (src 'own', Pfade relativ zu dirFor(user)). Abgespielt wird ueber die
// vorhandenen Routen (/lib/media/*, /video/:owner/*) — dieses Modul liefert
// nur die Beschreibung, nie Dateiinhalte.
//
// Erkennung OHNE Metadaten-Dienst, rein aus den Namen:
//   Film:  liegt die Videodatei allein in einem eigenen Ordner, ist der
//          Ordnername der Titel ("Das Boot (1981)/Das Boot.mkv"), sonst der
//          Dateiname. "(1981)" wird zur Jahreszahl.
//   Serie: jeder Unterordner des markierten Ordners ist eine Serie; Staffel
//          und Folge aus "S04E10" bzw. "4x10", ersatzweise aus einem Ordner
//          "Season 04"/"Staffel 4". Der Folgentitel ist, was nach dem
//          "S04E10 - " steht.
// Bilder: liegt im Ordner ein poster.jpg/folder.jpg/cover.jpg (Kodi-Brauch)
// oder neben der Datei ein "<name>-poster.jpg", wird es verwendet; sonst,
// wenn TMDB_TOKEN gesetzt ist, das Bild von TMDB (tmdb.js); sonst baut die
// Oberflaeche eine Titelkarte.
const fs = require("fs");
const path = require("path");

const { db } = require("./db");
const library = require("./library");
const tmdb = require("./tmdb");
const { dirFor, securePath, encPath } = require("./storage");
const { BASE, VIDEO_TYPES, IMAGE_TYPES } = require("./config");

const ARTEN = ["filme", "serien"];
const QUELLEN = ["lib", "own"];

// Gemerkt wie der Suchindex der Bibliothek: ein Durchlauf ueber eine
// Filmsammlung auf dem NAS kostet, aendern tut sie sich selten.
const TTL = 60 * 1000;
const MAX_DATEIEN = 20000;
const MAX_TIEFE = 8;
const cache = new Map();

function endung(name) {
  return (name.split(".").pop() || "").toLowerCase();
}
const istVideo = (n) => !!VIDEO_TYPES[endung(n)];
const istBild = (n) => !!IMAGE_TYPES[endung(n)];

// --- Zuordnungen ------------------------------------------------------
function ordner(username) {
  return db().prepare("SELECT src, folder, kind FROM media_folders WHERE username=? ORDER BY folder")
    .all(username);
}

// Map "src:folder" -> kind, fuer die Zeilenmenues der Dateiliste
function ordnerMap(username) {
  const m = new Map();
  for (const o of ordner(username)) m.set(`${o.src}:${o.folder}`, o.kind);
  return m;
}

// Absoluter Pfad eines Ordners, wenn der Nutzer ihn sehen darf — sonst null.
function ordnerAbs(username, src, folder) {
  if (src === "lib") {
    if (!library.mayRead(username, folder)) return null;
    const abs = library.absOf(folder);
    return abs && library.isDir(abs) ? abs : null;
  }
  if (src === "own") {
    const rel = securePath(folder);
    if (!rel) return null;
    const abs = path.join(dirFor(username), rel);
    try { return fs.statSync(abs).isDirectory() ? abs : null; } catch (e) { return null; }
  }
  return null;
}

// kind '' entfernt die Zuordnung. Rueckgabe false bei unzulaessiger Eingabe.
function setzen(username, src, folder, kind) {
  if (!QUELLEN.includes(src) || typeof folder !== "string") return false;
  // dieselbe Schreibweise wie die Dateiliste, sonst passt die Marke im
  // Zeilenmenue nicht mehr zum gespeicherten Eintrag
  const f = src === "lib" ? library.safeRel(folder) : securePath(folder.replace(/^\/+|\/+$/g, ""));
  if (!f || (src === "own" && f !== folder.replace(/^\/+|\/+$/g, ""))) return false;
  if (!kind) {
    db().prepare("DELETE FROM media_folders WHERE username=? AND src=? AND folder=?").run(username, src, f);
    return true;
  }
  if (!ARTEN.includes(kind) || !ordnerAbs(username, src, f)) return false;
  db().prepare(`INSERT INTO media_folders (username, src, folder, kind) VALUES (?,?,?,?)
                ON CONFLICT(username, src, folder) DO UPDATE SET kind=excluded.kind`)
    .run(username, src, f, kind);
  return true;
}

// --- Dateisystem ------------------------------------------------------
// Alle Dateien unter abs: [{ rel, name, mtime }], rel relativ zu abs.
// Punkt-Namen bleiben draussen (dort liegen z.B. aufgehobene Originale).
// Symlinks, die aus der Wurzel herausfuehren, werden nicht verfolgt.
function dateienUnter(abs, wurzel) {
  const out = [];
  const stapel = [{ abs, rel: "", tiefe: 0 }];
  while (stapel.length && out.length < MAX_DATEIEN) {
    const k = stapel.pop();
    if (k.tiefe > MAX_TIEFE) continue;
    let ents = [];
    try { ents = fs.readdirSync(k.abs, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of ents) {
      if (e.name.startsWith(".")) continue;
      const p = path.join(k.abs, e.name);
      let real, st;
      try { real = fs.realpathSync(p); st = fs.statSync(real); } catch (err) { continue; }
      if (!real.startsWith(wurzel + path.sep)) continue;
      const rel = k.rel ? `${k.rel}/${e.name}` : e.name;
      if (st.isDirectory()) stapel.push({ abs: real, rel, tiefe: k.tiefe + 1 });
      else if (st.isFile() && (istVideo(e.name) || istBild(e.name)))
        out.push({ rel, name: e.name, mtime: st.mtimeMs, size: st.size });
    }
  }
  return out;
}

// --- Namen deuten -----------------------------------------------------
function stamm(name) {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}

// "Das.Boot.1981" -> "Das Boot 1981"; Namen mit Leerzeichen bleiben, wie sie sind
function lesbar(text) {
  let t = text;
  if (!/\s/.test(t)) t = t.replace(/[._]+/g, " ");
  return t.replace(/\s+/g, " ").trim();
}

// "Das Boot (1981)" -> { titel: "Das Boot", jahr: 1981 }
// Auch ohne Klammern am Ende ("Das.Boot.1981", "Das_Boot_1981" — so sieht
// es nach secureFilename in der eigenen Ablage aus). Ein Jahr in der Zukunft
// ist keines ("Blade Runner 2049"), ein Titel, der NUR aus der Zahl besteht
// ("2012"), bleibt der Titel.
function titelJahr(text) {
  const t = lesbar(text);
  const m = t.match(/^(.*?)[\s.]*[([]((?:19|20)\d\d)[)\]]\s*$/)
    || t.match(/^(.*?\S)\s+((?:19|20)\d\d)$/);
  if (m && m[1] && Number(m[2]) <= new Date().getFullYear() + 1)
    return { titel: m[1].trim(), jahr: Number(m[2]) };
  return { titel: t, jahr: null };
}

const POSTER = ["poster", "folder", "cover"];
const FANART = ["fanart", "backdrop", "background"];

// Bild in einem Ordner suchen: dateien ist die Liste aus dateienUnter,
// dir der Ordner relativ dazu ("" = Wurzel), namen die erlaubten Stämme.
function bildIn(bilder, dir, namen) {
  for (const n of namen) {
    const hit = bilder.find((b) => path.posix.dirname(b.rel) === (dir || ".")
      && stamm(b.name).toLowerCase() === n);
    if (hit) return hit.rel;
  }
  return null;
}

// "<film>-poster.jpg" direkt neben der Videodatei
function bildNeben(bilder, rel, art) {
  const dir = path.posix.dirname(rel);
  const s = stamm(path.posix.basename(rel)).toLowerCase();
  const hit = bilder.find((b) => path.posix.dirname(b.rel) === dir
    && stamm(b.name).toLowerCase() === `${s}-${art}`);
  return hit ? hit.rel : null;
}

const SXE = /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?:[ ._-]?e?(\d{1,3}))?/i;
const NXM = /(?:^|[^0-9])(\d{1,2})x(\d{2,3})(?:[^0-9]|$)/i;
const STAFFEL_DIR = /^(?:season|staffel|s)[ ._-]*(\d{1,2})$/i;

function folgeAus(rel) {
  const name = stamm(path.posix.basename(rel));
  let m = name.match(SXE), staffel = null, folge = null, rest = "";
  if (m) {
    staffel = Number(m[1]); folge = Number(m[2]);
    rest = name.slice(m.index + m[0].length);
  } else if ((m = name.match(NXM))) {
    staffel = Number(m[1]); folge = Number(m[2]);
    rest = name.slice(m.index + m[0].length);
  }
  if (staffel === null) {
    for (const teil of path.posix.dirname(rel).split("/").reverse()) {
      const d = teil.match(STAFFEL_DIR);
      if (d) { staffel = Number(d[1]); break; }
    }
  }
  // Folgentitel: was hinter "S04E10 - " steht; ohne Muster der ganze Name
  let titel = lesbar(rest).replace(/^[\s\-–:._]+/, "").trim();
  if (!m) titel = lesbar(name);
  return { staffel: staffel === null ? 1 : staffel, folge, titel };
}

// --- URLs -------------------------------------------------------------
function quelle(username, src) {
  if (src === "lib") return {
    video: (rel) => `${BASE}/lib/media/${encPath(rel)}`,
    bild: (rel) => `${BASE}/lib/media/${encPath(rel)}`,
  };
  const o = encodeURIComponent(username);
  return {
    video: (rel) => `${BASE}/video/${o}/${encPath(rel)}`,
    bild: (rel) => `${BASE}/image/${o}/${encPath(rel)}`,
  };
}

const verbinde = (a, b) => (a ? `${a}/${b}` : b);

// --- Katalog ----------------------------------------------------------
function filmeAus(username, o, abs, wurzel) {
  const alle = dateienUnter(abs, wurzel);
  const videos = alle.filter((d) => istVideo(d.name) && !/(^|[ ._-])sample([ ._-]|$)/i.test(stamm(d.name)));
  const bilder = alle.filter((d) => istBild(d.name));
  // Wie viele Videos je Ordner? Nur ein einzelnes darf den Ordnernamen tragen.
  const jeOrdner = new Map();
  for (const v of videos) {
    const d = path.posix.dirname(v.rel);
    jeOrdner.set(d, (jeOrdner.get(d) || 0) + 1);
  }
  const url = quelle(username, o.src);
  return videos.map((v) => {
    const dir = path.posix.dirname(v.rel);
    const eigenerOrdner = dir !== "." && jeOrdner.get(dir) === 1;
    const { titel, jahr } = titelJahr(eigenerOrdner ? path.posix.basename(dir) : stamm(v.name));
    const poster = bildNeben(bilder, v.rel, "poster") || (eigenerOrdner ? bildIn(bilder, dir, POSTER) : null);
    const fanart = bildNeben(bilder, v.rel, "fanart") || (eigenerOrdner ? bildIn(bilder, dir, FANART) : null);
    const rel = verbinde(o.folder, v.rel);
    return {
      id: `${o.src}:${rel}`, titel, jahr,
      src: url.video(rel),
      poster: poster ? url.bild(verbinde(o.folder, poster)) : null,
      fanart: fanart ? url.bild(verbinde(o.folder, fanart)) : null,
      hinzu: v.mtime, groesse: v.size,
    };
  });
}

function serienAus(username, o, abs, wurzel) {
  const alle = dateienUnter(abs, wurzel);
  const url = quelle(username, o.src);
  // Gruppieren nach erstem Pfadteil. Liegen Folgen direkt im markierten
  // Ordner, ist dieser Ordner selbst die (einzige) Serie.
  const gruppen = new Map();
  for (const d of alle) {
    const i = d.rel.indexOf("/");
    const key = i === -1 ? "" : d.rel.slice(0, i);
    if (!gruppen.has(key)) gruppen.set(key, []);
    gruppen.get(key).push(d);
  }
  const serien = [];
  for (const [key, dateien] of gruppen) {
    const videos = dateien.filter((d) => istVideo(d.name));
    if (!videos.length) continue;
    const bilder = dateien.filter((d) => istBild(d.name));
    const { titel, jahr } = titelJahr(key || path.posix.basename(o.folder));
    const poster = bildIn(bilder, key, POSTER);
    const fanart = bildIn(bilder, key, FANART);
    const folgen = videos.map((v) => {
      const f = folgeAus(key ? v.rel.slice(key.length + 1) : v.rel);
      const rel = verbinde(o.folder, v.rel);
      return { id: `${o.src}:${rel}`, staffel: f.staffel, folge: f.folge, titel: f.titel,
        src: url.video(rel), hinzu: v.mtime, _name: v.rel };
    }).sort((a, b) => a.staffel - b.staffel
      || (a.folge ?? 9999) - (b.folge ?? 9999)
      || a._name.localeCompare(b._name, "de", { numeric: true }));
    folgen.forEach((f) => { delete f._name; });
    const sid = `${o.src}:${verbinde(o.folder, key)}`;
    serien.push({
      id: sid, titel, jahr,
      poster: poster ? url.bild(verbinde(o.folder, poster)) : null,
      fanart: fanart ? url.bild(verbinde(o.folder, fanart)) : null,
      staffeln: [...new Set(folgen.map((f) => f.staffel))],
      folgen,
      hinzu: Math.max(...folgen.map((f) => f.hinzu)),
    });
  }
  return serien;
}

function teilkatalog(username, o) {
  const key = `${username}\0${o.src}\0${o.folder}\0${o.kind}`;
  const g = cache.get(key);
  if (g && Date.now() - g.at < TTL) return g.liste;
  const abs = ordnerAbs(username, o.src, o.folder);
  let liste = [];
  if (abs) {
    const wurzel = o.src === "lib" ? library.root() : fs.realpathSync(dirFor(username));
    liste = o.kind === "filme" ? filmeAus(username, o, abs, wurzel) : serienAus(username, o, abs, wurzel);
  }
  cache.set(key, { at: Date.now(), liste });
  return liste;
}

// Gesamter Katalog eines Nutzers: { filme, serien, weiter, ordner }
function katalog(username) {
  const zuordnungen = ordner(username);
  const filme = [], serien = [];
  const gesehen = new Set();
  for (const o of zuordnungen) {
    for (const e of teilkatalog(username, o)) {
      // ein Titel kann ueber zwei markierte Ordner doppelt hereinkommen
      // (z.B. "movies/all" und "movies/fsk12") — nur einmal zeigen
      if (gesehen.has(e.id)) continue;
      gesehen.add(e.id);
      (o.kind === "filme" ? filme : serien).push(e);
    }
  }
  // Fehlende Bilder von TMDB ergaenzen — eigene Dateien im Ordner haben
  // Vorrang. Kopien, damit der zwischengespeicherte Teilkatalog unberuehrt
  // bleibt (der TMDB-Stand aendert sich, waehrend der Cache noch gilt).
  if (tmdb.aktiv()) {
    const bildUrl = (name) => name && `${BASE}/mediathek/tmdb/${name}`;
    const anreichern = (liste, art) => liste.forEach((e, i) => {
      const m = tmdb.meta(art, e.titel, e.jahr);
      if (!m) return;
      // namensJahr: das Jahr aus dem Dateinamen — Teil des TMDB-Schluessels,
      // die Korrektur von Hand braucht es unveraendert
      liste[i] = { ...e, namensJahr: e.jahr, jahr: e.jahr || m.jahr || null, poster: e.poster || bildUrl(m.poster),
        fanart: e.fanart || bildUrl(m.fanart), inhalt: m.inhalt || null };
    });
    anreichern(filme, "film");
    anreichern(serien, "serie");
  }
  const sortTitel = (a, b) => a.titel.localeCompare(b.titel, "de", { numeric: true, sensitivity: "base" });
  filme.sort(sortTitel);
  serien.sort(sortTitel);

  // Weiterschauen: gemerkte Staende, die noch zu einem Titel im Katalog passen
  const staende = db().prepare(
    "SELECT item, pos, dauer, updated FROM media_progress WHERE username=? ORDER BY updated DESC LIMIT 60")
    .all(username);
  const fortschritt = {};
  for (const s of staende) fortschritt[s.item] = { pos: s.pos, dauer: s.dauer };
  const filmById = new Map(filme.map((f) => [f.id, f]));
  const folgeById = new Map();
  for (const s of serien) for (const f of s.folgen) folgeById.set(f.id, s);
  const weiter = [];
  const serieSchon = new Set();
  for (const s of staende) {
    if (filmById.has(s.item)) weiter.push({ art: "film", id: s.item });
    else if (folgeById.has(s.item)) {
      const serie = folgeById.get(s.item);
      if (serieSchon.has(serie.id)) continue;   // je Serie nur die zuletzt gesehene Folge
      serieSchon.add(serie.id);
      weiter.push({ art: "folge", id: s.item, serie: serie.id });
    }
    if (weiter.length >= 20) break;
  }
  return {
    filme, serien, weiter, fortschritt,
    tmdb: { aktiv: tmdb.aktiv(), offen: tmdb.offen() },
    ordner: zuordnungen.map((o) => ({
      src: o.src, folder: o.folder, kind: o.kind,
      label: o.src === "lib" ? bibName(username, o.folder) : o.folder,
    })),
  };
}

// Anzeigename eines Bibliotheksordners fuer DIESEN Nutzer: Freigabename +
// Rest des Pfades ("Filme · fsk12"), damit der Dateisystem-Name nicht durch
// die Hintertuer zurueckkommt.
function bibName(username, folder) {
  const g = library.grants(username).filter((e) => folder === e.folder || folder.startsWith(e.folder + "/"))
    .sort((a, b) => b.folder.length - a.folder.length)[0];
  if (!g) return path.posix.basename(folder);
  const rest = folder.slice(g.folder.length).replace(/^\//, "");
  return rest ? `${library.labelOf(g)} · ${rest}` : library.labelOf(g);
}

// --- Wiedergabestand --------------------------------------------------
// Gegen Ende (letzte 3 % bzw. 2 Minuten) gilt der Titel als gesehen: der
// Stand wird geloescht, er faellt aus "Weiterschauen" heraus.
function merken(username, item, pos, dauer) {
  if (typeof item !== "string" || !/^(lib|own):./.test(item) || item.length > 2000) return false;
  const p = Number(pos), d = Number(dauer);
  if (!Number.isFinite(p) || !Number.isFinite(d) || p < 0 || d <= 0) return false;
  if (p < 30 || d - p < Math.min(120, d * 0.03)) {
    // die ersten Sekunden zaehlen nicht als angefangen, das Ende als gesehen
    if (d - p < Math.min(120, d * 0.03))
      db().prepare("DELETE FROM media_progress WHERE username=? AND item=?").run(username, item);
    return true;
  }
  db().prepare(`INSERT INTO media_progress (username, item, pos, dauer, updated) VALUES (?,?,?,?,?)
                ON CONFLICT(username, item) DO UPDATE SET pos=excluded.pos, dauer=excluded.dauer,
                updated=excluded.updated`)
    .run(username, item, p, d, Date.now());
  return true;
}

function vergessen(username, item) {
  db().prepare("DELETE FROM media_progress WHERE username=? AND item=?").run(username, item);
}

// Nach einer Zuordnungsaenderung soll der naechste Abruf frisch lesen
function cacheLeeren(username) {
  for (const k of cache.keys()) if (k.startsWith(username + "\0")) cache.delete(k);
}

module.exports = { ordner, ordnerMap, setzen, katalog, merken, vergessen, cacheLeeren, folgeAus, titelJahr };
