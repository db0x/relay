// Ansicht "Media": Filme und Serien im Stil eines Streaming-Dienstes.
//
// Daten: GET /mediathek/katalog (mediathek.js) — einmal beim ersten Oeffnen,
// danach bei jedem erneuten Wechsel in die Ansicht frisch (der Server merkt
// sich den Dateisystem-Durchlauf ohnehin eine Minute).
//
// Aufbau: Kopf mit Bereichen (Start | Filme | Serien), Suche und Ordnerliste;
// darunter EIN Inhaltsbereich, der je nach Zustand neu gezeichnet wird:
//   Start   — grosses Titelbild (wechselt), darunter Reihen zum Seitwaerts-
//             rollen: Weiterschauen, Neu hinzugefuegt, Filme, Serien
//   Filme / Serien — Raster aller Titel, sortierbar
//   Detail  — ein Film (Abspielen) oder eine Serie (Staffeln, Folgen)
// Abgespielt wird im Vollbild-Player dieser Ansicht; der Stand geht im Takt
// an POST /mediathek/stand ("Weiterschauen", auch auf anderen Geraeten).
//
// Bedienung auch ohne Maus (Fernbedienung am Fernseher): alle Karten sind
// Knoepfe, Pfeiltasten wandern innerhalb einer Reihe und zwischen Reihen.
// Namen kommen aus dem Dateisystem: gebaut wird ausschliesslich mit
// textContent, nie mit innerHTML.
import { BASE_URL, schreibKopf } from "../core/base.js";
import { zeige } from "../core/ansichten.js";
import { closeMenus } from "../core/dialogs.js";
import { rollleiste } from "../core/rollleiste.js";
import { t, LOC } from "../core/i18n.js";

var daten = null;          // Antwort von /mediathek/katalog
var laedt = null;          // laufender Abruf (Promise)
var zustand = { bereich: "start", detail: null, sort: "titel", suche: "", staffel: null };
var heroTakt = null;
var el = {};

// --- kleine Helfer ----------------------------------------------------------
function h(tag, attrs, kinder) {
  var e = document.createElement(tag);
  if (attrs) Object.keys(attrs).forEach(function (k) {
    var v = attrs[k];
    if (v === null || v === undefined || v === false) return;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k === "style") e.setAttribute("style", v);
    else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  });
  (kinder || []).forEach(function (c) {
    if (c === null || c === undefined || c === false) return;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  });
  return e;
}

// Farbton aus dem Titel: dieselbe Serie hat immer dieselbe Karte. Nur aus
// einer ausgesuchten Palette — freie Farbtoene landen oft bei Oliv/Senf.
var PALETTE = [212, 228, 248, 266, 284, 304, 326, 345, 8, 20, 188, 172, 198];
function hashVon(text) {
  var x = 0;
  for (var i = 0; i < text.length; i++) x = (x * 31 + text.charCodeAt(i)) >>> 0;
  return x;
}
function farbton(text) { return PALETTE[hashVon(text) % PALETTE.length]; }

function minuten(sek) {
  var m = Math.max(1, Math.round(sek / 60));
  if (m < 60) return t("media.min", { n: m });
  return t("media.std", { n: Math.floor(m / 60) }) + (m % 60 ? " " + t("media.min", { n: m % 60 }) : "");
}

