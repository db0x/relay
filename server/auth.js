// Access. In front of the messenger there is a sign-in with name and
// password; without a valid session the server hands out neither the client
// nor the WebSocket - and the messages run over the WebSocket.
//
// Sessions live only in memory: that way no key ends up on disk, and the host
// really only stores name and hash. A restart signs everyone out; the
// browsers notice and send their people to the sign-in page.
import crypto from 'node:crypto';
import {
  verifyUser, getUser, setPassword, stampOf, checkPassword, displayName, MIN_PASSWORD,
  deleteUser, keyOf, setKey, cleanKey
} from './userstore.js';
import { forgetAccount } from './chats.js';

/**
 * Look up an account without an unreadable file killing the server: it is read
 * on every request, and a throw there would reach all the way into the HTTP
 * server. When in doubt nobody gets in - better locked out than open.
 */
function account(name) {
  try { return getUser(name); } catch (e) {
    console.error('Account file unreadable:', e.message);
    return null;
  }
}

const COOKIE = 'circle_sid';
const SESSION_MS = (Number(process.env.CIRCLE_SESSION_DAYS) || 30) * 86400 * 1000;
// The largest body: a password change with the rewrapped keys (the ML-KEM
// public key alone is 1.6 kB).
const MAX_BODY = 8192;

// From the fifth failed attempt on, there is a lockout, and an ever longer one:
// 30 s, 1 min, 2 min ... up to 15 min. Counted per account and per origin, so
// that neither one account can be brute-forced nor attempts spread from one place.
const FREE_ATTEMPTS = 4;
const LOCK_MAX = 15 * 60 * 1000;
const FORGET_AFTER = 60 * 60 * 1000;

/** @type {Map<string, {user: string, stamp: string, mustChange: boolean, created: number, seen: number}>} */
const sessions = new Map();
/** @type {Map<string, {fails: number, until: number, seen: number}>} */
const attempts = new Map();

// What goes out without sign-in: the sign-in page and what it needs to
// display. Everything else - client, WebSocket - stays closed.
const PUBLIC_EXACT = new Set([
  '/login.html', '/js/login.js', '/js/theme.js', '/js/select.js', '/js/scroll.js', '/js/e2e.js', '/js/i18n.js', '/shared/i18n.js', '/shared/password.js', '/favicon.ico',
  '/manifest.webmanifest',
  // The service worker - it has to load without asking (sw.js; its imports are public anyway).
  '/sw.js'
]);
const PUBLIC_PREFIX = ['/css/', '/img/', '/i18n/', '/vendor/'];

/** Free without sign-in? */
export function isPublic(urlPath) {
  return PUBLIC_EXACT.has(urlPath) || PUBLIC_PREFIX.some(p => urlPath.startsWith(p));
}

// ----------------------------------------------------------------- Sessions

function cookies(req) {
  const raw = req.headers.cookie;
  if (!raw) return {};
  const out = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* broken cookie */ }
  }
  return out;
}

/** Behind a reverse proxy, X-Forwarded-Proto decides about the Secure flag. */
function secure(req) {
  if (process.env.CIRCLE_SECURE_COOKIES === '1') return true;
  if (process.env.CIRCLE_SECURE_COOKIES === '0') return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https' || !!req.socket.encrypted;
}

