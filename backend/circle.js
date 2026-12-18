// circle — der Messenger hinter /circle/.
//
// circle laeuft als eigener Container ohne eigenen Zugang nach aussen. Jeder
// Browser-Verkehr dorthin geht durch Relay: dieses Modul reicht HTTP und
// WebSocket an circle durch und sagt ihm dabei, WER fragt (X-Circle-User).
// circle selbst kennt weder Anmeldung noch Sitzungen — Relays Anmeldung samt
// zweiter Stufe, Heimnetz-Zone und Sperre schuetzt ihn mit.
//
// Warum ein Proxy statt Single-Sign-On mit Tokens:
//   * EINE Anmeldung, EIN Abmelden. Logout, Sperren, Loeschen beenden hier
//     auch die offenen WebSockets (trenneSitzung/trenneNutzer) — es gibt
//     keine zweite Sitzung, die man vergessen koennte.
//   * Dieselbe Herkunft: das Chat-Fenster ist ein iframe auf /circle/, und
//     Relays Seiten koennen circles Schluesselmodul laden (Passwortwechsel).
//
// Was durchgeht und was nicht:
//   * Keine Cookies an circle — Relays Sitzungs-Cookie geht ihn nichts an.
//   * Kein X-Circle-* vom Browser — sonst koennte sich jeder als jemand
//     anderes ausgeben. Die Kopfzeilen setzt NUR dieses Modul.
//   * Kein Set-Cookie von circle zurueck.
//   * WebSockets nur von unserer eigenen Herkunft (Origin-Pruefung), gegen
//     "Cross-Site WebSocket Hijacking".
const http = require("http");
const net = require("net");

const { BASE, CIRCLE_SECRET, CIRCLE_URL, CIRCLE_INTERNAL_URL } = require("./config");

const PREFIX = `${BASE}/circle`;
const AN = !!CIRCLE_SECRET;

let ziel = null;
try { ziel = new URL(CIRCLE_URL); } catch (e) { /* bleibt aus */ }

// Kopfzeilen, die nur fuer EINE Verbindungsstrecke gelten (RFC 9110 7.6.1)
const STRECKE = new Set([
  "connection", "keep-alive", "proxy-connection", "transfer-encoding",
  "upgrade", "te", "trailer", "proxy-authorization", "proxy-authenticate",
]);

// app.js reicht hier herein, was Express sonst selbst erledigt: die App (fuer
// req.ip/req.get beim WebSocket), die Sitzungs-Middleware und die Pruefung
// "voll angemeldet" aus routes/auth.js.
let app = null, sitzung = null, angemeldet = null;
function einrichten(opt) {
  ({ app, sitzung, angemeldet } = opt);
  if (!AN) console.log("circle: CIRCLE_SECRET fehlt — Messenger aus.");
}

function istCirclePfad(pfad) {
  return pfad === PREFIX || pfad.startsWith(`${PREFIX}/`);
}

// Was auch OHNE Sitzung durchgeht — und zwar ohne Nutzer, nur mit dem
// Geheimnis. Grund: circles Service Worker ist ein Modul, und Browser laden
// Modul-Service-Worker samt ihren Importen OHNE Cookies (credentials "omit",
// so will es die Spezifikation). Ebenso holen sie Manifest-Icons. Das hier ist
// ausschliesslich Code und Bilder, die jeder ohnehin im Quelltext sieht —
// nichts, was zu einem Konto gehoert. circle prueft dieselbe Liste
// (circle/server/auth.js isPublic).
const OEFFENTLICH = /^\/(?:sw\.js|js\/e2e\.js|shared\/i18n\.js|manifest\.webmanifest|favicon\.ico|(?:vendor\/@noble|img|i18n)\/[A-Za-z0-9._\/-]+)$/;
function oeffentlich(pfadBeiCircle) {
  const p = pfadBeiCircle.split("?")[0];
  return OEFFENTLICH.test(p) && !p.includes("..");
}

// Kopfzeilen fuer die Strecke Relay -> circle
function kopfzeilenNachCircle(req, row, upgrade) {
  const h = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const l = k.toLowerCase();
    if (l === "cookie" || l === "host" || l.startsWith("x-circle-")) continue;
    // Beim Upgrade MUESSEN Connection/Upgrade mit, sonst gibt es keinen Handschlag
    if (STRECKE.has(l) && !(upgrade && (l === "connection" || l === "upgrade"))) continue;
    h[l] = v;
  }
  h.host = ziel.host;
  if (row) h["x-circle-user"] = row.username;
  h["x-circle-secret"] = CIRCLE_SECRET;
  h["x-forwarded-for"] = req.ip || req.socket.remoteAddress || "";
  h["x-forwarded-proto"] = req.secure ? "https" : "http";
  return h;
}

