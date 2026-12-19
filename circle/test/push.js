// Notifications while circle is closed (Web Push): subscribe, who gets a
// note and who does not, what the note carries (encrypted to the device,
// signed by the server), the message behind it - and the service worker
// that has to load without an import map.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http_ from 'node:http';
import { startServer, http, login, connect, step, SECRET } from './helpers.js';
import { createKey, encrypt, decrypt } from '../client/js/e2e.js';

console.log('push');
// The test's own push service listens on localhost - allowed for this run only.
process.env.CIRCLE_PUSH_HOSTS = '127.0.0.1';
const srv = await startServer();
const { base } = srv;
const store = await import('../server/userstore.js');
const push = await import('../server/push.js');
const { startTimers } = await import('../server/hub.js');
startTimers();

// ------------------------------------------------------- A fake push service
const notes = [];
const service = http_.createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => {
    notes.push({ path: req.url, headers: req.headers, body: Buffer.concat(parts) });
    res.writeHead(req.url.startsWith('/gone') ? 410 : 201).end();
  });
});
await new Promise(ok => service.listen(0, '127.0.0.1', ok));
const pushBase = `http://127.0.0.1:${service.address().port}`;

/** A device: its key pair and secret, as a browser would make them. */
function device(path) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    ecdh, auth,
    sub: { endpoint: pushBase + path, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }
  };
}

/** What the browser does with a push body: RFC 8291 + RFC 8188, by hand. */
function open(dev, body) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const shared = dev.ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), dev.ecdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, dev.auth, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'one record, marked as the last');
  return JSON.parse(plain.subarray(0, plain.length - 1).toString());
}

async function member(name) {
  const password = 'Tulpen-Garten-17';
  await srv.relay.add(name, password);
  const s = await login(base, name);
  const made = await createKey(password);
  await http(base, '/api/auth/key', { method: 'POST', who: s.who, body: { password, e2e: made.saved } });
  const ws = await connect(base, s.who);
  return { name, who: s.who, handle: s.handle, key: made.key, ws };
}
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(ok => setTimeout(ok, 20)); }
};
const quiet = () => new Promise(ok => setTimeout(ok, 300));