function groesse(b) {
  if (!b) return "";
  var gb = b / 1024 / 1024 / 1024;
  return gb >= 1 ? gb.toLocaleString(LOC, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " GB"
    : Math.round(b / 1024 / 1024).toLocaleString(LOC) + " MB";
}

function folgenText(n) { return t("media.episodes", { n: n }); }
function staffelnText(n) { return t("media.seasons", { n: n }); }

function filmVon(id) { return daten.filme.find(function (f) { return f.id === id; }); }
function serieVon(id) { return daten.serien.find(function (s) { return s.id === id; }); }
function stand(id) { return daten.fortschritt[id] || null; }

// Wo steht man in einer Serie? Die zuletzt angefangene Folge, sonst die erste.
function serieWeiter(s) {
  var w = daten.weiter.find(function (x) { return x.serie === s.id; });
  if (w) return s.folgen.find(function (f) { return f.id === w.id; }) || s.folgen[0];
  return s.folgen[0];
}

function folgeKurz(f) {
  return t("media.sShort", { n: f.staffel }) + (f.folge != null ? " " + t("media.eShort", { n: f.folge }) : "");
}

// --- Bild oder erzeugte Titelkarte -----------------------------------------
// poster: Hochformat; breit: 16:9 (Weiterschauen, Titelbild)
function bildflaeche(titel, jahr, bild, art) {
  var hue = farbton(titel);
  var flaeche = h("div", { class: "mt-bild mt-bild-" + art, style: "--h:" + hue });
  if (bild) {
    var img = h("img", { src: bild, alt: "", loading: "lazy", decoding: "async" });
    img.addEventListener("error", function () { img.remove(); flaeche.classList.add("mt-gen"); });
    flaeche.append(img);
  } else {
    flaeche.classList.add("mt-gen");
  }
  // die erzeugte Karte traegt den Titel selbst; beim echten Bild bleibt er
  // fuer den Fall, dass es nicht laedt, darunter verborgen
  flaeche.append(h("div", { class: "mt-gen-text" }, [
    h("span", { class: "mt-gen-titel", text: titel }),
    jahr ? h("span", { class: "mt-gen-jahr", text: String(jahr) }) : null,
  ]));
  return flaeche;
}

function balken(st) {
  if (!st || !st.dauer) return null;
  var p = Math.min(100, Math.max(2, st.pos / st.dauer * 100));
  return h("div", { class: "mt-balken" }, [h("span", { style: "width:" + p.toFixed(1) + "%" })]);
}

// Fortschritt unten ins Bild legen
function mitBalken(flaeche, st) {
  var b = balken(st);
  if (b) flaeche.append(b);
  return flaeche;
}

// --- Karten -----------------------------------------------------------------
function posterKarte(eintrag, art) {
  var st = art === "film" ? stand(eintrag.id) : null;
  var unter = art === "film"
    ? (eintrag.jahr ? String(eintrag.jahr) : "")
    : staffelnText(eintrag.staffeln.length);
  return h("button", {
    type: "button", class: "mt-karte", "data-art": art, "data-id": eintrag.id,
    "aria-label": eintrag.titel + (eintrag.jahr ? " (" + eintrag.jahr + ")" : ""),
    onclick: function () { oeffneDetail(art, eintrag.id); },
  }, [
    mitBalken(bildflaeche(eintrag.titel, null, eintrag.poster, "poster"), st),
    h("span", { class: "mt-karte-info" }, [
      h("span", { class: "mt-karte-titel", text: eintrag.titel }),
      unter ? h("span", { class: "mt-karte-unter", text: unter }) : null,
    ]),
  ]);
}

// Weiterschauen: breite Karte, Klick spielt direkt weiter
function weiterKarte(w) {
  var titel, unter, bild, abspielen, detail;
  var st = stand(w.id);
  if (w.art === "film") {
    var f = filmVon(w.id);
    if (!f) return null;
    titel = f.titel; bild = f.fanart || f.poster;
    unter = st ? t("media.left", { zeit: minuten(st.dauer - st.pos) }) : "";
    abspielen = function () { spiele(f.id); };
    detail = function () { oeffneDetail("film", f.id); };
  } else {
    var s = serieVon(w.serie);
    var fo = s && s.folgen.find(function (x) { return x.id === w.id; });
    if (!fo) return null;
    titel = s.titel; bild = s.fanart || s.poster;
    unter = folgeKurz(fo) + (fo.titel ? " · " + fo.titel : "");
    abspielen = function () { spiele(fo.id); };
    detail = function () { oeffneDetail("serie", s.id); };
  }
  return h("div", { class: "mt-weiter" }, [
    h("button", {
      type: "button", class: "mt-karte mt-karte-breit", "data-id": w.id,
      "aria-label": t("media.continueAria", { titel: titel }), onclick: abspielen,
    }, [
      (function () {
        var b = mitBalken(bildflaeche(titel, null, bild, "breit"), st);
        b.append(h("span", { class: "mt-play-rund", "aria-hidden": "true" }));
        return b;
      })(),
      h("span", { class: "mt-karte-info" }, [
        h("span", { class: "mt-karte-titel", text: titel }),
        h("span", { class: "mt-karte-unter", text: unter }),
      ]),
    ]),
    h("div", { class: "mt-weiter-aktionen" }, [
      h("button", { type: "button", class: "mt-mini", text: t("media.details"), onclick: detail }),
      h("button", {
        type: "button", class: "mt-mini", text: t("media.remove"),
        onclick: function () { vergessen(w.id); },
      }),
    ]),
  ]);
}

// --- Reihen -----------------------------------------------------------------
// Rollstand und zuletzt gewaehlte Karte je Reihe (Schluessel: ihr Titel). Beides
// ueberlebt das Neuzeichnen: man kommt dorthin zurueck, wo man stand.
var reihenRolle = {}, reihenKarte = {};

function reihe(titel, karten, alle) {
  karten = karten.filter(Boolean);
  if (!karten.length) return null;
  var schiene = h("div", { class: "mt-schiene", "data-reihe": titel }, karten);
  function rolle(richtung) {
    schiene.scrollBy({ left: richtung * schiene.clientWidth * 0.85, behavior: "smooth" });
  }
  var zurueck = h("button", { type: "button", class: "mt-pfeil mt-pfeil-l", "aria-label": t("media.prev"), tabindex: "-1",
    onclick: function () { rolle(-1); } });
  var vor = h("button", { type: "button", class: "mt-pfeil mt-pfeil-r", "aria-label": t("media.next"), tabindex: "-1",
    onclick: function () { rolle(1); } });
  function pfeile() {
    zurueck.hidden = schiene.scrollLeft < 8;
    vor.hidden = schiene.scrollLeft + schiene.clientWidth > schiene.scrollWidth - 8;
  }
  schiene.addEventListener("scroll", function () {
    pfeile();
    if (schiene.isConnected) reihenRolle[titel] = schiene.scrollLeft;
  }, { passive: true });
  requestAnimationFrame(pfeile);
  return h("section", { class: "mt-reihe" }, [
    h("div", { class: "mt-reihe-kopf" }, [
      h("h2", { text: titel }),
      alle ? h("button", { type: "button", class: "mt-alle", text: t("media.showAll"), onclick: alle }) : null,
    ]),
    h("div", { class: "mt-schiene-rahmen" }, [zurueck, schiene, vor]),
  ]);
}

// --- Titelbild (Start) ------------------------------------------------------
function heroAuswahl() {
  var kand = daten.filme.map(function (f) { return { art: "film", e: f }; })
    .concat(daten.serien.map(function (s) { return { art: "serie", e: s }; }));
  // mit echtem Hintergrundbild zuerst, sonst die zuletzt hinzugekommenen
  var mitBild = kand.filter(function (k) { return k.e.fanart; });
  var basis = mitBild.length >= 3 ? mitBild : kand.slice().sort(function (a, b) { return b.e.hinzu - a.e.hinzu; }).slice(0, 24);
  // Tageszufall: dieselbe Auswahl ueber den Tag, morgen eine andere
  var tag = Math.floor(Date.now() / 86400000);
  return basis.map(function (k, i) { return { k: k, r: (hashVon(k.e.id) + tag * 7919 + i) % 997 }; })
    .sort(function (a, b) { return a.r - b.r; }).slice(0, 5).map(function (x) { return x.k; });
}

function heroFolie(k) {
  var e = k.e, film = k.art === "film";
  var st = film ? stand(e.id) : null;
  var folge = film ? null : serieWeiter(e);
  var weiter = film ? !!st : daten.weiter.some(function (w) { return w.serie === e.id; });
  var meta = film
    ? [e.jahr, st ? t("media.left", { zeit: minuten(st.dauer - st.pos) }) : null]
    : [e.jahr, staffelnText(e.staffeln.length), folgenText(e.folgen.length)];
  return h("div", { class: "mt-hero-folie" + (e.fanart ? "" : " mt-hero-ohne-bild") }, [
    bildflaeche(e.titel, null, e.fanart, "hero"),
    e.fanart ? null : h("div", { class: "mt-hero-cover", "aria-hidden": "true" }, [bildflaeche(e.titel, e.jahr, e.poster, "poster")]),
    h("div", { class: "mt-hero-text" }, [
      h("span", { class: "mt-hero-art", text: film ? t("media.film") : t("media.serie") }),
      h("h1", { class: "mt-hero-titel", text: e.titel }),
      h("p", { class: "mt-hero-meta", text: meta.filter(Boolean).join(" · ") }),
      e.inhalt ? h("p", { class: "mt-hero-beschreibung", text: e.inhalt }) : null,
      h("div", { class: "mt-hero-knoepfe" }, [
        h("button", {
          type: "button", class: "mt-knopf mt-knopf-play", "data-nav": "play",
          onclick: function () { spiele(film ? e.id : folge.id); },
        }, [h("span", { class: "mt-play-ico", "aria-hidden": "true" }),
          weiter ? t("media.resume") : (film ? t("media.play") : t("media.playFirst"))]),
        h("button", {
          type: "button", class: "mt-knopf mt-knopf-zweit", text: t("media.details"),
          onclick: function () { oeffneDetail(k.art, e.id); },
        }),
      ]),
    ]),
  ]);
}

function hero() {
  var auswahl = heroAuswahl();
  if (!auswahl.length) return null;
  var folien = auswahl.map(heroFolie);
  var punkte = h("div", { class: "mt-hero-punkte" });
  var aktiv = 0;
  function setze(i) {
    aktiv = (i + folien.length) % folien.length;
    folien.forEach(function (f, j) { f.classList.toggle("aktiv", j === aktiv); });
    Array.prototype.forEach.call(punkte.children, function (p, j) {
      p.setAttribute("aria-current", j === aktiv ? "true" : "false");
    });
  }
  folien.forEach(function (_, i) {
    if (folien.length > 1) punkte.append(h("button", {
      type: "button", class: "mt-hero-punkt", "aria-label": t("media.slide", { n: i + 1 }),
      onclick: function () { setze(i); starteTakt(); },
    }));
  });
  var box = h("section", { class: "mt-hero" }, folien.concat([punkte]));
  function starteTakt() {
    clearInterval(heroTakt);
    if (folien.length > 1) heroTakt = setInterval(function () {
      // nicht weiterblaettern, solange man darauf zeigt oder darin steht
      if (box.matches(":hover, :focus-within")) return;
      setze(aktiv + 1);
    }, 9000);
  }
  setze(0);
  starteTakt();
  return box;
}

// --- Bereiche ---------------------------------------------------------------
function leer() {
  // Zugang "nur Media" (keine Ordnerliste): die Ordner legt der Admin fest
  if (!el.ordnerPanel) return h("div", { class: "mt-leer" }, [
    h("img", { src: BASE_URL + "/static/img/media.svg", alt: "", width: "72", height: "72" }),
    h("h2", { text: t("media.empty") }),
    h("p", { text: t("media.emptyOnly") }),
  ]);
  var dateien = h("button", { type: "button", class: "mt-knopf mt-knopf-play", "data-nav": "play", text: t("media.toFiles"),
    onclick: function () { zeige("page"); } });
  return h("div", { class: "mt-leer" }, [
    h("img", { src: BASE_URL + "/static/img/media.svg", alt: "", width: "72", height: "72" }),
    h("h2", { text: t("media.empty") }),
    h("p", { text: t("media.emptyHint") }),
    dateien,
  ]);
}

function startSeite() {
  var teile = [hero()];
  teile.push(reihe(t("media.row.continue"), daten.weiter.map(weiterKarte)));
  var neu = daten.filme.map(function (f) { return { art: "film", e: f }; })
    .concat(daten.serien.map(function (s) { return { art: "serie", e: s }; }))
    .sort(function (a, b) { return b.e.hinzu - a.e.hinzu; }).slice(0, 20);
  teile.push(reihe(t("media.row.new"), neu.map(function (k) { return posterKarte(k.e, k.art); })));
  if (daten.filme.length) teile.push(reihe(t("media.films"), daten.filme.slice(0, 40).map(function (f) { return posterKarte(f, "film"); }),
    function () { wechsle("filme"); }));
  if (daten.serien.length) teile.push(reihe(t("media.series"), daten.serien.slice(0, 40).map(function (s) { return posterKarte(s, "serie"); }),
    function () { wechsle("serien"); }));
  return teile;
}

var SORTEN = [["titel", t("media.sort.az")], ["neu", t("media.row.new")], ["jahr", t("media.sort.year")]];

function sortiert(liste) {
  var l = liste.slice();
  if (zustand.sort === "neu") l.sort(function (a, b) { return b.hinzu - a.hinzu; });
  else if (zustand.sort === "jahr") l.sort(function (a, b) { return (b.jahr || 0) - (a.jahr || 0); });
  return l;   // "titel": kommt schon so vom Server
}

function raster(titel, liste, art, mitSort) {
  var kopf = h("div", { class: "mt-raster-kopf" }, [
    h("h2", { text: titel }),
    h("span", { class: "mt-anzahl", text: String(liste.length) }),
  ]);
  if (mitSort) {
    var gruppe = h("div", { class: "mt-sort", role: "group", "aria-label": t("media.sort") });
    SORTEN.forEach(function (s) {
      gruppe.append(h("button", {
        type: "button", class: "mt-chip", text: s[1], "aria-pressed": String(zustand.sort === s[0]), "data-nav": "sort:" + s[0],
        onclick: function () { zustand.sort = s[0]; male(); },
      }));
    });
    kopf.append(gruppe);
  }
  if (!liste.length) return [kopf, h("p", { class: "mt-hinweis", text: t("media.noHits") })];
  return [kopf, h("div", { class: "mt-raster" }, sortiert(liste).map(function (e) {
    return posterKarte(e, e.folgen ? "serie" : art);
  }))];
}

function sucheSeite() {
  var q = zustand.suche.toLowerCase();
  var treffer = daten.filme.filter(function (f) { return f.titel.toLowerCase().indexOf(q) !== -1; })
    .concat(daten.serien.filter(function (s) {
      return s.titel.toLowerCase().indexOf(q) !== -1
        || s.folgen.some(function (f) { return f.titel && f.titel.toLowerCase().indexOf(q) !== -1; });
    }));
  return raster(t("media.searchFor", { q: zustand.suche }), treffer, "film", false);
}

// --- Detail -----------------------------------------------------------------
function zurueckKnopf() {
  return h("button", { type: "button", class: "mt-zurueck", onclick: schliesseDetail }, [
    h("span", { "aria-hidden": "true", text: "‹" }), t("media.back"),
  ]);
}

function detailKopf(e, art, knoepfe, meta) {
  return h("section", { class: "mt-detail-kopf" }, [
    bildflaeche(e.titel, null, e.fanart, "hero"),
    h("div", { class: "mt-detail-inhalt" }, [
      zurueckKnopf(),
      h("div", { class: "mt-detail-zeile" }, [
        h("div", { class: "mt-detail-poster" }, [bildflaeche(e.titel, e.jahr, e.poster, "poster")]),
        h("div", { class: "mt-detail-text" }, [
          h("span", { class: "mt-hero-art", text: art }),
          h("h1", { class: "mt-hero-titel", text: e.titel }),
          h("p", { class: "mt-hero-meta", text: meta.filter(Boolean).join(" · ") }),
          e.inhalt ? h("p", { class: "mt-detail-beschreibung", text: e.inhalt }) : null,
          h("div", { class: "mt-hero-knoepfe" }, knoepfe),
        ]),
      ]),
    ]),
  ]);
}

function filmDetail(f) {
  var st = stand(f.id);
  var knoepfe = [
    h("button", { type: "button", class: "mt-knopf mt-knopf-play", "data-nav": "play", onclick: function () { spiele(f.id); } },
      [h("span", { class: "mt-play-ico", "aria-hidden": "true" }), st ? t("media.resume") : t("media.play")]),
  ];
  if (st) knoepfe.push(h("button", {
    type: "button", class: "mt-knopf mt-knopf-zweit", text: t("media.fromStart"),
    onclick: function () { spiele(f.id, 0); },
  }));
  knoepfe.push(korrekturKnopf("film", f));
  var meta = [f.jahr, groesse(f.groesse), st ? t("media.left", { zeit: minuten(st.dauer - st.pos) }) : null];
  var kopf = detailKopf(f, t("media.film"), knoepfe, meta);
  if (st) kopf.querySelector(".mt-detail-text").append(balken(st));
  return [kopf];
}

function serieDetail(s) {
  var weiter = serieWeiter(s);
  var angefangen = daten.weiter.some(function (w) { return w.serie === s.id; });
  if (zustand.staffel === null || s.staffeln.indexOf(zustand.staffel) === -1) zustand.staffel = weiter.staffel;
  var knoepfe = [
    h("button", { type: "button", class: "mt-knopf mt-knopf-play", "data-nav": "play", onclick: function () { spiele(weiter.id); } },
      [h("span", { class: "mt-play-ico", "aria-hidden": "true" }),
        angefangen ? t("media.continueWith", { folge: folgeKurz(weiter) }) : t("media.playFirst")]),
  ];
  knoepfe.push(korrekturKnopf("serie", s));
  var meta = [s.jahr, staffelnText(s.staffeln.length), folgenText(s.folgen.length)];
  var teile = [detailKopf(s, t("media.serie"), knoepfe, meta)];

  var leiste = h("div", { class: "mt-staffeln", role: "tablist", "aria-label": t("media.seasonsAria") });
  s.staffeln.forEach(function (n) {
    leiste.append(h("button", {
      type: "button", class: "mt-chip", role: "tab", text: t("media.season", { n: n }), "data-nav": "staffel:" + n,
      "aria-selected": String(n === zustand.staffel),
      onclick: function () { zustand.staffel = n; male(); },
    }));
  });
  var liste = h("ol", { class: "mt-folgen" });
  s.folgen.filter(function (f) { return f.staffel === zustand.staffel; }).forEach(function (f) {
    var st = stand(f.id);
    liste.append(h("li", null, [h("button", {
      type: "button", class: "mt-folge" + (f.id === weiter.id && angefangen ? " mt-folge-weiter" : ""), "data-nav": f.id,
      onclick: function () { spiele(f.id); },
    }, [
      h("span", { class: "mt-folge-nr", text: f.folge != null ? String(f.folge) : "•" }),
      h("span", { class: "mt-folge-text" }, [
        h("span", { class: "mt-folge-titel", text: f.titel || (f.folge ? t("media.episode", { n: f.folge }) : t("media.episodeNoNr")) }),
        h("span", { class: "mt-folge-unter", text: folgeKurz(f) + (st ? " · " + t("media.leftLower", { zeit: minuten(st.dauer - st.pos) }) : "") }),
        balken(st),
      ]),
      h("span", { class: "mt-play-rund mt-play-klein", "aria-hidden": "true" }),
    ])]));
  });
  teile.push(h("section", { class: "mt-detail-folgen" }, [s.staffeln.length > 1 ? leiste : null, liste]));
  return teile;
}

// --- Zeichnen ---------------------------------------------------------------
// ohneFokus: der Aufrufer setzt den Fokus selbst (sonst rollte die Rettung
// unten die Seite an eine andere Stelle als die gewuenschte)
function male(ohneFokus) {
  clearInterval(heroTakt);
  if (!daten) return;
  // Fokus merken: das Neuzeichnen ersetzt die Knoepfe, mit der Fernbedienung
  // stuende man danach im Nichts
  var vorher = document.activeElement;
  var warDrin = vorher && el.inhalt.contains(vorher);
  var navKey = warDrin ? navSchluessel(vorher) : null;
  var platz = warDrin ? reihenPlatz(vorher) : null;
  var teile;
  var nichts = !daten.filme.length && !daten.serien.length;
  if (zustand.detail) {
    var d = zustand.detail;
    var e = d.art === "film" ? filmVon(d.id) : serieVon(d.id);
    if (!e) { zustand.detail = null; wahl = null; return male(); }
    teile = wahl ? wahlSeite(e) : (d.art === "film" ? filmDetail(e) : serieDetail(e));
  } else if (nichts) {
    teile = [leer()];
  } else if (zustand.suche) {
    teile = sucheSeite();
  } else if (zustand.bereich === "filme") {
    teile = raster(t("media.films"), daten.filme, "film", true);
  } else if (zustand.bereich === "serien") {
    teile = raster(t("media.series"), daten.serien, "serie", true);
  } else {
    teile = startSeite();
  }
  if (!el.ordnerPanel) teile.push(tmdbHinweis());
  el.inhalt.replaceChildren.apply(el.inhalt, teile.filter(Boolean));
  el.inhalt.querySelectorAll(".mt-schiene").forEach(function (s) {
    if (reihenRolle[s.dataset.reihe]) s.scrollLeft = reihenRolle[s.dataset.reihe];
  });
  el.inhalt.classList.toggle("mt-mit-detail", !!zustand.detail);
  document.querySelectorAll("#media .mt-tab").forEach(function (tab) {
    var an = !zustand.detail && !zustand.suche && tab.dataset.mtTab === zustand.bereich;
    if (an) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current");
  });
  ordnerMalen();
  if (warDrin && !ohneFokus) {
    fokus(anPlatz(platz, navKey) || findeNav(navKey) || startElement());
  }
  document.dispatchEvent(new CustomEvent("relay:media"));
}

// Was rollt? Media rollt in sich selbst (nicht in <main> wie die anderen
// Ansichten) — mit OverlayScrollbars im Viewport, den die Leiste hineinbaut.
var leiste = null;
function rollbereich() {
  var vp = leiste && leiste.elements ? leiste.elements().viewport : null;
  return vp || document.getElementById("media");
}

function leisteAnbringen(sec) {
  leiste = rollleiste(sec, "os-theme-media");
  if (!leiste) return;
  // Die Leiste beginnt unter der Kopfzeile (index.css). Deren Hoehe haengt an
  // Breite und Kamera-Aussparung, darum gemessen statt fest eingetragen.
  var kopf = sec.querySelector(".mt-kopf");
  new ResizeObserver(function () {
    if (kopf.offsetHeight) sec.style.setProperty("--mt-kopf-hoehe", kopf.offsetHeight + "px");
  }).observe(kopf);
}

function rolleNachOben() {
  var main = rollbereich();
  if (main) main.scrollTop = 0;
}

function wechsle(bereich) {
  zustand.bereich = bereich;
  zustand.detail = null;
  zustand.suche = "";
  if (el.suche) el.suche.value = "";
  male();
  rolleNachOben();
}

var rueckRolle = 0, rueckIndex = -1;
function oeffneDetail(art, id) {
  var main = rollbereich();
  if (!zustand.detail) {
    rueckRolle = main ? main.scrollTop : 0;
    // dieselbe Karte kann in mehreren Reihen stehen — die Stelle merken
    rueckIndex = Array.prototype.indexOf.call(el.inhalt.querySelectorAll(".mt-karte"), document.activeElement);
  }
  zustand.detail = { art: art, id: id };
  zustand.staffel = null;
  male();
  rolleNachOben();
  var play = el.inhalt.querySelector(".mt-knopf-play");
  if (play) play.focus({ preventScroll: true });
}

function schliesseDetail() {
  var id = zustand.detail && zustand.detail.id;
  zustand.detail = null;
  wahl = null;
  male(true);
  var main = rollbereich();
  if (main) main.scrollTop = rueckRolle;
  // Fokus zurueck auf die Karte, von der man kam (Fernbedienung)
  var karten = el.inhalt.querySelectorAll(".mt-karte");
  var karte = karten[rueckIndex] && karten[rueckIndex].dataset.id === id ? karten[rueckIndex]
    : (id && el.inhalt.querySelector('.mt-karte[data-id="' + CSS.escape(id) + '"]'));
  if (karte) karte.focus({ preventScroll: true });
}

// --- TMDB-Treffer korrigieren (nur Admins) ----------------------------------
// Eine Unterseite der Detailansicht: Suchfeld, Trefferliste als Poster,
// "Automatisch" und "Kein Poster". Die Wahl gilt fuer alle Nutzer.
var wahl = null;   // { art, id, q, treffer, stand, laedt, fehler }

function korrekturKnopf(art, e) {
  if (!daten.tmdb || !daten.tmdb.korrigieren) return null;
  return h("button", {
    type: "button", class: "mt-knopf mt-knopf-zweit", "data-nav": "tmdb", text: t("media.tmdbChange"),
    onclick: function () { oeffneWahl(art, e); },
  });
}

// das Jahr aus dem Dateinamen — so steht der Titel im TMDB-Schluessel
function namensJahr(e) { return e.namensJahr !== undefined ? e.namensJahr : e.jahr; }
function wahlEintrag() { return wahl && (wahl.art === "film" ? filmVon(wahl.id) : serieVon(wahl.id)); }

function oeffneWahl(art, e) {
  wahl = { art: art, id: e.id, q: e.titel, treffer: null, stand: null, laedt: true, fehler: null };
  male(true);
  rolleNachOben();
  fokus(findeNav("wahl-zurueck"));
  wahlSuchen(e.titel, true);
}

function schliesseWahl() {
  wahl = null;
  male(true);
  rolleNachOben();
  fokus(findeNav("tmdb") || startElement());
}

function wahlSuchen(q, mitJahr) {
  var w = wahl, e = wahlEintrag();
  if (!w || !e) return;
  var imFeld = document.activeElement && document.activeElement.id === "mt-wahl-q";
  w.q = q; w.laedt = true; w.fehler = null;
  male(true);
  if (imFeld) fokus(document.getElementById("mt-wahl-q"));
  var nj = namensJahr(e);
  var qs = new URLSearchParams({ art: w.art, q: q, titel: e.titel, namensJahr: nj || "", jahr: mitJahr && nj ? nj : "" });
  fetch(BASE_URL + "/mediathek/tmdb-suche?" + qs, { credentials: "same-origin", headers: { "X-Requested-With": "fetch" } })
    .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
    .then(function (d) {
      if (wahl !== w) return;
      w.treffer = d.treffer; w.stand = d.stand; w.laedt = false;
      male(true);
      if (!imFeld) fokus(el.inhalt.querySelector(".mt-wahl-karte") || document.getElementById("mt-wahl-q"));
      else fokus(document.getElementById("mt-wahl-q"));
    })
    .catch(function () {
      if (wahl !== w) return;
      w.laedt = false; w.fehler = "suche";
      male(true);
    });
}

function wahlWaehlen(wert) {
  var w = wahl, e = wahlEintrag();
  if (!w || !e) return;
  post("/mediathek/tmdb-wahl", { art: w.art, titel: e.titel, namensJahr: namensJahr(e) || "", tmdb: wert })
    .then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      wahl = null;
      return lade(true);
    })
    .then(function () { rolleNachOben(); fokus(findeNav("tmdb") || startElement()); })
    .catch(function () {
      if (wahl !== w) return;
      w.fehler = "speichern";
      male(true);
    });
}

