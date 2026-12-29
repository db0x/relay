// Chat: was ueber eine Datei in ihrer Nachricht steht. Ohne Seite und ohne
// Zustand, weil auch der Service Worker (sw.js) es braucht.
//
// Traegt eine Nachricht eine Datei (env.f, die Kennung), ist ihr Klartext kein
// Text, sondern JSON: {n: Name, s: Groesse, k: Schluessel, w, h: Bildmasse,
// c: Bildunterschrift}.
// Die Android-App liest und schreibt dasselbe (data/ChatFile.kt).

/** Endung -> [Art, MIME]. Nur diese werden im Browser GEZEIGT, und zwar mit genau diesem
    Typ — was der Absender behauptet, zaehlt nicht. Bewusst ohne SVG und HTML (koennten Skript
    unter unserer Herkunft ausfuehren). Alles Uebrige wird nur heruntergeladen. */
const ZEIGBAR = {
  png: ["bild", "image/png"], jpg: ["bild", "image/jpeg"], jpeg: ["bild", "image/jpeg"],
  gif: ["bild", "image/gif"], webp: ["bild", "image/webp"],
  mp4: ["video", "video/mp4"], m4v: ["video", "video/mp4"], webm: ["video", "video/webm"],
  mov: ["video", "video/quicktime"], ogv: ["video", "video/ogg"],
  mp3: ["ton", "audio/mpeg"], m4a: ["ton", "audio/mp4"], aac: ["ton", "audio/aac"],
  ogg: ["ton", "audio/ogg"], oga: ["ton", "audio/ogg"], opus: ["ton", "audio/ogg"],
  flac: ["ton", "audio/flac"], wav: ["ton", "audio/wav"],
};
const ZEICHEN = { bild: "📷", video: "🎬", ton: "🎵", datei: "📎" };

export const endung = (name) => (/\.([a-z0-9]{1,10})$/i.exec(name)?.[1] || "").toLowerCase();
export const artVon = (name) => ZEIGBAR[endung(name)]?.[0] || "datei";
export const typVon = (name) => ZEIGBAR[endung(name)]?.[1] || "application/octet-stream";

/** Ein Name ohne Pfad und ohne unsichtbare Zeichen ("exe.txt", das als "txt.exe" erscheint). */
export function sauber(name) {
  const s = String(name ?? "").normalize("NFC").replace(/\p{C}/gu, "").replace(/[/\\]/g, "_").trim();
  const z = Array.from(s);
  if (z.length <= 160) return s || "file";
  const e = endung(s);
  return z.slice(0, 150).join("") + (e ? "." + e : "");
}

/** So lang darf der Text zu einer Datei sein; laengerer geht als eigene Nachricht. */
export const UNTERSCHRIFT_MAX = 1000;
const unterschrift = (v) => (typeof v === "string" ? v.trim().slice(0, UNTERSCHRIFT_MAX) : "");

export function dateiSchreiben({ name, size, key, w, h, unter }) {
  return JSON.stringify({ n: name, s: size, k: key, ...(w && h ? { w, h } : {}), ...(unter ? { c: unter } : {}) });
}

/** {id, name, size, key, w, h, art, unter} — oder null, wenn das keine Dateiangabe ist. */
export function dateiLesen(text, id) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d.n !== "string" || typeof d.k !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(d.k)) return null;
  if (!Number.isSafeInteger(d.s) || d.s < 0) return null;
  const mass = (v) => (Number.isInteger(v) && v > 0 && v < 100000 ? v : 0);
  const name = sauber(d.n);
  return { id, name, size: d.s, key: d.k, w: mass(d.w), h: mass(d.h), art: artVon(name), unter: unterschrift(d.c) };
}

/** Eine Zeile fuer Chatliste, Mitteilung und Vorschau: was dazu geschrieben wurde, sonst der Name. */
export const dateiZeile = (d) => `${ZEICHEN[d.art]} ${d.unter || d.name}`;
