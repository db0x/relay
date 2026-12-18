// Profile pictures come from Relay: whoever sets one in Relay's "Mein Konto"
// has it here too. Relay serves it by handle (GET <relay>/avatar/h/<handle>),
// so no sign-in name ends up in a page; the version (the picture's change
// time, from the directory) makes a new picture show at once.
//
// The address is relative to circle's own (".../circle/"): one level up is
// Relay - the browser sends Relay's cookie along, it is the same origin.
import { getUser } from './userstore.js';

/** The address of an account's picture, or null. */
export function avatarUrl(key) {
  const user = getUser(key);
  return user?.avatar && user.handle ? `../avatar/h/${user.handle}?v=${user.avatar}` : null;
}
