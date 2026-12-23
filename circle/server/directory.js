// Who belongs to the circle - as Relay says.
//
// circle has no accounts of its own any more: it runs behind Relay, which
// signs people in (with its second factor, home-network zone and locking)
// and passes every request on with the account in X-Circle-User. The list of
// accounts comes from Relay's internal interface (backend/internal.js):
//
//   GET  <CIRCLE_RELAY_URL>/circle/directory  name, handle, display name,
//        e-mail, avatar version, locked, keyEpoch - and the instance name
//   POST <CIRCLE_RELAY_URL>/circle/verify     is this the account's password?
//   POST <CIRCLE_RELAY_URL>/circle/files/...  see server/files.js
//
// It is fetched at start, whenever Relay gives a nudge (POST /internal/directory
// on the internal port, server/index.js) and once a minute in any case. The
// last good list is kept on disk: if Relay is down when circle starts, circle
// still knows who is who - and above all does not take an empty list for
// "everybody has gone" and throw away their chats.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './userstore.js';

const SECRET = process.env.CIRCLE_SECRET || '';
const RELAY = process.env.CIRCLE_RELAY_URL || 'http://backend:5002';
const EVERY_MS = 60 * 1000;
const TIMEOUT_MS = 5000;

/** @type {{instance: string, users: Map<string, object>} | null} */
let current = null;
const listeners = new Set();

function file() { return path.join(dataDir(), 'directory.json'); }

function clean(raw) {
  if (!raw || !Array.isArray(raw.users)) throw new Error('no user list');
  const users = new Map();
  for (const u of raw.users) {
    if (!u || typeof u.name !== 'string' || !/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/.test(u.handle || '')) continue;
    users.set(u.name, {
      handle: u.handle,
      display: String(u.display || u.name).slice(0, 60),
      email: String(u.email || ''),
      locked: !!u.locked,
      hidden: !!u.hidden,       // exists, but takes no part (Relay's admins)
      keyEpoch: Number.isInteger(u.keyEpoch) ? u.keyEpoch : 0,
      avatar: Number.isFinite(u.avatar) ? u.avatar : null
    });
  }
  return { instance: String(raw.instance || 'circle').slice(0, 40), users };
}

function relayHeaders(extra = {}) {
  return { 'x-circle-secret': SECRET, ...extra };
}

/** Fetches the list from Relay. True if it worked. */
export async function refresh() {
  let raw;
  try {
    const res = await fetch(new URL('/circle/directory', RELAY), { headers: relayHeaders(), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    raw = await res.json();
    current = clean(raw);
  } catch (e) {
    console.warn('Directory from Relay not available:', e.message);
    return false;
  }
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(raw) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file());
  } catch (e) { console.error('Directory not saved:', e.message); }
  for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } }
  return true;
}

/** At start: the saved list first, then Relay's - and from then on once a minute. */
export async function startDirectory() {
  try { current = clean(JSON.parse(fs.readFileSync(file(), 'utf8'))); } catch { /* none yet */ }
  if (!await refresh()) {
    // Relay may simply be starting at the same moment: try again soon.
    for (let i = 0; i < 10 && !await refresh(); i++) await new Promise(ok => setTimeout(ok, 2000));
  }
  setInterval(refresh, EVERY_MS).unref?.();
}

/** Is there a list at all? Without one nothing may be cleaned up. */
export function directoryReady() { return !!current; }

/** The account behind a sign-in name, as Relay describes it - or null. */
export function entry(name) { return current?.users.get(name) || null; }

/** All sign-in names Relay knows (locked ones included: they still exist). */
export function names() { return current ? [...current.users.keys()] : []; }

export function instanceName() { return current?.instance || 'circle'; }

/** Called after every new list (hub.js sends the members anew). */
export function onDirectory(fn) { listeners.add(fn); }

/**
 * Asks Relay whether this is the account's password - for the account's
 * first message key. Relay applies its own sign-in throttle.
 * Resolves to 'ok', 'wrong', 'locked' (too many attempts) or 'error'.
 */
export async function verifyPassword(name, password, ip) {
  try {
    const res = await fetch(new URL('/circle/verify', RELAY), {
      method: 'POST',
      headers: relayHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ name, password: String(password ?? ''), ip }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (res.status === 429) return 'locked';
    if (!res.ok) return 'error';
    return (await res.json()).ok ? 'ok' : 'wrong';
  } catch {
    return 'error';
  }
}

/** Posts to Relay's internal interface. The answer, or an error: Relay not there, or not well. */
export async function relayPost(route, body) {
  const res = await fetch(new URL(route, RELAY), {
    method: 'POST',
    headers: relayHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** For the tests: forget the list. */
export function resetDirectory() { current = null; }
