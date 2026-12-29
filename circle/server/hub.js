// Where the connections come in: the greeting for a new one, every message
// to its handler, the end of a connection - and the timer that keeps the
// connections in step with the account file.
//
// Nothing that leaves here carries a sign-in name: members are named by
// their handle (userstore.js), chats by a random id.
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as chats from './chats.js';
import { getUser, keyByHandle, listUsers, displayName, publicKey, kemKey, setDnd, setAway, load, tidy, onNewKey } from './userstore.js';
import { avatarUrl } from './avatars.js';
import { directoryReady, onDirectory } from './directory.js';
import * as push from './push.js';
import * as fcm from './fcm.js';
import * as files from './files.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** connId -> {ws, key, idle, ...} - idle: the page is in the background or untouched for a while; the rest: see LIFE */
const conns = new Map();
/** Account key -> when its last connection closed. Memory only. */
const lastSeen = new Map();

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function toAccount(key, msg) {
  for (const c of conns.values()) if (c.key === key) send(c.ws, msg);
}

// Message throttle per connection (token bucket). Generous for people -
// typing sends a sign of life every few seconds - but a script flooding the
// server is cut off.
export const RATE = { burst: 40, perSecond: 15, dropsBeforeClose: 200 };
function allowMessage(c) {
  const now = Date.now();
  c.tokens = Math.min(RATE.burst, (c.tokens ?? RATE.burst) + (now - (c.refilled ?? now)) / 1000 * RATE.perSecond);
  c.refilled = now;
  if (c.tokens >= 1) { c.tokens--; return true; }
  c.dropped = (c.dropped || 0) + 1;
  return false;
}

// Is anybody still there? A phone that loses its network says nothing, and the
// connection looks open for up to an hour (nginx). So every connection is
// asked (WebSocket ping, answered by browser and app on their own): now and
// then, and at once when it got a message no note went out for. Without an
// answer it is closed, and the notes for what it cannot have received go out.
export const LIFE = { every: 25_000, answer: 15_000 };
function ask(c) {
  if (c.asked || c.ws.readyState !== 1) return;
  c.asked = Date.now();
  c.covers = c.held.length;     // an answer proves what was sent before the question
  c.ws.ping();
}
function answered(c) {
  if (!c.asked) return;
  c.asked = 0;
  c.alive = Date.now();
  c.held.splice(0, c.covers);
  if (c.held.length) ask(c);
}
function checkLife() {
  const now = Date.now();
  for (const c of conns.values()) {
    if (c.asked && now - c.asked > LIFE.answer) c.ws.terminate();
    else if (!c.asked && now - c.alive > LIFE.every) ask(c);
  }
}
/**
 * Notes for what a closed connection never confirmed - unless read by now or
 * another one is at it. A phone gets its own back even then: that someone is
 * at the computer says nothing about the phone in their pocket.
 */
function sendHeld(c) {
  const elsewhere = atIt(c.key);
  if (!c.held.length || (elsewhere && !c.fcm)) return;
  const user = getUser(c.key);
  if (!user || user.locked || user.dnd) return;
  for (const note of c.held) {
    if (!chats.isOpen(c.key, note.c, note.s)) continue;
    if (elsewhere) push.notifyApp(c.key, note, { only: c.fcm }); else push.notify(c.key, note);
  }
}

// Somebody is at circle or anywhere else in Relay on one device - then the
// phone need not ring for what is read there anyway. But "Relay is open on
// the computer" does not mean "saw the message": what is still unread after
// this moment goes to the phones as well. Only a phone that has the app in
// front itself is left out (it got the message over its connection).
export const ELSEWHERE = { wait: 5000 };
function notifyPhonesLater(key, note) {
  setTimeout(() => {
    const user = getUser(key);
    if (!user || user.locked || user.dnd || !chats.isOpen(key, note.c, note.s)) return;
    const inFront = new Set([...conns.values()].filter(c => c.key === key && !c.idle && c.fcm).map(c => c.fcm));
    push.notifyApp(key, note, { skip: inFront });
  }, ELSEWHERE.wait).unref();
}

// ------------------------------------------------------------------- Views

