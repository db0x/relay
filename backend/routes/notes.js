// Notizen: Markdown-Dateien mit eigenem Editor (grosser modaler Dialog statt
// Euro-Office). Ablage immer als {uuid}-{Titel}.md — die UUID macht den Namen
// eindeutig, der Titel (erste Zeile der Notiz) macht ihn lesbar; die Liste
// zeigt nur den Titel (labelFor in routes/browse.js).
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const sharp = require("sharp");
const { marked } = require("marked");

const shares = require("../shares");
const notemeta = require("../notemeta");
const notifications = require("../notifications");
const users = require("../users");
const avatars = require("../avatars");
const { accessFor } = require("../access");
const { imageType } = require("./images"); // erkennt Bilddateien am Namen
const { secureFilename, securePath, pathFor, dirFor, walkFiles } = require("../storage");
const { labelFromName, formatDay } = require("../format");
const { BASE, DS_INTERNAL, HOST_INTERNAL, PUBLIC_DS, JWT_SECRET, FILE_SECRET, EDITOR_THEME, dsFetchUrl, dsHerkunft } = require("../config");
const { editorTheme } = require("../theme");
const { willMobil, dokumentZoom, relayLogo, bedienZoom } = require("./editor");
const { loginRequired } = require("./auth");

marked.setOptions({ gfm: true, breaks: true });

const router = express.Router();
// Ordnername auf der Platte — bewusst fest deutsch (Bestand, Freigaben und
// Links haengen daran). Angezeigt wird er uebersetzt: routes/browse.js
// (ordnerLabel) zeigt "Notizen" auf oberster Ebene als t("note.folder").
const NOTES_DIR = "Notizen";

// Titel der Notiz = erste Zeile ohne fuehrende "#".
//
// ZWEI Formen, absichtlich getrennt:
//   displayTitle() liefert ihn so, wie der Nutzer ihn geschrieben hat —
//     mit Emojis, Umlauten, ss, kyrillisch. Der landet in note_meta.title
//     und wird ueberall angezeigt.
//   titleOf() macht daraus den DATEINAMEN-Teil ueber secureFilename — die
//     Stelle, die Pfad-Tricks abwehrt; an den Dateinamen haengen Freigaben
//     und Metadaten. Buchstaben aller Schriften bleiben, Emojis fallen weg.
// Fuer "🎉 Geburtstag" heisst die Datei also "…-Geburtstag.md", angezeigt
// wird trotzdem "🎉 Geburtstag".
function firstLine(md) {
  return (md.split(/\r?\n/, 1)[0] || "").replace(/^#+\s*/, "").trim();
}
function displayTitle(md) {
  return firstLine(md).slice(0, 120);
}
function titleOf(md) {
  return secureFilename(firstLine(md).slice(0, 60)) || "Notiz";
}

// Formularfelder (ToDo/Faelligkeit/Personen/Ort) -> Meta-Objekt fuer notemeta.set.
// people_known sind Nutzernamen (Checkboxen, nur echte Nutzer uebernehmen),
// people_extra ist kommagetrennter Freitext fuer Personen ohne Account.
function metaFromBody(body) {
  const known = [].concat(body.people_known || []).filter((uname) => users.get(uname));
  // people_extra kommt jetzt als je ein Feld pro Freitext-Person (Chip-Feld),
  // frueher als ein kommagetrennter String — beides robust aufloesen
  const extra = [].concat(body.people_extra || [])
    .flatMap((s) => String(s).split(","))
    .map((s) => s.trim()).filter(Boolean);
  return {
    isTodo: body.is_todo === "1",
    dueDate: String(body.due_date || "").trim(),
    people: { known, extra },
    ort: String(body.ort || "").trim(),
    color: noteColor(body.color),
    // ACHTUNG: KEIN status hier. Der Bearbeitungsstand wird ausschliesslich
    // ueber POST /notes/status (Kontextmenue der Notiz-Icons) gesetzt — das
    // Notiz-Formular kennt kein solches Feld. Wuerde er hier aus dem Body
    // gelesen, setzte jedes Speichern ihn stillschweigend auf "open" zurueck;
    // die Aufrufer geben ihn deshalb explizit mit (siehe unten).
  };
}

// Icon-Farbe: nur '#rrggbb' wird uebernommen (das Feld ist frei tippbar, der
// Wert landet als CSS-Custom-Property im Markup). Die Standardfarbe selbst
// wird als "" gespeichert — dann rendert das Icon sein originales zweifarbiges
// Pink; jede andere Farbe leitet den Eck-Ton per color-mix davon ab.
const NOTE_COLOR_DEFAULT = "#fab9ff";
function noteColor(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(v) || v === NOTE_COLOR_DEFAULT) return "";
  return v;
}

