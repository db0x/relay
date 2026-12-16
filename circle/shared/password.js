// The password rule, in one place for the server and the browser alike: the
// server decides, the browser says so before a round trip.
//
// At least 12 characters with a lower-case letter, a capital, a digit and a
// special character. The password also opens the account's message key - a
// stolen copy of the server's data can only be tried against it offline, so
// it has to be more than a word.

export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 200;

const RULES = [
  [/\p{Ll}/u, 'auth.err.needLower'],
  [/\p{Lu}/u, 'auth.err.needUpper'],
  [/\p{Nd}/u, 'auth.err.needDigit'],
  [/[^\p{L}\p{N}]/u, 'auth.err.needSpecial']
];

/** Null if the password is fine, otherwise the key of the first complaint. */
export function passwordProblem(password, name) {
  const pw = String(password ?? '');
  if (pw.length < MIN_PASSWORD) return 'auth.err.tooShort';
  if (pw.length > MAX_PASSWORD) return 'auth.err.tooLong';
  for (const [re, key] of RULES) if (!re.test(pw)) return key;
  // The sign-in name inside is the first thing anybody tries. Very short
  // names would rule out too much, so for those only the whole name counts.
  const n = String(name ?? '').toLowerCase();
  if (n && (n.length >= 4 ? pw.toLowerCase().includes(n) : pw.toLowerCase() === n)) return 'auth.err.sameAsUser';
  return null;
}
