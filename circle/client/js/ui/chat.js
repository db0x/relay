// One chat on screen: header, the messages, who is typing, the composer.
import { state, net, on, emit, chatTitle, partnerOf, member, nameOf, cachedText, sendText, withoutKey } from '../state.js';
import { t, onLocaleChange } from '../i18n.js';
import { $, h, avatar, linkify, emojiOnly, clock, dayLabel, sameDay, statusText, hueOf, copyText } from './dom.js';
import { confirmBox } from './dialogs.js';
import { hidden, onVisibility } from '../host.js';
import { bindEmoji } from './emoji.js';
import { emojify } from '../../shared/emoji.js';

const box = $('#messages');
const input = $('#in-text');
const composer = $('#composer');
const inScroll = input.parentElement;
const RUN_MS = 5 * 60 * 1000;           // messages closer than this form one run
let lastTypingSent = 0;
let stickToBottom = true;
let selected = null;                    // seq of the message whose actions are open

/** The line a system entry stands for, in the reader's language. */
export function systemText(e) {
  // "Du hast", not "Du hat": what I did myself has sentences of its own.
  const mine = e.from === state.me?.handle;
  const k = (key) => mine ? key + 'You' : key;
  const by = nameOf(e.from);
  const who = (e.sys.who || []).map(x => x === state.me?.handle ? t('word.youObject') : nameOf(x)).join(', ');
  switch (e.sys.t) {
    case 'created': return e.sys.name ? t(k('sys.createdNamed'), { by, name: e.sys.name }) : t(k('sys.created'), { by });
    case 'renamed': return e.sys.name ? t(k('sys.renamed'), { by, name: e.sys.name }) : t(k('sys.unnamed'), { by });
    case 'added': return t(k('sys.added'), { by, who });
    case 'left': return t(k('sys.left'), { by });
    case 'gone': return t('sys.gone');
    default: return '';
  }
}

export function initChat({ openInfo, back }) {
  $('#chat-title').onclick = () => state.open && openInfo(state.open);
  $('#btn-back').onclick = back;
  const emoji = bindEmoji(input, $('#btn-emoji'));
  composer.onsubmit = (e) => { e.preventDefault(); emoji.close(); submit(); };
  // A click on the box around the field (not on its scrollbar) is a click in the field.
  $('.in-wrap').addEventListener('click', (e) => {
    if (e.target !== input && !e.target.closest('.os-scrollbar, button') && !input.disabled) input.focus();
  });
  input.addEventListener('keydown', (e) => {
    // On a keyboard Enter sends, Shift+Enter breaks the line; on a touch
    // screen Enter is a line break and the button sends.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
      e.preventDefault();
      submit();
    }
  });
  input.addEventListener('input', () => {
    autosize();
    counter();
    const now = Date.now();
    if (input.value.trim() && state.open && net.connected && now - lastTypingSent > 3000) {
      lastTypingSent = now;
      net.send({ t: 'typing', chat: state.open });
    }
  });
  box.addEventListener('scroll', () => {
    stickToBottom = atBottom();
    const log = state.logs.get(state.open);
    if (box.scrollTop < 120 && log?.more && !log.asking) {
      log.asking = true;
      net.send({ t: 'more', chat: state.open, before: log.entries[0]?.seq ?? Infinity });
    }
    if (stickToBottom) markRead();
  }, { passive: true });
  box.addEventListener('click', onMessageClick);
  for (const type of ['log', 'chats', 'members', 'key']) on(type, (id) => { if (!id || id === state.open || type !== 'log') render(); });
  on('typing', paintTyping);
  onLocaleChange(render);
  onVisibility(markRead); // tab in front again - or Relay's window unfolded
  addEventListener('focus', markRead);
  setInterval(paintTyping, 1000);
}

function atBottom() {
  return box.scrollHeight - box.scrollTop - box.clientHeight < 80;
}

function autosize() {
  // Measured while hidden, the field would come out zero high.
  if (!input.offsetParent) { input.style.height = ''; return; }
  // The field is always as high as its text; the box around it stops at
  // five lines (CSS) and scrolls. Typing at the end keeps the end in view.
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 'px';
  if (input.selectionEnd === input.value.length) inScroll.scrollTop = inScroll.scrollHeight;
}

function counter() {
  const left = state.limits.textMax - input.value.length;
  const el = $('#counter');
  el.textContent = left < 200 ? String(left) : '';
  el.classList.toggle('bad', left < 0);
}

async function submit() {
  const text = emojify(input.value.replace(/\s+$/, '').replace(/^\n+/, ''));
  if (!text.trim() || !state.open) return;
  if (text.length > state.limits.textMax) return;
  if (!state.key) return;
  input.value = '';
  autosize();
  counter();
  stickToBottom = true;
  lastTypingSent = 0;
  await sendText(state.open, text);
  if (matchMedia('(pointer: fine)').matches) input.focus();
}

