// Nach dem Abmelden (Anmeldeseite mit ?bye=1, routes/auth.js /logout):
// was der Messenger (circle) auf diesem Geraet hinterlassen hat, geht mit.
//
//   * der Schluessel in der IndexedDB "circle-e2e" — wer sich hier als
//     Naechstes anmeldet, braucht das Passwort, um Nachrichten zu oeffnen
//   * der Service Worker samt Push-Abo (BASE/sw.js, und Reste von circles
//     frueherer eigener Seite unter /circle/) — sonst kaemen weiter
//     Benachrichtigungen auf ein Geraet, auf dem niemand mehr angemeldet ist.
//     Relay registriert keinen anderen Worker; alle duerfen gehen.
// Die zuletzt offene Ansicht (js/core/ansichten.js) — wer sich in diesem
// Tab neu anmeldet, beginnt wieder in den Dateien.
try { sessionStorage.removeItem("relay.ansicht"); } catch (e) { /* gesperrt */ }
try { indexedDB.deleteDatabase("circle-e2e"); } catch (e) { /* keine IndexedDB */ }
// Rest des frueheren Relay-Chats (bis Ende 2026): sein Schluessel-Zwischenlager
try { indexedDB.deleteDatabase("relay-chat"); } catch (e) { /* keine IndexedDB */ }
if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
  navigator.serviceWorker.getRegistrations().then(function (alle) {
    alle.forEach(function (r) {
      var abo = r.pushManager ? r.pushManager.getSubscription() : Promise.resolve(null);
      abo.then(function (s) { return s && s.unsubscribe(); })
        .catch(function () { /* kein Abo */ })
        .then(function () { r.unregister(); });
    });
  }).catch(function () { /* nichts registriert */ });
}
