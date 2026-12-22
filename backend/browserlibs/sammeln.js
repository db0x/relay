// Holt die Browser-Bibliotheken aus node_modules nach public/vendor.
//
// Laeuft beim Bau des Images (eigene Stufe im Dockerfile). Frueher lagen die
// fertigen Dateien im Repo: niemand meldete, wenn eine davon veraltete, und
// DOMPurify stand so ueber zwei Jahre auf einem Stand mit bekannten Luecken.
// Jetzt stehen die Versionen in package.json/package-lock.json, Dependabot
// sieht sie, und ein gemergter PR aendert auch wirklich, was ausgeliefert wird.
//
// NICHT hier: public/vendor/ml-kem.js (Kryptografie des Chats) — die Datei
// bleibt eingecheckt und wird von Hand zusammen mit circle/ erneuert.
//
// Aufruf: node sammeln.js [zielordner]   (Vorgabe: ../public/vendor)
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const ZIEL = path.resolve(process.argv[2] || path.join(__dirname, "..", "public", "vendor"));
const MODULE = path.join(__dirname, "node_modules");

// Datei in public/vendor -> Quelle in node_modules. `mini`: das Paket liefert
// keine verkleinerte Fassung mit (CodeMirror), das erledigt dann esbuild.
const DATEIEN = {
  "bootstrap.min.css": { von: "bootstrap/dist/css/bootstrap.min.css" },
  "bootstrap.bundle.min.js": { von: "bootstrap/dist/js/bootstrap.bundle.min.js" },
  "codemirror.min.css": { von: "codemirror/lib/codemirror.css", mini: "css" },
  "codemirror.min.js": { von: "codemirror/lib/codemirror.js", mini: "js" },
  "cm-xml.min.js": { von: "codemirror/mode/xml/xml.js", mini: "js" },
  "cm-markdown.min.js": { von: "codemirror/mode/markdown/markdown.js", mini: "js" },
  "coloris.min.css": { von: "@melloware/coloris/dist/coloris.min.css" },
  "coloris.min.js": { von: "@melloware/coloris/dist/umd/coloris.min.js" },
  "highlight.min.js": { von: "@highlightjs/cdn-assets/highlight.min.js" },
  "highlight-github.min.css": { von: "@highlightjs/cdn-assets/styles/github.min.css" },
  "marked.min.js": { von: "marked/lib/marked.umd.js" },
  "overlayscrollbars.min.css": { von: "overlayscrollbars/styles/overlayscrollbars.min.css" },
  "overlayscrollbars.min.js": { von: "overlayscrollbars/browser/overlayscrollbars.browser.es6.min.js" },
  "purify.min.js": { von: "dompurify/dist/purify.min.js" },
};

function version(von) {
  const teile = von.split("/");
  const paket = teile.slice(0, von.startsWith("@") ? 2 : 1).join("/");
  return { paket, nr: require(path.join(MODULE, paket, "package.json")).version };
}

fs.mkdirSync(ZIEL, { recursive: true });
for (const [name, { von, mini }] of Object.entries(DATEIEN)) {
  // Fehlt eine Quelldatei (Paket hat umgebaut), bricht der Bau hier ab —
  // besser als eine Seite ohne Editor.
  let text = fs.readFileSync(path.join(MODULE, von), "utf8");
  const { paket, nr } = version(von);
  if (mini) {
    text = `/*! ${paket} ${nr} | MIT */\n` + esbuild.transformSync(text, { loader: mini, minify: true }).code;
  }
  // Die Source-Maps liefern wir nicht aus; der Verweis gaebe in den
  // Entwicklerwerkzeugen nur 404er.
  text = text.replace(/\/\*# sourceMappingURL=.*?\*\/|\/\/# sourceMappingURL=.*$/gm, "").trimEnd() + "\n";
  fs.writeFileSync(path.join(ZIEL, name), text);
  console.log(`${name}  <-  ${paket} ${nr}`);
}
