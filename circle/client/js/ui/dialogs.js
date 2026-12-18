// The windows: confirm, start a chat, about a chat, settings. One native
// <dialog>, filled anew each time.
import { state, net, on, member, nameOf, chatTitle, partnerOf } from '../state.js';
import { t, useLocale, getLocale, availableLocales, localeName, onLocaleChange } from '../i18n.js';
import { $, h, avatar, statusText, toast } from './dom.js';
import { safetyCode, dropKey } from '../e2e.js';
import { prefs, setPref, askPermission, canNotify } from './notify.js';
import { syncPush, stopPush, canPush } from '../push.js';
import { selectBox } from '../select.js';
import { scrollArea } from '../scroll.js';
import { embedded } from '../host.js';

// Relay - where circle runs, one level up from circle's own address. Name,
// picture, password and signing out are Relay's.
const RELAY = new URL('../', location.href).href;

const dlg = $('#dlg');
let onClose = null;
let repaint = null;              // rebuilds the open dialog after a language change or new data
const scrolls = [];              // the overlay scrollbars in it, given back on every repaint

onLocaleChange(() => repaint?.());
dlg.addEventListener('close', () => { repaint = null; const fn = onClose; onClose = null; fn?.(); });
// A click on the backdrop closes, as everywhere else.
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

/** Shows the dialog with a title and body; `build` is called again on repaint. */
function open(build, { close, live = false } = {}) {
  dlg.dataset.live = live ? '1' : '';
  dlg.dataset.kind = '';
  const paint = () => {
    const { title, body, wide } = build();
    dlg.classList.toggle('wide', !!wide);
    for (const s of scrolls.splice(0)) s.destroy();
    dlg.replaceChildren(
      h('header.dlg-head', h('h2.h5', title),
        h('button.btn-close', { type: 'button', 'aria-label': t('word.close'), title: t('word.close'), onclick: () => dlg.close() })),
      h('div.dlg-scroll', h('div.dlg-body', { 'data-scroll': '' }, body)));
    // Overlay scrollbars for the body and the lists in it, once they are on screen.
    for (const el of dlg.querySelectorAll('[data-scroll]')) scrolls.push(scrollArea(el));
  };
  paint();
  repaint = paint;
  onClose = close || null;
  if (!dlg.open) dlg.showModal();
}

export function closeDialog() { if (dlg.open) dlg.close(); }

/** Yes or no. Resolves to true for yes. */
export function confirmBox(text, okLabel, danger = false) {
  return new Promise((resolve) => {
    let answer = false;
    open(() => ({
      title: t('word.sure'),
      body: [h('p', text), h('div.actions',
        h('button.btn.btn-outline-secondary', { type: 'button', onclick: () => dlg.close() }, t('word.cancel')),
        h('button.btn.' + (danger ? 'btn-danger' : 'btn-primary'), { type: 'button', onclick: () => { answer = true; dlg.close(); } }, okLabel))]
    }), { close: () => resolve(answer) });
  });
}

// ------------------------------------------------------------- Pick people

/**
 * A searchable list of members with checkboxes. `exclude`: handles not to
 * offer. Returns {el, chosen()}.
 */
function picker(exclude, onChange) {
  const chosen = new Set();
  const search = h('input.form-control', { type: 'search', placeholder: t('picker.search'), 'aria-label': t('picker.search') });
  const list = h('ul.pick-list', { 'data-scroll': '' });
  const people = [...state.members.values()].filter(m => m.handle !== state.me.handle && !exclude.includes(m.handle));
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...people.filter(m => !q || m.name.toLowerCase().includes(q)).map(m => {
      const box = h('input.form-check-input', { type: 'checkbox', checked: chosen.has(m.handle) });
      box.onchange = () => { if (box.checked) chosen.add(m.handle); else chosen.delete(m.handle); onChange?.(chosen); };
      return h('li', h('label.pick-row', box, avatar(m.name, m.handle, { size: 'small' }),
        h('span.pick-name', m.name, !m.key ? h('small.muted', ' · ' + t('picker.noKey')) : null)));
    }));
    if (!people.length) list.replaceChildren(h('li.muted.pad', t('picker.nobody')));
  };
  search.oninput = paint;
  paint();
  return { el: h('div.picker', search, h('div.list-scroll', list)), chosen: () => [...chosen] };
}

// ---------------------------------------------------------------- New chat

