// Chats over a real server with real clients: direct and group chats,
// encrypted messages that only members open, read markers, typing,
// deleting, paging, leaving and joining - and what lies on disk.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, http, login, connect, step } from './helpers.js';
import { createKey, encrypt, decrypt, open, encryptReaction, decryptReaction } from '../client/js/e2e.js';

console.log('chat');
const srv = await startServer();
const { base } = srv;
const store = await import('../server/userstore.js');
const { flush, PAGE, expire, goneFiles } = await import('../server/chats.js');
const relayFiles = await import('../server/files.js');
const { startTimers } = await import('../server/hub.js');
startTimers();

/** An account in Relay that has its key and a socket. */
async function member(name) {
  const password = 'Tulpen-Garten-17';
  await srv.relay.add(name, password);
  const s = await login(base, name);
  const made = await createKey(password);
  const r = await http(base, '/api/auth/key', { method: 'POST', who: s.who, body: { password, e2e: made.saved } });
  assert.equal(r.status, 200);
  const ws = await connect(base, s.who);
  return { name, password, who: s.who, handle: s.handle, key: made.key, ws };
}

const pubsOf = (people) => people.map(p => ({ pub: p.key.pub, kem: p.key.kem }));
const send = async (who, chat, text, people) => {
  const env = await encrypt(who.key, chat, text, pubsOf(people));
  who.ws.send({ t: 'send', chat, env, ref: 'r-' + text.slice(0, 10) });
  return env;
};

