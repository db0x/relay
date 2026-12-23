// For the tests: a real server on a random port with its own data
// directory, a stand-in for Relay (directory and password check, as
// backend/internal.js answers them), and clients that talk over HTTP and the
// WebSocket - with the headers Relay would set.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http_ from 'node:http';
import WebSocket from 'ws';

export const step = (s) => console.log('  ✓ ' + s);
export const SECRET = 'test-secret-shared-with-relay';

/**
 * Relay as circle sees it: accounts with handle, display name, e-mail,
 * avatar version, locked, keyEpoch - and their passwords for /circle/verify.
 */
async function fakeRelay() {
  const users = new Map();
  // Files as backend/chatfiles.js keeps them: id -> uploader, "user/id" for every copy.
  const uploads = new Map(), copies = new Set();
  const state = { down: false };
  let handles = 0;
  const server = http_.createServer((req, res) => {
    const answer = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers['x-circle-secret'] !== SECRET) return answer(403, {});
    if (req.method === 'GET' && req.url === '/circle/directory') {
      return answer(200, {
        instance: 'Testkreis',
        users: [...users.entries()].map(([name, u]) => ({
          name, handle: u.handle, display: u.display, email: u.email, locked: u.locked, hidden: u.hidden, keyEpoch: u.keyEpoch, avatar: u.avatar
        }))
      });
    }
    if (req.method === 'POST' && req.url === '/circle/verify') {
      let raw = '';
      req.on('data', d => raw += d);
      req.on('end', () => {
        const { name, password } = JSON.parse(raw || '{}');
        const u = users.get(name);
        answer(200, { ok: !!u && !u.locked && u.password === password });
      });
      return;
    }
    if (req.method === 'POST' && req.url.startsWith('/circle/files/')) {
      let raw = '';
      req.on('data', d => raw += d);
      req.on('end', () => {
        const b = JSON.parse(raw);
        if (state.down) return answer(500, {});
        if (req.url.endsWith('/deliver')) {
          if (uploads.get(b.id) !== b.from) return answer(200, { ok: false });
          uploads.delete(b.id);
          for (const u of b.to) copies.add(`${u}/${b.id}`);
        } else {
          for (const { id, user } of b.items) for (const c of [...copies]) if (c.endsWith('/' + id) && (!user || c === `${user}/${id}`)) copies.delete(c);
        }
        answer(200, { ok: true });
      });
      return;
    }
    answer(404, {});
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  return {
    uploads, copies, state,
    url: `http://127.0.0.1:${server.address().port}`,
    server, users,
    /** An account in Relay - and circle told about it. */
    async add(name, password, more = {}) {
      // Handles as Relay draws them: six characters from its alphabet.
      const n = ++handles;
      const handle = ('HZZZZZ' + 'ABCDEFGHJK'[Math.floor(n / 10) % 10] + 'ABCDEFGHJK'[n % 10]).slice(-6);
      users.set(name, { handle, display: name[0].toUpperCase() + name.slice(1), email: '', locked: false, keyEpoch: 0, avatar: null, password, ...more });
      await this.nudge();
      return users.get(name);
    },
    async set(name, change) { Object.assign(users.get(name), change); await this.nudge(); },
    async remove(name) { users.delete(name); await this.nudge(); },
    /** What Relay does after a change: circle fetches the list anew. */
    async nudge() { await (await import('../server/directory.js')).refresh(); }
  };
}

/** Starts a server; the data lives in a fresh temp directory. */
export async function startServer() {
  // The server talks about every sign-in; in a test that is noise.
  // CIRCLE_VERBOSE=1 lets it through.
  if (!process.env.CIRCLE_VERBOSE) {
    const quiet = (orig) => (...args) => { if (/^(  ✓|\w+: all good|\w+$)/.test(String(args[0]))) orig(...args); };
    console.log = quiet(console.log);
    console.warn = quiet(console.warn);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'circle-test-'));
  process.env.CIRCLE_USERS_FILE = path.join(dir, 'users.json');
  process.env.CIRCLE_SECRET = SECRET;
  const relay = await fakeRelay();
  process.env.CIRCLE_RELAY_URL = relay.url;
  const { createServer, createInternalServer } = await import('../server/index.js');
  await (await import('../server/directory.js')).refresh();
  const server = createServer();
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const internal = createInternalServer();
  await new Promise(ok => internal.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, dir, relay,
    internal: `http://127.0.0.1:${internal.address().port}`,
    async close() {
      for (const ws of server.wss.clients) ws.terminate();
      await new Promise(ok => { server.closeAllConnections?.(); server.close(ok); });
      await new Promise(ok => internal.close(ok));
      await new Promise(ok => relay.server.close(ok));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/**
 * Who a request comes from. In real life Relay sets these headers after its
 * own sign-in; the tests set them themselves. `who` is what `login()` gave -
 * or { name, secret } for a forged one.
 */
function asHeaders(who) {
  if (!who) return {};
  const name = typeof who === 'string' ? who : who.name;
  const secret = typeof who === 'string' ? SECRET : who.secret;
  return { 'x-circle-user': name, 'x-circle-secret': secret };
}

/** A request; returns status, headers, cookie and the body (JSON if it is). */
export async function http(base, route, { method = 'GET', body, who, type = 'application/json', accept, redirect = 'manual' } = {}) {
  const headers = asHeaders(who);
  if (body !== undefined) headers['content-type'] = type;
  if (accept) headers.accept = accept;
  const res = await fetch(base + route, {
    method, headers, redirect,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, json, text };
}

/** "Signed in to Relay": from now on requests carry the account. */
export async function login(base, user) {
  const r = await http(base, '/api/auth/me', { who: user });
  if (r.status !== 200) throw new Error(`login ${user}: ${r.status} ${r.text}`);
  return { who: user, ...r.json };
}

/**
 * A WebSocket client that remembers everything it got. `next(type, pred)`
 * waits for the next message of that type (or finds one already waiting).
 */
export async function connect(base, who) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/', { headers: asHeaders(who) });
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const i = waiters.findIndex(w => w.type === msg.t && w.pred(msg));
    if (i >= 0) waiters.splice(i, 1)[0].ok(msg);
    else inbox.push(msg);
  });
  await new Promise((ok, fail) => { ws.once('open', ok); ws.once('error', fail); ws.once('unexpected-response', (_req, res) => fail(new Error('HTTP ' + res.statusCode))); });
  const client = {
    ws,
    send: (msg) => ws.send(JSON.stringify(msg)),
    next(type, pred = () => true, ms = 4000) {
      const i = inbox.findIndex(m => m.t === type && pred(m));
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((ok, fail) => {
        const w = { type, pred, ok: (m) => { clearTimeout(timer); ok(m); } };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(w), 1);
          fail(new Error(`timeout waiting for ${type} (inbox: ${inbox.map(m => m.t).join(', ')})`));
        }, ms);
        waiters.push(w);
      });
    },
    /** Nothing of this type arrives within `ms`. */
    async none(type, pred = () => true, ms = 300) {
      await new Promise(ok => setTimeout(ok, ms));
      return !inbox.some(m => m.t === type && pred(m));
    },
    drain() { inbox.length = 0; },
    peek() { return inbox; },
    close() { ws.close(); }
  };
  client.hello = await client.next('hello');
  return client;
}
