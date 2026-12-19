// Wiring: what the server says goes into the state, the state goes on
// screen. The address bar carries the open chat (#/c/<id>), so the back
// button of a phone leads from a chat to the list.
import { state, net, on, emit, decryptAll, textOf } from './state.js';
import { initLocale, applyI18n, onLocaleChange, t } from './i18n.js';
import { loadKey, unwrapKey, setupKey, dropKey, storeKey } from './e2e.js';
import { $, toast, avatar, avatarSource } from './ui/dom.js';
import { initList } from './ui/list.js';
import { initPresence, sendPresence } from './presence.js';
import { scrollArea } from './scroll.js';
import { initWorker, syncPush } from './push.js';
import { initChat, showChat, hideChat, markRead } from './ui/chat.js';
import { newChatDialog, chatInfoDialog, settingsDialog, refreshDialog, closeDialog, logoutAsk } from './ui/dialogs.js';
import { embedded } from './host.js';
import { incoming, paintBadge } from './ui/notify.js';

initLocale();
applyI18n();

// WebCrypto exists only in a secure context: HTTPS, or localhost.
if (!globalThis.crypto?.subtle) {
  $('#insecure').classList.remove('hidden');
}

// ------------------------------------------------------------- Navigation

function route() {
  const m = /^#\/c\/([a-f0-9]{16})$/.exec(location.hash);
  if (m && state.chats.has(m[1])) showChat(m[1]);
  else if (state.open) hideChat();
}

export function openChat(id) {
  const target = `#/c/${id}`;
  if (location.hash === target) route();
  // From the list into a chat: one step forward, so "back" returns.
  else if (state.open) location.replace(target);
  else location.hash = target;
}

function back() {
  if (history.length > 1 && state.open) history.back();
  else { location.hash = ''; }
}

addEventListener('hashchange', route);
// The service worker (notifications while closed); a tap on one opens its chat.
initWorker((id) => { location.hash = `#/c/${id}`; });

initList(openChat);
scrollArea($('#chat-list'));
scrollArea($('#messages'));
scrollArea($('#in-text').parentElement);
initChat({ openInfo: chatInfoDialog, back });
initPresence();
$('#btn-new').onclick = newChatDialog;
$('#btn-first').onclick = newChatDialog;
$('#btn-me').onclick = settingsDialog;
avatarSource((handle) => state.members.get(handle)?.avatar || null, (handle) => state.members.get(handle)?.status || null);
// Inside Relay's chat window, Relay's own sign-out is right there.
if (embedded()) { $('#btn-logout').remove(); document.documentElement.classList.add('embedded'); }
else $('#btn-logout').onclick = logoutAsk;
// "Do not disturb" with one click: a red ring for the others, silence here -
// on every device of the account (the server tells them all).
$('#btn-dnd').onclick = () => {
  if (!net.connected) { toast(t('err.offline'), true); return; }
  net.send({ t: 'profile', dnd: !state.me.dnd });
};
$('#btn-unlock').onclick = () => $('#in-unlock').focus();
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.open && !$('#dlg').open && matchMedia('(max-width: 760px)').matches) back();
});

// ------------------------------------------------------------------ Server

let lostAt = 0;
net.on('hello', async (msg) => {
  const first = !state.me;
  state.me = msg.me;
  state.version = msg.version;
  state.pushKey = msg.push || null;
  $('#app-version').textContent = `circle v${msg.version}`;
  state.limits = { textMax: msg.textMax, groupMax: msg.groupMax, keepDays: msg.keepDays };
  setMembers(msg.members);
  sendPresence();
  state.chats = new Map(msg.chats.map(c => [c.id, c]));
  // After a reconnect the logs may have missed something: fetch them again.
  for (const log of state.logs.values()) log.loaded = false;
  if (first) await unlockFromBrowser();
  paintMe();
  emit('chats');
  paintBadge();
  if (first) route();
  else if (state.open) {
    if (state.chats.has(state.open)) net.send({ t: 'open', chat: state.open });
    else hideChat();
  }
  // What was on its way when the line dropped may never have arrived: it
  // is marked, a tap sends it again. (What was typed while offline waited
  // in the queue of net.js and has gone out by now.)
  if (!first) {
    for (const p of state.pending.values()) if (p.at < lostAt) { p.failed = true; emit('log', p.chat); }
  }
  $('#conn').classList.add('hidden');
  syncPush();
});

net.on('close', () => { lostAt = Date.now(); $('#conn').classList.remove('hidden'); });

function setMembers(list) {
  state.members = new Map(list.map(m => [m.handle, m]));
  const me = state.members.get(state.me.handle);
  if (me) { state.me.name = me.name; state.me.key = me.key; state.me.kem = me.kem; state.me.avatar = me.avatar; }
}

net.on('members', (msg) => {
  setMembers(msg.members);
  paintMe();
  emit('members');
  refreshDialog();
});

net.on('chats', (msg) => {
  state.chats = new Map(msg.chats.map(c => [c.id, c]));
  emit('chats');
  paintBadge();
  if (state.open && !state.chats.has(state.open)) back();
});

net.on('chat', (msg) => {
  state.chats.set(msg.chat.id, msg.chat);
  emit('chats');
  paintBadge();
  refreshDialog();
});

net.on('chatGone', (msg) => {
  state.chats.delete(msg.chat);
  state.logs.delete(msg.chat);
  if (state.open === msg.chat) { closeDialog(); location.hash = ''; }
  emit('chats');
  paintBadge();
});

