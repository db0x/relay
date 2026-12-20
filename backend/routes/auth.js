// Anmeldung: Login/Logout, eigenes Passwort.
// Exportiert loginRequired fuer alle anderen Browser-Router.
const express = require("express");

const users = require("../users");
const guard = require("../loginguard");
const zwei = require("../twofactor");
const protokoll = require("../eventlog");
const { darfVonHier } = require("../zone");
const { passwortProblem, MIN: PW_MIN } = require("../passwortregel");
const circle = require("../circle");
const i18n = require("../i18n");
const { BASE, ADMIN_2FA } = require("../config");

// Meldung fuer Admins, die von ausserhalb des Heimnetzes anklopfen. Bewusst
// klar formuliert und erst NACH korrektem Passwort — dasselbe Muster wie bei
// gesperrten Zugaengen: Fremde erfahren nichts, der Betroffene versteht sofort,
// woran es liegt.
const ZONE_MELDUNG = "auth.err.zone"; // Schluessel, uebersetzt mit req.t

const router = express.Router();

// Seite, auf der ein Zugang mit must_change landet — und die einzigen Pfade,
// die er ausser ihr noch erreichen darf.
const PW_SETZEN = "/passwort-setzen";
const ERLAUBT_BEI_ZWANG = new Set([PW_SETZEN, "/logout", "/login"]);

// Zweite Stufe (nur Admins, siehe twofactor.js). Solange sie aussteht, ist
// die Sitzung angemeldet, aber zu nichts berechtigt — erreichbar sind nur
// diese Seiten.
const ZWEI = "/zwei-faktor";
const ZWEI_EINRICHTEN = "/zwei-faktor/einrichten";
const ERLAUBT_BEI_ZWEI = new Set([ZWEI, ZWEI_EINRICHTEN, "/logout", "/login"]);

// Admin ohne eingerichtete zweite Stufe, obwohl sie verlangt wird?
function brauchtEinrichtung(row) {
  return ADMIN_2FA && row.is_admin && !row.totp_active;
}

// Prueft den Nutzer bei jedem Request frisch gegen die DB: wer inzwischen
// gesperrt oder geloescht wurde, fliegt sofort raus — auch mit gueltigem Cookie.
// (req.path ist im gemounteten Router OHNE das BASE-Praefix, daher selbst praefixen.)
function loginRequired(req, res, next) {
  // originalUrl statt BASE+req.path: die Query gehoert zum Ziel. Ohne sie geht ein
  // Deep-Link beim ERSTEN Aufruf verloren — genau dann, wenn die Anmeldung noch
  // aussteht. internesZiel() nimmt Pfad UND Query ohnehin an (siehe dort).
  if (!req.session.user)
    return res.redirect(`${BASE}/login?next=` + encodeURIComponent(req.originalUrl));
  const row = users.get(req.session.user);
  if (!row || row.locked) return req.session.destroy(() => res.redirect(`${BASE}/login`));
  // Admin unterwegs: die Sitzung endet an der Haustuer. Ohne diese Pruefung
  // wuerde eine zuhause begonnene Sitzung im Zug einfach weiterlaufen.
  if (!darfVonHier(req, row)) {
    protokoll.notiere("sitzung.zone", req, row.username, "Sitzung ausserhalb beendet");
    return req.session.destroy(() => res.redirect(`${BASE}/login?zone=1`));
  }
  // Erstpasswort noch nicht gesetzt: nichts anderes ist erreichbar
  if (row.must_change && !ERLAUBT_BEI_ZWANG.has(req.path))
    return res.redirect(BASE + PW_SETZEN);
  // Zweite Stufe steht noch aus: die Sitzung traegt zwar den Namen, darf aber
  // nichts. Ohne dieses Tor waere die Codeabfrage eine Zierleiste, die man
  // durch Aufruf einer beliebigen anderen Adresse umgeht.
  if (req.session.pending2fa && !ERLAUBT_BEI_ZWEI.has(req.path))
    return res.redirect(BASE + ZWEI);
  if (brauchtEinrichtung(row) && !ERLAUBT_BEI_ZWEI.has(req.path))
    return res.redirect(BASE + ZWEI_EINRICHTEN);
  next();
}

