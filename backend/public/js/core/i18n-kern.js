// Uebersetzung — der Kern, den Server UND Browser benutzen.
//
// Der Server (i18n.js) laedt diese Datei per require() (Node kann ES-Module
// synchron laden, solange sie kein top-level await haben), der Browser
// importiert sie ueber js/core/i18n.js. Darum hier nichts, was nur auf einer
// Seite existiert: kein fs, kein document.
//
// Die Texte liegen je Sprache in public/locales/<sprache>.json, flach mit
// sprechenden Schluesseln ("nav.files"). Ein Wert ist entweder
//   - ein Text mit Platzhaltern in geschweiften Klammern: "Hallo {name}", oder
//   - ein Objekt mit Mehrzahlformen nach Intl.PluralRules
//     ({ "one": "…", "few": "…", "many": "…", "other": "…" }), gewaehlt ueber
//     den Parameter n. Ukrainisch braucht one/few/many, Deutsch und Englisch
//     one/other — "other" ist immer der Rueckfall.
// Fehlt ein Schluessel, gilt der deutsche Text; fehlt auch der, steht der
// Schluessel selbst da (faellt so beim Hinsehen auf). scripts/i18n-pruefen.js
// meldet fehlende Schluessel vorher.

export const SPRACHEN = ["de", "en", "uk"];
export const VORGABE = "de";

// Namen in der jeweils eigenen Sprache — so findet jeder seine wieder
export const NAMEN = { de: "Deutsch", en: "English", uk: "Українська" };

// Gebietsschema fuer Datum, Zahlen, Mehrzahl — und fuer Euro-Office.
// Englisch bewusst en-GB: Tag.Monat-Reihenfolge und 24 Stunden wie gewohnt.
export const LOCALE = { de: "de-DE", en: "en-GB", uk: "uk-UA" };

export function gueltig(l) {
  return SPRACHEN.includes(l) ? l : null;
}

// Accept-Language ("uk-UA,uk;q=0.9,en;q=0.8") -> beste unterstuetzte Sprache
export function ausAcceptLanguage(kopf) {
  const wuensche = String(kopf || "").split(",").map(function (teil) {
    const [tag, ...rest] = teil.trim().split(";");
    const q = rest.map((r) => r.trim()).find((r) => r.startsWith("q="));
    return { l: tag.toLowerCase().split("-")[0], q: q ? parseFloat(q.slice(2)) || 0 : 1 };
  }).filter((w) => w.l).sort((a, b) => b.q - a.q);
  for (const w of wuensche) if (gueltig(w.l)) return w.l;
  return null;
}

// Liefert t(schluessel, parameter) fuer eine Sprache.
//   dict   — Texte der Sprache
//   ersatz — deutsche Texte als Rueckfall (oder null)
export function uebersetzer(lang, dict, ersatz) {
  const regeln = new Intl.PluralRules(LOCALE[lang] || LOCALE[VORGABE]);
  const zahl = new Intl.NumberFormat(LOCALE[lang] || LOCALE[VORGABE]);
  return function t(key, p) {
    let s = dict && dict[key];
    if (s == null && ersatz) s = ersatz[key];
    if (s == null) return key;
    if (typeof s === "object") {
      const n = p && typeof p.n === "number" ? p.n : 0;
      s = s[regeln.select(n)] ?? s.other ?? "";
    }
    if (!p) return s;
    return s.replace(/\{(\w+)\}/g, function (m, k) {
      if (!(k in p)) return m;
      // Zahlen im Format der Sprache (1.234 / 1,234 / 1 234)
      return typeof p[k] === "number" ? zahl.format(p[k]) : String(p[k]);
    });
  };
}
