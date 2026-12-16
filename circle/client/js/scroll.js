// Scrollbars: OverlayScrollbars instead of the browser's own - the same thin
// bars everywhere, lying over the content instead of taking room from it.
//
// The scrolling element stays the one the code already knows (#messages, the
// chat list, the dialog body ...): it becomes the library's viewport, its
// parent the host. So scrollTop, scrollHeight and scroll events work on it
// as before, and replaceChildren() on it does not touch the scrollbars.
import { OverlayScrollbars } from 'overlayscrollbars';

const OPTIONS = {
  overflow: { x: 'hidden' },
  scrollbars: { theme: 'os-theme-circle', autoHide: 'leave', autoHideDelay: 600, clickScroll: true }
};

/**
 * Overlay scrollbars for `viewport`, which must be the only child of its
 * parent (the host). Returns the instance; destroy() gives the element back.
 */
export function scrollArea(viewport, options = {}) {
  const host = viewport.parentElement;
  const existing = OverlayScrollbars(host);
  if (existing) return existing;
  return OverlayScrollbars({ target: host, elements: { viewport } }, { ...OPTIONS, ...options });
}

/** The whole page scrolls (the sign-in page). */
export function scrollPage() {
  return OverlayScrollbars(document.body, OPTIONS);
}