const handleOf = (key) => getUser(key)?.handle || null;
const online = (key) => [...conns.values()].some(c => c.key === key);
/** At least one connection that is in front and in use. */
const atIt = (key) => [...conns.values()].some(c => c.key === key && !c.idle);

/**
 * How someone is: offline; online and doing something (active); online but
 * not at it (idle - every device of theirs says so, or they chose "away"
 * themselves); or "do not disturb", which they chose themselves.
 */
function statusOf(key, user) {
  const mine = [...conns.values()].filter(c => c.key === key);
  if (!mine.length) return 'offline';
  if (user?.dnd) return 'dnd';
  if (user?.away) return 'idle';
  return mine.some(c => !c.idle) ? 'active' : 'idle';
}

/**
 * A note by Web Push for every other member who is not at circle right now -
 * no connection, or all of theirs in the background - and has not chosen
 * "do not disturb". Who is looking at circle gets the message the usual way;
 * their note is held until the connection proves to be alive (see LIFE), and
 * their phones follow if it stays unread (see ELSEWHERE).
 */
function notifyAway(chat, entry, from) {
  const sender = getUser(from);
  for (const key of chat.members) {
    if (key === from) continue;
    const user = getUser(key);
    if (!user || user.dnd) continue;
    const note = {
      c: chat.id, s: entry.seq, h: user.handle,
      f: displayName(from, sender), fh: sender?.handle || '',
      // A group without a name is called after the others in it, as in the app.
      g: chat.kind === 'group'
        ? (chat.name || chat.members.filter(k => k !== key).map(k => displayName(k, getUser(k))).join(', '))
        : null
    };
    // Who said "away" gets the note even with a page in front somewhere.
    if (user.away || !atIt(key)) { push.notify(key, note); continue; }
    for (const c of conns.values()) if (c.key === key && !c.idle) { c.held.push(note); ask(c); }
    notifyPhonesLater(key, note);
  }
}

/** Everyone in the circle, as every member sees them - without the hidden ones (Relay's admins). */
function membersView() {
  const users = load().users;
  return Object.keys(users).filter(key => !users[key].hidden).map(key => ({
    handle: users[key].handle,
    name: displayName(key, users[key]),
    key: publicKey(key),
    kem: kemKey(key),
    avatar: avatarUrl(key),
    online: online(key),
    status: statusOf(key, users[key]),
    seen: lastSeen.get(key) || null
  })).sort((a, b) => a.name.localeCompare(b.name));
}

/** An envelope with only one reader's copy of the key - the others' are of no use to them. */
const envFor = (env, pub) => ({ ...env, k: env.k[pub] ? { [pub]: env.k[pub] } : {} });

/** An entry as it goes out; with `me` (an account) including the reactions, for that reader. */
function entryView(e, me = null) {
  if (!e) return null;
  const out = { seq: e.seq, at: e.at, from: handleOf(e.from) };
  if (e.deleted) out.deleted = true;
  else if (e.sys) out.sys = { t: e.sys.t, ...(e.sys.name != null ? { name: e.sys.name } : {}), ...(e.sys.who ? { who: e.sys.who.map(handleOf).filter(Boolean) } : {}) };
  else {
    out.env = e.env;
    if (me && e.re) {
      const pub = publicKey(me);
      out.re = Object.fromEntries(Object.entries(e.re).map(([k, env]) => [handleOf(k), envFor(env, pub)]).filter(([h]) => h));
    }
  }
  return out;
}

function chatView(chat, me) {
  const read = {};
  const got = {};
  for (const k of chat.members) {
    const h = handleOf(k);
    if (h) { read[h] = chat.read[k] || 0; got[h] = chats.gotOf(chat, k); }
  }
  return {
    id: chat.id, kind: chat.kind, name: chat.name,
    members: chat.members.map(handleOf).filter(Boolean),
    seq: chat.seq || 0, read, got,
    unread: chats.unread(me, chat),
    last: entryView(chats.lastEntry(chat.id)),
    at: chat.last || chat.created
  };
}

/** The chat as it now stands, to every connection of every member. */
function pushChat(chat) {
  for (const c of conns.values()) {
    if (chat.members.includes(c.key)) send(c.ws, { t: 'chat', chat: chatView(chat, c.key) });
  }
}

