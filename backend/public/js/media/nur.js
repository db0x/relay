// Einstieg der Seite eines "Nur Media"-Zugangs (views/media-nur.ejs): nur,
// was die Ansicht und ihr Konto-Menue brauchen. Gegenstueck zu js/index.js.
import { zeige } from "../core/ansichten.js";
import { initDialogCore } from "../core/dialogs.js";
import { initTooltips } from "../core/tooltips.js";
import { initSprache } from "../core/sprache.js";
import { initMedia } from "./media.js";

window.addEventListener("pageshow", function (e) {
  if (e.persisted) location.reload();
});

initDialogCore();
initTooltips();
initSprache();
initMedia();
zeige("media");
document.body.classList.add("app-ready");
