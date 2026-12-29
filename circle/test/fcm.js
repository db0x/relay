// Notifications to the Android app (FCM HTTP v1): the token comes over the
// WebSocket, the server signs in at Google with its service account and sends
// a data message with chat, number and handle only - no names, no text.
// Fetching the message behind it counts as delivered (second tick).
// Google is played here by a local server.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http_ from 'node:http';
import { startServer, http, login, connect, step } from './helpers.js';
import { createKey, encrypt, decrypt } from '../client/js/e2e.js';

console.log('fcm');

// ----------------------------------------------------- A fake Google
const calls = [];
const goneTokens = new Set();
let broken = 0;         // so many sends fail before Google answers again
const google = http_.createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => {
    const body = Buffer.concat(parts).toString();
    calls.push({ path: req.url, headers: req.headers, body });
    if (req.url === '/token') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }));
      return;
    }
    const token = JSON.parse(body).message.token;
    if (broken > 0) { broken--; res.writeHead(503).end('{}'); return; }
    if (goneTokens.has(token)) {
      res.writeHead(404, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"name":"projects/p/messages/1"}');
  });
});
await new Promise(ok => google.listen(0, '127.0.0.1', ok));
const gBase = `http://127.0.0.1:${google.address().port}`;

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const credFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'circle-fcm-')), 'sa.json');
fs.writeFileSync(credFile, JSON.stringify({
  type: 'service_account', project_id: 'relay-test', client_email: 'circle@relay-test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `${gBase}/token`
}));
process.env.CIRCLE_FCM_CREDENTIALS = credFile;
process.env.CIRCLE_FCM_BASE = gBase;

const srv = await startServer();
const { base } = srv;
const push = await import('../server/push.js');
const { startTimers, LIFE, ELSEWHERE } = await import('../server/hub.js');
startTimers();
Object.assign(LIFE, { every: 60_000, answer: 500 });
ELSEWHERE.wait = 400;
push.RETRY.splice(0, 9, 100, 100);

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
const sends = () => calls.filter(c => c.path.endsWith('/messages:send'));
const TOKEN = 'fTok3n:APA91b' + 'x'.repeat(140);