function pushEntry(chat, entry, extra = {}) {
  const msg = { t: 'msg', chat: chat.id, msg: entryView(entry) };
  for (const c of conns.values()) {
    if (!chat.members.includes(c.key)) continue;
    send(c.ws, { ...msg, ...extra(c) });
    // Reached an open connection of theirs: delivered (the second tick).
    if (c.ws.readyState === 1) chats.markGot(c.key, chat.id, entry.seq);
  }
  pushChat(chat);
}

// The member list goes out when it changes: someone comes online, makes their
// key - or an account comes, goes or is renamed in Relay.
let membersSig = '';
let accountsSig = '';
function checkMembers(force = false) {
  let users;
  try { users = load().users; } catch (e) { console.error(e.message); return; }
  const keys = Object.keys(users).sort().join(',');
  // Without a list from Relay nothing is cleaned up: an empty list would read
  // as "everybody has gone" and take every chat along.
  if (keys !== accountsSig && directoryReady()) {
    const first = !accountsSig;
    const lost = !first && accountsSig.split(',').some(k => !users[k]);
    accountsSig = keys;
    // Accounts deleted in Relay take their chats along. The others get their
    // chat list anew: a direct chat with them is gone, a group has one
    // member less.
    chats.purge(Object.keys(users));
    tidy();
    if (lost) {
      for (const c of conns.values()) send(c.ws, { t: 'chats', chats: chats.chatsOf(c.key).map(ch => chatView(ch, c.key)) });
    }
  }
  const view = membersView();
  const sig = JSON.stringify(view);
  if (!force && sig === membersSig) return;
  membersSig = sig;
  for (const c of conns.values()) send(c.ws, { t: 'members', members: view });
}

// ---------------------------------------------------------------- Handlers

// Who can be put into a chat - and who may do that. Hidden accounts neither.
const exists = (key) => { const u = getUser(key); return !!u && !u.hidden; };
const keysOf = (handles) => (Array.isArray(handles) ? handles : []).slice(0, chats.GROUP_MAX).map(keyByHandle);