// neue Notiz: landet immer im Ordner "Notizen" (wird bei Bedarf angelegt)
router.post("/notes/create", loginRequired, (req, res) => {
  const md = String(req.body.md || "");
  const name = `${crypto.randomUUID()}-${titleOf(md)}.md`;
  const fid = `${NOTES_DIR}/${name}`;
  const p = pathFor(req.session.user, fid);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, md);
  // frisch angelegte Notizen starten auf dem Default-Status ("open")
  notemeta.set(req.session.user, fid, {
    ...metaFromBody(req.body),
    status: notemeta.STATUS_DEFAULT,
    title: displayTitle(md),
  });
  req.flash("ok", req.t("note.ok.saved"));
  res.redirect(`${BASE}/?p=${encodeURIComponent(NOTES_DIR)}`);
});

// Rohinhalt fuer den Editor — Besitzer und Freigaben (auch nur-lesen)
router.get("/notes/raw/:owner/*", loginRequired, (req, res) => {
  const owner = req.params.owner, fid = req.params[0];
  if (!accessFor(req.session.user, owner, fid)) return res.sendStatus(404);
  res.type("text/plain; charset=utf-8").send(fs.readFileSync(pathFor(owner, fid), "utf8"));
});

// ToDo/Personen/Ort einer Notiz — Besitzer und Freigaben (auch nur-lesen)
router.get("/notes/meta/:owner/*", loginRequired, (req, res) => {
  const owner = req.params.owner, fid = req.params[0];
  const acc = accessFor(req.session.user, owner, fid);
  if (!acc) return res.sendStatus(404);
  const meta = notemeta.get(owner, fid);
  // Gehoert die Notiz jemand anderem, kommt dazu, WER sie mir freigegeben hat
  // (und ob nur zum Lesen). Das steht nicht in note_meta — es haengt am
  // Betrachter, nicht an der Notiz, und wird darum hier ergaenzt.
  if (owner !== req.session.user) {
    const u = users.get(owner);
    meta.sharedBy = { username: owner, name: u ? u.display_name : owner, perm: acc };
  }
  res.json(meta);
});

// Bearbeitungsstand wechseln (Kontextmenue der Board-Karten). Bewusst
// strenger als das Positionsmerken: die Position ist eine reine Ansichtssache
// des Betrachters, der Status gehoert zur Notiz — nur-lesende Freigaben
// duerfen ihn deshalb NICHT aendern.
router.post("/notes/status", loginRequired, express.json(), (req, res) => {
  const b = req.body || {};
  const owner = String(b.owner || ""), filename = String(b.filename || "");
  const status = String(b.status || "");
  if (!owner || !filename || !notemeta.STATUS.includes(status)) return res.sendStatus(400);
  const acc = accessFor(req.session.user, owner, filename);
  if (!acc) return res.sendStatus(404);
  if (acc !== "owner" && acc !== "edit") return res.sendStatus(403);
  notemeta.setStatus(owner, filename, status);
  res.json({ status });
});

// --- Notiz-Netz ---------------------------------------------------------
//
// Welche Notizen haengen mit dieser zusammen? Verweise stehen NUR als Text in
// den Notizen (siehe public/js/notes/doclinks.js), es gibt keinen Index.
// Daraus folgt eine Asymmetrie:
//   ausgehend  — steht in der Notiz selbst, ein Regex genuegt
//   eingehend  — nur zu finden, indem man ALLE erreichbaren Notizen durchsieht
//
// Bewusst ohne Index-Tabelle: die muesste bei Speichern, Umbenennen, Loeschen
// und Verschieben mitgezogen werden — vier Stellen, an denen sie stillschweigend
// veralten kann, und ein veralteter Graph zeigt Verbindungen, die es nicht mehr
// gibt. Ein paar hundert kleine Markdown-Dateien zu lesen kostet Millisekunden.
// Wird das je spuerbar, ist ein Index eine reine Beschleunigung und laesst sich
// nachruesten, ohne die Ansicht anzufassen.
//
// Es kommen NUR Notizen ins Netz (.md) — Dokumente und Bilder sind Blaetter,
// sie koennen nicht zurueckverweisen.
const NETZ_VERWEIS = /!?\[((?:[^\]\\]|\\.)*)\]\(relay\/([^)\s]+)\)/g;

// mitDateien: auch Verweise auf Dokumente und Bilder (Board-Netz) — sonst
// nur Notizen (Dialog-Netz).
function verweiseIn(text, mitDateien) {
  const out = [];
  for (const m of String(text).matchAll(NETZ_VERWEIS)) {
    let teile;
    try { teile = m[2].split("/").map(decodeURIComponent); } catch (e) { continue; }
    const owner = teile.shift();
    const rel = teile.join("/");
    if (owner && rel && (mitDateien || /\.md$/i.test(rel))) out.push({ owner, rel, label: m[1] });
  }
  return out;
}

