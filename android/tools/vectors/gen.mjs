// Erzeugt Testvektoren mit Relays echtem Browser-Krypto (crypto.js) fuer E2eTest.kt:
//   node tools/vectors/gen.mjs > app/src/test/resources/js-vectors.json
import { createKey, encrypt, decrypt, unwrapKey, safetyCode } from '../../../backend/public/js/chat/crypto.js';
const pw = 'Passwört-1!Ünicode';
const a = await createKey(pw), b = await createKey('Zweites-Passwort-2?');
const chat = '0123456789abcdef';
const text = 'Hallo Ben 👋 — Grüße aus Kotlin-Land';
const env = await encrypt(a.key, chat, text, [{ pub: b.key.pub, kem: b.key.kem }]);
if (await decrypt(b.key, chat, env) !== text) throw 'self';
const code = await safetyCode({ handle: 'ANNA22', key: a.key.pub, kem: a.key.kem }, { handle: 'BEN333', key: b.key.pub, kem: b.key.kem });
console.log(JSON.stringify({ pwA: pw, savedA: a.saved, pwB: 'Zweites-Passwort-2?', savedB: b.saved, chat, text, env, safety: code }, null, 1));
