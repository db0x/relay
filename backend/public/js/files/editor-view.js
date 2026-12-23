// Dokumente in Euro-Office oeffnen, OHNE Relay zu verlassen.
//
// Der Editor laeuft in der Ansicht "Dokument" (views/partials/
// editor-window.ejs erklaert das Warum). Umgeschaltet wird sie wie die
// anderen Ansichten (core/ansichten.js); dieses Modul steuert den Inhalt:
//
//   1. Klicks auf Editor-Links abfangen und die Ansicht oeffnen
//   2. Den Knopf in der Kopfleiste ein-/ausblenden — er hat nur einen Sinn,
//      solange ein Dokument offen ist
//   3. Beim Schliessen ERST speichern lassen, dann die Sitzung kappen
//
// Punkt 3 ist der heikle: reisst man den iframe einfach heraus, endet die
// Sitzung zum DocumentServer abrupt. Der haelt sein Speicherfenster rund fuenf
// Sekunden offen — die letzten Aenderungen waeren weg. Darum das forcesave.
//
// AUSBLICK mehrere Dokumente: alles, was an EINEM Dokument haengt, steht in
// `offen`; alles andere kennt nur `win` und die DOM-Knoten. Fuer mehrere
// Dokumente wuerde aus beidem eine Liste — die Trennung ist schon so gezogen.
import { BASE_URL, schreibKopf } from "../core/base.js";
import { imVoltage, oeffneEigenesFenster } from "../core/voltage.js";
import { inNeuemTab } from "../core/doktab.js";
import { editorMobil, beiEditorMobilWechsel } from "../core/mobil.js";
import { aufgabe } from "../core/status.js";
import { textZiel, oeffneText } from "./text-editor.js";
import { t } from "../core/i18n.js";

var win = null;        // Ansicht aus core/ansichten.js (restore/minimize)
var el = {};
var offen = null;      // { owner, rel } des gerade gezeigten Dokuments
var schliesstGerade = false;

// Wie lange auf das Speichern gewartet wird, bevor trotzdem zugemacht wird.
// Gemessen braucht der Aufruf lokal ~0,1 s; fuenf Sekunden sind sehr viel Luft
// und trotzdem keine spuerbare Haengepartie.
var FORCESAVE_FRIST_MS = 5000;

// Aus einer Editor-Adresse Besitzer und Pfad holen. Zwei Formen:
//   /edit/<owner>/<pfad>       eigene und freigegebene Dateien
//   /lib/edit/<pfad>           die geteilte Bibliothek (nur Ansicht)
// Rueckgabe null = keine Adresse, die wir in der Ansicht oeffnen.
function zerlege(href) {
  var pfad;
  try { pfad = new URL(href, location.href).pathname; } catch (e) { return null; }
  if (BASE_URL && pfad.indexOf(BASE_URL) === 0) pfad = pfad.slice(BASE_URL.length);
  // Bibliothek und Notiz-als-PDF: nur Ansicht, es gibt nichts zu speichern.
  // notepdf MUSS vor der allgemeinen Form stehen, sonst hiesse der Besitzer "notepdf".
  if (pfad.indexOf("/lib/edit/") === 0) return { owner: null, rel: null, lib: true };
  // Datei aus dem Chat, nur zum Lesen (oeffneArbeitskopie)
  if (pfad.indexOf("/scratch/edit/") === 0) return { owner: null, rel: null, lib: true };
  if (pfad.indexOf("/edit/notepdf/") === 0) return { owner: null, rel: null, lib: true };
  var m = /^\/edit\/([^/]+)\/(.+)$/.exec(pfad);
  if (!m) return null;
  // Formate ohne Editor (zip & Co.) zeigt /edit als Dateiansicht mit
  // Herunterladen — dort gibt es nichts zu speichern
  if (!DOKUMENT_ENDUNGEN.test(decodeURIComponent(m[2].split("/").pop() || "")))
    return { owner: null, rel: null, lib: true };
  return {
    owner: decodeURIComponent(m[1]),
    rel: m[2].split("/").map(decodeURIComponent).join("/"),
    lib: false,
  };
}