// Alle Notizen, die dieser Nutzer sehen darf — eigene und freigegebene.
// Dieselbe Menge, aus der auch die Suche schoepft.
function erreichbareNotizen(me) {
  const map = new Map();
  const add = (owner, rel) => {
    if (!/\.md$/i.test(rel)) return;
    map.set(`${owner}/${rel}`, { owner, rel });
  };
  walkFiles(dirFor(me)).forEach((rel) => add(me, rel));
  shares.listForUser(me).forEach((sh) => add(sh.owner, sh.filename));
  return map;
}

// Ein Knoten des Netzes, wie ihn Dialog-Netz und Board-Netz zeichnen.
function netzKnoten(me, o, r) {
  const m = notemeta.get(o, r);
  const u = o === me ? null : users.get(o);
  return {
    owner: o, rel: r,
    label: m.title || labelFromName(r),
    color: m.color || "", dark: notemeta.isDark(m.color),
    status: notemeta.normalizeStatus(m.status),
    // Bei fremden Notizen steht der Besitzer am Knoten — mit Bild, wenn er
    // eines hat (sonst zeichnet die Anzeige seinen Anfangsbuchstaben).
    fremd: o !== me, von: u ? u.display_name : o,
    hatBild: o !== me && avatars.has(o),
  };
}

// Das GANZE Netz fuer die Netz-Ansicht des Boards: alle erreichbaren Notizen
// als Knoten, jeder Verweis zwischen zwei davon als Kante [von, nach]
// (Indizes in knoten). Verweise auf Unerreichbares fallen weg — anders als
// im Dialog-Netz gibt es hier keine "toten" Knoten: ohne Mitte haetten sie
// keinen Bezug, und sie verrieten nur, dass es dort etwas gibt.
//
// Verlinkte Dokumente und Bilder kommen als Knoten mit datei:true dazu —
// nur solche, auf die mindestens eine Notiz verweist und die der Betrachter
// selbst oeffnen darf. Sie sind Blaetter: von ihnen geht nichts aus.
router.get("/notes/netz-alle", loginRequired, (req, res) => {
  const me = req.session.user;
  const erreichbar = erreichbareNotizen(me);
  const index = new Map();
  const knoten = [];
  const texte = [];
  for (const [k, n] of erreichbar) {
    let text;
    try { text = fs.readFileSync(pathFor(n.owner, n.rel), "utf8"); } catch (e) { continue; }
    index.set(k, knoten.length);
    knoten.push(netzKnoten(me, n.owner, n.rel));
    texte.push(text);
  }
  const kanten = [];
  const gesehen = new Set();
  // Datei-Ziel einmal pruefen und als Knoten anlegen; null = nicht zeigen
  const dateiKnoten = (o, r) => {
    const k = `${o}/${r}`;
    if (index.has(k)) return index.get(k);
    let ok = false;
    try { ok = !!accessFor(me, o, r) && fs.statSync(pathFor(o, r)).isFile(); } catch (e) { ok = false; }
    index.set(k, ok ? knoten.length : null);
    if (!ok) return null;
    const u = o === me ? null : users.get(o);
    knoten.push({
      datei: true, owner: o, rel: r, label: path.basename(r),
      fremd: o !== me, von: u ? u.display_name : o,
    });
    return knoten.length - 1;
  };
  texte.forEach((text, von) => {
    if (text.indexOf("(relay/") === -1) return;   // billiger Vorfilter
    for (const v of verweiseIn(text, true)) {
      let nach = index.get(`${v.owner}/${v.rel}`);
      if (nach === undefined && !/\.md$/i.test(v.rel)) nach = dateiKnoten(v.owner, v.rel);
      if (nach === undefined || nach === null || nach === von) continue;
      const k = von + ">" + nach;
      if (gesehen.has(k)) continue;
      gesehen.add(k);
      kanten.push([von, nach]);
    }
  });
  res.set("Cache-Control", "no-store");
  res.json({ knoten, kanten });
});

