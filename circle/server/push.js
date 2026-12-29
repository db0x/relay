// Notifications while circle is closed: Web Push (RFC 8030), encrypted to the
// device (RFC 8291) and signed by this server (VAPID, RFC 8292) - with what
// Node brings along, no library.
//
// The way: a device that turned notifications on hands the server its push
// subscription (an address at the push service of its browser - Google,
// Mozilla, Apple - and two keys). A message arrives for someone who is not
// at circle right now: the server sends that address a small encrypted note
// - which chat, which message, from whom. The push service only passes it
// on and cannot read it. On the device the service worker (client/sw.js)
// wakes up, fetches the message - still end-to-end encrypted - opens it with
// the key in that browser and shows the notification.
//
// Kept in data/push.json: the server's VAPID key pair (made on first use)
// and the subscriptions per account.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, getUser } from './userstore.js';
import { identify } from './auth.js';
import * as chats from './chats.js';
import * as fcm from './fcm.js';

/** At most this many devices per account; the oldest goes first. */
export const MAX_DEVICES = 10;
const TIMEOUT_MS = 10_000;
/** Google did not take a note (network, their side): again after these pauses, as long as the message is unread. */
export const RETRY = [3_000, 20_000, 120_000];

// The server only ever sends to the push services of the browsers - never to
// an address someone made up (it would otherwise knock on any door for them).
// CIRCLE_PUSH_HOSTS adds more, comma separated; listed there, localhost may
// also be plain http (for the tests).
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com',
  'push.services.mozilla.com', 'web.push.apple.com', '.push.apple.com', '.notify.windows.com'];
function extraHosts() {
  return String(process.env.CIRCLE_PUSH_HOSTS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
}
export function allowedEndpoint(endpoint) {
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  const host = url.hostname.toLowerCase();
  const extra = extraHosts();
  if (url.protocol === 'http:') return extra.includes(host) && ['localhost', '127.0.0.1'].includes(host);
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  return [...PUSH_HOSTS, ...extra].some(h => h.startsWith('.') ? host.endsWith(h) : host === h);
}

// ------------------------------------------------------------------ Storage

export function pushFile() { return path.join(dataDir(), 'push.json'); }

let cache = null;
function load() {
  const file = pushFile();
  if (cache?.file === file) return cache.db;
  let db = null;
  try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  if (!db || typeof db !== 'object') db = {};
  db.subs ||= {};
  db.fcm ||= {};
  cache = { file, db };
  return db;
}
function save(db) {
  const file = pushFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  cache = { file, db };
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');

/** The VAPID key pair - made once, then kept. */
function vapid() {
  const db = load();
  if (!db.vapid?.privateKey?.d) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    db.vapid = { privateKey: jwk, publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])) };
    save(db);
  }
  return db.vapid;
}

/** The public key the browser needs to subscribe (applicationServerKey). */
export function vapidPublicKey() { return vapid().publicKey; }

/**
 * Keeps (or refreshes) a device's subscription for account `key`. `lang`
 * and `preview` are what that device wants in its notifications.
 */
export function subscribe(key, sub, { lang = 'en', preview = true } = {}) {
  const endpoint = String(sub?.endpoint || '');
  const p256dh = String(sub?.keys?.p256dh || '');
  const auth = String(sub?.keys?.auth || '');
  if (!allowedEndpoint(endpoint) || endpoint.length > 1000) throw new Error('push.err.endpoint');
  if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) throw new Error('push.err.keys');
  const user = getUser(key);
  if (!user) throw new Error('push.err.keys');
  const db = load();
  const list = (db.subs[key] || []).filter(s => s.endpoint !== endpoint);
  list.push({ endpoint, p256dh, auth, lang: /^[a-z]{2}$/.test(lang) ? lang : 'en', preview: preview !== false,
    stamp: stampOf(user), at: Date.now() });
  db.subs[key] = list.slice(-MAX_DEVICES);
  save(db);
}

