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
  [/\p{Ll}/u, "Das Passwort braucht einen Kleinbuchstaben."],
  [/\p{Lu}/u, "Das Passwort braucht einen Großbuchstaben."],
  [/\p{Nd}/u, "Das Passwort braucht eine Ziffer."],
  [/[^\p{L}\p{N}]/u, "Das Passwort braucht ein Sonderzeichen."],
];

// null, wenn das Passwort taugt — sonst die Meldung fuer den Nutzer.
function passwortProblem(passwort, name) {
  const pw = String(passwort ?? "");
  if (pw.length < MIN) return `Das Passwort braucht mindestens ${MIN} Zeichen.`;
  if (pw.length > MAX) return `Das Passwort darf höchstens ${MAX} Zeichen lang sein.`;
  for (const [re, meldung] of REGELN) if (!re.test(pw)) return meldung;
  // Der Name steckt drin: das probiert jeder zuerst. Bei sehr kurzen Namen
  // schloesse "enthaelt" zu viel aus, dann zaehlt nur der ganze Name.
  const n = String(name ?? "").toLowerCase();
  if (n && (n.length >= 4 ? pw.toLowerCase().includes(n) : pw.toLowerCase() === n))
    return "Das Passwort darf den Anmeldenamen nicht enthalten.";
  return null;
}

module.exports = { passwortProblem, MIN, MAX };
