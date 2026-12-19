// Catalogs: every language knows the same keys with the same placeholders,
// has the plural forms its language needs, and every key the code uses exists.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluralForms } from '../shared/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const step = (s) => console.log('  ✓ ' + s);
console.log('i18n');

const langs = fs.readdirSync(path.join(ROOT, 'client/i18n')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5));
const cats = Object.fromEntries(langs.map(l => [l, JSON.parse(fs.readFileSync(path.join(ROOT, 'client/i18n', `${l}.json`), 'utf8'))]));
const base = (k) => k.replace(/#\w+$/, '');
const holes = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');

// Same keys (plural forms aside), same placeholders.
const keysOf = (cat) => new Set(Object.keys(cat).map(base));
const ref = keysOf(cats.en);
for (const l of langs) {
  const mine = keysOf(cats[l]);
  const missing = [...ref].filter(k => !mine.has(k));
  const extra = [...mine].filter(k => !ref.has(k));
  assert.deepEqual(missing, [], `${l}: missing ${missing.join(', ')}`);
  assert.deepEqual(extra, [], `${l}: extra ${extra.join(', ')}`);
  for (const [k, v] of Object.entries(cats[l])) {
    const other = cats.en[k] ?? cats.en[base(k) + '#other'] ?? cats.en[base(k)];
    assert.equal(holes(v), holes(other), `${l}: placeholders of ${k}`);
  }
}
step(`${langs.join(', ')}: same keys, same placeholders`);

// Plural keys carry every form their language needs.
for (const l of langs) {
  const plurals = new Set(Object.keys(cats[l]).filter(k => k.includes('#')).map(base));
  for (const k of plurals) for (const form of pluralForms(l)) {
    assert.ok(cats[l][`${k}#${form}`] != null, `${l}: ${k}#${form}`);
  }
}
step('plural forms complete');

// Every key the code names is in the catalog.
const files = [];
const walk = (dir) => {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p); else if (/\.(js|html)$/.test(f.name)) files.push(p);
  }
};
for (const d of ['client', 'server', 'shared']) walk(path.join(ROOT, d));
const used = new Set();
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/\bt\('([a-zA-Z0-9_]+\.[a-zA-Z0-9_.]+)'/g)) used.add(m[1]);
  for (const m of src.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)) used.add(m[1]);
  for (const m of src.matchAll(/data-i18n-attr="([^"]+)"/g)) for (const pair of m[1].split(';')) used.add(pair.split(':')[1]);
  // Error keys thrown or sent by the server and the store.
  for (const m of src.matchAll(/'((?:auth|chat|profile|push)\.(?:err|cli)\.[A-Za-z]+)'/g)) used.add(m[1]);
  for (const m of src.matchAll(/key: '([a-z]+\.[A-Za-z.]+)'/g)) used.add(m[1]);
}
// Only real keys (with a dot) - the docs in i18n.js show the syntax with placeholders.
for (const k of [...used]) if (!/^[a-z]+\.[\w.]+$/.test(k)) used.delete(k);
const missing = [...used].filter(k => cats.en[k] == null && cats.en[k + '#other'] == null);
assert.deepEqual(missing, [], 'keys used in code but missing: ' + missing.join(', '));
step(`${used.size} keys used in code, all present`);

console.log('i18n: all good');