// A subscription belongs to the account as it was when the device signed up.
// After a password reset in Relay (keyEpoch goes up) the device could no
// longer open the messages anyway - its subscription goes with the next note.
function stampOf(user) { return `e${user.keyEpoch || 0}`; }

/** Forgets one device (it turned notifications off or signed out). */
export function unsubscribe(key, endpoint) {
  const db = load();
  const list = db.subs[key];
  if (!list) return;
  const left = list.filter(s => s.endpoint !== endpoint);
  if (left.length === list.length) return;
  if (left.length) db.subs[key] = left; else delete db.subs[key];
  save(db);
}

/** How many devices of an account get notes - for the tests. */
export function devicesOf(key) { return (load().subs[key] || []).length + (load().fcm[key] || []).length; }

/** Keeps (or refreshes) the FCM token of an Android device of account `key`. */
export function subscribeFcm(key, token) {
  if (!fcm.validToken(token)) throw new Error('push.err.keys');
  const user = getUser(key);
  if (!user) throw new Error('push.err.keys');
  const db = load();
  // A token belongs to one device - and to whoever signed in there last.
  for (const k of Object.keys(db.fcm)) {
    db.fcm[k] = db.fcm[k].filter(d => d.token !== token);
    if (!db.fcm[k].length) delete db.fcm[k];
  }
  db.fcm[key] = [...(db.fcm[key] || []), { token, stamp: stampOf(user), at: Date.now() }].slice(-MAX_DEVICES);
  save(db);
}

/** Forgets an Android device (it signed out). */
export function unsubscribeFcm(key, token) {
  const db = load();
  const list = db.fcm[key];
  if (!list) return;
  const left = list.filter(d => d.token !== token);
  if (left.length === list.length) return;
  if (left.length) db.fcm[key] = left; else delete db.fcm[key];
  save(db);
}

// ----------------------------------------------------------- Encryption

/**
 * The body of a push message: `payload` encrypted for one subscription,
 * content coding aes128gcm (RFC 8188), keys as RFC 8291 derives them.
 */
export function encryptPayload(payload, p256dh, auth) {
  const uaPublic = unb64u(p256dh);
  const secret = unb64u(auth);
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, secret, keyInfo, 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  // One record: the text, then the delimiter 0x02 (last record).
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** The VAPID header for one push service: a short-lived signed token plus the public key. */
function authorization(endpoint) {
  const { privateKey, publicKey } = vapid();
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: process.env.CIRCLE_PUSH_CONTACT || 'https://github.com/db0x/relay'
  }));
  const key = crypto.createPrivateKey({ key: privateKey, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${publicKey}`;
}

// ---------------------------------------------------------------- Sending

/**
 * A note to every device of account `key` that wants notes: `note` is the
 * small object the service worker gets (chat, message, names). Devices whose
 * subscription is gone (404/410) or whose password was reset since are
 * forgotten. Never throws; resolves when all have been tried.
 */
export async function notify(key, note) {
  const user = getUser(key);
  if (!user) return;
  await Promise.all([notifyWeb(key, user, note), notifyApp(key, note)]);
}

/**
 * The Android devices: chat, message and recipient only - FCM data is not
 * encrypted to the device, so no names (see fcm.js). `only` one token, or
 * all but those in `skip`.
 */
export async function notifyApp(key, note, { only = null, skip = null } = {}) {
  const user = getUser(key);
  const list = (load().fcm[key] || []).filter(d => (!only || d.token === only) && !skip?.has(d.token));
  if (!user || !list.length || !fcm.available()) return;
  const stamp = stampOf(user);
  const gone = [];
  await Promise.all(list.map(async (d) => {
    if (d.stamp !== stamp) { gone.push(d.token); return; }
    const collapse = note.c ? crypto.createHash('sha256').update(String(note.c)).digest('base64url').slice(0, 32) : undefined;
    let result;
    for (let n = 0; ; n++) {
      result = await fcm.send(d.token, { c: note.c, s: note.s, h: note.h }, { collapse });
      // Whether Google took it: the only trace if a note does not show up on a phone.
      console.log(`FCM: ${key}, chat ${String(note.c).slice(0, 4)} #${note.s}: ${result}`);
      if (result !== 'error' || n >= RETRY.length) break;
      await new Promise(ok => { setTimeout(ok, RETRY[n]).unref(); });
      if (!chats.isOpen(key, note.c, note.s)) break;
    }
    if (result === 'gone') gone.push(d.token);
  }));
  for (const t of gone) unsubscribeFcm(key, t);
}