// Ist das eine Adresse, die die Runtime uebernehmen koennte? Die Endung steht im
// letzten Pfadstueck — fuer eigene Dateien wie fuer die Bibliothek, deshalb aus
// dem Pfad und nicht aus dem Ergebnis von zerlege().
//
// Es sind genau die Endungen aus DOCTYPE (config.js), also alles, was der
// DocumentServer oeffnet. WELCHE davon tatsaechlich ein eigenes Fenster
// bekommen, entscheidet die Runtime — sie kennt die Zuordnung Dateiart -> App.
// Hier steht nur, was ueberhaupt zur Auswahl steht; fuer alles andere (Bilder,
// Notizen, Videos) wird gar nicht erst gefragt.
var DOKUMENT_ENDUNGEN = /\.(pdf|docx?|odt|rtf|txt|xlsx?|ods|csv|pptx?|odp)$/i;
export function istDokumentName(name) { return DOKUMENT_ENDUNGEN.test(name); }
function istDokument(href) {
  var pfad;
  try { pfad = new URL(href, location.href).pathname; } catch (e) { return false; }
  return DOKUMENT_ENDUNGEN.test(decodeURIComponent(pfad.split("/").pop() || ""));
}

// Alles, was Euro-Office oeffnet: die Dokument-Endungen und das Notiz-PDF
// (/edit/notepdf/...md.pdf — endet inzwischen selbst auf .pdf und ist damit
// auch ein "Dokument"; die Pruefung hier faengt die alte Form ohne .pdf).
// Danach richtet sich die Wahl "Dokumente in neuem Tab" (core/doktab.js).
function istEuroOffice(href) {
  if (istDokument(href)) return true;
  try {
    return new URL(href, location.href).pathname.indexOf(BASE_URL + "/edit/notepdf/") === 0;
  } catch (e) { return false; }
}

// Icon zur Endung — dieselbe Zuordnung wie ueberall sonst (mimeicons.js)
function iconUrl(name) {
  var ext = (name.split(".").pop() || "").toLowerCase();
  return BASE_URL + "/fileicon/" + encodeURIComponent(ext || "bin");
}

// Der Umschalter in der Topbar hat nur einen Sinn, solange etwas offen ist:
// ohne Dokument gaebe es nichts zurueckzuholen.
function zeigeUmschalter(an) {
  if (el.toggle) el.toggle.hidden = !an;
}

// Der Umschalter steht fuer DAS DOKUMENT, nicht fuer die Anwendung — also
// traegt er dessen Symbol und Namen. Ein PDF sieht damit aus wie ein PDF, eine
// Tabelle wie eine Tabelle. Dieselbe Zuordnung wie in der Dateiliste
// (mimeicons.js ueber die Route /fileicon/<endung>).
//
// Sobald es mehrere Dokumente gibt, wird genau das der Unterschied zwischen
// den Eintraegen — darum steht es schon hier und nicht erst dann.
function beschrifteUmschalter(name) {
  if (!el.toggle) return;
  var bild = el.toggle.querySelector("img");
  if (bild) bild.src = name ? iconUrl(name) : BASE_URL + "/static/img/euro-office.svg";
  var text = el.toggle.querySelector(".relay-nav-text");
  if (text) text.textContent = name || t("nav.document");
  el.toggle.setAttribute("title", name || t("nav.document"));
}

// Auf schmalen Schirmen die mobile Fassung von Euro-Office anfordern.
//
// Die Entscheidung faellt HIER, im Browser, und reist als `?m=1` mit —
// routes/editor.js kann sie nicht selbst treffen: die Editor-Config ist
// JWT-signiert, `type` muss also schon vor dem Signieren feststehen, und
// User-Agent-Raten trifft bei Voltage ohnehin daneben. Die ausfuehrliche
// Begruendung steht bei willMobil() im Backend.
//
// Gilt auch fuer "in neuem Tab oeffnen": wer das Dokument auf dem Telefon
// herausloest, will dort nicht die Desktop-Fassung vorfinden.
//
// Wechselt die Breite bei offenem Dokument, wird der Editor in der passenden
// Fassung NEU geladen — vorher gespeichert (neuLaden). Die Desktop-Fassung
// auf Telefonbreite zusammengequetscht ist nicht benutzbar: die Werkzeugleiste
// schrumpft auf einen "Mehr"-Knopf.
//
// Dazu `?z=`: die Vergroesserung der Bedienelemente (siehe ZOOM_STUFEN).
function adresse(href) {
  var marken = [];
  // Die Touch-Fassung ist von sich aus gross genug; vergroessert liefe ihre
  // Leiste auf Telefonbreite aus dem Bild. Darum dort keine Vergroesserung
  // (und kein Regler, siehe editor-window.ejs).
  if (editorMobil()) marken.push("m=1");
  else if (bedienZoom() !== 100) marken.push("z=" + bedienZoom());
  if (!marken.length) return href;
  return href + (href.indexOf("?") === -1 ? "?" : "&") + marken.join("&");
}