function wahlSeite(e) {
  var w = wahl;
  var aktuell = function (id) {
    return w.stand && (w.stand.status === "ok" || w.stand.status === "wahl") && w.stand.id === id;
  };
  var status = null;
  if (w.laedt) status = t("media.tmdbLoading");
  else if (w.fehler === "suche") status = t("media.tmdbErr");
  else if (w.fehler === "speichern") status = t("media.tmdbSaveErr");
  else if (w.treffer && !w.treffer.length) status = t("media.tmdbNoHits");
  var karten = (w.laedt || !w.treffer) ? [] : w.treffer.map(function (tr) {
    var an = aktuell(tr.id);
    return h("button", {
      type: "button", class: "mt-karte mt-wahl-karte" + (an ? " mt-wahl-an" : ""), "data-nav": "wahl:" + tr.id,
      "aria-current": an ? "true" : null,
      "aria-label": tr.titel + (tr.jahr ? " (" + tr.jahr + ")" : "") + (an ? " – " + t("media.tmdbCurrent") : ""),
      onclick: function () { wahlWaehlen(String(tr.id)); },
    }, [
      bildflaeche(tr.titel, tr.jahr, tr.poster ? BASE_URL + "/mediathek/tmdb-vorschau" + tr.poster : null, "poster"),
      h("span", { class: "mt-karte-info" }, [
        h("span", { class: "mt-karte-titel", text: tr.titel }),
        h("span", { class: "mt-karte-unter", text: [tr.jahr, tr.original].filter(Boolean).join(" · ") }),
        an ? h("span", { class: "mt-wahl-aktuell", text: t("media.tmdbCurrent") }) : null,
      ]),
    ]);
  });
  var aus = w.stand && w.stand.status === "aus";
  return [h("section", { class: "mt-wahl" }, [
    h("button", { type: "button", class: "mt-zurueck", "data-nav": "wahl-zurueck", onclick: schliesseWahl }, [
      h("span", { "aria-hidden": "true", text: "‹" }), t("media.back"),
    ]),
    h("h2", { class: "mt-wahl-titel", text: t("media.tmdbPickTitle", { titel: e.titel }) }),
    h("p", { class: "mt-wahl-hinweis", text: t("media.tmdbPickHint") }),
    h("form", {
      class: "mt-wahl-suche", role: "search",
      onsubmit: function (ev) {
        ev.preventDefault();
        var q = ev.target.elements.q.value.trim();
        if (q) wahlSuchen(q, false);
      },
    }, [
      h("input", {
        type: "search", name: "q", id: "mt-wahl-q", class: "mt-wahl-feld", value: w.q, autocomplete: "off",
        "aria-label": t("media.tmdbSearchAria"), "data-eigen-enter": "1",
      }),
      h("button", { type: "submit", class: "mt-knopf mt-knopf-zweit", "data-nav": "wahl-suchen", text: t("media.tmdbSearch") }),
      h("span", { class: "mt-wahl-trenner", "aria-hidden": "true" }),
      h("button", {
        type: "button", class: "mt-knopf mt-knopf-zweit", "data-nav": "wahl-auto", text: t("media.tmdbAuto"),
        onclick: function () { wahlWaehlen("auto"); },
      }),
      h("button", {
        type: "button", class: "mt-knopf mt-knopf-zweit" + (aus ? " mt-wahl-an" : ""), "data-nav": "wahl-aus",
        "aria-pressed": String(!!aus), text: t("media.tmdbNone"),
        onclick: function () { wahlWaehlen("aus"); },
      }),
    ]),
    status ? h("p", { class: "mt-hinweis", role: "status", text: status }) : null,
    karten.length ? h("div", { class: "mt-raster mt-wahl-raster" }, karten) : null,
  ])];
}

