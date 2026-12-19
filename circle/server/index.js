// The server: static files over HTTP, the WebSocket the messages run over
// (server/hub.js), and starting it all up.
//
// circle runs behind Relay only (backend/circle.js there): Relay signs people
// in and passes every request on with the account (server/auth.js). Besides
// that, a second, internal port (CIRCLE_INTERNAL_PORT, 8091) takes Relay's
// nudges: "the directory changed" and "here is a rewrapped key".
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { handleAuth, gate, checkUpgrade, readJson } from './auth.js';
import { handlePushApi, prune as prunePush } from './push.js';
import { attach, startTimers, boot, VERSION } from './hub.js';
import { flush } from './chats.js';
import { userFile, dataDir, cleanKey, rewrapKey } from './userstore.js';
import { startDirectory, refresh, instanceName } from './directory.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 8090;
const INTERNAL_PORT = Number(process.env.CIRCLE_INTERNAL_PORT) || 8091;

// Libraries the browser loads as they are, straight from node_modules: only
// these packages, only their top-level .js files. The import map in the HTML
// points '@noble/...' here.
const VENDOR = new Map(['post-quantum', 'hashes'].map(p => [p, path.join(ROOT, 'node_modules', '@noble', p)]));
const VENDOR_RE = /^\/vendor\/@noble\/([a-z-]+)\/([A-Za-z0-9_-]+\.js)$/;
const OS_DIR = path.join(ROOT, 'node_modules', 'overlayscrollbars');
const VENDOR_FILES = new Map([
  // The look: Bootstrap, its stylesheet only - no Bootstrap scripts.
  ['/vendor/bootstrap/bootstrap.min.css', path.join(ROOT, 'node_modules', 'bootstrap', 'dist', 'css', 'bootstrap.min.css')],
  // Scrollbars that look the same everywhere and lie over the content.
  ['/vendor/overlayscrollbars/overlayscrollbars.mjs', path.join(OS_DIR, 'overlayscrollbars.mjs')],
  ['/vendor/overlayscrollbars/overlayscrollbars.min.css', path.join(OS_DIR, 'styles', 'overlayscrollbars.min.css')],
  // The typeface, Manrope (OFL), served from here: no font service, and the
  // CSP stays at 'self'. Latin covers German and English, latin-ext the rest
  // of Europe; style.css declares both with their unicode ranges.
  ...['latin', 'latin-ext'].map(sub => [`/vendor/manrope/manrope-${sub}-wght-normal.woff2`,
    path.join(ROOT, 'node_modules', '@fontsource-variable', 'manrope', 'files', `manrope-${sub}-wght-normal.woff2`)])
]);

/**
 * OverlayScrollbars measures the browser's own scrollbars once, with a small
 * <style> element it writes itself. Its text is fixed in the library: the CSP
 * allows exactly that text, by hash, worked out from the file that is served.
 * If an update changes how the library does this, the server says so at start.
 */
function overlayStyleHash() {
  const src = fs.readFileSync(VENDOR_FILES.get('/vendor/overlayscrollbars/overlayscrollbars.mjs'), 'utf8');
  const P = /const P = "([a-z-]+)";/.exec(src)?.[1];
  const U = /const U = `\$\{P\}([a-z-]+)`;/.exec(src)?.[1];
  const css = /const t = `(\.\$\{P\}\{scroll-behavior[^`]*)`;/.exec(src)?.[1];
  if (!P || !U || !css) throw new Error('overlayscrollbars: environment style not found - check overlayStyleHash() in server/index.js');
  const text = css.replaceAll('${P}', P).replaceAll('${U}', P + U);
  return `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`;
}

// The import maps are the only inline scripts. The CSP allows exactly these,
// by hash - computed from the pages as they are on disk.
const IMPORT_MAP_RE = /<script type="importmap">([\s\S]*?)<\/script>/g;
function importMapHashes() {
  const hashes = new Set();
  for (const page of ['index.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'client', page), 'utf8');
    for (const m of html.matchAll(IMPORT_MAP_RE)) hashes.add(`'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  }
  return [...hashes].join(' ');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2'
};