// --- Bedienelemente vergroessern -------------------------------------------
// Euro-Office kennt dafuer keine Einstellung; js/edit.js hebt per CSS-`zoom`
// den Pixelfaktor im Editor an, und routes/editor.js gibt dem Dokument einen
// ausgleichenden Start-Zoom (125 % Bedienung -> Dokument 80 %), damit NUR die
// Leisten wachsen. Gemerkt wird JE GERAET (localStorage): was am grossen
// Schirm passt, ist auf dem Notebook zu viel. Die Stufen stehen in
// routes/editor.js (BEDIEN_ZOOM) noch einmal — wer dreht, dreht an beiden.
var ZOOM_STUFEN = [100, 110, 125, 150, 175, 200];
var ZOOM_SPEICHER = "relay-editor-zoom";

function bedienZoom() {
  var z = 100;
  try { z = parseInt(localStorage.getItem(ZOOM_SPEICHER), 10); } catch (e) { /* gesperrt */ }
  return ZOOM_STUFEN.indexOf(z) === -1 ? 100 : z;
}

function zoomMalen() {
  var z = bedienZoom(), i = ZOOM_STUFEN.indexOf(z);
  if (el.zoomWert) el.zoomWert.textContent = z + " %";
  if (el.zoomKleiner) el.zoomKleiner.disabled = i <= 0;
  if (el.zoomGroesser) el.zoomGroesser.disabled = i >= ZOOM_STUFEN.length - 1;
}

function zoomSchritt(richtung) {
  var i = ZOOM_STUFEN.indexOf(bedienZoom()) + richtung;
  if (i < 0 || i >= ZOOM_STUFEN.length) return;
  try { localStorage.setItem(ZOOM_SPEICHER, String(ZOOM_STUFEN[i])); } catch (e) { return; }
  zoomMalen();
  neuLadenBald();
}

// kopie: Knopf "In meine Dateien kopieren" (nur Dateien aus dem Chat)
function oeffne(href, beschriftung, kopie) {
  var ziel = zerlege(href);
  if (!ziel || !win) return false;

  // Ein anderes Dokument war offen -> erst sauber schliessen (speichern!),
  // dann das neue laden. Bis es mehrere Dokumente gibt, teilen sie sich eine Ansicht.
  if (offen && el.frame.src && el.frame.src.indexOf("about:blank") !== 0) {
    schliesse(function () { oeffne(href, beschriftung, kopie); });
    return true;
  }

  offen = ziel;
  offen.href = href;
  offen.kopie = kopie || null;
  if (el.kopie) el.kopie.hidden = !kopie;
  schliesstGerade = false;
  // Zoom nur fuer echte Editoren — die Dateiansicht (zip & Co.) hat keine Leisten
  if (el.wurzel) el.wurzel.classList.toggle("ohne-zoom", !istDokument(href));
  el.titel.textContent = beschriftung || t("nav.document");
  el.newtab.href = adresse(href);
  if (el.busy) el.busy.hidden = true;
  // Adresse erst JETZT setzen: vorher soll nichts geladen werden
  el.frame.src = adresse(href);

  win.restore();          // die Ansicht "Dokument" zeigen
  beschrifteUmschalter(beschriftung);
  zeigeUmschalter(true);
  return true;
}