// --- Ordnerliste im Kopf ----------------------------------------------------
function ordnerMalen() {
  var p = el.ordnerPanel;
  if (!p || !daten) return;
  var kinder = [h("div", { class: "profil-abschnitt", text: t("media.folders") })];
  if (!daten.ordner.length) {
    kinder.push(h("p", { class: "mt-ordner-leer", text: t("media.foldersNone") }));
  }
  daten.ordner.forEach(function (o) {
    kinder.push(h("div", { class: "mt-ordner-zeile" }, [
      h("span", { class: "mt-ordner-name" }, [
        h("span", { text: o.label }),
        h("small", { text: (o.kind === "filme" ? t("media.films") : t("media.series")) + " · " + (o.src === "lib" ? t("media.srcLib") : t("media.srcOwn")) }),
      ]),
      h("button", {
        type: "button", class: "iconbtn", "data-tip": t("media.unmark"), "aria-label": t("media.unmark"),
        onclick: function () {
          zuordnen(o.src, o.folder, "").then(function () { lade(true); });
        },
      }, [h("img", { src: BASE_URL + "/static/img/delete.svg", alt: "", width: "16", height: "16" })]),
    ]));
  });
  kinder.push(tmdbHinweis());
  p.replaceChildren.apply(p, kinder.filter(Boolean));
}