router.get("/notes/netz/:owner/*", loginRequired, (req, res) => {
  const me = req.session.user;
  const owner = req.params.owner, fid = req.params[0];
  if (!accessFor(me, owner, fid)) return res.sendStatus(404);
  let text;
  try { text = fs.readFileSync(pathFor(owner, fid), "utf8"); } catch (e) { return res.sendStatus(404); }

  const schluessel = (o, r) => `${o}/${r}`;
  const mitte = schluessel(owner, fid);
  const erreichbar = erreichbareNotizen(me);

  const knoten = (o, r) => netzKnoten(me, o, r);

  // ausgehend
  const raus = [], tot = [];
  const gesehen = new Set();
  for (const v of verweiseIn(text)) {
    const k = schluessel(v.owner, v.rel);
    if (k === mitte || gesehen.has(k)) continue;
    gesehen.add(k);
    // "nicht erreichbar" fasst zwei Faelle zusammen — geloescht/umbenannt ODER
    // nicht (mehr) freigegeben. Absichtlich ununterscheidbar: die Auskunft,
    // dass es eine Notiz GIBT, gehoert nicht zu den Dingen, die ein Verweis
    // preisgeben darf.
    if (erreichbar.has(k) && fs.existsSync(pathFor(v.owner, v.rel))) raus.push(knoten(v.owner, v.rel));
    else tot.push({ label: v.label || labelFromName(v.rel) });
  }

  // eingehend: wer verweist auf die Mitte?
  const rein = [];
  for (const [k, n] of erreichbar) {
    if (k === mitte) continue;
    let t;
    try { t = fs.readFileSync(pathFor(n.owner, n.rel), "utf8"); } catch (e) { continue; }
    if (t.indexOf("(relay/") === -1) continue;   // billiger Vorfilter
    if (verweiseIn(t).some((v) => schluessel(v.owner, v.rel) === mitte)) rein.push(knoten(n.owner, n.rel));
  }

  // beidseitige Verbindungen stehen nur EINMAL im Netz, auf der Ausgangsseite
  const reinKeys = new Set(rein.map((n) => schluessel(n.owner, n.rel)));
  raus.forEach((n) => { n.beide = reinKeys.has(schluessel(n.owner, n.rel)); });
  const rausKeys = new Set(raus.map((n) => schluessel(n.owner, n.rel)));

  res.json({
    mitte: knoten(owner, fid),
    raus,
    rein: rein.filter((n) => !rausKeys.has(schluessel(n.owner, n.rel))),
    tot,
  });
});

// Speichern einer bestehenden Notiz: Besitzer oder Bearbeiten-Freigabe.
// Aendert der BESITZER die Titelzeile, wird die Datei umbenannt (UUID bleibt)
// und die Freigaben ziehen mit um.
router.post("/notes/save/:owner/*", loginRequired, (req, res) => {
  const owner = req.params.owner, fid = req.params[0];
  const acc = accessFor(req.session.user, owner, fid);
  if (acc !== "owner" && acc !== "edit") return res.sendStatus(403);
  const md = String(req.body.md || "");
  fs.writeFileSync(pathFor(owner, fid), md);
  let newFid = fid;
  if (acc === "owner") {
    const m = path.basename(fid).match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-.*\.md$/i);
    if (m) {
      const newBase = `${m[1]}-${titleOf(md)}.md`;
      if (newBase !== path.basename(fid)) {
        const dirPart = fid.includes("/") ? fid.slice(0, fid.lastIndexOf("/") + 1) : "";
        newFid = dirPart + newBase;
        fs.renameSync(pathFor(owner, fid), pathFor(owner, newFid));
        shares.rename(owner, fid, newFid);
        notifications.rename(owner, fid, newFid);
        notemeta.rename(owner, fid, newFid);
      }
    }
  }
  // Bearbeitungsstand unangetastet uebernehmen: das Formular kennt ihn nicht
  // (er laeuft ueber POST /notes/status). NACH einem evtl. Umbenennen lesen —
  // notemeta.rename hat die Zeile dann schon auf newFid umgezogen.
  const keepStatus = notemeta.get(owner, newFid).status;
  // Titel immer aus dem AKTUELLEN Text ziehen: aendert jemand die erste
  // Zeile, aendert sich damit auch der angezeigte Name.
  notemeta.set(owner, newFid, {
    ...metaFromBody(req.body), status: keepStatus, title: displayTitle(md),
  });
  const dir = securePath(req.body.dir || "") || "";
  req.flash("ok", req.t("note.ok.saved"));
  res.redirect(dir ? `${BASE}/?p=${encodeURIComponent(dir)}` : `${BASE}/`);
});

// --- PDF-Export ueber die Euro-Office-Konvertierung + -Viewer -----------
// Ablauf: Markdown -> HTML (marked) -> kurzlebig signiert bereitgestellt ->
// DocumentServer konvertiert HTML->PDF -> wir puffern das PDF kurzlebig und
// oeffnen es im Euro-Office-PDF-Viewer (mode:view, ohne es zu speichern).
// "<" escapen: die JSONs landen roh in <script>-Tags der Editor-Seite
const embedJson = (o) => JSON.stringify(o).replace(/</g, "\\u003c");

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// Beschriftung und Farben des Status-Badges fuer den PDF-Export.
// ACHTUNG: Zwilling im Frontend — NOTE_STATUS in public/js/notes/status.js
// (gleiche Labels) und .badge-status-* in index.css (gleiche Farben).
// Bewusst NICHT das Bernstein der ToDo-Pille: beide stehen nebeneinander.
// Beschriftung ueber t("status.note.<status>") in der Sprache des Betrachters.
const STATUS_PILL = {
  open: { bg: "#e8f0fe", fg: "#1a4fa0" },
  wip: { bg: "#ede9fe", fg: "#5b21b6" },
  closed: { bg: "#e7f6ec", fg: "#166534" },
};

