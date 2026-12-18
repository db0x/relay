// Passwort aendern (Konto-Dialog): den Schluessel des Messengers mitnehmen.
//
// circle (der Messenger hinter /circle/) verpackt den privaten Schluessel
// jedes Kontos mit dem Anmeldepasswort. Aendert sich das Passwort, muss die
// Verpackung erneuert werden — sonst oeffnet der neue Wert den Schluessel
// nicht, und der ganze Verlauf waere unlesbar. Neu verpacken kann nur der
// Browser: er allein kennt hier ALTES und NEUES Passwort.
//
// Dafuer laedt dieses Modul das Schluesselmodul des Chats (js/chat/crypto.js)
// — dieselbe Krypto, mit der der Chat ver- und entschluesselt, keine zweite
// Fassung. Die fertige neue Verpackung geht als verstecktes Feld
// mit dem Formular; der Server reicht sie erst NACH erfolgreichem Wechsel an
// circle weiter (routes/auth.js), und circle nimmt nur denselben Schluessel
// an. Bei falschem aktuellen Passwort bleibt alles, wie es war.
//
// Das Markup des Konto-Dialogs bleibt unangetastet: das Feld haengt dieses
// Modul selbst an.
import { BASE_URL } from "../core/base.js";

export function initCircleKeyHook() {
  var form = document.getElementById("pw-form");
  if (!form || !window.crypto || !crypto.subtle) return;

  var laeuft = false;
  form.addEventListener("submit", function (e) {
    if (laeuft) return;
    var alt = form.old.value || "", neu = form.new1.value || "";
    // Stimmen die Eingaben nicht, soll der Server antworten (er kennt die
    // Meldungen und markiert das richtige Feld) — hier nichts vorwegnehmen.
    if (!alt || !neu || neu !== (form.new2.value || "")) return;
    e.preventDefault();
    laeuft = true;
    var knopf = form.querySelector("button");
    if (knopf) knopf.disabled = true;
    mitnehmen(form, alt, neu)
      .catch(function () { /* ohne Feld: circle fragt danach einmal nach dem Passwort */ })
      .then(function () {
        if (knopf) knopf.disabled = false;
        form.submit();
      });
  });
}

async function mitnehmen(form, altesPw, neuesPw) {
  var antwort = await fetch(BASE_URL + "/circle/api/auth/key",
    { credentials: "same-origin", cache: "no-store" });
  if (!antwort.ok) return;                 // Messenger aus oder nicht erreichbar
  var bund = await antwort.json();
  if (!bund.e2e) return;                   // noch kein Schluessel: nichts mitzunehmen
  var e2e = await import("../chat/crypto.js");
  var neu = await e2e.rewrapKey(bund.e2e, altesPw, neuesPw);
  if (!neu) return;                        // altes Passwort falsch: der Server lehnt ohnehin ab
  var f = form.querySelector('input[name="circle_e2e"]');
  if (!f) {
    f = document.createElement("input");
    f.type = "hidden"; f.name = "circle_e2e";
    form.appendChild(f);
  }
  f.value = JSON.stringify(neu);
}