// Dieselbe Pruefung wie loginRequired, nur als Ja/Nein: die Nutzerzeile, wenn
// die Sitzung zu ALLEM berechtigt ist (angemeldet, nicht gesperrt, aus der
// richtigen Zone, kein ausstehender Passwortwechsel, keine ausstehende zweite
// Stufe), sonst null. Fuer den Messenger-Proxy (circle.js), der keine
// Weiterleitung schicken kann, wenn ein WebSocket anklopft.
function vollAngemeldet(req) {
  if (!req.session || !req.session.user) return null;
  const row = users.get(req.session.user);
  if (!row || row.locked) return null;
  if (!darfVonHier(req, row)) return null;
  if (row.must_change || req.session.pending2fa || brauchtEinrichtung(row)) return null;
  return row;
}

// Ziel nach dem Login: nur INNERHALB dieser Anwendung. Statt auf Zeichenketten
// zu pruefen (dabei rutschte "/\fremde.example" durch — Browser machen daraus
// "//fremde.example" und verlassen damit unsere Herkunft) wird die Adresse
// geparst und nur Pfad + Query weiterverwendet.
//
// "Innerhalb" heisst mit BASE_PATH auch: unterhalb dieses Praefixes. Sonst
// landet man nach dem Anmelden auf dem NACHBARN am selben Server — bei leerem
// next auf dessen Startseite (genau dieser Fehler trat auf black auf: Login
// unter /relay/ fuehrte auf /, die Landingpage), bei "/gogs/" eben dort.
function internesZiel(roh) {
  const heim = `${BASE}/`;
  try {
    const u = new URL(String(roh || ""), "http://relay.invalid");
    const ziel = u.pathname + u.search;
    if (!ziel.startsWith("/")) return heim;
    // ohne BASE_PATH ist jeder Pfad einer von uns
    if (!BASE) return ziel;
    const drin = ziel === BASE || ziel.startsWith(`${BASE}/`) || ziel.startsWith(`${BASE}?`);
    return drin ? ziel : heim;
  } catch (e) {
    return heim;
  }
}

router.get("/login", (req, res) => {
  // ?zone=1 setzt loginRequired, wenn es eine Admin-Sitzung ausserhalb des
  // Heimnetzes beendet hat — sonst staende man ohne Erklaerung vor dem Login
  res.render("login", {
    error: req.query.zone ? req.t(ZONE_MELDUNG) : null,
    next: req.query.next || "",
    bye: req.query.bye === "1", // gerade abgemeldet: circle raeumt auf (circle-bye.js)
  });
});

