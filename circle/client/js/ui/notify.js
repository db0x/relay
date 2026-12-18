// Telling people something arrived: a soft chime (synthesised - no audio
// files), a system notification while the page is hidden, the count in the
// tab title and on the app icon.
import { state, chatTitle, nameOf, totalUnread } from '../state.js';
import { t, appName } from '../i18n.js';
import { pushOn } from '../push.js';
import { hidden, reportUnread } from '../host.js';

const PREFS_KEY = 'circle-prefs';
const defaults = { sound: true, notify: false, preview: true };

export function prefs() {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch { return { ...defaults }; }
}

export function setPref(name, value) {
  const p = { ...prefs(), [name]: value };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* private window */ }
  return p;
}

export const canNotify = () => 'Notification' in globalThis;

/** Asks the browser for permission; true if granted. */
export async function askPermission() {
  if (!canNotify()) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}

// ------------------------------------------------------------------- Sound

let audio = null;
let idleTimer = null;

/**
 * Two short sine tones a fifth apart with a soft attack - audible, not
 * alarming. The audio context sleeps again after a few seconds of quiet.
 */
export function chime() {
  if (!prefs().sound) return;
  try {
    audio ||= new AudioContext();
    if (audio.state === 'suspended') audio.resume();
    const now = audio.currentTime;
    for (const [i, freq] of [[0, 784], [1, 1175]]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = now + i * 0.09;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.12, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
      osc.connect(gain).connect(audio.destination);
      osc.start(start);
      osc.stop(start + 0.5);
    }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => audio?.suspend(), 5000);
  } catch { /* no audio - never mind */ }
}

// ----------------------------------------------------------- Notification

/** A message from someone else arrived in `chat`. */
export function incoming(chat, entry, text) {
  const looking = state.open === chat.id && !hidden() && document.hasFocus();
  // "Do not disturb": counted and marked, but no sound and no notification.
  if (looking || state.me?.dnd) return;
  // In the background with Web Push on: the service worker shows it (with its
  // sound) - the page keeps quiet, so nothing comes twice.
  if (pushOn && hidden()) return;
  chime();
  const p = prefs();
  if (!p.notify || !hidden() || !canNotify() || Notification.permission !== 'granted') return;
  const title = chat.kind === 'group' ? chatTitle(chat) : nameOf(entry.from);
  const who = chat.kind === 'group' ? nameOf(entry.from) + ': ' : '';
  const body = p.preview && typeof text === 'string' ? who + text : t('notify.hidden');
  try {
    const n = new Notification(title, { body: body.slice(0, 180), tag: chat.id, icon: 'img/icon-192.png', silent: true });
    n.onclick = () => { focus(); location.hash = `#/c/${chat.id}`; n.close(); };
  } catch { /* some mobile browsers only allow it from a service worker */ }
}

/** The number of unread messages in the tab title and on the app icon. */
export function paintBadge() {
  const n = totalUnread();
  document.title = n ? `(${n}) ${appName()}` : appName();
  reportUnread(n); // inside Relay: onto its chat button
  try { if (n) navigator.setAppBadge?.(n); else navigator.clearAppBadge?.(); } catch { /* not supported */ }
}
