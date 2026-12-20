// Poster, Hintergrundbilder und Kurzbeschreibungen fuer die Media-Ansicht von
// The Movie Database (TMDB). Nur aktiv, wenn TMDB_TOKEN gesetzt ist (der
// "API Read Access Token", geht im Authorization-Kopf mit, nie in der URL).
//
// Ablauf: mediathek.katalog() fragt je Titel meta(art, titel, jahr). Gibt es
// noch keinen Eintrag, kommt der Titel in eine Warteschlange, die im
// Hintergrund nacheinander abgearbeitet wird; der Katalog meldet die Zahl der
// offenen Titel, die Oberflaeche holt ihn dann nach ein paar Sekunden erneut.
//
// TMDB erfaehrt nur Titel und Jahr — Relays Server fragt, nie der Browser.
// Die Bilder werden einmal geladen und unter STATE_DIR/tmdb abgelegt; danach
// liefert Relay sie selbst aus (routes/mediathek.js).
const fs = require("fs");
const path = require("path");

const { db } = require("./db");
const { STATE_DIR } = require("./config");

const TOKEN = (process.env.TMDB_TOKEN || "").trim();
const API = "https://api.themoviedb.org/3";
const BILD = "https://image.tmdb.org/t/p";
const DIR = path.join(STATE_DIR, "tmdb");
const SPRACHE = "de-DE";

// Erneut versuchen: gescheiterte Abrufe nach einer Stunde, "nichts gefunden"
// nach einer Woche (vielleicht wurde der Titel inzwischen bei TMDB angelegt).
const WIEDER_FEHLER = 60 * 60 * 1000;
const WIEDER_NONE = 7 * 24 * 60 * 60 * 1000;
const PAUSE = 250;                   // zwischen zwei Titeln; TMDB erlaubt deutlich mehr
const MAX_BILD = 8 * 1024 * 1024;

const DATEI = /^(film|serie)-\d+-(p|b)\.jpg$/;

const aktiv = () => !!TOKEN;

const schluessel = (art, titel, jahr) => `${art}:${String(titel).toLowerCase().trim()}:${jahr || ""}`;

function datei(art, id, typ) {
  return `${art}-${id}-${typ}.jpg`;
}

// Pfad einer abgelegten Bilddatei — nur fuer Namen nach unserem Muster
function bildPfad(name) {
  return DATEI.test(name) ? path.join(DIR, name) : null;
}

// --- Warteschlange ------------------------------------------------------
const warte = new Map();             // key -> { art, titel, jahr }
let laeuft = false;

function einreihen(key, art, titel, jahr) {
  if (!aktiv() || warte.has(key)) return;
  warte.set(key, { art, titel, jahr });
  if (!laeuft) abarbeiten();
}

async function abarbeiten() {
  laeuft = true;
  try {
    while (warte.size) {
      const [key, t] = warte.entries().next().value;
      try {
        await nachschlagen(key, t);
      } catch (e) {
        speichern(key, { status: "fehler" });
        console.warn("[tmdb]", t.titel, "-", e.message);
      }
      warte.delete(key);
      await new Promise((r) => setTimeout(r, PAUSE));
    }
  } finally {
    laeuft = false;
  }
}

const offen = () => warte.size;

