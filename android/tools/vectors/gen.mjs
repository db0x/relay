// Erzeugt Testvektoren mit Relays echtem Browser-Krypto (crypto.js) fuer E2eTest.kt:
//   node tools/vectors/gen.mjs > app/src/test/resources/js-vectors.json
import { createKey, encrypt, encryptReaction, decrypt, unwrapKey, safetyCode, encryptFile } from '../../../backend/public/js/chat/crypto.js';
const pw = 'Passwört-1!Ünicode';
const a = await createKey(pw), b = await createKey('Zweites-Passwort-2?');
const chat = '0123456789abcdef';
const text = 'Hallo Ben 👋 — Grüße aus Kotlin-Land';
const env = await encrypt(a.key, chat, text, [{ pub: b.key.pub, kem: b.key.kem }]);
if (await decrypt(b.key, chat, env) !== text) throw 'self';
// Eine kleine Datei; die Stueckelung grosser prueft die Gegenrichtung (check.mjs)
const file = 'ab'.repeat(16);
const inhalt = 'Dateiinhalt äöü 📷';
const { key: fileKey, blob } = await encryptFile(new Blob([inhalt]), chat, file);
const fileText = JSON.stringify({ n: 'Foto.jpg', s: new Blob([inhalt]).size, k: fileKey, w: 4, h: 3 });
const fileEnv = await encrypt(a.key, chat, fileText, [{ pub: b.key.pub, kem: b.key.kem }], file);
const fileCt = Buffer.from(await blob.arrayBuffer()).toString('base64');
const quoteEnv = await encrypt(a.key, chat, 'Ja, gern', [{ pub: b.key.pub, kem: b.key.kem }], null, 41);
const reactEnv = await encryptReaction(a.key, chat, 41, '❤️', [{ pub: b.key.pub, kem: b.key.kem }]);
const code = await safetyCode({ handle: 'ANNA22', key: a.key.pub, kem: a.key.kem }, { handle: 'BEN333', key: b.key.pub, kem: b.key.kem });
console.log(JSON.stringify({ pwA: pw, savedA: a.saved, pwB: 'Zweites-Passwort-2?', savedB: b.saved, chat, text, env, safety: code, fileEnv, fileText, fileCt, fileContent: inhalt, quoteEnv, reactEnv }, null, 1));
