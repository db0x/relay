// Chat: Dateien senden, holen und zeigen.
//
// Verschluesselt wird hier (crypto.js encryptFile), jede Datei mit einem
// eigenen Schluessel. Der Geheimtext geht an Relay (routes/chatfiles.js),
// Name und Schluessel gehen in der Nachricht mit. Entschluesseltes liegt nur
// im Speicher dieser Seite (blob:-Adressen) und ist mit ihr weg.
import { BASE_URL, schreibKopf } from "../core/base.js";
import { LOC, t } from "../core/i18n.js";
import { bindImageOpen } from "../files/image-view.js";
import { bindVideoOpen } from "../files/video-view.js";
import { bindAudioOpen } from "../files/audio-view.js";
import { istDokumentName, oeffneArbeitskopie } from "../files/editor-view.js";
import { istText, oeffneText } from "../files/text-editor.js";
import { aufgabe } from "../core/status.js";
import { state, net, emit, empfaenger, zufall } from "./zustand.js";
import { encrypt, encryptFile, decryptFile } from "./crypto.js";
import { artVon, dateiSchreiben, dateiZeile, endung, sauber, typVon } from "./dateiformat.js";
import { $, h, hinweis } from "./bausteine.js";

const adresse = (id) => `${BASE_URL}/chatfiles/${id}`;
const maxMb = () => Number(document.getElementById("chat")?.dataset.maxMb) || 128;
// Groessere Bilder laden erst auf Klick
const BILD_MAX = 25 * 1024 * 1024;

export function groesse(bytes) {
  const [n, einheit] = bytes < 1000 ? [bytes, "byte"] : bytes < 1e6 ? [bytes / 1e3, "kilobyte"] : [bytes / 1e6, "megabyte"];
  return n.toLocaleString(LOC, { style: "unit", unit: einheit, unitDisplay: "short", maximumFractionDigits: n < 10 ? 1 : 0 });
}

// --- Speicher fuer Entschluesseltes ---------------------------------------
// id -> { url, blob, bytes }, zuletzt Benutztes hinten. Wird es zu viel, faellt das
// Aelteste heraus — nie die letzten drei, eines davon ist womoeglich gerade offen.
const offen = new Map();
const unterwegs = new Map();   // id -> Promise: dieselbe Datei nur einmal holen
const bilder = new Map();      // id -> <img>, damit Bilder beim Neuzeichnen nicht flackern
const defekt = new Set();      // ids, die der Browser nicht als Bild lesen kann: Kachel statt Bild
const SPEICHER_MAX = 300 * 1024 * 1024;

export function vergiss(id) {
  const o = offen.get(id);
  if (!o) return;
  URL.revokeObjectURL(o.url);
  offen.delete(id);
  bilder.delete(id);
}

function behalte(id, blob) {
  vergiss(id);
  offen.set(id, { url: URL.createObjectURL(blob), blob, bytes: blob.size });
  let summe = [...offen.values()].reduce((n, o) => n + o.bytes, 0);
  for (const [alt, o] of [...offen].slice(0, -3)) {
    if (summe <= SPEICHER_MAX) break;
    summe -= o.bytes;
    vergiss(alt);
  }
  return offen.get(id).url;
}

/** Die entschluesselte Datei als blob:-Adresse. Wirft, wenn es sie nicht mehr gibt oder sie nicht aufgeht. */
export function holen(chat, d) {
  const da = offen.get(d.id);
  if (da) { offen.delete(d.id); offen.set(d.id, da); return Promise.resolve(da.url); }
  if (!unterwegs.has(d.id)) {
    unterwegs.set(d.id, (async () => {
      const res = await fetch(adresse(d.id), { credentials: "same-origin" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const klar = await decryptFile(await res.blob(), chat, d.id, d.key, typVon(d.name));
      return behalte(d.id, klar);
    })().finally(() => unterwegs.delete(d.id)));
  }
  return unterwegs.get(d.id);
}

/** Dieselbe Datei als Blob. Nicht per fetch(blob:…): das verbietet connect-src. */
async function blobVon(chat, d) {
  await holen(chat, d);
  return offen.get(d.id).blob;
}

// --- Senden ---------------------------------------------------------------
function hochladen(id, blob, fortschritt) {
  // XMLHttpRequest, weil fetch keinen Fortschritt beim Hochladen kennt
  return new Promise((ok, fehler) => {
    const x = new XMLHttpRequest();
    x.open("PUT", adresse(id));
    for (const [k, v] of Object.entries(schreibKopf({ "Content-Type": "application/octet-stream" }))) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable) fortschritt(e.loaded / e.total); };
    x.onload = () => (x.status === 200 ? ok() : fehler(new Error("HTTP " + x.status)));
    x.onerror = () => fehler(new Error("network"));
    x.send(blob);
  });
}