// Metadaten-Badges fuers PDF als GRAFIK: dieselben Pillen wie in der UI
// (ToDo farbig, Personen mit Avatar/Initialen, Ort) werden als SVG aufgebaut
// und mit sharp zu PNG gerastert — Euro-Office bettet das Bild sauber ein.
// (Direkt als HTML-Pillen konvertiert Euro-Office border-radius/Hintergruende
// nicht; darum der Umweg ueber ein Bild.) Rueckgabe {dataUri,width,height}
// oder null, wenn nichts gesetzt ist.
async function metaBadgeImage(meta, t, lang) {
  const FS = 14, H = 30, R = 15, PADX = 12, CIRC = 22, CGAP = 6, PILLGAP = 8, ROWGAP = 8, MAXW = 540;
  const estW = (t, bold) => Math.ceil([...String(t)].length * FS * (bold ? 0.66 : 0.6));
  const txt = (x, y, t, fill, bold) =>
    `<text x="${x}" y="${y}" font-family="DejaVu Sans, sans-serif" font-size="${FS}" fill="${fill}"`
    + `${bold ? ' font-weight="bold"' : ""}>${escapeHtml(t)}</text>`;
  let clipId = 0;

  // Text-Pille (ToDo/Ort): Segmente erlauben fett+normal in einer Pille
  const textPill = (segs, bg, fg) => {
    const w = PADX * 2 + segs.reduce((s, g) => s + estW(g.t, g.bold), 0);
    return { w, render(x, y) {
      let tx = x + PADX; const ty = y + H / 2 + FS * 0.35;
      let out = `<rect x="${x}" y="${y}" width="${w}" height="${H}" rx="${R}" fill="${bg}"/>`;
      for (const g of segs) { out += txt(tx, ty, g.t, fg, g.bold); tx += estW(g.t, g.bold); }
      return out;
    } };
  };
  // Personen-Pille: Avatar (oder Initialen-Kreis) + Name
  const personPill = (p) => {
    const w = 5 + CIRC + CGAP + estW(p.name, false) + PADX;
    return { w, render(x, y) {
      const cy = y + H / 2, cx = x + 5 + CIRC / 2, id = `av${clipId++}`;
      let out = `<rect x="${x}" y="${y}" width="${w}" height="${H}" rx="${R}" fill="#f1f3f5"/>`;
      if (p.avatar) {
        out += `<clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${CIRC / 2}"/></clipPath>`
          + `<image xlink:href="${p.avatar}" x="${x + 5}" y="${cy - CIRC / 2}" width="${CIRC}" height="${CIRC}" `
          + `preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"/>`;
      } else {
        out += `<circle cx="${cx}" cy="${cy}" r="${CIRC / 2}" fill="#2563eb"/>`
          + `<text x="${cx}" y="${cy + FS * 0.32}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" `
          + `font-size="${FS - 2}" fill="#fff" font-weight="bold">${escapeHtml(p.initial)}</text>`;
      }
      out += txt(x + 5 + CIRC + CGAP, y + H / 2 + FS * 0.35, p.name, "#1a1a1a", false);
      return out;
    } };
  };

  const pills = [];
  // Bearbeitungsstand zuerst — gleiche Reihenfolge und Farben wie die Badges
  // in der Oberflaeche. ACHTUNG: Zwilling im Frontend (public/js/notes/status.js).
  const stKey = STATUS_PILL[meta.status] ? meta.status : "open";
  const stPill = STATUS_PILL[stKey];
  pills.push(textPill([{ t: t(`status.note.${stKey}`), bold: true }], stPill.bg, stPill.fg));
  if (meta.isTodo) {
    const overdue = !!meta.dueDate && meta.dueDate < new Date().toISOString().slice(0, 10);
    const segs = [{ t: t("todo.badge"), bold: true }];
    if (meta.dueDate) segs.push({ t: " · " + t("todo.due", { date: formatDay(meta.dueDate, lang) }), bold: false });
    pills.push(textPill(segs, overdue ? "#fdecec" : "#fef3c7", overdue ? "#991b1b" : "#92400e"));
  }
  for (const uname of (meta.people.known || [])) {
    const u = users.get(uname); if (!u) continue; // geloeschte Nutzer auslassen
    let avatar = null;
    if (avatars.has(uname)) {
      try { avatar = "data:image/png;base64," + fs.readFileSync(avatars.pathFor(uname)).toString("base64"); } catch (e) { /* dann Initiale */ }
    }
    pills.push(personPill({ name: u.display_name, avatar, initial: (u.display_name.trim()[0] || "?").toUpperCase() }));
  }
  for (const n of (meta.people.extra || []))
    pills.push(personPill({ name: n, avatar: null, initial: (n.trim()[0] || "?").toUpperCase() }));
  if (meta.ort) pills.push(textPill([{ t: t("note.place") + ": ", bold: true }, { t: meta.ort, bold: false }], "#f1f3f5", "#1a1a1a"));

  // Seit dem Status-Badge steht immer mindestens eine Pille an — die Pruefung
  // bleibt als Sicherheitsnetz stehen (pdfHtmlDoc kommt mit null klar).
  if (!pills.length) return null;

  // Flow-Layout: Pillen fliessen nebeneinander und brechen bei MAXW um
  let x = 0, y = 0, totalW = 0;
  const placed = [];
  for (const pill of pills) {
    if (x > 0 && x + pill.w > MAXW) { y += H + ROWGAP; x = 0; }
    placed.push({ pill, x, y });
    x += pill.w + PILLGAP;
    totalW = Math.max(totalW, x - PILLGAP);
  }
  const W = Math.ceil(totalW) + 2, Hgt = y + H + 2;
  const body = placed.map((pl) => pl.pill.render(pl.x + 1, pl.y + 1)).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${Hgt}">${body}</svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return { dataUri: "data:image/png;base64," + png.toString("base64"), width: W, height: Hgt };
}