// TMDB verlangt einen sichtbaren Hinweis, wenn seine Daten genutzt werden: in
// der Ordnerliste, ohne sie (Zugang "nur Media") am Ende der Seite
function tmdbHinweis() {
  if (!daten.tmdb || !daten.tmdb.aktiv) return null;
  return h("p", { class: "mt-tmdb-hinweis" }, [
    h("span", { text: t("media.tmdbNote") }), " ", h("span", { lang: "en", text: t("media.tmdbLegal") }),
  ]);
}

// --- Server -----------------------------------------------------------------
function post(pfad, felder, keepalive) {
  var kopf = schreibKopf({ "Content-Type": "application/x-www-form-urlencoded" });
  return fetch(BASE_URL + pfad, {
    method: "POST", credentials: "same-origin", headers: kopf, keepalive: !!keepalive,
    body: new URLSearchParams(felder).toString(),
  });
}

export function zuordnen(src, folder, kind) {
  return post("/mediathek/ordner", { src: src, folder: folder, kind: kind || "" }).then(function (r) {
    if (!r.ok) throw new Error(String(r.status));
    // der Katalog ist ueberholt: beim naechsten Oeffnen neu holen
    if (daten) daten.veraltet = true;
  });
}

function vergessen(id) {
  delete daten.fortschritt[id];
  daten.weiter = daten.weiter.filter(function (w) { return w.id !== id; });
  male();
  post("/mediathek/vergessen", { item: id });
}

function lade(neu) {
  if (laedt) return laedt;
  if (daten && !neu && !daten.veraltet) { male(); return Promise.resolve(); }
  laedt = fetch(BASE_URL + "/mediathek/katalog", { credentials: "same-origin", headers: { "X-Requested-With": "fetch" } })
    .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
    .then(function (d) { daten = d; male(); nachladenPlanen(); })
    .catch(function () {
      el.inhalt.replaceChildren(h("div", { class: "mt-leer" }, [
        h("h2", { text: t("media.loadErr") }),
        h("button", { type: "button", class: "mt-knopf mt-knopf-zweit", text: t("media.retry"),
          onclick: function () { lade(true); } }),
      ]));
    })
    .finally(function () { laedt = null; });
  return laedt;
}

// Solange TMDB im Hintergrund noch Titel nachschlaegt (tmdb.offen > 0), den
// Katalog alle paar Sekunden still neu holen. Neu gezeichnet wird nur alle
// paar Runden und am Ende — jedes Neuzeichnen setzt das Titelbild zurueck.
var nachTakt = null;
var nachRunde = 0;
function nachladenPlanen() {
  clearTimeout(nachTakt);
  if (!daten || !daten.tmdb || !daten.tmdb.offen) { nachRunde = 0; return; }
  if (nachRunde > 150) return;          // ~10 Minuten; danach beim naechsten Oeffnen
  nachTakt = setTimeout(function () {
    var sec = document.getElementById("media");
    if (!sec || sec.hidden) { daten.veraltet = true; nachRunde = 0; return; }
    nachRunde++;
    fetch(BASE_URL + "/mediathek/katalog", { credentials: "same-origin", headers: { "X-Requested-With": "fetch" } })
      .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(function (d) {
        var fertig = !d.tmdb || !d.tmdb.offen;
        daten = d;
        if (!spielt && (fertig || nachRunde % 5 === 0)) {
          var rb = rollbereich();
          var oben = rb ? rb.scrollTop : 0;
          male();
          if (rb) rb.scrollTop = oben;
        }
        nachladenPlanen();
      })
      .catch(function () { nachRunde = 0; });
  }, 4000);
}

// --- Player -----------------------------------------------------------------
var spielt = null;        // { id, titel, unter, naechste }
var letzteMeldung = 0;
var naechsteTakt = null;

function finde(id) {
  var f = filmVon(id);
  if (f) return { id: id, src: f.src, titel: f.titel, unter: f.jahr ? String(f.jahr) : "", naechste: null };
  for (var i = 0; i < daten.serien.length; i++) {
    var s = daten.serien[i];
    var j = s.folgen.findIndex(function (x) { return x.id === id; });
    if (j !== -1) {
      var fo = s.folgen[j];
      return {
        id: id, src: fo.src, titel: s.titel,
        unter: folgeKurz(fo) + (fo.titel ? " · " + fo.titel : ""),
        naechste: s.folgen[j + 1] || null,
      };
    }
  }
  return null;
}

function standMelden(sofort) {
  if (!spielt) return;
  var v = el.video;
  if (!v.duration || !isFinite(v.duration)) return;
  var jetzt = Date.now();
  if (!sofort && jetzt - letzteMeldung < 10000) return;
  letzteMeldung = jetzt;
  var pos = v.currentTime, dauer = v.duration;
  // lokal mitfuehren, damit "Weiterschauen" ohne neuen Abruf stimmt
  var ende = dauer - pos < Math.min(120, dauer * 0.03);
  if (ende) delete daten.fortschritt[spielt.id];
  else if (pos >= 30) daten.fortschritt[spielt.id] = { pos: pos, dauer: dauer };
  post("/mediathek/stand", { item: spielt.id, pos: pos.toFixed(1), dauer: dauer.toFixed(1) }, true);
}

function spiele(id, ab) {
  var tr = finde(id);
  if (!tr) return;
  // wohin nach dem Schliessen? (die Ansicht wird dann neu gezeichnet)
  if (!spielt) vorPlayer = navSchluessel(document.activeElement);
  clearInterval(naechsteTakt);
  sprungVerwerfen();
  el.naechste.hidden = true;
  el.fehler.hidden = true;
  spielt = tr;
  el.titel.textContent = tr.titel;
  el.unter.textContent = tr.unter;
  var st = stand(id);
  var start = ab === 0 ? 0 : (st ? Math.max(0, st.pos - 5) : 0);
  el.video.src = tr.src;
  // Sprung erst, wenn die Laenge bekannt ist — vorher ignoriert der Browser ihn
  if (start) el.video.addEventListener("loadedmetadata", function () {
    if (start < el.video.duration) el.video.currentTime = start;
  }, { once: true });
  el.player.classList.toggle("mt-tasten", perTaste);
  el.video.controls = !perTaste;
  el.player.hidden = false;
  document.body.classList.add("mt-spielt");
  el.video.play().catch(function () { /* Autoplay verweigert: Nutzer drueckt selbst */ });
  // Fokus in den Player: sonst bliebe der Knopf dahinter gewaehlt
  el.player.focus({ preventScroll: true });
}

