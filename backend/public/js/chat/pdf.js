// PDF aus dem Chat im Dialog (#dlg-pdf), mit dem Betrachter des Browsers.
// Die Datei liegt nur entschluesselt im Speicher dieser Seite (blob:) — an
// Euro-Office geht sie nicht, das liefe ueber den Server.
import { openDlg } from "../core/dialogs.js";
import { h } from "./bausteine.js";

/** Chrome auf Android etwa hat keinen eingebauten Betrachter: dort bleibt es beim Herunterladen. */
export const kannPdf = () => navigator.pdfViewerEnabled === true;

export function zeigePdf(url, name) {
  const dlg = document.getElementById("dlg-pdf");
  const flaeche = dlg.querySelector(".pdf-view");
  document.getElementById("dlg-pdf-title").textContent = name;
  document.getElementById("dlg-pdf-tab").href = url;
  Object.assign(document.getElementById("dlg-pdf-download"), { href: url, download: name });
  // Jedes Mal ein neues iframe: ein umgehaengtes src schriebe in den Zurueck-Verlauf
  flaeche.replaceChildren(h("iframe", { src: url, title: name }));
  dlg.addEventListener("close", () => flaeche.replaceChildren(), { once: true });
  openDlg(dlg);
}