/** Tells the server what has been seen - only if it really is on screen. */
export function markRead() {
  const chat = state.chats.get(state.open);
  if (!chat || hidden() || !document.hasFocus() || !atBottom()) return;
  const mine = chat.read?.[state.me.handle] || 0;
  if (chat.seq > mine || chat.unread) net.send({ t: 'read', chat: chat.id, seq: chat.seq });
}

/** Opens a chat: header, messages (asked for if not yet here), composer. */
export function showChat(id) {
  if (state.open !== id) {
    selected = null;
    stickToBottom = true;
    input.value = '';
    autosize();
    counter();
  }
  state.open = id;
  const log = state.logs.get(id);
  if (!log?.loaded) net.send({ t: 'open', chat: id });
  emit('open', id);
  render();
  autosize();
  if (matchMedia('(pointer: fine)').matches) input.focus();
}

export function hideChat() {
  state.open = null;
  emit('open', null);
  render();
}

// ------------------------------------------------------------------ Render

function render() {
  const chat = state.chats.get(state.open);
  document.body.classList.toggle('chat-open', !!chat);
  $('#chat').classList.toggle('hidden', !chat);
  $('#no-chat').classList.toggle('hidden', !!chat);
  if (!chat) return;
  paintHeader(chat);
  paintNotice(chat);
  paintMessages(chat);
  paintTyping();
  const locked = !state.key;
  input.disabled = locked;
  $('#btn-send').disabled = locked;
  $('#btn-emoji').disabled = locked;
  input.placeholder = locked ? t('chat.lockedPlaceholder') : t('chat.placeholder');
}

function paintHeader(chat) {
  const title = chatTitle(chat);
  const partner = chat.kind === 'direct' ? member(partnerOf(chat)) : null;
  // A person: their picture with the status ring. A group: up to three of
  // the others' faces, overlapping, at the right.
  const others = chat.members.filter(x => x !== state.me.handle);
  $('#chat-avatar').replaceChildren(chat.kind === 'group'
    ? h('span.faces', ...others.slice(0, 3).map(x => avatar(nameOf(x), x, { size: 'tiny' })))
    : avatar(title, partner?.handle || chat.id));
  $('#chat-title').classList.toggle('group', chat.kind === 'group');
  $('#chat-name').textContent = title;
  let sub;
  if (chat.kind === 'direct') sub = statusText(partner);
  else {
    const on = chat.members.filter(x => x !== state.me.handle && member(x)?.online).length;
    sub = t('chat.members', { count: chat.members.length }) + (on ? ' · ' + t('chat.onlineCount', { count: on }) : '');
  }
  $('#chat-sub').textContent = sub;
}

/** Someone in the chat has no key yet: what is written now stays closed to them. */
function paintNotice(chat) {
  const missing = withoutKey(chat);
  const el = $('#chat-notice');
  el.textContent = missing.length ? t('chat.noKey', { names: missing.map(x => nameOf(x)).join(', '), count: missing.length }) : '';
  el.classList.toggle('hidden', !missing.length);
}

function paintMessages(chat) {
  const log = state.logs.get(chat.id) || { entries: [], loaded: false };
  const before = { height: box.scrollHeight, top: box.scrollTop };
  const keepPlace = log.prepended;
  log.prepended = false;
  const frag = document.createDocumentFragment();
  if (log.more) frag.append(h('div.more', t('chat.loadingOlder')));
  else if (log.loaded) frag.append(h('div.chat-start', h('span.lock', '🔒'), t('chat.e2e')));

  const pending = [...state.pending.entries()].filter(([, p]) => p.chat === chat.id)
    .map(([ref, p]) => ({ ref, pending: true, failed: p.failed, at: p.at, from: state.me.handle, text: p.text }));
  const items = [...log.entries, ...pending];
  const me = state.me.handle;
  // The newest own message that has gone out: it carries the "seen".
  const lastMine = [...log.entries].reverse().find(e => e.from === me && !e.sys && !e.deleted);

  let prev = null;
  let lastAt = null;
  for (let i = 0; i < items.length; i++) {
    const e = items[i];
    const next = items[i + 1];
    if (lastAt == null || !sameDay(lastAt, e.at)) frag.append(h('div.day', h('span', dayLabel(e.at))));
    lastAt = e.at;
    if (e.sys) {
      frag.append(h('div.sys', systemText(e)));
      prev = null;
      continue;
    }
    const joins = (a, b) => a && b && !a.sys && !b.sys && a.from === b.from && b.at - a.at < RUN_MS && sameDay(a.at, b.at);
    const first = !joins(prev, e);
    const last = !joins(e, next);
    frag.append(message(chat, e, { first, last, seen: e === lastMine ? seenBy(chat, e) : null }));
    prev = e;
  }
  box.replaceChildren(frag);
  if (keepPlace) box.scrollTop = box.scrollHeight - before.height + before.top;
  else if (stickToBottom) box.scrollTop = box.scrollHeight;
  if (log.loaded) markRead();
}