async function bildMasse(file) {
  if (artVon(file.name) !== "bild") return {};
  try {
    const b = await createImageBitmap(file);
    const m = { w: b.width, h: b.height };
    b.close();
    return m;
  } catch { return {}; }
}

export function standText(p) {
  return p.anteil == null ? t("chat.sending") : t("chat.file.uploading", { pct: Math.round(p.anteil * 100) });
}

/** Verschluesseln, hochladen, dann die Nachricht dazu. Bis dahin steht sie als "unterwegs" im Verlauf. */
export async function sendDatei(chatId, file, quote = null, unter = "") {
  if (!state.chats.has(chatId) || !state.key) return;
  const ref = zufall(12), id = zufall(16);
  const name = sauber(file.name);
  const datei = { id, name, size: file.size, art: artVon(name), unter };
  const p = { chat: chatId, text: dateiZeile(datei), datei, file, quote, at: Date.now(), laedt: true };
  state.pending.set(ref, p);
  try {
    Object.assign(datei, await bildMasse(file));
    if (datei.art === "bild" && file.size <= BILD_MAX) behalte(id, file.slice(0, file.size, typVon(name)));
    emit("log", chatId);
    const { key, blob } = await encryptFile(file, chatId, id);
    await hochladen(id, blob, (anteil) => {
      p.anteil = anteil;
      // Nur die eine Zeile, nicht der ganze Verlauf
      const el = document.querySelector(`#chat-log [data-ref="${ref}"] .chat-status`);
      if (el) el.textContent = " · " + standText(p);
    });
    // Erst jetzt: wer inzwischen dazukam oder ging, zaehlt richtig
    const chat = state.chats.get(chatId);
    if (!chat) { state.pending.delete(ref); return; }
    const env = await encrypt(state.key, chatId, dateiSchreiben({ ...datei, key }), empfaenger(chat), id, quote);
    p.laedt = false;
    p.anteil = null;
    p.at = Date.now();
    net.send({ t: "send", chat: chatId, env, ref });
  } catch (e) {
    console.warn("Chat-Datei:", e.message);
    p.laedt = false;
    p.anteil = null;
    p.failed = true;      // das Bild bleibt stehen, bis neu versucht oder verworfen wird
    hinweis(t("chat.file.uploadFailed", { name }), true);
  }
  emit("log", chatId);
}

// --- Zeigen und Herunterladen ----------------------------------------------
export async function herunterladen(chat, d) {
  try {
    const a = h("a", { href: await holen(chat, d), download: d.name });
    document.body.append(a);
    a.click();
    a.remove();
  } catch { hinweis(t("chat.file.gone"), true); }
}

