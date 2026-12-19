// Den Euro-Office-DocumentServer unter <BASE>/ds durchreichen — fuer
// Installationen OHNE Reverse Proxy (DS_DURCHREICHEN=1, siehe config.js).
//
// Warum: Ohne das liegt der Editor auf einer ANDEREN Herkunft als Relay
// (lokal: Port 5000 neben 5001). Das hat zwei Folgen:
//   - edit.js kann die Editor-Einstellungen (Theme, Speichern erzwingen) nicht
//     setzen — sie liegen im Speicher der fremden Herkunft;
//   - Chromes Geraete-Emulation (DevTools, Telefonansicht) teilt einen iframe
//     fremder Herkunft noch einmal durch den Pixelfaktor: bei DPR 2 sitzt
//     Euro-Office winzig oben links. Auf echten Geraeten nicht, beim Pruefen
//     aber staendig.
// Auf black macht dasselbe nginx (deploy/nginx-relay.conf.example, location
// /ds/); dieses Modul bildet genau das nach:
//   - Praefix abschneiden, intern serviert der DS an der Wurzel,
//   - X-Forwarded-Host MIT Pfad (Host + "/ds") — daraus baut der DS seine
//     eigenen absoluten Adressen (api.js, Editor-Dateien, Cache-Links),
//   - WebSockets durchlassen (die Bearbeitungssitzung laeuft darueber).
//
// Keine eigene Anmeldepruefung — wie bei nginx: der DS schuetzt sich selbst
// (JWT-signierte Config, signierte Cache-Links). Relays Cookies gehen NICHT
// mit, der DS braucht sie nicht.
//
// Einhaengen in app.js VOR helmet: Relays Sicherheitsrichtlinie gilt fuer
// Relays Seiten; der Editor bringt seine eigenen Kopfzeilen mit, und Relays
// CSP wuerde ihn abwuergen (er setzt Inline-Skripte und -Handler).
const http = require("http");
const net = require("net");
const { DS_DURCHREICHEN, DS_PREFIX, DS_INTERNAL } = require("./config");

const AN = DS_DURCHREICHEN && !!DS_INTERNAL && !!DS_PREFIX;
let ziel = null;
if (AN) ziel = new URL(DS_INTERNAL);

// Kopfzeilen, die nur fuer EINE Teilstrecke gelten (RFC 9110 7.6.1)
const STRECKE = new Set([
  "connection", "keep-alive", "proxy-connection", "transfer-encoding",
  "upgrade", "te", "trailer", "proxy-authorization", "proxy-authenticate",
]);

function istDsPfad(pfad) {
  return AN && (pfad === DS_PREFIX || pfad.startsWith(DS_PREFIX + "/"));
}

// /ds/web-apps/... -> /web-apps/...
function pfadBeimDs(url) {
  return url.slice(DS_PREFIX.length) || "/";
}

function kopfzeilen(req, upgrade, protokoll) {
  const h = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const l = k.toLowerCase();
    if (l === "cookie") continue;
    if (STRECKE.has(l) && !(upgrade && (l === "connection" || l === "upgrade"))) continue;
    h[l] = v;
  }
  const host = req.headers.host || "";
  h["x-forwarded-host"] = host + DS_PREFIX;
  h["x-forwarded-proto"] = protokoll;
  const vorher = req.headers["x-forwarded-for"];
  const ip = (req.socket && req.socket.remoteAddress) || "";
  h["x-forwarded-for"] = vorher ? `${vorher}, ${ip}` : ip;
  return h;
}

// Express-Middleware fuer gewoehnliche Anfragen
function httpDurchreichen(req, res, next) {
  if (!istDsPfad(req.path)) return next();
  // /ds ohne Schraegstrich: relative Pfade des DS zeigten sonst eine Ebene zu hoch
  if (req.path === DS_PREFIX) return res.redirect(DS_PREFIX + "/");

  const hin = http.request({
    host: ziel.hostname,
    port: ziel.port || 80,
    method: req.method,
    path: pfadBeimDs(req.originalUrl),
    headers: kopfzeilen(req, false, req.protocol),
  }, (antwort) => {
    const h = {};
    for (const [k, v] of Object.entries(antwort.headers)) {
      if (!STRECKE.has(k.toLowerCase())) h[k] = v;
    }
    res.writeHead(antwort.statusCode, h);
    antwort.pipe(res);
  });
  hin.on("error", (e) => {
    console.error("DocumentServer nicht erreichbar:", e.message);
    if (!res.headersSent) res.status(502).type("text/plain").send("Der DocumentServer ist gerade nicht erreichbar.");
    else res.destroy();
  });
  req.pipe(hin);
}

// WebSocket-Upgrade (server.on("upgrade") in app.js). Rueckgabe false = nicht
// unser Pfad, ein anderer Abnehmer (circle) ist dran.
function upgrade(req, socket, head) {
  if (!istDsPfad((req.url || "").split("?")[0])) return false;
  const verschluesselt = !!(req.socket && req.socket.encrypted);
  const hin = net.connect(ziel.port || 80, ziel.hostname, () => {
    const h = kopfzeilen(req, true, verschluesselt ? "https" : "http");
    let kopf = `${req.method} ${pfadBeimDs(req.url)} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(h))
      for (const w of [].concat(v)) kopf += `${k}: ${w}\r\n`;
    hin.write(kopf + "\r\n");
    if (head && head.length) hin.write(head);
    socket.pipe(hin);
    hin.pipe(socket);
  });
  const zu = () => { socket.destroy(); hin.destroy(); };
  hin.on("error", zu);
  socket.on("error", zu);
  hin.on("close", zu);
  socket.on("close", zu);
  return true;
}

module.exports = { AN, istDsPfad, httpDurchreichen, upgrade };