const HANDLERS = new Map(Object.entries({
  open({ c, ws }, msg) {
    const h = chats.history(c.key, msg.chat);
    send(ws, { t: 'history', chat: msg.chat, messages: h.entries.map(e => entryView(e, c.key)), more: h.more });
  },
  more({ c, ws }, msg) {
    const h = chats.history(c.key, msg.chat, Number(msg.before) || Infinity);
    send(ws, { t: 'history', chat: msg.chat, messages: h.entries.map(e => entryView(e, c.key)), more: h.more, older: true });
  },
  // Quoted messages the client has not loaded. What no longer exists is missing in the answer.
  get({ c, ws }, msg) {
    send(ws, { t: 'entries', chat: msg.chat, messages: chats.entriesBySeq(c.key, msg.chat, msg.seqs).map(e => entryView(e, c.key)) });
  },
  async send({ c, ws }, msg) {
    // With a file: Relay first puts it with everyone who can open it. Only
    // then does the message exist - nobody gets one whose file is missing.
    const file = msg.env?.f;
    if (file) await files.deliver(file, c.key, chats.readers(c.key, msg.chat, msg.env));
    let added;
    try { added = chats.addMessage(c.key, msg.chat, msg.env); } catch (e) {
      if (file) { chats.dropFile(file); files.sweep(); }
      throw e;
    }
    const { chat, entry } = added;
    // The sending tab learns which of its pending messages this was.
    pushEntry(chat, entry, x => (x.ws === ws && msg.ref ? { ref: String(msg.ref).slice(0, 40) } : {}));
    notifyAway(chat, entry, c.key);
  },
  // Every message with a file, over all chats - for the folder "Chat" in
  // Relay's file view. Of the wrapped keys only the asker's own.
  files({ c, ws }) {
    const mine = publicKey(c.key);
    send(ws, { t: 'files', files: chats.filesOf(c.key).map(({ chat, entry }) => {
      const view = entryView(entry);
      return { chat: chat.id, ...view, env: envFor(view.env, mine) };
    }) });
  },
  // This device wants notes while circle is closed (Web Push) - or no longer.
  // The Android app does the same with its FCM token: {fcm} or {fcmOff}.
  push({ c }, msg) {
    if (msg.fcmOff) { push.unsubscribeFcm(c.key, String(msg.fcmOff)); c.fcm = null; }
    else if (msg.fcm) { push.subscribeFcm(c.key, msg.fcm); c.fcm = msg.fcm; }    // this connection is that phone
    else if (msg.off) push.unsubscribe(c.key, String(msg.off));
    else push.subscribe(c.key, msg.sub, { lang: String(msg.lang || ''), preview: msg.preview !== false });
  },
  read({ c }, msg) {
    if (chats.markRead(c.key, msg.chat, msg.seq)) pushChat(chats.getChat(msg.chat));
  },
  typing({ c }, msg) {
    const chat = chats.memberChat(c.key, msg.chat);
    const from = handleOf(c.key);
    for (const x of conns.values()) {
      if (x.key !== c.key && chat.members.includes(x.key)) send(x.ws, { t: 'typing', chat: chat.id, from });
    }
  },
  del({ c }, msg) {
    const { chat, entry } = chats.deleteMessage(c.key, msg.chat, Number(msg.seq));
    for (const x of conns.values()) if (chat.members.includes(x.key)) send(x.ws, { t: 'deleted', chat: chat.id, seq: entry.seq });
    pushChat(chat);
    files.sweep();
  },
  // One emoji per member and message; without env it is taken back.
  react({ c }, msg) {
    const { chat, entry, env } = chats.react(c.key, msg.chat, Number(msg.seq), msg.env);
    const out = { t: 'reaction', chat: chat.id, seq: entry.seq, from: handleOf(c.key) };
    for (const x of conns.values()) {
      if (chat.members.includes(x.key)) send(x.ws, { ...out, env: env && envFor(env, publicKey(x.key)) });
    }
  },
  newChat({ c, ws }, msg) {
    const others = keysOf(msg.members);
    if (!exists(c.key) || others.some(k => !k)) throw new Error('chat.err.unknownMember');
    const { chat, created } = chats.createChat(c.key, others, msg.name, exists);
    if (created) pushChat(chat);
    send(ws, { t: 'opened', chat: chat.id });
  },
  rename({ c }, msg) {
    const entry = chats.rename(c.key, msg.chat, msg.name);
    if (entry) pushEntry(chats.getChat(msg.chat), entry, () => ({}));
  },
  addMembers({ c }, msg) {
    const others = keysOf(msg.members);
    if (!exists(c.key) || others.some(k => !k)) throw new Error('chat.err.unknownMember');
    const entry = chats.addMembers(c.key, msg.chat, others, exists);
    if (entry) pushEntry(chats.getChat(msg.chat), entry, () => ({}));
  },
  leave({ c }, msg) {
    const id = msg.chat;
    const entry = chats.leave(c.key, id);
    toAccount(c.key, { t: 'chatGone', chat: id });
    files.sweep();
    if (entry) pushEntry(chats.getChat(id), entry, () => ({}));
  },
  // "Do not disturb" and "away". Name and picture are Relay's ("Mein Konto"
  // there). The two exclude each other: switching one on switches the other off.
  profile({ c }, msg) {
    if (msg.dnd !== undefined) {
      setDnd(c.key, msg.dnd === true);
      if (msg.dnd === true) setAway(c.key, false);
    }
    if (msg.away !== undefined) {
      setAway(c.key, msg.away === true);
      if (msg.away === true) setDnd(c.key, false);
    }
    const user = getUser(c.key);
    // To every device of the account: both hold on all of them.
    toAccount(c.key, { t: 'profile', name: displayName(c.key, user), avatar: avatarUrl(c.key), dnd: !!user?.dnd, away: !!user?.away });
    checkMembers();
  },
  // This page is in front and in use - or not. Sent by the page when it changes.
  presence({ c }, msg) {
    const idle = msg.idle === true;
    if (c.idle === idle) return;
    c.idle = idle;
    checkMembers();
  }
}));
export const MESSAGE_TYPES = [...HANDLERS.keys()];

// ---------------------------------------------------------- Connections