router.post("/login", async (req, res) => {
  const name = (req.body.username || "").trim();
  const zeigeFehler = (msg) =>
    res.render("login", { error: msg, next: req.body.next || "" });

  // Zu viele Fehlversuche? Dann gar nicht erst hashen — genau das ist der
  // teure Teil und damit auch der Hebel fuer einen Denial-of-Service.
  const gebremst = guard.pruefe(name, req.ip);
  if (gebremst) {
    res.status(429);
    protokoll.notiere("login.gebremst", req, name, `noch ${gebremst.sekunden}s`);
    return zeigeFehler(req.t("auth.err.throttled", { n: Math.ceil(gebremst.sekunden / 60) }));
  }

  const row = await users.verify(name, req.body.password || "");
  // Sperre erst NACH korrektem Passwort melden — Fremde erfahren so nicht,
  // welche Zugaenge existieren oder gesperrt sind
  if (row && row.locked) {
    guard.fehlversuch(name, req.ip);
    protokoll.notiere("login.gesperrt", req, name);
    return zeigeFehler(req.t("auth.err.locked"));
  }
  // Passwort stimmt, aber es ist ein Admin von ausserhalb: kein Fehlversuch
  // (geraten hat hier niemand), aber auch keine Sitzung.
  if (row && !darfVonHier(req, row)) {
    res.status(403);
    protokoll.notiere("login.zone", req, row.username, "Admin von ausserhalb");
    return zeigeFehler(req.t(ZONE_MELDUNG));
  }
  if (row) {
    guard.erfolg(name);
    // Bestandszugang mit einem Passwort, das die heutige Regel nicht erfuellt
    // (frueher reichten 8 Zeichen): jetzt, wo es im Klartext vorliegt, merken
    // wir es — und schicken den Nutzer zum Wechsel. Ausgenommen ist nur das
    // Passwort aus ADMIN_PASSWORD: das hat der Betreiber bewusst gesetzt
    // (Erstinstallation, Tests), siehe users.js bootstrap().
    const pw = req.body.password || "";
    const fest = process.env.ADMIN_PASSWORD || "";
    const pwRegel = !row.must_change && !!passwortProblem(pw, row.username) && !(fest && pw === fest);
    if (pwRegel) {
      users.setMustChange(row.username);
      row.must_change = 1;
      protokoll.notiere("login.pwregel", req, row.username, "Passwort zu schwach, Wechsel verlangt");
    }
    // Sitzungs-ID nach dem Anmelden neu vergeben (gegen Session Fixation):
    // ein vorher untergeschobenes Cookie ist damit wertlos.
    return req.session.regenerate((err) => {
      if (err) return zeigeFehler(req.t("auth.err.failed"));
      req.session.user = row.username;
      req.session.name = row.display_name;
      if (pwRegel) req.session.pwRegel = true; // Passwort-setzen-Seite erklaert dann, warum
      protokoll.notiere("login.ok", req, row.username,
        row.is_admin ? "Admin" : "");
      if (row.must_change) return res.redirect(BASE + PW_SETZEN);
      const ziel = internesZiel(req.body.next);

      // Zweite Stufe eingerichtet -> immer verlangen, auch wenn ADMIN_2FA aus
      // ist. Sonst waere das Einrichten wirkungslos.
      if (row.totp_active) {
        zwei.raeumeAuf();
        // "Diesem Geraet 30 Tage vertrauen" vom letzten Mal?
        if (zwei.geraetBekannt(row.username, zwei.keksWert(req, zwei.KEKS))) {
          return res.redirect(ziel);
        }
        req.session.pending2fa = true;
        req.session.zielNachZwei = ziel;
        return res.redirect(BASE + ZWEI);
      }
      if (brauchtEinrichtung(row)) return res.redirect(BASE + ZWEI_EINRICHTEN);
      res.redirect(ziel);
    });
  }
  guard.fehlversuch(name, req.ip);
  protokoll.notiere("login.fail", req, name);
  setTimeout(() => zeigeFehler(req.t("auth.err.badLogin")), 400); // bremst zusaetzlich
});

// --- Erstpasswort setzen (must_change) ----------------------------------
// Zwei Anlaesse fuehren hierher: ein Einmal-Passwort (vom Admin oder beim
// Bootstrap) oder ein eigenes, das die heutige Regel nicht mehr erfuellt
// (session.pwRegel, gesetzt beim Login). Die Seite erklaert, welcher es ist.
function pwSeite(req, res, error) {
  res.render("password-change", {
    error, me: req.session.user, user: req.session.name || req.session.user,
    regel: !!req.session.pwRegel, pwMin: PW_MIN,
  });
}

router.get(PW_SETZEN, loginRequired, (req, res) => pwSeite(req, res, null));

router.post(PW_SETZEN, loginRequired, async (req, res) => {
  const { new1, new2 } = req.body;
  const fehler = (msg) => pwSeite(req, res, msg);
  if (new1 !== new2) return fehler(req.t("pw.err.mismatch"));
  const problem = passwortProblem(new1, req.session.user, req.t);
  if (problem) return fehler(problem);
  await users.setPassword(req.session.user, new1); // loescht must_change mit
  delete req.session.pwRegel;
  req.flash("ok", req.t("pw.ok.set"));
  res.redirect(`${BASE}/`);
});

router.get("/logout", (req, res) => {
  if (req.session.user) protokoll.notiere("logout", req, req.session.user);
  circle.trenneSitzung(req.sessionID); // offener Chat dieses Browsers endet mit
  req.session.destroy(() => res.redirect(`${BASE}/login?bye=1`));
});

