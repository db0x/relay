// Prueft die Gegenrichtung: kann crypto.js oeffnen, was Kotlin erzeugt hat?
//   ./gradlew :app:testDebugUnitTest && node tools/vectors/check.mjs app/build/kt-vectors.json
import fs from 'node:fs';
import { decrypt, open, decryptReaction, unwrapKey, decryptFile } from '../../../backend/public/js/chat/crypto.js';
const v = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const a = await unwrapKey(v.savedA, v.pwA);
const neu = await unwrapKey(v.savedB, v.pwB);
console.log('JS oeffnet Kotlin-Nachricht:', (await decrypt(a, v.chat, v.env)) === v.text);
const antwort = await open(a, v.chat, v.quoteEnv);
console.log('JS oeffnet Kotlin-Zitat:', antwort?.text === 'Zitat aus Kotlin' && antwort.quote === 42);
console.log('JS oeffnet Kotlin-Reaktion:', (await decryptReaction(a, v.chat, 42, v.reactEnv)) === '🎉');
console.log('JS oeffnet Kotlin-Schluessel:', !!neu && neu.pub === v.savedB.pub);
for (const f of v.files) {
  const klar = await decryptFile(new Blob([fs.readFileSync(process.argv[2].replace('kt-vectors.json', f.name))]), v.chat, f.id, f.key);
  const bytes = Buffer.from(await klar.arrayBuffer());
  console.log(`JS oeffnet Kotlin-Datei (${f.size}):`, bytes.length === f.size && bytes.every((x, i) => x === (i * 31 & 255)));
}