try {
  const anna = await member('anna');
  const ben = await member('ben');
  assert.equal(ben.ws.hello.fcm, true, 'the greeting says the server can reach the app');
  anna.ws.send({ t: 'newChat', members: [ben.handle] });
  const dm = (await anna.ws.next('opened')).chat;
  const say = async (text) => {
    const env = await encrypt(anna.key, dm, text, [{ pub: ben.key.pub, kem: ben.key.kem }]);
    anna.ws.send({ t: 'send', chat: dm, env });
    return (await anna.ws.next('msg', m => m.chat === dm)).msg.seq;
  };

  ben.ws.send({ t: 'push', fcm: 'not a token!' });
  assert.equal((await ben.ws.next('error')).key, 'push.err.keys');
  ben.ws.send({ t: 'push', fcm: TOKEN });
  await until(() => push.devicesOf('ben') === 1);
  step('token: over the WebSocket, checked for its shape');

  // The app goes to the background: idle - then a note.
  ben.ws.send({ t: 'presence', idle: true });
  await quiet();
  const seq = await say('Kommst du Sonntag?');
  await until(() => sends().length === 1);
  const tok = calls.find(c => c.path === '/token');
  const assertion = new URLSearchParams(tok.body).get('assertion');
  const [h64, c64, s64] = assertion.split('.');
  assert.ok(crypto.verify('sha256', Buffer.from(`${h64}.${c64}`), publicKey, Buffer.from(s64, 'base64url')), 'signed with the service account');
  const claims = JSON.parse(Buffer.from(c64, 'base64url'));
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/firebase.messaging');
  assert.equal(claims.aud, `${gBase}/token`);
  const sent = sends()[0];
  assert.equal(sent.path, '/v1/projects/relay-test/messages:send');
  assert.equal(sent.headers.authorization, 'Bearer ya29.test');
  const msg = JSON.parse(sent.body).message;
  assert.equal(msg.token, TOKEN);
  assert.deepEqual(msg.data, { c: dm, s: String(seq), h: ben.handle });
  assert.equal(msg.android.priority, 'high');
  assert.ok(!sent.body.includes('Anna') && !sent.body.includes('Sonntag'), 'no names, no text');
  step('the note: signed in with the service account, chat/number/handle only');

  // The app fetches the message: delivered.
  const r = await http(base, `/api/push/msg?c=${dm}&s=${seq}`, { who: ben.who });
  assert.equal(await decrypt(ben.key, dm, r.json.env), 'Kommst du Sonntag?');
  await anna.ws.next('chat', m => m.chat.id === dm && m.chat.got[ben.handle] === seq);
  step('fetched from the note: the writer sees two ticks');

  // A second note reuses the access token.
  await say('Hallo?');
  await until(() => sends().length === 2);
  assert.equal(calls.filter(c => c.path === '/token').length, 1, 'the access token is kept');
  step('access token: fetched once, then kept');

  assert.equal(JSON.parse(sends()[0].body).message.android.ttl, '604800s', 'kept for a week');

  // The app asks for everything unread, not only the message of the note.
  const open = await http(base, '/api/push/unread', { who: ben.who });
  assert.deepEqual(await Promise.all(open.json.messages.map(m => decrypt(ben.key, m.chat, m.env))), ['Kommst du Sonntag?', 'Hallo?']);
  assert.equal(open.json.messages[0].from, anna.handle);
  assert.equal((await http(base, '/api/push/unread', { who: anna.who })).json.messages.length, 0, 'not what one wrote oneself');
  assert.equal((await http(base, '/api/push/unread')).status, 401);
  step('unread: all of it, for the reader only');

  // In front and alive: the answer to the ping settles it, no note.
  ben.ws.send({ t: 'presence', idle: false });
  await quiet();
  let before = sends().length;
  await say('Bist du da?');
  await new Promise(ok => setTimeout(ok, 2000));
  assert.equal(sends().length, before, 'in front and answering: no note');
  assert.equal(ben.ws.ws.readyState, 1);

  // The network is gone, the connection looks open: closed, and the notes follow.
  const net = ben.ws.ws._socket;
  net.pause();
  await say('Und jetzt?');
  const lost = await say('Hallo??');
  await until(() => sends().length === before + 2, 4000);
  assert.deepEqual(sends().slice(-2).map(c => Number(JSON.parse(c.body).message.data.s)).sort((a, b) => a - b), [lost - 1, lost]);
  step('a dead connection is noticed, its messages get their notes');
  ben.ws.ws.terminate();
  ben.ws = await connect(base, ben.who);

  // Read meanwhile (on another device): no late note.
  ben.ws.ws._socket.pause();
  before = sends().length;
  const read = await say('Schon gelesen?');
  (await import('../server/chats.js')).markRead('ben', dm, read);
  await new Promise(ok => setTimeout(ok, 2000));
  assert.equal(sends().length, before);
  ben.ws.ws.terminate();
  ben.ws = await connect(base, ben.who);
  ben.ws.send({ t: 'presence', idle: true });
  await quiet();
  step('what was read meanwhile gets no late note');

  // Relay open on the computer, the phone locked in the pocket: it rings all
  // the same - unless the message is read at the computer right away.
  const pc = await connect(base, ben.who);
  await quiet();
  before = sends().length;
  const pocket = await say('Liegt das Handy in der Tasche?');
  assert.equal(sends().length, before, 'not at once');
  await until(() => sends().length === before + 1);
  assert.equal(Number(JSON.parse(sends().at(-1).body).message.data.s), pocket);
  const seen = await say('Am Rechner gelesen');
  pc.send({ t: 'read', chat: dm, seq: seen });
  await new Promise(ok => setTimeout(ok, 900));
  assert.equal(sends().length, before + 1, 'read at the computer: the phone stays quiet');
  step('at the computer: the phone rings for what stays unread');

  // Both in front: the phone shows the message itself, no note. (It says who it is with its token.)
  ben.ws.send({ t: 'push', fcm: TOKEN });
  ben.ws.send({ t: 'presence', idle: false });
  await quiet();
  await say('Beide vorn');
  await new Promise(ok => setTimeout(ok, 900));
  assert.equal(sends().length, before + 1, 'the app is in front: no note');
  // ... and if that phone is lost, it gets its note although the computer is in use.
  ben.ws.ws._socket.pause();
  await say('Handy im Funkloch');
  await until(() => sends().length === before + 2, 4000);
  step('a phone in front gets no note - unless its connection is dead');
  ben.ws.ws.terminate();
  pc.ws.terminate();
  await quiet();

  // Google cannot be reached for a moment: again, until it is taken.
  before = sends().length;
  broken = 2;
  await say('Dritter Versuch');
  await until(() => sends().length === before + 3);
  await quiet();
  assert.equal(sends().length, before + 3, 'taken: no further attempt');
  step('a failed note is sent again');
  ben.ws = await connect(base, ben.who);
  ben.ws.send({ t: 'presence', idle: true });
  await quiet();

  // Google no longer knows the token: forgotten.
  goneTokens.add(TOKEN);
  await say('Noch da?');
  await until(() => push.devicesOf('ben') === 0);
  step('an unregistered token is dropped');

  // Another account signs in on the same phone: the token moves over.
  goneTokens.clear();
  ben.ws.send({ t: 'push', fcm: TOKEN });
  await until(() => push.devicesOf('ben') === 1);
  anna.ws.send({ t: 'push', fcm: TOKEN });
  await until(() => push.devicesOf('anna') === 1 && push.devicesOf('ben') === 0);
  anna.ws.send({ t: 'push', fcmOff: TOKEN });
  await until(() => push.devicesOf('anna') === 0);
  step('one phone, one account: the token moves; signing out forgets it');
} finally {
  google.close();
  await srv.close();
}
console.log('fcm: all good');
process.exit(0);