// Speichern erzwingen, Sitzung kappen, zurueck in die Dateien.
//
// Mehrfach betretbar (zweimal geklickt, Schliessen waehrend es laeuft) —
// darum die Sperre. Und es darf NIE haengenbleiben: klappt das Speichern
// nicht, ist die Karenz des DocumentServers immer noch da, die Datei geht also
// nicht verloren. Ein Editor, der sich nicht schliessen laesst, waere das
// groessere Uebel.
// Den DocumentServer speichern lassen (forcesave), mit Frist. Scheitert es,
// geht es trotzdem weiter — die Karenz des DocumentServers faengt es ab.
async function speichern(ziel) {
  // Bibliothek und Nur-Ansicht (PDF) haben nichts zu speichern
  if (!ziel || !ziel.owner) return;
  if (el.busy) el.busy.hidden = false;
  var vorgang = aufgabe(t("editor.savingDoc"));
  var abbruch = new AbortController();
  var frist = setTimeout(function () { abbruch.abort(); }, FORCESAVE_FRIST_MS);
  try {
    await fetch(BASE_URL + "/forcesave/" + encodeURIComponent(ziel.owner) + "/"
      + ziel.rel.split("/").map(encodeURIComponent).join("/"), {
      method: "POST",
      headers: schreibKopf(),
      credentials: "same-origin",
      signal: abbruch.signal,
    });
  } catch (e) { /* s.o. */ }
  clearTimeout(frist);
  vorgang.fertig();
}

// Dasselbe Dokument neu laden — nach einem Wechsel schmal <-> breit oder einer
// anderen Vergroesserung. Erst speichern, sonst gingen die letzten Eingaben
// mit der alten Sitzung unter; dann die Adresse mit den neuen Marken setzen.
var neuLadenUhr = null;
var nachholen = false;   // Neuladen steht aus, bis die Ansicht wieder sichtbar ist
var erzwingen = false;   // neu laden, auch wenn die Adresse gleich bliebe (Theme)
function neuLadenBald() {
  // Zieht jemand das Fenster ueber die Grenze hin und her oder klickt die
  // Vergroesserung mehrmals, soll nur EINMAL neu geladen werden.
  clearTimeout(neuLadenUhr);
  neuLadenUhr = setTimeout(neuLaden, 600);
}
async function neuLaden() {
  neuLadenUhr = null;
  if (!offen || schliesstGerade) return;
  // Nichts zu tun, wenn die Adresse dieselbe bliebe (z.B. schmal und gleich
  // wieder breit gezogen, waehrend man in einer anderen Ansicht war).
  if (!erzwingen && adresse(offen.href) === el.frame.getAttribute("src")) return;
  // In einer VERBORGENEN Ansicht nicht laden: der iframe hat dort keine
  // Groesse, Euro-Office startet mit 0x0 und bricht mit "Fehler bei der
  // Arbeit an diesem Dokument" ab. Nachgeholt wird beim Zurueckkehren.
  if (el.wurzel.hidden) { nachholen = true; return; }
  nachholen = false;
  erzwingen = false;
  var ziel = offen;
  schliesstGerade = true;           // sperrt Schliessen/Oeffnen waehrenddessen
  await speichern(ziel);
  schliesstGerade = false;
  if (offen !== ziel) return;       // inzwischen geschlossen
  el.newtab.href = adresse(ziel.href);
  // Gleiche Adresse (Theme-Wechsel): src neu setzen laedt nicht zuverlaessig
  // neu — erst leeren, dann setzen.
  if (el.frame.getAttribute("src") === adresse(ziel.href)) el.frame.src = "about:blank";
  el.frame.src = adresse(ziel.href);
  if (el.busy) el.busy.hidden = true;
}

async function schliesse(danach) {
  if (schliesstGerade) return;
  schliesstGerade = true;
  clearTimeout(neuLadenUhr);
  await speichern(offen);

  // about:blank statt removeAttribute("src") — Letzteres laesst die alte Seite
  // in manchen Browsern stehen.
  el.frame.src = "about:blank";
  if (el.busy) el.busy.hidden = true;
  offen = null;
  schliesstGerade = false;

  if (win) win.minimize();   // zurueck, woher man kam (sonst Dateien)
  zeigeUmschalter(false);
  // Zuruecksetzen, damit beim naechsten Oeffnen nicht kurz das Symbol des
  // VORIGEN Dokuments steht, bevor das neue gesetzt ist.
  beschrifteUmschalter(null);
  if (typeof danach === "function") danach();
}

