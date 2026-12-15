// Light or dark: Bootstrap draws whichever data-bs-theme on <html> names.
// It follows the system unless a choice was made - with the sun/moon button
// or in the settings. A plain
// script in <head>, not a module, so it runs before the first paint and the
// page does not flash in the wrong colours.
(() => {
  const KEY = 'circle-theme';
  const COLORS = { light: '#f8f9fa', dark: '#141d22' };    // the browser bar, as --bs-tertiary-bg
  const system = matchMedia('(prefers-color-scheme: dark)');
  const chosen = () => {
    try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; }
  };
  const shown = () => { const c = chosen(); return c === 'auto' ? (system.matches ? 'dark' : 'light') : c; };
  const apply = () => {
    const theme = shown();
    document.documentElement.dataset.bsTheme = theme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', COLORS[theme]);
  };
  apply();
  // Every button with data-theme-toggle flips between light and dark at once
  // (the sun or the moon in it is CSS's business).
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    for (const b of document.querySelectorAll('[data-theme-toggle]')) {
      b.addEventListener('click', () => globalThis.circleTheme.set(shown() === 'dark' ? 'light' : 'dark'));
    }
  });
  system.addEventListener('change', apply);
  addEventListener('storage', (e) => { if (e.key === KEY) apply(); });

  const listeners = new Set();
  /** For the settings: 'auto', 'light' or 'dark'; onChange for whoever shows the choice. */
  globalThis.circleTheme = {
    get: chosen,
    onChange: (fn) => listeners.add(fn),
    set(v) {
      try { if (v === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch { /* private window */ }
      apply();
      for (const fn of listeners) fn(v);
    }
  };
})();
