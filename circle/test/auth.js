// Access behind Relay: only with Relay's secret and an account Relay knows
// and has not locked; the first message key only with the password Relay
// confirms; a password reset in Relay (keyEpoch) drops the key; the internal
// port takes Relay's nudges and rewrapped keys - and nothing else.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, http, login, connect, step, SECRET } from './helpers.js';
import { createKey, rewrapKey } from '../client/js/e2e.js';

console.log('auth');
const srv = await startServer();
const { base } = srv;
const store = await import('../server/userstore.js');
const { startTimers } = await import('../server/hub.js');
startTimers();

const internal = (route, body, secret = SECRET) => fetch(srv.internal + route, {
  method: 'POST', headers: { 'x-circle-secret': secret, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {})
});

try {
  const PW = 'Tulpen-Garten-17';
  await srv.relay.add('anna', PW, { display: 'Anna Berg', email: 'anna@example.org' });

  // ---------------------------------------------------------------- Gate
  assert.equal((await http(base, '/')).status, 401, 'no headers: nothing');
  assert.equal((await http(base, '/js/main.js')).status, 401);
  assert.equal((await http(base, '/', { who: { name: 'anna', secret: 'guessed' } })).status, 401, 'a name without the secret is worth nothing');
  assert.equal((await http(base, '/', { who: { name: 'anna', secret: '' } })).status, 401);
  assert.equal((await http(base, '/', { who: 'mallory' })).status, 401, 'an account Relay does not know');
  await assert.rejects(connect(base, null), /401/, 'no WebSocket without Relay');
  await assert.rejects(connect(base, { name: 'anna', secret: 'guessed' }), /401/);
  step('without Relay\'s secret and a known account: no page, no API, no WebSocket');

  const page = await http(base, '/', { who: 'anna' });
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Testkreis<\/title>/, 'the instance name comes from Relay');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self'/, 'Relay may show circle in its window');
  assert.equal(page.headers.get('x-frame-options'), null);
  assert.equal(page.headers.get('set-cookie'), null, 'no cookies of its own');
  assert.equal((await http(base, '/login.html', { who: 'anna' })).status, 404, 'no sign-in page any more');
  const me = await login(base, 'anna');
  assert.equal(me.display, 'Anna Berg');
  assert.match(me.handle, /^[2-9A-HJ-NP-Z]{6}$/);
  step('with them: the app, framed by Relay only, named by Relay');

  await srv.relay.set('anna', { locked: true });
  assert.equal((await http(base, '/', { who: 'anna' })).status, 401, 'locked in Relay: out');
  await srv.relay.set('anna', { locked: false });
  step('locked in Relay: no access');

  // -------------------------------------------------------- First key
  const made = await createKey(PW);
  let r = await http(base, '/api/auth/key', { method: 'POST', who: 'anna', body: { password: 'falsch', e2e: made.saved } });
  assert.equal(r.status, 401, 'Relay says: not her password');
  assert.equal(store.keyOf('anna'), null, 'no key under a wrong password');
  r = await http(base, '/api/auth/key', { method: 'POST', who: 'anna', type: 'text/plain', body: JSON.stringify({ password: PW, e2e: made.saved }) });
  assert.equal(r.status, 400, 'only JSON - no form from a foreign page');
  r = await http(base, '/api/auth/key', { method: 'POST', who: 'anna', body: { password: PW, e2e: made.saved } });
  assert.equal(r.status, 200);
  assert.equal(r.json.e2e.pub, made.saved.pub);
  const other = await createKey(PW);
  r = await http(base, '/api/auth/key', { method: 'POST', who: 'anna', body: { password: PW, e2e: other.saved } });
  assert.equal(r.json.e2e.pub, made.saved.pub, 'a second key does not replace the first');
  step('first key: only with the password Relay confirms, never replaced');

  // -------------------------------------------- Rewrapped after a change
  const NEW = 'Rosen-Beet-2026!';
  const rewrapped = await rewrapKey(made.saved, PW, NEW);
  assert.equal((await internal('/internal/key', { user: 'anna', e2e: rewrapped }, 'guessed')).status, 403);
  assert.equal((await internal('/internal/key', { user: 'anna', e2e: other.saved })).status, 409, 'a different key is refused');
  assert.equal((await internal('/internal/key', { user: 'anna', e2e: rewrapped })).status, 200);
  assert.equal(store.keyOf('anna').salt, rewrapped.salt, 'the same key, under the new password');
  step('password change in Relay: the same key comes rewrapped, no other');

  // ------------------------------------------------- Reset in Relay
  const ws = await connect(base, 'anna');
  assert.equal(ws.hello.me.key, made.saved.pub);
  ws.close();
  await srv.relay.set('anna', { keyEpoch: 1 });
  assert.equal(store.keyOf('anna'), null, 'a key from before the reset is no key');
  assert.equal((await http(base, '/api/auth/key', { who: 'anna' })).json.e2e, null);
  const fresh = await createKey(NEW);
  r = await http(base, '/api/auth/key', { method: 'POST', who: 'anna', body: { password: 'Rosen-Beet-2026!', e2e: fresh.saved } });
  assert.equal(r.status, 401, 'the fake Relay still has the old password');
  srv.relay.users.get('anna').password = NEW;
  r = await http(base, '/api/auth/key', { method: 'POST', who: 'anna', body: { password: NEW, e2e: fresh.saved } });
  assert.equal(r.json.e2e.pub, fresh.saved.pub, 'a new key after the reset');
  step('password reset in Relay (keyEpoch): the old key goes, a new one can be made');

  // ------------------------------------------------------- Directory
  // In Relay, but circle has not been told yet:
  srv.relay.users.set('ben', { handle: 'ZZZZ99', display: 'Ben', email: '', locked: false, keyEpoch: 0, avatar: null, password: PW });
  assert.equal(store.getUser('ben'), null, 'not before Relay says so');
  assert.equal((await internal('/internal/directory', {}, 'guessed')).status, 403);
  assert.equal((await (await internal('/internal/directory')).json()).ok, true);
  assert.ok(store.getUser('ben'));
  assert.ok(fs.existsSync(path.join(srv.dir, 'directory.json')), 'kept on disk for a start without Relay');
  step('directory: fetched on Relay\'s nudge, kept on disk');
} finally {
  await srv.close();
}
console.log('auth: all good');
process.exit(0);