// Notiz-HTML rendern und in ein vollstaendiges Dokument mit dezentem Print-Stil
// verpacken (Euro-Office interpretiert semantisches HTML + einfache CSS-Regeln).
// badge (optional) haengt die Metadaten-Badges als Bild unten unter einer
// Trennlinie an.
// Verweise auf andere Dokumente (per @ gesetzt, siehe public/js/notes/doclinks.js)
// zeigen auf ein Ziel INNERHALB von Relay — im PDF gibt es das nicht. Der Titel
// bleibt als hervorgehobener Text stehen; ein Link dorthin liefe ins Leere.
const APP_VERWEIS = /<a href="relay\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
function verweiseAlsText(html) {
  return html.replace(APP_VERWEIS,
    '<span style="background:#f1f3f5;padding:.1em .35em;border-radius:4px">$1</span>');
}

// Eingebettete Bilder (![…](relay/…)) muessen fuer das PDF WIRKLICH ins
// Dokument: der DocumentServer holt die Quell-HTML ueber eine kurzlebige
// Adresse und kann unsere /image-Route weder erreichen noch sich dort anmelden.
// Also als data:-URI einbetten — vorher verkleinert, sonst blaeht ein
// Handyfoto (Base64 kostet ein Drittel obendrauf) die HTML auf zweistellige
// Megabyte.
//
// betrachter ist entscheidend: eingebettet wird nur, was DERJENIGE sehen darf,
// der das PDF anfordert. Eine Notiz kann ein Bild eines Dritten einbetten —
// dann bleibt an dieser Stelle der alt-Text stehen.
const PDF_BILD = /<img src="relay\/([^"]*)"([^>]*)>/gi;
const PDF_BILD_MAX = 1400;   // laengste Kante im PDF
const PDF_BILDER_MAX = 12;   // Deckel je Notiz — Konvertierung soll nicht kippen

async function bilderEinbetten(html, betrachter) {
  const treffer = [...html.matchAll(PDF_BILD)];
  if (!treffer.length) return html;
  const ersatz = new Map();
  let gezaehlt = 0;
  for (const t of treffer) {
    if (ersatz.has(t[0])) continue;
    let uri = null;
    try {
      const teile = t[1].split("/").map(decodeURIComponent);
      const owner = teile.shift();
      const rel = teile.join("/");
      if (gezaehlt < PDF_BILDER_MAX && owner && rel &&
          accessFor(betrachter, owner, rel) && imageType(rel)) {
        const buf = await sharp(pathFor(owner, rel))
          .rotate()                                   // EXIF-Drehung anwenden
          .resize({ width: PDF_BILD_MAX, height: PDF_BILD_MAX,
                    fit: "inside", withoutEnlargement: true })
          .flatten({ background: "#ffffff" })         // PNG-Transparenz -> weiss
          .jpeg({ quality: 80 })
          .toBuffer();
        uri = "data:image/jpeg;base64," + buf.toString("base64");
        gezaehlt++;
      }
    } catch (e) { /* unlesbar oder kein Bild -> alt-Text */ }
    // Ohne Zugriff (oder bei Fehlern) die Quelle entfernen: der Browser bzw.
    // der Konverter zeigt dann den alt-Text statt eines kaputten Symbols.
    ersatz.set(t[0], uri
      ? `<img src="${uri}"${t[2]} style="max-width:100%">`
      : `<img${t[2]}>`);
  }
  return html.replace(PDF_BILD, (m) => ersatz.get(m) || `<img>`);
}