try {
  const anna = await member('anna');
  const ben = await member('ben');
  const cleo = await member('cleo');
  // Everyone sees everyone, by handle, with their key.
  const roster = (await anna.ws.next('members', m => m.members.length === 3 && m.members.every(x => x.key))).members;
  assert.deepEqual(roster.map(m => m.handle).sort(), [anna.handle, ben.handle, cleo.handle].sort());
  assert.ok(roster.find(m => m.handle === ben.handle).online);
  step('the circle: every member sees every other, online and with their public key');

  // ---------------------------------------------------------------- Direct
  anna.ws.send({ t: 'newChat', members: [ben.handle] });
  const dm = (await anna.ws.next('opened')).chat;
  const benChat = (await ben.ws.next('chat', m => m.chat.id === dm)).chat;
  assert.equal(benChat.kind, 'direct');
  assert.deepEqual(benChat.members.sort(), [anna.handle, ben.handle].sort());
  ben.ws.send({ t: 'newChat', members: [anna.handle] });
  assert.equal((await ben.ws.next('opened')).chat, dm);
  step('direct chat: one per pair - asking again opens the same');

  // An admin in Relay: exists, but takes no part - and loses nothing by it.
  await srv.relay.set('cleo', { hidden: true });
  const without = (await anna.ws.next('members', m => m.members.length === 2)).members;
  assert.ok(!without.some(m => m.handle === cleo.handle));
  anna.ws.send({ t: 'newChat', members: [cleo.handle] });
  assert.equal((await anna.ws.next('error')).key, 'chat.err.unknownMember');
  cleo.ws.send({ t: 'newChat', members: [anna.handle] });
  assert.equal((await cleo.ws.next('error')).key, 'chat.err.unknownMember');
  assert.ok(store.getUser('cleo').e2e, 'the key stays');
  await srv.relay.set('cleo', { hidden: false });
  await anna.ws.next('members', m => m.members.length === 3);
  await srv.relay.set('ben', { hidden: true });
  await srv.relay.set('ben', { hidden: false });
  flush();
  assert.ok(fs.readFileSync(path.join(srv.dir, 'chats.json'), 'utf8').includes(dm), 'the chat stays');
  step('hidden accounts: not listed, no new chats with or by them, nothing deleted');

  await send(anna, dm, 'Hallo Ben, kommst du Sonntag?', [anna, ben]);
  const got = await ben.ws.next('msg', m => m.chat === dm);
  assert.equal(got.msg.from, anna.handle);
  assert.equal(await decrypt(ben.key, dm, got.msg.env), 'Hallo Ben, kommst du Sonntag?');
  assert.equal(await decrypt(cleo.key, dm, got.msg.env), null);
  const echo = await anna.ws.next('msg', m => m.chat === dm);
  assert.equal(echo.ref, 'r-Hallo Ben,', 'the sender learns which pending message it was');
  assert.equal(got.ref, undefined, 'the others do not');
  const unread = await ben.ws.next('chat', m => m.chat.id === dm && m.chat.unread === 1);
  assert.equal(unread.chat.last.seq, got.msg.seq);
  step('message: encrypted in the sender, opened by the recipient only, counted as unread');

  await anna.ws.next('chat', m => m.chat.id === dm && m.chat.got[ben.handle] === got.msg.seq && m.chat.read[ben.handle] < got.msg.seq);
  step('delivered: the message reached a device of the recipient - the writer sees two ticks');

  ben.ws.send({ t: 'read', chat: dm, seq: got.msg.seq });
  const seen = await anna.ws.next('chat', m => m.chat.id === dm && m.chat.read[ben.handle] === got.msg.seq);
  assert.equal(seen.chat.unread, 0);
  await ben.ws.next('chat', m => m.chat.id === dm && m.chat.unread === 0);
  step('read marker: the reader\'s count drops, the writer sees "seen"');

  // Offline: one tick only, the second comes when the recipient is back.
  ben.ws.close();
  await anna.ws.next('members', m => m.members.some(x => x.handle === ben.handle && !x.online));
  await send(anna, dm, 'Bist du da?', [anna, ben]);
  const away = await anna.ws.next('msg', m => m.chat === dm && m.ref === 'r-Bist du da');
  const onlyOne = await anna.ws.next('chat', m => m.chat.id === dm && m.chat.seq === away.msg.seq);
  assert.ok(onlyOne.chat.got[ben.handle] < away.msg.seq, 'not delivered while offline');
  ben.ws = await connect(base, ben.who);
  assert.equal(ben.ws.hello.chats.find(c => c.id === dm).got[ben.handle], away.msg.seq);
  await anna.ws.next('chat', m => m.chat.id === dm && m.chat.got[ben.handle] === away.msg.seq);
  ben.ws.send({ t: 'read', chat: dm, seq: away.msg.seq });
  await anna.ws.next('chat', m => m.chat.id === dm && m.chat.read[ben.handle] === away.msg.seq);
  step('delivered later: coming back online delivers what waited - the writer\'s second tick');

  ben.ws.send({ t: 'typing', chat: dm });
  assert.equal((await anna.ws.next('typing')).from, ben.handle);
  assert.ok(await ben.ws.none('typing'), 'nobody hears themselves type');
  step('typing: goes to the others in the chat');

  // Outsiders: nothing to open, nothing to send, nothing to delete.
  cleo.ws.send({ t: 'open', chat: dm });
  assert.equal((await cleo.ws.next('error')).key, 'chat.err.unknown');
  cleo.ws.send({ t: 'send', chat: dm, env: await encrypt(cleo.key, dm, 'psst', pubsOf([anna, ben])) });
  assert.equal((await cleo.ws.next('error')).key, 'chat.err.unknown');
  cleo.ws.send({ t: 'typing', chat: dm });
  assert.equal((await cleo.ws.next('error')).key, 'chat.err.unknown');
  assert.ok(await anna.ws.none('msg', m => m.chat === dm));
  step('outsiders cannot read, write or type into a chat');

  // Envelopes the server refuses.
  const bad = async (env, why) => {
    anna.ws.send({ t: 'send', chat: dm, env, ref: 'bad' });
    const e = await anna.ws.next('error', m => m.ref === 'bad');
    assert.equal(e.key, 'chat.err.badMessage', why);
  };
  const good = await encrypt(anna.key, dm, 'x', pubsOf([anna, ben]));
  await bad(await encrypt(anna.key, dm, 'x', pubsOf([anna, ben, cleo])), 'a key for an outsider');
  await bad({ ...good, a: ben.key.pub }, 'someone else as sender');
  await bad({ ...good, k: { [ben.key.pub]: good.k[ben.key.pub] } }, 'no copy for the sender');
  await bad({ ...good, ct: 'x'.repeat(30000) }, 'too long');
  await bad({ ...good, v: 1 }, 'old version');
  await bad({ ...good, v: 3 }, 'unknown version');
  await bad({ ...good, k: { ...good.k, [anna.key.pub]: { ...good.k[anna.key.pub], c: 'AAAA' } } }, 'ML-KEM ciphertext of the wrong size');
  await bad('hallo', 'plain text');
  step('envelopes: only the sender\'s, only for members, within bounds');

  // ----------------------------------------------------------------- Group
  anna.ws.send({ t: 'newChat', members: [ben.handle, cleo.handle], name: '  Familie\u0007 ' });
  const group = (await anna.ws.next('opened')).chat;
  const gview = (await cleo.ws.next('chat', m => m.chat.id === group)).chat;
  assert.equal(gview.kind, 'group');
  assert.equal(gview.name, 'Familie');
  assert.equal(gview.last.sys.t, 'created');
  await send(ben, group, 'Ich bringe Kuchen mit 🎂', [anna, ben, cleo]);
  for (const p of [anna, cleo]) {
    const m = await p.ws.next('msg', x => x.chat === group && x.msg.env);
    assert.equal(await decrypt(p.key, group, m.msg.env), 'Ich bringe Kuchen mit 🎂');
  }
  step('group: named (cleaned), one envelope everyone opens');

  anna.ws.send({ t: 'rename', chat: group, name: 'Familie & Co' });
  assert.equal((await cleo.ws.next('msg', m => m.chat === group && m.msg.sys?.t === 'renamed')).msg.sys.name, 'Familie & Co');
  anna.ws.send({ t: 'rename', chat: dm, name: 'nope' });
  assert.equal((await anna.ws.next('error')).key, 'chat.err.notGroup');
  step('rename: groups only, everyone is told');

  // Deleting: own messages only, the text leaves the server.
  const kuchen = (await ben.ws.next('msg', m => m.chat === group && m.msg.env)).msg;
  anna.ws.send({ t: 'del', chat: group, seq: kuchen.seq });
  assert.equal((await anna.ws.next('error')).key, 'chat.err.notYours');
  ben.ws.send({ t: 'del', chat: group, seq: kuchen.seq });
  assert.equal((await cleo.ws.next('deleted')).seq, kuchen.seq);
  cleo.ws.send({ t: 'open', chat: group });
  const hist = await cleo.ws.next('history', m => m.chat === group);
  const stub = hist.messages.find(m => m.seq === kuchen.seq);
  assert.equal(stub.deleted, true);
  assert.equal(stub.env, undefined);
  step('delete: only your own, for everyone, the ciphertext goes too');

  // Leaving and joining: newcomers do not read what came before.
  cleo.ws.send({ t: 'leave', chat: group });
  await cleo.ws.next('chatGone', m => m.chat === group);
  assert.equal((await anna.ws.next('msg', m => m.chat === group && m.msg.sys?.t === 'left')).msg.from, cleo.handle);
  const after = (await anna.ws.next('chat', m => m.chat.id === group && m.chat.members.length === 2)).chat;
  assert.ok(!after.members.includes(cleo.handle));
  cleo.ws.send({ t: 'open', chat: group });
  assert.equal((await cleo.ws.next('error')).key, 'chat.err.unknown');
  await send(anna, group, 'Ohne Cleo gesagt', [anna, ben]);
  await ben.ws.next('msg', m => m.chat === group && m.msg.env);
  cleo.ws.drain();
  anna.ws.send({ t: 'addMembers', chat: group, members: [cleo.handle] });
  const back = (await cleo.ws.next('chat', m => m.chat.id === group)).chat;
  assert.equal(back.last.sys.t, 'added');
  assert.equal(back.unread, 0, 'what came before is not unread for a newcomer');
  cleo.ws.send({ t: 'open', chat: group });
  const seenByCleo = await cleo.ws.next('history', m => m.chat === group);
  const before = seenByCleo.messages.filter(m => m.env);
  assert.ok(before.length >= 1);
  for (const m of before) assert.equal(await decrypt(cleo.key, group, m.env), null);
  step('leave and rejoin: gone means gone, and what was said meanwhile stays closed');

  // ----------------------------------------------------------------- Paging
  // In bursts the throttle lets through (40 at once, then 15 a second).
  await new Promise(ok => setTimeout(ok, 1500));
  for (let i = 0; i < PAGE + 10; i++) {
    if (i && i % 20 === 0) await new Promise(ok => setTimeout(ok, 1500));
    anna.ws.send({ t: 'send', chat: dm, env: await encrypt(anna.key, dm, `Nachricht ${i}`, pubsOf([anna, ben])) });
  }
  await ben.ws.next('chat', m => m.chat.id === dm && m.chat.unread === PAGE + 10, 8000);
  ben.ws.send({ t: 'open', chat: dm });
  const page1 = await ben.ws.next('history', m => m.chat === dm);
  assert.equal(page1.messages.length, PAGE);
  assert.equal(page1.more, true);
  assert.equal(await decrypt(ben.key, dm, page1.messages.at(-1).env), `Nachricht ${PAGE + 9}`);
  ben.ws.send({ t: 'more', chat: dm, before: page1.messages[0].seq });
  const page2 = await ben.ws.next('history', m => m.chat === dm && m.older);
  assert.equal(page2.more, false);
  assert.equal(page2.messages.at(-1).seq, page1.messages[0].seq - 1);
  assert.equal(page2.messages.length + page1.messages.length, page1.messages.at(-1).seq);
  step(`history: pages of ${PAGE}, newest last, older on request`);

  // ------------------------------------------------------------------- Disk
  flush();
  const files = fs.readdirSync(path.join(srv.dir, 'messages'));
  assert.ok(files.length >= 2);
  const raw = files.map(f => fs.readFileSync(path.join(srv.dir, 'messages', f), 'utf8')).join('\n')
    + fs.readFileSync(path.join(srv.dir, 'chats.json'), 'utf8');
  for (const plain of ['Hallo Ben', 'Kuchen', 'Ohne Cleo', 'Nachricht 3', 'anna-geheim']) assert.ok(!raw.includes(plain), plain);
  const mode = fs.statSync(path.join(srv.dir, 'messages', files[0])).mode & 0o777;
  assert.equal(mode, 0o600);
  step('on disk: ciphertext only, files readable by the server alone');

  // ---------------------------------------------- Name and picture: Relay's
  // A new display name in Relay: everyone sees it after Relay's nudge.
  await srv.relay.set('ben', { display: 'Benni' });
  assert.ok(await anna.ws.next('members', m => m.members.some(x => x.handle === ben.handle && x.name === 'Benni')));
  // Changing it from circle is not possible: the message only knows "do not disturb".
  ben.ws.send({ t: 'profile', name: 'Mallory' });
  assert.equal((await ben.ws.next('profile')).name, 'Benni', 'circle does not rename');
  step('name: comes from Relay, circle cannot change it');

  // A picture set in Relay: addressed one level up (Relay serves it), by handle, versioned.
  await srv.relay.set('ben', { avatar: 1734350000000 });
  const withPic = await anna.ws.next('members', m => m.members.some(x => x.handle === ben.handle && x.avatar));
  const pic = withPic.members.find(x => x.handle === ben.handle).avatar;
  assert.equal(pic, `../avatar/h/${ben.handle}?v=1734350000000`);
  assert.ok(!pic.includes('ben'), 'no sign-in name in the address');
  assert.equal((await http(base, '/api/avatar/' + ben.handle, { who: anna.who })).status, 404, 'circle keeps no pictures of its own');
  await srv.relay.set('ben', { avatar: null });
  assert.ok(await anna.ws.next('members', m => m.members.some(x => x.handle === ben.handle && x.avatar === null)));
  step('picture: from Relay, by handle and version');

  // -------------------------------------------------------------- Status
  const statusOf = (msg, who) => msg.members.find(x => x.handle === who.handle)?.status;
  // Waits for the list that follows an action - older ones may still be waiting in the inbox.
  const seesBen = (status) => anna.ws.next('members', m => statusOf(m, ben) === status);
  const then = (action) => { anna.ws.drain(); return action(); };
  assert.ok(await seesBen('active'));
  then(() => ben.ws.send({ t: 'presence', idle: true }));
  assert.ok(await seesBen('idle'), 'idle when the page is in the background');
  // A second device of Ben's in use: active again - the most active one counts.
  const benPhone = await then(() => connect(base, ben.who));
  assert.ok(await seesBen('active'));
  then(() => benPhone.close());
  assert.ok(await seesBen('idle'));
  then(() => ben.ws.send({ t: 'presence', idle: false }));
  assert.ok(await seesBen('active'));
  // Do not disturb: chosen, kept with the account, told to every device.
  const benTablet = await connect(base, ben.who);
  then(() => ben.ws.send({ t: 'profile', dnd: true }));
  assert.equal((await ben.ws.next('profile', m => m.dnd === true)).name, 'Benni', 'the name stays');
  assert.ok(await benTablet.next('profile', m => m.dnd === true), 'every device of the account hears it');
  assert.ok(await seesBen('dnd'));
  assert.equal(store.getUser('ben').dnd, true);
  benTablet.close();
  const again = await connect(base, ben.who);
  assert.equal(again.hello.me.dnd, true, 'still on after reconnecting');
  again.close();
  then(() => ben.ws.send({ t: 'profile', dnd: false }));
  assert.ok(await seesBen('active'));
  assert.equal(store.getUser('ben').dnd, false);
  // Gone: offline.
  const dora = await member('dora');
  await anna.ws.next('members', m => statusOf(m, dora) === 'active');
  dora.ws.close();
  assert.ok(await anna.ws.next('members', m => statusOf(m, dora) === 'offline'));
  step('status: active, idle, do not disturb (on every device, kept), offline');

  // ------------------------------------------------- Reactions and quotes
  for (const p of [anna, ben, cleo]) p.ws.drain();
  anna.ws.send({ t: 'newChat', members: [ben.handle, cleo.handle], name: 'Reaktionen' });
  const rg = (await anna.ws.next('opened')).chat;
  await send(anna, rg, 'Kinoabend?', [ben, cleo]);
  const film = (await ben.ws.next('msg', m => m.chat === rg && m.msg.env)).msg;
  await cleo.ws.next('msg', m => m.chat === rg && m.msg.env);
  const react = async (who, seq, emoji, people = [anna, ben, cleo]) =>
    who.ws.send({ t: 'react', chat: rg, seq, env: emoji && await encryptReaction(who.key, rg, seq, emoji, pubsOf(people)) });
  const seqBefore = (await ben.ws.next('chat', m => m.chat.id === rg && m.chat.seq === film.seq)).chat.seq;
  await react(ben, film.seq, '👍');
  for (const p of [anna, ben, cleo]) {
    const r = await p.ws.next('reaction');
    assert.deepEqual([r.chat, r.seq, r.from], [rg, film.seq, ben.handle]);
    assert.deepEqual(Object.keys(r.env.k), [p.key.pub], 'only one\'s own copy of the key');
    assert.equal(await decryptReaction(p.key, rg, film.seq, r.env), '👍');
  }
  await react(ben, film.seq, '🎉');
  await react(cleo, film.seq, '❤️');
  await anna.ws.next('reaction', m => m.from === cleo.handle);
  const reactionsFor = async (who) => {
    who.ws.send({ t: 'open', chat: rg });
    const e = (await who.ws.next('history', m => m.chat === rg)).messages.find(m => m.seq === film.seq);
    return Promise.all(Object.entries(e.re || {}).map(async ([h, env]) => [h, await decryptReaction(who.key, rg, film.seq, env)]));
  };
  assert.deepEqual(await reactionsFor(anna), [[ben.handle, '🎉'], [cleo.handle, '❤️']]);
  const quiet = await connect(base, anna.who);
  assert.equal(quiet.hello.chats.find(c => c.id === rg).seq, seqBefore, 'a reaction is no message');
  quiet.close();
  // From disk, before and after the sweep folds them into the message.
  const { getChat, history } = await import('../server/chats.js');
  const onDisk = path.join(srv.dir, 'messages', `${rg}.jsonl`);
  assert.equal(fs.readFileSync(onDisk, 'utf8').match(/"re":\d/g).length, 3);
  assert.ok(!/👍|🎉|❤️/u.test(fs.readFileSync(onDisk, 'utf8')));
  const reload = () => {       // chats.js reads anew when the data directory changes
    const users = process.env.CIRCLE_USERS_FILE;
    flush();
    process.env.CIRCLE_USERS_FILE = path.join(srv.dir, 'elsewhere', 'users.json');
    getChat('0'.repeat(16));
    process.env.CIRCLE_USERS_FILE = users;
    return Object.keys(history('anna', rg).entries.find(e => e.seq === film.seq).re || {});
  };
  assert.deepEqual(reload(), ['ben', 'cleo']);
  expire();
  assert.equal(fs.readFileSync(onDisk, 'utf8').match(/"re":\d/g), null);
  assert.deepEqual(reload(), ['ben', 'cleo']);
  step('reactions: one per member, the newest counts, survive restart and sweep');

  await react(ben, film.seq, null);
  assert.equal((await cleo.ws.next('reaction', m => m.from === ben.handle && !m.env)).seq, film.seq);
  assert.deepEqual(await reactionsFor(cleo), [[cleo.handle, '❤️']]);
  const refused = async (who, chatId, seq, env, key) => {
    who.ws.drain();
    who.ws.send({ t: 'react', chat: chatId, seq, env });
    assert.equal((await who.ws.next('error')).key, key);
  };
  const okEnv = await encryptReaction(cleo.key, dm, 1, '👍', pubsOf([anna]));
  await refused(cleo, dm, 1, okEnv, 'chat.err.unknown');
  await refused(ben, rg, film.seq, okEnv, 'chat.err.badMessage');
  await refused(ben, rg, 1, await encryptReaction(ben.key, rg, 1, '👍', []), 'chat.err.badMessage');       // a system line
  await refused(ben, rg, film.seq, await encryptReaction(ben.key, rg, film.seq, 'x'.repeat(300), []), 'chat.err.badMessage');
  await refused(ben, rg, film.seq, await encrypt(ben.key, rg, 'x', [], 'a'.repeat(32)), 'chat.err.badMessage');
  step('reactions: taken back; not by outsiders, not to system lines, nothing but short');

  ben.ws.send({ t: 'send', chat: rg, env: await encrypt(ben.key, rg, 'Bin dabei', pubsOf([anna, cleo]), null, film.seq) });
  const reply = (await cleo.ws.next('msg', m => m.chat === rg && m.msg.env)).msg;
  assert.deepEqual(await open(cleo.key, rg, reply.env), { text: 'Bin dabei', quote: film.seq });
  cleo.ws.send({ t: 'get', chat: rg, seqs: [film.seq, 9999] });
  const quoted = (await cleo.ws.next('entries')).messages;
  assert.deepEqual(quoted.map(m => m.seq), [film.seq]);
  assert.equal(await decrypt(cleo.key, rg, quoted[0].env), 'Kinoabend?');
  cleo.ws.send({ t: 'get', chat: dm, seqs: [1] });
  assert.equal((await cleo.ws.next('error')).key, 'chat.err.unknown');
  await refused(ben, rg, film.seq, { ...await encryptReaction(ben.key, rg, film.seq, '👍', []), q: reply.env.q }, 'chat.err.badMessage');
  // Gone with the message.
  anna.ws.send({ t: 'del', chat: rg, seq: film.seq });
  await cleo.ws.next('deleted', m => m.seq === film.seq);
  assert.deepEqual(await reactionsFor(cleo), []);
  assert.deepEqual(reload(), []);
  await refused(ben, rg, film.seq, await encryptReaction(ben.key, rg, film.seq, '👍', []), 'chat.err.badMessage');
  step('quotes: kept in the envelope, the quoted message on request; deleting takes the reactions along');

  // ----------------------------------------------------------------- Files
  const { uploads, copies, state: relayState } = srv.relay;
  const until = async (ok, what) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(ok(), what);
  };
  // A run that is already under way makes sweep() return at once - so ask again.
  const swept = async () => {
    for (let i = 0; i < 100 && goneFiles().length; i++) {
      await relayFiles.sweep();
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(goneFiles().length, 0);
  };
  let nr = 0;
  const sendFile = async (who, chat, people, { upload = true, id } = {}) => {
    id ||= String(++nr).padStart(32, '0');
    if (upload) uploads.set(id, who.name);
    who.ws.send({ t: 'send', chat, env: await encrypt(who.key, chat, 'file ' + id, pubsOf(people), id), ref: 'f-' + id });
    return id;
  };
  const arrives = (who, id) => who.ws.next('msg', m => m.msg.env?.f === id);
  for (const p of [anna, ben, cleo]) p.ws.drain();

  const f1 = await sendFile(anna, dm, [ben]);
  const got1 = (await arrives(ben, f1)).msg;
  assert.equal(await decrypt(ben.key, dm, got1.env), 'file ' + f1);
  assert.deepEqual([...copies].sort(), [`anna/${f1}`, `ben/${f1}`]);
  ben.ws.send({ t: 'files' });
  const mineOnly = (await ben.ws.next('files')).files.find(x => x.env.f === f1);
  assert.equal(mineOnly.chat, dm);
  assert.deepEqual(Object.keys(mineOnly.env.k), [ben.key.pub]);
  assert.equal(await decrypt(ben.key, dm, mineOnly.env), 'file ' + f1);
  cleo.ws.send({ t: 'files' });
  assert.ok(!(await cleo.ws.next('files')).files.some(x => x.env.f === f1));
  step('file: a copy for everyone in the chat, listed for them and nobody else');

  // Not uploaded, somebody else's upload, one that is in use: no message.
  const missing = await sendFile(anna, dm, [ben], { upload: false });
  assert.equal((await anna.ws.next('error', m => m.ref === 'f-' + missing)).key, 'chat.err.file');
  uploads.set('e'.repeat(32), 'cleo');
  await sendFile(anna, dm, [ben], { upload: false, id: 'e'.repeat(32) });
  await anna.ws.next('error', m => m.key === 'chat.err.file');
  await sendFile(cleo, group, [anna], { upload: false, id: f1 });
  await cleo.ws.next('error', m => m.key === 'chat.err.file');
  // The same while Relay does not answer: the file in use must survive that.
  relayState.down = true;
  await sendFile(cleo, group, [anna], { upload: false, id: f1 });
  await cleo.ws.next('error', m => m.key === 'chat.err.file');
  relayState.down = false;
  await swept();
  assert.ok(copies.has(`ben/${f1}`));
  assert.ok(await ben.ws.none('msg', m => m.msg.env?.f));
  step('file without upload, or with a foreign id: no message, nothing lost');

  // Deleted while Relay is away: remembered, and done later.
  relayState.down = true;
  anna.ws.send({ t: 'del', chat: dm, seq: got1.seq });
  await ben.ws.next('deleted', m => m.seq === got1.seq);
  flush();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(srv.dir, 'chats.json'), 'utf8')).gone.filter(g => g.id === f1), [{ id: f1 }]);
  assert.equal(copies.size, 2);
  relayState.down = false;
  await swept();
  assert.equal(copies.size, 0);
  assert.equal(goneFiles().length, 0);
  step('deleting the message deletes the file for everyone, if need be later');

  // Groups: leaving takes only one's own copies; expiry takes them all.
  anna.ws.send({ t: 'newChat', members: [ben.handle, cleo.handle], name: 'Fotos' });
  const fotos = (await anna.ws.next('opened')).chat;
  const f2 = await sendFile(anna, fotos, [ben, cleo]);
  await arrives(cleo, f2);
  assert.equal(copies.size, 3);
  cleo.ws.send({ t: 'leave', chat: fotos });
  await until(() => copies.size === 2, 'copy of who left is gone');
  assert.ok(!copies.has(`cleo/${f2}`));
  expire(Date.now() + 400 * 86400 * 1000);
  await swept();
  assert.equal(copies.size, 0);
  // Everything said so far expired with them; what follows needs something to keep.
  anna.ws.send({ t: 'send', chat: dm, env: await encrypt(anna.key, dm, 'still here', pubsOf([ben])), ref: 'fresh' });
  await ben.ws.next('msg', m => m.chat === dm);
  step('leaving a group and expiry take the files along');

  // ------------------------------------------------- An account goes away
  // Locked in Relay: no more requests, the socket closes - but the chats stay.
  const benLocked = new Promise(ok => ben.ws.ws.once('close', (code) => ok(code)));
  await srv.relay.set('ben', { locked: true });
  assert.equal(await benLocked, 4001);
  assert.equal((await http(base, '/api/auth/me', { who: ben.who })).status, 401);
  await assert.rejects(connect(base, ben.who), /401/);
  assert.ok(fs.existsSync(path.join(srv.dir, 'messages', `${dm}.jsonl`)), 'a lock keeps the chats');
  await srv.relay.set('ben', { locked: false });
  const benBack = await connect(base, ben.who);
  step('locked in Relay: shut out at once, chats kept, back after unlocking');

  // Deleted in Relay: socket, direct chats and the account's own data go.
  const benConnectionClosed = new Promise(ok => benBack.ws.once('close', (code) => ok(code)));
  await srv.relay.remove('ben');
  assert.equal(await benConnectionClosed, 4001);
  const list = (await anna.ws.next('chats', () => true, 6000)).chats;
  assert.ok(!list.some(c => c.id === dm), 'the direct chat went with the account');
  const fam = list.find(c => c.id === group);
  assert.deepEqual(fam.members.sort(), [anna.handle, cleo.handle].sort());
  assert.ok(!fs.existsSync(path.join(srv.dir, 'messages', `${dm}.jsonl`)));
  assert.equal(store.getUser('ben'), null);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(srv.dir, 'users.json'), 'utf8')).users.ben, 'its key is gone from disk');
  step('deleted in Relay: its socket closes, its direct chats go, its groups shrink, its key goes');

  // ------------------------------------------------------------ Flooding
  const hasty = await connect(base, cleo.who);
  for (let i = 0; i < 45; i++) hasty.send({ t: 'send', chat: group, env: 'x', ref: 'hasty-' + i });
  const slow = await hasty.next('error', m => m.key === 'err.slowDown');
  assert.match(slow.ref, /^hasty-4\d$/);
  hasty.close();
  step('over the limit: the message comes back as failed, not lost in silence');

  const flood = await connect(base, cleo.who);
  const closed = new Promise(ok => flood.ws.once('close', (code) => ok(code)));
  for (let i = 0; i < 400; i++) flood.send({ t: 'typing', chat: group });
  assert.equal(await closed, 1008);
  step('a flooding connection is cut off');
} finally {
  await srv.close();
}
console.log('chat: all good');
process.exit(0);
