// Welche Dateien sind reiner Text — und oeffnen damit im Text-Editor
// (js/files/text-editor.js) statt in Euro-Office oder als "keine Vorschau"?
//
// Grundlage sind die MIME-Typen aus `mime-types` (dieselbe Quelle wie bei den
// Datei-Icons, mimeicons.js): alles unter text/*, dazu JSON und XML in allen
// Spielarten (application/json, …+xml). Zwei kleine Listen ruecken gerade, was
// die Typdatenbank nicht kennt oder anders sieht. Die Endung ist nur die
// Vorauswahl: ob wirklich Text drinsteht, prueft lies() am Inhalt.
const mime = require("mime-types");

const { DOCTYPE, IMAGE_TYPES, VIDEO_TYPES, AUDIO_TYPES } = require("./config");

// Text, den die Typdatenbank nicht (oder als etwas anderes) fuehrt.
// "ts" heisst dort z.B. video/mp2t; hier ist es TypeScript.
const DAZU = ("js mjs cjs ts tsx json5 jsonc jsonl ndjson ipynb toml env properties cfg editorconfig "
  + "sh bash zsh fish bat cmd ps1 php pl pm py rb go rs cs kt kts swift dart scala groovy gradle r sql "
  + "graphql proto vue svelte astro diff patch tex bib rst adoc asciidoc srt ass cue m3u m3u8 "
  + "reg desktop service timer plist lock pem pub asc gitignore gitattributes dockerignore "
  + "dockerfile cmake mk tf hcl nix").split(" ");

// Text laut MIME-Typ, aber woanders besser aufgehoben:
//   md   ist in Relay eine Notiz mit eigenem Editor
//   svgz ist gepackt
const NICHT = new Set(["md", "svgz"]);

// Dateien ohne Endung, die ueblicherweise Text sind. Fuehrende Punkte
// entfernt secureFilename (storage.js), ".env" heisst bei uns also "env".
const NAMEN = new Set(("dockerfile makefile license licence readme changelog authors copying "
  + "env gitignore gitattributes dockerignore editorconfig hosts fstab crontab").split(" "));

const istTextMime = (typ) => /^text\//.test(typ) || /[/+](json|xml)$/.test(typ);

// Was Relay selbst fuehrt, behaelt seinen Platz (csv bleibt eine Tabelle).
// Einzige Ausnahme ist txt: das stand bisher bei den Word-Dokumenten.
const vergeben = (ext) => ext !== "txt"
  && !!(DOCTYPE[ext] || IMAGE_TYPES[ext] || VIDEO_TYPES[ext] || AUDIO_TYPES[ext]);

const ENDUNGEN = new Set(
  [...Object.keys(mime.types).filter((e) => istTextMime(mime.types[e])), ...DAZU]
    .filter((e) => !NICHT.has(e) && !vergeben(e)));

// name: Dateiname oder Pfad. ACHTUNG: Zwilling im Browser — istText() in
// js/files/text-editor.js; die Listen selbst bekommt er vom Server
// (<meta name="relay-text">, partials/head.ejs).
function istText(name) {
  const base = String(name).split("/").pop().toLowerCase();
  const punkt = base.lastIndexOf(".");
  return punkt === -1 ? NAMEN.has(base) : ENDUNGEN.has(base.slice(punkt + 1));
}

// --- Inhalt ------------------------------------------------------------
// Der Editor kennt nur Zeichen und "\n". Alles, was die Datei darueber hinaus
// ausmacht — Kodierung, Byte-Order-Mark, Zeilenenden —, merken wir uns beim
// Lesen und stellen es beim Schreiben wieder her. Sonst waere nach einem
// geaenderten Buchstaben jede Zeile einer Windows-Datei eine andere.

// Windows-1252: 0x80–0x9F ist anders belegt als in Latin-1, der Rest gleich.
// Eigene Tabelle statt TextDecoder("windows-1252"): die brauchen wir zum
// Schreiben ohnehin, und so sind Hin- und Rueckweg sicher dieselben.
const CP1252 = ("€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ");
const ZU_BYTE = new Map([...CP1252].map((c, i) => [c, 0x80 + i]));

function von1252(buf) {
  return buf.toString("latin1").replace(/[\x80-\x9f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]);
}
// null, wenn ein Zeichen darin keinen Platz hat
function nach1252(text) {
  const out = Buffer.alloc(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const b = ZU_BYTE.get(text[i]);
    if (b !== undefined) out[i] = b;
    else if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out[i] = c;
    else return null;
  }
  return out;
}

// Bytes -> { text, kodierung, bom, ende } oder null, wenn es kein Text ist
// (ein Null-Byte kommt in Text nicht vor; UTF-16 faellt damit auch heraus).
function lies(buf) {
  if (buf.includes(0)) return null;
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  let text, kodierung = "UTF-8";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf); // nimmt die BOM weg
  } catch {
    text = von1252(buf);
    kodierung = "Windows-1252";
  }
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/\n/g) || []).length - crlf;
  return {
    text: text.replace(/\r\n?/g, "\n"), kodierung, bom,
    ende: crlf > lf ? "CRLF" : "LF",
  };
}

// Text -> Bytes, in der Form der bisherigen Datei (alt = Ergebnis von lies()).
// Passt ein neues Zeichen nicht in Windows-1252, wird die Datei zu UTF-8.
function schreibform(text, alt) {
  let s = String(text).replace(/\r\n?/g, "\n");
  if (alt && alt.ende === "CRLF") s = s.replace(/\n/g, "\r\n");
  const alt1252 = alt && alt.kodierung === "Windows-1252" ? nach1252(s) : null;
  if (alt1252) return alt1252;
  return Buffer.from((alt && alt.bom ? "\ufeff" : "") + s, "utf8");
}

module.exports = { istText, ENDUNGEN: [...ENDUNGEN], NAMEN: [...NAMEN], lies, schreibform };