// Bare imports ('@noble/post-quantum/ml-kem.js') work in the pages through
// the import map - but a service worker has no import map. So every module
// is delivered with them turned into relative paths to /vendor/@noble/: the
// same files, found from the pages and from the worker alike. On disk the
// sources keep the bare names - Node (the tests) resolves them itself.
const BARE_RE = /((?:\bfrom|\bimport)\s*\(?\s*)(['"])@noble\//g;
function withBareImports(data, ext, rel) {
  if (ext !== '.js' && ext !== '.mjs') return data;
  const text = typeof data === 'string' ? data : data.toString('utf8');
  if (!text.includes('@noble/')) return data;
  const up = path.posix.relative(path.posix.dirname(rel), '/vendor/@noble') || '.';
  return text.replace(BARE_RE, (_, pre, q) => `${pre}${q}${up}/`);
}

// The pages carry __INSTANCE__ where the name of this instance goes (window
// title, home screen) - Relay's instance name, from the directory. Read on
// every delivery, so a change counts at once.
const INSTANCE_MARK = /__INSTANCE__/g;
function withInstanceName(data, ext) {
  if (ext !== '.html' && ext !== '.webmanifest') return data;
  const name = instanceName();
  const safe = ext === '.html'
    ? name.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
    : JSON.stringify(name).slice(1, -1);
  return data.toString('utf8').replace(INSTANCE_MARK, () => safe);
}

// The page talks to its own server and nothing else; no foreign scripts. A
// messenger is where an injected script would hurt the most. Frames: only
// Relay's own pages may show circle (its chat window) - same origin, so
// 'self'. Relay's links to circle are same-origin too, hence no referrer.
const SECURITY = {
  'content-security-policy': `default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' ${overlayStyleHash()}; script-src 'self' ${importMapHashes()}; worker-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'`,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer'
};

export function createServer() {
  const server = http.createServer((req, res) => {
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
    const url = new URL(req.url, 'http://x');
    // Decode first, then normalize - and in this order: an encoded slash (%2f)
    // survives the URL parser and would otherwise only become a separator after
    // all checks, e.g. with /css/..%2f..%2f.
    let rel;
    try { rel = path.posix.normalize(decodeURIComponent(url.pathname)); } catch { rel = ''; }
    if (!rel.startsWith('/') || rel.includes('\0')) { res.writeHead(400).end('bad path'); return; }
    if (rel === '/') rel = '/index.html';
    // Access control before anything else: first its own endpoints, then the gate.
    if (handleAuth(req, res, rel)) return;
    if (!gate(req, res, rel)) return;
    if (handlePushApi(req, res, rel)) return;
    // /shared/* comes from the shared directory, /vendor/* from node_modules,
    // everything else from /client
    let base, file;
    const vendor = VENDOR_RE.exec(rel);
    if (VENDOR_FILES.has(rel)) {
      file = VENDOR_FILES.get(rel);
      base = path.dirname(file);
    } else if (vendor) {
      base = VENDOR.get(vendor[1]);
      if (!base) { res.writeHead(404).end('404'); return; }
      file = path.join(base, vendor[2]);
    } else {
      if (rel.startsWith('/vendor/')) { res.writeHead(404).end('404'); return; }
      base = rel.startsWith('/shared/') ? ROOT : path.join(ROOT, 'client');
      file = path.normalize(path.join(base, rel));
    }
    if (!file.startsWith(base + path.sep)) { res.writeHead(403).end('forbidden'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain' }).end('404'); return; }
      const ext = path.extname(file);
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(withBareImports(withInstanceName(data, ext), ext, rel));
    });
  });

  // The largest legitimate message is a long text to a full group: the
  // ciphertext plus, per member, an ML-KEM ciphertext and a wrapped key -
  // about 61 kB (test/e2e.js measures it); a profile picture is at most
  // 64 kB, about 87 kB as a data: URL. The library default of 100 MB
  // would let anyone tie up memory.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const session = checkUpgrade(req);
    if (!session) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, session));
  });
  attach(wss);
  server.wss = wss;
  return server;
}

/**
 * The internal port - for Relay only (same Docker network, same secret):
 *   POST /internal/directory  the accounts changed: fetch the list anew
 *   POST /internal/key        {user, e2e} - the account's key, rewrapped in
 *                             the browser for the new password after a
 *                             password change in Relay. Only the SAME key
 *                             is taken (userstore.js rewrapKey).
 */
export function createInternalServer() {
  const SECRET = Buffer.from(process.env.CIRCLE_SECRET || '');
  const ok = (req) => {
    const got = Buffer.from(String(req.headers['x-circle-secret'] || ''));
    return SECRET.length > 0 && got.length === SECRET.length && crypto.timingSafeEqual(got, SECRET);
  };
  return http.createServer(async (req, res) => {
    const answer = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (!ok(req)) return answer(403, { ok: false });
    if (req.method === 'POST' && req.url === '/internal/directory') {
      return answer(200, { ok: await refresh() });
    }
    if (req.method === 'POST' && req.url === '/internal/key') {
      let data;
      try { data = await readJson(req); } catch { return answer(400, { ok: false }); }
      const taken = rewrapKey(String(data.user || ''), cleanKey(data.e2e));
      if (taken) console.log(`Message key rewrapped after a password change: ${data.user}`);
      return answer(taken ? 200 : 409, { ok: taken });
    }
    answer(404, { ok: false });
  });
}

// Started directly (not imported by a test): listen and keep house.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Without write access nothing can be saved - better to say so loudly now
  // than to fail at the first account. Typical: ./data created by Docker as root.
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.accessSync(dataDir(), fs.constants.W_OK);
  } catch {
    console.error(`circle cannot write to ${dataDir()} (running as uid ${process.getuid?.()}).`);
    console.error('Behind Relay the backend prepares STATE_DIR/circle for uid 1000 - is CIRCLE_SECRET set there too?');
    process.exit(1);
  }
  if (!process.env.CIRCLE_SECRET) {
    console.error('CIRCLE_SECRET is not set - circle only runs behind Relay, with the secret both share.');
    process.exit(1);
  }
  const server = createServer();
  startTimers();
  createInternalServer().listen(INTERNAL_PORT);
  server.listen(PORT, async () => {
    console.log(`circle ${VERSION} running on :${PORT} (internal :${INTERNAL_PORT}), accounts from Relay`);
    await startDirectory();
    try {
      const { accounts, expired } = boot();
      prunePush();
      console.log(`Accounts from Relay: ${accounts} (own data: ${userFile()})`);
      if (expired) console.log(`Chats: ${expired} expired message(s) deleted`);
    } catch (e) {
      console.error('Start-up check failed -', e.message);
    }
  });
  // Read markers are written with a short delay - not lost on a clean stop.
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => { try { flush(); } finally { process.exit(0); } });
  }
}
