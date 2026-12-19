// A selection box of our own instead of the browser's: a button that shows
// the choice, and a list that opens below it (or above, when there is no
// room). Used like the native one - mouse, touch and keyboard:
//   closed: Enter, Space, arrow keys open it
//   open:   arrows, Home/End and first letters move; Enter/Space choose;
//           Escape and Tab close it.
// Shared by the sign-in page and the app.
import { scrollArea } from './scroll.js';

const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
let counter = 0;

/**
 * @param {{options: {value: string, label: string}[], value: string,
 *          label: string, onChange?: (value: string) => void, small?: boolean}} o
 * @returns {{el: HTMLElement, value: string, setOptions: Function, setLabel: Function}}
 */
export function selectBox({ options, value, label, onChange, small = false }) {
  const id = 'sel' + (++counter);
  const el = document.createElement('div');
  el.className = 'cselect' + (small ? ' small' : '');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'cselect-btn';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  const shown = document.createElement('span');
  shown.className = 'cselect-value';
  button.append(shown);
  button.insertAdjacentHTML('beforeend', CHEVRON);
  const list = document.createElement('ul');
  list.className = 'cselect-list';
  list.id = id + '-list';
  list.setAttribute('role', 'listbox');
  list.tabIndex = -1;
  // The box that opens: fixed to the window, the list in it scrolls with
  // overlay scrollbars.
  const pop = document.createElement('div');
  pop.className = 'cselect-pop';
  pop.hidden = true;
  pop.append(list);
  button.setAttribute('aria-controls', list.id);
  el.append(button, pop);
  let scroller = null;

  let current = value;
  let labelText = label;
  let active = 0;                         // index of the highlighted option while open
  let typed = '', typedAt = 0;

  const items = () => [...list.children];
  const indexOf = (v) => Math.max(0, options.findIndex(o => o.value === v));

  function paint() {
    shown.textContent = options.find(o => o.value === current)?.label ?? '';
    button.setAttribute('aria-label', `${labelText}: ${shown.textContent}`);
    list.replaceChildren(...options.map((o, i) => {
      const li = document.createElement('li');
      li.id = `${id}-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(o.value === current));
      li.dataset.value = o.value;
      const text = document.createElement('span');
      text.textContent = o.label;
      li.append(text);
      li.insertAdjacentHTML('beforeend', CHECK);
      return li;
    }));
  }

  function highlight(i) {
    const all = items();
    if (!all.length) return;
    active = (i + all.length) % all.length;
    all.forEach((li, n) => li.classList.toggle('active', n === active));
    list.setAttribute('aria-activedescendant', all[active].id);
    // Only the list scrolls - scrollIntoView would move the page or dialog
    // around it, and any scroll out there closes the list.
    const box = list.getBoundingClientRect();
    const it = all[active].getBoundingClientRect();
    if (it.top < box.top) list.scrollTop -= box.top - it.top;
    else if (it.bottom > box.bottom) list.scrollTop += it.bottom - box.bottom;
  }

  // Fixed to the window, so no scrolling box or dialog edge cuts it off.
  function place() {
    const r = button.getBoundingClientRect();
    pop.style.minWidth = r.width + 'px';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    const below = innerHeight - r.bottom;
    const up = below < pop.offsetHeight + 12 && r.top > below;
    el.classList.toggle('up', up);
    pop.style.top = (up ? r.top - pop.offsetHeight - 4 : r.bottom + 4) + 'px';
  }

  function open() {
    if (!pop.hidden) return;
    pop.hidden = false;
    scroller ||= scrollArea(list);
    button.setAttribute('aria-expanded', 'true');
    el.classList.add('open');
    place();
    highlight(indexOf(current));
    list.focus({ preventScroll: true });
    addEventListener('pointerdown', outside, true);
    addEventListener('scroll', onScroll, true);
    addEventListener('resize', place);
  }

  function close(refocus = true) {
    if (pop.hidden) return;
    pop.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    el.classList.remove('open', 'up');
    removeEventListener('pointerdown', outside, true);
    removeEventListener('scroll', onScroll, true);
    removeEventListener('resize', place);
    if (refocus === true) button.focus({ preventScroll: true });
  }

  function choose(i) {
    const o = options[i];
    close();
    if (!o || o.value === current) return;
    current = o.value;
    paint();
    onChange?.(current);
  }

  function outside(e) { if (!el.contains(e.target)) close(false); }
  // Scrolling around it (late momentum on a phone, too) moves the list along.
  function onScroll(e) { if (e.target !== list) place(); }

  button.addEventListener('click', () => (pop.hidden ? open() : close()));
  button.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
  });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[role=option]');
    if (li) choose(items().indexOf(li));
  });
  list.addEventListener('pointermove', (e) => {
    const li = e.target.closest('[role=option]');
    if (li) highlight(items().indexOf(li));
  });
  list.addEventListener('keydown', (e) => {
    const k = e.key;
    if (k === 'ArrowDown') highlight(active + 1);
    else if (k === 'ArrowUp') highlight(active - 1);
    else if (k === 'Home') highlight(0);
    else if (k === 'End') highlight(options.length - 1);
    else if (k === 'Enter' || k === ' ') choose(active);
    else if (k === 'Escape') close();       // handled here: a dialog around it stays open
    else if (k === 'Tab') { close(false); return; }
    else if (k.length === 1 && /\S/.test(k)) {
      const now = Date.now();
      typed = (now - typedAt < 700 ? typed : '') + k.toLowerCase();
      typedAt = now;
      const i = options.findIndex(o => o.label.toLowerCase().startsWith(typed));
      if (i >= 0) highlight(i);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  list.addEventListener('focusout', (e) => { if (!el.contains(e.relatedTarget)) close(false); });

  const setLabel = (text) => { labelText = text; list.setAttribute('aria-label', text); paint(); };
  setLabel(label);

  return {
    el,
    get value() { return current; },
    set value(v) { current = v; paint(); },
    /** New labels (another language) or other choices. */
    setOptions(next, v = current) { options = next; current = v; paint(); },
    setLabel
  };
}
