// Accounts. Who exists, what they are called, their handle, e-mail and
// picture: all that is Relay's (server/directory.js). What circle keeps for
// itself, in users.json next to the chats, is only what belongs to the
// messenger:
//
//   e2e       the account's message keys - wrapped with the password, so the
//             host cannot open them (client/js/e2e.js)
//   keyEpoch  Relay's count of password resets the key was made under. When
//             an admin resets a password in Relay, the count goes up: the old
//             key was wrapped with a password nobody will type again, so it
//             counts as gone and the next unlock makes a new one.
//   dnd       "do not disturb", for every device of the account
//   away      "away", set by hand - likewise for every device; never together
//             with dnd (hub.js clears the one when the other is set)
//
// No password hashes, no sessions: signing in is Relay's business.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { entry, names } from './directory.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const HANDLE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

export function userFile() {
  return process.env.CIRCLE_USERS_FILE || path.join(ROOT, 'data', 'users.json');
}

/** Everything else the server keeps lives next to the account file. */
export function dataDir() {
  return path.dirname(userFile());
}

/**
 * Sign-in names are Relay's, spelled exactly as Relay keeps them (they are
 * also folder names there) - so only stray whitespace goes, no lowercasing.
 */
export function normalizeName(name) {
  return String(name ?? '').trim();
}

/** This is what the account is called on screen: the display name from Relay. */
export function displayName(key, user) {
  return user?.display || key;
}

// --------------------------------------------------------------------- File

let cache = null;              // { file, db, mtimeMs, size }

function empty() { return { version: 2, users: {} }; }

function loadLocal() {
  const file = userFile();
  let st = null;
  try { st = fs.statSync(file); } catch { cache = null; return empty(); }
  if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.db;
  let db = empty();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw.users === 'object' && raw.users) db = { version: 2, users: raw.users };
  } catch (e) {
    throw new Error(`users.json is unreadable (${file}): ${e.message}`);
  }
  cache = { file, db, mtimeMs: st.mtimeMs, size: st.size };
  return db;
}

/** Writes next to it first and then renames - an abort leaves the old file in place. */
function saveLocal(db) {
  const file = userFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  cache = null;
}

function updateLocal(name, change) {
  const db = loadLocal();
  const u = db.users[name] || {};
  change(u);
  if (Object.keys(u).length) db.users[name] = u; else delete db.users[name];
  saveLocal(db);
}

// ----------------------------------------------------------------- Accounts

/** Relay's view and circle's own, together - or null if Relay does not know the name. */
function merged(name, local) {
  const d = entry(name);
  if (!d) return null;
  const own = local || {};
  // A key made before the last reset is no key.
  const e2e = own.e2e && (own.keyEpoch || 0) === d.keyEpoch ? own.e2e : null;
  return { ...d, e2e, dnd: !!own.dnd, away: !!own.away };
}

export function getUser(name) {
  return merged(String(name ?? ''), loadLocal().users[name]);
}

/** Everyone, as { users: { name: account } } - hub.js walks it for the member list. */
export function load() {
  const local = loadLocal().users;
  const users = {};
  for (const name of names()) users[name] = merged(name, local[name]);
  return { users };
}

/** The account key behind a handle, or null. */
export function keyByHandle(handle) {
  const h = String(handle ?? '').trim().replace(/^#/, '').toUpperCase();
  if (!HANDLE_RE.test(h)) return null;
  return names().find(n => entry(n)?.handle === h) || null;
}

export function listUsers() {
  return names().sort().map(name => {
    const u = getUser(name);
    return { name, handle: u.handle, display: u.display, hasKey: !!u.e2e, locked: u.locked };
  });
}

/** "Do not disturb" - belongs to the account, so it holds on every device. */
export function setDnd(name, on) {
  if (!entry(name)) throw new Error('auth.err.noSession');
  updateLocal(name, u => { if (on) u.dnd = true; else delete u.dnd; });
}

/** "Away", chosen by hand - belongs to the account like "do not disturb". */
export function setAway(name, on) {
  if (!entry(name)) throw new Error('auth.err.noSession');
  updateLocal(name, u => { if (on) u.away = true; else delete u.away; });
}

/**
 * Throws away what circle kept for accounts Relay no longer has, and keys
 * from before a reset. Only with a list from Relay in hand (directory.js).
 */
export function tidy() {
  const db = loadLocal();
  let changed = false;
  for (const name of Object.keys(db.users)) {
    const d = entry(name);
    if (!d) { delete db.users[name]; changed = true; continue; }
    const u = db.users[name];
    if (u.e2e && (u.keyEpoch || 0) !== d.keyEpoch) {
      delete u.e2e; delete u.keyEpoch; changed = true;
      console.log(`Message key dropped after a password reset: ${name}`);
    }
  }
  if (changed) saveLocal(db);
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

/** The account's message keys (wrapped), or null if it has none (yet, or since a reset). */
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

const keyListeners = new Set();

/** Calls fn whenever an account got its first message key. */
export function onNewKey(fn) {
  keyListeners.add(fn);
}

/**
 * Stores the account's first message keys. A key there already stays: the
 * browser then opens that one (another device was quicker).
 * The others learn of it at once (hub.js: member list) - not with the next
 * tick, or whatever they write in that gap would be sealed without this key.
 */
export function setKey(name, e2e) {
  const d = entry(name);
  if (!d) throw new Error('auth.err.noSession');
  if (keyOf(name)) return false;
  updateLocal(name, u => { u.e2e = e2e; u.keyEpoch = d.keyEpoch; });
  for (const fn of keyListeners) {
    try { fn(name); } catch (e) { console.error(e.message); }
  }
  return true;
}

/**
 * The SAME keys, rewrapped for a new password - Relay sends them after a
 * password change (the browser did the rewrapping). Anything but the same
 * public keys is refused: this way nobody can swap an account's key.
 */
export function rewrapKey(name, e2e) {
  const now = keyOf(name);
  if (!now || !e2e || e2e.pub !== now.pub || e2e.kem !== now.kem) return false;
  const d = entry(name);
  updateLocal(name, u => { u.e2e = e2e; u.keyEpoch = d.keyEpoch; });
  return true;
}