// Pfad bei circle: alles nach /circle, mit Query
function pfadBeiCircle(url) {
  const rest = url.slice(PREFIX.length);
  return rest.startsWith("/") ? rest : "/" + rest;
}

// --- HTTP ---------------------------------------------------------------
function httpDurchreichen(req, res, next) {
  if (!istCirclePfad(req.originalUrl.split("?")[0])) return next();
  if (!AN || !ziel) return res.status(404).type("text/plain").send("Der Messenger ist nicht eingerichtet.");

  const row = angemeldet(req);
  if (!row && !(req.method === "GET" && oeffentlich(pfadBeiCircle(req.originalUrl)))) {
    // Eine Seite fuehrt zur Anmeldung (bzw. dorthin, wo noch etwas aussteht:
    // Passwort setzen, zweite Stufe — das erledigt die Startseite). Alles
    // andere bekommt ein nacktes 401; circle schickt den Nutzer dann selbst.
    if ((req.get("accept") || "").includes("text/html")) {
      return res.redirect(req.session && req.session.user
        ? `${BASE}/`
        : `${BASE}/login?next=` + encodeURIComponent(req.originalUrl));
    }
    return res.status(401).json({ error: "auth.err.noSession" });
  }

  // /circle ohne Schraegstrich: circle arbeitet mit relativen Pfaden, die
  // ohne ihn eine Ebene zu hoch zeigen wuerden.
  if (req.originalUrl.split("?")[0] === PREFIX) {
    const q = req.originalUrl.slice(PREFIX.length);
    return res.redirect(`${PREFIX}/${q}`);
  }

  const hin = http.request({
    host: ziel.hostname,
    port: ziel.port || 80,
    method: req.method,
    path: pfadBeiCircle(req.originalUrl),
    headers: kopfzeilenNachCircle(req, row, false),
  }, (antwort) => {
    const h = {};
    for (const [k, v] of Object.entries(antwort.headers)) {
      const l = k.toLowerCase();
      if (STRECKE.has(l) || l === "set-cookie") continue;
      h[l] = v;
    }
    // Was helmet vorher gesetzt hat, gilt fuer Relay — circle bringt seine
    // eigene, strengere Richtlinie mit, und die soll gelten.
    res.removeHeader("content-security-policy");
    res.writeHead(antwort.statusCode, h);
    antwort.pipe(res);
  });
  hin.on("error", (e) => {
    console.error("circle nicht erreichbar:", e.message);
    if (!res.headersSent) res.status(502).type("text/plain").send("Der Messenger ist gerade nicht erreichbar.");
    else res.destroy();
  });
  req.pipe(hin);
}

// --- WebSocket ----------------------------------------------------------
// Offene WebSockets je Nutzer, mit ihrer Sitzungs-ID — damit Logout, Sperre
// und Loeschen sie sofort schliessen koennen.
const offen = new Map(); // username -> Map(socket -> sid)

function merken(user, sid, socket) {
  if (!offen.has(user)) offen.set(user, new Map());
  offen.get(user).set(socket, sid);
  socket.once("close", () => {
    const m = offen.get(user);
    if (!m) return;
    m.delete(socket);
    if (!m.size) offen.delete(user);
  });
}

function trenneNutzer(user) {
  const m = offen.get(user);
  if (!m) return;
  for (const s of m.keys()) s.destroy();
  offen.delete(user);
}

function trenneSitzung(sid) {
  for (const m of offen.values())
    for (const [s, id] of m) if (id === sid) s.destroy();
}

// Express-Antwort-Attrappe fuer die Sitzungs-Middleware: beim Upgrade gibt es
// keine Antwort, in die ein Cookie geschrieben werden koennte.
const ATTRAPPE = {
  getHeader() {}, setHeader() {}, removeHeader() {}, writeHead() {}, end() {}, on() {},
};