export function newChatDialog() {
  let name = '';
  let pick;
  const build = () => {
    const nameField = h('input.form-control', { maxlength: 48, value: name, placeholder: t('newChat.namePlaceholder') });
    nameField.oninput = () => { name = nameField.value; };
    const nameRow = h('label.field.hidden', h('span', t('newChat.name')), nameField);
    const go = h('button.btn.btn-primary.w-100', { type: 'submit', disabled: true }, t('newChat.open'));
    pick = picker([], (chosen) => {
      go.disabled = !chosen.size;
      nameRow.classList.toggle('hidden', chosen.size < 2);
      go.textContent = chosen.size >= 2 ? t('newChat.group', { count: chosen.size + 1 }) : t('newChat.open');
    });
    const form = h('form.stack', { onsubmit: (e) => {
      e.preventDefault();
      const members = pick.chosen();
      if (!members.length) return;
      net.send({ t: 'newChat', members, name: members.length > 1 ? name : '' });
      dlg.close();
    } }, h('p.muted', t('newChat.intro')), pick.el, nameRow, go);
    return { title: t('newChat.title'), body: form };
  };
  open(build);
}

// --------------------------------------------------------------- Chat info

export function chatInfoDialog(id) {
  const build = () => {
    const chat = state.chats.get(id);
    if (!chat) { dlg.close(); return { title: '', body: [] }; }
    return chat.kind === 'direct' ? directInfo(chat) : groupInfo(chat);
  };
  open(build, { live: true });
}

function directInfo(chat) {
  const other = member(partnerOf(chat));
  const name = chatTitle(chat);
  const code = h('p.safety-code', '…');
  if (other?.key && state.me.key) {
    safetyCode({ handle: state.me.handle, key: state.me.key, kem: state.me.kem }, { handle: other.handle, key: other.key, kem: other.kem })
      .then(c => { code.textContent = c; });
  } else code.textContent = t('info.noCode');
  return {
    title: name,
    body: [
      h('div.profile-head', avatar(name, other?.handle || chat.id, { size: 'large' }),
        h('div', h('strong', name), h('div.muted', statusText(other)))),
      h('section.block', h('h3', t('info.safety')), code, h('p.hint', t('info.safetyHint', { name })))
    ]
  };
}

function groupInfo(chat) {
  const nameField = h('input.form-control', { maxlength: 48, value: chat.name, placeholder: t('newChat.namePlaceholder') });
  const rename = h('form.input-group', { onsubmit: (e) => {
    e.preventDefault();
    net.send({ t: 'rename', chat: chat.id, name: nameField.value });
    toast(t('info.renamed'));
  } }, nameField, h('button.btn.btn-outline-primary', { type: 'submit' }, t('word.save')));
  const people = chat.members.map(x => member(x) || { handle: x, name: nameOf(x) })
    .sort((a, b) => (b.handle === state.me.handle) - (a.handle === state.me.handle) || a.name.localeCompare(b.name));
  const list = h('ul.member-list', { 'data-scroll': '' }, people.map(m => h('li',
    avatar(m.name, m.handle, { size: 'small' }),
    h('span', m.handle === state.me.handle ? t('word.youName', { name: m.name }) : m.name),
    h('small.muted', m.handle === state.me.handle ? '' : !member(m.handle) ? t('word.former') : !m.key ? t('picker.noKey') : statusText(m)))));
  const full = chat.members.length >= state.limits.groupMax;
  return {
    title: chatTitle(chat),
    body: [
      h('section.block', h('h3', t('info.groupName')), rename),
      h('section.block', h('h3', t('chat.members', { count: chat.members.length })), h('div.list-scroll', list),
        h('button.btn.btn-outline-primary', { type: 'button', disabled: full, onclick: () => addMembersDialog(chat.id) }, t('info.add'))),
      h('section.block', h('button.btn.btn-outline-danger.w-100', { type: 'button', onclick: async () => {
        if (await confirmBox(t('info.leaveConfirm', { name: chatTitle(chat) }), t('info.leave'), true)) net.send({ t: 'leave', chat: chat.id });
      } }, t('info.leave')))
    ]
  };
}

function addMembersDialog(id) {
  const chat = state.chats.get(id);
  let pick;
  open(() => {
    const go = h('button.btn.btn-primary.w-100', { type: 'submit', disabled: true }, t('info.addGo'));
    pick = picker(chat.members, (chosen) => { go.disabled = !chosen.size; });
    return {
      title: t('info.addTitle', { name: chatTitle(chat) }),
      body: h('form.stack', { onsubmit: (e) => {
        e.preventDefault();
        net.send({ t: 'addMembers', chat: id, members: pick.chosen() });
        chatInfoDialog(id);
      } }, h('p.hint', t('info.addHint')), pick.el, go)
    };
  });
}

