// Ende-zu-Ende-Verschluesselung des Chats — uebernommen aus circle
// (circle/client/js/e2e.js) und bewusst UNVERAENDERT bis auf den Importpfad:
// dieselben Formate, dieselbe IndexedDB "circle-e2e". Schluessel, die schon auf
// einem Geraet liegen, gelten weiter; circles Server prueft nur die Form.
// Wer hier etwas aendert, aendert das Protokoll — dann gehoert circle/test/e2e.js
// mit angepasst. (Die Kommentare unten sind die englischen aus circle.)
//
// End-to-end encryption of every message - hybrid, post-quantum, built the
// way Signal's PQXDH is: a classic elliptic-curve exchange and a
// post-quantum key encapsulation side by side, both secrets into one key
// derivation. Whoever wants to read along has to break both.
//
// Every account has two key pairs: X25519 (WebCrypto) and ML-KEM-768
// (FIPS 203, from @noble/post-quantum - WebCrypto has no ML-KEM yet). So that
// the same account reads its messages on every device, the server keeps the
// private halves too - but only wrapped: AES-GCM with a key derived from the
// account's password (PBKDF2, its own salt). The sign-in page opens them with
// the password just typed. In this browser the X25519 key then lives in
// IndexedDB as a non-extractable key; the ML-KEM seed is kept there sealed
// with a second non-extractable key. The public keys are plain on the server
// so the others can encrypt for them.
//
// A message - direct or to a group, it is all the same - is encrypted once
// with a fresh random key. That key is then wrapped for every member,
// including the sender (other devices, later reading), with a key of its own:
//
//   dh  = X25519(sender private, member public)
//   ss  = ML-KEM-768 encapsulation to the member's public key (fresh per
//         message and member; the ciphertext `c` travels along)
//   key = HKDF-SHA-256(0xFF*32 || dh || ss, info: version and both X25519 keys)
//
// The 32 bytes of 0xFF in front are PQXDH's: they keep the input apart from
// what a plain X25519 protocol would feed into the KDF. Both encryptions are
// bound to the chat and the sender, so the server cannot pass a message off
// as said elsewhere or by someone else.
//
// What the server holds: public keys, wrapped private keys, ciphertext. A
// leaked copy of it is only of use with a password - and a copy kept for a
// quantum computer of the future is of no use either. Whoever runs the
// server sees the password at sign-in, though, and hands out this code -
// against that, browser end-to-end encryption cannot protect. Whether the
// server hands out the right public keys can be checked with the safety code.
//
// Plain WebCrypto plus one small library for ML-KEM (self-audited by its
// authors, not yet independently - the X25519 half does not depend on it):
// runs in the browser. ML-KEM comes as one bundled file (public/vendor/ml-kem.js).

import { ml_kem768 } from '../../vendor/ml-kem.js';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const X25519 = { name: 'X25519' };
const AES = { name: 'AES-GCM', length: 256 };
export const VERSION = 2;
// OWASP's figure for PBKDF2-SHA256: about half a second on a phone, once per sign-in.
export const KDF_ITER = 600_000;
// PQXDH's domain separator in front of the key material.
const F = new Uint8Array(32).fill(0xff);

export const b64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
};
export const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64url = (s) => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4));
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// -------------------------------------------------------------- Account key

/** The key that wraps the private keys: PBKDF2 over the password. */
async function passwordKey(password, salt, iter) {
  const base = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, AES, false, ['encrypt', 'decrypt']);
}

/** What wraps the private keys is bound to the public ones next to it. */
const keyBinding = (pub, kem) => enc.encode(`circle-key-v${VERSION}|${pub}|${kem}`);

/**
 * The private keys as they go to the server: {v, pub, kem, salt, iv, key, iter}.
 * `secret` is {x: X25519 PKCS#8, m: ML-KEM seed}, both bytes.
 */
async function wrap(secret, pub, kem, password) {
  const salt = random(16), iv = random(12);
  const plain = enc.encode(JSON.stringify({ x: b64(secret.x), m: b64(secret.m) }));
  const key = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: keyBinding(pub, kem) },
    await passwordKey(password, salt, KDF_ITER), plain);
  plain.fill(0);
  return { v: VERSION, pub, kem, salt: b64(salt), iv: b64(iv), key: b64(key), iter: KDF_ITER };
}

/** The private keys out of what the server keeps - or null if the password does not open them. */
async function unwrapRaw(saved, password) {
  if (saved?.v !== VERSION) return null;
  try {
    const kek = await passwordKey(password, unb64(saved.salt), saved.iter);
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(saved.iv), additionalData: keyBinding(saved.pub, saved.kem) },
      kek, unb64(saved.key)));
    const { x, m } = JSON.parse(dec.decode(plain));
    plain.fill(0);
    return { x: unb64(x), m: unb64(m) };
  } catch {
    return null;
  }
}

