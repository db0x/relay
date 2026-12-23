// Der Ordner "Chat" in der Dateiansicht (?p=chat:): alle Dateien aus allen
// Chats. Der Server hat nur Geheimtext unter Kennungen (backend/chatfiles.js);
// die Liste entsteht hier aus den Nachrichten, die sie tragen — also erst,
// wenn der Chat-Schluessel offen ist. Teilen, Verschieben und Umbenennen gibt
// es nicht: die Dateien sind Teil ihrer Nachricht, geloescht wird darum auch
// die Nachricht, fuer alle, und nur die eigene.
import { state, net, on, textOf, chatTitle, nameOf } from "./zustand.js";
import { h, kurzeZeit } from "./bausteine.js";
import { groesse, herunterladen, kopieren, oeffnen, symbol, zeigbar } from "./dateien.js";
import { bindMenuButtons, bindRowMenuItemClose } from "../core/dialogs.js";
import { bindTips } from "../core/tooltips.js";
import { frage } from "../core/confirm.js";
import { BASE_URL } from "../core/base.js";
import { LOC, t } from "../core/i18n.js";

const flaeche = () => document.getElementById("chat-ablage");
let liste = null;          // [{chat, seq, at, from, env}] vom Server, null = noch nicht gefragt
let zeigeChat = () => {};
let timer = null;

export function initAblage(oeffneChatFenster) {
  zeigeChat = oeffneChatFenster;
  net.on("files", (msg) => { liste = msg.files; zeichnen(); });
  net.on("msg", (msg) => { if (msg.msg.env?.f) fragen(); });
  for (const art of ["hello", "deleted", "chatGone", "chats"]) net.on(art, fragen);
  on("key", zeichnen);
  // Ordner gewechselt (js/folder-nav.js) — die Meldung aus zahlen() meint nicht uns
  document.addEventListener("relay:ordner", (e) => { if (!e.detail?.ablage) start(); });
  start();
}

function start() {
  if (!flaeche()) return;
  zeichnen();
  fragen();
}

// Gebuendelt: geht eine Gruppe voller Dateien weg, kommt eine Meldung je Nachricht
function fragen() {
  if (!flaeche()) return;
  clearTimeout(timer);
  timer = setTimeout(() => { if (state.me && net.connected) net.send({ t: "files" }); }, 150);
}

const leer = (...inhalt) => h("div.chat-ablage-leer", ...inhalt);

async function zeichnen() {
  if (!flaeche()) return;
  if (state.me && !state.key) {
    flaeche().replaceChildren(leer(h("p", "🔒 " + t("chat.files.locked")),
      h("button.btn.btn-primary.btn-sm", { type: "button", onclick: () => zeigeChat() }, t("chat.files.unlock"))));
    return zahlen([]);
  }
  if (!liste || !state.key) return flaeche().replaceChildren(leer(h("p", "…")));

  const stand = liste;
  const zeilen = [];
  for (const e of stand) {
    await textOf(e.chat, e);
    const d = state.files.get(`${e.chat}:${e.seq}`);
    if (d && state.chats.has(e.chat)) zeilen.push({ e, d });
  }
  const el = flaeche();
  if (stand !== liste || !el || !state.key) return;     // inzwischen ueberholt
  zeilen.sort((a, b) => b.e.at - a.e.at);
  zahlen(zeilen);
  if (!zeilen.length) return el.replaceChildren(leer(h("p", t("chat.files.empty"))));
  el.replaceChildren(h("div.table-responsive", h("table.table.table-hover.align-middle.mb-0.files",
    h("thead", h("tr", h("th", t("files.col.name")), h("th.col-size", t("files.col.size")), h("th.col-date", t("chat.files.sent")), h("th.col-actions"))),
    h("tbody", zeilen.map(zeile)))));
  bindMenuButtons(el);
  bindRowMenuItemClose(el);
  bindTips(el);
}

/** Zahlen fuer die Fusszeile (js/core/status.js). */
function zahlen(zeilen) {
  const page = document.getElementById("page");
  page.dataset.ordner = 0;
  page.dataset.dateien = zeilen.length;
  page.dataset.groesse = zeilen.reduce((n, { d }) => n + d.size, 0);
  document.dispatchEvent(new CustomEvent("relay:ordner", { detail: { ablage: true } }));
}

const bild = (name) => h("img", { src: `${BASE_URL}/static/img/${name}.svg`, alt: "", width: "16", height: "16" });

function zeile({ e, d }) {
  const chat = state.chats.get(e.chat);
  const meins = e.from === state.me.handle;
  const woher = chat.kind === "direct"
    ? t(meins ? "chat.files.to" : "files.from", { name: chatTitle(chat) })
    : (meins ? "" : nameOf(e.from) + " · ") + chatTitle(chat);
  const punkt = h("img.ficon", { src: symbol(d.name).src, alt: "", width: "28", height: "28" });
  const pos = d.name.lastIndexOf(".");
  const [stamm, endung] = pos > 0 ? [d.name.slice(0, pos), d.name.slice(pos)] : [d.name, ""];
  const aktion = (icon, text, fn, cls = "") => h("button.menu-item.menu-item-ico" + cls, { type: "button", onclick: fn }, bild(icon), text);
  return h("tr", null,
    h("td.col-name", h("div.file-cell", punkt, h("span.fname-wrap",
      h("button.fname", { type: "button", onclick: () => oeffnen(e.chat, d) }, stamm, h("span.fext", endung)),
      h("span.badge.badge-von", woher)))),
    h("td.col-size", groesse(d.size)),
    h("td.col-date", { title: new Date(e.at).toLocaleString(LOC) }, kurzeZeit(e.at)),
    h("td.col-actions", h("div.row-menu",
      h("button.iconbtn.row-menu-btn", { type: "button", "aria-haspopup": "true", "aria-expanded": "false", "aria-label": t("common.actions"), dataset: { tip: t("common.actions") } }, bild("open-menu")),
      h("div.menu-panel.row-menu-panel", { hidden: true },
        zeigbar(d) ? aktion("new-tab", t("chat.file.open"), () => oeffnen(e.chat, d)) : null,
        aktion("download", t("common.download"), () => herunterladen(e.chat, d)),
        aktion("folder", t("chat.file.copy"), () => kopieren(e.chat, d)),
        aktion("chat", t("chat.files.show"), () => zeigeChat(e.chat)),
        meins ? aktion("delete", t("common.delete"), async () => {
          if (await frage(t("chat.file.deleteAsk", { name: d.name }), t("common.delete"))) net.send({ t: "del", chat: e.chat, seq: e.seq });
        }, ".menu-item-danger") : null))));
}
