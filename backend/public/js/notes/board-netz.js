// Netz-Darstellung des Boards: alle Notizen und ihre Verweise untereinander.
//
// Gegenstueck zum Netz im Notiz-Dialog (netz.js): dort EINE Notiz mit ihren
// direkten Nachbarn, hier das ganze Geflecht auf einmal. Ohne Mitte gibt es
// keine Seiten, an denen man die Richtung ablesen koennte — darum hier Pfeile.
// Beidseitige Verweise sind EINE Linie mit zwei Spitzen.
//
// Lage per Kraefte-Layout (Fruchterman-Reingold, ohne Bibliothek), und zwar
// JE GRUPPE zusammenhaengender Notizen: Knoten stossen sich ab, Kanten ziehen
// zusammen, Schwerkraft haelt die Gruppe beisammen. Gemeinsam gerechnet
// flogen unverbundene Gruppen weit auseinander. Startlage ist eine feste
// Spirale — dasselbe Netz sieht bei jedem Oeffnen gleich aus. Danach werden
// Ueberlappungen der (breiten, flachen) Knoten aufgeloest, und die Gruppen
// werden — groesste zuerst — in Reihen nebeneinander gepackt, passend zur
// Breite. Gestaucht wird nie; passt eine Gruppe nicht, rollt die Flaeche.
//
// Verlinkte Dokumente und Bilder sind Blaetter im Netz (eckig, mit Typ-Icon,
// gestrichelte Kante). Sie oeffnen sich wie Verweise im Notiztext: Dokumente
// als echter Link auf /edit/ (den faengt files/editor-view.js ab), Bilder im
// Bild-Dialog.
//
// Zoom: die Flaeche ist ein Sichtfenster mit Bildschirmhoehe, darin liegt
// die "Buehne" (Kanten + Knoten), die per transform verschoben und skaliert
// wird. Beim Laden wird eingepasst; Strg + Mausrad (auch Trackpad-Pinch) zoomt
// um den Zeiger, Ziehen auf freier Flaeche verschiebt, zwei Finger zoomen.
// Das normale Mausrad bleibt beim Rollen der Seite.
//
// Notizen ohne jeden Verweis stehen nicht im Netz — sie haetten keinen Platz,
// der etwas bedeutet —, sondern als Leiste darunter.
//
// Wie im Dialog-Netz: Kanten als SVG, Knoten als echte <button> darueber
// (Fokus, Tastatur, Kuerzung und Hover-Vorschau gibt es in HTML geschenkt).
import { paintNoteIcon } from "./color.js";
import { personAvatar } from "./summary.js";
import { t } from "../core/i18n.js";
import { istBild } from "./doclinks.js";
import { bindImageOpen } from "../files/image-view.js";
import { fileTip } from "../files/file-tip.js";

var KB = 156;      // Knotenbreite (muss zu .bn-knoten passen)
var KH = 34;       // Knotenhoehe (dito)
var LUFT_X = 14;   // Mindestabstand zweier Knoten
var LUFT_Y = 12;
var RAND = 16;     // Rand der Flaeche um das Netz
var KANTE = 150;   // Wunschlaenge einer Kante
var SCHRITTE = 300;
var STRECKUNG = 1.35; // Knoten sind breit und flach: waagerecht mehr Platz
var GRUPPEN_LUFT = 48; // Abstand zwischen zwei unverbundenen Gruppen
var ZOOM_MIN = 0.15, ZOOM_MAX = 2.5;
var RASTER = 18;      // Punktraster der Flaeche (muss zu index.css passen)
var SVGNS = "http://www.w3.org/2000/svg";