export function attach(wss) {
  wss.on('connection', (ws, req, session) => {
    const connId = crypto.randomUUID();
    const c = { ws, key: session.user, idle: false, alive: Date.now(), asked: 0, covers: 0, held: [], fcm: null };
    conns.set(connId, c);
    const user = getUser(c.key);
    // Coming online receives everything written meanwhile: the senders see
    // their second tick (after the greeting, which carries the new marks too).
    const received = chats.chatsOf(c.key).filter(ch => chats.markGot(c.key, ch.id, ch.seq));
    send(ws, {
      t: 'hello', version: VERSION, keepDays: chats.KEEP_DAYS, textMax: chats.TEXT_MAX, groupMax: chats.GROUP_MAX, files: true, react: true,
      me: {
        handle: user?.handle, name: displayName(c.key, user),
        key: publicKey(c.key), kem: kemKey(c.key), email: user?.email || '', avatar: avatarUrl(c.key), dnd: !!user?.dnd, away: !!user?.away
      },
      push: push.vapidPublicKey(),
      fcm: fcm.available(),
      members: membersView(),
      chats: chats.chatsOf(c.key).map(ch => chatView(ch, c.key))
    });
    for (const ch of received) pushChat(ch);
    checkMembers();

    ws.on('pong', () => answered(c));
    ws.on('message', (raw) => {
      if (!allowMessage(c)) {
        if (c.dropped > RATE.dropsBeforeClose) {
          console.warn(`Connection of ${c.key} closed: message flood`);
          ws.close(1008, 'rate limit');
          return;
        }
        // A message that was dropped must not look as if it were on its way:
        // the sender gets it back as failed and can send it again.
        try {
          const dropped = JSON.parse(raw.toString());
          if (dropped?.t === 'send' && dropped.ref) send(ws, { t: 'error', key: 'err.slowDown', ref: String(dropped.ref).slice(0, 40) });
        } catch { /* not even JSON */ }
        return;
      }
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const handler = HANDLERS.get(msg?.t);
      if (!handler) return;
      const failed = (e) => {
        // Complaints travel as keys; anything else is a real error.
        if (/^[a-z]+\.err\.[A-Za-z]+$/.test(e.message)) send(ws, { t: 'error', key: e.message, ref: msg.ref });
        else {
          console.error('handler error', msg?.t, e);
          send(ws, { t: 'error', key: 'err.server', ref: msg.ref });
        }
      };
      // Most handlers are done at once; sending a file waits for Relay.
      try { handler({ c, ws }, msg)?.catch(failed); } catch (e) { failed(e); }
    });

    ws.on('close', () => {
      conns.delete(connId);
      if (!online(c.key)) lastSeen.set(c.key, Date.now());
      sendHeld(c);
      checkMembers();
    });
  });
}

// A new list from Relay, or somebody's first key: send it on right away,
// not with the next tick.
onDirectory(() => checkMembers());
onNewKey(() => checkMembers());
// A device fetched a message from a notification: delivered there.
push.onFetched((key, id, seq) => {
  if (chats.markGot(key, id, seq)) pushChat(chats.getChat(id));
});

export function startTimers() {
  let tick = 0;
  setInterval(() => {
    tick++;
    // Accounts Relay deleted or locked lose their socket within a second.
    // (Signing out and locking close it in Relay already - this is the net.)
    for (const c of conns.values()) {
      const u = getUser(c.key);
      if (directoryReady() && (!u || u.locked)) c.ws.close(4001, 'session');
    }
    checkLife();
    if (tick % 3 === 0) checkMembers();
    // Files whose messages are gone - again, if Relay did not answer before.
    if (tick % 60 === 0) files.sweep();
    // Once an hour, old messages leave for good.
    if (tick % 3600 === 0) {
      try { chats.flush(); const n = chats.expire(); if (n) console.log(`Chats: ${n} expired message(s) deleted`); } catch (e) { console.error(e.message); }
    }
  }, 1000).unref?.();
}

/** On boot: purge chats of accounts deleted while the server was down, sweep old messages. */
export function boot() {
  checkMembers(true);
  return { accounts: listUsers().length, expired: chats.expire() };
}

export { VERSION };