// Entschluesselt an den Server — nur auf Klick des Nutzers (routes/chatfiles.js)
async function klartextAn(weg, chat, d) {
  const blob = await blobVon(chat, d);
  const res = await fetch(`${BASE_URL}/chatfiles/${weg}`, {
    method: "POST", credentials: "same-origin", body: blob,
    headers: schreibKopf({ "Content-Type": "application/octet-stream", "X-Datei-Name": encodeURIComponent(d.name) }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

/** Als normale, unverschluesselte Datei in den eigenen Ordner. {name, url} oder null. */
export async function kopieren(chat, d) {
  const vorgang = aufgabe(t("chat.file.copying"));
  try {
    const neu = await klartextAn("kopie", chat, d);
    hinweis(t("chat.file.copied", { name: neu.name }));
    return neu;
  } catch (e) {
    console.warn("Chat-Datei:", e.message);
    hinweis(t("chat.file.gone"), true);
    return null;
  } finally { vorgang.fertig(); }
}

// Euro-Office laeuft auf dem Server und braucht die Datei lesbar: sie liegt
// dort, bis der Editor zugeht (scratch.js). In der Nachricht aendert sich nichts.
async function imEditor(chat, d) {
  const vorgang = aufgabe(t("chat.file.opening"));
  try {
    await oeffneArbeitskopie(d.name, async () => (await klartextAn("ansicht", chat, d)).url, () => kopieren(chat, d));
  } catch (e) {
    console.warn("Chat-Datei:", e.message);
    hinweis(t("chat.file.gone"), true);
  } finally { vorgang.fertig(); }
}

// Text bleibt im Browser: Relays Text-Editor, nur zum Lesen
const TEXT_MAX = 2 * 1024 * 1024;
const alsText = (d) => (istText(d.name) || endung(d.name) === "md") && d.size <= TEXT_MAX;
async function imTextEditor(chat, d) {
  let url, blob;
  try { url = await holen(chat, d); blob = await blobVon(chat, d); } catch { hinweis(t("chat.file.gone"), true); return; }
  await oeffneText({ name: d.name, download: url, lies: async () => {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(await blob.arrayBuffer()); } catch { return null; }
    if (text.includes("\0")) return null;
    return { text, schreibbar: false, kodierung: "UTF-8", ende: text.includes("\r\n") ? "CRLF" : "LF" };
  } }, () => herunterladen(chat, d));
}

/** Zeigt oeffnen() die Datei selbst, statt sie herunterzuladen? */
export const zeigbar = (d) => d.art !== "datei" || alsText(d) || istDokumentName(d.name);

/** Dort, wo die Dateiart in Relay sonst auch aufgeht; was Relay nicht zeigen kann, wird heruntergeladen. */
export async function oeffnen(chat, d) {
  if (d.art === "datei" && alsText(d)) return imTextEditor(chat, d);
  if (d.art === "datei" && istDokumentName(d.name)) return imEditor(chat, d);
  const [klasse, bind] = { bild: ["image-open", bindImageOpen], video: ["video-open", bindVideoOpen], ton: ["audio-open", bindAudioOpen] }[d.art] || [];
  if (!klasse) return herunterladen(chat, d);
  let url;
  try { url = await holen(chat, d); } catch { hinweis(t("chat.file.gone"), true); return; }
  // Die Dialoge haengen an Knoepfen in einer Liste: einer davon, nur fuer diesen Klick
  const knopf = h("button." + klasse, { dataset: { src: url, download: url, label: d.name, name: d.name } });
  bind(h("div", knopf));
  knopf.click();
}

export function symbol(name, px = 28) {
  return h("img", { src: `${BASE_URL}/fileicon/${endung(name) || "bin"}`, alt: "", width: String(px), height: String(px) });
}

let beobachter = null;
/** Vor dem Neuzeichnen des Verlaufs: die alten Platzhalter sind gleich weg. */
export function neuZeichnen() { beobachter?.disconnect(); }

function bildLaden(platz) {
  const { chat, d } = platz.datei;
  holen(chat, d).then((url) => {
    let img = bilder.get(d.id);
    if (!img) {
      img = h("img", { alt: d.name, src: url, decoding: "async" });
      // Nicht `platz`: das Bild zieht beim Neuzeichnen in einen neuen um
      img.onerror = () => { defekt.add(d.id); img.closest(".chat-bild")?.replaceWith(kachel(chat, d)); };
      bilder.set(d.id, img);
    }
    platz.replaceChildren(img);
  }).catch(() => platz.replaceWith(kachel(chat, d, t("chat.file.gone"))));
}

function kachel(chat, d, zeile) {
  return h("button.chat-datei", { type: "button", dataset: { datei: d.id } }, symbol(d.name),
    h("span.chat-datei-text", h("span.chat-datei-name", d.name), h("small", zeile || groesse(d.size))));
}

/** Die Datei in der Sprechblase: Bilder als Bild, der Rest als Kachel. */
export function dateiKoerper(chat, d) {
  if (d.art !== "bild" || d.size > BILD_MAX || defekt.has(d.id)) return kachel(chat, d);
  const platz = h("button.chat-bild", { type: "button", dataset: { datei: d.id }, "aria-label": d.name });
  // Platz vorab in der richtigen Form, damit der Verlauf beim Laden nicht springt
  const w = d.w || 4, hoch = d.h || 3;
  const breite = Math.min(320, d.w || 320, 320 * w / hoch);
  platz.style.width = Math.max(90, Math.round(breite)) + "px";
  platz.style.aspectRatio = `${w} / ${hoch}`;
  platz.datei = { chat, d };
  if (bilder.has(d.id)) platz.append(bilder.get(d.id));
  else {
    beobachter ||= new IntersectionObserver((sicht) => {
      for (const s of sicht) if (s.isIntersecting) { beobachter.unobserve(s.target); bildLaden(s.target); }
    }, { rootMargin: "300px" });
    beobachter.observe(platz);
  }
  return platz;
}

// --- Auswahl vor dem Senden ------------------------------------------------
// Gewaehlt, eingefuegt oder hereingezogen: erst ueber dem Eingabefeld zeigen,
// abgeschickt wird mit dem Senden-Knopf. Eine Datei an die Falschen ist
// schneller passiert als ein Satz.
let auswahl = [];

export function initAnhang(beiAenderung) {
  const feld = $("#chat-file"), eingabe = $("#chat-input"), flaeche = $("#chat-thread"), ablegen = $("#chat-ablegen");
  const dazu = (files) => {
    if (!state.open || !state.key) return;
    for (const f of files) {
      if (f.size > maxMb() * 1024 * 1024) hinweis(t("chat.file.tooBig", { name: f.name, mb: maxMb() }), true);
      else auswahl.push(f);
    }
    malen(beiAenderung);
    eingabe.focus();
  };
  $("#chat-attach").addEventListener("click", () => feld.click());
  feld.addEventListener("change", () => { dazu([...feld.files]); feld.value = ""; });
  eingabe.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    // Aus Office kopiert kommt Text MIT Bild davon — gemeint ist der Text
    if (!files.length || e.clipboardData.getData("text/plain")) return;
    e.preventDefault();
    dazu(files);
  });
  const mitDateien = (e) => state.open && state.key && e.dataTransfer?.types.includes("Files");
  flaeche.addEventListener("dragover", (e) => { if (mitDateien(e)) { e.preventDefault(); ablegen.hidden = false; } });
  flaeche.addEventListener("dragleave", (e) => { if (!flaeche.contains(e.relatedTarget)) ablegen.hidden = true; });
  flaeche.addEventListener("drop", (e) => {
    ablegen.hidden = true;
    if (!mitDateien(e)) return;
    e.preventDefault();
    // Ordner melden sich hier als "Datei" ohne Inhalt
    dazu([...e.dataTransfer.items].filter((i) => i.kind === "file" && !i.webkitGetAsEntry?.()?.isDirectory).map((i) => i.getAsFile()).filter(Boolean));
  });
  $("#chat-anhang").addEventListener("click", (e) => {
    const x = e.target.closest("[data-weg]");
    if (!x) return;
    auswahl.splice(Number(x.dataset.weg), 1);
    malen(beiAenderung);
  });
}

function malen(beiAenderung) {
  const el = $("#chat-anhang");
  el.hidden = !auswahl.length;
  el.replaceChildren(...auswahl.map((f, i) => h("span.chat-anhang-stueck", symbol(f.name, 18),
    h("span.chat-datei-name", f.name), h("small", groesse(f.size)),
    h("button", { type: "button", dataset: { weg: i }, "aria-label": t("chat.file.remove", { name: f.name }) }, "×"))));
  beiAenderung?.();
}

/** Was als Naechstes gesendet wuerde — oder undefined. */
export const ersteAuswahl = () => auswahl[0];

/** Die Auswahl abholen (zum Senden) bzw. leeren (Chat gewechselt). */
export function nimmAuswahl() {
  const a = auswahl;
  auswahl = [];
  malen();
  return a;
}