// ---------------------------------------------------------------- Settings

export function settingsDialog() {
  open(() => ({ title: t('settings.title'), wide: true, body: settingsBody() }));
  dlg.dataset.kind = 'settings';
}

// A new picture or name from Relay: the open settings show it - unless
// someone is typing in them right now.
on('me', () => {
  if (!dlg.open || dlg.dataset.kind !== 'settings' || !repaint) return;
  if (dlg.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return;
  repaint();
});

function settingsBody() {
  const p = prefs();

  const lang = selectBox({
    options: availableLocales().map(c => ({ value: c, label: localeName(c) })),
    value: getLocale(), label: t('settings.language'), onChange: useLocale
  });

  // Light, dark or like the system: three buttons side by side - radio
  // buttons underneath, so the keyboard works as with any choice.
  const themeNow = globalThis.circleTheme?.get() || 'auto';
  const theme = h('div.seg', { role: 'radiogroup', 'aria-label': t('settings.theme') },
    Object.entries({ light: t('settings.themeLight'), dark: t('settings.themeDark'), auto: t('settings.themeAuto') })
      .map(([v, label]) => {
        const radio = h('input.visually-hidden', { type: 'radio', name: 'theme', value: v, checked: v === themeNow });
        radio.onchange = () => globalThis.circleTheme?.set(v);
        return h('label', radio, label);
      }));

  // A switch per setting, Bootstrap style.
  const toggle = (name, label, hint, before) => {
    const id = 'pref-' + name;
    const box = h('input.form-check-input', { type: 'checkbox', role: 'switch', id, checked: p[name] });
    box.onchange = async () => {
      if (box.checked && before && !await before()) { box.checked = false; toast(t('settings.notifyDenied'), true); return; }
      setPref(name, box.checked);
      if (name === 'notify' || name === 'preview') syncPush();
    };
    return h('div.form-check.form-switch.toggle', box,
      h('label.form-check-label', { for: id }, h('strong', label), hint ? h('small.muted', hint) : null));
  };

  return [
    h('section.block', h('h3', t('settings.profile')),
      h('div.profile-head',
        avatar(state.me.name, state.me.handle, { size: 'large' }),
        h('div', h('strong', state.me.name), h('div.muted', t('settings.handle', { handle: state.me.handle })),
          h('div.muted.small', state.me.email ? t('settings.email', { email: state.me.email }) : t('settings.noEmail')))),
      h('p.hint', t('settings.relayHint')),
      h('div.actions.left',
        h('a.btn.btn-sm.btn-outline-primary', { href: RELAY, target: '_top' }, t('settings.relayOpen')))),
    h('section.block', h('h3', t('settings.general')),
      h('div.field', h('span', t('settings.language')), lang.el),
      h('div.field', h('span', t('settings.theme')), theme),
      toggle('sound', t('settings.sound'), t('settings.soundHint')),
      canNotify() ? toggle('notify', t('settings.notify'), t(canPush() ? 'settings.notifyHintPush' : 'settings.notifyHint'), askPermission) : null,
      toggle('preview', t('settings.preview'), t('settings.previewHint'))),
    h('section.block', h('h3', t('settings.security')),
      h('p.hint', t('settings.e2e')),
      h('p.hint', state.limits.keepDays ? t('settings.keep', { count: state.limits.keepDays }) : t('settings.keepForever')),
      h('p.hint', t('settings.passwordInRelay'))),
    embedded() ? null : h('section.block', h('h3', t('settings.account')),
      h('div.actions.left',
        h('button.btn.btn-outline-secondary', { type: 'button', onclick: logout }, t('settings.logout'))))
  ];
}

/** The button next to the avatar: asks first - on this device the password is needed again afterwards. */
export async function logoutAsk() {
  if (await confirmBox(t('settings.logoutConfirm'), t('settings.logout'))) logout();
}


/**
 * Signing out is Relay's: it ends the session - and with it every open
 * connection to circle. Before that, this device forgets the key and its
 * notifications: whoever signs in here next needs the password again.
 */
async function logout() {
  await stopPush();
  await dropKey(state.me.handle);
  window.top.location.href = new URL('logout', RELAY).href;
}

/**
 * New data from the server: an open chat info follows it - unless someone
 * is typing in it right now, then their text stays.
 */
export function refreshDialog() {
  if (!repaint || !dlg.dataset.live) return;
  if (dlg.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return;
  repaint();
}
