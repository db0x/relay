// Startet den Euro-Office-Editor. Die JWT-signierte Config liefert der Server
// als JSON in <script id="editor-config">; hier nur noch auslesen und starten.
//
// Ladehaenger-Behandlung: Der DocumentServer haelt eine gerade geschlossene
// Bearbeitungs-Session ~10s offen (Speicher-Fenster). Wer in diesem Fenster
// oeffnet, bekommt den gleichen (mtime-basierten) Key wie die schliessende
// Session -> der Editor bleibt STILL im Lade-Skelett haengen, oft OHNE ein
// onError/onOutdatedVersion zu feuern (~15% der Oeffnungen). Deshalb ein
// Watchdog: kommt onDocumentReady nicht rechtzeitig, laedt die Seite EINMAL
// neu (frische mtime -> korrekter Key). Hilft auch das nicht, gibt es eine
// sichtbare Meldung statt des ewigen Skeletts.
(function () {
  // Ist dies bereits der Retry-Versuch? (edit.js haengt beim Neuladen
  // "?relay-retry" an -> die /edit-Route vergibt dann einen FRISCHEN Key.)
  function isRetry() { return new URLSearchParams(location.search).has("relay-retry"); }

  // Texte in der Sprache der Oberflaeche (views/edit.ejs, #edit-texte)
  var TX = {};
  try { TX = JSON.parse(document.getElementById("edit-texte").textContent); } catch (e) { /* deutsch-los */ }

  function showBox(html) {
    var div = document.createElement("div");
    div.className = "edit-error";
    div.innerHTML = html;
    var ed = document.getElementById("editor");
    if (ed && ed.replaceWith) ed.replaceWith(div);
    else document.body.appendChild(div);
  }
  function fail(msg) {
    showBox("<p></p>");
    document.querySelector(".edit-error p").textContent = msg;
    var a = document.createElement("a");
    a.href = location.href; a.textContent = TX.retry;
    document.querySelector(".edit-error").appendChild(a);
  }

  // Neu laden MIT frischem Key (?relay-retry). Ist schon der Retry-Versuch
  // haengengeblieben, geben wir mit sichtbarer Meldung auf (keine Endlosschleife).
  function goRetry(failMsg) {
    stopWatchdog();
    if (isRetry()) { fail(failMsg); return; }
    var url = new URL(location.href);
    url.searchParams.set("relay-retry", "1");
    showBox("<p></p>");
    document.querySelector(".edit-error p").textContent = TX.reloading;
    setTimeout(function () { location.replace(url.toString()); }, 500);
  }

  // --- Watchdog: ZUERST scharf schalten, damit ein Fehler weiter unten die
  // Erholung nicht verhindert.
  //
  // ZWEI Stufen mit verschiedenen Ursachen — darum verschiedene Fristen:
  //   1. onAppReady bleibt aus -> die Editor-ANWENDUNG selbst kam nicht hoch.
  //      Das ist der Fall, wenn das Modul-Laden des DocumentServers abbricht
  //      (require.js-Fehler in seinem eigenen Bundle, z.B. "Cannot read
  //      properties of undefined (reading 'extend')"). Hier hilft nur neu
  //      laden — und zwar schnell, sonst starrt man in ein totes Skelett.
  //   2. onAppReady kam, onDocumentReady nicht -> das DOKUMENT haengt
  //      (DS-Session/Cache aus dem Speicherfenster). Dafuer reicht kuerzer.
  // Frueher war beides EIN Zaehler mit 18s; Fall 1 dauerte damit unnoetig lang.
  var watchdog = null;
  function stopWatchdog() { if (watchdog) { clearTimeout(watchdog); watchdog = null; } }
  function armWatchdog(ms, was) {
    stopWatchdog();
    watchdog = setTimeout(function () {
      watchdog = null;
      console.warn("[relay] Editor-Watchdog: " + was + " blieb aus -> Retry (frischer Key)");
      goRetry(was === "onAppReady" ? TX.appHang : TX.docHang);
    }, ms);
  }
  armWatchdog(10000, "onAppReady");

  if (typeof DocsAPI === "undefined") {
    stopWatchdog();
    fail(TX.noDs);
    return;
  }

  // Editor-Einstellungen erzwingen: Theme und Schriftdarstellung merkt sich der
  // Editor im localStorage seiner eigenen Origin — eine dort gespeicherte Wahl
  // schlaegt das uiTheme aus der Config. Hinter nginx (Relay und DS unter EINER
  // Origin) koennen wir den Speicher vor jedem Start ueberschreiben; laeuft der
  // DS auf eigener Origin (Port-Setup), bleibt uiTheme der Startwert.
  var ed = document.getElementById("editor");
  // Datei aus dem Chat: der Server hat nur fuer diese Ansicht eine lesbare
  // Kopie. Abmelden, sobald die Seite geht — auch im iframe und beim Neuladen
  // (scratch.js zaehlt mit und raeumt erst nach kurzer Karenz).
  if (ed.dataset.abmelden) {
    var abmelden = ed.dataset.abmelden, nachweis = new URLSearchParams({ _csrf: ed.dataset.csrf });
    window.addEventListener("pagehide", function () { navigator.sendBeacon(abmelden, nachweis); }, { once: true });
  }
  if (ed.dataset.dsOrigin === location.origin) {
    // NUR schreiben, wenn sich der Wert wirklich aendert. Das ist fremder
    // Speicher (der des DocumentServers) und wir fassen ihn unmittelbar vor
    // seinem Start an — jedes ueberfluessige Schreiben ist ein zusaetzlicher
    // Eingriff in sein Hochfahren, und genau dort brach es gelegentlich ab.
    // Vor allem removeItem("ui-theme") loescht seinen Farb-Cache: das soll
    // beim WECHSEL passieren, nicht bei jedem Oeffnen.
    var setzeWennAnders = function (k, v) {
      if (localStorage.getItem(k) !== v) { localStorage.setItem(k, v); return true; }
      return false;
    };
    try {
      var mobilTheme = /^theme-(light|dark)$/.test(ed.dataset.theme || "");
      if (ed.dataset.theme && !mobilTheme && setzeWennAnders("ui-theme-id", ed.dataset.theme)) {
        localStorage.removeItem("ui-theme"); // gecachte Farben des ALTEN Themes
      }
      // Mobil-Editor: eine in SEINEN Einstellungen getroffene Wahl liegt unter
      // "mobile-ui-theme-client" und schlaegt den uitheme-Parameter. Passt sie
      // nicht zu Relays Darstellung, weg damit (bei "system" immer).
      var mt = localStorage.getItem("mobile-ui-theme-client");
      if (mt && (!mobilTheme || mt.indexOf('"' + ed.dataset.theme + '"') < 0)) {
        localStorage.removeItem("mobile-ui-theme-client");
      }
      // Schriftdarstellung "Nativ" (Wert "2") fuer alle Editor-Typen:
      // de=Text, sse=Tabellen, pe=Praesentationen, pdfe=PDF, ve=Visio
      ["de", "sse", "pe", "pdfe", "ve"].forEach(function (p) {
        setzeWennAnders(p + "-settings-fontrender", "2");
      });
      // Toolbar-Tabs gefuellt statt Linie; das -newtheme-Flag muss dazu, sonst
      // erzwingen die modernen Themes (theme-white/night/system) wieder "line"
      setzeWennAnders("settings-tab-style", "fill");
      setzeWennAnders("settings-tab-style-newtheme", "1");
      // DURCHSCHLAG BEIM SPEICHERN festnageln. Das Kaestchen "Speichern
      // erzwingen" in den Datei-Einstellungen des Editors liegt ebenfalls hier
      // im Speicher, und es SCHLAEGT unser customization.forcesave aus der
      // Config — im DocumentServer steht woertlich:
      //   appOptions.forcesave = getBool("de-settings-forcesave", <Vorgabe>)
      // Wer das Kaestchen einmal abwaehlt, dessen Strg+S landet danach nur noch
      // im Cache des DocumentServers; auf Platte kaeme die Aenderung erst beim
      // Schliessen. Genau dieselbe Falle wie beim Theme, nur mit Datenverlust
      // als moeglicher Folge statt falscher Farben.
      // de=Text, sse=Tabellen, pe=Praesentationen (nur diese drei kennen den
      // Schluessel — im PDF- und Visio-Editor gibt es nichts zu speichern).
      ["de", "sse", "pe"].forEach(function (p) {
        setzeWennAnders(p + "-settings-forcesave", "1");
      });
    } catch (e) { /* Speicher blockiert (Privatmodus o.ae.) — dann eben nicht */ }
  }

  // Bedienelemente vergroessern (Wahl aus der Dokument-Ansicht, routes/editor.js
  // prueft den Wert). CSS-`zoom` auf <body> hebt den devicePixelRatio im
  // Editor-iframe an — Euro-Office zeichnet seine Leisten dann wie auf einem
  // hochaufloesenden Schirm, groesser und scharf. Das Dokument waechst dabei
  // mit; das gleicht der Start-Zoom in der Config aus.
  // Auf <body>, nicht auf #editor: DocsAPI ERSETZT diesen Platzhalter durch
  // seinen iframe, ein Stil daran ginge mit unter.
  var zoom = parseInt(ed.dataset.zoom, 10);
  if (zoom > 100) document.body.style.zoom = String(zoom / 100);

  var cfg = JSON.parse(document.getElementById("editor-config").textContent);
  // alle Nutzer (id, name, image) fuer onRequestUsers — kommt vom Backend
  var relayUsers = JSON.parse(document.getElementById("relay-users").textContent);

  cfg.events = {
    // Editor laeuft -> Watchdog stoppen; ein etwaiges "?relay-retry" aus der
    // URL putzen (kuenftige Reloads nutzen wieder den normalen Key/Co-Editing)
    onDocumentReady: function () {
      stopWatchdog();
      if (isRetry()) {
        var url = new URL(location.href);
        url.searchParams.delete("relay-retry");
        history.replaceState(null, "", url.toString());
      }
    },
    // Anwendung geladen, aber Dokument evtl. noch nicht -> Fenster verkuerzen,
    // damit ein Doc-Ladehaenger schneller erkannt wird
    onAppReady: function () { if (watchdog) armWatchdog(8000, "onDocumentReady"); },
    // Datei wurde nach dem Rendern dieser Seite gespeichert -> Key veraltet
    onOutdatedVersion: function () { goRetry(TX.outdated); },
    onError: function (e) {
      var detail = e && e.data && e.data.errorDescription;
      goRetry(detail ? TX.openFailedDetail.replace("{detail}", detail) : TX.openFailed);
    },
    // Editor fragt Name + Avatar zu Nutzer-IDs an (Co-Editing-Cursor,
    // Kommentare, Versionshistorie) — aus der eingebetteten Nutzerliste
    onRequestUsers: function (e) {
      if (!e || !e.data || e.data.c !== "info") return;
      var ids = e.data.id || [];
      editor.setUsers({
        c: "info",
        users: relayUsers.filter(function (u) { return ids.indexOf(u.id) >= 0; }),
      });
    },
  };
  var editor = new DocsAPI.DocEditor("editor", cfg);
})();
