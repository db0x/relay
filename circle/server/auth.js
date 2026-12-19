// Access. circle is reached only through Relay (backend/circle.js in Relay):
// Relay signs people in - password, second factor, home-network zone, locked
// accounts - and passes every request on with two headers:
//
//   X-Circle-User    the account's sign-in name
//   X-Circle-Secret  CIRCLE_SECRET, shared by the two containers
//
// The secret is what makes the name believable: Relay strips any X-Circle-*
// a browser tries to send, and circle is not reachable from outside its
// Docker network anyway. Without both, nothing goes out - no page, no
// WebSocket. There are no sessions here: signing out, locking and deleting
// happen in Relay, which also closes the WebSockets concerned.
import crypto from 'node:crypto';
import { getUser, displayName, keyOf, setKey, cleanKey } from './userstore.js';
import { verifyPassword } from './directory.js';

const SECRET = process.env.CIRCLE_SECRET || '';
// The largest body: the first message key (the ML-KEM public key alone is 1.6 kB).
const MAX_BODY = 8192;

function secretOk(req) {
  const got = Buffer.from(String(req.headers['x-circle-secret'] || ''));
  const want = Buffer.from(SECRET);
  return SECRET.length > 0 && got.length === want.length && crypto.timingSafeEqual(got, want);
}

/**
 * Who is asking - or null. Only with Relay's secret, only for an account
 * Relay knows and has not locked.
 */
export function identify(req) {
  if (!secretOk(req)) return null;
  const name = String(req.headers['x-circle-user'] || '');
  const user = name && getUser(name);
  if (!user || user.locked) return null;
  return { user: name, display: displayName(name, user), handle: user.handle };
}

// What goes out without an account (but still only through Relay, with its
// secret): the service worker and what it imports - browsers fetch a module
// service worker WITHOUT cookies, so Relay cannot say who it is for - and the
// icons of the home screen. Code and pictures only, nothing of an account.
// Relay lets exactly these through (backend/circle.js there).
const PUBLIC = /^\/(?:sw\.js|js\/e2e\.js|shared\/i18n\.js|manifest\.webmanifest|favicon\.ico|(?:vendor\/@noble|img|i18n)\/[A-Za-z0-9._\/-]+)$/;
export function isPublic(urlPath) {
  return PUBLIC.test(urlPath) && !urlPath.includes('..');
}

/** The browser's address, as Relay passes it on - for Relay's throttle. */
function origin(req) {
  return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
}

// ---------------------------------------------------------------- Endpoints

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    .end(JSON.stringify(body));
}

// Exactly these three types can be produced by a form on a foreign page.
// Excluding them protects against forged requests (Relay lets circle's
// requests past its own CSRF check - this is why it may).
const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];

export function readJson(req) {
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

/** Handles /api/auth/*. Returns true if the request has been answered. */
export function handleAuth(req, res, urlPath) {
  if (!urlPath.startsWith('/api/auth/')) return false;
  const route = urlPath.slice('/api/auth/'.length);
  const me = identify(req);
  if (!me) { json(res, 401, { error: 'auth.err.noSession' }); return true; }
  if (route === 'me' && req.method === 'GET') {
    json(res, 200, { handle: me.handle, display: me.display });
    return true;
  }
  if (route === 'key' && req.method === 'GET') {
    json(res, 200, { handle: me.handle, e2e: keyOf(me.user) });
    return true;
  }
  if (route === 'key' && req.method === 'POST') { storeKey(req, res, me); return true; }
  json(res, 404, { error: 'auth.err.unknownRoute' });
  return true;
}

/**
 * POST /api/auth/key {password, e2e} - the account's first message key,
 * wrapped in the browser. Relay checks the password: a key wrapped with a
 * typo would open on no other device, and the next password change in Relay
 * could not take it along. If there is a key already, it stays and comes
 * back - the browser then opens that one.
 */
async function storeKey(req, res, me) {
  let data;
  try { data = await readJson(req); } catch (e) {
    console.warn('Message key not understood:', e.message);
    return json(res, 400, { error: 'auth.err.badRequest' });
  }
  const verdict = await verifyPassword(me.user, data.password, origin(req));
  if (verdict === 'locked') return json(res, 429, { error: 'err.slowDown' });
  if (verdict === 'error') return json(res, 502, { error: 'auth.err.server' });
  if (verdict !== 'ok') return json(res, 401, { error: 'auth.err.badLogin' });
  const e2e = cleanKey(data.e2e);
  if (!e2e) return json(res, 400, { error: 'auth.err.badRequest' });
  try {
    if (setKey(me.user, e2e)) console.log(`Message key created: ${me.user}`);
  } catch (e) {
    console.error('Storing the message key failed:', e.message);
    return json(res, 500, { error: 'auth.err.server' });
  }
  json(res, 200, { ok: true, handle: me.handle, e2e: keyOf(me.user) });
}

// ------------------------------------------------------------ Gatekeeper

/** May this request pass through to the files? Otherwise a bare 401 has been written. */
export function gate(req, res, urlPath) {
  if (identify(req)) return true;
  if (secretOk(req) && req.method === 'GET' && isPublic(urlPath)) return true;
  json(res, 401, { error: 'auth.err.noSession' });
  return false;
}

/** Checks the upgrade to a WebSocket. */
export function checkUpgrade(req) {
  const me = identify(req);
  return me ? { user: me.user } : null;
}