// Ein Dokument oeffnen — die EINE Stelle, an der entschieden wird, wo es aufgeht.
//
// In der Voltage-Runtime kann es ein echtes Fenster bekommen (dort ist je Dateiart eine Anwendung
// hinterlegt); antwortet sie "nein", oder laufen wir im Browser, geht es hier in der Ansicht
// "Dokument" auf. Beide Einstiege — der Klick auf einen Dateinamen und die Marke ?open= nach dem
// Anlegen — muessen dieselbe Antwort bekommen, sonst landet eine frisch angelegte Datei woanders
// als dieselbe Datei einen Klick spaeter.
//
// Hat das Konto "Dokumente in neuem Tab" gewaehlt (Konto-Dialog, core/doktab.js), geht alles, was
// Euro-Office oeffnet, in einem neuen Browser-Tab auf. Voltage hat Vorrang: dort gibt es echte
// Fenster, aber keine Tabs. window.open klappt nur in einer Nutzergeste (Klick); ohne eine
// blockiert der Browser das Popup — dann eben eingebettet wie bisher, statt gar nicht.
//
// Reiner Text (json, txt, ...) geht vorher ab: er hat seinen eigenen Editor
// (files/text-editor.js), auch in Voltage. Nur was der ablehnt — zu gross,
// doch kein Text —, nimmt den bisherigen Weg.
function oeffneDokument(url, name) {
  var text = textZiel(url);
  if (text) {
    oeffneText(text, function () { oeffneOhneText(url, name); });
    return;
  }
  oeffneOhneText(url, name);
}

function oeffneOhneText(url, name, kopie) {
  // Bibliotheksdateien ohne Euro-Office-Format: die Adresse ist ihr Download
  if (!zerlege(url)) { location.assign(url); return; }
  if (imVoltage() && istDokument(url)) {
    oeffneEigenesFenster(url).then(function (gestartet) {
      if (!gestartet) oeffne(url, name, kopie);
    });
    return;
  }
  if (inNeuemTab() && istEuroOffice(url)) {
    // mit denselben Marken wie eingebettet (?m=1 auf dem Telefon, ?z=)
    var tab = window.open(adresse(url), "_blank");
    if (tab) {
      try { tab.opener = null; } catch (e) { /* egal */ }
      return;
    }
  }
  oeffne(url, name, kopie);
}

// ?open=<owner>/<relpath> aus der Adresse auswerten und wieder entfernen.
// /create leitet so zurueck, damit auch ein frisch angelegtes Dokument im
// in der Ansicht landet statt auf der Vollseite (dasselbe Muster wie ?hl= in
// js/notifications.js).
function oeffneAusUrl() {
  var wert = new URLSearchParams(location.search).get("open");
  if (!wert) return;
  var i = wert.indexOf("/");
  if (i > 0) {
    var owner = wert.slice(0, i), rel = wert.slice(i + 1);
    // Ueber oeffneDokument, nicht direkt: eine gerade angelegte Datei gehoert in dieselbe
    // Anwendung wie eine angeklickte. Eine Schleife kann daraus nicht werden — ?open= entsteht
    // ausschliesslich im Redirect von /create, und die Anwendung, die daraufhin startet, bekommt
    // die Editor-Adresse /edit/... ohne diese Marke.
    oeffneDokument(BASE_URL + "/edit/" + encodeURIComponent(owner) + "/"
      + rel.split("/").map(encodeURIComponent).join("/"),
      rel.split("/").pop());
  }
  var url = new URL(location.href);
  url.searchParams.delete("open");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
}

// Von aussen ein Dokument in der Ansicht oeffnen — fuer Einstiege, die kein
// Link in der Seite sind (Notiz als PDF aus dem Notizdialog). Derselbe Weg wie
// ein Klick auf einen Dateinamen: Telefon-Fassung, Zoom, gleiche Ansicht.
export function oeffneImEditor(url, name) {
  oeffneDokument(url, name);
}

// Eine Datei aus dem Chat zeigen. `hole` liefert ihre Adresse erst nach dem
// Entschluesseln und Hochladen — zu spaet fuer window.open, das nur im Klick
// selbst erlaubt ist. Ein gewuenschter neuer Tab wird darum vorher geoeffnet.
export async function oeffneArbeitskopie(name, hole, kopie) {
  var tab = inNeuemTab() && !imVoltage() ? window.open("", "_blank") : null;
  var url;
  try { url = await hole(); } catch (e) { if (tab) tab.close(); throw e; }
  if (tab && !tab.closed) {
    tab.location.replace(new URL(adresse(url), location.href).href);
    try { tab.opener = null; } catch (e) { /* egal */ }
    return;
  }
  if (inNeuemTab() && !imVoltage()) { oeffne(url, name, kopie); return; }
  oeffneOhneText(url, name, kopie);
}

