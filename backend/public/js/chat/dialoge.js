// Chat: die Dialoge — neuer Chat, Ueber diesen Chat, Leute hinzufuegen,
// Einstellungen. Ein Relay-Dialog (#dlg-chat in partials/chat.ejs), dessen
// Inhalt jedes Mal neu entsteht. Haelt ihn ein Dialog "lebendig", baut er
// sich bei neuen Daten vom Server neu auf (Mitglieder, Name der Gruppe).
import { state, net, on, member, nameOf, chatTitle, partnerOf } from "./zustand.js";
import { h, avatar, statusText, hinweis } from "./bausteine.js";
import { safetyCode } from "./crypto.js";
import { prefs, setPref, askPermission, canNotify, canPush, pushAbgleichen } from "./hinweise.js";
import { openDlg } from "../core/dialogs.js";
import { frage } from "../core/confirm.js";

const dlg = () => document.getElementById("dlg-chat");
let neuBauen = null;      // baut den offenen Dialog neu
let lebendig = false;

function oeffnen(bauen, { live = false } = {}) {
  const d = dlg();
  lebendig = live;
  const malen = () => {
    const { title, body } = bauen();
    if (!title && !body) { d.close(); return; }
    document.getElementById("dlg-chat-title").textContent = title;
    document.getElementById("dlg-chat-body").replaceChildren(...[].concat(body).filter(Boolean));
  };
  neuBauen = malen;
  malen();
  openDlg(d);
}

export function initDialoge() {
  dlg().addEventListener("close", () => { neuBauen = null; lebendig = false; });
}

export function dialogSchliessen() { if (dlg().open) dlg().close(); }

/** Neue Daten vom Server: ein offener lebendiger Dialog folgt — ausser jemand tippt gerade darin. */
export function dialogAuffrischen() {
  if (!neuBauen || !lebendig) return;
  const d = dlg();
  if (d.contains(document.activeElement) && document.activeElement.matches("input, textarea")) return;
  neuBauen();
}

// --- Leute auswaehlen -----------------------------------------------------
/** Durchsuchbare Liste mit Haken. exclude: Handles, die nicht angeboten werden. */
function auswahl(exclude, onChange) {
  const chosen = new Set();
  const search = h("input.field.field-sm", { type: "search", placeholder: "Namen suchen", "aria-label": "Namen suchen" });
  const list = h("ul.chat-pick-list");
  const people = [...state.members.values()]
    .filter((m) => m.handle !== state.me.handle && !exclude.includes(m.handle))
    .sort((a, b) => a.name.localeCompare(b.name, "de"));
  const malen = () => {
    const q = search.value.trim().toLowerCase();
    if (!people.length) { list.replaceChildren(h("li.muted", "Außer dir ist noch niemand im Chat.")); return; }
    list.replaceChildren(...people.filter((m) => !q || m.name.toLowerCase().includes(q)).map((m) => {
      const box = h("input", { type: "checkbox", checked: chosen.has(m.handle) });
      box.onchange = () => { if (box.checked) chosen.add(m.handle); else chosen.delete(m.handle); onChange?.(chosen); };
      return h("li", h("label.chat-pick-row", box, avatar(m.name, m.handle, { size: "klein" }),
        h("span.chat-pick-name", m.name, !m.key ? h("small.muted", " · noch nie angemeldet") : null)));
    }));
  };
  search.oninput = malen;
  malen();
  return { el: h("div.chat-pick", search, list), chosen: () => [...chosen] };
}

// --- Neuer Chat -----------------------------------------------------------
export function neuerChat() {
  let name = "";
  oeffnen(() => {
    const nameField = h("input.field", { maxlength: 48, value: name, placeholder: "z. B. Familie" });
    nameField.oninput = () => { name = nameField.value; };
    const nameRow = h("label.chat-dlg-field", { hidden: true }, h("span.dialog-label", "Name der Gruppe"), nameField);
    const go = h("button.btn.btn-primary", { type: "submit", disabled: true }, "Chat öffnen");
    const pick = auswahl([], (chosen) => {
      go.disabled = !chosen.size;
      nameRow.hidden = chosen.size < 2;
      go.textContent = chosen.size >= 2 ? `Gruppe mit ${chosen.size + 1} gründen` : "Chat öffnen";
    });
    const form = h("form.chat-dlg-stack", {
      onsubmit: (e) => {
        e.preventDefault();
        const members = pick.chosen();
        if (!members.length) return;
        net.send({ t: "newChat", members, name: members.length > 1 ? name : "" });
        dlg().close();
      },
    }, h("p.muted", "Eine Person: ein Chat zu zweit. Mehrere: eine Gruppe."), pick.el, nameRow,
    h("div.chat-dlg-actions", go));
    return { title: "Neuer Chat", body: form };
  });
}

// --- Ueber diesen Chat ----------------------------------------------------
export function chatInfo(id) {
  oeffnen(() => {
    const chat = state.chats.get(id);
    if (!chat) return {};
    return chat.kind === "direct" ? zuZweit(chat) : gruppe(chat);
  }, { live: true });
}

function zuZweit(chat) {
  const other = member(partnerOf(chat));
  const name = chatTitle(chat);
  const code = h("p.chat-safety", "…");
  if (other?.key && state.me.key) {
    safetyCode({ handle: state.me.handle, key: state.me.key, kem: state.me.kem },
      { handle: other.handle, key: other.key, kem: other.kem })
      .then((c) => { code.textContent = c; });
  } else code.textContent = "Noch kein Code – einer von euch hat noch keinen Schlüssel.";
  return {
    title: name,
    body: [
      h("div.chat-profile", avatar(name, other?.handle || chat.id, { size: "gross" }),
        h("div", h("strong", name), h("div.muted", statusText(other)))),
      h("section.chat-dlg-block", h("h3", "Sicherheitscode"), code,
        h("p.muted", `Vergleicht diese zwölf Ziffern, am besten von Angesicht oder am Telefon. Sieht ${name} dieselben, liest wirklich nur ihr beide mit – und kein untergeschobener Schlüssel.`)),
    ],
  };
}

