// For the tests: a real server on a random port with its own data
// directory, and clients that sign in and talk over the WebSocket.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

export const step = (s) => console.log('  ✓ ' + s);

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
  const { createServer } = await import('../server/index.js');
  const server = createServer();
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, dir,
    async close() {
      for (const ws of server.wss.clients) ws.terminate();
      await new Promise(ok => { server.closeAllConnections?.(); server.close(ok); });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** A request; returns status, headers, cookie and the body (JSON if it is). */
export async function http(base, route, { method = 'GET', body, cookie, type = 'application/json', accept, redirect = 'manual' } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = type;
  if (cookie) headers.cookie = cookie;
  if (accept) headers.accept = accept;
  const res = await fetch(base + route, {
    method, headers, redirect,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  const set = res.headers.get('set-cookie');
  return { status: res.status, headers: res.headers, json, text, cookie: set ? set.split(';')[0] : null };
}

export async function login(base, user, password) {
  const r = await http(base, '/api/auth/login', { method: 'POST', body: { user, password } });
  if (r.status !== 200) throw new Error(`login ${user}: ${r.status} ${r.text}`);
  return { cookie: r.cookie, ...r.json };
}

/**
 * A WebSocket client that remembers everything it got. `next(type, pred)`
 * waits for the next message of that type (or finds one already waiting).
 */
export async function connect(base, cookie) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/', { headers: cookie ? { cookie } : {} });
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