var vorPlayer = null;
function schliessePlayer() {
  if (!spielt) return;
  standMelden(true);
  clearInterval(naechsteTakt);
  sprungVerwerfen();
  if (document.fullscreenElement) document.exitFullscreen().catch(function () {});
  el.video.pause();
  el.video.removeAttribute("src");
  el.video.load();
  el.player.hidden = true;
  document.body.classList.remove("mt-spielt");
  // Aus einer Karte oder Folge gestartet: zur zuletzt gesehenen (nach
  // "naechste Folge" ist das eine andere), sonst zurueck auf "Abspielen"
  var key = vorPlayer === "play" ? vorPlayer : spielt.id;
  spielt = null;
  // Weiterschauen neu ordnen: der gerade gesehene Titel kommt nach vorn
  lade(true).then(function () { fokus(findeNav(key) || startElement()); });
}

function amEnde() {
  standMelden(true);
  if (!spielt || !spielt.naechste) return;
  var n = spielt.naechste, sek = 8;
  el.naechsteTitel.textContent = folgeKurz(n) + (n.titel ? " · " + n.titel : "");
  el.naechsteSek.textContent = String(sek);
  el.naechste.hidden = false;
  el.naechsteLos.focus();
  naechsteTakt = setInterval(function () {
    sek -= 1;
    el.naechsteSek.textContent = String(sek);
    if (sek <= 0) { clearInterval(naechsteTakt); spiele(n.id, 0); }
  }, 1000);
}

// --- Tastatur / Fernbedienung -----------------------------------------------
// Ziel: alles mit Pfeilen, OK und Zurueck bedienbar — eine TV-Fernbedienung
// (HDMI-CEC) liefert genau diese Tasten, dazu Mediatasten. Keine Maus noetig.
//
//   Pfeile   hoch/runter von Zeile zu Zeile (ZEILEN: Kopf, Titelbild, Reihen,
//            Staffeln, Folgen ...), links/rechts innerhalb der Zeile. Jede Reihe
//            merkt sich ihre Karte. Am Rand des Titelbilds blaettern links/rechts.
//   OK       = Enter, loest den Knopf aus (Browser-Standard)
//   gehalten Pfeile laufen weiter; OK und Zurueck wirken nur einmal
//   Zurueck  Escape, Backspace (ausser beim Tippen), BrowserBack/GoBack:
//            Player -> Menue -> Detail -> Suche -> Bereiche im Kopf -> Startseite
//   Player   OK/Leertaste/Play-Pause, links/rechts 10 s, Spultasten 30 s,
//            hoch/runter zeigt die Anzeige, Stopp schliesst, "Weiter" = naechste Folge
// Zuletzt per Taste bedient? Dann startet der Player gleich mit der eigenen
// Anzeige statt der Maus-Leiste des Browsers.
var perTaste = false;
function setzePerTaste(an) {
  if (perTaste === an) return;
  perTaste = an;
  document.body.classList.toggle("mt-fern", an);   // Mauszeiger weg (index.css)
}
// Rollt der Inhalt unter dem ruhenden Zeiger, meldet Chrome ein mousemove ohne
// Bewegung — das ist keine Maus-Bedienung
function mausRuht(e) { return e.type === "mousemove" && !e.movementX && !e.movementY; }
document.addEventListener("keydown", function () { setzePerTaste(true); }, true);
document.addEventListener("pointerdown", function () { setzePerTaste(false); }, true);
document.addEventListener("mousemove", function (e) { if (!mausRuht(e)) setzePerTaste(false); }, { capture: true, passive: true });

var RICHTUNG = { ArrowLeft: "l", ArrowRight: "r", ArrowUp: "o", ArrowDown: "u" };
var ZURUECK = ["Escape", "Backspace", "BrowserBack", "GoBack"];

// sichtbares Element zu einem Schluessel (data-nav oder Karten-id)
function findeNav(key) {
  if (!key) return null;
  var q = '[data-nav="' + CSS.escape(key) + '"], .mt-karte[data-id="' + CSS.escape(key) + '"]';
  return Array.prototype.find.call(el.inhalt.querySelectorAll(q), sichtbar) || null;
}

function navSchluessel(e) {
  if (!e || !e.dataset) return null;
  return e.dataset.nav || e.dataset.id || null;
}

// sofort: ohne weiches Rollen — bei gehaltener Taste kaeme es nicht hinterher
function fokus(e, wie, sofort) {
  if (!e) return;
  e.focus({ preventScroll: true });
  e.scrollIntoView({ block: wie || "nearest", inline: "nearest", behavior: sofort ? "auto" : "smooth" });
}

// Womit faengt man an? Abspielen im Titelbild/Detail, sonst die erste Karte
function startElement() {
  return el.inhalt.querySelector(".mt-hero-folie.aktiv .mt-knopf-play, .mt-detail-kopf .mt-knopf-play")
    || el.inhalt.querySelector(".mt-karte, .mt-folge, .mt-knopf, button")
    || document.querySelector('#media .mt-tab[aria-current]');
}

function sichtbar(e) {
  if (e.disabled || e.tabIndex < 0 || e.closest("[hidden]")) return false;
  if (e.checkVisibility) return e.checkVisibility({ visibilityProperty: true, opacityProperty: false });
  return e.getClientRects().length > 0;
}

// Die Zeilen der Ansicht, in der Reihenfolge des Dokuments. Hoch/runter geht
// immer zur Nachbarzeile — nicht nach Pixeln: waehrend des weichen Rollens und
// unter dem klebenden Kopf stimmen die Abstaende nicht. "Alle anzeigen" ist
// keine Zeile: es fuehrt dorthin, wohin auch die Bereiche im Kopf fuehren.
var ZEILEN = ".mt-kopf, .mt-hero-folie.aktiv .mt-hero-knoepfe, .mt-detail-kopf .mt-hero-knoepfe, .mt-zurueck, "
  + ".mt-schiene, .mt-sort, .mt-raster, .mt-staffeln, .mt-folgen, .mt-wahl-suche, .mt-leer";

function liste(wurzel, q) { return Array.prototype.filter.call(wurzel.querySelectorAll(q), sichtbar); }

function elemente(zeile) {
  if (zeile.matches("button")) return sichtbar(zeile) ? [zeile] : [];
  return liste(zeile, "button, input").filter(function (e) { return !e.closest(".menu-panel"); });
}

// Start | Filme | Serien: der Knopf des offenen Bereichs
function bereichTab() {
  return document.querySelector('#media .mt-tab[data-mt-tab="' + zustand.bereich + '"]');
}

// Womit betritt man eine Zeile?
function einstieg(zeile) {
  if (zeile.matches(".mt-schiene")) return karteIn(zeile, reihenKarte[zeile.dataset.reihe]) || zeile.querySelector(".mt-karte");
  if (zeile.matches(".mt-kopf")) return bereichTab();
  return zeile.querySelector('[aria-selected="true"], [aria-pressed="true"].mt-chip, .mt-folge-weiter') || elemente(zeile)[0];
}

function karteIn(schiene, id) {
  return id ? schiene.querySelector('.mt-karte[data-id="' + CSS.escape(id) + '"]') : null;
}

// Wo in welcher Reihe steht e? Nach dem Neuzeichnen fuehrt anPlatz dorthin
// zurueck — ist die Karte weg ("Entfernen"), auf die, die nachgerueckt ist.
function reihenPlatz(e) {
  var schiene = e.closest(".mt-schiene");
  if (!schiene) return null;
  return {
    reihe: schiene.dataset.reihe,
    nr: Array.prototype.findIndex.call(schiene.children, function (k) { return k.contains(e); }),
  };
}
function anPlatz(platz, id) {
  var schiene = platz && el.inhalt.querySelector('.mt-schiene[data-reihe="' + CSS.escape(platz.reihe) + '"]');
  if (!schiene) return null;
  var karten = schiene.querySelectorAll(".mt-karte");
  return karteIn(schiene, id) || karten[Math.min(platz.nr, karten.length - 1)] || null;
}