router.post("/password", loginRequired, async (req, res) => {
  const { old, new1, new2 } = req.body;
  // pwError merkt sich einmalig das fehlerhafte Feld ("old" | "new"):
  // die Startseite markiert es rot und oeffnet den Konto-Dialog wieder
  const fail = (field, msg) => {
    req.session.pwError = field;
    req.flash("err", msg);
    res.redirect(`${BASE}/`);
  };
  // dieselbe Bremse wie beim Login: hier laesst sich ein Passwort genauso raten
  const gebremst = guard.pruefe(req.session.user, req.ip);
  if (gebremst) return fail("old", req.t("auth.err.throttledLater"));
  if (!(await users.verify(req.session.user, old || ""))) {
    guard.fehlversuch(req.session.user, req.ip);
    return setTimeout(() => fail("old", req.t("pw.err.oldWrong")), 400); // bremst Passwort-Raten
  }
  guard.erfolg(req.session.user);
  if (new1 !== new2) return fail("new", req.t("pw.err.mismatchNew"));
  const problem = passwortProblem(new1, req.session.user, req.t);
  if (problem) return fail("new", problem);
  await users.setPassword(req.session.user, new1);
  // Der Schluessel des Messengers geht mit (circle.js) — erst JETZT, wo der
  // Wechsel feststeht. Abwarten, damit circle ihn hat, bevor die Seite neu laedt.
  await circle.schluesselNachreichen(req.session.user, req.body.circle_e2e);
  protokoll.notiere("passwort.geaendert", req, req.session.user);
  req.flash("ok", req.t("pw.ok.changed"));
  res.redirect(`${BASE}/`);
});

// Profil: Anzeigename + optionale E-Mail-Adresse, EIN Formular, EIN Speichern.
// E-Mail: leer = entfernen, sonst muss das Format stimmen. Bewusst
// pragmatisches Muster (kein Whitespace, ein @, Punkt in der Domain) —
// dasselbe Regex prueft clientseitig (pattern + live) in index.ejs/index.js.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
router.post("/profile", loginRequired, (req, res) => {
  const name = (req.body.display || "").trim().slice(0, 60);
  const email = (req.body.email || "").trim().slice(0, 120);
  if (!name) {
    req.flash("err", req.t("account.err.nameEmpty"));
    return res.redirect(`${BASE}/`);
  }
  if (email && !EMAIL_RE.test(email)) {
    req.session.emailError = true; // Startseite markiert das Feld (wie pwError)
    req.flash("err", req.t("account.err.email"));
    return res.redirect(`${BASE}/`);
  }
  users.setDisplayName(req.session.user, name);
  req.session.name = name; // Session sofort nachziehen, nicht erst beim naechsten Login
  users.setEmail(req.session.user, email || null);
  req.flash("ok", req.t("account.ok.profile"));
  res.redirect(`${BASE}/`);
});

// Darstellung waehlen (Profilmenue, js/core/theme.js) — per fetch, ohne Neuladen
router.post("/theme", loginRequired, (req, res) => {
  const t = req.body.theme;
  if (!require("../theme").WAHLEN.includes(t)) return res.sendStatus(400);
  users.setTheme(req.session.user, t);
  res.sendStatus(204);
});

// Sprache waehlen (Profilmenue, js/core/sprache.js) — am Konto UND im Keks,
// damit auch die Anmeldeseite nach dem Abmelden dieselbe Sprache spricht.
// Der Browser laedt danach neu: die Seite ist serverseitig gerendert.
router.post("/lang", loginRequired, (req, res) => {
  const l = i18n.gueltig(req.body.lang);
  if (!l) return res.sendStatus(400);
  users.setLang(req.session.user, l);
  i18n.keksSetzen(req, res, l);
  res.sendStatus(204);
});

// Sprache auf der Anmeldeseite (ohne Konto): nur der Keks, dann zurueck.
// GET genuegt — es wird nichts ausser der eigenen Sprachwahl veraendert.
router.get("/sprache", (req, res) => {
  const l = i18n.gueltig(req.query.l);
  if (l) i18n.keksSetzen(req, res, l);
  const next = req.query.next ? "?next=" + encodeURIComponent(internesZiel(req.query.next)) : "";
  res.redirect(`${BASE}/login${next}`);
});

// Dokumente in einem neuen Tab oeffnen (Konto-Dialog, js/core/doktab.js).
// Bewusst NICHT unter /settings/: den Pfad sperrt nginx von aussen (nur Admin).
router.post("/doc-tab", loginRequired, (req, res) => {
  const an = req.body.an;
  if (an !== "1" && an !== "0") return res.sendStatus(400);
  users.setDocTab(req.session.user, an === "1");
  res.sendStatus(204);
});

module.exports = { router, loginRequired, vollAngemeldet };
