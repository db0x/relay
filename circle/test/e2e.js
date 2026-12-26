// End-to-end encryption (client/js/e2e.js), run in Node: account keys under
// a password, direct and group envelopes, the hybrid (X25519 + ML-KEM-768)
// holding with either half broken, and what must not open.
import assert from 'node:assert/strict';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { createKey, unwrapKey, rewrapKey, encrypt, decrypt, open, encryptReaction, decryptReaction, safetyCode, encryptFile, decryptFile, FILE_CHUNK, b64, unb64 } from '../client/js/e2e.js';

const step = (s) => console.log('  ✓ ' + s);
console.log('e2e');

const anna = await createKey('Anna-geheim-1!');
const ben = await createKey('Ben-geheim-2!');
const cleo = await createKey('Cleo-geheim-3!');
const id = (k) => ({ pub: k.key.pub, kem: k.key.kem });

// Shapes: what the server checks.
assert.equal(anna.saved.v, 2);
assert.match(anna.key.pub, /^[A-Za-z0-9+/]{43}=$/);           // X25519: 32 bytes
assert.equal(unb64(anna.key.kem).length, 1184);               // ML-KEM-768 public key
step('account key: X25519 and ML-KEM-768 side by side');

// The wrapped keys open with the right password only, and fit their public keys.
assert.equal((await unwrapKey(anna.saved, 'Anna-geheim-1!')).pub, anna.key.pub);
assert.equal(await unwrapKey(anna.saved, 'falsch'), null);
assert.equal(await unwrapKey({ ...anna.saved, pub: ben.key.pub }, 'Anna-geheim-1!'), null);
assert.equal(await unwrapKey({ ...anna.saved, kem: ben.key.kem }, 'Anna-geheim-1!'), null);
assert.equal(await unwrapKey({ ...anna.saved, v: 1 }, 'Anna-geheim-1!'), null);
assert.doesNotMatch(JSON.stringify(anna.saved), /Anna-geheim/);
step('wrapped keys: open with their password only, bound to both public keys');

const moved = await rewrapKey(anna.saved, 'Anna-geheim-1!', 'Anna-neu-geheim-1!');
assert.equal(moved.pub, anna.key.pub);
assert.equal(moved.kem, anna.key.kem);
assert.equal((await unwrapKey(moved, 'Anna-neu-geheim-1!')).pub, anna.key.pub);
assert.equal(await unwrapKey(moved, 'Anna-geheim-1!'), null);
assert.equal(await rewrapKey(anna.saved, 'falsch', 'x'), null);
step('password change keeps the keys, the old password no longer opens them');

// Direct: Anna to Ben. Both read it - Anna on another device too.
const chat = '0123456789abcdef';
const env = await encrypt(anna.key, chat, 'Hallo Ben 👋', [id(ben)]);
assert.equal(env.v, 2);
assert.deepEqual(Object.keys(env.k).sort(), [anna.key.pub, ben.key.pub].sort());
assert.equal(unb64(env.k[ben.key.pub].c).length, 1088);        // ML-KEM-768 ciphertext
assert.notEqual(env.k[ben.key.pub].c, env.k[anna.key.pub].c);
assert.equal(await decrypt(ben.key, chat, env), 'Hallo Ben 👋');
const annaElsewhere = await unwrapKey(anna.saved, 'Anna-geheim-1!');
assert.equal(await decrypt(annaElsewhere, chat, env), 'Hallo Ben 👋');
assert.equal(await decrypt(cleo.key, chat, env), null);
step('direct message: sender and recipient read it, a third does not');

// The same text twice: nothing in common but the sender.
const again = await encrypt(anna.key, chat, 'Hallo Ben 👋', [id(ben)]);
assert.notEqual(again.ct, env.ct);
assert.notEqual(again.k[ben.key.pub].c, env.k[ben.key.pub].c);
step('fresh per message: new message key, new encapsulation');

// Hybrid: whoever has broken only one of the two halves reads nothing.
// X25519 broken (Ben's curve key, but not his ML-KEM secret):
assert.equal(await decrypt({ ...ben.key, kemSecret: cleo.key.kemSecret }, chat, env), null);
// ML-KEM broken (Ben's ML-KEM secret, but not his curve key):
assert.equal(await decrypt({ ...cleo.key, pub: ben.key.pub, kemSecret: ben.key.kemSecret }, chat, env), null);
step('hybrid: X25519 alone or ML-KEM alone does not open a message');

// Group: one ciphertext, one wrapped key per member.
const group = 'fedcba9876543210';
const genv = await encrypt(ben.key, group, 'Sonntag Kaffee?', [id(anna), id(cleo), id(ben)]);
assert.equal(Object.keys(genv.k).length, 3);
for (const k of [anna.key, ben.key, cleo.key]) assert.equal(await decrypt(k, group, genv), 'Sonntag Kaffee?');
step('group message: every member reads the same envelope');

// Bound to chat and sender: replayed elsewhere or relabelled, it does not open.
assert.equal(await decrypt(anna.key, chat, genv), null);
assert.equal(await decrypt(anna.key, group, { ...genv, a: cleo.key.pub }), null);
const flip = (s) => { const b = unb64(s); b[b.length - 1] ^= 1; return b64(b); };
assert.equal(await decrypt(anna.key, group, { ...genv, ct: flip(genv.ct) }), null);
// A forged ML-KEM ciphertext: implicit rejection, then AES-GCM refuses.
const forged = { ...genv.k[anna.key.pub], c: flip(genv.k[anna.key.pub].c) };
assert.equal(await decrypt(anna.key, group, { ...genv, k: { ...genv.k, [anna.key.pub]: forged } }), null);
// A wrapped key moved to another member's slot opens nothing.
assert.equal(await decrypt(cleo.key, group, { ...genv, k: { [cleo.key.pub]: genv.k[anna.key.pub] } }), null);
// Old format: not read.
assert.equal(await decrypt(anna.key, group, { ...genv, v: 1 }), null);
step('bound to chat, sender and content: replays and tampering do not open');