// config: { win } — die Ansicht aus core/ansichten.js (index.js).
export function initEditorView(config) {
  var wurzel = document.getElementById("editor-win");
  if (!wurzel) return;
  win = (config && config.win) || null;
  el = {
    wurzel: wurzel,
    frame: document.getElementById("editor-win-frame"),
    titel: document.getElementById("editor-win-title"),
    newtab: document.getElementById("editor-win-newtab"),
    busy: document.getElementById("editor-win-busy"),
    kopie: document.getElementById("editor-win-kopie"),
    toggle: document.getElementById("editor-toggle"),
    zoomWert: document.getElementById("editor-zoom-wert"),
    zoomKleiner: document.getElementById("editor-zoom-kleiner"),
    zoomGroesser: document.getElementById("editor-zoom-groesser"),
  };

  if (el.zoomKleiner) el.zoomKleiner.addEventListener("click", function () { zoomSchritt(-1); });
  if (el.zoomGroesser) el.zoomGroesser.addEventListener("click", function () { zoomSchritt(1); });
  zoomMalen();

  // Schmal <-> breit bei offenem Dokument: in der passenden Fassung neu laden
  beiEditorMobilWechsel(function () { if (offen) neuLadenBald(); });
  // Darstellung gewechselt (core/theme.js): Euro-Office kann sein Theme nicht
  // im laufenden Betrieb tauschen — gespeichert neu laden, mit dem neuen
  // Theme aus der Config.
  document.addEventListener("relay:theme", function () {
    if (!offen) return;
    erzwingen = true;
    neuLadenBald();
  });
  document.addEventListener("relay:ansicht", function (e) {
    if (nachholen && e.detail && e.detail.id === "editor-win") neuLadenBald();
  });

  // Klicks auf Editor-Links abfangen. DELEGIERT am Dokument: die Links stehen
  // in der Dateiliste (wird beim Ordnerwechsel getauscht), in Suchtreffern und
  // in Verweisen im Notiztext — ein Handler deckt alle ab und ueberlebt jeden
  // Austausch (siehe js/folder-nav.js).
  document.addEventListener("click", function (e) {
    // Mittelklick, Strg/Cmd/Umschalt/Alt: der Browser soll seinen eigenen Weg
    // gehen duerfen (neuer Tab, neues Fenster, Ziel speichern).
    if (e.defaultPrevented || e.button !== 0) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    // .text-open: Textdateien der Bibliothek, ihre Adresse ist der Download
    var a = e.target.closest('a[href*="/edit/"], a.text-open');
    if (!a || a.target === "_blank") return;
    if (!zerlege(a.getAttribute("href")) && !textZiel(a.href)) return;
    e.preventDefault();
    var name = (a.textContent || "").trim();
    var ziel = a.href;

    oeffneDokument(ziel, name);
  });

  document.getElementById("editor-win-close")
    .addEventListener("click", function () { schliesse(); });

  // Bearbeiten laesst sich nur die Kopie: anlegen und gleich darin weiter
  el.kopie.addEventListener("click", async function () {
    if (!offen || !offen.kopie) return;
    el.kopie.disabled = true;
    var neu = await offen.kopie();
    el.kopie.disabled = false;
    if (neu) oeffneDokument(neu.url, neu.name);
  });

  // "Eigener Tab": der Browser oeffnet den Tab selbst (Standardverhalten des
  // Links — ein window.open NACH einem await waere ohne Nutzergeste und wuerde
  // als Popup geblockt). Danach soll das Dokument nicht zweimal offen sein:
  // die eingebettete Ansicht speichert, schliesst und geht zurueck in die
  // Dateien. Beide haengen kurz an derselben DS-Sitzung (gleicher Key), es
  // geht also nichts verloren. auxclick: Mittelklick oeffnet ebenfalls.
  function inEigenenTab(e) {
    if (e.type === "auxclick" && e.button !== 1) return;
    if (!offen) return;
    setTimeout(function () { schliesse(); }, 0);
  }
  el.newtab.addEventListener("click", inEigenenTab);
  el.newtab.addEventListener("auxclick", inEigenenTab);

  // Wechselt man in eine andere Ansicht, bleibt das Dokument OFFEN (die
  // Sitzung laeuft weiter); der Knopf in der Kopfleiste holt es zurueck.

  oeffneAusUrl();
}
