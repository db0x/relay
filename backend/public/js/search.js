// Suche mit Autovervollstaendigung im Suchfeld der Kopfleiste.
//
// Der Server (GET /search) liefert je Treffer schon alles zum Oeffnen — und
// zwar in denselben Feldern, die auch die Dateiliste benutzt. Darum bauen wir
// hier Elemente mit denselben Haken (.note-open, .image-open bzw. ein
// /edit-Link) und lassen sie von den VORHANDENEN Handlern binden. So oeffnet
// ein Treffer garantiert genauso wie ein Klick in der Liste — und wenn sich
// dort etwas aendert, gilt es hier automatisch mit.
import { closeMenus } from "./core/dialogs.js";
import { bindImageOpen } from "./files/image-view.js";
import { bindVideoOpen } from "./files/video-view.js";
import { bindAudioOpen } from "./files/audio-view.js";
import { sucheDokumente, fuelleTreffer } from "./search-core.js";

var DEBOUNCE = 160;

// config: { baseUrl, bindNoteOpen } — bindNoteOpen aus initNotes(), damit
// gefundene Notizen im Notiz-Dialog aufgehen statt im Editor.
export function initSearch(config) {
  var input = document.getElementById("app-search");
  var list = document.getElementById("app-search-results");
  var empty = document.getElementById("app-search-empty");
  var out = document.getElementById("app-search-out"); // faehrt die Hoehe auf/zu
  if (!input || !list) return;
  var baseUrl = config.baseUrl;
  var bindNoteOpen = config.bindNoteOpen;

  var timer = null;
  var token = 0;   // nur die Antwort zur zuletzt gestellten Frage zaehlt
  var active = -1; // Tastatur-Auswahl

  // Die Treffer stehen in einem Ausklapp-Kasten unter dem Feld (#app-search-out).
  // Offen ist er, solange es etwas zu zeigen gibt (Treffer oder "Nichts gefunden").
  function applyHeight() {
    if (out) out.hidden = list.hidden && empty.hidden;
  }

  function clear() {
    if (out) out.hidden = true;
    input.setAttribute("aria-expanded", "false");
    active = -1;
    list.innerHTML = "";
    list.hidden = true;
    empty.hidden = true;
  }

  function items() {
    return Array.prototype.slice.call(list.querySelectorAll(".app-hit"));
  }

  function highlight(i) {
    var els = items();
    if (!els.length) return;
    active = (i + els.length) % els.length;
    els.forEach(function (el, n) {
      el.classList.toggle("app-hit-active", n === active);
      el.setAttribute("aria-selected", n === active ? "true" : "false");
    });
    els[active].scrollIntoView({ block: "nearest" });
  }

  // Ein Treffer: aussen immer ein <li role="option">, innen das Element, das
  // die vorhandenen Handler erwarten.
  function render(hits) {
    list.innerHTML = "";
    hits.forEach(function (h) {
      var li = document.createElement("li");
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", "false");

      var el;
      if (h.isNote) {
        el = document.createElement("button");
        el.type = "button";
        el.className = "app-hit note-open";
        el.dataset.owner = h.owner;
        el.dataset.rel = h.relpath;
        el.dataset.label = h.label;
        el.dataset.canedit = h.canedit ? "1" : "0";
      } else if (h.isImage || h.isVideo || h.isAudio) {
        el = document.createElement("button");
        el.type = "button";
        // Ton wie Bild und Video: eigener Dialog statt Herunterladen. Die
        // Wiedergabeliste bilden dann die uebrigen Tontreffer der Suche —
        // das ist selten ein ganzes Hoerbuch, aber immer noch besser als
        // jeden Treffer einzeln neu zu suchen.
        el.className = "app-hit " + (h.isVideo ? "video-open" : (h.isAudio ? "audio-open" : "image-open"));
        el.dataset.src = h.src;
        el.dataset.download = h.download;
        el.dataset.label = h.label;
      } else {
        el = document.createElement("a");
        // Textdateien der Bibliothek: Text-Editor statt Herunterladen
        el.className = "app-hit" + (h.isLib && h.isText ? " text-open" : "");
        el.href = h.href;
      }

      fuelleTreffer(el, h, baseUrl);
      li.appendChild(el);
      list.appendChild(li);
    });

    // Genau hier zahlt sich die Wiederverwendung aus: Notizen und Bilder
    // bekommen ihre echten Oeffnen-Handler, root-skopiert auf die Trefferliste.
    if (bindNoteOpen) bindNoteOpen(list);
    bindImageOpen(list);
    bindVideoOpen(list);
    bindAudioOpen(list);

    list.hidden = !hits.length;
    empty.hidden = !!hits.length;
    applyHeight();
    input.setAttribute("aria-expanded", hits.length ? "true" : "false");
    active = -1;
  }

  function search(q) {
    var mine = ++token;
    sucheDokumente(baseUrl, q)
      .then(function (hits) { if (mine === token) render(hits); })
      .catch(function () { if (mine === token) clear(); });
  }

  input.addEventListener("input", function () {
    clearTimeout(timer);
    var q = input.value.trim();
    if (!q) { token++; clear(); return; }
    timer = setTimeout(function () { search(q); }, DEBOUNCE);
  });

  // Tasten am Feld: Pfeile waehlen, Enter oeffnet, Escape raeumt erst die
  // Suche und gibt beim zweiten Mal den Fokus ab.
  input.addEventListener("keydown", function (e) {
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(active + 1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); highlight(active - 1); return; }
    if (e.key === "Enter") {
      var els = items();
      if (!els.length) return;
      e.preventDefault();
      els[active === -1 ? 0 : active].click();
      return;
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      if (!list.hidden || input.value) { input.value = ""; clear(); }
      else input.blur();
    }
  });

  // Ein angeklickter Treffer raeumt die Suche. Der Link navigiert ohnehin;
  // Notiz und Bild oeffnen einen Dialog.
  list.addEventListener("click", function (e) {
    if (!e.target.closest(".app-hit")) return;
    closeMenus();
    input.value = "";
    clear();
  });

  // Klick daneben schliesst den Kasten, Zurueck ins Feld zeigt ihn wieder.
  document.addEventListener("click", function (e) {
    if (out && !out.hidden && !e.target.closest(".relay-suche")) out.hidden = true;
  });
  input.addEventListener("focus", function () {
    if (input.value.trim() && list.children.length) applyHeight();
  });

  // Tastenkuerzel "/" springt ins Suchfeld (wie bei vielen Web-Apps), ausser
  // man tippt gerade woanders.
  document.addEventListener("keydown", function (e) {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t.closest && t.closest("input,textarea,select,[contenteditable],.CodeMirror")) return;
    e.preventDefault();
    input.focus();
  });
}
