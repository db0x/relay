// Einstiegspunkt der Startseite: Bootstrap + Verdrahtung aller Module.
// Läuft als ES-Modul (type="module"), daher automatisch erst nach dem
// Parsen des DOM und nur einmal ausgewertet.
import { BASE_URL } from "./core/base.js";
import { createWindow } from "./core/window.js";
import { initDialogCore } from "./core/dialogs.js";
import { initTooltips } from "./core/tooltips.js";
import { initBoard } from "./board.js";
import { initNotifications, highlightFromUrl } from "./notifications.js";
import { initConfirmDialog } from "./core/confirm.js";
import { initFormWatch } from "./core/form-watch.js";
import { initAccountDialog } from "./account/account-dialog.js";
import { initCreateFileDialog } from "./files/create-file.js";
import { initUpload } from "./files/upload.js";
import { initOwnFilter } from "./files/own-filter.js";
import { initImageView } from "./files/image-view.js";
import { initVideoView } from "./files/video-view.js";
import { initAudioView } from "./files/audio-view.js";
import { initEditorView } from "./files/editor-view.js";
import { initNotes } from "./notes/notes.js";
import { initBackupDialog } from "./backup.js";
import { initLibraryPicker } from "./library-picker.js";
import { initFolderNav } from "./folder-nav.js";
import { initScrollbars } from "./core/scrollbars.js";
import { initSearch } from "./search.js";
import { initChat } from "./chat/chat.js";
import { initCircleKeyHook } from "./account/circle-key.js";

// Zurueck-Navigation aus dem Editor: der Browser stellt die Seite sonst aus
// dem bfcache wieder her — eingefroren mit offenem Dialog und veralteter
// Dateiliste. Bei einer bfcache-Wiederherstellung deshalb frisch laden.
window.addEventListener("pageshow", function (e) {
  if (e.persisted) location.reload();
});

// Statusmeldungen unten mittig: nach 2,5s ausblenden und aus dem Layout
// nehmen (der Fade dauert .4s, danach display:none -> keine Klick-Sperre).
var flashTray = document.getElementById("flash-tray");
if (flashTray) {
  setTimeout(function () {
    flashTray.classList.add("flash-hide");
    flashTray.addEventListener("transitionend", function () {
      flashTray.hidden = true;
    }, { once: true });
  }, 2500);
}

initDialogCore();
initTooltips();
initConfirmDialog();
initFormWatch();
initAccountDialog();
initCreateFileDialog();
initUpload();
initOwnFilter();
initImageView();
initVideoView();
  initAudioView();
// Eigene Bildlaufleisten fuer Menues, Dialoge und Vorschauen. Die FENSTER
// versorgt createWindow selbst — jede kuenftige Ansicht bekommt sie damit
// automatisch, ohne hier etwas nachzutragen.
initScrollbars();

// Fenster des "Desktops" — jedes mit eigenem Schluessel in desktop_layout.
// MUESSEN vor initNotes() stehen: das Standard-Layout der Notiz-Icons richtet
// sich nach der Lage der Dateiliste, die hier erst gesetzt wird.
var pageWindow = createWindow({
  el: document.getElementById("page"),
  toggleBtn: document.getElementById("page-toggle"),
  minBtn: "#page-minimize", key: "page", baseUrl: BASE_URL,
});
createWindow({
  el: document.getElementById("board"),
  toggleBtn: document.getElementById("board-toggle"),
  minBtn: "#board-minimize", key: "board", baseUrl: BASE_URL,
  cascade: 1, // versetzt zur Dateiliste starten, solange keine Lage gemerkt ist
});
var chatWindow = createWindow({
  el: document.getElementById("chat"),
  toggleBtn: document.getElementById("chat-toggle"),
  minBtn: "#chat-minimize", maxBtn: "#chat-max", key: "chat", baseUrl: BASE_URL,
  cascade: 2, // drittes Fenster, wieder ein Stueck versetzt
  // Liste und Verlauf rollen je fuer sich (eigene Leisten in js/chat/)
  scroll: false, minWidth: 320, minHeight: 360,
});
// Editor-Fenster (Euro-Office). scroll:false — sein Inhalt ist ein iframe und
// rollt selbst; eine Huelle darum waere nur im Weg. maxBtn: "Auf
// Fenstergroesse", das Umschalten macht createWindow.
var editorWindow = createWindow({
  el: document.getElementById("editor-win"),
  toggleBtn: document.getElementById("editor-toggle"),
  minBtn: "#editor-win-minimize", maxBtn: "#editor-win-max",
  key: "editor", baseUrl: BASE_URL,
  cascade: 3, scroll: false, minWidth: 480, minHeight: 320,
});

// notes-Modul MUSS vor der Ordnernavigation initialisiert sein: die
// zurueckgegebene bindNoteOpen-Funktion wird beim Rebind nach einem
// Ordnerwechsel gebraucht.
var notes = initNotes();
initBoard({ baseUrl: BASE_URL, notes: notes });
initBackupDialog();
// Ordnerauswahl der Bibliothek (nur im Admin-Dialog vorhanden)
initLibraryPicker();
initFolderNav({ bindNoteOpen: notes && notes.bindNoteOpen });
// Suche im Anwendungs-Menue. Braucht bindNoteOpen aus demselben Grund wie die
// Ordnernavigation: gefundene Notizen sollen im Notiz-Dialog aufgehen.
initSearch({ baseUrl: BASE_URL, bindNoteOpen: notes && notes.bindNoteOpen });

// Dokumente in Euro-Office oeffnen, ohne Relay zu verlassen. Braucht sein
// Fenster, um es beim Oeffnen aufzuklappen und beim Schliessen wegzuraeumen.
initEditorView({ win: editorWindow });

// Chat: Relays Oberflaeche fuer den Messenger circle (js/chat/chat.js).
// circle selbst ist nur noch Server hinter /circle/; ver- und entschluesselt
// wird hier im Browser.
initChat({ chatWindow: chatWindow });
// Passwortwechsel im Konto-Dialog: den Schluessel des Messengers (circle)
// mitnehmen, sonst waere der Verlauf danach nicht mehr zu oeffnen
// (js/account/circle-key.js).
initCircleKeyHook();

// Nachrichten (Glocke am Avatar). Braucht das Fenster der Dateiliste, um beim
// Sprung zu einer Datei ein eingeklapptes Fenster wieder aufzuklappen.
// (Chat-Nachrichten meldet circle selbst — am Chat-Knopf und per Web Push.)
initNotifications({ pageWindow: pageWindow });
highlightFromUrl();
