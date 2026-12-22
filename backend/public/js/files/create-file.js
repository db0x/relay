// Symbol-Buttons "Neue Datei": Dateityp übernehmen, Titel anpassen, Dialog öffnen
//
// Zweiter Weg herein: ?neu=<endung> in der Adresse. Den benutzt eine Voltage-App,
// die fuer genau einen Dateityp zustaendig ist und OHNE Datei gestartet wurde —
// dann ist "neue Datei dieser Art" die einzige sinnvolle Absicht. Im Browser
// passiert nichts Besonderes: der Parameter kommt dort schlicht nicht vor.
import { openDlg, closeMenus } from "../core/dialogs.js";
import { inNeuemTab } from "../core/doktab.js";
import { imVoltage } from "../core/voltage.js";
import { editorMobil } from "../core/mobil.js";
import { BASE_URL } from "../core/base.js";
import { t } from "../core/i18n.js";

var createTitles = {
  docx: t("create.docx.title"),
  xlsx: t("create.xlsx.title"),
  pptx: t("create.pptx.title"),
  txt: t("create.txt.title"),
};
var createNameLabels = {
  docx: t("create.docx.name"),
  xlsx: t("create.xlsx.name"),
  pptx: t("create.pptx.name"),
  txt: t("create.txt.name"),
};
// Textdateien haben kein eigenes Symbol, sie nehmen das aus dem Symbolsatz
var createIcons = { txt: "mimetypes/text-x-generic" };

// Dialog fuer eine Dateiart oeffnen. `ganzseitig` merkt sich im Formular, dass
// die neue Datei danach ganzseitig im Editor aufgehen soll statt in der Liste —
// siehe routes/browse.js, /create.
function oeffneCreateDialog(ext, ganzseitig) {
  var createDlg = document.getElementById("dlg-create");
  if (!createDlg || !createTitles[ext]) return false;
  document.getElementById("dlg-create-title").textContent = createTitles[ext] || t("create.title");
  document.getElementById("dlg-create-name-label").textContent =
    createNameLabels[ext] || t("create.nameLabel");
  document.getElementById("dlg-create-ext").value = ext;
  var icon = document.getElementById("dlg-create-icon");
  icon.src = BASE_URL + "/static/img/" + (createIcons[ext] || ext) + ".svg";
  var nameInput = document.getElementById("dlg-create-name");
  nameInput.value = "";
  // Sprache startet bei jedem Oeffnen wieder auf dem Default (Deutsch)
  var langSelect = document.getElementById("dlg-create-lang");
  if (langSelect) {
    langSelect.value = langSelect.dataset.default;
    // reiner Text traegt keine Dokumentsprache
    langSelect.hidden = document.getElementById("dlg-create-lang-label").hidden = ext === "txt";
  }
  document.getElementById("dlg-create-hint").hidden = ext !== "txt";
  // Ordner ebenso: bei jedem Oeffnen der, den man gerade ansieht. Eine
  // Wahl vom letzten Mal darf nicht stillschweigend haengenbleiben —
  // sonst laege die Datei woanders, als man es erwartet.
  var dirSelect = document.getElementById("dlg-create-dir");
  var pageEl = document.getElementById("page");
  if (dirSelect && pageEl) dirSelect.value = pageEl.dataset.dir || "";
  var flagge = document.getElementById("dlg-create-ganzseitig");
  if (flagge) flagge.value = ganzseitig ? "1" : "";
  // Werte wurden programmatisch gesetzt -> Button-Zustand neu bewerten
  nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  openDlg(createDlg);
  nameInput.focus();
  return true;
}

// root-skopiert: Die Erstellen-Knoepfe sitzen in der Titelleiste des
// Dateifensters und werden beim Ordnerwechsel mitgetauscht (folder-nav.js) —
// ohne erneutes Binden waeren sie nach der ersten Navigation wirkungslos.
// Der Dialog selbst liegt ausserhalb von #page und bleibt bestehen.
export function bindCreateButtons(root) {
  if (!document.getElementById("dlg-create")) return;
  root.querySelectorAll("[data-create]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      closeMenus(); // dieselben Knoepfe sitzen auch im Anwendungs-Menue
      oeffneCreateDialog(btn.dataset.create, false);
    });
  });
}

// ?neu=<endung> auswerten und die Marke danach aus der Adresse nehmen —
// dasselbe Muster wie ?open= und ?hl=: ein Neuladen soll den Dialog nicht
// erneut aufreissen, und die Adresse soll teilbar bleiben.
function ausUrl() {
  var ext;
  try { ext = new URL(location.href).searchParams.get("neu"); } catch (e) { return; }
  if (!ext) return;
  var sauber = new URL(location.href);
  sauber.searchParams.delete("neu");
  history.replaceState(null, "", sauber.pathname + sauber.search + sauber.hash);
  oeffneCreateDialog(ext, true);
}

// "Dokumente in neuem Tab" (Konto-Dialog, core/doktab.js): das Formular geht dann
// selbst in einen neuen Tab (target=_blank, im Klick — also kein Popup-Blocker)
// und mit ganzseitig=1 direkt in den Editor (routes/browse.js). Diese Seite
// bleibt stehen, der Dialog geht zu; die neue Datei taucht ueber den Abgleich
// der Liste von selbst auf (js/folder-nav.js). Ohne die Wahl, oder in Voltage,
// bleibt es beim Weg ueber ?open= in die eingebettete Ansicht.
function bindNeuerTab() {
  var dlg = document.getElementById("dlg-create");
  var form = dlg && dlg.querySelector('form[action$="/create"]');
  var flagge = document.getElementById("dlg-create-ganzseitig");
  if (!form || !flagge) return;
  form.addEventListener("submit", function () {
    // Text geht immer im Text-Editor auf, nie in einem eigenen Tab
    if (document.getElementById("dlg-create-ext").value === "txt") return;
    if (!inNeuemTab() || imVoltage() || flagge.value === "1") return;
    form.target = "_blank";
    flagge.value = "1";
    // Telefon: der neue Tab soll gleich die Touch-Fassung des Editors laden
    // (routes/browse.js haengt dann ?m=1 an die Editor-Adresse)
    var m = document.createElement("input");
    m.type = "hidden"; m.name = "m"; m.value = editorMobil() ? "1" : "";
    form.appendChild(m);
    setTimeout(function () {
      form.removeAttribute("target");
      flagge.value = "";
      m.remove();
      dlg.close();
    }, 0);
  });
}

export function initCreateFileDialog() {
  bindCreateButtons(document);
  bindNeuerTab();
  ausUrl();
}
