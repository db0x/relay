// Deutsche Anzeige-Formatierung, gemeinsam genutzt von routes/browse.js
// (Dateiliste), routes/admin.js (Backup-Log) und routes/notes.js (Notiz-Netz).
const path = require("path");

// Zeitstempel -> "05.07.2026, 14:30"
function formatDate(ms) {
  return new Date(ms).toLocaleString("de-DE", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

// Zeitstempel -> kurz und relativ fuer Listen: "Heute, 11:00", "Gestern, 18:20",
// "3. Dez." (dieses Jahr), "14. Okt. 2025" (frueher). Das volle Datum steht
// als Tooltip daneben (formatDate). Tag-Grenzen in der Zeitzone des Servers —
// dieselbe, in der formatDate schon immer rechnet.
function formatRelative(ms, jetzt = Date.now()) {
  const d = new Date(ms), n = new Date(jetzt);
  const tag = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffTage = Math.round((tag(n) - tag(d)) / 86400000);
  const zeit = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  if (diffTage === 0) return `Heute, ${zeit}`;
  if (diffTage === 1) return `Gestern, ${zeit}`;
  const opt = { day: "numeric", month: "short" };
  if (d.getFullYear() !== n.getFullYear()) opt.year = "numeric";
  return d.toLocaleDateString("de-DE", opt);
}

// Dauer (ms) -> "12,3 s" bzw. "2 min 5 s"
function formatDuration(ms) {
  const s = ms / 1000;
  if (s < 60) return `${s.toLocaleString("de-DE", { maximumFractionDigits: 1 })} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

// Notizen heissen {uuid}-{Titel}.md — angezeigt wird nur der Titel; alle
// Links und Aktionen laufen weiter ueber den vollen Namen.
const NOTE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(.*)\.md$/i;
function labelFromName(name) {
  // Immer nur der Dateiname: hier kommt teils der volle relative Pfad an
  // (Datei in einem Unterordner). Ohne basename stand in der Liste
  // "Steuer/Nebenkosten.xlsx" statt "Nebenkosten.xlsx".
  const base = path.basename(name);
  const m = base.match(NOTE_RE);
  // Unterstriche stammen aus secureFilename (Leerzeichen im Titel) —
  // fuer die Anzeige wieder zu Leerzeichen
  return m ? (m[1].replace(/_/g, " ") || "Notiz") : base;
}

// Dateigroesse menschenlesbar (deutsche Schreibweise: Komma als Dezimaltrenner)
function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toLocaleString("de-DE", { maximumFractionDigits: 1 })} KB`;
  return `${(kb / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
}

module.exports = { formatDate, formatRelative, formatDuration, formatSize, NOTE_RE, labelFromName };