// Schein um die gewaehlte Karte (index.css, .mt-karte::before): ihr eigenes
// Bild, weichgezeichnet; ohne Bild der Farbton der erzeugten Titelkarte.
function schein(karte) {
  var flaeche = karte.querySelector(".mt-bild");
  var img = flaeche.querySelector("img");
  karte.style.setProperty("--h", flaeche.style.getPropertyValue("--h"));
  if (img) karte.style.setProperty("--schein", "url(" + JSON.stringify(img.src) + ")");
  else karte.style.removeProperty("--schein");
}

// Naechstes Element INNERHALB einer Zeile (Raster, umbrochene Knoepfe): in der
// Bewegungsachse der geringste Abstand, bevorzugt was quer dazu ueberlappt.
function naechstes(von, r, kandidaten) {
  var a = von.getBoundingClientRect();
  var beste = null, wert = Infinity;
  var quer = r === "o" || r === "u";
  kandidaten.forEach(function (k) {
    if (k === von) return;
    var b = k.getBoundingClientRect();
    var weg = r === "r" ? b.left - a.right : r === "l" ? a.left - b.right : r === "u" ? b.top - a.bottom : a.top - b.bottom;
    // die gewaehlte Karte ist vergroessert und ragt etwas ueber die Nachbarn
    if (weg < -0.5 * (quer ? Math.min(a.height, b.height) : Math.min(a.width, b.width))) return;
    var ueberlappt = quer ? Math.min(a.right, b.right) - Math.max(a.left, b.left)
      : Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (!quer && ueberlappt <= 0) return;    // seitlich nie in eine andere Zeile
    var versatz = quer ? Math.abs((b.left + b.right) - (a.left + a.right)) / 2 : 0;
    // erst die naechste Zeile, darin die naechste Spalte
    var w = Math.max(0, weg) * (quer ? 10 : 1) + versatz;
    if (w < wert) { wert = w; beste = k; }
  });
  return beste;
}

// Am Rand der Knoepfe im Titelbild: zur Nachbarfolie
function heroBlaettern(schritt) {
  var punkte = Array.prototype.slice.call(el.inhalt.querySelectorAll(".mt-hero-punkt"));
  if (!punkte.length) return null;
  var i = punkte.findIndex(function (p) { return p.getAttribute("aria-current") === "true"; });
  punkte[(i + schritt + punkte.length) % punkte.length].click();
  return startElement();
}

// Wohin fuehrt Richtung r von diesem Element aus? null = stehen bleiben
function zielVon(von, r, gehalten) {
  var schritt = r === "r" || r === "u" ? 1 : -1;
  var senkrecht = r === "o" || r === "u";
  var panel = document.querySelector("#media .menu-panel:not([hidden])");
  if (panel) {
    var knopf = panel.parentElement.querySelector(".menu-btn");
    var punkte = liste(panel, "button, a[href]");
    if (panel.contains(von)) return senkrecht ? punkte[punkte.indexOf(von) + schritt] || (r === "o" ? knopf : null) : null;
    if (von === knopf && r === "u") return punkte[0] || null;
    closeMenus();
  }
  var zeile = von.closest(ZEILEN);
  if (!zeile) return startElement();
  if (zeile.matches(".mt-schiene")) {
    // Weiterschauen: unter der Karte sitzen "Details" und "Entfernen"
    var aktionen = von.closest(".mt-weiter-aktionen");
    if (!senkrecht) {
      var reiheVon = liste(aktionen || zeile, aktionen ? "button" : ".mt-karte");
      return reiheVon[reiheVon.indexOf(von) + schritt] || null;
    }
    if (aktionen && r === "o") return aktionen.parentElement.querySelector(".mt-karte");
    if (!aktionen && r === "u" && von.parentElement.matches(".mt-weiter")) return von.parentElement.querySelector(".mt-mini");
  } else {
    var drin = naechstes(von, r, elemente(zeile));
    if (drin) return drin;
    if (!senkrecht) return zeile.closest(".mt-hero") && !gehalten ? heroBlaettern(schritt) : null;
  }
  var zeilen = Array.prototype.filter.call(document.querySelectorAll("#media :is(" + ZEILEN + ")"), function (z) {
    return z === zeile || elemente(z).length > 0;
  });
  var nach = zeilen[zeilen.indexOf(zeile) + schritt];
  return nach ? einstieg(nach) : null;
}

function zurueck() {
  var offen = document.querySelector("#media .menu-panel:not([hidden])");
  if (offen) {
    closeMenus();
    var knopf = offen.parentElement.querySelector(".menu-btn");
    if (knopf) knopf.focus();
    return true;
  }
  if (wahl) { schliesseWahl(); return true; }
  if (zustand.detail) { schliesseDetail(); return true; }
  if (zustand.suche) {
    el.suche.value = ""; zustand.suche = ""; male(); fokus(startElement()); return true;
  }
  // Aus dem Inhalt zuerst zu Start | Filme | Serien im Kopf: in einem langen
  // Raster waeren es sonst viele Schritte hoch. Von dort auf die Startseite.
  var sec = document.getElementById("media");
  var tab = bereichTab();
  if (sec.contains(document.activeElement) && document.activeElement !== tab) {
    fokus(tab);
    rollbereich().scrollTo({ top: 0, behavior: "smooth" });
    return true;
  }
  if (zustand.bereich === "start") return false;
  wechsle("start");
  fokus(bereichTab());
  return true;
}

function tipptIn(e) { return !!e && (e.tagName === "INPUT" || e.tagName === "TEXTAREA"); }

