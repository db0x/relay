// Chat: die Liste links. Neueste oben, Ungelesenes gezaehlt, eine Zeile der
// letzten Nachricht — hier entschluesselt.
import { state, on, chatTitle, partnerOf, member, nameOf, cachedText, textOf } from "./zustand.js";
import { $, h, avatar, kurzeZeit } from "./bausteine.js";
import { systemText } from "./gespraech.js";
import { t } from "../core/i18n.js";

const SHOW = { all: () => true, unread: (c) => c.unread > 0, groups: (c) => c.kind === "group" };
let show = "all";

export function initListe(oeffneChat) {
  const list = $("#chat-list");
  const chips = $("#chat-chips");
  list.addEventListener("click", (e) => {
    const row = e.target.closest("[data-chat]");
    if (row) oeffneChat(row.dataset.chat);
  });
  $("#chat-filter").addEventListener("input", malen);
  chips.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-show]");
    if (!chip) return;
    show = chip.dataset.show;
    for (const c of chips.querySelectorAll("[data-show]")) c.setAttribute("aria-pressed", String(c === chip));
    malen();
  });
  for (const type of ["chats", "members", "key", "open", "typing"]) on(type, malen);
  malen();
}

function vorschau(chat) {
  const last = chat.last;
  if (state.typing.get(chat.id)?.size) return { text: t("chat.typingShort"), cls: "chat-row-typing" };
  if (!last) return { text: chat.kind === "group" ? t("chat.newGroup") : t("chat.nothingYet"), cls: "muted" };
  if (last.sys) return { text: systemText(last), cls: "muted" };
  let text = cachedText(chat.id, last.seq);
  if (last.deleted) text = t("chat.msgDeleted");
  else if (text === undefined && last.env) {
    // Noch nicht entschluesselt: jetzt tun und neu zeichnen.
    textOf(chat.id, last).then((x) => { if (x !== undefined) malen(); });
    text = state.key ? "…" : "🔒 " + t("chat.encrypted");
  } else if (text === null) {
    text = "🔒 " + t("chat.unreadable");
  }
  const mine = last.from === state.me?.handle;
  const who = mine ? t("chat.youPrefix") + " " : chat.kind === "group" ? nameOf(last.from) + ": " : "";
  return { text: who + String(text).replace(/\s+/g, " "), cls: "" };
}

export function malen() {
  if (!state.me) return;
  const list = $("#chat-list");
  const chips = $("#chat-chips");
  const q = $("#chat-filter").value.trim().toLowerCase();
  const chats = [...state.chats.values()]
    .sort((a, b) => (b.at || 0) - (a.at || 0))
    .filter((c) => SHOW[show](c) && (!q || chatTitle(c).toLowerCase().includes(q)));
  const unread = [...state.chats.values()].filter((c) => c.unread > 0).length;
  chips.querySelector(".chat-chip-count").textContent = unread ? ` · ${unread}` : "";
  list.replaceChildren(...chats.map((chat) => {
    const partner = chat.kind === "direct" ? member(partnerOf(chat)) : null;
    const title = chatTitle(chat);
    const p = vorschau(chat);
    const aktiv = chat.id === state.open;
    return h("li", null, h("button.chat-row" + (aktiv ? ".chat-row-active" : "") + (chat.unread ? ".chat-row-unread" : ""),
      { type: "button", dataset: { chat: chat.id }, "aria-current": aktiv ? "true" : null },
      chat.kind === "group" ? avatar(title, chat.id, { group: true }) : avatar(title, partner?.handle || chat.id),
      h("span.chat-row-main",
        h("span.chat-row-top", h("span.chat-row-title", title), h("span.chat-row-time", chat.last ? kurzeZeit(chat.last.at) : "")),
        h("span.chat-row-bottom", h("span.chat-row-preview" + (p.cls ? "." + p.cls : ""), p.text),
          chat.unread ? h("span.chat-row-badge", { "aria-label": t("chat.unreadAria", { n: chat.unread }) },
            chat.unread > 99 ? "99+" : String(chat.unread)) : null))));
  }));
  $("#chat-list-empty").hidden = state.chats.size > 0;
  chips.hidden = state.chats.size === 0;
  const nomatch = $("#chat-list-nomatch");
  nomatch.hidden = !(state.chats.size && !chats.length);
  nomatch.textContent = show === "unread" && !q ? t("chat.allRead") : t("chat.noMatch");
}
