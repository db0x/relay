#!/usr/bin/env node
// Prueft die Sprachdateien (public/locales/*.json) gegen den Code:
//   - jeder im Code benutzte Schluessel t("…") steht in de.json
//   - jeder Schluessel aus de.json steht in allen anderen Sprachen
//   - Platzhalter ({name}) stimmen ueberein
//   - Mehrzahl: jede Form, die die Sprache braucht (Intl.PluralRules), ist da
//   - Schluessel, die der Code nicht (mehr) benutzt, werden als Hinweis gelistet
// Aufruf: node scripts/i18n-pruefen.js   (Exit 1 bei Fehlern)
//
// Dynamisch zusammengesetzte Schluessel (t("x." + y)) sieht die Suche nicht;
// die stehen in DYNAMISCH unten als Praefix, damit sie nicht als verwaist gelten.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const LOC = path.join(ROOT, "public", "locales");
const SPRACHEN = ["de", "en", "uk"];
const GEBIET = { de: "de-DE", en: "en-GB", uk: "uk-UA" };
const DYNAMISCH = [
  "edit.",   // views/edit.ejs: t("edit." + k) fuer js/edit.js
];

const woerter = Object.fromEntries(SPRACHEN.map((l) =>
  [l, JSON.parse(fs.readFileSync(path.join(LOC, `${l}.json`), "utf8"))]));

function dateien(dir, endungen, aus = []) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (aus.some((a) => p.includes(a))) continue;
    if (e.isDirectory()) out.push(...dateien(p, endungen, aus));
    else if (endungen.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

const quellen = [
  ...dateien(path.join(ROOT, "views"), [".ejs"]),
  ...dateien(path.join(ROOT, "routes"), [".js"]),
  ...dateien(path.join(ROOT, "public", "js"), [".js"]),
  ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".js")).map((f) => path.join(ROOT, f)),
];

const benutzt = new Map(); // key -> erste Fundstelle
const RE = /\bt\(\s*["'`]([a-zA-Z][\w.-]*)["'`]/g;
// Schluessel als Wert (ZONE_MELDUNG = "auth.err.zone", REGELN, …): alles,
// was wie ein Schluessel aussieht UND in de.json steht
const RE_WERT = /["'`]([a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)+)["'`]/g;
for (const f of quellen) {
  const text = fs.readFileSync(f, "utf8");
  for (const m of text.matchAll(RE)) if (!benutzt.has(m[1])) benutzt.set(m[1], path.relative(ROOT, f));
  for (const m of text.matchAll(RE_WERT)) if (m[1] in woerter.de && !benutzt.has(m[1])) benutzt.set(m[1], path.relative(ROOT, f));
}

let fehler = 0;
const melde = (s) => { fehler++; console.log("FEHLER  " + s); };

for (const [k, wo] of benutzt) if (!k.endsWith(".") && !(k in woerter.de)) melde(`${k} fehlt in de.json (benutzt in ${wo})`);

const platzhalter = (v) => {
  const s = typeof v === "object" ? Object.values(v).join(" ") : String(v);
  return [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(",");
};

for (const l of SPRACHEN) {
  const formen = new Intl.PluralRules(GEBIET[l]).resolvedOptions().pluralCategories;
  for (const [k, v] of Object.entries(woerter[l])) {
    if (typeof v === "object") {
      for (const f of formen) if (!(f in v) && !(f === "other")) melde(`${l}: ${k} — Mehrzahlform "${f}" fehlt`);
      if (!("other" in v)) melde(`${l}: ${k} — Mehrzahlform "other" fehlt`);
    }
  }
  if (l === "de") continue;
  for (const [k, v] of Object.entries(woerter.de)) {
    if (!(k in woerter[l])) { melde(`${l}: ${k} fehlt`); continue; }
    if (platzhalter(v) !== platzhalter(woerter[l][k])) melde(`${l}: ${k} — Platzhalter weichen ab (de: ${platzhalter(v)} / ${l}: ${platzhalter(woerter[l][k])})`);
  }
  for (const k of Object.keys(woerter[l])) if (!(k in woerter.de)) melde(`${l}: ${k} steht nicht in de.json`);
}

const verwaist = Object.keys(woerter.de).filter((k) => !benutzt.has(k) && !DYNAMISCH.some((p) => k.startsWith(p)));
if (verwaist.length) console.log(`Hinweis: ${verwaist.length} Schluessel ohne Fundstelle:\n  ` + verwaist.join("\n  "));

console.log(`${Object.keys(woerter.de).length} Schluessel, ${benutzt.size} im Code gefunden, ${fehler} Fehler.`);
process.exit(fehler ? 1 : 0);