net.on('opened', (msg) => openChat(msg.chat));

net.on('history', async (msg) => {
  const log = state.logs.get(msg.chat) || { entries: [] };
  log.asking = false;
  if (msg.older) {
    const known = new Set(log.entries.map(e => e.seq));
    log.entries = [...msg.messages.filter(e => !known.has(e.seq)), ...log.entries];
    log.prepended = true;
  } else {
    log.entries = msg.messages;
  }
  log.more = msg.more;
  log.loaded = true;
  state.logs.set(msg.chat, log);
  await decryptAll(msg.chat, msg.messages);
  emit('log', msg.chat);
});

net.on('msg', async (msg) => {
  const log = state.logs.get(msg.chat);
  const entry = msg.msg;
  if (msg.ref) state.pending.delete(msg.ref);
  if (state.typing.get(msg.chat)?.delete(entry.from)) emit('typing');
  const text = await textOf(msg.chat, entry);
  if (log?.loaded && !log.entries.some(e => e.seq === entry.seq)) log.entries.push(entry);
  emit('log', msg.chat);
  const chat = state.chats.get(msg.chat);
  if (chat && entry.from !== state.me.handle && !entry.sys) incoming(chat, entry, text);
});

net.on('deleted', (msg) => {
  const log = state.logs.get(msg.chat);
  const e = log?.entries.find(x => x.seq === msg.seq);
  if (e) { delete e.env; e.deleted = true; }
  emit('log', msg.chat);
});

net.on('typing', (msg) => {
  if (!state.typing.has(msg.chat)) state.typing.set(msg.chat, new Map());
  state.typing.get(msg.chat).set(msg.from, Date.now() + 5000);
  emit('typing');
});

net.on('profile', (msg) => {
  state.me.name = msg.name;
  state.me.avatar = msg.avatar;
  if (!!msg.dnd !== !!state.me.dnd) toast(t(msg.dnd ? 'dnd.on' : 'dnd.off'));
  state.me.dnd = msg.dnd;
  // Right away here; the others get it with the next member list.
  const mine = state.members.get(state.me.handle);
  if (mine) { mine.name = msg.name; mine.avatar = msg.avatar; }
  paintMe();
  emit('members');
  emit('me');
});


net.on('error', (msg) => {
  // A message that did not go through stays on screen, marked.
  if (msg.ref && state.pending.has(msg.ref)) {
    state.pending.get(msg.ref).failed = true;
    emit('log', state.pending.get(msg.ref).chat);
  }
  toast(t(msg.key || 'err.server'), true);
});

// --------------------------------------------------------------------- Key

/** The key from this browser, if it is there and still the account's. */
async function unlockFromBrowser() {
  const key = await loadKey(state.me.handle);
  if (key && key.pub === state.me.key && key.kem === state.me.kem) setKey(key);
  else {
    if (key) await dropKey(state.me.handle);
    showUnlock();
  }
}

function setKey(key) {
  state.key = key;
  state.texts.clear();
  $('#unlock').classList.add('hidden');
  emit('key');
  // Everything loaded so far can be read now.
  for (const [id, log] of state.logs) decryptAll(id, log.entries).then(() => emit('log', id));
}

function showUnlock() {
  $('#unlock').classList.remove('hidden');
  $('#unlock-text').textContent = state.me.key ? t('unlock.text') : t('unlock.textNew');
}

$('#unlock-form').onsubmit = async (e) => {
  e.preventDefault();
  const password = $('#in-unlock').value;
  if (!password) return;
  const button = $('#unlock-form button');
  button.disabled = true;
  $('#unlock-error').textContent = '';
  try {
    const r = await fetch('api/auth/key', { cache: 'no-store' }).then(r => r.json());
    let key;
    if (r.e2e) key = await unwrapKey(r.e2e, password);
    else {
      key = await setupKey(state.me.handle, password, null, async (e2e) => {
        const res = await fetch('api/auth/key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password, e2e }) });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || 'auth.err.server');
        return body.e2e;
      }).catch((err) => { $('#unlock-error').textContent = t(err.message === 'wrong' ? 'auth.err.badLogin' : err.message); return null; });
    }
    if (!key) {
      if (!$('#unlock-error').textContent) $('#unlock-error').textContent = t('auth.err.badLogin');
      return;
    }
    $('#in-unlock').value = '';
    // setupKey has stored it already; an opened one goes in now.
    setKey(key.stored ? key : await storeKey(state.me.handle, key));
  } catch {
    $('#unlock-error').textContent = t('auth.err.network');
  } finally {
    button.disabled = false;
  }
};

// ------------------------------------------------------------------ Paint

function paintMe() {
  const btn = $('#btn-me');
  btn.replaceChildren(avatar(state.me.name, state.me.handle, { size: 'small' }));
  btn.title = t('settings.title');
  const dnd = $('#btn-dnd');
  dnd.setAttribute('aria-pressed', String(!!state.me.dnd));
  dnd.title = t(state.me.dnd ? 'dnd.turnOff' : 'dnd.turnOn');
  dnd.setAttribute('aria-label', dnd.title);
}

onLocaleChange(() => { paintBadge(); if (state.me) { paintMe(); syncPush(); } if (!state.key && state.me) showUnlock(); });
on('chats', () => { markRead(); });
