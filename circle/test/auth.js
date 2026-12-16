// Access: the gate in front of the client and the WebSocket, sign-in and
// its throttle, the first password change, deleting your own account.
import assert from 'node:assert/strict';
import { startServer, http, login, connect, step } from './helpers.js';

console.log('auth');
const srv = await startServer();
const { base } = srv;
const store = await import('../server/userstore.js');

try {
  await store.addUser('anna', 'Tulpen-Garten-17', { mustChange: false });
  const first = await store.addUser('Ben');
  assert.ok(first.generated && /^[A-Za-z2-9]{5}-[A-Za-z2-9]{5}-[A-Za-z2-9]{5}$/.test(first.password));
  assert.match(store.getUser('anna').hash, /^scrypt\$/);
  assert.doesNotMatch(JSON.stringify(store.load()), /anna-geheim/);
  step('accounts: scrypt hashes, a generated first password, no plain text on disk');

  // Without a session: the sign-in page and what it needs, nothing else.
  let r = await http(base, '/', { accept: 'text/html' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^(\.\/)?login\.html$/);
  for (const p of ['/login.html', '/css/style.css', '/js/login.js', '/js/theme.js', '/js/select.js', '/js/e2e.js', '/i18n/de.json', '/shared/i18n.js', '/shared/password.js',
    '/vendor/@noble/post-quantum/ml-kem.js', '/vendor/@noble/hashes/sha3.js', '/vendor/bootstrap/bootstrap.min.css', '/vendor/overlayscrollbars/overlayscrollbars.mjs',
    '/vendor/overlayscrollbars/overlayscrollbars.min.css', '/img/favicon.svg']) {
    assert.equal((await http(base, p)).status, 200, p);
  }
  // Everything the sign-in page links to loads without a session.
  const linked = [...(await http(base, '/login.html')).text.matchAll(/(?:href|src)="([^"#]+)"/g)].map(m => '/' + m[1].replace(/^\.?\//, ''));
  assert.ok(linked.length >= 6, 'links on the sign-in page');
  for (const p of linked) assert.equal((await http(base, p)).status, 200, p);
  // ... and everything its scripts import, all the way down (relative imports
  // and the bare ones the import map names).
  const page0 = (await http(base, '/login.html')).text;
  const importMap = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(page0)[1]).imports;
  const resolve = (spec, from) => {
    for (const [k, v] of Object.entries(importMap)) {
      if (spec === k) return new URL(v, base + '/').pathname;
      if (k.endsWith('/') && spec.startsWith(k)) return new URL(v + spec.slice(k.length), base + '/').pathname;
    }
    return new URL(spec, base + from).pathname;
  };
  const seen = new Set();
  const queue = linked.filter(p => p.endsWith('.js'));
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const r = await http(base, file);
    assert.equal(r.status, 200, `${file} (imported on the sign-in page)`);
    for (const m of r.text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) {
      queue.push(resolve(m[1] || m[2], file));
    }
  }
  assert.ok(seen.has('/js/scroll.js') && seen.has('/vendor/overlayscrollbars/overlayscrollbars.mjs'), 'imports followed');
  // From node_modules only the two packages the import map names and
  // Bootstrap's stylesheet, nothing else.
  for (const p of ['/vendor/@noble/curves/ed25519.js', '/vendor/ws/index.js', '/vendor/@noble/hashes/package.json',
    '/vendor/@noble/hashes/../../ws/index.js', '/vendor/@noble/hashes/src/sha3.ts', '/vendor/@noble/hashes/..%2f..%2fws%2findex.js',
    '/vendor/bootstrap/bootstrap.min.js', '/vendor/bootstrap/bootstrap.css', '/vendor/bootstrap/../../package.json',
    '/vendor/bootstrap/dist/js/bootstrap.bundle.min.js', '/vendor/@popperjs/core/index.js',
    '/vendor/overlayscrollbars/package.json', '/vendor/overlayscrollbars/overlayscrollbars.cjs', '/vendor/overlayscrollbars/styles/overlayscrollbars.css']) {
    assert.notEqual((await http(base, p)).status, 200, p);
  }
  assert.match((await http(base, '/vendor/@noble/post-quantum/ml-kem.js')).headers.get('content-type'), /^text\/javascript/);
  assert.match((await http(base, '/vendor/bootstrap/bootstrap.min.css')).headers.get('content-type'), /^text\/css/);
  assert.match((await http(base, '/vendor/overlayscrollbars/overlayscrollbars.mjs')).headers.get('content-type'), /^text\/javascript/);
  for (const p of ['/js/main.js', '/js/state.js', '/index.html']) assert.equal((await http(base, p)).status, 401, p);
  for (const p of ['/css/..%2f..%2fserver/auth.js', '/css/../../server/auth.js', '/shared/../server/users.js', '/..%2fpackage.json']) {
    r = await http(base, p);
    assert.ok(r.status !== 200 || !r.text.includes('import'), p);
  }
  // The only inline script is the import map - allowed by its hash, nothing else.
  const page = await http(base, '/login.html');
  const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(page.text)[1];
  const hash = (await import('node:crypto')).createHash('sha256').update(map).digest('base64');
  assert.match(page.headers.get('content-security-policy'), new RegExp(`script-src 'self' 'sha256-${hash.replace(/[+/]/g, '\\$&')}';`));
  assert.doesNotMatch(page.headers.get('content-security-policy'), /unsafe-inline/);
  // Styles: our files, plus the one fixed <style> of OverlayScrollbars, by hash.
  assert.match(page.headers.get('content-security-policy'), /style-src 'self' 'sha256-[A-Za-z0-9+/]{43}=';/);
  await assert.rejects(connect(base, null), /401/);
  step('gate: sign-in page public, client and socket closed, no way around');

  // Sign-in, wrong and right.
  r = await http(base, '/api/auth/login', { method: 'POST', body: { user: 'anna', password: 'falsch' } });
  assert.equal(r.status, 401);
  r = await http(base, '/api/auth/login', { method: 'POST', body: { user: 'niemand', password: 'egal-egal' } });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'auth.err.badLogin');
  r = await http(base, '/api/auth/login', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'user=anna&password=Tulpen-Garten-17' });
  assert.equal(r.status, 400);
  const anna = await login(base, 'ANNA', 'Tulpen-Garten-17');
  assert.match(anna.cookie, /^circle_sid=/);
  assert.match(anna.handle, /^[2-9A-Z]{6}$/);
  assert.equal(anna.e2e, null);
  r = await http(base, '/api/auth/me', { cookie: anna.cookie });
  assert.equal(r.json.user, 'anna');
  assert.equal((await http(base, '/js/main.js', { cookie: anna.cookie })).status, 200);
  assert.equal((await http(base, '/login.html', { cookie: anna.cookie, accept: 'text/html' })).status, 302);
  const ws = await connect(base, anna.cookie);
  assert.equal(ws.hello.me.handle, anna.handle);
  assert.ok(ws.hello.members.every(m => !('name' in m && m.handle == null)), 'members by handle');
  ws.close();
  step('sign-in: case-insensitive, no form posts, session opens client and socket, handles only');

  // First password: a session, but nothing behind the gate until it is changed.
  const ben = await login(base, 'ben', first.password);
  assert.equal(ben.mustChange, true);
  assert.equal((await http(base, '/js/main.js', { cookie: ben.cookie })).status, 401);
  await assert.rejects(connect(base, ben.cookie), /401/);
  // The rule: 12 characters, lower case, capital, digit, special character.
  for (const [pw, why] of [['Ab1!', 'auth.err.tooShort'], ['ABCDEFGHIJ1!', 'auth.err.needLower'], ['abcdefghij1!', 'auth.err.needUpper'],
    ['Abcdefghijk!', 'auth.err.needDigit'], ['Abcdefghijk1', 'auth.err.needSpecial']]) {
    r = await http(base, '/api/auth/change', { method: 'POST', cookie: ben.cookie, body: { password: first.password, newPassword: pw } });
    assert.equal(r.json.error, why, pw);
    assert.equal(r.json.params.n, 12);
  }
  r = await http(base, '/api/auth/change', { method: 'POST', cookie: ben.cookie, body: { password: first.password, newPassword: 'ben' } });
  assert.equal(r.json.error, 'auth.err.tooShort');
  r = await http(base, '/api/auth/change', { method: 'POST', cookie: ben.cookie, body: { password: first.password, newPassword: 'Rosen-Garten-23' } });
  assert.equal(r.status, 200);
  assert.equal((await http(base, '/api/auth/me', { cookie: ben.cookie })).status, 401, 'the old session ended');
  assert.equal((await http(base, '/js/main.js', { cookie: r.cookie })).status, 200, 'the new one works');
  step('first password: must be replaced by one that follows the rule; old sessions end');

  // Throttle: from the fifth failure on, locked out.
  for (let i = 0; i < 5; i++) await http(base, '/api/auth/login', { method: 'POST', body: { user: 'anna', password: 'nope' + i } });
  r = await http(base, '/api/auth/login', { method: 'POST', body: { user: 'anna', password: 'Tulpen-Garten-17' } });
  assert.equal(r.status, 429);
  assert.ok(r.json.params.n > 0);
  const { resetAuthState } = await import('../server/auth.js');
  resetAuthState();
  step('guessing is throttled - even the right password waits');

  // Message key: stored once, only with the right password.
  const fakeKey = { v: 2, pub: 'A'.repeat(43) + '=', kem: 'A'.repeat(1579) + '=', salt: 'c2FsdHNhbHRzYWx0c2FsdA==', iv: 'aXZpdml2aXZpdml2', key: 'a2V5', iter: 600000 };
  const annaNow = await login(base, 'anna', 'Tulpen-Garten-17');
  r = await http(base, '/api/auth/key', { method: 'POST', cookie: annaNow.cookie, body: { password: 'falsch', e2e: fakeKey } });
  assert.equal(r.status, 401);
  r = await http(base, '/api/auth/key', { method: 'POST', cookie: annaNow.cookie, body: { password: 'Tulpen-Garten-17', e2e: { ...fakeKey, pub: 'x' } } });
  assert.equal(r.status, 400);
  for (const broken of [{ ...fakeKey, kem: 'A'.repeat(100) }, { ...fakeKey, v: 1 }, { pub: 'B' + 'A'.repeat(86) + '=', salt: fakeKey.salt, iv: fakeKey.iv, key: 'a2V5', iter: 600000 }]) {
    r = await http(base, '/api/auth/key', { method: 'POST', cookie: annaNow.cookie, body: { password: 'Tulpen-Garten-17', e2e: broken } });
    assert.equal(r.status, 400, 'old or broken key format');
  }
  r = await http(base, '/api/auth/key', { method: 'POST', cookie: annaNow.cookie, body: { password: 'Tulpen-Garten-17', e2e: fakeKey } });
  assert.equal(r.json.e2e.pub, fakeKey.pub);
  assert.equal(r.json.e2e.kem, fakeKey.kem);
  r = await http(base, '/api/auth/key', { method: 'POST', cookie: annaNow.cookie, body: { password: 'Tulpen-Garten-17', e2e: { ...fakeKey, pub: 'C'.repeat(43) + '=' } } });
  assert.equal(r.json.e2e.pub, fakeKey.pub, 'the first key stays');
  step('message key: checked shape, right password, first one stays');

  // Deleting your own account needs the password.
  await store.addUser('cleo', 'Nelken-Garten-31', { mustChange: false });
  const cleo = await login(base, 'cleo', 'Nelken-Garten-31');
  r = await http(base, '/api/auth/delete', { method: 'POST', cookie: cleo.cookie, body: { password: 'falsch' } });
  assert.equal(r.status, 401);
  r = await http(base, '/api/auth/delete', { method: 'POST', cookie: cleo.cookie, body: { password: 'Nelken-Garten-31' } });
  assert.equal(r.status, 200);
  assert.equal(store.getUser('cleo'), null);
  assert.equal((await http(base, '/api/auth/me', { cookie: cleo.cookie })).status, 401);
  step('delete: with the password only, every session ends');

  // There is no way to sign up from the outside.
  for (const route of ['/api/auth/redeem', '/api/auth/register', '/api/auth/signup']) {
    r = await http(base, route, { method: 'POST', body: { user: 'eve', password: 'Lilien-Garten-42' } });
    assert.equal(r.status, 404, route);
  }
  assert.equal(store.getUser('eve'), null);
  step('no sign-up: accounts come from the server only');
} finally {
  await srv.close();
}
console.log('auth: all good');
process.exit(0);