// Files: encrypted on their own; the message that carries one is bound to its id.
const fid = 'ab'.repeat(16);
const fenv = await encrypt(anna.key, chat, 'key inside', [id(ben)], fid);
assert.equal(fenv.f, fid);
assert.equal(await decrypt(ben.key, chat, fenv), 'key inside');
assert.equal(await decrypt(ben.key, chat, { ...fenv, f: 'cd'.repeat(16) }), null);
assert.equal(await decrypt(ben.key, chat, { ...fenv, f: undefined }), null);
assert.equal(await decrypt(ben.key, chat, { ...env, f: fid }), null);
const bytesOf = async (b) => Buffer.from(await b.arrayBuffer());
for (const size of [0, 1, FILE_CHUNK - 1, FILE_CHUNK, FILE_CHUNK + 1, 2 * FILE_CHUNK + 5]) {
  const plain = Buffer.alloc(size, 'relay ');
  const { key, blob } = await encryptFile(new Blob([plain]), chat, fid);
  assert.equal(blob.size, size + 16 * Math.max(1, Math.ceil(size / FILE_CHUNK)));
  const back = await decryptFile(blob, chat, fid, key, 'text/plain');
  assert.ok((await bytesOf(back)).equals(plain), `${size} bytes`);
  assert.equal(back.type, 'text/plain');
}
const two = await encryptFile(new Blob([Buffer.alloc(2 * FILE_CHUNK, 1)]), chat, fid);
const step1 = FILE_CHUNK + 16;
const wrong = [
  [two.blob.slice(0, step1), chat, fid, two.key],                                                 // cut off
  [new Blob([two.blob.slice(step1), two.blob.slice(0, step1)]), chat, fid, two.key],              // swapped
  [two.blob, group, fid, two.key], [two.blob, chat, 'cd'.repeat(16), two.key],                    // elsewhere
  [two.blob, chat, fid, (await encryptFile(new Blob(['x']), chat, fid)).key]                      // another key
];
for (const args of wrong) await assert.rejects(decryptFile(...args));
step('files: any size, bound to message, chat and id; cut off, swapped or moved they do not open');

// Quotes: sealed next to the text, not readable in the envelope, no harm to the text.
const qenv = await encrypt(anna.key, chat, 'Ja, gern', [id(ben)], null, 41);
assert.deepEqual(await open(ben.key, chat, qenv), { text: 'Ja, gern', quote: 41 });
assert.deepEqual(Object.keys(qenv.q).sort(), ['ct', 'iv']);
assert.equal(await decrypt(ben.key, chat, { ...qenv, q: undefined }), 'Ja, gern');
const other = await encrypt(anna.key, chat, 'Nein', [id(ben)], null, 7);
assert.deepEqual(await open(ben.key, chat, { ...qenv, q: other.q }), { text: 'Ja, gern', quote: null });
assert.deepEqual(await open(ben.key, chat, env), { text: 'Hallo Ben 👋', quote: null });
assert.deepEqual(await open(ben.key, chat, await encrypt(anna.key, chat, 'x', [id(ben)], fid, 3)), { text: 'x', quote: 3 });
assert.equal(await open(cleo.key, chat, qenv), null);
step('quote: opens with the text, cannot be swapped for another');

// Reactions: bound to their message, not to be passed off as one.
const renv = await encryptReaction(ben.key, chat, 41, '❤️', [id(anna)]);
assert.equal(await decryptReaction(anna.key, chat, 41, renv), '❤️');
assert.equal(await decryptReaction(ben.key, chat, 41, renv), '❤️');
assert.equal(await decryptReaction(cleo.key, chat, 41, renv), null);
assert.equal(await decryptReaction(anna.key, chat, 42, renv), null);
assert.equal(await decryptReaction(anna.key, group, 41, renv), null);
assert.equal(await decrypt(anna.key, chat, renv), null);
assert.equal(await decryptReaction(ben.key, chat, 41, env), null);
step('reaction: for its message only, and a message is no reaction');

// Size: a long text to a full group still fits the server's limits.
// Public keys only - nobody has to read this one.
const stranger = async () => ({
  pub: b64(await crypto.subtle.exportKey('raw', (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])).publicKey)),
  kem: b64(ml_kem768.keygen().publicKey)
});
const full = await Promise.all(Array.from({ length: 31 }, stranger));
const big = await encrypt(anna.key, group, '😀'.repeat(2000), full);
assert.equal(Object.keys(big.k).length, 32);
const size = JSON.stringify({ t: 'send', chat: group, env: big, ref: 'x'.repeat(24) }).length;
assert.ok(size < 128 * 1024, `full envelope ${size} bytes`);
step(`envelope: ${(JSON.stringify(env).length / 1024).toFixed(1)} kB for two, at most ${(size / 1024).toFixed(0)} kB for a full group`);

// Safety code: the same on both sides, different with either key.
const a = { handle: 'AAAAAA', key: anna.key.pub, kem: anna.key.kem };
const b = { handle: 'BBBBBB', key: ben.key.pub, kem: ben.key.kem };
const code = await safetyCode(a, b);
assert.match(code, /^\d{4} \d{4} \d{4}$/);
assert.equal(await safetyCode(b, a), code);
assert.notEqual(await safetyCode(a, { ...b, key: cleo.key.pub }), code);
assert.notEqual(await safetyCode(a, { ...b, kem: cleo.key.kem }), code);
step('safety code: symmetric, changes with either public key');

console.log('e2e: all good');