// config: { baseUrl, notes } — notes aus initNotes() (oeffnen, Vorschau)
// Rueckgabe: { zeige(), verstecke() }
export function initBoardNetz(config) {
  var wurzel = document.getElementById("board-netz");
  if (!wurzel) return { zeige: function () {}, verstecke: function () {} };
  var notes = config.notes || {};
  var flaeche = wurzel.querySelector(".board-netz-flaeche");
  var kantenSvg = wurzel.querySelector(".board-netz-kanten");
  var buehne = wurzel.querySelector(".board-netz-buehne");
  var zoomLeiste = wurzel.querySelector(".bn-zoom");
  var lage = wurzel.querySelector(".board-netz-lage");
  var leer = wurzel.querySelector(".board-netz-leer");
  var allein = wurzel.querySelector(".board-netz-allein");
  var alleinListe = wurzel.querySelector(".board-netz-allein-liste");
  var nurEigene = document.getElementById("board-own-only");

  var daten = null;     // letzte Antwort des Servers
  var netz = null;      // berechnete Lage: { knoten:[{n,x,y}], kanten:[...] }
  var token = 0;
  // Sicht: Verschiebung (x, y) und Massstab s der Buehne; manuell = vom
  // Nutzer gezoomt/verschoben — dann passt eine Breitenaenderung nicht neu ein
  var sicht = { s: 1, x: 0, y: 0 };
  var inhalt = { w: 0, h: 0 };
  var manuell = false;

  // --- Daten ----------------------------------------------------------------

  function lade() {
    var meins = ++token;
    fetch(config.baseUrl + "/notes/netz-alle", { credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        if (meins !== token) return;
        daten = d;
        manuell = false;   // neue Daten: wieder eingepasst beginnen
        baue();
      })
      .catch(function () {
        if (meins !== token) return;
        daten = null;
        leere();
        leer.hidden = false;
        leer.textContent = t("netz.loadFailed");
      });
  }

  // Aus den Daten (gefiltert) Knoten mit und ohne Verbindung bilden und die
  // Lage berechnen. Gezeichnet wird in passe().
  function baue() {
    if (!daten) return;
    var ohneFremde = nurEigene && nurEigene.checked;
    var sichtbar = daten.knoten.map(function (n) { return !(ohneFremde && n.fremd); });
    var grad = daten.knoten.map(function () { return 0; });
    var paare = {};
    var kanten = [];
    daten.kanten.forEach(function (k) {
      var a = k[0], b = k[1];
      if (!sichtbar[a] || !sichtbar[b]) return;
      // a->b und b->a werden EINE Kante mit zwei Spitzen
      var rueck = paare[b + ">" + a];
      if (rueck) { rueck.beide = true; return; }
      var kante = { a: a, b: b, beide: false };
      paare[a + ">" + b] = kante;
      kanten.push(kante);
      grad[a]++; grad[b]++;
    });

    var imNetz = [], frei = [];
    daten.knoten.forEach(function (n, i) {
      if (!sichtbar[i]) return;
      (grad[i] ? imNetz : frei).push(i);
    });
    var gruppen = gruppiere(imNetz, kanten).map(ordneGruppe);
    gruppen.sort(function (a, b) { return b.ids.length - a.ids.length || a.ids[0] - b.ids[0]; });
    var knoten = [];
    gruppen.forEach(function (g) {
      g.ids.forEach(function (i) {
        var k = { i: i, n: daten.knoten[i], gx: g.pos[i].x, gy: g.pos[i].y, gruppe: g };
        knoten.push(k);
      });
    });
    netz = { knoten: knoten, kanten: kanten, frei: frei, gruppen: gruppen };
    zeichne();
  }

  // --- Layout ---------------------------------------------------------------

  // Zusammenhaengende Gruppen (Union-Find ueber die Kanten)
  function gruppiere(ids, kanten) {
    var chef = {};
    ids.forEach(function (i) { chef[i] = i; });
    function wurzelVon(i) { while (chef[i] !== i) { chef[i] = chef[chef[i]]; i = chef[i]; } return i; }
    kanten.forEach(function (e) { chef[wurzelVon(e.a)] = wurzelVon(e.b); });
    var nach = {};
    ids.forEach(function (i) {
      var w = wurzelVon(i);
      (nach[w] = nach[w] || { ids: [], kanten: [] }).ids.push(i);
    });
    kanten.forEach(function (e) { nach[wurzelVon(e.a)].kanten.push(e); });
    return Object.keys(nach).map(function (w) { return nach[w]; });
  }

  // Eine Gruppe anordnen; Ergebnis relativ zu ihrer linken oberen Ecke
  // (Mittelpunkte), dazu ihre Ausdehnung inklusive Knotengroesse.
  function ordneGruppe(g) {
    var ids = g.ids, kanten = g.kanten, n = ids.length;
    var pos = {};
    ids.forEach(function (id, k) {
      var r = 40 * Math.sqrt(k + 0.5), w = k * 2.39996;
      pos[id] = { x: r * Math.cos(w), y: r * Math.sin(w) };
    });
    var k2 = KANTE * KANTE, weit2 = 9 * k2;
    var temp = KANTE / 2;
    for (var s = 0; s < SCHRITTE && n > 1; s++) {
      var d = {};
      ids.forEach(function (id) { d[id] = { x: 0, y: 0 }; });
      for (var i = 0; i < n; i++) {
        var pi = pos[ids[i]];
        for (var j = i + 1; j < n; j++) {
          var pj = pos[ids[j]];
          var dx = pi.x - pj.x, dy = pi.y - pj.y;
          var dist2 = dx * dx + dy * dy || 0.01;
          if (dist2 > weit2) continue;          // Fernes stoesst nicht mehr ab
          var f = k2 / dist2;
          d[ids[i]].x += dx * f; d[ids[i]].y += dy * f;
          d[ids[j]].x -= dx * f; d[ids[j]].y -= dy * f;
        }
      }
      kanten.forEach(function (e) {
        var pa = pos[e.a], pb = pos[e.b];
        var dx = pa.x - pb.x, dy = pa.y - pb.y;
        var f = Math.sqrt(dx * dx + dy * dy) / KANTE;
        d[e.a].x -= dx * f; d[e.a].y -= dy * f;
        d[e.b].x += dx * f; d[e.b].y += dy * f;
      });
      ids.forEach(function (id) {
        var p = pos[id], v = d[id];
        v.x -= p.x * 0.08; v.y -= p.y * 0.08;
        var len = Math.sqrt(v.x * v.x + v.y * v.y) || 1;
        var step = Math.min(len, temp);
        p.x += v.x / len * step;
        p.y += v.y / len * step;
      });
      temp = Math.max(1, temp * 0.98);
    }
    ids.forEach(function (id) { pos[id].x *= STRECKUNG; });

    // Ueberlappungen der Rechtecke aufloesen
    var bx = KB + LUFT_X, by = KH + LUFT_Y;
    for (var runde = 0; runde < 200; runde++) {
      var bewegt = false;
      for (var a = 0; a < n; a++) {
        for (var b = a + 1; b < n; b++) {
          var p = pos[ids[a]], q = pos[ids[b]];
          var ox = bx - Math.abs(p.x - q.x), oy = by - Math.abs(p.y - q.y);
          if (ox <= 0 || oy <= 0) continue;
          bewegt = true;
          if (ox / bx < oy / by) {
            var sx = (p.x < q.x || (p.x === q.x && a < b) ? -1 : 1) * (ox / 2 + 0.5);
            p.x += sx; q.x -= sx;
          } else {
            var sy = (p.y < q.y || (p.y === q.y && a < b) ? -1 : 1) * (oy / 2 + 0.5);
            p.y += sy; q.y -= sy;
          }
        }
      }
      if (!bewegt) break;
    }

    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    ids.forEach(function (id) {
      minX = Math.min(minX, pos[id].x); maxX = Math.max(maxX, pos[id].x);
      minY = Math.min(minY, pos[id].y); maxY = Math.max(maxY, pos[id].y);
    });
    ids.forEach(function (id) {
      pos[id].x += KB / 2 - minX;
      pos[id].y += KH / 2 - minY;
    });
    return { ids: ids, pos: pos, w: maxX - minX + KB, h: maxY - minY + KH };
  }

  // --- Zeichnen -------------------------------------------------------------

  function leere() {
    lage.innerHTML = "";
    Array.prototype.slice.call(kantenSvg.querySelectorAll("line")).forEach(function (l) { l.remove(); });
    alleinListe.innerHTML = "";
    allein.hidden = true;
    leer.hidden = true;
    zoomLeiste.hidden = true;
  }

  function pfadVon(n) {
    return encodeURIComponent(n.owner) + "/" + n.rel.split("/").map(encodeURIComponent).join("/");
  }

  function dateiEl(n) {
    var bild = istBild(n.rel);
    var pfad = pfadVon(n);
    var el;
    if (bild) {
      el = document.createElement("button");
      el.type = "button";
      el.className = "bn-knoten bn-datei image-open";
      el.dataset.src = config.baseUrl + "/image/" + pfad;
      el.dataset.download = config.baseUrl + "/download/" + pfad;
      el.dataset.label = n.label;
    } else {
      el = document.createElement("a");
      el.className = "bn-knoten bn-datei";
      el.href = config.baseUrl + "/edit/" + pfad;
    }
    if (n.fremd) el.classList.add("bn-fremd");
    var ico = document.createElement("img");
    ico.className = "bn-ico";
    ico.src = config.baseUrl + "/fileicon/" + encodeURIComponent((n.rel.split(".").pop() || "bin").toLowerCase());
    ico.alt = ""; ico.width = 20; ico.height = 20;
    el.appendChild(ico);
    var lbl = document.createElement("span");
    lbl.className = "bn-label";
    lbl.textContent = n.label;
    el.appendChild(lbl);
    if (n.fremd) {
      el.appendChild(personAvatar({ username: n.owner, name: n.von, hasAvatar: false }, 16, config.baseUrl));
    }
    el.title = n.label + (n.fremd ? " · " + t("files.from", { name: n.von }) : "");
    // Kurzinfo (Groesse, Aenderung, Freigaben) wie an Verweisen im Text
    var tip = fileTip(config.baseUrl);
    el.addEventListener("mouseenter", function () { tip.zeige(el, n.owner, n.rel); });
    el.addEventListener("mouseleave", function () { tip.verstecke(); });
    el.addEventListener("click", function () { tip.verstecke(); });
    return el;
  }

  function knotenEl(n, frei) {
    if (n.datei) return dateiEl(n);
    var b = document.createElement("button");
    b.type = "button";
    b.className = "bn-knoten" + (frei ? " bn-frei" : "") + (n.fremd ? " bn-fremd" : "");
    b.dataset.status = n.status;
    var ico = document.createElementNS(SVGNS, "svg");
    ico.setAttribute("class", "note-ico bn-ico");
    ico.setAttribute("width", "22");
    ico.setAttribute("height", "22");
    ico.setAttribute("aria-hidden", "true");
    ico.setAttribute("focusable", "false");
    var use = document.createElementNS(SVGNS, "use");
    use.setAttribute("href", "#note-ico");
    ico.appendChild(use);
    b.appendChild(ico);
    paintNoteIcon(ico, n.color || "");
    if (n.dark) ico.classList.add("note-dark");
    var lbl = document.createElement("span");
    lbl.className = "bn-label";
    lbl.textContent = n.label;
    b.appendChild(lbl);
    if (n.fremd) {
      b.appendChild(personAvatar(
        { username: n.owner, name: n.von, hasAvatar: n.hatBild }, 16, config.baseUrl));
    }
    // Stand als Punkt in der Farbe seiner Spalte
    var punkt = document.createElement("span");
    punkt.className = "bn-status";
    punkt.setAttribute("aria-hidden", "true");
    b.appendChild(punkt);
    b.title = n.label + (n.fremd ? " · " + t("files.from", { name: n.von }) : "")
      + " · " + t("status.note." + n.status);

    b.addEventListener("click", function () {
      if (notes.hideNoteTip) notes.hideNoteTip();
      if (notes.openNoteByPath) notes.openNoteByPath(n.owner, n.rel, n.label);
    });
    if (notes.showNoteTip) {
      b.addEventListener("mouseenter", function () { notes.showNoteTip(b, n.owner, n.rel); });
      b.addEventListener("mouseleave", function () { if (notes.hideNoteTip) notes.hideNoteTip(); });
    }
    return b;
  }

  function zeichne() {
    leere();
    if (!netz) return;

    // Leiste "Ohne Verknuepfung"
    if (netz.frei.length) {
      allein.hidden = false;
      allein.querySelector(".board-col-count").textContent = netz.frei.length;
      netz.frei.forEach(function (i) { alleinListe.appendChild(knotenEl(daten.knoten[i], true)); });
    }
    if (!netz.knoten.length) {
      flaeche.style.height = "";
      lage.style.width = "";
      lage.style.height = "";
      leer.hidden = false;
      leer.textContent = t("board.netzEmpty");
      return;
    }

    netz.knoten.forEach(function (k) {
      k.el = knotenEl(k.n, false);
      lage.appendChild(k.el);
    });
    var proId = {};
    netz.knoten.forEach(function (k) { proId[k.i] = k; });
    netz.kanten.forEach(function (e) {
      var l = document.createElementNS(SVGNS, "line");
      l.setAttribute("class", "bn-kante" + (e.beide ? " bn-kante-beide" : "")
        + (daten.knoten[e.b].datei ? " bn-kante-datei" : ""));
      l.setAttribute("marker-end", "url(#board-netz-pfeil)");
      if (e.beide) l.setAttribute("marker-start", "url(#board-netz-pfeil)");
      kantenSvg.appendChild(l);
      e.el = l;
      e.ka = proId[e.a];
      e.kb = proId[e.b];
    });
    bindeFokus(proId);
    bindImageOpen(lage);
    passe();
  }

  // Gruppen in Reihen packen (groesste zuerst, jede Reihe mittig), passend
  // zur Breite des Sichtfensters. Die Gruppen selbst bleiben, wie sie sind;
  // was nicht passt, holt der Zoom (einpassen) ins Bild.
  function passe() {
    if (!netz || !netz.knoten.length || wurzel.hidden) return;
    var breite = flaeche.clientWidth;
    if (!breite) return;
    var platz = breite - 2 * RAND;
    var reihen = [], reihe = null;
    netz.gruppen.forEach(function (g) {
      if (!reihe || (reihe.w + GRUPPEN_LUFT + g.w > platz && reihe.gruppen.length)) {
        reihe = { gruppen: [], w: -GRUPPEN_LUFT, h: 0 };
        reihen.push(reihe);
      }
      reihe.gruppen.push(g);
      reihe.w += GRUPPEN_LUFT + g.w;
      reihe.h = Math.max(reihe.h, g.h);
    });
    var w = Math.max.apply(null, reihen.map(function (r) { return r.w; })) + 2 * RAND;
    var y = RAND;
    reihen.forEach(function (r) {
      var x = (w - r.w) / 2;
      r.gruppen.forEach(function (g) {
        // innerhalb der Reihe senkrecht mittig
        g.ox = x; g.oy = y + (r.h - g.h) / 2;
        x += g.w + GRUPPEN_LUFT;
      });
      y += r.h + GRUPPEN_LUFT;
    });
    var h = y - GRUPPEN_LUFT + RAND;

    netz.knoten.forEach(function (k) {
      k.px = Math.round(k.gruppe.ox + k.gx);
      k.py = Math.round(k.gruppe.oy + k.gy);
      k.el.style.left = k.px + "px";
      k.el.style.top = k.py + "px";
    });
    lage.style.width = w + "px";
    lage.style.height = h + "px";
    kantenSvg.setAttribute("width", w);
    kantenSvg.setAttribute("height", h);
    kantenSvg.setAttribute("viewBox", "0 0 " + w + " " + h);
    inhalt = { w: w, h: h };

    // Sichtfenster: so hoch wie das Netz, hoechstens gut zwei Drittel des
    // Fensters (mindestens 360px) — dann zoomt das Einpassen heraus
    var hoehe = Math.min(h, Math.max(360, Math.round(window.innerHeight * 0.68)));
    // … und nicht hoeher als das eingepasste Netz braucht: ein breites Netz
    // auf schmalem Schirm liesse sonst oben und unten nur Leere
    var passend = Math.min(1, platz / w, hoehe / h);
    hoehe = Math.min(hoehe, Math.max(320, Math.ceil(h * passend) + 2 * RAND));
    flaeche.style.height = hoehe + "px";
    zoomLeiste.hidden = false;

    netz.kanten.forEach(function (e) {
      var a = randPunkt(e.ka, e.kb), b = randPunkt(e.kb, e.ka);
      e.el.setAttribute("x1", a.x); e.el.setAttribute("y1", a.y);
      e.el.setAttribute("x2", b.x); e.el.setAttribute("y2", b.y);
    });
    if (!manuell) einpassen();
    else wende();
  }

  // --- Zoom und Verschieben -------------------------------------------------

  function wende() {
    buehne.style.transform = "translate(" + sicht.x + "px," + sicht.y + "px) scale(" + sicht.s + ")";
    // das Punktraster wandert mit, damit Verschieben auch wie Verschieben aussieht
    // weit herausgezoomt wird das Raster groeber statt zum grauen Gitter
    var raster = RASTER * sicht.s;
    while (raster < 12) raster *= 2;
    flaeche.style.backgroundSize = raster + "px " + raster + "px";
    flaeche.style.backgroundPosition = sicht.x + "px " + sicht.y + "px";
    flaeche.classList.toggle("bn-klein", sicht.s < 0.55);
  }

  // ganzes Netz ins Bild, nie groesser als 100 %
  function einpassen() {
    var bw = flaeche.clientWidth, bh = flaeche.clientHeight;
    if (!bw || !bh || !inhalt.w) return;
    var s = Math.min(1, bw / inhalt.w, bh / inhalt.h);
    sicht = { s: s, x: Math.round((bw - inhalt.w * s) / 2), y: Math.round((bh - inhalt.h * s) / 2) };
    wende();
  }

  // um den Punkt (px, py) im Sichtfenster zoomen — er bleibt, wo er ist
  function zoomUm(faktor, px, py) {
    var s2 = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, sicht.s * faktor));
    if (s2 === sicht.s) return;
    sicht.x = px - (px - sicht.x) * (s2 / sicht.s);
    sicht.y = py - (py - sicht.y) * (s2 / sicht.s);
    sicht.s = s2;
    manuell = true;
    if (notes.hideNoteTip) notes.hideNoteTip();
    wende();
  }

  zoomLeiste.addEventListener("click", function (e) {
    var b = e.target.closest("[data-zoom]");
    if (!b) return;
    var mx = flaeche.clientWidth / 2, my = flaeche.clientHeight / 2;
    if (b.dataset.zoom === "ein") zoomUm(1.25, mx, my);
    else if (b.dataset.zoom === "aus") zoomUm(0.8, mx, my);
    else { manuell = false; einpassen(); }
  });

  // Strg + Mausrad; Trackpad-Pinch kommt im Browser ebenfalls so an
  flaeche.addEventListener("wheel", function (e) {
    if (!e.ctrlKey || !netz || !netz.knoten.length) return;
    e.preventDefault();
    var r = flaeche.getBoundingClientRect();
    zoomUm(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  // Ziehen auf freier Flaeche verschiebt; zwei Zeiger (Finger) zoomen
  var zeiger = {};
  var geste = null;
  function zeigerListe() { return Object.keys(zeiger).map(function (k) { return zeiger[k]; }); }
  function gesteStart() {
    var z = zeigerListe();
    var r = flaeche.getBoundingClientRect();
    if (z.length === 1) geste = { art: "schieb", x: z[0].x, y: z[0].y, sx: sicht.x, sy: sicht.y };
    else if (z.length === 2) {
      geste = {
        art: "pinch",
        abstand: Math.hypot(z[0].x - z[1].x, z[0].y - z[1].y) || 1,
        mx: (z[0].x + z[1].x) / 2 - r.left, my: (z[0].y + z[1].y) / 2 - r.top,
        sicht: { s: sicht.s, x: sicht.x, y: sicht.y },
      };
    } else geste = null;
  }
  flaeche.addEventListener("pointerdown", function (e) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (e.target.closest(".bn-knoten, .bn-zoom")) return;
    if (!netz || !netz.knoten.length) return;
    zeiger[e.pointerId] = { x: e.clientX, y: e.clientY };
    try { flaeche.setPointerCapture(e.pointerId); } catch (err) { /* egal */ }
    flaeche.classList.add("bn-zieht");
    if (notes.hideNoteTip) notes.hideNoteTip();
    gesteStart();
    e.preventDefault();
  });
  flaeche.addEventListener("pointermove", function (e) {
    if (!zeiger[e.pointerId] || !geste) return;
    zeiger[e.pointerId] = { x: e.clientX, y: e.clientY };
    var z = zeigerListe();
    if (geste.art === "schieb" && z.length === 1) {
      sicht.x = geste.sx + (z[0].x - geste.x);
      sicht.y = geste.sy + (z[0].y - geste.y);
    } else if (geste.art === "pinch" && z.length === 2) {
      var r = flaeche.getBoundingClientRect();
      var abstand = Math.hypot(z[0].x - z[1].x, z[0].y - z[1].y) || 1;
      var mx = (z[0].x + z[1].x) / 2 - r.left, my = (z[0].y + z[1].y) / 2 - r.top;
      var g = geste.sicht;
      var s2 = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, g.s * abstand / geste.abstand));
      // Punkt unter der alten Fingermitte folgt der neuen Fingermitte
      sicht.s = s2;
      sicht.x = mx - (geste.mx - g.x) * (s2 / g.s);
      sicht.y = my - (geste.my - g.y) * (s2 / g.s);
    } else return;
    manuell = true;
    wende();
  });
  function zeigerWeg(e) {
    if (!zeiger[e.pointerId]) return;
    delete zeiger[e.pointerId];
    if (!zeigerListe().length) flaeche.classList.remove("bn-zieht");
    gesteStart();   // vom Pinch mit einem Finger nahtlos ins Schieben
  }
  flaeche.addEventListener("pointerup", zeigerWeg);
  flaeche.addEventListener("pointercancel", zeigerWeg);

  // Punkt auf dem Rand des Knotens von, Richtung nach — dort setzt die Linie
  // an bzw. sitzt die Pfeilspitze (mit etwas Luft zum Rahmen).
  function randPunkt(von, nach) {
    var dx = nach.px - von.px, dy = nach.py - von.py;
    var hw = KB / 2 + 3, hh = KH / 2 + 3;
    var f = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
    if (!isFinite(f)) f = 0;
    return { x: Math.round(von.px + dx * f), y: Math.round(von.py + dy * f) };
  }

  // Ueberfahren oder Fokus: der Knoten, seine Nachbarn und ihre Kanten
  // bleiben kraeftig, alles andere tritt zurueck.
  function bindeFokus(proId) {
    var nachbarn = {};
    netz.kanten.forEach(function (e) {
      (nachbarn[e.a] = nachbarn[e.a] || []).push(e);
      (nachbarn[e.b] = nachbarn[e.b] || []).push(e);
    });
    netz.knoten.forEach(function (k) {
      function an() {
        wurzel.classList.add("bn-fokus");
        k.el.classList.add("bn-nah", "bn-selbst");
        (nachbarn[k.i] || []).forEach(function (e) {
          e.el.classList.add("bn-nah");
          proId[e.a].el.classList.add("bn-nah");
          proId[e.b].el.classList.add("bn-nah");
        });
      }
      function aus() {
        wurzel.classList.remove("bn-fokus");
        wurzel.querySelectorAll(".bn-nah").forEach(function (x) { x.classList.remove("bn-nah", "bn-selbst"); });
      }
      k.el.addEventListener("mouseenter", an);
      k.el.addEventListener("focus", an);
      k.el.addEventListener("mouseleave", aus);
      k.el.addEventListener("blur", aus);
    });
  }

  // --- Anbindung ------------------------------------------------------------

  if (nurEigene) nurEigene.addEventListener("change", function () { if (!wurzel.hidden) baue(); });

  // Stand ueber das Kontextmenue anderswo geaendert: Punkt nachziehen
  document.addEventListener("relay-note-status", function (e) {
    var d = e.detail || {};
    if (!daten) return;
    daten.knoten.forEach(function (n) {
      if (n.owner === d.owner && n.rel === d.rel) n.status = d.status;
    });
    if (!wurzel.hidden) zeichne();
  });

  if (window.ResizeObserver) {
    // nur auf Breitenaenderung reagieren: passe() setzt selbst die Hoehe.
    // Neu gepackt wird immer; eingepasst nur, solange niemand gezoomt hat.
    var letzteBreite = 0;
    new ResizeObserver(function () {
      var b = flaeche.clientWidth;
      if (b === letzteBreite) return;
      letzteBreite = b;
      passe();
    }).observe(flaeche);
  }

  return {
    // bei jedem Zeigen frisch laden: Verweise aendern sich beim Speichern
    zeige: function () { wurzel.hidden = false; lade(); },
    verstecke: function () { wurzel.hidden = true; token++; },
  };
}
