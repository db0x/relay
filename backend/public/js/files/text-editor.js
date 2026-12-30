// Text-Editor: json, txt, xml, yaml, Skripte, ... — alles, was laut MIME-Typ
// Text ist (texttypen.js im Backend). Ein Dialog wie der Notiz-Editor, aber
// ohne Markdown: eine Spalte, Zeilennummern, sonst nichts.
//
// Aufgerufen wird er von files/editor-view.js (oeffneDokument) — dort laufen
// Dateiliste, Suche, Verweise im Notiztext und frisch angelegte Dateien
// zusammen.
//
// Anders als bei Notizen laedt das Speichern die Seite NICHT neu: man bleibt
// im Text und kann weiterschreiben. Dafuer fragt das Schliessen nach, wenn
// noch etwas ungespeichert ist.
import { openDlg, schliesseDlg, showNotice } from "../core/dialogs.js";
import { bindDialogLage } from "../core/dialog-lage.js";
import { BASE_URL, schreibKopf } from "../core/base.js";
import { frage } from "../core/confirm.js";
import { t } from "../core/i18n.js";

// --- Was ist Text? ---------------------------------------------------------
// Zwilling von istText() in texttypen.js; die Listen kommen von dort.
var meta = document.querySelector('meta[name="relay-text"]');
var ENDUNGEN = new Set(meta ? meta.content.split(" ") : []);
var NAMEN = new Set(meta ? meta.dataset.namen.split(" ") : []);

export function istText(name) {
  var n = name.toLowerCase(), punkt = n.lastIndexOf(".");
  return punkt === -1 ? NAMEN.has(n) : ENDUNGEN.has(n.slice(punkt + 1));
}

// Adresse einer Datei -> Ziel fuer oeffneText, oder null, wenn es kein Text ist.
//   /edit/<owner>/<pfad>                   eigene und freigegebene Dateien
//   /edit/~lib/<pfad>, /lib/download/<pfad> Bibliothek
export function textZiel(href) {
  var pfad;
  try { pfad = new URL(href, location.href).pathname; } catch (e) { return null; }
  if (BASE_URL && pfad.indexOf(BASE_URL + "/") === 0) pfad = pfad.slice(BASE_URL.length);
  var lib = /^\/(?:edit\/~lib|lib\/download)\/(.+)$/.exec(pfad);
  var eigen = lib ? null : /^\/edit\/([^/]+\/.+)$/.exec(pfad);
  if (!lib && !eigen) return null;
  var rest = (lib || eigen)[1];
  var name;
  try { name = decodeURIComponent(rest.split("/").pop()); } catch (e) { return null; }
  // Die Notiz als PDF (/edit/notepdf/…) endet auf .pdf und faellt hier heraus
  if (!istText(name)) return null;
  return {
    name: name,
    url: BASE_URL + (lib ? "/lib/text/" : "/text/") + rest,
    download: BASE_URL + (lib ? "/lib/download/" : "/download/") + rest,
  };
}

// --- Dialog ----------------------------------------------------------------
var el = null;
var lage = null;
var cm = null;          // CodeMirror; ohne Vendor-JS bleibt die Textarea
var datei = null;       // { name, url, stand, schreibbar, kodierung, ende }
var gespeichert = "";   // Text, wie er zuletzt auf der Platte stand
var laeuft = false;     // Speichern unterwegs
var marke = 0;          // nur die Antwort zum zuletzt geoeffneten Ziel zaehlt
var UMBRUCH = "relay-text-wrap";

function umbruch() { return localStorage.getItem(UMBRUCH) !== "0"; }
function wert() { return cm ? cm.getValue() : el.input.value; }
function geaendert() { return !!datei && datei.schreibbar && wert() !== gespeichert; }

function melde(text, fehler) {
  el.status.textContent = text || "";
  el.status.classList.toggle("text-fehler", !!fehler);
}