async function notifyWeb(key, user, note) {
  const list = load().subs[key];
  if (!list?.length) return;
  const stamp = stampOf(user);
  const gone = [];
  await Promise.all(list.map(async (s) => {
    if (s.stamp !== stamp) { gone.push(s.endpoint); return; }
    try {
      const body = encryptPayload(JSON.stringify({ ...note, l: s.lang, p: s.preview }), s.p256dh, s.auth);
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: {
          authorization: authorization(s.endpoint),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(fcm.TTL),
          urgency: 'high',
          // One note per chat waits at the push service - a newer one replaces it.
          ...(note.c ? { topic: crypto.createHash('sha256').update(String(note.c)).digest('base64url').slice(0, 32) } : {})
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (res.status === 404 || res.status === 410) gone.push(s.endpoint);
      await res.arrayBuffer().catch(() => {});
    } catch { /* push service unreachable - the message waits in the chat anyway */ }
  }));
  for (const endpoint of gone) unsubscribe(key, endpoint);
}

/** Drops the subscriptions of accounts that no longer exist. */
export function prune() {
  const db = load();
  let changed = false;
  for (const key of Object.keys(db.subs)) if (!getUser(key)) { delete db.subs[key]; changed = true; }
  for (const key of Object.keys(db.fcm)) if (!getUser(key)) { delete db.fcm[key]; changed = true; }
  if (changed) save(db);
}

// ----------------------------------------------------------------- HTTP

/** Called when a device fetched a message from a note: it has arrived there (hub.js). */
let fetched = () => {};
export function onFetched(fn) { fetched = fn; }

/**
 * GET api/push/unread - everything unread, for the app: only the newest note
 * of a chat waits at Google while a phone is offline, so the app asks for
 * all of it. Fetching counts as delivered here too.
 *
 * GET api/push/msg?c=<chat>&s=<seq> - the one message a note points to, for
 * the service worker and the app (no WebSocket then): still the encrypted
 * envelope, only for members, with the session's cookie like every other
 * request. Fetching it counts as delivered.
 */
export function handlePushApi(req, res, urlPath) {
  if (urlPath !== '/api/push/msg' && urlPath !== '/api/push/unread') return false;
  const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  const s = identify(req);
  if (!s) { json(401, { error: 'session' }); return true; }
  if (req.method !== 'GET') { json(405, { error: 'method' }); return true; }
  if (urlPath === '/api/push/unread') {
    const list = getUser(s.user)?.dnd ? [] : chats.unreadEntries(s.user);
    json(200, { messages: list.map(({ chat, entry: e }) => ({ chat, seq: e.seq, at: e.at, from: getUser(e.from)?.handle || null, env: e.env })) });
    for (const { chat, entry } of list) { try { fetched(s.user, chat, entry.seq); } catch (x) { console.error(x.message); } }
    return true;
  }
  const url = new URL(req.url, 'http://x');
  const seq = Number(url.searchParams.get('s'));
  try {
    const { entries } = chats.history(s.user, String(url.searchParams.get('c') || ''), seq + 1);
    const e = entries.find(x => x.seq === seq);
    if (!e || e.deleted || !e.env) { json(404, { error: 'gone' }); return true; }
    json(200, { seq: e.seq, at: e.at, from: getUser(e.from)?.handle || null, env: e.env });
    try { fetched(s.user, String(url.searchParams.get('c')), e.seq); } catch (x) { console.error(x.message); }
  } catch {
    json(404, { error: 'gone' });
  }
  return true;
}

/** For the tests: forget what was loaded. */
export function resetPushCache() { cache = null; }
