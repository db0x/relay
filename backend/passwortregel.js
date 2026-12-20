// Die Passwortregel — uebernommen aus circle (circle/shared/password.js).
//
// Warum so streng: Das Anmeldepasswort oeffnet auch den Chat-Schluessel. Er
// liegt mit dem Passwort verpackt auf dem Server (PBKDF2, 600 000 Runden).
// Wer eine Kopie der Daten hat — ein verlorenes NAS-Backup reicht —, kann ihn
// offline gegen geratene Passwoerter probieren, ohne jede Bremse. Ein Wort
// mit acht Buchstaben haelt das nicht lange aus.
//
// Mindestens 12 Zeichen, mit Klein- und Grossbuchstabe, Ziffer und
// Sonderzeichen, und nicht der Anmeldename. Server entscheidet, der Browser
// zeigt es nur vorher an (minlength in den Formularen).

const MIN = 12;
const MAX = 200;

const REGELN = [
  [/\p{Ll}/u, "pw.rule.lower"],
  [/\p{Lu}/u, "pw.rule.upper"],
  [/\p{Nd}/u, "pw.rule.digit"],
  [/[^\p{L}\p{N}]/u, "pw.rule.special"],
];

// null, wenn das Passwort taugt — sonst die Meldung fuer den Nutzer, in der
// Sprache von t (req.t; ohne: Deutsch, etwa fuer manage.js).
function passwortProblem(passwort, name, t) {
  t = t || require("./i18n").tFuer("de");
  const pw = String(passwort ?? "");
  if (pw.length < MIN) return t("pw.rule.min", { n: MIN });
  if (pw.length > MAX) return t("pw.rule.max", { n: MAX });
  for (const [re, key] of REGELN) if (!re.test(pw)) return t(key);
  // Der Name steckt drin: das probiert jeder zuerst. Bei sehr kurzen Namen
  // schloesse "enthaelt" zu viel aus, dann zaehlt nur der ganze Name.
  const n = String(name ?? "").toLowerCase();
  if (n && (n.length >= 4 ? pw.toLowerCase().includes(n) : pw.toLowerCase() === n))
    return t("pw.rule.name");
  return null;
}

module.exports = { passwortProblem, MIN, MAX };