function setCookie(req, res, token) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_MS / 1000)}`];
  if (secure(req)) parts.push('Secure');
  res.setHeader('set-cookie', parts.join('; '));
}

function clearCookie(req, res) {
  const parts = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure(req)) parts.push('Secure');
  res.setHeader('set-cookie', parts.join('; '));
}

function newSession(user) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  sessions.set(token, { user: user.name, stamp: user.stamp, mustChange: user.mustChange, created: now, seen: now });
  return token;
}

/**
 * The session behind a request - or null. Every time it is also checked that
 * the account still exists and the password has not been reset in the
 * meantime; a `docker exec ... del` therefore takes effect immediately.
 */
export function sessionOf(req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  const now = Date.now();
  if (now - s.created > SESSION_MS) { sessions.delete(token); return null; }
  const user = account(s.user);
  if (!user || stampOf(user.hash) !== s.stamp) { sessions.delete(token); return null; }
  s.seen = now;
  s.mustChange = !!user.mustChange;
  return { ...s, token, display: displayName(s.user, user) };
}

/** Is this session still alive? For open WebSockets that get kicked out afterwards. */
export function sessionAlive(token) {
  if (!token) return false;
  const s = sessions.get(token);
  if (!s) return false;
  const user = account(s.user);
  if (!user || stampOf(user.hash) !== s.stamp || Date.now() - s.created > SESSION_MS) {
    sessions.delete(token);
    return false;
  }
  return true;
}

/** End all sessions of an account. */
export function revoke(user) {
  for (const [token, s] of sessions) if (s.user === user) sessions.delete(token);
}

// ----------------------------------------------------------------- Throttle

function origin(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || '?';
}

function lockedFor(...keys) {
  const now = Date.now();
  let until = 0;
  for (const k of keys) {
    const v = attempts.get(k);
    if (v && v.until > now) until = Math.max(until, v.until);
  }
  return until ? Math.ceil((until - now) / 1000) : 0;
}

function failedAttempt(...keys) {
  const now = Date.now();
  for (const k of keys) {
    const v = attempts.get(k) || { fails: 0, until: 0, seen: now };
    v.fails++;
    v.seen = now;
    if (v.fails > FREE_ATTEMPTS) v.until = now + Math.min(LOCK_MAX, 30_000 * 2 ** (v.fails - FREE_ATTEMPTS - 1));
    attempts.set(k, v);
  }
}

function succeeded(...keys) {
  for (const k of keys) attempts.delete(k);
}

// Throw away old counters and expired sessions.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) if (now - v.seen > FORGET_AFTER && v.until < now) attempts.delete(k);
  for (const [token, s] of sessions) if (now - s.created > SESSION_MS) sessions.delete(token);
}, 10 * 60 * 1000).unref?.();

// ---------------------------------------------------------------- Endpoints

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    .end(JSON.stringify(body));
}

// Exactly these three types can be produced by a form on a foreign page.
// Excluding them protects against forged sign-ins.
const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];

function body(req) {
  return new Promise((ok, fail) => {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (FORM_TYPES.some(f => ct.startsWith(f))) return fail(new Error(`form data instead of JSON (${ct})`));
    let raw = '';
    req.on('data', (d) => {
      raw += d;
      if (raw.length > MAX_BODY) { fail(new Error(`body too large (over ${MAX_BODY} characters)`)); req.destroy(); }
    });
    req.on('end', () => {
      try { ok(JSON.parse(raw || '{}')); } catch { fail(new Error(`no JSON in body (${raw.length} characters)`)); }
    });
    req.on('error', (e) => fail(new Error('connection aborted: ' + e.message)));
  });
}

/** Reads the body; on trouble answers 400 itself and resolves to null. */
async function readBody(req, res, what) {
  try { return await body(req); } catch (e) {
    console.warn(`${what} not understood:`, e.message);
    json(res, 400, { error: 'auth.err.badRequest' });
    return null;
  }
}

/**
 * Checks the current password of a signed-in account once more, with the
 * same throttle as the sign-in. Answers itself and returns false if it fails.
 */
async function confirmPassword(req, res, s, password) {
  const ip = origin(req);
  const wait = lockedFor(`u:${s.user}`, `i:${ip}`);
  if (wait) { json(res, 429, { error: 'auth.err.locked', params: { n: wait } }); return false; }
  let user = null;
  try { user = await verifyUser(s.user, String(password ?? '')); } catch (e) {
    console.error('Password check failed:', e.message);
    json(res, 500, { error: 'auth.err.server' });
    return false;
  }
  if (!user) {
    failedAttempt(`u:${s.user}`, `i:${ip}`);
    json(res, 401, { error: 'auth.err.badLogin' });
    return false;
  }
  succeeded(`u:${s.user}`, `i:${ip}`);
  return true;
}

/** Handles /api/auth/*. Returns true if the request has been answered. */
export function handleAuth(req, res, urlPath) {
  if (!urlPath.startsWith('/api/auth/')) return false;
  const route = urlPath.slice('/api/auth/'.length);
  const s = () => sessionOf(req);
  if (route === 'me' && req.method === 'GET') {
    const me = s();
    if (!me) json(res, 401, { error: 'auth.err.noSession', minPassword: MIN_PASSWORD });
    else json(res, 200, { user: me.user, display: me.display, mustChange: me.mustChange, minPassword: MIN_PASSWORD });
    return true;
  }
  if (route === 'login' && req.method === 'POST') { login(req, res); return true; }
  if (route === 'change' && req.method === 'POST') { change(req, res); return true; }
  if (route === 'delete' && req.method === 'POST') { remove(req, res); return true; }
  if (route === 'key' && req.method === 'GET') {
    const me = s();
    if (!me) json(res, 401, { error: 'auth.err.noSession' });
    else json(res, 200, keyView(me.user));
    return true;
  }
  if (route === 'key' && req.method === 'POST') { storeKey(req, res); return true; }
  if (route === 'logout' && req.method === 'POST') {
    const token = cookies(req)[COOKIE];
    if (token) sessions.delete(token);
    clearCookie(req, res);
    json(res, 200, { ok: true });
    return true;
  }
  json(res, 404, { error: 'auth.err.unknownRoute' });
  return true;
}

/** Handle and wrapped message key of an account - what the browser needs to open or make it. */
function keyView(name) {
  return { handle: getUser(name)?.handle || null, e2e: keyOf(name) };
}

async function login(req, res) {
  const data = await readBody(req, res, 'Sign-in');
  if (!data) return;
  const name = String(data.user ?? '').trim().toLowerCase();
  const pw = String(data.password ?? '');
  if (!name || !pw) return json(res, 400, { error: 'auth.err.needFields' });

  const ip = origin(req);
  const wait = lockedFor(`u:${name}`, `i:${ip}`);
  if (wait) return json(res, 429, { error: 'auth.err.locked', params: { n: wait } });

  let user = null;
  try { user = await verifyUser(name, pw); } catch (e) {
    console.error('Sign-in failed:', e.message);
    return json(res, 500, { error: 'auth.err.server' });
  }
  if (!user) {
    failedAttempt(`u:${name}`, `i:${ip}`);
    console.warn(`Sign-in rejected: ${name} from ${ip}`);
    return json(res, 401, { error: 'auth.err.badLogin' });
  }
  succeeded(`u:${name}`, `i:${ip}`);
  setCookie(req, res, newSession(user));
  console.log(`Signed in: ${user.name}${user.mustChange ? ' (password change due)' : ''}`);
  // The wrapped message key: the sign-in page opens it with the password just typed.
  json(res, 200, { ok: true, user: user.name, mustChange: user.mustChange, ...keyView(user.name) });
}

async function change(req, res) {
  const s = sessionOf(req);
  if (!s) return json(res, 401, { error: 'auth.err.noSession' });
  const data = await readBody(req, res, 'Password change');
  if (!data) return;
  const oldPw = String(data.password ?? '');
  const newPw = String(data.newPassword ?? '');
  // Ask for the current password once more: otherwise a foreign browser with
  // an open session could take over the account.
  if (!await confirmPassword(req, res, s, oldPw)) return;
  if (newPw === oldPw) return json(res, 400, { error: 'auth.err.sameAsOld' });
  const problem = checkPassword(newPw, s.user);
  if (problem) return json(res, 400, { error: problem, params: { n: MIN_PASSWORD } });

  // The message key, rewrapped by the browser for the new password. Only the
  // same key may come back this way - without it, the key goes.
  const e2e = cleanKey(data.e2e);
  const now = keyOf(s.user);
  const keep = e2e && now && e2e.pub === now.pub && e2e.kem === now.kem ? e2e : null;
  try { await setPassword(s.user, newPw, { mustChange: false, e2e: keep }); } catch (e) {
    console.error('Password change failed:', e.message);
    return json(res, 500, { error: 'auth.err.server' });
  }
  // All sessions of the account expire with the new hash - including our own,
  // so issue a fresh one right away.
  revoke(s.user);
  const fresh = account(s.user);
  setCookie(req, res, newSession({ name: s.user, stamp: stampOf(fresh.hash), mustChange: false }));
  console.log(`Password changed: ${s.user}${keyOf(s.user) ? '' : ' (message key dropped)'}`);
  json(res, 200, { ok: true, user: s.user, mustChange: false, ...keyView(s.user) });
}

/**
 * POST /api/auth/key {password, e2e} - the account's first message key,
 * wrapped in the browser. The password is checked here: a key wrapped with a
 * typo would open on no other device. If there is a key already, it stays
 * and comes back - the browser then opens that one.
 */
async function storeKey(req, res) {
  const s = sessionOf(req);
  if (!s) return json(res, 401, { error: 'auth.err.noSession' });
  const data = await readBody(req, res, 'Message key');
  if (!data) return;
  if (!await confirmPassword(req, res, s, data.password)) return;
  const e2e = cleanKey(data.e2e);
  if (!e2e) return json(res, 400, { error: 'auth.err.badRequest' });
  try {
    if (setKey(s.user, e2e)) console.log(`Message key created: ${s.user}`);
  } catch (e) {
    console.error('Storing the message key failed:', e.message);
    return json(res, 500, { error: 'auth.err.server' });
  }
  json(res, 200, { ok: true, ...keyView(s.user) });
}

/**
 * POST /api/auth/delete {password} - deletes your own account. The browser
 * has asked before; here the current password decides, so a session left
 * open somewhere is not enough.
 */
async function remove(req, res) {
  const s = sessionOf(req);
  if (!s) return json(res, 401, { error: 'auth.err.noSession' });
  const data = await readBody(req, res, 'Account deletion');
  if (!data) return;
  if (!await confirmPassword(req, res, s, data.password)) return;
  try { deleteUser(s.user); } catch (e) {
    console.error('Account deletion failed:', e.message);
    return json(res, 500, { error: 'auth.err.server' });
  }
  try { forgetAccount(s.user); } catch (e) { console.error('Chat cleanup failed:', e.message); }
  revoke(s.user);
  clearCookie(req, res);
  console.log(`Account deleted by its owner: ${s.user}`);
  json(res, 200, { ok: true });
}

// ------------------------------------------------------------ Gatekeeper

/**
 * May this request pass through to the files? Otherwise the response has
 * already been written: a redirect to the sign-in page if a browser wants a
 * page, a bare 401 otherwise.
 */
export function gate(req, res, urlPath) {
  if (isPublic(urlPath) && urlPath !== '/login.html') return true;
  const s = sessionOf(req);
  if (urlPath === '/login.html') {
    // Signed in with nothing left to do? Then you belong in the messenger.
    if (s && !s.mustChange) {
      res.writeHead(302, { location: './', 'cache-control': 'no-store' }).end();
      return false;
    }
    return true;
  }
  if (s && !s.mustChange) return true;

  const wantsPage = String(req.headers.accept || '').includes('text/html');
  if (!wantsPage) {
    json(res, 401, { error: s ? 'auth.err.mustChange' : 'auth.err.noSession' });
    return false;
  }
  // Relative redirects: behind a proxy under /circle/, '/login.html' would
  // point out of the app otherwise.
  const up = '../'.repeat(Math.max(0, urlPath.split('/').length - 2)) || './';
  res.writeHead(302, { location: `${up}login.html`, 'cache-control': 'no-store' }).end();
  return false;
}

/** Checks the upgrade to a WebSocket. */
export function checkUpgrade(req) {
  const s = sessionOf(req);
  if (!s || s.mustChange) return null;
  return { user: s.user, token: s.token };
}

/** For tests only: reset the state. */
export function resetAuthState() {
  sessions.clear();
  attempts.clear();
}
