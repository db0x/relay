// The name of this circle instance - "Familie Müller" instead of "circle" in
// the window title, on the sign-in page and on the home screen. Set on the
// host only:
//
//   docker exec circle users instance "Familie Müller"
//   docker exec circle users instance            (back to "circle")
//
// It lives in data/instance.json next to the accounts; the server looks at
// the file on every page it delivers, so a change counts at once.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './userstore.js';

export const DEFAULT_NAME = 'circle';
export const MAX_NAME = 40;

export function instanceFile() {
  return path.join(dataDir(), 'instance.json');
}

/** Single line, no control characters, at most MAX_NAME characters. The
 *  server escapes it where it goes - quotes and the like may stay. */
export function cleanInstanceName(name) {
  return Array.from(String(name ?? '')
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim())
    .slice(0, MAX_NAME).join('').trim();
}

let cache = null;

/** The name that was set, or '' if none was. */
export function getInstanceName() {
  const file = instanceFile();
  let st;
  try { st = fs.statSync(file); } catch { cache = null; return ''; }
  if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.name;
  let name = '';
  try { name = cleanInstanceName(JSON.parse(fs.readFileSync(file, 'utf8')).name); } catch { /* broken file: no name */ }
  cache = { file, mtimeMs: st.mtimeMs, size: st.size, name };
  return name;
}

/** What pages show: the name, or "circle". */
export function displayInstanceName() {
  return getInstanceName() || DEFAULT_NAME;
}

/** Sets the name; an empty one removes it. Returns the name as stored. */
export function setInstanceName(name) {
  const clean = cleanInstanceName(name);
  const file = instanceFile();
  cache = null;
  if (!clean) {
    fs.rmSync(file, { force: true });
    return '';
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ name: clean }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return clean;
}
