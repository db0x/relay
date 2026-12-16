// What the page knows: who I am, who is in the circle, the chats, the
// messages loaded so far and their plain text - the latter only here, in
// memory, never stored anywhere.
import { Net } from './net.js';
import { decrypt, encrypt } from './e2e.js';
import { t } from './i18n.js';

export const net = new Net();

export const state = {
  me: null,                 // {handle, name, nick, key, email}
  key: null,                // own key pair from IndexedDB, or null while locked
  members: new Map(),       // handle -> {handle, name, key, online, seen}
  chats: new Map(),         // id -> chat as the server describes it
  open: null,               // id of the chat on screen
  logs: new Map(),          // id -> {entries: [], more, loaded}
  texts: new Map(),         // `${chat}:${seq}` -> plain text, or null if it does not open
  pending: new Map(),       // ref -> {chat, text, at, failed}
  typing: new Map(),        // id -> Map(handle -> until)
  limits: { textMax: 4000, groupMax: 32, keepDays: 0 },
  version: ''
};

const listeners = new Map();
/** Tiny event bus between the parts of the page: 'chats', 'members', 'log', 'typing', 'key', 'me'. */
export function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
}
export function emit(type, arg) {
  for (const fn of listeners.get(type) || []) fn(arg);
}

// ------------------------------------------------------------------ Names

export function member(handle) {
  return state.members.get(handle) || null;
}

/** Someone's name - "you" for me, a placeholder for an account that is gone. */
export function nameOf(handle, { you = false } = {}) {
  if (you && handle === state.me?.handle) return t('word.you');
  return member(handle)?.name || (handle === state.me?.handle ? state.me.name : t('word.former'));
}

/** The other one in a direct chat. */
export function partnerOf(chat) {
  return chat.members.find(h => h !== state.me?.handle) || null;
}

/** What a chat is called: the partner's name, the group's name, or its members. */
export function chatTitle(chat) {
  if (chat.kind === 'direct') return nameOf(partnerOf(chat));
  if (chat.name) return chat.name;
  const others = chat.members.filter(h => h !== state.me?.handle).map(h => nameOf(h));
  return others.length ? others.join(', ') : t('chat.untitled');
}

export function totalUnread() {
  let n = 0;
  for (const c of state.chats.values()) n += c.unread || 0;
  return n;
}

// -------------------------------------------------------------- Messages

const textKey = (chat, seq) => `${chat}:${seq}`;

/**
 * The plain text of an entry: from the cache, else decrypted now. Null if
 * it does not open (made before my key existed, or I was not a member yet);
 * undefined while the key is locked.
 */
export async function textOf(chat, entry) {
  if (!entry?.env) return null;
  const k = textKey(chat, entry.seq);
  if (state.texts.has(k)) return state.texts.get(k);
  if (!state.key) return undefined;
  const text = await decrypt(state.key, chat, entry.env);
  state.texts.set(k, text);
  return text;
}

/** Synchronous look at the cache - for rendering. */
export function cachedText(chat, seq) {
  return state.texts.get(textKey(chat, seq));
}

/** Decrypts every entry not yet in the cache. */
export async function decryptAll(chat, entries) {
  for (const e of entries) if (e.env) await textOf(chat, e);
}

/** Encrypts for every member with a key and sends. Returns the ref of the pending message. */
export async function sendText(chatId, text) {
  const chat = state.chats.get(chatId);
  if (!chat || !state.key) return null;
  const keys = chat.members.map(member).filter(m => m?.key && m.kem).map(m => ({ pub: m.key, kem: m.kem }));
  // getRandomValues, not randomUUID: the latter exists only in secure contexts.
  const ref = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  state.pending.set(ref, { chat: chatId, text, at: Date.now() });
  emit('log', chatId);
  const env = await encrypt(state.key, chatId, text, keys);
  net.send({ t: 'send', chat: chatId, env, ref });
  return ref;
}

/** Members of a chat that cannot read what is written there now. */
export function withoutKey(chat) {
  return chat.members.filter(h => h !== state.me?.handle && !member(h)?.key);
}
