// Prueft die Gegenrichtung: kann crypto.js oeffnen, was Kotlin erzeugt hat?
//   ./gradlew :app:testDebugUnitTest && node tools/vectors/check.mjs app/build/kt-vectors.json
import fs from 'node:fs';
import { decrypt, unwrapKey, safetyCode } from '../../../backend/public/js/chat/crypto.js';
const v = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const a = await unwrapKey(v.savedA, v.pwA);
const neu = await unwrapKey(v.savedB, v.pwB);
console.log('JS oeffnet Kotlin-Nachricht:', (await decrypt(a, v.chat, v.env)) === v.text);
console.log('JS oeffnet Kotlin-Schluessel:', !!neu && neu.pub === v.savedB.pub);
