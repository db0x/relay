// --- AJAX-Ordnernavigation --------------------------------------------
// Ordnerwechsel, Breadcrumb und Sortierung tauschen nur den Inhalt der
// Dateien-Ansicht (#page) und die Zeilen-Dialoge (#row-dialogs) aus.
// Kopfleiste, Fusszeile und die anderen Ansichten bleiben stehen -> kein
// Neuaufbau, und schneller. #page/#row-dialogs bleiben als Container
// erhalten; nur ihr innerHTML wird ersetzt.
import { bindMenuButtons, bindRowMenuItemClose, bindDataDialog, bindDialogClose, closeAllDialogs, dlgStack } from "./core/dialogs.js";
import { bindTips } from "./core/tooltips.js";
import { bindConfirmForms } from "./core/confirm.js";
import { bindOwnOnly } from "./files/own-filter.js";
import { bindUpload } from "./files/upload.js";
import { bindCreateButtons } from "./files/create-file.js";
import { bindImageOpen, bindImageThumbs } from "./files/image-view.js";
import { bindVideoOpen } from "./files/video-view.js";
import { bindAudioOpen } from "./files/audio-view.js";

// config: { bindNoteOpen } — bindNoteOpen(root) aus dem Notiz-Modul, oder
// null, wenn keine Notiz-UI vorhanden ist.
export function initFolderNav(config) {
  var bindNoteOpen = config.bindNoteOpen;
  var pageEl = document.getElementById("page");
  var rowDialogsEl = document.getElementById("row-dialogs");
  if (!pageEl || !rowDialogsEl) return;

  // Pfad der Listen-Seite selbst (BASE_PATH + "/"): beim initialen Laden
  // dieser Seite ist location.pathname bereits genau dieser Pfad, egal
  // welcher Unterordner ueber ?p= angezeigt wird.
  var listPath = location.pathname;
  var navToken = 0;

  // Navigiert dieser Link INNERHALB der Liste (Ordner, Breadcrumb, Sort)?
  // Nur solche fangen wir ab — /edit/ (Editor) und /download/ nicht.
  function isListNav(a) {
    if (!a || a.target === "_blank" || a.hasAttribute("download")) return false;
    var u;
    try { u = new URL(a.href); } catch (e) { return false; }
    return u.origin === location.origin && u.pathname === listPath;
  }

  function rebindFolder() {
    bindMenuButtons(pageEl);
    bindRowMenuItemClose(pageEl);
    bindDataDialog(pageEl);
    bindTips(pageEl);
    bindOwnOnly(pageEl);
    bindUpload(pageEl);        // Upload-Formular sitzt im Fensterkopf
    bindCreateButtons(pageEl); // ebenso die "Neue Datei"-Icons
    bindImageOpen(pageEl);     // Bildnamen oeffnen die Vorschau
    bindImageThumbs(pageEl);   // Rueckfall-Icon fuer kaputte Vorschaubilder
    bindVideoOpen(pageEl);     // Videonamen oeffnen den Abspiel-Dialog
    bindAudioOpen(pageEl);     // Tondateien ebenso (mit Wiedergabeliste)
    if (bindNoteOpen) bindNoteOpen(pageEl);
    bindConfirmForms(pageEl);
    // Zeilen-Dialoge: Backdrop-Buchhaltung beim Schliessen + "Freigabe entziehen"
    bindDialogClose(rowDialogsEl);
    bindConfirmForms(rowDialogsEl);
  }

  // Formulare, die in einen Ordner schreiben (Hochladen, Neuer Ordner, Neue
  // Datei), schicken den Zielordner als verstecktes dir-Feld mit. Die Dialoge
  // dlg-create/dlg-mkdir liegen AUSSERHALB von #page und werden beim
  // Ordnerwechsel darum nicht mitgetauscht — ohne dieses Nachziehen behielten
  // sie den Ordner vom Seitenaufbau und legten alles in der Wurzel an.
  // Auch das <select> im "Neue Datei"-Dialog traegt name="dir" — es zeigt den
  // Zielordner und muss beim Ordnerwechsel genauso nachziehen wie die
  // versteckten Felder.
  function syncDirFields(dir) {
    document.querySelectorAll('input[name="dir"],select[name="dir"]').forEach(function (el) {
      el.value = dir;
    });
  }

  // Gerollt wird der Bereich zwischen Kopfleiste und Fusszeile (<main>).
  function rollFlaeche() {
    return document.getElementById("ansichten");
  }

  // leise: selbsttaetiges Nachladen desselben Ordners. Dann bleibt die
  // Rollposition stehen — wer gerade unten in einer langen Liste liest, soll
  // nicht dadurch nach oben gerissen werden, dass jemand anders eine Datei
  // hochgeladen hat.
  function swapFolder(doc, leise) {
    var rollVorher = leise ? (rollFlaeche() || {}).scrollTop || 0 : 0;
    // offene Menues/Dialoge zu, bevor ihre Knoten verschwinden
    closeAllDialogs();
    var newPage = doc.getElementById("page");
    if (!newPage) return false; // kein Listen-Dokument (z.B. Login) -> Vollreload
    var newRows = doc.getElementById("row-dialogs");
    pageEl.innerHTML = newPage.innerHTML;
    rowDialogsEl.innerHTML = newRows ? newRows.innerHTML : "";
    // ALLE data-* der neuen Liste uebernehmen: Ordner, Fingerabdruck UND die
    // Zahlen fuer die Fusszeile (data-ordner/-dateien/-groesse/-speicher).
    // Frueher nur dir+fp — die Fusszeile zeigte dann im Unterordner noch die
    // Zahlen des vorigen Ordners.
    Object.keys(newPage.dataset).forEach(function (k) {
      pageEl.dataset[k] = newPage.dataset[k];
    });
    pageEl.dataset.dir = newPage.dataset.dir || "";
    pageEl.dataset.fp = newPage.dataset.fp || "";
    syncDirFields(pageEl.dataset.dir);
    // Ein anderer Ordner faengt oben an; leises Nachladen bleibt, wo es war.
    var rumpf = rollFlaeche();
    if (rumpf) rumpf.scrollTop = 0;
    rebindFolder();
    // Fusszeile: neue Zahlen (core/status.js)
    document.dispatchEvent(new CustomEvent("relay:ordner"));
    if (leise && rollVorher) {
      var flaeche = rollFlaeche();
      if (flaeche) flaeche.scrollTop = rollVorher;
    }
    return true;
  }

  function navigateTo(url, push, leise) {
    var token = ++navToken;
    fetch(url, { headers: { "X-Requested-With": "fetch" }, credentials: "same-origin" })
      .then(function (r) {
        if (!r.ok) throw new Error(r.status);
        return Promise.all([r.text(), r.url]);
      })
      .then(function (res) {
        if (token !== navToken) return; // eine neuere Navigation hat uebernommen
        var doc = new DOMParser().parseFromString(res[0], "text/html");
        if (!swapFolder(doc, leise)) { location.assign(url); return; }
        if (push) history.pushState({ relayNav: true }, "", res[1] || url);
        var t = doc.querySelector("title");
        if (t) document.title = t.textContent;
      })
      .catch(function () { location.assign(url); }); // Fehler -> normale Navigation
  }

  // Delegation auf dem BLEIBENDEN #page -> ueberlebt jeden innerHTML-Tausch
  pageEl.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0
      || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest("a");
    if (!isListNav(a)) return;
    e.preventDefault();
    navigateTo(a.href, true);
  });
  // Ausgangs-URL in die History, damit der erste Zurueck-Schritt hierher fuehrt
  history.replaceState({ relayNav: true }, "", location.href);
  window.addEventListener("popstate", function () {
    navigateTo(location.href, false);
  });

  // --- Selbsttaetiges Nachladen ------------------------------------------
  // Legt jemand anders eine Datei ab, gibt etwas frei oder waechst die
  // Bibliothek, soll die Liste das von allein merken — ohne dass man F5
  // drueckt.
  //
  // Gefragt wird NICHT nach der Liste, sondern nach einem Fingerabdruck
  // (GET /changed): gemessen kostet die volle Liste rund 13 ms und 68 KB, der
  // Fingerabdruck einen Bruchteil einer Millisekunde und ein paar Byte. Der
  // teure Weg (navigateTo, derselbe wie beim Ordnerwechsel) laeuft erst, wenn
  // der Wert wirklich abweicht — im Normalfall also nie.
  var POLL_MS = 10000;

  // Nur solange jemand hinsieht. Ein vergessener Hintergrund-Tab soll nicht
  // tage lang im Takt fragen — und beim Zurueckkommen ist die Liste ohnehin
  // sofort dran (siehe visibilitychange).
  function sichtbar() { return document.visibilityState === "visible"; }

  // Tauschen wuerde offene Dialoge und Menues wegreissen (swapFolder ruft
  // closeAllDialogs). Wer gerade eine Freigabe einstellt, verlöre seine
  // Eingabe — also warten wir einfach bis zum naechsten Takt.
  function darfTauschen() {
    if (dlgStack.length) return false;
    return !document.querySelector(".menu-panel:not([hidden])");
  }

  // Die Aenderungsabfrage liegt neben der Liste (BASE + "/changed") und
  // bekommt denselben Ordner mit, den die Seite gerade zeigt.
  function changedUrl() {
    var p = "";
    try { p = new URL(location.href).searchParams.get("p") || ""; } catch (e) { p = ""; }
    return listPath + "changed" + (p ? "?p=" + encodeURIComponent(p) : "");
  }

  var pruefeLaeuft = false;
  function pruefeAenderung() {
    if (!sichtbar() || pruefeLaeuft) return;
    var fp = pageEl.dataset.fp;
    if (!fp) return;                    // ohne Ausgangswert nichts zu vergleichen
    pruefeLaeuft = true;
    fetch(changedUrl(), { headers: { "X-Requested-With": "fetch" }, credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        pruefeLaeuft = false;
        if (!d || d.fp === pageEl.dataset.fp) return;
        // Zwischenzeitlich woandershin navigiert? Dann galt die Antwort einem
        // anderen Ordner — der naechste Takt fragt den richtigen.
        if (fp !== pageEl.dataset.fp) return;
        if (!darfTauschen()) return;
        navigateTo(location.href, false, true);
      })
      .catch(function () { pruefeLaeuft = false; });  // Netz weg: einfach weiter
  }

  setInterval(pruefeAenderung, POLL_MS);
  // Zurueck im Tab: sofort nachsehen statt bis zum naechsten Takt zu warten —
  // genau in diesem Moment schaut man ja auf die Liste.
  document.addEventListener("visibilitychange", function () {
    if (sichtbar()) pruefeAenderung();
  });
}
