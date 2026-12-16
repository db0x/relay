// Emojis in the composer: smileys and short codes turn into emojis while
// typing (shared/emoji.js), and a palette next to the field shows what there
// is - a tap inserts the emoji, hovering names its short code. Taken from Ho!!.
import { emojify, CODES } from '../../shared/emoji.js';
import { t, onLocaleChange } from '../i18n.js';
import { scrollArea } from '../scroll.js';

/**
 * @param {HTMLTextAreaElement} input
 * @param {HTMLButtonElement} button  opens and closes the palette
 */
export function bindEmoji(input, button) {
  // While typing: everything before the cursor that is complete.
  input.addEventListener('input', () => {
    const pos = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, pos);
    const done = emojify(before, { typing: true });
    if (done === before) return;
    input.value = done + input.value.slice(pos);
    input.setSelectionRange(done.length, done.length);
  });

  const palette = document.createElement('div');
  palette.className = 'emoji-palette';
  palette.setAttribute('role', 'listbox');
  for (const [code, emoji] of Object.entries(CODES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = emoji;
    b.title = `:${code}:`;
    // Keep the focus (and the cursor) in the field - and the keyboard of a
    // phone where it is.
    b.onpointerdown = (e) => e.preventDefault();
    b.onclick = () => insert(input, emoji);
    palette.appendChild(b);
  }
  // The box that opens: fixed above the button; the grid in it scrolls with
  // overlay scrollbars (made the first time it opens, when it can be measured).
  const pop = document.createElement('div');
  pop.className = 'emoji-pop hidden';
  pop.append(palette);
  document.body.appendChild(pop);
  let scroller = null;
  const place = () => {
    const r = button.getBoundingClientRect();
    pop.style.left = '0px'; pop.style.top = '0px';
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    pop.style.top = Math.max(8, r.top - h - 8) + 'px';
  };
  button.onpointerdown = (e) => e.preventDefault();
  button.onclick = () => {
    pop.classList.toggle('hidden');
    if (!pop.classList.contains('hidden')) { place(); scroller ||= scrollArea(palette); }
  };
  addEventListener('resize', () => pop.classList.add('hidden'));
  addEventListener('pointerdown', (e) => {
    if (!pop.contains(e.target) && !button.contains(e.target)) pop.classList.add('hidden');
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') pop.classList.add('hidden'); });
  const label = () => { button.title = t('chat.emoji'); button.setAttribute('aria-label', t('chat.emoji')); };
  label();
  onLocaleChange(label);
  return { close: () => pop.classList.add('hidden') };
}

function insert(input, emoji) {
  if (input.disabled) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.value = input.value.slice(0, start) + emoji + input.value.slice(end);
  const pos = start + emoji.length;
  input.setSelectionRange(pos, pos);
  // The field grows, the counter counts - as if typed.
  input.dispatchEvent(new Event('input'));
}