try {
  const anna = await member('anna');
  const ben = await member('ben');
  const cleo = await member('cleo');
  const vapidKey = ben.ws.hello.push;
  assert.equal(Buffer.from(vapidKey, 'base64url').length, 65, 'the server key comes with the greeting');
  anna.ws.send({ t: 'newChat', members: [ben.handle] });
  const dm = (await anna.ws.next('opened')).chat;
  const say = async (text) => {
    const env = await encrypt(anna.key, dm, text, [{ pub: ben.key.pub, kem: ben.key.kem }]);
    anna.ws.send({ t: 'send', chat: dm, env });
    await anna.ws.next('msg', m => m.chat === dm);
  };

  // Subscribe: only the browsers' push services, keys of the right size.
  const phone = device('/ben-phone');
  ben.ws.send({ t: 'push', sub: phone.sub, lang: 'de', preview: true });
  await until(() => push.devicesOf('ben') === 1);
  ben.ws.send({ t: 'push', sub: { ...phone.sub, endpoint: 'https://example.org/steal' } });
  assert.equal((await ben.ws.next('error')).key, 'push.err.endpoint');
  ben.ws.send({ t: 'push', sub: { ...phone.sub, endpoint: pushBase + '/x', keys: { p256dh: 'AAAA', auth: 'AAAA' } } });
  assert.equal((await ben.ws.next('error')).key, 'push.err.keys');
  assert.equal(push.devicesOf('ben'), 1);
  assert.equal(push.allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc'), true);
  assert.equal(push.allowedEndpoint('https://web.push.apple.com/x'), true);
  assert.equal(push.allowedEndpoint('https://fcm.googleapis.com.evil.org/x'), false);
  assert.equal(push.allowedEndpoint('http://fcm.googleapis.com/x'), false);
  step('subscribe: only to the push services of the browsers, with proper keys');

  // Ben is at circle: no note. In the background: a note.
  await say('Bist du da?');
  await quiet();
  assert.equal(notes.length, 0, 'who is looking gets the message, not a note');
  ben.ws.send({ t: 'presence', idle: true });
  await quiet();
  await say('Kommst du Sonntag?');
  await until(() => notes.length === 1);
  const n1 = notes[0];
  step('a note only for who is not at circle right now');

  // The note: encrypted to the device, signed by the server.
  assert.equal(n1.headers['content-encoding'], 'aes128gcm');
  assert.equal(n1.headers.urgency, 'high');
  assert.ok(Number(n1.headers.ttl) > 0);
  assert.match(n1.headers.topic, /^[A-Za-z0-9_-]{1,32}$/);
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(n1.headers.authorization);
  assert.equal(k, vapidKey);
  const [h64, c64, s64] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(c64, 'base64url'));
  assert.equal(claims.aud, pushBase);
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp < Date.now() / 1000 + 25 * 3600);
  const raw = Buffer.from(vapidKey, 'base64url');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h64}.${c64}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(s64, 'base64url')), 'VAPID signature');
  assert.ok(!n1.body.includes(Buffer.from('Sonntag')), 'no text in the clear');
  const note = open(phone, n1.body);
  assert.deepEqual({ ...note, s: undefined }, { c: dm, s: undefined, h: ben.handle, f: 'Anna', fh: anna.handle, g: null, l: 'de', p: true });
  step('the note: encrypted to the device (RFC 8291), signed (VAPID) - chat, message, sender; no text');

  // Behind the note: the message, still end-to-end encrypted, for members only.
  const url = `/api/push/msg?c=${dm}&s=${note.s}`;
  const msg = await http(base, url, { who: ben.who });
  assert.equal(msg.status, 200);
  assert.equal(msg.json.from, anna.handle);
  assert.equal(await decrypt(ben.key, dm, msg.json.env), 'Kommst du Sonntag?');
  assert.equal((await http(base, url, { who: cleo.who })).status, 404, 'not for outsiders');
  assert.notEqual((await http(base, url)).status, 200, 'not without a session');
  assert.equal((await http(base, `/api/push/msg?c=${dm}&s=999`, { who: ben.who })).status, 404);
  step('the message behind it: the envelope, for members with a session only');

  // Gone from circle entirely: a note too. "Do not disturb": none.
  ben.ws.close();
  await quiet();
  await say('Hallo?');
  await until(() => notes.length === 2);
  const ben2 = await connect(base, ben.who);
  ben2.send({ t: 'profile', dnd: true });
  await ben2.next('profile', m => m.dnd === true);
  ben2.send({ t: 'presence', idle: true });
  await quiet();
  await say('Psst');
  await quiet();
  assert.equal(notes.length, 2, '"do not disturb" means no note');
  ben2.send({ t: 'profile', dnd: false });
  await ben2.next('profile', m => m.dnd === false);
  step('closed: a note; "do not disturb": none');

  // A device the push service no longer knows (410) is forgotten.
  const old = device('/gone-tablet');
  ben2.send({ t: 'push', sub: old.sub, lang: 'en', preview: false });
  await until(() => push.devicesOf('ben') === 2);
  await say('Noch da?');
  await until(() => notes.length === 4);
  await until(() => push.devicesOf('ben') === 1);
  const tabletNote = open(old, notes.find(n => n.path === '/gone-tablet').body);
  assert.equal(tabletNote.l, 'en');
  assert.equal(tabletNote.p, false, 'each device with its own wishes');
  step('per device: its language and preview; a dead subscription is dropped');

  // Turned off: no more notes.
  ben2.send({ t: 'push', off: phone.sub.endpoint });
  await until(() => push.devicesOf('ben') === 0);
  await say('Tschüss');
  await quiet();
  assert.equal(notes.length, 4);
  step('turned off: no more notes');

  // The service worker comes through Relay like everything else (the browser
  // sends Relay's cookie with it); without an import map, the server hands
  // out the @noble imports as relative paths.
  assert.equal((await http(base, '/sw.js')).status, 401, 'not without Relay');
  // Browsers fetch a module service worker WITHOUT cookies: Relay then passes
  // it on with its secret but no account - enough for the worker and its
  // imports, nothing else.
  const anon = { name: '', secret: SECRET };
  for (const f of ['/sw.js', '/js/e2e.js', '/shared/i18n.js', '/vendor/@noble/post-quantum/ml-kem.js', '/i18n/de.json', '/img/icon-192.png'])
    assert.equal((await http(base, f, { who: anon })).status, 200, f);
  for (const f of ['/', '/index.html', '/js/main.js', '/api/auth/key', `/api/push/msg?c=${dm}&s=${note.s}`])
    assert.equal((await http(base, f, { who: anon })).status, 401, f + ' needs an account');
  const sw = await http(base, '/sw.js', { who: ben.who });
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /javascript/);
  const e2eJs = (await http(base, '/js/e2e.js', { who: ben.who })).text;
  assert.match(e2eJs, /from '\.\.\/vendor\/@noble\/post-quantum\/ml-kem\.js'/);
  assert.doesNotMatch(e2eJs, /from '@noble\//);
  const kemJs = (await http(base, '/vendor/@noble/post-quantum/ml-kem.js', { who: ben.who })).text;
  assert.match(kemJs, /from '\.\.\/hashes\/sha3\.js'/);
  assert.doesNotMatch(kemJs, /from '@noble\//);
  assert.match(sw.headers.get('content-security-policy'), /worker-src 'self'/);
  step('service worker: through Relay, its imports resolve without an import map');
} finally {
  service.close();
  await srv.close();
}
console.log('push: all good');
process.exit(0);