/**
 * The key in memory: {privateKey, pub, kem, kemSecret} - the X25519 part not
 * extractable, the ML-KEM secret expanded from its seed. `seed` stays on it
 * only until storeKey has sealed it into this browser.
 */
async function openKeys(secret, pub, kem) {
  try {
    const jwk = await subtle.exportKey('jwk', await subtle.importKey('pkcs8', secret.x, X25519, true, ['deriveBits']));
    if (b64(b64url(jwk.x)) !== pub) return null;
    const pq = ml_kem768.keygen(secret.m);
    if (b64(pq.publicKey) !== kem) return null;
    const privateKey = await subtle.importKey('pkcs8', secret.x, X25519, false, ['deriveBits']);
    return { privateKey, pub, kem, kemSecret: pq.secretKey, seed: secret.m };
  } catch {
    return null;
  }
}

/**
 * Opens a stored key with the password. Null if the password does not fit -
 * or if the private keys do not belong to the public keys next to them.
 */
export async function unwrapKey(saved, password) {
  const secret = await unwrapRaw(saved, password);
  return secret && openKeys(secret, saved.pub, saved.kem);
}

/** A new key for an account: {key, saved} - `saved` is what the server keeps. */
export async function createKey(password) {
  const pair = await subtle.generateKey(X25519, true, ['deriveBits']);
  const pub = b64(await subtle.exportKey('raw', pair.publicKey));
  const x = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
  const m = random(64);
  const kem = b64(ml_kem768.keygen(m).publicKey);
  const saved = await wrap({ x, m }, pub, kem, password);
  const key = await openKeys({ x, m }, pub, kem);
  x.fill(0);
  return { key, saved };
}

/** The same keys under a new password - for a password change. Null if the old one does not open them. */
export async function rewrapKey(saved, oldPassword, newPassword) {
  const secret = await unwrapRaw(saved, oldPassword);
  if (!secret) return null;
  const out = await wrap(secret, saved.pub, saved.kem, newPassword);
  secret.x.fill(0); secret.m.fill(0);
  return out;
}

// ----------------------------------------------------------------- Messages

/**
 * The key that wraps a message key between `key` and the owner of `pub`:
 * X25519 and the ML-KEM secret of this message, through HKDF. Both sides
 * arrive at the same one - the sender with the encapsulated secret, the
 * reader with the decapsulated one.
 */
async function wrapKey(key, pub, ss) {
  const other = await subtle.importKey('raw', unb64(pub), X25519, false, []);
  const dh = new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: other }, key.privateKey, 256));
  const ikm = concat(F, dh, ss);
  const hkdf = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  dh.fill(0); ikm.fill(0);
  const info = enc.encode(`circle-e2e-v${VERSION}|` + [key.pub, pub].sort().join('|'));
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info }, hkdf, AES, false, ['encrypt', 'decrypt']);
}

/**
 * What the ciphertext is bound to: the chat, the sender's key - and what it
 * belongs to: the file a message carries, the message a reaction is for.
 */
const boundTo = (chat, pub, to = '') => `circle-msg-v${VERSION}|${chat}|${pub}${to}`;
const toFile = (file) => (file ? `|file|${file}` : '');
const toMessage = (seq) => `|react|${seq}`;

/**
 * Encrypts a text for the members of a chat.
 * @param members [{pub, kem}] of the members (the own key is added)
 * @param file id of the file the message carries (see encryptFile), or null
 * @param quote number of the message this one answers, or null. It travels
 *   sealed next to the text (`q`): the server learns only that there is a
 *   quote, and a client that does not know quotes still reads the text.
 * @returns the envelope the server stores and forwards
 */
export async function encrypt(key, chat, text, members, file = null, quote = null) {
  const env = await seal(key, boundTo(chat, key.pub, toFile(file)), text, members, quote);
  return file ? { ...env, f: file } : env;
}

/** A reaction to message `seq` of a chat: an envelope like any other, but bound to that message. */
export function encryptReaction(key, chat, seq, emoji, members) {
  return seal(key, boundTo(chat, key.pub, toMessage(seq)), emoji, members);
}

