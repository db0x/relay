// Profile pictures - the pattern of Ho!! (server/profile.js there), for
// accounts only.
//
// The browser crops the picture to a square and scales it down to 128 px
// (client/js/ui/picture.js), the original never leaves the device. Here it is
// checked once more and stored next to the accounts: avatars/<account>.<ext>.
// The account remembers a version, and the address carries it - so a browser
// may keep the picture for good and still sees a new one at once.
//
// Addresses name the handle, never the sign-in name; only signed-in members
// get the pictures (server/auth.js gates /api/avatar/ like the app).
//
// Not end-to-end encrypted: like the name, the picture is something every
// member sees, and the server has to hand it out.
import fs from 'node:fs';
import path from 'node:path';
import { getUser, keyByHandle, setAvatar, userFile, HANDLE_RE } from './userstore.js';

// A downscaled picture (128 px, WebP) is around 5-15 kB. Anything far above
// that has not been downscaled by the client.
export const AVATAR_MAX = 64 * 1024;

export const FORMATS = {
  png: { mime: 'image/png', matches: b => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 },
  jpeg: { mime: 'image/jpeg', matches: b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  webp: { mime: 'image/webp', matches: b => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' }
};

export function avatarDir() {
  return path.join(path.dirname(userFile()), 'avatars');
}

/** A data: URL from the browser as a checked picture - or an error key thrown. */
export function parseAvatar(dataUrl) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  if (!m) throw new Error('profile.err.image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > AVATAR_MAX) throw new Error('profile.err.imageSize');
  // The label alone is not trusted: the first bytes have to match.
  if (!FORMATS[m[1]].matches(buf)) throw new Error('profile.err.image');
  return { buf, format: m[1] };
}

/** Removes the files of an account's picture. (When the account goes, userstore.deleteUser does.) */
export function removeAvatarFiles(key) {
  for (const ext of Object.keys(FORMATS)) {
    try { fs.unlinkSync(path.join(avatarDir(), `${key}.${ext}`)); } catch { /* there was none */ }
  }
}

/** Saves an account's picture; null removes it. */
export function putAvatar(key, image) {
  removeAvatarFiles(key);
  if (!image) { setAvatar(key, null); return; }
  const dir = avatarDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `${key}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, image.buf, { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, `${key}.${image.format}`));
  setAvatar(key, Date.now().toString(36));
}

/** The address of an account's picture, or null. */
export function avatarUrl(key) {
  const user = getUser(key);
  return user?.avatar && user.handle ? `api/avatar/${user.handle}?v=${user.avatar}` : null;
}

function loadImage(key) {
  for (const [ext, f] of Object.entries(FORMATS)) {
    try {
      const buf = fs.readFileSync(path.join(avatarDir(), `${key}.${ext}`));
      if (f.matches(buf)) return { buf, mime: f.mime };
    } catch { /* next format */ }
  }
  return null;
}

/** GET /api/avatar/<handle>, behind the gate. True if answered. */
export function handleAvatar(req, res, urlPath) {
  if (!urlPath.startsWith('/api/avatar/')) return false;
  const handle = urlPath.slice('/api/avatar/'.length);
  const key = HANDLE_RE.test(handle) ? keyByHandle(handle) : null;
  const image = key && getUser(key)?.avatar ? loadImage(key) : null;
  if (!image || req.method !== 'GET') { res.writeHead(404, { 'content-type': 'text/plain' }).end('404'); return true; }
  res.writeHead(200, {
    'content-type': image.mime,
    // The address carries the version - a new picture gets a new address.
    'cache-control': 'private, max-age=31536000, immutable'
  }).end(image.buf);
  return true;
}