function ablehnen(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function eigeneHerkunft(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // kein Browser (Browser schicken sie beim WS immer)
  let host;
  try { host = new URL(origin).host; } catch (e) { return false; }
  // Hinter nginx steht der oeffentliche Name im Host (proxy_set_header Host)
  // oder in X-Forwarded-Host — beides gilt, sonst nichts.
  return host === req.headers.host || host === req.get("x-forwarded-host");
}

function upgrade(req, socket, head) {
  if (!istCirclePfad((req.url || "").split("?")[0])) return socket.destroy();
  if (!AN || !ziel) return ablehnen(socket, "404 Not Found");

  // Was Express sonst in jeder Anfrage einrichtet: req.ip, req.get, req.secure
  // (mit TRUST_PROXY richtig ausgewertet) — die Zonenpruefung braucht sie.
  Object.setPrototypeOf(req, app.request);
  req.app = app;
  req.originalUrl = req.url;

  sitzung(req, ATTRAPPE, () => {
    const row = angemeldet(req);
    if (!row) return ablehnen(socket, "401 Unauthorized");
    if (!eigeneHerkunft(req)) return ablehnen(socket, "403 Forbidden");

    const hin = net.connect(ziel.port || 80, ziel.hostname, () => {
      const h = kopfzeilenNachCircle(req, row, true);
      let kopf = `${req.method} ${pfadBeiCircle(req.url)} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(h))
        for (const w of [].concat(v)) kopf += `${k}: ${w}\r\n`;
      hin.write(kopf + "\r\n");
      if (head && head.length) hin.write(head);
      socket.pipe(hin);
      hin.pipe(socket);
    });
    merken(row.username, req.sessionID, socket);
    const zu = () => { socket.destroy(); hin.destroy(); };
    hin.on("error", zu);
    socket.on("error", zu);
    hin.on("close", zu);
    socket.on("close", zu);
  });
}

// --- "Verzeichnis neu laden" an circle ------------------------------------
// circle haelt eine Kopie der Nutzerliste (internal.js liefert sie). Aendert
// sich etwas, bekommt er einen Wink und holt sie neu. Gebuendelt: eine
// Massenaktion loest einen Wink aus, nicht zwanzig. Faellt der Wink aus (circle
// startet gerade neu), holt circle beim Start ohnehin frisch und spaetestens
// nach seinem eigenen Takt.
let winkTimer = null;
function verzeichnisGeaendert() {
  if (!AN || winkTimer) return;
  winkTimer = setTimeout(() => {
    winkTimer = null;
    let u;
    try { u = new URL("/internal/directory", CIRCLE_INTERNAL_URL); } catch (e) { return; }
    const r = http.request(u, {
      method: "POST",
      headers: { "x-circle-secret": CIRCLE_SECRET, "content-length": 0 },
      timeout: 3000,
    }, (antwort) => antwort.resume());
    r.on("timeout", () => r.destroy());
    r.on("error", () => { /* circle startet gerade — er holt beim Start selbst */ });
    r.end();
  }, 300);
  winkTimer.unref();
}

// --- Schluessel nach einem Passwortwechsel ----------------------------------
// Der Browser hat circles Schluessel fuer das neue Passwort neu verpackt
// (public/js/account/circle-key.js) und als Feld circle_e2e mitgeschickt.
// Nach dem erfolgreichen Wechsel geht er an circle — der nimmt nur DENSELBEN
// Schluessel (gleiche oeffentliche Haelften) an. Klappt es nicht, ist nichts
// verloren ausser Bequemlichkeit: circle fragt dann nach dem Passwort, und
// der alte Schluessel bleibt unter dem alten Passwort verpackt.
function schluesselNachreichen(user, roh) {
  if (!AN || !roh) return Promise.resolve(false);
  let e2e;
  try { e2e = JSON.parse(String(roh)); } catch (e) { return Promise.resolve(false); }
  let u;
  try { u = new URL("/internal/key", CIRCLE_INTERNAL_URL); } catch (e) { return Promise.resolve(false); }
  const body = JSON.stringify({ user, e2e });
  return new Promise((fertig) => {
    const r = http.request(u, {
      method: "POST",
      headers: { "x-circle-secret": CIRCLE_SECRET, "content-type": "application/json",
        "content-length": Buffer.byteLength(body) },
      timeout: 5000,
    }, (antwort) => {
      antwort.resume();
      if (antwort.statusCode !== 200)
        console.error(`circle: Schluessel von ${user} nicht uebernommen (${antwort.statusCode})`);
      fertig(antwort.statusCode === 200);
    });
    r.on("timeout", () => r.destroy(new Error("timeout")));
    r.on("error", (e) => { console.error("circle: Schluessel nicht nachgereicht:", e.message); fertig(false); });
    r.end(body);
  });
}

module.exports = {
  schluesselNachreichen,
  AN, PREFIX, einrichten, istCirclePfad, httpDurchreichen, upgrade,
  trenneNutzer, trenneSitzung, verzeichnisGeaendert,
};