async function pdfHtmlDoc(md, badge, betrachter, t, lang) {
  const body = await bilderEinbetten(verweiseAlsText(marked.parse(md)), betrachter);
  const meta = badge
    ? `<div style="margin-top:1.4em;padding-top:.8em;border-top:1px solid #e5e7eb">`
      + `<img src="${badge.dataUri}" width="${badge.width}" height="${badge.height}"/></div>`
    : "";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${escapeHtml(t("new.note"))}</title>
<style>
body{font-family:'Segoe UI',Arial,sans-serif;font-size:11pt;color:#1a1a1a;line-height:1.5;margin:0}
h1,h2,h3,h4{line-height:1.25;margin:.8em 0 .3em}
h1{font-size:20pt;margin-top:0} h2{font-size:16pt} h3{font-size:13pt}
p{margin:.4em 0} ul,ol{margin:.4em 0 .4em 1.4em}
code{font-family:Consolas,monospace;background:#f1f3f5;padding:.1em .3em;border-radius:4px}
pre{background:#f6f8fa;padding:.6em .8em;border-radius:6px} pre code{background:none;padding:0}
blockquote{margin:.6em 0;padding:.2em .9em;border-left:3px solid #ccc;color:#555}
table{border-collapse:collapse;margin:.6em 0} th,td{border:1px solid #ccc;padding:.3em .6em}
a{color:#2563eb} img{max-width:100%}
</style></head><body>${body}${meta}</body></html>`;
}

// kurzlebiger Speicher der Quell-HTML (nur waehrend der Konvertierung); der
// DocumentServer holt sie ueber die signierte pdf-src-Route (kein Login-Cookie)
const pdfSources = new Map(); // id -> { html, expires(ms) }
// kurzlebiger Speicher der fertigen PDF-Bytes: der Euro-Office-Viewer laedt sie
// (ueber die signierte pdf-file-Route) beim Oeffnen der Ansicht — daher etwas
// laengere Haltbarkeit als bei der Quelle
const pdfFiles = new Map(); // id -> { buf, name, expires(ms) }
const PDF_TOKENS = { src: "pdfsrc", file: "pdffile" };
function pdfToken(kind, id, exp) {
  return crypto.createHmac("sha256", FILE_SECRET).update(`${kind}:${id}:${exp}`).digest("base64url");
}
function pdfTokenOk(kind, id, exp, tok) {
  const good = pdfToken(kind, id, exp);
  return exp >= Math.floor(Date.now() / 1000) && tok.length === good.length &&
    crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(good));
}
function prune(map) { const now = Date.now(); for (const [k, v] of map) if (v.expires < now) map.delete(k); }

// Quell-HTML fuer die Konvertierung (nur waehrend der Konvertierung vorhanden)
router.get("/notes/pdf-src/:id", (req, res) => {
  const id = req.params.id, exp = parseInt(req.query.expires, 10) || 0;
  const entry = pdfSources.get(id);
  if (!pdfTokenOk(PDF_TOKENS.src, id, exp, String(req.query.token || "")) || !entry)
    return res.sendStatus(403);
  res.type("text/html; charset=utf-8").send(entry.html);
});

// fertiges PDF fuer den Euro-Office-Viewer (DocumentServer holt es hier ab)
router.get("/notes/pdf-file/:id", (req, res) => {
  const id = req.params.id, exp = parseInt(req.query.expires, 10) || 0;
  const entry = pdfFiles.get(id);
  if (!pdfTokenOk(PDF_TOKENS.file, id, exp, String(req.query.token || "")) || !entry)
    return res.sendStatus(403);
  res.type("application/pdf").send(entry.buf);
});

// Notiz als PDF: rendert -> konvertiert -> oeffnet im Euro-Office-PDF-Viewer.
// Besitzer und Freigaben (auch nur-lesen) duerfen das. Der Pfad liegt bewusst
// unter /edit/, damit die Wrapper-App (Voltage) den Euro-Office-Kontext erkennt
// und ihren "Zurueck zur Liste"-Knopf zeigt (wie beim normalen Datei-Oeffnen).
// Die Adresse traegt hinter dem Notizpfad ein ".pdf" (…/notiz.md.pdf): wer
// sie nur von aussen ansieht, erkennt daran ein PDF — Relays eigene Weiche
// (js/files/editor-view.js, istDokument) ebenso wie Voltage, das die App fuer
// ein Dokument allein nach der Endung des letzten Pfadstuecks waehlt. Ohne
// das Anhaengsel endete sie auf .md, und "in neuem Tab" bzw. die Voltage-
// Weiterleitung griffen nicht. Die alte Form ohne .pdf bleibt gueltig.
router.get("/edit/notepdf/:owner/*", loginRequired, async (req, res) => {
  const owner = req.params.owner, fid = req.params[0].replace(/(\.md)\.pdf$/i, "$1");
  if (!accessFor(req.session.user, owner, fid)) return res.sendStatus(404);
  let md;
  try { md = fs.readFileSync(pathFor(owner, fid), "utf8"); } catch (e) { return res.sendStatus(404); }
  const name = titleOf(md);

  // 1) Quell-HTML (inkl. grafischer Metadaten-Badges) kurzlebig bereitstellen
  const srcId = crypto.randomUUID().replace(/-/g, "");
  const srcExp = Math.floor(Date.now() / 1000) + 60;
  let badge = null;
  try { badge = await metaBadgeImage(notemeta.get(owner, fid), req.t, req.lang); } catch (e) { console.error("Badge-Bild fehlgeschlagen:", e.message); }
  const html = await pdfHtmlDoc(md, badge, req.session.user, req.t, req.lang);
  pdfSources.set(srcId, { html, expires: Date.now() + 60000 });
  prune(pdfSources);
  const srcUrl = `${HOST_INTERNAL}${BASE}/notes/pdf-src/${srcId}`
    + `?expires=${srcExp}&token=${encodeURIComponent(pdfToken(PDF_TOKENS.src, srcId, srcExp))}`;

  // 2) HTML->PDF ueber den DocumentServer konvertieren
  const conv = { async: false, filetype: "html", outputtype: "pdf", key: srcId, title: `${name}.html`, url: srcUrl };
  const payload = JSON.stringify(conv);
  const token = jwt.sign(conv, JWT_SECRET, { algorithm: "HS256" });
  const u = new URL(`${DS_INTERNAL}/ConvertService.ashx`);
  const creq = http.request({
    method: "POST", hostname: u.hostname, port: u.port || 80, path: u.pathname,
    headers: {
      "Content-Type": "application/json", "Accept": "application/json",
      "Content-Length": Buffer.byteLength(payload), "Authorization": "Bearer " + token,
    },
  }, (cres) => {
    let d = "";
    cres.on("data", (c) => (d += c));
    cres.on("end", () => {
      pdfSources.delete(srcId);
      let j = null;
      try { j = JSON.parse(d); } catch (e) { /* Fehlerzweig unten */ }
      if (!j || !j.fileUrl) { console.error("PDF-Konvertierung fehlgeschlagen:", d); return res.sendStatus(502); }
      // 3) PDF-Bytes aus dem DS-Cache holen und kurzlebig puffern
      // dsFetchUrl: Host->DS_INTERNAL und "/ds"-Praefix (nginx) entfernen
      http.get(dsFetchUrl(j.fileUrl), (pr) => {
        if (pr.statusCode !== 200) { pr.resume(); return res.sendStatus(502); }
        const chunks = [];
        pr.on("data", (c) => chunks.push(c));
        pr.on("end", () => openPdfViewer(req, res, Buffer.concat(chunks), name));
      }).on("error", () => res.sendStatus(502));
    });
  });
  creq.on("error", (e) => {
    pdfSources.delete(srcId);
    console.error("PDF-Konvertierung Fehler:", e.message);
    res.sendStatus(502);
  });
  creq.write(payload);
  creq.end();
});

// 4) PDF-Bytes puffern und die Euro-Office-Viewer-Seite (mode:view) rendern —
// signierte Viewer-Config wie in routes/editor.js, aber ohne Callback/Speichern
function openPdfViewer(req, res, buf, name) {
  const id = crypto.randomUUID().replace(/-/g, "");
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  pdfFiles.set(id, { buf, name, expires: Date.now() + 15 * 60 * 1000 }); // 15 min
  prune(pdfFiles);
  const fileUrl = `${HOST_INTERNAL}${BASE}/notes/pdf-file/${id}`
    + `?expires=${exp}&token=${encodeURIComponent(pdfToken(PDF_TOKENS.file, id, exp))}`;
  // Avatar des eingeloggten Nutzers fuer die Editor-Oberflaeche: absolute,
  // signierte URL (der Editor-iframe laeuft auf DS-Origin, bekommt kein
  // Session-Cookie) — wie in routes/editor.js
  const pub = `${req.protocol}://${req.get("host")}`;
  const image = avatars.has(req.session.user)
    ? pub + avatars.signedUrl(req.session.user, exp) : undefined;
  const config = {
    document: {
      fileType: "pdf",
      key: id, // je Export frisch -> immer aktueller Stand, kein Cache-Konflikt
      title: `${name}.pdf`,
      url: fileUrl,
      permissions: { edit: false, download: true, print: true, comment: false },
    },
    documentType: "pdf",
    // wie beim Oeffnen einer PDF-Datei (routes/editor.js): Telefon-Fassung,
    // Groesse der Bedienelemente und Relays Symbol oben links
    type: willMobil(req) ? "mobile" : "desktop",
    editorConfig: {
      mode: "view",
      lang: req.lang,
      region: res.locals.locale,
      user: { id: req.session.user, name: req.session.name, image },
      customization: {
        uiTheme: editorTheme(req), features: { tabStyle: "fill" },
        ...dokumentZoom(req), ...relayLogo(req, "pdf"),
        mobile: { forceView: true },
      },
      // kein callbackUrl: reine Ansicht, der DS schreibt nichts zurueck
    },
  };
  config.token = jwt.sign(config, JWT_SECRET, { algorithm: "HS256", noTimestamp: true });
  res.render("edit", {
    ds_api: `${PUBLIC_DS}/web-apps/apps/api/documents/api.js`,
    config: embedJson(config),
    usersJson: embedJson([]), // PDF-Ansicht: keine Co-Editing-Nutzerliste noetig
    dsOrigin: dsHerkunft(req),
    zoom: bedienZoom(req),
    theme: editorTheme(req),
  });
}

module.exports = { router };
