// Ordner fuer die Media-Ansicht markieren: Menuepunkte "Als Filme/Serien in
// Media" im Zeilenmenue der Dateiliste (partials/media-menu.ejs).
//
// Delegiert am Dokument (Capture-Phase): die Liste wird beim Ordnerwechsel getauscht
// (js/folder-nav.js), die Bindung bleibt trotzdem. Nach dem Speichern wird
// das Menue an Ort und Stelle angepasst (Haken, "Nicht mehr in Media") — fuer
// Kachel UND Tabellenzeile desselben Ordners, beide stehen im Markup.
import { BASE_URL } from "../core/base.js";
import { closeMenus } from "../core/dialogs.js";
import { zuordnen } from "./media.js";
import { t } from "../core/i18n.js";

function knopf(src, folder, kind, text, ico, aktiv) {
  var b = document.createElement("button");
  b.type = "button";
  b.className = "menu-item menu-item-ico media-zuordnen" + (aktiv ? " menu-item-active" : "");
  b.dataset.src = src; b.dataset.folder = folder; b.dataset.kind = kind;
  var img = document.createElement("img");
  img.src = BASE_URL + "/static/img/" + ico + ".svg";
  img.alt = ""; img.width = 16; img.height = 16;
  b.append(img, text);
  return b;
}

// Die Media-Eintraege eines Menues neu setzen
function neuMalen(panel, src, folder, kind) {
  var alte = panel.querySelectorAll(".media-zuordnen");
  if (!alte.length) return;
  var neue = [
    knopf(src, folder, "filme", t("media.asFilms"), kind === "filme" ? "check" : "media", kind === "filme"),
    knopf(src, folder, "serien", t("media.asSeries"), kind === "serien" ? "check" : "media", kind === "serien"),
  ];
  if (kind) neue.push(knopf(src, folder, "", t("media.unmarkMenu"), "delete", false));
  alte[0].before.apply(alte[0], neue);
  alte.forEach(function (a) { a.remove(); });
}

// Das Emblem am Ordnersymbol (partials/ordner-icon.ejs) mitziehen
function emblem(panel, kind) {
  var zeile = panel.closest("tr, .ordner-kachel");
  var icon = zeile && zeile.querySelector(".ordner-icon");
  if (!icon) return;
  var alt = icon.querySelector(".ordner-emblem");
  if (!kind) { if (alt) alt.remove(); return; }
  if (alt) return;
  var img = document.createElement("img");
  img.className = "ordner-emblem";
  img.src = BASE_URL + "/static/img/media.svg";
  img.alt = "";
  icon.append(img);
}

export function initMediaZuordnen() {
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest(".media-zuordnen");
    if (!b) return;
    var src = b.dataset.src, folder = b.dataset.folder;
    // nochmal auf die aktive Wahl = abwaehlen
    var kind = b.classList.contains("menu-item-active") ? "" : b.dataset.kind;
    closeMenus();
    zuordnen(src, folder, kind).then(function () {
      document.querySelectorAll(".row-menu-panel").forEach(function (p) {
        var m = p.querySelector(".media-zuordnen");
        if (m && m.dataset.src === src && m.dataset.folder === folder) { neuMalen(p, src, folder, kind); emblem(p, kind); }
      });
    }).catch(function () { /* nichts geaendert -> Menue bleibt, wie es war */ });
  // Capture: das Menue-Panel haelt Klicks per stopPropagation bei sich
  // (core/dialogs.js), in der Blasenphase kaeme hier nichts an.
  }, true);
}
