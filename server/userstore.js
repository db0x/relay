// Accounts. The host only stores who belongs to the circle (name, handle,
// display name, e-mail address) and how a password can be checked (scrypt
// hash with salt and parameters) - no plain text, no session keys. The
// message keys lie here too, but only wrapped with the password
// (client/js/e2e.js).
//
// Accounts are created, changed and deleted on the server only, with
// server/users.js (`docker exec circle users ...`). The server notices from
// mtime and size when the file has changed: a deleted account is thereby
// also kicked out of a running session.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { passwordProblem, MIN_PASSWORD, MAX_PASSWORD } from '../shared/password.js';

export { MIN_PASSWORD, MAX_PASSWORD };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// scrypt with N=16384: about 40 ms and 16 MB per check. Enough of a brake
// against guessing and still below the maxmem Node allows by default.
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

/**
 * Names as keys stay lowercase and plain - they end up in files, and the
 * spelling does not matter when signing in. How the name is displayed
 * (Oma instead of oma) is stored alongside in `display`.
 */
export const NAME_RE = /^[a-z0-9][a-z0-9._-]{1,23}$/;
export const NICK_MAX = 32;
export const EMAIL_MAX = 254;
// Deliberately loose: one @, something on both sides, a dot in the domain.
export const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

// Characters that cannot be confused (no 0/O, no 1/l/I) - the first password
// gets typed in or read out loud on the phone.
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';

export function userFile() {
  return process.env.CIRCLE_USERS_FILE || path.join(ROOT, 'data', 'users.json');
}

/** Everything else the server keeps lives next to the account file. */
export function dataDir() {
  return path.dirname(userFile());
}

export function normalizeName(name) {
  return String(name ?? '').trim().toLowerCase();
}

export function validName(name) {
  return NAME_RE.test(normalizeName(name));
}

/** This is what the account is called on screen: its own choice, else the account name. */
export function displayName(key, user) {
  return user?.nick || user?.display || key;
}

/** Null if the password is fine, otherwise the key of the complaint. */
export function checkPassword(password, name) {
  return passwordProblem(password, name && normalizeName(name));
}

/**
 * Handle: a short, unique ID per account that says nothing about it. It is
 * what browsers see instead of the sign-in name - a sign-in name is half a
 * login and has no business in somebody else's browser. Drawn at random
 * rather than derived from the name: a hash of a short name could be found
 * again simply by trying names.
 */
const HANDLE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const HANDLE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

function newHandle(users) {
  const taken = new Set(Object.values(users).map(u => u.handle));
  for (;;) {
    const h = Array.from({ length: 6 }, () => HANDLE_ALPHABET[crypto.randomInt(HANDLE_ALPHABET.length)]).join('');
    if (!taken.has(h)) return h;
  }
}

/** Gives every account without a valid handle one (e.g. added to the file by hand). */
function assignHandles(db) {
  const missing = Object.values(db.users).filter(u => !HANDLE_RE.test(u.handle || ''));
  for (const u of missing) u.handle = newHandle(db.users);
  return missing.length;
}

/**
 * First password: three groups of five characters, about 87 bits, without
 * look-alikes (0/O, 1/l/I). It has to pass the same rule as every other
 * password - the hyphens are its special characters - so draw until it does.
 */
export function generatePassword() {
  const char = () => ALPHABET[crypto.randomInt(ALPHABET.length)];
  for (;;) {
    const pw = [0, 1, 2].map(() => Array.from({ length: 5 }, char).join('')).join('-');
    if (!passwordProblem(pw)) return pw;
  }
}

// ------------------------------------------------------------------- Hashes

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return new Promise((ok, fail) => {
    crypto.scrypt(password, salt, SCRYPT.keylen, SCRYPT, (e, key) => {
      if (e) return fail(e);
      ok(['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p,
        salt.toString('base64'), key.toString('base64')].join('$'));
    });
  });
}

/**
 * Checks a password against a stored hash. Takes the full time even with
 * garbage in the hash and compares in constant time - otherwise the duration
 * would reveal whether an account exists at all.
 */
export function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$');
  const usable = parts.length === 6 && parts[0] === 'scrypt';
  const N = usable ? Number(parts[1]) : SCRYPT.N;
  const r = usable ? Number(parts[2]) : SCRYPT.r;
  const p = usable ? Number(parts[3]) : SCRYPT.p;
  const salt = usable ? Buffer.from(parts[4], 'base64') : Buffer.alloc(16);
  const expected = usable ? Buffer.from(parts[5], 'base64') : Buffer.alloc(SCRYPT.keylen);
  if (!Number.isInteger(N) || N < 2 || N > 1 << 20 || !Number.isInteger(r) || r < 1 || r > 32
    || !Number.isInteger(p) || p < 1 || p > 16 || !expected.length) {
    return Promise.resolve(false);
  }
  return new Promise((ok) => {
    crypto.scrypt(password, salt, expected.length, { N, r, p, maxmem: 160 * 1024 * 1024 }, (e, key) => {
      if (e) return ok(false);
      ok(usable && crypto.timingSafeEqual(key, expected));
    });
  });
}

