// Einstieg der Seite eines "Nur Media"-Zugangs (views/media-nur.ejs): nur,
// was die Ansicht und ihr Konto-Menue brauchen. Gegenstueck zu js/index.js.
import { zeige } from "../core/ansichten.js";
import { initDialogCore } from "../core/dialogs.js";
import { initTooltips } from "../core/tooltips.js";
import { initSprache } from "../core/sprache.js";
import { initFlash } from "../core/flash.js";
import { initFormWatch } from "../core/form-watch.js";
import { initAccountDialog } from "../account/account-dialog.js";
import { initMedia } from "./media.js";
import { initKontoMenue, initKontoDialog } from "./konto.js";

window.addEventListener("pageshow", function (e) {
  if (e.persisted) location.reload();
});

initFlash();
initDialogCore();
initTooltips();
initSprache();
initFormWatch();
initAccountDialog();
initMedia();
zeige("media");
initKontoMenue();
initKontoDialog();
document.body.classList.add("app-ready");