async function seal(key, bound, text, members, quote = null) {
  const raw = random(32);
  const msgKey = await subtle.importKey('raw', raw, AES, false, ['encrypt']);
  const iv = random(12);
  const ad = enc.encode(bound);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ad }, msgKey, enc.encode(text));
  let q = null;
  if (quote != null) {
    const qiv = random(12);
    q = { iv: b64(qiv), ct: b64(await subtle.encrypt({ name: 'AES-GCM', iv: qiv, additionalData: enc.encode(bound + '|quote') }, msgKey, enc.encode(String(quote)))) };
  }
  const all = new Map([[key.pub, key.kem], ...members.filter(m => m?.pub && m?.kem).map(m => [m.pub, m.kem])]);
  const k = {};
  for (const [pub, kem] of all) {
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(unb64(kem));
    const wiv = random(12);
    const wrapped = await subtle.encrypt({ name: 'AES-GCM', iv: wiv, additionalData: ad }, await wrapKey(key, pub, sharedSecret), raw);
    sharedSecret.fill(0);
    k[pub] = { c: b64(cipherText), iv: b64(wiv), k: b64(wrapped) };
  }
  raw.fill(0);
  return { v: VERSION, a: key.pub, iv: b64(iv), ct: b64(ct), k, ...(q ? { q } : {}) };
}

/** The text of an envelope, or null if it was not made for this key or does not open. */
export async function decrypt(key, chat, env) {
  return (await open(key, chat, env))?.text ?? null;
}

/** Text and quote of an envelope: {text, quote} - quote is the number of the message answered, or null. Null as with decrypt. */
export function open(key, chat, env) {
  return unseal(key, env, boundTo(chat, env?.a, toFile(env?.f)));
}

/** The emoji of a reaction to message `seq`, or null. */
export async function decryptReaction(key, chat, seq, env) {
  return (await unseal(key, env, boundTo(chat, env?.a, toMessage(seq))))?.text ?? null;
}

async function unseal(key, env, bound) {
  const mine = env?.k?.[key.pub];
  if (env?.v !== VERSION || !mine || typeof env.a !== 'string' || typeof mine.c !== 'string') return null;
  try {
    const ad = enc.encode(bound);
    // A forged ML-KEM ciphertext does not throw here: ML-KEM then yields a
    // random secret (implicit rejection), and AES-GCM below refuses.
    const ss = ml_kem768.decapsulate(unb64(mine.c), key.kemSecret);
    const wk = await wrapKey(key, env.a, ss);
    ss.fill(0);
    const raw = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(mine.iv), additionalData: ad }, wk, unb64(mine.k)));
    const msgKey = await subtle.importKey('raw', raw, AES, false, ['decrypt']);
    raw.fill(0);
    const text = dec.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv), additionalData: ad }, msgKey, unb64(env.ct)));
    return { text, quote: env.q ? await quoteOf(env.q, msgKey, bound) : null };
  } catch {
    return null;
  }
}

/** A quote that does not open takes nothing from the text: then there is none. */
async function quoteOf(q, msgKey, bound) {
  try {
    const n = Number(dec.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(q.iv), additionalData: enc.encode(bound + '|quote') }, msgKey, unb64(q.ct))));
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

// -------------------------------------------------------------------- Files

// A file is encrypted on its own, with a fresh random key, and lies on the
// server as ciphertext under a random id. Name, size and key travel in an
// ordinary message (encrypt with `file`): whoever can read that message can
// open the file, nobody else. In pieces of 1 MiB, so that a large file never
// has to be in memory as a whole; every piece is bound to chat and id, its
// place in the file and whether it is the last one - pieces can be neither
// swapped nor cut off. The key is used for this one file only, so the counter
// may serve as the IV.
export const FILE_CHUNK = 1024 * 1024;
const TAG = 16;
const fileBinding = (chat, id) => enc.encode(`circle-file-v1|${chat}|${id}`);
function pieceIv(n, last) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(7, n);
  iv[11] = last ? 1 : 0;
  return iv;
}

/** Encrypts a Blob: {key, blob} - the key as base64, for the message. */
export async function encryptFile(file, chat, id) {
  const raw = random(32);
  const key = await subtle.importKey('raw', raw, AES, false, ['encrypt']);
  const additionalData = fileBinding(chat, id);
  const count = Math.max(1, Math.ceil(file.size / FILE_CHUNK));
  const parts = [];
  for (let n = 0; n < count; n++) {
    const plain = await file.slice(n * FILE_CHUNK, (n + 1) * FILE_CHUNK).arrayBuffer();
    // As a Blob right away: the browser may move those out of memory.
    parts.push(new Blob([await subtle.encrypt({ name: 'AES-GCM', iv: pieceIv(n, n === count - 1), additionalData }, key, plain)]));
  }
  const out = { key: b64(raw), blob: new Blob(parts) };
  raw.fill(0);
  return out;
}

