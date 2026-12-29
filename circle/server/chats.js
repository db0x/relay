// Chats: who talks with whom, and what they said - as ciphertext.
//
// Two kinds: a direct chat between two accounts (there is only ever one per
// pair), and a group with a name. Everyone on an instance belongs to the
// circle and may start a chat with anyone else; there are no requests.
//
// chats.json (next to users.json) holds the chats: members, name, how far
// each member has received (got) and read. The messages of a chat live in messages/<id>.jsonl,
// one line per message, only ever appended to - a crash costs at most the
// line being written, never the history. Deleting a message appends a line
// that says so; the file is rewritten without it on the next sweep.
//
// Messages are end-to-end encrypted (client/js/e2e.js). What is stored here
// is an envelope: ciphertext, the sender's public key and the message key
// wrapped once for every member. Here no more than its shape is checked.
//
// A message may carry a file (env.f, its id). The file itself - ciphertext
// too - lies with Relay, one copy in the directory of everyone who can open
// it (server/files.js). It lives as long as its message: whatever removes the
// message puts the file on the list of those to be removed (`gone`), which is
// kept in chats.json until Relay has confirmed.
//
// Members react to messages, one emoji each. A reaction is an envelope too and
// hangs on its message (entry.re, by account); on disk it is a line of its own
// ({re: seq, by, env}, without env: taken back) until the next sweep folds it
// into the message. A reaction moves neither the chat nor its read markers.
//
// Inside the server accounts are named by their key (the sign-in name); the
// hub (server/hub.js) turns them into handles before anything leaves.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir, normalizeName, publicKey, PUB_RE, KEY_VERSION } from './userstore.js';

export const TEXT_MAX = 4000;
// Ciphertext of TEXT_MAX characters of the widest UTF-8, as base64, with room.
const CIPHER_MAX = 22_000;
// The same for a reaction (one emoji) and for the sealed number of a quoted message.
const SMALL_MAX = 200;
// ML-KEM-768 ciphertext, one per member: 1088 bytes, base64.
const KEMCT_RE = /^[A-Za-z0-9+/]{1451}=$/;
export const GROUP_MAX = 32;
export const NAME_MAX = 48;
export const PAGE = 60;
// How long the server keeps messages. The server is a mailbox with a memory,
// not an archive: the less ciphertext lies around, the less a key stolen
// later can open. 0 keeps them for good.
export const KEEP_DAYS = Math.max(0, Number(process.env.CIRCLE_KEEP_DAYS ?? 365) || 0);
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const ID_RE = /^[a-f0-9]{16}$/;
const FILE_RE = /^[a-f0-9]{32}$/;

const chatsFile = () => path.join(dataDir(), 'chats.json');
const messageDir = () => path.join(dataDir(), 'messages');
const messageFile = (id) => path.join(messageDir(), `${id}.jsonl`);

let db = null;          // { version, chats: { id: chat }, gone: [{ id, user? }] }
let dbFile = null;
/** id -> array of entries, oldest first. Loaded on first use. */
const logs = new Map();
let saveTimer = null;

function data() {
  // Tests point CIRCLE_USERS_FILE elsewhere - then the chats follow.
  if (db && dbFile === chatsFile()) return db;
  flush();
  dbFile = chatsFile();
  logs.clear();
  try {
    const raw = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    db = { version: 1, chats: raw?.chats && typeof raw.chats === 'object' ? raw.chats : {}, gone: Array.isArray(raw?.gone) ? raw.gone : [] };
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`chats.json is unreadable (${dbFile}): ${e.message}`);
    db = { version: 1, chats: {}, gone: [] };
  }
  return db;
}