// --- Abruf ----------------------------------------------------------------
async function holeJson(pfad, params) {
  const url = new URL(API + pfad);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} fuer ${pfad}`);
  return r.json();
}

async function holeBild(pfadTmdb, groesse, ziel) {
  const r = await fetch(`${BILD}/${groesse}${pfadTmdb}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} fuer Bild`);
  if (!/^image\/jpeg\b/.test(r.headers.get("content-type") || "")) throw new Error("kein JPEG");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_BILD) throw new Error("Bild zu gross");
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${ziel}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, ziel);
}

async function suche(art, titel, jahr) {
  const pfad = art === "film" ? "/search/movie" : "/search/tv";
  const jahrFeld = art === "film" ? "year" : "first_air_date_year";
  const basis = { query: titel, language: SPRACHE, include_adult: "false" };
  let d = await holeJson(pfad, { ...basis, [jahrFeld]: jahr });
  // Jahr im Dateinamen daneben (Kinostart vs. Erstausstrahlung)? Dann ohne Jahr.
  if (!d.results?.length && jahr) d = await holeJson(pfad, basis);
  return d.results?.[0] || null;
}

async function nachschlagen(key, { art, titel, jahr }) {
  const treffer = await suche(art, titel, jahr);
  if (!treffer) return speichern(key, { status: "none" });
  await uebernehmen(key, art, treffer, "ok");
}

// Treffer (Such- oder Detail-Antwort von TMDB) samt Bildern ablegen
async function uebernehmen(key, art, treffer, status) {
  const id = treffer.id;
  let poster = 0, backdrop = 0;
  if (treffer.poster_path) {
    await holeBild(treffer.poster_path, "w500", path.join(DIR, datei(art, id, "p")));
    poster = 1;
  }
  if (treffer.backdrop_path) {
    await holeBild(treffer.backdrop_path, "w1280", path.join(DIR, datei(art, id, "b")));
    backdrop = 1;
  }
  speichern(key, {
    status, tmdb_id: id,
    titel: treffer.title || treffer.name || null,
    jahr: Number((treffer.release_date || treffer.first_air_date || "").slice(0, 4)) || null,
    inhalt: (treffer.overview || "").trim() || null,
    poster, backdrop,
  });
}

function speichern(key, m) {
  db().prepare(`INSERT INTO media_meta (key, status, tmdb_id, titel, jahr, inhalt, poster, backdrop, updated)
    VALUES (@key, @status, @tmdb_id, @titel, @jahr, @inhalt, @poster, @backdrop, @updated)
    ON CONFLICT(key) DO UPDATE SET status=excluded.status, tmdb_id=excluded.tmdb_id, titel=excluded.titel,
      jahr=excluded.jahr, inhalt=excluded.inhalt, poster=excluded.poster, backdrop=excluded.backdrop,
      updated=excluded.updated`)
    .run({ key, tmdb_id: null, titel: null, jahr: null, inhalt: null, poster: 0, backdrop: 0, ...m, updated: Date.now() });
}

// --- Abfrage aus dem Katalog ------------------------------------------------
// Liefert { poster, fanart, jahr, inhalt } (Bild-Dateinamen oder null) bzw. null,
// solange nichts Brauchbares vorliegt. Reiht fehlende oder abgelaufene
// Eintraege zum Nachschlagen ein.
function meta(art, titel, jahr) {
  if (!titel) return null;
  const key = schluessel(art, titel, jahr);
  const row = db().prepare("SELECT * FROM media_meta WHERE key=?").get(key);
  const alter = row ? Date.now() - row.updated : Infinity;
  if (!row
    || (row.status === "fehler" && alter > WIEDER_FEHLER)
    || (row.status === "none" && alter > WIEDER_NONE)) einreihen(key, art, titel, jahr);
  if (!row || (row.status !== "ok" && row.status !== "wahl")) return null;
  return {
    poster: row.poster ? datei(art, row.tmdb_id, "p") : null,
    fanart: row.backdrop ? datei(art, row.tmdb_id, "b") : null,
    jahr: row.jahr,
    inhalt: row.inhalt,
  };
}

// --- Korrektur von Hand (nur Admins, routes/mediathek.js) ---------------------
// Status 'wahl' = ein Admin hat den Treffer gewaehlt, 'aus' = bewusst ohne
// TMDB. Beide werden nie automatisch neu nachgeschlagen.

// Trefferliste fuer die Auswahl. Vorschaubilder gehen ueber vorschau(), damit
// auch hier nur Relays Server mit TMDB spricht.
async function kandidaten(art, query, jahr) {
  const pfad = art === "film" ? "/search/movie" : "/search/tv";
  const jahrFeld = art === "film" ? "year" : "first_air_date_year";
  const basis = { query, language: SPRACHE, include_adult: "false" };
  let d = jahr ? await holeJson(pfad, { ...basis, [jahrFeld]: jahr }) : { results: [] };
  if (!d.results?.length) d = await holeJson(pfad, basis);
  return (d.results || []).slice(0, 18).map((r) => ({
    id: r.id,
    titel: r.title || r.name || "",
    original: (r.original_title || r.original_name || "") !== (r.title || r.name || "") ? (r.original_title || r.original_name) : null,
    jahr: Number((r.release_date || r.first_air_date || "").slice(0, 4)) || null,
    poster: r.poster_path || null,
  }));
}

const VORSCHAU = /^\/[A-Za-z0-9_-]+\.(jpg|png)$/;

// Kleines Vorschaubild (w185) fuer die Auswahl durchreichen
async function vorschau(pfadTmdb) {
  if (!VORSCHAU.test(pfadTmdb || "")) return null;
  const r = await fetch(`${BILD}/w185${pfadTmdb}`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const typ = r.headers.get("content-type") || "";
  if (!/^image\/(jpeg|png)\b/.test(typ)) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.length > MAX_BILD ? null : { typ, buf };
}

// tmdbId: Zahl = diesen Treffer nehmen; "aus" = kein TMDB-Bild;
// "auto" = Korrektur verwerfen, wieder automatisch nachschlagen.
async function festlegen(art, titel, jahr, tmdbId) {
  const key = schluessel(art, titel, jahr);
  if (tmdbId === "auto") {
    db().prepare("DELETE FROM media_meta WHERE key=?").run(key);
    einreihen(key, art, titel, jahr);
    return true;
  }
  if (tmdbId === "aus") { speichern(key, { status: "aus" }); return true; }
  const id = Number(tmdbId);
  if (!Number.isInteger(id) || id <= 0) return false;
  const treffer = await holeJson(`/${art === "film" ? "movie" : "tv"}/${id}`, { language: SPRACHE });
  await uebernehmen(key, art, treffer, "wahl");
  return true;
}

// Wie steht es um einen Titel? Fuer die Auswahl: welcher Treffer ist gewaehlt.
function stand(art, titel, jahr) {
  const row = db().prepare("SELECT status, tmdb_id FROM media_meta WHERE key=?").get(schluessel(art, titel, jahr));
  return row ? { status: row.status, id: row.tmdb_id } : { status: null, id: null };
}

module.exports = { aktiv, meta, offen, bildPfad, schluessel, kandidaten, vorschau, festlegen, stand };