function zeigeInfo() {
  var teile = [datei.kodierung, datei.ende];
  if (cm) {
    var c = cm.getCursor();
    teile.unshift(t("text.position", { line: c.line + 1, col: c.ch + 1 }));
  }
  if (!datei.schreibbar) teile.push(t("text.readOnly"));
  el.info.textContent = teile.join(" · ");
}

function zeigeZustand() {
  el.save.disabled = laeuft || !geaendert();
  var h = cm ? cm.historySize() : { undo: 0, redo: 0 };
  el.undo.disabled = !h.undo;
  el.redo.disabled = !h.redo;
}

// Einruecken wie die Datei selbst: Tabs, wenn sie Tabs benutzt, sonst so viele
// Leerzeichen wie die erste eingerueckte Zeile (YAML vertraegt keine Tabs).
function einrueckung(text) {
  if (/^\t/m.test(text)) return { indentWithTabs: true, tabSize: 4, indentUnit: 4 };
  var m = /^( {2,8})\S/m.exec(text);
  var n = m ? m[1].length : 2;
  return { indentWithTabs: false, tabSize: n, indentUnit: n };
}

function baueEditor() {
  if (cm || !window.CodeMirror) return;
  cm = CodeMirror.fromTextArea(el.input, {
    mode: "text/plain",
    theme: "github",
    lineNumbers: true,
    lineWrapping: umbruch(),
    extraKeys: {
      Tab: function (c) {
        if (c.somethingSelected()) c.execCommand("indentMore");
        else c.execCommand(c.getOption("indentWithTabs") ? "insertTab" : "insertSoftTab");
      },
      "Shift-Tab": "indentLess",
    },
  });
  cm.on("change", function () { melde(""); zeigeZustand(); });
  cm.on("cursorActivity", function () { if (datei) zeigeInfo(); });
}

function fuelle(text) {
  if (!cm) {
    el.input.value = text;
    el.input.readOnly = !datei.schreibbar;
    return;
  }
  var e = einrueckung(text);
  Object.keys(e).forEach(function (k) { cm.setOption(k, e[k]); });
  // Die Browsersuche (Strg+F) findet nur, was im Dokument steht; CodeMirror
  // zeichnet sonst bloss den sichtbaren Ausschnitt. Bei grossen Dateien
  // waere das zu traege.
  cm.setOption("viewportMargin", text.length < 300000 ? Infinity : 10);
  cm.setOption("readOnly", !datei.schreibbar);
  cm.setValue(text);
  cm.clearHistory();
  cm.setCursor(0, 0);
}

// ziel: aus textZiel(). anders: was stattdessen passieren soll, wenn der
// Editor die Datei nicht nimmt (zu gross, doch kein Text).
// ziel.lies statt ziel.url: der Text kommt nicht vom Server, sondern aus dem
// Browser (entschluesselte Datei aus dem Chat).
export async function oeffneText(ziel, anders) {
  if (!el) return anders();
  var meine = ++marke;
  var antwort, d;
  try {
    if (ziel.lies) {
      d = await ziel.lies();
      if (meine !== marke) return;
      if (!d) return anders();
    } else {
      antwort = await fetch(ziel.url, {
        headers: { "X-Requested-With": "fetch" }, credentials: "same-origin",
      });
      if (meine !== marke) return;
      if (antwort.status === 413 || antwort.status === 415) return anders();
      if (!antwort.ok) throw new Error(antwort.status);
      d = await antwort.json(); // wirft auch, wenn die Anmeldung abgelaufen ist
    }
  } catch (e) {
    if (meine === marke) showNotice(ziel.name, t("text.err.load"), { danger: true });
    return;
  }
  if (meine !== marke) return;

  datei = {
    name: ziel.name, url: ziel.url, stand: d.stand, schreibbar: d.schreibbar,
    kodierung: d.kodierung, ende: d.ende,
  };
  gespeichert = d.text;
  el.titel.textContent = ziel.name;
  var ext = ziel.name.toLowerCase().split(".").pop();
  el.icon.src = BASE_URL + "/fileicon/" + encodeURIComponent(ext);
  el.download.href = ziel.download;
  el.download.download = ziel.lies ? ziel.name : "";
  el.save.hidden = el.undo.hidden = el.redo.hidden = el.trenner.hidden = !d.schreibbar;

  lage.setze();
  openDlg(el.dlg);
  baueEditor();
  fuelle(d.text);
  if (cm) cm.refresh(); // war beim Fuellen evtl. unsichtbar -> neu messen
  melde("");
  zeigeInfo();
  zeigeZustand();
  if (d.schreibbar) (cm || el.input).focus();
}

