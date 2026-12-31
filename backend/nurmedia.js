// "Nur Media": Zugaenge, die ausschliesslich die Media-Ansicht sehen
// (Spalte media_only, schaltet der Admin in der Nutzerverwaltung).
//
// Durchgesetzt wird das HIER, nicht durch weggelassene Knoepfe: eine Liste
// dessen, was ein solcher Zugang erreichen darf. Alles andere — Dateien,
// Notizen, Editor, Datei-API, Chat, auch jede kuenftige Route — ist zu, ohne
// dass jemand daran denken muss. Der WebSocket des Chats laeuft an Express
// vorbei, den sperrt app.js ueber circle.einrichten().
const { BASE } = require("./config");

// Admins sind nie "nur Media" (users.js verhindert es) — hier trotzdem
// geprueft, damit sich niemand aus der Verwaltung aussperren kann.
function istNurMedia(row) {
  return !!(row && row.media_only && !row.is_admin);
}

const LESEN = [
  /^\/$/,
  /^\/(?:login|logout|sprache|zwei-faktor)$/,
  /^\/mediathek\/(?:katalog|tmdb\/[^/]+)$/,
  // Filme und Bilder: Bibliothek und eigene Ablage. Das Zugriffsrecht pruefen
  // die Routen selbst (routes/media.js, routes/images.js).
  /^\/lib\/media\/./, /^\/video\/./, /^\/image\/./,
];
// avatar, profile, password: der Konto-Dialog (password fragt nach dem alten)
const SCHREIBEN = /^\/(?:login|zwei-faktor|lang|avatar|profile|password|mediathek\/(?:stand|vergessen))$/;

function erlaubt(methode, pfad, row) {
  // Die Seite fragt nicht nach dem alten Passwort: an einem gemeinsam
  // benutzten Fernseher nur, wenn der Wechsel wirklich ansteht
  if (pfad === "/passwort-setzen") return !!row.must_change;
  if (methode === "POST") return SCHREIBEN.test(pfad);
  if (methode !== "GET" && methode !== "HEAD") return false;
  if (pfad === `/avatar/${encodeURIComponent(row.username)}`) return true; // eigenes Bild im Konto-Menue
  return LESEN.some((r) => r.test(pfad));
}

function tor(req, res, next) {
  if (!req.session || !req.session.user) return next();
  const row = require("./users").get(req.session.user);
  if (!istNurMedia(row)) return next();
  // ausserhalb von BASE liegt nur die Weiterleitung hinein
  if (BASE && req.path !== BASE && !req.path.startsWith(`${BASE}/`)) return next();
  const pfad = req.path.slice(BASE.length) || "/";
  if (erlaubt(req.method, pfad, row)) return next();
  if (req.method === "GET" && (req.get("accept") || "").includes("text/html")
      && req.get("X-Requested-With") !== "fetch") return res.redirect(`${BASE}/`);
  res.sendStatus(404);
}

module.exports = { istNurMedia, tor };
