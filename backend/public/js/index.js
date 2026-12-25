// Einstiegspunkt der Startseite: Verdrahtung aller Module.
// Läuft als ES-Modul (type="module"), daher automatisch erst nach dem
// Parsen des DOM und nur einmal ausgewertet.
import { BASE_URL } from "./core/base.js";
import { initAnsichten, ansicht } from "./core/ansichten.js";
import { initSeitenmenue } from "./core/seitenmenue.js";
import { initRollleiste } from "./core/rollleiste.js";
import { initStatus } from "./core/status.js";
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
import { initZeilenklick } from "./files/zeilenklick.js";
import { initTheme } from "./core/theme.js";
import { initSprache } from "./core/sprache.js";
import { initDokTab } from "./core/doktab.js";
import { initImageView } from "./files/image-view.js";
import { initVideoView } from "./files/video-view.js";
import { initAudioView } from "./files/audio-view.js";
import { initTextEditor } from "./files/text-editor.js";
import { initEditorView } from "./files/editor-view.js";
import { initNotes } from "./notes/notes.js";
import { initBackupDialog } from "./backup.js";
import { initLibraryPicker } from "./library-picker.js";
import { initFolderNav } from "./folder-nav.js";
import { initSearch } from "./search.js";
import { initChat } from "./chat/chat.js";
import { initMedia } from "./media/media.js";
import { initMediaZuordnen } from "./media/zuordnen.js";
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
initZeilenklick();
initTheme();
initSprache();
initDokTab();
initImageView();
initVideoView();
initAudioView();
// Ansichten (Dateien | Board | Chat | Dokument) und die Fusszeile. Relay
// startet immer in den Dateien.
initMedia();
initMediaZuordnen();
initRollleiste();
initAnsichten();
initSeitenmenue();
initStatus();

// notes-Modul MUSS vor der Ordnernavigation initialisiert sein: die
// zurueckgegebene bindNoteOpen-Funktion wird beim Rebind nach einem
// Ordnerwechsel gebraucht.
var notes = initNotes();
initBoard({ baseUrl: BASE_URL, notes: notes });
initBackupDialog();
// Ordnerauswahl der Bibliothek (nur im Admin-Dialog vorhanden)
initLibraryPicker();
initFolderNav({ bindNoteOpen: notes && notes.bindNoteOpen });
// Suche in der Kopfleiste. Braucht bindNoteOpen aus demselben Grund wie die
// Ordnernavigation: gefundene Notizen sollen im Notiz-Dialog aufgehen.
initSearch({ baseUrl: BASE_URL, bindNoteOpen: notes && notes.bindNoteOpen });

// Text-Editor: VOR der Dokument-Ansicht, die reicht ihm Textdateien weiter
// (auch gleich beim Start ueber ?open=).
initTextEditor();
// Dokumente in Euro-Office oeffnen, ohne Relay zu verlassen — in der Ansicht
// "Dokument"; Schliessen fuehrt zurueck in die Dateien.
initEditorView({ win: ansicht("editor-win") });

// Chat: Relays Oberflaeche fuer den Messenger circle (js/chat/chat.js).
// circle selbst ist nur noch Server hinter /circle/; ver- und entschluesselt
// wird hier im Browser.
initChat({ chatWindow: ansicht("chat") });
// Passwortwechsel im Konto-Dialog: den Schluessel des Messengers (circle)
// mitnehmen, sonst waere der Verlauf danach nicht mehr zu oeffnen
// (js/account/circle-key.js).
initCircleKeyHook();

// Nachrichten (Glocke am Avatar). Braucht die Ansicht "Dateien", um fuer den
// Sprung zu einer Datei dorthin zu wechseln.
// (Chat-Nachrichten meldet circle selbst — am Chat-Knopf und per Web Push.)
initNotifications({ pageWindow: ansicht("page") });
highlightFromUrl();

// Alles gebunden: Marke fuer die E2E-Suite (tests/helpers/relay.js,
// waitAppReady). Das server-gerenderte Markup ist schon vor diesem Modul
// klickbar — ein Klick davor verpufft ohne Handler.
document.body.classList.add("app-ready");
