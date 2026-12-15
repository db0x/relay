// Chats over a real server with real clients: direct and group chats,
// encrypted messages that only members open, read markers, typing,
// deleting, paging, leaving and joining - and what lies on disk.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, http, login, connect, step } from './helpers.js';
import { createKey, encrypt, decrypt } from '../client/js/e2e.js';

console.log('chat');
const srv = await startServer();
const { base } = srv;
const store = await import('../server/userstore.js');
const { flush, PAGE } = await import('../server/chats.js');
const { startTimers } = await import('../server/hub.js');
startTimers();

/** An account that is signed in, has its key, and a socket. */
async function member(name) {
  const password = 'Tulpen-Garten-17';
  await store.addUser(name, password, { mustChange: false });
  const s = await login(base, name, password);
  const made = await createKey(password);
  const r = await http(base, '/api/auth/key', { method: 'POST', cookie: s.cookie, body: { password, e2e: made.saved } });
  assert.equal(r.status, 200);
  const ws = await connect(base, s.cookie);
  return { name, password, cookie: s.cookie, handle: s.handle, key: made.key, ws };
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

  ben.ws.send({ t: 'read', chat: dm, seq: got.msg.seq });
  const seen = await anna.ws.next('chat', m => m.chat.id === dm && m.chat.read[ben.handle] === got.msg.seq);
  assert.equal(seen.chat.unread, 0);
  await ben.ws.next('chat', m => m.chat.id === dm && m.chat.unread === 0);
  step('read marker: the reader\'s count drops, the writer sees "seen"');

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

  // ------------------------------------------------------------- Profile
  ben.ws.send({ t: 'profile', name: ' Benni <script> ' });
  assert.equal((await ben.ws.next('profile')).name, 'Benni script');
  const renamed = await anna.ws.next('members', m => m.members.some(x => x.name === 'Benni script'));
  assert.ok(renamed);
  step('own name: cleaned of markup, everyone sees it');

  // ------------------------------------------------------------- Picture
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  ben.ws.send({ t: 'profile', avatar: PNG });
  const pic = await ben.ws.next('profile', m => m.avatar);
  assert.match(pic.avatar, new RegExp(`^api/avatar/${ben.handle}\\?v=[a-z0-9]+$`), 'addressed by handle, versioned');
  assert.ok(!pic.avatar.includes('ben'), 'no sign-in name in the address');
  assert.equal(pic.name, 'Benni script', 'the picture alone leaves the name alone');
  await anna.ws.next('members', m => m.members.some(x => x.handle === ben.handle && x.avatar === pic.avatar));
  let img = await http(base, '/' + pic.avatar, { cookie: anna.cookie });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.equal((await http(base, '/' + pic.avatar)).status, 401, 'members only');
  assert.equal((await http(base, `/api/avatar/${anna.handle}`, { cookie: anna.cookie })).status, 404, 'no picture, no file');
  assert.equal((await http(base, '/api/avatar/ben', { cookie: anna.cookie })).status, 404, 'not by sign-in name');
  const file = path.join(srv.dir, 'avatars', 'ben.png');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // Only real, small pictures: the first bytes count, not the label.
  ben.ws.send({ t: 'profile', avatar: 'data:image/png;base64,' + Buffer.from('<svg onload="x()"></svg>').toString('base64') });
  assert.equal((await ben.ws.next('error')).key, 'profile.err.image');
  ben.ws.send({ t: 'profile', avatar: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' });
  assert.equal((await ben.ws.next('error')).key, 'profile.err.image');
  const big = Buffer.alloc(70 * 1024); big.writeUInt32BE(0x89504e47, 0);
  ben.ws.send({ t: 'profile', avatar: 'data:image/png;base64,' + big.toString('base64') });
  assert.ok(await ben.ws.next('error', m => m.key === 'profile.err.imageSize'));
  assert.equal(store.getUser('ben').avatar, pic.avatar.split('v=')[1], 'a rejected picture leaves the old one');
  // Removed, and set again for the account deletion below.
  ben.ws.send({ t: 'profile', avatar: null });
  assert.equal((await ben.ws.next('profile', m => m.avatar === null)).avatar, null);
  assert.ok(!fs.existsSync(file));
  assert.equal((await http(base, '/' + pic.avatar, { cookie: anna.cookie })).status, 404);
  ben.ws.send({ t: 'profile', avatar: PNG });
  await ben.ws.next('profile', m => m.avatar);
  assert.ok(fs.existsSync(file));
  step('picture: checked, stored per account, served to members by handle, removable');

  // -------------------------------------------------------------- Status
  const statusOf = (msg, who) => msg.members.find(x => x.handle === who.handle)?.status;
  // Waits for the list that follows an action - older ones may still be waiting in the inbox.
  const seesBen = (status) => anna.ws.next('members', m => statusOf(m, ben) === status);
  const then = (action) => { anna.ws.drain(); return action(); };
  assert.ok(await seesBen('active'));
  then(() => ben.ws.send({ t: 'presence', idle: true }));
  assert.ok(await seesBen('idle'), 'idle when the page is in the background');
  // A second device of Ben's in use: active again - the most active one counts.
  const benPhone = await then(() => connect(base, ben.cookie));
  assert.ok(await seesBen('active'));
  then(() => benPhone.close());
  assert.ok(await seesBen('idle'));
  then(() => ben.ws.send({ t: 'presence', idle: false }));
  assert.ok(await seesBen('active'));
  // Do not disturb: chosen, kept with the account, told to every device.
  const benTablet = await connect(base, ben.cookie);
  then(() => ben.ws.send({ t: 'profile', dnd: true }));
  assert.equal((await ben.ws.next('profile', m => m.dnd === true)).name, 'Benni script', 'the name stays');
  assert.ok(await benTablet.next('profile', m => m.dnd === true), 'every device of the account hears it');
  assert.ok(await seesBen('dnd'));
  assert.equal(store.getUser('ben').dnd, true);
  benTablet.close();
  const again = await connect(base, ben.cookie);
  assert.equal(again.hello.me.dnd, true, 'still on after reconnecting');
  again.close();
  then(() => ben.ws.send({ t: 'profile', dnd: false }));
  assert.ok(await seesBen('active'));
  assert.equal(store.getUser('ben').dnd, undefined);
  // Gone: offline.
  const dora = await member('dora');
  await anna.ws.next('members', m => statusOf(m, dora) === 'active');
  dora.ws.close();
  assert.ok(await anna.ws.next('members', m => statusOf(m, dora) === 'offline'));
  step('status: active, idle, do not disturb (on every device, kept), offline');

  // ------------------------------------------------- An account goes away
  const benConnectionClosed = new Promise(ok => ben.ws.ws.once('close', (code) => ok(code)));
  const r = await http(base, '/api/auth/delete', { method: 'POST', cookie: ben.cookie, body: { password: ben.password } });
  assert.equal(r.status, 200);
  assert.equal(await benConnectionClosed, 4001);
  const list = (await anna.ws.next('chats', () => true, 6000)).chats;
  assert.ok(!list.some(c => c.id === dm), 'the direct chat went with the account');
  const fam = list.find(c => c.id === group);
  assert.deepEqual(fam.members.sort(), [anna.handle, cleo.handle].sort());
  assert.ok(!fs.existsSync(path.join(srv.dir, 'messages', `${dm}.jsonl`)));
  assert.ok(!fs.existsSync(path.join(srv.dir, 'avatars', 'ben.png')), 'the picture went with it');
  step('deleting an account: its socket closes, its direct chats go, its groups shrink, its picture goes');

  // ------------------------------------------------------------ Flooding
  const hasty = await connect(base, cleo.cookie);
  for (let i = 0; i < 45; i++) hasty.send({ t: 'send', chat: group, env: 'x', ref: 'hasty-' + i });
  const slow = await hasty.next('error', m => m.key === 'err.slowDown');
  assert.match(slow.ref, /^hasty-4\d$/);
  hasty.close();
  step('over the limit: the message comes back as failed, not lost in silence');

  const flood = await connect(base, cleo.cookie);
  const closed = new Promise(ok => flood.ws.once('close', (code) => ok(code)));
  for (let i = 0; i < 400; i++) flood.send({ t: 'typing', chat: group });
  assert.equal(await closed, 1008);
  step('a flooding connection is cut off');
} finally {
  await srv.close();
}
console.log('chat: all good');
process.exit(0);