/** The plain file as a Blob of type `type`. Throws if anything about it is not as it was sent. */
export async function decryptFile(blob, chat, id, fileKey, type = 'application/octet-stream') {
  const key = await subtle.importKey('raw', unb64(fileKey), AES, false, ['decrypt']);
  const additionalData = fileBinding(chat, id);
  const step = FILE_CHUNK + TAG;
  const count = Math.max(1, Math.ceil(blob.size / step));
  const parts = [];
  for (let n = 0; n < count; n++) {
    const piece = await blob.slice(n * step, (n + 1) * step).arrayBuffer();
    parts.push(new Blob([await subtle.decrypt({ name: 'AES-GCM', iv: pieceIv(n, n === count - 1), additionalData }, key, piece)]));
  }
  return new Blob(parts, { type });
}

/**
 * Safety code of two members: a hash over handle and both public keys of
 * each, in a fixed order - so both see the same twelve digits. Different
 * digits mean a key the other one does not know about.
 * @param a {handle, key, kem}
 */
export async function safetyCode(a, b) {
  const text = [`${a.handle}:${a.key}:${a.kem}`, `${b.handle}:${b.key}:${b.kem}`].sort().join('|');
  const hash = new Uint8Array(await subtle.digest('SHA-256', enc.encode(text)));
  let digits = '';
  for (let i = 0; digits.length < 12; i += 4) {
    const n = ((hash[i] << 24) | (hash[i + 1] << 16) | (hash[i + 2] << 8) | hash[i + 3]) >>> 0;
    digits += String(n % 100000).padStart(5, '0');
  }
  return digits.slice(0, 12).replace(/(\d{4})(?=\d)/g, '$1 ');
}

// ------------------------------------------------------------ Key storage

const DB = 'circle-e2e', STORE = 'account';

function openDb() {
  return new Promise((ok, fail) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
}

function tx(db, mode, run) {
  return new Promise((ok, fail) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    t.oncomplete = () => ok(req?.result);
    t.onerror = () => fail(t.error);
  });
}

/**
 * The account's key in this browser, by handle - or null. The ML-KEM seed is
 * stored sealed with a non-extractable AES key next to it: a copy of the
 * database files alone does not give it away.
 */
export async function loadKey(handle) {
  try {
    const saved = await tx(await openDb(), 'readonly', s => s.get(handle));
    if (saved?.v !== VERSION || !saved.privateKey || !saved.seal) return null;
    const seed = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: saved.sealIv }, saved.seal, saved.sealed));
    const pq = ml_kem768.keygen(seed);
    seed.fill(0);
    if (b64(pq.publicKey) !== saved.kem) return null;
    return { privateKey: saved.privateKey, pub: saved.pub, kem: saved.kem, kemSecret: pq.secretKey, stored: true };
  } catch {
    return null;
  }
}

/**
 * Keeps the key in this browser. Without IndexedDB (private windows in some
 * browsers) it lives only as long as the page - `stored` says which.
 */
export async function storeKey(handle, key) {
  const { seed, ...rest } = key;
  try {
    const seal = await subtle.generateKey(AES, false, ['encrypt', 'decrypt']);
    const sealIv = random(12);
    const sealed = await subtle.encrypt({ name: 'AES-GCM', iv: sealIv }, seal, seed);
    await tx(await openDb(), 'readwrite', s => s.put({ v: VERSION, privateKey: key.privateKey, pub: key.pub, kem: key.kem, seal, sealIv, sealed }, handle));
    return { ...rest, stored: true };
  } catch {
    return { ...rest, stored: false };
  } finally {
    seed?.fill(0);
  }
}

/** Forgets the key in this browser - on signing out, or when it no longer fits. */
export async function dropKey(handle) {
  try { await tx(await openDb(), 'readwrite', s => s.delete(handle)); } catch { /* nothing stored */ }
}

/**
 * The key after a sign-in: opens the stored one with the password, or makes
 * one if the account has none yet and hands it to `upload` for the server.
 * `upload` resolves to the key the server keeps - another device may have
 * been quicker, then that one counts. Throws 'wrong' if the password does
 * not open the stored key.
 */
export async function setupKey(handle, password, saved, upload) {
  let key = null;
  if (!saved) {
    const made = await createKey(password);
    saved = await upload(made.saved);
    if (saved?.pub === made.key.pub) key = made.key;
  }
  key ||= saved && await unwrapKey(saved, password);
  if (!key) throw new Error('wrong');
  return storeKey(handle, key);
}
