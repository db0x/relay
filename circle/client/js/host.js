// circle inside Relay's chat window.
//
// Relay shows circle in a window of its desktop (an iframe, same origin).
// Two things the page cannot find out by itself there:
//
//   * Whether anybody can see it. A window folded down to the taskbar hides
//     the iframe, but the document inside still says visibilityState
//     "visible" - so circle would mark messages as read that nobody saw, stay
//     "active" and keep quiet instead of notifying. Relay tells it instead:
//     {type: 'relay:visible', visible}.
//   * Where the unread count goes. Not into the tab title (that is Relay's),
//     but to Relay, which shows it on the chat button: {type: 'circle:unread', count}.
//
// Messages are only taken from the parent and only from the same origin.
// Outside Relay (circle opened on its own, or installed as an app) all of
// this is inert: hidden() is document.hidden, nothing is sent.

export function embedded() {
  try { return window.top !== window; } catch { return true; }
}

let shownByHost = true;
const listeners = new Set();

if (embedded()) {
  addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== window.parent) return;
    if (e.data?.type === 'relay:visible') {
      const now = e.data.visible !== false;
      if (now === shownByHost) return;
      shownByHost = now;
      for (const fn of listeners) fn();
    }
  });
  // "I am here" - Relay answers with the current state of its window.
  window.parent.postMessage({ type: 'circle:hello' }, location.origin);
}

/** Can nobody see circle right now - tab in the background, or Relay's window folded? */
export function hidden() {
  return document.hidden || !shownByHost;
}

/** Calls fn whenever hidden() may have changed - like visibilitychange, Relay's window included. */
export function onVisibility(fn) {
  document.addEventListener('visibilitychange', fn);
  listeners.add(fn);
}

/** The number of unread messages, for Relay's chat button. */
export function reportUnread(count) {
  if (embedded()) window.parent.postMessage({ type: 'circle:unread', count }, location.origin);
}