function gruppe(chat) {
  const nameField = h("input.field", { maxlength: 48, value: chat.name, placeholder: "z. B. Familie", "aria-label": "Name der Gruppe" });
  const umbenennen = h("form.chat-dlg-row", {
    onsubmit: (e) => {
      e.preventDefault();
      net.send({ t: "rename", chat: chat.id, name: nameField.value });
      hinweis("Umbenannt ✓");
    },
  }, nameField, h("button.btn.btn-sm.btn-outline-secondary", { type: "submit" }, "Speichern"));
  const leute = chat.members.map((x) => member(x) || { handle: x, name: nameOf(x) })
    .sort((a, b) => (b.handle === state.me.handle) - (a.handle === state.me.handle) || a.name.localeCompare(b.name, "de"));
  const liste = h("ul.chat-member-list", leute.map((m) => h("li",
    avatar(m.name, m.handle, { size: "klein" }),
    h("span", m.handle === state.me.handle ? `${m.name} (du)` : m.name),
    h("small.muted", m.handle === state.me.handle ? "" : !member(m.handle) ? "Ehemaliges Mitglied" : !m.key ? "noch nie angemeldet" : statusText(m)))));
  const voll = chat.members.length >= state.limits.groupMax;
  const n = chat.members.length;
  return {
    title: chatTitle(chat),
    body: [
      h("section.chat-dlg-block", h("h3", "Name der Gruppe"), umbenennen),
      h("section.chat-dlg-block", h("h3", n === 1 ? "1 Mitglied" : `${n} Mitglieder`), liste,
        h("button.btn.btn-sm.btn-outline-secondary", { type: "button", disabled: voll, onclick: () => hinzufuegen(chat.id) }, "Leute hinzufügen")),
      h("section.chat-dlg-block", h("button.btn.btn-sm.btn-danger", {
        type: "button",
        onclick: async () => {
          if (await frage(`„${chatTitle(chat)}“ verlassen? Du siehst die Nachrichten dann nicht mehr.`, "Gruppe verlassen")) {
            net.send({ t: "leave", chat: chat.id });
          }
        },
      }, "Gruppe verlassen")),
    ],
  };
}

function hinzufuegen(id) {
  const chat = state.chats.get(id);
  if (!chat) return;
  oeffnen(() => {
    const go = h("button.btn.btn-primary", { type: "submit", disabled: true }, "Hinzufügen");
    const pick = auswahl(chat.members, (chosen) => { go.disabled = !chosen.size; });
    return {
      title: `Zu „${chatTitle(chat)}“ hinzufügen`,
      body: h("form.chat-dlg-stack", {
        onsubmit: (e) => {
          e.preventDefault();
          net.send({ t: "addMembers", chat: id, members: pick.chosen() });
          chatInfo(id);
        },
      }, h("p.muted", "Neue Mitglieder lesen ab jetzt mit. Was vorher geschrieben wurde, war nicht für sie verschlüsselt – das bleibt für sie verschlossen."),
      pick.el, h("div.chat-dlg-actions", go)),
    };
  });
}

// --- Einstellungen --------------------------------------------------------
export function einstellungen() {
  oeffnen(() => ({ title: "Chat-Einstellungen", body: einstellungenInhalt() }));
}

function einstellungenInhalt() {
  const p = prefs();
  const schalter = (name, label, hint, vorher) => {
    const box = h("input", { type: "checkbox", checked: p[name] });
    box.onchange = async () => {
      if (box.checked && vorher && !await vorher()) {
        box.checked = false;
        hinweis("Der Browser erlaubt keine Benachrichtigungen.", true);
        return;
      }
      setPref(name, box.checked);
      if (name === "notify" || name === "preview") pushAbgleichen();
    };
    return h("div.chat-setting",
      h("label.switch-label", box, h("span.switch-ui", { "aria-hidden": "true" }), h("span.switch-text", label)),
      hint ? h("small.muted", hint) : null);
  };
  const tage = state.limits.keepDays;
  return [
    h("section.chat-dlg-block",
      schalter("sound", "Ton bei neuen Nachrichten", "Ein leiser Gong, wenn du gerade woanders bist."),
      canNotify() ? schalter("notify", "Benachrichtigungen",
        canPush() ? "Eine Mitteilung des Systems – auch wenn Relay geschlossen ist." : "Eine Mitteilung des Systems, solange Relay im Hintergrund offen ist.",
        askPermission) : null,
      schalter("preview", "Text in Benachrichtigungen zeigen", "Aus: nur wer geschrieben hat, nicht was.")),
    h("section.chat-dlg-block", h("h3", "Sicherheit"),
      h("p.muted", "Deine Nachrichten werden in deinem Browser verschlüsselt. Dein Schlüssel liegt auf dem Server nur mit deinem Relay-Passwort verpackt – ohne das Passwort kann niemand ihn öffnen."),
      h("p.muted", tage ? `Der Server bewahrt Nachrichten ${tage === 1 ? "1 Tag" : tage + " Tage"} auf.` : "Der Server bewahrt Nachrichten auf, bis sie gelöscht werden."),
      h("p.muted", `Dein Handle im Chat: ${state.me.handle}. Name, Bild und Passwort änderst du unter „Mein Konto“.`)),
  ];
}

// Neue Mitglieder, neuer Name: ein offenes "Ueber diesen Chat" folgt.
on("members", dialogAuffrischen);
