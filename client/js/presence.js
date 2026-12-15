// Active or idle: tells the server whether this page is in use. Idle is a
// page in the background, or one nobody has touched for IDLE_MS. Only
// changes are sent - and once more after every reconnect, because a new
// connection starts out active on the server.
import { net } from './state.js';

export const IDLE_MS = 5 * 60 * 1000;
let idle = false;
let timer = null;

function set(now) {
  if (now === idle) return;
  idle = now;
  if (net.connected) net.send({ t: 'presence', idle });
}

function touched() {
  if (document.hidden) return;
  set(false);
  clearTimeout(timer);
  timer = setTimeout(() => set(true), IDLE_MS);
}

export function initPresence() {
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'focus']) {
    addEventListener(type, touched, { passive: true, capture: true });
  }
  // Moving the mouse counts too, but not every pixel of it.
  let moved = 0;
  addEventListener('pointermove', () => { const now = Date.now(); if (now - moved > 10000) { moved = now; touched(); } }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(timer); set(true); } else touched();
  });
  if (document.hidden) set(true); else touched();
}

/** After (re)connecting: the server thinks "active" - tell it if that is not so. */
export function sendPresence() {
  if (idle) net.send({ t: 'presence', idle: true });
}