// Gehaltenes OK/Zurueck wirkt nur einmal: sonst oeffnet ein etwas laengerer
// Druck das Detail und startet dort gleich den Film, weil "Abspielen" den
// Fokus bekommt. Gilt auch fuer Player und Seitenmenue.
function gehalten(e) {
  if (!e.repeat || document.body.dataset.ansicht !== "media" || tipptIn(e.target)) return;
  if (e.key !== "Enter" && e.key !== " " && ZURUECK.indexOf(e.key) === -1) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

function ansichtTasten(e) {
  if (document.body.dataset.ansicht !== "media" || spielt) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  // liegt davor, hat eigene Tasten
  if (document.querySelector("#seitenmenue.auf, .profil-panel:not([hidden]), dialog[open]")) return;
  var ziel0 = e.target;
  var tippt = tipptIn(ziel0);
  if (ZURUECK.indexOf(e.key) !== -1) {
    // Backspace loescht; erst im leeren Feld (und neu gedrueckt) geht es zurueck
    if (tippt && e.key === "Backspace" && (ziel0.value || e.repeat)) return;
    if (document.fullscreenElement) return;
    if (zurueck()) { e.preventDefault(); e.stopPropagation(); }
    return;
  }
  var r = RICHTUNG[e.key];
  if (!r && e.key !== "Enter") return;
  var sec = document.getElementById("media");
  if (!sec.contains(ziel0) || !ziel0.matches("button, input, a[href]")) {
    // noch nichts gewaehlt (Fokus auf der Seite): erst einmal ankommen
    e.preventDefault();
    fokus(r === "o" ? bereichTab() : startElement());
    return;
  }
  if (!r) {
    // OK im Suchfeld: zum ersten Treffer. Felder mit eigener Enter-Bedeutung
    // (TMDB-Suche) behalten sie, Knoepfe loest der Browser aus.
    if (tippt && !ziel0.dataset.eigenEnter) { e.preventDefault(); fokus(el.inhalt.querySelector(".mt-karte")); }
    return;
  }
  // im Suchfeld bewegen links/rechts den Cursor — erst am Rand geht es hinaus
  if (tippt && r === "r" && ziel0.selectionStart < ziel0.value.length) return;
  if (tippt && r === "l" && (ziel0.selectionStart > 0 || ziel0.selectionEnd > 0)) return;
  e.preventDefault();
  var ziel = zielVon(ziel0, r, e.repeat);
  if (!ziel) return;
  // senkrecht: die neue Reihe moeglichst mittig; waagerecht: nur nachziehen
  var oben = ziel.closest(".mt-hero, .mt-detail-kopf, .mt-sort");
  fokus(ziel, (r === "o" || r === "u") && el.inhalt.contains(ziel) && !oben ? "center" : "nearest", e.repeat);
  if (oben) rollbereich().scrollTo({ top: 0, behavior: e.repeat ? "auto" : "smooth" });
}

// --- Player per Taste -------------------------------------------------------
function zeit(s) {
  if (!isFinite(s)) return "0:00";
  s = Math.max(0, Math.floor(s));
  var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0");
}

function osdMalen() {
  var v = el.video;
  el.osdZeit.textContent = zeit(v.currentTime);
  el.osdRest.textContent = "-" + zeit((v.duration || 0) - v.currentTime);
  el.osdBalken.style.width = (v.duration ? v.currentTime / v.duration * 100 : 0).toFixed(2) + "%";
  el.osd.classList.toggle("mt-osd-pause", v.paused);
}

var springZiel = null, springTakt = null;
// sonst traefe ein noch wartender Sprung das naechste Video
function sprungVerwerfen() { clearTimeout(springTakt); springZiel = null; }

function springe(sek) {
  var v = el.video;
  if (!v.duration) return;
  // gehaltene Taste: Ziel sammeln und erst nach kurzer Ruhe setzen — jedes
  // einzelne Setzen loest einen Bereichsabruf aus
  springZiel = Math.min(v.duration - 1, Math.max(0, (springZiel === null ? v.currentTime : springZiel) + sek));
  el.osdZeit.textContent = zeit(springZiel);
  el.osdBalken.style.width = (springZiel / v.duration * 100).toFixed(2) + "%";
  clearTimeout(springTakt);
  springTakt = setTimeout(function () { v.currentTime = springZiel; springZiel = null; }, 350);
}

function playerTasten(e, wach) {
  if (!spielt) return;
  var k = e.key;
  var naechsteOffen = !el.naechste.hidden;
  if (ZURUECK.indexOf(k) !== -1 || k === "MediaStop") {
    if (document.fullscreenElement && k === "Escape") return;   // erst das Vollbild
    e.preventDefault(); e.stopPropagation();
    schliessePlayer();
    return;
  }
  // Tastenbedienung: eigene Anzeige statt der Maus-Leiste des Browsers
  el.player.classList.add("mt-tasten");
  el.video.controls = false;
  wach();
  if (naechsteOffen && (k === "MediaPlay" || k === "MediaPlayPause" || k === "MediaTrackNext")) {
    e.preventDefault(); e.stopPropagation();
    el.naechsteLos.click();
    return;
  }
  if (naechsteOffen && (RICHTUNG[k] || k === "Enter" || k === " ")) {
    if (k === "ArrowLeft" || k === "ArrowRight") {
      e.preventDefault();
      (document.activeElement === el.naechsteLos ? document.getElementById("mt-naechste-nein") : el.naechsteLos).focus();
    }
    return;     // Enter/Leertaste loesen den gewaehlten Knopf aus
  }
  var v = el.video, fertig = true;
  if (k === "Enter" || k === " " || k === "MediaPlayPause" || k === "k") { if (v.paused) v.play(); else v.pause(); }
  else if (k === "MediaPlay") v.play();
  else if (k === "MediaPause") v.pause();
  else if (k === "ArrowRight") springe(10);
  else if (k === "ArrowLeft") springe(-10);
  else if (k === "MediaFastForward") springe(30);
  else if (k === "MediaRewind") springe(-30);
  else if (k === "MediaTrackNext" && spielt.naechste) spiele(spielt.naechste.id, 0);
  else if (k === "ArrowUp" || k === "ArrowDown") { /* nur Anzeige zeigen */ }
  else fertig = false;
  if (fertig) { e.preventDefault(); e.stopPropagation(); osdMalen(); }
}

// --- Start ------------------------------------------------------------------
export function initMedia() {
  var sec = document.getElementById("media");
  if (!sec) return;
  el = {
    inhalt: document.getElementById("mt-inhalt"),
    suche: document.getElementById("mt-suche"),
    ordnerPanel: document.getElementById("mt-ordner-panel"),
    player: document.getElementById("mt-player"),
    video: document.getElementById("mt-video"),
    titel: document.getElementById("mt-player-titel"),
    unter: document.getElementById("mt-player-unter"),
    fehler: document.getElementById("mt-player-fehler"),
    naechste: document.getElementById("mt-naechste"),
    naechsteSek: document.getElementById("mt-naechste-sek"),
    naechsteTitel: document.getElementById("mt-naechste-titel"),
    naechsteLos: document.getElementById("mt-naechste-los"),
    osd: document.getElementById("mt-osd"),
    osdZeit: document.getElementById("mt-osd-zeit"),
    osdRest: document.getElementById("mt-osd-rest"),
    osdBalken: document.getElementById("mt-osd-balken"),
  };

  leisteAnbringen(sec);

  document.addEventListener("relay:ansicht", function (e) {
    if (e.detail && e.detail.id === "media") {
      // per Taste hereingekommen (Alt+Ziffer, Fernbedienung): gleich etwas waehlen
      if ("kiosk" in document.documentElement.dataset) setzePerTaste(true);
      lade(!!daten).then(function () {
        if (perTaste && !sec.contains(document.activeElement)) fokus(startElement());
      });
    }
    else { clearInterval(heroTakt); if (spielt) schliessePlayer(); }
  });

  sec.querySelectorAll(".mt-tab").forEach(function (tab) {
    tab.addEventListener("click", function () { wechsle(tab.dataset.mtTab); });
  });

  var suchTakt = null;
  el.suche.addEventListener("input", function () {
    clearTimeout(suchTakt);
    suchTakt = setTimeout(function () {
      zustand.suche = el.suche.value.trim();
      zustand.detail = null;
      male();
    }, 150);
  });

  // Capture: vor Relays globalen Tasten (Escape schliesst sonst Menues/Dialoge)
  document.addEventListener("keydown", gehalten, true);
  document.addEventListener("keydown", ansichtTasten, true);
  el.inhalt.addEventListener("focusin", function (e) {
    if (e.target.matches(".mt-karte")) schein(e.target);
    var platz = reihenPlatz(e.target);
    var karte = platz && e.target.closest(".mt-weiter, .mt-karte");
    if (karte) reihenKarte[platz.reihe] = karte.dataset.id || karte.querySelector(".mt-karte").dataset.id;
  });

  document.getElementById("mt-player-zu").addEventListener("click", schliessePlayer);
  document.getElementById("mt-naechste-nein").addEventListener("click", function () {
    clearInterval(naechsteTakt); el.naechste.hidden = true;
    el.player.focus({ preventScroll: true });
  });
  el.naechsteLos.addEventListener("click", function () {
    clearInterval(naechsteTakt);
    if (spielt && spielt.naechste) spiele(spielt.naechste.id, 0);
  });
  el.video.addEventListener("timeupdate", function () { standMelden(false); });
  el.video.addEventListener("pause", function () { standMelden(true); });
  el.video.addEventListener("ended", amEnde);
  el.video.addEventListener("error", function () { if (spielt) el.fehler.hidden = false; });

  // Kopf des Players blendet sich beim Schauen aus und bei Bewegung wieder ein
  var ruhe = null;
  function wach() {
    el.player.classList.add("mt-wach");
    clearTimeout(ruhe);
    ruhe = setTimeout(function () { if (!el.video.paused) el.player.classList.remove("mt-wach"); }, 2500);
  }
  // Maus/Touch: die Leiste des Browsers; Tasten: die eigene Anzeige (playerTasten)
  ["mousemove", "touchstart"].forEach(function (n) {
    el.player.addEventListener(n, function (e) {
      if (mausRuht(e)) return;
      if (el.player.classList.contains("mt-tasten")) {
        el.player.classList.remove("mt-tasten");
        el.video.controls = true;
      }
      wach();
    }, { passive: true });
  });
  el.video.addEventListener("pause", function () { wach(); osdMalen(); });
  el.video.addEventListener("play", osdMalen);
  el.video.addEventListener("timeupdate", function () {
    if (el.player.classList.contains("mt-wach") && springZiel === null) osdMalen();
  });
  // Capture am Dokument: sonst verarbeitet das fokussierte <video> Pfeile und
  // Leertaste selbst noch einmal (doppelt gespult bzw. sofort wieder Pause)
  document.addEventListener("keydown", function (e) { playerTasten(e, wach); }, true);

  // Seite verlassen: Stand noch abgeben (keepalive traegt den Abruf ueber das Ende)
  window.addEventListener("pagehide", function () { standMelden(true); });

  // Fuer die Fusszeile
  sec.mediaZahlen = function () {
    return daten ? { filme: daten.filme.length, serien: daten.serien.length } : null;
  };
}