async function speichere() {
  if (laeuft || !geaendert()) return;
  var d = datei, text = wert();
  laeuft = true;
  zeigeZustand();
  melde(t("text.saving"));
  var fehler = "";
  try {
    var r = await fetch(d.url, {
      method: "POST",
      headers: schreibKopf({ "Content-Type": "application/json", "X-Requested-With": "fetch" }),
      credentials: "same-origin",
      body: JSON.stringify({ text: text, stand: d.stand }),
    });
    if (r.status === 409) {
      d.stand = (await r.json()).stand; // noch einmal speichern = ueberschreiben
      fehler = t("text.err.changed");
    } else if (r.status === 413) {
      fehler = t("text.err.tooBig");
    } else if (!r.ok) {
      throw new Error(r.status);
    } else {
      var neu = await r.json();
      d.stand = neu.stand;
      d.kodierung = neu.kodierung;
      if (d === datei) gespeichert = text;
    }
  } catch (e) {
    fehler = t("text.err.save");
  }
  laeuft = false;
  if (d !== datei) return; // inzwischen geschlossen
  melde(fehler || t("text.saved"), !!fehler);
  zeigeInfo();
  zeigeZustand();
}

export function initTextEditor() {
  var dlg = document.getElementById("dlg-text");
  if (!dlg) return;
  function id(x) { return document.getElementById("text-" + x); }
  el = {
    dlg: dlg, titel: id("title"), icon: id("icon"), download: id("download"),
    input: id("input"), info: id("info"), status: id("status"), save: id("save"),
    undo: id("undo"), redo: id("redo"), wrap: id("wrap"),
    trenner: dlg.querySelector(".note-tb-sep"),
  };
  lage = bindDialogLage(dlg, {
    griff: id("resize"),
    key: function () { return "relay-text-size"; },
    beiGroesse: function () { if (cm) cm.refresh(); },
  });

  el.save.addEventListener("click", speichere);
  el.input.addEventListener("input", function () { melde(""); zeigeZustand(); }); // ohne CodeMirror
  el.undo.addEventListener("click", function () { if (cm) { cm.undo(); cm.focus(); } });
  el.redo.addEventListener("click", function () { if (cm) { cm.redo(); cm.focus(); } });
  el.wrap.setAttribute("aria-pressed", String(umbruch()));
  el.wrap.addEventListener("click", function () {
    var an = !umbruch();
    localStorage.setItem(UMBRUCH, an ? "1" : "0");
    el.wrap.setAttribute("aria-pressed", String(an));
    if (cm) cm.setOption("lineWrapping", an);
  });

  // Strg/Cmd+S im ganzen Dialog — auch ohne Aenderung abfangen, sonst bietet
  // der Browser an, die Seite zu speichern
  dlg.addEventListener("keydown", function (e) {
    if (e.key.toLowerCase() !== "s" || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    e.preventDefault();
    speichere();
  });

  id("close").addEventListener("click", function () { schliesseDlg(dlg); });
  dlg.addEventListener("relay:schliessen", function (e) {
    if (!geaendert()) return;
    e.preventDefault();
    frage(t("text.confirmDiscard", { name: datei.name }), t("text.discard")).then(function (ja) {
      if (ja) dlg.close();
      else if (cm) cm.focus();
    });
  });
  dlg.addEventListener("close", function () { datei = null; });
  window.addEventListener("beforeunload", function (e) {
    if (geaendert()) e.preventDefault();
  });
}