/** "Gesehen" under my newest message: in a direct chat yes or no, in a group how many. */
function seenBy(chat, e) {
  const others = chat.members.filter(x => x !== state.me.handle);
  const n = others.filter(x => (chat.read?.[x] || 0) >= e.seq).length;
  if (!n) return null;
  if (chat.kind === 'direct') return t('chat.seen');
  return n === others.length ? t('chat.seenAll') : t('chat.seenBy', { count: n });
}

function message(chat, e, { first, last, seen }) {
  const mine = e.from === state.me.handle;
  const cls = ['msg', mine ? 'mine' : 'theirs', first && 'first', last && 'last', e.pending && 'pending', e.failed && 'failed',
    selected != null && selected === e.seq && 'selected'].filter(Boolean).join('.');
  let body;
  let big = false;
  if (e.deleted) body = h('em.note', t('chat.deleted'));
  else {
    const text = e.pending ? e.text : cachedText(chat.id, e.seq);
    if (text === undefined) body = h('em.note', state.key ? '…' : t('chat.locked'));
    else if (text === null) body = h('em.note', t('chat.unreadable'));
    else { body = h('span.text', linkify(text)); big = emojiOnly(text); }
  }
  const status = e.pending ? (e.failed ? t('chat.failedRetry') : t('chat.sending')) : '';
  const el = h('div.' + cls, { dataset: e.pending ? { ref: e.ref } : { seq: e.seq } },
    chat.kind === 'group' && !mine && first ? senderName(e.from) : null,
    h('div.bubble' + (big ? '.big' : ''), body,
      h('span.meta', clock(e.at), status ? h('span.status', ' · ' + status) : null)),
    seen && last ? h('div.seen', seen) : null);
  if (selected === e.seq && !e.pending) el.append(actions(chat, e, mine));
  return el;
}

function senderName(handle) {
  const el = h('div.sender', nameOf(handle));
  el.style.setProperty('--hue', hueOf(handle));
  return el;
}

function actions(chat, e, mine) {
  const text = cachedText(chat.id, e.seq);
  return h('div.msg-actions',
    typeof text === 'string' ? h('button.btn.btn-sm.btn-outline-secondary', { type: 'button', dataset: { act: 'copy' } }, t('chat.copy')) : null,
    mine && !e.deleted ? h('button.btn.btn-sm.btn-outline-danger', { type: 'button', dataset: { act: 'delete' } }, t('chat.delete')) : null);
}

async function onMessageClick(e) {
  if (e.target.closest('a')) return;
  const el = e.target.closest('.msg');
  if (!el) return;
  if (el.classList.contains('failed')) return retry(el.dataset.ref);
  if (el.classList.contains('pending')) return;
  const seq = Number(el.dataset.seq);
  const act = e.target.closest('[data-act]')?.dataset.act;
  const chat = state.chats.get(state.open);
  if (act === 'copy') { copyText(cachedText(chat.id, seq) || ''); selected = null; render(); return; }
  if (act === 'delete') {
    if (await confirmBox(t('chat.deleteConfirm'), t('chat.delete'), true)) net.send({ t: 'del', chat: chat.id, seq });
    selected = null;
    render();
    return;
  }
  // Selecting text should not toggle the actions.
  if (String(getSelection?.() || '').length) return;
  selected = selected === seq ? null : seq;
  const keep = box.scrollTop;
  render();
  box.scrollTop = keep;
}

/** A message that did not go out: once more, as a new one. */
function retry(ref) {
  const p = state.pending.get(ref);
  if (!p || !state.key) return;
  state.pending.delete(ref);
  sendText(p.chat, p.text);
}

function paintTyping() {
  const el = $('#typing');
  const chat = state.chats.get(state.open);
  const now = Date.now();
  let changed = false;
  for (const [, who] of state.typing) {
    for (const [handle, until] of who) if (until < now) { who.delete(handle); changed = true; }
  }
  if (changed) emit('typing');
  const who = chat ? [...(state.typing.get(chat.id)?.keys() || [])] : [];
  el.textContent = !who.length ? ''
    : who.length === 1 ? t('chat.typingOne', { name: nameOf(who[0]) })
      : who.length === 2 ? t('chat.typingTwo', { a: nameOf(who[0]), b: nameOf(who[1]) })
        : t('chat.typingMany');
}
