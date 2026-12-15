// The account tool (server/users.js) - the only way accounts are made,
// changed and deleted. Run as its own process next to a running server, the
// way `docker exec circle users ...` does it, and the server must notice.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer, http, login, connect, step } from './helpers.js';
import { passwordProblem } from '../shared/password.js';

console.log('users');
const srv = await startServer();
const { base } = srv;
const { startTimers } = await import('../server/hub.js');
startTimers();

const TOOL = fileURLToPath(new URL('../server/users.js', import.meta.url));
/** One call of the tool, as a separate process on the same data. */
function users(...args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CIRCLE_LANG: 'en', CIRCLE_CMD: 'users' }
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
const firstPassword = (out) => /First password: (\S+)/.exec(out)?.[1];
const STRONG = 'Tulpen-Garten-17';

// Create: a first password that follows the rule, shown once.
let r = users('add', 'anna');
assert.equal(r.code, 0, r.out);
const annaFirst = firstPassword(r.out);
assert.ok(annaFirst && !passwordProblem(annaFirst), annaFirst);
assert.equal(users('add', 'Anna').code, 1, 'the name is taken, whatever the case');
assert.equal(users('add', 'x!').code, 1, 'not a valid name');
r = users('add', 'ben', 'zu-kurz');
assert.equal(r.code, 1);
assert.match(r.out, /at least 12/);
assert.equal(users('add', 'ben', STRONG).code, 0);
r = users('list');
assert.match(r.out, /2 accounts/);
assert.match(r.out, /anna .*first password/);
step('add: generated or given password, both by the rule; names unique');

// Ben signs in (and picks his own password) and stays connected.
const first = await login(base, 'ben', STRONG);
const changed = await http(base, '/api/auth/change', { method: 'POST', cookie: first.cookie, body: { password: STRONG, newPassword: 'Rosen-Garten-23' } });
assert.equal(changed.status, 200);
const ben = await connect(base, changed.cookie);
const annaHandle = ben.hello.members.find(m => m.handle !== ben.hello.me.handle).handle;

// Display name: free text, several words without quotes; the running server
// passes it on to everyone.
r = users('name', 'anna', 'Anna', 'Schmidt');
assert.equal(r.code, 0, r.out);
const renamed = await ben.next('members', m => m.members.some(x => x.handle === annaHandle && x.name === 'Anna Schmidt'), 6000);
assert.ok(renamed);
assert.match(users('list').out, /"Anna Schmidt"/);
assert.equal(users('name', 'anna').code, 0);
await ben.next('members', m => m.members.some(x => x.handle === annaHandle && x.name === 'anna'), 6000);
assert.equal(users('name', 'niemand', 'X').code, 1);
step('name: what the others see, picked up by the running server');

// E-mail: set, refused when it is none, removed.
assert.equal(users('mail', 'anna', 'anna@example.org').code, 0);
assert.match(users('list').out, /anna@example\.org/);
assert.equal(users('mail', 'anna', 'keine-adresse').code, 1);
assert.equal(users('mail', 'anna').code, 0);
assert.doesNotMatch(users('list').out, /anna@example\.org/);
step('mail: set, checked, removed');

// Delete: the others see the account go.
r = users('del', 'anna');
assert.equal(r.code, 0, r.out);
await ben.next('members', m => !m.members.some(x => x.handle === annaHandle), 6000);
assert.equal((await http(base, '/api/auth/login', { method: 'POST', body: { user: 'anna', password: annaFirst } })).status, 401);
assert.equal(users('del', 'anna').code, 1);
step('del: gone for the running server too');

// New first password: Ben's open session ends, the old password no longer works.
const closed = new Promise(ok => ben.ws.once('close', (code) => ok(code)));
r = users('passwd', 'ben');
assert.equal(r.code, 0, r.out);
const benFirst = firstPassword(r.out);
assert.ok(benFirst && !passwordProblem(benFirst));
assert.equal(await closed, 4001);
assert.equal((await http(base, '/api/auth/login', { method: 'POST', body: { user: 'ben', password: 'Rosen-Garten-23' } })).status, 401);
assert.equal((await login(base, 'ben', benFirst)).mustChange, true);
assert.equal(users('passwd', 'ben', 'schwach').code, 1);
step('passwd: new first password, open sessions end at once');

// Name of the instance: "circle" until one is set, then in the title, on the
// sign-in page and in the manifest - at once, without a restart. Markup in
// it does not survive; no name takes it back.
const page = async () => (await http(base, '/login.html')).text;
const manifest = async () => (await http(base, '/manifest.webmanifest')).json;
let html = await page();
assert.match(html, /<title>circle<\/title>/);
assert.doesNotMatch(html, /__INSTANCE__/);
assert.equal((await manifest()).name, 'circle');
r = users('instance', 'Familie', '<b>"Müller\'s"</b>\u0007');
assert.equal(r.code, 0, r.out);
assert.match(r.out, /now called "Familie <b>"Müller's"<\/b>"/);
const shown = 'Familie &#60;b&#62;&#34;Müller&#39;s&#34;&#60;/b&#62;';
html = await page();
assert.ok(html.includes(`<title>${shown}</title>`), 'title');
assert.ok(html.includes(`<span>${shown}</span>`), 'sign-in page');
assert.ok(html.includes(`<meta name="application-name" content="${shown}">`), 'application-name');
assert.doesNotMatch(html, /<b>|__INSTANCE__/);
assert.equal((await manifest()).short_name, 'Familie <b>"Müller\'s"</b>');
assert.match(users('list').out, /^Instance: "Familie <b>"Müller's"<\/b>"/m);
assert.equal(users('instance', 'x'.repeat(60)).code, 0);
assert.equal((await manifest()).name, 'x'.repeat(40));
r = users('instance');
assert.equal(r.code, 0, r.out);
assert.match(r.out, /"circle" again/);
assert.match(await page(), /<title>circle<\/title>/);
assert.doesNotMatch(users('list').out, /Instance:/);
step('instance: its name in title, sign-in page and manifest, at once');

// Help and mistakes.
r = users('help');
assert.equal(r.code, 0);
assert.match(r.out, /^ {2}users add <account>/m);
assert.match(r.out, /^ {2}users instance \[name\]/m);
assert.doesNotMatch(r.out, /admin page/);
assert.equal(users('nonsense').code, 1);
assert.equal(users('add').code, 1);
step('help names the command as it is typed; unknown commands fail');

await srv.close();
console.log('users: all good');
process.exit(0);