/** Writes next to it first and then renames - an abort leaves the old file in place. */
function writeNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!db) return;
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const tmp = `${dbFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, dbFile);
}

/**
 * Read markers change with every glance at a chat: they are written a moment
 * later in one go. Sequence numbers do not depend on it - they come back
 * from the message files (see log()).
 */
function save() {
  if (!saveTimer) saveTimer = setTimeout(writeNow, 300);
}

/** Write what is pending - on shutdown and in tests. */
export function flush() {
  if (saveTimer) writeNow();
}

// --------------------------------------------------------------------- Logs

/** The entries of a chat, oldest first; deleted ones stay as a stub. */
function log(id) {
  if (logs.has(id)) return logs.get(id);
  const list = [];
  let raw = '';
  try { raw = fs.readFileSync(messageFile(id), 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const bySeq = new Map();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }        // a torn last line
    if (e.del != null) {
      const gone = bySeq.get(e.del);
      if (gone) { delete gone.env; delete gone.re; gone.deleted = true; }
      continue;
    }
    if (Number.isInteger(e.re)) {
      const to = bySeq.get(e.re);
      if (to && !to.deleted) setReaction(to, e.by, e.env);
      continue;
    }
    if (!Number.isInteger(e.seq)) continue;
    bySeq.set(e.seq, e);
    list.push(e);
  }
  list.sort((a, b) => a.seq - b.seq);
  logs.set(id, list);
  // The file knows best how far a chat has come.
  const chat = data().chats[id];
  if (chat && list.length) chat.seq = Math.max(chat.seq || 0, list.at(-1).seq);
  return list;
}

/** One reaction per account; the newest last. */
function setReaction(entry, by, env) {
  const { [by]: _old, ...re } = entry.re || {};
  if (env) re[by] = env;
  if (Object.keys(re).length) entry.re = re; else delete entry.re;
}

function append(id, entry) {
  fs.mkdirSync(messageDir(), { recursive: true, mode: 0o700 });
  fs.appendFileSync(messageFile(id), JSON.stringify(entry) + '\n', { mode: 0o600 });
}

/** Rewrites a chat's file from memory: without deletion markers and expired lines. */
function compact(id) {
  const list = log(id);
  const file = messageFile(id);
  if (!list.length) { try { fs.unlinkSync(file); } catch { /* none */ } return; }
  fs.mkdirSync(messageDir(), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, list.map(e => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function addEntry(chat, entry) {
  const list = log(chat.id);
  chat.seq = (chat.seq || 0) + 1;
  const full = { seq: chat.seq, at: Date.now(), ...entry };
  append(chat.id, full);
  list.push(full);
  chat.last = full.at;
  save();
  return full;
}

/** A line from the system itself ("added", "renamed") - plain, as keys and names. */
function system(chat, by, sys) {
  return addEntry(chat, { from: by, sys });
}

// -------------------------------------------------------------------- Files

/** The files of these entries go - for everyone, or only the copy of `user`. */
function filesGo(entries, user) {
  const ids = entries.map(e => e.env?.f).filter(Boolean);
  if (!ids.length) return;
  data().gone.push(...ids.map(id => (user ? { id, user } : { id })));
  save();
}

/** A file that was delivered, but whose message did not make it. */
export function dropFile(id) { data().gone.push({ id }); save(); }

/** What Relay still has to remove - and that it has done so (the first `n`). */
export function goneFiles() { return data().gone; }
export function goneDone(n) { data().gone.splice(0, n); save(); }

/** Does any message carry this file? */
export function fileInUse(id) {
  return Object.keys(data().chats).some(c => log(c).some(e => e.env?.f === id));
}

/** Messages with a file that `me` can open, over all chats: [{ chat, entry }]. */
export function filesOf(me) {
  const mine = publicKey(me);
  if (!mine) return [];
  return chatsOf(me).flatMap(chat => log(chat.id).filter(e => e.env?.f && e.env.k[mine]).map(entry => ({ chat, entry })));
}

// -------------------------------------------------------------------- Chats

const fail = (key) => { throw new Error(key); };

export function getChat(id) {
  return ID_RE.test(String(id)) ? data().chats[id] || null : null;
}

/** Chats `me` belongs to, the most recent first. */
export function chatsOf(me) {
  return Object.values(data().chats)
    .filter(c => c.members.includes(me))
    .sort((a, b) => (b.last || b.created) - (a.last || a.created));
}

/** The chat if `me` is in it, else an error. */
export function memberChat(me, id) {
  const chat = getChat(id);
  if (!chat || !chat.members.includes(me)) fail('chat.err.unknown');
  return chat;
}

export function cleanName(name) {
  return String(name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

/**
 * Starts a chat. One other account and no name: the direct chat with them -
 * the existing one if there is one. Otherwise a group. `exists` says whether
 * an account is real; the hub hands it in.
 */
export function createChat(me, others, name, exists) {
  const people = [...new Set(others.map(normalizeName))].filter(k => k !== me);
  if (!people.length) fail('chat.err.nobody');
  if (people.some(k => !exists(k))) fail('chat.err.unknownMember');
  const title = cleanName(name);
  if (people.length === 1 && !title) {
    const them = people[0];
    const found = Object.values(data().chats).find(c => c.kind === 'direct' && c.members.includes(me) && c.members.includes(them));
    if (found) return { chat: found, created: false };
    return { chat: newChat('direct', [me, them], '', me), created: true };
  }
  if (people.length + 1 > GROUP_MAX) fail('chat.err.tooMany');
  const chat = newChat('group', [me, ...people], title, me);
  system(chat, me, { t: 'created', name: title });
  return { chat, created: true };
}

function newChat(kind, members, name, by) {
  const d = data();
  let id;
  do id = crypto.randomBytes(8).toString('hex'); while (d.chats[id]);
  const now = Date.now();
  const chat = { id, kind, name, members, by, created: now, last: now, seq: 0, read: {}, got: {} };
  d.chats[id] = chat;
  save();
  return chat;
}

export function rename(me, id, name) {
  const chat = memberChat(me, id);
  if (chat.kind !== 'group') fail('chat.err.notGroup');
  const title = cleanName(name);
  if (title === chat.name) return null;
  chat.name = title;
  return system(chat, me, { t: 'renamed', name: title });
}

export function addMembers(me, id, others, exists) {
  const chat = memberChat(me, id);
  if (chat.kind !== 'group') fail('chat.err.notGroup');
  const fresh = [...new Set(others.map(normalizeName))].filter(k => !chat.members.includes(k));
  if (!fresh.length) return null;
  if (fresh.some(k => !exists(k))) fail('chat.err.unknownMember');
  if (chat.members.length + fresh.length > GROUP_MAX) fail('chat.err.tooMany');
  chat.members.push(...fresh);
  // Newcomers have read nothing - but what was said before they came was not
  // encrypted for them, so it does not count as unread either.
  for (const k of fresh) { chat.read[k] = chat.seq; (chat.got ||= {})[k] = chat.seq; }
  return system(chat, me, { t: 'added', who: fresh });
}

/**
 * `me` leaves a group. The last one to go takes the chat along. Direct chats
 * cannot be left - only deleted together with an account.
 */
export function leave(me, id) {
  const chat = memberChat(me, id);
  if (chat.kind !== 'group') fail('chat.err.notGroup');
  filesGo(log(id), me);
  chat.members = chat.members.filter(k => k !== me);
  delete chat.read[me];
  if (chat.got) delete chat.got[me];
  if (!chat.members.length) { drop(id); return null; }
  return system(chat, me, { t: 'left' });
}

function drop(id) {
  filesGo(log(id));
  delete data().chats[id];
  logs.delete(id);
  try { fs.unlinkSync(messageFile(id)); } catch { /* none */ }
  save();
}

// ----------------------------------------------------------------- Messages

/**
 * Checks an envelope's shape and returns a clean copy: made with the
 * sender's key, the message key wrapped for the sender and for nobody
 * outside the chat. Reading it is impossible here. `small`: a reaction -
 * one emoji, no file, no quote.
 */
function checkEnvelope(me, chat, env, small = false) {
  const bad = () => fail('chat.err.badMessage');
  const b64 = (v, max) => typeof v === 'string' && v.length <= max && B64_RE.test(v);
  if (!env || typeof env !== 'object' || env.v !== KEY_VERSION) bad();
  const mine = publicKey(me);
  if (!mine || env.a !== mine) bad();
  if (!b64(env.iv, 24) || !b64(env.ct, small ? SMALL_MAX : CIPHER_MAX)) bad();
  if (small && (env.f !== undefined || env.q !== undefined)) bad();
  if (env.q !== undefined && !(env.q && b64(env.q.iv, 24) && b64(env.q.ct, SMALL_MAX))) bad();
  if (env.f !== undefined && !(typeof env.f === 'string' && FILE_RE.test(env.f))) bad();
  if (!env.k || typeof env.k !== 'object' || Array.isArray(env.k)) bad();
  const allowed = new Set(chat.members.map(publicKey).filter(Boolean));
  const k = {};
  for (const [pub, w] of Object.entries(env.k)) {
    if (!PUB_RE.test(pub) || !allowed.has(pub)) bad();
    if (!w || !KEMCT_RE.test(w.c) || !b64(w.iv, 24) || !b64(w.k, 80)) bad();
    k[pub] = { c: w.c, iv: w.iv, k: w.k };
  }
  if (!k[mine]) bad();
  return { v: KEY_VERSION, a: env.a, iv: env.iv, ct: env.ct, k, ...(env.f ? { f: env.f } : {}), ...(env.q ? { q: { iv: env.q.iv, ct: env.q.ct } } : {}) };
}

/** Checks a message before it is added and says which members can open it. */
export function readers(me, id, env) {
  const chat = memberChat(me, id);
  const { k } = checkEnvelope(me, chat, env);
  return chat.members.filter(m => k[publicKey(m)]);
}

/** A message into a chat. Whoever writes has read everything up to there. */
export function addMessage(me, id, env) {
  const chat = memberChat(me, id);
  log(id);
  const entry = addEntry(chat, { from: me, env: checkEnvelope(me, chat, env) });
  chat.read[me] = entry.seq;
  return { chat, entry };
}

/** Takes back one of `me`'s own messages - for everyone. */
export function deleteMessage(me, id, seq) {
  const chat = memberChat(me, id);
  const entry = log(id).find(e => e.seq === seq);
  if (!entry || entry.from !== me || entry.sys) fail('chat.err.notYours');
  if (entry.deleted) return { chat, entry };
  append(id, { del: seq, at: Date.now() });
  filesGo([entry]);
  delete entry.env;
  delete entry.re;
  entry.deleted = true;
  return { chat, entry };
}

/** `me` reacts to a message - instead of any earlier reaction; without `env` that one is taken back. */
export function react(me, id, seq, env) {
  const chat = memberChat(me, id);
  const entry = log(id).find(e => e.seq === seq);
  if (!entry?.env) fail('chat.err.badMessage');
  const clean = env ? checkEnvelope(me, chat, env, true) : null;
  if (!clean && !entry.re?.[me]) return { chat, entry, env: null };
  append(id, { re: seq, by: me, at: Date.now(), ...(clean ? { env: clean } : {}) });
  setReaction(entry, me, clean);
  return { chat, entry, env: clean };
}

/** Single entries by number - for quoted messages further up than what a client has loaded. */
export function entriesBySeq(me, id, seqs) {
  memberChat(me, id);
  const want = new Set((Array.isArray(seqs) ? seqs : []).slice(0, PAGE).map(Number));
  return log(id).filter(e => want.has(e.seq));
}

/** Up to PAGE entries before `before` (default: the newest), oldest first, and whether there are more. */
export function history(me, id, before = Infinity) {
  memberChat(me, id);
  const list = log(id);
  let end = list.length;
  while (end > 0 && list[end - 1].seq >= before) end--;
  const start = Math.max(0, end - PAGE);
  return { entries: list.slice(start, end), more: start > 0 };
}

/** What others wrote and `me` has not read, over all chats: [{chat, entry}], at most a page per chat, oldest first. */
export function unreadEntries(me) {
  return chatsOf(me).flatMap(chat => log(chat.id)
    .filter(e => e.seq > (chat.read[me] || 0) && e.env && !e.deleted && e.from !== me)
    .slice(-PAGE).map(entry => ({ chat: chat.id, entry })));
}

/** Whether message `seq` is still waiting to be read by `me` - for notes that go out later. */
export function isOpen(me, id, seq) {
  const chat = getChat(id);
  return !!chat?.members.includes(me) && seq > (chat.read[me] || 0)
    && !log(id).find(e => e.seq === seq)?.deleted;
}

/** The newest entry that is not a deleted stub - for the chat list. */
export function lastEntry(id) {
  const list = log(id);
  for (let i = list.length - 1; i >= 0; i--) if (!list[i].deleted) return list[i];
  return null;
}

/** Everything up to `seq` counts as read by `me`. True if that moved anything. */
export function markRead(me, id, seq) {
  const chat = memberChat(me, id);
  log(id);
  const upTo = Math.min(Number(seq) || 0, chat.seq || 0);
  if (upTo <= (chat.read[me] || 0)) return false;
  chat.read[me] = upTo;
  save();
  return true;
}

/**
 * Everything up to `seq` has reached a device of `me` - the second tick.
 * True if that moved anything. Reading counts as receiving: see gotOf().
 */
export function markGot(me, id, seq) {
  const chat = memberChat(me, id);
  log(id);
  const upTo = Math.min(Number(seq) || 0, chat.seq || 0);
  if (upTo <= gotOf(chat, me)) return false;
  (chat.got ||= {})[me] = upTo;
  save();
  return true;
}

/** How far `key` has received a chat; what was read was received too. */
export function gotOf(chat, key) {
  return Math.max(chat.got?.[key] || 0, chat.read[key] || 0);
}

/** Messages from others that `me` has not seen yet. */
export function unread(me, chat) {
  const since = chat.read[me] || 0;
  if ((chat.seq || 0) <= since) return 0;
  let n = 0;
  const list = log(chat.id);
  for (let i = list.length - 1; i >= 0 && list[i].seq > since; i--) {
    const e = list[i];
    if (e.from !== me && !e.deleted && !e.sys) n++;
  }
  return n;
}

// ------------------------------------------------------------------ Upkeep

/** Drops messages older than KEEP_DAYS and rewrites files with deletions. Returns how many went. */
export function expire(now = Date.now()) {
  let gone = 0;
  for (const id of Object.keys(data().chats)) {
    const list = log(id);
    const cut = KEEP_DAYS ? now - KEEP_DAYS * 86400 * 1000 : -Infinity;
    const keep = list.filter(e => e.at > cut);
    const removed = list.length - keep.length;
    let dirty = removed > 0;
    if (!dirty) {
      // Deletion markers, stubs and reactions on lines of their own: those go too.
      try { dirty = /"(?:del|re)":\d/.test(fs.readFileSync(messageFile(id), 'utf8')); } catch { /* none */ }
    }
    if (!dirty) continue;
    gone += removed;
    if (removed) filesGo(list.filter(e => e.at <= cut));
    logs.set(id, keep);
    compact(id);
  }
  return gone;
}

/** Everything of one account goes - when it is deleted. */
export function forgetAccount(name) {
  const me = normalizeName(name);
  for (const chat of chatsOf(me)) {
    if (chat.kind === 'direct') { drop(chat.id); continue; }
    filesGo(log(chat.id), me);
    chat.members = chat.members.filter(k => k !== me);
    delete chat.read[me];
    if (chat.got) delete chat.got[me];
    if (!chat.members.length) { drop(chat.id); continue; }
    const reacted = log(chat.id).filter(e => e.re?.[me]);
    for (const e of reacted) setReaction(e, me, null);
    if (reacted.length) compact(chat.id);
    system(chat, me, { t: 'gone' });
  }
  save();
}

/**
 * Drops what belongs to accounts that no longer exist - deleted on the
 * command line while nobody was looking. Returns the names it forgot.
 */
export function purge(existing) {
  const keep = new Set(existing);
  const missing = new Set();
  for (const chat of Object.values(data().chats)) for (const k of chat.members) if (!keep.has(k)) missing.add(k);
  for (const k of missing) forgetAccount(k);
  return [...missing];
}