// --------------------------------------------------------------------- File

let cache = null;              // { file, db, mtimeMs, size }

function empty() { return { version: 1, users: {} }; }

/** Reads the file; if unchanged, it comes from the cache. */
export function load() {
  const file = userFile();
  let st = null;
  try { st = fs.statSync(file); } catch { cache = null; return empty(); }
  if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.db;
  let db = empty();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw.users === 'object' && raw.users) db = { version: 1, users: raw.users };
  } catch (e) {
    // Better to fail loudly than to silently lock everyone out or, worse,
    // let everyone in.
    throw new Error(`users.json is unreadable (${file}): ${e.message}`);
  }
  if (assignHandles(db)) { save(db); return load(); }
  cache = { file, db, mtimeMs: st.mtimeMs, size: st.size };
  return db;
}

/** Writes next to it first and then renames - an abort leaves the old file in place. */
export function save(db) {
  const file = userFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  cache = null;
  return file;
}

// ----------------------------------------------------------------- Accounts

export function getUser(name) {
  return load().users[normalizeName(name)] || null;
}

/** The account key behind a handle, or null. */
export function keyByHandle(handle) {
  const h = String(handle ?? '').trim().replace(/^#/, '').toUpperCase();
  if (!HANDLE_RE.test(h)) return null;
  const users = load().users;
  return Object.keys(users).find(k => users[k].handle === h) || null;
}

export function listUsers() {
  const users = load().users;
  return Object.keys(users).sort().map(name => ({
    name,
    handle: users[name].handle,
    display: displayName(name, users[name]),
    nick: users[name].nick || '',
    email: users[name].email || '',
    hasKey: !!users[name].e2e,
    mustChange: !!users[name].mustChange,
    created: users[name].created || null,
    changed: users[name].changed || null
  }));
}

function update(name, change) {
  const key = normalizeName(name);
  const db = load();
  if (!db.users[key]) throw new Error('auth.cli.unknown');
  change(db.users[key]);
  save(db);
  return key;
}

/**
 * Creates an account. Without a password one is generated and returned -
 * this is the only moment it exists in plain text.
 * Options: `mustChange` (default true - a password someone else chose has
 * to be replaced), `nick` (the name shown to the others), `email`.
 */
export async function addUser(name, password, { mustChange = true, nick = '', email = '' } = {}) {
  const key = normalizeName(name);
  if (!validName(key)) throw new Error('auth.cli.badName');
  if (load().users[key]) throw new Error('auth.cli.exists');
  const mail = cleanEmail(email);
  const shown = cleanNick(nick);
  const generated = !password;
  const pw = password || generatePassword();
  const problem = password ? checkPassword(pw, key) : null;
  if (problem) throw new Error(problem);
  const spelling = String(name).trim();
  const hash = await hashPassword(pw);
  // Hashing takes a while: check again right before writing, in one go, so
  // two simultaneous sign-ups with the same name cannot overwrite each other.
  const db = load();
  if (db.users[key]) throw new Error('auth.cli.exists');
  db.users[key] = {
    hash,
    handle: newHandle(db.users),
    mustChange,
    created: new Date().toISOString(),
    changed: null,
    ...(spelling !== key ? { display: spelling } : {}),
    ...(shown ? { nick: shown } : {}),
    ...(mail ? { email: mail } : {})
  };
  save(db);
  return { name: key, display: displayName(key, db.users[key]), password: pw, generated };
}

/**
 * The name the account chose for itself. Markup characters go, so do
 * control characters; empty means: back to the account name.
 */
export function cleanNick(nick) {
  return String(nick ?? '').replace(/[<>&"'`\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, NICK_MAX);
}

/** An e-mail address in clean form, '' for none; throws if it is not one. */
export function cleanEmail(email) {
  const mail = String(email ?? '').trim();
  if (!mail) return '';
  if (mail.length > EMAIL_MAX || !EMAIL_RE.test(mail)) throw new Error('auth.cli.badEmail');
  return mail;
}

/** The account's e-mail address - for the host, never shown to the others. */
export function setEmail(name, email) {
  const mail = cleanEmail(email);
  update(name, u => { if (mail) u.email = mail; else delete u.email; });
  return mail;
}

export function setNick(name, nick) {
  const clean = cleanNick(nick);
  update(name, u => { if (clean) u.nick = clean; else delete u.nick; });
  return clean;
}

/** "Do not disturb" - belongs to the account, so it holds on every device. */
export function setDnd(name, on) {
  update(name, u => { if (on) u.dnd = true; else delete u.dnd; });
}

/** The version of an account's picture (the picture itself: server/avatars.js); null removes it. */
export function setAvatar(name, version) {
  update(name, u => { if (version) u.avatar = version; else delete u.avatar; });
}

export function deleteUser(name) {
  const key = normalizeName(name);
  const db = load();
  if (!db.users[key]) return false;
  delete db.users[key];
  save(db);
  // Its picture goes along (server/avatars.js keeps it under the account key).
  for (const ext of ['png', 'jpeg', 'webp']) {
    try { fs.unlinkSync(path.join(path.dirname(userFile()), 'avatars', `${key}.${ext}`)); } catch { /* none */ }
  }
  return true;
}

/**
 * Sets a new password. The message key was wrapped with the old one: it stays
 * only if `e2e` brings it rewrapped for the new one - otherwise it goes, and
 * the next sign-in makes a new one. That is what a reset does.
 */
export async function setPassword(name, password, { mustChange = false, e2e = null } = {}) {
  const key = normalizeName(name);
  if (!load().users[key]) throw new Error('auth.cli.unknown');
  const problem = checkPassword(password, key);
  if (problem) throw new Error(problem);
  const hash = await hashPassword(password);
  const db = load();
  if (!db.users[key]) throw new Error('auth.cli.unknown');
  const { e2e: _old, ...rest } = db.users[key];
  db.users[key] = { ...rest, hash, mustChange, changed: new Date().toISOString(), ...(e2e ? { e2e } : {}) };
  save(db);
  return { name: key };
}

/** As when creating: a new random password that has to be changed again. */
export async function resetPassword(name) {
  const pw = generatePassword();
  await setPassword(name, pw, { mustChange: true });
  return { name: normalizeName(name), password: pw };
}

/**
 * Check sign-in data. With an unknown name it runs against a dummy hash so
 * the response time does not reveal which accounts exist.
 */
export async function verifyUser(name, password) {
  const user = getUser(name);
  const ok = await verifyPassword(String(password ?? ''), user?.hash ?? 'x');
  if (!ok || !user) return null;
  const key = normalizeName(name);
  return { name: key, display: displayName(key, user), mustChange: !!user.mustChange, stamp: stampOf(user.hash) };
}

/**
 * Short fingerprint of the hash. A session remembers it and only stays valid
 * as long as it matches - a reset password thereby signs out all old sessions.
 */
export function stampOf(hash) {
  return crypto.createHash('sha256').update(String(hash ?? '')).digest('base64url').slice(0, 16);
}

// --------------------------------------------------------------- Message key

const KEY_B64 = /^[A-Za-z0-9+/]+={0,2}$/;
// The account's public keys (client/js/e2e.js, format 2): X25519 raw,
// 32 bytes, and ML-KEM-768, 1184 bytes - both base64.
export const PUB_RE = /^[A-Za-z0-9+/]{43}=$/;
export const KEM_RE = /^[A-Za-z0-9+/]{1579}=$/;
export const KEY_VERSION = 2;

/**
 * Wrapped keys as client/js/e2e.js makes them: {v, pub, kem, salt, iv, key,
 * iter}. Returns a clean copy, or null if the shape is off. Whether they
 * open, only the password can tell - and that never stays here.
 */
export function cleanKey(k) {
  if (!k || typeof k !== 'object' || k.v !== KEY_VERSION) return null;
  const b64 = (v, max) => typeof v === 'string' && v.length <= max && KEY_B64.test(v);
  if (typeof k.pub !== 'string' || !PUB_RE.test(k.pub)) return null;
  if (typeof k.kem !== 'string' || !KEM_RE.test(k.kem)) return null;
  if (!b64(k.salt, 44) || !b64(k.iv, 24) || !b64(k.key, 600)) return null;
  if (!Number.isInteger(k.iter) || k.iter < 100_000 || k.iter > 10_000_000) return null;
  return { v: k.v, pub: k.pub, kem: k.kem, salt: k.salt, iv: k.iv, key: k.key, iter: k.iter };
}

/**
 * The account's message keys (wrapped), or null if it has none yet. A key of
 * an older format counts as none: the next sign-in makes a new one.
 */
export function keyOf(name) {
  const e2e = getUser(name)?.e2e;
  return e2e?.v === KEY_VERSION ? e2e : null;
}

/** The public X25519 half - what others encrypt for, and how the account is known in envelopes. */
export function publicKey(name) {
  return keyOf(name)?.pub || null;
}

/** The public ML-KEM-768 half. */
export function kemKey(name) {
  return keyOf(name)?.kem || null;
}

/** Stores the account's first message keys. Keys there already stay (unless of an old format): replacing them goes via setPassword. */
export function setKey(name, e2e) {
  let stored = false;
  update(name, u => { if (u.e2e?.v !== KEY_VERSION) { u.e2e = e2e; stored = true; } });
  return stored;
}
